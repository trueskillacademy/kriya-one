import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { config, resolveRuntime } from '../server/config.ts';
import { detectProfile, selectExecutionProviders } from '../server/voicedaemon/runtime.ts';
import { startVoiceDaemon } from '../server/voicedaemon/server.ts';
import { decodeTo16k, encodeWav, parseWav, resampleMono } from '../server/voicedaemon/wav.ts';
import {
  detectVoiceCapabilities,
  isAudioCppSupportedModel,
  parseLinuxVulkanSummary,
  parseWindowsGpuNames,
  resolveAutoBackend,
  VoiceHost,
  type VoiceBackend,
  type VoiceBackendStartOptions,
} from '../server/voicehost.ts';

describe('V2 voicedaemon pure helpers (wav + hardware profiles)', () => {
  test('encodeWav / parseWav / resampleMono roundtrip cleanly', async () => {
    const sr = 24000;
    const samples = new Float32Array(sr); // 1 second 440 Hz sine
    for (let i = 0; i < sr; i++) samples[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / sr);
    const wav = encodeWav(samples, sr);
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.toString('ascii', 8, 12), 'WAVE');

    const parsed = parseWav(wav);
    assert.ok(parsed);
    assert.equal(parsed.sampleRate, sr);
    assert.equal(parsed.channels, 1);
    assert.equal(parsed.samples.length, sr);

    const ds = resampleMono(parsed.samples, sr, 16000);
    assert.equal(ds.length, 16000);

    const dec = await decodeTo16k(wav, 'audio/wav', 'test.wav');
    assert.equal(dec.length, 16000);

    // Unsupported mime returns status 415
    await assert.rejects(
      decodeTo16k(Buffer.from('not-audio'), 'application/pdf', 'doc.pdf'),
      (e: any) => e.status === 415,
    );
  });

  test('detectProfile enforces 3.5 GB Win10 low-RAM single-model eviction & 2-min hard exit', () => {
    const winLow = detectProfile({ KRIYA_VOICE_RAM_GB: '3.5' }, 16 * 1024 ** 3, 4, 'win32', 'x64');
    assert.equal(winLow.id, 'low');
    assert.equal(winLow.singleModelOnly, true);
    assert.equal(winLow.defaultAsr, 'moonshine-tiny');
    assert.equal(winLow.defaultTts, 'kitten-nano');
    assert.equal(winLow.enableCpuMemArena, false);
    assert.equal(winLow.intraOpNumThreads, 2);
    assert.equal(winLow.hardIdleMs, 2 * 60_000);
    assert.deepEqual(selectExecutionProviders(winLow), ['cpu']);

    const macStd = detectProfile({}, 8 * 1024 ** 3, 8, 'darwin', 'arm64');
    assert.equal(macStd.id, 'std');
    assert.equal(macStd.singleModelOnly, false);
    assert.equal(macStd.defaultAsr, 'fluid-speech-mini');
    assert.equal(macStd.defaultTts, 'supertonic-3');
    assert.deepEqual(selectExecutionProviders(macStd, { quantized: false }), ['coreml', 'cpu']);
    assert.deepEqual(selectExecutionProviders(macStd, { quantized: true }), ['cpu']);

    const winStd = detectProfile({}, 12 * 1024 ** 3, 8, 'win32', 'x64');
    assert.equal(winStd.id, 'std');
    assert.equal(winStd.defaultAsr, 'parakeet-110m');
    assert.deepEqual(selectExecutionProviders(winStd), ['dml', 'cpu']);
    assert.deepEqual(selectExecutionProviders(winStd, { forceCpu: true }), ['cpu']);

    const linuxHigh = detectProfile({ KRIYA_VOICE_CUDA: '1' }, 32 * 1024 ** 3, 16, 'linux', 'arm64');
    assert.equal(linuxHigh.id, 'high');
    assert.equal(linuxHigh.intraOpNumThreads, 6);
    assert.deepEqual(selectExecutionProviders(linuxHigh, { env: { KRIYA_VOICE_CUDA: '1' } }), ['cuda', 'cpu']);
  });

  test('container mode backward-compatibility: default runtime remains container', () => {
    assert.equal(resolveRuntime({}), 'container');
    assert.equal(resolveRuntime({ KRIYA_RUNTIME: 'container' }), 'container');
    assert.equal(resolveRuntime({ KRIYA_RUNTIME: 'native' }), 'native');
  });
});

