import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// KH1 (founder 7 Dec): Kriya Host updates itself along with Kriya One, in Settings → Devices → Machines. A real Kriya
// One server (KRIYA_MODE=one, version 0.4.14), a fake Kriya portal (latest.json, SHA256SUMS) and fake machines over
// the real /host/connect WebSocket speaking kriya-host's protocol: one up to date, one that is the canary and fails
// (the rest pause, the reason shows, the master's inbox hears it), one busy (waiting for idle), one offline (updates
// when it reconnects), a Windows one and a too-old one (update by hand, with the command). Then Resume, an update that
// comes back with the new version, and the red team: only the owner's settings page can start an update, nothing in
// the request reaches the command, and the master can't turn the switch off without asking.
// Screenshots (KRIYA_KH1_SHOTS=<dir>): the card and each status, light and dark.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const ROOT = tmpDir('kriya-kh1-ui-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-kh1-${PORT}`;
const PASSWORD = 'kriya kh1 machines password';
const MASTER = 'kh1-machines-master-token';
const SHOTS = process.env.KRIYA_KH1_SHOTS;

// The fake Kriya portal.
const sumOf = (n: string) => crypto.createHash('sha256').update(n).digest('hex');
const BINS = ['kriya-host-linux-arm64', 'kriya-host-linux-amd64', 'kriya-host-darwin-arm64', 'kriya-host-windows-amd64.exe'];
const portal = http.createServer((req, res) => {
  if (req.url === '/host/latest.json') return res.writeHead(200).end('{"version":"0.4.14"}');
  if (req.url === '/host/0.4.14/SHA256SUMS') return res.writeHead(200).end(BINS.map((b) => `${sumOf(b)}  ${b}\n`).join(''));
  res.writeHead(404).end();
});
await new Promise<void>((r) => portal.listen(0, '127.0.0.1', () => r()));
const PORTAL = `http://127.0.0.1:${(portal.address() as any).port}`;

let server: ChildProcess;
let out = '';
let browser: Browser;
let cookie = '';
let panelToken = '';
const errors: string[] = [];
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
const verb = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await fetch(`${BASE}/api/agent/${name}`, { method: 'POST', headers: { authorization: `Bearer ${MASTER}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};
const machine = async (id: string) => (await api('/api/one/machines')).body.machines.find((m: any) => m.id === id);
const inbox = (): { from: string; text: string }[] => {
  try {
    return JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'state.json'), 'utf8')).inbox ?? [];
  } catch {
    return [];
  }
};

const LANDLOCK = { available: true, backend: 'landlock', reason: '', hint: '', network: true, landlockAbi: 6, bwrap: '', blocked: ['~/.ssh'] };
const BWRAP = { ...LANDLOCK, backend: 'bwrap', landlockAbi: null, bwrap: '0.11.0' };

/** A joined machine speaking kriya-host's protocol; it records the calls and answers them. */
async function fakeMachine(name: string, o: { version: string; os?: string; arch?: string; jobs?: string[]; guard?: object }) {
  const c = await api('/api/one/machines/join-code', { label: name, base: BASE });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const os = o.os ?? 'linux';
  const info = { hostname: name, os, arch: o.arch ?? 'arm64', version: o.version, url: BASE, root: os === 'windows' ? 'C:\\Users\\u\\kriya-jobs' : '/home/u/kriya-jobs' };
  const r = await fetch(`${BASE}/host/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: c.body.code, name, info }) });
  const j = (await r.json()) as any;
  assert.equal(r.status, 200, JSON.stringify(j));
  const calls: { op: string; args: any }[] = [];
  const caps = { cpus: 4, jobs: o.jobs ?? ['claude', 'task'], tmux: true, guard: o.guard ?? LANDLOCK, claude: { found: true, path: '/u/claude', login: 'credentials', version: '2.1.322' } };
  let ws: WebSocket;
  const connect = async (version: string) => {
    ws = new WebSocket(`ws://127.0.0.1:${PORT}/host/connect`, { headers: { authorization: `Bearer ${j.key}` } } as any);
    await new Promise<void>((resolve, reject) => ((ws.onopen = () => resolve()), (ws.onerror = () => reject(new Error('ws refused')))));
    ws.send(JSON.stringify({ t: 'hello', info: { ...info, version }, caps }));
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.t !== 'call') return;
      calls.push({ op: m.op, args: m.args });
      const result = m.op === 'jobstate' ? { exists: true, running: true, output: '' } : { ok: true };
      ws.send(JSON.stringify({ t: 'result', id: m.id, ok: true, result }));
    };
  };
  await connect(o.version);
  return { id: j.machine.id as string, calls, connect, close: () => ws.close(), updates: () => calls.filter((x) => x.op === 'task' && /install\.(sh|ps1)/.test(x.args.script)) };
}
const tokenOf = (script: string) => script.match(/--check-token ([0-9a-f]{32})/)![1]!;

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER, configHash: null, turn: null } } }));
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && !k.startsWith('LP_') && k !== 'KRIYA_DATA'));
  Object.assign(env, { KRIYA_MODE: 'one', KRIYA_ONE_VERSION: '0.4.14', KRIYA_PORTAL_URL: PORTAL, UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_SHARED_DIR: path.join(ROOT, 'shared'), KRIYA_HOST_DIST: path.join(ROOT, 'dist') });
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
  const r = await fetch(`${BASE}/api/one/setup/password`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-upa-panel': panelToken }, body: JSON.stringify({ code, password: PASSWORD }) });
  assert.equal(r.status, 200);
  cookie = r.headers.get('set-cookie')!.split(';')[0]!;
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server.once('exit', () => r()), server.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  portal.close();
  fs.rmSync(ROOT, { recursive: true, force: true });
});

