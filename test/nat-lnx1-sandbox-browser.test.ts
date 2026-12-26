// NAT-LNX1 · the one-time sandbox step in the native setup and in Settings → Security & logins → Protection, on a
// real Kriya One server (KRIYA_RUNTIME=native) whose Linux guard sees what an Ubuntu 24.04 machine sees: the AppArmor userns
// switch on (a KRIYA_SANDBOX_ROOT sysctl file holding 1), no profile, and a bwrap that fails with that machine's real
// error ("bwrap: setting up uid map: Permission denied") until the test "runs the fix" (a flag file). Check again
// re-probes; the guard is never bypassed. Light, dark and phone width; screenshots to NAT_LNX1_SHOTS when set.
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
import { apparmorProfileText } from '../server/linuxsandbox.ts';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REAL_UID_MAP = 'bwrap: setting up uid map: Permission denied';
// The setup page's own no-jargon rule (test/ux-setup-native.test.ts).
const FORBIDDEN_JARGON_RE = /\b(container|docker|volume|engine|harness|cli|daemon|tmux|onnx)\b/i;
const SHOTS = process.env.NAT_LNX1_SHOTS ?? '';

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

const ROOT = tmpDir('kriya-nat-lnx1-browser-');
let proc: ChildProcess | null = null;
let browser: Browser | null = null;
let socket = '';
after(async () => {
  await browser?.close().catch(() => {});
  if (proc && proc.exitCode === null) await new Promise<void>((r) => (proc!.once('exit', () => r()), proc!.kill('SIGTERM')));
  if (socket) spawnSync('tmux', ['-L', socket, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

const FIXED = path.join(ROOT, 'fixed');
const BWRAP = path.join(ROOT, 'bwrap');
const PROFILE = path.join(ROOT, 'sysroot', 'etc', 'apparmor.d', 'kriya-bwrap');
/** How often "Still blocked" is on the page (the step, the button's status, toasts). */
const stillBlocked = (page: Page) => page.evaluate(() => (document.body.innerText.match(/Still blocked/g) ?? []).length);

async function boot(): Promise<string> {
  const port = await freePort(2);
  socket = `upa-nat-lnx1-${port}`;
  const home = path.join(ROOT, 'home');
  const agent = path.join(ROOT, 'agent');
  const sbRoot = path.join(ROOT, 'sysroot');
  fs.mkdirSync(path.join(sbRoot, 'proc', 'sys', 'kernel'), { recursive: true });
  fs.mkdirSync(path.join(sbRoot, 'etc', 'apparmor.d'), { recursive: true });
  fs.writeFileSync(path.join(sbRoot, 'proc', 'sys', 'kernel', 'apparmor_restrict_unprivileged_userns'), '1\n');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.mkdirSync(agent, { recursive: true });
  const bwrap = path.join(ROOT, 'bwrap');
  fs.writeFileSync(bwrap, `#!/bin/sh\nif [ -f '${FIXED}' ]; then exit 0; fi\necho '${REAL_UID_MAP}' >&2\nexit 1\n`, { mode: 0o755 });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    KRIYA_MODE: 'one',
    KRIYA_RUNTIME: 'native',
    KRIYA_VOICE_AUTO_SETUP: '0',
    KRIYA_SANDBOX_ROOT: sbRoot,
    KRIYA_NATIVE_BWRAP: bwrap,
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
  };
  for (const k of ['KRIYA_NATIVE_GUARD', 'UPA_MASTER_HARNESS', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'KRIYA_ONE_MODEL_URL', 'KRIYA_ONE_MODEL', 'KRIYA_ONE_BIND']) delete env[k];
  let out = '';
  proc = spawn(process.execPath, [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  proc.stderr!.on('data', (d) => (out += d.toString()));
  await new Promise<void>((resolve, reject) => {
    proc!.stdout!.on('data', (d) => ((out += d.toString()), out.includes('upa: http') && resolve()));
    proc!.on('exit', (c) => reject(new Error(`server exited ${c}:\n${out}`)));
  });
  assert.match(out, /native guard unavailable.*apparmor_restrict_unprivileged_userns=1/s, 'the server says why at start');
  return `http://127.0.0.1:${port}`;
}

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(400); // the cards' entry and the disclosure's opening transitions
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
}

const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test('setup: the sandbox step explains, shows the exact command, Check again re-probes; Settings → Protection the same; light, dark, phone', { skip, timeout: 180_000 }, async () => {
  const base = await boot();
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  const errors: string[] = [];
  const watch = (p: Page) => p.on('pageerror', (e) => errors.push(e.message));

  // ---- light: the first run, straight after the password
  const light = await browser.newContext({ viewport: { width: 1180, height: 900 }, colorScheme: 'light' });
  const p = await light.newPage();
  watch(p);
  await p.goto(`${base}/setup`, { waitUntil: 'networkidle' });
  await p.waitForSelector('[data-native-setup="password"]');
  await p.fill('input[name="password"]', 'sandbox-pass-123');
  await p.fill('input[name="password2"]', 'sandbox-pass-123');
  await p.click('button[type="submit"]');
  await p.waitForSelector('[data-native-setup="providers"] [data-sandbox-step="userns-restricted"]');

  const step = p.locator('[data-sandbox-where="setup"]');
  assert.match(await step.locator('h2').innerText(), /One more step: allow Kriya’s safety sandbox/);
  assert.match(await step.locator('.sb-why').innerText(), /Ubuntu 24\.04 and later block .*kernel\.apparmor_restrict_unprivileged_userns = 1/);
  const cmd = await step.locator('[data-sandbox-command]').innerText();
  assert.match(cmd, /^sudo sh (?:-c '[^\n]*' kriya )?'[^'\n]*\/deploy\/one\/kriya-native\.sh'(?: [0-9a-f]{64})? sandbox-enable$/);
  assert.match(await step.locator('.sb-meanwhile').innerText(), /signing in to your AI accounts work now[\s\S]*never runs them unprotected/);
  // It comes before the provider cards, and the page keeps its no-jargon rule.
  assert.ok(await p.evaluate(() => {
    const s = document.querySelector('[data-sandbox-step]')!;
    const c = document.querySelector('[data-native-providers], [data-native-detected]')!;
    return !!(s.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING);
  }), 'the sandbox step is first');
  const text = await p.evaluate(() => document.body.innerText);
  assert.doesNotMatch(text, FORBIDDEN_JARGON_RE, `setup leaked jargon: ${text}`);
  assert.ok(await noOverflow(p));
  await shot(p, 'setup-sandbox-light');
  await p.click('[data-sandbox-found] > summary');
  await p.waitForFunction(() => /setting up uid map: Permission denied/.test((document.querySelector('[data-sandbox-where="setup"] .sb-found') as HTMLElement)?.innerText ?? ''));
  assert.match(await step.locator('.sb-found').innerText(), /AppArmor profile\s+none/);
  await shot(p, 'setup-sandbox-found-light');

  // Check again before the fix: still blocked, with the real error; the guard is not bypassed.
  await p.click('[data-act="sandbox-check"]');
  await p.waitForFunction(() => /Still blocked: bwrap: setting up uid map: Permission denied/.test(document.querySelector('[data-sandbox-msg]')?.textContent ?? ''));
  // NAT-LNX3 D3: said once (not again at the button and in a toast: it showed two or three times).
  await p.waitForTimeout(300);
  assert.equal(await stillBlocked(p), 1, 'Still blocked shows once');
  // The profile is written but bwrap still fails (not loaded yet): Check again → the heading follows the new cause.
  fs.writeFileSync(PROFILE, apparmorProfileText(BWRAP));
  await p.click('[data-act="sandbox-check"]');
  await p.waitForSelector('[data-sandbox-where="setup"][data-sandbox-step="profile-not-loaded"]');
  assert.match(await p.locator('[data-sandbox-where="setup"] h2').innerText(), /Almost there: load Kriya’s sandbox profile/);
  await p.waitForFunction(() => /Still blocked/.test(document.querySelector('[data-sandbox-where="setup"] [data-sandbox-msg]')?.textContent ?? ''));
  await p.waitForTimeout(300);
  assert.equal(await stillBlocked(p), 1, 'Still blocked shows once after the step is drawn again');
  await shot(p, 'setup-sandbox-still-blocked-light');
  fs.rmSync(PROFILE);
  const st1 = await p.evaluate(async () => (await fetch('/api/one/state')).json());
  assert.equal(st1.nativeSecurity.guard.state, 'unavailable');
  assert.deepEqual(st1.nativeSecurity.engines.map((e: { process: string }) => e.process), ['refused', 'refused', 'refused', 'refused', 'refused']);

  // The person runs the command (the fake bwrap now starts): Check again → the step goes, protection is on.
  fs.writeFileSync(FIXED, '');
  await p.click('[data-act="sandbox-check"]');
  await p.waitForSelector('[data-sandbox-step]', { state: 'detached' });
  const st2 = await p.evaluate(async () => (await fetch('/api/one/state')).json());
  assert.equal(st2.nativeSecurity.guard.state, 'on');
  assert.equal(st2.nativeSecurity.guard.linux, undefined);
  await shot(p, 'setup-sandbox-fixed-light');

  // ---- dark: blocked again (the profile removed), the same step in dark
  fs.rmSync(FIXED);
  const dark = await browser.newContext({ viewport: { width: 1180, height: 900 }, colorScheme: 'dark' });
  await dark.addCookies(await light.cookies());
  const d = await dark.newPage();
  watch(d);
  await d.goto(`${base}/setup`, { waitUntil: 'networkidle' });
  await d.waitForSelector('[data-native-setup="providers"]');
  // Re-probe the way Check again does (the page's own api()), then load the page again.
  await d.evaluate(async () => (await import('/ui/one/core.js' as string)).api('/api/one/guard/check', {}));
  await d.reload({ waitUntil: 'networkidle' });
  await d.waitForSelector('[data-sandbox-where="setup"][data-sandbox-step="userns-restricted"]');
  assert.equal(await d.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(8, 9, 12)');
  await shot(d, 'setup-sandbox-dark');
  fs.writeFileSync(PROFILE, apparmorProfileText(BWRAP));
  await d.click('[data-act="sandbox-check"]');
  await d.waitForSelector('[data-sandbox-where="setup"][data-sandbox-step="profile-not-loaded"]');
  await d.waitForFunction(() => /Still blocked/.test(document.querySelector('[data-sandbox-where="setup"] [data-sandbox-msg]')?.textContent ?? ''));
  await d.waitForTimeout(300);
  assert.equal(await stillBlocked(d), 1);
  await shot(d, 'setup-sandbox-still-blocked-dark');
  fs.rmSync(PROFILE);

  // ---- Settings → Security & logins → Protection (after finishing setup): the same step, light and dark
  await d.click('[data-act="native-finish"]');
  await useClassic(d);
  for (const [ctx, name] of [[dark, 'dark'], [light, 'light']] as const) {
    const s = ctx === dark ? d : p;
    await s.goto(`${base}/setup#settings/security/jail`, { waitUntil: 'networkidle' });
    await s.reload({ waitUntil: 'networkidle' }); // the light tab was already on /setup: a fresh state
    await s.waitForSelector('[data-native-guard="unavailable"] [data-sandbox-where="settings"]');
    assert.equal(await s.locator('[data-guard-fix]').count(), 0, 'the full step replaces the one-line hint');
    assert.match(await s.locator('[data-sandbox-where="settings"] [data-sandbox-command]').innerText(), /sandbox-enable$/);
    assert.match(await s.locator('[data-native-engines]').innerText(), /Claude Code: not started/);
    await shot(s, `settings-sandbox-${name}`);
  }

  // ---- phone width: the command wraps, nothing wider than the screen
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light', isMobile: true });
  await phone.addCookies(await light.cookies());
  const m = await phone.newPage();
  watch(m);
  await m.goto(`${base}/setup#settings/security/jail`, { waitUntil: 'networkidle' });
  await m.waitForSelector('[data-sandbox-where="settings"]');
  assert.ok(await noOverflow(m), 'nothing wider than a phone');
  await shot(m, 'settings-sandbox-phone');

  // Check again from Settings after the fix.
  fs.writeFileSync(FIXED, '');
  await p.click('[data-sandbox-where="settings"] [data-act="sandbox-check"]');
  await p.waitForSelector('[data-native-guard="on"]');
  assert.equal(await p.locator('[data-sandbox-step]').count(), 0);
  await shot(p, 'settings-sandbox-fixed-light');

  assert.deepEqual(errors, [], 'no page errors');
});
