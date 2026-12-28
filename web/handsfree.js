// NAT-HANDSFREE1: simple, local hands-free voice detection that works for ALL voice modes (browser, native, servers).
// Reuses VadGate, dbfs, calibrateMicDb and resample from web/browservoicelib.js — no extra library, no WASM download
// needed when using audio servers. Pure (no DOM), so node unit tests drive it directly with synthetic audio streams.

import { calibrateMicDb, dbfs, MIC_DB_MAX, MIC_DB_MIN, resample, VadGate } from './browservoicelib.js';

export const PAUSE_SEC_MIN = 0.5;
export const PAUSE_SEC_MAX = 3.0;
export const PAUSE_SEC_DEFAULT = 1.0;
export const CALIBRATE_MS_DEFAULT = 1500;
export const TTS_GUARD_MS = 250;
export const DEFAULT_THRESHOLD_DB = -45;
const FRAME_SAMPLES = 512; // 32 ms at 16 kHz (matches VadGate's frameMs)
const FRAME_MS = 32;
const HYSTERESIS_DB = 4;

// A room's own noise, a loud fan too, stays within a few dB. A voice goes up and down, and its pauses are the room.
const TALK_SPREAD_DB = 15; // a voice with pauses in it, from the quiet end to the loud end
const TALK_ONLY_DB = 6; // a voice without any pause, when all of it is loud
const TALK_ONLY_FROM_DB = -30;
const UNDER_VOICE_DB = 12; // then the threshold stays this far under it
// A microphone that opens gives nothing, or next to nothing, for some tenths of a second. What follows is the room when it
// comes up once and then stays: no voice keeps within this for a second.
const ROOM_SPREAD_DB = 6;
/** The levels of a room in which somebody talked: { room: its quiet moments, voice: its middle }, else null. */
function talkedOver(levels) {
  const sorted = [...levels].sort((a, b) => a - b);
  const near = sorted[Math.floor(sorted.length * 0.5)] - ROOM_SPREAD_DB;
  const open = levels.slice(levels.findIndex((l) => l >= near)).sort((a, b) => a - b);
  if (open[Math.min(open.length - 1, Math.floor(open.length * 0.95))] - open[Math.floor(open.length * 0.1)] < ROOM_SPREAD_DB && open.length * FRAME_MS >= 1000) return null;
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
  const spread = at(0.95) - at(0.1);
  const talked = (at(0.95) >= DEFAULT_THRESHOLD_DB && spread >= TALK_SPREAD_DB) || (at(0.1) >= TALK_ONLY_FROM_DB && spread >= TALK_ONLY_DB);
  return talked ? { room: sorted.slice(0, Math.max(1, Math.ceil(sorted.length * 0.1))), voice: at(0.5) } : null;
}

/**
 * COMPANION1: a take (16 kHz mono) cut nearer to its words: from `before` s ahead of the first sound to `after` s behind the
 * last, where a sound is what the detector counts as one. null: there is none in it.
 */
export function closeCut(pcm, { thresholdDb = DEFAULT_THRESHOLD_DB, before, after }) {
  let first = -1;
  let last = 0;
  for (let i = 0; i + FRAME_SAMPLES <= pcm.length; i += FRAME_SAMPLES) {
    if (dbfs(pcm.subarray(i, i + FRAME_SAMPLES)) < thresholdDb - HYSTERESIS_DB) continue;
    if (first < 0) first = i;
    last = i + FRAME_SAMPLES;
  }
  return first < 0 ? null : pcm.slice(Math.max(0, first - Math.round(before * 16000)), Math.min(pcm.length, last + Math.round(after * 16000)));
}

/** Clamp a silence-before-sending value (seconds) to [0.5, 3.0], rounded to 0.1 s; the default where none is saved. */
export function clampPauseSec(v) {
  if (v === null || v === undefined || v === '') return PAUSE_SEC_DEFAULT;
  const n = Number(v);
  if (!Number.isFinite(n)) return PAUSE_SEC_DEFAULT;
  const clamped = Math.min(PAUSE_SEC_MAX, Math.max(PAUSE_SEC_MIN, n));
  return Math.round(clamped * 10) / 10;
}

