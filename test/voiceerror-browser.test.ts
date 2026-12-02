import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page, Route } from 'playwright-core';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// 0.4.9 R10b: a voice message that fails is said in plain words, never with the engine's ("Not sent: memory access out
// of bounds"). The real panel and agent server, headless Chromium with a fake mic:
// - this browser's speech engine traps every time (a stand-in worker): "Speech recognition stopped working in this
//   browser. Your recording is saved: Resend, or switch the speech model in Settings → Voice & speech", with Resend, a
//   link to that settings section, and the trap only behind "details"; the recording is really kept, so Resend (the
//   engine works again) sends it;
// - the speech server is down: "The speech server (Granite on build-box:8150) isn't answering", the service and its
//   machine from /api/voice/status;
// - a reply the voice server couldn't speak: the same plain words in the voice overlay, the server's behind "details".
// VE_SHOTS=<dir> saves light and dark screenshots of each failed message there. Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const pwDir = path.join(process.env.HOME ?? '', '.cache', 'ms-playwright');
const newestPw = () => {
  try {
    const d = fs.readdirSync(pwDir).filter((x) => /^chromium-\d+$/.test(x)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
    for (const x of d) for (const sub of ['chrome-linux-arm64', 'chrome-linux64', 'chrome-linux']) if (fs.existsSync(path.join(pwDir, x, sub, 'chrome'))) return path.join(pwDir, x, sub, 'chrome');
  } catch {}
  return undefined;
};
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium', newestPw()].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const SHOTS = process.env.VE_SHOTS ?? '';
const HOME = tmpDir('upa-voiceerror-');
const SERVICES = path.join(HOME, 'services.json');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;

let server: ChildProcess;
let browser: Browser;
let ctx: BrowserContext;
let page: Page;
const pageErrors: string[] = [];

/** The voice engine the page is told about: 'servers' (the real status) or 'browser' (this browser's, a stand-in worker). */
let engine: 'servers' | 'browser' = 'servers';
/** The stand-in worker's speech-to-text: 'trap' (a WebAssembly trap every time) or 'ok'. Read per call. */
let workerAsr: 'trap' | 'ok' = 'trap';
let asrText = '';
const TRAP = 'memory access out of bounds';
const SERVER_RAW = 'The speech server isn’t reachable at http://build-box:8150. Check the Granite service in Settings → Models & services.';

const STAND_IN = `
self.onmessage = async (ev) => {
  const { id, op, model } = ev.data ?? {};
  const reply = (r) => self.postMessage({ id, ok: true, ...r });
  const fail = (m) => self.postMessage({ id, error: m });
  if (op === 'init') return reply({ device: 'wasm', gpu: null });
  if (op === 'load' || op === 'unload' || op === 'vadReset') return reply({ device: 'wasm', ms: 1 });
  if (op === 'vad') return reply({ p: 0 });
  if (op === 'tts') return reply({ audio: new Float32Array(2400), rate: 24000, ms: 1, parts: 1 });
  if (op === 'asr') {
    const m = await (await fetch('/__test/asr')).json();
    if (m.mode === 'trap') return fail(${JSON.stringify(TRAP)});
    return reply({ text: m.text, ms: 5, audioS: 1, device: 'wasm' });
  }
  fail('no ' + op);
};`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 20_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v as NonNullable<T>;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}
const state = (p: Page) => p.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state as string);
const kept = (p: Page) => p.evaluate(async () => (await import('/ui/voicekeep.js' as any)).keptTakes()) as Promise<any[]>;
const userTexts = async () => ((await (await fetch(`${BASE}/api/state`)).json()) as any).chat.filter((m: any) => m.role === 'user').map((m: any) => m.text) as string[];

async function say(p: Page, ms = 1500) {
  await until('idle', async () => (await state(p)) === 'idle');
  await p.click('#btn-talk');
  await until('recording', () => p.evaluate(async () => (await import('/ui/voice.js' as any)).voice.level.length > 0));
  await sleep(ms);
  await p.evaluate(async () => void (await import('/ui/voice.js' as any)).stopListening(true));
}

