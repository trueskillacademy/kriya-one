import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, CDPSession, Page } from 'playwright-core';
import { agentPorts, freePort } from './harness.ts';

// Coming back to the panel after a burst of background activity settles in one step (headless Chromium). The page is
// hidden and frozen (as a phone does with a PWA in the background) while the stub master answers 10 tool notes (20 chat
// messages, background updates), registers watches, and 3 canvas items get 2 new versions each; then it is shown again:
//   - frozen with the live stream kept: the queued events apply as one render;
//   - frozen and the stream dropped (the phone closed the socket): the reconnect refetches the state once, and the
//     chat and the canvas iframe aren't rebuilt for what they already show.
// Counted in the page: rebuilds of the whole chat, canvas iframes created and loaded, the tabs' focus steps, layout
// shift. FLICKER_SHOTS=<dir> keeps the painted frames of the first seconds (CDP screencast) and prints the numbers.
// Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-flicker-'));
const PORT = await freePort(2);
const TOKEN = 'flicker-test-token';
const SHOTS = process.env.FLICKER_SHOTS ?? '';

let server: ChildProcess;
let proxy: net.Server;
let proxyPort = 0;
const sockets = new Set<net.Socket>();
let browser: Browser;
let ctx: BrowserContext;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 15_000): Promise<NonNullable<T>> {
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
const direct = `http://127.0.0.1:${PORT}`;
const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${direct}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return (await r.json()) as any;
};
const state = async () => (await (await fetch(`${direct}/api/state`)).json()) as any;
const pageHtml = (t: string, n: number) => `<!doctype html><html><head><meta charset="utf-8"><title>${t}</title></head><body style="font:16px sans-serif;margin:24px"><h1>${t} · v${n}</h1>${'<p>Lorem ipsum dolor sit amet, consectetur adipiscing elit.</p>'.repeat(6)}</body></html>`;

