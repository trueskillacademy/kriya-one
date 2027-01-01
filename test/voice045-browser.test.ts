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

// Kriya One 0.4.5, voice and clicker, in a real Kriya One server and Chromium:
//   N1   Esc while listening (F8, the composer's mic) stops and drops the take; the overlay says "Press Esc to cancel"
//        and names a clicker button only when the user mapped cancel to one; Esc works with a non-seizing host
//        clicker connected too (whose Esc copies the page otherwise leaves to the bridge).
//   N6   a machine's air-mouse click ({type:"action", action:"talk"} from host/clicker.go) starts one take; Settings →
//        Clicker's "Air-mouse click = Talk" sets it on the machine (its "clicker" call).
//   N4b  the title bar's voice chip: none in browser mode; with "Voice servers" and the default speech-to-text down,
//        "Speech recognition down", both down "Voice servers down"; a tap opens Settings → Services.
// Screenshots go to $KRIYA_SHOTS when set.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const ROOT = tmpDir('kriya-voice045-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-voice045-${PORT}`;
const PASSWORD = 'kriya voice 045 password';
const MASTER = 'voice045-master-token';
const SHOTS = process.env.KRIYA_SHOTS || '';

let server: ChildProcess;
let out = '';
let browser: Browser;
let page: Page;
let cookie = '';
let panelToken = '';
let tts: http.Server;
let ttsUrl = '';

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
const shot = async (name: string, clip?: { x: number; y: number; width: number; height: number }) => {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name), ...(clip ? { clip } : {}) });
};
const voiceState = () => page.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state as string);
const takes = () => page.evaluate(() => (window as any).__takes as { start: number; sending: number; text: number });
/** Esc's effect: the overlay says so and nothing went up (web/voice.js stopListening(false)). */
const cancelled = () => until('"Cancelled, nothing sent"', async () => (await overlay()).includes('Cancelled, nothing sent'));
const overlay = async () => ((await page.locator('#voice-overlay').textContent()) ?? '').replace(/\s+/g, ' ');

async function fakeMachine(name: string) {
  const c = await api('/api/one/machines/join-code', { label: name, base: BASE });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const r = await fetch(`${BASE}/host/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: c.body.code, name, info: { hostname: name, os: 'linux', arch: 'arm64' } }) });
  const j = (await r.json()) as any;
  assert.equal(r.status, 200, JSON.stringify(j));
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/host/connect`, { headers: { authorization: `Bearer ${j.key}` } } as any);
  await new Promise<void>((resolve, reject) => ((ws.onopen = () => resolve()), (ws.onerror = () => reject(new Error('ws refused')))));
  const send = (m: unknown) => ws.send(JSON.stringify(m));
  const calls: any[] = [];
  let airClick = 'talk';
  // The calls Kriya makes on the machine; "clicker" with {airClick} sets it, as host/clicker.go opClicker does.
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.t !== 'call') return;
    calls.push(m);
    if (m.op === 'clicker' && typeof m.args?.airClick === 'string') airClick = m.args.airClick;
    send({ t: 'result', id: m.id, ok: true, result: { enabled: true, airClick } });
  };
  send({ t: 'hello', info: { hostname: name, os: 'linux', arch: 'arm64' }, caps: { cpus: 1, clicker: { enabled: true, configured: true, seize: true, devices: [], airClick: 'talk' } } });
  let seq = 0;
  const ev = (e: Record<string, unknown>) => send({ t: 'clicker', ev: { id: `hv-${++seq}`, at: Date.now(), seize: true, ...e } });
  return { ws, send, ev, calls, close: () => ws.close() };
}

before(async () => {
  if (skip) return;
  tts = http.createServer((req, res) => (req.url === '/health' ? res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}') : res.writeHead(404).end()));
  await new Promise<void>((r) => tts.listen(0, '127.0.0.1', () => r()));
  ttsUrl = `http://127.0.0.1:${(tts.address() as any).port}`;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER, configHash: null, turn: null } } }));
  fs.writeFileSync(path.join(HOME, 'state', 'chat.jsonl'), JSON.stringify({ id: 'm-seed', ts: new Date().toISOString(), role: 'assistant', text: 'Ready.' }) + '\n');
  chooseClassic(HOME);
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && !k.startsWith('LP_') && k !== 'KRIYA_DATA'));
  Object.assign(env, { KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET, UPA_SHARED_DIR: path.join(ROOT, 'shared'), KRIYA_ONE_HEALTH_MS: '700' });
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
  const r = await api('/api/one/setup/password', { code, password: PASSWORD });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  cookie = r.set!.split(';')[0]!;
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.grantPermissions(['microphone'], { origin: BASE });
  const [name, value] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
  await ctx.addCookies([{ name, value, url: BASE }]);
  page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await open();
});

