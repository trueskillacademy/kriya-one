import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { agentPorts, freePort, inFrame, tmpDir, untokened } from './harness.ts';

// The clicker's ▲ ▼ (PageUp / PageDown) in review mode scroll the reviewed page instead of switching items (headless
// Chromium): a long page that scrolls its document, and a full-height app whose inner element scrolls. At the bottom
// another ▼ stays on the item; Alt PageDown and the review controls switch items; outside review mode ▼ still switches.
// The review layer (clicker-map.js): a double or long press of ▼ / ▲ scrolls half a page; so a single press there acts
// after the double-press window, while outside review mode it acts at once.
// Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-reviewscroll-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'review-scroll-token';

let server: ChildProcess;
let browser: Browser;
let page: Page;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 10_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v as NonNullable<T>;
    } catch (e) {
      last = e;
    }
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${(last as Error).message}` : ''}`);
}
const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return (await r.json()) as any;
};
const reviewing = () => page.evaluate(() => document.body.classList.contains('review'));
const frameSrc = async () => untokened(await page.locator('iframe.frame').getAttribute('src'));
/** The item page's scroll positions: the document's, and its <main>'s. */
const pos = async () =>
  (await inFrame(page)).evaluate(() => {
    const w = window;
    const main = w.document.querySelector('main');
    const se = w.document.scrollingElement!;
    return { y: Math.round(w.scrollY), maxY: se.scrollHeight - se.clientHeight, main: Math.round(main?.scrollTop ?? 0), maxMain: main ? main.scrollHeight - main.clientHeight : 0, h: w.innerHeight };
  });
/** Wait for a smooth scroll to settle (after the review layer's double-press window). */
async function settled() {
  await sleep(400);
  let prev = JSON.stringify(await pos());
  for (;;) {
    await sleep(150);
    const now = JSON.stringify(await pos());
    if (now === prev) return JSON.parse(now) as Awaited<ReturnType<typeof pos>>;
    prev = now;
  }
}

const rows = (n: number) => Array.from({ length: n }, (_, i) => `<p style="height:120px;margin:0;border-bottom:1px solid #ccc">Row ${i + 1}</p>`).join('');
const LONG = `<!doctype html><html><head><meta charset="utf-8"><title>Long</title></head><body style="margin:0"><h1 id="t">Long page</h1>${rows(40)}</body></html>`;
// A full-height app: the document fits the window, <main> scrolls.
const APP = `<!doctype html><html><head><meta charset="utf-8"><title>App</title><style>html,body{height:100%;margin:0;overflow:hidden}
body{display:flex;flex-direction:column}header{height:60px;flex:none}nav{position:absolute;left:0;top:60px;width:120px;height:200px;overflow:auto}
nav div{height:600px}main{flex:1;overflow:auto;margin-left:120px}</style></head>
<body><header id="t">App</header><nav><div>small scroller</div></nav><main>${rows(40)}</main></body></html>`;

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  fs.writeFileSync(path.join(HOME, 'state', 'chat.jsonl'), JSON.stringify({ id: 'm-seed', ts: new Date().toISOString(), role: 'assistant', text: 'Two pages on your canvas.' }) + '\n');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_')));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-rstest-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(BASE);
  await page.waitForSelector('#messages .msg', { state: 'attached' });
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  spawnSync('tmux', ['-L', `upa-rstest-${PORT}`, 'kill-server']);
});