// What the page counts (an init script, so it is there before the panel's own code runs).
function instrument() {
  const w = window as any;
  if (window.top !== window) return; // the canvas pages
  // Visibility and focus as the test says (headless pages are always visible).
  w.__vis = 'visible';
  w.__focus = true;
  Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => w.__vis });
  Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => w.__vis !== 'visible' });
  Document.prototype.hasFocus = () => w.__focus;
  // Updates wait in the pill (auto-play would ask the TTS this test doesn't have).
  localStorage.setItem('upa.updatesAloud', '0');
  // A frozen page (a phone's app in the background) runs nothing: what arrives meanwhile (stream events, timers) waits
  // and runs on resume, each in its own task, so the browser may paint between them. Headless Chromium can't freeze a
  // visible page, so the stream's events and the timers are held here instead.
  const held: (() => void)[] = [];
  w.__frozen = false;
  const later = (fn: () => void) => (w.__frozen ? held.push(fn) : fn());
  w.__thaw = () => {
    w.__frozen = false;
    const run = held.splice(0);
    let i = 0;
    const next = () => {
      if (i >= run.length) return;
      run[i++]();
      origTimeout(next, 0);
    };
    next();
    return run.length;
  };
  const origTimeout = setTimeout.bind(window);
  const origInterval = setInterval.bind(window);
  (window as any).setTimeout = (fn: any, ms?: number, ...a: any[]) => origTimeout(() => later(() => (typeof fn === 'function' ? fn(...a) : 0)), ms);
  // An interval doesn't pile up while frozen: one run on resume at most.
  (window as any).setInterval = (fn: any, ms?: number, ...a: any[]) => {
    let waiting = false;
    return origInterval(() => {
      if (!w.__frozen) return fn(...a);
      if (!waiting) (waiting = true), held.push(() => ((waiting = false), fn(...a)));
    }, ms);
  };
  const ES = window.EventSource;
  (window as any).EventSource = class extends ES {
    set onmessage(fn: any) {
      super.onmessage = (e: MessageEvent) => later(() => fn.call(this, e));
    }
    set onerror(fn: any) {
      super.onerror = (e: Event) => later(() => fn.call(this, e));
    }
    addEventListener(type: string, fn: any, o?: any) {
      super.addEventListener(type, (e: Event) => later(() => fn.call(this, e)), o);
    }
  };
  const m = (w.__m = { chatRebuilds: 0, chatAppends: 0, framesCreated: 0, frameLoads: 0, focusSteps: [] as string[], shift: 0, bodyRebuilds: 0, chatPasses: 0, canvasPasses: 0, times: [] as number[] });
  new PerformanceObserver((l) => {
    for (const e of l.getEntries() as any[]) if (!e.hadRecentInput) m.shift += e.value;
  }).observe({ type: 'layout-shift', buffered: true });
  document.addEventListener('load', (e) => (e.target as Element)?.matches?.('iframe.frame') && m.frameLoads++, true);
  let lastActive = '';
  new MutationObserver((recs) => {
    // One callback per task that changed the DOM: how many times the chat (or the canvas) was redrawn.
    if (recs.some((r) => (r.target as Element).closest?.('#messages'))) m.chatPasses++;
    if (recs.some((r) => (r.target as Element).closest?.('#canvas-body, #item-tabs'))) m.canvasPasses++;
    for (const r of recs) {
      const t = r.target as Element;
      if (t.id === 'messages') {
        // replaceChildren of the whole list: one record that removes every message.
        if (r.removedNodes.length > 1) m.chatRebuilds++;
        else if (r.addedNodes.length && !r.removedNodes.length) m.chatAppends += r.addedNodes.length;
      }
      if (t.id === 'canvas-body' && r.removedNodes.length && [...r.removedNodes].some((n) => (n as Element).tagName === 'IFRAME')) m.bodyRebuilds++;
      for (const n of r.addedNodes) if ((n as Element).tagName === 'IFRAME' && (n as Element).classList.contains('frame')) (m.framesCreated++, m.times.push(Date.now()));
    }
    const a = document.querySelector('#item-tabs .active .t')?.textContent ?? '';
    if (a && a !== lastActive) m.focusSteps.push((lastActive = a));
  }).observe(document, { childList: true, subtree: true });
}

type Counts = { chatRebuilds: number; chatAppends: number; chatPasses: number; canvasPasses: number; framesCreated: number; frameLoads: number; focusSteps: string[]; shift: number; bodyRebuilds: number; stateFetches: number; screencastFrames: number };

async function openPanel() {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  const stateFetches = { n: 0 };
  page.on('request', (r) => new URL(r.url()).pathname === '/api/state' && stateFetches.n++);
  await page.goto(`http://127.0.0.1:${proxyPort}/`);
  await page.waitForSelector('#messages .msg', { state: 'attached' });
  await until('the canvas page', () => page.evaluate(() => (window as any).__m.frameLoads >= 1));
  await sleep(1500);
  return { page, stateFetches };
}

