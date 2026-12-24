// The in-browser voice engine's models, in a module Web Worker so the page stays smooth (web/browservoice.js starts
// it). Speech-to-text (Moonshine, Whisper, Parakeet TDT, or Rumble-2-Flash on ONNX Runtime Web's JSPI build), text-to-speech (pluggable: one adapter per kind) and the Silero VAD, on
// WebGPU where there is a real GPU, else WASM. The libraries are Kriya's own copy (web/vendor/voice/, no CDN); the
// weights come from Hugging Face (or the mirror the server names) once, then from the browser's Cache API.
//
// Messages in: {id, op, ...}; out: {id, ok, ...} or {id, error}, and {op:'progress', what, file, loaded, total, net}
// (net: a download, not this browser's cache).
//   init   {device, mirror, revisions, upstream}  → {device, gpu}
//   load   {what:'asr'|'tts'|'vad', model}        → {device, ms, cached}
//   unload {what, model}                          → {}  (its sessions released; the next use loads it again)
//   asr    {audio: Float32Array 16 kHz, model, prompt, language} → {text, ms, audioS, device}
//   tts    {text, model, voice, speed}            → {audio: Float32Array, rate, ms, device}
//   vad    {frame: Float32Array(512)}             → {p}        (vadReset resets its state)

import { AutoModel, AutoProcessor, env, MoonshineForConditionalGeneration, ort, Tensor, WhisperForConditionalGeneration } from './vendor/voice/voicelibs.js';
import { parakeetFeatures, parseVocabTxt, piecesText, slaneyMel, subsampled, tdtGreedy, tokenizerPieces, transpose } from './asrnets.js';
import { ASR_MODELS, cutPieces, gpuAdapter, dtypeKey, guessPhonemes, jspiHere, moonshineMaxTokens, PARADEE_VOICES, pickDevice, pinUrl, promptEcho, serialQueue, speakable, TTS_MODELS, upstreamUrl, VAD_MODEL } from './browservoicelib.js';
import { bpeDecoder, rumbleHear } from './rumbleasr.js';

const vendor = (f) => new URL(`./vendor/voice/${f}`, import.meta.url).href;
env.allowLocalModels = false;
// The weights are cached by modelFetch below (one Cache Storage for every library), not by Transformers.js again.
env.useBrowserCache = false;
env.backends.onnx.wasm.wasmPaths = { mjs: vendor('ort-wasm-simd-threaded.asyncify.mjs'), wasm: vendor('ort-wasm-simd-threaded.asyncify.wasm') };
// Threads need a cross-origin-isolated page (SharedArrayBuffer); the panel isn't, so one thread unless it is.
env.backends.onnx.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;

let gpu = null; // {vendor, architecture, f16, maxBufferSize} or null
// Everything that enters ONNX Runtime here (a session made or released, a run) goes one at a time (browservoicelib
// serialQueue: two at once corrupt its WASM heap on WebGPU). Downloads stay outside it.
const serial = serialQueue();
let choice = 'auto';
const loaded = new Map(); // key → Promise<{device, run…}>

