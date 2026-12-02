import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { seedMaster, unaskedTurns } from './unasked.ts';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// Background updates read aloud by a panel in focus (docs/voice-session.md, "Auto-play in a focused panel"), in headless
// Chromium with faked visibility and focus (document.visibilityState and hasFocus() overridden, the events dispatched).
// Updates come from real turns: a handoff in, answered by the stub master after the (zero) conversation window. TTS is
// faked in the browser (a WAV of silence), so the spoken texts and the acks are counted.
// Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-autoplay-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'autoplay-test-token';

let server: ChildProcess;
let browser: Browser;
let ctx: BrowserContext;
let page: Page;
let wavSeconds = 0.3; // how long each fake TTS answer plays
const said: string[] = []; // what the panels asked TTS for
const acks: { ids: string[]; played: boolean }[] = [];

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

function wav(seconds: number) {
  const rate = 8000;
  const data = Math.round(rate * seconds) * 2;
  const b = Buffer.alloc(44 + data);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + data, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(data, 40);
  return b;
}

const pending = async () => ((await (await fetch(`${BASE}/api/voice/updates`)).json()) as any).updates as any[];
let seq = 0;
/** A turn nobody asked for, after the window: a new background update. Returns its id. */
const unasked = unaskedTurns(BASE, TOKEN);
async function newUpdate(): Promise<string> {
  const before = new Set((await pending()).map((u) => u.id));
  await unasked(`news ${++seq}`);
  return (await until('the update', async () => (await pending()).find((u) => !before.has(u.id))))!.id;
}
const clearAll = () => fetch(`${BASE}/api/voice/updates/ack`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"all":true}' });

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
const pillText = (p: Page) => p.locator('#updates-pill').innerText().then((t) => t.trim());
const chimes = (p: Page) => p.evaluate(() => (window as any).__chimes as number);

async function openPanel(p: Page) {
  p.on('pageerror', (e) => console.error('page error:', e.message));
  await p.goto(BASE);
  await p.waitForSelector('#composer, #input', { state: 'attached' });
  await sleep(300);
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_STUB_MASTER: '1', UPA_STUB_DELAY_MS: '50', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-aptest-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none', UPA_VOICE_REPLY_WINDOW_S: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.grantPermissions(['microphone'], { origin: BASE });
  await ctx.addInitScript(() => {
    const w = window as any;
    w.__vis = 'visible';
    w.__focus = true;
    w.__chimes = 0;
    Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => w.__vis });
    Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => w.__vis !== 'visible' });
    Document.prototype.hasFocus = () => w.__focus;
    addEventListener('upa:chime', () => w.__chimes++);
  });
  await ctx.route('**/api/voice/tts', (r) => {
    said.push(JSON.parse(r.request().postData() ?? '{}').text);
    return r.fulfill({ status: 200, contentType: 'audio/wav', headers: { 'x-tts-parts': '1', 'x-tts-part': '0' }, body: wav(wavSeconds) });
  });
  await ctx.route('**/api/voice/updates/ack', (r) => {
    acks.push(JSON.parse(r.request().postData() ?? '{}'));
    return r.continue();
  });
  page = await ctx.newPage();
  await openPanel(page);
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  spawnSync('tmux', ['-L', `upa-aptest-${PORT}`, 'kill-server']);
});

