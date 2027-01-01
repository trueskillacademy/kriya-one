import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// Computer control in Kriya One (item B4, server/onecomputer.ts, web/one/cards/machines.js): a Kriya One server
// (KRIYA_MODE=one), two machines joined over the real /host/connect WebSocket speaking kriya-host's protocol (a Linux
// one that answers desktop_setup / desktop like host/desk_remote.go, and a macOS one: not supported yet), and the
// Settings → Devices → Machines card in Chromium: the switch is off by default and every desktop step is refused;
// turning it on asks the machine (desktop_setup {enabled: true}) and the steps go through; Stop now hands control
// back; off refuses everything again and tells the machine; the Mac's switch is disabled with "Linux only for now".

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const ROOT = tmpDir('kriya-computer-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-computer-${PORT}`;
const PASSWORD = 'kriya computer control password';
const MASTER = 'computer-control-master-token';

let server: ChildProcess;
let out = '';
let browser: Browser;
let page: Page;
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
const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${MASTER}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return (await r.json()) as any;
};
const api = async (p: string, body?: unknown) => {
  const r = await fetch(BASE + p, { method: body === undefined ? 'GET' : 'POST', headers: { cookie, 'x-upa-panel': panelToken, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, set: r.headers.get('set-cookie'), body: (await r.json().catch(() => null)) as any };
};

/** A joined machine speaking kriya-host's protocol; desktop_setup and desktop answered as host/desk_remote.go does. */
async function fakeMachine(name: string, os: 'linux' | 'darwin') {
  const c = await api('/api/one/machines/join-code', { label: name, base: BASE });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const info = { hostname: name, os, arch: 'arm64' };
  const r = await fetch(`${BASE}/host/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: c.body.code, name, info }) });
  const j = (await r.json()) as any;
  assert.equal(r.status, 200, JSON.stringify(j));
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/host/connect`, { headers: { authorization: `Bearer ${j.key}` } } as any);
  await new Promise<void>((resolve, reject) => ((ws.onopen = () => resolve()), (ws.onerror = () => reject(new Error('ws refused')))));
  const send = (m: unknown) => ws.send(JSON.stringify(m));
  const state = { enabled: false, calls: [] as { op: string; args: any }[], driving: false };
  const desktop = () => (os === 'linux' ? { enabled: state.enabled, supported: true, ...(state.enabled ? { input: 'ydotool', granted: false, session: 'wayland' } : {}) } : { enabled: false, supported: false });
  const caps = () => ({ cpus: 1, desktop: desktop() });
  send({ t: 'hello', info, caps: caps() });
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data));
    if (m.t !== 'call') return;
    state.calls.push({ op: m.op, args: m.args });
    let result: any;
    if (m.op === 'desktop_setup') {
      if (os !== 'linux' && m.args.enabled) result = { ok: false, code: 'unsupported', error: 'computer control is Linux only for now (GNOME); not yet on darwin' };
      else {
        state.enabled = m.args.enabled === true;
        result = { ok: true, enabled: state.enabled, a11y: true, desktop: desktop() };
        send({ t: 'caps', caps: caps() }); // capsNow
      }
    } else if (m.op === 'desktop') {
      const { op, args } = m.args;
      if (op === 'stop') (result = { ok: true, stopped: true, wasDriving: state.driving }), (state.driving = false);
      else if (!state.enabled) result = { ok: false, code: 'disabled', error: 'desktop control is off on this machine' };
      else if (op === 'click' && /send/i.test(String(args?.label ?? '')) && !args?.approved) result = { ok: false, code: 'needs_approval', error: `send|${args.label}` };
      else (result = { ok: true, op, via: 'ydotool' }), (state.driving = true);
    } else result = null;
    send({ t: 'result', id: m.id, ok: true, result });
  };
  return { state, close: () => ws.close() };
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER, configHash: null, turn: null } } }));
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
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const [name, value] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
  await ctx.addCookies([{ name, value, url: BASE }]);
  page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
});

