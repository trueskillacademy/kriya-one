// "Minimum mic level to start listening" (Kriya One settings → Voice & speech, voice in this browser): hands-free
// listening (web/voice.js) starts a take only when the VAD says speech AND the mic's level is above this threshold for
// a moment (VadGate's minDb, web/browservoicelib.js), so low background noise the VAD takes for speech doesn't start
// one. Kept per browser (localStorage, like the hands-free switch itself: each computer's mic and room differ), off by
// default (the behaviour before). A change applies at once: in this page through onMicMinDb, and in the chat's other
// tabs through the storage event.
//
// Also the settings' live meter: the mic's level as the gate measures it (dBFS of the RMS), with the same mic
// processing hands-free uses (echo cancellation, noise suppression, auto gain), and Calibrate's few seconds of room noise.

import { dbfs, parseMicDb } from './browservoicelib.js';

export const MIC_KEY = 'kriya-one.micMinDb';
/** The mic as hands-free opens it (web/voice.js setHandsFree): the meter must hear what the gate hears. */
export const MIC_CONSTRAINTS = { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } };

const listeners = new Set();
/** The saved threshold in dBFS, or null: off. */
export function micMinDb() {
  try {
    return parseMicDb(localStorage.getItem(MIC_KEY));
  } catch {
    return null;
  }
}
/** Save it (null: off) and tell this page's listeners; other tabs hear the storage event. */
export function setMicMinDb(db) {
  const v = parseMicDb(db);
  try {
    if (v === null) localStorage.removeItem(MIC_KEY);
    else localStorage.setItem(MIC_KEY, String(v));
  } catch {
    // no storage (a private window): it holds for this page only
  }
  listeners.forEach((f) => f(v));
  return v;
}
/** f(dbOrNull) on every change, here or in another tab. Returns the unsubscribe. */
export function onMicMinDb(f) {
  listeners.add(f);
  return () => listeners.delete(f);
}
// Only in a page (test/voice.test.ts imports voice.js, and so this file, in Node).
globalThis.addEventListener?.('storage', (e) => {
  if (e.key === MIC_KEY || e.key === null) {
    const v = micMinDb();
    listeners.forEach((f) => f(v));
  }
});

/**
 * The live level: opens the mic, calls onLevel(db) about 30 times a second with the level of the last ~32 ms.
 * Resolves with { stop() }. Rejects when the mic can't be opened.
 */
export async function meter(onLevel) {
  const stream = await navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS);
  const ctx = new AudioContext();
  await ctx.resume().catch(() => {});
  const src = ctx.createMediaStreamSource(stream);
  const an = ctx.createAnalyser();
  // ~32 ms of audio, like the VAD's 512-sample frames at 16 kHz.
  an.fftSize = ctx.sampleRate > 32000 ? 2048 : 512;
  src.connect(an);
  const buf = new Float32Array(an.fftSize);
  const n = Math.min(buf.length, Math.round(ctx.sampleRate * 0.032));
  let on = true;
  const tick = () => {
    if (!on) return;
    an.getFloatTimeDomainData(buf);
    onLevel(dbfs(buf.subarray(buf.length - n)));
  };
  const timer = setInterval(tick, 33);
  return {
    stop() {
      on = false;
      clearInterval(timer);
      try {
        src.disconnect();
      } catch {
        /* gone */
      }
      stream.getTracks().forEach((t) => t.stop());
      void ctx.close().catch(() => {});
    },
  };
}
