// Dictation and spoken replies. The mic is captured with an AudioWorklet; while you talk,
// the audio so far is re-sent to the speech server about every 1.2 s for a live preview (one request at a time).
// When you stop, one full pass over the whole recording gives the final text. Replies are spoken by Magpie TTS.
// Uploads are Opus (~24 kbps, about a tenth of 16 kHz WAV) by default, recorded by a MediaRecorder on the same mic
// stream; WAV is the lossless option, and the fallback where the browser can't record a compressed format.
// Kriya One's "In this browser" voice (web/browservoice.js) hears and speaks here instead, behind the same two calls
// (transcribe, and speakNow's parts): nothing is uploaded, a take is PCM, and the VAD can end a take by itself.

import * as browser from './browservoice.js';
import { playListening } from './cue.js';
import { CALIBRATE_MS_DEFAULT, closeCut, DEFAULT_THRESHOLD_DB, HandsFreeDetector } from './handsfree.js';
import { micMinDb, onMicMinDb } from './miclevel.js';
import { onHidden, panelShown } from './onscreen.js';
import { keepChunk, keepDrop, keepSeal, keepStart, keepUpdate, pcm16 } from './voicekeep.js';
import { tagVoice, voiceProblem } from './voiceerror.js';
import { handsFreeAutoSend, handsFreePauseSec, onVoicePrefs } from './voiceprefs.js';
import { asrLoadingText, asrReady, heavyAsrNow, onVoiceStatus, setNativeBootstrap, voiceStatusNow, warmVoice } from './voicestatus.js';

// progress: 0…1 while the final recording uploads, else null. warn: '2 minutes left' near the end of a long take.
// detail: a failure's technical words, behind "details" in the overlay (0.4.9 R10b: status and hint are plain words).
export const voice = { state: 'idle', target: null, live: '', status: '', hint: '', detail: '', startedAt: 0, level: [], progress: null, warn: '' };
const listeners = new Set();
export const onVoice = (f) => (listeners.add(f), () => listeners.delete(f));
function set(p) {
  Object.assign(voice, p);
  for (const f of listeners) f(voice);
}
// A take's milestones, for the cues after a send: 'start' (a new take), 'sending' (the audio goes up), 'progress',
// 'transcribing' (all of it is up), 'text' (the transcript, maybe empty), 'failed' (no transcript), 'cancelled'.
const takeListeners = new Set();
export const onTake = (f) => (takeListeners.add(f), () => takeListeners.delete(f));
const take = (what, info) => takeListeners.forEach((f) => f(what, info));

// samples: how much PCM was captured (rec.chunks keeps only the last minute of it while a MediaRecorder runs).
// keepId: the take being kept on the device as it is recorded (web/voicekeep.js); pcm: its PCM not yet written.
const rec = { stream: null, ctx: null, src: null, node: null, an: null, chunks: [], samples: 0, kept: 0, rate: 48000, id: 0, pTimer: null, clock: null, raf: 0, release: null, hideT: null, mr: null, parts: [], stopped: null, xhrs: new Set(), keepId: null, pcm: [], pcmN: 0, vad: null, fromVad: null, tap: null, pre: null, tail: null };

// ---- the take limit ----

// A take stops and is sent at the server's limit (UPA_VOICE_MAX_TAKE_S, 20 minutes by default); two minutes before
// it, a soft double beep and "2 minutes left".
let maxTakeS = 1200;
export const takeLimit = () => maxTakeS;
export const WARN_BEFORE_S = 120;

// ---- upload format ----

export const OPUS_BPS = 24_000;
// Chrome, Edge, Firefox: WebM/Opus. Safari/iOS: MP4/AAC. Ogg/Opus as a last resort.
const MIMES = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'];
export function compressedMime() {
  try {
    return (window.MediaRecorder && MIMES.find((m) => MediaRecorder.isTypeSupported(m))) || null;
  } catch {
    return null;
  }
}
let format = 'compressed';
try {
  if (localStorage.getItem('upa.voiceFormat') === 'wav') format = 'wav';
} catch {}
/** 'compressed' (the default) or 'wav'. */
export const uploadFormat = () => format;
export function setUploadFormat(f) {
  format = f === 'wav' ? 'wav' : 'compressed';
  try {
    localStorage.setItem('upa.voiceFormat', format);
  } catch {}
}

// Changed in another window of this browser (Companion's stays open while Settings are in the main one).
globalThis.addEventListener?.('storage', (e) => e.key === 'upa.voiceFormat' && (format = e.newValue === 'wav' ? 'wav' : 'compressed'));

export const micAvailable = () => window.isSecureContext && !!navigator.mediaDevices?.getUserMedia;

let httpsUrl = null;
let statusAsked = null;
let lastStatus = null; // last /api/voice/status payload (for hands-free migration)
let servers = null; // {asr: {label, machine}, tts: …}: the voice servers, named when one fails (0.4.9 R10b)
let voiceEngine = 'servers'; // 'native' | 'browser' | 'servers' (from /api/voice/status)
/** The voice servers and their machines, as the last /api/voice/status said (web/voicefailed.js names them too). */
export const voiceServers = () => servers;
export const currentVoiceEngine = () => voiceEngine;
function applyStatus(j) {
  lastStatus = j;
  browser.configure(j);
  servers = j?.servers && typeof j.servers === 'object' ? j.servers : null;
  if (typeof j?.engine === 'string' && j.engine) voiceEngine = j.engine;
  if (j?.engine === 'native' && j?.bootstrap) setNativeBootstrap(j.bootstrap);
  httpsUrl = j.httpsUrl ?? '';
  if (Number(j.maxTakeS) > 0) maxTakeS = Number(j.maxTakeS);
}
/** /api/voice/status once: the HTTPS link, the take limit and the voice engine (servers or this browser). */
function voiceStatus() {
  return (statusAsked ??= fetch('/api/voice/status')
    .then((r) => r.json())
    .then(applyStatus)
    .catch(() => {
      httpsUrl = '';
      statusAsked = null;
    }));
}
/**
 * The panel's own /api/voice/status (app.js asks it at load and every minute): used here too, so a take or a reply
 * doesn't ask again. Each such request makes the server probe the voice servers' health, and a second one at the first
 * spoken update came in the middle of whatever the voice servers were doing (and was a wasted round trip before speech).
 */
export function voiceStatusSeen(j) {
  if (!j || typeof j !== 'object') return;
  applyStatus(j);
  statusAsked ??= Promise.resolve();
}
/**
 * For a page without the main panel's status chip (Companion, COMPANION1): which voice it is, asked before the first take
 * and again as the main panel does, so that take goes up in the right format; the models in this browser load now too.
 */
export async function askVoice() {
  const j = await fetch('/api/voice/status').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  voiceStatusSeen(j);
  if (j?.engine === 'browser') void warmVoice({ lazyAsr: true });
}
async function httpsHint() {
  if (httpsUrl === null) await voiceStatus();
  return httpsUrl ? `Open ${httpsUrl}` : 'Open the assistant over HTTPS (the control panel\'s HTTPS link) or on localhost.';
}

function flash(status, hint = '', ms = 2500, detail = '') {
  set({ state: 'idle', status, hint, detail, progress: null });
  // The take is over (sent, cancelled or failed): what the agent said meanwhile plays now.
  if (held.length) void releaseHeld();
  clearTimeout(rec.hideT);
  rec.hideT = setTimeout(() => voice.state === 'idle' && set({ target: null, live: '', status: '', hint: '', detail: '' }), ms);
}
/** The overlay's "details" is open (web/app/voice-ui.js): the line stays until it is closed, then goes after a moment. */
export function holdFlash(open) {
  clearTimeout(rec.hideT);
  if (!open && voice.state === 'idle') rec.hideT = setTimeout(() => voice.state === 'idle' && set({ target: null, live: '', status: '', hint: '', detail: '' }), 2500);
}

