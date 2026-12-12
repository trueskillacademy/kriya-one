// Is the voice ready? One small, UI-agnostic emitter for the in-browser voice's models (web/browservoice.js): the
// chat's Talk button and status chip (web/app.js), the composer's mic icon, the setup's Voice step and Settings
// (web/one.js) all read the same status, and warmVoice() downloads and warms the models up once per page (item U3 /
// U8, Kriya One 0.4.4). The weights stay in Cache Storage ("kriya-voice-models", web/voiceworker.js), so an app that
// opens again only initialises them; the worker lives as long as the page, so moving between views reloads nothing.
//
//   onVoiceStatus(f)      f(status) now and on every change; returns an unsubscribe. Also a window event,
//                         'kriya:voice-status' (detail: status), for code that doesn't import this module.
//   voiceStatusNow()      the status as it is
//   warmVoice(opts?)      start (or join) loading: speech-to-text, the VAD, then the speech model, each with one
//                         warm-up run. Resolves with the status. opts.force: again even if ready. opts.lazyAsr (the
//                         chat at page load): a heavy speech-to-text model waits for the first take (a later
//                         warmVoice() without it loads it).
//   micState(status, v)   what a mic control shows: {state: 'loading'|'ready'|'listening'|'transcribing',
//                         progress: 0…1|null, why}; v is web/voice.js's `voice` ({state}). For setMicState().
//   asrReady()            speech-to-text is loaded (a take can be transcribed at once)
//   heavyAsrNow()         the speech-to-text model this page loads is a heavy one (Fluid Speech Mini, Parakeet Ultra)
//
// status = { engine: 'browser'|'servers'|null, phase: 'idle'|'loading'|'ready'|'error', progress: 0…1|null,
//   loaded, total (bytes being downloaded, 0 when everything came from the cache), cold (something downloaded),
//   parts: { asr, vad, tts: { state: 'waiting'|'downloading'|'setup'|'ready'|'error', progress: 0…1, loaded, total, ms,
//   device } },
//   text ("Voice loading… speech recognition ✓ · voice 60%"), short ("Voice 60%"), detail (the setup's line:
//   "Downloading voice model… 120/300 MB", "Setting up…", "Ready"), why (the mic's reason while not ready),
//   ms (load to ready), timings: { engine, asr, vad, tts, warmAsr, warmTts } in ms, error }

import * as bv from './browservoice.js';
import { ASR_MODELS, DEFAULT_ASR, DEFAULT_TTS, dtypeKey, TTS_MODELS } from './browservoicelib.js';

const PART_NAMES = { asr: 'speech recognition', vad: 'voice detector', tts: 'voice' };
const fresh = () => ({ state: 'waiting', loaded: 0, total: 0, expected: 0, ms: null, device: null });
const status = { engine: null, phase: 'idle', progress: null, loaded: 0, total: 0, cold: false, parts: { asr: fresh(), vad: fresh(), tts: fresh() }, text: '', short: '', detail: '', why: '', ms: null, timings: {}, error: null, bootstrap: null, downloading: null };
const listeners = new Set();
let running = null; // the warm-up in progress (or done), for its configuration
let runKey = '';
const files = new Map(); // `${what}:${file}` → {loaded, total}

export const voiceStatusNow = () => status;
export function onVoiceStatus(f) {
  listeners.add(f);
  try {
    f(status);
  } catch {}
  return () => listeners.delete(f);
}
export const heavyAsrNow = () => !!ASR_MODELS[asrId]?.heavy;
export const asrReady = () => !bv.browserOn() || (status.engine === 'browser' && status.parts.asr.state === 'ready');

const pct = (x) => `${Math.max(0, Math.min(99, Math.floor(x * 100)))}%`;
const mb = (n) => `${Math.round(n / 1e6)}`;
const partProgress = (p) => (p.state === 'ready' ? 1 : p.state === 'setup' ? 0.95 : p.state === 'downloading' && p.total ? (0.9 * p.loaded) / p.total : 0);

/**
 * What speech recognition is doing while it loads: downloading (with its %), or setting up: the model's sessions made
 * and one run on a second of silence, which on a GPU compiles its shaders (the first time on a Mac: a minute or two;
 * the browser keeps them, so later loads are quicker). Once set-up runs past a minute, it says that it is still going.
 */
