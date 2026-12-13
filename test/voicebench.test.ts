import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { runBench } from '../server/voicedaemon/bench.ts';
import { buildBenchModel, REF_FLOPS, REF_WEIGHT_BYTES } from '../server/voicedaemon/benchmodel.ts';
import { BENCH_BUDGET_MS, BENCH_KILL_MS, spawnBench, VoiceBenchmark, type BenchRunArgs } from '../server/voicebench.ts';
import { onnxNodeModulesDir, voiceEngineRoot } from '../server/voiceengineinstall.ts';
import type { HardwareInfo } from '../server/voicehw.ts';

// NAT-VOX2: the voice micro-benchmark: its fixed workload, its budget, and when it runs (never while voice is in use).

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'voicebench-'));

test('the workload is fixed: the same ONNX bytes on every computer, ~0.63 GFLOP and ~12.6 MB of weights a run', () => {
  const a = buildBenchModel();
  const b = buildBenchModel();
  assert.deepEqual(crypto.createHash('sha256').update(a).digest('hex'), crypto.createHash('sha256').update(b).digest('hex'));
  assert.equal(REF_FLOPS, 629_145_600);
  assert.equal(REF_WEIGHT_BYTES, 12_582_912);
  assert.ok(a.length > REF_WEIGHT_BYTES && a.length < REF_WEIGHT_BYTES + 4096);
});

/** A stand-in for onnxruntime-node: each run takes `ms` (per provider); a provider in `broken` fails to load. */
function fakeOrt(ms: Record<string, number>, broken: string[] = []) {
  const sessions: { ep: string; threads: number }[] = [];
  return {
    sessions,
    Tensor: class {
      constructor(..._a: unknown[]) {}
    },
    InferenceSession: {
      async create(_m: Uint8Array, o: { executionProviders: string[]; intraOpNumThreads: number }) {
        const ep = o.executionProviders[0]!;
        if (broken.includes(ep)) throw new Error(`no available backend found. ERR: [${ep}] backend not found.`);
        sessions.push({ ep, threads: o.intraOpNumThreads });
        const per = (ms[ep] ?? 1) * (ep === 'cpu' && o.intraOpNumThreads === 1 ? 3 : 1);
        return { run: () => new Promise((ok) => setTimeout(() => ok({}), per)), release: async () => {} };
      },
    },
  };
}

test('runBench: each provider at the daemon’s threads, the CPU on one thread too; a provider that fails says why', async () => {
  const ort = fakeOrt({ cpu: 4, dml: 2 }, ['cuda']);
  const r = await runBench(ort, { providers: ['dml', 'cuda', 'cpu'], threads: 4, budgetMs: 2000, perRunMs: 100 });
  assert.equal(r.ok, true);
  assert.deepEqual(ort.sessions.map((s) => `${s.ep}/${s.threads}`), ['dml/4', 'cpu/4', 'cpu/1']);
  assert.ok(r.providers.dml!.refRtf! < r.providers.cpu!.refRtf!);
  assert.ok(r.providers.cpu!.refRtf1! > r.providers.cpu!.refRtf!);
  assert.equal(r.providers.cuda!.ok, false);
  assert.match(r.providers.cuda!.error!, /backend not found/);
  assert.ok(r.providers.cpu!.runs! >= 5);
});

test('runBench keeps its budget: a slow computer gets 5 runs and stops, it never runs on for long', async () => {
  const t0 = Date.now();
  const r = await runBench(fakeOrt({ cpu: 60 }), { providers: ['cpu'], threads: 2, budgetMs: 300, perRunMs: 1500 });
  const took = Date.now() - t0;
  assert.equal(r.ok, true);
  assert.equal(r.providers.cpu!.runs, 5);
  assert.ok(took < 1500, `${took} ms`);
});

test('runBench stops at its memory limit (a 3.5 GB computer is never pushed)', async () => {
  const r = await runBench(fakeOrt({ cpu: 5 }), { providers: ['cpu', 'dml'], threads: 2, budgetMs: 2000, maxRssMb: -1 });
  assert.match(r.stopped ?? '', /memory over -1 MB/);
  assert.equal(r.providers.dml?.ok, false);
});

test('the limits: ≤ 6 s of measuring, the child killed at 10 s', () => {
  assert.ok(BENCH_BUDGET_MS <= 6000);
  assert.equal(BENCH_KILL_MS, 10_000);
});

const HW: HardwareInfo = { os: 'linux', arch: 'arm64', ramGb: 121.7, freeRamGb: 76.8, cpu: { model: '10× Cortex-X925 + 10× Cortex-A725', cores: 20, threads: 20, isa: ['neon'], isaKnown: true }, gpus: [], gpu: null, providers: ['cpu'], notes: [] };
const OUT = { ok: true, providers: { cpu: { ok: true, refRtf: 0.00107, refRtf1: 0.00513, gflops: 590, runs: 200, sessionMs: 27 } }, threads: 6, baseRssMb: 85, peakRssMb: 171, ms: 1326 };

