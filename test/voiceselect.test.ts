import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ASR_MODELS, TTS_MODELS } from '../web/browservoicelib.js';
import { detectProfile } from '../server/voicedaemon/runtime.ts';
import { probeHardware, type HardwareInfo, type ProbeIO } from '../server/voicehw.ts';
import { REVISIONS } from '../server/voicemodels.ts';
import { CATALOGUE, daemonThreads, memoryBudgetMb, predictRtf, RTF_LIMIT, selectVoiceModels, type BenchResult } from '../server/voiceselect.ts';

// NAT-VOX2: the voice model selector on the machines it has to get right. Hardware: test/fixtures/hw (README.md says
// what is recorded and what is written from real facts or public specs). Benchmarks: spark-master's is the real one
// (REPORT.md of the NAT-VOX2 job); the others are estimates, marked so, chosen to sit on the side of a threshold the
// test is about.

const FX = path.resolve(import.meta.dirname, 'fixtures', 'hw');
const GiB = 1024 ** 3;
function io(machine: string): ProbeIO {
  const f = (n: string) => (fs.existsSync(path.join(FX, machine, n)) ? fs.readFileSync(path.join(FX, machine, n), 'utf8') : null);
  return {
    run: (cmd) => (cmd === 'lscpu' ? f('lscpu.txt') : cmd === 'lspci' ? f('lspci.txt') : cmd === 'nvidia-smi' ? f('nvidia-smi.txt') : cmd === 'sysctl' ? f('sysctl.txt') : cmd === 'system_profiler' ? f('displays.txt') : /powershell/i.test(cmd) ? f('probe.json') : null),
    read: (p) => (p === '/proc/meminfo' ? f('meminfo.txt') : null),
    exists: () => false,
  };
}

const MACHINES = {
  oldwindows: () => probeHardware({ platform: 'win32', arch: 'x64', io: io('oldwindows'), totalMemBytes: 3670016 * 1024, freeMemBytes: 1048576 * 1024, cpuCount: 4 }),
  founderMac: () => probeHardware({ platform: 'darwin', arch: 'arm64', io: io('founder-mac'), totalMemBytes: 16 * GiB, freeMemBytes: 0.4 * GiB, cpuCount: 10 }),
  spark: () => probeHardware({ platform: 'linux', arch: 'arm64', io: io('spark-master'), totalMemBytes: 127600796 * 1024, freeMemBytes: 80496620 * 1024, cpuCount: 20 }),
  laptop8: () => probeHardware({ platform: 'win32', arch: 'x64', io: io('win-laptop-8gb'), totalMemBytes: 8183264 * 1024, freeMemBytes: 3145728 * 1024, cpuCount: 8 }),
  desktop32: () => probeHardware({ platform: 'win32', arch: 'x64', io: io('desktop-nvidia-32gb'), totalMemBytes: 33470600 * 1024, freeMemBytes: 20971520 * 1024, cpuCount: 16 }),
};

const bench = (threads: number, cpu: { refRtf: number; refRtf1: number }, more: BenchResult['providers'] = {}): BenchResult => ({
  at: '2026-12-12T12:00:00.000Z',
  ok: true,
  threads,
  providers: { cpu: { ok: true, ...cpu }, ...more },
  baseRssMb: 85,
  peakRssMb: 171,
  ms: 1326,
});
/** spark-master, recorded (server/voicedaemon/bench.ts, 6 threads = the daemon's on 121 GB). */
const SPARK_BENCH = bench(6, { refRtf: 0.00107, refRtf1: 0.00513 }, { cuda: { ok: false, error: 'no available backend found. ERR: [cuda] backend not found.' } });
/** Estimates (not measured): */
const OLDWIN_BENCH = bench(2, { refRtf: 0.045, refRtf1: 0.085 }, { dml: { ok: true, refRtf: 0.06 } });
const MAC_BENCH = bench(6, { refRtf: 0.0011, refRtf1: 0.0045 }, { coreml: { ok: true, refRtf: 0.0007 } });
const LAPTOP_BENCH_FAST = bench(4, { refRtf: 0.004, refRtf1: 0.012 }, { dml: { ok: true, refRtf: 0.003 } });
const LAPTOP_BENCH_SLOW = bench(4, { refRtf: 0.012, refRtf1: 0.03 }, { dml: { ok: true, refRtf: 0.01 } });
const DESKTOP_BENCH = bench(6, { refRtf: 0.0015, refRtf1: 0.006 }, { dml: { ok: true, refRtf: 0.0005 } });

