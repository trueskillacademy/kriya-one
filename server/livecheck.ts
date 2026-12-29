import type { BrowserContext, Page, Request } from 'playwright-core';
import { getBrowser } from './review.ts';

// Is an app live, both ways (docs/UNIVERSE.md, "Live apps")? A new app has to be before it counts as done:
//   data   what Kriya changes in its data shows in the open app by itself (UPA.onData)
//   state  Kriya can set what it shows and read it (UPA.onState, UPA.setState)
//   rounds a page that answers a state with a state goes round for ever after two quick changes. It is given two, and what
//          it sends comes back to it as Kriya would send it. Still sending then, and no more once nothing comes back: that is it.
// The check only looks. Everything the page would write is stopped in the browser, so an owner's data stays as it is: the
// "change" is a word put into the app's own answer on its way to the page, and it has to appear on the page.

type Part = 'ok' | 'missing' | 'not applicable';
export interface Live {
  data: Part;
  state: Part;
  /** Only when it is so: the page keeps answering states with states. */
  rounds?: 'endless';
  /** What is missing and how to put it right, for the one who builds it. */
  problem?: string;
  note?: string;
}

const WORD = 'zqlive';
const SLOW = 10_000; // data that takes longer to answer is not waited for
const DATA_FIX = 'load the data in one function that draws it in place, and register it: UPA.onData(load)';
const STATE_FIX = 'UPA.onState((s) => show the view in s) and UPA.setState({…what is shown: view, filter, selection}) once at the start and whenever the person changes it';

const ROUNDS_FIX = 'UPA.onState should only draw: no UPA.setState in it, nor in anything it calls, and nothing written there either; the same for UPA.onData. Call UPA.setState once at the start and where the person changes something (the click, the choice)';

/** What the page sends as its state stays in this browser and is answered as if it was kept: Kriya and open windows keep theirs. */
export async function holdState(ctx: BrowserContext, state: Record<string, unknown> = {}) {
  let held = { ...state };
  await ctx.route(/\/api\/canvas\/[\w-]+\/state$/, (route) => {
    const r = route.request();
    if (r.method() !== 'POST') return route.continue();
    const b = r.postDataJSON() ?? {};
    held = b.replace ? { ...b.state } : { ...held, ...b.state };
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ state: held }) });
  });
}

/** Another state like `s`: the next day, the next number, the other way round. Only when there is none of those, other words. */
export function another(s: Record<string, unknown>): Record<string, unknown> | null {
  const walk = (v: any, words: boolean): any => {
    if (typeof v === 'boolean') return !v;
    if (typeof v === 'number') return v + 1;
    if (typeof v === 'string') {
      const day = v.match(/^(\d{4}-\d\d-\d\d)(.*)$/);
      const at = day ? Date.parse(`${day[1]}T00:00:00Z`) : NaN;
      if (!Number.isNaN(at)) return new Date(at + 86_400_000).toISOString().slice(0, 10) + day![2];
      return words ? `${v} ${WORD}`.trim() : v;
    }
    if (Array.isArray(v)) return v.map((x) => walk(x, words));
    return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, words)])) : v;
  };
  for (const words of [false, true]) {
    const o = walk(s, words);
    if (JSON.stringify(o) !== JSON.stringify(s)) return o;
  }
  return null;
}

/** Every text in `j` that the page shows now, with the word added. → how many. */
function mark(j: unknown, shown: string): number {
  let n = 0;
  const walk = (x: any, deep: number) => {
    if (!x || typeof x !== 'object' || deep > 6 || n >= 200) return;
    for (const k of Object.keys(x)) {
      const v = x[k];
      if (typeof v === 'string') {
        if (v.trim().length > 1 && v.length < 2000 && !/^(\w*[-_]?id|type|kind|status|colou?r|icon|url|href|date|at|created\w*|updated\w*)$/i.test(k) && shown.includes(v.trim().toLowerCase())) (x[k] = `${v} ${WORD}`), n++;
      } else walk(v, deep + 1);
    }
  };
  walk(j, 0);
  return n;
}
const json = (t: string | null): Record<string, unknown> | null => {
  try {
    const j = JSON.parse(t ?? '');
    return j && typeof j === 'object' && !Array.isArray(j) ? j : null;
  } catch {
    return null;
  }
};
const seenText = (page: Page) => page.evaluate(() => [document.body?.textContent ?? '', ...[...document.querySelectorAll<HTMLInputElement>('input:not([type=password]), textarea')].map((e) => e.value)].join('\n').toLowerCase());