// Where the weights come from: this server's mirror first (it keeps a copy in its data volume), else Hugging Face,
// always at the revision the server pins. Every fetch of a Hugging Face file goes through here: Transformers.js's
// (env.fetch) and kokoro-js's voices (the global fetch).
const HF = 'https://huggingface.co/';
let mirror = ''; // e.g. http://localhost:8810/voice-models/
let revisions = {}; // repo → commit
let upstream = {}; // Kriya's name of a repo → the Hugging Face repo that has it (the server's UPSTREAM_REPOS)
const nativeFetch = self.fetch.bind(self);
const CACHE = 'kriya-voice-models';
async function modelFetch(input, init, { mirrorOnly = false } = {}) {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
  if (!url?.startsWith(HF) || (init?.method && init.method !== 'GET')) return nativeFetch(input, init);
  const pinned = pinUrl(url, revisions);
  // Cached once per pinned URL, whoever asks (Transformers.js, ONNX Runtime, kokoro-js, the TTS helpers).
  let cache = null;
  try {
    cache = await caches.open(CACHE);
    const hit = await cache.match(pinned);
    if (hit) return hit;
  } catch {
    cache = null; // no Cache API (a private window): every load downloads
  }
  let r = null;
  if (mirror) {
    try {
      r = await nativeFetch(mirror + pinned.slice(HF.length), { credentials: 'same-origin' });
      if (!r.ok) r = null;
    } catch {
      r = null; // the mirror is down: Hugging Face it is
    }
  }
  // A model that isn't on Hugging Face (yet): only this server has it (its local model folder).
  if (!r && mirrorOnly) return new Response(null, { status: 404, statusText: 'not on this server' });
  r ??= await nativeFetch(upstreamUrl(pinned, upstream));
  if (!r.ok || !r.body) return r;
  const file = pinned.split('/resolve/')[1]?.split('/').slice(1).join('/') ?? pinned;
  const total = Number(r.headers.get('content-length')) || 0;
  const reader = r.body.getReader();
  const parts = [];
  let loaded = 0;
  let last = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    loaded += value.length;
    if (loaded - last > 2e6) (self.postMessage({ op: 'progress', what: currentWhat, file, loaded, total: total || loaded, net: true }), (last = loaded));
  }
  self.postMessage({ op: 'progress', what: currentWhat, file, loaded, total: total || loaded, done: true, net: true });
  const blob = new Blob(parts, { type: r.headers.get('content-type') ?? 'application/octet-stream' });
  const headers = { 'content-type': blob.type, 'content-length': String(blob.size) };
  if (cache) await cache.put(pinned, new Response(blob, { headers })).catch(() => {});
  return new Response(blob, { status: 200, headers });
}
let currentWhat = 'asr';
self.fetch = modelFetch;
env.fetch = modelFetch;

async function init({ device = 'auto', mirror: m = '', revisions: revs = {}, upstream: ups = {}, wasmModels = [] } = {}) {
  choice = device;
  wasmOnly = new Set(wasmModels);
  mirror = m ? m.replace(/\/?$/, '/') : '';
  revisions = revs;
  upstream = ups;
  try {
    const a = await gpuAdapter(self.navigator.gpu);
    if (a) gpu = { vendor: a.info?.vendor ?? '', architecture: a.info?.architecture ?? '', description: a.info?.description ?? '', f16: a.features.has('shader-f16'), maxBufferSize: a.limits.maxBufferSize };
  } catch {
    gpu = null;
  }
  return { device: pickDevice(choice, gpu), gpu };
}

const progress = (what) => (p) => {
  if (p.status === 'progress') self.postMessage({ op: 'progress', what, file: p.file, loaded: p.loaded, total: p.total });
  else if (p.status === 'done') self.postMessage({ op: 'progress', what, file: p.file, done: true });
};

// Models to run on WASM though WebGPU is here: the page restarts this worker with them when the GPU gave out under
// one (an iGPU's memory or watchdog; after a lost device every later run in this worker fails too).
let wasmOnly = new Set();
const withModel = async (what, model, fn) => fn(await load(what, model));

/** Load once; a WebGPU load that fails (no f16, out of memory, an op it lacks) is tried again on WASM. */
function load(what, model) {
  const key = `${what}:${model}`;
  if (!loaded.has(key)) {
    const p = (async () => {
      const device = what === 'vad' || wasmOnly.has(model) ? 'wasm' : pickDevice(choice, gpu);
      try {
        return await make(what, model, device);
      } catch (e) {
        // (Rumble-2-Flash needs WebGPU strictly: its own error, not WASM's "needs WebGPU", is what went wrong.)
        if (device !== 'webgpu' || (what === 'asr' && ASR_MODELS[model]?.needsGpu === 'strict')) throw e;
        console.warn(`voice: ${key} on WebGPU failed (${e?.message ?? e}); trying WASM`);
        return await make(what, model, 'wasm');
      }
    })();
    loaded.set(key, p);
    p.catch(() => loaded.delete(key));
  }
  return loaded.get(key);
}

async function make(what, model, device) {
  const t0 = performance.now();
  currentWhat = what;
  const engine = what === 'asr' ? await makeAsr(model, device) : what === 'tts' ? await makeTts(model, device) : await makeVad();
  return { ...engine, device: engine.device ?? (what === 'vad' ? 'wasm' : device), ms: Math.round(performance.now() - t0) };
}

