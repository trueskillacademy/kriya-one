import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

// NAT-VOX3 · What this computer's processor can do, cheaply, once per process: its name and whether it has AVX / AVX2.
// The native voice engine (onnxruntime-node 1.31.1's prebuilt x64 binaries, and audio.cpp's ggml) is not run on an x64
// processor without AVX: on oldwindows (Intel Celeron J1900, Bay Trail, 2013: SSE4.2, no AVX) the ONNX voice daemon
// died with 0xC0000005 a few seconds into the voice setup, twice. Voice then runs in the window instead (ONNX Runtime
// Web: WebAssembly SIMD, which V8 needs only SSE4.1 for). arm64 (Apple silicon, Linux arm64) has no AVX and needs none.
//   Windows  IsProcessorFeaturePresent(PF_AVX_INSTRUCTIONS_AVAILABLE 39, PF_AVX2_INSTRUCTIONS_AVAILABLE 40) through
//            Windows PowerShell's Add-Type, the name from the registry; the name and a table of known families when
//            Add-Type can't run (constrained language mode).
//   Linux    /proc/cpuinfo: "model name" and the "flags" of the first processor.
//   macOS    sysctl machdep.cpu.brand_string, hw.optional.avx1_0, hw.optional.avx2_0 (Intel Macs).

export interface CpuFeatures {
  /** The processor's name ('' when unknown), e.g. "Intel(R) Celeron(R) CPU  J1900  @ 1.99GHz". */
  name: string;
  arch: string;
  /** true / false when known; null when it could not be told (never blocks). */
  avx: boolean | null;
  avx2: boolean | null;
  /** How it was told: the CPU itself (cpuid via the OS), /proc/cpuinfo, sysctl, the name (known family), or not at all. */
  source: 'cpuid' | 'proc' | 'sysctl' | 'name' | 'env' | 'none';
}

/** What the voice step and Settings say when voice is off for want of AVX (the fallback to the window is off). */
export const NO_AVX_VOICE_OFF = 'Voice needs a newer processor (AVX). Typing works as usual.';

/** Windows PowerShell 5.1 (and 7): the name first, so a failing Add-Type still names the processor. */
export const WIN_CPU_PROBE_PS = [
  "$ErrorActionPreference = 'Stop'",
  "try { 'name=' + (Get-ItemProperty 'HKLM:\\HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0').ProcessorNameString } catch { 'name=' }",
  "Add-Type -Namespace KriyaCpu -Name Feat -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern bool IsProcessorFeaturePresent(uint f);'",
  "'avx=' + [KriyaCpu.Feat]::IsProcessorFeaturePresent(39)",
  "'avx2=' + [KriyaCpu.Feat]::IsProcessorFeaturePresent(40)",
].join('; ');

/**
 * x64 families without AVX, by name (only when the OS can't be asked): Atom; the Bay Trail .. Jasper Lake Celeron /
 * Pentium J and N (J1900, N2840, N3050, N4000, N4020, J4125, N5000, N6000); the Celeron / Pentium G before Alder Lake
 * (G3900, G4560, G5400, G6400) and their mobile U / Y parts (2957U, 3865U, 4415U); Core 2; the first Core i (i5-750,
 * i7-920: three digits); AMD Phenom, Athlon II / 64, Turion. Not matched (they have AVX2): Intel N100 / N200, i3-N305,
 * Pentium Gold 7505 / 8505, Celeron G6900 and later.
 */
const NO_AVX_NAME_RE = [
  /\bAtom\b/i,
  /\b(Celeron|Pentium)\b.*\b[JN]\d{4}[A-Z]?\b/i,
  /\b(Celeron|Pentium)\b.*\b(G\d{3}|G[1-5]\d{3}|G6[0-6]\d{2})[A-Z]?\b/i,
  /\b(Celeron|Pentium)\b.*\b\d{4}[UY]\b/i,
  /\bCore(\(TM\))?\s*2\b|\bCore2\b/i,
  /\bCore(\(TM\))?\s+i[357]\s+CPU\s+([A-Z]\s+)?\d{3}[A-Z]{0,2}\b/i, // "i7 CPU 920", "i5 CPU M 520" (2nd gen on: "i5-2500K")
  /\bPhenom\b|\bAthlon(\(tm\))?\s+(II|64)\b|\bTurion\b/i,
];
export const knownNoAvx = (name: string): boolean => !!name && NO_AVX_NAME_RE.some((re) => re.test(name));

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

/** /proc/cpuinfo: the first processor's name and flags (x86 "flags", arm "Features"). */
export function parseCpuinfo(text: string, arch: string): CpuFeatures {
  const first = text.split(/\n\s*\n/)[0] ?? '';
  const field = (k: RegExp) => first.match(new RegExp(`^${k.source}\\s*:\\s*(.*)$`, 'mi'))?.[1] ?? '';
  const name = clean(field(/model name/) || field(/Model/) || field(/Hardware/));
  const flags = field(/flags/);
  if (!flags) return { name, arch, avx: null, avx2: null, source: arch === 'x64' ? 'none' : 'proc' };
  const set = new Set(flags.split(/\s+/));
  return { name, arch, avx: set.has('avx'), avx2: set.has('avx2'), source: 'proc' };
}

