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

// R20 (founder, 3 Dec): the desk's Norwii, held by the desk's Kriya Host, went to the phone's Kriya One (used last)
// after the clicker had been off; only clicking back into the desk's window got it back. A machine's clicker drives the
// Kriya One window on that same machine (server/inbox.ts clickerRoute): the desk's panel and its Kriya Host reach Kriya
// One from the same address (Tailscale serve's x-forwarded-for: the desk's tailnet address). A Kriya One server
// (KRIYA_MODE=one), a fake desk machine on the real /host/connect WebSocket, two signed-in panels: the desk's and the
// phone's (another address), the phone focused last. Talk on the desk's clicker starts a take on the desk, not the
// phone; Settings → Clicker says "→ this window" on the desk; the phone choosing the desk's clicker takes it over.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const ROOT = tmpDir('kriya-clickerroute-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-clickerroute-${PORT}`;
const PASSWORD = 'kriya clicker route password';
const MASTER = 'clicker-route-master-token';
const DESK_IP = '100.65.224.89';
const PHONE_IP = '100.81.148.55';

let server: ChildProcess;
let out = '';
let browser: Browser;
let cookie = '';
let panelToken = '';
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

/** A signed-in panel that reaches Kriya One from `ip` (as through Tailscale serve). */
async function panel(ip: string): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 }, extraHTTPHeaders: { 'x-forwarded-for': ip } });
  await ctx.grantPermissions(['microphone'], { origin: BASE });
  const [name, value] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
  await ctx.addCookies([{ name, value, url: BASE }]);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error(`page error (${ip}):`, e.message));
  await page.goto(BASE);
  await page.waitForSelector('#messages .msg', { state: 'attached' });
  await page.evaluate(async () => {
    const w = window as any;
    w.__takes = 0;
    (await import('/ui/voice.js' as any)).onTake((what: string) => what === 'start' && w.__takes++);
    localStorage.setItem('upa.clicker.seen', '1');
  });
  return page;
}
const takes = (p: Page) => p.evaluate(() => (window as any).__takes as number);
const stopTake = (p: Page) => p.evaluate(async () => (await import('/ui/voice.js' as any)).stopListening(false));
const origin = (p: Page) => p.evaluate(async () => (await import('/ui/app/api.js' as any)).ORIGIN as string);
/**
 * The user at this panel now: in view and focused, as its tab tells the server (POST /api/panel/active, what
 * web/app/updates.js reportActive sends; said here directly: headless pages in separate contexts never have the focus).
 */
async function use(p: Page) {
  await p.evaluate(async () => (await import('/ui/app/api.js' as any)).api('/api/panel/active', { visible: true, focused: true }));
}

async function deskMachine() {
  const c = await api('/api/one/machines/join-code', { label: 'desk', base: BASE });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const r = await fetch(`${BASE}/host/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: c.body.code, name: 'desk', info: { hostname: 'desk', os: 'linux', arch: 'amd64' } }) });
  const j = (await r.json()) as any;
  assert.equal(r.status, 200, JSON.stringify(j));
  // The desk's Kriya Host, connected from the desk's address.
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/host/connect`, { headers: { authorization: `Bearer ${j.key}`, 'x-forwarded-for': DESK_IP } } as any);
  await new Promise<void>((resolve, reject) => ((ws.onopen = () => resolve()), (ws.onerror = () => reject(new Error('ws refused')))));
  const send = (m: unknown) => ws.send(JSON.stringify(m));
  send({ t: 'hello', info: { hostname: 'desk', os: 'linux', arch: 'amd64' }, caps: { cpus: 1, clicker: { enabled: true, configured: true, seize: true, devices: [] } } });
  send({ t: 'clicker', ev: { type: 'hello', source: 'host', enabled: true, configured: true, seize: true, pointer: 'forward', airClick: 'talk', devices: [{ name: 'Norwii BLE Presenter Dongle', vid: '3243', pid: '03f2', kind: 'pointer', grabbed: true }] } });
  let seq = 0;
  const talk = () => {
    send({ t: 'clicker', ev: { type: 'action', action: 'talk', phase: 'down', code: 'BTN_LEFT', down: true, id: `hdesk-${++seq}`, at: Date.now(), seize: true } });
    send({ t: 'clicker', ev: { type: 'action-up', action: 'talk', phase: 'up', code: 'BTN_LEFT', id: `hdesk-${++seq}`, at: Date.now(), seize: true } });
  };
  return { ws, talk, close: () => ws.close() };
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER, configHash: null, turn: null } } }));
  fs.writeFileSync(path.join(HOME, 'state', 'chat.jsonl'), JSON.stringify({ id: 'm-seed', ts: new Date().toISOString(), role: 'assistant', text: 'Ready.' }) + '\n');
  chooseClassic(HOME);
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && !k.startsWith('LP_') && k !== 'KRIYA_DATA'));
  Object.assign(env, { KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_SHARED_DIR: path.join(ROOT, 'shared'), KRIYA_HOST_DIST: path.join(ROOT, 'dist') });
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
  const fin = await api('/api/one/setup/finish', {});
  assert.equal(fin.status, 200, JSON.stringify(fin.body));
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
});