export function asrLoadingText(p = status.parts.asr, now = performance.now()) {
  if (p.state === 'setup') {
    const s = p.setupAt ? Math.round((now - p.setupAt) / 1000) : 0;
    const gpu = (p.device ?? voiceDevice) === 'webgpu';
    if (s >= 60) return `Speech recognition is still setting up${gpu ? ' for this GPU' : ''} (${Math.floor(s / 60)} min ${s % 60} s; the first time can take a few minutes)`;
    return `Speech recognition is setting up${gpu ? ' for this GPU (the first time takes up to a minute or two)' : ''}`;
  }
  return `Speech recognition is still loading (${pct(p.progress ?? partProgress(p))})`;
}
let voiceDevice = null; // the engine's device, for asrLoadingText

/** Update native background voice bootstrap & on-demand model download state from /api/voice/status (NAT-UX1 / NAT-UX3). */
export function setNativeBootstrap(bs, downloading = undefined) {
  if (!bs && downloading === undefined) return;
  status.engine = 'native';
  if (bs && typeof bs === 'object') status.bootstrap = bs;
  const dl = downloading !== undefined ? downloading : bs?.downloading ?? null;
  status.downloading = dl && typeof dl === 'object' ? dl : null;
  const st = status.bootstrap?.state || 'idle';
  if (status.downloading) {
    status.phase = 'loading';
    status.error = null;
  } else if (st === 'checking' || st === 'downloading_engine' || st === 'downloading_models' || st === 'testing') {
    status.phase = 'loading';
    status.error = null;
  } else if (st === 'ready' || st === 'browser') {
    status.phase = 'ready';
    status.error = null;
  } else if (st === 'error') {
    status.phase = 'error';
    status.error = status.bootstrap?.error || 'Voice setup paused';
  } else {
    status.phase = 'idle';
    status.error = null;
  }
  emit();
}

/** Format a live native on-demand model download line: "Downloading speech model… 42% · 12.3/30.0 MB". */
export function nativeDownloadText(dl = status.downloading) {
  if (!dl || typeof dl !== 'object') return '';
  const what = dl.kind === 'tts' ? 'voice model' : 'speech model';
  const pctNum = typeof dl.pct === 'number' && Number.isFinite(dl.pct) ? Math.max(0, Math.min(100, Math.round(dl.pct))) : null;
  const hasMb = typeof dl.totalMb === 'number' && dl.totalMb > 0;
  const mbStr = hasMb ? `${Number(dl.downloadedMb ?? 0).toFixed(1)}/${Number(dl.totalMb).toFixed(1)} MB` : '';
  const pctStr = pctNum !== null ? `${pctNum}%` : '';
  const suffix = [pctStr, mbStr].filter(Boolean).join(' · ');
  return suffix ? `Downloading ${what}… ${suffix}` : `Downloading ${what}…`;
}

