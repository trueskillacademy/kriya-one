// NAT-VOX2 (0.5.1): which listening (ASR) and speaking (TTS) models 'auto' runs on this computer, and why.
// Pure and deterministic: the same hardware (server/voicehw.ts) and benchmark (server/voicebench.ts) give the same
// answer. docs/voice-selection.md has the decision table, the thresholds and where every number comes from.
//
//  1. Low memory (< 6 GB): the smallest models, Moonshine tiny + Kitten TTS nano, always (the 0.5.0 rule; it is
//     detectProfile's 'low' row too). A benchmark never raises it.
//  2. A benchmark result: for each kind, the best-quality model whose predicted real-time factor (seconds of compute
//     per second of audio) is under the limit (ASR 0.3, TTS 0.5) and whose memory fits, with headroom; else the
//     smallest.
//  3. No benchmark yet: a conservative table on memory, a usable GPU yes/no and a weak CPU yes/no.

import { ASR_MODELS, TTS_MODELS } from '../web/browservoicelib.js';
import type { HardwareInfo, OrtProvider } from './voicehw.ts';

export type VoiceKind = 'asr' | 'tts';

export interface CatalogueEntry {
  id: string;
  kind: VoiceKind;
  label: string;
  /** Higher is better (English): ASR 0 Moonshine tiny … 3 Fluid Speech Mini; TTS 0 Kitten nano, 2 Supertonic 3. */
  quality: number;
  /** MB the voice daemon downloads for it: Hugging Face's listing at the pinned revision (server/voicemodels.ts REVISIONS). */
  downloadMb: number;
  /** Memory it adds to the voice daemon, MB (measured on spark-master: peak RSS with it loaded and running, minus before). */
  ramMb: number;
  /** GPU memory when it runs on a GPU provider, MB (its weights and activations; unified-memory GPUs take it from RAM). */
  vramMb: number;
  /** Real-time factor on one core of the calibration CPU divided by the reference workload's (benchmodel.ts) there. */
  cost1: number;
  /** How much faster 2 and 4 threads run it than 1 (measured; it never gets slower with more threads here). */
  speedup: { 2: number; 4: number };
  /** Providers the daemon's driver runs its heavy part on, besides the CPU (server/voicedaemon/drivers.ts). */
  gpuProviders: OrtProvider[];
  languages: 'en' | 'many';
  /** In 'auto' at all (opt-in models are chosen by hand only: heavy, or a GPL runtime). */
  auto: boolean;
}

// Measured on spark-master (GB10, pinned to its Cortex-X925 cores, onnxruntime-node 1.31.1 CPU, 12 Dec 2026; a 10.35 s
// English take, median of 3 runs after a warm-up): calibrate/ in the NAT-VOX2 job folder (calibration-x925.jsonl,
// calibrate.mts, analyze.mjs) has every run. cost1 = RTF(1 thread) / refRtf1. Checked on the GB10's slower
// Cortex-A725 cores (2.8× slower per core): the predictions were 1–61 % slower than measured, 27 % median, never faster
// (docs/voice-selection.md): on the safe side. ramMb: the highest of the 1/2/4-thread runs (Supertonic 3: its 4-thread peak, 525 MB).
const C = (
  id: string,
  kind: VoiceKind,
  quality: number,
  downloadMb: number,
  ramMb: number,
  vramMb: number,
  cost1: number,
  s2: number,
  s4: number,
  gpuProviders: OrtProvider[],
  languages: 'en' | 'many',
  auto: boolean,
): CatalogueEntry => ({
  id,
  kind,
  label: (kind === 'asr' ? (ASR_MODELS as Record<string, { label: string }>) : (TTS_MODELS as Record<string, { label: string }>))[id]?.label ?? id,
  quality,
  downloadMb,
  ramMb,
  vramMb,
  cost1,
  speedup: { 2: s2, 4: Math.max(s2, s4) },
  gpuProviders,
  languages,
  auto,
});