export async function lookLive(a: { origin: string; cookie: { name: string; value: string } | null; url: string; /** What the item has now. */ state?: Record<string, unknown> }): Promise<Live> {
  const b = await getBrowser();
  const ctx = await b.newContext({ viewport: { width: 1280, height: 860 } });
  try {
    if (a.cookie) await ctx.addCookies([{ name: a.cookie.name, value: a.cookie.value, url: a.origin }]);
    let reads = 0;
    let shown: string | null = null; // not null: the change is on
    let marked = 0;
    let wrote: Map<string, object> | null = null; // not null: two states are being tried; what the page would have written, by address
    const asksOf = (r: Request) => /^(fetch|xhr)$/.test(r.resourceType()) && /^(GET|HEAD)$/.test(r.method()) && !/\/(_upa|api\/canvas|api\/canvas-origin)\//.test(new URL(r.url()).pathname);
    await ctx.route('**/*', async (route) => {
      const r = route.request();
      if (r.method() === 'OPTIONS') return route.continue();
      if (r.method() !== 'GET' && r.method() !== 'HEAD') {
        // Nothing is written anywhere (the page's own state: holdState).
        if (wrote) {
          // Its own data as it would be then, and the news of it: the longer way round.
          const body = json(r.postData());
          if (body) wrote.set(new URL(r.url()).pathname, body);
          setTimeout(() => wrote && void page.evaluate(() => (window as any).UPA?.live?.tell()).catch(() => {}), 60);
        }
        return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ ok: true }) });
      }
      if (!asksOf(r)) return route.continue();
      reads++;
      const written = wrote?.get(new URL(r.url()).pathname);
      if (written) {
        try {
          const res = await route.fetch();
          const was = json(await res.text());
          return await route.fulfill({ response: res, ...(was ? { body: JSON.stringify({ ...was, ...written }) } : {}) });
        } catch {
          return route.continue().catch(() => {});
        }
      }
      if (shown === null) return route.continue();
      try {
        const res = await route.fetch();
        const text = await res.text();
        let j: unknown;
        try {
          j = JSON.parse(text);
        } catch {
          return await route.fulfill({ response: res }); // not such data: as it is, without asking twice
        }
        marked += mark(j, shown);
        await route.fulfill({ response: res, body: JSON.stringify(j) });
      } catch {
        await route.continue().catch(() => {});
      }
    });
    await holdState(ctx, a.state);
    const page = await ctx.newPage();
    // What the page asked for since the last fresh(), and which of it has its answer: a read counts only once that is
    // there (and marked), however slow it is. By address: one that is asked again and again has answered once.
    let asked = new Map<Request, string>();
    let waiting = new Set<string>();
    let answered = new Set<string>();
    let movedAt = Date.now(); // the last time one more was asked or answered
    const fresh = () => ((asked = new Map()), (waiting = new Set()), (answered = new Set()), (movedAt = Date.now()));
    page.on('request', (r) => {
      if (!asksOf(r)) return;
      const at = new URL(r.url()).pathname + new URL(r.url()).search.replace(/\d{6,}/g, ''); // without a time against caches
      asked.set(r, at);
      if (!answered.has(at) && !waiting.has(at)) waiting.add(at), (movedAt = Date.now());
    });
    const came = (r: Request) => {
      const at = asked.get(r);
      if (at === undefined || answered.has(at)) return;
      answered.add(at), waiting.delete(at), (movedAt = Date.now());
    };
    page.on('requestfinished', came);
    page.on('requestfailed', came);
    await page.goto(new URL(a.url, a.origin).href, { waitUntil: 'load', timeout: 20_000 });
    await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(400);
    // Its data may still be on its way: what is not drawn yet can't be seen to change.
    for (const end = Date.now() + SLOW; Date.now() < end && (waiting.size || Date.now() - movedAt < 400); ) await page.waitForTimeout(60);
    const has = await page.evaluate(() => {
      const w = window as any;
      const on = (e: Element) => !!e.getClientRects().length;
      return {
        onData: w.UPA?.live?.onData,
        state: w.UPA?.live?.state,
        shown: JSON.parse(JSON.stringify(w.UPA?.live?.shown ?? {})),
        form: !!document.querySelector('form[method="post" i]'),
        controls: [...document.querySelectorAll('button, select, textarea, input:not([type=hidden]), [role=button], [role=tab], a[href^="#"]')].some(on),
      };
    });
    const out: Live = { data: 'not applicable', state: 'not applicable' };
    const problems: string[] = [];
    if (reads || has.form) {
      const listens = has.onData === true;
      shown = await seenText(page);
      let there = false;
      if (listens) {
        fresh();
        await page.evaluate(() => (window as any).UPA.live.tell());
        const from = Date.now();
        // Until it shows the word; given up 2.5 s after it asked for nothing, or after the last answer came; and at the end.
        for (const end = from + SLOW; ; await page.waitForTimeout(60)) {
          if (marked && (there = (await seenText(page)).includes(WORD))) break;
          const still = Date.now() - movedAt;
          if (!waiting.size && still > (asked.size && !marked ? 500 : 2500)) break;
          if (Date.now() > end && (!marked || still > 2500 || Date.now() > end + 2500)) break;
        }
        if (!marked) there = asked.size > 0 && !waiting.size; // all of it was looked at, and nothing in it is on the page
      }
      out.data = there ? 'ok' : 'missing';
      if (!listens) problems.push(`a change Kriya makes in its data does not show in the open app: it doesn’t listen. ${DATA_FIX}`);
      else if (!there) problems.push(!asked.size ? `its UPA.onData function does not ask for the data again. ${DATA_FIX}` : !marked ? `its data did not answer within ${SLOW / 1000} seconds after a change, so nobody can see whether the page draws it. Answer at once with what is there and work out the rest behind it` : `its UPA.onData function loads the data but the page doesn’t show what changed. ${DATA_FIX}`);
      else if (!marked) out.note = 'it asks for its data again; there was nothing in it yet to see it drawn';
      shown = null;
    }
    if (has.controls) {
      const reports = has.shown && Object.keys(has.shown).length > 0;
      out.state = has.state && reports ? 'ok' : 'missing';
      if (out.state === 'missing') problems.push(`Kriya can’t ${!has.state && !reports ? 'set or read' : has.state ? 'read' : 'set'} what it shows: ${STATE_FIX}`);
    }
    // Last, for it changes what this page shows: two quick states, there and back.
    const other = has.state ? another(has.shown) : null;
    if (other) {
      const sent = () => page.evaluate(() => (window as any).UPA.live.trial.sent() as number);
      const during = async (ms: number) => {
        const from = await sent();
        await page.waitForTimeout(ms);
        return (await sent()) - from;
      };
      // On a busy machine its answers to the two can fall together, and that round ends by itself: a page that answered at
      // all is tried again. One that answers nothing (as it should be) is done after the first.
      let told = 0;
      for (let tries = 0; tries < 3 && told < 2; tries++) {
        wrote = new Map();
        await page.evaluate((l) => (window as any).UPA.live.trial.start(l), [other, has.shown]);
        await page.waitForTimeout(1000);
        told = await during(1200);
        if (!(await sent())) break;
      }
      if (told >= 2) {
        // A clock or an animation sends by itself, also when nothing comes back.
        await page.evaluate(() => (window as any).UPA.live.trial.silence());
        wrote = null;
        await page.waitForTimeout(700);
        if ((await during(1200)) <= told / 2) {
          out.rounds = 'endless';
          problems.push(`it goes round for ever after two quick changes (Next, Next), because it answers a state with a state. ${ROUNDS_FIX}`);
        }
      }
      wrote = null;
    }
    if (problems.length) out.problem = problems.join('. Also: ');
    return out;
  } finally {
    await ctx.close().catch(() => {});
  }
}
