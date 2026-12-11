// NAT-UX4: Kriya One's first impression in a real Chromium against the real server (native runtime, no agents), in
// Light and Dark:
//   1. the password hero (the desk picture, "Ready to command your AI team?", the pills) and the live password checks
//      ("At least 8 characters" / "Passwords match" turn green, the strength meter), with the old selectors intact;
//   2. the 6-slide tour (web/kit/tour.js) beside the scanning card and the voice checklist: it moves on by itself,
//      and Prev / Next / the dots / ← → move it (a manual move stops the auto-advance);
//   3. the Ready button ("Ready to experience the future →") once voice is ready, and no jump to Chat until it is
//      clicked;
//   4. the opening canvas as a command desk (its starters fill the message box) and the "What Kriya excels at"
//      dialog (opens, moves, Esc closes it and the focus goes back).
// Every screen: 0 console errors, no "undefined" / "null" in the text, nothing wider than the window.
// KRIYA_UX4_SHOTS=<dir> saves a screenshot of each screen.
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const SHOTS = process.env.KRIYA_UX4_SHOTS ?? '';
const FORBIDDEN_JARGON_RE = /\b(container|docker|volume|engine|harness|cli|daemon|tmux|onnx)\b/i;

function resolveChromium(): string {
  if (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH;
  const cacheDir = path.join(os.homedir(), '.cache', 'ms-playwright');
  try {
    const dirs = fs.readdirSync(cacheDir).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse();
    for (const d of dirs) {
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

const STEPS = {
  engine: { status: 'done', label: 'Installing & enabling local voice engine', detail: 'audio.cpp (Apple Silicon Metal)' },
  models: { status: 'active', label: 'Downloading voice recognition & synthesis models', detail: 'Downloading Fluid Speech Mini · 196.4 / 338.6 MB' },
  test: { status: 'pending', label: 'Testing voice recognition & speech synthesis', detail: 'Waiting…' },
};

describe('NAT-UX4: first impression, setup tour, Ready button, opening canvas (Light & Dark)', () => {
  const ROOT = tmpDir('kriya-ux4-browser-');
  const procs: Array<{ proc: ChildProcess; socket: string }> = [];
  let browser: Browser | null = null;
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

  async function bootServer(name: string) {
    const port = await freePort(2);
    const instDir = path.join(ROOT, name);
    const homeDir = path.join(instDir, 'home');
    const agentDir = path.join(instDir, 'agent');
    const claudeDir = path.join(homeDir, '.claude');
    const localBin = path.join(homeDir, '.local', 'bin');
    const socket = `upa-ux4-${port}`;
    for (const d of [path.join(agentDir, 'state'), localBin, claudeDir]) fs.mkdirSync(d, { recursive: true });
    // Claude already signed in on this computer: setup goes straight to "You're all set".
    fs.writeFileSync(path.join(localBin, 'claude'), '#!/bin/sh\necho "2.1.100 (Claude Code)"\n', { mode: 0o755 });
    fs.writeFileSync(path.join(claudeDir, '.credentials.json'), '{"claudeAiOauth":{"accessToken":"test"}}\n', { mode: 0o600 });
    const fakeAgy = path.join(localBin, 'agy');
    fs.writeFileSync(fakeAgy, '#!/bin/sh\necho "not signed in"\nexit 1\n', { mode: 0o755 });
    fs.writeFileSync(
      path.join(agentDir, 'state', 'state.json'),
      JSON.stringify({
        sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: 'ux4-token', configHash: null, turn: null } },
        modelSwitch: { model: 'claude-sonnet-5-5', effort: 'medium', envModel: 'claude-opus-5-5', envEffort: 'medium', at: new Date().toISOString() },
      }),
    );
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: homeDir,
      KRIYA_MODE: 'one',
      KRIYA_RUNTIME: 'native',
      KRIYA_VOICE_AUTO_SETUP: '0',
      UPA_HOME: agentDir,
      UPA_PORT: String(port),
      UPA_CANVAS_PORT: String(port + 1),
      KRIYA_ONE_PORT: String(port),
      UPA_COOKIE_NAME: 'kriya_one_auth',
      UPA_NO_AGENTS: '1',
      UPA_STUB_MASTER: '1',
      UPA_TOOLS: 'none',
      UPA_TMUX_SOCKET: socket,
      KRIYA_ONE_HEALTH_MS: '0',
      KRIYA_ONE_CLI: '0',
      CLAUDE_CONFIG_DIR: claudeDir,
      UPA_AGY_BIN: fakeAgy,
      UPA_AGY_HOME: path.join(instDir, 'agyhome'),
      CODEX_HOME: path.join(instDir, 'codexhome'),
      PATH: `${localBin}:${process.env.PATH || '/usr/bin:/bin'}`,
    };
    for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'KRIYA_ONE_MODEL_URL', 'KRIYA_ONE_MODEL', 'KRIYA_ONE_CONTAINER', 'KRIYA_ONE_BIND']) delete env[k];
    let out = '';
    const proc = spawn(process.execPath, [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    procs.push({ proc, socket });
    proc.stderr!.on('data', (d) => (out += d.toString()));
    await new Promise<void>((resolve, reject) => {
      proc.stdout!.on('data', (d) => {
        out += d.toString();
        if (out.includes('upa: http')) resolve();
      });
      proc.on('exit', (c) => reject(new Error(`server exited ${c}:\n${out}`)));
    });
    return `http://127.0.0.1:${port}`;
  }

  after(async () => {
    await browser?.close().catch(() => {});
    for (const p of procs) {
      if (p.proc.exitCode === null) await new Promise<void>((r) => (p.proc.once('exit', () => r()), p.proc.kill('SIGTERM')));
      spawnSync('tmux', ['-L', p.socket, 'kill-server']);
    }
    fs.rmSync(ROOT, { recursive: true, force: true });
  });

  /** No "undefined" / "null" in what people read, and nothing wider than the window. */
  async function clean(page: Page, where: string) {
    const r = await page.evaluate(() => {
      const text = document.body.innerText;
      const doc = document.documentElement;
      const wide = [...document.querySelectorAll<HTMLElement>('.kt, .kt-copy, .ns-hero, .card, .desk-empty, .kt-dialog')]
        .filter((el) => el.getClientRects().length && el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.className);
      return { leak: /\b(undefined|null|NaN)\b/.test(text), over: doc.scrollWidth > doc.clientWidth + 1, wide };
    });
    assert.equal(r.leak, false, `${where}: "undefined"/"null"/"NaN" in the page text`);
    assert.equal(r.over, false, `${where}: the page is wider than the window`);
    assert.deepEqual(r.wide, [], `${where}: an element overflows sideways`);
  }
  const shot = async (page: Page, name: string) => {
    if (!SHOTS) return;
    await page.waitForTimeout(380); // the slide's 320 ms fade
    await page.screenshot({ path: path.join(SHOTS, name) });
  };
  const tourIndex = (page: Page, scope = '') => page.getAttribute(`${scope} [data-tour]:not(button)`.trim(), 'data-tour-index');

  for (const scheme of ['light', 'dark'] as const) {
    test(`the whole first run in ${scheme}`, { skip, timeout: 150_000 }, async () => {
      const base = await bootServer(`run-${scheme}`);
      const { chromium } = await import('playwright-core');
      browser ??= await chromium.launch({ executablePath: CHROME });
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, colorScheme: scheme });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

      // ---- 1. the password hero and its live checks
      await page.goto(`${base}/setup`, { waitUntil: 'networkidle' });
      await page.waitForSelector('[data-native-setup="password"] [data-pw-hero] svg.ka');
      assert.equal((await page.textContent('[data-pw-hero] h1'))?.trim(), 'Ready to command your AI team?');
      assert.match((await page.textContent('[data-pw-hero]')) ?? '', /a command layer above Claude Code, Antigravity, and Codex/);
      assert.deepEqual(await page.locator('.ns-pills li').allTextContents(), ['Voice-first', 'Multi-model', 'Multi-tab canvas', '100% private on this computer']);
      for (const sel of ['input[name="password"]', 'input[name="password2"]', 'button[type="submit"]']) assert.equal(await page.locator(sel).count(), 1, sel);
      assert.doesNotMatch(await page.evaluate(() => document.body.innerText), FORBIDDEN_JARGON_RE, 'no jargon on the password screen');
      const ok = (k: string) => page.getAttribute(`[data-pw-check="${k}"]`, 'data-ok');
      assert.equal(await ok('length'), 'false');
      await page.fill('input[name="password"]', 'short');
      assert.equal(await ok('length'), 'false');
      assert.equal(await page.textContent('[data-pw-strength]'), 'Strength: Too short');
      await page.fill('input[name="password"]', 'a-much-longer-pass-42');
      assert.equal(await ok('length'), 'true', '"At least 8 characters" turns green');
      assert.equal(await ok('match'), 'false');
      assert.equal(await page.textContent('[data-pw-strength]'), 'Strength: Excellent');
      await page.fill('input[name="password2"]', 'a-much-longer-pass-4');
      assert.equal(await ok('match'), 'false');
      await page.fill('input[name="password2"]', 'a-much-longer-pass-42');
      assert.equal(await ok('match'), 'true', '"Passwords match" turns green');
      assert.equal(await page.locator('form[data-pw-ready]').count(), 1);
      assert.equal(await page.locator('[data-pw-check].ok .pw-mark', { hasText: '✓' }).count(), 2);
      await clean(page, 'password');
      await page.setViewportSize({ width: 390, height: 844 });
      await clean(page, 'password on a phone');
      await page.setViewportSize({ width: 1366, height: 900 });
      await page.locator('input[name="password2"]').blur();
      await shot(page, `01-password-hero-${scheme}.png`);

      // ---- 2. the tour beside the scanning card: auto-advance, then the controls
      // The first scan after the password is held, so the scanning screen stays up while the tour is checked.
      const scan: { release: (() => void) | null } = { release: null };
      let held = 0;
      await page.route('**/api/one/state', async (route) => {
        if (held++ === 0) await new Promise<void>((go) => (scan.release = go));
        await route.continue().catch(() => {});
      });
      await page.click('button[type="submit"]');
      await page.waitForSelector('[data-native-setup="scanning"] [data-native-scanning] [role="progressbar"]');
      await page.waitForSelector('[data-native-setup="scanning"] section[data-tour]');
      await page.mouse.move(1, 1);
      assert.equal(await page.locator('[data-tour] .kt-slide').count(), 6);
      assert.equal(await tourIndex(page), '0');
      assert.match((await page.textContent('.kt-slide.on .kt-title')) ?? '', /Stop juggling terminal tabs across folders\./);
      await shot(page, `02-setup-scanning-tour-${scheme}.png`);
      await page.waitForFunction(() => document.querySelector('section[data-tour]')?.getAttribute('data-tour-index') === '1', null, { timeout: 9_000 });
      assert.match((await page.textContent('.kt-slide.on .kt-title')) ?? '', /Speak naturally\. Kriya sharpens your intent\./);
      await page.click('[data-tour="next"]');
      assert.equal(await tourIndex(page), '2');
      assert.equal(await page.getAttribute('section[data-tour]', 'data-tour-state'), 'stopped', 'a manual move stops the auto-advance');
      await page.click('[data-tour="prev"]');
      assert.equal(await tourIndex(page), '1');
      await page.click('[data-tour-dot="5"]');
      assert.equal(await tourIndex(page), '5');
      assert.equal(await page.getAttribute('[data-tour-dot="5"]', 'aria-current'), 'true');
      await page.focus('section[data-tour]');
      await page.keyboard.press('ArrowRight');
      assert.equal(await tourIndex(page), '0', '→ wraps round to the first slide');
      await page.keyboard.press('ArrowLeft');
      assert.equal(await tourIndex(page), '5');
      await page.click('[data-tour-dot="0"]');
      await clean(page, 'scanning');
      while (!scan.release) await page.waitForTimeout(50);
      scan.release();
      await page.waitForSelector('[data-native-detected]');
      await page.unroute('**/api/one/state');
      await page.waitForSelector('[data-native-detected]');

      // ---- 3. the voice checklist with the same tour, then the Ready button
      let polls = 0;
      const voice: { ready: (() => void) | null } = { ready: null };
      await page.route('**/api/one/voice/native/status', async (route) => {
        polls++;
        if (polls >= 2) await new Promise<void>((go) => (voice.ready = go));
        const bootstrap =
          polls === 1
            ? { state: 'downloading_models', engineSummary: 'Using local background voice (Apple Silicon)', label: 'Downloading speech recognition model…', pct: 58, downloadedMb: 196.4, totalMb: 338.6, steps: STEPS }
            : {
                state: 'ready',
                engineSummary: 'Using local background voice (Apple Silicon)',
                label: 'Everything is ready!',
                pct: 100,
                steps: { engine: STEPS.engine, models: { ...STEPS.models, status: 'done', detail: 'fluid-speech-mini & supertonic-3 ready' }, test: { ...STEPS.test, status: 'done', detail: 'Verified (“Hello from Kriya”)' } },
              };
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ nativeAvailable: true, bootstrap }) });
      });
      await page.click('[data-act="native-finish"]');
      await page.waitForSelector('[data-native-setup="finishing"] [data-native-finishing]');
      await page.waitForSelector('[data-native-setup="finishing"] section[data-tour]');
      assert.equal(await tourIndex(page), '0', 'the same tour carries on from the scanning screen');
      assert.match(await page.evaluate(() => document.body.innerText), /196\.4 \/ 338\.6 MB/);
      assert.equal(await page.locator('[data-act="native-enter-chat"]:visible').count(), 0, 'no Ready button while setting up');
      await page.mouse.move(1, 1);
      await clean(page, 'voice checklist');
      await shot(page, `03-setup-voice-checklist-tour-${scheme}.png`);
      while (!voice.ready) await page.waitForTimeout(50);
      voice.ready();
      await page.waitForSelector('[data-act="native-enter-chat"]:visible');
      assert.equal(await page.locator('.ns-step-row.done').count(), 3);
      assert.equal((await page.textContent('[data-act="native-enter-chat"]'))?.trim(), 'Ready to experience the future →');
      await page.waitForTimeout(1_800);
      assert.equal(new URL(page.url()).pathname, '/setup', 'no jump to Chat while the person is reading');
      await clean(page, 'ready');
      await shot(page, `04-ready-cta-${scheme}.png`);
      await page.click('[data-act="native-enter-chat"]');
      await page.waitForURL((u) => u.pathname === '/', { timeout: 15_000 });
      await page.unroute('**/api/one/voice/native/status');

      // ---- 4. the opening canvas and the tour dialog
      await page.waitForSelector('[data-empty-desk]');
      assert.match((await page.textContent('[data-empty-desk] .desk-kicker')) ?? '', /\/\/ YOUR AI COMMAND DESK/);
      assert.deepEqual((await page.locator('[data-empty-desk] [data-starter]').allTextContents()).map((s) => s.trim()), [
        'Orchestrate an AI team to build & publish a live micro-app…',
        'Spin up parallel agents to research a topic and build a visual deck on the canvas…',
        'Build an agent-ready tool Kriya can operate on my behalf…',
        'Review my workspace folders and run a multi-step coding plan…',
      ]);
      await clean(page, 'opening canvas');
      await shot(page, `05-opening-canvas-${scheme}.png`);
      await page.click('[data-starter="research-deck"]');
      assert.match(await page.inputValue('#input'), /^Spin up parallel agents to research/);
      await page.fill('#input', '');

      await page.click('[data-act="open-tour"]');
      await page.waitForSelector('dialog[data-tour-dialog][open] section[data-tour]');
      assert.equal(await page.locator('dialog[data-tour-dialog] .kt-slide').count(), 6);
      assert.equal(await page.evaluate(() => document.activeElement?.matches('dialog [data-tour]:not(button)')), true, 'the focus starts on the slides');
      await page.keyboard.press('ArrowRight');
      assert.equal(await tourIndex(page, 'dialog'), '1');
      await page.click('dialog [data-tour="next"]');
      assert.equal(await tourIndex(page, 'dialog'), '2');
      assert.match((await page.textContent('dialog .kt-slide.on .kt-title')) ?? '', /Never locked into one AI company\./);
      await page.click('dialog [data-tour-dot="5"]');
      assert.match((await page.textContent('dialog .kt-slide.on .kt-title')) ?? '', /Think in a multi-tabbed live workspace\./);
      if (SHOTS) {
        for (let i = 1; i < 6; i++) {
          await page.click(`dialog [data-tour-dot="${i}"]`);
          await shot(page, `07-tour-slide-${i + 1}-${scheme}.png`);
        }
      }
      await page.click('dialog [data-tour-dot="0"]');
      await page.mouse.move(1, 1);
      await clean(page, 'tour dialog');
      await shot(page, `06-tour-modal-${scheme}.png`);
      await page.keyboard.press('Escape');
      await page.waitForSelector('dialog[data-tour-dialog]', { state: 'detached' });
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-act')), 'open-tour', 'the focus goes back to the button');
      // The close button and the backdrop close it too.
      await page.click('[data-act="open-tour"]');
      await page.click('dialog [data-act="tour-close"]');
      await page.waitForSelector('dialog[data-tour-dialog]', { state: 'detached' });
      await page.click('[data-act="open-tour"]');
      await page.mouse.click(5, 5);
      await page.waitForSelector('dialog[data-tour-dialog]', { state: 'detached' });

      // On a phone the dialog fills the screen and nothing runs off it.
      await page.setViewportSize({ width: 390, height: 844 });
      await page.evaluate(async () => (await import('/ui/kit/tour.js' as string)).openTour());
      await page.waitForSelector('dialog[data-tour-dialog][open]');
      await clean(page, 'tour dialog on a phone');
      if (SHOTS) await shot(page, `08-tour-modal-phone-${scheme}.png`);
      await page.keyboard.press('Escape');
      await page.waitForSelector('dialog[data-tour-dialog]', { state: 'detached' });

      assert.deepEqual(errors, [], '0 console errors');
      await ctx.close();
    });
  }
});
