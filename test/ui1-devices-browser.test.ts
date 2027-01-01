import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// UI1 (0.4.12, the founder's frozen "Dialog (Main)" design): Settings → Devices in one column, in the order Machines,
// Open Kriya from other devices, Network, Telegram, Phone, Desktop and clicker, This device. Machines are compact
// rows; a row opens a large native <dialog> (Overview, Harnesses, Guard, Engines, Actions; Esc closes, the focus goes
// back to what opened it; a full-screen sheet on a phone); the row's Guard button opens it on the Guard tab. A newly
// joined machine has no network setting (9 Dec 2026). A Kriya One server (KRIYA_MODE=one) and a machine joined over the real
// /host/connect WebSocket speaking kriya-host's protocol (guard caps, engines, harness installs), Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const ROOT = tmpDir('kriya-ui1-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-ui1-${PORT}`;
const PASSWORD = 'kriya ui1 devices password';
const MASTER = 'ui1-devices-master-token';
const SHOTS = process.env.KRIYA_UI1_SHOTS;

let server: ChildProcess;
let out = '';
let browser: Browser;
let ctx: BrowserContext;
let page: Page;
let cookie = '';
let panelToken = '';
const errors: string[] = [];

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
const machineOf = async (id: string) => (await api('/api/one/machines')).body.machines.find((m: any) => m.id === id);

const GUARD = { available: true, backend: 'bwrap', reason: '', hint: '', landlockAbi: 7, bwrap: '0.11.0', blocked: ['~/.ssh', '~/.gnupg', '~/.aws', '~/.kriya-host'] };

/** A joined machine speaking kriya-host's protocol: the guard, its engines, and Install (host/harness.go). */
async function fakeMachine(name: string) {
  const c = await api('/api/one/machines/join-code', { label: name, base: BASE });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  // 0.4.14: a current Kriya Host (KH1: older ones on bubblewrap are refused guarded jobs, and would be updated).
  const info = { hostname: name, os: 'linux', arch: 'arm64', version: '0.4.14', url: BASE, root: '/home/u/.kriya-host/root' };
  const r = await fetch(`${BASE}/host/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: c.body.code, name, info }) });
  const j = (await r.json()) as any;
  assert.equal(r.status, 200, JSON.stringify(j));
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/host/connect`, { headers: { authorization: `Bearer ${j.key}` } } as any);
  await new Promise<void>((resolve, reject) => ((ws.onopen = () => resolve()), (ws.onerror = () => reject(new Error('ws refused')))));
  const send = (m: unknown) => ws.send(JSON.stringify(m));
  const state = { calls: [] as { op: string; args: any }[], installs: [] as any[] };
  const caps = () => ({
    cpus: 8,
    docker: true,
    gpus: [{ name: 'NVIDIA GB10', memMiB: 131072 }],
    jobs: ['claude', 'codex', 'opencode', 'pi', 'qwen', 'task'],
    tmux: true,
    guard: GUARD,
    claude: { found: true, path: '/u/.local/bin/claude', login: 'credentials', version: '2.1.322' },
    engines: [
      { id: 'claude', found: true, version: '2.1.322', signedIn: true, by: 'user' },
      { id: 'codex', found: true, version: '0.166.0', signedIn: true, by: 'user' },
      { id: 'opencode', found: true, version: '1.19.6', by: 'kriya' },
      { id: 'pi', found: false },
      { id: 'qwen', found: false },
    ],
    harnessSetup: { node: 'v24.1.0', npm: true, prefix: '/u/.kriya-host/harnesses', native: true, gortex: '', installs: state.installs },
  });
  send({ t: 'hello', info, caps: caps() });
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data));
    if (m.t !== 'call') return;
    state.calls.push({ op: m.op, args: m.args });
    let result: any = null;
    if (m.op === 'harness') {
      state.installs.push({ harness: m.args.harness, version: m.args.version, action: m.args.action, state: 'running', method: 'npm', bytes: 42e6, total: 84e6, startedAt: new Date().toISOString() });
      result = { ok: true, state: 'running', method: 'npm' };
      setTimeout(() => send({ t: 'caps', caps: caps() }), 50);
    }
    send({ t: 'result', id: m.id, ok: true, result });
  };
  return { id: j.machine.id as string, state, close: () => ws.close() };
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
  ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const [name, value] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
  await ctx.addCookies([{ name, value, url: BASE }]);
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
});

