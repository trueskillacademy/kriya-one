import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// Regression for SETUP-VOICE-URL1:
// 1. In /setup Voice step (browser or off mode), hidden input[name="tts-url"] / input[name="asr-url"]
//    (e.g. autofilled by a password manager with an email/username like "user@example.com")
//    must be disabled and must NEVER silently block "Save and continue" with
//    "An invalid form control with name='tts-url' is not focusable."
// 2. In "Voice servers" mode, a visible invalid URL must show a clear visible .msg.err error
//    instead of silently swallowing form submission.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-setup-voice-url-');
const PASSWORD = 'setup voice url test';

let port = 0;
let base = '';
let socket = '';
let proc: ChildProcess | null = null;
let out = '';
let browser: Browser;
let ctx: BrowserContext;
let page: Page;

before(async () => {
  if (skip) return;
  port = await freePort(2);
  base = `http://localhost:${port}`;
  socket = `upa-test-voiceurl-${port}`;
  const home = path.join(ROOT, 'agent');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    KRIYA_MODE: 'one',
    UPA_HOME: home, ...ownHome(home),
    UPA_PORT: String(port),
    UPA_CANVAS_PORT: String(port + 1),
    KRIYA_ONE_PORT: String(port),
    UPA_COOKIE_NAME: 'kriya_one_auth',
    UPA_NO_AGENTS: '1',
    UPA_TOOLS: 'none',
    CLAUDE_CONFIG_DIR: path.join(ROOT, 'claude'),
    UPA_TMUX_SOCKET: socket,
    KRIYA_ONE_HEALTH_MS: '0',
    KRIYA_ONE_CLI: '0',
  };
  for (const k of [
    'UPA_MASTER_HARNESS',
    'UPA_MASTER_HARNESS_MODEL',
    'UPA_MASTER_MODEL',
    'UPA_PASSWORD',
    'UPA_SECRETS_FILE',
    'UPA_SERVICES_FILE',
    'UPA_AGENT_NAME',
    'UPA_ASR_URL',
    'UPA_TTS_URL',
    'UPA_LAUNCHPAD_URL',
    'UPA_LAUNCHPAD_TOKEN',
    'KRIYA_ONE_MODEL_URL',
    'KRIYA_ONE_MODEL',
    'KRIYA_ONE_CONTAINER',
    'KRIYA_ONE_BIND',
  ]) {
    delete env[k];
  }
  proc = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  proc.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    proc!.stdout!.on('data', (d) => ((out += d), out.includes('upa: http') && resolve()));
    proc!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });

  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
  page = await ctx.newPage();

  // Walk through setup steps 1..3 to reach step 4 (Voice).
  await page.goto(`${base}/setup`);
  await page.waitForSelector('input[name=password]');
  await page.fill('input[name=password]', PASSWORD);
  await page.fill('input[name=password2]', PASSWORD);
  await page.click('button:has-text("Set password")');
  await page.waitForSelector('input[name=name]');
  await page.fill('input[name=name]', 'VoiceTest');
  await page.click('button:has-text("Save and continue")');
  await page.waitForSelector('text=Choose your agent engine');
  await page.click('[data-act=engine-skip]');
  await page.waitForSelector('input[name=voice-mode]');
});

