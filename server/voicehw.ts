import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ortHostBinRel } from './voiceengineinstall.ts';

// NAT-VOX2: what this computer has for local voice, from cheap OS queries (never a driver install, never sudo):
// memory (total and free), the CPU (model, cores, threads, vector instructions), the GPUs (kind, own memory where it
// can be known) and the ONNX Runtime execution providers the voice engine can really use here. server/voiceselect.ts
// turns it (with the micro-benchmark, server/voicebench.ts) into the models 'auto' runs.
//
//   Linux    lscpu (else /proc/cpuinfo), /proc/meminfo, lspci -mm, nvidia-smi
//   macOS    sysctl, system_profiler SPDisplaysDataType
//   Windows  one PowerShell call: Get-CimInstance Win32_Processor / Win32_VideoController / Win32_OperatingSystem, and
//            kernel32 IsProcessorFeaturePresent for AVX / AVX2 / AVX-512
// Every query has a time limit and may fail: the probe then says less, it never throws.

export type OrtProvider = 'cpu' | 'dml' | 'coreml' | 'cuda';
export type GpuVendor = 'nvidia' | 'amd' | 'intel' | 'apple' | 'other';

export interface GpuInfo {
  name: string;
  vendor: GpuVendor;
  /** Built into the CPU and sharing its memory (Intel HD/UHD/Iris, AMD APUs). */
  integrated: boolean;
  /** One memory for CPU and GPU, all of it usable by the GPU (Apple silicon, NVIDIA GB10/Jetson). */
  unified: boolean;
  /** A software renderer or the Basic Display Adapter: not a GPU. */
  software: boolean;
  /** The GPU's own memory in GB, when it has some and it can be known; null otherwise. */
  vramGb: number | null;
}

export interface CpuInfo {
  model: string;
  cores: number | null;
  threads: number;
  /** Vector instructions that matter to ONNX Runtime: sse4.2 avx fma avx2 avx512 avx512vnni (x86), neon dotprod i8mm sve sve2 (Arm). */
  isa: string[];
  /** The ISA list is known (an empty one then means none of them, e.g. the Celeron J1900 has no AVX). */
  isaKnown?: boolean;
}

export interface HardwareInfo {
  os: NodeJS.Platform;
  arch: string;
  ramGb: number;
  /** Memory free for a new program (Linux MemAvailable, Windows FreePhysicalMemory); null on macOS (it keeps memory in caches it gives back). */
  freeRamGb: number | null;
  cpu: CpuInfo;
  gpus: GpuInfo[];
  /** The GPU that matters for voice (the strongest real one), or null. */
  gpu: GpuInfo | null;
  /** ONNX Runtime execution providers the voice engine can use here, best first; always ends with 'cpu'. */
  providers: OrtProvider[];
  /** Why a GPU is not a path (for "why" in Settings). */
  notes: string[];
}

export interface ProbeIO {
  run(cmd: string, args: string[], timeoutMs: number): string | null;
  read(p: string): string | null;
  exists(p: string): boolean;
}

export const realIO: ProbeIO = {
  run(cmd, args, timeoutMs) {
    try {
      const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, env: { ...process.env, LC_ALL: 'C' } });
      return r.status === 0 && r.stdout ? r.stdout : null;
    } catch {
      return null;
    }
  },
  read(p) {
    try {
      return fs.readFileSync(p, 'utf8');
    } catch {
      return null;
    }
  },
  exists: (p) => fs.existsSync(p),
};

const GiB = 1024 ** 3;
const gb1 = (bytes: number) => Math.round((bytes / GiB) * 10) / 10;
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------- parsers (pure; test/voicehw.test.ts)

