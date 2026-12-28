import assert from 'node:assert/strict';
import { useClassic } from './welcome.ts';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Browser } from 'playwright-core';
import { buildPickFolderCommands, detectSignedInProviders, pickNativeFolder } from '../server/one.ts';
import {
  VoiceHost,
  detectVoiceCapabilities,
  voiceEngineSummary,
  type NativeVoiceAutoSetupStatus,
  type VoiceBackend,
  type VoiceHealth,
} from '../server/voicehost.ts';
import { freePort, tmpDir } from './harness.ts';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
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
const skipBrowser = !CHROME ? 'no Chromium found' : false;

function makeStubBackend(
  id: 'onnx' | 'audiocpp',
  opts: { installed?: boolean; healthOk?: boolean; startThrows?: Error } = {},
): VoiceBackend & { installedFlag: boolean; startCount: number; healthCount: number; stopCount: number } {
  const b = {
    id,
    label: id === 'audiocpp' ? 'audio.cpp' : 'ONNX Runtime',
    version: id === 'audiocpp' ? 'v0.9.8' : 'v1.31.1',
    installedFlag: opts.installed ?? false,
    running: false,
    startCount: 0,
    healthCount: 0,
    stopCount: 0,
    isInstalled() {
      return b.installedFlag;
    },
    isRunning() {
      return b.running;
    },
    pid() {
      return b.running ? 4242 : null;
    },
    url() {
      return 'http://127.0.0.1:19999';
    },
    async start() {
      b.startCount++;
      if (opts.startThrows) throw opts.startThrows;
      b.running = true;
    },
    async health(): Promise<VoiceHealth> {
      b.healthCount++;
      return {
        ok: opts.healthOk ?? true,
        running: b.running,
        backend: id,
        version: b.version,
        pid: 4242,
        rssMb: 48,
        ep: 'cpu',
        ramProfile: 'std',
        loaded: [],
        idleExitInS: 600,
      };
    },
    async models() {
      return [];
    },
    async voices() {
      return { voices: [], default: null };
    },
    async transcribe() {
      return { text: 'ok', ms: 10 };
    },
    async tts() {
      return { audio: Buffer.from('RIFF'), type: 'audio/wav', ms: 10 };
    },
    async warmup() {
      return { ok: true, loaded: [], rssMb: 48 };
    },
    async unload() {
      return { ok: true, unloaded: [], rssMb: 12 };
    },
    async stop() {
      b.stopCount++;
      b.running = false;
    },
    stopSync() {
      b.running = false;
    },
  };
  return b;
}

// ---------------------------------------------------------------- 1. autoSetupNativeVoice() state machine & idempotency