/** WIN_CPU_PROBE_PS's output ("name=…", "avx=True|False", "avx2=…"); the name's family when avx= is missing. */
export function parseWinCpuProbe(out: string, arch: string): CpuFeatures {
  const get = (k: string) => out.match(new RegExp(`^${k}=(.*)$`, 'mi'))?.[1]?.trim();
  const name = clean(get('name') ?? '');
  const b = (v: string | undefined) => (v === undefined ? null : /^true$/i.test(v) ? true : /^false$/i.test(v) ? false : null);
  const avx = b(get('avx'));
  const avx2 = b(get('avx2'));
  if (avx !== null) return { name, arch, avx, avx2, source: 'cpuid' };
  if (knownNoAvx(name)) return { name, arch, avx: false, avx2: false, source: 'name' };
  return { name, arch, avx: null, avx2: null, source: 'none' };
}

/** macOS sysctl: brand string and hw.optional.avx1_0 / avx2_0 ('' when the key isn't there: Apple silicon). */
export function parseMacSysctl(brand: string, avx1: string, avx2: string, arch: string): CpuFeatures {
  const n = (v: string) => (/^\s*1\s*$/.test(v) ? true : /^\s*0\s*$/.test(v) ? false : null);
  const a = n(avx1);
  return { name: clean(brand), arch, avx: a, avx2: n(avx2), source: a === null ? 'none' : 'sysctl' };
}

export interface ProbeCpuOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  /** Injectable for tests: run a program, its stdout (null when it can't run). */
  run?: (file: string, args: string[], timeoutMs: number) => string | null;
  readFile?: (file: string) => string | null;
}

const runDefault = (file: string, args: string[], timeoutMs: number): string | null => {
  try {
    const r = spawnSync(file, args, { encoding: 'utf8', timeout: timeoutMs, windowsHide: true });
    return r.status === 0 || r.stdout ? String(r.stdout ?? '') : null;
  } catch {
    return null;
  }
};
const readDefault = (f: string): string | null => {
  try {
    return fs.readFileSync(f, 'utf8');
  } catch {
    return null;
  }
};

let cached: { key: string; cpu: CpuFeatures } | null = null;

/** This computer's processor (cached per process unless something is injected). KRIYA_VOICE_CPU_AVX=0|1 overrides. */
export function probeCpuFeatures(opts: ProbeCpuOptions = {}): CpuFeatures {
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const env = opts.env ?? process.env;
  const injected = !!(opts.run || opts.readFile || opts.platform || opts.arch);
  const key = `${platform}:${arch}:${env.KRIYA_VOICE_CPU_AVX ?? ''}`;
  if (!injected && cached?.key === key) return cached.cpu;
  const run = opts.run ?? runDefault;
  const read = opts.readFile ?? readDefault;
  let cpu: CpuFeatures;
  if (env.KRIYA_VOICE_CPU_AVX === '0' || env.KRIYA_VOICE_CPU_AVX === '1') {
    const on = env.KRIYA_VOICE_CPU_AVX === '1';
    cpu = { name: '', arch, avx: on, avx2: on, source: 'env' };
  } else if (platform === 'linux') {
    const t = read('/proc/cpuinfo');
    cpu = t ? parseCpuinfo(t, arch) : { name: '', arch, avx: null, avx2: null, source: 'none' };
  } else if (platform === 'darwin') {
    const one = (k: string) => run('/usr/sbin/sysctl', ['-n', k], 3000) ?? '';
    cpu = parseMacSysctl(one('machdep.cpu.brand_string'), arch === 'x64' ? one('hw.optional.avx1_0') : '', arch === 'x64' ? one('hw.optional.avx2_0') : '', arch);
  } else if (platform === 'win32') {
    const sysRoot = env.SystemRoot || env.WINDIR || 'C:\\Windows';
    const ps = `${sysRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
    // Add-Type compiles a little C#: a second or two on an old PC, once per server start.
    const out = run(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', WIN_CPU_PROBE_PS], 20_000) ?? '';
    cpu = parseWinCpuProbe(out, arch);
  } else cpu = { name: '', arch, avx: null, avx2: null, source: 'none' };
  if (!injected) cached = { key, cpu };
  return cpu;
}

/** Can't the native voice engine run on this processor? Only a known "no AVX" on x64 (or KRIYA_VOICE_CPU_AVX=0) stops it. */
export function cpuBlocksNativeVoice(cpu: CpuFeatures): boolean {
  return (cpu.arch === 'x64' || cpu.source === 'env') && cpu.avx === false;
}

/** "Intel Celeron J1900" from "Intel(R) Celeron(R) CPU  J1900  @ 1.99GHz" (for a short line in Settings). */
export function shortCpuName(name: string): string {
  return clean(
    name
      .replace(/\((R|TM|tm)\)/g, '')
      .replace(/\bCPU\b/g, '')
      .replace(/@\s*[\d.]+\s*GHz/i, '')
      .replace(/\b(Processor|\d+-Core)\b/gi, ''),
  );
}