// ---------------------------------------------------------------- the 0.5.0 rule: the low row

test('low memory (< 6 GB) → Moonshine tiny + Kitten nano, exactly what detectProfile’s low row (the 0.5.0 rule) runs', () => {
  for (const ramGb of [2, 3.5, 4, 4.5, 5.9]) {
    const hw: HardwareInfo = { ...MACHINES.laptop8(), ramGb, freeRamGb: ramGb / 2 };
    const s = selectVoiceModels(hw);
    const p = detectProfile({}, ramGb * GiB, 4, 'win32', 'x64');
    assert.equal(p.id, 'low');
    assert.deepEqual([s.asr, s.tts], [p.defaultAsr, p.defaultTts], `${ramGb} GB`);
    assert.deepEqual([s.asr, s.tts], ['moonshine-tiny', 'kitten-nano']);
    assert.equal(s.rule, 'low-ram');
  }
});

test('oldwindows (3.5 GB, Intel HD, Celeron J1900): the smallest, with or without a test, and says why', () => {
  const hw = MACHINES.oldwindows();
  for (const b of [null, OLDWIN_BENCH, SPARK_BENCH]) {
    const s = selectVoiceModels(hw, b);
    assert.deepEqual([s.asr, s.tts, s.rule], ['moonshine-tiny', 'kitten-nano', 'low-ram']);
  }
  assert.equal(selectVoiceModels(hw).why, '3.5 GB RAM, no usable GPU (Intel(R) HD Graphics, integrated), slow CPU (4 threads, no AVX2) → Moonshine tiny + Kitten TTS nano');
  assert.equal(selectVoiceModels(hw, OLDWIN_BENCH).why, '3.5 GB RAM, no usable GPU (Intel(R) HD Graphics, integrated), CPU RTF 0.085 on the test → Moonshine tiny + Kitten TTS nano');
});

// ---------------------------------------------------------------- no test yet: the table

test('table (no test): the founder’s Mac M4 16 GB → Fluid Speech Mini + Supertonic 3 (what detectProfile gives a Mac today)', () => {
  const s = selectVoiceModels(MACHINES.founderMac());
  assert.deepEqual([s.asr, s.tts, s.rule, s.row], ['fluid-speech-mini', 'supertonic-3', 'table', '≥ 14 GB with a GPU']);
  assert.equal(s.why, '16 GB RAM, Apple M4 (COREML) → Fluid Speech Mini + Supertonic 3');
});

test('table (no test): spark-master (121 GB, GB10 with no provider) → Parakeet 110M + Kitten: a GPU the engine cannot use counts as none', () => {
  const s = selectVoiceModels(MACHINES.spark());
  assert.deepEqual([s.asr, s.tts, s.row], ['parakeet-110m', 'kitten-nano', '≥ 6 GB, no usable GPU']);
  assert.match(s.why, /^122 GB RAM, no usable GPU \(NVIDIA GB10\) → Parakeet 110M \+ Kitten TTS nano$/);
});

test('table (no test): a typical 8 GB Windows laptop with Iris Xe → Parakeet 110M + Kitten (an iGPU is not a GPU for voice)', () => {
  const s = selectVoiceModels(MACHINES.laptop8());
  assert.deepEqual([s.asr, s.tts], ['parakeet-110m', 'kitten-nano']);
  assert.match(s.why, /no usable GPU \(Intel\(R\) Iris\(R\) Xe Graphics, integrated\)/);
});

test('table (no test): a 32 GB desktop with an RTX 3060 → Parakeet 110M + Supertonic 3 on DirectML', () => {
  const s = selectVoiceModels(MACHINES.desktop32());
  assert.deepEqual([s.asr, s.tts, s.row], ['parakeet-110m', 'supertonic-3', '≥ 14 GB with a GPU']);
  assert.match(s.why, /NVIDIA GeForce RTX 3060 \(DML\)/);
});