describe('the clicker scrolls the page in review mode', { skip }, () => {
  let long = '';
  let app = '';
  const srcOf = async (id: string) => (await (await fetch(`${BASE}/api/canvas/${id}`)).json()).url as string;

  test('outside review mode ▼ switches items; in review mode ▲ ▼ scroll a long page and never switch', { timeout: 60_000 }, async () => {
    long = (await agent('canvas_show', { title: 'Long', html: LONG })).item_id;
    app = (await agent('canvas_show', { title: 'App', html: APP })).item_id;
    const longSrc = await srcOf(long);
    const appSrc = await srcOf(app);
    await until('the app item', async () => (await frameSrc()) === appSrc);

    // Outside review mode: PageDown is the clicker's "next canvas tab", as before.
    await page.keyboard.press('PageDown');
    await until('PageDown switched to the other item', async () => (await frameSrc()) === longSrc);
    await page.keyboard.press('PageDown');
    await until('and back', async () => (await frameSrc()) === appSrc);

    await agent('review_mode', { on: true, item_id: long });
    await until('review mode on the long page', async () => (await reviewing()) && (await frameSrc()) === longSrc);
    await until('the page loaded', () => page.frameLocator('iframe.frame').locator('#t').count());
    assert.equal((await pos()).y, 0);

    await page.keyboard.press('PageDown');
    const p1 = await settled();
    assert.ok(Math.abs(p1.y - Math.round(p1.h * 0.8)) <= 2, `PageDown scrolled 80% of the view (${p1.y} of ${p1.h})`);
    assert.equal(await frameSrc(), longSrc, 'the same item');
    await page.keyboard.press('PageDown');
    const p2 = await settled();
    assert.ok(p2.y > p1.y, 'again further down');
    await page.keyboard.press('PageUp');
    await settled();
    await page.keyboard.press('PageUp');
    assert.equal((await settled()).y, 0, 'PageUp scrolls back to the top');

    // To the bottom, then more: still the long page, with a nudge.
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('PageDown');
      await settled();
    }
    const end = await pos();
    assert.equal(end.y, end.maxY, 'at the bottom');
    await page.keyboard.press('PageDown');
    assert.ok(await page.locator('iframe.frame.bump-down').count(), 'the end-of-page nudge');
    await sleep(500);
    assert.equal(await frameSrc(), longSrc, 'still the long page');
    assert.equal(await reviewing(), true);
    assert.match((await page.locator('#toast').textContent()) ?? '', /End of the page/);
  });

  test('a full-height app scrolls its largest scroller; Alt PageDown and the review controls switch items', { timeout: 60_000 }, async () => {
    const longSrc = await srcOf(long);
    const appSrc = await srcOf(app);
    await page.keyboard.press('Alt+PageDown');
    await until('Alt PageDown switched to the app', async () => (await frameSrc()) === appSrc);
    assert.equal(await reviewing(), true);
    await until('the app loaded', () => page.frameLocator('iframe.frame').locator('main').count());

    await page.keyboard.press('PageDown');
    const p1 = await settled();
    assert.equal(p1.y, 0, 'the document does not scroll');
    assert.ok(p1.main > 300, `<main> scrolled (${p1.main})`);
    const nav = await (await inFrame(page)).evaluate(() => document.querySelector('nav')!.scrollTop);
    assert.equal(nav, 0, 'not the small scroller');
    await page.keyboard.press('PageUp');
    assert.equal((await settled()).main, 0, 'PageUp scrolls <main> back');
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('PageDown');
      await settled();
    }
    const end = await pos();
    assert.equal(end.main, end.maxMain, 'at the bottom of <main>');
    await page.keyboard.press('PageDown');
    await sleep(400);
    assert.equal(await frameSrc(), appSrc, 'still the app');

    // The bridge does the same for pages the panel can't reach (cross-origin URL items).
    await (await inFrame(page)).evaluate(() => (document.querySelector('main')!.scrollTop = 0));
    const r0 = await page.evaluate(
      () =>
        new Promise<any>((resolve) => {
          const w = document.querySelector<HTMLIFrameElement>('iframe.frame')!.contentWindow!;
          addEventListener('message', function f(e) {
            if (e.data?.id !== 'bridge-test') return;
            removeEventListener('message', f);
            resolve(e.data);
          });
          w.postMessage({ upa: 'scroll', id: 'bridge-test', page: 1 }, '*');
        }),
    );
    await sleep(900);
    const r = { ...r0, main: await (await inFrame(page)).evaluate(() => document.querySelector('main')!.scrollTop) };
    assert.equal(r.end, false);
    assert.ok(r.main > 300, `the bridge scrolled <main> (${r.main})`);

    // The review controls' previous item button.
    await page.click('.review-ctl .rc-prev');
    await until('the button switched back', async () => (await frameSrc()) === longSrc);

    // Out of review mode, PageDown switches items again.
    await agent('review_mode', { on: false });
    await until('review mode off', async () => !(await reviewing()));
    await page.keyboard.press('PageDown');
    await until('PageDown switches items again', async () => (await frameSrc()) === appSrc);
  });

  test('the desk\'s clicker bridge: in review mode ▼ ▲ (talk / cancel there) and the volume keys scroll instead; outside it they keep their meaning', { timeout: 60_000 }, async () => {
    const longSrc = await srcOf(long);
    const bridge = (d: unknown) => page.evaluate(async (d) => (await import('/ui/clicker.js' as any)).fromBridge(d), d);
    const T = Date.now();
    const msg = {
      down: { type: 'action', action: 'talk', code: 'KEY_PAGEDOWN', device: 'presenter', gesture: 'press', held: false, t: T },
      up: { type: 'action', action: 'cancel', code: 'KEY_PAGEUP', device: 'presenter', gesture: 'press', held: false, t: T },
      volDown: { type: 'key', key: 'AudioVolumeDown', code: 'KEY_VOLUMEDOWN', down: true, repeat: false, device: 'presenter', t: T },
      volUp: { type: 'key', key: 'AudioVolumeUp', code: 'KEY_VOLUMEUP', down: true, repeat: false, device: 'presenter', t: T },
    };
    // Takes started (a talk outside review mode), and the master interrupted (a cancel with nothing else to stop).
    await page.evaluate(async () => {
      const w = window as any;
      w.__takes = 0;
      (await import('/ui/voice.js' as any)).onTake((what: string) => what === 'start' && w.__takes++);
    });
    const takes = () => page.evaluate(() => (window as any).__takes as number);
    const top = async () => {
      await (await inFrame(page)).evaluate(() => scrollTo(0, 0));
      return settled();
    };

    await agent('review_mode', { on: true, item_id: long });
    await until('review mode on the long page', async () => (await reviewing()) && (await frameSrc()) === longSrc);
    await until('the page loaded', () => page.frameLocator('iframe.frame').locator('#t').count());
    let p = await top();
    assert.equal(p.y, 0);

    // ▼ (the bridge's talk): 80% of the view down, smoothly; no take.
    await bridge(msg.down);
    const p1 = await settled();
    assert.ok(Math.abs(p1.y - Math.round(p1.h * 0.8)) <= 2, `▼ scrolled 80% of the view (${p1.y} of ${p1.h})`);
    assert.equal(await takes(), 0, 'no take');
    assert.equal(await frameSrc(), longSrc);
    // ▲ (the bridge's cancel): back up.
    await bridge(msg.up);
    assert.equal((await settled()).y, 0, '▲ scrolled back up');
    // A hold of ▼ (the bridge's hold binding: phase down, then its release) is still push-to-talk: a take, no scroll
    // (desk-browser checks the take is sent; this browser has no mic).
    const held = await settled();
    await bridge({ ...msg.down, gesture: 'hold', held: true, phase: 'down' });
    await until('a held ▼ started a take', async () => (await takes()) === 1);
    await bridge({ ...msg.down, type: 'action-up', gesture: 'hold', held: false, phase: 'up' });
    await page.evaluate(async () => (await import('/ui/voice.js' as any)).stopListening(false));
    assert.equal((await settled()).y, held.y, 'no scroll for a hold');
    await page.evaluate(() => ((window as any).__takes = 0));
    // The volume keys: down scrolls down, up scrolls up; their releases do nothing; a held key repeats.
    p = await top();
    await bridge(msg.volDown);
    await bridge({ ...msg.volDown, down: false });
    const v1 = await settled();
    assert.ok(Math.abs(v1.y - Math.round(v1.h * 0.8)) <= 2, `volume down scrolled (${v1.y})`);
    await bridge({ ...msg.volDown, repeat: true });
    assert.ok((await settled()).y > v1.y, 'a held volume key keeps scrolling');
    await bridge(msg.volUp);
    await bridge(msg.volUp);
    await bridge({ ...msg.volUp, down: false });
    assert.equal((await settled()).y, 0, 'volume up scrolled back to the top');
    assert.equal(await takes(), 0);
    assert.equal(await reviewing(), true);

    // Out of review mode: ▼ is talk again (a take starts) and the volume keys don't scroll.
    await agent('review_mode', { on: false });
    await until('review mode off', async () => !(await reviewing()));
    const before = await pos();
    await bridge(msg.volDown);
    await sleep(500);
    assert.equal((await pos()).y, before.y, 'volume keys: no scroll outside review mode');
    await bridge(msg.down);
    await until('▼ started a take', async () => (await takes()) === 1);
    await page.evaluate(async () => (await import('/ui/voice.js' as any)).stopListening(false));
  });

  test('review layer: a double or long press of ▼ / ▲ scrolls half a page; outside review mode a single ▼ switches at once', { timeout: 60_000 }, async () => {
    const longSrc = await srcOf(long);
    const appSrc = await srcOf(app);

    await agent('review_mode', { on: true, item_id: long });
    await until('review mode on the long page', async () => (await reviewing()) && (await frameSrc()) === longSrc);
    await until('the page loaded', () => page.frameLocator('iframe.frame').locator('#t').count());
    await (await inFrame(page)).evaluate(() => scrollTo(0, 0));
    const p0 = await settled();
    assert.equal(p0.y, 0);
    const half = Math.round(p0.h * 0.5);

    // Double press ▼: half a page.
    await page.keyboard.press('PageDown');
    await sleep(80);
    await page.keyboard.press('PageDown');
    const d1 = await settled();
    assert.ok(Math.abs(d1.y - half) <= 2, `double ▼ scrolled half a page (${d1.y}, want ${half})`);
    // Long press ▼: another half page (key repeats while held do nothing more).
    await page.keyboard.down('PageDown');
    await sleep(700);
    await page.keyboard.up('PageDown');
    const l1 = await settled();
    assert.ok(Math.abs(l1.y - 2 * half) <= 2, `long ▼ scrolled half a page more (${l1.y}, want ${2 * half})`);
    // Double ▲ and long ▲ go back up by halves.
    await page.keyboard.press('PageUp');
    await sleep(80);
    await page.keyboard.press('PageUp');
    assert.ok(Math.abs((await settled()).y - half) <= 2, 'double ▲: half a page up');
    await page.keyboard.down('PageUp');
    await sleep(700);
    await page.keyboard.up('PageUp');
    assert.equal((await settled()).y, 0, 'long ▲: back at the top');
    // A single ▼ is unchanged: 80% of the view.
    await page.keyboard.press('PageDown');
    const s1 = await settled();
    assert.ok(Math.abs(s1.y - Math.round(s1.h * 0.8)) <= 2, `single ▼ still scrolls 80% (${s1.y})`);
    assert.equal(await frameSrc(), longSrc, 'never switched items');

    // Outside review mode: a single ▼ switches items without waiting for a double press.
    await agent('review_mode', { on: false });
    await until('review mode off', async () => !(await reviewing()));
    const t0 = Date.now();
    await page.keyboard.press('PageDown');
    await until('switched', async () => (await frameSrc()) === appSrc, 2000);
    assert.ok(Date.now() - t0 < 1500);
  });

  test('a learned review-only binding replaces the global one there; the global layer is untouched', { timeout: 60_000 }, async () => {
    const longSrc = await srcOf(long);
    // F9 pressed once: next tab globally, half a page down in review mode.
    await page.evaluate(async () => {
      const c = await import('/ui/clicker.js' as any);
      c.setBindings([...c.getBindings(), { input: { type: 'key', key: 'F9' }, gesture: 'press', action: 'next' }, { input: { type: 'key', key: 'F9' }, gesture: 'press', action: 'scroll-down', layer: 'review' }]);
    });
    await agent('review_mode', { on: true, item_id: long });
    await until('review mode on the long page', async () => (await reviewing()) && (await frameSrc()) === longSrc);
    await (await inFrame(page)).evaluate(() => scrollTo(0, 0));
    const p0 = await settled();
    await page.keyboard.press('F9');
    const p1 = await settled();
    assert.ok(Math.abs(p1.y - Math.round(p0.h * 0.5)) <= 2, `F9 in review mode: half a page (${p1.y})`);
    assert.equal(await frameSrc(), longSrc);
    await agent('review_mode', { on: false });
    await until('review mode off', async () => !(await reviewing()));
    await page.keyboard.press('F9');
    await until('F9 outside review mode: next tab', async () => (await frameSrc()) !== longSrc);
    await page.evaluate(async () => (await import('/ui/clicker.js' as any)).setBindings(null));
  });
});