export function encodeWav(chunks, rate, out = 16000) {
  let len = 0;
  for (const c of chunks) len += c.length;
  const ratio = rate / out;
  const n = Math.floor(len / ratio);
  const pcm = new Int16Array(n);
  // Box-filter downsample, read straight from the chunks (a 20 minute take is ~230 MB of float samples: no copy).
  let ci = 0;
  let co = 0; // where chunks[ci] starts
  const at = (j) => {
    while (j >= co + chunks[ci].length) co += chunks[ci++].length;
    return chunks[ci][j - co];
  };
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * ratio);
    const b = Math.min(len, Math.floor((i + 1) * ratio));
    let s = 0;
    for (let j = a; j < b; j++) s += at(j);
    const v = Math.max(-1, Math.min(1, s / Math.max(1, b - a)));
    pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  const buf = new ArrayBuffer(44 + pcm.byteLength);
  const dv = new DataView(buf);
  const w = (p, s) => [...s].forEach((c, i) => dv.setUint8(p + i, c.charCodeAt(0)));
  w(0, 'RIFF');
  dv.setUint32(4, 36 + pcm.byteLength, true);
  w(8, 'WAVE');
  w(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, out, true);
  dv.setUint32(28, out * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  w(36, 'data');
  dv.setUint32(40, pcm.byteLength, true);
  new Int16Array(buf, 44).set(pcm);
  return new Blob([buf], { type: 'audio/wav' });
}

/** Mix an AudioBuffer (mono or multi-channel) down to a mono Float32Array in [-1, 1]. */
export function audioBufferToMono(ab) {
  const chs = Math.max(1, Number(ab?.numberOfChannels) || 1);
  const ch0 = ab.getChannelData(0);
  if (chs === 1) return ch0;
  const out = new Float32Array(ch0.length);
  for (let c = 0; c < chs; c++) {
    const data = ab.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i] += data[i] / chs;
  }
  return out;
}

const isWavBlob = (blob) => /^audio\/(wav|wave|x-wav)\b/i.test(String(blob?.type || '').trim());

/**
 * Ensure a browser audio Blob is 16 kHz mono 16-bit PCM WAV (`audio/wav`) before uploading to native voice.
 * Uses AudioContext.decodeAudioData (zero server-side ffmpeg needed); falls back to the original blob if decoding fails.
 */
export async function blobToWav16k(blob, { decode } = {}) {
  if (!blob || isWavBlob(blob)) return blob;
  try {
    const raw = await blob.arrayBuffer();
    let decoded;
    if (typeof decode === 'function') {
      decoded = await decode(raw);
    } else {
      const AC = typeof globalThis !== 'undefined' && (globalThis.AudioContext || globalThis.webkitAudioContext);
      if (!AC) return blob;
      const ctx = new AC();
      try {
        decoded = await ctx.decodeAudioData(raw.slice(0));
      } finally {
        await ctx.close?.().catch?.(() => {});
      }
    }
    if (!decoded || !decoded.sampleRate || typeof decoded.getChannelData !== 'function') return blob;
    const mono = audioBufferToMono(decoded);
    if (!mono.length) return blob;
    return encodeWav([mono], decoded.sampleRate, 16000);
  } catch {
    return blob;
  }
}

