import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { chooseClassic } from './welcome.ts';
import { ownHome } from './ownhome.ts';

// 0.4.7 N16 in a real Chromium against the real server (KRIYA_MODE=one): the first open of the chat after setup shows
// the "Install Kriya One as an app" dialog once (web/appinstall.js); any close is kept per user on the server
// (server/appinstall.ts) and in the browser, so a reload or another browser of the same user doesn't ask again; the
// installed app (display-mode standalone) never asks and reports itself installed (from localhost: "here", which
// /api/one/status tells the desktop shortcut); the ⋯ menu's "Install as app" opens it any time (not in the app); the
// install button calls the browser's prompt (beforeinstallprompt). The OS pictures: Windows, macOS, Linux, ChromeOS,
// Android, iOS, light and dark (APPINSTALL_SHOTS=<dir> keeps the screenshots there).

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-appinstall-browser-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://localhost:${PORT}`;
const SOCKET = `upa-test-appinstall-${PORT}`;
const PASSWORD = 'app install browser password';
const SHOTS = process.env.APPINSTALL_SHOTS || path.join(ROOT, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const STATE = path.join(HOME, 'state', 'app-install.json');
const FAKE = path.join(ROOT, 'fake-agy.sh');
fs.writeFileSync(FAKE, `#!/bin/sh\nif [ "$1" = models ]; then cat ${JSON.stringify(path.join(import.meta.dirname, 'fixtures', 'agy', 'models-0.4.4.txt'))}; exit 0; fi\nexit 1\n`, { mode: 0o755 });
fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });

const UA = {
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  windowsEdge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0',
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
  linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  linuxFirefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0',
  chromeos: 'Mozilla/5.0 (X11; CrOS x86_64 16000.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  android: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36',
  ios: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
};

let server: ChildProcess | null = null;
let out = '';
let browser: Browser;
let cookie: { name: string; value: string; domain: string; path: string }[] = [];
const errors: string[] = [];