export const CATALOGUE: CatalogueEntry[] = [
  // ASR. The transformers.js and TDT drivers run quantized weights: CPU on a Mac (CoreML wants fp32), DirectML on Windows.
  C('moonshine-tiny', 'asr', 0, 32.1, 150, 300, 4.5, 1.21, 1.26, ['dml', 'cuda'], 'en', true),
  C('moonshine-base', 'asr', 1, 66.9, 240, 450, 8.38, 1.28, 1.52, ['dml', 'cuda'], 'en', true),
  C('parakeet-110m', 'asr', 2, 100.7, 225, 400, 3.9, 1.33, 1.6, ['dml', 'cuda'], 'en', true),
  C('fluid-speech-mini', 'asr', 3, 300.4, 425, 900, 37.01, 1.86, 3.14, ['dml', 'cuda'], 'en', true),
  C('whisper-base', 'asr', 1, 79.7, 485, 700, 19.07, 1.46, 1.97, ['dml', 'cuda'], 'many', true),
  C('whisper-large-v3-turbo', 'asr', 2, 761.9, 2480, 2800, 432.96, 1.99, 3.66, ['dml', 'cuda'], 'many', true),
  C('parakeet-ultra', 'asr', 4, 496.9, 665, 1000, 12.76, 1.69, 2.39, ['dml', 'cuda'], 'en', false),
  // TTS. Kitten's driver always runs on the CPU; Supertonic's fp32 graphs take CoreML and DirectML.
  C('kitten-nano', 'tts', 0, 22.6, 310, 0, 16.58, 1.64, 2.66, [], 'en', true),
  C('supertonic-3', 'tts', 2, 399.5, 525, 1000, 63.96, 2.01, 2.32, ['dml', 'coreml', 'cuda'], 'many', true),
];

export const SMALLEST: Record<VoiceKind, string> = { asr: 'moonshine-tiny', tts: 'kitten-nano' };
/** Real-time factor limits: a reply must start fast (TTS), and dictation must keep up with a long take (ASR). */
export const RTF_LIMIT: Record<VoiceKind, number> = { asr: 0.3, tts: 0.5 };
/** Below this much RAM, the smallest models only (the 0.5.0 rule; voicedaemon/runtime.ts detectProfile 'low'). */
export const LOW_RAM_GB = 6;
/** The voice daemon itself (Node, ONNX Runtime, transformers.js) before any model: measured ~260 MB on spark-master. */
export const DAEMON_BASE_MB = 260;
/** Model memory is counted with this margin (allocator growth, longer takes than the calibration's 10 s). */
export const RAM_MARGIN = 1.25;
/** What voice may take: free RAM minus 1 GB for everything else, and never more than 40 % of the computer's RAM. */
export const HEADROOM_MB = 1024;
export const MAX_SHARE = 0.4;
/** macOS (free RAM unknown): 25 % of RAM. */
export const UNKNOWN_FREE_SHARE = 0.25;
/** A GPU provider's prediction gets at most this much credit over the CPU's (it is not calibrated per GPU). */
export const MAX_GPU_CREDIT = 4;

export interface BenchProvider {
  ok: boolean;
  refRtf?: number;
  refRtf1?: number;
  gflops?: number;
  sessionMs?: number;
  runs?: number;
  error?: string;
}

/** What server/voicebench.ts keeps (voice-bench.json). */
export interface BenchResult {
  at: string;
  ok: boolean;
  /** The thread count the daemon uses (detectProfile intraOpNumThreads), the one the test ran at. */
  threads: number;
  providers: Partial<Record<OrtProvider, BenchProvider>>;
  baseRssMb: number;
  peakRssMb: number;
  ms: number;
  error?: string;
  stopped?: string;
}

export interface ModelRow {
  id: string;
  kind: VoiceKind;
  label: string;
  quality: number;
  downloadMb: number;
  ramMb: number;
  /** Where it would run: 'cpu' or a GPU provider. */
  provider: OrtProvider;
  /** Predicted real-time factor here (null: no benchmark, or not calibrated). */
  rtf: number | null;
  fits: boolean;
  fast: boolean | null;
  auto: boolean;
  /** Why it was not picked (or 'picked'). */
  verdict: string;
}

export interface VoiceSelection {
  asr: string;
  tts: string;
  rule: 'low-ram' | 'measured' | 'table';
  /** The table row used (rule 'table' and 'low-ram'). */
  row?: string;
  /** One line for Settings: "<facts> → <ASR> + <TTS>". */
  why: string;
  facts: string[];
  budgetMb: number;
  asrRows: ModelRow[];
  ttsRows: ModelRow[];
}

const entry = (id: string) => CATALOGUE.find((c) => c.id === id)!;
const r2 = (n: number) => (n >= 0.1 ? Math.round(n * 100) / 100 : Math.round(n * 1000) / 1000);
const GPU_EPS: OrtProvider[] = ['cuda', 'dml', 'coreml'];

/** The daemon's ONNX thread count on this hardware (voicedaemon/runtime.ts detectProfile, the same rule). */
export function daemonThreads(hw: Pick<HardwareInfo, 'ramGb' | 'cpu'>): number {
  const cpus = Math.max(1, hw.cpu.threads);
  return hw.ramGb < 6 ? Math.min(2, cpus) : hw.ramGb < 14 ? Math.min(4, cpus) : Math.min(6, cpus);
}

