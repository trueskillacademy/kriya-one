// NAT-UPG3: Settings → System in the Kriya One app (window.kriyaDesktop.update, desktop/preload.cjs): "Kriya One <new>
// is available · What's new · Update", downloading (with progress), verifying, waiting for a reply, installing,
// failed, rolled back, up to date; and the gentle "Update" chip in the top bar (chat and Settings). The real server,
// the real page; the bridge answers what desktop/updater.mjs updateView makes of a real check, progress and outcome.
// NAT_UPG3_SHOTS=<dir> keeps light and dark screenshots of each.
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { Browser, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { chooseClassic } from './welcome.ts';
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
const ROOT = tmpDir('kriya-upg3-ui-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://localhost:${PORT}`;
const SOCKET = `upa-test-upg3-${PORT}`;
const PASSWORD = 'nat upg3 update ui password';
const SHOTS = process.env.NAT_UPG3_SHOTS || '';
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
  chooseClassic(HOME);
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

const card = '[data-system] [data-key="app-update"]';
async function show(page: Page, state: keyof typeof STATES) {
  // The shell's state changes; the window gets the focus back (the card and the chip ask again then, as on a real Mac).
  await page.evaluate((s) => ((window as unknown as { __upd: unknown }).__upd = s, dispatchEvent(new Event('focus'))), STATES[state] as unknown);
  await page.waitForSelector(`${card} [data-update="${state === 'up-to-date' ? 'current' : state === 'available' ? 'newer' : state}"]`, { timeout: 5_000 });
}

for (const dark of [false, true]) {
  test(`Settings → System in the app (${dark ? 'dark' : 'light'}): available · What's new · Update → downloading → verifying → waiting → installing; failed; rolled back; up to date`, { skip, timeout: 240_000 }, async () => {
    const { ctx, page } = await context(dark);
    try {
      await page.goto(`${BASE}/setup#settings/system/version`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector(card);
      const shot = async (name: string) => {
        const el = page.locator('[data-system]');
        await el.scrollIntoViewIfNeeded();
        if (SHOTS) await el.screenshot({ path: path.join(SHOTS, `upg3-settings-${name}-${dark ? 'dark' : 'light'}.png`) });
      };

      await show(page, 'available');
      const txt = await page.locator(card).innerText();
      assert.match(txt, /Kriya One 0\.5\.1 is available \(this one is 0\.5\.0\)/);
      assert.equal(await page.locator('[data-system] [data-version]').getAttribute('data-version'), '0.5.0');
      assert.match(txt, /What’s new/);
      assert.ok(!(await page.locator('[data-system] [name="rollback-update"]').count()), 'the backend-only rollback is not offered in the app');
      await page.locator(`${card} details summary`).click();
      assert.match(await page.locator(`${card} details`).innerText(), /Replacing Kriya One while it runs just works/);
      await shot('available');
      // The top bar: a gentle "Update · 0.5.1" chip that opens this card.
      const chip = page.locator('header.top #one-update');
      await chip.waitFor({ state: 'visible' });
      assert.equal(await chip.innerText(), 'Update · 0.5.1');
      assert.equal(await chip.getAttribute('href'), '/setup#settings/system/version');
      if (SHOTS) await page.locator('header.top').screenshot({ path: path.join(SHOTS, `upg3-topbar-badge-settings-${dark ? 'dark' : 'light'}.png`) });

      // Update: a confirm, then the bridge's install.
      await page.locator(`${card} [name="apply-update"]`).click();
      await page.locator('dialog[open] button:has-text("Update")').click();
      await page.waitForFunction(() => (window as unknown as { __calls: string[] }).__calls.includes('install'));

      await show(page, 'downloading');
      assert.equal(await page.locator(`${card} progress`).getAttribute('value'), '42');
      assert.match(await page.locator(card).innerText(), /Updating to Kriya One 0\.5\.1 · Downloading · 61\.2 of 143\.9 MB\n+Kriya One 0\.5\.1: downloading/);
      assert.ok(!(await page.locator(`${card} [name="check-updates"]`).count()), 'no "Check" while an update runs');
      await shot('downloading');
      await page.waitForFunction(() => document.querySelector('#one-update')?.textContent === 'Updating · 42%');

      await show(page, 'verifying');
      assert.match(await page.locator(card).innerText(), /Checking the download/);
      await shot('verifying');
      await show(page, 'waiting');
      assert.match(await page.locator(card).innerText(), /never updates in the middle of a reply/);
      await shot('waiting');
      await show(page, 'installing');
      await shot('installing');

      await show(page, 'failed');
      assert.match(await page.locator(card).innerText(), /The update didn’t install\. The download’s SHA-256 doesn’t match the release’s SHA256SUMS\. Nothing was changed\./);
      await shot('failed');
      await show(page, 'rolled-back');
      assert.match(await page.locator(card).innerText(), /Rolled back\. The update to 0\.5\.1 didn't start \(its server did not answer as build .* within 180 s\), so Kriya One 0\.5\.0 came back by itself\./);
      await shot('rolled-back');
      await page.waitForFunction(() => document.querySelector('#one-update')?.textContent === 'Update didn’t work');

      await show(page, 'up-to-date');
      assert.match(await page.locator(card).innerText(), /Kriya One 0\.5\.1 is up to date\. Checked /);
      await page.waitForFunction(() => (document.querySelector('#one-update') as HTMLElement | null)?.hidden === true);
      await shot('up-to-date');
      // "Check for updates" asks the shell.
      await page.locator(`${card} [name="check-updates"]`).click();
      await page.waitForFunction(() => (window as unknown as { __calls: string[] }).__calls.includes('check'));

      // The chat page's top bar has the same chip.
      await page.evaluate((s) => ((window as unknown as { __upd: unknown }).__upd = s), STATES.available as unknown);
      await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
      const chatChip = page.locator('header.top #one-update');
      await chatChip.waitFor({ state: 'visible', timeout: 20_000 });
      assert.equal(await chatChip.innerText(), 'Update · 0.5.1');
      if (SHOTS) await page.locator('header.top').screenshot({ path: path.join(SHOTS, `upg3-topbar-badge-chat-${dark ? 'dark' : 'light'}.png`) });
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
}

test('outside the app (a browser, or the remote panel without update): no chip, the backend updater card as before', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 } });
  await ctx.addCookies(cookie);
  const page = await ctx.newPage();
  try {
    await page.goto(`${BASE}/setup#settings/system/version`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-system] [name="check-updates"]');
    assert.equal(await page.locator('[data-key="app-update"]').count(), 0);
    assert.equal(await page.locator('#one-update').count(), 0);
  } finally {
    await ctx.close();
  }
});

// NAT-LNX3 F3: a Kriya One that updates with its package (Linux .deb / AppImage) never offers an in-place update.
test('NAT-LNX3 F3: the Linux app (its shell says "unsupported"): no Check for updates, how to update with the package', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await context(false);
  try {
    await page.goto(`${BASE}/setup#settings/system/version`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector(card);
    await page.evaluate((s) => ((window as unknown as { __upd: unknown }).__upd = s, dispatchEvent(new Event('focus'))), updateView({ supported: false }) as unknown);
    const how = page.locator(`${card} [data-update-how="package"]`);
    await how.waitFor({ timeout: 5_000 });
    assert.equal(await how.innerText(), 'On Linux, Kriya One updates with its package: install the new .deb, or download the new AppImage, from the download page. Your chats, settings and files stay.');
    assert.equal(await page.locator(`${card} [name="check-updates"]`).count(), 0, 'no Check for updates in an app that cannot update itself');
    assert.equal(await page.locator(`${card} [name="apply-update"]`).count(), 0);
    assert.equal(await page.locator(`${card} [data-update]`).count(), 0, 'no state row either');
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});

// 0.5.7: a Linux copy installed with the one-line installer (install.sh) is updated by running it again, not by a package.
test('0.5.7: Linux, installed with install.sh: Settings → Updates says to run the one-line installer again (with --name)', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 } });
  await ctx.addCookies(cookie);
  await ctx.route(/huggingface\.co|\/voice-models\//, () => {});
  await ctx.route(/\/api\/one\/version$/, async (route) => {
    const r = await route.fetch();
    route.fulfill({ response: r, json: { ...(await r.json()), runtime: 'native', platform: 'linux', selfUpdateSupported: false, portal: 'https://getkriya.in' } });
  });
  await ctx.route(/\/api\/one\/update\/status$/, (route) => route.fulfill({ json: { previous: null, installer: 'install.sh', instance: 'work', supported: false, current: '0.5.7', platform: 'linux-arm64', inFlight: null, lastCheck: null, pending: null } }));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${page.url()}: ${e.message}`));
  try {
    await page.goto(`${BASE}/setup#settings/system/version`, { waitUntil: 'domcontentloaded' });
    const how = page.locator('[data-system] [data-update-how="install-sh"]');
    await how.waitFor({ timeout: 10_000 });
    assert.match(await how.innerText(), /installed with the one-line installer/);
    assert.equal(await how.locator('code').innerText(), 'curl -fsSL https://getkriya.in/install.sh | sh -s -- --name work');
    assert.equal(await page.locator('[data-system] [data-update-how="package"]').count(), 0, 'not the .deb / AppImage text');
    assert.doesNotMatch(await page.locator('[data-system]').innerText(), /\.deb|AppImage/);
    assert.deepEqual(errors, []);
    if (SHOTS) await page.locator('[data-system]').screenshot({ path: path.join(SHOTS, 'installsh-updates-light.png') });
  } finally {
    await ctx.close();
  }
});