after(async () => {
  await browser?.close().catch(() => {});
  if (proc) {
    const p = proc;
    proc = null;
    await new Promise<void>((r) => (p.once('exit', () => r()), p.kill()));
  }
  if (socket) spawnSync('tmux', ['-L', socket, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

test('hidden/autofilled tts-url and asr-url do not block Save and continue in browser mode (0 console errors)', { skip, timeout: 60_000 }, async () => {
  const errors: string[] = [];
  const onConsole = (m: { type: () => string; text: () => string }) => {
    if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
  };
  const onPageError = (err: Error) => errors.push(`pageerror: ${err.message}`);
  page.on('console', onConsole);
  page.on('pageerror', onPageError);

  try {
    // Default mode is "browser": hidden server URL/token inputs must be disabled and have anti-autofill attributes.
    const initial = await page.evaluate(() => {
      const ttsUrl = document.querySelector('input[name="tts-url"]') as HTMLInputElement | null;
      const asrUrl = document.querySelector('input[name="asr-url"]') as HTMLInputElement | null;
      const ttsTok = document.querySelector('input[name="tts-token"]') as HTMLInputElement | null;
      const asrTok = document.querySelector('input[name="asr-token"]') as HTMLInputElement | null;
      return {
        ttsUrlDisabled: ttsUrl?.disabled,
        asrUrlDisabled: asrUrl?.disabled,
        ttsUrlAc: ttsUrl?.getAttribute('autocomplete'),
        asrUrlAc: asrUrl?.getAttribute('autocomplete'),
        ttsTokAc: ttsTok?.getAttribute('autocomplete'),
        asrTokAc: asrTok?.getAttribute('autocomplete'),
      };
    });
    assert.equal(initial.ttsUrlDisabled, true, 'tts-url disabled while hidden in browser mode');
    assert.equal(initial.asrUrlDisabled, true, 'asr-url disabled while hidden in browser mode');
    assert.equal(initial.ttsUrlAc, 'off');
    assert.equal(initial.asrUrlAc, 'off');
    assert.equal(initial.ttsTokAc, 'new-password');
    assert.equal(initial.asrTokAc, 'new-password');

    // Switch to "servers" mode, fill invalid non-URL autofill values, then switch back to "browser" mode.
    await page.check('input[name="voice-mode"][value="servers"]');
    await page.waitForSelector('input[name="tts-url"]:enabled');
    await page.fill('input[name="tts-url"]', 'user@example.com');
    await page.fill('input[name="asr-url"]', 'user@example.com');

    // Switch back to browser mode (hides [data-voice-servers] panel).
    await page.check('input[name="voice-mode"][value="browser"]');
    const afterHide = await page.evaluate(() => {
      const ttsUrl = document.querySelector('input[name="tts-url"]') as HTMLInputElement;
      const asrUrl = document.querySelector('input[name="asr-url"]') as HTMLInputElement;
      // Also simulate a password manager writing directly to the hidden inputs.
      ttsUrl.value = 'user@example.com';
      asrUrl.value = 'user@example.com';
      return { ttsDisabled: ttsUrl.disabled, asrDisabled: asrUrl.disabled, ttsVal: ttsUrl.value, asrVal: asrUrl.value };
    });
    assert.equal(afterHide.ttsDisabled, true, 'tts-url re-disabled when hidden');
    assert.equal(afterHide.asrDisabled, true, 'asr-url re-disabled when hidden');
    assert.equal(afterHide.ttsVal, 'user@example.com');
    assert.equal(afterHide.asrVal, 'user@example.com');

    // Click Save and continue: must submit POST /api/one/voice and advance cleanly to voice warm-up card.
    const [res] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/one/voice') && r.request().method() === 'POST'),
      page.click('button:has-text("Save and continue")'),
    ]);
    assert.equal(res.status(), 200, 'POST /api/one/voice succeeds');
    await page.waitForSelector('[data-voice-warm="card"]');

    // Skip model warm-up so we don't wait on model weights, then confirm we reach Done.
    await page.click('[data-voice-warm="skip"]');
    await page.waitForSelector('h2:has-text("is ready")');

    assert.deepEqual(errors, [], `expected 0 console/page errors, got: ${errors.join('; ')}`);
  } finally {
    page.off('console', onConsole);
    page.off('pageerror', onPageError);
  }
});

test('visible invalid URL in Voice servers mode shows a clear .msg.err error and never silently blocks submit', { skip, timeout: 60_000 }, async () => {
  const errors: string[] = [];
  const onConsole = (m: { type: () => string; text: () => string }) => {
    if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
  };
  const onPageError = (err: Error) => errors.push(`pageerror: ${err.message}`);
  page.on('console', onConsole);
  page.on('pageerror', onPageError);

  try {
    // Return to step 3 (Voice) in /setup.
    await page.click('button:has-text("← Back")');
    await page.waitForSelector('input[name="voice-mode"]');

    // Choose "Voice servers" and enter an invalid non-URL in tts-url.
    await page.check('input[name="voice-mode"][value="servers"]');
    await page.waitForSelector('input[name="tts-url"]:enabled');
    await page.fill('input[name="tts-url"]', 'user@example.com');
    await page.fill('input[name="asr-url"]', '');

    await page.click('button:has-text("Save and continue")');
    const errText = (await page.locator('form.card .msg.err').first().textContent())?.trim() ?? '';
    assert.match(errText, /http:\/\/ or https:\/\//i, `expected clear URL error in .msg.err, got: ${errText}`);
    const focused = await page.evaluate(() => document.activeElement?.getAttribute('name'));
    assert.equal(focused, 'tts-url', 'focus moves to invalid tts-url input');

    // Now clear tts-url and put an invalid non-URL in asr-url.
    await page.fill('input[name="tts-url"]', '');
    await page.fill('input[name="asr-url"]', 'not-a-valid-url');
    await page.click('button:has-text("Save and continue")');
    const asrErr = (await page.locator('form.card .msg.err').first().textContent())?.trim() ?? '';
    assert.match(asrErr, /Speech-to-text.*http:\/\/ or https:\/\//i, `expected clear ASR URL error, got: ${asrErr}`);
    const focusedAsr = await page.evaluate(() => document.activeElement?.getAttribute('name'));
    assert.equal(focusedAsr, 'asr-url', 'focus moves to invalid asr-url input');

    // Switching to "off" while invalid asr-url remains must disable it and allow Save and continue.
    await page.check('input[name="voice-mode"][value="off"]');
    assert.equal(await page.evaluate(() => (document.querySelector('input[name="asr-url"]') as HTMLInputElement).disabled), true);
    const [res] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/one/voice') && r.request().method() === 'POST'),
      page.click('button:has-text("Save and continue")'),
    ]);
    assert.equal(res.status(), 200);
    await page.waitForSelector('h2:has-text("is ready")');

    assert.deepEqual(errors, [], `expected 0 console/page errors, got: ${errors.join('; ')}`);
  } finally {
    page.off('console', onConsole);
    page.off('pageerror', onPageError);
  }
});
