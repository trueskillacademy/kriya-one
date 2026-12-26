import type { Page, Route } from 'playwright-core';
import { getBrowser } from './review.ts';

// Is an app live, both ways (docs/UNIVERSE.md, "Live apps")? A new app has to be before it counts as done:
//   data   what Kriya changes in its data shows in the open app by itself (UPA.onData)
//   state  Kriya can set what it shows and read it (UPA.onState, UPA.setState)
// The check only looks. Everything the page would write is stopped in the browser, so an owner's data stays as it is: the
// "change" is a word put into the app's own answer on its way to the page, and it has to appear on the page.

type Part = 'ok' | 'missing' | 'not applicable';
export interface Live {
  data: Part;
  state: Part;
  /** What is missing and how to put it right, for the one who builds it. */
  problem?: string;
  note?: string;
}

const WORD = 'zqlive';
const DATA_FIX = 'load the data in one function that draws it in place, and register it: UPA.onData(load)';
const STATE_FIX = 'UPA.onState((s) => show the view in s) and UPA.setState({…what is shown: view, filter, selection}) once at the start and whenever the person changes it';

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
const seenText = (page: Page) => page.evaluate(() => [document.body?.textContent ?? '', ...[...document.querySelectorAll<HTMLInputElement>('input:not([type=password]), textarea')].map((e) => e.value)].join('\n').toLowerCase());

export async function lookLive(a: { origin: string; cookie: { name: string; value: string } | null; url: string }): Promise<Live> {
  const b = await getBrowser();
  const ctx = await b.newContext({ viewport: { width: 1280, height: 860 } });
  try {
    if (a.cookie) await ctx.addCookies([{ name: a.cookie.name, value: a.cookie.value, url: a.origin }]);
    let reads: string[] = [];
    let shown: string | null = null; // not null: the change is on
    let marked = 0;
    const asksOf = (r: Route) => /^(fetch|xhr)$/.test(r.request().resourceType()) && !/\/(_upa|api\/canvas|api\/canvas-origin)\//.test(new URL(r.request().url()).pathname);
    await ctx.route('**/*', async (route) => {
      const r = route.request();
      if (r.method() === 'OPTIONS') return route.continue();
      if (r.method() !== 'GET' && r.method() !== 'HEAD') {
        // Nothing is written anywhere. The page's own state is answered as if it was kept.
        let state = {};
        if (/\/api\/canvas\/[\w-]+\/state$/.test(new URL(r.url()).pathname)) state = r.postDataJSON()?.state ?? {};
        return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ ok: true, state }) });
      }
      if (!asksOf(route)) return route.continue();
      reads.push(new URL(r.url()).pathname);
      if (shown === null) return route.continue();
      try {
        const res = await route.fetch();
        const text = await res.text();
        const j = JSON.parse(text);
        marked += mark(j, shown);
        await route.fulfill({ response: res, body: JSON.stringify(j) });
      } catch {
        await route.continue().catch(() => {});
      }
    });
    const page = await ctx.newPage();
    await page.goto(new URL(a.url, a.origin).href, { waitUntil: 'load', timeout: 20_000 });
    await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(400);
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
    if (reads.length || has.form) {
      const listens = has.onData === true;
      shown = await seenText(page);
      const from = reads.length;
      let there = false;
      if (listens) {
        await page.evaluate(() => (window as any).UPA.live.tell());
        for (const end = Date.now() + 2500; !there && Date.now() < end; await page.waitForTimeout(60)) there = reads.length > from && (marked ? (await seenText(page)).includes(WORD) : reads.length > from);
      }
      out.data = there ? 'ok' : 'missing';
      if (!listens) problems.push(`a change Kriya makes in its data does not show in the open app: it doesn’t listen. ${DATA_FIX}`);
      else if (!there) problems.push(reads.length === from ? `its UPA.onData function does not ask for the data again. ${DATA_FIX}` : `its UPA.onData function loads the data but the page doesn’t show what changed. ${DATA_FIX}`);
      else if (!marked) out.note = 'it asks for its data again; there was nothing in it yet to see it drawn';
      shown = null;
    }
    if (has.controls) {
      const reports = has.shown && Object.keys(has.shown).length > 0;
      out.state = has.state && reports ? 'ok' : 'missing';
      if (out.state === 'missing') problems.push(`Kriya can’t ${!has.state && !reports ? 'set or read' : has.state ? 'read' : 'set'} what it shows: ${STATE_FIX}`);
    }
    if (problems.length) out.problem = problems.join('. Also: ');
    return out;
  } finally {
    await ctx.close().catch(() => {});
  }
}