async function shot(name: string, el: string) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme as 'light' | 'dark' });
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    await sleep(200);
    await page.locator(el).last().screenshot({ path: path.join(SHOTS, `${name}-${theme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => document.documentElement.removeAttribute('data-theme'));
}

/** The status as the server says it, or (engine 'browser') voice in this browser with Moonshine base on WASM. */
async function onStatus(route: Route) {
  if (engine === 'servers') return route.continue();
  return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ engine: 'browser', asr: true, tts: true, configured: { asr: true, tts: true }, browser: { asr: 'moonshine-base', tts: 'kitten-nano', device: 'wasm', language: 'en', autoStop: false }, keywords: [], revisions: {}, mirror: false, voices: [], voice: null, httpsUrl: null, maxTakeS: 1200 }) });
}

before(async () => {
  if (skip) return;
  // The voice servers: on a machine called build-box (nothing answers there).
  fs.mkdirSync(HOME, { recursive: true });
  fs.writeFileSync(SERVICES, JSON.stringify({ services: { asr: { kind: 'asr', label: 'Granite', url: 'http://build-box:8150' }, tts: { kind: 'tts', label: 'Magpie', url: 'http://build-box:8178' } } }));
  const env: NodeJS.ProcessEnv = { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-voiceerror-${PORT}`, UPA_SERVICES_FILE: SERVICES, UPA_TOOLS: 'none' };
  delete env.UPA_ASR_URL;
  delete env.UPA_TTS_URL;
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  ctx = await browser.newContext({ viewport: { width: 900, height: 760 } });
  await ctx.grantPermissions(['microphone'], { origin: BASE });
  await ctx.route('**/api/voice/status', onStatus);
  await ctx.route('**/__test/asr', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ mode: workerAsr, text: asrText }) }));
  await ctx.route('**/ui/voiceworker.js', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'cache-control': 'no-store' }, body: STAND_IN }));
  // The speech server on build-box is down: the server says so (a 503, its own words), quickly.
  await ctx.route('**/api/voice/transcribe', async (route) => {
    const recording = await page.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state === 'rec').catch(() => false);
    if (recording) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: '' }) });
    return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: SERVER_RAW }) });
  });
  await ctx.route('**/api/voice/tts', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Speech server is busy' }) }));
  page = await ctx.newPage();
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(BASE);
  await page.waitForSelector('#input', { state: 'attached' });
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  spawnSync('tmux', ['-L', `upa-voiceerror-${PORT}`, 'kill-server']);
});

