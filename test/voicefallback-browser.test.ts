import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { chooseClassic } from './welcome.ts';
import { ownHome } from './ownhome.ts';

// 0.4.7 U11, the browser fallback, in the app with a real Kriya One server on "Voice servers":
//   - servers up: a take is heard by the speech-to-text server;
//   - the speech-to-text server goes down: the take is heard in this browser instead (its in-browser model), the voice
//     overlay says "Using this browser's voice: <server> is down" once, the title-bar chip says it while it lasts, and
//     the next take goes straight to the browser; a status that says the server is down does the same;
//   - the text-to-speech server down: the reply is spoken by this browser's model;
//   - the servers back: the next status switches back (takes and replies go to the servers), and the chip goes;
//   - the switch off (Settings → Voice): a take fails as before, nothing runs here;
//   - nothing about it in the assistant's inbox (N4).
// The in-browser models are a stand-in worker (/ui/voiceworker.js routed): the routing is under test, not the models
// (test/voicewarm-browser.test.ts loads the real ones).

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const ROOT = tmpDir('kriya-voicefallback-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-voicefallback-${PORT}`;
const MASTER = 'voicefallback-master-token';
const SHOTS = process.env.KRIYA_SHOTS || '';

let server: ChildProcess;
let out = '';
let browser: Browser;
let page: Page;
let cookie = '';
let panelToken = '';
const fakes: Record<'asr' | 'tts', { srv: http.Server | null; port: number; hits: number }> = { asr: { srv: null, port: 0, hits: 0 }, tts: { srv: null, port: 0, hits: 0 } };
const sent: string[] = []; // the app's requests to /api/voice/*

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
  throw new Error(`timed out waiting for ${what}${last ? `: ${(last as Error).message}` : ''}\n--- server ---\n${out.slice(-2000)}`);
}
const api = async (p: string, body?: unknown) => {
  const r = await fetch(BASE + p, { method: body === undefined ? 'GET' : 'POST', headers: { cookie, 'x-upa-panel': panelToken, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, set: r.headers.get('set-cookie'), body: (await r.json().catch(() => null)) as any };
};
const shot = async (name: string) => SHOTS && (fs.mkdirSync(SHOTS, { recursive: true }), await page.screenshot({ path: path.join(SHOTS, name) }));

const wav = (secs = 0.1, rate = 16000) => {
  const pcm = Buffer.alloc(Math.round(secs * rate) * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
};
/** Granite (asr) or Magpie (tts) as Kriya calls them; up() again on the same port after down(). */
async function up(kind: 'asr' | 'tts') {
  const f = fakes[kind];
  f.srv = http.createServer((req, res) => {
    const j = (b: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(b));
    if (req.url === '/health') return j({ status: 'ok' });
    f.hits++;
    if (kind === 'asr' && req.url?.startsWith('/v1/transcribe')) return void req.resume().on('end', () => j({ text: 'heard by the server' }));
    if (kind === 'tts' && req.url === '/v1/voices') return j({ voices: [{ id: 'Aria' }], default: 'Aria' });
    if (kind === 'tts' && req.url === '/v1/tts') return void req.resume().on('end', () => res.writeHead(200, { 'content-type': 'audio/wav' }).end(wav(0.2, 22050)));
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => f.srv!.listen(f.port, '127.0.0.1', () => r()));
  f.port = (f.srv.address() as { port: number }).port;
}
async function down(kind: 'asr' | 'tts') {
  const s = fakes[kind].srv;
  fakes[kind].srv = null;
  if (s) await new Promise<void>((r) => (s.close(() => r()), s.closeAllConnections?.()));
}

// The stand-in for web/voiceworker.js: the same messages, instant answers; it counts what it did on the page.
const FAKE_WORKER = `
self.onmessage = (ev) => {
  const { id, op, text } = ev.data ?? {};
  const ok = (r, t = []) => self.postMessage({ id, ok: true, ...r }, t);
  if (op === 'init') return ok({ device: 'wasm', gpu: null });
  if (op === 'load') return ok({ device: 'wasm', ms: 1, cached: true });
  if (op === 'asr') return ok({ text: 'heard in this browser', ms: 1, audioS: 1, device: 'wasm' });
  if (op === 'tts') { const a = new Float32Array(2400); return ok({ audio: a, rate: 24000, ms: 1, device: 'wasm' }, [a.buffer]); }
  if (op === 'vad') return ok({ p: 0 });
  return ok({});
};`;

/** A take's audio through web/voice.js transcribe() (what a take does at its end), in the app page. */
const transcribe = () =>
  page.evaluate(async () => {
    const v = await import('/ui/voice.js' as any);
    const { encodeWav } = v;
    return (await v.transcribe(encodeWav([new Float32Array(16000)], 16000))) as string;
  });
/** What the app's minute check does with /api/voice/status (web/app/voice-ui.js checkVoice). */
const refreshStatus = () => page.evaluate(async () => (await import('/ui/voice.js' as any)).voiceStatusSeen(await (await fetch('/api/voice/status')).json()));
const overlayVoice = () => page.evaluate(async () => {
  const v = (await import('/ui/voice.js' as any)).voice;
  return `${v.status} | ${v.hint}`;
});
const clearOverlay = () => page.evaluate(async () => {
  const v = (await import('/ui/voice.js' as any)).voice;
  v.status = '';
  v.hint = '';
});
const chipText = async () => ((await page.locator('#one-voicewarn').isVisible()) ? ((await page.locator('#one-voicewarn').textContent()) ?? '').trim() : '');

before(async () => {
  if (skip) return;
  await up('asr');
  await up('tts');
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER, configHash: null, turn: null } } }));
  fs.writeFileSync(path.join(HOME, 'state', 'chat.jsonl'), JSON.stringify({ id: 'm-seed', ts: new Date().toISOString(), role: 'assistant', text: 'Ready.' }) + '\n');
  chooseClassic(HOME);
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && !k.startsWith('LP_') && k !== 'KRIYA_DATA'));
  Object.assign(env, { KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET, UPA_SHARED_DIR: path.join(ROOT, 'shared'), KRIYA_ONE_HEALTH_MS: '500', KRIYA_ONE_CLI: '0' });
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => {
      out += d;
      if (String(d).includes('upa: http')) resolve();
    });
    server.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([A-Z0-9-]+)/)?.[1] ?? '';
  const html = await new Promise<string>((resolve, reject) =>
    http.get(`${BASE}/setup`, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' } }, (res) => {
      let t = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (t += c));
      res.on('end', () => resolve(t));
    }).on('error', reject));
  panelToken = html.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await api('/api/one/setup/password', { code, password: 'kriya voice fallback password' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  cookie = r.set!.split(';')[0]!;
  const v = await api('/api/one/voice', { mode: 'servers', asr: { url: `http://127.0.0.1:${fakes.asr.port}` }, tts: { url: `http://127.0.0.1:${fakes.tts.port}` } });
  assert.equal(v.status, 200, JSON.stringify(v.body));
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.route('**/ui/voiceworker.js', (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_WORKER }));
  const [name, value] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
  await ctx.addCookies([{ name, value, url: BASE }]);
  page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  page.on('request', (q) => q.url().includes('/api/voice/') && sent.push(new URL(q.url()).pathname));
  await page.goto(BASE);
  await page.waitForSelector('#messages .msg', { state: 'attached' });
});

