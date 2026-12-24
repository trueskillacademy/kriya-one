// Voice in this browser (Kriya One's default voice mode, docs/kriya-one/browser-voice.md): speech-to-text and
// text-to-speech run here, on WebGPU (WASM where there is none), in a Web Worker (web/voiceworker.js), instead of on
// speech servers. web/voice.js calls it behind the same interface it uses for the servers: a recording (a Blob) in,
// its text out; a reply's part i in, audio out. The server says which mode is on (/api/voice/status → engine).

import { adapterProfile, sustainedCheck } from './gpucheck.js';
import { appleSilicon, ASR_IDLE_MS, ASR_MODELS, ASR_SLOW, asrFallsBack, asrFor, asrTrap, asrWatchdogMs, BASE_ASR, dbfs, DEFAULT_ASR, DEFAULT_TTS, gpuAdapter, gpuCapable, gpuTier, jspiHere, pickDevice, recommendAsr, resample, slowAsr, speakable, speechChunks, spokenNumbers, suggestHighAccuracy, TTS_MODELS, ttsFor, VadGate, wavBytes, whisperPromptText } from './browservoicelib.js';

let cfg = null; // the server's browser settings (status.browser), or null: native / voice servers / off
let nativeCfg = null; // V2 native background voice settings (status.native): skips heavy browser ASR/TTS worker, keeps light VAD + optional zonos3 passthrough
let keywords = [];
let revisions = {};
let upstream = {}; // Kriya's name of a model repo → the Hugging Face repo (the server's UPSTREAM_REPOS)
let mirror = true;

// The browser fallback (Kriya One 0.4.7, U11): voice on "Voice servers" (or native when unavailable) with Settings → Voice → "When a voice server is
// down, use this browser's voice" on. The server's status carries `fallback` ({browser, keywords, revisions, mirror,
// names: {asr, tts}, down: {asr, tts}}); a half whose server is down (or whose call just failed) is heard or spoken
// here, with the in-browser models, until a status says the server answers again. web/voice.js asks here(kind).
const fb = { cfg: null, names: { asr: null, tts: null }, down: { asr: false, tts: false }, failed: { asr: false, tts: false }, why: '', shown: '' };
const fbListeners = new Set();

/** Called with /api/voice/status. */
export function configure(st) {
  cfg = st?.engine === 'browser' ? { asr: DEFAULT_ASR, tts: DEFAULT_TTS, device: 'auto', language: 'en', autoStop: false, ...(st.browser ?? {}) } : null;
  nativeCfg = st?.engine === 'native' ? { backend: 'onnx', asr: DEFAULT_ASR, tts: DEFAULT_TTS, ttsVoice: '', language: 'en', autoStop: false, handsFree: false, ...(st.native ?? {}) } : null;
  const f = !cfg && (st?.engine === 'servers' || st?.engine === 'native') && st.fallback && typeof st.fallback === 'object' ? st.fallback : null;
  keywords = Array.isArray((f ?? st)?.keywords) ? (f ?? st).keywords : [];
  revisions = (f ?? st)?.revisions ?? {};
  upstream = (f ?? st)?.upstream ?? {};
  mirror = (f ?? st)?.mirror !== false;
  fb.cfg = f ? { asr: DEFAULT_ASR, tts: DEFAULT_TTS, device: 'auto', language: 'en', ...(f.browser ?? {}), autoStop: false, handsFree: false } : null;
  // NAT-VOX3: the native engine isn't used on this computer (no AVX, or it crashed twice): why, in the server's words.
  fb.why = typeof f?.why === 'string' ? f.why : '';
  for (const k of ['asr', 'tts']) {
    fb.names[k] = typeof f?.names?.[k] === 'string' ? f.names[k] : null;
    fb.down[k] = !!f && !!f.down?.[k];
    // The server answers again (this status says so): back to it.
    if (!f || st[k] === true) fb.failed[k] = false;
  }
  fbChanged();
}
export const browserOn = () => !!cfg;
export const browserCfg = () => cfg;
export const nativeOn = () => !!nativeCfg;
export const vadEnabled = () => !!cfg || !!nativeCfg;
export const vadCfg = () => cfg ?? nativeCfg;
/** Effective native backend id ('onnx' | 'audiocpp') when native mode is active. */
const nativeEffectiveBackend = () =>
  !nativeCfg ? null : nativeCfg.backend === 'auto' ? (nativeCfg.resolvedBackend ?? nativeCfg.caps?.recommendedBackend ?? 'onnx') : nativeCfg.backend;
