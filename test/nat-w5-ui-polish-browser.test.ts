// Wave 5 workstream A in a real Chromium against the real server (KRIYA_MODE=one, the assistant on Antigravity):
//   NAT-UX6: inside the Kriya One desktop app (Electron: the preload's window.kriyaDesktop, Local or Remote mode, or
//     Electron's user agent) the "Install Kriya One as an app" dialog never opens by itself and ⋯ has no
//     "Install as app"; the same chat in a plain browser tab still asks once and keeps the menu item.
//   Agent console: its banner names the engine the assistant runs on ("The assistant's Antigravity session …"), not a
//     hard-coded "Claude Code".
// The pure parts: test/nat-w5-ui-polish.test.ts. NAT_W5_SHOTS=<dir> keeps screenshots.
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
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
const ROOT = tmpDir('kriya-nat-w5-browser-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://localhost:${PORT}`;
const SOCKET = `upa-test-nat-w5-${PORT}`;
const PASSWORD = 'nat w5 ui polish browser password';
const SHOTS = process.env.NAT_W5_SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const STATE = path.join(HOME, 'state', 'app-install.json');
const FAKE = path.join(ROOT, 'fake-agy.sh');
fs.writeFileSync(FAKE, `#!/bin/sh\nif [ "$1" = models ]; then cat ${JSON.stringify(path.join(import.meta.dirname, 'fixtures', 'agy', 'models-0.4.4.txt'))}; exit 0; fi\nexit 1\n`, { mode: 0o755 });
fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });

const UA = {
  chromeMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  electronMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) KriyaOne/0.5.0 Chrome/142.0.7444.59 Electron/39.2.0 Safari/537.36',
  electronWin: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) KriyaOne/0.5.0 Chrome/142.0.7444.59 Electron/39.2.0 Safari/537.36',
};

let server: ChildProcess | null = null;
let out = '';
let browser: Browser;
let cookie: { name: string; value: string; domain: string; path: string }[] = [];
const errors: string[] = [];