/** How much memory voice may take here, MB. */
export function memoryBudgetMb(hw: Pick<HardwareInfo, 'ramGb' | 'freeRamGb'>): number {
  const total = hw.ramGb * 1024;
  if (hw.freeRamGb === null) return Math.round(total * UNKNOWN_FREE_SHARE);
  return Math.max(0, Math.round(Math.min(hw.freeRamGb * 1024 - HEADROOM_MB, total * MAX_SHARE)));
}

/** A weak CPU for voice: fewer than 4 threads, or an x86 CPU without AVX2 (ONNX Runtime's fast kernels need it). */
export function weakCpu(hw: Pick<HardwareInfo, 'cpu' | 'arch'>): boolean {
  if (hw.cpu.threads < 4) return true;
  const x86 = hw.arch === 'x64' || hw.arch === 'ia32';
  return x86 && (hw.cpu.isaKnown ?? hw.cpu.isa.length > 0) ? !hw.cpu.isa.includes('avx2') : false;
}

/** A GPU the voice engine can use: a GPU execution provider here and a GPU that is not built into an older CPU. */
export function usableGpu(hw: Pick<HardwareInfo, 'gpu' | 'providers'>): boolean {
  return !!hw.gpu && !hw.gpu.integrated && hw.providers.some((p) => GPU_EPS.includes(p));
}

/** Predicted real-time factor of a model here, from the benchmark: on the CPU, and on a GPU provider when it is faster. */
export function predictRtf(c: CatalogueEntry, bench: BenchResult, hw: Pick<HardwareInfo, 'gpu' | 'providers'>): { rtf: number | null; provider: OrtProvider } {
  const cpu = bench.providers.cpu;
  const ref1 = cpu?.ok ? (cpu.refRtf1 ?? cpu.refRtf) : undefined;
  if (!c.cost1 || !ref1) return { rtf: null, provider: 'cpu' };
  const t = bench.threads >= 4 ? 4 : bench.threads >= 2 ? 2 : 1;
  const speed = t === 1 ? 1 : c.speedup[t];
  const onCpu = (c.cost1 * ref1) / speed;
  let best = { rtf: onCpu, provider: 'cpu' as OrtProvider };
  // A GPU provider the model's driver uses, that ran the test faster than the CPU did at the daemon's threads.
  for (const ep of GPU_EPS) {
    const g = bench.providers[ep];
    if (!g?.ok || !g.refRtf || !cpu?.refRtf || !c.gpuProviders.includes(ep) || !hw.providers.includes(ep) || (hw.gpu?.integrated && ep !== 'coreml')) continue;
    const credit = Math.min(MAX_GPU_CREDIT, cpu.refRtf / g.refRtf);
    if (credit > 1 && onCpu / credit < best.rtf) best = { rtf: onCpu / credit, provider: ep };
  }
  return { rtf: r2(best.rtf), provider: best.provider };
}

function rowsFor(kind: VoiceKind, hw: HardwareInfo, bench: BenchResult | null, language: string): ModelRow[] {
  const english = !language || language === 'en';
  return CATALOGUE.filter((c) => c.kind === kind)
    .map((c) => {
      const p = bench ? predictRtf(c, bench, hw) : { rtf: null, provider: 'cpu' as OrtProvider };
      return {
        id: c.id,
        kind,
        label: c.label,
        quality: c.quality,
        downloadMb: c.downloadMb,
        ramMb: c.ramMb,
        provider: p.provider,
        rtf: p.rtf,
        fits: true,
        fast: p.rtf === null ? null : p.rtf < RTF_LIMIT[kind],
        // TTS speaks English here (every model); ASR: English models for English, multilingual ones otherwise.
        auto: c.auto && (kind === 'tts' || (english ? c.languages === 'en' : c.languages === 'many')),
        verdict: '',
      };
    })
    .sort((a, b) => b.quality - a.quality || a.ramMb - b.ramMb);
}

const label = (id: string) => entry(id)?.label ?? id;
const gb = (n: number) => `${n >= 10 ? Math.round(n) : Math.round(n * 10) / 10} GB`;

/** The facts the choice rests on, short, for "why". */
function factsOf(hw: HardwareInfo, bench: BenchResult | null): string[] {
  const f = [`${gb(hw.ramGb)} RAM`];
  if (usableGpu(hw)) f.push(`${hw.gpu!.name} (${hw.providers.find((p) => GPU_EPS.includes(p))!.toUpperCase()})`);
  else f.push(hw.gpu ? `no usable GPU (${hw.gpu.name}${hw.gpu.integrated ? ', integrated' : ''})` : 'no usable GPU');
  const cpu = bench?.providers.cpu;
  if (cpu?.ok && cpu.refRtf1) f.push(`CPU RTF ${r2(cpu.refRtf1)} on the test`);
  else if (weakCpu(hw)) f.push(`slow CPU (${hw.cpu.threads} threads${hw.arch === 'x64' && hw.cpu.isaKnown && !hw.cpu.isa.includes('avx2') ? ', no AVX2' : ''})`);
  return f;
}

