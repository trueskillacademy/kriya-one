import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { classifyGpu, parseLscpu, parseLspci, parseMacDisplays, parseMacSysctl, parseMeminfo, parseNvidiaSmi, parseWindowsProbe, probeHardware, type ProbeIO } from '../server/voicehw.ts';

// NAT-VOX2: the hardware probe of the voice model selector, on the machines it has to get right (test/fixtures/hw/
// README.md says which output is recorded and which is written from real facts or public specs).

const FX = path.resolve(import.meta.dirname, 'fixtures', 'hw');
const fx = (m: string, f: string) => fs.readFileSync(path.join(FX, m, f), 'utf8');
const GiB = 1024 ** 3;

/** An IO that answers the probe's commands from a machine's fixture folder (and nothing else). */
function fixtureIO(machine: string, files: Record<string, string> = {}): ProbeIO & { calls: string[] } {
  const has = (f: string) => fs.existsSync(path.join(FX, machine, f));
  const calls: string[] = [];
  return {
    calls,
    run(cmd, args) {
      calls.push([cmd, ...args].join(' '));
      if (cmd === 'lscpu' && has('lscpu.txt')) return fx(machine, 'lscpu.txt');
      if (cmd === 'lspci' && has('lspci.txt')) return fx(machine, 'lspci.txt');
      if (cmd === 'nvidia-smi' && has('nvidia-smi.txt')) return fx(machine, 'nvidia-smi.txt');
      if (cmd === 'sysctl' && has('sysctl.txt')) return fx(machine, 'sysctl.txt');
      if (cmd === 'system_profiler' && has('displays.txt')) return fx(machine, 'displays.txt');
      if (/powershell/i.test(cmd) && has('probe.json')) return fx(machine, 'probe.json');
      return null;
    },
    read(p) {
      if (p === '/proc/meminfo' && has('meminfo.txt')) return fx(machine, 'meminfo.txt');
      return files[p] ?? null;
    },
    exists(p) {
      return p in files;
    },
  };
}

test('lscpu on spark-master (big.LITTLE GB10): both clusters, 20 threads, NEON + SVE2 + i8mm', () => {
  const c = parseLscpu(fx('spark-master', 'lscpu.txt'));
  assert.equal(c.model, '10× Cortex-X925 + 10× Cortex-A725');
  assert.equal(c.cores, 20);
  assert.equal(c.threads, 20);
  for (const f of ['neon', 'sve', 'sve2', 'i8mm', 'dotprod']) assert.ok(c.isa.includes(f), f);
  assert.ok(!c.isa.includes('avx2'));
});

test('an x86 lscpu: AVX2 and AVX-512 from the flags', () => {
  const c = parseLscpu('Architecture: x86_64\nCPU(s): 8\nModel name: 11th Gen Intel(R) Core(TM) i5-1135G7 @ 2.40GHz\nThread(s) per core: 2\nCore(s) per socket: 4\nSocket(s): 1\nFlags: fpu sse4_2 avx f16c fma avx2 avx512f avx512vnni\n');
  assert.equal(c.cores, 4);
  assert.equal(c.threads, 8);
  assert.deepEqual(c.isa, ['sse4.2', 'avx', 'fma', 'avx2', 'avx512', 'avx512vnni']);
});

test('/proc/meminfo: total and available (not MemFree: the page cache is free to take)', () => {
  const m = parseMeminfo(fx('spark-master', 'meminfo.txt'));
  assert.equal(m.totalBytes, 127600796 * 1024);
  assert.equal(m.availableBytes, 80496620 * 1024);
});

test('lspci + nvidia-smi on spark-master: an NVIDIA GB10 sharing the computer’s memory', () => {
  const pci = parseLspci(fx('spark-master', 'lspci.txt'));
  assert.equal(pci.length, 1);
  assert.equal(pci[0]!.vendor, 'nvidia');
  const smi = parseNvidiaSmi(fx('spark-master', 'nvidia-smi.txt'));
  assert.deepEqual(smi, [{ name: 'NVIDIA GB10', vramGb: null }]);
  const g = classifyGpu('NVIDIA GB10');
  assert.equal(g.vendor, 'nvidia');
  assert.equal(g.unified, true);
  assert.equal(g.integrated, false);
});

test('GPU kinds from their names: discrete NVIDIA/AMD, Intel iGPU and Arc, Apple, AMD APU, software adapters', () => {
  assert.deepEqual(['NVIDIA GeForce RTX 3060', 'Intel(R) HD Graphics', 'Intel(R) Iris(R) Xe Graphics', 'Intel(R) Arc(TM) A770 Graphics', 'Apple M4', 'AMD Radeon RX 7800 XT', 'AMD Radeon(TM) Graphics', 'Microsoft Basic Display Adapter', 'llvmpipe (LLVM 17.0.6, 256 bits)'].map((n) => {
    const g = classifyGpu(n);
    return `${g.vendor}${g.integrated ? ' integrated' : ''}${g.unified ? ' unified' : ''}${g.software ? ' software' : ''}`;
  }), ['nvidia', 'intel integrated', 'intel integrated', 'intel', 'apple unified', 'amd', 'amd integrated', 'other software', 'other software']);
});

test('Windows probe JSON (oldwindows): Celeron J1900, 4 cores, 3.5 GB, ~1 GB free, Intel HD, no AVX', () => {
  const w = parseWindowsProbe(fx('oldwindows', 'probe.json'));
  assert.equal(w.cpu.model, 'Intel(R) Celeron(R) CPU J1900 @ 1.99GHz');
  assert.equal(w.cpu.cores, 4);
  assert.equal(w.cpu.threads, 4);
  assert.deepEqual(w.cpu.isa, []);
  assert.equal(w.totalBytes, 3670016 * 1024);
  assert.equal(w.freeBytes, 1048576 * 1024);
  assert.equal(w.gpus.length, 1);
  assert.equal(w.gpus[0]!.name, 'Intel(R) HD Graphics');
  assert.equal(w.gpus[0]!.integrated, true);
  assert.equal(w.gpus[0]!.vramGb, null, 'an iGPU has no memory of its own (AdapterRAM is shared)');
});