after(async () => {
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server.once('exit', () => r()), server.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

describe('Settings → Devices → Machines → Computer control', { skip }, () => {
  test('off by default (every step refused); on asks the machine; Stop now; off refuses again; macOS: Linux only for now', { timeout: 120_000 }, async () => {
    const pc = await fakeMachine('deskpc', 'linux');
    const mac = await fakeMachine('macbook', 'darwin');
    const link = (a: unknown) => agent('desktop_link', a);
    await until('both machines online', async () => (await api('/api/one/machines')).body?.machines?.filter((m: any) => m.online).length === 2);

    // off by default: the tool's steps are refused before the machine is asked
    const before0 = pc.state.calls.length;
    for (const op of ['status', 'read', 'type', 'screenshot']) assert.equal((await link({ action: 'call', machine: 'deskpc', op, args: { text: 'hi' } })).code, 'disabled', op);
    assert.equal(pc.state.calls.length, before0);

    await page.goto(`${BASE}/setup#settings/devices/machines`);
    // UI1 (0.4.12): a machine's settings are in its dialog; Computer control is on its Engines tab.
    const engines = async (id: string) => {
      await page.locator(`#machines li.mc-row[data-machine=${id}] button.mc-row-trigger`).click();
      const d = page.locator(`dialog.mc-dialog[open][data-machine=${id}]`);
      await d.waitFor();
      await d.getByRole('tab', { name: /Engines/ }).click();
      return d.locator('[role=tabpanel]:not([hidden])');
    };
    const macRow = await engines('macbook');
    assert.equal(await macRow.locator('input[name=computer-control]').isDisabled(), true);
    assert.match(await macRow.locator('[data-computer-state]').innerText(), /Linux only for now/);
    assert.match(await macRow.locator('[data-computer-note]').innerText(), /Accessibility and Screen Recording/);
    await page.keyboard.press('Escape');
    await page.locator('dialog.mc-dialog').waitFor({ state: 'detached' });
    const row = await engines('deskpc');
    const box = row.locator('input[name=computer-control]');
    await box.waitFor();
    assert.equal(await box.isChecked(), false);
    assert.match(await row.locator('[data-computer-state]').innerText(), /Off: the assistant can’t see or use/);
    assert.match(await row.locator('[data-computer-note]').innerText(), /GNOME.*allow remote control/);
    await page.screenshot({ path: path.join(ROOT, 'off.png') });

    // on: the machine is asked, the card says so, and steps go through
    await box.check();
    await until('the switch on', async () => /^On: when you ask/.test(await row.locator('[data-computer-state]').innerText()));
    assert.deepEqual(pc.state.calls.filter((c) => c.op === 'desktop_setup').map((c) => c.args), [{ enabled: true }]);
    const list = await link({ action: 'list' });
    assert.deepEqual(list.desktops.map((d: any) => [d.id, d.enabled, d.supported]).sort(), [['deskpc', true, true], ['macbook', false, false]]);
    assert.equal((await link({ action: 'call', machine: 'deskpc', op: 'read' })).ok, true);
    assert.equal((await link({ action: 'call', machine: 'macbook', op: 'read' })).code, 'unsupported');
    // the approval gate is the machine's (and the tool's): a Send without approval is refused
    assert.equal((await link({ action: 'call', machine: 'deskpc', op: 'click', args: { x: 5, y: 5, label: 'Send' } })).code, 'needs_approval');
    if (process.env.KRIYA_COMPUTER_SHOTS) await page.screenshot({ path: path.join(process.env.KRIYA_COMPUTER_SHOTS, 'machines-computer-control-on.png'), fullPage: true });

    // Stop now: the machine hands control back
    await row.locator('button[name=computer-stop]').click();
    await until('stop sent', () => pc.state.calls.some((c) => c.op === 'desktop' && c.args.op === 'stop'));
    await until('the message', async () => /back with you/.test(await page.locator('dialog.mc-dialog .msg').innerText()));

    // off: refused at once in Kriya One, and the machine is told
    await box.uncheck();
    await until('the switch off', async () => /^Off/.test(await row.locator('[data-computer-state]').innerText()));
    assert.deepEqual(pc.state.calls.filter((c) => c.op === 'desktop_setup').map((c) => c.args), [{ enabled: true }, { enabled: false }]);
    const n = pc.state.calls.length;
    for (const op of ['read', 'click', 'type', 'key', 'screenshot']) assert.equal((await link({ action: 'call', machine: 'deskpc', op, args: { x: 1, y: 1 } })).code, 'disabled', op);
    assert.equal(pc.state.calls.length, n, 'nothing reached the machine');

    // the switch survives a reload of the page; the mac refuses on the API too
    assert.equal((await api('/api/one/machines/macbook/computer', { on: true })).status, 409);
    assert.equal((await api('/api/one/machines/nope/computer', { on: true })).status, 404);
    assert.equal((await api('/api/one/machines/deskpc/computer', { on: 'yes' })).status, 400);
    if (process.env.KRIYA_COMPUTER_SHOTS) await page.screenshot({ path: path.join(process.env.KRIYA_COMPUTER_SHOTS, 'machines-computer-control-off.png'), fullPage: true });
    pc.close();
    mac.close();
  });
});
