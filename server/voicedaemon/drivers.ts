import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
// @ts-ignore plain JS shared voice catalog & DSP modules
import { parakeetFeatures, parseVocabTxt, piecesText, slaneyMel, subsampled, tdtGreedy, tokenizerPieces, transpose } from '../../web/asrnets.js';
// @ts-ignore plain JS shared voice catalog & helpers
import { ASR_MODELS, cutPieces, guessPhonemes, modelFiles, moonshineMaxTokens, promptEcho, speakable, spokenNumbers, TTS_MODELS, VAD_MODEL } from '../../web/browservoicelib.js';
// @ts-ignore plain JS shared Rumble-2-Flash pipeline
import { bpeDecoder, rumbleHear } from '../../web/rumbleasr.js';
// @ts-ignore plain JS shared Kitten TTS helper
import * as kittenLib from '../../web/vendor/voice/kitten.js';
import { onnxNodeModulesDir, voiceEngineRoot } from '../voiceengineinstall.ts';
import * as voiceModels from '../voicemodels.ts';
import * as voiceRuntime from '../voiceruntime.ts';
import { patchOrtSessionMetadata } from './ortcompat.ts';
import { ortSessionOptions, selectExecutionProviders, type LoadedModelHandle, type VoiceRuntimeManager } from './runtime.ts';

// Native ONNX Runtime drivers for all 12 Kriya ONNX voice models (8 ASR, 3 ONNX TTS, 1 Silero VAD).
// Reads weights directly off $UPA_HOME/.one/voice-models/ via voicemodels.resolveLocalOrEnsure() with zero duplicate
// caches, and loads onnxruntime-node + @huggingface/transformers + kokoro-js from ~/Kriya/engine/voice/v1.31.1/ (v1.19.2 on Intel Macs).

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export interface AsrDriver extends LoadedModelHandle {
  kind: 'asr';
  maxS: number;
  transcribe: (audio16k: Float32Array, opts?: { prompt?: string; language?: string }) => Promise<string>;
}

export interface TtsDriver extends LoadedModelHandle {
  kind: 'tts';
  rate: number;
  voices: Record<string, string>;
  synthesize: (text: string, opts?: { voice?: string; speed?: number; language?: string }) => Promise<{ audio: Float32Array; rate: number }>;
}

export interface VadDriver extends LoadedModelHandle {
  kind: 'vad';
  probability: (frame512: Float32Array) => Promise<number>;
  reset: () => void;
}

// ---------------------------------------------------------------- dynamic engine loaders (from ~/Kriya/engine/voice/v1.31.1)

let cachedOrt: any = null;
let cachedTf: any = null;
let cachedKokoro: any = null;

function engineNmDir(): string {
  return onnxNodeModulesDir(voiceEngineRoot(process.env));
}

export async function loadOrt(): Promise<any> {
  if (cachedOrt) return cachedOrt;
  const nm = engineNmDir();
  const pkgJson = path.join(nm, 'onnxruntime-node', 'package.json');
  if (!fs.existsSync(pkgJson)) {
    throw new Error(`ONNX Runtime voice engine is not installed at ${nm}`);
  }
  const req = createRequire(pkgJson);
  cachedOrt = req('onnxruntime-node');
  // Intel Macs' onnxruntime-node 1.19.2: sessions get inputMetadata / outputMetadata (transformers 4 reads them).
  patchOrtSessionMetadata(cachedOrt);
  return cachedOrt;
}

/** Custom fetch for @huggingface/transformers so all model downloads go through Kriya's SHA-256 pinned mirror. */
function makeMirrorFetch(): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const m = rawUrl.match(/^https:\/\/huggingface\.co\/([\w.-]+\/[\w.-]+)\/resolve\/([\w.-]+)\/(.+)$/);
    if (!m || (init?.method && init.method !== 'GET' && init.method !== 'HEAD')) {
      return fetch(input, init);
    }
    const [, repo, , rawFile] = m as unknown as [string, string, string, string];
    const file = decodeURIComponent(rawFile);
    if (!voiceModels.REVISIONS[repo]) {
      return fetch(input, init);
    }
    try {
      const localPath = await voiceModels.resolveLocalOrEnsure(repo, file);
      const data = fs.readFileSync(localPath);
      const ct = file.endsWith('.json')
        ? 'application/json'
        : file.endsWith('.txt')
          ? 'text/plain; charset=utf-8'
          : 'application/octet-stream';
      return new Response(init?.method === 'HEAD' ? null : new Uint8Array(data), {
        status: 200,
        headers: { 'content-type': ct, 'content-length': String(data.length) },
      });
    } catch (e) {
      if (e instanceof voiceModels.MirrorError && e.status === 404) {
        return new Response('not found', { status: 404 });
      }
      throw e;
    }
  }) as typeof fetch;
}

async function loadTransformers(): Promise<any> {
  if (cachedTf) return cachedTf;
  // The same onnxruntime-node module transformers requires: loaded (and, on 1.19.2, patched) first.
  await loadOrt();
  const nm = engineNmDir();
  const entry = path.join(nm, '@huggingface', 'transformers', 'dist', 'transformers.node.mjs');
  if (!fs.existsSync(entry)) {
    throw new Error(`@huggingface/transformers is not installed at ${nm}`);
  }
  const tf = await import(pathToFileURL(entry).href);
  tf.env.allowLocalModels = true;
  tf.env.allowRemoteModels = false;
  tf.env.useBrowserCache = false;
  if ('useFSCache' in tf.env) tf.env.useFSCache = false;
  tf.env.fetch = makeMirrorFetch();
  cachedTf = tf;
  return cachedTf;
}

/** Resolve GPL-isolated phonemizer.js from $UPA_HOME/.one/voice-runtime/ ONLY when Kokoro is selected. */
async function ensureKokoroPhonemizer(): Promise<string> {
  const dir = await voiceRuntime.ensure();
  return path.join(dir, 'phonemizer.js');
}

