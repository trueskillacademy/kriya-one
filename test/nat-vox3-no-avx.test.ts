import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// NAT-VOX3 · oldwindows on the 0.5.0 RC (Intel Celeron J1900, Bay Trail 2013: SSE4.2, no AVX; Intel HD Graphics;
// 3.5 GB; Windows 10 19045): about 10 s into the voice setup, during the moonshine-tiny download (9.5/28 MB),
//   voicehost: the ONNX voice daemon (pid 6812) it exited by itself (code 3221225477)
// twice (pid 6812 in the check script, pid 6132 at the server's own retry 2/3). 3221225477 = 0xC0000005, an access
// violation inside the native ONNX Runtime the daemon loads. The fixtures are the real files from that PC
// (test/fixtures/oldwindows-vox3/verify-vox1). Wanted: on an x64 processor without AVX the native daemon is never
// started (voice runs in the window: ONNX Runtime Web, WebAssembly SIMD), and a daemon that crashes like that twice is
// not started again (the same fallback), saying why.

const FIX = path.join(import.meta.dirname, 'fixtures', 'oldwindows-vox3');
const ROOT = tmpDir('upa-vox3-');
process.env.UPA_HOME = path.join(ROOT, 'home');
process.env.KRIYA_RUNTIME = 'native';
delete process.env.KRIYA_VOICE_CPU_AVX;

const cpuf = await import('../server/cpufeatures.ts');
const { VoiceHost, isNativeCrashExit } = await import('../server/voicehost.ts');
type Backend = import('../server/voicehost.ts').VoiceBackend;

// The real error lines of the oldwindows run, and the exit code in them.
const realErr = fs.readFileSync(path.join(FIX, 'verify-vox1', 'voice.err.txt'), 'utf8');
const realSaved = JSON.parse(fs.readFileSync(path.join(FIX, 'verify-vox1', 'voice-autosetup.json'), 'utf8'));
const realCode = Number(realErr.match(/exited by itself \(code (\d+)\)/)![1]);
// The J1900's own name (its registry ProcessorNameString), as WIN_CPU_PROBE_PS prints it with IsProcessorFeaturePresent.
const J1900 = 'Intel(R) Celeron(R) CPU  J1900  @ 1.99GHz';
const j1900Probe = `name=${J1900}\r\navx=False\r\navx2=False\r\n`;

test('the real exit code is an access violation (0xC0000005), which counts as a native crash; Kriya stopping it does not', () => {
  assert.equal(realCode, 3221225477);
  assert.equal(realCode, 0xc0000005);
  assert.equal(isNativeCrashExit(realCode, null), true);
  assert.equal(isNativeCrashExit(0xc000001d, null), true, 'illegal instruction (what an AVX instruction on a pre-AVX CPU raises)');
  assert.equal(isNativeCrashExit(-1073741819, null), true, 'the same code, signed');
  assert.equal(isNativeCrashExit(null, 'SIGSEGV'), true);
  assert.equal(isNativeCrashExit(null, 'SIGILL'), true);
  assert.equal(isNativeCrashExit(0, null), false);
  assert.equal(isNativeCrashExit(1, null), false, 'a fatal JS error (voicedaemon: fatal …) is not a crash of the native engine');
  assert.equal(isNativeCrashExit(null, 'SIGTERM'), false);
});