describe('UX-SETUP1: autoSetupNativeVoice() silent background bootstrap & idempotency', () => {
  const tmp = tmpDir('kriya-ux-autosetup-');
  after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  test('does nothing in container mode and returns idle without installing', async () => {
    const host = new VoiceHost({ softIdleMs: 60_000, hardIdleMs: 120_000 });
    const onnx = makeStubBackend('onnx', { installed: false });
    host.registerBackend(onnx);
    let installs = 0;
    const st = await host.autoSetup({
      runtime: 'container',
      stateFile: path.join(tmp, 'container-auto.json'),
      installBackend: async () => {
        installs++;
      },
    });
    assert.equal(st.state, 'idle');
    assert.equal(installs, 0);
    assert.equal(onnx.startCount, 0);
  });

  test('detects Metal/Vulkan capabilities, installs audio.cpp + ONNX fallback, enables native voice, checks /health, and is idempotent', async () => {
    const macCaps = detectVoiceCapabilities({
      platform: 'darwin',
      arch: 'arm64',
      totalMemBytes: 16 * 1024 ** 3,
      probeGpu: () => ({ available: true, kind: 'metal', name: 'Apple Silicon Metal' }),
    });
    assert.equal(macCaps.recommendedBackend, 'audiocpp');

    const host = new VoiceHost({
      detectCaps: () => macCaps,
      softIdleMs: 60_000,
      hardIdleMs: 120_000,
    });
    const onnx = makeStubBackend('onnx', { installed: false });
    const acpp = makeStubBackend('audiocpp', { installed: false });
    host.registerBackend(onnx);
    host.registerBackend(acpp);

    const installedOrder: string[] = [];
    let enabledCalls = 0;
    const stateFile = path.join(tmp, 'mac-autosetup.json');

    // Coalesced concurrent calls run only once
    const [r1, r2] = await Promise.all([
      host.autoSetup({
        runtime: 'native',
        stateFile,
        stopAfterCheck: true,
        installBackend: async (id) => {
          installedOrder.push(id);
          await new Promise((r) => setTimeout(r, 20));
          if (id === 'audiocpp') acpp.installedFlag = true;
          if (id === 'onnx') onnx.installedFlag = true;
        },
        onEnableNative: () => {
          enabledCalls++;
        },
      }),
      host.autoSetup({
        runtime: 'native',
        stateFile,
        stopAfterCheck: true,
        installBackend: async () => {
          installedOrder.push('duplicate');
        },
      }),
    ]);

    assert.equal(r1.state, 'ready');
    assert.equal(r2.state, 'ready');
    assert.equal(r1.backend, 'audiocpp');
    assert.deepEqual(installedOrder, ['audiocpp', 'onnx'], 'Metal host installs audio.cpp + ONNX fallback');
    assert.equal(enabledCalls, 1, 'enables native voice once');
    assert.equal(acpp.healthCount, 1, 'runs /health readiness check once');
    assert.equal(host.autoSetupStatus(stateFile).state, 'ready');
    assert.ok(fs.existsSync(stateFile), 'persisted guard file created');

    // Subsequent boot / fresh VoiceHost reads persisted guard and does NOT re-install or re-check
    const host2 = new VoiceHost({ detectCaps: () => macCaps, softIdleMs: 60_000, hardIdleMs: 120_000 });
    const acpp2 = makeStubBackend('audiocpp', { installed: true });
    host2.registerBackend(acpp2);
    let secondInstalls = 0;
    const r3 = await host2.autoSetup({
      runtime: 'native',
      stateFile,
      installBackend: async () => {
        secondInstalls++;
      },
    });
    assert.equal(r3.state, 'ready');
    assert.equal(secondInstalls, 0, 'idempotent: skips install on subsequent boot');
    assert.equal(acpp2.healthCount, 0, 'idempotent: skips redundant /health check on subsequent boot');
  });

  test('error is caught cleanly (non-blocking), persisted so retries are not spammed, and audiocpp failure falls back to ONNX', async () => {
    const linCaps = detectVoiceCapabilities({
      platform: 'linux',
      arch: 'arm64',
      totalMemBytes: 16 * 1024 ** 3,
      probeGpu: () => ({ available: false, kind: 'none', name: 'CPU only' }),
    });
    const hostErr = new VoiceHost({ detectCaps: () => linCaps, softIdleMs: 60_000, hardIdleMs: 120_000 });
    hostErr.registerBackend(makeStubBackend('onnx', { installed: false }));

    const errFile = path.join(tmp, 'err-autosetup.json');
    let attempts = 0;
    const failed: NativeVoiceAutoSetupStatus = await hostErr.autoSetup({
      runtime: 'native',
      stateFile: errFile,
      installBackend: async () => {
        attempts++;
        throw new Error('offline: network unreachable');
      },
    });
    assert.equal(failed.state, 'error');
    assert.match(failed.note ?? '', /offline/i);
    assert.equal(attempts, 1);

    // Calling again without force does NOT spam retries
    const cached = await hostErr.autoSetup({
      runtime: 'native',
      stateFile: errFile,
      installBackend: async () => {
        attempts++;
      },
    });
    assert.equal(cached.state, 'error');
    assert.equal(attempts, 1, 'persisted error guard prevents retry spam');

    // Metal host where audio.cpp health fails transparently falls back to ONNX and still reaches ready
    const macCaps = detectVoiceCapabilities({
      platform: 'darwin',
      arch: 'arm64',
      totalMemBytes: 16 * 1024 ** 3,
      probeGpu: () => ({ available: true, kind: 'metal', name: 'Apple Silicon Metal' }),
    });
    const hostFb = new VoiceHost({ detectCaps: () => macCaps, softIdleMs: 60_000, hardIdleMs: 120_000 });
    const badAcpp = makeStubBackend('audiocpp', { installed: true, startThrows: new Error('metal shader error') });
    const goodOnnx = makeStubBackend('onnx', { installed: true, healthOk: true });
    hostFb.registerBackend(badAcpp);
    hostFb.registerBackend(goodOnnx);
    const fbRes = await hostFb.autoSetup({
      runtime: 'native',
      stateFile: path.join(tmp, 'fb-autosetup.json'),
      stopAfterCheck: true,
    });
    assert.equal(fbRes.state, 'ready');
    assert.equal(fbRes.backend, 'onnx');
    assert.equal(goodOnnx.healthCount, 1);
  });
});

// ---------------------------------------------------------------- 2. detectSignedInProviders() priority & install check

describe('UX-SETUP1: detectSignedInProviders()', () => {
  test('orders Claude > Antigravity > Codex and requires both installed and signedIn', () => {
    const res = detectSignedInProviders([
      { id: 'codex', label: 'Codex', signedIn: true, installed: true },
      { id: 'agy', label: 'Antigravity', signedIn: true, installed: true },
      { id: 'claude', label: 'Claude Code', signedIn: true, installed: false },
      { id: 'local', label: 'Local model', signedIn: true, installed: true },
    ]);
    assert.deepEqual(res, [
      { id: 'agy', label: 'Antigravity' },
      { id: 'codex', label: 'ChatGPT (Codex)' },
    ]);

    const withClaude = detectSignedInProviders([
      { id: 'claude', label: 'Claude Code', signedIn: true, installed: true },
      { id: 'agy', label: 'Antigravity', signedIn: false, installed: true },
    ]);
    assert.deepEqual(withClaude, [{ id: 'claude', label: 'Claude' }]);
  });
});

