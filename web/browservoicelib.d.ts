// Types for web/browservoicelib.js, which the server imports too (server/one.ts, server/voicemodels.ts).

export type Dtype = string | Record<string, string>;
export interface VoiceModel {
  label: string;
  note: string;
  repo: string;
  kind: string;
  tier?: string;
  dtype: Record<string, Dtype>;
  mb: Record<string, number>;
  ramMb?: Record<string, number>;
  languages?: string[] | 'many';
  maxS?: number;
  needsGpu?: boolean | 'strict';
  heavy?: boolean;
  optIn?: boolean;
  bundled?: boolean;
  featured?: boolean;
  minTier?: GpuTierName;
  hosted?: boolean;
  rate?: number;
  voices?: Record<string, string>;
  files?: Record<string, string[]>;
  licence?: string;
  languageNote?: string;
  fallback?: string;
  tdt?: Record<string, unknown>;
  /** 'words': it says numbers as words (spokenNumbers puts digits). */
  numbers?: 'words';
}
export interface ParadeeVoiceInfo {
  id: string;
  label: string;
  accent: 'us' | 'uk';
  gender: 'female' | 'male';
  bundled: boolean;
  downloadBytes: number;
  gainDb: number;
}
export const PARADEE_VOICES: Record<string, ParadeeVoiceInfo>;
export const ASR_MODELS: Record<string, VoiceModel>;
export const TTS_MODELS: Record<string, VoiceModel & { voices: Record<string, string> }>;
export const VAD_MODEL: VoiceModel;
export const DEFAULT_ASR: string;
export const BASE_ASR: string;
export const GPU_CAPABLE_GFLOPS: number;
export const GPU_MODEST_GFLOPS: number;
export const GPU_SELFTEST_GFLOPS: number;
type Gpu = { f16?: boolean; maxBufferSize?: number; maxStorageBufferBindingSize?: number; architecture?: string; vendor?: string; description?: string; type?: string; isFallbackAdapter?: boolean };
export type GpuTierName = 'none' | 'weak' | 'mid' | 'strong';
export interface Sustained { gflops: number | null; first?: number | null; last?: number | null; batches?: number; batchMs?: number | null; ms?: number; base?: FrameStats; load?: FrameStats }
export interface FrameStats { frames: number; p95: number | null; longShare: number | null; max: number | null }
export interface GpuTier { tier: GpuTierName; kind: string; name: string; line: string; checked: 'none' | 'quick' | 'sustained'; reasons: string[]; offers: string[]; f16: boolean }
export const GPU_TIERS: GpuTierName[];
export const GPU_SUSTAINED: { mid: number; strong: number };
export const GPU_JANK: { weak: { addedP95: number; longShare: number }; mid: { addedP95: number; longShare: number } };
export const GPU_STRONG_OFFERS: string[];
export function gpuClass(gpu: Gpu | null): { kind: string; name: string; cap: GpuTierName; lowPower?: boolean };
export function gpuTier(o?: { gpu?: Gpu | null; gflops?: number | null; sustained?: Sustained | null; ramGb?: number | null; deviceMemory?: number | null; measured?: Record<string, number>; failed?: Record<string, unknown> }): GpuTier;
export function fitsHere(t: GpuTier | null, need?: { minTier?: GpuTierName; f16?: boolean }): { ok: boolean; why: string };
export const ASR_CHOICES: [string, string][];
export const ASR_IDLE_MS: number;
export const ASR_SLOW: number;
export function appleSilicon(o?: { platform?: string | null; gpu?: Gpu | null }): boolean;
export function slowAsr(id: string, measured?: Record<string, number>, stalled?: Record<string, number>): { id: string; text: string } | null;
export function asrFor(id: string, device: string, rec?: string | null, cpuChosen?: boolean, gate?: { capable?: boolean; measured?: Record<string, number> }): string;
export function gpuCapable(t: GpuTier | null | undefined, id?: string): boolean;
export function jspiHere(w?: unknown): boolean;
export function asrOffered(id: string, o?: { tier?: GpuTier | null; jspi?: boolean }): boolean;
export function asrFallsBack(model: string, e: unknown): boolean;
export function recommendAsr(o?: { gpu?: Gpu | null; gflops?: number | null; sustained?: Sustained | null; tier?: GpuTier | null; language?: string; ramGb?: number | null; deviceMemory?: number | null; measured?: Record<string, number>; mac?: boolean; failed?: Record<string, unknown> }): { id: string; why: string; tier: GpuTier };
export function serialQueue(): <T>(fn: () => T | Promise<T>) => Promise<T>;
export function asrTrap(e: unknown): boolean;
export function asrWatchdogMs(audioS: number): number;
export function betterAsr(chosen: string, rec: { id: string; why: string } | null): { id: string; why: string } | null;
export function gpuAdapter(g: unknown): Promise<unknown>;
export const DEFAULT_TTS: string;
export const WHISPER_LANGUAGES: Record<string, string>;
export function modelFiles(model: VoiceModel, device: string): string[];
export function pinUrl(url: string, revs: Record<string, string>): string;
export function upstreamUrl(url: string, ups: Record<string, string>): string;
export function pickDevice(choice: string, gpu: { architecture?: string; vendor?: string; description?: string } | null): 'webgpu' | 'wasm';
export function recommend(o: { gpu: { f16?: boolean; maxBufferSize?: number; architecture?: string; vendor?: string } | null; deviceMemory: number | null; ramGb: number | null }): { tier: 'light' | 'standard' | 'high'; realGpu: boolean; ram: number | null };
export function splitSentences(text: string, o?: { minChars?: number; maxChars?: number }): string[];
export function firstClause(s: string, o?: { minChars?: number; maxChars?: number }): string[];
export function speechChunks(text: string, o?: { minChars?: number; maxChars?: number; first?: { minChars?: number; maxChars?: number } }): string[];
export function cutPieces(audio: Float32Array, rate?: number, maxS?: number): number[];
export function whisperPromptText(words: string[], maxChars?: number): string;
export function promptEcho(text: string, prompt: string): boolean;
export function moonshineMaxTokens(samples: number, rate?: number): number;
export function resample(input: Float32Array, from: number, to: number): Float32Array;
export function wavBytes(samples: Float32Array, rate: number): Uint8Array;
export function suggestHighAccuracy(o: { gpu: { f16?: boolean; architecture?: string } | null; deviceMemory: number | null; maxBufferSize?: number }): boolean;
export function ttsFor(id: string, device: string, language?: string): string;
export function numberWords(n: number): string;
export function speakable(text: string): string;
export function guessPhonemes(word: string, letter?: (c: string) => string): string;
export function dtypeKey(model: VoiceModel, device: string, f16?: boolean): string;
export class VadGate {
  constructor(o?: { on?: number; off?: number; startFrames?: number; silenceMs?: number; minSpeechMs?: number; frameMs?: number; minDb?: number | null; holdMs?: number });
  speaking: boolean;
  minDb: number | null;
  needFrames: number;
  reset(): void;
  setMinDb(db: number | null): void;
  step(p: number, db?: number): 'start' | 'end' | null;
}
export const MIC_HOLD_MS: number;
export const MIC_DB_MIN: number;
export const MIC_DB_MAX: number;
export const MIC_DB_FLOOR: number;
export function dbfs(samples: ArrayLike<number>): number;
export function parseMicDb(v: unknown): number | null;
export function calibrateMicDb(levels: number[], marginDb?: number): number | null;
export function spokenNumbers(text: string): string;