/** A signed-in context that doesn't look driven (navigator.webdriver false); `desktop`: the preload's kriyaDesktop. */
async function context(o: { ua?: string; desktop?: 'local' | 'remote' | null; dark?: boolean } = {}): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1, colorScheme: o.dark ? 'dark' : 'light', ...(o.ua ? { userAgent: o.ua } : {}) });
  await ctx.route(/huggingface\.co|\/voice-models\//, () => {});
  if (cookie.length) await ctx.addCookies(cookie);
  await ctx.addInitScript((desktop: string | null) => {
    Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false });
    addEventListener('beforeinstallprompt', (e) => e.isTrusted && e.stopImmediatePropagation(), true);
    delete (Navigator.prototype as { install?: unknown }).install;
    try {
      localStorage.setItem('kriya-one.wco-tip', '1');
    } catch {}
    // desktop/preload.cjs (contextBridge.exposeInMainWorld): a frozen object with isElectron: true.
    if (desktop) Object.defineProperty(window, 'kriyaDesktop', { value: Object.freeze({ isElectron: true, platform: 'darwin', mode: desktop }), configurable: false });
  }, o.desktop ?? null);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${page.url()}: ${e.message}`));
  return { ctx, page };
}
const dialogSel = 'dialog.k-dialog:has([data-app-install])';
const neverAsked = () => fs.rmSync(STATE, { force: true });

before(async () => {
  if (skip) return;
  chooseClassic(HOME);
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET, UPA_MASTER_HARNESS: 'agy', UPA_MASTER_HARNESS_MODEL: 'gemini-4-hydrogen-low', UPA_AGY_BIN: FAKE, UPA_AGY_HOME: path.join(ROOT, 'agyhome') };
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
  const { ctx, page } = await context();
  const nav = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' };
  const tok = async () => (await page.request.get(`${BASE}/setup`, { headers: nav }).then((x) => x.text())).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const pw = await page.request.post(`${BASE}/api/one/setup/password`, { headers: { 'x-upa-panel': await tok(), 'content-type': 'application/json' }, data: { code, password: PASSWORD } });
  assert.equal(pw.status(), 200, await pw.text());
  const f = await page.request.post(`${BASE}/api/one/setup/finish`, { headers: { 'x-upa-panel': await tok(), 'content-type': 'application/json' }, data: {} });
  assert.ok(f.ok(), `finish: ${f.status()}`);
  cookie = (await ctx.cookies()).map((c) => ({ name: c.name, value: c.value, domain: c.domain, path: c.path }));
  assert.ok(cookie.length, 'signed in');
  await ctx.close();
});

after(async () => {
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

/** Open the chat, wait long enough for the first-run dialog to have asked, then the ⋯ menu's ids. */
async function chatAndMenu(page: Page): Promise<string[]> {
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#btn-more');
  await page.waitForTimeout(6000); // the dialog asks ~1.5 s after the page, Chrome waits up to 3 s for its prompt
  return page.evaluate(() => [...document.querySelectorAll('.lp-menu [data-app]')].map((el) => el.getAttribute('data-app') ?? ''));
}
async function menuIds(page: Page): Promise<string[]> {
  await page.click('#btn-more');
  await page.waitForSelector('.lp-menu');
  const ids = await page.evaluate(() => [...document.querySelectorAll('.lp-menu [data-app]')].map((el) => el.getAttribute('data-app') ?? ''));
  await page.keyboard.press('Escape');
  return ids;
}

for (const c of [
  { name: 'Local mode preload (window.kriyaDesktop, mode local)', ua: UA.chromeMac, desktop: 'local' as const },
  { name: 'Remote mode preload (window.kriyaDesktop, mode remote)', ua: UA.chromeMac, desktop: 'remote' as const },
  { name: 'macOS Electron user agent, no preload', ua: UA.electronMac, desktop: null },
  { name: 'Windows Electron user agent, no preload', ua: UA.electronWin, desktop: null },
]) {
  test(`NAT-UX6 desktop app, ${c.name}: no install dialog by itself, no ⋯ Install as app`, { skip, timeout: 60_000 }, async () => {
    neverAsked();
    const { ctx, page } = await context({ ua: c.ua, desktop: c.desktop });
    await chatAndMenu(page);
    assert.equal(await page.evaluate(() => (window as unknown as { kriyaDesktop?: { isElectron?: boolean } }).kriyaDesktop?.isElectron ?? false), !!c.desktop);
    assert.equal(await page.locator(dialogSel).count(), 0, 'the install dialog never opens inside the desktop app');
    const ids = await menuIds(page);
    assert.ok(ids.length > 0, `the ⋯ menu has items: ${ids}`);
    assert.ok(!ids.includes('install-app'), `no Install as app in the desktop app: ${ids}`);
    // Even asked directly (a stale caller), the dialog stays shut.
    await page.evaluate(async () => {
      const mod = '/ui/appinstall.js'; // the page's own module, not a test import
      await (await import(mod)).openInstallDialog();
    });
    await page.waitForTimeout(400);
    assert.equal(await page.locator(dialogSel).count(), 0, 'openInstallDialog() is a no-op in the desktop app');
    const asked = await page.evaluate(() => localStorage.getItem('kriya-one-app-asked'));
    assert.equal(asked, null, 'nothing recorded: the desktop app was never asked');
    if (SHOTS && c.desktop === 'local') await page.screenshot({ path: path.join(SHOTS, 'nat-ux6-electron-no-install-dialog.png') });
    await ctx.close();
  });
}

test('NAT-UX6 control: the same chat in a plain browser tab still asks once and keeps ⋯ → Install as app', { skip, timeout: 60_000 }, async () => {
  neverAsked();
  const { ctx, page } = await context({ ua: UA.chromeMac });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  const d = page.locator(dialogSel);
  await d.waitFor({ state: 'visible', timeout: 15_000 });
  assert.equal(await d.locator('h2').textContent(), 'Install Kriya One as an app');
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'nat-ux6-browser-still-asks.png') });
  await d.getByRole('button', { name: 'Got it' }).click();
  await d.waitFor({ state: 'detached' });
  const ids = await menuIds(page);
  assert.ok(ids.includes('install-app'), `Install as app stays in a browser: ${ids}`);
  await ctx.close();
});

for (const dark of [false, true]) {
  test(`Agent console banner names the assistant's engine (Antigravity), ${dark ? 'dark' : 'light'}`, { skip, timeout: 60_000 }, async () => {
    fs.writeFileSync(STATE, JSON.stringify({ asked: { owner: '2026-12-01T00:00:00.000Z' }, installed: {} }));
    const { ctx, page } = await context({ ua: UA.electronMac, desktop: 'local', dark });
    await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#btn-more');
    await page.waitForFunction(() => document.querySelector('#btn-more') && true);
    await page.click('#btn-more');
    await page.locator('.lp-menu [data-view="console"]').click();
    const banner = page.locator('[data-console-banner]');
    await banner.waitFor();
    await page.waitForFunction(() => document.querySelector('[data-console-lead]')?.getAttribute('data-harness') === 'agy', null, { timeout: 15_000 });
    const text = (await banner.innerText()).trim();
    assert.match(text, /^The assistant's Antigravity session \(read-only mirror\)\. To type into it: tmux /, text);
    assert.doesNotMatch(text, /Claude Code/, 'no hard-coded Claude Code');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `agent-console-antigravity-${dark ? 'dark' : 'light'}.png`) });
    await ctx.close();
  });
}

test('no page errors', { skip }, () => {
  assert.deepEqual(errors, []);
});