/** A browser context signed in as the owner: not driven-looking (navigator.webdriver false), optionally an installed app's window. */
async function context(o: { ua?: string; dark?: boolean; standalone?: boolean; phone?: boolean; install?: boolean } = {}): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    viewport: o.phone ? { width: 400, height: 860 } : { width: 1280, height: 860 },
    deviceScaleFactor: 1,
    colorScheme: o.dark ? 'dark' : 'light',
    ...(o.ua ? { userAgent: o.ua } : {}),
    ...(o.phone ? { isMobile: true, hasTouch: true } : {}),
  });
  await ctx.route(/huggingface\.co|\/voice-models\//, () => {});
  if (cookie.length) await ctx.addCookies(cookie);
  await ctx.addInitScript((o: { standalone: boolean; install: boolean }) => {
    Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false });
    // This Chromium's own beforeinstallprompt (localhost is installable) is held back: the tests send a stand-in, as the
    // browser they pretend to be would (or wouldn't: Safari, Firefox).
    addEventListener('beforeinstallprompt', (e) => e.isTrusted && e.stopImmediatePropagation(), true);
    // Its navigator.install() (the Web Install API, newer Chrome): a stand-in that says it was called, or none.
    delete (Navigator.prototype as { install?: unknown }).install;
    if (o.install) (navigator as unknown as { install: () => Promise<void> }).install = async () => void ((window as unknown as { __prompted: number }).__prompted = 2);
    // The installed app's one-time title-bar tip (web/onechrome.js) is not what this tests.
    try {
      localStorage.setItem('kriya-one.wco-tip', '1');
    } catch {}
    if (o.standalone) {
      const mm = window.matchMedia.bind(window);
      window.matchMedia = (q: string) => (/display-mode:\s*standalone/.test(q) ? ({ matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } as unknown as MediaQueryList) : mm(q));
    }
  }, { standalone: !!o.standalone, install: !!o.install });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${page.url()}: ${e.message}`));
  return { ctx, page };
}
const dialogSel = 'dialog.k-dialog:has([data-app-install])';
const status = () => fetch(`${BASE}/api/one/status`).then((r) => r.json() as Promise<{ appInstalled: boolean; appName: string }>);
const record = () => (fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : null);

before(async () => {
  if (skip) return;
  chooseClassic(HOME);
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', KRIYA_ONE_NAME: 'therapist', KRIYA_ONE_DISPLAY_NAME: 'Therapist', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET, UPA_MASTER_HARNESS: 'agy', UPA_MASTER_HARNESS_MODEL: 'gemini-4-hydrogen-low', UPA_AGY_BIN: FAKE, UPA_AGY_HOME: path.join(ROOT, 'agyhome') };
  for (const k of ['UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'KRIYA_ONE_ACCENT']) delete env[k];
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([\w-]+)/)?.[1] ?? '';
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  // The setup, as the setup page does it: the password, then finish (the chat needs it).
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
});

test('before anyone installed it: the status says no app, with the app\'s name for the shortcut', { skip }, async () => {
  const s = await status();
  assert.equal(s.appInstalled, false);
  assert.equal(s.appName, 'Kriya One · Therapist');
});

test('the first open of the chat after setup asks once; Not now is kept on the server and in the browser', { skip }, async () => {
  // Newer Chrome can be asked with navigator.install() (a stand-in here: it records that it was called).
  const { ctx, page } = await context({ ua: UA.windows, install: true });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  const d = page.locator(dialogSel);
  await d.waitFor({ state: 'visible', timeout: 15_000 });
  assert.equal(await d.locator('h2').textContent(), 'Install Kriya One as an app');
  assert.equal(await d.locator('[data-app-install]').getAttribute('data-os'), 'windows');
  assert.match((await d.locator('.ai-lead').textContent()) ?? '', /Kriya One · Therapist can have its own window.*the Start menu and the taskbar/);
  assert.equal(await d.locator('svg.ai-pic[data-os=windows] [data-ours]').count(), 2, 'our app in the Start menu and on the taskbar');
  assert.ok(await d.getByRole('button', { name: 'Install the app' }).isVisible());
  await d.screenshot({ path: path.join(SHOTS, 'first-run-windows-chrome-light.png') });
  await d.getByRole('button', { name: 'Not now' }).click();
  await d.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => (window as unknown as { __prompted?: number }).__prompted ?? 0), 0, 'Not now: no browser prompt');
  for (let i = 0; i < 50 && !record()?.asked?.owner; i++) await page.waitForTimeout(100);
  assert.ok(record()?.asked?.owner, 'kept on the server, per user');
  assert.ok(await page.evaluate(() => localStorage.getItem('kriya-one-app-asked')), 'and in this browser');
  // A reload: not again.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(5000);
  assert.equal(await page.locator(dialogSel).count(), 0, 'not asked again after a reload');
  await ctx.close();
  // Another browser of the same user (no localStorage): the server says it was asked.
  const b = await context({ ua: UA.linux });
  await b.page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await b.page.waitForTimeout(5000);
  assert.equal(await b.page.locator(dialogSel).count(), 0, 'not asked in another browser either');
  const g = await b.page.request.get(`${BASE}/api/app-install`).then((r) => r.json());
  assert.equal(g.ask, false);
  await b.ctx.close();
});

test('the installed app never asks, reports itself installed from this machine, and has no ⋯ Install as app', { skip }, async () => {
  fs.rmSync(STATE, { force: true }); // as if never asked
  const { ctx, page } = await context({ ua: UA.linux, standalone: true });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 50 && !record()?.installed?.here; i++) await page.waitForTimeout(100);
  assert.ok(record()?.installed?.here, `reported as installed here: ${JSON.stringify(record())}`);
  assert.equal(record().installed.here.platform, 'linux');
  assert.equal((await status()).appInstalled, true, 'the desktop shortcut sees it');
  await page.waitForTimeout(4000);
  assert.equal(await page.locator(dialogSel).count(), 0, 'no dialog in the installed app');
  await page.click('#btn-more');
  await page.waitForSelector('.lp-menu');
  assert.equal(await page.locator('.lp-menu [data-app="install-app"]').count(), 0, 'no Install as app inside the app');
  await ctx.close();
});

test('⋯ → Install as app opens it any time; Install calls the browser\'s prompt; accepted: reported and said', { skip }, async () => {
  fs.writeFileSync(STATE, JSON.stringify({ asked: { owner: '2026-12-01T00:00:00.000Z' }, installed: {} }));
  const { ctx, page } = await context({ ua: UA.windowsEdge });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#btn-more');
  await page.waitForTimeout(3000);
  assert.equal(await page.locator(dialogSel).count(), 0, 'asked before: not on its own');
  await page.evaluate(() => {
    const e = new Event('beforeinstallprompt', { cancelable: true }) as Event & { prompt?: () => Promise<void>; userChoice?: Promise<{ outcome: string }> };
    e.prompt = async () => void ((window as unknown as { __prompted: number }).__prompted = 1);
    e.userChoice = Promise.resolve({ outcome: 'accepted' });
    dispatchEvent(e);
  });
  await page.click('#btn-more');
  const item = page.locator('.lp-menu [data-app="install-app"]');
  await item.waitFor();
  assert.match((await item.textContent()) ?? '', /Install as app/);
  await item.click();
  const d = page.locator(dialogSel);
  await d.waitFor({ state: 'visible' });
  await d.getByRole('button', { name: 'Install the app' }).click();
  await d.waitFor({ state: 'detached' });
  await page.waitForFunction(() => (window as unknown as { __prompted?: number }).__prompted === 1);
  await page.getByText(/Installed\. Open Kriya One · Therapist from the Start menu and the taskbar\./).waitFor();
  for (let i = 0; i < 50 && !record()?.installed?.here; i++) await page.waitForTimeout(100);
  assert.equal(record().installed.here.platform, 'windows');
  await ctx.close();
});

test('where the browser can\'t be asked: its own steps (Safari: Add to Dock; Firefox: use Chrome or Edge)', { skip }, async () => {
  const cases: [string, keyof typeof UA, RegExp, boolean][] = [
    ['mac', 'macSafari', /File, then “Add to Dock…”/, false],
    ['linux', 'linuxFirefox', /Firefox can’t install websites as apps.*Chrome.*Edge/, false],
    ['ios', 'ios', /Share button.*Add to Home Screen/, true],
    ['android', 'android', /menu \(⋮\).*Install app/, true],
  ];
  for (const [os, ua, text, phone] of cases) {
    const { ctx, page } = await context({ ua: UA[ua], phone });
    await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#btn-more');
    await page.evaluate((u) => import(u).then((m) => void m.openInstallDialog()), '/ui/appinstall.js');
    const d = page.locator(dialogSel);
    await d.waitFor({ state: 'visible' });
    assert.equal(await d.locator('[data-app-install]').getAttribute('data-os'), os);
    assert.match(((await d.locator('.ai-body').textContent()) ?? '').replace(/\s+/g, ' '), text, os);
    assert.equal(await d.getByRole('button', { name: 'Install the app' }).count(), 0, `${os}: no button that can't work`);
    assert.ok(await d.getByRole('button', { name: 'Got it' }).isVisible());
    await ctx.close();
  }
});

