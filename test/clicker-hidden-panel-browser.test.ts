import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { chooseClassic } from './welcome.ts';
import { ownHome } from './ownhome.ts';

// R15 (0.4.9): after Kriya One restarted (the 0.4.9-dev.1 update) a Kriya Host clicker's presses stopped reaching the
// panel on the desk. The server sends a press to the one panel tab the user is at (server/inbox.ts foremostPanel: the
// tabs in view first, then the one active last), and each tab says whether it is in view (POST /api/panel/active,
// web/app/updates.js reportActive). A panel inside the launchpad stays mounted in a display:none iframe while another
// agent is shown; such an iframe still says document.visibilityState 'visible', so it told the server "in view". When
// its stream (re)connected after the desk tab's, as after a restart, it became `to`, and it drops every press
// (web/clicker.js fromBridge: not on screen): no tab acted. The fix: a tab is in view only when it is on screen
// (web/onscreen.js onScreen), and says so again whenever the launchpad shows or hides it.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const ROOT = tmpDir('kriya-clickerhidden-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-clickerhidden-${PORT}`;
const MASTER = 'clicker-hidden-master-token';

let server: ChildProcess;
let out = '';
let browser: Browser;
let ctx: BrowserContext;
let cookie = '';
let panelToken = '';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 15_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v as NonNullable<T>;
    } catch {}
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}\n--- server ---\n${out.slice(-2000)}`);
}
const api = async (p: string, body?: unknown) => {
  const r = await fetch(BASE + p, { method: body === undefined ? 'GET' : 'POST', headers: { cookie, 'x-upa-panel': panelToken, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, set: r.headers.get('set-cookie'), body: (await r.json().catch(() => null)) as any };
};

async function openPanel(): Promise<Page> {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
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

async function machine(name: string) {
  const c = await api('/api/one/machines/join-code', { label: name, base: BASE });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const r = await fetch(`${BASE}/host/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: c.body.code, name, info: { hostname: name, os: 'linux', arch: 'amd64' } }) });
  const j = (await r.json()) as any;
  assert.equal(r.status, 200, JSON.stringify(j));
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/host/connect`, { headers: { authorization: `Bearer ${j.key}` } } as any);
  await new Promise<void>((resolve, reject) => ((ws.onopen = () => resolve()), (ws.onerror = () => reject(new Error('ws refused')))));
  const send = (m: unknown) => ws.send(JSON.stringify(m));
  send({ t: 'hello', info: { hostname: name, os: 'linux', arch: 'amd64' }, caps: { cpus: 1, clicker: { enabled: true, configured: true, seize: true, devices: [] } } });
  send({ t: 'clicker', ev: { type: 'hello', source: 'host', enabled: true, configured: true, seize: true, pointer: 'os', airClick: 'talk', devices: [{ name: 'Norwii BLE Presenter Dongle', vid: '3243', pid: '03f2', kind: 'pointer', grabbed: true }] } });
  let seq = 0;
  const talk = () => {
    send({ t: 'clicker', ev: { type: 'action', action: 'talk', phase: 'down', code: 'BTN_LEFT', down: true, id: `hdesk-${++seq}`, at: Date.now(), seize: true } });
    send({ t: 'clicker', ev: { type: 'action-up', action: 'talk', phase: 'up', code: 'BTN_LEFT', id: `hdesk-${++seq}`, at: Date.now() + 50, seize: true } });
  };
  return { talk, close: () => ws.close() };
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
  const r = await api('/api/one/setup/password', { code, password: 'kriya clicker hidden password' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  cookie = r.set!.split(';')[0]!;
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.grantPermissions(['microphone'], { origin: BASE });
  const [name, value] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
  await ctx.addCookies([{ name, value, url: BASE }]);
});

after(async () => {
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server.once('exit', () => r()), server.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

test('a panel the launchpad keeps hidden, connected after the desk tab: the press still reaches the desk tab', { skip, timeout: 120_000 }, async () => {
  const desk = await openPanel();
  await sleep(300);
  // The launchpad's copy of the same panel, its stream opened later (as after a restart), then hidden by the launchpad.
  const hidden = await openPanel();
  await hidden.evaluate(async () => (await import('/ui/onscreen.js' as any)).setShown(false));
  await sleep(500);
  const m = await machine('desk');
  await until('the desk tab knows the host clicker', () => desk.evaluate(async () => (await import('/ui/clicker.js' as any)).hostClickerLive()));
  m.talk();
  await until('a take in the desk tab (the tab on screen)', async () => (await takes(desk)) === 1, 8_000);
  await sleep(500);
  assert.equal(await takes(desk), 1, 'one press, one take');
  assert.equal(await takes(hidden), 0, 'the hidden panel never acts');
  // The launchpad shows that panel again (the user switched to it) and it is the one the user is at: it gets the press.
  await desk.evaluate(async () => (await import('/ui/onscreen.js' as any)).setShown(false));
  await hidden.evaluate(async () => (await import('/ui/onscreen.js' as any)).setShown(true));
  await sleep(500);
  await desk.evaluate(async () => (await import('/ui/voice.js' as any)).stopListening(false));
  m.talk();
  await until('a take in the panel shown again', async () => (await takes(hidden)) === 1, 8_000);
  assert.equal(await takes(desk), 1, 'the desk tab, hidden now, does not act');
  m.close();
});