const X86_ISA: [RegExp, string][] = [
  [/\bsse4_2\b/, 'sse4.2'],
  [/\bavx\b/, 'avx'],
  [/\bfma\b/, 'fma'],
  [/\bavx2\b/, 'avx2'],
  [/\bavx512f\b/, 'avx512'],
  [/\bavx512_?vnni\b/, 'avx512vnni'],
];
const ARM_ISA: [RegExp, string][] = [
  [/\basimd\b/, 'neon'],
  [/\basimddp\b/, 'dotprod'],
  [/\bi8mm\b/, 'i8mm'],
  [/\bsve\b/, 'sve'],
  [/\bsve2\b/, 'sve2'],
];
function isaFromFlags(flags: string): string[] {
  const f = ` ${flags.toLowerCase()} `;
  return [...X86_ISA, ...ARM_ISA].filter(([re]) => re.test(f)).map(([, n]) => n);
}

/** `lscpu` (LC_ALL=C). A big.LITTLE CPU lists one block per cluster: "10× Cortex-X925 + 10× Cortex-A725". */
export function parseLscpu(text: string): CpuInfo {
  const lines = text.split(/\r?\n/);
  const val = (l: string) => l.slice(l.indexOf(':') + 1).trim();
  let threads = 0;
  const clusters: { model: string; cores: number; sockets: number }[] = [];
  let flags = '';
  for (const l of lines) {
    if (/^CPU\(s\):/.test(l)) threads = Number(val(l)) || threads;
    else if (/^\s*Model name:/.test(l)) clusters.push({ model: squash(val(l)), cores: 0, sockets: 1 });
    else if (/^\s*Core\(s\) per (socket|cluster):/.test(l) && clusters.length) clusters.at(-1)!.cores = Number(val(l)) || 0;
    else if (/^\s*Socket\(s\):/.test(l) && clusters.length) clusters.at(-1)!.sockets = Number(val(l)) || 1;
    else if (/^\s*Flags:/.test(l)) flags += ` ${val(l)}`;
  }
  const cores = clusters.reduce((s, c) => s + c.cores * c.sockets, 0) || null;
  const model = clusters.length > 1 ? clusters.map((c) => `${c.cores * c.sockets}× ${c.model}`).join(' + ') : (clusters[0]?.model ?? '');
  return { model, cores, threads: threads || cores || 1, isa: isaFromFlags(flags), isaKnown: !!flags.trim() };
}

/** /proc/cpuinfo, when there is no lscpu: model name, logical CPUs, flags (x86) or Features (Arm). */
export function parseProcCpuinfo(text: string): CpuInfo {
  const procs = (text.match(/^processor\s*:/gm) ?? []).length;
  const model = squash(text.match(/^model name\s*:\s*(.+)$/m)?.[1] ?? text.match(/^Hardware\s*:\s*(.+)$/m)?.[1] ?? '');
  const flags = text.match(/^(?:flags|Features)\s*:\s*(.+)$/m)?.[1] ?? '';
  const cores = Number(text.match(/^cpu cores\s*:\s*(\d+)/m)?.[1]) || null;
  return { model, cores, threads: procs || 1, isa: isaFromFlags(flags), isaKnown: !!flags };
}

export function parseMeminfo(text: string): { totalBytes: number | null; availableBytes: number | null } {
  const kb = (k: string) => {
    const m = text.match(new RegExp(`^${k}:\\s*(\\d+)\\s*kB`, 'm'));
    return m ? Number(m[1]) * 1024 : null;
  };
  return { totalBytes: kb('MemTotal'), availableBytes: kb('MemAvailable') };
}

