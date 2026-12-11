import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import {
  AUDIOCPP_MODELS,
  AudioCppVoiceBackend,
  ensureAudioCppWav,
  findLocalGguf,
  isWavBuffer,
  resolveAudioCppHwBackend,
  resolveAudioCppModel,
} from '../server/voicebackends/audiocpp.ts';
import { encodeWav as encodeServerWav, parseWav } from '../server/voicedaemon/wav.ts';
import { VoiceHost, detectVoiceCapabilities, type VoiceBackend } from '../server/voicehost.ts';
// @ts-ignore browser ESM helper imported directly for Node unit tests
import { audioBufferToMono, blobToWav16k, currentVoiceEngine, voiceStatusSeen } from '../web/voice.js';

// Fake audiocpp_server script (Node.js) implementing 0xShug0/audio.cpp v0.9.8's exact loopback HTTP API:
//   GET  /health
//   GET  /v1/models
//   POST /v1/audio/transcriptions
//   POST /v1/audio/speech
//   POST /v1/tasks/unload_all_models
const FAKE_AUDIOCPP_SERVER = `
import http from 'node:http';
import fs from 'node:fs';

const args = process.argv.slice(2);
const arg = (k, def = '') => {
  const i = args.indexOf(k);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const host = arg('--host', '127.0.0.1');
const port = Number(arg('--port', '0'));
const backend = arg('--backend', 'cpu');
const modelsRoot = arg('--models-root', '');
const logFile = arg('--log-file', '');

const loaded = new Set();
const log = (ev) => {
  if (logFile) fs.appendFileSync(logFile, JSON.stringify(ev) + '\\n');
};

function makeSilentWav(seconds = 0.25, rate = 24000) {
  const n = Math.round(seconds * rate);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  return b;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://' + host);
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);

  if (url.pathname === '/health' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ status: 'ok', backend, modelsRoot, loaded_models: [...loaded] }));
  }
  if (url.pathname === '/v1/models' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({
      object: 'list',
      data: [
        { id: 'cohere-transcribe-2.0-nano-q8_0', kind: 'asr', loaded: loaded.has('cohere-transcribe-2.0-nano-q8_0') },
        { id: 'supertonic-3-f16', kind: 'tts', loaded: loaded.has('supertonic-3-f16') },
        { id: 'zonos3-mini-q4_0', kind: 'tts', loaded: loaded.has('zonos3-mini-q4_0') },
      ],
    }));
  }
  if (url.pathname === '/v1/audio/speech' && req.method === 'POST') {
    const j = JSON.parse(body.toString('utf8'));
    loaded.add(j.model);
    log({ route: '/v1/audio/speech', model: j.model, input: j.input, voice: j.voice, backend });
    const wav = makeSilentWav();
    res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': String(wav.length) });
    return res.end(wav);
  }
  if (url.pathname === '/v1/audio/transcriptions' && req.method === 'POST') {
    const ct = req.headers['content-type'] || '';
    const r = new Request('http://127.0.0.1/t', { method: 'POST', headers: { 'content-type': ct }, body: new Uint8Array(body) });
    const form = await r.formData();
    const file = form.get('file');
    const fileBytes = file && typeof file !== 'string' ? Buffer.from(await file.arrayBuffer()) : Buffer.alloc(0);
    const fileName = file && typeof file !== 'string' ? file.name : '';
    if (fileBytes.length < 12 || fileBytes.toString('ascii', 0, 4) !== 'RIFF' || fileBytes.toString('ascii', 8, 12) !== 'WAVE') {
      res.writeHead(400, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'only WAV audio uploads are currently supported for transcription; MP3 support is planned', type: 'invalid_request_error' } }));
    }
    const model = String(form.get('model') || '');
    const language = String(form.get('language') || '');
    const prompt = String(form.get('prompt') || '');
    if (arg('--require-load', '') === '1' && !loaded.has(model)) {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'model not loaded: ' + model, type: 'invalid_request_error' } }));
    }
    loaded.add(model);
    log({ route: '/v1/audio/transcriptions', model, language, prompt, backend, fileName });
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ text: 'audiocpp heard ' + model }));
  }
  if (url.pathname === '/v1/tasks/load_model' && req.method === 'POST') {
    const j = JSON.parse(body.toString('utf8'));
    if (j.model && j.path && fs.existsSync(j.path)) {
      loaded.add(j.model);
      log({ route: '/v1/tasks/load_model', model: j.model, path: j.path });
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, model: j.model }));
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ error: { message: 'gguf not found' } }));
  }
  if (url.pathname === '/v1/tasks/unload_all_models' && req.method === 'POST') {
    const unloaded = [...loaded];
    loaded.clear();
    log({ route: '/v1/tasks/unload_all_models', unloaded });
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, unloaded }));
  }
  res.writeHead(404).end('not found');
});

server.listen(port, host);
const bye = () => server.close(() => process.exit(0));
process.on('SIGTERM', bye);
process.on('SIGINT', bye);
`;