// ---------------------------------------------------------------- speech to text

async function makeAsr(id, device) {
  const m = ASR_MODELS[id];
  if (!m) throw new Error(`unknown speech-to-text model ${id}`);
  if (m.kind === 'tdt') return makeTdt(m, device);
  if (m.kind === 'rumble') return makeRumble(m, device);
  const dt = m.dtype[dtypeKey(m, device, gpu?.f16 !== false)];
  // Transformers.js 4 names the encoder's session "model" (its file is encoder_model*.onnx).
  const dtype = { ...dt, model: dt.encoder_model };
  const opts = { device, dtype, progress_callback: progress('asr') };
  const processor = await AutoProcessor.from_pretrained(m.repo, { progress_callback: progress('asr') });
  if (m.kind === 'moonshine') {
    const net = await MoonshineForConditionalGeneration.from_pretrained(m.repo, opts);
    return {
      maxS: m.maxS,
      release: () => serial(() => net.dispose?.()),
      async hear(audio) {
        const inputs = await processor(audio);
        const out = await net.generate({ ...inputs, max_new_tokens: moonshineMaxTokens(audio.length) });
        return processor.batch_decode(out, { skip_special_tokens: true })[0] ?? '';
      },
    };
  }
  const net = await WhisperForConditionalGeneration.from_pretrained(m.repo, opts);
  const tok = processor.tokenizer;
  const vocab = tok.get_vocab();
  const idOf = (t) => (vocab instanceof Map ? vocab.get(t) : vocab[t]);
  return {
    maxS: m.maxS,
    release: () => serial(() => net.dispose?.()),
    async hear(audio, { prompt = '', language = 'en' } = {}) {
      const { input_features } = await processor(audio);
      // The decoder prompt (Whisper's "previous text"): <|startofprev|> prompt <|startoftranscript|><|lang|><|transcribe|><|notimestamps|>.
      const head = [idOf('<|startoftranscript|>'), idOf(`<|${language || 'en'}|>`), idOf('<|transcribe|>'), idOf('<|notimestamps|>')].filter((x) => x !== undefined);
      const pre = prompt ? [idOf('<|startofprev|>'), ...tok.encode(` ${prompt.trim()}`, { add_special_tokens: false }).slice(-180)] : [];
      const init = [...pre, ...head];
      const out = await net.generate({ inputs: input_features, decoder_input_ids: init, max_new_tokens: 440 - init.length > 220 ? 220 : 440 - init.length });
      const ids = Array.from(out.tolist?.()[0] ?? out[0] ?? [], Number).slice(init.length);
      const text = tok.decode(ids, { skip_special_tokens: true }).trim();
      return promptEcho(text, prompt) ? '' : text;
    },
  };
}

// ---- Parakeet TDT (Parakeet Ultra, Fluid Speech Mini): ONNX Runtime Web directly

/** An ONNX session from the model's repo: the graph and its external weights (one .data file), cached and mirrored. */
async function session(m, file, eps, data = null) {
  const opts = { executionProviders: eps, graphOptimizationLevel: 'all' };
  const [graph, weights] = await Promise.all([onnxBytes(hfFile(m, file)), data ? onnxBytes(hfFile(m, data.file)) : null]);
  if (weights) opts.externalData = [{ path: data.path, data: weights }];
  return serial(() => ort.InferenceSession.create(graph, opts));
}
const eps = (device) => (device === 'webgpu' ? ['webgpu'] : ['wasm']);