/**
 * The models 'auto' runs here. hw: probeHardware(); bench: the last micro-benchmark (null: none yet); language:
 * Settings' language ('en' by default; any other picks among the multilingual models).
 */
export function selectVoiceModels(hw: HardwareInfo, bench: BenchResult | null = null, opts: { language?: string } = {}): VoiceSelection {
  const language = opts.language ?? 'en';
  const english = !language || language === 'en';
  const budgetMb = memoryBudgetMb(hw);
  const asrRows = rowsFor('asr', hw, bench, language);
  const ttsRows = rowsFor('tts', hw, bench, language);
  const measured = !!bench?.ok && !!bench.providers.cpu?.ok;
  const facts = factsOf(hw, measured ? bench : null);
  const done = (asr: string, tts: string, rule: VoiceSelection['rule'], row?: string): VoiceSelection => {
    for (const r of [...asrRows, ...ttsRows]) if (r.id === asr || r.id === tts) r.verdict = 'picked';
    return { asr, tts, rule, ...(row ? { row } : {}), why: `${facts.join(', ')} → ${label(asr)} + ${label(tts)}`, facts, budgetMb, asrRows, ttsRows };
  };
  const mark = (rows: ModelRow[], why: string) => rows.forEach((r) => r.verdict || (r.verdict = why));

  // 1. The 0.5.0 rule: low memory → the smallest, whatever a test says.
  if (hw.ramGb < LOW_RAM_GB) {
    mark(asrRows, `under ${LOW_RAM_GB} GB of RAM: the smallest model only`);
    mark(ttsRows, `under ${LOW_RAM_GB} GB of RAM: the smallest model only`);
    return done(SMALLEST.asr, SMALLEST.tts, 'low-ram', `< ${LOW_RAM_GB} GB`);
  }

  // 2. Measured: the best quality that is fast enough and fits, ASR first, then TTS in what is left.
  if (measured) {
    const single = hw.ramGb < 4.5;
    let left = budgetMb - DAEMON_BASE_MB;
    // Every row gets its verdict (Settings lists them all); the first that passes is the pick.
    const pick = (rows: ModelRow[], kind: VoiceKind, room: number) => {
      let picked: ModelRow | null = null;
      for (const r of rows) {
        if (r.verdict) continue;
        if (!r.auto) {
          r.verdict = !entry(r.id).auto ? 'opt-in only (chosen by hand)' : english ? 'for other languages' : 'English only';
          continue;
        }
        const need = r.ramMb * RAM_MARGIN;
        r.fits = need <= room;
        if (r.rtf === null) r.verdict = 'not calibrated';
        else if (!r.fast) r.verdict = `too slow here (RTF ${r.rtf} ≥ ${RTF_LIMIT[kind]})`;
        else if (!r.fits) r.verdict = `needs ${Math.round(need)} MB, ${Math.max(0, Math.round(room))} MB free for it`;
        else if (picked) r.verdict = `fits, but ${picked.label} ${kind === 'asr' ? 'hears better' : 'sounds better'}`;
        else picked = r;
      }
      return picked;
    };
    const a = pick(asrRows, 'asr', left);
    if (a && !single) left -= a.ramMb * RAM_MARGIN;
    const t = pick(ttsRows, 'tts', left);
    const asr = a?.id ?? (english ? SMALLEST.asr : 'whisper-base');
    const tts = t?.id ?? SMALLEST.tts;
    return done(asr, tts, 'measured');
  }

  // 3. No test yet: the table (docs/voice-selection.md). Conservative: the test can only move a computer up.
  const gpu = usableGpu(hw);
  const apple = hw.gpu?.vendor === 'apple';
  let asr: string;
  let tts: string;
  let row: string;
  if (weakCpu(hw)) [asr, tts, row] = [SMALLEST.asr, SMALLEST.tts, 'slow CPU'];
  else if (!gpu) [asr, tts, row] = ['parakeet-110m', 'kitten-nano', `≥ ${LOW_RAM_GB} GB, no usable GPU`];
  else if (hw.ramGb < 14) [asr, tts, row] = [apple ? 'fluid-speech-mini' : 'parakeet-110m', 'supertonic-3', '6–14 GB with a GPU'];
  else [asr, tts, row] = [apple ? 'fluid-speech-mini' : 'parakeet-110m', 'supertonic-3', '≥ 14 GB with a GPU'];
  if (!english) asr = gpu && hw.ramGb >= 14 ? 'whisper-large-v3-turbo' : 'whisper-base';
  mark(asrRows, 'no test yet: the table’s choice is another');
  mark(ttsRows, 'no test yet: the table’s choice is another');
  return done(asr, tts, 'table', row);
}
