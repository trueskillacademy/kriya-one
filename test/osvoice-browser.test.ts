import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { launchChromium } from './fixtures.ts';
import { fakeDesk } from './universe-fake.ts';

// OSVOICE2: Play again on a message, and the updates that wait (what Kriya said by herself), in the OS view: Kriya's window
// on the stand-in desk (fixtures/kriya-stub.html), with the server's own list and claims (server/updates.ts), a stand-in
// microphone, and a voice of silence whose words are counted. OSVOICE_SHOTS=<folder>: pictures, light and dark.

const SHOTS = process.env.OSVOICE_SHOTS;
const wav = (secs: number) => {
  const n = Math.round(8000 * secs) * 2;
  const b = Buffer.alloc(44 + n);
  b.write('RIFF', 0), b.writeUInt32LE(36 + n, 4), b.write('WAVEfmt ', 8), b.writeUInt32LE(16, 16), b.writeUInt16LE(1, 20), b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24), b.writeUInt32LE(16000, 28), b.writeUInt16LE(2, 32), b.writeUInt16LE(16, 34), b.write('data', 36), b.writeUInt32LE(n, 40);
  return b;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Kriya’s voice in the OS view', () => {
  let browser: Browser;
  let d: Awaited<ReturnType<typeof fakeDesk>>;
  let up: typeof import('../server/updates.ts');
  let ctx: BrowserContext;
  let p: Page;
  let said: string[] = []; // what the voice was asked for
  let secs = 0.3; // how long a line lasts
  let words = 'hello there';
  let n = 0;
  const errors: string[] = [];
  before(async () => {
    [d, browser] = await Promise.all([fakeDesk(async () => 'Done.'), launchChromium({ mic: true })]);
    up = await import('../server/updates.ts');
    const read = async (q: any) => {
      let b = '';
      for await (const c of q) b += c;
      return JSON.parse(b || '{}');
    };
    // As server/http.ts has them.
    d.extra.route = async (q, r, url) => {
      if (!url.pathname.startsWith('/api/voice/updates')) return false;
      const b = await read(q);
      const out = url.pathname.endsWith('/ack') ? { cleared: up.clearUpdates(b.all ? 'all' : b.ids) }
        : !url.pathname.endsWith('/claim') ? { updates: up.pendingUpdates() }
        : b.release ? (up.releaseUpdates(b.ids, b.client), {})
        : ((busy) => ({ ids: busy ? [] : up.claimUpdates(b.ids, b.client, Date.now(), up.CLAIM_MS, !!b.exclusive), ...(busy ? { busy } : {}) }))(!!b.exclusive && up.otherClaim(b.client));
      r.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
      return true;
    };
  });
  after(async () => {
    await browser?.close().catch(() => {});
    await d?.close();
  });
  const add = (text: string, o: object = {}) => {
    const id = `u${++n}`;
    up.addUpdate({ id, ts: new Date().toISOString(), title: 'Kriya', text, detail: '', kind: 'worker', source: `Worker “${id}” finished`, approvals: [], ...o } as any);
    return id;
  };
  const left = () => up.pendingUpdates().map((u) => u.text);
  const until = async (f: () => unknown, what: string, ms = 8000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(30)) if (await Promise.resolve(f()).catch(() => false)) return;
    assert.fail(`never: ${what}\nsaid: ${said}\nleft: ${left()}\nThe window: ${await p.locator('#kriya').innerText().catch(() => '?')}`);
  };
  const open = async ({ q = '', focus = true, silent = false, store = {}, more = {}, keep = false }: any = {}) => {
    if (!keep) await ctx?.close();
    const c: BrowserContext = keep ? ctx : await browser.newContext({ permissions: ['microphone'], viewport: q.includes('phone') ? { width: 390, height: 844 } : { width: 1280, height: 720 }, reducedMotion: 'reduce', ...more });
    ctx = c;
    if (!keep) {
      c.setDefaultTimeout(6000);
      await c.addInitScript(([f, s, still]: any) => {
        const w = window as any;
        w.__focus = f;
        Document.prototype.hasFocus = () => w.__focus;
        for (const [k, v] of Object.entries(s)) localStorage.getItem(k) ?? localStorage.setItem(k, v as string);
        w.__chimes = 0;
        addEventListener('upa:chime', () => w.__chimes++);
        if (!still) return;
        // A browser that plays nothing before a press (to Chromium, Playwright's own calls are one).
        let pressed = false;
        for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, () => (pressed = true), true);
        const play = HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play = function () {
          return pressed ? play.call(this) : Promise.reject(new DOMException('no gesture yet', 'NotAllowedError'));
        };
      }, [focus, { 'kriya-os-window': JSON.stringify({ form: 'right' }), 'kriya-os-talk': JSON.stringify({ way: 'press' }), ...store }, silent]);
      await c.route('**/api/voice/status', (r) => r.fulfill({ json: { engine: 'native', asr: true, tts: true } }));
      await c.route('**/api/voice/transcribe', (r) => r.fulfill({ json: { text: words } }));
      await c.route('**/api/voice/tts**', (r) => (said.push(JSON.parse(r.request().postData() ?? '{}').text), r.fulfill({ contentType: 'audio/wav', headers: { 'x-tts-parts': '1' }, body: wav(secs) })));
      // The state has them too (server/http.ts), for a page that opens later.
      await c.route('**/api/state', async (r) => {
        const a = await r.fetch();
        await r.fulfill({ response: a, json: { ...(await a.json()), updates: up.pendingUpdates() } });
      });
    }
    const page = await c.newPage();
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${d.base}/kriya-stub${q}`);
    await page.waitForFunction(() => (window as any).ready);
    await page.locator('#kriya textarea').first().waitFor({ state: 'attached' });
    await page.waitForFunction(async () => (await import('/ui/universe/kriya/talknow.js' as any)).talkNow()?.feed.loaded);
    p = page;
    return page;
  };
  beforeEach(async () => {
    await d.universe.stop();
    d.universe._test.crash();
    d.kriya.reset();
    d.play(async () => 'Done.');
    d.store.resetChat([]);
    up.clearUpdates('all');
    [said, secs, words] = [[], 0.3, 'hello there'];
  });
  const focus = (on: boolean, page = p) => page.evaluate((f) => ((window as any).__focus = f, dispatchEvent(new Event(f ? 'focus' : 'blur'))), on);
  const pill = (page = p, at = '#kriya') => page.locator(`${at} .k-upd`);
  const pillSays = (t: string, page = p) => until(async () => (await pill(page).locator('.play').innerText()).trim() === t, `the pill: ${t}`);
  const gone = (page = p) => until(() => pill(page).isHidden(), 'no pill');
  const shot = async (name: string) => {
    if (!SHOTS) return;
    for (const theme of ['light', 'dark']) {
      await p.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
      await sleep(80);
      await p.screenshot({ path: `${SHOTS}/${name}-${theme}.png` });
    }
    await p.evaluate(() => (document.documentElement.dataset.theme = 'light'));
  };
  const quiet = { focus: false }; // nothing is read by itself

  // ---------------------------------------------------------------- Play again
  const talk3 = () => {
    d.store.postChat('assistant', 'The table is filled in, and **North** leads.', { say: 'The table is filled in.' });
    d.store.postChat('assistant', 'No voice for this one.');
    d.store.postChat('assistant', 'I look at the numbers first.', { progress: true });
  };
  const again = (i: number, at = '#kriya') => p.locator(`${at} .k-kri`).nth(i).locator('button.replay');

  test('Play again: only where something was said; plays, is pressed meanwhile, and stops', async () => {
    talk3();
    await open(quiet);
    assert.deepEqual(await p.locator('#kriya .k-kri').evaluateAll((l) => l.map((x) => x.querySelectorAll('button.replay').length)), [1, 0, 1]);
    assert.deepEqual([await again(0).getAttribute('aria-label'), await again(0).getAttribute('title'), await again(0).getAttribute('aria-pressed')], ['Play again', 'Play again', 'false']);
    secs = 5;
    await again(0).click();
    await until(() => said.length === 1, 'said');
    assert.equal(said[0], 'The table is filled in.');
    await p.locator('#kriya[data-voice="speaking"]').waitFor();
    assert.deepEqual([await again(0).getAttribute('aria-pressed'), await again(0).getAttribute('title')], ['true', 'Stop']);
    await shot('desktop-play-again');
    await again(0).click();
    await until(async () => (await again(0).getAttribute('aria-pressed')) === 'false', 'stopped');
    await p.locator('#kriya[data-voice="ready"]').waitFor();
  });

  test('Play again: another one takes over; only one is pressed; the note is read by its words', async () => {
    talk3();
    await open({ ...quiet, store: { 'kriya-os-talk': JSON.stringify({ way: 'press', aloud: false }) } }); // “Read replies aloud” off: the button works
    secs = 5;
    await again(0).click();
    await until(() => said.length === 1, 'the first');
    secs = 0.3;
    await again(2).click();
    await until(() => said.length === 2, 'the second');
    assert.equal(said[1], 'I look at the numbers first.');
    assert.equal(await again(0).getAttribute('aria-pressed'), 'false');
    await until(async () => (await again(2).getAttribute('aria-pressed')) === 'false', 'over by itself');
  });

  test('Play again is there in every shape of the window', async () => {
    d.store.postChat('assistant', 'The table is filled in.', { say: 'The table is filled in.' });
    await open(quiet);
    for (const form of ['left', 'right', 'float', 'full', 'mini']) {
      if (form === 'full') await p.click('.k-full-btn');
      else {
        if (await p.locator('#kriya[data-form="full"]').count()) await p.click('.k-full-btn');
        await p.click(`button[data-form="${form}"]`);
      }
      if (form === 'mini') await p.locator('.k-mini > .k-orb').focus(), await p.evaluate(() => (window as any).kriya.focusInput());
      const b = p.locator('#kriya button.replay');
      await until(() => b.isVisible(), form);
      const before = said.length;
      await b.click();
      await until(() => said.length === before + 1, `said in ${form}`);
      await until(async () => (await b.getAttribute('aria-pressed')) === 'false', `over in ${form}`);
    }
  });

  // ---------------------------------------------------------------- the updates that wait
  test('the pill counts; Play reads them in order with a chime; Stop in the middle: the rest stays', async () => {
    add('The report is ready.');
    await open(quiet);
    await pillSays('1 update');
    add('The photos are sorted.'), add('The backup is done.');
    add('The browser needs you.', { kind: 'handoff' });
    await pillSays('3 updates');
    await shot('desktop-pill');
    await sleep(1800);
    assert.deepEqual(said, [], 'not in focus: they wait');
    secs = 1.2;
    await pill().locator('.play').click();
    await until(() => said.length === 1, 'the first');
    await pillSays('Stop · 3 updates');
    await shot('desktop-pill-reads');
    await until(() => said.length === 2, 'the second');
    assert.deepEqual(said, ['The report is ready.', 'The photos are sorted.']);
    assert.equal(await p.evaluate(() => (window as any).__chimes), 2);
    await sleep(250);
    await pill().locator('.play').click();
    await pillSays('2 updates');
    await sleep(1500);
    assert.equal(said.length, 2);
    assert.deepEqual(left(), ['The photos are sorted.', 'The backup is done.', 'The browser needs you.']);
    secs = 0.2;
    await pill().locator('.play').press('Enter'); // by the keyboard
    await gone();
    assert.deepEqual(left(), ['The browser needs you.']);
  });

  test('Dismiss: gone everywhere, nothing is said; dismissed on another device: gone here', async () => {
    add('One.'), add('Two.');
    const a = await open(quiet);
    const b = await open({ keep: true });
    await pillSays('2 updates', a), await pillSays('2 updates', b);
    await pill(b).locator('[aria-label="Dismiss the updates"]').click();
    await gone(a), await gone(b);
    assert.deepEqual([left(), said], [[], []]);
    add('Three.'), add('Four.');
    await pillSays('2 updates', a);
    up.clearUpdates([up.pendingUpdates()[0]!.id]); // the phone
    await pillSays('1 update', a);
  });

  test('Dismiss while they are read: the voice stops at once, and none of them is counted as played', async () => {
    add('One.'), add('Two.');
    await open(quiet);
    await pillSays('2 updates');
    secs = 6;
    await pill().locator('.play').click();
    await until(() => p.evaluate(async () => (await import('/ui/voice.js' as any)).isSpeaking()), 'it speaks');
    await pill().locator('[aria-label="Dismiss the updates"]').click();
    await gone();
    await until(() => p.evaluate(async () => !(await import('/ui/voice.js' as any)).isSpeaking()), 'quiet', 1000);
    await sleep(1200);
    assert.deepEqual([said, left()], [['One.'], []]);
    // The next one is read again as always.
    secs = 0.2;
    add('Three.');
    await pillSays('1 update');
    await pill().locator('.play').click();
    await gone();
    assert.deepEqual(said, ['One.', 'Three.']);
  });

  test('in focus a new one is read by itself, once, also with two windows; read in one, gone in both', async () => {
    const a = await open();
    const b = await open({ keep: true });
    add('The report is ready.');
    await until(() => said.length === 1, 'said');
    await gone(a), await gone(b);
    await sleep(1500);
    assert.deepEqual([said, left()], [['The report is ready.'], []]);
  });

  test('another window has them: Play says so, and nothing is said twice', async () => {
    const id = add('The report is ready.');
    up.claimUpdates([id], 'another');
    await open(quiet);
    await pill().locator('.play').click();
    await until(async () => (await p.evaluate(() => (window as any).desk.toasts.join())).includes('reading them now'), 'told');
    assert.deepEqual([said, left()], [[], ['The report is ready.']]);
  });

  test('back in focus they are read; the old ones only wait', async () => {
    await open(quiet);
    add('From this morning.', { ts: new Date(Date.now() - 7 * 3600_000).toISOString() });
    add('New.');
    await pillSays('2 updates');
    await focus(true);
    await until(() => said.length === 1, 'said');
    await pillSays('1 update');
    await sleep(1200);
    assert.deepEqual([said, left()], [['New.'], ['From this morning.']]);
  });

  test('both switches, with Classic’s stored choice; “Read replies aloud” off: nothing by itself', async () => {
    await open({ store: { 'upa.updatesAloud': '0' } });
    add('One.');
    await pillSays('1 update');
    await sleep(1800);
    assert.deepEqual(said, []);
    await p.click('.k-gear');
    const [focusSw, autoSw, aloud] = ['data-updates-aloud', 'data-updates-auto', 'data-aloud'].map((s) => p.locator(`.kw-pop [${s}]`));
    assert.match(await focusSw!.innerText(), /^Read updates aloud when this window is in focus/);
    assert.match(await autoSw!.innerText(), /^Auto-play spoken updates/);
    assert.deepEqual([await focusSw!.getAttribute('aria-checked'), await autoSw!.getAttribute('aria-checked')], ['false', 'false']);
    await shot('desktop-switches');
    await focusSw!.click();
    await until(() => said.length === 1, 'read once it is on');
    assert.equal(await p.evaluate(() => localStorage.getItem('upa.updatesAloud')), '1');
    await gone();
    // Not in focus: only with auto-play.
    await focus(false);
    add('Two.');
    await pillSays('1 update');
    await sleep(1800);
    assert.equal(said.length, 1);
    await autoSw!.click();
    await until(() => said.length === 2, 'auto-play');
    assert.equal(await p.evaluate(() => localStorage.getItem('upa.autoPlayUpdates')), '1');
    await gone();
    await aloud!.click();
    assert.match(await focusSw!.innerText(), /is off, so nothing is read/);
    add('Three.');
    await pillSays('1 update');
    await sleep(1800);
    assert.equal(said.length, 2, 'replies are not read aloud, so nothing is');
    await p.keyboard.press('Escape');
    await pill().locator('.play').click();
    await until(() => said.at(-1) === 'Three.', 'Play still works');
  });

  test('not while one types: read when the line is empty again', async () => {
    await open();
    await p.fill('#kriya textarea', 'half a thought');
    await p.focus('#kriya textarea');
    add('One.');
    await pillSays('1 update');
    await sleep(2500);
    assert.deepEqual(said, []);
    await p.fill('#kriya textarea', '');
    await until(() => said.length === 1, 'said after it');
  });

  test('not while one talks: a take stops it, the answer comes first, then with auto-play the rest goes on', async () => {
    await open({ store: { 'upa.autoPlayUpdates': '1' } });
    let answer!: () => void;
    d.play(async () => (await new Promise<void>((r) => (answer = r)), 'SAY: Here is your answer.\nHere it is.'));
    secs = 4;
    add('One.');
    await until(() => said.length === 1, 'the update');
    await sleep(500);
    await p.click('#kriya .k-ask .k-orb'); // press to start
    await p.locator('#kriya[data-voice="recording"]').waitFor();
    secs = 0.3;
    await sleep(1800);
    assert.deepEqual([said.length, left()], [1, ['One.']], 'quiet while it records');
    await p.click('#kriya .k-ask .k-orb');
    await until(() => !!answer, 'Kriya works on it');
    await sleep(2500);
    assert.equal(said.length, 1, 'the answer is on its way');
    answer();
    await until(() => said.length === 3, 'both');
    assert.deepEqual(said, ['One.', 'Here is your answer.', 'One.']);
    await gone();
  });

  test('typed to Kriya while they are read: quiet until the answer is there; without auto-play the rest waits', async () => {
    await open();
    secs = 4;
    add('One.'), add('Two.');
    await until(() => said.length === 1, 'the update');
    await sleep(400);
    await p.fill('#kriya textarea', 'What is new?');
    await p.press('#kriya textarea', 'Enter');
    await until(() => p.locator('#kriya .k-kri', { hasText: 'Done.' }).count(), 'the answer');
    await sleep(2500);
    assert.deepEqual([said, left()], [['One.'], ['One.', 'Two.']]);
    await pillSays('2 updates');
  });

  test('hands-free: Kriya does not hear the updates, and listens again after them', async () => {
    await open({ store: { 'kriya-os-talk': JSON.stringify({ way: 'hands', open: true }) } });
    const state = (s: string) => p.locator(`#kriya[data-voice="${s}"]`).waitFor({ timeout: 12_000 });
    if (await p.locator('#kriya[data-voice="muted"]').count()) await p.click('#kriya .k-ask .k-orb');
    await state('listening');
    secs = 1.5;
    add('One.');
    await until(() => said.length === 1, 'said');
    await state('speaking');
    await state('listening');
    await gone();
    await sleep(600);
    assert.equal(d.kriya.turns.length, 0, 'it heard nothing');
  });

  test('no sound before the first press: it says so, waits, and reads after the press', async () => {
    await open({ silent: true });
    add('One.');
    await until(async () => (await p.evaluate(() => (window as any).desk.toasts.join())).includes('plays audio only after a tap'), 'told');
    await pillSays('1 update');
    assert.match((await pill().getAttribute('title'))!, /^Tap or press a key/);
    assert.deepEqual(left(), ['One.']);
    await p.mouse.click(400, 300);
    await gone();
    assert.deepEqual(left(), []);
  });

  test('the window small, or only the icon: the pill is there, beside it on the side with room', async () => {
    add('The report is ready.'), add('The photos are sorted.');
    d.store.postChat('assistant', 'The table is filled in, and North leads with 420.', { say: 'The table is filled in.' });
    await open(quiet);
    for (const form of ['float', 'mini', 'left']) {
      await p.click(form === 'left' ? '.k-grow' : `button[data-form="${form}"]`);
      if (form === 'left') await p.click('button[data-form="left"]');
      await until(() => pill().isVisible(), form);
      const b = (await pill().boundingBox())!;
      assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.width <= 1280 && b.y + b.height <= 720, `${form} ${JSON.stringify(b)}`);
      if (form === 'mini') {
        const o = (await p.locator('.k-mini > .k-orb').boundingBox())!;
        assert.ok(b.x + b.width <= o.x, 'beside the icon, not on it');
      }
      await shot(`desktop-${form}`);
    }
    await p.click('button[data-form="mini"]');
    await pill().locator('.play').click();
    await gone();
    assert.deepEqual(said, ['The report is ready.', 'The photos are sorted.']);
    assert.ok(await p.locator('.k-bub').isHidden(), 'the icon’s box stays shut');
  });

  test('the clicker plays and stops them, and its repeat button says the last one again', async () => {
    await open(quiet);
    add('One.'), add('Two.');
    await pillSays('2 updates');
    const click = (a: string) => p.evaluate(async (x) => (await import('/ui/clicker.js' as any)).tryClickerAction(x), a);
    secs = 3;
    await click('play-updates');
    await until(() => said.length === 1, 'plays');
    await sleep(400);
    await click('play-updates');
    await pillSays('2 updates');
    secs = 0.3;
    await click('repeat');
    await until(() => said.length === 2, 'again');
    assert.deepEqual([said, left()], [['One.', 'One.'], ['One.', 'Two.']]);
  });

  test('nothing waits: nothing is asked and no timer of its own runs', async () => {
    await open();
    const asked: string[] = [];
    p.on('request', (r) => r.url().includes('/voice/updates') && asked.push(r.url()));
    await p.evaluate(() => {
      const w = window as any;
      w.__t = [];
      for (const k of ['setTimeout', 'setInterval'] as const) {
        const f = window[k] as any;
        (window as any)[k] = (...a: any[]) => (/voiceupdates|kriya\/updates/.test(new Error().stack ?? '') && w.__t.push(k), f.apply(window, a));
      }
    });
    await sleep(2500);
    assert.deepEqual([asked, await p.evaluate(() => (window as any).__t)], [[], []]);
    // One that waits because somebody types starts none either.
    await p.fill('#kriya textarea', 'half a thought');
    await p.focus('#kriya textarea');
    add('One.');
    await pillSays('1 update');
    await sleep(500);
    await p.evaluate(() => ((window as any).__t.length = 0));
    await sleep(2500);
    assert.deepEqual(await p.evaluate(() => (window as any).__t), []);
  });

  // ---------------------------------------------------------------- the phone
  test('on a phone: the pill and Play again in the chat, 44 px for a finger', async () => {
    talk3();
    add('The report is ready.'), add('The photos are sorted.');
    await open({ ...quiet, q: '?phone' });
    await pillSays('2 updates');
    for (const l of [again(0), again(2), pill().locator('.play'), pill().locator('.icon-btn')]) {
      const b = (await l.boundingBox())!;
      assert.ok(b.width >= 44 && b.height >= 44 && b.x >= 0 && b.x + b.width <= 390, JSON.stringify(b));
    }
    await shot('phone-chat');
    await again(0).click();
    await until(() => said.length === 1, 'said again');
    await until(async () => (await again(0).getAttribute('aria-pressed')) === 'false', 'over');
    await pill().locator('.play').click();
    await gone();
    assert.deepEqual(said.slice(1), ['The report is ready.', 'The photos are sorted.']);
  });

  test('on a phone, over the desktop: in the line above the tabs; beside what Kriya does it is the number', async () => {
    add('The report is ready.'), add('The photos are sorted.');
    await open({ ...quiet, q: '?phone' });
    await p.click('#t-d');
    const s = pill(p, '#strip');
    await until(() => s.isVisible(), 'the pill');
    assert.equal((await s.locator('.play').innerText()).trim(), '2 updates');
    await shot('phone-desktop');
    let answer!: () => void;
    d.play(async () => (await new Promise<void>((r) => (answer = r)), 'Done.'));
    await p.evaluate(async () => (await import('/ui/universe/kriya/talknow.js' as any)).talkNow().say('Look at this'));
    await p.locator('#strip .stop').waitFor();
    await until(async () => (await s.locator('.play').innerText()).trim() === '2', 'only the number');
    for (const l of [s.locator('.play'), p.locator('#strip .stop')]) {
      const b = (await l.boundingBox())!;
      assert.ok(b.width >= 44 && b.height >= 44 && b.x + b.width <= 390, JSON.stringify(b));
    }
    await shot('phone-desktop-works');
    await until(() => !!answer, 'at work');
    answer();
    await until(async () => (await s.locator('[aria-label="Dismiss the updates"]').count()) === 1, 'whole again', 12_000);
    await s.locator('[aria-label="Dismiss the updates"]').click();
    await until(() => p.locator('#strip').isHidden(), 'no line');
    assert.deepEqual([said, left()], [[], []]);
  });

  test('no errors in the page', () => assert.deepEqual(errors, []));
});