/** The Machines card (and, with open, a machine's dialog on a tab), light and dark. */
async function shots(name: string, open?: { id: string; tab: string }) {
  for (const scheme of ['light', 'dark'] as const) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, colorScheme: scheme });
    const [k, v] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
    await ctx.addCookies([{ name: k, value: v, url: BASE }]);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${BASE}/setup#settings/devices/machines`);
    await page.waitForSelector('#machines li.mc-row');
    await page.waitForSelector('#machines input[name=host-auto-update]');
    if (open) {
      await page.locator(`#machines li.mc-row[data-machine="${open.id}"] button.mc-row-trigger`).click();
      const d = page.locator('dialog.mc-dialog[open]');
      await d.waitFor();
      await d.getByRole('tab', { name: open.tab }).click();
      await page.evaluate(() => Promise.race([new Promise((r) => setTimeout(r, 1500)), Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {})))]));
    }
    const text = open ? await page.locator('dialog.mc-dialog[open]').innerText() : await page.locator('#machines').innerText();
    if (SHOTS) {
      if (open) await page.screenshot({ path: path.join(SHOTS, `${name}-${scheme}.png`) });
      else await page.locator('#machines').screenshot({ path: path.join(SHOTS, `${name}-${scheme}.png`) });
    }
    await ctx.close();
    if (scheme === 'light') var light = text;
  }
  return light!;
}