test('Windows: IsProcessorFeaturePresent(39/40) through Windows PowerShell; the J1900 has no AVX, so native voice is blocked', () => {
  assert.match(cpuf.WIN_CPU_PROBE_PS, /IsProcessorFeaturePresent\(39\)/);
  assert.match(cpuf.WIN_CPU_PROBE_PS, /IsProcessorFeaturePresent\(40\)/);
  const calls: string[][] = [];
  const cpu = cpuf.probeCpuFeatures({ platform: 'win32', arch: 'x64', env: { SystemRoot: 'C:\\Windows' }, run: (f, a) => (calls.push([f, ...a]), j1900Probe) });
  assert.equal(calls[0]![0], 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.deepEqual({ avx: cpu.avx, avx2: cpu.avx2, source: cpu.source, name: cpu.name }, { avx: false, avx2: false, source: 'cpuid', name: 'Intel(R) Celeron(R) CPU J1900 @ 1.99GHz' });
  assert.equal(cpuf.cpuBlocksNativeVoice(cpu), true);
  assert.equal(cpuf.shortCpuName(cpu.name), 'Intel Celeron J1900');
  const modern = cpuf.parseWinCpuProbe('name=Intel(R) Core(TM) i5-8250U CPU @ 1.60GHz\navx=True\navx2=True\n', 'x64');
  assert.equal(cpuf.cpuBlocksNativeVoice(modern), false);
});

test('Windows without Add-Type (constrained language): the name and the table of known no-AVX families; unknown never blocks', () => {
  const nameOnly = cpuf.parseWinCpuProbe(`name=${J1900}\r\n`, 'x64');
  assert.deepEqual([nameOnly.avx, nameOnly.source], [false, 'name']);
  for (const n of ['Intel(R) Celeron(R) CPU N3050 @ 1.60GHz', 'Intel(R) Celeron(R) N4020 CPU @ 1.10GHz', 'Intel(R) Pentium(R) CPU G4560 @ 3.50GHz', 'Intel(R) Celeron(R) CPU 3865U @ 1.80GHz', 'Intel(R) Atom(TM) x5-Z8350 CPU @ 1.44GHz', 'Intel(R) Core(TM)2 Duo CPU E8400 @ 3.00GHz', 'Intel(R) Core(TM) i7 CPU 920 @ 2.67GHz', 'Intel(R) Core(TM) i5 CPU       M 520  @ 2.40GHz', 'Intel(R) Pentium(R) Silver N5000 CPU @ 1.10GHz', 'AMD Phenom(tm) II X4 965 Processor'])
    assert.equal(cpuf.knownNoAvx(n), true, n);
  for (const n of ['Intel(R) N100', 'Intel(R) Core(TM) i3-N305', 'Intel(R) Pentium(R) Gold 7505 @ 2.00GHz', 'Intel(R) Celeron(R) G6900', 'Intel(R) Core(TM) i5-2500K CPU @ 3.30GHz', 'AMD Ryzen 5 3600 6-Core Processor', ''])
    assert.equal(cpuf.knownNoAvx(n), false, n);
  const unknown = cpuf.parseWinCpuProbe('', 'x64');
  assert.equal(unknown.avx, null);
  assert.equal(cpuf.cpuBlocksNativeVoice(unknown), false);
});

test('Linux /proc/cpuinfo and macOS sysctl; arm64 (this machine’s real cpuinfo, Apple silicon) needs no AVX', () => {
  const arm = cpuf.parseCpuinfo(fs.readFileSync(path.join(FIX, 'cpuinfo-spark-arm64.txt'), 'utf8'), 'arm64');
  assert.equal(arm.avx, null);
  assert.equal(cpuf.cpuBlocksNativeVoice(arm), false);
  const x = (flags: string) => cpuf.parseCpuinfo(`processor\t: 0\nvendor_id\t: GenuineIntel\nmodel name\t: ${J1900}\nflags\t\t: ${flags}\n\nprocessor\t: 1\nflags\t\t: avx avx2\n`, 'x64');
  const bay = x('fpu vme de pse tsc msr pae mce cx8 apic sep mtrr pge mca cmov pat pse36 clflush mmx fxsr sse sse2 ss ht tm pbe syscall nx rdtscp lm constant_tsc sse3 ssse3 cx16 sse4_1 sse4_2 movbe popcnt aes rdrand');
  assert.deepEqual([bay.avx, bay.avx2, bay.source], [false, false, 'proc'], 'the first processor’s flags only');
  assert.equal(cpuf.cpuBlocksNativeVoice(bay), true);
  assert.equal(x('sse4_2 avx f16c avx2 fma').avx2, true);
  assert.equal(cpuf.cpuBlocksNativeVoice(cpuf.parseMacSysctl('Apple M2', '', '', 'arm64')), false);
  const imac = cpuf.parseMacSysctl('Intel(R) Core(TM)2 Duo CPU P8600 @ 2.40GHz', '0\n', '0\n', 'x64');
  assert.deepEqual([imac.avx, imac.source], [false, 'sysctl']);
  assert.equal(cpuf.probeCpuFeatures({ platform: 'win32', arch: 'x64', env: { KRIYA_VOICE_CPU_AVX: '1' }, run: () => j1900Probe }).avx, true, 'the override wins');
});

// ---------------------------------------------------------------- VoiceHost

/** An ONNX backend that behaves as the daemon did on oldwindows: it starts, then dies with 0xC0000005 while preparing. */
function oldwindowsOnnx(crash: { on: boolean }) {
  let running = false;
  const counts = { start: 0, warmup: 0 };
  const b: Backend & { onExitItself?: (x: { code: number | null; signal: string | null }) => void } = {
    id: 'onnx',
    label: 'ONNX Runtime',
    version: 'test',
    isInstalled: () => true,
    isRunning: () => running,
    pid: () => (running ? 6812 : null),
    url: () => 'http://127.0.0.1:0',
    start: async () => {
      counts.start++;
      running = true;
    },
    health: async () => ({ ok: true, running, backend: 'onnx', version: 'test', pid: 6812, rssMb: 45, ep: 'cpu', ramProfile: 'low', loaded: [], idleExitInS: 120 }),
    models: async () => [],
    voices: async () => ({ voices: [], default: null }),
    transcribe: async () => ({ text: '', ms: 1, model: 'moonshine-tiny', ep: 'cpu' }),
    tts: async () => ({ audio: Buffer.alloc(0), type: 'audio/wav', ms: 1, model: 'kitten-nano', ep: 'cpu' }),
    warmup: async () => {
      counts.warmup++;
      if (!crash.on) return { ok: true, loaded: ['asr:moonshine-tiny'], rssMb: 120 };
      running = false;
      b.onExitItself?.({ code: realCode, signal: null });
      throw new Error(realSaved.error.message);
    },
    unload: async () => ({ ok: true, unloaded: [], rssMb: 45 }),
    stop: async () => {
      running = false;
    },
    stopSync: () => {
      running = false;
    },
  };
  return { b, counts };
}

const lowCaps = { os: 'win32' as const, arch: 'x64', ramGb: 3.5, ramProfile: 'low' as const, gpu: { available: true, kind: 'directml' as const, name: 'Intel(R) HD Graphics' }, recommendedBackend: 'onnx' as const, reason: '3.5 GB low-RAM mode' };

function host(dir: string, cpu: import('../server/cpufeatures.ts').CpuFeatures, crash: { on: boolean }) {
  const h = new VoiceHost({ detectCaps: () => lowCaps as never, probeCpu: () => cpu, crashFile: () => path.join(dir, 'voice-native-crashes.json'), engineRoot: () => path.join(dir, 'engine'), modelsDir: () => path.join(dir, 'models'), env: {} });
  const o = oldwindowsOnnx(crash);
  h.registerBackend(o.b);
  return { h, ...o };
}
const setupOpts = (dir: string, installs: string[]) => ({
  stateFile: path.join(dir, 'voice-autosetup.json'),
  runtime: 'native' as const,
  installBackend: async (id: string) => void installs.push(id),
  warmupModels: true,
  runSelfTest: false,
  asrModel: 'moonshine-tiny',
  ttsModel: 'kitten-nano',
});

test('no AVX (the J1900): the setup never downloads or starts the native engine; voice runs in the window, and says why', async () => {
  const dir = tmpDir('upa-vox3-noavx-');
  const cpu = cpuf.parseWinCpuProbe(j1900Probe, 'x64');
  const { h, counts } = host(dir, cpu, { on: true });
  const installs: string[] = [];
  const st = await h.autoSetup(setupOpts(dir, installs));
  assert.equal(st.state, 'browser');
  assert.deepEqual(installs, [], 'no 185 MB engine download for an engine that can’t run here');
  assert.deepEqual(counts, { start: 0, warmup: 0 });
  assert.match(st.note!, /Intel Celeron J1900.*no AVX.*in this window/i);
  const bs = h.bootstrapStatus(path.join(dir, 'voice-autosetup.json'));
  assert.equal(bs.state, 'browser');
  assert.match(bs.label, /in this window/i);
  assert.equal(bs.steps?.engine.status, 'done');
  assert.match(bs.steps!.engine.detail, /J1900.*no AVX/);
  const blk = h.nativeBlock();
  assert.deepEqual([blk?.why, blk?.cpu], ['no-avx', 'Intel Celeron J1900']);
  assert.equal(h.shouldFallbackToBrowser(), true);
  await assert.rejects(h.ensureRunning('onnx'), /no AVX/);
  await assert.rejects(h.ensureRunning('audiocpp'), /no AVX/, 'audio.cpp (ggml) is native too');
  assert.equal(counts.start, 0);
  // Saved: the next start says the same without asking again; even a forced retry can't run it on this processor.
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'voice-autosetup.json'), 'utf8'));
  assert.equal(saved.state, 'browser');
  const again = await h.autoSetup({ ...setupOpts(dir, installs), force: true });
  assert.equal(again.state, 'browser');
  assert.equal(counts.start, 0);
});

