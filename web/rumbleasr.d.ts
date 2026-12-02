// Types for web/rumbleasr.js (the tests import it).

export const NFFT: number;
export const HOP: number;
export const NMEL: number;
export const WIN_FRAMES: number;
export const HIDDEN: number;
export function logMel(wav: Float32Array, melFilters: Float32Array): { mel: Float32Array; F: number };
export function encoderCalls(mel: Float32Array, F: number): { mw: Float32Array; valid: Float32Array; W: number; fr: number; nt: number }[];
export function embedRows(E8: Int8Array, ES: Float32Array, ids: number[], out: Float32Array, row0?: number): Float32Array;
export function rumbleMaxTokens(samples: number, rate?: number): number;
export function bpeDecoder(tok: unknown): (ids: number[]) => string;
export function rumbleHear(
  M: { ort: unknown; enc: unknown; dec: unknown; E8: Int8Array; ES: Float32Array; melFilters: Float32Array; pc: { prefix: number[]; suffix_en: number[]; eos: number[]; layers?: number; kv_heads?: number; head_dim?: number }; decode: (ids: number[]) => string },
  wav: Float32Array,
  o?: { run?: <T>(fn: () => T) => T | Promise<T>; maxNew?: number },
): Promise<{ text: string; tokens: number[]; melMs: number; encMs: number; decMs: number }>;