/** The settings the models here run with: "In this browser"'s, ZONOS3 passthrough in native ONNX mode, or the fallback's while in use. */
const use = () => cfg ?? (nativeEffectiveBackend() === 'onnx' && nativeCfg?.tts === 'zonos3-mini' ? { ...nativeCfg, device: 'auto' } : null) ?? fb.cfg;

/** Is this half (asr | tts) heard or spoken here: voice in this browser, native ONNX ZONOS3 passthrough, or the fallback when down. */
export const here = (kind) =>
  !!cfg ||
  (kind === 'tts' && nativeEffectiveBackend() === 'onnx' && nativeCfg?.tts === 'zonos3-mini') ||
  (!!fb.cfg && (fb.down[kind] || fb.failed[kind]));
/** The fallback is on (voice on servers, and Settings allows it): a failed server call may be done here instead. */
export const fallbackOn = () => !!fb.cfg;
/**
 * A call to the voice server for this half failed as if it were down (503/504, unreachable): with the fallback on, it
 * runs here until a status says the server answers again. True: do it here now.
 */
export function serverFailed(kind) {
  // No server of that kind at all: that half is off, not down (nothing to stand in for).
  if (!fb.cfg || !fb.names[kind]) return false;
  fb.failed[kind] = true;
  fbChanged();
  return true;
}
/** "Using this browser's voice: <server> is down" while a half runs here because of the fallback, else ''. */
export function fallbackText() {
  if (cfg || !fb.cfg) return '';
  if (fb.why && (fb.down.asr || fb.down.tts)) return `Using this window’s voice: ${fb.why.replace(/:\s*voice runs in this window.*$/i, '')}`;
  const names = ['asr', 'tts'].filter((k) => fb.down[k] || fb.failed[k]).map((k) => fb.names[k] ?? (k === 'asr' ? 'the speech-to-text server' : 'the text-to-speech server'));
  return names.length ? `Using this browser’s voice: ${[...new Set(names)].join(' and ')} ${names.length > 1 ? 'are' : 'is'} down` : '';
}
/** f(text) when the fallback starts, changes or ends ('' then); also a window event 'kriya:voice-fallback' (detail: {text}). */
export const onFallback = (f) => (fbListeners.add(f), () => fbListeners.delete(f));
function fbChanged() {
  const t = fallbackText();
  if (t === fb.shown) return;
  fb.shown = t;
  for (const f of fbListeners) {
    try {
      f(t);
    } catch {}
  }
  try {
    globalThis.dispatchEvent?.(new CustomEvent('kriya:voice-fallback', { detail: { text: t } }));
  } catch {}
}

// ---------------------------------------------------------------- the worker

let w = null;
let ready = null;
let seq = 0;
const waiting = new Map();
const loadListeners = new Set();
/** f({what, file, loaded, total, done}) while models download (Settings shows a bar). */
export const onLoad = (f) => (loadListeners.add(f), () => loadListeners.delete(f));

// Models whose WebGPU device was lost while they ran (this session): the worker starts again with them on WASM.
const gpuLost = new Set();
export const lostOnGpu = () => [...gpuLost];
const lostGpu = (e) => /device.{0,20}lost|mapAsync|GPUBuffer/i.test(String(e?.message ?? e));
async function callModel(op, args, transfer = []) {
  try {
    return await call(op, args, transfer);
  } catch (e) {
    if (!lostGpu(e) || gpuLost.has(args.model)) throw e;
    console.warn(`voice: the GPU gave out under ${args.model}: WASM for it from now on (${e.message})`);
    gpuLost.add(args.model);
    ready = null;
    await engine({ device: use()?.device ?? 'auto' });
    if (transfer.length) throw e; // its audio went with the failed run: the caller may try again
    return call(op, args);
  }
}

function call(op, args = {}, transfer = []) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    waiting.set(id, { resolve, reject });
    w.postMessage({ id, op, ...args }, transfer);
  });
}

let starts = 0;
/** How many times this page started the worker (moving between the app's views must not: web/voicestatus.js). */
export const engineStarts = () => starts;

/** The worker, started and told its device once. Resolves with {device, gpu}. */
export function engine(over = {}) {
  if (ready && !over.device) return ready;
  starts++;
  w?.terminate();
  for (const p of waiting.values()) p.reject(new Error('the voice engine restarted'));
  waiting.clear();
  w = new Worker('/ui/voiceworker.js', { type: 'module', name: 'kriya-voice' });
  w.onmessage = (e) => {
    const d = e.data;
    if (d?.op === 'progress') return loadListeners.forEach((f) => f(d));
    const p = waiting.get(d?.id);
    if (!p) return;
    waiting.delete(d.id);
    if (d.error) p.reject(new Error(d.error));
    else p.resolve(d);
  };
  w.onerror = (e) => {
    for (const p of waiting.values()) p.reject(new Error(e.message || 'the voice engine stopped'));
    waiting.clear();
    ready = null;
  };
  ready = call('init', { device: over.device ?? use()?.device ?? 'auto', mirror: mirror ? `${location.origin}/voice-models/` : '', revisions, upstream, wasmModels: [...gpuLost] });
  ready.catch(() => (ready = null));
  return ready;
}