test('the oldwindows crash twice (0xC0000005, two server starts): the native engine is not started again; voice in the window', async () => {
  const dir = tmpDir('upa-vox3-crash-');
  const avx = cpuf.parseWinCpuProbe('name=Some x64\navx=True\navx2=True\n', 'x64');
  const crash = { on: true };
  // 1st start: as on the PC, an error that is tried again at the next start.
  const a = host(dir, avx, crash);
  const s1 = await a.h.autoSetup(setupOpts(dir, []));
  assert.equal(s1.state, 'error');
  assert.equal(a.h.nativeBlock(), null, 'one crash: not yet');
  // 2nd start: the retry crashes the same way: stop, and say why.
  const b = host(dir, avx, crash);
  const s2 = await b.h.autoSetup(setupOpts(dir, []));
  assert.equal(s2.state, 'browser');
  assert.match(s2.note!, /crashed twice.*0xC0000005.*in this window/i);
  assert.equal(b.h.nativeBlock()?.why, 'crashed');
  assert.equal(b.h.shouldFallbackToBrowser(), true);
  await assert.rejects(b.h.ensureRunning('onnx'), /crashed twice/);
  // 3rd start: not started at all.
  const c = host(dir, avx, crash);
  const s3 = await c.h.autoSetup(setupOpts(dir, []));
  assert.equal(s3.state, 'browser');
  assert.deepEqual(c.counts, { start: 0, warmup: 0 });
  await assert.rejects(c.h.transcribe({ audio: Buffer.from('RIFF'), mime: 'audio/wav', ext: 'wav', model: 'moonshine-tiny' }), /crashed twice/);
  assert.equal(c.counts.start, 0);
  // Settings → Voice → retry (force): the user asks to try the native engine again; it works now (a driver update).
  crash.on = false;
  const s4 = await c.h.autoSetup({ ...setupOpts(dir, []), force: true });
  assert.equal(s4.state, 'ready');
  assert.equal(c.h.nativeBlock(), null);
});