/** One GPU from its name: vendor, integrated / unified / software. */
export function classifyGpu(name: string, vramGb: number | null = null): GpuInfo {
  const n = squash(name);
  const l = n.toLowerCase();
  const software = /basic (display|render)|llvmpipe|lavapipe|swiftshader|softpipe|virtualbox|vmware svga|parallels|hyper-v|remote display|citrix/.test(l);
  let vendor: GpuVendor = 'other';
  if (/nvidia|geforce|quadro|tesla|rtx|gtx/.test(l)) vendor = 'nvidia';
  else if (/\bamd\b|\bati\b|radeon/.test(l)) vendor = 'amd';
  else if (/intel/.test(l)) vendor = 'intel';
  else if (/^apple\b|apple m\d/.test(l)) vendor = 'apple';
  const unified = vendor === 'apple' || (vendor === 'nvidia' && /gb10|tegra|orin|jetson|thor|xavier/.test(l));
  const integrated =
    !unified &&
    ((vendor === 'intel' && !/\barc\b/.test(l)) ||
      (vendor === 'amd' && (/radeon\(tm\) graphics|radeon graphics|vega \d+ graphics|\b[6-8]\d0m\b/.test(l) || /^amd radeon\(tm\)$/.test(l))));
  return { name: n, vendor: software ? 'other' : vendor, integrated: software ? false : integrated, unified: software ? false : unified, software, vramGb: integrated || unified || software ? null : vramGb };
}

/** `lspci -mm`: the display controllers. */
export function parseLspci(text: string): GpuInfo[] {
  const out: GpuInfo[] = [];
  for (const l of text.split(/\r?\n/)) {
    const q = [...l.matchAll(/"([^"]*)"/g)].map((m) => m[1]!);
    if (q.length < 3 || !/vga|3d|display/i.test(q[0]!)) continue;
    out.push(classifyGpu(`${q[1]} ${q[2]}`.replace(/Corporation|\[AMD\/ATI\]|Advanced Micro Devices, Inc\./g, '').trim()));
  }
  return out;
}

/** `nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader,nounits` ([N/A]: unified memory). */
export function parseNvidiaSmi(text: string): { name: string; vramGb: number | null }[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.split(',').map((s) => s.trim()))
    .filter((c) => c[0])
    .map((c) => {
      const mib = Number(c[1]);
      return { name: c[0]!, vramGb: Number.isFinite(mib) && mib > 0 ? Math.round((mib / 1024) * 10) / 10 : null };
    });
}

/** `sysctl hw.memsize hw.physicalcpu hw.logicalcpu machdep.cpu.brand_string hw.optional.*` (key: value lines). */
export function parseMacSysctl(text: string): { totalBytes: number | null; cpu: CpuInfo } {
  const kv = new Map<string, string>();
  for (const l of text.split(/\r?\n/)) {
    const i = l.indexOf(':');
    if (i > 0) kv.set(l.slice(0, i).trim(), l.slice(i + 1).trim());
  }
  const num = (k: string) => (kv.has(k) ? Number(kv.get(k)) : null);
  const isa: string[] = [];
  if (num('hw.optional.AdvSIMD') === 1 || num('hw.optional.neon') === 1 || num('hw.optional.arm64') === 1) isa.push('neon');
  if (num('hw.optional.arm.FEAT_DotProd') === 1) isa.push('dotprod');
  if (num('hw.optional.arm.FEAT_I8MM') === 1) isa.push('i8mm');
  if (num('hw.optional.avx1_0') === 1) isa.push('avx');
  if (num('hw.optional.avx2_0') === 1) isa.push('avx2');
  if (num('hw.optional.avx512f') === 1) isa.push('avx512');
  const threads = num('hw.logicalcpu') ?? num('hw.ncpu') ?? 1;
  return { totalBytes: num('hw.memsize'), cpu: { model: squash(kv.get('machdep.cpu.brand_string') ?? ''), cores: num('hw.physicalcpu'), threads, isa, isaKnown: kv.size > 0 } };
}