function bench(over: Partial<ConstructorParameters<typeof VoiceBenchmark>[0]> = {}) {
  const dir = tmp();
  const calls: BenchRunArgs[] = [];
  let busy = false;
  const b = new VoiceBenchmark({
    stateFile: () => path.join(dir, 'voice-bench.json'),
    engineRoot: () => dir,
    busy: () => busy,
    engineInstalled: () => true,
    probe: () => HW,
    spawn: async (a) => (calls.push(a), OUT),
    env: {},
    now: () => new Date('2026-12-12T12:00:00Z'),
    ...over,
  });
  return { b, dir, calls, setBusy: (v: boolean) => (busy = v) };
}

test('VoiceBenchmark: a run tests the providers at the daemon’s threads, keeps the result, and the choice follows it', async () => {
  const { b, dir, calls } = bench();
  assert.equal(b.selection().rule, 'table');
  const r = await b.run();
  assert.equal(r.ok, true);
  assert.deepEqual(calls, [{ providers: ['cpu'], threads: 6, budgetMs: BENCH_BUDGET_MS, maxRssMb: 200 }]);
  assert.equal(r.selection.rule, 'measured');
  assert.deepEqual([r.selection.asr, r.selection.tts], ['fluid-speech-mini', 'supertonic-3']);
  assert.equal(r.changed, true);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'voice-bench.json'), 'utf8'));
  assert.equal(saved.bench.providers.cpu.refRtf1, 0.00513);
  assert.equal(saved.bench.at, '2026-12-12T12:00:00.000Z');
});

test('VoiceBenchmark never runs while voice is in use (VOX1’s lease), unless the setup itself asks', async () => {
  const { b, calls, setBusy } = bench();
  setBusy(true);
  const r = await b.run();
  assert.equal(r.ok, false);
  assert.equal(r.skipped, 'voice is in use: try again when it is quiet');
  assert.equal(calls.length, 0);
  assert.equal((await b.run({ fromSetup: true })).ok, true);
});

test('VoiceBenchmark: off with KRIYA_VOICE_BENCH=0, and nothing to run without the engine', async () => {
  assert.equal((await bench({ env: { KRIYA_VOICE_BENCH: '0' } }).b.run()).skipped, 'the test is turned off (KRIYA_VOICE_BENCH=0)');
  assert.equal((await bench({ engineInstalled: () => false }).b.run()).skipped, 'the voice engine is not installed yet');
});

test('VoiceBenchmark never runs where VOX3 keeps the native engine off (no AVX, or it crashed twice), not even from the setup', async () => {
  const why = 'This processor (Intel Celeron J1900) has no AVX: voice runs in the window.';
  const { b, calls } = bench({ nativeBlocked: () => why });
  assert.equal((await b.run()).skipped, why);
  assert.equal((await b.run({ fromSetup: true })).skipped, why);
  b.ensureOnce();
  assert.equal(calls.length, 0);
  assert.equal((await bench({ nativeBlocked: () => '' }).b.run()).ok, true);
});

test('VoiceBenchmark: two asks at once run one test; a result from other hardware is not used', async () => {
  const { b, calls, dir } = bench();
  const [x, y] = await Promise.all([b.run(), b.run()]);
  assert.equal(calls.length, 1);
  assert.equal(x, y);
  const other = new VoiceBenchmark({ stateFile: () => path.join(dir, 'voice-bench.json'), engineRoot: () => dir, busy: () => false, engineInstalled: () => true, probe: () => ({ ...HW, ramGb: 64 }), env: {} });
  assert.equal(other.lastBench(), null);
  assert.equal(other.selection().rule, 'table');
});

test('VoiceBenchmark: a failed test is not kept, and says why', async () => {
  const { b, dir } = bench({ spawn: async () => ({ ok: false, providers: {}, threads: 6, baseRssMb: 0, peakRssMb: 0, ms: 10_000, error: 'the test ran over 10 s and was stopped' }) });
  const r = await b.run();
  assert.equal(r.ok, false);
  assert.equal(r.skipped, 'the test ran over 10 s and was stopped');
  assert.equal(fs.existsSync(path.join(dir, 'voice-bench.json')), false);
  assert.equal(b.view().skipped, 'the test ran over 10 s and was stopped');
});

test('VoiceBenchmark.ensureOnce: one background run for an install never tested, none after', async () => {
  const { b, calls } = bench();
  b.ensureOnce();
  b.ensureOnce();
  await new Promise((ok) => setTimeout(ok, 20));
  b.ensureOnce();
  assert.equal(calls.length, 1);
});