describe('voice failures in plain words (0.4.9 R10b)', { skip, concurrency: false }, () => {
  test('the status names each voice server and the machine it is on', async () => {
    const st = await (await fetch(`${BASE}/api/voice/status`)).json();
    assert.deepEqual(st.servers, { asr: { label: 'Granite', machine: 'build-box:8150' }, tts: { label: 'Magpie', machine: 'build-box:8178' } });
  });

  test('the speech server is down: its name and machine, Resend, the server’s words behind details', { timeout: 90_000 }, async () => {
    engine = 'servers';
    await say(page);
    const bubble = await until('the failed take', () => page.$('.vf-failed .vf-resend').then((b) => b && page.locator('.vf-failed').last()));
    const text = await bubble.locator('.vf-err').innerText();
    assert.equal(text, 'The speech server (Granite on build-box:8150) isn’t answering. Your recording is saved: Resend when it’s back.');
    const details = bubble.locator('details.vf-details');
    assert.equal(await details.locator('summary').innerText(), 'details');
    assert.equal(await details.evaluate((d) => (d as HTMLDetailsElement).open), false, 'closed until asked');
    assert.match(await details.locator('.vf-detail-text').textContent() ?? '', /isn’t reachable at http:\/\/build-box:8150/);
    assert.equal(await bubble.locator('a.vf-settings').count(), 0, 'no settings link for a server that is down');
    // The overlay said it in a few words, not the server's.
    const [k] = await kept(page);
    assert.equal(k.status, 'failed');
    assert.equal(k.error, text);
    assert.match(k.detail, /isn’t reachable/);
    await shot('voice-failed-server', '.vf-failed');
    await details.locator('summary').click();
    await shot('voice-failed-server-details', '.vf-failed');
    await page.evaluate(async () => {
      const keep = await import('/ui/voicekeep.js' as any);
      for (const r of await keep.keptTakes()) await keep.keepDrop(r.id);
    });
    await until('the bubble goes', async () => !(await page.$('.vf-failed')));
  });

  test('this browser’s engine traps: plain words, the settings link, Resend sends the kept recording', { timeout: 120_000 }, async () => {
    engine = 'browser';
    workerAsr = 'trap';
    await page.evaluate(async () => (await import('/ui/voice.js' as any)).voiceStatusSeen(await (await fetch('/api/voice/status')).json()));
    assert.equal(await page.evaluate(async () => (await import('/ui/browservoice.js' as any)).browserOn()), true);
    await say(page, 2000);
    await until('the overlay says it plainly', async () => /stopped working in this browser/.test(await page.locator('#voice-overlay, .voice-overlay').first().innerText().catch(() => '')));
    const overlay = await page.locator('.voice-overlay').first().innerText();
    assert.doesNotMatch(overlay, /out of bounds/, overlay);
    const bubble = await until('the failed take', () => page.$('.vf-failed .vf-resend').then((b) => b && page.locator('.vf-failed').last()));
    const text = await bubble.locator('.vf-err').innerText();
    assert.match(text, /^Speech recognition stopped working in this browser\. Your recording is saved: Resend, or switch the speech model in Settings → Voice & speech\.$/);
    assert.doesNotMatch(await bubble.innerText(), /out of bounds/, 'the trap is not on show');
    const link = bubble.locator('a.vf-settings');
    assert.equal(await link.getAttribute('href'), '/setup#settings/voice');
    assert.equal(await link.innerText(), 'Settings → Voice & speech');
    assert.match(await bubble.locator('details.vf-details .vf-detail-text').textContent() ?? '', /memory access out of bounds/);
    // The recording is really kept (on this device, all of it).
    const [k] = await kept(page);
    assert.equal(k.status, 'failed');
    const size = await page.evaluate(async (id) => (await (await import('/ui/voicekeep.js' as any)).keptAudio(id))?.size ?? 0, k.id);
    assert.ok(size > 16000, `kept ${size} bytes`);
    await shot('voice-failed-browser', '.vf-failed');
    await bubble.locator('details.vf-details summary').click();
    await shot('voice-failed-browser-details', '.vf-failed');

    // The engine works again (or another model was picked): Resend sends the same recording.
    workerAsr = 'ok';
    asrText = 'resent after the engine came back';
    await page.click('.vf-failed .vf-resend');
    await until('sent', async () => (await userTexts()).includes('resent after the engine came back'));
    await until('the bubble goes', async () => !(await page.$('.vf-failed')));
    assert.deepEqual(await kept(page), []);
  });

  test('a reply the voice server could not speak: plain words in the overlay, its words behind details', { timeout: 60_000 }, async () => {
    engine = 'servers';
    await page.evaluate(async () => (await import('/ui/voice.js' as any)).voiceStatusSeen(await (await fetch('/api/voice/status')).json()));
    await page.evaluate(async () => void (await import('/ui/voice.js' as any)).speak('Here is the reply.'));
    const vo = page.locator('.voice-overlay').first();
    await until('the overlay', async () => /isn’t answering/.test(await vo.innerText().catch(() => '')));
    const t = await vo.locator('.vo-status').innerText();
    assert.match(t, /^The voice server \(Magpie on build-box:8178\) isn’t answering, so the reply wasn’t spoken\./);
    assert.match(await vo.locator('details.vo-details').textContent() ?? '', /Speech server is busy/);
    await shot('voice-reply-failed-server', '.voice-overlay');
  });

  test('no page errors', { skip }, () => assert.deepEqual(pageErrors, []));
});