test('table (no test): a slow CPU (no AVX2, or < 4 threads) with 8 GB → the smallest', () => {
  const hw = MACHINES.laptop8();
  const noAvx2 = selectVoiceModels({ ...hw, cpu: { ...hw.cpu, isa: ['avx'], isaKnown: true } });
  assert.deepEqual([noAvx2.asr, noAvx2.tts, noAvx2.row], ['moonshine-tiny', 'kitten-nano', 'slow CPU']);
  const two = selectVoiceModels({ ...hw, cpu: { ...hw.cpu, threads: 2 } });
  assert.deepEqual([two.asr, two.tts], ['moonshine-tiny', 'kitten-nano']);
});

// ---------------------------------------------------------------- measured

test('measured, spark-master (the real test): Fluid Speech Mini + Supertonic 3 on the CPU, with the predictions shown', () => {
  const s = selectVoiceModels(MACHINES.spark(), SPARK_BENCH);
  assert.deepEqual([s.asr, s.tts, s.rule], ['fluid-speech-mini', 'supertonic-3', 'measured']);
  assert.equal(s.why, '122 GB RAM, no usable GPU (NVIDIA GB10), CPU RTF 0.005 on the test → Fluid Speech Mini + Supertonic 3');
  const fluid = s.asrRows.find((r) => r.id === 'fluid-speech-mini')!;
  assert.equal(fluid.provider, 'cpu');
  assert.ok(fluid.rtf! > 0 && fluid.rtf! < RTF_LIMIT.asr, String(fluid.rtf));
  assert.equal(fluid.verdict, 'picked');
  // Parakeet Ultra is fast here, but opt-in only: never 'auto'.
  assert.equal(s.asrRows.find((r) => r.id === 'parakeet-ultra')!.verdict, 'opt-in only (chosen by hand)');
  assert.equal(s.asrRows.find((r) => r.id === 'whisper-base')!.verdict, 'for other languages');
  assert.equal(s.asrRows.find((r) => r.id === 'parakeet-110m')!.verdict, 'fits, but Fluid Speech Mini hears better');
});

test('measured, the founder’s Mac: Fluid Speech Mini + Supertonic 3 (Supertonic on CoreML when the test says it is faster)', () => {
  const s = selectVoiceModels(MACHINES.founderMac(), MAC_BENCH);
  assert.deepEqual([s.asr, s.tts], ['fluid-speech-mini', 'supertonic-3']);
  assert.equal(s.ttsRows.find((r) => r.id === 'supertonic-3')!.provider, 'coreml');
  assert.equal(s.asrRows.find((r) => r.id === 'fluid-speech-mini')!.provider, 'cpu', 'quantized ASR runs on the CPU on a Mac');
});

test('measured, a fast 8 GB laptop: the test moves it up from the table (Supertonic 3 fits and is fast enough)', () => {
  const s = selectVoiceModels(MACHINES.laptop8(), LAPTOP_BENCH_FAST);
  assert.equal(s.tts, 'supertonic-3');
  assert.equal(s.ttsRows.find((r) => r.id === 'supertonic-3')!.provider, 'cpu', 'an iGPU gets no DirectML credit');
});

test('measured, a slow 8 GB laptop: Supertonic too slow (RTF ≥ 0.5) → Kitten; Fluid too slow (≥ 0.3) → Parakeet 110M', () => {
  const s = selectVoiceModels(MACHINES.laptop8(), LAPTOP_BENCH_SLOW);
  assert.deepEqual([s.asr, s.tts], ['parakeet-110m', 'kitten-nano']);
  assert.match(s.ttsRows.find((r) => r.id === 'supertonic-3')!.verdict, /^too slow here \(RTF [\d.]+ ≥ 0\.5\)$/);
  assert.match(s.asrRows.find((r) => r.id === 'fluid-speech-mini')!.verdict, /^too slow here \(RTF [\d.]+ ≥ 0\.3\)$/);
});