function compute() {
  const s = status;
  const { asr, vad, tts } = s.parts;
  if (s.engine === 'native') {
    const dl = s.downloading;
    if (dl && typeof dl === 'object') {
      const pctNum = typeof dl.pct === 'number' && Number.isFinite(dl.pct) ? Math.max(0, Math.min(100, Math.round(dl.pct))) : null;
      s.progress = pctNum !== null ? pctNum / 100 : null;
      const line = nativeDownloadText(dl);
      s.text = line;
      s.short = pctNum !== null ? `Model ${pctNum}%` : 'Downloading…';
      s.detail = line;
      s.why = line;
      return;
    }
    const bs = s.bootstrap;
    const st = bs?.state || 'idle';
    if (st === 'checking' || st === 'downloading_engine' || st === 'downloading_models' || st === 'testing') {
      const pctNum = typeof bs?.pct === 'number' && Number.isFinite(bs.pct) ? Math.max(0, Math.min(100, Math.round(bs.pct))) : null;
      s.progress = pctNum !== null ? pctNum / 100 : null;
      const hasMb = typeof bs?.totalMb === 'number' && bs.totalMb > 0;
      const mbStr = hasMb ? `${Number(bs.downloadedMb ?? 0).toFixed(1)}/${Number(bs.totalMb).toFixed(1)} MB` : '';
      const pctStr = pctNum !== null ? `${pctNum}%` : '';
      const suffix = [pctStr, mbStr].filter(Boolean).join(' · ');
      const prefix = st === 'downloading_models' ? 'Downloading speech model…' : 'Setting up voice…';
      s.text = suffix ? `${prefix} ${suffix}` : bs?.label || prefix;
      s.short = pctStr ? `Voice ${pctStr}` : prefix;
      s.detail = bs?.label || prefix;
      s.why = `Voice is still setting up${pctStr ? ` (${pctStr})` : ''} — ready in a moment`;
    } else if (st === 'browser') {
      // NAT-VOX3: the native engine isn't used here (no AVX, or it crashed twice): the window's own voice.
      s.progress = 1;
      s.text = 'Voice ready · in this window';
      s.short = 'Voice ready';
      s.detail = bs?.engineSummary || 'Voice runs in this window';
      s.why = '';
    } else if (st === 'ready') {
      s.progress = 1;
      s.text = 'Voice ready';
      s.short = 'Voice ready';
      s.detail = 'Everything is ready!';
      s.why = '';
    } else if (st === 'error') {
      s.progress = null;
      s.text = 'Voice setup paused';
      s.short = 'Voice paused';
      s.detail = bs?.error || 'Voice setup paused';
      s.why = 'Voice setup paused — open Settings → Voice to retry';
    } else {
      s.progress = null;
      s.text = s.short = s.detail = s.why = '';
    }
    return;
  }
  if (s.engine !== 'browser') {
    s.progress = null;
    s.text = s.short = s.detail = s.why = '';
    return;
  }
  const weights = [asr, vad, tts].map((p) => Math.max(1, p.expected || p.total || 1));
  const sum = weights.reduce((a, b) => a + b, 0);
  s.progress = s.phase === 'ready' ? 1 : [asr, vad, tts].reduce((a, p, i) => a + partProgress(p) * weights[i], 0) / sum;
  // Speech recognition counts the VAD with it (both are needed to talk); "voice" is the speech model.
  const hear = asr.state === 'ready' && vad.state === 'ready' ? { ...asr, state: 'ready' } : asr.state === 'ready' ? vad : asr;
  for (const p of [asr, vad, tts]) p.progress = partProgress(p);
  const word = (p) => (p.state === 'ready' ? '✓' : p.state === 'downloading' && p.total ? pct(p.loaded / p.total) : p.state === 'setup' ? 'warming up' : p.state === 'error' ? 'failed' : '…');
  if (s.phase === 'ready') {
    s.text = 'Voice ready';
    s.short = 'Voice ready';
    s.detail = 'Ready';
    s.why = '';
  } else if (s.phase === 'error') {
    s.text = `Voice didn’t load: ${s.error}`;
    s.short = 'Voice failed';
    s.detail = `Couldn’t load the voice models: ${s.error}`;
    s.why = `The voice models didn’t load (${s.error}): reload the page to try again`;
  } else if (s.phase === 'loading') {
    s.text = `Voice loading… ${PART_NAMES.asr} ${word(hear)} · ${PART_NAMES.tts} ${word(tts)}`;
    s.short = `Voice ${pct(s.progress)}`;
    const downloading = [asr, vad, tts].find((p) => p.state === 'downloading');
    s.detail = downloading && s.total ? `Downloading voice model… ${mb(s.loaded)}/${mb(Math.max(s.total, s.loaded))} MB` : 'Setting up…';
    s.why = asr.state === 'ready' && vad.state === 'ready' ? '' : `${asrLoadingText()}: talk now, it’s written down as soon as it’s ready`;
  } else {
    s.text = s.short = s.detail = s.why = '';
  }
}

function emit() {
  compute();
  for (const f of listeners) {
    try {
      f(status);
    } catch (e) {
      console.warn('voice status listener:', e);
    }
  }
  try {
    window.dispatchEvent(new CustomEvent('kriya:voice-status', { detail: status }));
  } catch {}
}