// ---------------------------------------------------------------- mock mode (for deterministic unit/HTTP tests)

function isMockMode(): boolean {
  return process.env.KRIYA_VOICE_MOCK === '1';
}

function makeMockAsr(id: string, runtime: VoiceRuntimeManager): AsrDriver {
  const ep = selectExecutionProviders(runtime.profile, { forceCpu: runtime.forceCpu })[0] ?? 'cpu';
  // Like a real ONNX session: one freed while it runs (or before) fails with ONNX Runtime's own words.
  let disposed = false;
  return {
    kind: 'asr',
    id,
    ep,
    loadedAt: Date.now(),
    maxS: 30,
    release: async () => {
      disposed = true;
    },
    transcribe: async (audio, opts) => {
      const ms = Number(process.env.KRIYA_VOICE_MOCK_ASR_MS) || 0;
      if (ms) await new Promise((r) => setTimeout(r, ms));
      if (disposed) throw new Error('Session already disposed');
      const secs = (audio.length / 16000).toFixed(2);
      const lang = opts?.language && opts.language !== 'en' ? ` [${opts.language}]` : '';
      return `mock transcript (${id}, ${secs}s${lang})`;
    },
  };
}

function makeMockTts(id: string, runtime: VoiceRuntimeManager): TtsDriver {
  const m = (TTS_MODELS as Record<string, any>)[id] ?? (TTS_MODELS as Record<string, any>)['kitten-nano'];
  const ep = selectExecutionProviders(runtime.profile, { forceCpu: runtime.forceCpu })[0] ?? 'cpu';
  const rate = m?.rate ?? 24000;
  return {
    kind: 'tts',
    id,
    ep,
    loadedAt: Date.now(),
    rate,
    voices: m?.voices ?? { eleanor: 'Eleanor (female)' },
    release: async () => {},
    synthesize: async (text) => {
      // Generate a short clean 440 Hz tone scaled by text length (0.3s..1.5s) for real WAV roundtrips.
      const secs = Math.min(1.5, Math.max(0.3, text.length * 0.02));
      const n = Math.round(rate * secs);
      const audio = new Float32Array(n);
      for (let i = 0; i < n; i++) audio[i] = 0.2 * Math.sin((2 * Math.PI * 440 * i) / rate);
      return { audio, rate };
    },
  };
}

// ---------------------------------------------------------------- Supertonic-3 Node-native helper (uses onnxruntime-node)

/** The languages Supertonic 3 speaks. */
export const SUPERTONIC_LANGS = new Set([
  'en', 'ko', 'ja', 'ar', 'bg', 'cs', 'da', 'de', 'el', 'es', 'et', 'fi', 'fr', 'hi', 'hr', 'hu',
  'id', 'it', 'lt', 'lv', 'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sv', 'tr', 'uk', 'vi', 'na',
]);