/** 4.2 s, 3:07, 20:00 */
const clock = (s) => (s < 60 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`);
const kb = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/**
 * Post a recording (WAV or a compressed blob) for its text. An XHR, so a slow upload can show progress:
 * onProgress(sent, total) while sending, then onSent() once the audio is all up and the server is transcribing.
 */
export async function transcribe(audio, { onProgress, onSent, detached } = {}) {
  await voiceStatus();
  const here = () => {
    onProgress?.(audio.size, audio.size);
    onSent?.();
    fallbackNotice(); // after onSent: its hint would replace the notice
    // This browser's engine failed (a trap, stuck, no model): tagged, so the take says so in plain words (R10b).
    return browser.transcribeBlob(audio).catch((e) => {
      throw tagVoice(e, { where: 'browser', half: 'asr' });
    });
  };
  if (browser.here('asr')) return here();
  // Native background voice (audio.cpp / ONNX daemon) accepts 16 kHz mono WAV natively with zero ffmpeg dependency.
  const payload = voiceEngine === 'native' ? await blobToWav16k(audio) : audio;
  return toServer(payload, { onProgress, onSent, detached }).catch((e) => {
    // The speech-to-text server is down (0.4.7 U11): with the fallback on, this take is heard here instead.
    if (e.down && browser.serverFailed('asr')) return here();
    throw e;
  });
}

function toServer(audio, { onProgress, onSent, detached }) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    // detached: a resend (web/voicefailed.js), not this take's: a new take or a cancel doesn't stop it.
    if (!detached) rec.xhrs.add(x);
    x.open('POST', '/api/voice/transcribe');
    x.setRequestHeader('content-type', audio.type || 'audio/wav');
    x.responseType = 'json';
    if (onProgress) x.upload.onprogress = (e) => onProgress(e.loaded, e.lengthComputable ? e.total : audio.size);
    if (onSent) x.upload.onload = onSent;
    x.onloadend = () => {
      rec.xhrs.delete(x);
      const j = x.response ?? {};
      if (x.status >= 200 && x.status < 300) resolve(String(j.text ?? '').trim());
      else reject(Object.assign(new Error(x.status ? (j.error ?? `HTTP ${x.status}`) : 'Upload stopped (network)'), { down: x.status === 503 || x.status === 504, where: 'server', half: 'asr', status: x.status }));
    };
    x.send(audio);
  });
}

// The live preview hears the whole take while it's short; past PREVIEW_ALL_S only its last PREVIEW_TAIL_S (so a long
// take isn't uploaded again every second), shown after "…".
const PREVIEW_ALL_S = 45;
const PREVIEW_TAIL_S = 30;

/** The recording so far (or its tail): the compressed parts when a MediaRecorder runs, else the PCM as WAV. */
function snapshot(tail) {
  if (rec.mr && rec.parts.length) {
    // The first part carries the container's header; later parts are whole 1 s clusters that follow it.
    const parts = tail && rec.parts.length > PREVIEW_TAIL_S + 1 ? [rec.parts[0], ...rec.parts.slice(-PREVIEW_TAIL_S)] : rec.parts;
    return new Blob(parts, { type: rec.mr.mimeType.split(';')[0] });
  }
  let chunks = rec.chunks;
  if (tail) {
    let n = 0;
    let i = chunks.length;
    while (i > 0 && n < PREVIEW_TAIL_S * rec.rate) n += chunks[--i].length;
    chunks = chunks.slice(i);
  }
  return encodeWav(chunks.slice(), rec.rate);
}

/** PCM captured: counted, and only the last minute kept once a MediaRecorder makes the upload (WAV needs it all). */
function capture(c) {
  rec.vad?.feed(c, rec.rate);
  if (rec.keepId && !rec.mr) {
    rec.pcm.push(c);
    if ((rec.pcmN += c.length) >= rec.rate) flushPcm();
  }
  rec.chunks.push(c);
  rec.samples += c.length;
  rec.kept += c.length;
  if (rec.mr && rec.parts.length && rec.kept > 90 * rec.rate) {
    let drop = 0;
    while (rec.kept > 60 * rec.rate) rec.kept -= rec.chunks[drop++].length;
    rec.chunks.splice(0, drop);
  }
}

/** The PCM recorded since the last write, kept (WAV takes: once a second, and at the end). */
function flushPcm() {
  if (rec.keepId && rec.pcm.length) void keepChunk(rec.keepId, pcm16(rec.pcm, rec.rate));
  rec.pcm = [];
  rec.pcmN = 0;
}

function startPreview(id) {
  let busy = false;
  let heardUpTo = 0;
  clearInterval(rec.pTimer);
  rec.pTimer = setInterval(async () => {
    if (voice.state !== 'rec' || rec.id !== id) return;
    const secs = rec.samples / rec.rate;
    const tail = secs > PREVIEW_ALL_S;
    // A heavy model here (Fluid Speech Mini, Parakeet Ultra) previews less often: its encoder is the GPU's load.
    if (busy || secs < 0.8 || secs - heardUpTo < (tail ? 3 : browser.here('asr') ? (heavyAsrNow() ? 3 : 1.5) : 0.6)) return;
    busy = true;
    heardUpTo = secs;
    try {
      const text = await transcribe(snapshot(tail));
      if (voice.state === 'rec' && rec.id === id && text) set({ live: tail ? `…${text}` : text });
    } catch {
      /* a failed preview is harmless: the final pass reports errors */
    } finally {
      busy = false;
    }
  }, 1200);
}

function meter() {
  const an = rec.an;
  if (!an) return;
  const data = new Uint8Array(an.frequencyBinCount);
  let levels = new Array(28).fill(0);
  const step = () => {
    if (voice.state !== 'rec') return;
    an.getByteTimeDomainData(data);
    let rms = 0;
    for (const v of data) rms += ((v - 128) / 128) ** 2;
    rms = Math.sqrt(rms / data.length);
    levels = [...levels.slice(1), Math.min(1, rms * 4)];
    set({ level: levels });
    rec.raf = requestAnimationFrame(step);
  };
  step();
}

/** Two soft low beeps on the recording's AudioContext: the take ends in two minutes. */
function warnBeep() {
  window.dispatchEvent(new CustomEvent('upa:take-warning'));
  const ac = rec.ctx;
  if (!ac || ac.state !== 'running') return;
  for (const at of [0, 0.22]) {
    const o = ac.createOscillator();
    const g = ac.createGain();
    const t = ac.currentTime + 0.02 + at;
    o.frequency.value = 520;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.08, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
    o.connect(g).connect(ac.destination);
    o.start(t);
    o.stop(t + 0.2);
  }
}

/**
 * The take's clock (a timer, not the meter's animation frames, so it runs in a background tab too): the warning two
 * minutes before the limit, then stop and send at it.
 */
function startClock(id) {
  clearInterval(rec.clock);
  let warned = false;
  rec.clock = setInterval(() => {
    if (voice.state !== 'rec' || rec.id !== id) return clearInterval(rec.clock);
    const secs = (performance.now() - voice.startedAt) / 1000;
    if (secs >= maxTakeS) {
      clearInterval(rec.clock);
      return void stopListening(true, 'limit');
    }
    if (!warned && secs >= maxTakeS - WARN_BEFORE_S) {
      warned = true;
      const left = Math.round((maxTakeS - secs) / 60);
      set({ warn: left >= 2 ? `${left} minutes left` : left === 1 ? '1 minute left' : 'under a minute left' });
      warnBeep();
    }
  }, 250);
}

const MAX_BEEP_WAIT_MS = 450;
let starts = 0;

/**
 * Start recording. `target` = { label, kind, deliver(text) }: label says where the words go ("Assistant",
 * "Post v2 · approval"), deliver gets the final text.
 */
// ---- take ids ----
// Every take carries an id to the server, which accepts one id once, by one agent (server/takes.ts). A take started by
// a press that has an id (the clicker bridge's) uses it, so panels that all heard the same press share the id and only
// the first gets through; otherwise a fresh one.
let press = null; // { id, at }
const PRESS_MS = 1500;
/** The press (with its id) that may start a take right now (web/clicker.js). */
export function notePress(id) {
  press = typeof id === 'string' && /^[\w:.-]{1,80}$/.test(id) ? { id: `press:${id}`, at: performance.now() } : null;
}
const freshId = () => `take:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
let takeId = null;
/** The id of the take being recorded or sent (null when none). */
export const currentTake = () => takeId;

export async function startListening(target, hint) {
  if (voice.state !== 'idle') return;
  // Inside the launchpad, a panel that isn't the one on screen never opens the mic (web/onscreen.js).
  if (!panelShown()) return;
  takeId = press && performance.now() - press.at < PRESS_MS ? press.id : freshId();
  press = null;
  // Started by hands-free's VAD (set by its onStart just before this call): this take gets the pre-roll.
  const vadStart = rec.fromVad;
  rec.fromVad = null;
  stopSpeaking();
  take('start');
  if (!micAvailable()) return flash('The microphone needs HTTPS', await httpsHint(), 9000);
  clearTimeout(rec.hideT);
  rec.chunks = [];
  rec.samples = rec.kept = 0;
  // In this browser with speech recognition still loading (web/voicestatus.js): the take records now and waits for
  // it, and says so, rather than leaving the press to look dead.
  // (A heavy model the page load left out, or let go of when idle, loads now: warmVoice joins a load in progress.)
  let loading = null;
  if (!asrReady()) {
    void warmVoice();
    loading = voiceStatusNow();
  }
  // What speech recognition is doing, kept up to date while this take records (not the moment it started: a model
  // setting up on the GPU said "95%" for minutes in 0.4.8), until it is ready.
  const loadingHint = () => `${hint ? `${hint} · ` : ''}${asrLoadingText().replace(/^Speech/, 'speech')}: it’s written down once ready`;
  set({ state: 'rec', target, live: '', status: 'Listening…', hint: loading ? loadingHint() : hint, startedAt: performance.now(), level: [], warn: '' });
  if (loading) {
    recHint?.();
    const mine = starts + 1;
    recHint = onVoiceStatus(() => {
      if (voice.state !== 'rec' || mine !== starts) return void (recHint?.(), (recHint = null));
      set({ hint: asrReady() ? hint : loadingHint() });
      if (asrReady()) (recHint?.(), (recHint = null));
    });
    // The set-up's clock ("1 min 20 s") moves on between status changes.
    const tick = setInterval(() => (recHint && voice.state === 'rec' && mine === starts && !asrReady() ? set({ hint: loadingHint() }) : clearInterval(tick)), 5000);
  }
  // The listening beep, first. A mic that is still open (warm) records under it; a cold one opens once it has played,
  // because opening the mic can switch the output device (a headset to its call profile) and cut the beep off. (target.atOnce:
  // the OS view, where the microphone is always cold and a short sentence would lose its start: both at the same time.)
  const beep = playListening().catch(() => 0);
  const started = ++starts;
  void voiceStatus(); // the take limit, if this server says
  try {
    clearTimeout(rec.release);
    if (!rec.stream || !rec.stream.active) {
      const ms = target.atOnce ? 0 : await beep;
      if (ms > 0) await new Promise((r) => setTimeout(r, Math.min(ms, MAX_BEEP_WAIT_MS)));
      if (voice.state !== 'rec' || started !== starts) return; // cancelled during the beep
      rec.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    }
    if (!rec.ctx || rec.ctx.state === 'closed') {
      rec.ctx = new AudioContext();
      await rec.ctx.audioWorklet.addModule('/ui/rec-worklet.js');
    }
    await rec.ctx.resume();
    // Cancelled while the mic was opening (hidden by the launchpad meanwhile: let go of it at once).
    if (voice.state !== 'rec') return void (!panelShown() && releaseMic());
    rec.rate = rec.ctx.sampleRate;
    rec.src = rec.ctx.createMediaStreamSource(rec.stream);
    rec.node = new AudioWorkletNode(rec.ctx, 'rec');
    // Hands-free (HANDSFREE-PREROLL1): the take is captured from the listener's own chunks (rec.tap, read in the
    // listener's onmessage), starting with what was said in the PREROLL_S before the VAD fired. The ring is read when
    // the take's capture begins, not when the VAD fired, so nothing in between (the take setting up) is lost, and one
    // stream of chunks means no gap or repeat at the seam. Without the listener (hands-free turned off meanwhile) the
    // take's own node captures.
    const fromVad = vadStart?.rate === rec.rate && listen.node ? vadStart : null;
    rec.tap = fromVad ? { pending: fromVad } : null;
    rec.node.port.onmessage = (e) => voice.state === 'rec' && !rec.tap && capture(e.data);
    // NAT-HANDSFREE1: local silence-based auto-send works for ALL voice modes (browser, native, servers).
    // Detection runs locally on the mic stream; only the finished utterance goes to the ASR server / engine.
    // (untilEnd: the person says when it ends, by letting go or pressing again: a pause to think does not.)
    if (!target.untilEnd && (listen.on || handsFreeAutoSend(lastStatus))) {
      const thresh = listen.thresholdDb ?? micMinDb() ?? DEFAULT_THRESHOLD_DB;
      rec.vad = new HandsFreeDetector({
        pauseSec: handsFreePauseSec(),
        initialThresholdDb: thresh,
        skipCalibration: true,
        // Companion and the OS view: a word that was long enough to start a take is one (“Stop.”). It must not wait for the next sentence.
        ...(listen.shortWords && fromVad ? { minSpeechMs: 200 } : {}),
        onEnd: () => voice.state === 'rec' && rec.vad && stopListening(true, 'pause'),
      });
      rec.vad.setTtsPlaying(speaking);
    }
    rec.an = rec.ctx.createAnalyser();
    rec.an.fftSize = 512;
    // A hands-free take records the listener's delayed copy of the mic, so the compressed upload has the pre-roll too.
    // One that began while the room was measured reaches further back than that copy: WAV, from the ring.
    startRecorder(takeId, { delayed: fromVad ? (fromVad.late ? null : (listen.pre ?? null)) : undefined });
    // Kept on this device from the first second (item 65): a failed send can be sent again without recording again.
    // Set before the capture starts, so the kept copy has the pre-roll too.
    rec.keepId = takeId;
    rec.pcm = [];
    rec.pcmN = 0;
    void keepStart(takeId, { mime: rec.mr ? rec.mr.mimeType.split(';')[0] : 'audio/wav', label: target.label, kind: target.kind });
    rec.src.connect(rec.node);
    rec.src.connect(rec.an);
    set({ startedAt: performance.now() });
    rec.id += 1;
    meter();
    startPreview(rec.id);
    startClock(rec.id);
  } catch (e) {
    flash('Microphone unavailable', e.message || e.name, 5000);
  }
}

/**
 * Start the compressed recorder (if this take uploads compressed). `delayed`: a hands-free take, recorded from the
 * listener's delay line (the mic PREROLL_S late), so the recording starts PREROLL_S before the VAD fired. A hands-free
 * take in a browser without that line (no MediaStreamAudioDestinationNode) uploads WAV, which has the pre-roll.
 */
function startRecorder(id, { delayed = undefined } = {}) {
  rec.mr = null;
  rec.parts = [];
  rec.stopped = null;
  rec.pre = null;
  // In this browser nothing uploads, and native voice expects 16 kHz mono WAV directly (zero ffmpeg on Mac/Windows).
  const mime = format === 'compressed' && !browser.here('asr') && voiceEngine !== 'native' && compressedMime();
  if (!mime) return; // WAV from the PCM capture
  if (delayed === null) return; // hands-free without a delay line: WAV keeps the pre-roll
  try {
    const mr = new MediaRecorder(delayed ? delayed.dest.stream : rec.stream, { mimeType: mime, audioBitsPerSecond: OPUS_BPS });
    const parts = rec.parts;
    mr.ondataavailable = (e) => e.data.size && (parts.push(e.data), void keepChunk(id, e.data));
    rec.stopped = new Promise((r) => (mr.onstop = r));
    mr.start(1000); // 1 s slices, so live previews can send what's recorded so far
    rec.mr = mr;
    if (delayed) rec.pre = delayed;
  } catch {
    rec.mr = null; // the PCM capture still runs: WAV it is
  }
}

/**
 * Stop the recorder; resolves with the compressed recording, or null (use WAV). A hands-free take's recorder hears the
 * mic PREROLL_S late, so it records on until its delay line has caught up with the end of the take: the rest of
 * PREROLL_S after the pause before sending (why = 'pause'), or all of it (a button, the limit).
 */
async function stopRecorder(keep, why) {
  const mr = rec.mr;
  const pre = rec.pre;
  rec.mr = null;
  rec.pre = null;
  if (!mr) return null;
  const parts = rec.parts;
  try {
    if (keep && pre && mr.state === 'recording') {
      rec.tail = pre; // OSVOICE1: muted meanwhile, the line still gives out the last second that was said (stopHandsFree)
      const tail = Math.max(0, PREROLL_S - (why === 'pause' ? handsFreePauseSec() : 0)) + TAIL_MARGIN_S;
      await new Promise((r) => setTimeout(r, tail * 1000));
    }
    if (mr.state !== 'inactive') mr.stop();
    await Promise.race([rec.stopped, new Promise((r) => setTimeout(r, 1500))]);
  } catch {
    /* what it recorded so far is still good (the PCM may be only its last minute) */
  }
  rec.parts = [];
  if (rec.tail === pre) rec.tail = null;
  // Hands-free was turned off during the take: its delay line was left running for this recorder until now.
  if (pre && pre !== listen.pre) closePre(pre);
  if (!keep || !parts.length) return null;
  return new Blob(parts, { type: mr.mimeType.split(';')[0] });
}

function teardown() {
  rec.tap = null;
  rec.vad?.close();
  rec.vad = null;
  cancelAnimationFrame(rec.raf);
  clearInterval(rec.pTimer);
  clearInterval(rec.clock);
  rec.id += 1; // drop any preview still in flight, and stop its upload so it doesn't hog a slow link
  for (const x of rec.xhrs) x.abort();
  try {
    rec.src?.disconnect();
    rec.node?.disconnect();
  } catch {
    /* already gone */
  }
  // Keep the mic warm for a while, so the next press starts instantly (hands-free keeps it open).
  rec.release = setTimeout(() => {
    if (listen.on) return;
    rec.stream?.getTracks().forEach((t) => t.stop());
    rec.stream = null;
  }, 90_000);
}

// Speech-to-text sometimes gives no text for a take with clear words in it, and gives it for the same take cut a little
// nearer to them (Moonshine, a short word like "Stop" above all). Only for a target that asks for it: `nothing` is then
// called when there still is no text (Companion, COMPANION1: a small window that must not lose a word silently).
const CLOSER = [{ before: 0.3, after: 0.5 }, { before: 0.2, after: 0.25 }];
async function heardAgain(audio) {
  const wav = await blobToWav16k(audio);
  if (!isWavBlob(wav)) return '';
  const pcm = Float32Array.from(new Int16Array(await wav.slice(44).arrayBuffer()), (v) => v / 32768);
  for (const cut of CLOSER) {
    const x = closeCut(pcm, { thresholdDb: listen.thresholdDb ?? undefined, ...cut });
    const text = x && (await transcribe(encodeWav([x], 16000)));
    if (text) return text;
  }
  return '';
}

let waitAsr = null; // the status listener while a take waits for speech recognition to load
/** Stop recording. accept=true transcribes and delivers to the target; false drops it. why='limit': the take limit. */
export async function stopListening(accept, why) {
  if (voice.state === 'busy' && !accept) {
    rec.id += 1; // the pending pass sees it's stale and drops its result
    for (const x of rec.xhrs) x.abort();
    if (takeId) void keepDrop(takeId);
    take('cancelled');
    return flash('Cancelled, nothing sent', '', 1000);
  }
  if (voice.state !== 'rec') return;
  const target = voice.target;
  // What was recorded: a hands-free take has the second before it began too, so a short word ended by hand is long enough.
  const secs = Math.max((performance.now() - voice.startedAt) / 1000, rec.samples / rec.rate);
  const id = takeId;
  teardown();
  const keep = accept && secs >= 0.4;
  if (!keep) {
    rec.keepId = null;
    if (id) void keepDrop(id);
    void stopRecorder(false);
    rec.chunks = [];
    return flash(accept ? 'Too short, nothing sent' : 'Cancelled, nothing sent', '', 1000);
  }
  const run = rec.id;
  const gone = () => rec.id !== run || voice.state !== 'busy'; // cancelled, or a new recording started
  const hint = `${why === 'limit' ? `${Math.round(secs / 60)} minute limit · ` : ''}full pass over ${clock(secs)} → ${target.label}`;
  set({ state: 'busy', status: 'Finishing…', hint, progress: null, warn: '' });
  let text = '';
  try {
    const audio = (await stopRecorder(true, why)) ?? encodeWav(rec.chunks, rec.rate);
    flushPcm();
    rec.keepId = null;
    rec.chunks = [];
    // On the device before it goes up: every part written (the last one too), then marked as being sent.
    if (id) await keepSeal(id, { secs: Math.round(secs * 10) / 10 });
    if (gone()) return;
    const size = kb(audio.size);
    set({ status: `Sending ${size}…`, progress: 0 });
    take('sending');
    text = await transcribe(audio, {
      onProgress: (n, total) => !gone() && (take('progress'), set({ status: `Sending ${size}… ${Math.floor((100 * n) / (total || 1))}%`, progress: n / (total || 1) })),
      onSent: () => {
        if (gone()) return;
        take('transcribing', { secs });
        set({ status: voice.live ? 'Finalizing…' : 'Transcribing…', progress: null, hint: `${size} sent · ${hint}` });
        // The models are still coming (voice in this browser): how far, until speech recognition is there.
        if (browser.browserOn() && !asrReady()) {
          waitAsr = onVoiceStatus((st) => {
            if (gone() || asrReady()) return void (waitAsr?.(), (waitAsr = null), !gone() && set({ status: 'Transcribing…', progress: null }));
            set({ status: st.phase === 'error' ? 'Speech recognition didn’t load in this browser' : `Waiting for speech recognition… ${asrLoadingText(st.parts.asr).replace(/^Speech recognition is /, '')}`, progress: st.parts.asr.progress });
          });
        }
      },
    });
    waitAsr?.();
    waitAsr = null;
    if (gone()) return;
    if (!text && target.nothing) {
      text = await heardAgain(audio).catch(() => '');
      if (gone()) return;
      if (!text) target.nothing();
    }
    take('text');
    if (!text) return (id && void keepDrop(id), flash('Heard nothing', 'Try again closer to the mic', 2200));
    set({ live: text });
    const done = await target.deliver(text, id);
    if (id) void keepDrop(id);
    // A heavy speech-to-text model that is slow here (or stalled): one line, once per page, to switch.
    const slow = browser.here('asr') && !slowSaid ? await browser.slowHint().catch(() => null) : null;
    if (slow) slowSaid = true;
    // The chosen model broke here and its fallback heard this take (browservoice.js): said once, with the sent line.
    const note = asrNote;
    asrNote = '';
    flash(done || `Sent to ${target.label}`, note ? `${note} (Settings → Voice)` : slow ? `${slow.text} (Settings → Voice)` : '', note || slow ? 9000 : 1800);
  } catch (e) {
    waitAsr?.();
    waitAsr = null;
    if (gone()) return;
    // Kept, with the transcript if there was one: Resend next to it in the chat (web/voicefailed.js).
    // In plain words (0.4.9 R10b): what happened and what to do; the engine's words only behind "details".
    const p = voiceProblem(e, { servers, kept: !!id });
    if (id) await keepUpdate(id, { status: 'failed', error: p.text, detail: p.detail, problem: p.kind, tries: 1, text }).catch(() => {});
    take('failed', { id, error: p.text, target, text });
    flash(text ? 'Not sent' : 'Not sent: not transcribed', `${p.short} · your recording is saved: Resend is in the chat`, 8000);
  }
}

let slowSaid = false;
let recHint = null; // the take's loading hint's status listener
let asrNote = ''; // "Fluid Speech Mini failed in this browser…: Moonshine base hears your speech instead"
browser.onAsr((e) => e.failed && (asrNote = e.failed.text)); // plain words (browservoice.js broke)

export const voiceActive = () => voice.state !== 'idle';

// ---- the browser fallback's notice (0.4.7 U11) ----
// Said once in the voice overlay when a take or a reply first runs on this browser's voice because a server is down
// ("Using this browser's voice: Granite (10.0.0.20:8150) is down"); again only after the server was back. The
// title-bar chip (web/voicechip.js) says it as long as it lasts. Nothing goes to the assistant (0.4.5 N4).
let fbNoticed = false;
browser.onFallback((t) => !t && (fbNoticed = false));
function fallbackNotice() {
  const t = browser.fallbackText();
  if (!t || fbNoticed) return;
  fbNoticed = true;
  if (voice.state !== 'idle') return set({ hint: voice.hint ? `${t} · ${voice.hint}` : t });
  set({ status: t, hint: '' });
  clearTimeout(rec.hideT);
  rec.hideT = setTimeout(() => voice.state === 'idle' && set({ target: null, live: '', status: '', hint: '' }), 5000);
}

// ---- hands-free listening (NAT-HANDSFREE1: ALL voice modes — browser, native, servers) ----
// The mic stays open and our local HandsFreeDetector calibrates background noise for ~1.5 s, then listens while
// nothing else is going on. When you start talking, a take starts by itself (with the second before it, so the
// first word isn't cut, on WAV and compressed uploads alike), and the silence pause sends ONLY the finished utterance.
// Detection is muted while Kriya's own TTS is playing (no false sends), during a take, or when this panel isn't on screen.
const listen = { on: false, phase: 'off', thresholdDb: null, noiseFloorDb: null, start: null, src: null, node: null, vad: null, ring: [], ringN: 0, ringEnd: 0, pre: null, keepHeard: false, shortWords: false, redo: 0, next: null, keepFrom: null };
const hfListeners = new Set();
const emitHf = () => {
  const snap = handsFreeState();
  hfListeners.forEach((f) => f(snap));
};
// COMPANION1 (web/companion/): what the open listener hears (its level, a silent microphone), the microphone it uses, why
// it could not open, and being deaf while another window of this Kriya speaks.
const chunkListeners = new Set();
/** f(samples, rate) for every chunk the hands-free listener gets. */
export const onListenChunk = (f) => (chunkListeners.add(f), () => chunkListeners.delete(f));
/** The microphone's track while it is open, else null. */
export const micTrack = () => rec.stream?.getAudioTracks()[0] ?? null;
let micFailed = '';
/** Why hands-free last could not open the microphone (an error's name: NotAllowedError…), '' when it could. */
export const micError = () => micFailed;
let hushed = false;
/** Deaf (as while this page speaks) while `on`: what was heard until then is forgotten, so it is in no pre-roll. Returns how it was. */
export function hushListening(on) {
  const was = hushed;
  if (was === !!on) return was;
  hushed = !!on;
  if (hushed) dropNext();
  if (!hushed) Object.assign(listen, { ring: [], ringN: 0 });
  listen.vad?.setTtsPlaying(hushed || speaking);
  rec.vad?.setTtsPlaying(hushed || speaking);
  return was;
}
export const handsFreeState = () => ({ on: listen.on, phase: listen.phase, thresholdDb: listen.thresholdDb, noiseFloorDb: listen.noiseFloorDb, progress: listen.phase === 'calibrating' ? (listen.vad?.progress ?? 0) : 1 });
export const onHandsFree = (f) => (hfListeners.add(f), () => hfListeners.delete(f));
// HANDSFREE-PREROLL1 (0.5.8): the audio before the VAD fired that a hands-free take starts with (was 0.6 s, and only
// on WAV uploads). The VAD needs ~224 ms of speech to fire, and a short first word ("Hey", "So") with a pause after it
// doesn't fire it at all: the take starts on the second word, and a second back still has the first.
export const PREROLL_S = 1.0;
// The ring keeps more than the pre-roll: it is read when the take's capture begins, a little after the VAD fired.
const RING_S = PREROLL_S + 1;
// Where words said while the room is measured are kept (keepHeard), it goes back over the measuring too.
const RING_KEEP_S = RING_S + CALIBRATE_MS_DEFAULT / 1000 + 0.5;
// What is said while the sentence before is still being written down (shortWords: Companion and the OS view). With a short
// silence before sending people often go on meanwhile. listen.next is where that began; its take starts when the sentence
// before is done, and the ring keeps everything from listen.keepFrom on until then, this long at most.
const NEXT_MAX_S = 60;
const dropNext = () => Object.assign(listen, { next: null, keepFrom: null });
// After a compressed hands-free take, its delayed recorder runs this much longer than the delay line strictly needs:
// with the default 1.0 s of silence it keeps 0.25 s after the last loud frame (a soft word ending under the VAD's
// threshold), and the take is sent 0.25 s later than a WAV one. The Opus upload is no longer than before: the same
// length, PREROLL_S earlier (the pre-roll in, most of the trailing pause out).
const TAIL_MARGIN_S = 0.25;

/**
 * The ring's audio from PREROLL_S before sample `at` (the listener's sample count when the VAD fired) up to now.
 * Exported for the unit test.
 */
export function prerollChunks(at, ring = listen.ring, ringEnd = listen.ringEnd, rate = rec.rate) {
  const from = at - PREROLL_S * rate;
  let pos = ringEnd;
  for (const c of ring) pos -= c.length; // where ring[0] starts
  const out = [];
  for (const c of ring) {
    const end = pos + c.length;
    if (end > from) out.push(pos >= from ? c : c.subarray(Math.round(from - pos)));
    pos = end;
  }
  return out;
}

/**
 * The listener's delay line (mic → DelayNode(PREROLL_S) → MediaStreamAudioDestination): a compressed hands-free take
 * records its stream, which is the mic PREROLL_S late, so the Opus upload starts PREROLL_S before the VAD fired (as
 * the WAV upload does from the ring). null where this browser can't (a hands-free take there uploads WAV).
 */
function openPre(ctx, stream) {
  try {
    if (typeof ctx.createMediaStreamDestination !== 'function' || typeof ctx.createDelay !== 'function') return null;
    const src = ctx.createMediaStreamSource(stream);
    const delay = ctx.createDelay(PREROLL_S + 0.5);
    delay.delayTime.value = PREROLL_S;
    const dest = ctx.createMediaStreamDestination();
    dest.channelCount = 1;
    src.connect(delay).connect(dest);
    return { src, delay, dest };
  } catch {
    return null;
  }
}
function closePre(pre) {
  try {
    pre.src.disconnect();
    pre.delay.disconnect();
  } catch {
    /* gone */
  }
}
export const handsFree = () => listen.on;
/** Is the open listener the one that was turned on with this `start` (setHandsFree)? One listener at a time: another's is not shut. */
export const listensFor = (start) => listen.on && listen.start === start;
/**
 * What was begun while the sentence before is still being written down (shortWords, listen.next), as a recording of its own, and
 * forgotten here: for a listener that is about to be turned off and must lose nothing. null: nothing was.
 */
export function pendingAudio() {
  if (!listen.next) return null;
  const wav = encodeWav(prerollChunks(listen.next.at), listen.next.rate);
  dropNext();
  return wav;
}

/** Re-calibrate room background noise for 1–2 s, then resume listening. */
export function recalibrateHandsFree() {
  if (!listen.on || !listen.vad) return false;
  listen.phase = 'calibrating';
  listen.vad.recalibrate();
  emitHf();
  return true;
}

/**
 * Turn hands-free listening on (start: what a take is, e.g. talking to the assistant) or off.
 * keepHeard (Companion, COMPANION1): its user presses Start and speaks, so somebody may talk while the room is measured
 * (web/handsfree.js). That sentence is kept, and the room is measured again, unseen, once it is over.
 * shortWords (Companion, the OS view): one short word (“Stop.”) is a sentence of its own.
 */
export async function setHandsFree(on, start, { calibrate = true, keepHeard = false, shortWords = keepHeard } = {}) {
  if (!on || !micAvailable()) return void stopHandsFree();
  listen.start = start;
  if (listen.on) {
    if (calibrate && listen.vad) recalibrateHandsFree();
    return;
  }
  listen.on = true;
  Object.assign(listen, { keepHeard, shortWords, redo: 0 });
  const doCalibrate = calibrate || listen.thresholdDb === null;
  listen.phase = doCalibrate ? 'calibrating' : 'listening';
  micFailed = '';
  emitHf();
  try {
    if (!rec.stream || !rec.stream.active) rec.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    if (!rec.ctx || rec.ctx.state === 'closed') {
      rec.ctx = new AudioContext();
      await rec.ctx.audioWorklet.addModule('/ui/rec-worklet.js');
    }
    await rec.ctx.resume();
    if (!listen.on) return;
    const rate = rec.ctx.sampleRate;
    listen.vad = new HandsFreeDetector({
      pauseSec: handsFreePauseSec(),
      calibrateMs: CALIBRATE_MS_DEFAULT,
      initialThresholdDb: listen.thresholdDb ?? micMinDb() ?? DEFAULT_THRESHOLD_DB,
      skipCalibration: !doCalibrate,
      keepHeard,
      onCalibrated: (info) => {
        if (!listen.on) return;
        listen.redo = keepHeard && !info.clean ? listen.redo + 1 : 0;
        listen.thresholdDb = info.thresholdDb;
        listen.noiseFloorDb = info.noiseFloorDb;
        listen.phase = 'listening';
        emitHf();
      },
      onStart: (agoMs = 0) => {
        if (!listen.on || speaking || hushed || !panelShown()) return;
        if (voice.state === 'busy' && listen.shortWords) {
          listen.next ??= { rate, at: listen.ringEnd };
          listen.keepFrom ??= listen.ringEnd - PREROLL_S * rate;
          return;
        }
        if (voice.state !== 'idle') return;
        // Where the VAD fired: the take reads the ring from PREROLL_S before it once its own capture begins.
        rec.fromVad = { rate, at: listen.ringEnd - Math.round((agoMs * rate) / 1000), late: agoMs > 0 };
        listen.start?.(agoMs);
        if (voice.state === 'idle') rec.fromVad = null; // no take started (e.g. voice still setting up)
      },
    });
    listen.vad.setTtsPlaying(speaking || hushed);
    listen.src = rec.ctx.createMediaStreamSource(rec.stream);
    listen.node = new AudioWorkletNode(rec.ctx, 'rec');
    listen.pre = openPre(rec.ctx, rec.stream);
    listen.node.port.onmessage = (e) => {
      const c = e.data;
      for (const f of chunkListeners) f(c, rate);
      listen.ring.push(c);
      listen.ringN += c.length;
      listen.ringEnd += c.length;
      const kept = Math.max((keepHeard ? RING_KEEP_S : RING_S) * rate, listen.keepFrom === null ? 0 : Math.min(NEXT_MAX_S * rate, listen.ringEnd - listen.keepFrom));
      while (listen.ringN - listen.ring[0].length > kept) listen.ringN -= listen.ring.shift().length;
      // A hands-free take records from here: first the pre-roll (the ring, this chunk included), then each chunk.
      const tap = rec.tap;
      if (tap && voice.state === 'rec') {
        if (tap.pending) {
          for (const x of prerollChunks(tap.pending.at)) capture(x);
          rec.vad?.begun();
        } else capture(c);
        if (tap.pending) listen.keepFrom = null;
        tap.pending = null;
      }
      if (speaking || hushed || voice.state === 'rec') listen.next = null;
      if (listen.next && voice.state === 'idle') {
        // The sentence before is done: now this one, from where it began (as one that began while the room was measured).
        const { at } = listen.next;
        listen.next = null;
        rec.fromVad = { rate, at, late: true };
        listen.start?.(((listen.ringEnd - at) / rate) * 1000);
        if (voice.state === 'idle') rec.fromVad = listen.keepFrom = null;
      }
      if (voice.state === 'idle' && !listen.next) listen.keepFrom = null;
      if (voice.state === 'busy' && listen.shortWords && !speaking && !hushed) return void listen.vad?.feed(c, rate);
      if (voice.state !== 'idle' || speaking || hushed) {
        if (listen.vad?.speaking) listen.vad.reset();
        return;
      }
      // Somebody talked while the room was measured: once more, a few times at most. Nothing said meanwhile is lost.
      if (listen.redo > 0 && listen.redo <= 3 && listen.vad?.state === 'listening' && !listen.vad.speaking) listen.vad.recalibrate();
      listen.vad?.feed(c, rate);
    };
    listen.src.connect(listen.node);
  } catch (e) {
    micFailed = e?.name || 'Error';
    stopHandsFree();
    flash('Hands-free needs the microphone', e.message || e.name, 5000);
  }
}
onMicMinDb((db) => {
  if (db !== null) listen.thresholdDb = db;
  listen.vad?.setMinDb(db);
  rec.vad?.setMinDb(db);
});
onVoicePrefs((k, v) => {
  if (k === 'handsFreePauseSec') {
    listen.vad?.setPauseSec(v);
    rec.vad?.setPauseSec(v);
  }
});
function stopHandsFree() {
  const was = listen.on || listen.phase !== 'off';
  listen.on = false;
  dropNext();
  listen.phase = 'off';
  listen.vad?.close();
  try {
    listen.src?.disconnect();
    listen.node?.disconnect();
  } catch {
    /* gone */
  }
  rec.tap = null; // a hands-free take still recording goes on with its own node's chunks
  // A hands-free take still recording from the delay line keeps it until it stops (stopRecorder closes it then).
  if (listen.pre && listen.pre !== rec.pre && listen.pre !== rec.tail) closePre(listen.pre);
  Object.assign(listen, { src: null, node: null, vad: null, ring: [], ringN: 0, ringEnd: 0, pre: null });
  if (was) emitHf();
}

/** Whether this panel holds the mic (recording, or kept warm after a take). */
export const micOpen = () => !!rec.stream?.active;
/** Let go of the mic now (not only after the warm period). */
export function releaseMic() {
  stopHandsFree();
  clearTimeout(rec.release);
  rec.stream?.getTracks().forEach((t) => t.stop());
  rec.stream = null;
}
// Hidden by the launchpad (the user switched to another agent): a take being recorded is dropped, nothing is sent, and
// the mic is let go of, so only the agent on screen hears the user. A take already being sent still goes to the agent
// it was said to.
onHidden(() => {
  if (voice.state === 'rec') void stopListening(false);
  if (voice.state === 'idle') releaseMic();
  else {
    const off = onVoice((v) => v.state === 'idle' && (off(), releaseMic()));
  }
});

// ---- spoken replies (Magpie TTS) ----

// A reply is fetched in parts (its first sentence, then a few sentences at a time; the server splits it), so the
// first sentence plays while the rest is made and downloaded. Parts download one after another, each queued in a
// preloaded <audio> so the next one starts the moment the last ends.
let audio = null; // the part playing now
let speakId = 0;
let speakCtl = null; // aborts this reply's downloads
let speaking = false; // from the first sound to the end of the last part, gaps included
const urls = new Set();
let lastSpoken = '';
let opusFails = false; // canPlayType said yes but an Opus reply wouldn't play: MP3 from then on
const speakingListeners = new Set();
export const onSpeaking = (f) => (speakingListeners.add(f), () => speakingListeners.delete(f));
function setSpeaking(on) {
  if (speaking === on) return;
  speaking = on;
  if (current) channel?.postMessage({ tab: TAB, on: true, sound: on }); // COMPANION1: its window is deaf only while it sounds
  listen.vad?.setTtsPlaying(on || hushed);
  rec.vad?.setTtsPlaying(on || hushed);
  speakingListeners.forEach((f) => f(on));
}

export const isSpeaking = () => speaking;

/** How spoken replies download: Opus (WebM, ~24 kbps) with the compressed setting if this browser plays it, else MP3. */
export function replyFormat() {
  if (format !== 'compressed' || opusFails) return 'mp3';
  try {
    return new Audio().canPlayType('audio/webm; codecs="opus"') ? 'opus' : 'mp3';
  } catch {
    return 'mp3';
  }
}

let stops = 0; // stopSpeaking() calls: the user (or a take) stopped the voice
export function stopSpeaking() {
  stops++;
  silence();
}

function silence() {
  speakId++;
  speakCtl?.abort();
  speakCtl = null;
  if (audio) {
    audio.pause();
    audio.removeAttribute('src');
    audio = null;
  }
  for (const u of urls) URL.revokeObjectURL(u);
  urls.clear();
  setSpeaking(false);
}

// ---- one line at a time ----
// Spoken lines never talk over each other. A line that comes while another plays (a hands-free reply or "Approval
// needed" during an update, a progress note during a reply) waits for it, in order; the one playing isn't cut. While
// a take is recorded or sent (and until its turn cues have played) they wait too, and play once the take is over. A
// reply already playing when the take starts is stopped (barge-in) and not played again; Repeat still says it. Stop
// (stopSpeaking, outside a take) silences what waits as well. Other tabs of this panel in this browser take turns the
// same way (BroadcastChannel); another device has the server's update claim (app.js autoPlay). A line can carry a tag
// (Play again on a chat message): stopLine(tag) takes back just that line, waiting or playing, and the rest goes on.
const held = []; // { text, voiceId, resolve, tag }
let releasing = false;
let current = null; // the line playing now (speakNow's promise), until it ends
let currentTag = null; // its tag
let cuesQuietIn = () => 0; // ms until the turn cues have played (app.js: the cue queue)
/** app.js: how long until the cues for the new turn have played, so the held audio comes after them. */
export const setCueGate = (f) => void (cuesQuietIn = f);
/** How many spoken lines wait for the take to end. */
export const heldCount = () => held.length;
/** How many spoken lines wait for their turn (a take, the line playing, another tab). */
export const queuedCount = () => held.length;
const taking = () => voice.state !== 'idle';

// Other tabs of this panel that are speaking: tab id → when that claim lapses. A tab that closes mid-line lets go
// (pagehide); one that dies without a word (crashed, killed, its machine asleep) stops renewing its claim, which it
// does every CLAIM_BEAT_MS while it speaks, so it holds the others up for OTHER_TAB_MS at most (a long line is
// renewed, not cut short by the lapse).
/** This page on the channel 'upa-voice'. */
export const TAB = Math.random().toString(36).slice(2);
export const OTHER_TAB_MS = 15_000;
const CLAIM_BEAT_MS = 5_000;
const otherTabs = new Map();
let channel = null;
// Only in a page: test/voice.test.ts imports this file in Node, where an open channel would keep the process alive.
if (typeof window !== 'undefined') try {
  channel = new BroadcastChannel('upa-voice');
  channel.onmessage = (e) => {
    const { tab, on } = e.data ?? {};
    if (typeof tab !== 'string' || tab === TAB) return;
    if (on) otherTabs.set(tab, Date.now() + OTHER_TAB_MS);
    else {
      otherTabs.delete(tab);
      if (held.length && !taking()) void releaseHeld();
    }
  };
  addEventListener('pagehide', () => current && channel.postMessage({ tab: TAB, on: false }));
} catch {}
function otherTabSpeaking() {
  for (const [t, until] of otherTabs) if (until <= Date.now()) otherTabs.delete(t);
  return otherTabs.size > 0;
}

async function releaseHeld() {
  if (releasing) return;
  releasing = true;
  try {
    while (held.length && !taking()) {
      // The line playing now ends first (not counted as stopped by the user unless they did).
      if (current) {
        const before = stops;
        const ok = await current.catch(() => false);
        if (!ok && stops !== before && !taking()) while (held.length) held.shift().resolve(false);
        continue;
      }
      const wait = otherTabSpeaking() ? 250 : cuesQuietIn();
      if (wait > 0) {
        await new Promise((r) => setTimeout(r, Math.min(wait + 50, 2000)));
        continue;
      }
      const h = held.shift();
      const before = stops;
      const ok = await play(h.text, h.voiceId, h.tag);
      h.resolve(ok);
      // Stopped by the user (not by a new take, nor a line that couldn't play): the rest isn't said either.
      if (!ok && stops !== before && !taking()) while (held.length) held.shift().resolve(false);
    }
  } finally {
    releasing = false;
  }
}

/** speakNow, remembered as the line playing until it ends; the other tabs hear the claim, renewed while it plays. */
function play(text, voiceId, tag = null) {
  const claim = () => channel?.postMessage({ tab: TAB, on: true, sound: speaking });
  claim();
  const beat = setInterval(claim, CLAIM_BEAT_MS);
  const p = speakNow(text, voiceId);
  current = p;
  currentTag = tag;
  const done = () => {
    clearInterval(beat);
    if (current !== p) return;
    current = currentTag = null;
    channel?.postMessage({ tab: TAB, on: false });
  };
  p.then(done, done);
  return p;
}

/**
 * Say `text`; resolves true once it has played to the end, false if it was stopped or couldn't play.
 * It waits its turn: after the line playing now, a take, or another tab (see above). tag: for stopLine.
 */
export function speak(text, voiceId, tag = null) {
  if (!text?.trim()) return Promise.resolve(false);
  if (!taking() && !held.length && !releasing && !current && !otherTabSpeaking()) return play(text, voiceId, tag);
  return new Promise((resolve) => {
    held.push({ text, voiceId, resolve, tag });
    if (!taking()) void releaseHeld();
  });
}

/**
 * Take back the line with this tag: dropped if it waits, silenced if it plays. Not a Stop: the lines queued behind it
 * still play (silence() doesn't count as stopped by the user). Returns whether there was one.
 */
export function stopLine(tag) {
  const i = held.findIndex((x) => x.tag === tag);
  if (i >= 0) {
    held.splice(i, 1)[0].resolve(false);
    return true;
  }
  if (!current || currentTag !== tag) return false;
  silence();
  return true;
}

/** Resolves once nothing is spoken or waiting here (app.js: auto-play's chime comes after the line before it). */
export async function whenQuiet() {
  while (current || held.length) await (current ?? new Promise((r) => setTimeout(r, 200))).catch(() => {});
}

let blocked = false;
/** The last line couldn't play because the browser blocks audio until a user gesture (its autoplay rules). */
export const speakBlocked = () => blocked;

async function speakNow(text, voiceId) {
  silence();
  const id = speakId;
  if (!text?.trim()) return false;
  blocked = false;
  lastSpoken = text;
  const ctl = (speakCtl = new AbortController());
  const fmt = replyFormat();
  const got = [];
  await voiceStatus();
  if (id !== speakId) return false;
  // Made here, a sentence at a time (the first plays while the next is made): voice in this browser, or the fallback
  // while the text-to-speech server is down (0.4.7 U11; a whole reply, so its parts are this browser's).
  let local = browser.here('tts');
  const get = (i) =>
    (got[i] ??= (async () => {
      if (local) {
        fallbackNotice();
        const { blob, parts } = await browser.ttsPart(text, i, voiceId).catch((e) => {
          throw Object.assign(new Error(e.message, { cause: 'tts' }), { where: 'browser', half: 'tts' });
        });
        const url = URL.createObjectURL(blob);
        urls.add(url);
        if (i + 1 < parts && id === speakId) get(i + 1).catch(() => {});
        const el = new Audio();
        el.preload = 'auto';
        el.src = url;
        return { el, url, parts };
      }
      const r = await fetch('/api/voice/tts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, voice: voiceId, part: i, format: fmt }), signal: ctl.signal });
      // The server is down or busy (503/504): with the fallback on, the reply is made here, from its first part (a
      // later part fails as before: the parts are cut differently here; the next reply starts here).
      if (!r.ok && (r.status === 503 || r.status === 504) && browser.serverFailed('tts') && i === 0) {
        local = true;
        got.length = 0;
        return get(0);
      }
      // The server's error is short and meant to be shown ("Speech server is busy", "Speech server is off").
      if (!r.ok) throw Object.assign(new Error((await r.json().catch(() => null))?.error ?? `HTTP ${r.status}`, { cause: 'tts' }), { where: 'server', half: 'tts', status: r.status });
      const parts = Number(r.headers.get('x-tts-parts')) || 1;
      const url = URL.createObjectURL(await r.blob());
      urls.add(url);
      if (i + 1 < parts && id === speakId) get(i + 1).catch(() => {});
      const el = new Audio();
      el.preload = 'auto';
      el.src = url;
      return { el, url, parts };
    })());
  let played = 0;
  let done = false;
  try {
    for (let i = 0, n = 1; i < n; i++) {
      const p = await get(i);
      if (id !== speakId) return false;
      n = p.parts;
      audio = p.el;
      setSpeaking(true);
      await new Promise((resolve, reject) => {
        p.el.onended = p.el.onpause = resolve; // pause: stopSpeaking()
        p.el.onerror = () => reject(new Error('cannot play'));
        p.el.play().catch((err) => reject(err?.name === 'NotAllowedError' ? err : new Error('cannot play')));
      });
      played++;
      URL.revokeObjectURL(p.url);
      urls.delete(p.url);
      if (id !== speakId) return false;
    }
    done = true;
  } catch (e) {
    blocked = e?.name === 'NotAllowedError';
    // A browser that claims Opus but can't play it (an old Safari): say it again as MP3, once.
    if (e?.message === 'cannot play' && fmt === 'opus' && id === speakId && !played) {
      opusFails = true;
      return speakNow(text, voiceId);
    }
    // Not spoken: say why, unless the user is talking (that has its own status line) or this reply was replaced.
    // In plain words (0.4.9 R10b), the server's or engine's own behind "details".
    if (e?.cause === 'tts' && id === speakId && voice.state === 'idle') {
      const p = voiceProblem(e, { half: 'tts', servers, kept: false });
      flash(p.text, '', p.detail ? 9000 : 5000, p.detail);
    }
  }
  if (id !== speakId) return false;
  audio = null;
  speakCtl = null;
  setSpeaking(false);
  return done;
}

/** What Repeat says next, without saying it now (a reply another device spoke). */
export const setLastSpoken = (text) => void (lastSpoken = text);

/** Say the last spoken line again. */
export const repeatSpoken = () => lastSpoken && speak(lastSpoken);

// ---- hands-free approvals ----

/** "approve, but …" → approve with a comment; anything else → request those changes. */
export function parseDecision(text) {
  const m = text.match(/^\s*(?:yes|yeah|yep|ok(?:ay)?|sure)?[\s,.!]*(approve it|approved?|go ahead|looks good|ship it|publish it|lgtm|accept(?:ed)?)\b[\s,.!:;-]*(.*)$/i);
  if (m) return { decision: 'approve', comment: m[2].replace(/^(but|and)\s+/i, '').trim() || null };
  return { decision: 'changes', comment: text.trim() };
}