describe('auto-play of background updates', { skip, concurrency: false }, () => {
  test('focused: a new update is read aloud right away (a chime first) and acked as played', { timeout: 30_000 }, async () => {
    said.length = acks.length = 0;
    const c0 = await chimes(page);
    const id = await newUpdate();
    await until('spoken', () => said.length === 1);
    assert.equal(said[0], 'This is the stub master.');
    await until('acked as played', () => acks.find((a) => a.ids.includes(id) && a.played === true));
    assert.equal(await chimes(page), c0 + 1);
    assert.deepEqual(await pending(), []);
    await page.locator('#updates-pill').waitFor({ state: 'hidden' });
  });

  test('hidden: nothing plays and the pill counts; back in focus they play oldest first', { timeout: 30_000 }, async () => {
    said.length = acks.length = 0;
    await setFocus(page, false, false);
    const a = await newUpdate();
    await until('the pill', async () => (await pillText(page)) === '1 update');
    // Visible but another app has the focus: still nothing.
    await setFocus(page, true, false);
    const b = await newUpdate();
    await until('the pill', async () => (await pillText(page)) === '2 updates');
    await sleep(2000);
    assert.equal(said.length, 0);
    assert.equal((await pending()).length, 2);
    await setFocus(page, true, true);
    await until('both spoken', () => said.length === 2);
    await until('both acked', () => acks.length === 2);
    assert.deepEqual(acks.map((x) => x.ids), [[a], [b]]);
    assert.ok(acks.every((x) => x.played));
    assert.deepEqual(await pending(), []);
  });

  test('offline: nothing plays; online again (focused), it plays', { timeout: 30_000 }, async () => {
    said.length = acks.length = 0;
    await ctx.setOffline(true);
    await page.evaluate(() => dispatchEvent(new Event('offline')));
    const id = await newUpdate();
    // The panel's own SSE is down while offline; it reloads on reconnect.
    await sleep(1500);
    assert.equal(said.length, 0);
    await ctx.setOffline(false);
    await page.evaluate(() => dispatchEvent(new Event('online')));
    await until('spoken', () => said.length === 1, 15_000);
    await until('acked', () => acks.find((x) => x.ids.includes(id)));
  });

  test('typing in the composer defers it until 1.5 s after the text is gone', { timeout: 30_000 }, async () => {
    said.length = acks.length = 0;
    const input = page.locator('#input');
    await input.fill('half a thought');
    await input.focus();
    await newUpdate();
    await sleep(2500);
    assert.equal(said.length, 0, 'not while typing');
    await input.fill('');
    const t0 = Date.now();
    await until('spoken after typing', () => said.length === 1);
    assert.ok(Date.now() - t0 >= 1200, `waited ${Date.now() - t0} ms`);
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
    await until('acked', () => acks.length === 1);
  });

  test('barge-in: talking stops it, and the unplayed updates stay pending', { timeout: 30_000 }, async () => {
    said.length = acks.length = 0;
    await setFocus(page, false, false);
    await newUpdate();
    await newUpdate();
    wavSeconds = 4;
    await setFocus(page, true, true);
    await until('the first playing', () => said.length === 1);
    await sleep(700);
    await page.locator('#btn-talk').click();
    await until('listening', () => page.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state === 'rec'));
    await sleep(800);
    assert.equal(said.length, 1, 'the second was not started');
    assert.equal(acks.length, 0, 'nothing acked');
    assert.equal((await pending()).length, 2);
    await page.evaluate(async () => (await import('/ui/voice.js' as any)).stopListening(false));
    // Nothing starts again by itself; the pill still has them.
    await sleep(2500);
    assert.equal(said.length, 1);
    assert.equal(await pillText(page), '2 updates');
    wavSeconds = 0.3;
    await clearAll();
  });

  test('two focused panels: only one plays (the claim)', { timeout: 30_000 }, async () => {
    said.length = acks.length = 0;
    const page2 = await ctx.newPage();
    await openPanel(page2);
    const id = await newUpdate();
    await until('spoken', () => said.length === 1);
    await until('acked', () => acks.find((x) => x.ids.includes(id)));
    await sleep(2000);
    assert.equal(said.length, 1, 'spoken once');
    assert.equal((await chimes(page)) + (await chimes(page2)) >= 1, true);
    await page2.locator('#updates-pill').waitFor({ state: 'hidden' });
    await page2.close();
  });

  test('review mode: the pill counts there while hidden, and auto-play reads them on focus', { timeout: 30_000 }, async () => {
    said.length = acks.length = 0;
    await fetch(`${BASE}/api/agent/canvas_show`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Draft', html: '<h1>Draft</h1>' }) });
    await page.waitForSelector('iframe.frame');
    await fetch(`${BASE}/api/review-mode`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"on":true}' });
    await until('review mode', () => page.evaluate(() => document.body.classList.contains('review')));
    await setFocus(page, false, false);
    await newUpdate();
    await until('the pill in the review controls', async () => (await page.locator('.review-ctl #updates-pill').isVisible()) && (await pillText(page)) === '1 update');
    assert.equal(said.length, 0);
    await setFocus(page, true, true);
    await until('spoken', () => said.length === 1);
    await page.locator('#updates-pill').waitFor({ state: 'hidden' });
    await fetch(`${BASE}/api/review-mode`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"on":false}' });
    await until('review mode off', () => page.evaluate(() => !document.body.classList.contains('review')));
  });

  test('the setting off (Voice settings menu): nothing plays by itself; on again, the pending one plays', { timeout: 30_000 }, async () => {
    said.length = acks.length = 0;
    await page.locator('#btn-voice-opts').click();
    const opt = page.locator('.vo-menu .vo-aloud');
    assert.equal(await opt.getAttribute('aria-checked'), 'true');
    assert.match(await opt.innerText(), /Read updates aloud when this window is in focus/);
    await opt.click();
    assert.equal(await page.evaluate(() => localStorage.getItem('upa.updatesAloud')), '0');
    await newUpdate();
    await until('the pill', async () => (await pillText(page)) === '1 update');
    await setFocus(page, false, false);
    await setFocus(page, true, true);
    await sleep(2000);
    assert.equal(said.length, 0);
    await page.locator('#btn-voice-opts').click();
    await page.locator('.vo-menu .vo-aloud').click();
    await until('spoken', () => said.length === 1);
  });
});