// The real thing, where the voice engine is installed (KRIYA_VOICE_ENGINE_DIR, as the daemon finds it): spawns
// server/voicedaemon/bench.ts on onnxruntime-node and checks the result is a real measurement within the limits.
const engineRoot = voiceEngineRoot();
const hasOrt = fs.existsSync(path.join(onnxNodeModulesDir(engineRoot), 'onnxruntime-node', 'package.json'));
test('spawnBench on the installed ONNX Runtime: a real measurement, in time and in memory', { skip: hasOrt ? false : `no ONNX Runtime voice engine under ${engineRoot}` }, async () => {
  const t0 = Date.now();
  const r = await spawnBench({ providers: ['cpu'], threads: 2, budgetMs: BENCH_BUDGET_MS, maxRssMb: 200 }, engineRoot);
  const took = Date.now() - t0;
  assert.equal(r.ok, true, r.error);
  const cpu = r.providers.cpu!;
  assert.ok(cpu.refRtf! > 0 && cpu.refRtf1! >= cpu.refRtf! * 0.8, JSON.stringify(cpu));
  assert.ok(r.peakRssMb - r.baseRssMb < 200, `${r.peakRssMb - r.baseRssMb} MB`);
  assert.ok(took < BENCH_KILL_MS, `${took} ms`);
});

// ---------------------------------------------------------------- wiring: the voice host and the daemon

test('the daemon runs the measured choice for "auto" (KRIYA_VOICE_AUTO_*), never on the low-RAM profile, never an unknown model', async () => {
  const { detectProfile, withAutoModels } = await import('../server/voicedaemon/runtime.ts');
  const { autoModelEnv } = await import('../server/voicehost.ts');
  const known = { asr: ['moonshine-tiny', 'fluid-speech-mini'], tts: ['kitten-nano', 'supertonic-3'] };
  const env = autoModelEnv({ asr: 'fluid-speech-mini', tts: 'supertonic-3' });
  const high = withAutoModels(detectProfile({}, 121.7 * 1024 ** 3, 20, 'linux', 'arm64'), env, known);
  assert.deepEqual([high.defaultAsr, high.defaultTts], ['fluid-speech-mini', 'supertonic-3']);
  const low = withAutoModels(detectProfile({}, 3.5 * 1024 ** 3, 4, 'win32', 'x64'), env, known);
  assert.deepEqual([low.defaultAsr, low.defaultTts], ['moonshine-tiny', 'kitten-nano']);
  const bad = withAutoModels(detectProfile({}, 16 * 1024 ** 3, 8, 'linux', 'x64'), { KRIYA_VOICE_AUTO_ASR: 'nope', KRIYA_VOICE_AUTO_TTS: '' }, known);
  assert.deepEqual([bad.defaultAsr, bad.defaultTts], ['parakeet-110m', 'supertonic-3']);
});

test('VoiceHost: "auto" is the benchmark’s choice (status, setup and the daemon’s start all use autoModels)', async () => {
  const { VoiceHost, resolveActiveVoiceModels } = await import('../server/voicehost.ts');
  const { b } = bench();
  const host = new VoiceHost({ benchmark: b, detectCaps: () => ({ os: 'linux', arch: 'arm64', ramGb: 121.7, ramProfile: 'high', gpu: { available: true, kind: 'cuda', name: 'NVIDIA GPU' }, recommendedBackend: 'onnx', reason: 'linux/arm64' }) });
  assert.deepEqual(host.autoModels(), { asr: 'parakeet-110m', tts: 'kitten-nano' }); // the table, before a test
  await b.run();
  assert.deepEqual(host.autoModels(), { asr: 'fluid-speech-mini', tts: 'supertonic-3' });
  assert.deepEqual(resolveActiveVoiceModels({}, host.capabilities(), host.autoModels()), { asr: 'fluid-speech-mini', tts: 'supertonic-3' });
});

test('oldwindows with the default settings: setup prepares Moonshine tiny + Kitten nano, not Supertonic 3 as 0.4.x did (VOX1 fixture)', async () => {
  const { NATIVE_VOICE_DEFAULTS } = await import('../server/one.ts');
  const { config } = await import('../server/config.ts');
  const { resolveActiveVoiceModels, VoiceHost } = await import('../server/voicehost.ts');
  // The real voice-autosetup.json from oldwindows (Windows 10, 3.5 GB): 'auto' never reached the speaking model.
  const real = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'oldwindows-vox1', 'voice-autosetup.json'), 'utf8'));
  assert.deepEqual(real.models, { asr: 'moonshine-tiny', tts: 'supertonic-3' });
  assert.equal(NATIVE_VOICE_DEFAULTS.tts, 'auto');
  const was = config.nativeVoice;
  config.nativeVoice = { ...NATIVE_VOICE_DEFAULTS };
  try {
    const caps = { os: 'win32' as const, arch: 'x64', ramGb: 3.5, ramProfile: 'low' as const, gpu: { available: true, kind: 'directml' as const, name: 'Intel(R) HD Graphics' }, recommendedBackend: 'onnx' as const, reason: '3.5 GB low-RAM mode' };
    const host = new VoiceHost({ detectCaps: () => caps });
    assert.deepEqual(resolveActiveVoiceModels({}, caps, host.autoModels()), { asr: 'moonshine-tiny', tts: 'kitten-nano' });
  } finally {
    config.nativeVoice = was;
  }
});