/** The speech model that speaks here (a GPU-only one gives way to its fallback without WebGPU; English-only Paradee keeps the default for other languages). */
export async function ttsModel(id = use()?.tts ?? DEFAULT_TTS) {
  return ttsFor(id, (await engine()).device, use()?.language ?? 'en');
}

/** Load a model now (Settings: "Download now"; the first take or reply loads it anyway). */
export async function load(what, model) {
  await engine();
  if (what === 'tts') {
    const id = await ttsModel(model);
    if (TTS_MODELS[id].kind === 'zonos') {
      const t0 = performance.now();
      await zonos();
      return { device: 'webgpu', ms: Math.round(performance.now() - t0), model: id };
    }
    return { ...(await call('load', { what, model: id })), model: id };
  }
  if (what === 'asr') {
    const id = await asrModel(model ?? use()?.asr);
    let r;
    try {
      r = { ...(await watched(call('load', { what, model: id }), 0)), model: id };
    } catch (e) {
      // Stuck setting up, or ONNX Runtime trapped (an opt-in model: any failure): a fresh worker, and this page uses the
      // fallback model from now on.
      if (!asrFallsBack(id, e)) throw e;
      await restartEngine();
      throw broke(id, e);
    }
    idleAfter(id);
    return r;
  }
  return call('load', { what, model: model ?? 'silero' });
}

// ---------------------------------------------------------------- ZONOS3-Mini (its own WebGPU engine, from the page)

// Zyphra's web engine (web/vendor/zonos3/, built from ZONOS3-Mini servers/web at 6ff97ca) runs its v2 API in this
// page and its GPU work in two workers of its own. Weights: Kriya One's mirror when it has them, else Hugging Face,
// at the pinned revision; the engine caches them itself (Cache Storage "zonos3-web-models-v5").
let zonosReady = null;
function zonos() {
  zonosReady ??= (async () => {
    const m = TTS_MODELS['zonos3-mini'];
    const rev = revisions[m.repo] ?? 'main';
    const hf = `https://huggingface.co/${m.repo}/resolve/${rev}/web/`;
    const own = `${location.origin}/voice-models/${m.repo}/resolve/${rev}/web/`;
    let base = hf;
    if (mirror) {
      try {
        if ((await fetch(`${own}voices/voices.json`, { credentials: 'same-origin' })).ok) base = own;
      } catch {
        // the mirror is down: Hugging Face
      }
    }
    const { engine: z, localFetch } = await import('./vendor/zonos3/engine.js');
    let last = null;
    const init = (b) =>
      z.init((p) => {
        last = p;
        if (p?.total) loadListeners.forEach((f) => f({ what: 'tts', file: 'ZONOS3-Mini', loaded: p.loaded ?? 0, total: p.total, net: true }));
      }, { base: b });
    try {
      await init(base);
    } catch (e) {
      // The mirror couldn't give it everything (offline, a download that failed): Hugging Face directly.
      if (base === hf) throw e;
      console.warn(`voice: ZONOS3 from Kriya One's mirror failed (${e.message}); loading it from Hugging Face`);
      base = hf;
      await init(base);
    }
    loadListeners.forEach((f) => f({ what: 'tts', file: 'ZONOS3-Mini', done: true }));
    return { localFetch, base, last };
  })();
  zonosReady.catch(() => (zonosReady = null));
  return zonosReady;
}

async function zonosSay(text, voice) {
  const { localFetch } = await zonos();
  const m = TTS_MODELS['zonos3-mini'];
  const r = await localFetch('/v2/generate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: speakable(text), language: 'en_us', speaker_mode: 'embedding', speaker_embedding_id: voice && m.voices[voice] ? voice : Object.keys(m.voices)[0], stream: false, format: 'pcm', seed: 42 }),
  });
  if (r.status !== 200) throw new Error(`ZONOS3: ${r.status} ${(await r.text()).slice(0, 120)}`);
  const buf = await r.arrayBuffer();
  return { audio: new Float32Array(buf, 0, buf.byteLength >> 2), rate: m.rate };
}

// ---------------------------------------------------------------- speech to text