/** Hide and freeze the page, run the burst, then show it again; the counts are from the moment it is shown. */
async function scenario(name: string, drop: boolean): Promise<Counts> {
  const { page, stateFetches } = await openPanel();
  const cdp: CDPSession = await ctx.newCDPSession(page);
  const s0 = await state();
  const items: string[] = s0.canvas.items.map((i: any) => i.id);
  const chat0 = s0.chat.length;
  // Hidden: the counters start here (nothing a hidden page does is seen, but a frozen one runs it all on resume).
  const before = await page.evaluate(() => ((window as any).__m.focusSteps = [], { ...(window as any).__m }));
  await page.evaluate(() => {
    const w = window as any;
    w.__vis = 'hidden';
    w.__focus = false;
    document.dispatchEvent(new Event('visibilitychange'));
    dispatchEvent(new Event('blur'));
    w.__frozen = true;
  });
  // The burst: 10 notes (each a progress note and a reply; 2 register watches), and 2 to 3 versions of each of 3 items.
  for (let i = 0; i < 10; i++) {
    await agent('notify', { tool: 'feeds', text: i < 2 ? `watch job-${name}-${i}` : `item ${i} is ready` });
    // One turn each (the stub master takes everything waiting in one turn).
    await until(`turn ${i}`, async () => (await state()).chat.length >= chat0 + 2 * (i + 1));
    if (i % 3 === 2) await agent('canvas_show', { title: `Item ${(i % 3) + 1}`, item_id: items[i % 3], html: pageHtml(`Item ${(i % 3) + 1}`, i) });
  }
  for (let v = 0; v < 2; v++) for (const [k, id] of items.entries()) (await agent('canvas_show', { title: `Item ${k + 1}`, item_id: id, html: pageHtml(`Item ${k + 1}`, v + 10) }), await sleep(100));
  await sleep(1000); // the last canvas events and updates
  if (drop) for (const s of sockets) s.destroy(); // the phone closed the connections while the page slept
  await sleep(500);
  let frames = 0;
  const dir = SHOTS ? path.join(SHOTS, name) : '';
  if (dir) fs.mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  cdp.on('Page.screencastFrame', (f: any) => {
    frames++;
    if (dir) fs.writeFileSync(path.join(dir, `f${String(frames).padStart(3, '0')}-${String(Date.now() - t0).padStart(4, '0')}ms.jpg`), Buffer.from(f.data, 'base64'));
    void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 60, maxWidth: 640, maxHeight: 400, everyNthFrame: 1 });
  const stateBefore = stateFetches.n;
  // Shown again: the queued work runs, then the page is told it is visible and in focus.
  const tActive = Date.now();
  // Shown again: the page is visible and in focus, then what waited runs.
  const queued = await page.evaluate(() => {
    const w = window as any;
    w.__vis = 'visible';
    w.__focus = true;
    document.dispatchEvent(new Event('visibilitychange'));
    dispatchEvent(new Event('focus'));
    return w.__thaw();
  });
  if (SHOTS) console.log(`${name}: ${queued} queued tasks on resume`);
  // Settled: 4.5 s (the stream's retry is 2 s; the reconnect refetches after it).
  await sleep(4500);
  await cdp.send('Page.stopScreencast').catch(() => {});
  const after = await page.evaluate(() => (window as any).__m);
  if (SHOTS) console.log(`${name}: iframes created at`, after.times.map((t: number) => t - tActive).join(' '), 'ms from the resume');
  const final = await state();
  // The panel shows what the server has.
  assert.equal(await page.locator('#messages .msg').count(), final.chat.length, `${name}: every message shown`);
  const focusTitle = final.canvas.items.find((i: any) => i.id === final.canvas.focus)?.title;
  assert.equal(await page.locator('#item-tabs .active .t').textContent(), focusTitle, `${name}: the focused item`);
  const src = await page.locator('iframe.frame').getAttribute('src');
  const want = final.canvas.items.find((i: any) => i.id === final.canvas.focus);
  assert.ok(src?.includes(`/canvas/${want.id}/v${want.current}/`), `${name}: the newest version shows (${src})`);
  await page.close();
  return {
    chatRebuilds: after.chatRebuilds - before.chatRebuilds,
    chatAppends: after.chatAppends - before.chatAppends,
    chatPasses: after.chatPasses - before.chatPasses,
    canvasPasses: after.canvasPasses - before.canvasPasses,
    framesCreated: after.framesCreated - before.framesCreated,
    frameLoads: after.frameLoads - before.frameLoads,
    bodyRebuilds: after.bodyRebuilds - before.bodyRebuilds,
    focusSteps: after.focusSteps,
    shift: Math.round((after.shift - before.shift) * 1000) / 1000,
    stateFetches: stateFetches.n - stateBefore,
    screencastFrames: frames,
  };
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  // A conversation that has been going a while.
  const t0 = Date.now() - 3600_000;
  const seed = Array.from({ length: 40 }, (_, i) => JSON.stringify({ id: `m-seed${i}`, ts: new Date(t0 + i * 60_000).toISOString(), role: i % 2 ? 'assistant' : 'user', text: i % 2 ? `Here is **part ${i}** of the answer.\n\n- one\n- two\n- three` : `Question ${i}?` }));
  fs.writeFileSync(path.join(HOME, 'state', 'chat.jsonl'), seed.join('\n') + '\n');
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_STUB_MASTER: '1', UPA_STUB_DELAY_MS: '30', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-fltest-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none', UPA_VOICE_REPLY_WINDOW_S: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  // A proxy in front of the panel, so a test can drop every connection (as a phone does to a sleeping app).
  proxy = net.createServer((c) => {
    const up = net.connect(PORT, '127.0.0.1');
    sockets.add(c);
    c.on('close', () => (sockets.delete(c), up.destroy()));
    up.on('close', () => c.destroy());
    c.on('error', () => {});
    up.on('error', () => {});
    c.pipe(up).pipe(c);
  });
  await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
  proxyPort = (proxy.address() as net.AddressInfo).port;
  for (let k = 1; k <= 3; k++) await agent('canvas_show', { title: `Item ${k}`, html: pageHtml(`Item ${k}`, 1) });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--autoplay-policy=no-user-gesture-required'] });
  ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
  await ctx.addInitScript(instrument);
  // Speech stays out of this test: no TTS, so auto-play of the updates is quiet.
  await ctx.route('**/api/voice/tts', (r) => r.fulfill({ status: 503, body: '{}' }));
});