after(async () => {
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server.exitCode !== null ? r() : (server.once('exit', () => r()), server.kill())));
  await down('asr');
  await down('tts');
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

describe('0.4.7 U11: the browser fallback', { skip, concurrency: false }, () => {
  test('speech-to-text down → this browser hears it, says so once; back up → the server again', { timeout: 90_000 }, async () => {
    await refreshStatus();
    assert.equal(await transcribe(), 'heard by the server');
    assert.equal(await chipText(), '', 'no chip while all is up');

    await down('asr');
    sent.length = 0;
    // The take's server call fails (503): heard here instead, and the overlay says why, once.
    assert.equal(await transcribe(), 'heard in this browser');
    assert.deepEqual(sent.filter((p) => p === '/api/voice/transcribe'), ['/api/voice/transcribe'], 'the server was tried once');
    const said = await overlayVoice();
    assert.match(said, /^Using this browser’s voice: speech-to-text \(127\.0\.0\.1:\d+\) is down \| $/);
    // The title-bar chip says it at once (this page's fallback), and keeps saying it.
    assert.match(await until('the chip', chipText), /^Using this browser’s voice: speech-to-text \(127\.0\.0\.1:\d+\) is down$/);
    await shot('u11-asr-down.png');
    // The next take goes straight to this browser, without the notice again.
    await clearOverlay();
    sent.length = 0;
    assert.equal(await transcribe(), 'heard in this browser');
    assert.deepEqual(sent.filter((p) => p === '/api/voice/transcribe'), [], 'no server call while it is down');
    assert.equal(await overlayVoice(), ' | ', 'said once');
    // The minute's status still says down: still here.
    await refreshStatus();
    assert.equal(await transcribe(), 'heard in this browser');

    // Back up: the next status switches back; the chip goes (it re-checks the server).
    await up('asr');
    await until('the status says up', async () => (await api('/api/voice/status')).body.asr === true);
    await refreshStatus();
    sent.length = 0;
    assert.equal(await transcribe(), 'heard by the server');
    assert.deepEqual(sent.filter((p) => p === '/api/voice/transcribe'), ['/api/voice/transcribe']);
    await until('the chip goes', async () => (await chipText()) === '', 20_000);
  });

  test('a status that says the server is down routes the take here before any failed call', { timeout: 60_000 }, async () => {
    await down('asr');
    await until('the status says down', async () => (await api('/api/voice/status')).body.fallback?.down?.asr === true);
    await clearOverlay();
    await refreshStatus();
    sent.length = 0;
    assert.equal(await transcribe(), 'heard in this browser');
    assert.deepEqual(sent.filter((p) => p === '/api/voice/transcribe'), []);
    assert.match(await overlayVoice(), /Using this browser’s voice/, 'a new episode is said again');
    await up('asr');
    await until('up', async () => (await api('/api/voice/status')).body.asr === true);
    await refreshStatus();
    assert.equal(await transcribe(), 'heard by the server');
  });

  test('text-to-speech down → the reply is spoken here; back up → by the server', { timeout: 60_000 }, async () => {
    await refreshStatus();
    await down('tts');
    sent.length = 0;
    const spoke = await page.evaluate(async () => (await import('/ui/voice.js' as any)).speak('Hello from the fallback.'));
    assert.equal(spoke, true, 'spoken');
    assert.deepEqual(sent.filter((p) => p === '/api/voice/tts'), ['/api/voice/tts'], 'the server was tried once, then this browser');
    assert.match(await chipText(), /^Using this browser’s voice: text-to-speech \(127\.0\.0\.1:\d+\) is down$/);
    sent.length = 0;
    assert.equal(await page.evaluate(async () => (await import('/ui/voice.js' as any)).speak('And again.')), true);
    assert.deepEqual(sent.filter((p) => p === '/api/voice/tts'), [], 'straight here while it is down');
    await up('tts');
    await until('up', async () => (await api('/api/voice/status')).body.tts === true);
    await refreshStatus();
    sent.length = 0;
    const hits = fakes.tts.hits;
    await page.evaluate(async () => (await import('/ui/voice.js' as any)).speak('Back on the server.'));
    assert.ok(sent.includes('/api/voice/tts'), 'the server again');
    assert.ok(fakes.tts.hits > hits, 'Magpie was asked');
  });

  test('the switch off (Settings → Voice): a take fails as before, nothing runs here; nothing in the inbox', { timeout: 60_000 }, async () => {
    // Settings → Voice: the switch is there, on; off saves at once.
    await page.goto(`${BASE}/setup#settings/voice/voice`);
    const sw = page.locator('[data-voice-fallback] [role=switch]');
    await sw.waitFor();
    assert.equal(await sw.getAttribute('aria-checked'), 'true', 'on by default');
    await shot('u11-settings-switch.png');
    await sw.click();
    await until('saved', async () => (await api('/api/one/state')).body.voice.fallback === false);
    await page.goto(BASE);
    await page.waitForSelector('#messages .msg', { state: 'attached' });
    await down('asr');
    await until('down', async () => (await api('/api/voice/status')).body.asr === false);
    await refreshStatus();
    await assert.rejects(transcribe(), /speech server isn't reachable/i);
    assert.equal(await chipText().then((t) => /browser/.test(t)), false, 'no "Using this browser’s voice"');
    const f = path.join(HOME, 'state', 'state.json');
    const inbox = fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')).inbox ?? []) : [];
    assert.deepEqual(inbox.filter((i: any) => /browser|fallback|down|speech|voice/i.test(`${i.from} ${i.text}`)), [], 'nothing in the inbox (N4)');
    await up('asr');
  });
});
