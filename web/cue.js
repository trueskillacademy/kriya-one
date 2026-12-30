// The panel's cues, made with WebAudio (no files). "Listening" (a rising pair) the moment a take starts. After something
// is sent from this tab, only one sound: "thinking" when the assistant's turn starts on it, or "not landed" when nothing
// comes back; and optional quiet waiting ticks while it is queued. Listening, the ticks and not landed are the Android
// app's 0.6.0 sounds; thinking is a short soft double beep here (Android's 3.2 s chime was too long and loud at a
// desk). And the "update" chime, before the panel reads a background update aloud by itself.

let ctx = null;

/** Create or resume the AudioContext. Call from a user gesture once, so autoplay rules don't block the cue later. */
export function unlockCue() {
  try {
    ctx ??= new AudioContext({ latencyHint: 'interactive' });
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
  } catch {}
}
// Made at load, so the first take's beep doesn't wait for an output stream to open: where autoplay is allowed (the
// desk's Electron shell, a kiosk) it runs at once; elsewhere it starts on the first gesture (app.js unlocks it).
if (typeof AudioContext === 'function') unlockCue();

// ---- settings (per browser) ----

const KEYS = { on: 'upa.cue', thinking: 'upa.cueThinking', ticks: 'upa.cueTicks', typed: 'upa.cueTyped', volume: 'upa.cueVolume' };
/** on: the beeps at all (the bell button); typed: the cues for typed messages too (else only for what was said). */
export const cueSettings = { on: true, thinking: true, ticks: false, typed: false, volume: 1 };
/** As they are stored: at the start, and when another window of this browser changed them (the OS view). */
export function readCueSettings() {
  try {
    // The "received" cue is gone (0.6.0): its setting with it.
    localStorage.removeItem('upa.cueReceived');
    for (const k of ['on', 'thinking']) cueSettings[k] = localStorage.getItem(KEYS[k]) !== '0';
    for (const k of ['ticks', 'typed']) cueSettings[k] = localStorage.getItem(KEYS[k]) === '1';
    const v = Number(localStorage.getItem(KEYS.volume));
    if (v) cueSettings.volume = Math.min(1, Math.max(0.2, v));
  } catch {}
}
readCueSettings();

export function setCueSetting(k, v) {
  cueSettings[k] = k === 'volume' ? Math.min(1, Math.max(0.2, Number(v) || 1)) : !!v;
  try {
    localStorage.setItem(KEYS[k], k === 'volume' ? String(cueSettings.volume) : cueSettings[k] ? '1' : '0');
  } catch {}
}

// ---- the sounds, as samples (ported from the Android app's Cues: same notes, envelopes and lengths) ----

/** The cues' peak: the loudness of the panel's earlier "message received" bubble; times the cue volume. */
export const CUE_PEAK = 0.16;
/** The thinking cue: two soft beeps, G5 then C6 (90 ms, 70 ms apart, 110 ms), at half the level of the others. */
export const THINKING_MS = 270;
export const THINKING_LEVEL = 0.5;
/** Silence before a press beep (listening, photo), so an output waking from idle doesn't cut its start (Android's lead). */
export const LISTENING_LEAD_MS = 80;
const GAP_MS = 120; // between two queued sounds

/**
 * One cue's samples at `rate`, peaking at `peak`: 'listening' (the take starts: 660 then 880 Hz, 220 ms), 'thinking'
 * (two soft beeps, G5 and C6, 270 ms, at THINKING_LEVEL of the peak), 'tick' (one quiet C6 tick, a quarter of the
 * level), 'not-landed' (the error tone, 330 Hz for 350 ms), 'photo' (a photo attached: A6 twice, 160 ms, softer).
 * `lead` ms of silence first (the Android files have 80).
 */