/** Any recording the browser can decode → 16 kHz mono float samples. */
export async function decode16k(blob) {
  const buf = await blob.arrayBuffer();
  const ac = new OfflineAudioContext(1, 1, 16000);
  const ab = await ac.decodeAudioData(buf);
  if (ab.sampleRate === 16000 && ab.numberOfChannels === 1) return ab.getChannelData(0).slice();
  const oc = new OfflineAudioContext(1, Math.max(1, Math.ceil(ab.duration * 16000)), 16000);
  const src = oc.createBufferSource();
  src.buffer = ab;
  src.connect(oc.destination);
  src.start();
  return (await oc.startRendering()).getChannelData(0).slice();
}

/** The model's raw text for 16 kHz samples, and the stats (Settings' Test and the benchmarks read them). */
export async function hear(audio, { model = use()?.asr ?? DEFAULT_ASR, vocabulary = true, language = use()?.language ?? 'en', warm = false } = {}) {
  await engine();
  model = await asrModel(model);
  const m = ASR_MODELS[model];
  const prompt = m.kind === 'whisper' && vocabulary ? whisperPromptText(keywords) : '';
  const args = { model, prompt, language: m.kind === 'whisper' ? language : 'en' };
  // A copy goes to the worker, so a run the GPU gave out under can run again on WASM.
  clearTimeout(idle.t);
  idle.busy++;
  // A take that hasn't come back after twice its length (15 s at least) has stalled: the slowness hint says so.
  const audioS = audio.length / 16000;
  const stall = warm ? null : setTimeout(() => noteStall(model), Math.max(STALL_MIN_MS, audioS * 2000));
  try {
    try {
      const r = await guarded(args, audio, audioS);
      if (!warm) noteSpeed(model, r.ms, r.audioS);
      return { ...r, text: digits(model, r.text), model };
    } catch (e) {
      if (!asrFallsBack(model, e)) throw e;
      // It broke even in a fresh worker (or stuck; an opt-in model: whatever went wrong): this take is heard by the
      // model's fallback, and says so.
      const why = broke(model, e);
      const to = await asrModel(model);
      if (to === model) throw why;
      const r = await guarded({ ...args, model: to, prompt: '', language: ASR_MODELS[to].kind === 'whisper' ? language : 'en' }, audio, audioS);
      return { ...r, text: digits(to, r.text), model: to, fellBack: { from: model, to, text: why.message, detail: why.detail } };
    }
  } finally {
    clearTimeout(stall);
    idle.busy--;
    idleAfter(model);
  }
}

/** A model that says numbers as words (Parakeet 110M): digits where it is safe (0.4.9 V5, browservoicelib spokenNumbers). */
const digits = (model, text) => (ASR_MODELS[model]?.numbers === 'words' && typeof text === 'string' ? spokenNumbers(text) : text);

// ---------------------------------------------------------------- when ONNX Runtime traps or a run never answers (0.4.9)

/** Start the worker again, on the same device: its ONNX Runtime is corrupted or stuck (its models load again on use). */
async function restartEngine() {
  ready = null;
  await engine({ device: use()?.device ?? 'auto' });
  if (loadedAsr) asrEvent({ released: loadedAsr });
}
let loadedAsr = null;

/**
 * p, or a rejection {stuck: true} when it gives no answer for asrWatchdogMs(audioS) (each download progress message
 * starts the clock again: a slow download isn't stuck).
 */
function watched(p, audioS) {
  const ms = asrWatchdogMs(audioS);
  let t = null;
  let off = () => {};
  const stuck = new Promise((_, reject) => {
    const arm = () => {
      clearTimeout(t);
      t = setTimeout(() => reject(Object.assign(new Error(`speech recognition gave no answer in ${Math.round(ms / 1000)} s`), { stuck: true })), ms);
    };
    arm();
    off = onLoad(arm);
  });
  return Promise.race([p, stuck]).finally(() => (clearTimeout(t), off()));
}

/**
 * One transcription in the worker. ONNX Runtime trapped ("memory access out of bounds"): once more in a fresh worker.
 * Stuck (no answer): a fresh worker, and the caller falls back (another wait as long would leave the take hanging).
 */
async function guarded(args, audio, audioS) {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await watched(callModel('asr', { ...args, audio: audio.slice() }, []), audioS);
      loadedAsr = args.model;
      return r;
    } catch (e) {
      if (!e.stuck && !asrTrap(e)) throw e;
      console.warn(`voice: ${args.model} ${e.stuck ? 'is stuck' : `trapped (${e.message})`}: starting the voice engine again`);
      await restartEngine();
      if (e.stuck || attempt >= 1) throw e;
    }
  }
}