/** `system_profiler SPDisplaysDataType`: each "Chipset Model", with "VRAM (Total)" when it has its own. */
export function parseMacDisplays(text: string): GpuInfo[] {
  const out: GpuInfo[] = [];
  const blocks = text.split(/^\s*Chipset Model:/m).slice(1);
  for (const b of blocks) {
    const name = b.split(/\r?\n/)[0]!.trim();
    const vram = b.match(/VRAM \((?:Total|Dynamic, Max)\):\s*([\d.]+)\s*(GB|MB)/i);
    const vramGb = vram ? Number(vram[1]) / (vram[2]!.toUpperCase() === 'MB' ? 1024 : 1) : null;
    out.push(classifyGpu(name, /Dynamic/i.test(vram?.[0] ?? '') ? null : vramGb));
  }
  return out;
}

/** The Windows probe's JSON (WINDOWS_PROBE below). AdapterRAM is a uint32: ≥ 4 GB reads as ~4 GB, so it is not trusted then. */
export function parseWindowsProbe(text: string): { totalBytes: number | null; freeBytes: number | null; cpu: CpuInfo; gpus: GpuInfo[] } {
  const j = JSON.parse(text.replace(/^\uFEFF/, '')) as {
    cpu?: { Name?: string; NumberOfCores?: number; NumberOfLogicalProcessors?: number } | { Name?: string; NumberOfCores?: number; NumberOfLogicalProcessors?: number }[];
    gpu?: { Name?: string; AdapterRAM?: number } | { Name?: string; AdapterRAM?: number }[];
    os?: { TotalVisibleMemorySize?: number; FreePhysicalMemory?: number };
    isa?: { avx?: boolean; avx2?: boolean; avx512?: boolean };
  };
  const cpus = [j.cpu ?? []].flat();
  const c0 = cpus[0] ?? {};
  const isa = [j.isa?.avx && 'avx', j.isa?.avx2 && 'avx2', j.isa?.avx512 && 'avx512'].filter(Boolean) as string[];
  const gpus = [j.gpu ?? []]
    .flat()
    .filter((g) => g?.Name)
    .map((g) => {
      const ram = Number(g.AdapterRAM) || 0;
      const trusted = ram > 0 && ram < 4 * GiB - 64 * 1024 * 1024;
      return classifyGpu(g.Name!, trusted ? Math.round((ram / GiB) * 10) / 10 : null);
    })
    .filter((g) => !g.software);
  return {
    totalBytes: j.os?.TotalVisibleMemorySize ? j.os.TotalVisibleMemorySize * 1024 : null,
    freeBytes: j.os?.FreePhysicalMemory ? j.os.FreePhysicalMemory * 1024 : null,
    cpu: {
      model: squash(c0.Name ?? ''),
      cores: cpus.reduce((s, c) => s + (c.NumberOfCores ?? 0), 0) || null,
      threads: cpus.reduce((s, c) => s + (c.NumberOfLogicalProcessors ?? 0), 0) || 1,
      isa,
      isaKnown: !!j.isa,
    },
    gpus,
  };
}

/** One PowerShell call; Windows PowerShell 5.1 (every Windows 10/11) has all of it. */
export const WINDOWS_PROBE = [
  "$ErrorActionPreference='SilentlyContinue'",
  '$c=@(Get-CimInstance Win32_Processor | Select-Object Name,NumberOfCores,NumberOfLogicalProcessors)',
  '$g=@(Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM,AdapterCompatibility)',
  '$o=Get-CimInstance Win32_OperatingSystem | Select-Object TotalVisibleMemorySize,FreePhysicalMemory,Version',
  '$i=$null',
  "try { Add-Type -Namespace K -Name F -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern bool IsProcessorFeaturePresent(uint f);'; $i=@{avx=[K.F]::IsProcessorFeaturePresent(39);avx2=[K.F]::IsProcessorFeaturePresent(40);avx512=[K.F]::IsProcessorFeaturePresent(41)} } catch {}",
  '@{cpu=$c;gpu=$g;os=$o;isa=$i} | ConvertTo-Json -Compress -Depth 4',
].join('; ');

// ---------------------------------------------------------------- the probe

