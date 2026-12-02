import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { pcmToWav } from '../server/voice.ts';
import { seedMaster, unaskedTurns } from './unasked.ts';
import { agentPorts, freePort, panelLive, tmpDir, watchPanel } from './harness.ts';

// A spoken result the user waits for still reaches them when the tab they asked in is gone (docs/voice-session.md,
// "Results the user is waiting for"). Real turns through the stub master: "watch job" by voice registers an awaited
// watch with the tab's origin; a handoff in that says "unwatch job" reports it later, after the (zero) conversation
// window. Between the two the tab is reloaded (a new tab id), alone or with a server restart in between (an app
// update), and the reply must be spoken exactly once, in the new tab. And a tab that dies while it speaks doesn't keep
// the other tabs quiet: its claim (BroadcastChannel, heartbeat) lapses. Headless Chromium, TTS and the transcript
// faked. Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-awreload-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-awtest-${PORT}`;

let server: ChildProcess;
let browser: Browser;
let ctx: BrowserContext;
let page: Page;
let heard = 'watch job1'; // what the fake ASR hears
const said: string[] = []; // what the panels asked TTS for, in order
let wavSeconds = 0.3; // how long a fake TTS answer plays (lines with "long" in them: 2.5 s)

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
const vs = (p: Page, js: string) => p.evaluate(`import('/ui/voice.js').then((v) => (${js}))`) as Promise<any>;
/** Each panel's tab id (its x-upa-origin), from its latest event stream's URL. */
const tabs = new WeakMap<Page, string>();
const tabOf = async (p: Page) => tabs.get(p) ?? '';
const watches = async () => ((await (await fetch(`${BASE}/api/watchdog`)).json()) as any).watches as any[];
const TOKEN = 'awaitedreload-test-token';
const unasked = unaskedTurns(BASE, TOKEN);
/** A turn nobody asked for, after the window: a background update. */
async function newUpdate() {
  await unasked(`news ${++seq}`);
}
let seq = 0;
const pending = async () => ((await (await fetch(`${BASE}/api/voice/updates`)).json()) as any).updates as any[];

async function startServer() {
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_STUB_MASTER: '1', UPA_STUB_DELAY_MS: '50', UPA_PASSWORD: '', UPA_TMUX_SOCKET: SOCKET, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none', UPA_VOICE_REPLY_WINDOW_S: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
}
async function stopServer() {
  const s = server;
  await new Promise<void>((r) => (s.exitCode !== null ? r() : (s.once('exit', () => r()), s.kill())));
}

/** Fake visibility and focus for one panel, and tell it the way the browser would. */
async function setFocus(p: Page, visible: boolean, focused: boolean) {
  await p.evaluate(([v, f]) => {
    const w = window as any;
    const was = w.__vis;
    w.__vis = v ? 'visible' : 'hidden';
    w.__focus = f;
    if (was !== w.__vis) document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event(f ? 'focus' : 'blur'));
  }, [visible, focused] as const);
}

async function openPanel(p: Page) {
  p.on('pageerror', (e) => console.error('page error:', e.message));
  p.on('request', (r) => {
    const t = r.url().match(/\/api\/events\?tab=(\w+)/)?.[1];
    if (t) tabs.set(p, t);
  });
  await p.goto(BASE);
  await p.waitForSelector('#input', { state: 'attached' });
  await until('the event stream', () => tabOf(p));
  // Asked for is not open: what the server sends before the stream is open never reaches this tab (an update made
  // right after this was lost on a busy machine, and nothing was read aloud).
  await panelLive(p);
  await p.mouse.click(5, 300); // a gesture: audio may start
}

/** Say `text` with the Talk button (the fake ASR hears it): a spoken message from this tab. */
async function talk(p: Page, text: string) {
  heard = text;
  await p.click('#btn-talk');
  await until('recording', () => vs(p, "v.voice.state === 'rec' && v.voice.level.length > 0"));
  await sleep(600);
  await p.click('#btn-talk');
  await until('sent', () => vs(p, "v.voice.state === 'idle'"), 15_000);
}

/** Something that isn't the user (a handoff in) reports the result: the stub master unwatches `id` in that turn. */
async function reportLater(id: string) {
  await unasked(`unwatch ${id}`);
}

/** Ask for `id` by voice in `p`, wait for the "I will tell you" reply and the awaited watch with p's origin. */
async function askAndWait(p: Page, id: string) {
  said.length = 0;
  await talk(p, `watch ${id}`);
  await until('the first reply spoken', () => said.includes('Started it, I will tell you when it is done.'), 15_000);
  const tab = await tabOf(p);
  const w = await until('the awaited watch', async () => (await watches()).find((x) => x.id === id));
  assert.equal(w.awaited, true);
  assert.equal(w.origin, `panel:${tab}`);
  return tab;
}

/** A browser context (another device, as far as the panel can tell): fake focus, TTS and ASR. */
async function newDevice() {
  const c = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await c.grantPermissions(['microphone'], { origin: BASE });
  await watchPanel(c);
  await c.addInitScript(() => {
    const w = window as any;
    w.__vis = 'visible';
    w.__focus = true;
    Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => w.__vis });
    Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => w.__vis !== 'visible' });
    Document.prototype.hasFocus = () => w.__focus;
  });
  const wav = (s: number) => pcmToWav(Buffer.alloc(Math.round(16000 * s) * 2), 16000);
  await c.route('**/api/voice/tts', (r) => {
    const text = JSON.parse(r.request().postData() ?? '{}').text as string;
    said.push(text);
    return r.fulfill({ status: 200, contentType: 'audio/wav', headers: { 'x-tts-parts': '1' }, body: wav(/long/i.test(text) ? 2.5 : wavSeconds) });
  });
  await c.route('**/api/voice/transcribe', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: heard }) }));
  return c;
}