export function renderCue(name, rate = 22050, peak = CUE_PEAK, lead = 0) {
  const ms = (x) => Math.floor((rate * x) / 1000);
  const pluck = (out, atMs, hz, lenMs, tauMs) => {
    const at = ms(atMs), n = ms(lenMs), attack = ms(2), fade = ms(5), tau = (tauMs * rate) / 1000;
    for (let i = 0; i < n && at + i < out.length; i++) {
      const env = Math.min(1, i / attack, (n - 1 - i) / fade) * Math.exp(-i / tau);
      out[at + i] += Math.sin((2 * Math.PI * hz * i) / rate) * env;
    }
  };
  const bell = (out, atMs, hz, lenMs, tauMs, shimmer, octave = 0.3) => {
    const at = ms(atMs), n = ms(lenMs), attack = ms(15), tau = (tauMs * rate) / 1000;
    for (let i = 0; i < n && at + i < out.length; i++) {
      const t = i / rate;
      let env = Math.min(1, i / attack) * Math.exp(-i / tau);
      if (shimmer) env *= 1 - (0.25 * (1 - Math.cos(2 * Math.PI * 6 * t))) / 2;
      out[at + i] += (Math.sin(2 * Math.PI * hz * t) + octave * Math.sin(2 * Math.PI * 2 * hz * t)) * env;
    }
  };
  const tones = (notes, fadeMs = 5) => {
    const out = new Float64Array(ms(lead) + notes.reduce((s, [, d]) => s + ms(d), 0));
    let at = ms(lead);
    const fade = ms(fadeMs);
    for (const [hz, d] of notes) {
      const n = ms(d);
      if (hz > 0) for (let i = 0; i < n; i++) out[at + i] = Math.sin((2 * Math.PI * hz * i) / rate) * Math.min(1, i / fade, (n - 1 - i) / fade);
      at += n;
    }
    return out;
  };
  let out;
  let level = 1;
  if (name === 'listening') out = tones([[660, 90], [0, 20], [880, 110]]);
  else if (name === 'thinking') {
    // Soft: raised-cosine edges of 25 ms (no attack click), the second note a little quieter.
    out = new Float64Array(ms(lead + THINKING_MS));
    for (const [atMs, hz, lenMs, g] of [[0, 783.99, 90, 1], [160, 1046.5, 110, 0.85]]) {
      const at = ms(lead + atMs), n = ms(lenMs), edge = ms(25);
      for (let i = 0; i < n; i++) {
        const e = Math.min(i, n - 1 - i);
        out[at + i] = Math.sin((2 * Math.PI * hz * i) / rate) * g * (e >= edge ? 1 : (1 - Math.cos((Math.PI * e) / edge)) / 2);
      }
    }
    level = THINKING_LEVEL;
  } else if (name === 'tick') {
    out = new Float64Array(ms(lead + 40));
    pluck(out, lead, 1046.5, 40, 12);
    level = 0.25;
  } else if (name === 'not-landed') out = tones([[330, 350]]);
  else if (name === 'photo') {
    // A photo staged for the next message (UPA Desk's glasses): A6, A6, a shutter's double click (Android's PHOTO).
    out = tones([[1760, 50], [0, 40], [1760, 70]], 8);
    level = 0.6;
  }
  else throw new Error(`no cue ${name}`);
  let max = 0;
  for (const x of out) max = Math.max(max, Math.abs(x));
  const k = max ? (peak * level) / max : 0;
  const f = new Float32Array(out.length);
  for (let i = 0; i < out.length; i++) f[i] = out[i] * k;
  return f;
}

// ---- playing them: each turn cue waits for the one before it to end ----

const buffers = new Map(); // `${name}@${peak}` → AudioBuffer
let busyUntil = 0; // ctx time the last scheduled cue ends
let scheduled = []; // { src, name, end }

function bufferFor(name, peak, lead = 0) {
  const key = `${name}@${peak}@${lead}`;
  let buf = buffers.get(key);
  if (!buf) {
    const pcm = renderCue(name, ctx.sampleRate, peak, lead);
    buf = ctx.createBuffer(1, pcm.length, ctx.sampleRate);
    buf.copyToChannel(pcm, 0);
    buffers.set(key, buf);
  }
  return buf;
}