// Models that broke on this page (trapped twice, or stuck): their fallback runs instead until the page reloads; and
// 'auto' doesn't recommend them here again (recommendAsr's failed).
const brokenHere = new Set();
const LS_FAILED = 'kriya-one.asr-failed';
/** {model: {at, error}} of models that broke in this browser. */
export const failedAsr = () => lsGet(LS_FAILED) ?? {};
/** Note that model broke here (e: why); returns the error to show: "<model> failed here (…): <fallback> instead". */
function broke(model, e) {
  brokenHere.add(model);
  const all = failedAsr();
  all[model] = { at: Date.now(), error: String(e?.message ?? e).slice(0, 200) };
  lsSet(LS_FAILED, all);
  const to = ASR_MODELS[model]?.fallback ?? BASE_ASR;
  // In plain words (0.4.9 R10b); the engine's own (a trap's "memory access out of bounds") only as detail.
  const detail = String(e?.message ?? e).slice(0, 200);
  const text = `${ASR_MODELS[model]?.label ?? model} stopped working in this browser: ${ASR_MODELS[to]?.label ?? to} hears your speech instead`;
  asrEvent({ failed: { id: model, to, text, detail } });
  return Object.assign(new Error(text), { stuck: !!e?.stuck, trap: asrTrap(e), cause: e, where: 'browser', half: 'asr', detail });
}

// ---------------------------------------------------------------- a heavy model's GPU session: loaded on the first
// take (web/voicestatus.js warmVoice lazyAsr), let go after ASR_IDLE_MS without one, so other pages stay smooth

const idle = { t: null, busy: 0 };
const asrListeners = new Set();
/** f({released: model} | {slow: {id, text}}) when a heavy model let go of the GPU, or turned out slow here. */
export const onAsr = (f) => (asrListeners.add(f), () => asrListeners.delete(f));
const asrEvent = (e) => asrListeners.forEach((f) => {
  try {
    f(e);
  } catch {}
});
function idleAfter(model) {
  clearTimeout(idle.t);
  if (ASR_MODELS[model]?.heavy) idle.t = setTimeout(() => void releaseAsr(model), ASR_IDLE_MS);
}
/** Let go of a speech-to-text model's sessions in the worker now (not while a take is being heard). */
export async function releaseAsr(model) {
  if (idle.busy) return idleAfter(model);
  if (!w || !ready) return;
  await call('unload', { what: 'asr', model }).catch(() => {});
  asrEvent({ released: model });
}

// ---------------------------------------------------------------- which speech-to-text model runs here (0.4.8)

const LS_SPEED = 'kriya-one.asr-speed';
const LS_GPU = 'kriya-one.gpu-bench';
const lsGet = (k) => {
  try {
    return JSON.parse(localStorage.getItem(k) ?? 'null');
  } catch {
    return null;
  }
};
const lsSet = (k, v) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {}
};
const LS_STALL = 'kriya-one.asr-stall';
const STALL_MIN_MS = 15_000;
/** {model: seconds per second of audio} of real takes here (an average; a take under 2 s doesn't count). */
export const measuredSpeeds = () => lsGet(LS_SPEED) ?? {};
/** {model: when} of models whose last take here stalled (a take since that ran fast clears it). */
export const stalledAsr = () => lsGet(LS_STALL) ?? {};
function noteSpeed(model, ms, audioS) {
  if (!(audioS >= 2) || !(ms > 0)) return;
  const all = measuredSpeeds();
  const was = slowAsr(model, all, stalledAsr());
  const x = ms / 1000 / audioS;
  all[model] = all[model] ? Math.round((all[model] * 0.7 + x * 0.3) * 1000) / 1000 : Math.round(x * 1000) / 1000;
  lsSet(LS_SPEED, all);
  const st = stalledAsr();
  if (st[model] && x <= ASR_SLOW) (delete st[model], lsSet(LS_STALL, st));
  const now = slowAsr(model, all, st);
  if (now && !was) asrEvent({ slow: now });
}
function noteStall(model) {
  const st = stalledAsr();
  const was = slowAsr(model, measuredSpeeds(), st);
  st[model] = Date.now();
  lsSet(LS_STALL, st);
  const now = slowAsr(model, measuredSpeeds(), st);
  if (now && !was) asrEvent({ slow: now });
}
/** The slowness hint for the speech-to-text model that runs here (browservoicelib slowAsr), or null. */
export async function slowHint(id = use()?.asr ?? DEFAULT_ASR) {
  return slowAsr(await asrModel(id), measuredSpeeds(), stalledAsr());
}
/** Whether the model that runs here for a choice is a heavy one (loaded on the first take, released when idle). */
export async function heavyAsr(id = use()?.asr ?? DEFAULT_ASR) {
  return !!ASR_MODELS[await asrModel(id)]?.heavy;
}

