// NAT-UX5: /setup Step 2 in a real Chromium against the real server (native runtime, no agents), Light and Dark: the
// "// WHILE YOU WAIT · What Kriya excels at" showcase card and the right-hand card (the scanning card, then "Setting
// things up…" while voice downloads, then with the Ready button) start at the same top edge and are the same height
// (bounding boxes within 1 px) at several desktop widths, the eyebrow sits inside the showcase card, and on a narrow
// screen the two cards stack (showcase first) without overlapping. NAT_UX5_SHOTS=<dir> keeps screenshots.
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const SHOTS = process.env.NAT_UX5_SHOTS ?? '';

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

describe('NAT-UX5: setup Step 2, the showcase card and the setup card share one top and one bottom edge', () => {
  const ROOT = tmpDir('kriya-ux5-browser-');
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
    const socket = `upa-ux5-${port}`;
    for (const d of [path.join(agentDir, 'state'), localBin, claudeDir]) fs.mkdirSync(d, { recursive: true });
    // Claude already signed in on this computer: setup goes straight to "You're all set".
    fs.writeFileSync(path.join(localBin, 'claude'), '#!/bin/sh\necho "2.1.100 (Claude Code)"\n', { mode: 0o755 });
    fs.writeFileSync(path.join(claudeDir, '.credentials.json'), '{"claudeAiOauth":{"accessToken":"test"}}\n', { mode: 0o600 });
    const fakeAgy = path.join(localBin, 'agy');
    fs.writeFileSync(fakeAgy, '#!/bin/sh\necho "not signed in"\nexit 1\n', { mode: 0o755 });
    fs.writeFileSync(
      path.join(agentDir, 'state', 'state.json'),
      JSON.stringify({
        sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: 'ux5-token', configHash: null, turn: null } },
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

  const LEFT = '.ns-show > [data-ns-showcase]';
  const RIGHT = '.ns-show > .card:not([data-ns-showcase])';
  /** Both cards' boxes, after the layout settles (the card's 200 ms entry, a slide's 320 ms fade). */
  async function boxes(page: Page) {
    await page.waitForTimeout(450);
    const l = await page.locator(LEFT).boundingBox();
    const r = await page.locator(RIGHT).boundingBox();
    assert.ok(l && r, 'both cards are on the page');
    return { l: l!, r: r! };
  }
  /** Same top edge and same height on a desktop window, at several widths; stacked on a phone. */
  async function aligned(page: Page, where: string) {
    // The eyebrow is inside the showcase card's top, not above it.
    const lead = await page.locator(`${LEFT} > h2.ns-show-lead`).boundingBox();
    const { l, r } = await boxes(page);
    assert.ok(lead && lead.y >= l.y && lead.y + lead.height <= l.y + l.height, `${where}: the eyebrow sits inside the showcase card`);
    assert.match((await page.locator(`${LEFT} > h2.ns-show-lead`).innerText()).replace(/\s+/g, ' '), /^\/\/ WHILE YOU WAIT What Kriya excels at$/i);
    for (const width of [1366, 1180, 1600, 1024]) {
      await page.setViewportSize({ width, height: 900 });
      const { l, r } = await boxes(page);
      assert.ok(Math.abs(l.y - r.y) <= 1, `${where} @${width}: same top edge (left ${l.y}, right ${r.y})`);
      assert.ok(Math.abs(l.height - r.height) <= 1, `${where} @${width}: same height (left ${l.height}, right ${r.height})`);
      assert.ok(r.x > l.x + l.width, `${where} @${width}: side by side`);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    {
      const { l, r } = await boxes(page);
      assert.ok(r.y >= l.y + l.height, `${where} on a phone: stacked, showcase first (left ends ${l.y + l.height}, right starts ${r.y})`);
      assert.ok(Math.abs(l.width - r.width) <= 1, `${where} on a phone: full width each`);
      const over = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
      assert.equal(over, false, `${where} on a phone: nothing wider than the window`);
    }
    await page.setViewportSize({ width: 1366, height: 900 });
    return { l, r };
  }
  const shot = async (page: Page, name: string) => {
    if (!SHOTS) return;
    await page.mouse.move(1, 1);
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SHOTS, name), fullPage: true });
  };

  for (const scheme of ['light', 'dark'] as const) {
    test(`Step 2 cards aligned and equal in ${scheme}: scanning, voice setup, Ready`, { skip, timeout: 150_000 }, async () => {
      const base = await bootServer(`run-${scheme}`);
      const { chromium } = await import('playwright-core');
      browser ??= await chromium.launch({ executablePath: CHROME });
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, colorScheme: scheme });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

      await page.goto(`${base}/setup`, { waitUntil: 'networkidle' });
      await page.fill('input[name="password"]', 'a-much-longer-pass-42');
      await page.fill('input[name="password2"]', 'a-much-longer-pass-42');
      // The first scan is held: the scanning screen stays up while it is measured.
      const scan: { release: (() => void) | null } = { release: null };
      let held = 0;
      await page.route('**/api/one/state', async (route) => {
        if (held++ === 0) await new Promise<void>((go) => (scan.release = go));
        await route.continue().catch(() => {});
      });
      await page.click('button[type="submit"]');
      await page.waitForSelector('[data-native-setup="scanning"] [data-native-scanning] [role="progressbar"]');
      await page.waitForSelector('[data-native-setup="scanning"] [data-ns-showcase] section[data-tour]');
      await aligned(page, 'scanning');
      await shot(page, `nat-ux5-step2-scanning-${scheme}.png`);
      while (!scan.release) await page.waitForTimeout(50);
      scan.release();
      await page.waitForSelector('[data-native-detected]');
      await page.unroute('**/api/one/state');

      let polls = 0;
      const voice: { ready: (() => void) | null } = { ready: null };
      await page.route('**/api/one/voice/native/status', async (route) => {
        polls++;
        if (polls >= 2) await new Promise<void>((go) => (voice.ready = go));
        const bootstrap =
          polls === 1
            ? { state: 'downloading_models', engineSummary: 'Using local background voice (Apple Silicon)', label: 'Downloading speech synthesis model…', pct: 73, downloadedMb: 107.7, totalMb: 399.0, steps: STEPS }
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
      await page.waitForSelector('[data-native-setup="finishing"] [data-ns-showcase] section[data-tour]');
      await page.waitForFunction(() => /107\.7 \/ 399\.0 MB/.test(document.body.innerText));
      await aligned(page, 'voice setup');
      await shot(page, `nat-ux5-step2-voice-setup-${scheme}.png`);
      while (!voice.ready) await page.waitForTimeout(50);
      voice.ready();
      await page.waitForSelector('[data-act="native-enter-chat"]:visible');
      const { r } = await aligned(page, 'Ready');
      const cta = await page.locator('[data-act="native-enter-chat"]').boundingBox();
      assert.ok(cta && cta.y + cta.height <= r.y + r.height, 'the Ready button is inside the right card');
      await shot(page, `nat-ux5-step2-ready-${scheme}.png`);
      assert.deepEqual(errors, [], 'no console errors');
      await ctx.close();
    });
  }
});
