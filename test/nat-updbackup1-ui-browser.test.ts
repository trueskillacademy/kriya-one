// NAT-UPDBACKUP1: Settings → Updates → "Roll back to <previous version>" (every Kriya Native install, Linux too, and
// beside the Mac / Windows app's own Update): it says what goes back (the app and the light backup of the data), asks,
// calls POST /api/one/update/rollback-previous, and comes back once Kriya answers as that version. The real server and
// page; the update status and the rollback answered as the server does. NAT_UPDBACKUP1_SHOTS=<dir> keeps screenshots.
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { Browser, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

function resolveChromium(): string {
  if (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH;
  const cacheDir = path.join(os.homedir(), '.cache', 'ms-playwright');
  try {
    for (const d of fs.readdirSync(cacheDir).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse()) {
      for (const rel of ['chrome-linux64/chrome', 'chrome-linux-arm64/chrome', 'chrome-linux/chrome']) {
        const p = path.join(cacheDir, d, rel);
        if (fs.existsSync(p)) return p;
      }
    }
  } catch {}
  return '';
}
const CHROME = resolveChromium();
const skip = !CHROME ? 'no Chromium found' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const { updateView } = await import(pathToFileURL(path.join(REPO, 'desktop', 'updater.mjs')).href);
void updateView;
const ROOT = tmpDir('kriya-updbackup1-ui-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://localhost:${PORT}`;
const SOCKET = `upa-test-updb1-${PORT}`;
const PASSWORD = 'nat updbackup1 ui password';
const SHOTS = process.env.NAT_UPDBACKUP1_SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });

let server: ChildProcess | null = null;
let out = '';
let browser: Browser;
let cookie: { name: string; value: string; domain: string; path: string }[] = [];
const errors: string[] = [];

const AT = new Date().toISOString();
const check = { available: true, current: '0.5.0', latest: '0.5.1', checkedAt: AT, notes: null, notesUrl: 'https://github.com/trueskillacademy/kriya-one/releases/tag/v0.5.1', changes: ['Replacing Kriya One while it runs just works', 'Update from Settings, with a rollback if the new version does not start'], file: 'Kriya-One-0.5.1-arm64-unsigned.zip', sha256: 'a'.repeat(64), error: null };
const p = (phase: string, text: string, done = 0, total = 0) => ({ phase, text, done, total, at: 0 });
/** What the bridge answers in each state: desktop/updater.mjs updateView of a real check / progress line / outcome. */
const STATES = {
  available: updateView({ check }),
  downloading: updateView({ check, running: true, progress: p('download', 'Kriya One 0.5.1: downloading', 61_200_000, 143_900_000) }),
  verifying: updateView({ check, running: true, progress: p('verify', 'Checking the download (SHA-256 from the release’s SHA256SUMS)') }),
  waiting: updateView({ check, running: true, progress: p('turn', 'Waiting for the assistant to finish its reply · 0:42') }),
  installing: updateView({ check, running: true, progress: p('install', 'Installing Kriya One 0.5.1 (over 0.5.0)') }),
  failed: updateView({ check, progress: p('failed', 'The download’s SHA-256 doesn’t match the release’s SHA256SUMS.') }),
  'rolled-back': updateView({ check, last: { status: 'rolled_back', from: '0.5.0', to: '0.5.1', reason: 'its server did not answer as build 0.5.1+9f00c0f within 180 s', at: AT } }),
  'up-to-date': updateView({ check: { ...check, available: false, current: '0.5.1', latest: '0.5.1' } }),
};

async function context(dark: boolean) {
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 1, colorScheme: dark ? 'dark' : 'light' });
  await ctx.route(/huggingface\.co|\/voice-models\//, () => {});
  // The installed app is 0.5.0 (this checkout's server says its own version): only that field of the answer changes.
  await ctx.route(/\/api\/one\/version$/, async (route) => {
    const r = await route.fetch();
    route.fulfill({ response: r, json: { ...(await r.json()), version: '0.5.0' } });
  });
  if (cookie.length) await ctx.addCookies(cookie);
  await ctx.addInitScript((first: unknown) => {
    try {
      localStorage.setItem('kriya-one.wco-tip', '1');
    } catch {}
    const w = window as unknown as { __upd: unknown; __calls: string[] };
    w.__upd = first;
    w.__calls = [];
    // desktop/preload.cjs, local mode: a frozen kriyaDesktop with update.{status, check, install}.
    const update = Object.freeze({
      status: async () => (w.__calls.push('status'), w.__upd),
      check: async () => (w.__calls.push('check'), w.__upd),
      install: async () => (w.__calls.push('install'), { ok: true, status: w.__upd }),
    });
    Object.defineProperty(window, 'kriyaDesktop', { value: Object.freeze({ isElectron: true, platform: 'darwin', mode: 'local', update }), configurable: false });
  }, STATES.available);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${page.url()}: ${e.message}`));
  return { ctx, page };
}

before(async () => {
  if (skip) return;
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET };
  for (const k of ['UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'KRIYA_ONE_ACCENT', 'KRIYA_ONE_NAME', 'KRIYA_ONE_DISPLAY_NAME']) delete env[k];
  server = spawn(process.execPath, [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([\w-]+)/)?.[1] ?? '';
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  const { ctx, page } = await context(false);
  const nav = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' };
  const tok = async () => (await page.request.get(`${BASE}/setup`, { headers: nav }).then((x) => x.text())).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const pw = await page.request.post(`${BASE}/api/one/setup/password`, { headers: { 'x-upa-panel': await tok(), 'content-type': 'application/json' }, data: { code, password: PASSWORD } });
  assert.equal(pw.status(), 200, await pw.text());
  const f = await page.request.post(`${BASE}/api/one/setup/finish`, { headers: { 'x-upa-panel': await tok(), 'content-type': 'application/json' }, data: {} });
  assert.ok(f.ok(), `finish: ${f.status()}`);
  cookie = (await ctx.cookies()).map((c) => ({ name: c.name, value: c.value, domain: c.domain, path: c.path }));
  await ctx.close();
});

after(async () => {
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});


const PREV = { version: '0.5.6', id: '20261218T101500Z-0.5.6', at: AT, how: 'install.sh', app: '/home/me/Kriya/app/0.5.6' };
/** Kriya Native 0.5.7 installed with install.sh, updated from 0.5.6 (its status says so); the rollback answered as the
 * server does (202, the installer started); /healthz says 0.5.6 once it is "done". */
async function native(ctx: Awaited<ReturnType<typeof context>>['ctx'], { previous = PREV as typeof PREV | null } = {}) {
  const calls: string[] = [];
  let rolledBack = false;
  await ctx.route(/\/api\/one\/version$/, async (route) => {
    const r = await route.fetch();
    route.fulfill({ response: r, json: { ...(await r.json()), version: rolledBack ? '0.5.6' : '0.5.7', runtime: 'native', platform: 'linux', selfUpdateSupported: false, portal: 'https://getkriya.in' } });
  });
  await ctx.route(/\/api\/one\/update\/status$/, (route) => route.fulfill({ json: { supported: false, current: '0.5.7', previous: rolledBack ? null : previous, pending: null, lastCheck: null, inFlight: false } }));
  await ctx.route(/\/api\/one\/update\/rollback-previous$/, (route) => {
    calls.push(`${route.request().method()} rollback-previous`);
    route.fulfill({ status: 202, json: { ok: true, how: 'install.sh', version: '0.5.6', id: PREV.id, log: '/home/me/Kriya/t2/logs/rollback.log' } });
    setTimeout(() => (rolledBack = true), 2500);
  });
  await ctx.route(/\/healthz$/, async (route) => {
    const r = await route.fetch();
    route.fulfill({ response: r, json: { ...(await r.json()), version: rolledBack ? '0.5.6' : '0.5.7' } });
  });
  return { calls };
}

for (const dark of [false, true]) {
  test(`NAT-UPDBACKUP1 Settings → Updates (${dark ? 'dark' : 'light'}): "Roll back to 0.5.6" asks, rolls back the app and the data, and comes back as 0.5.6`, { skip, timeout: 120_000 }, async () => {
    // a browser (or the Linux app): no kriyaDesktop bridge
    const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 1, colorScheme: dark ? 'dark' : 'light' });
    await ctx.addCookies(cookie);
    await ctx.route(/huggingface\.co|\/voice-models\//, () => {});
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`${page.url()}: ${e.message}`));
    const n = await native(ctx);
    try {
      await page.goto(`${BASE}/setup#settings/system/version`, { waitUntil: 'domcontentloaded' });
      const row = page.locator('[data-system] [data-key="rollback-previous-row"]');
      await row.waitFor({ timeout: 10_000 });
      assert.equal(await row.getAttribute('data-previous'), '0.5.6');
      const btn = row.locator('[name="rollback-previous"]');
      assert.equal(await btn.innerText(), 'Roll back to 0.5.6');
      assert.match(await row.innerText(), /With your data as it was before the update \(/);
      if (SHOTS) await page.locator('[data-system]').screenshot({ path: path.join(SHOTS, `updbackup1-settings-rollback-row-${dark ? 'dark' : 'light'}.png`) });
      await btn.click();
      const dlg = page.locator('dialog.k-dialog[open]');
      await dlg.waitFor({ timeout: 5_000 });
      assert.match(await dlg.innerText(), /Roll back to Kriya One 0\.5\.6\?/);
      assert.match(await dlg.innerText(), /your memory, skills, settings, automations, approvals and chats go back to how they were just before the update/);
      assert.match(await dlg.innerText(), /set aside in the backup folder, not deleted\. Canvases, workspaces and files are not touched/);
      await page.waitForTimeout(600); // the dialog's fade-in
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `updbackup1-settings-rollback-confirm-${dark ? 'dark' : 'light'}.png`) });
      // Cancel: nothing happens
      await dlg.getByRole('button', { name: 'Cancel' }).click();
      await page.waitForTimeout(300);
      assert.deepEqual(n.calls, []);
      await btn.click();
      await page.locator('dialog.k-dialog[open]').getByRole('button', { name: 'Roll back' }).click();
      await page.waitForFunction(() => /Rolling back to 0\.5\.6: Kriya restarts when no reply is running/.test(document.querySelector('[data-system]')?.textContent ?? ''), null, { timeout: 5_000 });
      if (SHOTS) await page.locator('[data-system]').screenshot({ path: path.join(SHOTS, `updbackup1-settings-rolling-back-${dark ? 'dark' : 'light'}.png`) });
      assert.deepEqual(n.calls, ['POST rollback-previous']);
      // it comes back as 0.5.6: the page reloads, the version says so, and there is nothing more to roll back to
      await page.waitForSelector('[data-system] [data-version="0.5.6"]', { timeout: 20_000 });
      assert.equal(await page.locator('[data-system] [data-key="rollback-previous-row"]').count(), 0);
      if (SHOTS) await page.locator('[data-system]').screenshot({ path: path.join(SHOTS, `updbackup1-settings-after-rollback-${dark ? 'dark' : 'light'}.png`) });
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
}

test('NAT-UPDBACKUP1: in the Kriya One app too (beside its own Update); no previous version, no row', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await context(false);
  await native(ctx);
  try {
    await page.goto(`${BASE}/setup#settings/system/version`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-system] [data-key="app-update"]');
    await page.locator('[data-system] [data-key="rollback-previous-row"]').waitFor({ timeout: 10_000 });
    assert.equal(await page.locator('[data-system] [name="rollback-previous"]').innerText(), 'Roll back to 0.5.6');
  } finally {
    await ctx.close();
  }
  const b = await context(false);
  await native(b.ctx, { previous: null });
  try {
    await b.page.goto(`${BASE}/setup#settings/system/version`, { waitUntil: 'domcontentloaded' });
    await b.page.waitForSelector('[data-system] [data-version]');
    await b.page.waitForTimeout(500);
    assert.equal(await b.page.locator('[data-system] [data-key="rollback-previous-row"]').count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await b.ctx.close();
  }
});