async function makeTdt(m, device) {
  if (device !== 'webgpu' && m.needsGpu === 'strict') throw new Error(`${m.label} needs WebGPU`);
  const t = m.tdt;
  // Parakeet 110M (0.4.9 V5): 80 mels, 512 wide, one prediction layer, the encoder in one file; the 0.6B ones the defaults.
  const filters = slaneyMel(16000, 512, t.mels ?? 128);
  const pieces = t.vocabTxt ? parseVocabTxt(await (await modelFetch(hfFile(m, t.vocabTxt))).text()) : tokenizerPieces(await (await modelFetch(hfFile(m, t.tokenizer))).json());
  const enc = await session(m, t.encoder, eps(device), t.encoderData ? { file: t.encoderData, path: t.encoderData.split('/').pop() } : null);
  // The per-token networks are small and called ~20 times a second of audio: on the CPU (WASM), as the reference does.
  const small = {};
  for (const [k, f] of Object.entries(t.small)) small[k] = await session(m, f, ['wasm']);
  const front = t.frontend ? await session(m, t.frontend, eps(device)) : null;
  const H = t.hidden ?? 1024;
  const P = 640;
  const L = t.predLayers ?? 2;
  return {
    maxS: m.maxS,
    release: () => serial(() => Promise.all([enc, front, ...Object.values(small)].map((x) => Promise.resolve(x?.release?.()).catch(() => {})))),
    async hear(audio) {
      if (audio.length < 320) return '';
      const f = parakeetFeatures(audio, { filters, mode: t.layout === 'nemo' ? 'nemo' : 'hf' });
      let frames;
      let frame; // t → Float32Array(H)
      if (t.layout === 'nemo') {
        // [1, mels, T] → outputs [1, H, T'] (channel-major)
        const r = await enc.run({ audio_signal: new ort.Tensor('float32', transpose(f.feats, f.frames, f.mels), [1, f.mels, f.frames]), length: new ort.Tensor('int64', BigInt64Array.from([BigInt(f.valid)]), [1]) });
        const out = r.outputs;
        const T = out.dims[2];
        frames = r.encoded_lengths ? Math.min(T, Number(r.encoded_lengths.data[0])) : T;
        const d = await out.getData();
        frame = (i) => {
          const v = new Float32Array(H);
          for (let c = 0; c < H; c++) v[c] = d[c * T + i];
          return v;
        };
      } else {
        // The conv front end in time chunks (each with one output frame of context on both sides), then the encoder.
        const total = subsampled(f.frames);
        // In chunks, as the reference does (far smaller activations; on a GPU the same speed as whole: measured).
        const step = t.chunk ?? 50;
        const parts = [];
        const mask = new BigInt64Array(f.frames).map((_, i) => (i < f.valid ? 1n : 0n));
        for (let a = 0; a < total; a += step) {
          const b = Math.min(a + step, total);
          const s = a ? 8 * (a - 1) : 0;
          const e = Math.min(f.frames, 8 * (b + 1));
          const y = (await front.run({ input_features: new ort.Tensor('float32', f.feats.slice(s * f.mels, e * f.mels), [1, e - s, f.mels]), attention_mask: new ort.Tensor('int64', mask.slice(s, e), [1, e - s]) })).hidden_states;
          const yd = await y.getData();
          const skip = a ? 1 : 0;
          parts.push(yd.slice(skip * H, (skip + b - a) * H));
          y.dispose?.();
        }
        const hidden = new Float32Array(total * H);
        let o = 0;
        for (const p of parts) (hidden.set(p, o), (o += p.length));
        const valid = subsampled(f.valid);
        const r = await enc.run({ hidden_states: new ort.Tensor('float32', hidden, [1, total, H]), length: new ort.Tensor('int64', BigInt64Array.from([BigInt(valid)]), [1]) });
        const d = await r.encoder_out.getData();
        frames = Math.min(valid, r.encoder_out.dims[1]);
        frame = (i) => d.subarray(i * H, (i + 1) * H);
      }
      const zeros = () => new ort.Tensor('float32', new Float32Array(L * P), [L, 1, P]);
      let ids;
      if (t.layout === 'nemo') {
        // decoder_joint: the prediction net and the joint in one; its state moves on only with a token.
        let last = t.blank;
        let s1 = zeros();
        let s2 = zeros();
        let next = null;
        ids = await tdtGreedy({
          frames,
          vocab: t.vocab,
          blank: t.blank,
          step: async (i) => {
            const r = await small.decoderJoint.run({ encoder_outputs: new ort.Tensor('float32', frame(i), [1, H, 1]), targets: new ort.Tensor('int32', Int32Array.from([last]), [1, 1]), target_length: new ort.Tensor('int32', Int32Array.from([1]), [1]), input_states_1: s1, input_states_2: s2 });
            next = r;
            return r.outputs.data;
          },
          emit: async (tok) => ((last = tok), (s1 = next.output_states_1), (s2 = next.output_states_2)),
        });
      } else {
        let h = zeros();
        let c = zeros();
        const dec = async (tok) => {
          const r = await small.decoder.run({ token: new ort.Tensor('int64', BigInt64Array.from([BigInt(tok)]), [1, 1]), h_in: h, c_in: c });
          h = r.h_out;
          c = r.c_out;
          return r.decoder_out;
        };
        let dOut = await dec(t.blank);
        ids = await tdtGreedy({
          frames,
          vocab: t.vocab,
          blank: t.blank,
          eos: t.eos ?? -1,
          step: async (i) => (await small.joint.run({ encoder_frame: new ort.Tensor('float32', frame(i).slice(), [1, H]), decoder_out: dOut })).logits.data,
          emit: async (tok) => void (dOut = await dec(tok)),
        });
      }
      return piecesText(ids, (i) => pieces[i]);
    },
  };
}