/**
 * Which GPU in which browser (0.4.10): the adapter and the browser's major version, so the checks run again when either
 * changes (a new GPU, a driver that moves Chromium to another adapter, a browser update).
 */
export const gpuKey = (a) => `${a.info?.vendor}|${a.info?.architecture}|${a.info?.description}|${a.info?.isFallbackAdapter ? 'fallback' : ''}|${String(globalThis.navigator?.userAgent ?? '').match(/(?:Chrome|Firefox|Version)\/(\d+)/)?.[1] ?? ''}`;

/**
 * The WebGPU self-test: GFLOP/s of a tiled f32 matrix multiply (1024²) on this browser's adapter, about 0.2 s, kept
 * per adapter and browser version in localStorage (force: again). null without WebGPU.
 */
export async function gpuBench({ force = false, n = 1024 } = {}) {
  const a = await gpuAdapter(globalThis.navigator?.gpu).catch(() => null);
  if (!a) return null;
  const key = `${gpuKey(a)}|${n}`;
  const was = lsGet(LS_GPU);
  if (!force && was?.key === key && typeof was.gflops === 'number') return was.gflops;
  const dev = await a.requestDevice();
  try {
    const code = `@group(0) @binding(0) var<storage, read> A: array<f32>;
@group(0) @binding(1) var<storage, read> B: array<f32>;
@group(0) @binding(2) var<storage, read_write> C: array<f32>;
const N = ${n}u;
var<workgroup> ta: array<f32, 256>;
var<workgroup> tb: array<f32, 256>;
@compute @workgroup_size(16, 16) fn main(@builtin(global_invocation_id) g: vec3u, @builtin(local_invocation_id) l: vec3u) {
  var s = 0.0;
  for (var k = 0u; k < N; k += 16u) {
    ta[l.y * 16u + l.x] = A[g.y * N + k + l.x];
    tb[l.y * 16u + l.x] = B[(k + l.y) * N + g.x];
    workgroupBarrier();
    for (var j = 0u; j < 16u; j++) { s += ta[l.y * 16u + j] * tb[j * 16u + l.x]; }
    workgroupBarrier();
  }
  C[g.y * N + g.x] = s;
}`;
    const pipe = dev.createComputePipeline({ layout: 'auto', compute: { module: dev.createShaderModule({ code }), entryPoint: 'main' } });
    const buf = () => dev.createBuffer({ size: n * n * 4, usage: GPUBufferUsage.STORAGE });
    const bind = dev.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [buf(), buf(), buf()].map((buffer, binding) => ({ binding, resource: { buffer } })) });
    const run = async (times) => {
      const enc = dev.createCommandEncoder();
      const pass = enc.beginComputePass();
      pass.setPipeline(pipe);
      pass.setBindGroup(0, bind);
      for (let i = 0; i < times; i++) pass.dispatchWorkgroups(n / 16, n / 16);
      pass.end();
      const t = performance.now();
      dev.queue.submit([enc.finish()]);
      await dev.queue.onSubmittedWorkDone();
      return performance.now() - t;
    };
    let ms = await run(1); // compiles; a slow GPU says so at once
    let times = 1;
    if (ms < 150) {
      ms = await run(1);
      times = Math.max(1, Math.min(64, Math.round(150 / Math.max(ms, 0.5))));
      ms = await run(times);
    }
    const gflops = Math.round((2 * n ** 3 * times) / (ms / 1000) / 1e9);
    lsSet(LS_GPU, { key, gflops, at: Date.now() });
    return gflops;
  } finally {
    dev.destroy();
  }
}

/** The RAM the user told Settings (Settings → Voice → Advanced), or null. */
const savedRamGb = () => Number(lsGet('kriya-one.ram-gb')) || null;

const LS_CHECK = 'kriya-one.gpu-check';
/** The sustained check's last result here ({key, sustained, at}) when it was for this GPU and browser, else null. */
async function savedCheck() {
  const a = await gpuAdapter(globalThis.navigator?.gpu).catch(() => null);
  const was = lsGet(LS_CHECK);
  return a && was?.key === gpuKey(a) ? was : null;
}
let checking = null;