describe('V2 voicedaemon loopback HTTP contract & 3.5 GB single-model eviction', () => {
  const prevMock = process.env.KRIYA_VOICE_MOCK;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-v2-daemon-'));
  after(() => {
    if (prevMock === undefined) delete process.env.KRIYA_VOICE_MOCK;
    else process.env.KRIYA_VOICE_MOCK = prevMock;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('OpenAI + Kriya routes, 401 auth gate, 415 bad mime, 3.5 GB single-model eviction, and /v1/unload', async () => {
    process.env.KRIYA_VOICE_MOCK = '1';
    const token = 'secret-voice-token-123';
    const daemon = await startVoiceDaemon({
      port: 0,
      token,
      modelsDir: path.join(tmp, 'models'),
      runtimeDir: path.join(tmp, 'runtime'),
      env: { ...process.env, KRIYA_VOICE_MOCK: '1', KRIYA_VOICE_RAM_GB: '3.5' },
    });
    const base = `http://${daemon.host}:${daemon.port}`;
    const auth = { authorization: `Bearer ${token}` };

    try {
      // /health reachable without auth
      const h0 = await fetch(`${base}/health`);
      assert.equal(h0.status, 200);
      const hj0 = (await h0.json()) as any;
      assert.equal(hj0.ok, true);
      assert.equal(hj0.ramProfile, 'low');
      assert.equal(hj0.singleModelOnly, true);

      // 401 auth gate on /v1/*
      assert.equal((await fetch(`${base}/v1/models`)).status, 401);
      assert.equal((await fetch(`${base}/v1/models`, { headers: { authorization: 'Bearer wrong' } })).status, 401);
      assert.equal((await fetch(`${base}/v1/audio/speech`, { method: 'POST', body: '{}' })).status, 401);

      // /v1/info & /v1/models (12 ONNX models)
      const info = (await (await fetch(`${base}/v1/info`, { headers: auth })).json()) as any;
      assert.equal(info.backend, 'onnx');
      assert.equal(info.ramProfile, 'low');
      assert.equal(info.defaults.asr, 'moonshine-tiny');
      assert.equal(info.defaults.tts, 'kitten-nano');

      const models = (await (await fetch(`${base}/v1/models`, { headers: auth })).json()) as any;
      assert.equal(models.object, 'list');
      assert.equal(models.data.length, 12, 'expected all 12 ONNX models (8 ASR + 3 ONNX TTS + 1 VAD)');
      assert.ok(!models.data.some((m: any) => m.id === 'paradee'), 'Paradee runs in the browser only');

      // /v1/voices
      const voices = (await (await fetch(`${base}/v1/voices?model=kitten-nano`, { headers: auth })).json()) as any;
      assert.ok(voices.voices.some((v: any) => v.id === 'eleanor'));

      // 415 bad mime on /v1/transcribe
      const badForm = new FormData();
      badForm.set('file', new Blob([Buffer.from('not-audio')], { type: 'application/pdf' }), 'bad.pdf');
      const badRes = await fetch(`${base}/v1/transcribe`, { method: 'POST', headers: auth, body: badForm });
      assert.equal(badRes.status, 415);

      // OpenAI /v1/audio/speech -> WAV -> OpenAI /v1/audio/transcriptions
      const ttsRes = await fetch(`${base}/v1/audio/speech`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'kitten-nano', input: 'Hello from Kriya Native.', voice: 'eleanor', response_format: 'wav' }),
      });
      assert.equal(ttsRes.status, 200);
      assert.match(ttsRes.headers.get('content-type') ?? '', /audio\/wav/);
      const wavBuf = Buffer.from(await ttsRes.arrayBuffer());
      assert.equal(wavBuf.toString('ascii', 0, 4), 'RIFF');

      // Verify TTS is loaded
      const hAfterTts = (await (await fetch(`${base}/health`)).json()) as any;
      assert.deepEqual(hAfterTts.loaded, ['tts:kitten-nano']);

      // Now run ASR: on 3.5 GB Win10 profile, TTS must be evicted before ASR loads (singleModelOnly)
      const asrForm = new FormData();
      asrForm.set('file', new Blob([new Uint8Array(wavBuf)], { type: 'audio/wav' }), 'speech.wav');
      asrForm.set('model', 'moonshine-tiny');
      const asrRes = await fetch(`${base}/v1/audio/transcriptions`, { method: 'POST', headers: auth, body: asrForm });
      assert.equal(asrRes.status, 200);
      const asrJson = (await asrRes.json()) as any;
      assert.match(asrJson.text, /mock transcript \(moonshine-tiny/);

      const hAfterAsr = (await (await fetch(`${base}/health`)).json()) as any;
      assert.deepEqual(hAfterAsr.loaded, ['asr:moonshine-tiny'], '3.5 GB profile must evict TTS when ASR loads');

      // Kriya /v1/tts -> evicts ASR back to TTS
      const kriyaTts = await fetch(`${base}/v1/tts`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'Back to speech.', model: 'kitten-nano', voice: 'eleanor' }),
      });
      assert.equal(kriyaTts.status, 200);
      const hAfterTts2 = (await (await fetch(`${base}/health`)).json()) as any;
      assert.deepEqual(hAfterTts2.loaded, ['tts:kitten-nano'], '3.5 GB profile must evict ASR when TTS loads');

      // Tier-1 soft unload via POST /v1/unload
      const un = (await (await fetch(`${base}/v1/unload`, { method: 'POST', headers: auth, body: '{}' })).json()) as any;
      assert.equal(un.ok, true);
      assert.deepEqual(un.loaded, []);
    } finally {
      await daemon.close();
    }
  });
});