test('screenshots: the dialog on Windows, macOS, Linux, ChromeOS, Android and iOS, light and dark', { skip }, async () => {
  const variants: [string, keyof typeof UA, boolean, boolean][] = [
    ['windows', 'windows', false, true],
    ['macos', 'macSafari', false, false],
    ['linux', 'linux', false, true],
    ['chromeos', 'chromeos', false, true],
    ['android', 'android', true, true],
    ['ios', 'ios', true, false],
    ['linux-firefox', 'linuxFirefox', false, false],
  ];
  for (const [name, ua, phone, prompt] of variants) {
    for (const dark of [false, true]) {
      const { ctx, page } = await context({ ua: UA[ua], phone, dark });
      await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#btn-more');
      if (prompt) await page.evaluate(() => {
        const e = new Event('beforeinstallprompt', { cancelable: true }) as Event & { prompt?: () => Promise<void>; userChoice?: Promise<{ outcome: string }> };
        e.prompt = async () => {};
        e.userChoice = Promise.resolve({ outcome: 'dismissed' });
        dispatchEvent(e);
      });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.evaluate((u) => import(u).then((m) => void m.openInstallDialog()), '/ui/appinstall.js');
      const d = page.locator(dialogSel);
      await d.waitFor({ state: 'visible' });
      // The icon in the picture has loaded.
      await page.waitForFunction(() => [...document.querySelectorAll('.ai-pic image')].length > 0);
      await page.waitForTimeout(400);
      const file = path.join(SHOTS, `dialog-${name}-${dark ? 'dark' : 'light'}.png`);
      await (phone ? page.screenshot({ path: file }) : d.screenshot({ path: file }));
      assert.ok(fs.statSync(file).size > 5000, file);
      await ctx.close();
    }
  }
  assert.deepEqual(errors, []);
});