/**
 * Migrate legacy VAD / hands-free settings to the unified "Hands-free: send automatically when I stop talking" setting.
 * Priority: explicit new browser setting ('1'/'0') > legacy upa.handsFree ('1'/'0') > server/browser/native autoStop or handsFree.
 */
export function migrateHandsFreeSetting({ savedNew = null, savedLegacy = null, serverStatus = null } = {}) {
  if (savedNew === '1' || savedNew === '0') return savedNew === '1';
  if (savedLegacy === '1' || savedLegacy === '0') return savedLegacy === '1';
  const b = serverStatus?.browser;
  const n = serverStatus?.native;
  if (b?.autoStop === true || b?.handsFree === true) return true;
  if (n?.autoStop === true || n?.handsFree === true) return true;
  return false;
}

/**
 * Local hands-free detector:
 *   1. Calibrates room background noise for `calibrateMs` (~1.5 s) and sets speech threshold above it.
 *   2. Detects speech start and silence-based end via VadGate (configurable `pauseSec` in seconds).
 *      keepHeard (only Companion asks for it, COMPANION1): someone may already talk while the room is measured. Then the
 *      quiet moments between the words are the room, and what was said meanwhile starts a take, told how long ago.
 *   3. Mutes detection completely while Kriya's own TTS is playing (+ a short echo tail guard).
 */
export class HandsFreeDetector {
  constructor({
    pauseSec = PAUSE_SEC_DEFAULT,
    calibrateMs = CALIBRATE_MS_DEFAULT,
    marginDb = 10,
    minThresholdDb = -55,
    initialThresholdDb = null,
    skipCalibration = false,
    keepHeard = false,
    minSpeechMs = 300, // a take with less speech than this waits for more before it ends
    onStart = null,
    onEnd = null,
    onCalibrated = null,
  } = {}) {
    this.pauseSec = clampPauseSec(pauseSec);
    this.calibrateMs = Math.max(300, Number(calibrateMs) || CALIBRATE_MS_DEFAULT);
    this.marginDb = marginDb;
    this.keepHeard = keepHeard;
    this.minThresholdDb = minThresholdDb;
    this.onStart = onStart;
    this.onEnd = onEnd;
    this.onCalibrated = onCalibrated;
    this.thresholdDb = typeof initialThresholdDb === 'number' && Number.isFinite(initialThresholdDb) ? initialThresholdDb : DEFAULT_THRESHOLD_DB;
    this.noiseFloorDb = null;
    this.state = skipCalibration ? 'listening' : 'calibrating';
    this.ttsPlaying = false;
    this.ttsGuardFrames = 0;
    this.closed = false;
    this._pending = new Float32Array(0);
    this._calLevels = [];
    this.gate = new VadGate({
      on: 0.5,
      off: 0.35,
      startFrames: 3,
      silenceMs: Math.round(this.pauseSec * 1000),
      minSpeechMs,
      frameMs: FRAME_MS,
      minDb: this.thresholdDb,
    });
  }

  get speaking() {
    return this.gate.speaking;
  }

  /** How much of the room is measured by now: 0 to 1 (1 also when nothing is being measured). */
  get progress() {
    return this.state === 'calibrating' ? Math.min(1, (this._calLevels.length * FRAME_MS) / this.calibrateMs) : 1;
  }

  setPauseSec(sec) {
    this.pauseSec = clampPauseSec(sec);
    this.gate.silenceFrames = Math.ceil((this.pauseSec * 1000) / FRAME_MS);
  }

  setMinDb(db) {
    if (typeof db === 'number' && Number.isFinite(db)) {
      this.thresholdDb = Math.min(MIC_DB_MAX, Math.max(MIC_DB_MIN + 1, Math.round(db)));
      this.gate.setMinDb(this.thresholdDb);
    }
  }