// ---------------------------------------------------------------- 3. Live Kriya Native /setup browser verification

describe('UX-SETUP1: live Kriya Native first-run setup (Light & Dark, zero jargon, auto-detected provider)', () => {
  const ROOT = tmpDir('kriya-ux-setup-live-');
  const procs: Array<{ proc: ChildProcess | null; socket: string }> = [];
  let browser: Browser | null = null;

  async function bootNativeServer(opts: {
    name: string;
    fakeClaudeSignedIn?: boolean;
    fakeClaudeLoginFlow?: boolean;
    fakeAgySignedIn?: boolean;
    savedEngine?: { id: 'claude' | 'codex' | 'agy' | 'local'; model: string; effort: string };
    seedLogs?: { out?: string; err?: string };
  }) {
    const port = await freePort(2);
    const instDir = path.join(ROOT, opts.name);
    const homeDir = path.join(instDir, 'home');
    const agentDir = path.join(instDir, 'agent');
    const logsDir = path.join(instDir, 'logs');
    const claudeDir = path.join(homeDir, '.claude');
    const localBin = path.join(homeDir, '.local', 'bin');
    const socket = `upa-ux-setup-${port}`;
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(localBin, { recursive: true });
    fs.mkdirSync(claudeDir, { recursive: true });

    if (opts.seedLogs) {
      fs.mkdirSync(logsDir, { recursive: true });
      if (opts.seedLogs.out !== undefined) fs.writeFileSync(path.join(logsDir, 'server.log'), opts.seedLogs.out);
      if (opts.seedLogs.err !== undefined) fs.writeFileSync(path.join(logsDir, 'server.err.log'), opts.seedLogs.err);
    }

    if (opts.savedEngine) {
      const oneDir = path.join(agentDir, '.one');
      fs.mkdirSync(oneDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(
        path.join(oneDir, 'one.json'),
        JSON.stringify({ setupDone: true, engine: opts.savedEngine }),
        { mode: 0o600 },
      );
    }

    if (opts.fakeClaudeSignedIn) {
      fs.writeFileSync(path.join(localBin, 'claude'), '#!/bin/sh\necho "2.1.100 (Claude Code)"\n', { mode: 0o755 });
      fs.writeFileSync(path.join(claudeDir, '.credentials.json'), '{"claudeAiOauth":{"accessToken":"test"}}\n', { mode: 0o600 });
    } else if (opts.fakeClaudeLoginFlow) {
      fs.writeFileSync(
        path.join(localBin, 'claude'),
        `#!/bin/sh
if [ "$1" = "--version" ]; then echo "2.1.100 (Claude Code)"; exit 0; fi
echo "Opening browser to sign in..."
echo "https://claude.ai/oauth/authorize?code=true&client_id=native-ui-test"
read -r code
if [ "$code" = "UI_VALID_CODE_1234" ]; then
  printf '{"claudeAiOauth":{"accessToken":"ok"}}' > "${path.join(claudeDir, '.credentials.json')}"
  exit 0
fi
exit 1
`,
        { mode: 0o755 },
      );
    }

    const fakeAgy = path.join(localBin, 'agy');
    fs.writeFileSync(
      fakeAgy,
      opts.fakeAgySignedIn
        ? '#!/bin/sh\nif [ "$1" = "models" ]; then echo "Gemini 4 Carbon (Medium)"; exit 0; fi\necho "1.5.16"\n'
        : '#!/bin/sh\necho "not signed in"\nexit 1\n',
      { mode: 0o755 },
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
      UPA_TOOLS: 'none',
      UPA_TMUX_SOCKET: socket,
      KRIYA_ONE_HEALTH_MS: '0',
      KRIYA_ONE_CLI: '0',
      CLAUDE_CONFIG_DIR: claudeDir,
      UPA_AGY_BIN: fakeAgy,
      UPA_AGY_HOME: path.join(instDir, 'agyhome'),
      CODEX_HOME: path.join(instDir, 'codexhome'),
      // NAT-AGY6 (C7): the agy probe never runs outside the native guard, and a guard that can't start here (e.g.
      // bwrap blocked by AppArmor) leaves the sign-in unknown. This suite is about setup, not the guard: say so.
      ...(opts.fakeAgySignedIn ? { KRIYA_NATIVE_GUARD: 'unguarded' } : {}),
      PATH:
        opts.fakeClaudeSignedIn || opts.fakeClaudeLoginFlow || opts.fakeAgySignedIn
          ? `${localBin}:${process.env.PATH || '/usr/bin:/bin'}`
          : `${path.dirname(process.execPath)}:/usr/bin:/bin`,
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

    let out = '';
    const proc = spawn(process.execPath, [path.join(REPO, 'server', 'main.ts')], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const rec = { proc, socket };
    procs.push(rec);
    proc.stderr!.on('data', (d) => (out += d.toString()));
    await new Promise<void>((resolve, reject) => {
      proc.stdout!.on('data', (d) => {
        out += d.toString();
        if (out.includes('upa: http')) resolve();
      });
      proc.on('exit', (c) => reject(new Error(`native server exited ${c}:\n${out}`)));
    });
    return { port, base: `http://127.0.0.1:${port}`, rec };
  }

  after(async () => {
    await browser?.close().catch(() => {});
    for (const p of procs) {
      if (p.proc && p.proc.exitCode === null) {
        await new Promise<void>((r) => {
          p.proc!.once('exit', () => r());
          p.proc!.kill('SIGTERM');
        });
      }
      spawnSync('tmux', ['-L', p.socket, 'kill-server']);
    }
    fs.rmSync(ROOT, { recursive: true, force: true });
  });

  test('fresh native setup: OS Light/Dark auto-follow, zero Theme/Audio steps, zero jargon, Claude/Antigravity primary cards + collapsible More AI providers', { skip: skipBrowser, timeout: 90_000 }, async () => {
    const srv = await bootNativeServer({ name: 'fresh', fakeClaudeSignedIn: false });
    const statusRes = await fetch(`${srv.base}/api/one/status`);
    const statusJson = (await statusRes.json()) as any;
    assert.equal(statusJson.runtime, 'native');

    const { chromium } = await import('playwright-core');
    browser ??= await chromium.launch({ executablePath: CHROME });
    const ctx = await browser.newContext({ viewport: { width: 1180, height: 860 }, colorScheme: 'light' });
    const page = await ctx.newPage();
    const consoleErrors: string[] = [];
    const failedReqs: string[] = [];
    page.on('pageerror', (e) => consoleErrors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(m.text());
    });
    page.on('requestfailed', (r) => /\/api\/events/.test(r.url()) && r.failure()?.errorText === 'net::ERR_ABORTED' /* a page that is left ends its stream */ || failedReqs.push(`${r.method()} ${r.url()}: ${r.failure()?.errorText}`));

    await page.goto(`${srv.base}/setup`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-native-setup="password"]');

    // 1. OS theme auto-follow: starts system/light, switches live to dark without reload
    const lightBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert.equal(lightBg, 'rgb(246, 248, 252)', 'light OS theme follows prefers-color-scheme: light');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(8, 9, 12)');
    await page.emulateMedia({ colorScheme: 'light' });

    // 2. Password screen: zero jargon, no Theme picker, no Voice setup, no setup code on localhost
    const pwText = await page.evaluate(() => document.body.innerText);
    assert.doesNotMatch(pwText, FORBIDDEN_JARGON_RE, `Password screen leaked jargon: ${pwText}`);
    assert.equal(await page.locator('[data-setting="theme"]').count(), 0, 'no Theme step in native setup');
    assert.equal(await page.locator('input[name="voice-mode"]').count(), 0, 'no Voice step in native setup');
    assert.equal(await page.locator('input[name="code"]').count(), 0, 'no setup code on localhost');

    // Submit password -> goes straight to Connect your AI provider (skips Theme & Name & Voice)
    await page.fill('input[name="password"]', 'my-simple-pass-123');
    await page.fill('input[name="password2"]', 'my-simple-pass-123');
    await page.click('button[type="submit"]');
    await page.waitForSelector('[data-native-providers]');

    // 3. Connect your AI provider screen: primary Claude + Antigravity cards, collapsible More AI providers
    assert.equal(await page.locator('[data-setting="theme"]').count(), 0, 'no Theme picker after password');
    assert.equal(await page.locator('input[name="voice-mode"]').count(), 0, 'no Audio/Voice step');
    assert.equal(await page.locator('[data-act="native-signin-claude"]').count(), 1, 'Claude primary sign-in button');
    assert.equal(await page.locator('[data-act="native-signin-agy"]').count(), 1, 'Antigravity primary sign-in button');
    assert.equal(await page.locator('[data-more-providers]').getAttribute('open'), null, 'More AI providers starts collapsed');

    // Expand More AI providers and verify ZERO forbidden jargon across the entire page!
    await page.click('[data-more-providers] > summary');
    await page.waitForSelector('[data-provider="codex"]');
    await page.waitForSelector('[data-provider="local"]');
    const providerText = await page.evaluate(() => document.body.innerText);
    assert.doesNotMatch(providerText, FORBIDDEN_JARGON_RE, `Provider screen leaked jargon: ${providerText}`);

    // Verify /api/one/voice/native/status exposes autoSetup cleanly
    const nativeStatus = await page.evaluate(async () => (await fetch('/api/one/voice/native/status')).json());
    assert.equal(nativeStatus.nativeAvailable, true);
    assert.ok(nativeStatus.autoSetup && typeof nativeStatus.autoSetup.state === 'string');

    // 4. Single primary "Start using Kriya" button finishes setup and lands directly on chat (/)
    await page.click('[data-act="native-finish"]');
    await useClassic(page);
    await page.waitForSelector('#input');

    // 5. Settings -> Appearance and Settings -> Voice remain accessible after setup
    await page.goto(`${srv.base}/setup#settings/appearance/theme`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-setting="theme"] [data-theme-option="system"]');
    await page.goto(`${srv.base}/setup#settings/voice/voice`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-native-voice]');

    assert.deepEqual(consoleErrors, [], '0 console/page errors');
    assert.deepEqual(failedReqs, [], '0 failed network requests');
    await ctx.close();
  });

  test('already-signed-in Claude is auto-detected, auto-enabled, shows green pill, and skips sign-in straight to Start using Kriya', { skip: skipBrowser, timeout: 90_000 }, async () => {
    const srv = await bootNativeServer({ name: 'autodetect', fakeClaudeSignedIn: true });
    const { chromium } = await import('playwright-core');
    browser ??= await chromium.launch({ executablePath: CHROME });
    const ctx = await browser.newContext({ viewport: { width: 1180, height: 860 }, colorScheme: 'dark' });
    const page = await ctx.newPage();
    const consoleErrors: string[] = [];
    page.on('pageerror', (e) => consoleErrors.push(e.message));

    await page.goto(`${srv.base}/setup`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-native-setup="password"]');
    // Dark OS theme auto-followed on first paint
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(8, 9, 12)');

    await page.fill('input[name="password"]', 'my-simple-pass-123');
    await page.fill('input[name="password2"]', 'my-simple-pass-123');
    await page.click('button[type="submit"]');
    await page.waitForSelector('[data-native-detected]');

    const pillText = await page.textContent('[data-detected-provider="claude"]');
    assert.match(pillText ?? '', /Claude is already signed in on this computer/i);

    // Server automatically enabled Claude with zero extra clicks
    const st = await page.evaluate(async () => (await fetch('/api/one/state')).json());
    assert.equal(st.engine.chosen?.id, 'claude');
    assert.deepEqual(st.detectedProviders, [{ id: 'claude', label: 'Claude' }]);

    const pageText = await page.evaluate(() => document.body.innerText);
    assert.doesNotMatch(pageText, FORBIDDEN_JARGON_RE, `Detected screen leaked jargon: ${pageText}`);

    // Click single primary finish button -> straight to chat
    await page.click('[data-act="native-finish"]');
    await useClassic(page);
    await page.waitForSelector('#input');
    assert.deepEqual(consoleErrors, [], '0 page errors');
    await ctx.close();
  });

  test('native mode sign-in link calls POST /api/one/open-external (no isolated popup tab) and server enforces strict https: allowlist', { skip: skipBrowser, timeout: 90_000 }, async () => {
    const srv = await bootNativeServer({ name: 'open-external', fakeClaudeLoginFlow: true });
    const { chromium } = await import('playwright-core');
    browser ??= await chromium.launch({ executablePath: CHROME });
    const ctx = await browser.newContext({ viewport: { width: 1180, height: 860 }, colorScheme: 'light' });
    const page = await ctx.newPage();
    const consoleErrors: string[] = [];
    page.on('pageerror', (e) => consoleErrors.push(e.message));

    let panelToken = '';
    page.on('response', async (r) => {
      if (new URL(r.url()).pathname === '/setup' && r.status() === 200) {
        const html = await r.text().catch(() => '');
        const m = html.match(/<meta name="upa-panel" content="([^"]+)"/);
        if (m?.[1]) panelToken = m[1];
      }
    });

    await page.goto(`${srv.base}/setup`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-native-setup="password"]');
    await page.fill('input[name="password"]', 'my-simple-pass-123');
    await page.fill('input[name="password2"]', 'my-simple-pass-123');
    await page.click('button[type="submit"]');
    await page.waitForSelector('[data-native-providers]');
    assert.ok(panelToken, 'captured panel token from /setup navigation');

    // 1) Verify real native server rejects bad/untrusted URLs on POST /api/one/open-external (400)
    const panelRes = await page.evaluate(async (token) => {
      const call = async (url: string) => {
        const r = await fetch('/api/one/open-external', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-upa-panel': token },
          body: JSON.stringify({ url }),
        });
        return r.status;
      };
      return {
        http: await call('http://claude.ai/oauth/authorize'),
        file: await call('file:///etc/passwd'),
        js: await call('javascript:alert(1)'),
        evil: await call('https://evil.example.com/oauth'),
      };
    }, panelToken);
    assert.deepEqual(panelRes, { http: 400, file: 400, js: 400, evil: 400 });

    // 2) Intercept POST /api/one/open-external, start Claude sign-in, click "Open Claude sign-in" -> calls endpoint, ZERO popup tab!
    const openedUrls: string[] = [];
    await page.route('**/api/one/open-external', async (route) => {
      const body = route.request().postDataJSON() as { url?: string };
      if (body?.url) openedUrls.push(body.url);
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, url: body?.url }) });
    });

    let popups = 0;
    ctx.on('page', () => popups++);

    await page.click('[data-act="native-signin-claude"]');
    const openLink = page.locator('[data-provider="claude"] a[href^="https://claude.ai/oauth/authorize"]');
    await openLink.waitFor({ timeout: 15_000 });
    await openLink.click();
    await page.waitForTimeout(300);

    assert.deepEqual(openedUrls, ['https://claude.ai/oauth/authorize?code=true&client_id=native-ui-test']);
    assert.equal(popups, 0, 'native click must NOT open a blank popup tab in the isolated --app profile');

    // 3) Paste valid code and complete sign-in cleanly -> auto-transitions to detected ready state
    await page.fill('input[name="claude-code"]', 'UI_VALID_CODE_1234');
    await page.click('[data-provider="claude"] button[type="submit"]');
    await page.waitForSelector('[data-native-detected]', { timeout: 15_000 });

    assert.deepEqual(consoleErrors, [], '0 page errors');
    await ctx.close();
  });

  test('Bug 3 + Additions 4 & 5: native setup with Antigravity boots directly onto agy, saved .one/one.json engine boots on agy, and Settings → System shows Restart Kriya + scrubbed Backend console', { skip: skipBrowser, timeout: 90_000 }, async () => {
    // Part A: Fresh native setup detects Antigravity, finishes directly onto agy (runningEngine === 'agy', NO Claude Code!)
    const srv = await bootNativeServer({
      name: 'agy-setup',
      fakeAgySignedIn: true,
      seedLogs: {
        out: 'kriya-one: native server booted\nkriya-one: first-run setup code: ZZZZ-9999\n',
        err: 'warn: Authorization: Bearer secret_native_token_123456\n',
      },
    });
    const { chromium } = await import('playwright-core');
    browser ??= await chromium.launch({ executablePath: CHROME });
    const ctx = await browser.newContext({ viewport: { width: 1180, height: 860 }, colorScheme: 'light' });
    const page = await ctx.newPage();
    const consoleErrors: string[] = [];
    page.on('pageerror', (e) => consoleErrors.push(e.message));

    let panelToken = '';
    page.on('response', async (r) => {
      if (new URL(r.url()).pathname === '/setup' && r.status() === 200) {
        const html = await r.text().catch(() => '');
        const m = html.match(/<meta name="upa-panel" content="([^"]+)"/);
        if (m?.[1]) panelToken = m[1];
      }
    });

    await page.goto(`${srv.base}/setup`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-native-setup="password"]');
    await page.fill('input[name="password"]', 'my-simple-pass-123');
    await page.fill('input[name="password2"]', 'my-simple-pass-123');
    await page.click('button[type="submit"]');
    await page.waitForSelector('[data-native-detected]');
    assert.equal(await page.locator('[data-detected-provider="agy"]').count(), 1, 'Antigravity auto-detected');

    // Click "Start using Kriya" -> setup/finish applies agy immediately before readyHooks
    await page.click('[data-act="native-finish"]');
    await useClassic(page);
    await page.waitForSelector('#input');

    const statusAfter = await page.evaluate(async () => (await fetch('/api/one/status')).json());
    assert.equal(statusAfter.engine, 'agy', 'native setup/finish immediately runs on Antigravity, not Claude Code');
    const stateAfter = await page.evaluate(async () => (await fetch('/api/one/state')).json());
    assert.equal(stateAfter.engine.running.id, 'agy');
    assert.equal(stateAfter.engine.chosen.id, 'agy');
    assert.equal(stateAfter.engine.restart, false);

    // Switching engine via POST /api/one/engine in native mode reports canRestart: true
    await page.goto(`${srv.base}/setup#settings/system/version`, { waitUntil: 'networkidle' });
    const switchRes = await page.evaluate(async (token) => {
      const r = await fetch('/api/one/engine', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-upa-panel': token },
        body: JSON.stringify({ id: 'claude', model: '', effort: 'medium' }),
      });
      return r.json();
    }, panelToken);
    assert.equal(switchRes.restart, true);
    assert.equal(switchRes.canRestart, true, 'native setEngine reports canRestart: true');

    // SET2 Advanced › System › Logs & restart: "Restart Kriya" + the live, scrubbed console (errors start with "! ").
    await page.evaluate(() => localStorage.setItem('kriya-settings-mode', 'advanced'));
    await page.goto(`${srv.base}/setup#settings/system/diagnostics`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-act="restart-kriya"]');
    await page.waitForSelector('[data-logs-card]');
    await page.waitForFunction(() => (document.querySelector('[data-logs]')?.textContent ?? '').includes('native server booted'));
    const logText = (await page.textContent('[data-logs]')) ?? '';
    const outText = logText.split('\n').filter((l) => !l.startsWith('! ')).join('\n');
    const errText = logText.split('\n').filter((l) => l.startsWith('! ')).join('\n');
    assert.match(outText, /native server booted/);
    assert.doesNotMatch(outText, /ZZZZ-9999/, 'setup code scrubbed from the console');
    assert.doesNotMatch(errText, /secret_native_token_123456/, 'Bearer token scrubbed from stderr log');

    // Clicking "Restart Kriya" invokes POST /api/one/restart cleanly (intercepted so test server stays up)
    let restartCalled = false;
    await page.route('**/api/one/restart', async (route) => {
      if (route.request().method() === 'POST') restartCalled = true;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, runtime: 'native', how: 'relaunch', pid: 1 }) });
    });
    await page.click('[data-act="restart-kriya"]');
    await page.waitForSelector('dialog[open]');
    await page.click('dialog[open] button:has-text("Restart")');
    for (let i = 0; i < 40 && !restartCalled; i++) await page.waitForTimeout(100);
    assert.equal(restartCalled, true, 'Restart Kriya button calls POST /api/one/restart');

    assert.deepEqual(consoleErrors, [], '0 page errors');
    await ctx.close();

    // Part B: Fresh native process booting with saved .one/one.json engine={id:'agy'} boots directly onto agy!
    const srvReboot = await bootNativeServer({
      name: 'agy-reboot',
      fakeAgySignedIn: true,
      savedEngine: { id: 'agy', model: '', effort: 'high' },
    });
    const rebootStatus = (await (await fetch(`${srvReboot.base}/api/one/status`)).json()) as any;
    assert.equal(rebootStatus.engine, 'agy', 'fresh native boot loads saved agy engine from .one/one.json');
  });

  test('NAT-UX1 & NAT-SHARE1: bootstrap byte-level progress, "Setting things up…" voice screen, Chat mic progress pill, and native folder picker', { skip: skipBrowser, timeout: 90_000 }, async () => {
    // 1. Unit assertions for NAT-UX1 bootstrap progress & NAT-SHARE1 folder picker commands
    const macCaps = detectVoiceCapabilities({
      platform: 'darwin',
      arch: 'arm64',
      totalMemBytes: 16 * 1024 ** 3,
      probeGpu: () => ({ available: true, kind: 'metal', name: 'Apple Silicon Metal' }),
    });
    assert.equal(voiceEngineSummary(macCaps), 'Using local background voice (Apple Silicon)');
    const cpuCaps = detectVoiceCapabilities({
      platform: 'linux',
      arch: 'arm64',
      totalMemBytes: 8 * 1024 ** 3,
      probeGpu: () => ({ available: false, kind: 'none', name: 'CPU only' }),
    });
    assert.equal(voiceEngineSummary(cpuCaps), 'Using local background voice (runs privately on this computer)');

    // Track byte-level progress inside VoiceHost.autoSetup()
    const progHost = new VoiceHost({ detectCaps: () => cpuCaps, env: {}, softIdleMs: 60_000, hardIdleMs: 120_000 });
    const progOnnx = makeStubBackend('onnx', { installed: false });
    progHost.registerBackend(progOnnx);
    const seenStates: string[] = [];
    let sawMb = false;
    await progHost.autoSetup({
      runtime: 'native',
      stateFile: path.join(ROOT, 'prog-auto.json'),
      stopAfterCheck: true,
      warmupModels: false,
      installBackend: async (_id, _root, onProgress) => {
        onProgress?.({
          backend: 'onnx',
          state: 'downloading',
          step: 'onnxruntime-node@1.31.1',
          loaded: 25_000_000,
          total: 50_000_000,
          downloadedBytes: 25_000_000,
          totalBytes: 50_000_000,
          pct: 50,
          downloadedMb: 25,
          totalMb: 50,
        });
        const bs = progHost.bootstrapStatus(path.join(ROOT, 'prog-auto.json'));
        seenStates.push(bs.state);
        if (bs.downloadedMb === 25 && bs.totalMb === 50 && typeof bs.pct === 'number') sawMb = true;
        progOnnx.installedFlag = true;
      },
    });
    assert.ok(seenStates.includes('downloading_engine'), 'bootstrap reports downloading_engine');
    assert.equal(sawMb, true, 'bootstrap tracks live downloadedMb / totalMb / pct');
    assert.equal(progHost.bootstrapStatus(path.join(ROOT, 'prog-auto.json')).state, 'ready');

    // NAT-SHARE1: cross-OS folder picker command building & cancellation handling
    assert.equal(buildPickFolderCommands('darwin')[0]?.file, 'osascript');
    assert.equal(buildPickFolderCommands('win32')[0]?.file, 'powershell.exe');
    assert.equal(buildPickFolderCommands('linux')[0]?.file, 'zenity');
    assert.equal(buildPickFolderCommands('linux')[1]?.file, 'kdialog');
    assert.deepEqual(
      await pickNativeFolder({
        platform: 'darwin',
        runner: async () => ({ ok: true, stdout: '/Users/me/Documents/\n', stderr: '', code: 0 }),
      }),
      { ok: true, path: '/Users/me/Documents' },
    );
    assert.deepEqual(
      await pickNativeFolder({
        platform: 'darwin',
        runner: async () => ({ ok: false, stdout: '', stderr: 'execution error: User canceled. (-128)', code: 1 }),
      }),
      { ok: true, cancelled: true },
    );
    assert.deepEqual(
      await pickNativeFolder({
        platform: 'linux',
        runner: async (file) =>
          file === 'zenity'
            ? { ok: false, stdout: '', stderr: 'ENOENT', code: null, enoent: true }
            : { ok: true, stdout: '/home/me/Projects\n', stderr: '', code: 0 },
      }),
      { ok: true, path: '/home/me/Projects' },
    );

    // 2. Live browser check: "Setting things up…" voice setup screen + Chat mic progress pill + Shared Folders Choose folder… button
    const srv = await bootNativeServer({ name: 'ux1-share1', fakeClaudeSignedIn: true });
    const { chromium } = await import('playwright-core');
    browser ??= await chromium.launch({ executablePath: CHROME });
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: 'light' });
    const page = await ctx.newPage();
    const consoleErrors: string[] = [];
    page.on('pageerror', (e) => consoleErrors.push(e.message));

    await page.goto(`${srv.base}/setup`, { waitUntil: 'networkidle' });
    await page.fill('input[name="password"]', 'my-simple-pass-123');
    await page.fill('input[name="password2"]', 'my-simple-pass-123');
    await page.click('button[type="submit"]');
    await page.waitForSelector('[data-native-detected]');

    // Simulate live downloading_engine -> testing -> ready on GET /api/one/voice/native/status
    let polls = 0;
    await page.route('**/api/one/voice/native/status', async (route) => {
      polls++;
      const bootstrap =
        polls === 1
          ? { state: 'downloading_engine', engineSummary: 'Using local background voice (Apple Silicon)', label: 'Downloading voice engine…', pct: 42, downloadedMb: 18.9, totalMb: 45.0 }
          : polls === 2
            ? { state: 'testing', engineSummary: 'Using local background voice (Apple Silicon)', label: 'Testing voice readiness…', pct: 95 }
            : { state: 'ready', engineSummary: 'Using local background voice (Apple Silicon)', label: 'Everything is ready!', pct: 100 };
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ nativeAvailable: true, bootstrap, autoSetup: { state: bootstrap.state === 'ready' ? 'ready' : 'installing' } }),
      });
    });

    await page.click('[data-act="native-finish"]');
    await page.waitForSelector('[data-native-finishing]');
    const finishText = await page.evaluate(() => document.body.innerText);
    assert.match(finishText, /Setting things up/);
    assert.match(finishText, /Using local background voice \(Apple Silicon\)/);
    assert.match(finishText, /18\.9 \/ 45\.0 MB/);
    assert.match(finishText, /42%/);
    assert.equal(await page.locator('[data-act="native-skip-voice"]').count(), 1, 'quiet Skip link present');
    // Once ready, the Ready button (NAT-UX4: no jump mid-read) opens Chat (/)
    await page.locator('[data-act="native-enter-chat"]').click({ timeout: 15_000 });
    await useClassic(page);
    await page.waitForSelector('#input');

    // Chat mic progress pill when /api/voice/status reports downloading_engine
    await page.route('**/api/voice/status', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          engine: 'native',
          asr: false,
          tts: false,
          configured: { asr: true, tts: true },
          bootstrap: { state: 'downloading_engine', engineSummary: 'Using local background voice (Apple Silicon)', label: 'Downloading voice engine…', pct: 55, downloadedMb: 24.8, totalMb: 45.0 },
        }),
      });
    });
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForFunction(() => (document.getElementById('voice-status')?.textContent ?? '').includes('55%'));
    assert.equal(await page.locator('#voice-status.loading').count(), 1, 'Chat mic progress pill visible while downloading');

    // Settings -> Shared Folders: "Choose folder…" calls window.kriyaDesktop.pickFolder() first, else POST /api/one/pick-folder
    await page.goto(`${srv.base}/setup#settings/files/shares`, { waitUntil: 'networkidle' });
    await page.waitForSelector('button[name="share-pick"]');
    assert.equal(await page.locator('details[data-share-manual]').getAttribute('open'), null, 'manual path input starts collapsed');

    const pickedDir = path.join(ROOT, 'picked-share');
    fs.mkdirSync(pickedDir, { recursive: true });
    let pickCalls = 0;
    await page.route('**/api/one/pick-folder', async (route) => {
      pickCalls++;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, path: pickedDir }) });
    });
    await page.click('button[name="share-pick"]');
    await page.waitForSelector('[data-share="picked-share"]');
    assert.equal(pickCalls, 1, 'Choose folder… called POST /api/one/pick-folder');

    // Verify Electron window.kriyaDesktop.pickFolder() takes priority when present
    const electronDir = path.join(ROOT, 'electron-share');
    fs.mkdirSync(electronDir, { recursive: true });
    await page.evaluate((dir) => {
      (window as any).kriyaDesktop = { pickFolder: async () => ({ ok: true, path: dir }) };
    }, electronDir);
    await page.click('button[name="share-pick"]');
    await page.waitForSelector('[data-share="electron-share"]');
    assert.equal(pickCalls, 1, 'window.kriyaDesktop.pickFolder() took priority over HTTP /api/one/pick-folder');

    assert.deepEqual(consoleErrors, [], '0 page errors');
    await ctx.close();
  });
});
