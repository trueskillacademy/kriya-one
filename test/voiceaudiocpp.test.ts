import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import {
  AUDIOCPP_MODELS,
  AudioCppVoiceBackend,
  resolveAudioCppHwBackend,
  resolveAudioCppModel,
} from '../server/voicebackends/audiocpp.ts';
import { VoiceHost } from '../server/voicehost.ts';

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
    const model = String(form.get('model') || '');
    const language = String(form.get('language') || '');
    const prompt = String(form.get('prompt') || '');
    loaded.add(model);
    log({ route: '/v1/audio/transcriptions', model, language, prompt, backend });
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ text: 'audiocpp heard ' + model }));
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
});
