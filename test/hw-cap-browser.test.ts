import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// HW-CAP browser & API test: Settings → Devices → Machines health warnings, telemetry,
// and optional collapsed "Advanced limits" (TasksMax / MemoryMax) per-machine overrides.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const ROOT = tmpDir('kriya-hwcap-ui-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-hwcap-${PORT}`;
const PASSWORD = 'kriya hwcap test password';
const MASTER = 'hwcap-master-token';
const SHOTS = process.env.KRIYA_HWCAP_SHOTS;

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

let healthyBox: Awaited<ReturnType<typeof fakeMachine>>;
let stressedBox: Awaited<ReturnType<typeof fakeMachine>>;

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

  healthyBox = await fakeMachine('spark-healthy', {
    cpus: 20,
    load: [1.4, 1.1, 0.9],
    docker: true,
    jobs: ['claude', 'task'],
    tmux: true,
    guard: LANDLOCK,
    claude: { found: true, path: '/u/claude', login: 'credentials', version: '2.1.322' },
    health: { conntrackCount: 1693, conntrackMax: 262144, conntrackPct: 0.6, workers: [{ job: 'hwok1', procs: 12, rssMB: 240 }], workerProcs: 12, workerRssMB: 240, scopeAvailable: true, tasksMax: 4096 },
  });
  stressedBox = await fakeMachine('spark-stressed', {
    cpus: 8,
    load: [34.2, 26.5, 19.0],
    docker: true,
    jobs: ['claude', 'task'],
    tmux: true,
    guard: LANDLOCK,
    claude: { found: true, path: '/u/claude', login: 'credentials', version: '2.1.322' },
    health: { conntrackCount: 240000, conntrackMax: 262144, conntrackPct: 91.6, workers: [{ job: 'hwrun1', procs: 3600, rssMB: 6144 }], workerProcs: 3600, workerRssMB: 6144, scopeAvailable: true, tasksMax: 4096 },
  });

  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
});

after(async () => {
  healthyBox?.close();
  stressedBox?.close();
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server.once('exit', () => r()), server.kill()));
  fs.rmSync(ROOT, { recursive: true, force: true });
});

describe('HW-CAP Machines UI & limits API', { skip }, () => {
  test('shows health warning chip + banner, collapsed Advanced limits, and saves/resets overrides', async () => {
    // API validation check
    const bad = await api(`/api/one/machines/${healthyBox.id}/limits`, { tasksMax: 10 });
    assert.equal(bad.status, 400);
    const badMem = await api(`/api/one/machines/${healthyBox.id}/limits`, { memoryMax: '5%' });
    assert.equal(badMem.status, 400);

    const ctx = await browser.newContext({ viewport: { width: 1280, height: 960 }, colorScheme: 'light' });
    const [k, v] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
    await ctx.addCookies([{ name: k, value: v, url: BASE }]);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => pageErrors.push(e.message));
    await page.goto(`${BASE}/setup#settings/devices/machines`);
    await page.waitForSelector('#machines li.mc-row');

    // Healthy machine has no health badge; stressed machine has critical health badge
    const healthyRow = page.locator(`li.mc-row[data-machine="${healthyBox.id}"]`);
    const stressedRow = page.locator(`li.mc-row[data-machine="${stressedBox.id}"]`);
    await healthyRow.waitFor({ state: 'visible' });
    await stressedRow.waitFor({ state: 'visible' });
    assert.equal(await healthyRow.locator('[data-health-badge]').count(), 0);
    await stressedRow.locator('[data-health-badge="critical"]').waitFor({ state: 'visible' });

    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: path.join(SHOTS, 'hwcap-machines-light.png'), fullPage: false });
    }

    // Open stressed machine dialog -> verify warning banner + collapsed Advanced limits
    await stressedRow.locator('button.mc-row-trigger').click();
    const dlg = page.locator(`dialog.mc-dialog[data-machine="${stressedBox.id}"]`);
    await dlg.waitFor({ state: 'visible' });
    const warnBanner = dlg.locator('[data-machine-health-warning="critical"]');
    await warnBanner.waitFor({ state: 'visible' });
    const warnText = await warnBanner.textContent();
    assert.match(warnText ?? '', /Very high load/);
    assert.match(warnText ?? '', /Conntrack table critically full/);
    assert.match(warnText ?? '', /3,600 processes/);

    const details = dlg.locator(`details[data-machine-limits="${stressedBox.id}"]`);
    assert.equal(await details.evaluate((el: HTMLDetailsElement) => el.open), false, 'Advanced limits must be collapsed by default');

    // Expand Advanced limits and save power-user overrides
    await details.locator('summary').click();
    assert.equal(await details.evaluate((el: HTMLDetailsElement) => el.open), true);
    await details.locator('input[name="limits-tasks-max"]').fill('1024');
    await details.locator('input[name="limits-memory-max"]').fill('32G');
    await details.locator('button[name="limits-save"]').click();

    await until('limits saved and pushed to host', async () => stressedBox.calls.find((c) => c.op === 'limits' && c.args?.tasksMax === 1024 && c.args?.memoryMax === '32G'));
    const afterSave = (await api('/api/one/machines')).body.machines.find((m: any) => m.id === stressedBox.id);
    assert.deepEqual(afterSave.limits, { tasksMax: 1024, memoryMax: '32G' });
    assert.equal(afterSave.health.limits.effectiveTasksMax, 1024);
    assert.equal(afterSave.health.limits.effectiveMemoryMax, '32G');

    if (SHOTS) {
      await page.screenshot({ path: path.join(SHOTS, 'hwcap-dialog-light.png'), fullPage: false });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.screenshot({ path: path.join(SHOTS, 'hwcap-dialog-dark.png'), fullPage: false });
    }

    // Reset to liberal defaults
    await details.locator('button[name="limits-reset"]').click();
    await until('limits reset to defaults', async () => {
      const m = (await api('/api/one/machines')).body.machines.find((x: any) => x.id === stressedBox.id);
      return m.limits === null && m.health.limits.effectiveTasksMax === 4096 && m.health.limits.effectiveMemoryMax === null;
    });

    assert.deepEqual(pageErrors, []);
    await ctx.close();
  });
});
