import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { launchChromium, needsChromium } from './fixtures.ts';
import { agentPorts, freePort, killTracked, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// SETUP2: the Setup page never hangs on "Loading…" when Kriya restarts in the middle of setup — it shows a clear
// waiting/recovery card and recovers automatically when Kriya comes back (with a fresh panel token), or tells the user
// what to do if scripts keep failing. SETUP2_SHOTS=<dir> saves screenshots (light + dark, desktop + 390 px).

const REPO = path.resolve(import.meta.dirname, '..');
const skip = needsChromium;
const SHOTS = process.env.SETUP2_SHOTS ?? '';
const PASSWORD = 'setup2-test-password';

let home = '';
let port = 0;
let base = '';
let server: ChildProcess | null = null;
let browser: Browser;

async function startServer() {
  let out = '';
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    KRIYA_MODE: 'one',
    KRIYA_RUNTIME: 'native',
    UPA_HOME: home, ...ownHome(home),
    ...agentPorts(port),
    KRIYA_ONE_PORT: String(port),
    KRIYA_ONE_HEALTH_MS: '0',
    KRIYA_ONE_CLI: '0',
    UPA_COOKIE_NAME: `kriya_one_auth_${port}`,
    UPA_NO_AGENTS: '1',
    UPA_TOOLS: 'none',
    UPA_WATCHDOG_MIN: '0',
  };
  for (const k of ['UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN']) delete env[k];
  server = spawn(process.execPath, [path.join(REPO, 'server', 'main.ts')], { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((ok, no) => {
    server!.stdout!.on('data', (d) => ((out += d), out.includes('upa: http') && ok()));
    server!.on('exit', (c) => no(new Error(`server exited ${c}: ${out}`)));
  });
}

async function stopServer() {
  if (!server) return;
  const s = server;
  server = null;
  await killTracked(s);
}

async function snap(page: Page, name: string) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const [size, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844 }]] as const) {
    await page.setViewportSize(viewport);
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(150);
      await page.screenshot({ path: path.join(SHOTS, `${name}-${size}-${colorScheme}.png`) });
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

describe('SETUP2 · Setup page recovers when Kriya restarts mid-setup', () => {
  before(async () => {
    if (skip) return;
    home = tmpDir('kriya-setup2-');
    port = await freePort(2);
    base = `http://127.0.0.1:${port}`;
    await startServer();
    browser = await launchChromium();
  });

  after(async () => {
    await browser?.close().catch(() => {});
    await stopServer();
  });

  test('setup mid-flight: /api/one/status drops for 9s (longer than 4 retries), shows recovery UI instead of Loading…, and auto-recovers', { skip, timeout: 90_000 }, async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(`${base}/setup`);
    await page.waitForSelector('input[name=password]', { timeout: 15_000 });
    await page.fill('input[name=password]', PASSWORD);
    await page.fill('input[name=password2]', PASSWORD);
    await page.click('button[type=submit]');
    await page.waitForSelector('[data-act="native-finish"]', { timeout: 45_000 });

    // Simulate Kriya restarting mid-setup: /api/one/status fails for 9 seconds (beyond the old 7.5s cap), then succeeds.
    const downUntil = Date.now() + 9000;
    let statusCalls = 0;
    await page.route('**/api/one/status', (r) => {
      statusCalls++;
      if (Date.now() < downUntil) return r.abort('connectionrefused');
      return r.continue();
    });

    await page.reload({ waitUntil: 'domcontentloaded' });
    // Must not stay stuck on plain "Loading…": shows waiting/recovery card with Retry/Reload controls.
    await page.waitForSelector('[data-setup-recover]', { timeout: 8_000 });
    await snap(page, 'setup2-waiting');
    const txt = (await page.locator('#app').textContent()) ?? '';
    assert.doesNotMatch(txt, /^Loading…$/);
    assert.match(txt, /restarting|come back|waiting/i);

    // Once Kriya comes back (>9s later), the page recovers automatically without manual click.
    await page.waitForSelector('[data-act="native-finish"]', { timeout: 25_000 });
    assert.ok(statusCalls >= 3, `expected repeated status probes, got ${statusCalls}`);
    await ctx.close();
  });

  test('setup mid-flight: HTTP 503 HTML from /api/one/status (proxy/restart) does not break with JSON SyntaxError and auto-recovers', { skip, timeout: 60_000 }, async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    // Sign in first (password was set in test 1)
    await page.goto(`${base}/login`);
    await page.fill('input[type=password]', PASSWORD);
    await page.press('input[type=password]', 'Enter');
    await page.waitForURL((u) => u.pathname.startsWith('/setup'), { timeout: 15_000 });
    await page.waitForSelector('[data-act="native-finish"]', { timeout: 45_000 });

    let n = 0;
    await page.route('**/api/one/status', (r) => {
      if (++n <= 2) return r.fulfill({ status: 503, contentType: 'text/html', body: '<html>503 Service Unavailable</html>' });
      return r.continue();
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-setup-recover]', { timeout: 8_000 });
    await page.waitForSelector('[data-act="native-finish"]', { timeout: 25_000 });
    assert.ok(n >= 3);
    await ctx.close();
  });

  test('real server restart mid-setup: stale panel token recovers cleanly and finishing setup works', { skip, timeout: 90_000 }, async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(`${base}/login`);
    await page.fill('input[type=password]', PASSWORD);
    await page.press('input[type=password]', 'Enter');
    await page.waitForURL((u) => u.pathname.startsWith('/setup'), { timeout: 15_000 });
    await page.waitForSelector('[data-act="native-finish"]', { timeout: 45_000 });

    // Real restart of the server mid-setup (new BOOT_ID, in-memory panel tokens cleared).
    await stopServer();
    await startServer();

    // Clicking Start using Kriya after restart renews the panel token via reload (never hangs on Loading…)
    await page.click('[data-act="native-finish"]');
    await page.waitForSelector('[data-act="native-finish"], [data-native-setup="finishing"]', { timeout: 45_000 });
    const appText = (await page.locator('#app').textContent()) ?? '';
    assert.doesNotMatch(appText.trim(), /^Loading…$/);
    await ctx.close();
  });

  test('script load keeps failing on /setup: after 3 bootguard retries, replaces Loading… with plain guidance and Reload button', { skip, timeout: 60_000 }, async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(`${base}/login`);
    await page.fill('input[type=password]', PASSWORD);
    await page.press('input[type=password]', 'Enter');
    await page.waitForURL((u) => u.pathname.startsWith('/setup'), { timeout: 15_000 });

    await page.route('**/ui/one.js', (r) => r.abort('connectionrefused'));
    await page.goto(`${base}/setup`, { waitUntil: 'domcontentloaded' });
    // 0.4 + 1.2 + 3.6 = 5.2s for 3 bootguard reloads, then fallback message replaces "Loading…".
    await page.waitForSelector('[data-bootguard-failed]', { timeout: 15_000 });
    await snap(page, 'setup2-bootguard-failed');
    const txt = (await page.locator('#app').textContent()) ?? '';
    assert.doesNotMatch(txt.trim(), /^Loading…$/);
    assert.match(txt, /reload/i);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('kriya-bootguard:/setup')), '3');
    await ctx.close();
  });
});