after(async () => {
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server.once('exit', () => r()), server.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

const dlg = () => page.locator('dialog.mc-dialog[open]');
const shot = async (name: string, p: Page = page) => {
  if (!SHOTS) return;
  // the dialog's opening slide and fade first (not the endless ones: the online dot's pulse)
  await p.evaluate(() => Promise.race([new Promise((r) => setTimeout(r, 1500)), Promise.all(document.getAnimations().filter((a) => a.timeline === document.timeline && a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {})))]));
  await p.screenshot({ path: path.join(SHOTS, name) });
};

describe('UI1 · Settings → Devices', { skip }, () => {
  let mc: Awaited<ReturnType<typeof fakeMachine>>;

  test('one column; Machines, Open Kriya from other devices, Network, Telegram, Phone, Desktop and clicker, This device (the nav too)', { timeout: 60_000 }, async () => {
    await page.goto(`${BASE}/setup#settings/devices/machines`);
    await page.waitForSelector('#machines h2');
    // SET2: two levels: the machines are their own subsection (the map over the list), one column, full width; the
    // older parts of Devices are each one subsection (the older addresses open them).
    const keys = await page.$$eval('#app > [data-setting]', (els) => els.map((e) => (e as HTMLElement).dataset.setting));
    assert.deepEqual(keys, ['computersmap', 'machines']);
    const boxes = await page.$$eval('#app > [data-setting]', (els) => els.map((e) => e.getBoundingClientRect()).map((r) => [Math.round(r.left), Math.round(r.width)]));
    for (const b of boxes) assert.deepEqual(b, boxes[0], JSON.stringify(boxes));
    for (const k of ['https', 'network', 'telegram', 'phone', 'desktop', 'this-device']) {
      await page.goto(`${BASE}/setup#settings/devices/${k}`);
      await page.waitForSelector(`#app > [data-setting="${k}"]`);
    }
    await page.goto(`${BASE}/setup#settings/devices/https`);
    // the HTTPS card, renamed, with the founder's words
    const https = page.locator('[data-setting=https]');
    assert.equal(await https.locator('h2').innerText(), 'Open Kriya from other devices');
    assert.match(await https.innerText(), /Choose where you can reach this Kriya from\. On this computer, http:\/\/localhost:\d+ always works\. Your phone or another computer need a secure \(HTTPS\) address:/);
    const opts = await https.locator('label.choice b').allInnerTexts();
    assert.deepEqual(opts, ['Only this computer', 'My devices, through Tailscale', 'My home or office network (own certificate)', 'Anywhere, with my own domain']);
    assert.equal(await https.locator('input[name=https][value=off]').isChecked(), true);
    await page.goto(`${BASE}/setup#settings/devices/machines`);
    await page.waitForSelector('#machines h2');
  });

  test('a newly joined machine: guard on, the job folder only (no network setting since 9 Dec 2026); a compact row with an actionable Guard button', { timeout: 60_000 }, async () => {
    mc = await fakeMachine('studio-pc');
    await until('online', async () => (await machineOf(mc.id))?.online);
    const m = await machineOf(mc.id);
    assert.equal('network' in m.guard.settings, false, 'founder 9 Dec 2026: no network setting');
    assert.equal(m.guard.state, 'guarded');

    const row = page.locator(`#machines li.mc-row[data-machine="${mc.id}"]`);
    await until('the row', async () => /4 of 6 harnesses|3 of 6 harnesses/.test(await row.innerText()));
    const text = await row.innerText();
    assert.match(text, /studio-pc/);
    assert.match(text, /linux\/arm64/);
    assert.match(text, /Online/);
    assert.match(text, /3 of 6 harnesses/);
    assert.match(text, /0 workers/);
    assert.match(text, /Active now/);
    assert.match(text, /Manage/);
    const guard = row.locator('button.guard-btn');
    assert.equal(await guard.innerText(), 'Guard: Guarded');
    assert.equal(await guard.getAttribute('title'), 'Change the folders workers get');
    assert.equal(await guard.getAttribute('data-guard-tone'), 'guarded');
    assert.equal(await guard.locator('svg').count(), 2, 'its icon and the chevron');
    // compact: no harness list, guard settings or engines inline any more
    assert.equal(await row.locator('input, select, details').count(), 0);
    await shot('devices-list-light.png');
  });

  test('a row opens the machine dialog: tabs with the keyboard, Esc closes, the focus goes back to the row', { timeout: 60_000 }, async () => {
    const trigger = page.locator(`#machines li.mc-row[data-machine="${mc.id}"] button.mc-row-trigger`);
    await trigger.click();
    await dlg().waitFor();
    assert.equal(await dlg().evaluate((d) => (d as HTMLDialogElement).matches(':modal')), true, 'showModal');
    assert.equal(await dlg().locator('.mc-dlg-head h2').innerText(), 'studio-pc');
    const tabs = await dlg().locator('[role=tab]').allInnerTexts();
    assert.deepEqual(tabs.map((t) => t.replace(/\s+/g, ' ').trim()), ['Overview', 'Harnesses 3/6', 'Guard', 'Engines 3', 'Actions']);
    assert.equal(await dlg().locator('[role=tab][aria-selected=true]').innerText(), 'Overview');
    const ov = await dlg().locator('[role=tabpanel]:not([hidden])').innerText();
    assert.match(ov, /Guard/);
    assert.match(ov, /Job folder only · key files hidden · full network and Docker/);
    assert.match(ov, /3 of 6 installed/);
    assert.match(ov, /NVIDIA GB10/);
    assert.match(ov, /v?0\.4\.14/);
    assert.match(ov, /Docker\s*Available/i);
    assert.match(await dlg().locator('.k-dialog-acts').innerText(), /Changes apply immediately/);
    await shot('dialog-overview-light.png');

    // the selected tab has the focus: → moves along, End to the last, Home to the first
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('role')), 'tab');
    await page.keyboard.press('ArrowRight');
    assert.match(await dlg().locator('[role=tab][aria-selected=true]').innerText(), /^Harnesses/);
    assert.match(await dlg().locator('[role=tabpanel]:not([hidden])').innerText(), /Harnesses on studio-pc/);
    await page.keyboard.press('End');
    assert.equal(await dlg().locator('[role=tab][aria-selected=true]').innerText(), 'Actions');
    await page.keyboard.press('Home');
    assert.equal(await dlg().locator('[role=tab][aria-selected=true]').innerText(), 'Overview');
    // "Edit the guard" goes to the Guard tab
    await dlg().locator('button[name=dlg-to-guard]').click();
    assert.match(await dlg().locator('[role=tab][aria-selected=true]').innerText(), /^Guard/);

    await page.keyboard.press('Escape');
    await until('closed', async () => (await page.locator('dialog.mc-dialog').count()) === 0);
    assert.equal(await trigger.evaluate((b) => b === document.activeElement), true, 'focus back on the row');
  });

  test('the Guard button opens the dialog on the Guard tab: always open (with Docker’s trade-off), the home folder, the key files; folders saved; Allow everything asks, then goes red', { timeout: 90_000 }, async () => {
    const guardBtn = page.locator(`#machines li.mc-row[data-machine="${mc.id}"] button.guard-btn`);
    await guardBtn.click();
    await dlg().waitFor();
    assert.match(await dlg().locator('[role=tab][aria-selected=true]').innerText(), /^Guard/);
    const panel = dlg().locator('[role=tabpanel]:not([hidden])');
    // 9 Dec 2026: no network choice; Docker's trade-off in the founder's words; the key files named.
    assert.equal(await panel.locator('.mc-g-net, input[type=radio]').count(), 0);
    assert.equal(await panel.locator('[data-guard-docker]').innerText(), 'With Docker, workers can reach everything on this machine, including the hidden key files.');
    assert.match(await panel.innerText(), /Always open · any command, the full network, Docker \(no approval\)/);
    assert.match(await panel.innerText(), /Key files, always hidden.*SSH and GPG keys, Claude Code’s sign-in, git’s sign-ins/s);
    await shot('dialog-guard-light.png');

    // the home folder: one box, "~" read-write
    await panel.locator('input[name=guard-home]').check();
    await until('saved: home', async () => (await machineOf(mc.id)).guard.settings.rw.includes('~'));
    await panel.locator('input[name=guard-home]').uncheck();
    await until('saved: no home', async () => !(await machineOf(mc.id)).guard.settings.rw.includes('~'));
    // a folder: Enter in the path adds it (and doesn't close the dialog)
    await panel.locator('input[name^=guard-path]').fill('/data/models');
    await panel.locator('select[name^=guard-access]').selectOption('ro');
    await panel.locator('input[name^=guard-path]').press('Enter');
    await until('saved: folder', async () => (await machineOf(mc.id)).guard.settings.ro.includes('/data/models'));
    assert.equal(await dlg().count(), 1);
    await until('the folder row', async () => (await panel.locator('li.mc-g-folder').count()) === 1);

    // Allow everything: a red confirm first; Cancel leaves it off
    await panel.locator('input[name=guard-allow-all]').click(); // it asks first: the box stays as it was until then
    const confirm = page.locator('dialog.k-dialog[data-tone=danger][open]');
    await confirm.waitFor();
    assert.match(await confirm.innerText(), /Allow everything on studio-pc\?/);
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    assert.equal((await machineOf(mc.id)).guard.settings.allowAll, false);
    assert.equal(await panel.locator('input[name=guard-allow-all]').isChecked(), false);
    await panel.locator('input[name=guard-allow-all]').click(); // it asks first: the box stays as it was until then
    await confirm.waitFor();
    await confirm.getByRole('button', { name: 'Allow everything' }).click();
    await until('saved: allow all', async () => (await machineOf(mc.id)).guard.settings.allowAll === true);
    await until('red', async () => (await guardBtn.getAttribute('data-guard-tone')) === 'allow-all');
    assert.equal(await guardBtn.innerText(), 'Guard: Allow everything');
    await until('the warning', async () => /every folder its user can open/.test(await panel.innerText()));
    await shot('dialog-guard-allow-all-light.png');

    await dlg().locator('button[name=dlg-close]').click();
    await until('closed', async () => (await page.locator('dialog.mc-dialog').count()) === 0);
    assert.equal(await guardBtn.evaluate((b) => b === document.activeElement), true, 'focus back on the Guard button');
    assert.equal((await api(`/api/one/machines/${mc.id}/guard`, { allowAll: false, ro: [] })).status, 200);
  });

  test('Harnesses: Install runs on the machine with its progress; Engines: signed in and Computer control', { timeout: 60_000 }, async () => {
    await page.locator(`#machines li.mc-row[data-machine="${mc.id}"] button.mc-row-trigger`).click();
    await dlg().waitFor();
    await dlg().getByRole('tab', { name: /Harnesses/ }).click();
    const panel = dlg().locator('[role=tabpanel]:not([hidden])');
    const pi = panel.locator('li.mc-harness[data-machine-harness-row=pi]');
    assert.match(await pi.innerText(), /Not installed/);
    await pi.locator('button[name=harness-install]').click();
    await until('the machine asked', () => mc.state.calls.some((c) => c.op === 'harness' && c.args.harness === 'pi' && c.args.action === 'install'));
    await until('progress', async () => (await pi.locator('progress').count()) === 1);
    assert.match(await pi.innerText(), /Installing/);
    assert.match(await pi.innerText(), /42 MB of 84 MB · 50%/);
    if (SHOTS) await shot('dialog-harnesses-light.png');

    await dlg().getByRole('tab', { name: /Engines/ }).click();
    const eng = dlg().locator('[role=tabpanel]:not([hidden])');
    assert.match(await eng.innerText(), /Claude Code 2\.1\.322 · signed in/);
    assert.match(await eng.innerText(), /Computer control: off/);
    assert.equal(await eng.locator('input[name=computer-control]').count(), 1);
    await page.keyboard.press('Escape');
  });

  test('light, dark and a phone: the dialog is a full-screen sheet there; nothing wider than the screen', { timeout: 90_000 }, async () => {
    // dark
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.evaluate(() => (window as any).TSKit?.setMode?.('dark'));
    await page.reload();
    await page.waitForSelector(`#machines li.mc-row[data-machine="${mc.id}"]`);
    await shot('devices-list-dark.png');
    await page.locator(`#machines li.mc-row[data-machine="${mc.id}"] button.guard-btn`).click();
    await dlg().waitFor();
    await shot('dialog-guard-dark.png');
    await dlg().getByRole('tab', { name: /Harnesses/ }).click();
    await shot('dialog-harnesses-dark.png');
    await page.keyboard.press('Escape');
    await page.evaluate(() => (window as any).TSKit?.setMode?.('system'));

    // a phone
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const [name, value] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
    await phone.addCookies([{ name, value, url: BASE }]);
    const p = await phone.newPage();
    p.on('pageerror', (e) => errors.push(e.message));
    await p.goto(`${BASE}/setup#settings/devices/machines`);
    const row = p.locator(`#machines li.mc-row[data-machine="${mc.id}"]`);
    await row.waitFor();
    assert.ok((await p.evaluate(() => document.documentElement.scrollWidth)) <= 390, 'no sideways scroll');
    await shot('phone-list-light.png', p);
    await row.locator('button.mc-row-trigger').click();
    const d = p.locator('dialog.mc-dialog[open]');
    await d.waitFor();
    await d.evaluate((el) => Promise.all(el.getAnimations().filter((a) => a.timeline === document.timeline).map((a) => a.finished))); // the opening slide
    const box = (await d.boundingBox())!;
    assert.deepEqual([Math.round(box.x), Math.round(box.y), Math.round(box.width), Math.round(box.height)], [0, 0, 390, 844], 'a full-screen sheet');
    await shot('phone-sheet-overview-light.png', p);
    await d.getByRole('tab', { name: /Guard/ }).click();
    await shot('phone-sheet-guard-light.png', p);
    await phone.close();
  });

  test('Actions: Update Kriya Host, and Remove machine (a red confirm) closes the dialog and the row', { timeout: 60_000 }, async () => {
    await page.locator(`#machines li.mc-row[data-machine="${mc.id}"] button.mc-row-trigger`).click();
    await dlg().waitFor();
    await dlg().getByRole('tab', { name: 'Actions' }).click();
    const panel = dlg().locator('[role=tabpanel]:not([hidden])');
    assert.equal(await panel.locator('button[name=machine-update-host]').count(), 1);
    await shot('dialog-actions-light.png');
    await panel.locator('button[name=machine-remove]').click();
    const confirm = page.locator('dialog.k-dialog[data-tone=danger][open]');
    await confirm.waitFor();
    assert.match(await confirm.innerText(), /Remove studio-pc\?/);
    await confirm.getByRole('button', { name: 'Remove' }).click();
    await until('removed', async () => !(await machineOf(mc.id)));
    await until('dialog closed', async () => (await page.locator('dialog.mc-dialog').count()) === 0);
    await until('row gone', async () => (await page.locator(`#machines li.mc-row[data-machine="${mc.id}"]`).count()) === 0);
    mc.close();
    assert.deepEqual(errors, [], 'no page errors');
  });
});