test('Windows probe JSON: a 12 GB RTX 3060 (WMI caps AdapterRAM at 4 GB) and the Basic Display Adapter left out', () => {
  const w = parseWindowsProbe(fx('desktop-nvidia-32gb', 'probe.json'));
  assert.equal(w.gpus.length, 1);
  assert.equal(w.gpus[0]!.vramGb, null, 'a capped uint32 is not trusted');
  assert.deepEqual(w.cpu.isa, ['avx', 'avx2']);
});

test('macOS sysctl + system_profiler (the founder’s M4): 16 GB, 10 cores, NEON, Apple GPU with unified memory', () => {
  const s = parseMacSysctl(fx('founder-mac', 'sysctl.txt'));
  assert.equal(s.totalBytes, 16 * GiB);
  assert.equal(s.cpu.model, 'Apple M4');
  assert.equal(s.cpu.cores, 10);
  assert.equal(s.cpu.threads, 10);
  assert.ok(s.cpu.isa.includes('neon'));
  const d = parseMacDisplays(fx('founder-mac', 'displays.txt'));
  assert.equal(d.length, 1);
  assert.equal(d[0]!.vendor, 'apple');
  assert.equal(d[0]!.unified, true);
});

test('probeHardware on spark-master: a big GPU, but no ONNX Runtime provider for it on linux/arm64 → CPU only, and says so', () => {
  const io = fixtureIO('spark-master');
  const hw = probeHardware({ platform: 'linux', arch: 'arm64', io, totalMemBytes: 127600796 * 1024, freeMemBytes: 80496620 * 1024, cpuCount: 20 });
  assert.equal(hw.ramGb, 121.7);
  assert.equal(hw.freeRamGb, 76.8);
  assert.equal(hw.gpu?.name, 'NVIDIA GB10');
  assert.equal(hw.gpu?.unified, true);
  assert.deepEqual(hw.providers, ['cpu']);
  assert.match(hw.notes.join(' '), /no CUDA build of the voice engine for linux\/arm64/);
});

test('probeHardware on Linux x64 with an NVIDIA card: CUDA only when the engine has its CUDA provider library', () => {
  const smi = 'NVIDIA GeForce RTX 3060, 12288, 566.36\n';
  const base = { platform: 'linux' as const, arch: 'x64', totalMemBytes: 32 * GiB, freeMemBytes: 20 * GiB, cpuCount: 16 };
  const io = (files: Record<string, string>): ProbeIO => ({ run: (c) => (c === 'nvidia-smi' ? smi : c === 'lspci' ? '01:00.0 "VGA compatible controller" "NVIDIA Corporation" "GA106 [GeForce RTX 3060 Lite Hash Rate]"\n' : null), read: () => null, exists: (p) => p in files });
  const without = probeHardware({ ...base, io: io({}), ortBinDir: '/e/bin' });
  assert.deepEqual(without.providers, ['cpu']);
  assert.equal(without.gpu?.vramGb, 12);
  const withCuda = probeHardware({ ...base, io: io({ [path.join('/e/bin', 'libonnxruntime_providers_cuda.so')]: '' }), ortBinDir: '/e/bin' });
  assert.deepEqual(withCuda.providers, ['cuda', 'cpu']);
});

test('probeHardware on oldwindows: DirectML is a path (any real GPU on Windows x64), from one PowerShell call', () => {
  const io = fixtureIO('oldwindows');
  const hw = probeHardware({ platform: 'win32', arch: 'x64', io, totalMemBytes: 3670016 * 1024, freeMemBytes: 1048576 * 1024, cpuCount: 4 });
  assert.equal(hw.ramGb, 3.5);
  assert.equal(hw.freeRamGb, 1);
  assert.equal(hw.cpu.model, 'Intel(R) Celeron(R) CPU J1900 @ 1.99GHz');
  assert.equal(hw.gpu?.name, 'Intel(R) HD Graphics');
  assert.deepEqual(hw.providers, ['dml', 'cpu']);
  assert.equal(io.calls.filter((c) => /powershell/i.test(c)).length, 1);
});

test('probeHardware on the founder’s Mac: CoreML, an Apple GPU, free memory left unknown (macOS keeps it in caches)', () => {
  const io = fixtureIO('founder-mac');
  const hw = probeHardware({ platform: 'darwin', arch: 'arm64', io, totalMemBytes: 16 * GiB, freeMemBytes: 0.4 * GiB, cpuCount: 10 });
  assert.equal(hw.ramGb, 16);
  assert.equal(hw.freeRamGb, null);
  assert.equal(hw.gpu?.vendor, 'apple');
  assert.deepEqual(hw.providers, ['coreml', 'cpu']);
});

test('probeHardware never throws: every command missing → CPU only, from what Node knows', () => {
  const io: ProbeIO = { run: () => null, read: () => null, exists: () => false };
  const hw = probeHardware({ platform: 'linux', arch: 'x64', io, totalMemBytes: 8 * GiB, freeMemBytes: 4 * GiB, cpuCount: 4, cpuModel: 'Some CPU' });
  assert.equal(hw.cpu.model, 'Some CPU');
  assert.equal(hw.cpu.threads, 4);
  assert.equal(hw.gpu, null);
  assert.deepEqual(hw.providers, ['cpu']);
});
