import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';

// NAT-VOX3 in a real Chromium against the real server in Kriya Native mode, on a processor without AVX
// (KRIYA_VOICE_CPU_AVX=0: what cpufeatures.ts finds on oldwindows' Celeron J1900): the setup's voice step says voice
// runs in this window and why, with no engine download; Settings → Voice → How voice runs here draws "no AVX →
// in-browser voice" and says it in words. VOX3_SHOTS=<dir> keeps the light and dark screenshots.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-vox3-browser-');
const SHOTS = process.env.VOX3_SHOTS || path.join(ROOT, 'shots');
const PASSWORD = 'vox3 browser password';
let server: ChildProcess | null = null;
let browser: Browser | null = null;
let socket = '';

after(async () => {
  await browser?.close().catch(() => {});
  if (server && server.exitCode === null) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  if (socket) spawnSync('tmux', ['-L', socket, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

async function boot(): Promise<string> {
  const port = await freePort(2);
  socket = `upa-test-vox3-${port}`;
  const home = path.join(ROOT, 'home');
  const agent = path.join(ROOT, 'agent');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.mkdirSync(agent, { recursive: true });
  // A signed-in Claude Code (as NAT-R2's setup test): the setup goes on to its voice step.
  const localBin = path.join(ROOT, 'bin');
  fs.mkdirSync(localBin, { recursive: true });
  fs.writeFileSync(path.join(localBin, 'claude'), '#!/bin/sh\necho "2.1.100 (Claude Code)"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), '{"claudeAiOauth":{"accessToken":"test"}}\n', { mode: 0o600 });
  const fakeAgy = path.join(ROOT, 'fake-agy.sh');
  fs.writeFileSync(fakeAgy, '#!/bin/sh\necho "not signed in"\nexit 1\n', { mode: 0o755 });
  const env: NodeJS.ProcessEnv = {
    ...process.env, HOME: home, KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', KRIYA_VOICE_AUTO_SETUP: '0', KRIYA_VOICE_CPU_AVX: '0', UPA_HOME: agent,
    UPA_PORT: String(port), UPA_CANVAS_PORT: String(port + 1), KRIYA_ONE_PORT: String(port), UPA_COOKIE_NAME: 'kriya_one_auth', UPA_NO_AGENTS: '1', UPA_STUB_MASTER: '1',
    UPA_TOOLS: 'none', UPA_TMUX_SOCKET: socket, KRIYA_ONE_HEALTH_MS: '0', KRIYA_ONE_CLI: '0', CLAUDE_CONFIG_DIR: path.join(home, '.claude'), UPA_AGY_BIN: fakeAgy,
    UPA_AGY_HOME: path.join(ROOT, 'agyhome'), CODEX_HOME: path.join(ROOT, 'codexhome'), PATH: `${localBin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
  };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'KRIYA_ONE_MODEL_URL', 'KRIYA_ONE_MODEL', 'KRIYA_ONE_CONTAINER', 'KRIYA_ONE_BIND', 'UPA_BRAND', 'INVOCATION_ID', 'XPC_SERVICE_NAME']) delete env[k];
  let out = '';
  server = spawn(process.execPath, [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), out.includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  return `http://127.0.0.1:${port}`;
}

const shot = async (p: Page, name: string) => {
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await p.emulateMedia({ colorScheme: scheme });
    await p.waitForTimeout(250);
    await p.screenshot({ path: path.join(SHOTS, `${name}-${scheme}.png`) });
  }
  await p.emulateMedia({ colorScheme: 'light' });
};

test('no AVX: the setup’s voice step and Settings → How voice runs here say “no AVX → in-browser voice”', { skip, timeout: 180_000 }, async () => {
  const base = await boot();
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: 'light' });
  const p = await ctx.newPage();
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));

  // The real status the setup polls: the native engine is not used here, and nothing was downloaded.
  await p.goto(`${base}/setup`, { waitUntil: 'networkidle' });
  await p.waitForSelector('[data-native-setup="password"]');
  await p.fill('input[name="password"]', PASSWORD);
  await p.fill('input[name="password2"]', PASSWORD);
  await p.click('button[type="submit"]');
  await p.waitForSelector('[data-native-detected]', { timeout: 60_000 });
  await p.click('[data-act="native-finish"]');
  await p.waitForSelector('[data-native-finishing]');
  await p.waitForSelector('[data-key="engine"][data-step-state="done"]');
  await p.waitForFunction(() => document.querySelectorAll('.ns-step-row.done').length === 3);
  const setupText = await p.evaluate(() => document.body.innerText);
  assert.match(setupText, /has no AVX, which the native voice engine needs: voice runs in this window instead/);
  assert.match(setupText, /Not used: it needs a processor with AVX/);
  assert.doesNotMatch(setupText, /Downloading voice engine/);
  assert.match((await p.textContent('[data-finish-ready]')) ?? '', /Voice is ready in this window/);
  await shot(p, 'vox3-setup-voice-step');
  await p.click('[data-act="native-enter-chat"]');
  await p.waitForURL((u) => u.pathname === '/', { timeout: 15_000 });

  // Settings (Advanced) → Voice → How voice runs here.
  await p.evaluate(async () => {
    const token = document.querySelector('meta[name="upa-panel"]')?.getAttribute('content') ?? '';
    await fetch('/api/one/prefs', { method: 'POST', headers: { 'content-type': 'application/json', 'x-upa-panel': token }, body: JSON.stringify({ settingsMode: 'advanced' }) });
    await fetch('/api/one/voice', { method: 'POST', headers: { 'content-type': 'application/json', 'x-upa-panel': token }, body: JSON.stringify({ mode: 'native', native: { backend: 'auto' } }) });
  });
  await p.goto(`${base}/setup#settings/voice/how`);
  await p.waitForSelector('[data-voice-map] svg [data-node="engine"]').catch(async (e) => {
    await p.screenshot({ path: path.join(SHOTS, 'debug-settings.png') });
    throw new Error(`${e.message}\n${(await p.evaluate(() => document.body.innerText)).slice(0, 1500)}`);
  });
  await p.waitForFunction(() => /no AVX/.test(document.querySelector('[data-voice-map] svg')?.textContent ?? ''));
  const svgText = (await p.textContent('[data-voice-map] svg')) ?? '';
  assert.match(svgText, /This computer.*no AVX.*In-browser voice.*no AVX → in-browser voice/s);
  await p.waitForSelector('[data-voice-block]:not([hidden])');
  assert.match((await p.textContent('[data-voice-block]')) ?? '', /has no AVX.*voice runs in this window instead/);
  const st = await p.evaluate(async () => (await fetch('/api/one/voice/native/status')).json());
  assert.equal(st.block.why, 'no-avx');
  assert.equal(st.cpu.avx, false);
  await p.waitForFunction(() => (document.querySelector('button[name="native-engine-install"]') as HTMLButtonElement | null)?.disabled === true);
  await shot(p, 'vox3-settings-how-voice-runs');
  assert.deepEqual(errors, []);
});