describe('V2 VoiceHost supervisor (coalescing, Tier-2 0 MB idle exit + respawn, GPU->CPU fallback)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-v2-host-'));
  const prevMock = process.env.KRIYA_VOICE_MOCK;
  const prevNative = config.nativeVoice;
  after(() => {
    config.nativeVoice = prevNative;
    if (prevMock === undefined) delete process.env.KRIYA_VOICE_MOCK;
    else process.env.KRIYA_VOICE_MOCK = prevMock;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('lazy spawn coalescing, Tier-2 hard idle exit (0 MB RAM), and transparent respawn', async () => {
    process.env.KRIYA_VOICE_MOCK = '1';
    const host = new VoiceHost({
      engineRoot: () => path.join(tmp, 'engine'),
      modelsDir: () => path.join(tmp, 'models'),
      runtimeDir: () => path.join(tmp, 'runtime'),
      softIdleMs: 250,
      hardIdleMs: 600,
      env: { ...process.env, KRIYA_VOICE_MOCK: '1', KRIYA_VOICE_SOFT_IDLE_MS: '250', KRIYA_VOICE_HARD_IDLE_MS: '600' },
    });

    try {
      // 5 concurrent ensureRunning() calls coalesce into 1 child PID
      const results = await Promise.all(Array.from({ length: 5 }, () => host.ensureRunning('onnx')));
      const pids = new Set(results.map((b) => b.pid()));
      assert.equal(pids.size, 1, 'concurrent starts must coalesce to a single daemon PID');
      const pid1 = results[0]!.pid()!;
      assert.ok(pid1 > 0);

      // Run a real TTS -> ASR roundtrip through VoiceHost
      const tts = await host.tts({ text: 'Hello host supervisor.', model: 'kitten-nano' }, 'onnx');
      assert.equal(tts.audio.toString('ascii', 0, 4), 'RIFF');
      const asr = await host.transcribe({ audio: tts.audio, mime: 'audio/wav', ext: 'wav', model: 'moonshine-tiny' }, 'onnx');
      assert.match(asr.text, /mock transcript/);

      // Wait for Tier-2 hard idle exit -> 0 MB RAM (child process gone)
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline && host.getBackend('onnx').isRunning()) {
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.equal(host.getBackend('onnx').isRunning(), false, 'daemon must exit after Tier-2 hardIdleMs');
      const stIdle = await host.status('onnx');
      assert.equal(stIdle.running, false);
      assert.equal(stIdle.rssMb, 0);

      // Transparent respawn on next request with a fresh PID
      const tts2 = await host.tts({ text: 'Respawn check.', model: 'kitten-nano' }, 'onnx');
      assert.equal(tts2.audio.toString('ascii', 0, 4), 'RIFF');
      const pid2 = host.getBackend('onnx').pid()!;
      assert.ok(pid2 > 0 && pid2 !== pid1, `expected new respawned PID (was ${pid1}, now ${pid2})`);
    } finally {
      await host.stop();
    }
  });

  test('DirectML / CoreML GPU crash triggers automatic single CPU EP retry', async () => {
    const starts: VoiceBackendStartOptions[] = [];
    let running = false;
    let calls = 0;

    const flakyGpuBackend: VoiceBackend = {
      id: 'onnx',
      label: 'Flaky GPU Mock',
      version: 'test',
      isInstalled: () => true,
      isRunning: () => running,
      pid: () => (running ? 99999 : null),
      url: () => 'http://127.0.0.1:0',
      start: async (opts) => {
        starts.push(opts);
        running = true;
      },
      health: async () => ({
        ok: true,
        running,
        backend: 'onnx',
        version: 'test',
        pid: 99999,
        rssMb: 50,
        ep: starts.at(-1)?.forceCpu ? 'cpu' : 'dml',
        ramProfile: 'std',
        loaded: [],
        idleExitInS: 600,
      }),
      models: async () => [],
      voices: async () => ({ voices: [], default: null }),
      transcribe: async () => ({ text: 'ok', ms: 1 }),
      tts: async () => {
        calls++;
        if (calls === 1) {
          running = false;
          throw new Error('DXGI_ERROR_DEVICE_REMOVED (DirectML TDR)');
        }
        return { audio: Buffer.from('RIFF....WAVE'), type: 'audio/wav', ms: 5, ep: 'cpu' };
      },
      warmup: async () => ({ ok: true, loaded: [], rssMb: 50 }),
      unload: async () => ({ ok: true, unloaded: [], rssMb: 40 }),
      stop: async () => {
        running = false;
      },
      stopSync: () => {
        running = false;
      },
    };

    const host = new VoiceHost({ softIdleMs: 60_000, hardIdleMs: 120_000 });
    host.registerBackend(flakyGpuBackend);

    const r = await host.tts({ text: 'Recover from DirectML crash' }, 'onnx');
    assert.equal(r.ep, 'cpu');
    assert.equal(calls, 2);
    assert.equal(starts.length, 2);
    assert.equal(starts[0]!.forceCpu, false, 'first start uses auto GPU EP');
    assert.equal(starts[1]!.forceCpu, true, 'retry forces CPU EP');
    assert.equal(host.isForcedCpu('onnx'), true);
    await host.stop();
  });
});