after(async () => {
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server.once('exit', () => r()), server.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

describe('a machine\'s clicker drives the Kriya One window on that machine (R20)', { skip }, () => {
  test('desk panel + phone panel, the phone used last: the desk clicker\'s Talk starts the take on the desk', { timeout: 180_000 }, async () => {
    const desk = await panel(DESK_IP);
    const phone = await panel(PHONE_IP);
    const m = await deskMachine();
    for (const p of [desk, phone]) await until('the panel knows the desk clicker', () => p.evaluate(async () => (await import('/ui/clicker.js' as any)).hostClickerLive()));
    const deskTab = await origin(desk);
    await use(desk);
    await use(phone); // the founder used Kriya One on the phone last
    m.talk();
    await until('a take on the desk', async () => (await takes(desk)) === 1);
    await sleep(800);
    assert.equal(await takes(phone), 0, 'the phone took no part');
    await stopTake(desk);
    // Both windows know where the desk's presses go: the desk's own (Settings → Clicker says so).
    const routeOn = (p: Page) => p.evaluate(async () => {
      const c = await import('/ui/clicker.js' as any);
      await c.refreshHostClicker();
      return c.hostClickerStatus()[0]?.route;
    });
    assert.deepEqual(await routeOn(desk), { tab: deskTab, why: 'machine' });
    const text = await desk.evaluate(async (here) => {
      const s = await import('/ui/settings.js' as any);
      const c = await import('/ui/clicker.js' as any);
      return s.hostClickerRouteText(c.hostClickerStatus()[0], here, false);
    }, deskTab);
    assert.equal(text, 'desk clicker → this window (Kriya One on desk itself)');
    // … in Settings → Clicker, with the switch to choose a window.
    await desk.evaluate(async () => (await import('/ui/settings.js' as any)).openSettings({ tv: () => false, setTv() {}, toast() {} }));
    await until('Settings → Clicker shows the route', async () => (await desk.locator('.cl-route [data-route="here"]').textContent().catch(() => ''))?.includes('desk clicker → this window'));
    assert.equal(await desk.locator('.cl-route button[role=switch]').getAttribute('aria-checked'), 'false');
    await desk.keyboard.press('Escape');
    // Settings → Clicker on the phone: "Send desk's clicker to this window": the phone gets it, until let go.
    const machine = await phone.evaluate(async () => (await import('/ui/clicker.js' as any)).hostClickerStatus()[0].machine as string);
    await phone.evaluate(async (id) => {
      const c = await import('/ui/clicker.js' as any);
      c.setClickerPin(id, true);
    }, machine);
    const phoneTab = await origin(phone);
    await until('the server routes the desk clicker to the phone', async () => (await routeOn(phone))?.tab === phoneTab);
    m.talk();
    await until('a take on the phone', async () => (await takes(phone)) === 1);
    assert.equal(await takes(desk), 1, 'not on the desk this time');
    await stopTake(phone);
    await phone.evaluate(async (id) => (await import('/ui/clicker.js' as any)).setClickerPin(id, false), machine);
    await until('back to the desk', async () => (await routeOn(desk))?.tab === deskTab);
    m.talk();
    await until('a take on the desk again', async () => (await takes(desk)) === 2);
    await stopTake(desk);
    // The desk's window closed: the window the user is at (the phone), as before.
    await desk.context().close();
    await until('the desk window gone from the route', async () => (await routeOn(phone))?.why === 'foremost');
    m.talk();
    await until('a take on the phone (no window on the desk)', async () => (await takes(phone)) === 2);
    await stopTake(phone);
    m.close();
  });
});