describe('KH1 · Settings → Devices → Machines: Kriya Host updates', { skip }, () => {
  const m: Record<string, Awaited<ReturnType<typeof fakeMachine>>> = {};

  test('the switch is on by default; each machine shows its version, the latest and its status', { timeout: 90_000 }, async () => {
    assert.equal((await api('/api/one/machines')).body.settings.autoUpdateHost, true);
    m.current = await fakeMachine('studio', { version: '0.4.14' });
    m.win = await fakeMachine('win-pc', { version: '0.4.12', os: 'windows', arch: 'amd64' });
    m.old = await fakeMachine('old-mac', { version: '0.4.5', os: 'darwin', jobs: ['claude'] });
    m.away = await fakeMachine('laptop', { version: '0.4.12' });
    m.away.close();
    await until('laptop offline', async () => !(await machine(m.away.id)).online);
    m.busy = await fakeMachine('gpu-box', { version: '0.4.12' });
    // A task job runs on gpu-box: it waits for idle.
    const t = await verb('spawn_host_worker', { kind: 'task', name: 'longjob', target: 'gpu-box', script: 'sleep 600' });
    assert.equal(t.status, 200, JSON.stringify(t.body));
    await until('the job runs', async () => m.busy.calls.some((c) => c.op === 'task' && c.args.script === 'sleep 600'));
    const v = (await machine(m.current.id)).update;
    assert.equal(v.state, 'up-to-date');
    assert.equal(v.version, '0.4.14');
    assert.equal(v.latest, '0.4.14');
    assert.equal((await machine(m.win.id)).update.state, 'manual');
    await until('the portal read', async () => (await machine(m.win.id)).update.command);
    assert.match((await machine(m.win.id)).update.command, /install\.ps1\)\)\) -Portal http:\/\/127\.0\.0\.1:\d+ -Version 0\.4\.14 -Sha256 [0-9a-f]{64}$/);
    assert.equal((await machine(m.old.id)).update.state, 'manual');
    assert.equal((await machine(m.away.id)).update.state, 'waiting-online');
    await until('gpu-box waits for idle', async () => (await machine(m.busy.id)).update.state === 'waiting-idle');
  });

  test('the canary fails: the rest pause, the row says why, the master hears it once', { timeout: 90_000 }, async () => {
    m.canary = await fakeMachine('deb-server', { version: '0.4.12', guard: BWRAP });
    // The rejoin triggers a check: it is the first machine (the canary).
    const job = await until('the canary update', async () => m.canary.updates()[0], 30_000);
    assert.match(job.args.script, new RegExp(`^curl -fsSL ${BASE.replace(/[.:/]/g, '\\$&')}/host/install\\.sh \\| sh -s -- --url ${BASE.replace(/[.:/]/g, '\\$&')} --portal ${PORTAL.replace(/[.:/]/g, '\\$&')} --version 0\\.4\\.14 --sha256 ${sumOf('kriya-host-linux-arm64')} --check-token [0-9a-f]{32} --wait 180$`));
    const c = await machine(m.canary.id);
    assert.equal(c.update.state, 'updating');
    assert.equal(c.update.canary, true);
    // The min host version: guarded jobs on bubblewrap need 0.4.13+.
    assert.equal(c.guard.state, 'outdated');
    const refused = await verb('spawn_host_worker', { kind: 'task', name: 'needsguard', target: 'deb-server', script: 'true' });
    assert.notEqual(refused.status, 200);
    assert.match(refused.body.error, /Kriya Host 0\.4\.12 on deb-server is too old for the guard on bubblewrap \(it needs 0\.4\.13 or newer\)/);
    await shots('kh1-updating-canary');
    // install.sh: the new binary didn't come back, the old one is back.
    const tok = tokenOf(job.args.script);
    assert.equal((await fetch(`${BASE}/host/update-check/${tok}`)).status, 202);
    const f = await fetch(`${BASE}/host/update-check/${tok}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ failed: 'kriya-host 0.4.14 did not rejoin within 180 s; rolled back to the previous Kriya Host' }) });
    assert.equal(f.status, 200);
    const v = await machine(m.canary.id);
    assert.equal(v.update.state, 'failed');
    assert.match(v.update.reason, /did not rejoin within 180 s; rolled back/);
    const all = await api('/api/one/machines');
    assert.equal(all.body.updates.paused.machine, m.canary.id);
    await until('inbox', async () => inbox().some((i) => /Kriya Host update failed on deb-server \(0\.4\.12 → 0\.4\.14\)/.test(i.text)));
    assert.equal(inbox().filter((i) => /Kriya Host update failed/.test(i.text)).length, 1);
    // Another machine behind: paused, says why.
    m.next = await fakeMachine('nuc', { version: '0.4.11' });
    await until('nuc paused', async () => (await machine(m.next.id)).update.state === 'paused');
    assert.match((await machine(m.next.id)).update.reason, /deb-server failed/);
    await sleep(6000);
    assert.equal(m.next.updates().length, 0, 'nothing starts while paused');
    const text = await shots('kh1-card-failed-paused');
    assert.match(text, /Keep Kriya Host up to date automatically/);
    assert.match(text, /Automatic updates are paused\. The update on deb-server failed: kriya-host 0\.4\.14 did not rejoin/);
    assert.match(text, /Update failed/);
    assert.match(text, /Update by hand/);
    assert.match(text, /Waiting for idle/);
    assert.match(text, /Updates when online/);
    assert.match(text, /Update paused/);
    const d = await shots('kh1-dialog-failed', { id: m.canary.id, tab: 'Actions' });
    assert.match(d, /This machine: v0\.4\.12 · Latest: v0\.4\.14/);
    assert.match(d, /Update failed: kriya-host 0\.4\.14 did not rejoin within 180 s; rolled back/);
    assert.match(d, /older than 0\.4\.13/);
    const w = await shots('kh1-dialog-manual-windows', { id: m.win.id, tab: 'Actions' });
    assert.match(w, /Windows: Kriya Host isn.t updated automatically there yet/);
    assert.match(w, /-Sha256 [0-9a-f]{64}/);
    await shots('kh1-dialog-manual-old', { id: m.old.id, tab: 'Actions' });
    await shots('kh1-dialog-guard-outdated', { id: m.canary.id, tab: 'Guard' });
  });

  test('red team: only the owner’s settings page can update or resume; nothing in the request reaches the command; tokens are the only key', { timeout: 60_000 }, async () => {
    // No sign-in; signed in but not from the settings page; the master (its token) has no such verb.
    assert.equal((await api(`/api/one/machines/${m.next.id}/update-host`, {}, { cookie: false })).status, 401);
    assert.equal((await api(`/api/one/machines/${m.next.id}/update-host`, {}, { panel: false })).status, 403);
    assert.equal((await api('/api/one/machines/updates/resume', {}, { panel: false })).status, 403);
    const asMaster = await fetch(`${BASE}/api/one/machines/${m.next.id}/update-host`, { method: 'POST', headers: { authorization: `Bearer ${MASTER}`, 'content-type': 'application/json' }, body: '{}' });
    assert.ok([401, 403].includes(asMaster.status), String(asMaster.status));
    // The master can't switch the updates off by itself: it asks the user.
    const off = await verb('settings_change', { key: 'machines.autoUpdateHost', value: false, reason: 'test' });
    assert.notEqual(off.body?.applied, true, JSON.stringify(off.body));
    assert.equal((await api('/api/one/machines')).body.settings.autoUpdateHost, true);
    // Update now with a URL, a portal and a sum in the body: ignored.
    const n = m.next.updates().length;
    const r = await api(`/api/one/machines/${m.next.id}/update-host`, { url: 'https://evil.example', portal: 'https://evil.example', sha256: 'a'.repeat(64), script: 'rm -rf ~' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const job = await until('the job', async () => m.next.updates()[n]);
    assert.doesNotMatch(job.args.script, /evil|a{64}|rm -rf/);
    assert.match(job.args.script, new RegExp(`--portal ${PORTAL.replace(/[.:/]/g, '\\$&')} --version 0\\.4\\.14 --sha256 ${sumOf('kriya-host-linux-arm64')} `));
    // Update-check: unknown or malformed tokens are 404; a POST without a reason is refused.
    assert.equal((await fetch(`${BASE}/host/update-check/${'0'.repeat(32)}`)).status, 404);
    assert.equal((await fetch(`${BASE}/host/update-check/..%2F..%2Fetc`)).status, 404);
    assert.equal((await fetch(`${BASE}/host/update-check/${tokenOf(job.args.script)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 400);
    // The owner's Update now on nuc: it comes back with 0.4.14 → up to date; the check says ok.
    m.next.close();
    await m.next.connect('0.4.14');
    await until('nuc up to date', async () => (await machine(m.next.id)).update.state === 'up-to-date');
    assert.equal((await fetch(`${BASE}/host/update-check/${tokenOf(job.args.script)}`)).status, 200);
  });

  test('Resume: the next machine updates; offline ones update when they reconnect; audit entries', { timeout: 90_000 }, async () => {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 1000 } })).newPage();
    const [k, v] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
    await page.context().addCookies([{ name: k, value: v, url: BASE }]);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${BASE}/setup#settings/devices/machines`);
    await page.locator('button[name=host-updates-resume]').click();
    await until('resumed', async () => !(await api('/api/one/machines')).body.updates.paused);
    await page.context().close();
    // The laptop comes back (older): it is next.
    await m.away.connect('0.4.12');
    const job = await until('laptop updates', async () => m.away.updates()[0], 30_000);
    assert.equal((await machine(m.away.id)).update.state, 'updating');
    const text = await shots('kh1-card-updating');
    assert.match(text, /Updating/);
    m.away.close();
    await m.away.connect('0.4.14');
    await until('laptop up to date', async () => (await machine(m.away.id)).update.state === 'up-to-date');
    assert.equal((await fetch(`${BASE}/host/update-check/${tokenOf(job.args.script)}`)).status, 200);
    await shots('kh1-dialog-up-to-date', { id: m.away.id, tab: 'Actions' });
    // gpu-box still busy: still waiting; the failed canary is not retried by itself.
    assert.equal((await machine(m.busy.id)).update.state, 'waiting-idle');
    assert.equal(m.canary.updates().length, 1);
    const audit = fs.readFileSync(path.join(HOME, '.one', 'hosts', 'agents', '_launchpad', 'audit.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const of = (a: string) => audit.filter((e) => e.action === a).map((e) => e.machine);
    assert.deepEqual(of('host.autoupdate.start').sort(), [m.canary.id, m.next.id, m.away.id].sort());
    assert.deepEqual(of('host.autoupdate.failed'), [m.canary.id]);
    assert.deepEqual(of('host.autoupdate.ok').sort(), [m.next.id, m.away.id].sort());
    assert.equal(inbox().filter((i) => /Kriya Host update/.test(i.text)).length, 1, 'the inbox hears failures only');
    assert.deepEqual(errors, [], 'no page errors');
  });

  // HOST-UPD1: the states themselves are tested in host-upd1-server.test.ts (they take minutes); here what the page shows.
  test('HOST-UPD1: "Waiting for laptop" on its row, a note, and a button (reached with Tab) that lets the others go on', { timeout: 90_000 }, async () => {
    for (const [scheme, width] of [['light', 1280], ['dark', 390]] as const) {
      const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme });
      await ctx.addCookies([{ name: cookie.slice(0, cookie.indexOf('=')), value: cookie.slice(cookie.indexOf('=') + 1), url: BASE }]);
      let resumed = 0;
      await ctx.route(/\/api\/one\/machines$/, async (route) => {
        const r = await route.fetch();
        const j = await r.json();
        const a = j.machines?.find((x: any) => x.id === m.away.id);
        if (a) {
          a.online = false;
          a.update = { ...a.update, state: 'waiting-back', version: '0.4.12', reason: 'Waiting for laptop: it went offline during the update from 0.4.12 to 0.4.14.' };
          j.updates = { ...j.updates, paused: null, waiting: resumed ? null : { machine: a.id, label: 'laptop' } };
        }
        await route.fulfill({ response: r, json: j });
      });
      await ctx.route(/\/api\/one\/machines\/updates\/resume$/, (route) => (resumed++, route.fulfill({ json: { ok: true } })));
      const page = await ctx.newPage();
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(`${BASE}/setup#settings/devices/machines`);
      const badge = page.locator('#machines [data-update-badge="waiting-back"]').first();
      await badge.waitFor();
      assert.match(await badge.innerText(), /Waiting for laptop/);
      const note = page.locator('[data-updates-waiting]');
      assert.match(await note.innerText(), /went offline during its update; the other machines wait/);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no sideways scrolling at ${width}`);
      if (SHOTS) await page.locator('#machines').screenshot({ path: path.join(SHOTS, `hostupd1-waiting-${scheme}-${width}.png`) });
      await page.locator('#machines input[name=host-auto-update]').focus();
      let on = false;
      for (let i = 0; i < 12 && !on; i++) {
        await page.keyboard.press('Tab');
        on = await page.evaluate(() => (document.activeElement as HTMLElement)?.getAttribute('name') === 'host-updates-resume');
      }
      assert.ok(on, 'reached with Tab');
      await page.keyboard.press('Enter');
      await until('resumed', () => resumed === 1);
      await ctx.close();
    }
    assert.deepEqual(errors, []);
  });
});