test('measured, the 32 GB desktop with an RTX 3060: DirectML credit (at most 4×) for the models whose drivers use it', () => {
  const s = selectVoiceModels(MACHINES.desktop32(), DESKTOP_BENCH);
  assert.deepEqual([s.asr, s.tts], ['fluid-speech-mini', 'supertonic-3']);
  const st = s.ttsRows.find((r) => r.id === 'supertonic-3')!;
  const kit = s.ttsRows.find((r) => r.id === 'kitten-nano')!;
  assert.equal(st.provider, 'dml');
  assert.equal(kit.provider, 'cpu', 'Kitten’s driver always runs on the CPU');
  const cpuOnly = predictRtf(CATALOGUE.find((c) => c.id === 'supertonic-3')!, { ...DESKTOP_BENCH, providers: { cpu: DESKTOP_BENCH.providers.cpu } }, MACHINES.desktop32());
  assert.ok(Math.abs(cpuOnly.rtf! / st.rtf! - 3) < 0.2, `credit ${cpuOnly.rtf} / ${st.rtf}`);
});

test('memory: free RAM decides too (fast but no room → the next that fits; nothing fits → the smallest)', () => {
  const hw = { ...MACHINES.spark(), freeRamGb: 2.2 }; // 2.2 GB free → 1229 MB for voice, 969 MB after the daemon
  assert.equal(memoryBudgetMb(hw), 1229);
  const s = selectVoiceModels(hw, SPARK_BENCH);
  assert.equal(s.asr, 'fluid-speech-mini'); // 531 MB with the margin
  assert.equal(s.tts, 'kitten-nano'); // Supertonic needs 656 MB, 438 left
  assert.match(s.ttsRows.find((r) => r.id === 'supertonic-3')!.verdict, /^needs 656 MB, 438 MB free for it$/);
  const none = selectVoiceModels({ ...MACHINES.spark(), freeRamGb: 1.2 }, SPARK_BENCH);
  assert.deepEqual([none.asr, none.tts], ['moonshine-tiny', 'kitten-nano']);
});

test('deterministic: the same machine and test give the same answer, rows and all', () => {
  assert.deepEqual(selectVoiceModels(MACHINES.spark(), SPARK_BENCH), selectVoiceModels(MACHINES.spark(), SPARK_BENCH));
  assert.deepEqual(selectVoiceModels(MACHINES.founderMac()), selectVoiceModels(MACHINES.founderMac()));
});

test('a failed test (no CPU result) falls back to the table, never to a guess', () => {
  const failed: BenchResult = { ...SPARK_BENCH, ok: false, providers: { cpu: { ok: false, error: 'out of time' } } };
  assert.equal(selectVoiceModels(MACHINES.spark(), failed).rule, 'table');
});

test('another language: the multilingual Whisper models (large-v3-turbo only where it is fast enough)', () => {
  assert.equal(selectVoiceModels(MACHINES.laptop8(), null, { language: 'hi' }).asr, 'whisper-base');
  assert.equal(selectVoiceModels(MACHINES.desktop32(), null, { language: 'hi' }).asr, 'whisper-large-v3-turbo');
  assert.equal(selectVoiceModels(MACHINES.laptop8(), LAPTOP_BENCH_SLOW, { language: 'kn' }).asr, 'whisper-base');
});

test('the daemon’s thread count is detectProfile’s (the test runs at it)', () => {
  for (const m of Object.values(MACHINES)) {
    const hw = m();
    assert.equal(daemonThreads(hw), detectProfile({}, hw.ramGb * GiB, hw.cpu.threads, hw.os, hw.arch).intraOpNumThreads, hw.cpu.model);
  }
});

test('the catalogue: every model is in the voice catalogue at a pinned revision, sizes agree with it, costs are calibrated', () => {
  for (const c of CATALOGUE) {
    const m = ((c.kind === 'asr' ? ASR_MODELS : TTS_MODELS) as Record<string, { repo: string; mb: Record<string, number> }>)[c.id];
    assert.ok(m, c.id);
    assert.ok(REVISIONS[m.repo], `${c.id}: ${m.repo} pinned`);
    const wasm = m.mb.wasm!;
    assert.ok(Math.abs(c.downloadMb - wasm) / wasm < 0.35, `${c.id}: ${c.downloadMb} MB vs ${wasm} MB`);
    assert.ok(c.cost1 > 0 && c.speedup[2] >= 1 && c.speedup[4] >= c.speedup[2], `${c.id} calibrated`);
    assert.ok(c.ramMb > 0);
  }
});