after(async () => {
  await browser?.close().catch(() => {});
  for (const s of sockets) s.destroy();
  proxy?.close();
  server?.kill();
  spawnSync('tmux', ['-L', `upa-fltest-${PORT}`, 'kill-server']);
  fs.rmSync(HOME, { recursive: true, force: true });
});

function check(name: string, c: Counts, { reconnect }: { reconnect: boolean }) {
  if (SHOTS) console.log(`flicker ${name}: ${JSON.stringify(c)}`);
  assert.ok(c.chatRebuilds <= 1, `${name}: the chat is rebuilt at most once (${c.chatRebuilds})`);
  // 20 new messages: drawn together, not one by one (a second pass at most, if the refetch adds something).
  assert.ok(c.chatPasses <= 2, `${name}: the chat is drawn in ${c.chatPasses} passes`);
  assert.ok(c.canvasPasses <= 3, `${name}: the canvas is drawn in ${c.canvasPasses} passes`);
  assert.ok(c.framesCreated <= 1, `${name}: at most one new canvas iframe (${c.framesCreated})`);
  assert.ok(c.frameLoads <= 1, `${name}: the canvas iframe loads at most once (${c.frameLoads})`);
  assert.ok(c.focusSteps.length <= 1, `${name}: the newest focus shows once, no stepping through items (${c.focusSteps.join(' → ')})`);
  assert.ok(c.stateFetches <= (reconnect ? 1 : 0), `${name}: /api/state fetched ${c.stateFetches} times`);
  assert.ok(c.shift < 0.02, `${name}: layout shift ${c.shift}`);
}

describe('back to the panel after a burst in the background', { skip, concurrency: false }, () => {
  test('frozen, stream kept: the queued events settle in one render', { timeout: 90_000 }, async () => {
    check('kept', await scenario('kept', false), { reconnect: false });
  });
  test('frozen, stream dropped: one refetch, no rebuild of what is already shown', { timeout: 90_000 }, async () => {
    const c = await scenario('dropped', true);
    check('dropped', c, { reconnect: true });
    assert.equal(c.chatRebuilds, 0, `dropped: the chat isn't rebuilt on reconnect (${c.chatRebuilds})`);
  });
});