test('a daemon that Kriya stops, or that fails without a native crash, never counts', async () => {
  const dir = tmpDir('upa-vox3-nocount-');
  const avx = cpuf.parseWinCpuProbe('name=x\navx=True\n', 'x64');
  const { h, b } = host(dir, avx, { on: false });
  for (let i = 0; i < 3; i++) {
    b.onExitItself?.({ code: 1, signal: null });
    b.onExitItself?.({ code: null, signal: 'SIGTERM' });
  }
  assert.equal(h.nativeBlock(), null);
});

test('voice status: with native blocked the window’s voice takes over (fallback down, the reason); fallback off: voice off, plainly', async () => {
  process.env.KRIYA_VOICE_CPU_AVX = '0';
  try {
    const one = await import('../server/one.ts');
    const { config } = await import('../server/config.ts');
    const { voiceStatus } = await import('../server/voice.ts');
    const was = { nv: config.nativeVoice, fb: config.voiceFallback };
    config.nativeVoice = { ...one.NATIVE_VOICE_DEFAULTS } as never;
    config.voiceFallback = { asr: 'moonshine-tiny', tts: 'kitten-nano', ttsVoice: '', device: 'auto', language: 'en', autoStop: false, handsFree: false };
    try {
      const st = (await voiceStatus()) as any;
      assert.equal(st.engine, 'native');
      assert.deepEqual(st.fallback.down, { asr: true, tts: true });
      assert.match(st.fallback.why, /no AVX/);
      assert.equal(st.native.block.why, 'no-avx');
      config.voiceFallback = null;
      const off = (await voiceStatus()) as any;
      assert.equal(off.fallback, undefined);
      assert.equal(off.bootstrap.state, 'error');
      assert.equal(off.bootstrap.error, cpuf.NO_AVX_VOICE_OFF);
      assert.equal(cpuf.NO_AVX_VOICE_OFF, 'Voice needs a newer processor (AVX). Typing works as usual.');
    } finally {
      config.nativeVoice = was.nv;
      config.voiceFallback = was.fb;
    }
  } finally {
    delete process.env.KRIYA_VOICE_CPU_AVX;
  }
});

test('the window says why it speaks, and its status says ready in the window (web/browservoice.js, web/voicestatus.js)', async () => {
  const dir = tmpDir('upa-vox3-web-');
  const { h } = host(dir, cpuf.parseWinCpuProbe(j1900Probe, 'x64'), { on: true });
  const blk = h.nativeBlock()!;
  // @ts-expect-error: a plain browser module without types
  const bv = await import('../web/browservoice.js');
  bv.configure({ engine: 'native', native: {}, fallback: { browser: {}, why: blk.message, names: { asr: 'Native voice service', tts: 'Native voice service' }, down: { asr: true, tts: true } } });
  assert.equal(bv.here('asr'), true, 'heard in the window');
  assert.equal(bv.here('tts'), true, 'spoken in the window');
  assert.equal(bv.fallbackText(), 'Using this window’s voice: This processor (Intel Celeron J1900) has no AVX, which the native voice engine needs');
  // @ts-expect-error: a plain browser module without types
  const vs = await import('../web/voicestatus.js');
  vs.setNativeBootstrap(h.bootstrapStatus(path.join(dir, 'voice-autosetup.json')));
  const now = vs.voiceStatusNow();
  assert.equal(now.phase, 'ready');
  assert.equal(now.text, 'Voice ready · in this window');
});