export interface ProbeOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  totalMemBytes?: number;
  freeMemBytes?: number;
  cpuCount?: number;
  cpuModel?: string;
  io?: ProbeIO;
  /** onnxruntime-node's native folder (bin/napi-v6/<platform>/<arch>; napi-v3 on Intel Macs): its CUDA provider library decides CUDA. */
  ortBinDir?: string | null;
  env?: NodeJS.ProcessEnv;
}

const gpuRank = (g: GpuInfo) => (g.software ? 0 : g.integrated ? 1 : g.vendor === 'other' ? 1 : g.unified ? 3 : 2) * 1000 + (g.vramGb ?? 0);

/** What this computer has for local voice. Synchronous, a few short commands (≤ 4 s each), never throws. */
export function probeHardware(o: ProbeOptions = {}): HardwareInfo {
  const platform = o.platform ?? process.platform;
  const arch = o.arch ?? process.arch;
  const io = o.io ?? realIO;
  const env = o.env ?? process.env;
  let totalBytes = o.totalMemBytes ?? os.totalmem();
  let freeBytes: number | null = o.freeMemBytes ?? os.freemem();
  let cpu: CpuInfo = { model: squash(o.cpuModel ?? os.cpus()[0]?.model ?? ''), cores: null, threads: o.cpuCount ?? (os.cpus().length || 1), isa: [] };
  let gpus: GpuInfo[] = [];
  const notes: string[] = [];
  const T = 4000;

  try {
    if (platform === 'linux') {
      const ls = io.run('lscpu', [], T);
      const c = ls ? parseLscpu(ls) : io.read('/proc/cpuinfo') ? parseProcCpuinfo(io.read('/proc/cpuinfo')!) : null;
      if (c) cpu = { ...c, model: c.model && !/^(aarch64|unknown)$/i.test(c.model) ? c.model : cpu.model || c.model, threads: c.threads || cpu.threads };
      const mi = io.read('/proc/meminfo');
      if (mi) {
        const m = parseMeminfo(mi);
        if (m.totalBytes) totalBytes = m.totalBytes;
        if (m.availableBytes) freeBytes = m.availableBytes;
      }
      gpus = parseLspci(io.run('lspci', ['-mm'], T) ?? '');
    } else if (platform === 'darwin') {
      const s = io.run('sysctl', ['hw.memsize', 'hw.physicalcpu', 'hw.logicalcpu', 'machdep.cpu.brand_string', 'hw.optional.AdvSIMD', 'hw.optional.arm64', 'hw.optional.arm.FEAT_DotProd', 'hw.optional.arm.FEAT_I8MM', 'hw.optional.avx1_0', 'hw.optional.avx2_0', 'hw.optional.avx512f'], T);
      if (s) {
        const m = parseMacSysctl(s);
        if (m.totalBytes) totalBytes = m.totalBytes;
        cpu = { ...m.cpu, model: m.cpu.model || cpu.model };
      }
      gpus = parseMacDisplays(io.run('system_profiler', ['SPDisplaysDataType'], 8000) ?? '');
      if (!gpus.length && arch === 'arm64') gpus = [classifyGpu(`Apple ${cpu.model.replace(/^Apple\s*/, '') || 'silicon'}`)];
      // macOS keeps memory in caches it hands back: its "free" says little. The selector uses a share of the total.
      freeBytes = null;
    } else if (platform === 'win32') {
      const ps = path.win32.join(env.SystemRoot || env.WINDIR || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const out = io.run(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', WINDOWS_PROBE], 15_000);
      if (out) {
        const w = parseWindowsProbe(out);
        if (w.totalBytes) totalBytes = w.totalBytes;
        if (w.freeBytes) freeBytes = w.freeBytes;
        cpu = { ...w.cpu, model: w.cpu.model || cpu.model, threads: w.cpu.threads || cpu.threads };
        gpus = w.gpus;
      }
    }
  } catch {
    // a parser met something it did not know: what Node says stands
  }

  // NVIDIA: the real name and memory (WMI's AdapterRAM caps at 4 GB; lspci has no memory).
  if (platform !== 'darwin' && gpus.some((g) => g.vendor === 'nvidia')) {
    const smi = parseNvidiaSmi(io.run('nvidia-smi', ['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader,nounits'], T) ?? '');
    if (smi.length) gpus = [...gpus.filter((g) => g.vendor !== 'nvidia'), ...smi.map((s) => classifyGpu(s.name, s.vramGb))];
  }
  gpus = gpus.filter((g) => !g.software);
  const gpu = [...gpus].sort((a, b) => gpuRank(b) - gpuRank(a))[0] ?? null;

  // The engine's execution providers (onnxruntime-node 1.31 ships: Windows x64 DirectML; macOS CoreML; Linux x64 CUDA
  // only with its CUDA provider library and an NVIDIA driver; Linux arm64 CPU only).
  const providers: OrtProvider[] = [];
  if (platform === 'win32' && arch === 'x64' && gpu) providers.push('dml');
  if (platform === 'darwin') providers.push('coreml');
  if (platform === 'linux' && gpu?.vendor === 'nvidia') {
    const lib = o.ortBinDir ? path.join(o.ortBinDir, 'libonnxruntime_providers_cuda.so') : '';
    if (arch !== 'x64') notes.push(`${gpu.name}: there is no CUDA build of the voice engine for linux/${arch}, so it runs on the processor`);
    else if (lib && io.exists(lib)) providers.push('cuda');
    else notes.push(`${gpu.name}: the voice engine has no CUDA provider installed, so it runs on the processor`);
  }
  if (platform === 'linux' && gpu && gpu.vendor !== 'nvidia') notes.push(`${gpu.name}: the voice engine has no GPU path on Linux for it`);
  if (platform === 'win32' && !gpu) notes.push('no graphics chip DirectML can use');
  providers.push('cpu');

  return {
    os: platform,
    arch,
    ramGb: gb1(totalBytes),
    freeRamGb: freeBytes === null ? null : gb1(freeBytes),
    cpu,
    gpus,
    gpu,
    providers,
    notes,
  };
}

/**
 * The hardware as an older capability check saw it (voicehost detectVoiceCapabilities: OS, arch, RAM, one GPU), for
 * when that is all there is (a VoiceHost given its capabilities, as tests do). CPU details stay unknown.
 */
export function hardwareFromCaps(caps: { os: NodeJS.Platform; arch: string; ramGb: number; gpu: { available: boolean; kind: string; name: string } }, threads = os.cpus().length || 4): HardwareInfo {
  const g = caps.gpu.available ? classifyGpu(caps.gpu.kind === 'metal' ? caps.gpu.name.replace(/\s*Metal$/, '') : caps.gpu.kind === 'cuda' && !/nvidia/i.test(caps.gpu.name) ? `NVIDIA ${caps.gpu.name}` : caps.gpu.name) : null;
  const gpu = g && caps.gpu.kind === 'metal' ? { ...g, vendor: 'apple' as const, unified: true, integrated: false } : g;
  const providers: OrtProvider[] = [];
  if (caps.os === 'win32' && caps.arch === 'x64' && gpu) providers.push('dml');
  if (caps.os === 'darwin') providers.push('coreml');
  providers.push('cpu');
  return { os: caps.os, arch: caps.arch, ramGb: caps.ramGb, freeRamGb: null, cpu: { model: '', cores: null, threads, isa: [] }, gpus: gpu ? [gpu] : [], gpu, providers, notes: [] };
}

/** onnxruntime-node's native folder inside the installed voice engine (for the CUDA check). */
export function ortBinDir(nodeModulesDir: string, platform: NodeJS.Platform = process.platform, arch: string = process.arch): string {
  return path.join(nodeModulesDir, 'onnxruntime-node', ...ortHostBinRel(platform, arch).split('/'));
}