describe('V2 automatic hardware-capability detection & auto backend routing (2A + 2B)', () => {
  const GiB = 1024 ** 3;

  test('detectVoiceCapabilities covers Apple Silicon Metal, Win10/Linux Vulkan, 3.5 GB Win10 low-RAM, CPU-only, and Linux arm64 GB10', () => {
    // 1. macOS Apple Silicon (darwin/arm64) 16 GB -> audiocpp (Metal)
    const mac16 = detectVoiceCapabilities({
      platform: 'darwin',
      arch: 'arm64',
      totalMemBytes: 16 * GiB,
      probeGpu: () => ({ available: true, kind: 'metal', name: 'Apple Silicon Metal' }),
    });
    assert.equal(mac16.recommendedBackend, 'audiocpp');
    assert.equal(mac16.gpu.kind, 'metal');
    assert.equal(mac16.ramProfile, 'high');
    assert.match(mac16.reason, /Apple Silicon Metal/);

    // 2. Windows 10 x64 16 GB with RTX Vulkan -> audiocpp (Vulkan)
    const winRtx = detectVoiceCapabilities({
      platform: 'win32',
      arch: 'x64',
      totalMemBytes: 16 * GiB,
      probeGpu: () => ({ available: true, kind: 'vulkan', name: 'NVIDIA GeForce RTX 4060' }),
    });
    assert.equal(winRtx.recommendedBackend, 'audiocpp');
    assert.equal(winRtx.gpu.kind, 'vulkan');
    assert.match(winRtx.reason, /RTX 4060.*Vulkan/);

    // 3. Linux x64 16 GB with AMD Vulkan -> audiocpp (Vulkan)
    const linVk = detectVoiceCapabilities({
      platform: 'linux',
      arch: 'x64',
      totalMemBytes: 16 * GiB,
      probeGpu: () => ({ available: true, kind: 'vulkan', name: 'AMD Radeon RX 7800 XT' }),
    });
    assert.equal(linVk.recommendedBackend, 'audiocpp');
    assert.equal(linVk.gpu.kind, 'vulkan');

    // 4. Windows 10 3.5 GB CPU (low-RAM) -> onnx low-RAM mode (even if GPU present, <6 GB picks onnx!)
    const winLow = detectVoiceCapabilities({
      platform: 'win32',
      arch: 'x64',
      env: { KRIYA_VOICE_RAM_GB: '3.5' },
      totalMemBytes: 16 * GiB,
      probeGpu: () => ({ available: false, kind: 'none', name: 'CPU only' }),
    });
    assert.equal(winLow.recommendedBackend, 'onnx');
    assert.equal(winLow.ramProfile, 'low');
    assert.equal(winLow.ramGb, 3.5);
    assert.match(winLow.reason, /3\.5 GB low-RAM/);

    // 5. Windows/Linux x64 16 GB CPU-only (or DirectML-only without Vulkan) -> onnx
    const winCpu = detectVoiceCapabilities({
      platform: 'win32',
      arch: 'x64',
      totalMemBytes: 16 * GiB,
      probeGpu: () => ({ available: false, kind: 'none', name: 'CPU only' }),
    });
    assert.equal(winCpu.recommendedBackend, 'onnx');
    const winDmlOnly = detectVoiceCapabilities({
      platform: 'win32',
      arch: 'x64',
      totalMemBytes: 16 * GiB,
      probeGpu: () => ({ available: true, kind: 'directml', name: 'Intel UHD Graphics' }),
    });
    assert.equal(winDmlOnly.recommendedBackend, 'onnx');

    // 6. Linux arm64 GB10 (128 GB) -> onnx (no upstream v0.9.8 arm64 prebuilt)
    const gb10 = detectVoiceCapabilities({
      platform: 'linux',
      arch: 'arm64',
      totalMemBytes: 128 * GiB,
      probeGpu: () => ({ available: true, kind: 'cuda', name: 'NVIDIA GB10' }),
    });
    assert.equal(gb10.recommendedBackend, 'onnx');
    assert.equal(gb10.ramProfile, 'high');
  });

  test('Windows & Linux GPU parsers exclude software adapters and identify hardware GPUs', () => {
    assert.equal(parseWindowsGpuNames('Name\r\nMicrosoft Basic Render Driver\r\nNVIDIA GeForce RTX 3060\r\n'), 'NVIDIA GeForce RTX 3060');
    assert.equal(parseWindowsGpuNames('Name\r\nMicrosoft Basic Display Adapter\r\nVMware SVGA 3D\r\n'), null);

    const vkSw = `
GPU0:
\tdeviceType = PHYSICAL_DEVICE_TYPE_CPU
\tdeviceName = llvmpipe (LLVM 19.1.0, 256 bits)
`;
    assert.equal(parseLinuxVulkanSummary(vkSw), null);

    const vkHw = `
GPU0:
\tdeviceType = PHYSICAL_DEVICE_TYPE_CPU
\tdeviceName = llvmpipe
GPU1:
\tdeviceType = PHYSICAL_DEVICE_TYPE_DISCRETE_GPU
\tdeviceName = NVIDIA GeForce RTX 4090
`;
    assert.equal(parseLinuxVulkanSummary(vkHw), 'NVIDIA GeForce RTX 4090');
  });

  test('resolveAutoBackend routes audio.cpp-supported models to audiocpp and ONNX-only models to onnx on Apple Silicon 16 GB', () => {
    const mac16 = detectVoiceCapabilities({
      platform: 'darwin',
      arch: 'arm64',
      totalMemBytes: 16 * GiB,
      probeGpu: () => ({ available: true, kind: 'metal', name: 'Apple Silicon Metal' }),
    });

    // Supported by audio.cpp -> audiocpp
    for (const [model, kind] of [
      ['auto', 'asr'],
      ['cohere-transcribe-2-nano', 'asr'],
      ['moonshine-tiny', 'asr'],
      ['whisper-base', 'asr'],
      ['supertonic-3', 'tts'],
      ['zonos3-mini', 'tts'],
      ['kokoro', 'tts'],
    ] as const) {
      assert.equal(isAudioCppSupportedModel(model, kind), true, `${model} should be audio.cpp-supported`);
      const r = resolveAutoBackend({ preference: 'auto', caps: mac16, model, kind });
      assert.equal(r.backend, 'audiocpp', `auto on Mac 16 GB should route ${model} to audiocpp`);
    }

    // ONNX-only models -> seamlessly route to onnx!
    for (const [model, kind] of [
      ['parakeet-110m', 'asr'],
      ['rumble-2-flash', 'asr'],
      ['kitten-nano', 'tts'],
    ] as const) {
      assert.equal(isAudioCppSupportedModel(model, kind), false, `${model} is ONNX-only`);
      const r = resolveAutoBackend({ preference: 'auto', caps: mac16, model, kind });
      assert.equal(r.backend, 'onnx', `auto on Mac 16 GB must route ONNX-only ${model} to onnx`);
      assert.equal(r.fallbackFrom, 'audiocpp');
    }

    // Explicit manual overrides always win
    assert.equal(resolveAutoBackend({ preference: 'onnx', caps: mac16, model: 'supertonic-3', kind: 'tts' }).backend, 'onnx');
    assert.equal(resolveAutoBackend({ preference: 'audiocpp', caps: mac16, model: 'supertonic-3', kind: 'tts' }).backend, 'audiocpp');

    // Runtime audioCppFailed flag under auto falls back to onnx
    const failed = resolveAutoBackend({ preference: 'auto', caps: mac16, model: 'supertonic-3', kind: 'tts', audioCppFailed: true });
    assert.equal(failed.backend, 'onnx');
    assert.equal(failed.fallbackFrom, 'audiocpp');
  });

  test('VoiceHost under auto transparently falls back from failing audio.cpp to onnx and routes ONNX-only models directly to onnx', async () => {
    const mac16 = detectVoiceCapabilities({
      platform: 'darwin',
      arch: 'arm64',
      totalMemBytes: 16 * GiB,
      probeGpu: () => ({ available: true, kind: 'metal', name: 'Apple Silicon Metal' }),
    });

    const calls: string[] = [];
    let acppFail = false;

    const makeMock = (id: 'onnx' | 'audiocpp'): VoiceBackend => {
      let running = false;
      return {
        id,
        label: id,
        version: 'test',
        isInstalled: () => true,
        isRunning: () => running,
        pid: () => (running ? (id === 'onnx' ? 1111 : 2222) : null),
        url: () => 'http://127.0.0.1:0',
        start: async () => {
          if (id === 'audiocpp' && acppFail) throw new Error('audiocpp Metal pipeline init failed');
          running = true;
        },
        health: async () => ({
          ok: true,
          running,
          backend: id,
          version: 'test',
          pid: running ? (id === 'onnx' ? 1111 : 2222) : null,
          rssMb: 50,
          ep: id === 'audiocpp' ? 'metal' : 'cpu',
          ramProfile: 'high',
          loaded: [],
          idleExitInS: 600,
        }),
        models: async () => [],
        voices: async () => ({ voices: [], default: null }),
        transcribe: async (req) => {
          calls.push(`${id}:asr:${req.model}`);
          return { text: `heard by ${id}`, ms: 5, model: req.model, ep: id === 'audiocpp' ? 'metal' : 'cpu' };
        },
        tts: async (req) => {
          if (id === 'audiocpp' && acppFail) throw new Error('audiocpp Metal crash');
          calls.push(`${id}:tts:${req.model}`);
          return { audio: Buffer.from('RIFF....WAVE'), type: 'audio/wav', ms: 5, model: req.model, ep: id === 'audiocpp' ? 'metal' : 'cpu' };
        },
        warmup: async () => ({ ok: true, loaded: [], rssMb: 50 }),
        unload: async () => ({ ok: true, unloaded: [], rssMb: 40 }),
        stop: async () => {
          running = false;
        },
        stopSync: () => {
          running = false;
        },
      };
    };

    const host = new VoiceHost({
      softIdleMs: 60_000,
      hardIdleMs: 120_000,
      detectCaps: () => mac16,
    });
    host.registerBackend(makeMock('onnx'));
    host.registerBackend(makeMock('audiocpp'));

    // 1. supertonic-3 under auto on Mac 16 GB -> uses audiocpp
    const r1 = await host.tts({ text: 'Hello Metal', model: 'supertonic-3' }, 'auto');
    assert.equal(r1.ep, 'metal');

    // 2. parakeet-110m (ONNX-only) under auto on Mac 16 GB -> routes straight to onnx
    const r2 = await host.transcribe({ audio: Buffer.from('RIFF....WAVE'), mime: 'audio/wav', ext: 'wav', model: 'parakeet-110m' }, 'auto');
    assert.equal(r2.text, 'heard by onnx');

    // 3. audio.cpp runtime failure under auto -> transparent fallback to onnx!
    acppFail = true;
    const r3 = await host.tts({ text: 'Recover via ONNX', model: 'supertonic-3' }, 'auto');
    assert.equal(r3.ep, 'cpu');
    assert.deepEqual(calls, ['audiocpp:tts:supertonic-3', 'onnx:asr:parakeet-110m', 'onnx:tts:supertonic-3']);

    await host.stop();
  });
});