  /** Mute detection while Kriya's own TTS is playing (plus a brief echo tail guard when TTS ends). */
  setTtsPlaying(playing) {
    const on = !!playing;
    if (on) {
      this.ttsPlaying = true;
      this.ttsGuardFrames = 0;
      this.gate.reset();
    } else if (this.ttsPlaying) {
      this.ttsPlaying = false;
      this.ttsGuardFrames = Math.ceil(TTS_GUARD_MS / FRAME_MS);
      this.gate.reset();
    }
  }

  /** Re-enter background-noise calibration (1–2 s), then return to listening. */
  recalibrate() {
    this._calLevels = [];
    this.gate.reset();
    this.state = 'calibrating';
  }

  reset() {
    this.gate.reset();
  }

  /**
   * OSVOICE1: another detector heard the start of what is fed here (the listener's, which opened this take). This one cuts
   * the sound into frames at other places, and a short word only just over the threshold may be a frame too short for it:
   * without a start it would never tell the end. The threshold and the pause stay as they are.
   */
  begun() {
    if (this.gate.speaking) return;
    Object.assign(this.gate, { speaking: true, speech: this.gate.needFrames, above: 0, below: 0 });
  }

  close() {
    this.closed = true;
    this.gate.reset();
    this._pending = new Float32Array(0);
    this._calLevels = [];
  }

  /** Feed a chunk of mono float PCM at `rate` Hz (e.g. 48000 or 16000). */
  feed(samples, rate = 16000) {
    if (this.closed || !samples?.length) return;
    const x = rate === 16000 ? samples : resample(samples, rate, 16000);
    const all = new Float32Array(this._pending.length + x.length);
    all.set(this._pending);
    all.set(x, this._pending.length);
    let i = 0;
    for (; i + FRAME_SAMPLES <= all.length; i += FRAME_SAMPLES) {
      this._stepFrame(all.subarray(i, i + FRAME_SAMPLES));
      if (this.closed) return;
    }
    this._pending = all.slice(i);
  }

  _stepFrame(frame) {
    if (this.ttsPlaying) {
      if (this.gate.speaking) this.gate.reset();
      return;
    }
    if (this.ttsGuardFrames > 0) {
      this.ttsGuardFrames--;
      return;
    }
    const db = dbfs(frame);
    if (this.state === 'calibrating') {
      this._calLevels.push(db);
      if (this._calLevels.length * FRAME_MS >= this.calibrateMs) {
        const sorted = [...this._calLevels].sort((a, b) => a - b);
        const p50 = sorted[Math.floor(sorted.length * 0.5)] ?? DEFAULT_THRESHOLD_DB;
        const heard = this.keepHeard ? this._calLevels : [];
        const talk = heard.length ? talkedOver(heard) : null;
        const cal = talk ? Math.min(calibrateMicDb(talk.room, this.marginDb), Math.round(Math.max(talk.voice, TALK_ONLY_FROM_DB) - UNDER_VOICE_DB)) : calibrateMicDb(this._calLevels, this.marginDb);
        this.noiseFloorDb = Math.round(p50);
        this.thresholdDb = Math.max(this.minThresholdDb, cal ?? DEFAULT_THRESHOLD_DB);
        this.gate.setMinDb(this.thresholdDb);
        this._calLevels = [];
        this.state = 'listening';
        this.onCalibrated?.({ thresholdDb: this.thresholdDb, noiseFloorDb: this.noiseFloorDb, clean: !talk });
        for (let i = 0; i < heard.length; i++) {
          if (this._gate(heard[i]) !== 'start') continue;
          this.onStart?.((heard.length - 1 - i) * FRAME_MS);
          break;
        }
      }
      return;
    }
    const what = this._gate(db);
    if (what === 'start') this.onStart?.();
    if (what === 'end') this.onEnd?.();
  }

  _gate(db) {
    return this.gate.step(db >= this.thresholdDb ? 1 : db >= this.thresholdDb - HYSTERESIS_DB ? 0.4 : 0, db);
  }
}
