import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { config } from '../server/config.ts';
import { startVoiceDaemon } from '../server/voicedaemon/server.ts';
import { encodeWav } from '../server/voicedaemon/wav.ts';
import { VoiceHost, type VoiceBackend, type VoiceBackendStartOptions, type VoiceCapabilities } from '../server/voicehost.ts';

// NAT-VOICEDISP1: "Session already disposed" while transcribing. The voice daemon freed its ONNX sessions, and the
// voice host stopped the daemon, while a request was still using them.

const wav = encodeWav(new Float32Array(16000).fill(0.1), 16000);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await sleep(10);
  }
};
const DISPOSED = 'voicedaemon transcribe failed (500): {"error":"Session already disposed"}';

describe('NAT-VOICEDISP1: the daemon', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-disp-daemon-'));
  const prev = { mock: process.env.KRIYA_VOICE_MOCK, ms: process.env.KRIYA_VOICE_MOCK_ASR_MS };
  before(() => void (process.env.KRIYA_VOICE_MOCK = '1'));
  after(() => {
    for (const [k, v] of [['KRIYA_VOICE_MOCK', prev.mock], ['KRIYA_VOICE_MOCK_ASR_MS', prev.ms]] as const) v === undefined ? delete process.env[k] : (process.env[k] = v);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const start = (env: Record<string, string> = {}) =>
    startVoiceDaemon({ port: 0, token: '', modelsDir: path.join(tmp, 'm'), runtimeDir: path.join(tmp, 'r'), env: { ...process.env, KRIYA_VOICE_RAM_GB: '16', ...env } });
  const hear = async (base: string) => {
    const r = await fetch(`${base}/v1/transcribe?model=moonshine-tiny`, { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: new Uint8Array(wav) });
    return { status: r.status, body: (await r.json()) as { text?: string; error?: string } };
  };

  test('closing waits for running and queued transcriptions, then frees the sessions', async () => {
    process.env.KRIYA_VOICE_MOCK_ASR_MS = '250';
    const d = await start();
    const base = `http://127.0.0.1:${d.port}`;
    const running = [hear(base), hear(base), hear(base)];
    await sleep(120);
    await d.close();
    for (const r of await Promise.all(running)) {
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.match(r.body.text ?? '', /mock transcript/);
    }
    assert.deepEqual(d.runtime.loadedKeys(), [], 'the sessions are freed at the end');
  });

  test('a stuck transcription does not hold the shutdown for ever, and its session is not freed under it', async () => {
    process.env.KRIYA_VOICE_MOCK_ASR_MS = '20000';
    const d = await start({ KRIYA_VOICE_STOP_WAIT_MS: '300' });
    const stuck = hear(`http://127.0.0.1:${d.port}`).catch((e) => e as Error);
    await until(() => d.runtime.loadedKeys().length === 1);
    const t0 = Date.now();
    await d.close();
    assert.ok(Date.now() - t0 < 2500, `closed after ${Date.now() - t0} ms`);
    assert.deepEqual(d.runtime.loadedKeys(), ['asr:moonshine-tiny'], 'in use: left to the process exit');
    assert.ok((await stuck) instanceof Error, 'its connection is closed');
  });
});

describe('NAT-VOICEDISP1: the voice host', () => {
  const caps: VoiceCapabilities = { os: 'darwin', arch: 'arm64', ramGb: 16, ramProfile: 'high', gpu: { available: true, kind: 'metal', name: 'Metal' }, recommendedBackend: 'audiocpp', reason: 'test' };
  const prevNative = config.nativeVoice;
  before(() => void (config.nativeVoice = null));
  after(() => void (config.nativeVoice = prevNative));

  /** A backend whose requests take `ms`, and fail with the founder's error when it is stopped under them. */
  function fake(id: 'onnx' | 'audiocpp', o: { ms?: number; fail?: (n: number) => Error | null } = {}) {
    const s = { running: false, active: 0, calls: 0, stops: 0, stoppedBusy: 0, unloads: 0, starts: [] as VoiceBackendStartOptions[], gen: 0 };
    const work = async () => {
      const n = ++s.calls;
      const gen = s.gen;
      s.active++;
      try {
        await sleep(o.ms ?? 100);
        if (s.gen !== gen) throw Object.assign(new Error(DISPOSED), { status: 500 });
        const e = o.fail?.(n);
        if (e) throw e;
      } finally {
        s.active--;
      }
    };
    const down = () => {
      if (!s.running) return;
      if (s.active) s.stoppedBusy++;
      s.stops++;
      s.gen++;
      s.running = false;
    };
    const b: VoiceBackend = {
      id, label: id, version: 't',
      isInstalled: () => true, isRunning: () => s.running, pid: () => (s.running ? 1 : null), url: () => '',
      start: async (x) => { await sleep(5); s.starts.push(x); s.running = true; },
      health: async () => ({ ok: true, running: s.running, backend: id, version: 't', pid: 1, rssMb: 1, ep: 'cpu', ramProfile: 'high', loaded: [], idleExitInS: 1 }),
      models: async () => [], voices: async () => ({ voices: [], default: null }),
      transcribe: async () => (await work(), { text: `heard by ${id}`, ms: 1 }),
      tts: async () => (await work(), { audio: wav, type: 'audio/wav', ms: 1 }),
      warmup: async () => ({ ok: true, loaded: [], rssMb: 1 }),
      unload: async () => (s.unloads++, { ok: true, unloaded: [], rssMb: 1 }),
      stop: async () => down(), stopSync: down,
    };
    return { b, s };
  }
  const make = (onnx: VoiceBackend, acpp: VoiceBackend, stopWaitMs = 3000) => {
    const h = new VoiceHost({ softIdleMs: 60_000, hardIdleMs: 120_000, stopWaitMs, detectCaps: () => caps, probeCpu: () => ({ arch: 'arm64', name: 't', avx: null, avx2: null }) as never });
    h.registerBackend(onnx);
    h.registerBackend(acpp);
    return h;
  };
  const say = { audio: wav, mime: 'audio/wav', ext: 'wav', model: 'moonshine-tiny' };

  test('switching the backend lets the running transcriptions finish first', async () => {
    const onnx = fake('onnx', { ms: 200 });
    const acpp = fake('audiocpp', { ms: 20 });
    const h = make(onnx.b, acpp.b);
    const a = [h.transcribe(say, 'onnx'), h.transcribe(say, 'onnx')];
    await until(() => onnx.s.active === 2);
    assert.equal((await h.transcribe(say, 'audiocpp')).text, 'heard by audiocpp');
    for (const r of await Promise.all(a)) assert.equal(r.text, 'heard by onnx');
    await until(() => !onnx.s.running);
    assert.equal(onnx.s.stoppedBusy, 0, 'never stopped under a request');
    assert.equal(onnx.s.calls, 2, 'no request ran twice');
    await h.stop();
  });

  test('the backend setting changed while a transcription runs', async () => {
    const onnx = fake('onnx', { ms: 200 });
    const acpp = fake('audiocpp');
    const h = make(onnx.b, acpp.b);
    h.setActiveBackend('onnx');
    const a = h.transcribe(say, 'onnx');
    await until(() => onnx.s.active === 1);
    h.setActiveBackend('audiocpp');
    assert.equal((await a).text, 'heard by onnx');
    await until(() => !onnx.s.running);
    assert.equal(onnx.s.stoppedBusy, 0);
    await h.stop();
  });

  test('stop() waits for running requests; a request that comes meanwhile gets a fresh start', async () => {
    const onnx = fake('onnx', { ms: 200 });
    const h = make(onnx.b, fake('audiocpp').b);
    const a = h.transcribe(say, 'onnx');
    await until(() => onnx.s.active === 1);
    const stopped = h.stop();
    const late = h.transcribe(say, 'onnx');
    assert.equal((await a).text, 'heard by onnx');
    await stopped;
    assert.equal((await late).text, 'heard by onnx');
    assert.equal(onnx.s.stoppedBusy, 0);
    assert.equal(onnx.s.starts.length, 2);
    await h.stop();
  });

  test('a stuck request does not block stop() for ever', async () => {
    const onnx = fake('onnx', { ms: 4000 });
    const h = make(onnx.b, fake('audiocpp').b, 200);
    const a = h.transcribe(say, 'onnx').catch((e) => e as Error);
    await until(() => onnx.s.active === 1);
    const t0 = Date.now();
    await h.stop();
    assert.ok(Date.now() - t0 < 1500, `stopped after ${Date.now() - t0} ms`);
    assert.equal(onnx.s.running, false);
    await a;
    await h.stop();
  });

  test('"Session already disposed" is retried once, not twice, and not as a graphics problem', async () => {
    const once = fake('onnx', { ms: 5, fail: (n) => (n === 1 ? new Error(DISPOSED) : null) });
    const h = make(once.b, fake('audiocpp').b);
    assert.equal((await h.transcribe(say, 'onnx')).text, 'heard by onnx');
    assert.equal(once.s.calls, 2);
    assert.equal(once.s.unloads, 1, 'the freed session is dropped before the retry');
    assert.equal(h.isForcedCpu('onnx'), false);
    await h.stop();

    const always = fake('onnx', { ms: 5, fail: () => new Error(DISPOSED) });
    const h2 = make(always.b, fake('audiocpp').b);
    await assert.rejects(h2.transcribe(say, 'onnx'), /Session already disposed/);
    assert.equal(always.s.calls, 2);
    await h2.stop();
  });

  test('no processor retry when the engine already runs on the processor; several crashed requests are all retried', async () => {
    config.nativeVoice = null;
    // Whisper / Moonshine (quantized) run on the processor on a Mac: "fetch failed" there is not a graphics crash.
    const cpu = fake('onnx', { ms: 5, fail: () => new Error('fetch failed') });
    const h = make(cpu.b, fake('audiocpp').b);
    await assert.rejects(h.transcribe(say, 'onnx'), /fetch failed/);
    assert.equal(cpu.s.calls, 1);
    assert.equal(h.isForcedCpu('onnx'), false);
    await h.stop();

    // A named graphics failure still moves to the processor: every request it hit, with one restart.
    const gpu = fake('onnx', { ms: 20, fail: (n) => (n <= 3 ? new Error('DXGI_ERROR_DEVICE_REMOVED') : null) });
    const h2 = make(gpu.b, fake('audiocpp').b);
    const rs = await Promise.all([1, 2, 3].map(() => h2.tts({ text: 'x', model: 'supertonic-3' }, 'onnx')));
    assert.equal(rs.length, 3);
    assert.equal(gpu.s.starts.length, 2);
    assert.equal(gpu.s.starts[1]!.forceCpu, true);
    assert.equal(gpu.s.stoppedBusy, 0);
    await h2.stop();
  });
});

describe('NAT-VOICEDISP1: the real daemon process', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-disp-host-'));
  const prev = process.env.KRIYA_VOICE_MOCK;
  before(() => void (process.env.KRIYA_VOICE_MOCK = '1'));
  after(() => {
    prev === undefined ? delete process.env.KRIYA_VOICE_MOCK : (process.env.KRIYA_VOICE_MOCK = prev);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const make = (ms: string) =>
    new VoiceHost({ engineRoot: () => path.join(tmp, 'e'), modelsDir: () => path.join(tmp, 'm'), runtimeDir: () => path.join(tmp, 'r'), crashFile: () => path.join(tmp, 'crash.json'), unavailableFile: () => path.join(tmp, 'un.json'), env: { KRIYA_VOICE_MOCK: '1', KRIYA_VOICE_MOCK_ASR_MS: ms } });
  const say = { audio: wav, mime: 'audio/wav', ext: 'wav', model: 'moonshine-tiny' };

  test('SIGTERM during a transcription (Kriya exits): the daemon finishes it, then exits', async () => {
    const h = make('500');
    const b = await h.ensureRunning('onnx');
    const pid = b.pid()!;
    const a = b.transcribe(say);
    await sleep(200);
    process.kill(pid, 'SIGTERM');
    assert.match((await a).text, /mock transcript/);
    await until(() => !b.isRunning());
    await h.stop();
  });

  test('the engine crashes under several transcriptions: each says so, and the next one works', async () => {
    const h = make('500');
    await h.ensureRunning('onnx');
    const pid = h.getBackend('onnx').pid()!;
    const a = Promise.allSettled([h.transcribe(say, 'onnx'), h.transcribe(say, 'onnx')]);
    await sleep(200);
    process.kill(pid, 'SIGKILL');
    for (const r of await a) {
      assert.equal(r.status, 'rejected');
      assert.match(String((r as PromiseRejectedResult).reason.message), /voice engine stopped/);
    }
    assert.match((await h.transcribe(say, 'onnx')).text, /mock transcript/);
    await h.stop();
  });
});