/**
 * This browser's GPU tier (0.4.10, G1; browservoicelib gpuTier: none | weak | mid | strong, with line, reasons and
 * offers): the capability API for heavy opt-in models (Rumble-2-Flash: fitsHere(await gpuTierHere(), {minTier:
 * 'strong'})). By default from what is known (the adapter, the quick self-test, a sustained check run before for this
 * GPU and browser); sustained: true runs the sustained check (~3.5 s of GPU load, page jank measured) when none is
 * saved for this GPU and browser (Settings → Voice and the setup's Voice step do, nothing else); force: true runs both
 * checks again. Re-checks by itself when the GPU or the browser's version changes (gpuKey).
 */
export async function gpuTierHere({ sustained = false, force = false, ms } = {}) {
  const p = await probe();
  const gflops = p.device === 'webgpu' ? await gpuBench({ force }).catch(() => null) : null;
  let s = p.device === 'webgpu' && !force ? (await savedCheck())?.sustained ?? null : null;
  const visible = globalThis.document?.visibilityState !== 'hidden';
  if (p.device === 'webgpu' && !s && (sustained || force) && visible) {
    s = await (checking ??= sustainedCheck(globalThis.navigator?.gpu, ms ? { ms } : {}).catch(() => null).finally(() => (checking = null)));
    const a = await gpuAdapter(globalThis.navigator?.gpu).catch(() => null);
    if (s && a) lsSet(LS_CHECK, { key: gpuKey(a), sustained: s, at: Date.now() });
  }
  return { ...gpuTier({ gpu: p.gpu, gflops, sustained: s, ramGb: savedRamGb(), deviceMemory: p.deviceMemory, measured: measuredSpeeds(), failed: failedAsr() }), gflops, sustained: s };
}

/** "Recommended for this computer" for speech-to-text: {id, why, tier, gflops} (browservoicelib recommendAsr). */
export async function recommendHere({ language = use()?.language ?? 'en' } = {}) {
  const p = await probe();
  const t = await gpuTierHere();
  return { ...recommendAsr({ gpu: p.gpu, gflops: t.gflops, sustained: t.sustained, tier: t, language, ramGb: savedRamGb(), deviceMemory: p.deviceMemory, measured: measuredSpeeds(), mac: p.mac, failed: failedAsr() }), gflops: t.gflops };
}

/** The speech-to-text model that runs here for a choice ('auto': the recommended one; GPU-only ones fall back). */
export async function asrModel(id = use()?.asr ?? DEFAULT_ASR) {
  const eng = await engine();
  // An opt-in model (Rumble-2-Flash) runs only where JSPI is, the GPU check's tier is enough for it (gpuTierHere:
  // cached, never the 3.5 s load here) and it hasn't been too slow here.
  const gate = ASR_MODELS[id]?.optIn ? { capable: jspiHere() && gpuCapable(await gpuTierHere(), id), measured: measuredSpeeds() } : {};
  let m = asrFor(id, eng.device, id === 'auto' || !ASR_MODELS[id] ? (await recommendHere()).id : null, use()?.device === 'wasm', gate);
  for (let i = 0; i < 4 && brokenHere.has(m); i++) m = ASR_MODELS[m]?.fallback ?? BASE_ASR;
  return m;
}