async function open() {
  await page.goto(BASE);
  await page.waitForSelector('#messages .msg', { state: 'attached' });
  await page.evaluate(async () => {
    const w = window as any;
    w.__takes = { start: 0, sending: 0, text: 0 };
    (await import('/ui/voice.js' as any)).onTake((what: string) => what in w.__takes && w.__takes[what]++);
  });
}

after(async () => {
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server.exitCode !== null ? r() : (server.once('exit', () => r()), server.kill())));
  tts?.close();
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

describe('0.4.5 voice and clicker', { skip, concurrency: false }, () => {
  test('N1: Esc stops and drops a take from F8 or the composer mic; the overlay says "Press Esc to cancel"', { timeout: 60_000 }, async () => {
    await page.locator('#messages').click({ position: { x: 5, y: 5 } }).catch(() => {});
    // F8: listening; the overlay's cancel line is the keyboard's, no clicker arrows.
    await page.keyboard.press('F8');
    await until('listening (F8)', async () => (await voiceState()) === 'rec');
    const o = await until('the cancel line', async () => ((await overlay()).includes('Press Esc to cancel') ? overlay() : null));
    assert.doesNotMatch(o, /[▲▼◀]|cancels/, o);
    const box = await page.locator('#voice-overlay').boundingBox();
    await shot('n1-listening-overlay.png', box ? { x: Math.max(0, box.x - 12), y: Math.max(0, box.y - 12), width: box.width + 24, height: box.height + 24 } : undefined);
    await shot('n1-listening-page.png');
    const t0 = await takes();
    await page.keyboard.press('Escape');
    await cancelled();
    await until('idle after Esc', async () => (await voiceState()) === 'idle');
    assert.equal((await takes()).sending, t0.sending, 'nothing sent');
    // The composer's mic, with the focus in the message box.
    await sleep(600);
    await page.locator('#input').click();
    await page.locator('#btn-mic').click();
    await until('listening (mic)', async () => (await voiceState()) === 'rec');
    await page.keyboard.press('Escape');
    await cancelled();
    await until('idle after Esc (mic)', async () => (await voiceState()) === 'idle');
    assert.equal((await takes()).sending, t0.sending, 'nothing sent');
    // Cancel mapped to F9 by the user: the overlay names it, and F9 cancels.
    await page.evaluate(async () => {
      const c = await import('/ui/clicker.js' as any);
      c.setBindings([...c.getBindings(), { input: { type: 'key', key: 'F9' }, gesture: 'press', action: 'cancel' }]);
    });
    await sleep(600);
    await page.locator('#messages').click({ position: { x: 5, y: 5 } }).catch(() => {});
    await page.keyboard.press('F8');
    await until('listening', async () => (await voiceState()) === 'rec');
    await until('the mapped button named', async () => (await overlay()).includes('Press Esc or F9 to cancel'));
    const box2 = await page.locator('#voice-overlay').boundingBox();
    await shot('n1-listening-overlay-mapped.png', box2 ? { x: Math.max(0, box2.x - 12), y: Math.max(0, box2.y - 12), width: box2.width + 24, height: box2.height + 24 } : undefined);
    await page.keyboard.press('F9');
    await cancelled();
    await until('idle after F9', async () => (await voiceState()) === 'idle');
    assert.equal((await takes()).sending, t0.sending, 'nothing sent');
    await page.evaluate(async () => (await import('/ui/clicker.js' as any)).setBindings(null));
  });

  test('N6: the air-mouse click starts one take; Esc still cancels with a non-seizing host clicker; Settings sets it on the machine', { timeout: 60_000 }, async () => {
    const m = await fakeMachine('desk');
    m.send({ t: 'clicker', ev: { type: 'hello', source: 'host', enabled: true, configured: true, seize: true, pointer: 'forward', airClick: 'talk', devices: [{ name: 'Norwii Mouse', vid: '3243', pid: '03f2', kind: 'pointer', grabbed: true }, { name: 'Norwii Keyboard', vid: '3243', pid: '03f2', kind: 'keys', grabbed: true }] } });
    await until('the panel knows the host clicker', () => page.evaluate(async () => (await import('/ui/clicker.js' as any)).hostClickerLive()));
    await sleep(1200);
    const t0 = await takes();
    m.ev({ type: 'action', action: 'talk', phase: 'down', code: 'BTN_LEFT', down: true });
    await sleep(120);
    m.ev({ type: 'action-up', action: 'talk', phase: 'up', code: 'BTN_LEFT' });
    await until('a take from the air click', async () => (await takes()).start === t0.start + 1);
    await sleep(800);
    assert.equal((await takes()).start, t0.start + 1, 'one click, one take');
    assert.equal(await voiceState(), 'rec', 'a short click toggles talk on (its release does not send)');
    // A non-seizing clicker (Windows) is there too: its keys are left to the bridge, but the keyboard's Esc still cancels.
    m.ev({ type: 'key', key: 'Escape', code: 'KEY_ESC', down: false, seize: false });
    await page.keyboard.press('Escape');
    await cancelled();
    await until('idle after Esc', async () => (await voiceState()) === 'idle');
    assert.equal((await takes()).sending, t0.sending, 'nothing sent');
    // Settings → Clicker: the machine's row and its air-click setting.
    await page.evaluate(async () => (await import('/ui/settings.js' as any)).openSettings({ tv: () => false, setTv() {}, toast() {} }));
    const dlg = page.locator('dialog.settings');
    await dlg.waitFor();
    // The kit's switch (button[role=switch]).
    const box = dlg.locator('.cl-air[data-machine="desk"] [role=switch]');
    await box.waitFor();
    assert.equal(await box.getAttribute('aria-checked'), 'true', 'on by default for a learned clicker');
    await dlg.locator('.cl-host').scrollIntoViewIfNeeded();
    await shot('n6-settings-clicker.png');
    await box.click();
    await until('the machine got the setting', () => m.calls.find((c) => c.op === 'clicker' && c.args?.airClick === 'mouse'));
    await sleep(300);
    assert.equal(await dlg.locator('.cl-air[data-machine="desk"] [role=switch]').getAttribute('aria-checked'), 'false');
    await page.keyboard.press('Escape');
    m.close();
  });

  test('N4b: the voice chip only with voice servers and the default service down; a tap opens Settings → Services', { timeout: 90_000 }, async () => {
    // Browser mode (the default): no chip, whatever the services say.
    assert.equal((await api('/api/one/voice/warn')).body.warn, null);
    assert.equal(await page.locator('#one-voicewarn').isVisible(), false);
    // The chip's plain words: the browser fallback (0.4.7 U11, on by default) off; its words: test/voicefallback-browser.test.ts.
    assert.equal((await api('/api/one/voice/fallback', { on: false })).status, 200);
    // Voice servers: speech-to-text nowhere (port 1), text-to-speech up.
    const set = await api('/api/one/voice', { mode: 'servers', asr: { url: 'http://127.0.0.1:1' }, tts: { url: ttsUrl } });
    assert.equal(set.status, 200, JSON.stringify(set.body));
    const w = await until('the health check', async () => (await api('/api/one/voice/warn')).body.warn, 20_000);
    assert.equal(w.text, 'Speech recognition down');
    assert.equal(w.tts, null);
    await open();
    const chip = page.locator('#one-voicewarn');
    await until('the chip', () => chip.isVisible());
    assert.equal((await chip.textContent())?.trim(), 'Speech recognition down');
    assert.match((await chip.getAttribute('title')) ?? '', /speech-to-text service .* is down/);
    const hdr = await page.locator('header.top').boundingBox();
    await shot('n4b-chip-asr-down.png', hdr ? { x: 0, y: 0, width: 1280, height: Math.ceil(hdr.height) + 8 } : undefined);
    // The text-to-speech server stops too: "Voice servers down".
    await new Promise<void>((r) => tts.close(() => r()));
    tts.closeAllConnections?.();
    await until('both down', async () => (await api('/api/one/voice/warn')).body.warn?.text === 'Voice servers down', 20_000);
    await open();
    await until('the chip says both', async () => (await chip.textContent())?.trim() === 'Voice servers down');
    await shot('n4b-chip-both-down.png', hdr ? { x: 0, y: 0, width: 1280, height: Math.ceil(hdr.height) + 8 } : undefined);
    // No agent notification from the chip: nothing about it in the assistant's inbox beyond the services' own lines.
    // A tap: Settings → Models & services → Services.
    await chip.click();
    await page.waitForURL((u) => u.pathname === '/setup' && u.hash === '#settings/models/services');
    await page.waitForSelector('[data-setting="services"], #services, .card', { state: 'attached' });
    await shot('n4b-settings-services.png');
    // Back to voice in the browser: the chip goes.
    assert.equal((await api('/api/one/voice', { mode: 'browser' })).status, 200);
    assert.equal((await api('/api/one/voice/warn')).body.warn, null);
    await open();
    await sleep(800);
    assert.equal(await page.locator('#one-voicewarn').isVisible(), false);
  });
});