/**
 * A press beep, at once (not after the turn cues), at the full cue level whatever the cue volume, unless the beeps are
 * off. Resolves with the ms until it has played (0: no sound).
 */
async function pressCue(name) {
  if (!cueSettings.on) return 0;
  window.dispatchEvent(new CustomEvent('upa:press-cue', { detail: { cue: name } }));
  unlockCue();
  if (!ctx) return 0;
  // A context made without a gesture is suspended until one: this press is one, but resume() takes a moment.
  if (ctx.state !== 'running') await Promise.race([ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 300))]);
  if (ctx.state !== 'running') return 0;
  const buf = bufferFor(name, CUE_PEAK, LISTENING_LEAD_MS);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  src.start();
  return buf.duration * 1000 + (ctx.outputLatency || ctx.baseLatency || 0) * 1000;
}

/**
 * The take starts: the listening beep (a new take has stopped the turn cues). Resolves with the ms until it has
 * played, so the mic can open after it: opening a cold mic can switch the output (a Bluetooth headset going to its
 * call profile, PipeWire/Pulse moving streams) and swallow a beep that is still playing.
 */
export const playListening = () => pressCue('listening');
/** A photo was staged for the next message (UPA Desk's glasses). */
export const playPhoto = () => void pressCue('photo').catch(() => {});

/** Play a cue after the ones already playing or waiting. force: even with the beeps off (Test cues). */
export function playCue(name, { force = false } = {}) {
  if (!cueSettings.on && !force) return;
  // Lets tests (and anything else) see which cue played.
  window.dispatchEvent(new CustomEvent('upa:cue', { detail: { cue: name } }));
  unlockCue();
  if (!ctx) return;
  const buf = bufferFor(name, CUE_PEAK * cueSettings.volume);
  const now = ctx.currentTime;
  scheduled = scheduled.filter((s) => s.end > now);
  const at = Math.max(now + 0.01, busyUntil > now ? busyUntil + GAP_MS / 1000 : 0);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  src.start(at);
  busyUntil = at + buf.duration;
  scheduled.push({ src, name, end: busyUntil });
}

/** How long until the cues playing or waiting have ended, in ms (0: quiet). */
export function cueQuietMs() {
  if (!ctx) return 0;
  return Math.max(0, (busyUntil - ctx.currentTime) * 1000);
}

/** Cancel, a new take or a spoken reply: the thinking cue stops now (and the cues still waiting are dropped). */
export function stopThinking() {
  if (!ctx) return;
  const now = ctx.currentTime;
  const live = scheduled.filter((s) => s.end > now);
  if (!live.some((s) => s.name === 'thinking')) return;
  for (const s of live) {
    try {
      s.src.stop();
    } catch {}
  }
  scheduled = [];
  busyUntil = 0;
  window.dispatchEvent(new CustomEvent('upa:cue-stop', { detail: { cue: 'thinking' } }));
}

/** Settings › Test cues: every cue in turn, even with the beeps off, at the cue volume. */
export function testCues() {
  for (const n of ['thinking', 'tick', 'tick', 'not-landed']) playCue(n, { force: true });
}

/** The "update" chime, before the panel reads a background update aloud by itself: two soft bell notes (~450 ms). */
export async function chime(volume = 0.12) {
  unlockCue();
  window.dispatchEvent(new CustomEvent('upa:chime'));
  if (!ctx) return;
  // Without a gesture yet (and autoplay not allowed) the context stays suspended: no chime, rather than one queued up
  // for whenever it resumes.
  if (ctx.state !== 'running') await Promise.race([ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 300))]);
  if (ctx.state !== 'running') return;
  const t = ctx.currentTime + 0.01;
  const out = ctx.createGain();
  out.gain.value = volume;
  out.connect(ctx.destination);
  for (const [at, f] of [[0, 880], [0.14, 1318.5]]) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t + at);
    g.gain.exponentialRampToValueAtTime(1, t + at + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.3);
    o.connect(g).connect(out);
    o.start(t + at);
    o.stop(t + at + 0.32);
  }
  return new Promise((r) => setTimeout(r, 480));
}