// ---- Rumble-2-Flash (0.4.10 V6): web/rumbleasr.js on ONNX Runtime Web's JSPI build (its native WebGPU EP runs the
// 8-bit decoder, which the asyncify build Transformers.js runs rejects). Imported only here, when this model loads: every
// other model stays on the asyncify build (voicelibs.js) or ort-wasm/.

let jspiOrt = null;
async function makeRumble(m, device) {
  if (device !== 'webgpu') throw new Error(`${m.label} needs WebGPU`);
  if (!jspiHere()) throw new Error(`${m.label} needs WebAssembly JSPI (Chrome or Edge 137 or newer)`);
  jspiOrt ??= import('./vendor/voice/ort-jspi/ort.jspi.min.mjs').then((o) => {
    o.env.wasm.wasmPaths = vendor('ort-jspi/');
    o.env.wasm.numThreads = 1; // the GPU does the work; no SharedArrayBuffer needed
    o.env.logLevel = 'error'; // not its "some nodes were not assigned to the preferred execution providers" warnings
    return o;
  });
  jspiOrt.catch(() => (jspiOrt = null));
  const jort = await jspiOrt;
  // Not on Hugging Face (m.hosted === false): only from this server's local model folder (server/voicemodels.ts).
  const get = async (f) => {
    const r = await modelFetch(hfFile(m, f), undefined, { mirrorOnly: m.hosted === false });
    if (!r.ok) throw new Error(`${m.label}: ${f} is not available (HTTP ${r.status}${m.hosted === false ? '; its files are not on this server' : ''})`);
    return r;
  };
  const bytes = async (f) => new Uint8Array(await (await get(f)).arrayBuffer());
  const [pc, mf, tok, es, e8, encB, decB] = await Promise.all([
    get('prompt_config.json').then((r) => r.json()),
    get('mel_filters.json').then((r) => r.json()),
    get('tokenizer.json').then((r) => r.json()),
    bytes('embed_scales.f32.bin'),
    bytes('embed_tokens.int8.bin'),
    bytes('encoder.onnx'),
    bytes('decoder.onnx'),
  ]);
  const so = { executionProviders: ['webgpu'], graphOptimizationLevel: 'all', logSeverityLevel: 3 };
  const present = [];
  for (let i = 0; i < (pc.layers ?? 14); i++) present.push(`present_key_${i}`, `present_value_${i}`);
  const enc = await serial(() => jort.InferenceSession.create(encB, so));
  // The K/V cache stays on the GPU between steps (each step's present_* is the next one's past_*).
  const dec = await serial(() => jort.InferenceSession.create(decB, { ...so, preferredOutputLocation: Object.fromEntries(present.map((n) => [n, 'gpu-buffer'])) }));
  const M = { ort: jort, enc, dec, pc, melFilters: new Float32Array(mf.data), E8: new Int8Array(e8.buffer, e8.byteOffset, e8.byteLength), ES: new Float32Array(es.buffer, es.byteOffset, es.byteLength / 4), decode: bpeDecoder(tok) };
  return {
    maxS: m.maxS,
    device: 'webgpu',
    release: () => serial(() => Promise.all([enc, dec].map((x) => Promise.resolve(x.release?.()).catch(() => {})))),
    // hearAll runs this inside the queue (serial): its ONNX Runtime calls are the only ones until it returns.
    hear: async (audio) => (await rumbleHear(M, audio)).text,
  };
}