describe('V2 Stage 2B audio.cpp backend plugin', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-v2-audiocpp-'));
  const fakeScript = path.join(tmp, 'fake-audiocpp-server.mjs');
  const logFile = path.join(tmp, 'calls.jsonl');
  fs.writeFileSync(fakeScript, FAKE_AUDIOCPP_SERVER, 'utf8');

  after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  test('model mapping and hardware backend selection match DESIGN.md Stage 2B spec', () => {
    assert.equal(resolveAudioCppModel('auto', 'asr'), 'cohere-transcribe-2.0-nano-q8_0');
    assert.equal(resolveAudioCppModel('auto', 'tts'), 'supertonic-3-f16');
    assert.equal(resolveAudioCppModel('zonos3-mini', 'tts'), 'zonos3-mini-q4_0');
    assert.equal(resolveAudioCppModel('moonshine-tiny', 'asr'), 'moonshine-streaming-tiny-q8_0');
    assert.ok(AUDIOCPP_MODELS['cohere-transcribe-2-nano']);
    assert.ok(AUDIOCPP_MODELS['zonos3-mini']);

    assert.equal(resolveAudioCppHwBackend(tmp, false, 'darwin', 'arm64'), 'metal');
    assert.equal(resolveAudioCppHwBackend(tmp, false, 'win32', 'x64'), 'vulkan');
    assert.equal(resolveAudioCppHwBackend(tmp, false, 'linux', 'x64'), 'vulkan');
    assert.equal(resolveAudioCppHwBackend(tmp, true, 'darwin', 'arm64'), 'cpu');
    assert.equal(resolveAudioCppHwBackend(tmp, false, 'linux', 'arm64'), 'cpu');
  });

  test('spawns audiocpp_server on loopback, maps TTS & ASR to OpenAI routes, unloads via /v1/tasks/unload_all_models, and exits to 0 MB on Tier-2 idle', async () => {
    const backend = new AudioCppVoiceBackend({
      binaryOverride: process.execPath,
      argsBuilder: ({ port, backend: hw, modelsRoot }) => [
        fakeScript,
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
        '--backend',
        hw,
        '--models-root',
        modelsRoot,
        '--log-file',
        logFile,
      ],
    });

    const host = new VoiceHost({
      engineRoot: () => path.join(tmp, 'engine'),
      modelsDir: () => path.join(tmp, 'voice-models'),
      runtimeDir: () => path.join(tmp, 'voice-runtime'),
      softIdleMs: 250,
      hardIdleMs: 650,
    });
    host.registerBackend(backend);

    try {
      // TTS: Supertonic-3 -> /v1/audio/speech (WAV)
      const tts = await host.tts({ text: 'Hello from audio.cpp', model: 'supertonic-3', voice: 'F1' }, 'audiocpp');
      assert.equal(tts.audio.toString('ascii', 0, 4), 'RIFF');
      assert.equal(tts.model, 'supertonic-3-f16');
      assert.equal(backend.isRunning(), true);
      const pid1 = backend.pid()!;

      // TTS: ZONOS3-Mini -> native GGML route
      const zonos = await host.tts({ text: 'Expressive native ZONOS3', model: 'zonos3-mini' }, 'audiocpp');
      assert.equal(zonos.model, 'zonos3-mini-q4_0');

      // ASR: Cohere Transcribe 2.0 Nano -> /v1/audio/transcriptions
      const asr = await host.transcribe(
        { audio: tts.audio, mime: 'audio/wav', ext: 'wav', model: 'cohere-transcribe-2-nano', language: 'en-IN', keywords: ['Kriya'] },
        'audiocpp',
      );
      assert.equal(asr.text, 'audiocpp heard cohere-transcribe-2.0-nano-q8_0');

      // Models & health
      const models = await host.models('audiocpp');
      assert.ok(models.some((m) => m.id === 'cohere-transcribe-2.0-nano-q8_0'));
      const h = await host.status('audiocpp');
      assert.equal(h.running, true);
      assert.ok(h.loaded.includes('cohere-transcribe-2.0-nano-q8_0'));

      // Explicit Tier-1 soft unload -> calls /v1/tasks/unload_all_models
      const un = await host.unload({ backend: 'audiocpp' });
      assert.equal(un.ok, true);
      const hUnloaded = await host.status('audiocpp');
      assert.deepEqual(hUnloaded.loaded, []);

      // Wait for Tier-2 hard idle exit (SIGTERM -> 0 MB RAM)
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline && backend.isRunning()) {
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.equal(backend.isRunning(), false, 'audiocpp_server must exit on Tier-2 idle');
      assert.equal((await host.status('audiocpp')).rssMb, 0);

      // Transparent respawn on next request
      const tts2 = await host.tts({ text: 'Respawned audiocpp', model: 'supertonic-3' }, 'audiocpp');
      assert.equal(tts2.audio.toString('ascii', 0, 4), 'RIFF');
      const pid2 = backend.pid()!;
      assert.ok(pid2 > 0 && pid2 !== pid1);

      // Verify exact HTTP calls logged by fake audiocpp_server
      const events = fs
        .readFileSync(logFile, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      assert.ok(events.some((e) => e.route === '/v1/audio/speech' && e.model === 'supertonic-3-f16'));
      assert.ok(events.some((e) => e.route === '/v1/audio/speech' && e.model === 'zonos3-mini-q4_0'));
      assert.ok(events.some((e) => e.route === '/v1/audio/transcriptions' && e.model === 'cohere-transcribe-2.0-nano-q8_0' && e.language === 'en'));
      assert.ok(events.some((e) => e.route === '/v1/tasks/unload_all_models'));
    } finally {
      await host.stop();
    }
  });

  test('web/voice.js browser WAV helper converts non-WAV blobs to 16 kHz mono WAV and falls back safely on decode error', async () => {
    voiceStatusSeen({ engine: 'native', maxTakeS: 1200 });
    assert.equal(currentVoiceEngine(), 'native');

    // Stereo 48 kHz fake AudioBuffer (0.5 s = 24000 samples per channel)
    const chL = new Float32Array(24000).fill(0.5);
    const chR = new Float32Array(24000).fill(-0.1);
    const fakeAudioBuf = {
      sampleRate: 48000,
      numberOfChannels: 2,
      getChannelData: (c: number) => (c === 0 ? chL : chR),
    };
    const mono = audioBufferToMono(fakeAudioBuf);
    assert.equal(mono.length, 24000);
    assert.ok(Math.abs(mono[0]! - 0.2) < 1e-5, 'stereo mixes down to (L+R)/2');

    // Non-WAV WebM blob -> decoded & encoded as 16 kHz mono 16-bit PCM WAV
    const webmBlob = new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 1, 2])], { type: 'audio/webm' });
    const wavBlob = await blobToWav16k(webmBlob, { decode: async () => fakeAudioBuf });
    assert.equal(wavBlob.type, 'audio/wav');
    const wavBuf = Buffer.from(await wavBlob.arrayBuffer());
    const parsed = parseWav(wavBuf);
    assert.ok(parsed, 'blobToWav16k must produce a valid RIFF/WAVE buffer');
    assert.equal(parsed.sampleRate, 16000);
    assert.equal(parsed.channels, 1);
    assert.equal(parsed.samples.length, 8000, '0.5 s at 16 kHz = 8000 samples');

    // Already-WAV blob is passed through without calling decode
    let decodedCalled = false;
    const same = await blobToWav16k(wavBlob, {
      decode: async () => {
        decodedCalled = true;
        return fakeAudioBuf;
      },
    });
    assert.equal(same, wavBlob);
    assert.equal(decodedCalled, false);

    // Decode failure gracefully falls back to original blob
    const fallback = await blobToWav16k(webmBlob, {
      decode: async () => {
        throw new Error('decodeAudioData failed');
      },
    });
    assert.equal(fallback, webmBlob);
  });

  test('server-side WAV defense rejects/converts non-WAV buffers before audiocpp_server ever sees raw WebM', async () => {
    const validWav = encodeServerWav(new Float32Array(1600).fill(0.1), 16000);
    assert.equal(isWavBuffer(validWav), true);
    assert.equal(await ensureAudioCppWav(validWav, 'audio/wav', 'wav'), validWav);

    const bogusWebm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02, 0x03]);
    assert.equal(isWavBuffer(bogusWebm), false);
    await assert.rejects(
      () => ensureAudioCppWav(bogusWebm, 'audio/webm', 'webm'),
      /could not decode|requires ffmpeg|unsupported/i,
    );

    // When ffmpeg is installed on this host, prove real WebM/Opus is transcoded cleanly to 16 kHz mono WAV!
    let hasFfmpeg = false;
    try {
      execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
      hasFfmpeg = true;
    } catch {}
    if (hasFfmpeg) {
      const wavIn = path.join(tmp, 'in.wav');
      const webmOut = path.join(tmp, 'in.webm');
      fs.writeFileSync(wavIn, validWav);
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', wavIn, '-c:a', 'libopus', webmOut], { stdio: 'ignore' });
      const realWebm = fs.readFileSync(webmOut);
      assert.equal(isWavBuffer(realWebm), false);
      const converted = await ensureAudioCppWav(realWebm, 'audio/webm', 'webm');
      assert.equal(isWavBuffer(converted), true);
      const dec = parseWav(converted);
      assert.ok(dec && dec.sampleRate === 16000 && dec.channels === 1);
    }
  });

  test('audiocpp loads local GGUF via /v1/tasks/load_model when present, and VoiceHost auto falls back to ONNX (auto-installing ONNX if needed) when GGUF is missing', async () => {
    const ggufDir = path.join(tmp, 'gguf-models');
    fs.mkdirSync(ggufDir, { recursive: true });
    const fakeGguf = path.join(ggufDir, 'moonshine-streaming-tiny-q8_0.gguf');
    fs.writeFileSync(fakeGguf, 'GGUF_FAKE');
    assert.equal(findLocalGguf(ggufDir, 'moonshine-streaming-tiny-q8_0'), fakeGguf);
    assert.equal(findLocalGguf(ggufDir, 'nonexistent-model'), null);

    // 1) Local GGUF exists -> audiocpp_server 404 triggers POST /v1/tasks/load_model and retry succeeds!
    const loadLog = path.join(tmp, 'load-calls.jsonl');
    const backendWithGguf = new AudioCppVoiceBackend({
      binaryOverride: process.execPath,
      argsBuilder: ({ port, backend: hw, modelsRoot }) => [
        fakeScript,
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
        '--backend',
        hw,
        '--models-root',
        modelsRoot,
        '--log-file',
        loadLog,
        '--require-load',
        '1',
      ],
    });
    const wav = encodeServerWav(new Float32Array(1600), 16000);
    try {
      await backendWithGguf.start({
        engineRoot: path.join(tmp, 'engine'),
        modelsDir: path.join(tmp, 'voice-models'),
        runtimeDir: path.join(tmp, 'voice-runtime'),
        ggufModelsDir: ggufDir,
        ep: 'auto',
      });
      const r = await backendWithGguf.transcribe({ audio: wav, mime: 'audio/wav', ext: 'wav', model: 'moonshine-tiny' });
      assert.equal(r.text, 'audiocpp heard moonshine-streaming-tiny-q8_0');
      const evs = fs.readFileSync(loadLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      assert.ok(evs.some((e) => e.route === '/v1/tasks/load_model' && e.model === 'moonshine-streaming-tiny-q8_0'));
    } finally {
      await backendWithGguf.stop();
    }

    // 2) Empty modelsRoot (no GGUF on disk) -> audiocpp returns 404 modelMissing -> VoiceHost under 'auto'
    //    auto-installs ONNX via ensureBackend and transparently falls back to ONNX Runtime on the first try!
    const emptyGgufDir = path.join(tmp, 'empty-gguf');
    fs.mkdirSync(emptyGgufDir, { recursive: true });
    const acppNoModels = new AudioCppVoiceBackend({
      binaryOverride: process.execPath,
      argsBuilder: ({ port, backend: hw }) => [
        fakeScript,
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
        '--backend',
        hw,
        '--models-root',
        emptyGgufDir,
        '--require-load',
        '1',
      ],
    });

    const mac16 = detectVoiceCapabilities({
      platform: 'darwin',
      arch: 'arm64',
      totalMemBytes: 16 * 1024 ** 3,
      probeGpu: () => ({ available: true, kind: 'metal', name: 'Apple Silicon Metal' }),
    });
    let onnxInstalled = false;
    let onnxRunning = false;
    let ensureCalls = 0;
    const mockOnnx: VoiceBackend = {
      id: 'onnx',
      label: 'ONNX Mock',
      version: 'test',
      isInstalled: () => onnxInstalled,
      isRunning: () => onnxRunning,
      pid: () => (onnxRunning ? 4321 : null),
      url: () => 'http://127.0.0.1:0',
      start: async () => {
        onnxRunning = true;
      },
      health: async () => ({ ok: true, running: onnxRunning, backend: 'onnx', version: 'test', pid: 4321, rssMb: 80, ep: 'cpu', ramProfile: 'high', loaded: [], idleExitInS: 600 }),
      models: async () => [],
      voices: async () => ({ voices: [], default: null }),
      transcribe: async (req) => ({ text: `onnx fallback heard ${req.model}`, ms: 12, model: req.model, ep: 'cpu' }),
      tts: async () => ({ audio: wav, type: 'audio/wav', ms: 10, ep: 'cpu' }),
      warmup: async () => ({ ok: true, loaded: [], rssMb: 80 }),
      unload: async () => ({ ok: true, unloaded: [], rssMb: 60 }),
      stop: async () => {
        onnxRunning = false;
      },
      stopSync: () => {
        onnxRunning = false;
      },
    };

    const host = new VoiceHost({
      engineRoot: () => path.join(tmp, 'engine-auto'),
      modelsDir: () => path.join(tmp, 'voice-models-auto'),
      runtimeDir: () => path.join(tmp, 'voice-runtime-auto'),
      detectCaps: () => mac16,
      ensureBackend: async (id) => {
        ensureCalls++;
        if (id === 'onnx') onnxInstalled = true;
      },
    });
    host.registerBackend(acppNoModels);
    host.registerBackend(mockOnnx);
    try {
      const r = await host.transcribe({ audio: wav, mime: 'audio/wav', ext: 'wav', model: 'moonshine-tiny' }, 'auto');
      assert.equal(r.text, 'onnx fallback heard moonshine-tiny');
      assert.equal(ensureCalls, 1, 'VoiceHost must auto-install ONNX when GGUF is missing under auto');
      assert.equal(acppNoModels.isRunning(), false, 'NAT-VOICE1: audio.cpp must NOT even be spawned when local GGUF is absent');
      assert.equal(host.activeBackendId('moonshine-tiny', 'asr'), 'onnx', 'subsequent auto calls stay on ONNX');
      assert.equal(host.shouldFallbackToBrowser(), false, 'successful ONNX fallback must reset consecutiveFailures');

      // NAT-VOICE1: as soon as the GGUF file IS downloaded locally, audio.cpp becomes automatically active again!
      const autoGgufDir = path.join(tmp, 'voice-models-gguf');
      fs.mkdirSync(autoGgufDir, { recursive: true });
      fs.writeFileSync(path.join(autoGgufDir, 'moonshine-streaming-tiny-q8_0.gguf'), 'GGUF_FAKE');
      assert.equal(host.activeBackendId('moonshine-tiny', 'asr'), 'audiocpp', 'downloading GGUF re-activates audio.cpp under auto');
      fs.rmSync(autoGgufDir, { recursive: true, force: true });

      // NAT-VOICE1: caller abort on native TTS never increments consecutiveFailures or trips browser fallback
      const ctl = new AbortController();
      ctl.abort();
      await assert.rejects(() => host.tts({ text: 'cancelled', model: 'kitten-nano', signal: ctl.signal }, 'auto'), /aborted/i);
      await assert.rejects(() => host.tts({ text: 'cancelled 2', model: 'kitten-nano', signal: ctl.signal }, 'auto'), /aborted/i);
      assert.equal(host.shouldFallbackToBrowser(), false, 'aborted TTS must not trigger browser fallback');
    } finally {
      await host.stop();
    }
  });
});