/** The vocabulary's correction pass (server/vocabfix.ts), on the server, like every transcript there. */
export async function fix(text) {
  if (!text) return text;
  try {
    const r = await fetch('/api/voice/fix', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
    return r.ok ? String((await r.json()).text ?? text) : text;
  } catch {
    return text;
  }
}

/** A recording (WAV, WebM…) → its text, corrected by the vocabulary. */
export async function transcribeBlob(blob) {
  const r = await hear(await decode16k(blob));
  return (await fix(r.text)).trim();
}

// ---------------------------------------------------------------- text to speech, a sentence at a time

let split = { text: null, parts: [] };
const made = new Map(); // `${text}\n${i}` → Promise<Blob>, for the sentence after the one playing

/** Part i of a reply as a WAV Blob, and how many parts it has; part i+1 starts being made at once. */
export async function ttsPart(text, i, voiceId) {
  if (split.text !== text) {
    split = { text, parts: speechChunks(text) };
    made.clear();
  }
  const parts = split.parts.length || 1;
  const blob = await sentence(text, i, voiceId);
  if (i + 1 < parts) void sentence(text, i + 1, voiceId).catch(() => {});
  return { blob, parts };
}

function sentence(text, i, voiceId) {
  const key = `${text}\n${i}`;
  if (!made.has(key)) {
    const p = (async () => {
      const model = await ttsModel();
      const voices = TTS_MODELS[model]?.voices ?? {};
      const voice = voiceId && voices[voiceId] ? voiceId : use()?.ttsVoice && voices[use().ttsVoice] ? use().ttsVoice : undefined;
      const line = split.parts[i] ?? text;
      const r = TTS_MODELS[model].kind === 'zonos' ? await zonosSay(line, voice) : await callModel('tts', { text: line, model, voice, language: use()?.language ?? 'en' });
      return new Blob([wavBytes(r.audio, r.rate)], { type: 'audio/wav' });
    })();
    made.set(key, p);
    p.catch(() => made.delete(key));
  }
  return made.get(key);
}

/**
 * One piece of an audio file (web/audiorender.js): its samples and rate, with the speech model in use here (or
 * `model`), the voice and the speed. Supertonic and Kitten take a speed; ZONOS3 speaks at its own.
 */
export async function synth(text, { voice, speed = 1, model } = {}) {
  const id = await ttsModel(model);
  const m = TTS_MODELS[id];
  const v = voice && m?.voices?.[voice] ? voice : use()?.ttsVoice && m?.voices?.[use().ttsVoice] ? use().ttsVoice : undefined;
  const r = m.kind === 'zonos' ? await zonosSay(text, v) : await callModel('tts', { text, model: id, voice: v, speed: speed === 1 ? undefined : speed, language: use()?.language ?? 'en' });
  return { audio: r.audio, rate: r.rate, model: id, voice: v ?? null };
}

// ---------------------------------------------------------------- the VAD

/**
 * Turn-taking on the mic's audio: feed(samples, rate) as it is recorded; onStart() when speech starts, onEnd() after
 * the pause that ends a turn. Silero VAD in its own worker (so a long transcription never delays it). minDb: the
 * "Minimum mic level to start listening" (dBFS, null: off; web/miclevel.js); setMinDb() changes it at once.
 */
export function createVad({ onStart, onEnd, silenceMs, minDb = null } = {}) {
  const vw = new Worker('/ui/voiceworker.js', { type: 'module', name: 'kriya-vad' });
  const gate = new VadGate({ ...(silenceMs ? { silenceMs } : {}), minDb });
  let n = 0;
  let pending = new Float32Array(0);
  let busy = 0;
  let closed = false;
  const levels = new Map(); // a frame's id → its level, for the gate when the VAD's answer comes back
  vw.onmessage = (e) => {
    const d = e.data;
    if (closed || !d?.ok || typeof d.p !== 'number') return;
    busy--;
    const db = levels.get(d.id);
    levels.delete(d.id);
    const what = gate.step(d.p, db);
    if (what === 'start') onStart?.();
    if (what === 'end') onEnd?.();
  };
  vw.postMessage({ id: ++n, op: 'init', device: 'wasm', mirror: mirror ? `${location.origin}/voice-models/` : '', revisions, upstream });
  return {
    feed(samples, rate) {
      if (closed) return;
      const x = resample(samples, rate, 16000);
      const all = new Float32Array(pending.length + x.length);
      all.set(pending);
      all.set(x, pending.length);
      let i = 0;
      // A slow machine skips frames rather than fall behind (the gate counts frames, so it errs toward waiting).
      for (; i + 512 <= all.length; i += 512) {
        if (busy >= 8) continue;
        const frame = all.slice(i, i + 512);
        busy++;
        levels.set(++n, dbfs(frame));
        vw.postMessage({ id: n, op: 'vad', frame });
      }
      pending = all.slice(i);
    },
    reset() {
      gate.reset();
      vw.postMessage({ id: ++n, op: 'vadReset' });
    },
    setMinDb(db) {
      gate.setMinDb(db);
    },
    close() {
      closed = true;
      levels.clear();
      vw.terminate();
    },
    get speaking() {
      return gate.speaking;
    },
  };
}

// ---------------------------------------------------------------- what this computer can run (Settings)

/** The GPU and memory, for the "Recommended for this computer" badges. */
let probing = null;
export function probe() {
  return (probing ??= probeNow());
}
async function probeNow() {
  let gpu = null;
  try {
    const a = await gpuAdapter(navigator.gpu);
    // 0.4.10: everything the GPU tier reads (web/gpucheck.js adapterProfile: fallback adapter, limits, features).
    if (a) gpu = adapterProfile(a);
  } catch {
    gpu = null;
  }
  const deviceMemory = navigator.deviceMemory ?? null;
  const platform = navigator.userAgentData?.platform || navigator.platform || '';
  return { gpu, deviceMemory, platform, mac: appleSilicon({ platform, gpu }), device: pickDevice('auto', gpu), highAccuracy: suggestHighAccuracy({ gpu, deviceMemory, maxBufferSize: gpu?.maxBufferSize }) };
}