before(async () => {
  seedMaster(HOME, TOKEN);
  if (skip) return;
  await startServer();
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  ctx = await newDevice();
  page = await ctx.newPage();
  await openPanel(page);
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});

describe('a spoken result the user waits for, after the tab is gone', { skip, concurrency: false }, () => {
  test('reloaded between the question and the result (the window not in focus): spoken once, in the new tab', { timeout: 60_000 }, async () => {
    const old = await askAndWait(page, 'job1');
    await page.reload();
    await page.waitForSelector('#input', { state: 'attached' });
    await until('the new event stream', async () => (await tabOf(page)) && (await tabOf(page)) !== old);
    await panelLive(page);
    // The user looks at another window meanwhile: the panel is visible, but not in focus.
    await setFocus(page, true, false);
    said.length = 0;
    await reportLater('job1');
    await until('the result spoken', () => said.includes('job1 is done.'), 15_000);
    await sleep(2500);
    assert.deepEqual(said, ['job1 is done.'], 'exactly once');
    assert.deepEqual(await pending(), [], 'no background update left to play it again');
    await setFocus(page, true, true);
  });

  test('reloaded and the server restarted in between (an app update): spoken once, in the new tab', { timeout: 90_000 }, async () => {
    const old = await askAndWait(page, 'job2');
    await stopServer();
    await startServer();
    await page.reload();
    await page.waitForSelector('#input', { state: 'attached' });
    await until('the new event stream', async () => (await tabOf(page)) && (await tabOf(page)) !== old);
    await panelLive(page);
    said.length = 0;
    await reportLater('job2');
    await until('the result spoken', () => said.includes('job2 is done.'), 15_000);
    await sleep(2500);
    assert.deepEqual(said, ['job2 is done.'], 'exactly once');
    assert.deepEqual(await pending(), []);
  });

  test('two tabs open, the one that asked is closed: the other tab speaks it once', { timeout: 60_000 }, async () => {
    const page2 = await ctx.newPage();
    await openPanel(page2);
    await askAndWait(page2, 'job3');
    await page2.close();
    await sleep(500);
    said.length = 0;
    await reportLater('job3');
    await until('the result spoken', () => said.includes('job3 is done.'), 15_000);
    await sleep(2500);
    assert.deepEqual(said, ['job3 is done.'], 'exactly once');
  });

  test("a tab that died while speaking doesn't keep another tab quiet for long (its claim lapses)", { timeout: 90_000 }, async () => {
    const dead = await ctx.newPage();
    await openPanel(dead);
    said.length = 0;
    // The tab starts a long line, then dies without a word (crashed, killed: no pagehide).
    await vs(dead, "(v.speak('A long line from a tab about to die.'), 0)");
    await until('the dead tab speaking', () => vs(dead, 'v.isSpeaking()'));
    let crashed = false;
    dead.on('crash', () => (crashed = true));
    const cdp = await ctx.newCDPSession(dead);
    void cdp.send('Page.crash').catch(() => {}); // answers never: the page is gone
    await until('crashed', () => crashed, 5000);
    const t0 = Date.now();
    await vs(page, "(window.__after = v.speak('Said after the crash.'), 0)");
    await until('spoken in the live tab', () => said.includes('Said after the crash.'), 70_000);
    const waited = Date.now() - t0;
    // It did wait for the claim (the tab was speaking), and only until the claim lapsed (15 s after its last renewal).
    assert.ok(waited > 3000 && waited < 20_000, `waited ${waited} ms`);
    assert.equal(await page.evaluate(() => (window as any).__after), true);
    await dead.close().catch(() => {});
  });

  test("a tab that died while reading updates aloud doesn't keep another device from reading them (the server claim)", { timeout: 60_000 }, async () => {
    // Another device (its own browser context: no BroadcastChannel between the two, only the server's claim).
    const other = await newDevice();
    const dead = await other.newPage();
    await openPanel(dead);
    await setFocus(page, true, false); // only the doomed tab is in focus: it claims the update and reads it
    said.length = 0;
    wavSeconds = 20;
    await newUpdate();
    await until('the doomed tab reading the update', () => said.length === 1 && vs(dead, 'v.isSpeaking()'), 15_000);
    let crashed = false;
    dead.on('crash', () => (crashed = true));
    void (await ctx.newCDPSession(dead)).send('Page.crash').catch(() => {});
    await until('crashed', () => crashed, 5000);
    wavSeconds = 0.3;
    // The user turns to the other tab: it reads what is waiting, the update the dead tab had claimed among it.
    await setFocus(page, true, true);
    const t0 = Date.now();
    await until('read by the live tab', () => said.length >= 2, 20_000);
    assert.ok(Date.now() - t0 < 10_000, `waited ${Date.now() - t0} ms`);
    await until('nothing left', async () => (await pending()).length === 0, 10_000);
    await other.close().catch(() => {});
  });
});
