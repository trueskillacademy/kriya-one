export const PAUSE_SEC_MIN: number;
export const PAUSE_SEC_MAX: number;
export const PAUSE_SEC_DEFAULT: number;
export const CALIBRATE_MS_DEFAULT: number;
export const TTS_GUARD_MS: number;
export const DEFAULT_THRESHOLD_DB: number;

export function clampPauseSec(v: unknown): number;
export function migrateHandsFreeSetting(opts?: {
  savedNew?: string | null;
  savedLegacy?: string | null;
  serverStatus?: { browser?: { autoStop?: boolean; handsFree?: boolean }; native?: { autoStop?: boolean; handsFree?: boolean }; engine?: string } | null;
}): boolean;

/** A 16 kHz take cut nearer to its words, or null when there is no sound in it. */
export function closeCut(pcm: Float32Array, o: { thresholdDb?: number; before: number; after: number }): Float32Array<ArrayBuffer> | null;
export class HandsFreeDetector {
  pauseSec: number;
  calibrateMs: number;
  thresholdDb: number;
  noiseFloorDb: number | null;
  state: 'calibrating' | 'listening';
  ttsPlaying: boolean;
  closed: boolean;
  readonly speaking: boolean;
  constructor(opts?: {
    pauseSec?: number;
    calibrateMs?: number;
    marginDb?: number;
    minThresholdDb?: number;
    initialThresholdDb?: number | null;
    skipCalibration?: boolean;
    /** A take with less speech than this (300) doesn't end at the pause: it waits for more. */
    minSpeechMs?: number;
    /** Somebody may talk while the room is measured: onStart is then told how many ms ago the sentence began. */
    keepHeard?: boolean;
    onStart?: ((agoMs?: number) => void) | null;
    onEnd?: (() => void) | null;
    onCalibrated?: ((info: { thresholdDb: number; noiseFloorDb: number; clean: boolean }) => void) | null;
  });
  readonly progress: number;
  setPauseSec(sec: number): void;
  setMinDb(db: number): void;
  setTtsPlaying(playing: boolean): void;
  recalibrate(): void;
  reset(): void;
  close(): void;
  feed(samples: Float32Array, rate?: number): void;
}