test('NAT-LNX3 F3: Kriya Native on Linux in a browser: "On this computer", a newer version shown without Update now, the download page linked', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 } });
  await ctx.addCookies(cookie);
  await ctx.route(/huggingface\.co|\/voice-models\//, () => {});
  await ctx.route(/\/api\/one\/version$/, async (route) => {
    const r = await route.fetch();
    route.fulfill({ response: r, json: { ...(await r.json()), runtime: 'native', platform: 'linux', selfUpdateSupported: false, portal: 'https://getkriya.in', last: { newer: true, latest: '9.9.9', at: AT } } });
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${page.url()}: ${e.message}`));
  try {
    await page.goto(`${BASE}/setup#settings/system/version`, { waitUntil: 'domcontentloaded' });
    const how = page.locator('[data-system] [data-update-how="package"]');
    await how.waitFor({ timeout: 10_000 });
    assert.match(await how.innerText(), /^On Linux, Kriya One updates with its package: install the new \.deb, or download the new AppImage, from the download page\. Your chats, settings and files stay\.$/);
    assert.equal(await how.locator('a').getAttribute('href'), 'https://getkriya.in');
    assert.equal(await page.locator('[data-system] [data-runtime]').getAttribute('data-runtime'), 'native');
    assert.match(await page.locator('[data-system] [data-update="newer"]').innerText(), /Kriya One 9\.9\.9 is available/);
    assert.equal(await page.locator('[data-system] [name="apply-update"]').count(), 0, 'no Update now where Kriya does not update itself');
    assert.equal(await page.locator('[data-system] [name="check-updates"]').count(), 1, 'Check for updates still says what is new');
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});
