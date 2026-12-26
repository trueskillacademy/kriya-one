// NAT-BROWSER1 (0.5.3) · Setup and /healthz on a real Kriya One server (KRIYA_RUNTIME=native) on a computer with no
// browser at all: PATH and CHROMIUM_PATH clean, PLAYWRIGHT_BROWSERS_PATH an empty folder, and Playwright's download
// host unreachable (so "Install now" fails fast, for real, with the real reason). Setup shows
// "Browser: not installed yet" → Install now → "Browser: not installed — <why> — Retry"; then Kriya's own Chromium
// appears in the cache (a link to the test's Chromium) and Retry → the step goes, the one line says which browser,
// /healthz says it (never its path), Settings → System shows it. Light and dark; screenshots to NAT_BROWSER1_SHOTS.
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
const SHOTS = process.env.NAT_BROWSER1_SHOTS ?? '';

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
const NO_SYSTEM_BROWSER = !['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium', '/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable', '/usr/bin/brave-browser', '/usr/bin/brave-browser-stable'].some((p) => fs.existsSync(p));
const skip = process.platform !== 'linux' ? 'Linux only' : !CHROME ? 'no Chromium found' : !NO_SYSTEM_BROWSER ? 'this computer has a system browser (the test needs none)' : false;

const ROOT = tmpDir('kriya-nat-browser1-');
const PW = path.join(ROOT, 'ms-playwright');
let proc: ChildProcess | null = null;
let browser: Browser | null = null;
let socket = '';
after(async () => {
  await browser?.close().catch(() => {});
  if (proc && proc.exitCode === null) await new Promise<void>((r) => (proc!.once('exit', () => r()), proc!.kill('SIGTERM')));
  if (socket) spawnSync('tmux', ['-L', socket, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

async function boot(): Promise<string> {
  const port = await freePort(2);
  socket = `upa-nat-browser1-${port}`;
  const home = path.join(ROOT, 'home');
  const agent = path.join(ROOT, 'agent');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.mkdirSync(agent, { recursive: true });
  fs.mkdirSync(PW, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    KRIYA_MODE: 'one',
    KRIYA_RUNTIME: 'native',
    KRIYA_VOICE_AUTO_SETUP: '0',
    UPA_HOME: agent,
    UPA_PORT: String(port),
    UPA_CANVAS_PORT: String(port + 1),
    KRIYA_ONE_PORT: String(port),
    UPA_COOKIE_NAME: 'kriya_one_auth',
    UPA_NO_AGENTS: '1',
    UPA_TOOLS: 'none',
    UPA_TMUX_SOCKET: socket,
    KRIYA_ONE_HEALTH_MS: '0',
    KRIYA_ONE_CLI: '0',
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    UPA_AGY_BIN: '/nonexistent/agy',
    UPA_AGY_HOME: path.join(ROOT, 'agyhome'),
    CODEX_HOME: path.join(ROOT, 'codexhome'),
    PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
    // No browser anywhere: Kriya's own Chromium would go here, and its download fails at once (nothing listens).
    PLAYWRIGHT_BROWSERS_PATH: PW,
    PLAYWRIGHT_DOWNLOAD_HOST: 'http://127.0.0.1:9',
  };
  for (const k of ['CHROMIUM_PATH', 'WEB_BROWSER_CHROME', 'WEB_BROWSER_STATE', 'UPA_MASTER_HARNESS', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'KRIYA_ONE_MODEL_URL', 'KRIYA_ONE_MODEL', 'KRIYA_ONE_BIND']) delete env[k];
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
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
}

test('no browser: Setup says so, Install now fails with the real reason and offers Retry; once there, Setup, /healthz and Settings say which', { skip, timeout: 180_000 }, async () => {
  const base = await boot();
  const health = async () => (await (await fetch(`${base}/healthz`)).json()).browser;
  assert.deepEqual(await health(), { state: 'missing', label: 'none', kind: null, name: null });

  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  const errors: string[] = [];
  const light = await browser.newContext({ viewport: { width: 1180, height: 900 }, colorScheme: 'light' });
  const p = await light.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(`${base}/setup`, { waitUntil: 'networkidle' });
  await p.waitForSelector('[data-native-setup="password"]');
  await p.fill('input[name="password"]', 'browser-pass-123');
  await p.fill('input[name="password2"]', 'browser-pass-123');
  await p.click('button[type="submit"]');
  await p.waitForSelector('[data-native-setup="providers"] [data-browser-step="missing"]');
  assert.match(await p.locator('[data-browser-where="setup"] h2').innerText(), /Browser: not installed yet/);
  await shot(p, 'setup-browser-missing-light');

  // Install now: the real installer runs (playwright-core install chromium) and fails: no download host.
  await p.click('[data-act="browser-retry"]');
  await p.waitForSelector('[data-browser-step="failed"]', { timeout: 60_000 });
  assert.match(await p.locator('[data-browser-where="setup"] h2').innerText(), /^Browser: not installed$/);
  const why = await p.locator('[data-browser-why]').innerText();
  assert.match(why, /download failed.*ECONNREFUSED 127\.0\.0\.1:9/);
  assert.equal(await p.locator('[data-act="browser-retry"]').innerText(), 'Retry');
  const failed = await health();
  assert.equal(failed.state, 'failed');
  const st = await p.evaluate(async () => (await fetch('/api/one/state')).json());
  assert.equal(st.browser.state, 'failed');
  assert.equal(st.browser.dir, PW);
  await shot(p, 'setup-browser-failed-light');

  const dark = await browser.newContext({ viewport: { width: 1180, height: 900 }, colorScheme: 'dark' });
  await dark.addCookies(await light.cookies());
  const d = await dark.newPage();
  d.on('pageerror', (e) => errors.push(e.message));
  await d.goto(`${base}/setup`, { waitUntil: 'networkidle' });
  await d.waitForSelector('[data-browser-step="failed"]');
  await shot(d, 'setup-browser-failed-dark');

  // Kriya's own Chromium is there now (as `install chromium` puts it): Retry → ready, the step goes.
  const exe = path.join(PW, 'chromium-1248', 'chrome-linux-arm64', 'chrome');
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  fs.symlinkSync(CHROME, exe);
  await p.click('[data-act="browser-retry"]');
  await p.waitForSelector('[data-browser-step]', { state: 'detached' });
  await p.waitForSelector('.br-line[data-browser-state="ready"]');
  assert.match(await p.locator('.br-line').innerText(), /The assistant’s web browser: Kriya’s own Chromium/);
  assert.deepEqual(await health(), { state: 'ready', label: 'Kriya’s own Chromium', kind: 'kriya', name: 'Chromium' });
  assert.ok(!JSON.stringify(await (await fetch(`${base}/healthz`)).json()).includes(PW), '/healthz never shows the path');
  await shot(p, 'setup-browser-ready-light');
  await d.reload({ waitUntil: 'networkidle' });
  await d.waitForSelector('.br-line[data-browser-state="ready"]');
  await shot(d, 'setup-browser-ready-dark');

  // Settings → System: the same, from /healthz.
  await d.click('[data-act="native-finish"]');
  await useClassic(d);
  await d.goto(`${base}/setup#settings/system`, { waitUntil: 'networkidle' });
  await d.waitForSelector('[data-key="browser"][data-browser-state="ready"]');
  assert.match(await d.locator('[data-key="browser"]').innerText(), /Kriya’s own Chromium/);
  await shot(d, 'settings-system-browser-dark');

  assert.deepEqual(errors, [], 'no page errors');
});