// Downloads: the worker's progress, by file; a model is "setting up" once its bytes are in and until it resolves.
bv.onLoad((d) => {
  const p = status.parts[d.what];
  if (!p || p.state === 'ready' || status.phase !== 'loading') return;
  const key = `${d.what}:${d.file}`;
  const f = files.get(key) ?? { loaded: 0, total: 0, net: false };
  if (d.total) f.total = d.total;
  if (d.loaded !== undefined) f.loaded = d.loaded;
  if (d.done) f.loaded = f.total || f.loaded;
  if (d.net) f.net = true;
  files.set(key, f);
  const mine = [...files].filter(([k, x]) => k.startsWith(`${d.what}:`) && x.net).map(([, x]) => x);
  if (mine.length) {
    status.cold = true;
    p.loaded = mine.reduce((a, x) => a + x.loaded, 0);
    p.total = Math.max(p.expected, mine.reduce((a, x) => a + x.total, 0));
    const was = p.state;
    p.state = p.loaded >= p.total ? 'setup' : 'downloading';
    if (p.state === 'setup' && was !== 'setup') p.setupAt = performance.now();
  }
  recount();
  emit();
});

/** The download as a whole: what came so far, of the files seen plus the models not started yet (once one downloaded). */
function recount() {
  let loaded = 0;
  let total = 0;
  for (const k of ['asr', 'vad', 'tts']) {
    const p = status.parts[k];
    if (p.total) (loaded += p.loaded), (total += p.total);
    else if (status.cold && p.state === 'waiting') total += p.expected;
  }
  status.loaded = loaded;
  status.total = total;
}

/** The bytes a model downloads here (browservoicelib's tables, in MB), for the bar before its files say. */
function expectedBytes(what, id, device, f16) {
  const m = what === 'asr' ? ASR_MODELS[id] : what === 'tts' ? TTS_MODELS[id] : null;
  if (!m?.mb) return what === 'vad' ? 2.3e6 : 0;
  return (m.mb[dtypeKey(m, device, f16)] ?? m.mb.wasm ?? m.mb.webgpu ?? 0) * 1e6;
}

/** Load and warm up the voice models of the configuration web/browservoice.js has (bv.configure). */
export function warmVoice({ force = false, lazyAsr = false } = {}) {
  const cfg = bv.browserCfg();
  if (!cfg) {
    if (status.engine !== 'servers' || status.phase !== 'ready') {
      status.engine = 'servers';
      status.phase = 'ready';
      emit();
    }
    return Promise.resolve(status);
  }
  const key = `${cfg.asr}|${cfg.tts}|${cfg.device}|${cfg.language}`;
  if (running && runKey === key && !force && status.phase !== 'error') {
    // A take wants the heavy model the page load left out (or let go of when idle).
    if (!lazyAsr && status.parts.asr.state === 'waiting') {
      wantAsr = true;
      if (status.phase === 'ready') return wakeAsr();
    }
    return running;
  }
  runKey = key;
  wantAsr = true;
  asrRun = null;
  files.clear();
  Object.assign(status, { engine: 'browser', phase: 'loading', loaded: 0, total: 0, cold: false, parts: { asr: fresh(), vad: fresh(), tts: fresh() }, ms: null, timings: {}, error: null });
  emit();
  const mine = (running = (async () => {
    const t0 = performance.now();
    const lap = (k, t) => (status.timings[k] = Math.round(performance.now() - t));
    const step = (what, fn) => partStep(what, fn, () => running !== mine);
    try {
      const t = performance.now();
      const eng = await bv.engine();
      lap('engine', t);
      const f16 = eng.gpu?.f16 !== false;
      voiceDevice = eng.device;
      asrId = await bv.asrModel(cfg.asr ?? DEFAULT_ASR);
      const ttsId = await bv.ttsModel(cfg.tts ?? DEFAULT_TTS);
      status.parts.asr.expected = expectedBytes('asr', asrId, eng.device, f16);
      status.parts.vad.expected = expectedBytes('vad', 'silero', 'wasm', f16);
      status.parts.tts.expected = expectedBytes('tts', ttsId, eng.device, f16);
      // A heavy model (Fluid Speech Mini, Parakeet Ultra) at page load: not now, at the first take, so the GPU stays
      // free for the page until then (wantAsr turns true when a take asks during this run).
      if (lazyAsr && ASR_MODELS[asrId]?.heavy) wantAsr = false;
      // Speech-to-text first (what a take needs), with one run on a second of silence so its first real take
      // doesn't pay for compiling the GPU's shaders; the VAD; then the speech model, with one short line.
      if (wantAsr) await loadAsr(step);
      await step('vad', () => bv.load('vad'));
      await step('tts', async () => {
        const r = await bv.load('tts', ttsId);
        const w = performance.now();
        await bv.synth('Ready.').catch(() => {});
        lap('warmTts', w);
        return r;
      });
      if (wantAsr) await loadAsr(step);
      status.ms = Math.round(performance.now() - t0);
      status.phase = 'ready';
      emit();
      return status;
    } catch (e) {
      if (running !== mine) return status;
      status.phase = 'error';
      status.error = String(e?.message ?? e);
      for (const p of Object.values(status.parts)) if (p.state !== 'ready' && (p !== status.parts.asr || wantAsr)) p.state = 'error';
      emit();
      return status;
    }
  })());
  return mine;
}

