import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// NAT-HOST6: the machine's "Allow sudo" switch (Settings → Devices → Machines → a machine → Actions). The server had
// the flag (hostlink.ts update: sudo; a host worker's sudo needs it, hostworkers.ts) but the panel had no control.
// Off by default; turning it on asks the owner first (a confirm); turning it off doesn't. API + browser, light + dark
// screenshots (KRIYA_HOST6_SHOTS=<folder>).

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const ROOT = tmpDir('kriya-host6-sudo-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-host6-${PORT}`;
const PASSWORD = 'kriya host6 test password';
const MASTER = 'host6-master-token';
const SHOTS = process.env.KRIYA_HOST6_SHOTS;

let server: ChildProcess;
let out = '';
let browser: Browser;
let cookie = '';
let panelToken = '';
const pageErrors: string[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(what: string, fn: () => T | Promise<T>, ms = 20_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v as NonNullable<T>;
    } catch (e) {
      last = e;
    }
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${(last as Error).message}` : ''}\n--- server ---\n${out.slice(-2000)}`);
}

const api = async (p: string, body?: unknown, o: { panel?: boolean; cookie?: boolean } = {}) => {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (o.cookie !== false) headers.cookie = cookie;
  if (o.panel !== false) headers['x-upa-panel'] = panelToken;
  const r = await fetch(BASE + p, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};

const LANDLOCK = { available: true, backend: 'landlock', reason: '', hint: '', network: true, landlockAbi: 6, bwrap: '', blocked: ['~/.ssh'] };

async function fakeMachine(name: string, caps: Record<string, unknown>) {
  const c = await api('/api/one/machines/join-code', { label: name, base: BASE });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const info = { hostname: name, os: 'linux', arch: 'arm64', version: '0.4.17', url: BASE, root: '/home/u/kriya-jobs' };
  const r = await fetch(`${BASE}/host/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: c.body.code, name, info }) });
  const j = (await r.json()) as any;
  assert.equal(r.status, 200, JSON.stringify(j));
  const calls: { op: string; args: any }[] = [];
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/host/connect`, { headers: { authorization: `Bearer ${j.key}` } } as any);
  await new Promise<void>((resolve, reject) => ((ws.onopen = () => resolve()), (ws.onerror = () => reject(new Error('ws refused')))));
  ws.send(JSON.stringify({ t: 'hello', info, caps }));
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data));
    if (m.t !== 'call') return;
    calls.push({ op: m.op, args: m.args });
    ws.send(JSON.stringify({ t: 'result', id: m.id, ok: true, result: { ok: true } }));
  };
  await until(`${name} online`, async () => (await api('/api/one/machines')).body.machines.find((m: any) => m.id === j.machine.id && m.online));
  return { id: j.machine.id as string, calls, close: () => ws.close() };
}

let box: Awaited<ReturnType<typeof fakeMachine>>;

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER, configHash: null, turn: null } } }));
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && !k.startsWith('LP_') && k !== 'KRIYA_DATA'));
  server = spawn(process.execPath, [path.join(REPO, 'server', 'main.ts')], {
    env: { ...env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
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
    http
      .get(`${BASE}/setup`, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' } }, (res) => {
        let t = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (t += c));
        res.on('end', () => resolve(t));
      })
      .on('error', reject),
  );
  panelToken = html.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(`${BASE}/api/one/setup/password`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-upa-panel': panelToken }, body: JSON.stringify({ code, password: PASSWORD }) });
  assert.equal(r.status, 200);
  cookie = r.headers.get('set-cookie')!.split(';')[0]!;
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);

  box = await fakeMachine('build-box', { cpus: 8, load: [0.5, 0.4, 0.3], docker: true, jobs: ['claude', 'task'], tmux: true, guard: LANDLOCK, claude: { found: true, path: '/u/claude', login: 'credentials', version: '2.1.322' } });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
});

after(async () => {
  box?.close();
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server.once('exit', () => r()), server.kill()));
  fs.rmSync(ROOT, { recursive: true, force: true });
});

