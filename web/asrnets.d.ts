// Types for web/asrnets.js (the tests import it).

export function fft(re: Float64Array, im: Float64Array): [Float64Array, Float64Array];
export function powerSpectrum(frame: ArrayLike<number>): Float64Array;
export function slaneyMel(sr: number, nFft: number, nMels: number, fmin?: number, fmax?: number): Float32Array[];
export function parakeetFeatures(audio: Float32Array, o?: { filters: Float32Array[]; nFft?: number; hop?: number; win?: number; preemph?: number; mode?: 'hf' | 'nemo' }): { feats: Float32Array; frames: number; valid: number; mels: number };
export function transpose(feats: Float32Array, frames: number, mels: number): Float32Array;
export function subsampled(frames: number, o?: { kernel?: number; stride?: number; layers?: number }): number;
export function tdtGreedy(o: { frames: number; vocab: number; blank: number; durations?: number[]; maxPerFrame?: number; eos?: number; step: (t: number) => Promise<ArrayLike<number>>; emit: (token: number) => Promise<void> }): Promise<number[]>;
export function piecesText(ids: number[], pieceOf: (id: number) => string | undefined): string;
export function parseVocabTxt(text: string): string[];
export function tokenizerPieces(json: unknown): string[];
