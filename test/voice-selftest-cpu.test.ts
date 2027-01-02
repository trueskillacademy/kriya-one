// A new Windows with AMD graphics (2 Jan 2027): the voice set-up ended in "paused" because its self-test failed on the
// graphics path (DirectML), while a real sentence moved to the processor and was understood. The self-test moves too.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { detectVoiceCapabilities, VoiceHost, type VoiceBackend } from '../server/voicehost.ts';
import { tmpDir } from './harness.ts';

const DML = "voicedaemon transcribe failed (500): Non-zero status code returned while running Reshape node. onnxruntime\\core\\providers\\dml\\DmlExecutionProvider\\MLOperatorAuthorImpl.cpp(2680)";

function engine(fails: 'graphics' | 'always') {
  const starts: boolean[] = [];
  let running = false;
  const wav = Buffer.alloc(200);
  wav.write('RIFF');
  const b = {
    id: 'onnx', label: 'ONNX Runtime', version: 'v1.31.1', starts,
    isInstalled: () => true,
    isRunning: () => running,
    pid: () => (running ? 4242 : null),
    url: () => 'http://127.0.0.1:19999',
    start: async (o: { forceCpu?: boolean }) => void (starts.push(o.forceCpu === true), (running = true)),
    health: async () => ({ ok: true, running, backend: 'onnx', version: 'v1.31.1', pid: 4242, rssMb: 48, ep: 'auto', ramProfile: 'std', loaded: [], idleExitInS: 600 }),
    models: async () => [],
    voices: async () => ({ voices: [], default: null }),
    transcribe: async () => {
      if (fails === 'always' || !starts.at(-1)) throw Object.assign(new Error(DML), { status: 500 });
      return { text: 'Hello, this is a voice test.', ms: 10 };
    },
    tts: async () => ({ audio: wav, type: 'audio/wav', ms: 10 }),
    warmup: async () => ({ ok: true, loaded: [], rssMb: 48 }),
    unload: async () => ({ ok: true, unloaded: [], rssMb: 12 }),
    stop: async () => void (running = false),
    stopSync: () => void (running = false),
  };
  return b as unknown as VoiceBackend & { starts: boolean[] };
}
const caps = detectVoiceCapabilities({ platform: 'win32', arch: 'x64', totalMemBytes: 12 * 1024 ** 3, probeGpu: () => ({ available: false, kind: 'none', name: '' }) });
const setUp = async (fails: 'graphics' | 'always') => {
  const host = new VoiceHost({ detectCaps: () => caps, env: {}, softIdleMs: 60_000, hardIdleMs: 120_000 });
  const b = engine(fails);
  host.registerBackend(b);
  const st = await host.autoSetup({ runtime: 'native', stateFile: path.join(tmpDir('voice-selftest-'), 's.json'), runSelfTest: true, installBackend: async () => {} });
  await host.stop?.();
  return { st, starts: b.starts };
};

test('a self-test that fails on the graphics card is done again on the processor, and the set-up is ready', async () => {
  const { st, starts } = await setUp('graphics');
  assert.equal(st.state, 'ready', st.note);
  assert.equal(st.selfTest?.transcript, 'Hello, this is a voice test.');
  assert.deepEqual(starts, [false, true]);
});

test('a self-test that fails on the processor too is still told', async () => {
  const { st } = await setUp('always');
  assert.equal(st.state, 'error');
  assert.equal(st.selfTest?.ok, false);
});