const sudoOf = async () => (await api('/api/one/machines')).body.machines.find((m: any) => m.id === box.id).sudo;

describe('NAT-HOST6 · Allow sudo on a machine', { skip }, () => {
  test('API: off by default; a boolean turns it on and off; anything else is refused', async () => {
    assert.equal(await sudoOf(), false);
    assert.equal((await api(`/api/one/machines/${box.id}/sudo`, { on: 'yes' })).status, 400);
    assert.equal((await api(`/api/one/machines/${box.id}/sudo`, {})).status, 400);
    assert.equal((await api('/api/one/machines/nosuchbox/sudo', { on: true })).status, 404);
    assert.equal((await api(`/api/one/machines/${box.id}/sudo`, { on: true }, { panel: false })).status >= 400, true, 'needs the panel token');
    assert.equal(await sudoOf(), false);
    let r = await api(`/api/one/machines/${box.id}/sudo`, { on: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.sudo, true);
    assert.equal(await sudoOf(), true);
    r = await api(`/api/one/machines/${box.id}/sudo`, { on: false });
    assert.equal(r.body.sudo, false);
    assert.equal(await sudoOf(), false);
  });

  test('panel: the switch on the Actions tab, off; turning it on asks first (Cancel keeps it off); off without asking', async () => {
    for (const scheme of ['light', 'dark'] as const) {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: scheme });
      const [k, v] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
      await ctx.addCookies([{ name: k, value: v, url: BASE }]);
      const page = await ctx.newPage();
      page.on('pageerror', (e) => pageErrors.push(e.message));
      await page.goto(`${BASE}/setup#settings/devices/machines`);
      const row = page.locator(`li.mc-row[data-machine="${box.id}"]`);
      await row.waitFor({ state: 'visible' });
      await row.locator('button.mc-row-trigger').click();
      const dlg = page.locator(`dialog.mc-dialog[data-machine="${box.id}"]`);
      await dlg.waitFor({ state: 'visible' });
      await dlg.locator('[role=tab][data-tab=actions]').click();
      const sw = dlg.locator('[name="machine-sudo"]');
      await sw.waitFor({ state: 'visible' });
      assert.equal(await sw.isChecked(), false, 'off by default');
      const card = dlg.locator('[data-machine-sudo]');
      assert.match((await card.innerText()) ?? '', /Allow sudo/);

      // On: a confirm; Cancel leaves it off (UI and server).
      await sw.click();
      const ask = page.locator('dialog.k-dialog[open][data-tone=danger]');
      await ask.waitFor({ state: 'visible' });
      assert.match(await ask.innerText(), /sudo/i);
      if (SHOTS) {
        fs.mkdirSync(SHOTS, { recursive: true });
        await page.waitForTimeout(600); // the dialog's opening animation
        await page.screenshot({ path: path.join(SHOTS, `host6-sudo-confirm-${scheme}.png`) });
      }
      await ask.getByRole('button', { name: 'Cancel' }).click();
      await until('confirm closed', async () => (await page.locator('dialog.k-dialog[open][data-tone=danger]').count()) === 0);
      await until('switch back off', async () => !(await sw.isChecked()));
      assert.equal(await sudoOf(), false);

      // On, confirmed.
      await sw.click();
      await page.locator('dialog.k-dialog[open][data-tone=danger]').getByRole('button', { name: 'Allow sudo' }).click();
      await until('sudo on', async () => (await sudoOf()) === true);
      await until('switch on', async () => dlg.locator('[name="machine-sudo"]').isChecked());
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `host6-sudo-on-${scheme}.png`) });

      // Off: no question.
      await dlg.locator('[name="machine-sudo"]').click();
      await until('sudo off', async () => (await sudoOf()) === false);
      assert.equal(await page.locator('dialog.k-dialog[open][data-tone=danger]').count(), 0);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `host6-sudo-off-${scheme}.png`) });
      await ctx.close();
    }
    assert.deepEqual(pageErrors, []);
  });
});