let wantAsr = true; // this run loads speech-to-text (false: a heavy model left for the first take)
let asrRun = null; // its loading, once started
let asrId = null; // the model that runs here, for this run

/** One part (asr | vad | tts) loaded: its state, time and device in the status. */
async function partStep(what, fn, superseded) {
  const p = status.parts[what];
  if (p.state === 'waiting') (p.state = 'setup'), (p.setupAt = performance.now());
  emit();
  const t = performance.now();
  const r = await fn();
  if (superseded()) throw new Error('superseded');
  p.ms = Math.round(performance.now() - t);
  p.device = r?.device ?? p.device;
  p.state = 'ready';
  status.timings[what] = p.ms;
  emit();
  return r;
}

/** Speech-to-text loaded and warmed up once (a second of silence: the GPU's shaders compile before a real take). */
function loadAsr(step) {
  asrRun ??= step('asr', async () => {
    let r;
    try {
      r = await bv.load('asr', asrId);
    } catch (e) {
      // It got stuck setting up, or trapped (browservoice.js: the worker started again): its fallback, now.
      const next = await bv.asrModel(asrId);
      if (next === asrId) throw e;
      asrId = next;
      r = await bv.load('asr', asrId);
    }
    const w = performance.now();
    await bv.hear(new Float32Array(16000), { vocabulary: false, model: asrId, warm: true }).catch(() => {});
    status.timings.warmAsr = Math.round(performance.now() - w);
    return r;
  });
  asrRun.catch(() => (asrRun = null));
  return asrRun;
}

/** After the rest is ready: load the heavy speech-to-text model now (a take asked for it). */
async function wakeAsr() {
  const key = runKey;
  status.phase = 'loading';
  emit();
  try {
    await loadAsr((what, fn) => partStep(what, fn, () => runKey !== key));
    if (runKey === key) status.phase = 'ready';
  } catch (e) {
    if (runKey !== key) return status;
    status.phase = 'error';
    status.error = String(e?.message ?? e);
    status.parts.asr.state = 'error';
  }
  emit();
  return status;
}

// A heavy model let go of its GPU session after a while without a take: "waiting" again, loaded by the next take.
bv.onAsr((e) => {
  // A model that broke here: its fallback is the one this page runs from now on.
  if (e.failed && e.failed.id === asrId) {
    asrId = e.failed.to;
    status.parts.asr.expected = expectedBytes('asr', asrId, 'wasm', true);
    return;
  }
  if (!e.released || e.released !== asrId || status.parts.asr.state !== 'ready') return;
  asrRun = null;
  Object.assign(status.parts.asr, { state: 'waiting', loaded: 0, total: 0, ms: null });
  emit();
});

/** What a mic control shows now (the composer's mic icon: setMicState(state, progress)). */
export function micState(s = status, v = { state: 'idle' }) {
  if (v?.state === 'rec') return { state: 'listening', progress: null, why: '' };
  if (v?.state === 'busy') return { state: 'transcribing', progress: s.engine === 'browser' && !asrReady() ? s.progress : null, why: s.why };
  if (s.engine === 'native' && s.phase === 'loading') return { state: 'loading', progress: s.progress, why: s.why };
  // The mic is ready once speech recognition is (the voice may still be loading: replies wait for it, a take doesn't).
  const hears = s.parts.asr.state === 'ready' && s.parts.vad.state === 'ready';
  if (s.engine === 'browser' && (s.phase === 'loading' || s.phase === 'error') && !hears) return { state: 'loading', progress: s.progress, why: s.why };
  return { state: 'ready', progress: s.engine === 'browser' && s.phase === 'loading' ? s.progress : null, why: '' };
}
