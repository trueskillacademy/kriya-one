// NAT-SANDBOXUX1 + NAT-BRHEALTH1 browser verification:
// 1) "Check again" after sandbox fix shows "✓ Sandbox works" in Setup and Settings (light + dark).
// 2) "Still blocked" appears once (not 3 times).
// 3) No false "Kriya One restarted" banner when backend did not restart (same BOOT_ID or stale note);
//    shown after a true restart, and position: fixed so <main id="app"> never shifts.
// 4) Broken Chromium (missing libs) shows "Browser: cannot start" + the command that installs them in Setup (light + dark).
import assert from 'node:assert/strict';
import { useClassic } from './welcome.ts';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = process.env.NAT_SANDBOXUX1_SHOTS ?? '';

function resolveChromium(): string {
  if (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH;
  const cacheDir = path.join(os.homedir(), '.cache', 'ms-playwright');
  try {
    for (const d of fs.readdirSync(cacheDir).filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) {
      for (const rel of ['chrome-linux64/chrome', 'chrome-linux-arm64/chrome', 'chrome-linux/chrome']) {
        const p = path.join(cacheDir, d, rel);
        if (fs.existsSync(p)) return p;
      }
    }
  } catch {}
  return '';
}

const CHROME = resolveChromium();
const skip = process.platform !== 'linux' ? 'Linux only' : !CHROME ? 'no Chromium found' : false;

const ROOT = tmpDir('kriya-nat-sandboxux1-');
let proc: ChildProcess | null = null;
let browser: Browser | null = null;
let socket = '';
let port = 0;

const FIXED = path.join(ROOT, 'fixed');
const BWRAP = path.join(ROOT, 'bwrap');
const BROWSER_FIXED = path.join(ROOT, 'browser-fixed');
const FAKE_CHROME = path.join(ROOT, 'fake-chrome');
const AGENT = path.join(ROOT, 'agent');
const HOME = path.join(ROOT, 'home');
const SBROOT = path.join(ROOT, 'sysroot');
const BROWSER_STATE = path.join(AGENT, 'tool-data', 'web-browser');

async function stopServer() {
  if (proc && proc.exitCode === null) {
    await new Promise<void>((r) => (proc!.once('exit', () => r()), proc!.kill('SIGTERM')));
  }
  proc = null;
}

after(async () => {
  await browser?.close().catch(() => {});
  await stopServer();
  if (socket) spawnSync('tmux', ['-L', socket, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

async function startServer(): Promise<string> {
  if (!port) port = await freePort(2);
  socket ||= `upa-nat-sbux1-${port}`;
  fs.mkdirSync(path.join(SBROOT, 'proc', 'sys', 'kernel'), { recursive: true });
  fs.mkdirSync(path.join(SBROOT, 'etc', 'apparmor.d'), { recursive: true });
  fs.writeFileSync(path.join(SBROOT, 'proc', 'sys', 'kernel', 'apparmor_restrict_unprivileged_userns'), '1\n');
  fs.mkdirSync(path.join(HOME, '.claude'), { recursive: true });
  fs.mkdirSync(AGENT, { recursive: true });
  fs.mkdirSync(BROWSER_STATE, { recursive: true });
  fs.writeFileSync(BWRAP, `#!/bin/sh\nif [ -f '${FIXED}' ]; then exit 0; fi\necho 'bwrap: setting up uid map: Permission denied' >&2\nexit 1\n`, { mode: 0o755 });
  fs.writeFileSync(FAKE_CHROME, `#!/bin/sh\nif [ -f '${BROWSER_FIXED}' ]; then echo 'Chromium 156.0.0.0'; exit 0; fi\necho 'error while loading shared libraries: libnss3.so: cannot open shared object file' >&2\nexit 127\n`, { mode: 0o755 });

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME,
    KRIYA_MODE: 'one',
    KRIYA_RUNTIME: 'native',
    KRIYA_VOICE_AUTO_SETUP: '0',
    KRIYA_SANDBOX_ROOT: SBROOT,
    KRIYA_NATIVE_BWRAP: BWRAP,
    UPA_HOME: AGENT,
    WEB_BROWSER_STATE: BROWSER_STATE,
    WEB_BROWSER_CHROME: FAKE_CHROME,
    PLAYWRIGHT_BROWSERS_PATH: path.join(ROOT, 'no-browsers'),
    UPA_PORT: String(port),
    UPA_CANVAS_PORT: String(port + 1),
    KRIYA_ONE_PORT: String(port),
    UPA_COOKIE_NAME: 'kriya_one_auth',
    UPA_NO_AGENTS: '1',
    UPA_TOOLS: 'none',
    UPA_TMUX_SOCKET: socket,
    KRIYA_ONE_HEALTH_MS: '0',
    KRIYA_ONE_CLI: '0',
    CLAUDE_CONFIG_DIR: path.join(HOME, '.claude'),
    UPA_AGY_BIN: '/nonexistent/agy',
    UPA_AGY_HOME: path.join(ROOT, 'agyhome'),
    CODEX_HOME: path.join(ROOT, 'codexhome'),
    PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
  };
  for (const k of ['KRIYA_NATIVE_GUARD', 'UPA_MASTER_HARNESS', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'KRIYA_ONE_MODEL_URL', 'KRIYA_ONE_MODEL', 'KRIYA_ONE_BIND']) delete env[k];

  let out = '';
  proc = spawn(process.execPath, [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  proc.stderr!.on('data', (d) => (out += d.toString()));
  await new Promise<void>((resolve, reject) => {
    proc!.stdout!.on('data', (d) => ((out += d.toString()), out.includes('upa: http') && resolve()));
    proc!.on('exit', (c) => reject(new Error(`server exited ${c}:\n${out}`)));
  });
  return `http://127.0.0.1:${port}`;
}

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
}

test('NAT-SANDBOXUX1 + NAT-BRHEALTH1: sandbox ok confirmation, browser install-deps card, no false restarted banner, true restart banner non-shifting', { skip, timeout: 180_000 }, async () => {
  // Seed a failed browser-install.json with missing system libraries so Setup shows its card.
  fs.mkdirSync(BROWSER_STATE, { recursive: true });
  fs.writeFileSync(
    path.join(BROWSER_STATE, 'browser-install.json'),
    JSON.stringify({
      state: 'failed',
      why: 'Kriya’s own Chromium was downloaded but does not start (error while loading shared libraries: libnss3.so): its system libraries are missing: run `sudo npx playwright-core install-deps chromium`, or install Google Chrome or Chromium', // as 0.5.8 wrote it
      at: Date.now(),
    }),
  );

  const base = await startServer();
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

  const light = await browser.newContext({ viewport: { width: 1180, height: 900 }, colorScheme: 'light' });
  const p = await light.newPage();

  // First-run password step
  await p.goto(`${base}/setup`, { waitUntil: 'networkidle' });
  await p.waitForSelector('[data-native-setup="password"]');
  await p.fill('input[name="password"]', 'TestPass123!');
  await p.fill('input[name="password2"]', 'TestPass123!');
  await p.click('button[type="submit"]');
  await p.waitForSelector('[data-sandbox-step="userns-restricted"]');

  // NAT-BRHEALTH1: verify /healthz reports failed (not ready) and Setup shows its card (light)
  await p.waitForSelector('[data-browser-step="failed"]');
  const hz1 = await fetch(`${base}/healthz`).then((r) => r.json());
  assert.equal(hz1.browser.state, 'failed', '/healthz must report browser.state failed when libraries are missing');
  assert.match((await p.textContent('[data-browser-step="failed"]')) || '', /Browser: cannot start/);
  // The start check runs in the background: its reason, the error and the command are there at the next look.
  await p.waitForTimeout(3500);
  await p.reload({ waitUntil: 'networkidle' });
  await p.waitForSelector('[data-browser-found]');
  const card = (await p.textContent('[data-browser-step="failed"]')) || '';
  assert.doesNotMatch(card, /npx/);
  assert.match(card, /libraries are missing/);
  if (fs.existsSync('/usr/bin/apt-get') && (await p.$('[data-browser-fix-cmd]'))) assert.match((await p.textContent('[data-browser-fix-cmd]')) || '', /^sudo apt-get install -y --no-install-recommends lib/);
  await shot(p, 'setup-browser-deps-light');

  // NAT-SANDBOXUX1: "Still blocked" appears once on failed Check again
  await p.click('[data-act="sandbox-check"]');
  await p.waitForFunction(() => /Still blocked/.test(document.querySelector('[data-sandbox-msg]')?.textContent ?? ''));
  const count = await p.evaluate(() => (document.body.innerText.match(/Still blocked/g) ?? []).length);
  assert.equal(count, 1, 'Still blocked must show once');

  // NAT-SANDBOXUX1: successful Check again in Setup shows "✓ Sandbox works"
  fs.writeFileSync(FIXED, '');
  await p.click('[data-act="sandbox-check"]');
  await p.waitForSelector('[data-sandbox-step]', { state: 'detached' });
  await p.waitForSelector('[data-sandbox-ok][data-sandbox-where="setup"]');
  assert.match((await p.textContent('[data-sandbox-ok]')) || '', /✓ Sandbox works/);
  await shot(p, 'setup-sandbox-ok-light');

  // Dark mode: capture Setup browser-deps + sandbox-ok
  fs.rmSync(FIXED);
  const dark = await browser.newContext({ viewport: { width: 1180, height: 900 }, colorScheme: 'dark' });
  await dark.addCookies(await light.cookies());
  const d = await dark.newPage();
  await d.goto(`${base}/setup`, { waitUntil: 'networkidle' });
  await d.evaluate(async () => (await import('/ui/one/core.js' as string)).api('/api/one/guard/check', {}));
  await d.reload({ waitUntil: 'networkidle' });
  await d.waitForSelector('[data-browser-step="failed"]');
  await shot(d, 'setup-browser-deps-dark');

  fs.writeFileSync(FIXED, '');
  await d.click('[data-act="sandbox-check"]');
  await d.waitForSelector('[data-sandbox-ok][data-sandbox-where="setup"]');
  assert.match((await d.textContent('[data-sandbox-ok]')) || '', /✓ Sandbox works/);
  await shot(d, 'setup-sandbox-ok-dark');

  // NAT-BRHEALTH1: fix missing browser libraries and click Setup's Retry button -> browser becomes ready
  fs.writeFileSync(BROWSER_FIXED, '');
  await d.click('[data-act="browser-retry"]');
  await d.waitForSelector('[data-browser-step]', { state: 'detached' });
  const hz2 = await fetch(`${base}/healthz`).then((r) => r.json());
  assert.equal(hz2.browser.state, 'ready', '/healthz must report browser.state ready after Retry');

  // Finish setup to test Settings → Protection
  await d.click('[data-act="native-finish"]');
  await useClassic(d);

  // Block sandbox again, open Settings → Security → Protection, then fix & Check again (light + dark)
  for (const [page, mode] of [[p, 'light'], [d, 'dark']] as const) {
    fs.rmSync(FIXED, { force: true });
    await page.goto(`${base}/setup#settings/security/jail`, { waitUntil: 'networkidle' });
    await page.evaluate(async () => (await import('/ui/one/core.js' as string)).api('/api/one/guard/check', {}));
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('[data-sandbox-where="settings"]');
    fs.writeFileSync(FIXED, '');
    await page.click('[data-sandbox-where="settings"] [data-act="sandbox-check"]');
    await page.waitForSelector('[data-sandbox-ok][data-sandbox-where="settings"]');
    assert.match((await page.textContent('[data-sandbox-ok]')) || '', /✓ Sandbox works/);
    await shot(page, `settings-sandbox-ok-${mode}`);
  }

  // NAT-SANDBOXUX1: No false "restarted" banner when stale note is >60s old
  await p.evaluate(() => {
    sessionStorage.setItem('kriya-one-renew-at', String(Date.now() - 120_000));
    sessionStorage.setItem('kriya-one-renew-note', 'stale note');
  });
  await p.reload({ waitUntil: 'networkidle' });
  assert.equal(await p.locator('[data-renewed]').count(), 0, 'stale renew note (>60s) must not show restarted banner');

  // A page open for longer than its key lives (a day): the server did not restart, so it is not blamed; but the change
  // was not saved, and the page that loads again must say so.
  await p.evaluate(() => sessionStorage.removeItem('kriya-one-renew-at'));
  await p.route('**/api/one/guard/check', async (route) => {
    const r = await route.fetch();
    await route.fulfill({ status: 403, headers: { 'content-type': 'application/json', 'x-upa-boot': r.headers()['x-upa-boot'] ?? '' }, body: JSON.stringify({ code: 'panel-token', error: 'x' }) });
  }, { times: 1 });
  const again = p.waitForEvent('load');
  await Promise.all([again, p.evaluate(() => import('/ui/one/core.js' as string).then((m) => m.api('/api/one/guard/check', {})).catch(() => {})).catch(() => {})]);
  await p.waitForSelector('[data-renewed]', { timeout: 5000 });
  const kept = (await p.textContent('[data-renewed]')) || '';
  assert.match(kept, /not saved: make it again/);
  assert.doesNotMatch(kept, /restarted/);

  // Measure <main id="app"> document top BEFORE a real restart
  await p.goto(`${base}/setup#settings/security/jail`, { waitUntil: 'networkidle' });
  const appTopBefore = await p.evaluate(() => Math.round(document.getElementById('app')!.getBoundingClientRect().top + window.scrollY));

  // Real server restart (new BOOT_ID): triggers panel-token 403 -> reload -> shows [data-renewed] without shifting layout
  await p.evaluate(() => sessionStorage.removeItem('kriya-one-renew-at'));
  await stopServer();
  await startServer();
  const reloaded = p.waitForEvent('load');
  await Promise.all([
    reloaded,
    p.evaluate(() => import('/ui/one/core.js' as string).then((m) => m.api('/api/one/guard/check', {})).catch(() => {})).catch(() => {}),
  ]);
  await p.waitForSelector('[data-renewed]');
  assert.match((await p.textContent('[data-renewed]')) || '', /Kriya One restarted since this page was opened/);
  const pos = await p.evaluate(() => getComputedStyle(document.querySelector('[data-renewed]')!).position);
  assert.equal(pos, 'fixed', 'restarted banner must be position: fixed');
  const appTopAfter = await p.evaluate(() => Math.round(document.getElementById('app')!.getBoundingClientRect().top + window.scrollY));
  assert.ok(Math.abs(appTopAfter - appTopBefore) <= 1, `restarted banner must not shift <main id="app"> (${appTopBefore} -> ${appTopAfter})`);
  await shot(p, 'settings-restarted-banner-light');
  await p.click('[data-renewed] .renewed-close');
  const appTopAfterDismiss = await p.evaluate(() => Math.round(document.getElementById('app')!.getBoundingClientRect().top + window.scrollY));
  assert.ok(Math.abs(appTopAfterDismiss - appTopAfter) <= 1, `dismissing restarted banner must not shift <main id="app"> (${appTopAfter} -> ${appTopAfterDismiss})`);

  // Dark screenshot of the restarted banner
  await d.goto(`${base}/setup#settings/security/jail`, { waitUntil: 'networkidle' });
  await d.evaluate(() => {
    sessionStorage.setItem('kriya-one-renew-at', String(Date.now()));
    sessionStorage.setItem('kriya-one-renew-note', 'Kriya One restarted since this page was opened, so the page loaded again. Your last change was not saved: make it again.');
  });
  await d.reload({ waitUntil: 'networkidle' });
  await d.waitForSelector('[data-renewed]');
  await shot(d, 'settings-restarted-banner-dark');
});