const asr = (args) => withModel('asr', args.model, (e) => hearAll(e, args));
async function hearAll(e, { audio, prompt, language }) {
  const t0 = performance.now();
  const cuts = cutPieces(audio, 16000, e.maxS);
  const texts = [];
  for (let i = 1; i < cuts.length; i++) {
    const piece = audio.subarray(cuts[i - 1], cuts[i]);
    if (piece.length < 1600) continue; // under 0.1 s
    texts.push((await serial(() => e.hear(piece, { prompt, language }))).trim());
  }
  return { text: texts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim(), ms: Math.round(performance.now() - t0), audioS: audio.length / 16000, device: e.device, pieces: cuts.length - 1 };
}

// ---------------------------------------------------------------- text to speech (one adapter per kind)

const hfFile = (m, f) => `${HF}${m.repo}/resolve/main/${f}`;
const ortOptions = (device) => ({ executionProviders: device === 'webgpu' ? ['webgpu', 'wasm'] : ['wasm'], graphOptimizationLevel: 'all' });
/** An ONNX file through modelFetch (cached, mirrored), as bytes for ONNX Runtime. */
const onnxBytes = async (url) => new Uint8Array(await (await modelFetch(url)).arrayBuffer());

const TTS_ADAPTERS = {
  // Paradee (NAT-TINYTTS1): Heart v3 is bundled offline (web/vendor/paradee/v3/); the nine optional voices are
  // downloaded on demand by Kriya One itself and served from /voice-models/paradee/<voice> (never external at run time).
  async paradee() {
    const [{ loadParadee, SAMPLE_RATE }, { createEngine: createPvEngine, relaxedSimdSupported }, { tokenize }] = await Promise.all([
      import('./vendor/paradee/v3/paradee.mjs'),
      import('./vendor/paradee/pv/engine/pdn.mjs'),
      import('./vendor/paradee/v3/frontend/tokenizer.mjs'),
    ]);
    const heart = await loadParadee({ model: 'v3' });
    const pvEngines = new Map();
    const pvWasmUrl = new URL(`./vendor/paradee/pv/engine/${relaxedSimdSupported() ? 'pdn_r' : 'pdn'}.wasm`, import.meta.url).href;
    const loadPvVoice = async (voiceId) => {
      if (!pvEngines.has(voiceId)) {
        const p = (async () => {
          const url = new URL(`/voice-models/paradee/${encodeURIComponent(voiceId)}`, self.location.href).href;
          const r = await nativeFetch(url, { credentials: 'same-origin' });
          if (!r.ok) throw new Error(`${PARADEE_VOICES[voiceId]?.label ?? voiceId} is not downloaded yet`);
          const bytes = new Uint8Array(await r.arrayBuffer());
          return createPvEngine(bytes, { warmup: true, wasm: pvWasmUrl });
        })();
        pvEngines.set(voiceId, p);
        p.catch(() => pvEngines.delete(voiceId));
      }
      return pvEngines.get(voiceId);
    };
    const applyGain = (audio, gainDb) => {
      if (!gainDb) return audio;
      const g = 10 ** (gainDb / 20);
      const out = new Float32Array(audio.length);
      for (let i = 0; i < audio.length; i++) out[i] = Math.max(-1, Math.min(1, audio[i] * g));
      return out;
    };
    return {
      rate: SAMPLE_RATE,
      device: 'wasm',
      async say(text, { voice = 'heart', speed = 1 }) {
        const id = voice && PARADEE_VOICES[voice] ? voice : 'heart';
        const clean = speakable(text);
        if (!clean) return { audio: new Float32Array(0), rate: SAMPLE_RATE };
        if (id === 'heart') {
          const audio = await heart.synth(clean, { speed });
          return { audio, rate: SAMPLE_RATE };
        }
        const eng = await loadPvVoice(id);
        const plan = await heart.plan(clean);
        const parts = [];
        let total = 0;
        for (const step of plan) {
          const ids = step.ids ?? tokenize(step.phonemes);
          const y = eng.synth(ids, speed);
          parts.push(y);
          total += y.length;
        }
        const raw = new Float32Array(total);
        let o = 0;
        for (const p of parts) (raw.set(p, o), (o += p.length));
        return { audio: applyGain(raw, PARADEE_VOICES[id].gainDb), rate: SAMPLE_RATE };
      },
      warm: () => Promise.resolve(),
    };
  },

  // Kokoro-82M (kokoro-js; its own module, loaded only when chosen). Its pronunciation, eSpeak NG (GPL-3.0), is not in
  // kokorolibs.js: it loads from /voice-runtime/ when Kokoro first speaks (server/voiceruntime.ts).
  async kokoro(m, device) {
    const { KokoroTTS } = await import('./vendor/voice/kokorolibs.js');
    const tts = await KokoroTTS.from_pretrained(m.repo, { dtype: m.dtype[device] ?? m.dtype.wasm, device, progress_callback: progress('tts') });
    const first = Object.keys(m.voices)[0];
    return {
      rate: m.rate,
      async say(text, { voice, speed = 1 }) {
        const a = await tts.generate(text, { voice: voice && m.voices[voice] ? voice : first, speed });
        return { audio: a.audio, rate: a.sampling_rate };
      },
      warm: () => tts.generate('Hi.', { voice: first }),
    };
  },

  // Supertonic 3 (Supertone's own web helper, MIT): four ONNX models, plain characters in, 44.1 kHz out.
  async supertonic(m, device) {
    const H = await import('./vendor/voice/supertonic-helper.js');
    const base = hfFile(m, 'onnx');
    const json = async (f) => (await modelFetch(hfFile(m, f))).json();
    const cfgs = await json('onnx/tts.json');
    const sessions = [];
    for (const f of ['duration_predictor', 'text_encoder', 'vector_estimator', 'vocoder']) {
      const bytes = await onnxBytes(`${base}/${f}.onnx`);
      sessions.push(await serial(() => ort.InferenceSession.create(bytes, ortOptions(device))));
    }
    const indexer = await json('onnx/unicode_indexer.json');
    const tts = new H.TextToSpeech(cfgs, new H.UnicodeProcessor(indexer), ...sessions);
    const styles = new Map();
    const style = async (v) => {
      const id = v && m.voices[v] ? v : Object.keys(m.voices)[0];
      if (!styles.has(id)) styles.set(id, await H.loadVoiceStyle([hfFile(m, `voice_styles/${id}.json`)]));
      return styles.get(id);
    };
    return {
      rate: m.rate,
      async say(text, { voice, speed = 1.05, language = 'en' }) {
        const { wav } = await tts.call(speakable(text), H.isValidLang(language) ? language : 'en', await style(voice), 8, speed);
        return { audio: Float32Array.from(wav), rate: tts.sampleRate };
      },
      warm: async () => tts.call('Hi.', 'en', await style(), 8, 1.05), // compiles the shaders
    };
  },

  // Kitten TTS 2 nano (KittenML, Apache-2.0): dictionary G2P (misaki + CMUdict, web/vendor/voice/kitten-g2p-en.tsv),
  // names it doesn't know by letter rules (guessPhonemes), one small ONNX model, 24 kHz.
  async kitten(m, device) {
    const K = await import('./vendor/voice/kitten.js');
    const [cfgVocab, npz, model, dict] = await Promise.all([
      modelFetch(hfFile(m, 'vocab.json')).then((r) => r.json()),
      modelFetch(hfFile(m, 'voices_en.npz')).then((r) => r.arrayBuffer()),
      onnxBytes(hfFile(m, 'kitten_tts_2_nano_en.onnx')),
      fetch(new URL('./vendor/voice/kitten-g2p-en.tsv', import.meta.url)).then((r) => r.text()),
    ]);
    const words = {};
    for (const line of dict.split('\n')) {
      const t = line.indexOf('\t');
      if (t > 0) words[line.slice(0, t)] = line.slice(t + 1);
    }
    const g2p = new K.EnglishG2P(words, {}, {});
    // Words it doesn't have: a guess from the letters (letters themselves from the dictionary: "tee", "ess"…).
    const word = g2p.word.bind(g2p);
    g2p.word = (w) => word(w) ?? (w.length > 1 ? guessPhonemes(w, (c) => word(c) ?? c) : null);
    const packs = await K.parseNpz(npz);
    // Kitten's graphs build neither on WebGPU nor on the asyncify build Transformers.js runs (a Cast it lacks): the plain
    // WASM build of ONNX Runtime 1.31.1 (web/vendor/voice/ort-wasm/) runs it.
    const kort = await import('./vendor/voice/ort-wasm/ort.wasm.min.mjs');
    kort.env.wasm.wasmPaths = vendor('ort-wasm/');
    kort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
    const session = await kort.InferenceSession.create(model, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    const first = Object.keys(m.voices).find((v) => packs[v]) ?? Object.keys(packs)[0];
    return {
      rate: K.SAMPLE_RATE,
      device: 'wasm',
      async say(text, { voice, speed = 1 }) {
        const { phonemes } = g2p.phonemize(speakable(text));
        const pack = packs[voice] ?? packs[first];
        // At most ~350 phonemes a run, cut at a sentence or comma.
        const runs = phonemes.match(/.{1,340}(?:[.!?,;:]\s|$)|.{1,340}/g) ?? [phonemes];
        const out = [];
        for (const r of runs) if (r.trim()) out.push(await K.synth(kort, session, K.tokenize(r.trim(), cfgVocab), pack, speed));
        const n = out.reduce((a, x) => a + x.length, 0);
        const audio = new Float32Array(n);
        let o = 0;
        for (const x of out) (audio.set(x, o), (o += x.length));
        return { audio, rate: K.SAMPLE_RATE };
      },
      warm: () => Promise.resolve(),
    };
  },
};

async function makeTts(id, device) {
  const m = TTS_MODELS[id];
  if (!m || !TTS_ADAPTERS[m.kind]) throw new Error(`unknown text-to-speech model ${id}`);
  const e = await TTS_ADAPTERS[m.kind](m, device);
  await serial(() => e.warm?.());
  return { ...e, ...(e.device ? { device: e.device } : {}) };
}

const tts = ({ text, model, voice, speed, language }) =>
  withModel('tts', model, async (e) => {
    const t0 = performance.now();
    const { audio, rate } = await serial(() => e.say(text, { voice, speed, language }));
    return { audio, rate, ms: Math.round(performance.now() - t0), device: e.device };
  });

// ---------------------------------------------------------------- the VAD (Silero, 512 samples at 16 kHz a frame)

let vadState = null;
async function makeVad() {
  // In the queue: a 2 MB download, and its session mustn't be made while a heavy model runs.
  const net = await serial(() => AutoModel.from_pretrained(VAD_MODEL.repo, { config: { model_type: 'custom' }, dtype: 'fp32', device: 'wasm', progress_callback: progress('vad') }));
  const sr = new Tensor('int64', [16000n], []);
  return {
    async p(frame) {
      vadState ??= new Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
      const { output, stateN } = await net({ input: new Tensor('float32', frame, [1, frame.length]), sr, state: vadState });
      vadState = stateN;
      return output.data[0];
    },
  };
}

// ---------------------------------------------------------------- messages

const OPS = {
  init,
  load: async ({ what, model }) => {
    const e = await load(what, model);
    return { device: e.device, ms: e.ms };
  },
  unload: async ({ what, model }) => {
    const key = `${what}:${model}`;
    const p = loaded.get(key);
    loaded.delete(key);
    const e = await p?.catch(() => null);
    await e?.release?.();
    return {};
  },
  asr,
  tts,
  vad: async ({ frame }) => {
    const v = await load('vad', 'silero');
    return { p: await serial(() => v.p(frame)) };
  },
  vadReset: async () => ((vadState = null), {}),
};

self.onmessage = async (ev) => {
  const { id, op, ...args } = ev.data ?? {};
  try {
    const r = await OPS[op](args);
    const transfer = r?.audio instanceof Float32Array ? [r.audio.buffer] : [];
    self.postMessage({ id, ok: true, ...r }, transfer);
  } catch (e) {
    self.postMessage({ id, error: String(e?.message ?? e) });
  }
};
