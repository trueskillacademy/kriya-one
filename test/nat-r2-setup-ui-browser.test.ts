import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Browser } from 'playwright-core';
import { startVoiceDaemon } from '../server/voicedaemon/server.ts';
import { encodeWav } from '../server/voicedaemon/wav.ts';
import {
  VOICE_SELF_TEST_PHRASE,
  VoiceHost,
  detectVoiceCapabilities,
  resolveActiveVoiceModels,
  voiceEngineEnabledLabel,
  type VoiceBackend,
  type VoiceHealth,
} from '../server/voicehost.ts';
import { freePort, tmpDir } from './harness.ts';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FORBIDDEN_JARGON_RE = /\b(container|docker|volume|engine|harness|cli|daemon|tmux|onnx)\b/i;
const SHOTS = process.env.KRIYA_R2A_SHOTS ?? '';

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

function makeRealWavBuffer(): Buffer {
  const rate = 16000;
  const samples = new Float32Array(Math.round(rate * 0.25));
  for (let i = 0; i < samples.length; i++) samples[i] = 0.2 * Math.sin((2 * Math.PI * 440 * i) / rate);
  return encodeWav(samples, rate);
}

function makeRoundTripStubBackend(
  id: 'onnx' | 'audiocpp',
  opts: {
    installed?: boolean;
    hasLocalModel?: boolean;
    ttsAudio?: Buffer;
    asrText?: string;
    warmupCalls?: Array<{ asr?: string; tts?: string }>;
    ttsCalls?: Array<{ text: string; model?: string }>;
    asrCalls?: Array<{ bytes: number; model?: string }>;
  } = {},
): VoiceBackend {
  let running = false;
  return {
    id,
    label: id === 'audiocpp' ? 'audio.cpp' : 'ONNX Runtime',
    version: id === 'audiocpp' ? 'v0.9.8' : 'v1.31.1',
    isInstalled: () => opts.installed ?? true,
    hasLocalModel: opts.hasLocalModel === undefined ? undefined : () => opts.hasLocalModel!,
    isRunning: () => running,
    pid: () => (running ? 5555 : null),
    url: () => 'http://127.0.0.1:19998',
    async start() {
      running = true;
    },
    async health(): Promise<VoiceHealth> {
      return {
        ok: true,
        running,
        backend: id,
        version: id === 'audiocpp' ? 'v0.9.8' : 'v1.31.1',
        pid: 5555,
        rssMb: 52,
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
    async warmup(req) {
      opts.warmupCalls?.push(req);
      return { ok: true, loaded: [req.asr ? `asr:${req.asr}` : '', req.tts ? `tts:${req.tts}` : ''].filter(Boolean), rssMb: 120 };
    },
    async tts(req) {
      opts.ttsCalls?.push({ text: req.text, model: req.model });
      return { audio: opts.ttsAudio ?? makeRealWavBuffer(), type: 'audio/wav', ms: 15, model: req.model };
    },
    async transcribe(req) {
      opts.asrCalls?.push({ bytes: req.audio.length, model: req.model });
      return { text: opts.asrText ?? VOICE_SELF_TEST_PHRASE, ms: 18, model: req.model };
    },
    async unload() {
      return { ok: true, unloaded: [], rssMb: 20 };
    },
    async stop() {
      running = false;
    },
    stopSync() {
      running = false;
    },
  };
}

// ---------------------------------------------------------------- 1. NAT-UX3 unit + live daemon round-trip & progress

describe('NAT-UX3: active ASR+TTS pre-download, structured steps, live round-trip self-test, and download progress', () => {
  const tmp = tmpDir('kriya-r2a-ux3-');
  after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  test('resolveActiveVoiceModels matches voicedaemon defaults per OS/arch/RAM profile', () => {
    const macCaps = detectVoiceCapabilities({
      platform: 'darwin',
      arch: 'arm64',
      totalMemBytes: 16 * 1024 ** 3,
      probeGpu: () => ({ available: true, kind: 'metal', name: 'Apple Silicon Metal' }),
    });
    const linuxCaps = detectVoiceCapabilities({
      platform: 'linux',
      arch: 'arm64',
      totalMemBytes: 16 * 1024 ** 3,
      probeGpu: () => ({ available: false, kind: 'none', name: 'CPU only' }),
    });
    const lowCaps = detectVoiceCapabilities({
      platform: 'win32',
      arch: 'x64',
      totalMemBytes: 3.5 * 1024 ** 3,
      probeGpu: () => ({ available: false, kind: 'none', name: 'CPU only' }),
    });

    assert.deepEqual(resolveActiveVoiceModels({}, macCaps), { asr: 'fluid-speech-mini', tts: 'supertonic-3' });
    assert.deepEqual(resolveActiveVoiceModels({}, linuxCaps), { asr: 'parakeet-110m', tts: 'supertonic-3' });
    assert.deepEqual(resolveActiveVoiceModels({}, lowCaps), { asr: 'moonshine-tiny', tts: 'kitten-nano' });
    assert.equal(voiceEngineEnabledLabel('audiocpp', macCaps), 'audio.cpp (Apple Silicon Metal)');
    assert.equal(voiceEngineEnabledLabel('onnx', linuxCaps), 'ONNX voice server');
  });

  test('autoSetup warms BOTH active ASR & TTS models on the real first-turn backend, runs TTS->ASR self-test, and persists steps/selfTest', async () => {
    const macCaps = detectVoiceCapabilities({
      platform: 'darwin',
      arch: 'arm64',
      totalMemBytes: 16 * 1024 ** 3,
      probeGpu: () => ({ available: true, kind: 'metal', name: 'Apple Silicon Metal' }),
    });
    const warmupCalls: Array<{ asr?: string; tts?: string }> = [];
    const ttsCalls: Array<{ text: string; model?: string }> = [];
    const asrCalls: Array<{ bytes: number; model?: string }> = [];

    const host = new VoiceHost({ detectCaps: () => macCaps, env: {}, softIdleMs: 60_000, hardIdleMs: 120_000 });
    // Real MacBook scenario: audio.cpp is installed, no local GGUFs yet -> ONNX handles first turn!
    host.registerBackend(makeRoundTripStubBackend('audiocpp', { installed: true, hasLocalModel: false }));
    host.registerBackend(makeRoundTripStubBackend('onnx', { installed: true, warmupCalls, ttsCalls, asrCalls }));

    const stateFile = path.join(tmp, 'mac-roundtrip.json');
    const res = await host.autoSetup({
      runtime: 'native',
      stateFile,
      warmupModels: true,
      runSelfTest: true,
      stopAfterCheck: true,
    });

    assert.equal(res.state, 'ready');
    assert.deepEqual(res.models, { asr: 'fluid-speech-mini', tts: 'supertonic-3' });
    assert.equal(res.selfTest?.ok, true);
    assert.equal(res.selfTest?.phrase, VOICE_SELF_TEST_PHRASE);
    assert.equal(res.selfTest?.transcript, VOICE_SELF_TEST_PHRASE);
    assert.ok((res.selfTest?.audioBytes ?? 0) > 44, 'TTS produced non-empty WAV audio');

    // Both active ASR and TTS models warmed on ONNX before ready
    assert.deepEqual(warmupCalls, [{ asr: 'fluid-speech-mini' }, { tts: 'supertonic-3' }]);
    assert.deepEqual(ttsCalls, [{ text: VOICE_SELF_TEST_PHRASE, model: 'supertonic-3' }]);
    assert.equal(asrCalls.length, 1);
    assert.equal(asrCalls[0]?.model, 'fluid-speech-mini');
    assert.ok((asrCalls[0]?.bytes ?? 0) > 44);

    // Structured 3-stage checklist recorded in bootstrapStatus() and persisted in voice-autosetup.json
    const bs = host.bootstrapStatus(stateFile);
    assert.equal(bs.state, 'ready');
    assert.equal(bs.steps?.engine.status, 'done');
    assert.equal(bs.steps?.models.status, 'done');
    assert.equal(bs.steps?.test.status, 'done');
    assert.match(bs.steps?.engine.detail ?? '', /audio\.cpp \(Apple Silicon Metal\)/);
    assert.match(bs.steps?.models.detail ?? '', /fluid-speech-mini & supertonic-3/);
    assert.ok((bs.steps?.test.detail ?? '').includes(VOICE_SELF_TEST_PHRASE));
    assert.equal(res.selfTest?.heard, true);

    const persisted = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(persisted.selfTest.ok, true);
    assert.deepEqual(persisted.models, { asr: 'fluid-speech-mini', tts: 'supertonic-3' });
  });

  test('autoSetup fails steps.test cleanly if TTS returns empty audio or ASR returns empty transcript', async () => {
    const cpuCaps = detectVoiceCapabilities({
      platform: 'linux',
      arch: 'arm64',
      totalMemBytes: 16 * 1024 ** 3,
      probeGpu: () => ({ available: false, kind: 'none', name: 'CPU only' }),
    });

    // Case 1: bare 44-byte WAV header (0 audio samples)
    const bareWav = Buffer.alloc(44);
    bareWav.write('RIFF', 0, 'ascii');
    const hostEmptyAudio = new VoiceHost({ detectCaps: () => cpuCaps, env: {}, softIdleMs: 60_000, hardIdleMs: 120_000 });
    hostEmptyAudio.registerBackend(makeRoundTripStubBackend('onnx', { installed: true, ttsAudio: bareWav }));
    const r1 = await hostEmptyAudio.autoSetup({
      runtime: 'native',
      stateFile: path.join(tmp, 'empty-audio.json'),
      warmupModels: true,
      runSelfTest: true,
      stopAfterCheck: true,
    });
    assert.equal(r1.state, 'error');
    assert.equal(r1.selfTest?.ok, false);
    assert.match(r1.selfTest?.error ?? '', /empty audio/i);
    assert.equal(hostEmptyAudio.bootstrapStatus().steps?.test.status, 'error');

    // Case 2: empty ASR transcript
    const hostEmptyAsr = new VoiceHost({ detectCaps: () => cpuCaps, env: {}, softIdleMs: 60_000, hardIdleMs: 120_000 });
    hostEmptyAsr.registerBackend(makeRoundTripStubBackend('onnx', { installed: true, asrText: '   ' }));
    const r2 = await hostEmptyAsr.autoSetup({
      runtime: 'native',
      stateFile: path.join(tmp, 'empty-asr.json'),
      warmupModels: true,
      runSelfTest: true,
      stopAfterCheck: true,
    });
    assert.equal(r2.state, 'error');
    assert.equal(r2.selfTest?.ok, false);
    assert.match(r2.selfTest?.error ?? '', /empty transcript/i);
    assert.equal(hostEmptyAsr.bootstrapStatus().steps?.test.status, 'error');
  });

  test('voicedaemon /health reports live byte-level downloading progress from .part files on disk', async () => {
    const modelsDir = path.join(tmp, 'daemon-models');
    const dlDir = path.join(modelsDir, 'mosiah', 'fluid-speech-mini-onnx-webgpu', 'rev1');
    fs.mkdirSync(dlDir, { recursive: true });
    const daemon = await startVoiceDaemon({
      modelsDir,
      token: 'test-token',
      env: { ...process.env, KRIYA_VOICE_MOCK: '1' },
    });
    try {
      daemon.runtime.beginDownload({
        kind: 'asr',
        model: 'fluid-speech-mini',
        label: 'Fluid Speech Mini',
        dir: dlDir,
        expectedBytes: 10_000_000,
      });
      fs.writeFileSync(path.join(dlDir, 'encoder.onnx.123.part'), Buffer.alloc(3_500_000));

      const h1 = (await (await fetch(`http://127.0.0.1:${daemon.port}/health`)).json()) as any;
      assert.equal(h1.downloading.kind, 'asr');
      assert.equal(h1.downloading.model, 'fluid-speech-mini');
      assert.equal(h1.downloading.downloadedMb, 3.5);
      assert.equal(h1.downloading.totalMb, 10);
      assert.equal(h1.downloading.pct, 35);

      daemon.runtime.endDownload();
      const h2 = (await (await fetch(`http://127.0.0.1:${daemon.port}/health`)).json()) as any;
      assert.equal(h2.downloading, null);
    } finally {
      await daemon.close();
    }
  });
});

// ---------------------------------------------------------------- 2. Live Playwright E2E for NAT-UX2, NAT-UX3, NAT-UI3

describe('NAT-UX2, NAT-UX3, NAT-UI3: live Playwright browser verification (Light & Dark)', () => {
  const ROOT = tmpDir('kriya-r2a-browser-');
  const procs: Array<{ proc: ChildProcess | null; socket: string }> = [];
  let browser: Browser | null = null;

  async function bootServer(opts: { name: string; fakeClaudeSignedIn?: boolean }) {
    const port = await freePort(2);
    const instDir = path.join(ROOT, opts.name);
    const homeDir = path.join(instDir, 'home');
    const agentDir = path.join(instDir, 'agent');
    const claudeDir = path.join(homeDir, '.claude');
    const localBin = path.join(homeDir, '.local', 'bin');
    const socket = `upa-r2a-${port}`;
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(localBin, { recursive: true });
    fs.mkdirSync(claudeDir, { recursive: true });

    if (opts.fakeClaudeSignedIn) {
      fs.writeFileSync(path.join(localBin, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(import.meta.dirname, 'fixtures', 'fake-claude-models.mjs')}" "${path.join(homeDir, 'claude-models.json')}" "$@"\n`, { mode: 0o755 });
      fs.copyFileSync(path.join(import.meta.dirname, 'fixtures', 'claude-models-2.1.354.json'), path.join(homeDir, 'claude-models.json'));
      fs.writeFileSync(path.join(claudeDir, '.credentials.json'), '{"claudeAiOauth":{"accessToken":"test"}}\n', { mode: 0o600 });
    }
    const fakeAgy = path.join(localBin, 'agy');
    fs.writeFileSync(fakeAgy, '#!/bin/sh\necho "not signed in"\nexit 1\n', { mode: 0o755 });

    fs.mkdirSync(path.join(agentDir, 'state'), { recursive: true });
    fs.writeFileSync(
      path.join(agentDir, 'state', 'state.json'),
      JSON.stringify({
        sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: 'r2a-token', configHash: null, turn: null } },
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
      PATH: opts.fakeClaudeSignedIn ? `${localBin}:${process.env.PATH || '/usr/bin:/bin'}` : `${path.dirname(process.execPath)}:/usr/bin:/bin`,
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
    procs.push({ proc, socket });
    proc.stderr!.on('data', (d) => (out += d.toString()));
    await new Promise<void>((resolve, reject) => {
      proc.stdout!.on('data', (d) => {
        out += d.toString();
        if (out.includes('upa: http')) resolve();
      });
      proc.on('exit', (c) => reject(new Error(`native server exited ${c}:\n${out}`)));
    });
    return { port, base: `http://127.0.0.1:${port}` };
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

  test('NAT-UX2 + NAT-UX3 + NAT-UI3 full flow in Light & Dark themes', { skip: skipBrowser, timeout: 120_000 }, async () => {
    const srv = await bootServer({ name: 'full-flow', fakeClaudeSignedIn: true });
    const { chromium } = await import('playwright-core');
    browser ??= await chromium.launch({ executablePath: CHROME });
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: 'light' });
    const page = await ctx.newPage();
    const consoleErrors: string[] = [];
    page.on('pageerror', (e) => consoleErrors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') {
        const text = m.text();
        // Ignore the single intentional 503 response we inject to verify the NAT-UX2 retry button.
        if (text.includes('503 (Service Unavailable)')) return;
        consoleErrors.push(text);
      }
    });

    // ---- NAT-UX2: instant scanning card after password + retry on transient failure ----
    let stateCalls = 0;
    let releaseFirstState: (() => void) | null = null;
    const firstStateArrived = new Promise<void>((resolve) => {
      void page.route('**/api/one/state', async (route) => {
        stateCalls++;
        if (stateCalls === 1) {
          resolve();
          await new Promise<void>((go) => {
            releaseFirstState = go;
          });
          // Simulate a transient failure on the first scan to verify Retry button!
          await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Temporary probe timeout' }) });
          return;
        }
        await route.continue();
      });
    });

    await page.goto(`${srv.base}/setup`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-native-setup="password"]');
    await page.fill('input[name="password"]', 'r2a-test-password');
    await page.fill('input[name="password2"]', 'r2a-test-password');
    await page.click('button[type="submit"]');

    // Must immediately show Step 2 scanning card BEFORE /api/one/state resolves!
    await page.waitForSelector('[data-native-setup="scanning"]');
    await firstStateArrived;
    const scanText = await page.evaluate(() => document.body.innerText);
    assert.match(scanText, /Checking for AI assistants on this computer/);
    assert.match(scanText, /Looking for Claude, Antigravity, ChatGPT, and local models/);
    assert.doesNotMatch(scanText, FORBIDDEN_JARGON_RE, 'Scanning screen has zero jargon');
    assert.equal(await page.locator('.steps li').nth(1).getAttribute('class'), 'on', 'Step 2 highlighted immediately');
    assert.equal(await page.locator('[data-native-scanning] [role="progressbar"]').count(), 1, 'indeterminate progress bar shown');

    if (SHOTS) {
      await page.waitForTimeout(260);
      await page.screenshot({ path: path.join(SHOTS, '01-nat-ux2-scanning-light.png') });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForTimeout(120);
      await page.screenshot({ path: path.join(SHOTS, '02-nat-ux2-scanning-dark.png') });
      await page.emulateMedia({ colorScheme: 'light' });
    }

    // Trigger transient failure -> verify Try again button appears instead of hanging
    releaseFirstState!();
    await page.waitForSelector('[data-act="native-scan-retry"]');
    assert.match(await page.evaluate(() => document.body.innerText), /Temporary probe timeout/);

    // Click Try again -> resolves cleanly into "You're all set"
    await page.click('[data-act="native-scan-retry"]');
    await page.waitForSelector('[data-native-detected]');
    await page.unroute('**/api/one/state');

    // ---- NAT-UX3: 3-stage voice setup checklist + progress + all-green confirmation ----
    let voicePolls = 0;
    const readyGate: { release: (() => void) | null } = { release: null };
    await page.route('**/api/one/voice/native/status', async (route) => {
      voicePolls++;
      if (voicePolls === 1) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            nativeAvailable: true,
            bootstrap: {
              state: 'downloading_models',
              engineSummary: 'Using local background voice (Apple Silicon)',
              label: 'Downloading speech recognition model…',
              pct: 58,
              downloadedMb: 196.4,
              totalMb: 338.6,
              steps: {
                engine: { status: 'done', label: 'Installing & enabling local voice engine', detail: 'audio.cpp (Apple Silicon Metal)' },
                models: { status: 'active', label: 'Downloading voice recognition & synthesis models', detail: 'Downloading Fluid Speech Mini · 196.4 / 338.6 MB' },
                test: { status: 'pending', label: 'Testing voice recognition & speech synthesis', detail: 'Waiting…' },
              },
            },
          }),
        });
        return;
      }
      if (voicePolls === 2) {
        await new Promise<void>((go) => {
          readyGate.release = go;
        });
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          nativeAvailable: true,
          bootstrap: {
            state: 'ready',
            engineSummary: 'Using local background voice (Apple Silicon)',
            label: 'Everything is ready!',
            pct: 100,
            steps: {
              engine: { status: 'done', label: 'Installing & enabling local voice engine', detail: 'audio.cpp (Apple Silicon Metal)' },
              models: { status: 'done', label: 'Downloading voice recognition & synthesis models', detail: 'fluid-speech-mini & supertonic-3 ready' },
              test: { status: 'done', label: 'Testing voice recognition & speech synthesis', detail: 'Verified (“Hello from Kriya”)' },
            },
          },
        }),
      });
    });

    await page.click('[data-act="native-finish"]');
    await page.waitForSelector('[data-native-finishing]');
    assert.equal(await page.locator('[data-key="engine"][data-step-state="done"]').count(), 1);
    assert.equal(await page.locator('[data-key="models"][data-step-state="active"]').count(), 1);
    assert.equal(await page.locator('[data-key="test"][data-step-state="pending"]').count(), 1);
    const midText = await page.evaluate(() => document.body.innerText);
    assert.match(midText, /Installing & enabling local voice engine/);
    assert.match(midText, /audio\.cpp \(Apple Silicon Metal\)/);
    assert.match(midText, /Downloading voice recognition & synthesis models/);
    assert.match(midText, /196\.4 \/ 338\.6 MB/);
    assert.match(midText, /58%/);
    assert.equal(await page.locator('[data-act="native-skip-voice"]').count(), 1);

    if (SHOTS) {
      await page.waitForTimeout(260);
      await page.screenshot({ path: path.join(SHOTS, '03-nat-ux3-checklist-progress-light.png') });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForTimeout(120);
      await page.screenshot({ path: path.join(SHOTS, '04-nat-ux3-checklist-progress-dark.png') });
      await page.emulateMedia({ colorScheme: 'light' });
    }

    // Release ready state -> verify all 3 green checkmarks + verified round-trip detail + Open Chat button
    while (!readyGate.release) await page.waitForTimeout(50);
    readyGate.release();
    await page.waitForSelector('[data-key="test"][data-step-state="done"]');
    assert.equal(await page.locator('.ns-step-row.done').count(), 3, 'all 3 stages checked green');
    assert.match(await page.evaluate(() => document.body.innerText), /Verified \(“Hello from Kriya”\)/);
    // NAT-UX4: the celebratory Ready button, no jump to Chat mid-read
    assert.equal(await page.locator('[data-act="native-enter-chat"]').count(), 1);
    assert.match((await page.textContent('[data-act="native-enter-chat"]')) ?? '', /Ready to experience the future/);

    if (SHOTS) {
      await page.screenshot({ path: path.join(SHOTS, '05-nat-ux3-checklist-ready-light.png') });
    }

    await page.waitForTimeout(1_600);
    assert.equal(new URL(page.url()).pathname, '/setup', 'stays on the ready screen until the person clicks');
    await page.click('[data-act="native-enter-chat"]');
    await page.waitForURL((u) => u.pathname === '/', { timeout: 15_000 });
    await page.waitForSelector('#one-engine:not([hidden])', { timeout: 15_000 });

    // ---- NAT-UI3: ONE unified engine & model chip in Chat top bar (no duplicate Sonnet 5.5 button) ----
    const postedModels: unknown[] = [];
    page.on('request', (r) => r.url().endsWith('/api/master/model') && postedModels.push(r.postDataJSON()));

    for (const fullBar of [false, true]) {
      await page.evaluate((full) => {
        localStorage.setItem('upa.compactBar', full ? '0' : '1');
      }, fullBar);
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForSelector('#one-engine:not([hidden])');

      assert.equal(await page.locator('#one-engine').count(), 1, 'exactly ONE #one-engine chip');
      assert.equal(await page.locator('#master .chip.model-switch').count(), 0, 'zero duplicate standalone model-switch chip in Kriya One mode');
      assert.equal(await page.locator('#master .chip.harness').count(), 0, 'zero duplicate harness chip in Kriya One mode');
      assert.equal(await page.locator('#one-engine .engine-logo-claude').count(), 1, 'crisp Claude icon inside unified chip');
      assert.equal((await page.textContent('#one-engine'))?.trim(), 'Sonnet 5.5 · medium');
    }

    // Open the ONE unified dropdown and verify ALL controls are inside it
    await page.click('#one-engine');
    const menu = page.locator('.one-menu.model-menu');
    await menu.waitFor();
    assert.deepEqual(
      await menu.locator('.mm-models > .mm-model').evaluateAll((els) => els.map((e) => e.getAttribute('data-model'))),
      ['opus', 'fable', 'sonnet', 'haiku', 'claude-sonnet-5-5'],
    );
    assert.deepEqual(
      await menu.locator('.mm-seg-b').evaluateAll((els) => els.map((e) => e.getAttribute('data-effort'))),
      ['low', 'medium', 'high'],
    );
    assert.deepEqual(
      await menu.locator('.mm-opt').evaluateAll((els) => els.map((e) => e.getAttribute('data-value'))),
      ['compact', 'keep', 'clear'],
    );
    assert.equal(await menu.locator('.mm-phone').count(), 1, 'Phone mode inside unified dropdown');
    assert.equal(await menu.locator('a.one-menu-more[href="/setup#settings/assistant/engines"]').count(), 1, 'Engine switch link inside unified dropdown');

    if (SHOTS) {
      await page.screenshot({ path: path.join(SHOTS, '06-nat-ui3-unified-menu-light.png') });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForTimeout(100);
      await page.screenshot({ path: path.join(SHOTS, '07-nat-ui3-unified-menu-dark.png') });
      await page.emulateMedia({ colorScheme: 'light' });
    }

    // Pick Effort=high, Chat=Keep the chat, Model=Opus -> posts cleanly to /api/master/model
    await menu.locator('.mm-seg-b[data-effort="high"]').click();
    await menu.locator('.mm-opt[data-value="keep"]').click();
    await menu.locator('.mm-model[data-model="opus"]').click();
    await page.locator('#toast, .toast', { hasText: 'Switching to Opus 5.6 (high)' }).first().waitFor();
    assert.deepEqual(postedModels[0], { model: 'opus', effort: 'high', mode: 'keep' });

    // Pending indicator reflected on unified chip
    await page.waitForSelector('#one-engine.pending');

    // Phone mode preset works from the same unified dropdown
    await page.click('#one-engine');
    await page.locator('.one-menu.model-menu .mm-phone').click();
    await page.locator('#toast, .toast', { hasText: 'Switching to phone mode' }).first().waitFor();
    assert.deepEqual(postedModels[1], { preset: 'phone', mode: 'compact' });

    // ---- NAT-UX3 (d): Mid-chat on-demand model download visibility inside Transcribing… pill ----
    await page.route('**/api/voice/status', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          engine: 'native',
          asr: true,
          tts: true,
          configured: { asr: true, tts: true },
          bootstrap: { state: 'ready', engineSummary: 'Using local background voice (Apple Silicon)', label: 'Everything is ready!', pct: 100 },
          native: {
            status: {
              ok: true,
              running: true,
              backend: 'onnx',
              downloading: {
                kind: 'asr',
                model: 'fluid-speech-mini',
                label: 'Fluid Speech Mini',
                downloadedBytes: 64_200_000,
                totalBytes: 192_000_000,
                downloadedMb: 64.2,
                totalMb: 192.0,
                pct: 33,
              },
            },
          },
        }),
      });
    });

    // Simulate voice overlay in busy (Transcribing…) state while native ASR downloads on demand
    await page.evaluate(async () => {
      const { voice } = await import('/ui/voice.js' as any);
      const { setNativeBootstrap } = await import('/ui/voicestatus.js' as any);
      voice.state = 'busy';
      voice.status = 'Transcribing…';
      voice.progress = null;
      setNativeBootstrap(
        { state: 'ready', label: 'Everything is ready!', pct: 100 },
        { kind: 'asr', model: 'fluid-speech-mini', label: 'Fluid Speech Mini', downloadedBytes: 64_200_000, totalBytes: 192_000_000, downloadedMb: 64.2, totalMb: 192.0, pct: 33 },
      );
    });

    await page.waitForSelector('#voice-overlay:not([hidden])');
    const overlayText = (await page.textContent('#voice-overlay')) ?? '';
    assert.match(overlayText, /Downloading speech model… 33% · 64\.2\/192\.0 MB/);
    assert.equal(await page.getAttribute('#voice-overlay .vo-progress', 'aria-valuenow'), '33');
    assert.match((await page.textContent('#voice-status')) ?? '', /Downloading speech model… 33% · 64\.2\/192\.0 MB/);

    if (SHOTS) {
      await page.screenshot({ path: path.join(SHOTS, '08-nat-ux3-midchat-download-light.png') });
    }

    assert.deepEqual(consoleErrors, [], '0 console or page errors');
    await ctx.close();
  });

  test('NAT-UX3: already-completed background bootstrap still shows all-green checked summary before opening Chat', { skip: skipBrowser, timeout: 60_000 }, async () => {
    const srv = await bootServer({ name: 'already-ready', fakeClaudeSignedIn: true });
    const { chromium } = await import('playwright-core');
    browser ??= await chromium.launch({ executablePath: CHROME });
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 820 }, colorScheme: 'dark' });
    const page = await ctx.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));

    await page.goto(`${srv.base}/setup`, { waitUntil: 'networkidle' });
    await page.fill('input[name="password"]', 'r2a-ready-pass');
    await page.fill('input[name="password2"]', 'r2a-ready-pass');
    await page.click('button[type="submit"]');
    await page.waitForSelector('[data-native-detected]');

    await page.route('**/api/one/voice/native/status', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          nativeAvailable: true,
          bootstrap: {
            state: 'ready',
            engineSummary: 'Using local background voice (Apple Silicon)',
            label: 'Everything is ready!',
            pct: 100,
            steps: {
              engine: { status: 'done', label: 'Installing & enabling local voice engine', detail: 'audio.cpp (Apple Silicon Metal)' },
              models: { status: 'done', label: 'Downloading voice recognition & synthesis models', detail: 'fluid-speech-mini & supertonic-3 ready' },
              test: { status: 'done', label: 'Testing voice recognition & speech synthesis', detail: 'Verified (“Hello from Kriya”)' },
            },
          },
        }),
      });
    });

    await page.click('[data-act="native-finish"]');
    await page.waitForSelector('[data-native-finishing]');
    assert.equal(await page.locator('.ns-step-row.done').count(), 3, 'all 3 stages shown green even when already finished');
    assert.equal(await page.locator('[data-act="native-enter-chat"]').count(), 1, 'user can click the Ready button immediately');
    await page.click('[data-act="native-enter-chat"]');
    await page.waitForURL((u) => u.pathname === '/', { timeout: 10_000 });
    await page.waitForSelector('#one-engine:not([hidden])');
    assert.deepEqual(pageErrors, []);
    await ctx.close();
  });
});