function preprocessSupertonic(text: string, lang: string): string {
  let s = text.normalize('NFKD');
  s = s.replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F700}-\u{1F77F}\u{1F780}-\u{1F7FF}\u{1F800}-\u{1F8FF}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F1E6}-\u{1F1FF}]+/gu, '');
  const reps: Record<string, string> = {
    '–': '-', '‑': '-', '—': '-', '_': ' ', '\u201C': '"', '\u201D': '"', '\u2018': "'", '\u2019': "'",
    '´': "'", '`': "'", '[': ' ', ']': ' ', '|': ' ', '/': ' ', '#': ' ', '→': ' ', '←': ' ',
  };
  for (const [k, v] of Object.entries(reps)) s = s.replaceAll(k, v);
  s = s.replace(/[♥☆♡©\\]/g, '').replaceAll('@', ' at ').replaceAll('e.g.,', 'for example, ').replaceAll('i.e.,', 'that is, ');
  s = s.replace(/ ([.,!?;:'])/g, '$1');
  while (s.includes('""')) s = s.replace('""', '"');
  while (s.includes("''")) s = s.replace("''", "'");
  s = s.replace(/\s+/g, ' ').trim();
  if (!/[.!?;:,'")\]}…。」』】〉》›»]$/.test(s)) s += '.';
  const useLang = SUPERTONIC_LANGS.has(lang) ? lang : 'en';
  return `<${useLang}>${s}</${useLang}>`;
}

function chunkSupertonic(text: string, maxLen = 300): string[] {
  const chunks: string[] = [];
  for (const para of text.trim().split(/\n\s*\n+/).filter((p) => p.trim())) {
    const sentences = para.trim().split(/(?<=[.!?])\s+/);
    let cur = '';
    for (const sent of sentences) {
      if (cur.length + sent.length + 1 <= maxLen) cur += (cur ? ' ' : '') + sent;
      else {
        if (cur) chunks.push(cur.trim());
        cur = sent;
      }
    }
    if (cur) chunks.push(cur.trim());
  }
  return chunks.length ? chunks : [text.trim()];
}

// ---------------------------------------------------------------- ASR model builders

async function createTransformersAsr(id: string, m: any, runtime: VoiceRuntimeManager): Promise<AsrDriver> {
  const tf = await loadTransformers();
  // Prefer compact q8 weights on CPU/low-RAM, fp32/q4 when GPU EP is active.
  const eps = selectExecutionProviders(runtime.profile, { forceCpu: runtime.forceCpu, quantized: true });
  const device = eps[0] === 'cuda' ? 'cuda' : eps[0] === 'dml' ? 'dml' : 'cpu';
  const useWasmDtype = device === 'cpu' || runtime.profile.id === 'low';
  const dtKey = useWasmDtype ? 'wasm' : 'webgpu';
  const dt = m.dtype[dtKey] ?? m.dtype.wasm;
  const dtype = { ...dt, model: dt.encoder_model };
  const session_options = ortSessionOptions(runtime.profile, { forceCpu: runtime.forceCpu, quantized: true });

  // Ensure every pinned file is downloaded & SHA-256 verified in $UPA_HOME/.one/voice-models/<repo>/<rev>/,
  // then load directly off disk (local_files_only: true) so ORT mmaps/reads files with zero duplicate cache.
  const requiredFiles = modelFiles(m, dtKey) as string[];
  for (const f of requiredFiles) {
    try {
      await voiceModels.resolveLocalOrEnsure(m.repo, f);
    } catch (e) {
      if (!(e instanceof voiceModels.MirrorError && e.status === 404)) throw e;
    }
  }
  const pinnedRev = voiceModels.REVISIONS[m.repo];
  const localDir = pinnedRev && voiceModels.getRoot() ? path.join(voiceModels.getRoot(), m.repo, pinnedRev) : m.repo;
  const localOpts = { local_files_only: true };

  const processor = await tf.AutoProcessor.from_pretrained(localDir, localOpts);
  if (m.kind === 'moonshine') {
    const net = await tf.MoonshineForConditionalGeneration.from_pretrained(localDir, { ...localOpts, device, dtype, session_options });
    return {
      kind: 'asr',
      id,
      ep: eps[0] ?? 'cpu',
      loadedAt: Date.now(),
      maxS: m.maxS ?? 20,
      release: async () => {
        await net.dispose?.();
      },
      transcribe: async (audio) => {
        const inputs = await processor(audio);
        const out = await net.generate({ ...inputs, max_new_tokens: moonshineMaxTokens(audio.length) });
        return String(processor.batch_decode(out, { skip_special_tokens: true })[0] ?? '').trim();
      },
    };
  }

  // Whisper
  const net = await tf.WhisperForConditionalGeneration.from_pretrained(localDir, { ...localOpts, device, dtype, session_options });
  const tok = processor.tokenizer;
  const vocab = tok.get_vocab();
  const idOf = (t: string) => (vocab instanceof Map ? vocab.get(t) : vocab[t]);
  return {
    kind: 'asr',
    id,
    ep: eps[0] ?? 'cpu',
    loadedAt: Date.now(),
    maxS: m.maxS ?? 28,
    release: async () => {
      await net.dispose?.();
    },
    transcribe: async (audio, opts = {}) => {
      const { input_features } = await processor(audio);
      const language = opts.language || 'en';
      const prompt = opts.prompt || '';
      const head = [idOf('<|startoftranscript|>'), idOf(`<|${language}|>`), idOf('<|transcribe|>'), idOf('<|notimestamps|>')].filter((x) => x !== undefined);
      const pre = prompt ? [idOf('<|startofprev|>'), ...tok.encode(` ${prompt.trim()}`, { add_special_tokens: false }).slice(-180)] : [];
      const init = [...pre, ...head];
      const maxNew = 440 - init.length > 220 ? 220 : Math.max(16, 440 - init.length);
      const out = await net.generate({ inputs: input_features, decoder_input_ids: init, max_new_tokens: maxNew });
      const ids = Array.from(out.tolist?.()[0] ?? out[0] ?? [], Number).slice(init.length);
      const text = String(tok.decode(ids, { skip_special_tokens: true }) ?? '').trim();
      return promptEcho(text, prompt) ? '' : text;
    },
  };
}

async function createTdtAsr(id: string, m: any, runtime: VoiceRuntimeManager): Promise<AsrDriver> {
  const ort = await loadOrt();
  const t = m.tdt;
  const quantized = /int4|int2|q4|q8/i.test(String(m.dtype?.wasm ?? m.dtype?.webgpu ?? ''));
  const encOpts = ortSessionOptions(runtime.profile, { forceCpu: runtime.forceCpu, quantized });
  const cpuOpts = ortSessionOptions(runtime.profile, { forceCpu: true, quantized: true });
  const eps = selectExecutionProviders(runtime.profile, { forceCpu: runtime.forceCpu, quantized });

  // Ensure external data file is present beside encoder.onnx before creating the ORT session.
  const [vocabOrTokPath, encPath] = await Promise.all([
    voiceModels.resolveLocalOrEnsure(m.repo, t.vocabTxt ?? t.tokenizer),
    voiceModels.resolveLocalOrEnsure(m.repo, t.encoder),
    ...(t.encoderData ? [voiceModels.resolveLocalOrEnsure(m.repo, t.encoderData)] : []),
  ]);

  const pieces = t.vocabTxt
    ? parseVocabTxt(fs.readFileSync(vocabOrTokPath, 'utf8'))
    : tokenizerPieces(JSON.parse(fs.readFileSync(vocabOrTokPath, 'utf8')));
  const filters = slaneyMel(16000, 512, t.mels ?? 128);

  const enc = await ort.InferenceSession.create(encPath, encOpts);
  const small: Record<string, any> = {};
  for (const [k, f] of Object.entries(t.small as Record<string, string>)) {
    const fp = await voiceModels.resolveLocalOrEnsure(m.repo, f);
    small[k] = await ort.InferenceSession.create(fp, cpuOpts);
  }
  const front = t.frontend
    ? await ort.InferenceSession.create(await voiceModels.resolveLocalOrEnsure(m.repo, t.frontend), encOpts)
    : null;

  const H = t.hidden ?? 1024;
  const P = 640;
  const L = t.predLayers ?? 2;

  return {
    kind: 'asr',
    id,
    ep: eps[0] ?? 'cpu',
    loadedAt: Date.now(),
    maxS: m.maxS ?? 30,
    release: async () => {
      await Promise.all([enc, front, ...Object.values(small)].map((x) => Promise.resolve(x?.release?.()).catch(() => {})));
    },
    transcribe: async (audio) => {
      if (audio.length < 320) return '';
      const f = parakeetFeatures(audio, { filters, mode: t.layout === 'nemo' ? 'nemo' : 'hf' });
      let frames: number;
      let frame: (i: number) => Float32Array;

      if (t.layout === 'nemo') {
        const r = await enc.run({
          audio_signal: new ort.Tensor('float32', transpose(f.feats, f.frames, f.mels), [1, f.mels, f.frames]),
          length: new ort.Tensor('int64', BigInt64Array.from([BigInt(f.valid)]), [1]),
        });
        const out = r.outputs;
        const T = out.dims[2];
        frames = r.encoded_lengths ? Math.min(T, Number(r.encoded_lengths.data[0])) : T;
        const d = out.data as Float32Array;
        frame = (i) => {
          const v = new Float32Array(H);
          for (let c = 0; c < H; c++) v[c] = d[c * T + i]!;
          return v;
        };
      } else {
        const total = subsampled(f.frames);
        const step = t.chunk ?? 50;
        const parts: Float32Array[] = [];
        const mask = new BigInt64Array(f.frames);
        for (let i = 0; i < f.frames; i++) mask[i] = i < f.valid ? 1n : 0n;
        for (let a = 0; a < total; a += step) {
          const b = Math.min(a + step, total);
          const s = a ? 8 * (a - 1) : 0;
          const e = Math.min(f.frames, 8 * (b + 1));
          const y = (
            await front.run({
              input_features: new ort.Tensor('float32', f.feats.slice(s * f.mels, e * f.mels), [1, e - s, f.mels]),
              attention_mask: new ort.Tensor('int64', mask.slice(s, e), [1, e - s]),
            })
          ).hidden_states;
          const yd = y.data as Float32Array;
          const skip = a ? 1 : 0;
          parts.push(yd.slice(skip * H, (skip + b - a) * H));
          y.dispose?.();
        }
        const hidden = new Float32Array(total * H);
        let o = 0;
        for (const p of parts) {
          hidden.set(p, o);
          o += p.length;
        }
        const valid = subsampled(f.valid);
        const r = await enc.run({
          hidden_states: new ort.Tensor('float32', hidden, [1, total, H]),
          length: new ort.Tensor('int64', BigInt64Array.from([BigInt(valid)]), [1]),
        });
        const d = r.encoder_out.data as Float32Array;
        frames = Math.min(valid, r.encoder_out.dims[1]);
        frame = (i) => d.subarray(i * H, (i + 1) * H);
      }

      const zeros = () => new ort.Tensor('float32', new Float32Array(L * P), [L, 1, P]);
      let ids: number[];
      if (t.layout === 'nemo') {
        let last = t.blank;
        let s1 = zeros();
        let s2 = zeros();
        let next: any = null;
        ids = await tdtGreedy({
          frames,
          vocab: t.vocab,
          blank: t.blank,
          step: async (i: number) => {
            const r = await small.decoderJoint.run({
              encoder_outputs: new ort.Tensor('float32', frame(i), [1, H, 1]),
              targets: new ort.Tensor('int32', Int32Array.from([last]), [1, 1]),
              target_length: new ort.Tensor('int32', Int32Array.from([1]), [1]),
              input_states_1: s1,
              input_states_2: s2,
            });
            next = r;
            return r.outputs.data;
          },
          emit: async (tok: number) => {
            last = tok;
            s1 = next.output_states_1;
            s2 = next.output_states_2;
          },
        });
      } else {
        let h = zeros();
        let c = zeros();
        const dec = async (tok: number) => {
          const r = await small.decoder.run({
            token: new ort.Tensor('int64', BigInt64Array.from([BigInt(tok)]), [1, 1]),
            h_in: h,
            c_in: c,
          });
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
          step: async (i: number) =>
            (await small.joint.run({ encoder_frame: new ort.Tensor('float32', frame(i).slice(), [1, H]), decoder_out: dOut })).logits.data,
          emit: async (tok: number) => {
            dOut = await dec(tok);
          },
        });
      }
      const raw = piecesText(ids, (i: number) => pieces[i]);
      return m.numbers === 'words' ? spokenNumbers(raw) : raw;
    },
  };
}

async function createRumbleAsr(id: string, m: any, runtime: VoiceRuntimeManager): Promise<AsrDriver> {
  const ort = await loadOrt();
  const so = ortSessionOptions(runtime.profile, { forceCpu: runtime.forceCpu, quantized: true });
  const eps = selectExecutionProviders(runtime.profile, { forceCpu: runtime.forceCpu, quantized: true });
  const [pcPath, mfPath, tokPath, esPath, e8Path, encPath, decPath] = await Promise.all([
    voiceModels.resolveLocalOrEnsure(m.repo, 'prompt_config.json'),
    voiceModels.resolveLocalOrEnsure(m.repo, 'mel_filters.json'),
    voiceModels.resolveLocalOrEnsure(m.repo, 'tokenizer.json'),
    voiceModels.resolveLocalOrEnsure(m.repo, 'embed_scales.f32.bin'),
    voiceModels.resolveLocalOrEnsure(m.repo, 'embed_tokens.int8.bin'),
    voiceModels.resolveLocalOrEnsure(m.repo, 'encoder.onnx'),
    voiceModels.resolveLocalOrEnsure(m.repo, 'decoder.onnx'),
  ]);
  const pc = JSON.parse(fs.readFileSync(pcPath, 'utf8'));
  const mf = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
  const tok = JSON.parse(fs.readFileSync(tokPath, 'utf8'));
  const esBuf = fs.readFileSync(esPath);
  const e8Buf = fs.readFileSync(e8Path);
  const enc = await ort.InferenceSession.create(encPath, so);
  const dec = await ort.InferenceSession.create(decPath, so);
  // Node ORT tensors expose `.data` synchronously; add `.getData()` shim for rumbleasr.js compatibility.
  const ensureGetData = (sess: any) => ({
    run: async (feeds: any, fetches?: any) => {
      const out = fetches ? await sess.run(feeds, fetches) : await sess.run(feeds);
      for (const v of Object.values(out) as any[]) {
        if (v && typeof v.getData !== 'function') v.getData = async () => v.data;
      }
      return out;
    },
    release: () => sess.release?.(),
  });
  const M = {
    ort,
    enc: ensureGetData(enc),
    dec: ensureGetData(dec),
    pc,
    melFilters: new Float32Array(mf.data),
    E8: new Int8Array(e8Buf.buffer, e8Buf.byteOffset, e8Buf.byteLength),
    ES: new Float32Array(esBuf.buffer, esBuf.byteOffset, esBuf.byteLength / 4),
    decode: bpeDecoder(tok),
  };
  return {
    kind: 'asr',
    id,
    ep: eps[0] ?? 'cpu',
    loadedAt: Date.now(),
    maxS: m.maxS ?? 30,
    release: async () => {
      await Promise.all([enc, dec].map((x) => Promise.resolve(x?.release?.()).catch(() => {})));
    },
    transcribe: async (audio) => {
      const res = await rumbleHear(M, audio);
      return String(res.text ?? '').trim();
    },
  };
}

// ---------------------------------------------------------------- TTS model builders

async function createKittenTts(id: string, m: any, runtime: VoiceRuntimeManager): Promise<TtsDriver> {
  const ort = await loadOrt();
  const so = ortSessionOptions(runtime.profile, { forceCpu: true, quantized: true });
  const [vocabPath, npzPath, onnxPath] = await Promise.all([
    voiceModels.resolveLocalOrEnsure(m.repo, 'vocab.json'),
    voiceModels.resolveLocalOrEnsure(m.repo, 'voices_en.npz'),
    voiceModels.resolveLocalOrEnsure(m.repo, 'kitten_tts_2_nano_en.onnx'),
  ]);
  const dictPath = path.join(REPO, 'web', 'vendor', 'voice', 'kitten-g2p-en.tsv');
  const vocab = JSON.parse(fs.readFileSync(vocabPath, 'utf8'));
  const npzBuf = fs.readFileSync(npzPath);
  const npzAb = npzBuf.buffer.slice(npzBuf.byteOffset, npzBuf.byteOffset + npzBuf.byteLength);
  const dictText = fs.readFileSync(dictPath, 'utf8');

  const words: Record<string, string> = {};
  for (const line of dictText.split('\n')) {
    const tab = line.indexOf('\t');
    if (tab > 0) words[line.slice(0, tab)] = line.slice(tab + 1);
  }
  const g2p = new kittenLib.EnglishG2P(words, {}, {});
  const baseWord = g2p.word.bind(g2p);
  g2p.word = (w: string) => baseWord(w) ?? (w.length > 1 ? guessPhonemes(w, (c: string) => baseWord(c) ?? c) : null);

  const packs = await kittenLib.parseNpz(npzAb);
  const session = await ort.InferenceSession.create(onnxPath, so);
  const firstVoice = Object.keys(m.voices).find((v) => packs[v]) ?? Object.keys(packs)[0]!;

  return {
    kind: 'tts',
    id,
    ep: 'cpu',
    loadedAt: Date.now(),
    rate: kittenLib.SAMPLE_RATE,
    voices: m.voices,
    release: async () => {
      await Promise.resolve(session.release?.()).catch(() => {});
    },
    synthesize: async (text, opts = {}) => {
      const { phonemes } = g2p.phonemize(speakable(text));
      const voice = opts.voice && packs[opts.voice] ? opts.voice : firstVoice;
      const pack = packs[voice] ?? packs[firstVoice];
      const speed = opts.speed && opts.speed > 0 ? opts.speed : 1.0;
      const runs = phonemes.match(/.{1,340}(?:[.!?,;:]\s|$)|.{1,340}/g) ?? [phonemes];
      const out: Float32Array[] = [];
      for (const r of runs) {
        if (!r.trim()) continue;
        out.push(await kittenLib.synth(ort, session, kittenLib.tokenize(r.trim(), vocab), pack, speed));
      }
      const n = out.reduce((a, x) => a + x.length, 0);
      if (n === 0) return { audio: new Float32Array(Math.round(kittenLib.SAMPLE_RATE * 0.1)), rate: kittenLib.SAMPLE_RATE };
      const audio = new Float32Array(n);
      let o = 0;
      for (const x of out) {
        audio.set(x, o);
        o += x.length;
      }
      return { audio, rate: kittenLib.SAMPLE_RATE };
    },
  };
}

async function createSupertonicTts(id: string, m: any, runtime: VoiceRuntimeManager): Promise<TtsDriver> {
  const ort = await loadOrt();
  const so = ortSessionOptions(runtime.profile, { forceCpu: runtime.forceCpu, quantized: false });
  const eps = selectExecutionProviders(runtime.profile, { forceCpu: runtime.forceCpu, quantized: false });
  const [cfgPath, idxPath, dpPath, encPath, vecPath, vocPath] = await Promise.all([
    voiceModels.resolveLocalOrEnsure(m.repo, 'onnx/tts.json'),
    voiceModels.resolveLocalOrEnsure(m.repo, 'onnx/unicode_indexer.json'),
    voiceModels.resolveLocalOrEnsure(m.repo, 'onnx/duration_predictor.onnx'),
    voiceModels.resolveLocalOrEnsure(m.repo, 'onnx/text_encoder.onnx'),
    voiceModels.resolveLocalOrEnsure(m.repo, 'onnx/vector_estimator.onnx'),
    voiceModels.resolveLocalOrEnsure(m.repo, 'onnx/vocoder.onnx'),
  ]);
  const cfgs = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  const indexer: number[] = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
  const dpOrt = await ort.InferenceSession.create(dpPath, so);
  const textEncOrt = await ort.InferenceSession.create(encPath, so);
  const vectorEstOrt = await ort.InferenceSession.create(vecPath, so);
  const vocoderOrt = await ort.InferenceSession.create(vocPath, so);
  const sampleRate: number = cfgs.ae.sample_rate;
  const styles = new Map<string, { ttl: any; dp: any }>();

  const loadStyle = async (voiceId?: string) => {
    const vid = voiceId && m.voices[voiceId] ? voiceId : Object.keys(m.voices)[0]!;
    if (!styles.has(vid)) {
      const sp = await voiceModels.resolveLocalOrEnsure(m.repo, `voice_styles/${vid}.json`);
      const st = JSON.parse(fs.readFileSync(sp, 'utf8'));
      const ttlDims = st.style_ttl.dims as number[];
      const dpDims = st.style_dp.dims as number[];
      const ttl = new ort.Tensor('float32', Float32Array.from(st.style_ttl.data.flat(Infinity)), [1, ttlDims[1], ttlDims[2]]);
      const dp = new ort.Tensor('float32', Float32Array.from(st.style_dp.data.flat(Infinity)), [1, dpDims[1], dpDims[2]]);
      styles.set(vid, { ttl, dp });
    }
    return styles.get(vid)!;
  };
  // Pre-load default voice style during warmup so the very first synthesis has zero downloads (NAT-UX3).
  await loadStyle().catch(() => {});

  const inferChunk = async (chunk: string, lang: string, style: { ttl: any; dp: any }, speed: number): Promise<Float32Array> => {
    const processed = preprocessSupertonic(chunk, lang);
    const len = processed.length;
    const ids = new BigInt64Array(len);
    for (let j = 0; j < len; j++) {
      const cp = processed.codePointAt(j) ?? 0;
      ids[j] = BigInt(cp < indexer.length ? (indexer[cp] ?? -1) : -1);
    }
    const textIdsTensor = new ort.Tensor('int64', ids, [1, len]);
    const textMaskTensor = new ort.Tensor('float32', new Float32Array(len).fill(1), [1, 1, len]);

    const dpOut = await dpOrt.run({ text_ids: textIdsTensor, style_dp: style.dp, text_mask: textMaskTensor });
    const dur = Number(dpOut.duration.data[0]) / speed;
    const textEncOut = await textEncOrt.run({ text_ids: textIdsTensor, style_ttl: style.ttl, text_mask: textMaskTensor });
    const textEmb = textEncOut.text_emb;

    const wavLen = Math.max(1, Math.floor(dur * sampleRate));
    const chunkSize = cfgs.ae.base_chunk_size * cfgs.ttl.chunk_compress_factor;
    const latentLen = Math.max(1, Math.floor((wavLen + chunkSize - 1) / chunkSize));
    const latentDim = cfgs.ttl.latent_dim * cfgs.ttl.chunk_compress_factor;

    let xt = new Float32Array(latentDim * latentLen);
    for (let i = 0; i < xt.length; i++) {
      const u1 = Math.max(0.0001, Math.random());
      const u2 = Math.random();
      xt[i] = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
    }
    const latentMaskTensor = new ort.Tensor('float32', new Float32Array(latentLen).fill(1), [1, 1, latentLen]);
    const totalSteps = 8;
    const totalStepTensor = new ort.Tensor('float32', new Float32Array([totalSteps]), [1]);
    for (let step = 0; step < totalSteps; step++) {
      const curStepTensor = new ort.Tensor('float32', new Float32Array([step]), [1]);
      const xtTensor = new ort.Tensor('float32', xt, [1, latentDim, latentLen]);
      const vecOut = await vectorEstOrt.run({
        noisy_latent: xtTensor,
        text_emb: textEmb,
        style_ttl: style.ttl,
        latent_mask: latentMaskTensor,
        text_mask: textMaskTensor,
        current_step: curStepTensor,
        total_step: totalStepTensor,
      });
      xt = Float32Array.from(vecOut.denoised_latent.data);
    }
    const vocOut = await vocoderOrt.run({ latent: new ort.Tensor('float32', xt, [1, latentDim, latentLen]) });
    return Float32Array.from(vocOut.wav_tts.data);
  };

  return {
    kind: 'tts',
    id,
    ep: eps[0] ?? 'cpu',
    loadedAt: Date.now(),
    rate: sampleRate,
    voices: m.voices,
    release: async () => {
      await Promise.all([dpOrt, textEncOrt, vectorEstOrt, vocoderOrt].map((x) => Promise.resolve(x?.release?.()).catch(() => {})));
    },
    synthesize: async (text, opts = {}) => {
      const lang = opts.language || 'en';
      const speed = opts.speed && opts.speed > 0 ? opts.speed : 1.05;
      const style = await loadStyle(opts.voice);
      const maxLen = lang === 'ko' || lang === 'ja' ? 120 : 300;
      const chunks = chunkSupertonic(speakable(text), maxLen);
      const silenceSamples = Math.floor(0.25 * sampleRate);
      const parts: Float32Array[] = [];
      for (let i = 0; i < chunks.length; i++) {
        if (i > 0) parts.push(new Float32Array(silenceSamples));
        parts.push(await inferChunk(chunks[i]!, lang, style, speed));
      }
      const total = parts.reduce((a, p) => a + p.length, 0);
      if (total === 0) return { audio: new Float32Array(Math.round(sampleRate * 0.1)), rate: sampleRate };
      const audio = new Float32Array(total);
      let off = 0;
      for (const p of parts) {
        audio.set(p, off);
        off += p.length;
      }
      return { audio, rate: sampleRate };
    },
  };
}

async function createKokoroTts(id: string, m: any, runtime: VoiceRuntimeManager): Promise<TtsDriver> {
  // Ensure GPL-isolated phonemizer.js is present in $UPA_HOME/.one/voice-runtime/ only when Kokoro is selected.
  const phonemizerJs = await ensureKokoroPhonemizer();
  await loadTransformers(); // primes env.fetch
  const nm = engineNmDir();
  const kokoroEntry = path.join(nm, 'kokoro-js', 'dist', 'kokoro.js');
  if (!fs.existsSync(kokoroEntry)) {
    throw new Error(`kokoro-js is not installed at ${nm}`);
  }
  // Create a runtime-only bridge for kokoro-js -> phonemizer inside $UPA_HOME/.one/voice-runtime/ (never in engine/).
  if (!cachedKokoro) {
    const src = fs.readFileSync(kokoroEntry, 'utf8');
    const patched = src.replace(/from\s*["']phonemizer["']/g, `from ${JSON.stringify(pathToFileURL(phonemizerJs).href)}`);
    const bridgeFile = path.join(path.dirname(phonemizerJs), 'kokoro-bridge.mjs');
    fs.writeFileSync(bridgeFile, patched, { mode: 0o600 });
    cachedKokoro = await import(pathToFileURL(bridgeFile).href);
  }
  const eps = selectExecutionProviders(runtime.profile, { forceCpu: runtime.forceCpu, quantized: true });
  const dtype = runtime.profile.id === 'low' || eps[0] === 'cpu' ? 'q8' : 'fp32';
  const tts = await cachedKokoro.KokoroTTS.from_pretrained(m.repo, { dtype, device: 'cpu' });
  const first = Object.keys(m.voices)[0]!;
  return {
    kind: 'tts',
    id,
    ep: eps[0] ?? 'cpu',
    loadedAt: Date.now(),
    rate: m.rate ?? 24000,
    voices: m.voices,
    release: async () => {
      await tts.model?.dispose?.();
    },
    synthesize: async (text, opts = {}) => {
      const voice = opts.voice && m.voices[opts.voice] ? opts.voice : first;
      const speed = opts.speed && opts.speed > 0 ? opts.speed : 1.0;
      const r = await tts.generate(text, { voice, speed });
      return { audio: Float32Array.from(r.audio), rate: r.sampling_rate ?? m.rate ?? 24000 };
    },
  };
}

async function createSileroVad(runtime: VoiceRuntimeManager): Promise<VadDriver> {
  const ort = await loadOrt();
  const modelPath = await voiceModels.resolveLocalOrEnsure(VAD_MODEL.repo, 'onnx/model.onnx');
  const session = await ort.InferenceSession.create(modelPath, ortSessionOptions(runtime.profile, { forceCpu: true }));
  const sr = new ort.Tensor('int64', BigInt64Array.from([16000n]), []);
  let state = new ort.Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
  return {
    kind: 'vad',
    id: 'silero-vad',
    ep: 'cpu',
    loadedAt: Date.now(),
    release: async () => {
      await Promise.resolve(session.release?.()).catch(() => {});
    },
    reset: () => {
      state = new ort.Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
    },
    probability: async (frame512: Float32Array) => {
      const out = await session.run({ input: new ort.Tensor('float32', frame512, [1, frame512.length]), sr, state });
      state = out.stateN;
      return Number(out.output.data[0] ?? 0);
    },
  };
}

// ---------------------------------------------------------------- public driver API

export const ONNX_ASR_IDS = Object.keys(ASR_MODELS);
/** Zonos needs a browser's graphics card; Paradee's program runs in the browser only (web/voiceworker.js). */
const inBrowserOnly = (m: { kind?: string } | undefined) => m?.kind === 'zonos' || m?.kind === 'paradee';
export const ONNX_TTS_IDS = Object.keys(TTS_MODELS).filter((id) => !inBrowserOnly((TTS_MODELS as Record<string, any>)[id]));

export function resolveAsrModelId(requested: string | undefined, runtime: VoiceRuntimeManager): string {
  const id = (requested || '').trim();
  if (!id || id === 'auto') return runtime.profile.defaultAsr;
  if ((ASR_MODELS as Record<string, any>)[id]) return id;
  return runtime.profile.defaultAsr;
}

export function resolveTtsModelId(requested: string | undefined, runtime: VoiceRuntimeManager): string {
  const id = (requested || '').trim();
  if (!id || id === 'auto') return runtime.profile.defaultTts;
  const m = (TTS_MODELS as Record<string, any>)[id];
  if (m && !inBrowserOnly(m)) return id;
  return runtime.profile.defaultTts;
}

/** List all 12 ONNX models with local mirror cache and loaded state. */
export function listOnnxModels(runtime: VoiceRuntimeManager) {
  const loaded = new Set(runtime.loadedKeys());
  const out: Array<{ id: string; kind: 'asr' | 'tts' | 'vad'; repo: string; label: string; cached: boolean; loaded: boolean }> = [];
  for (const id of ONNX_ASR_IDS) {
    const m = (ASR_MODELS as Record<string, any>)[id];
    const files = modelFiles(m, 'wasm') as string[];
    const cached = files.length > 0 && files.every((f) => !!voiceModels.localFile(m.repo, f));
    out.push({ id, kind: 'asr', repo: m.repo, label: m.label, cached, loaded: loaded.has(`asr:${id}`) });
  }
  for (const id of ONNX_TTS_IDS) {
    const m = (TTS_MODELS as Record<string, any>)[id];
    const files = modelFiles(m, 'wasm') as string[];
    const cached = files.length > 0 && files.every((f) => !!voiceModels.localFile(m.repo, f));
    out.push({ id, kind: 'tts', repo: m.repo, label: m.label, cached, loaded: loaded.has(`tts:${id}`) });
  }
  const vadCached = !!voiceModels.localFile(VAD_MODEL.repo, 'onnx/model.onnx');
  out.push({ id: 'silero-vad', kind: 'vad', repo: VAD_MODEL.repo, label: 'Silero VAD', cached: vadCached, loaded: loaded.has('vad:silero-vad') });
  return out;
}

export function listVoicesForModel(modelId: string, runtime: VoiceRuntimeManager) {
  const id = resolveTtsModelId(modelId, runtime);
  const m = (TTS_MODELS as Record<string, any>)[id];
  const entries = Object.entries((m?.voices ?? {}) as Record<string, string>);
  return {
    model: id,
    voices: entries.map(([vid, label]) => ({ id: vid, label })),
    default: entries[0]?.[0] ?? null,
  };
}

function trackModelDownload(kind: 'asr' | 'tts', id: string, m: any, runtime: VoiceRuntimeManager): () => void {
  const files = (modelFiles(m, 'wasm') as string[]) ?? [];
  const needsDownload =
    files.length > 0 &&
    files.some((f) => !f.endsWith('/') && !f.includes('*') && !voiceModels.localFile(m.repo, f));
  if (!needsDownload) return () => {};
  const rev = voiceModels.REVISIONS[m.repo] ?? '';
  const root = voiceModels.getRoot();
  const dir = root && rev ? path.join(root, m.repo, rev) : '';
  const mb = Number(m?.mb?.wasm ?? m?.mb?.webgpu ?? 0);
  runtime.beginDownload({
    kind,
    model: id,
    label: String(m?.label ?? id),
    dir,
    expectedBytes: Math.max(0, Math.round(mb * 1_000_000)),
  });
  return () => runtime.endDownload();
}

export async function getOrLoadAsr(requestedId: string | undefined, runtime: VoiceRuntimeManager): Promise<AsrDriver> {
  const id = resolveAsrModelId(requestedId, runtime);
  const hit = runtime.get<AsrDriver>('asr', id);
  if (hit) return hit;

  await runtime.evictBeforeLoad('asr', id);
  if (isMockMode()) return runtime.register(makeMockAsr(id, runtime));

  const m = (ASR_MODELS as Record<string, any>)[id];
  if (!m) throw new Error(`unknown ASR model: ${id}`);

  const doneDownload = trackModelDownload('asr', id, m, runtime);
  try {
    let driver: AsrDriver;
    if (m.kind === 'moonshine' || m.kind === 'whisper') driver = await createTransformersAsr(id, m, runtime);
    else if (m.kind === 'tdt') driver = await createTdtAsr(id, m, runtime);
    else if (m.kind === 'rumble') driver = await createRumbleAsr(id, m, runtime);
    else throw new Error(`unsupported ONNX ASR driver kind: ${m.kind}`);

    return runtime.register(driver);
  } finally {
    doneDownload();
  }
}

export async function getOrLoadTts(requestedId: string | undefined, runtime: VoiceRuntimeManager): Promise<TtsDriver> {
  const id = resolveTtsModelId(requestedId, runtime);
  const hit = runtime.get<TtsDriver>('tts', id);
  if (hit) return hit;

  await runtime.evictBeforeLoad('tts', id);
  if (isMockMode()) return runtime.register(makeMockTts(id, runtime));

  const m = (TTS_MODELS as Record<string, any>)[id];
  if (!m) throw new Error(`unknown TTS model: ${id}`);

  const doneDownload = trackModelDownload('tts', id, m, runtime);
  try {
    let driver: TtsDriver;
    if (m.kind === 'kitten') driver = await createKittenTts(id, m, runtime);
    else if (m.kind === 'supertonic') driver = await createSupertonicTts(id, m, runtime);
    else if (m.kind === 'kokoro') driver = await createKokoroTts(id, m, runtime);
    else throw new Error(`TTS model ${id} (${m.kind}) is not an ONNX model`);

    return runtime.register(driver);
  } finally {
    doneDownload();
  }
}

export async function getOrLoadVad(runtime: VoiceRuntimeManager): Promise<VadDriver> {
  const hit = runtime.get<VadDriver>('vad', 'silero-vad');
  if (hit) return hit;
  return runtime.register(await createSileroVad(runtime));
}

/** Run ASR over an arbitrary-length 16 kHz mono buffer, chunked at pauses up to model.maxS. */
export async function runAsr(
  audio16k: Float32Array,
  runtime: VoiceRuntimeManager,
  opts: { model?: string; prompt?: string; language?: string } = {},
): Promise<{ text: string; model: string; ep: string; ms: number; pieces: number }> {
  return runtime.withActivity(() =>
    runtime.serial(async () => {
      const t0 = Date.now();
      const driver = await getOrLoadAsr(opts.model, runtime);
      const cuts = cutPieces(audio16k, 16000, driver.maxS) as number[];
      const texts: string[] = [];
      for (let i = 1; i < cuts.length; i++) {
        const piece = audio16k.subarray(cuts[i - 1]!, cuts[i]!);
        if (piece.length < 1600) continue;
        const txt = await driver.transcribe(piece, { prompt: opts.prompt, language: opts.language });
        if (txt.trim()) texts.push(txt.trim());
      }
      return {
        text: texts.join(' ').replace(/\s+/g, ' ').trim(),
        model: driver.id,
        ep: driver.ep,
        ms: Date.now() - t0,
        pieces: Math.max(1, cuts.length - 1),
      };
    }),
  );
}

/** Run TTS and return mono Float32Array samples + sample rate. */
export async function runTts(
  text: string,
  runtime: VoiceRuntimeManager,
  opts: { model?: string; voice?: string; speed?: number; language?: string } = {},
): Promise<{ audio: Float32Array; rate: number; model: string; ep: string; ms: number }> {
  return runtime.withActivity(() =>
    runtime.serial(async () => {
      const t0 = Date.now();
      const driver = await getOrLoadTts(opts.model, runtime);
      const res = await driver.synthesize(text, { voice: opts.voice, speed: opts.speed, language: opts.language });
      return { audio: res.audio, rate: res.rate, model: driver.id, ep: driver.ep, ms: Date.now() - t0 };
    }),
  );
}
