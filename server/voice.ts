import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { loadBrand } from './brand.ts';
import { bus } from './bus.ts';
import { config, paths } from './config.ts';
import { NO_AVX_VOICE_OFF } from './cpufeatures.ts';
import { ASR_LANGUAGE, isOpenai, openaiBase, postTranscribe } from './asrclient.ts';
import { authHeaders, service, type Endpoint } from './services.ts';
import { store } from './store.ts';
import { listTools } from './tools.ts';
import { fixTranscript, refreshVocab, vocabTerms } from './vocab.ts';
import { mirrorOn, REVISIONS, UPSTREAM_REPOS } from './voicemodels.ts';
import { resolveActiveVoiceModels, voiceHost } from './voicehost.ts';
import { nativeUse } from './voiceswap.ts';
import { serverName, serverWhere } from './voicewarn.ts';
// @ts-ignore shared TTS catalog for native voice list without waking an idle daemon
import { TTS_MODELS } from '../web/browservoicelib.js';

// Speech: the browser records audio and posts it here; we forward it to the speech-to-text service (the `asr` service
// in the launchpad's Settings → Services, a Granite Speech compatible API) and send back the text. Replies are spoken
// by the text-to-speech service (`tts`, a Magpie TTS compatible API). Both are on this machine or the network, set per
// install (services.ts); without one, that half of voice is off.
// The panel uploads Opus in WebM or Ogg (or AAC in MP4 from Safari) by default, WAV when asked; Granite decodes them all.

export class VoiceError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

// Words the recogniser should expect: the custom vocabulary (company and personal words, vocab.ts) first, then the
// panel's own words, the brand's words and names in play right now.
const COMMAND_WORDS = ['canvas', 'approve', 'request changes', 'worker', 'workers', 'memory', 'workflow'];

export function keywords(): string[] {
  const s = store.state;
  return [
    ...new Set([
      ...vocabTerms().map((t) => t.term),
      ...COMMAND_WORDS,
      ...loadBrand().voiceKeywords,
      ...listTools().map((t) => t.name),
      ...s.workers.slice(-20).map((w) => w.name),
      ...s.canvas.items.filter((i) => !i.closed).map((i) => i.title),
    ]),
  ]
    .filter(Boolean)
    .slice(0, 150);
}

async function up(s: Endpoint | null) {
  if (!s) return false;
  try {
    const r = await fetch(s.url + s.health_path, { headers: authHeaders(s), signal: AbortSignal.timeout(1500) });
    // An OpenAI-compatible speech server without /health (Groq, OpenAI): its GET /v1/models says it is up.
    if ((r.status === 404 || r.status === 405) && isOpenai(s)) return (await fetch(openaiBase(s.url) + '/v1/models', { headers: authHeaders(s), signal: AbortSignal.timeout(1500) })).ok;
    return r.ok;
  } catch {
    return false;
  }
}

export async function voiceStatus() {
  // V2 Native background voice service (KRIYA_RUNTIME=native): runs locally on 127.0.0.1 via voicehost.ts.
  if (config.nativeVoice) {
    await refreshVocab();
    const nv = config.nativeVoice;
    const caps = voiceHost.capabilities();
    const live = await voiceHost.status(nv.backend);
    const installedAny = live.installed || (nv.backend === 'auto' && voiceHost.getBackend('onnx').isInstalled(config.voiceEngineDir));
    // 'auto' (the native default): the voices of the model the profile runs.
    const ttsModelMeta = (TTS_MODELS as Record<string, { voices?: Record<string, string> }>)[nv.tts === 'auto' ? resolveActiveVoiceModels(process.env, caps).tts : nv.tts];
    const voices = Object.keys(ttsModelMeta?.voices ?? {});
    const fb = config.voiceFallback;
    // NAT-VOX3: no native engine on this computer (no AVX, or it crashed twice): the window's voice, saying why.
    const block = voiceHost.nativeBlock();
    const nativeDown = !installedAny || !!block || voiceHost.shouldFallbackToBrowser();
    const fallback = fb
      ? {
          ...(block ? { why: block.message } : {}),
          browser: fb,
          keywords: keywords(),
          revisions: REVISIONS,
          upstream: UPSTREAM_REPOS,
          mirror: mirrorOn(),
          names: { asr: 'Native voice service', tts: 'Native voice service' },
          down: { asr: nativeDown, tts: nativeDown },
        }
      : null;
    let bootstrap = voiceHost.bootstrapStatus(path.join(paths.home, '.one', 'voice-autosetup.json'));
    // The window's voice is off too (Settings → Voice → the browser fallback): voice is off here, plainly.
    if (block && !fallback) {
      const off = block.why === 'no-avx' ? NO_AVX_VOICE_OFF : `${block.message.split(':')[0]}. Typing works as usual.`;
      bootstrap = { ...bootstrap, state: 'error', label: off, error: off, pct: null };
    }
    return {
      engine: 'native',
      asr: installedAny,
      tts: installedAny,
      configured: { asr: true, tts: true },
      caps,
      bootstrap,
      native: { ...nv, resolvedBackend: live.backend, caps, status: live, cpu: voiceHost.cpu(), block },
      keywords: keywords(),
      revisions: REVISIONS,
      upstream: UPSTREAM_REPOS,
      mirror: mirrorOn(),
      voices,
      voice: nv.ttsVoice || voices[0] || null,
      httpsUrl: config.httpsUrl || null,
      maxTakeS: config.voiceMaxTakeS,
      ...(fallback ? { fallback } : {}),
    };
  }
  // Kriya One's voice in the browser: the panel runs the models itself; the server gives it the settings, the words to
  // expect (Whisper's prompt), the pinned model revisions and its mirror (voicemodels.ts).
  if (config.browserVoice) {
    await refreshVocab();
    return { engine: 'browser', asr: true, tts: true, configured: { asr: true, tts: true }, browser: config.browserVoice, keywords: keywords(), revisions: REVISIONS, upstream: UPSTREAM_REPOS, mirror: mirrorOn(), voices: [], voice: null, httpsUrl: config.httpsUrl || null, maxTakeS: config.voiceMaxTakeS };
  }
  const asrService = service('asr');
  const ttsService = service('tts');
  const [asr, tts] = await Promise.all([up(asrService), up(ttsService)]);
  let voices: string[] = [];
  let defaultVoice: string | null = null;
  if (tts) {
    try {
      const j = (await (await fetch(ttsService!.url + '/v1/voices', { headers: authHeaders(ttsService), signal: AbortSignal.timeout(1500) })).json()) as { voices: { id: string }[]; default?: string };
      voices = j.voices.map((v) => v.id);
      defaultVoice = j.default ?? null;
    } catch {
      /* no list */
    }
  }
  // configured: whether a service is set up at all (off) as opposed to set up but not answering (offline).
  // fallback (Kriya One, 0.4.7 U11): the browser settings for a half whose server is down (down), with the servers'
  // names; the panel then hears or speaks with its in-browser models for that turn (web/browservoice.js here()), and
  // goes back once a status says the server answers. A half with no server at all is off, not down.
  const fb = config.voiceFallback;
  const fallback = fb
    ? { browser: fb, keywords: keywords(), revisions: REVISIONS, upstream: UPSTREAM_REPOS, mirror: mirrorOn(), names: { asr: asrService ? serverName(asrService) : null, tts: ttsService ? serverName(ttsService) : null }, down: { asr: !!asrService && !asr, tts: !!ttsService && !tts } }
    : null;
  // servers: each voice server's name and machine (0.4.9 R10b), so a failure names them in plain words.
  const servers = { asr: serverWhere(asrService), tts: serverWhere(ttsService) };
  return { engine: 'servers', asr, tts, configured: { asr: !!asrService, tts: !!ttsService }, servers, voices, voice: config.ttsVoice || defaultVoice, httpsUrl: config.httpsUrl || null, maxTakeS: config.voiceMaxTakeS, ...(fallback ? { fallback } : {}) };
}


// Content types /api/voice/transcribe takes, and the file name Granite gets (it goes by the extension).
const AUDIO: Record<string, string> = {
  'audio/wav': 'wav',
  'audio/wave': 'wav',
  'audio/x-wav': 'wav',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'mp4',
  'audio/x-m4a': 'mp4',
  'audio/aac': 'mp4',
};
const baseType = (type: string) => (type.split(';')[0] ?? '').trim().toLowerCase() || 'audio/wav';
/** The upload's extension, or null when the type isn't one we take. */
export const audioExt = (type: string): string | null => AUDIO[baseType(type)] ?? null;
/** 16 kHz mono 16-bit WAV: 32 KB a second. */
const WAV_BYTES_PER_S = 32_000;
/**
 * Request size limits, from the longest take (UPA_VOICE_MAX_TAKE_S, 20 minutes by default): WAV is ~32 KB/s (20
 * minutes is ~38 MB, so 48 MB); compressed audio gets up to 20 KB/s (Opus at 24 kbps is ~3 KB/s, Safari's AAC more).
 */
export const uploadLimit = (type: string) => (audioExt(type) === 'wav' ? Math.ceil(config.voiceMaxTakeS * WAV_BYTES_PER_S * 1.25) : Math.max(8 * 1024 * 1024, config.voiceMaxTakeS * 20_000));

const execFileP = promisify(execFile);

/** Compressed audio to 16 kHz mono WAV with ffmpeg: the fallback when Granite can't decode an upload itself. */
export async function toWav(audio: Buffer, ext: string): Promise<Buffer> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-voice-'));
  try {
    const src = path.join(dir, `in.${ext}`);
    const out = path.join(dir, 'out.wav');
    fs.writeFileSync(src, audio);
    await execFileP('ffmpeg', ['-v', 'error', '-nostdin', '-y', '-i', src, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', out], { timeout: 120_000 });
    return fs.readFileSync(out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** 16-bit little-endian mono PCM → a WAV file. */
export function pcmToWav(pcm: Buffer, rate: number): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/** A WAV's samples when it is 16-bit mono PCM (what the clients and ffmpeg make), else null. */
export function wavPcm(wav: Buffer): { rate: number; pcm: Buffer } | null {
  if (wav.length < 12 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') return null;
  let fmt: { format: number; channels: number; rate: number; bits: number } | null = null;
  for (let at = 12; at + 8 <= wav.length; ) {
    const id = wav.toString('ascii', at, at + 4);
    let size = wav.readUInt32LE(at + 4);
    const body = at + 8;
    if (id === 'fmt ' && body + 16 <= wav.length) fmt = { format: wav.readUInt16LE(body), channels: wav.readUInt16LE(body + 2), rate: wav.readUInt32LE(body + 4), bits: wav.readUInt16LE(body + 14) };
    if (id === 'data') {
      if (!fmt || fmt.format !== 1 || fmt.channels !== 1 || fmt.bits !== 16) return null;
      // A streaming writer may leave the size at 0 or 0xFFFFFFFF: the data runs to the end of the file.
      if (size === 0 || body + size > wav.length) size = wav.length - body;
      return { rate: fmt.rate, pcm: wav.subarray(body, body + (size & ~1)) };
    }
    at = body + size + (size & 1);
  }
  return null;
}

/** How long a WAV upload is, in seconds (null: not 16-bit mono PCM). */
export function wavSeconds(wav: Buffer): number | null {
  const w = wavPcm(wav);
  return w ? w.pcm.length / 2 / w.rate : null;
}

// Long takes. Granite chunks long audio itself (30 s pieces, up to 4 hours, /v1/info's limits): a 20 minute take is
// one request of a few seconds. When the recogniser can't take that much in one go (a smaller max_audio_s, no
// /v1/info, or the long request fails), the server cuts the take at pauses into pieces of up to a minute, transcribes
// 3 at a time and joins the text in order. The cuts are in the quietest stretch near each piece's end, so no word is
// split or heard twice.
export const LONG_S = 60;
const PIECE = { targetS: 45, minS: 20, maxS: 60 };
const ASR_CONCURRENCY = 3;

let asrInfo: { at: number; maxAudioS: number | null; ok: boolean } | null = null;
/** The longest audio the recogniser takes in one request (Granite's /v1/info), or null when it doesn't say. */
async function asrMaxAudioS(): Promise<number | null> {
  if (asrInfo && Date.now() - asrInfo.at < (asrInfo.ok ? 10 * 60_000 : 60_000)) return asrInfo.maxAudioS;
  let maxAudioS: number | null = null;
  let ok = false;
  const asr = service('asr');
  try {
    if (!asr) throw new Error('no speech-to-text service');
    // An OpenAI-compatible server has no /v1/info (and most take ~25 MB a request): long takes go in pieces.
    if (isOpenai(asr)) throw new Error('openai');
    const j = (await (await fetch(asr.url + '/v1/info', { headers: authHeaders(asr), signal: AbortSignal.timeout(3000) })).json()) as { limits?: { max_audio_s?: number } };
    const n = Number(j?.limits?.max_audio_s);
    if (n > 0) maxAudioS = n;
    ok = true;
  } catch {
    /* no info: long takes go in pieces */
  }
  asrInfo = { at: Date.now(), maxAudioS, ok };
  return maxAudioS;
}
/** Tests: forget what /v1/info said. */
export const resetAsrInfo = () => void (asrInfo = null);

/**
 * Where to cut 16-bit mono PCM into pieces of about [targetS] (between [minS] and [maxS]) seconds: in the quietest
 * 300 ms near each piece's end, a pause between words. Returns the byte offsets of the pieces' starts and the end.
 */
export function cutPoints(pcm: Buffer, rate: number, opts: { targetS: number; minS: number; maxS: number } = PIECE): number[] {
  const frame = Math.max(1, Math.round(rate / 50)); // 20 ms
  const frames = Math.floor(pcm.length / 2 / frame);
  const energy = new Float64Array(frames);
  for (let f = 0; f < frames; f++) {
    let s = 0;
    for (let i = 0; i < frame; i++) {
      const v = pcm.readInt16LE((f * frame + i) * 2);
      s += v * v;
    }
    energy[f] = s / frame;
  }
  const win = 15; // 300 ms of frames
  const total = pcm.length / 2;
  const cuts = [0];
  let start = 0; // in samples
  while (total - start > opts.maxS * rate) {
    const lo = Math.floor((start + opts.minS * rate) / frame);
    const hi = Math.min(frames - win, Math.floor((start + opts.maxS * rate) / frame) - win);
    const target = (start + opts.targetS * rate) / frame;
    let best = hi;
    let bestScore = Infinity;
    for (let f = lo; f <= hi; f++) {
      let e = 0;
      for (let k = 0; k < win; k++) e += energy[f + k]!;
      // The quietest stretch wins; nearer the target counts too (a third more per 10 s away).
      const score = (e + 1) * (1 + Math.abs(f - target) / 1500);
      if (score < bestScore) (bestScore = score), (best = f);
    }
    const cut = (best + Math.floor(win / 2)) * frame;
    if (cut <= start) break;
    cuts.push(cut * 2);
    start = cut;
  }
  cuts.push(pcm.length);
  return cuts;
}

// Kriya One (server/one.ts) keeps its voice servers in its own settings, not the launchpad's.
const SETTINGS = config.mode === 'one' ? 'Kriya One settings → Voice' : 'the launchpad: Settings → Services';
export const NO_ASR = `No speech-to-text service is set up. Add one in ${SETTINGS}.`;

/** A language code, as the speech servers take it in `language` (anything else is a model name). */
export { ASR_LANGUAGE };

async function granite(audio: Buffer, mime: string, ext: string, timeoutMs = 180_000, opts: TranscribeOptions = {}): Promise<Response> {
  await refreshVocab();
  const form = new FormData();
  form.set('punctuation', 'true');
  form.set('keywords', JSON.stringify(opts.app ? [] : keywords()));
  form.set('file', new Blob([new Uint8Array(audio)], { type: mime }), `speech.${ext}`);
  const asr = service('asr');
  if (!asr) throw new VoiceError(NO_ASR, 503);
  // The language/model chosen in Settings (Kriya One's registry: services.json `language` and `model`): explicit
  // `language` wins; a language code in `model` ("en", "hi", "en-IN") is also forwarded when `language` is unset.
  if (opts.language || asr.language) form.set('language', (opts.language || asr.language)!);
  if (asr.model && !(opts.language && ASR_LANGUAGE.test(asr.model))) {
    form.set('model', asr.model);
    if (!form.has('language') && ASR_LANGUAGE.test(asr.model)) form.set('language', asr.model);
  }
  try {
    // Kriya's POST /v1/transcribe, or an OpenAI-compatible server's /v1/audio/transcriptions (asrclient.ts maps it).
    const limit = AbortSignal.timeout(Math.max(timeoutMs, asr.timeout_ms ?? 0));
    return await postTranscribe(asr, form, { signal: opts.signal ? AbortSignal.any([opts.signal, limit]) : limit });
  } catch (e) {
    if ((e as Error).name === 'TimeoutError') throw new VoiceError(`The speech server at ${asr.url} took too long.`, 504);
    console.error(`voice: ${asr.label} at ${asr.url}: ${(e as Error).message}`);
    throw new VoiceError(`The speech server isn't reachable at ${asr.url}. Check the ${asr.label} service in ${SETTINGS}.`, 503);
  }
}

async function graniteText(r: Response): Promise<string> {
  if (!r.ok) throw new VoiceError(`Speech recognition failed (${r.status}): ${(await r.text()).slice(0, 200)}`);
  const j = (await r.json()) as { text?: string };
  return (j.text ?? '').trim();
}

export interface TranscribeOptions {
  /** Long takes in pieces: called as each piece is done (the voice session tells the phone it's still working). */
  onProgress?: (done: number, total: number) => void;
  /** The language spoken in it ("hi"); without: the one of Kriya's settings. */
  language?: string;
  /** For an app of the SDK (sdkspeech.ts): the owner's words, workers and pages are not told to the engine, and a failed take is not kept. */
  app?: boolean;
  signal?: AbortSignal;
}

// The owner's own talking: apps of the SDK (sdkspeech.ts) wait while Kriya listens or speaks for them.
const owner = { active: 0, waiting: [] as (() => void)[] };
async function asOwner<T>(run: () => Promise<T>): Promise<T> {
  owner.active++;
  try {
    return await run();
  } finally {
    if (--owner.active === 0) for (const f of owner.waiting.splice(0)) f();
  }
}
/** Resolves once nothing of the owner's is being heard or spoken. */
export const ownerQuiet = async () => {
  while (owner.active) await new Promise<void>((ok) => owner.waiting.push(ok));
};

/** A long WAV in pieces cut at pauses, a few at a time, the text joined in order. */
async function transcribePieces(w: { rate: number; pcm: Buffer }, opts: TranscribeOptions): Promise<string> {
  const cuts = cutPoints(w.pcm, w.rate);
  const pieces = cuts.slice(1).map((end, i) => w.pcm.subarray(cuts[i]!, end));
  const texts: string[] = new Array(pieces.length).fill('');
  let next = 0;
  let done = 0;
  const one = async (i: number) => {
    const wav = pcmToWav(pieces[i]!, w.rate);
    let err: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        texts[i] = await graniteText(await granite(wav, 'audio/wav', 'wav', undefined, opts));
        return;
      } catch (e) {
        err = e;
      }
    }
    throw err;
  };
  const run = async () => {
    while (next < pieces.length) {
      const i = next++;
      await one(i);
      opts.onProgress?.(++done, pieces.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(ASR_CONCURRENCY, pieces.length) }, run));
  return texts.filter(Boolean).join(' ');
}

export const transcribe = (audio: Buffer, type: string, opts: TranscribeOptions = {}) => (opts.app ? transcribeIt(audio, type, opts) : asOwner(() => transcribeIt(audio, type, opts)));

async function transcribeIt(audio: Buffer, type: string, opts: TranscribeOptions): Promise<{ text: string; ms: number; pieces?: number }> {
  const ext = audioExt(type);
  if (!ext) throw new VoiceError(`Unsupported audio type ${baseType(type)}: send audio/wav, audio/webm, audio/ogg or audio/mp4`, 415);
  if (!audio.length) throw new VoiceError(`Send the recording as ${baseType(type)}`, 400);
  try {
    // Every path (panel, PWA, phone and desktop voice sessions) comes through here: the vocabulary's correction pass.
    const r = await recognise(audio, type, ext, opts);
    return { ...r, text: fixTranscript(r.text) };
  } catch (e) {
    // A long take is too much to lose to a failed recogniser: keep the audio, and say where.
    if (opts.app || !(e instanceof VoiceError) || audio.length < LONG_S * 3000) throw e;
    const file = path.join(paths.uploads, `voice-take-${new Date().toISOString().replace(/[:.]/g, '-')}.${ext}`);
    try {
      fs.mkdirSync(paths.uploads, { recursive: true });
      fs.writeFileSync(file, audio);
    } catch {
      throw e;
    }
    throw new VoiceError(`${e.message} The recording is kept at ${file}.`, e.status);
  }
}

async function recognise(audio: Buffer, type: string, ext: string, opts: TranscribeOptions): Promise<{ text: string; ms: number; pieces?: number }> {
  const t0 = Date.now();
  // V2 Native background voice service: loopback HTTP to voicehost (zero remote server latency).
  if (config.nativeVoice) {
    await refreshVocab();
    try {
      const r = await voiceHost.transcribe({
        audio,
        mime: baseType(type),
        ext,
        model: nativeUse('asr', config.nativeVoice).model,
        language: opts.language || config.nativeVoice.language,
        keywords: opts.app ? [] : keywords(),
        signal: opts.signal,
      });
      return { text: r.text, ms: r.ms || Date.now() - t0, ...(r.pieces && r.pieces > 1 ? { pieces: r.pieces } : {}) };
    } catch (e) {
      const err = e as Error & { status?: number };
      const st = typeof err.status === 'number' ? err.status : /not installed|timed out|ECONNREFUSED|exited/i.test(err.message) ? 503 : 502;
      throw new VoiceError(err.message, st);
    }
  }
  // Seconds of audio: exact for WAV, a generous guess for compressed (Opus at 24 kbps is ~3 KB/s).
  const secs = ext === 'wav' ? (wavSeconds(audio) ?? audio.length / WAV_BYTES_PER_S) : audio.length / 3000;
  const long = secs > LONG_S;
  const max = long ? await asrMaxAudioS() : null;
  const pieces = async (why: string) => {
    const w = (ext === 'wav' && wavPcm(audio)) || wavPcm(await toWav(audio, ext));
    if (!w) throw new VoiceError(`Speech recognition failed: ${why}`);
    const cuts = cutPoints(w.pcm, w.rate).length - 1;
    console.log(`voice: ${(w.pcm.length / 2 / w.rate).toFixed(0)} s take in ${cuts} pieces (${why})`);
    return { text: await transcribePieces(w, opts), ms: Date.now() - t0, pieces: cuts };
  };
  // The recogniser says it can't take this much at once (or doesn't say): in pieces from the start.
  if (long && ext === 'wav' && (max === null || secs > max)) return pieces(max === null ? 'no /v1/info' : `over max_audio_s ${max}`);
  let r: Response;
  try {
    r = await granite(audio, baseType(type), ext, Math.round(180_000 + secs * 500), opts);
  } catch (e) {
    if (long && (e as VoiceError).status === 504) return pieces('one request timed out');
    throw e;
  }
  // Granite decodes WebM, Ogg and MP4 itself; if it ever can't, convert to WAV here and try once more.
  if (!r.ok && ext !== 'wav' && r.status < 500) {
    const wav = await toWav(audio, ext).catch(() => null);
    if (wav) r = await granite(wav, 'audio/wav', 'wav', Math.round(180_000 + secs * 500), opts);
  }
  if (!r.ok && long) {
    console.error(`voice: one request for a long take failed (${r.status}): ${(await r.text()).slice(0, 200)}`);
    return pieces(`one request failed (${r.status})`);
  }
  return { text: await graniteText(r), ms: Date.now() - t0 };
}

/** Markdown to something worth hearing: no code, links as their text, no symbols. */
export function speakable(md: string) {
  return md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, (_, c: string) => (c.length > 40 || c.includes('/') ? ' ' : c))
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/(^|\s)\/[\w./-]{8,}/g, ' ')
    .replace(/^\s{0,3}(#{1,6}|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_~>|#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * A reply in parts, so the panel can play the first sentence while the rest is made and downloaded: the first
 * sentence alone (with the next if it's very short), then up to ~220 characters of whole sentences per part.
 */
export function ttsParts(text: string): string[] {
  const clean = speakable(text).slice(0, 1200);
  if (!clean) return [];
  const sentences = clean.split(/(?<=[.!?…]["')\]]*)\s+(?=["'(]?[A-Z0-9])/).filter(Boolean);
  const parts: string[] = [];
  for (const x of sentences) {
    const last = parts.at(-1);
    const room = parts.length === 1 ? (last!.length < 30 ? 120 : 0) : 220;
    if (last !== undefined && last.length + 1 + x.length <= room) parts[parts.length - 1] = `${last} ${x}`;
    else parts.push(x);
  }
  // B1: a long first sentence is cut at a clause, so the first audio is made from that alone.
  return [...firstClause(parts[0]!), ...parts.slice(1)];
}

/** web/browservoicelib.js firstClause, here for the server's parts (test/voicestream.test.ts: they agree). */
export function firstClause(s: string, { minChars = 16, maxChars = 70 } = {}): string[] {
  if (s.length <= maxChars) return [s];
  let at = -1;
  for (const m of s.matchAll(/[,;:\u2014\u2013](?=\s)|\s(?=(?:and|but|so|because|which)\s)/g)) {
    const end = m.index + m[0].length;
    if (end < minChars) continue;
    // The last break that fits; else the first one up to 1.6 times as far (still well short of the sentence).
    if (end <= maxChars || (at < 0 && end <= maxChars * 1.6 && s.length - end >= minChars)) at = end;
    if (end > maxChars) break;
  }
  if (at < 0) return [s];
  const head = s.slice(0, at).trim();
  const rest = s.slice(at).trim();
  return rest ? [head, rest] : [s];
}

// Spoken replies come from Magpie as MP3 (~59 kbps at 22 kHz). When the panel can play it, they're sent as Opus
// at 24 kbps in WebM instead, about half the bytes; ffmpeg makes it from Magpie's WAV. That costs ~50-80 ms a
// sentence, while each saved KB is ~50 ms on a 20 KB/s link. The trade is checked on every reply: if ffmpeg keeps
// costing more than it saves at that speed, MP3 is sent (with a fresh check every 20 replies).
export const REPLY_OPUS_BPS = 24_000;
const MP3_BYTES_PER_S = 7400;
const SLOW_LINK = 20 * 1024;

/**
 * The adaptive check, by itself (test/voice.test.ts). Only clips of OPUS_MIN_S or more are judged: under a second
 * the WebM header and ffmpeg's start-up dominate and the bytes saved are a few hundred whichever way, so one short
 * "OK." on a busy machine (or the first, cold ffmpeg) used to tip every reply after it to MP3. It takes
 * OPUS_MIN_SAMPLES judged clips, averaged, before MP3 wins; then a fresh try every 20 replies.
 */
export const OPUS_MIN_S = 1;
export const OPUS_MIN_SAMPLES = 3;
export function opusCheck() {
  const st = { worth: 1, samples: 0, skipped: 0 };
  return {
    /** Encode this reply as Opus? */
    use: () => st.samples < OPUS_MIN_SAMPLES || st.worth >= 1 || ++st.skipped % 20 === 0,
    /** One encode, measured. */
    note(seconds: number, opusBytes: number, encodeMs: number) {
      if (seconds < OPUS_MIN_S) return;
      const x = opusPayback(seconds, opusBytes, encodeMs);
      st.worth = st.samples ? 0.7 * st.worth + 0.3 * x : x;
      st.samples++;
    },
    get worth() {
      return st.worth;
    },
  };
}
const opusStats = opusCheck();

/** How many times over ffmpeg's time Opus pays back in download time on a 20 KB/s link (below 1: send MP3). */
export function opusPayback(seconds: number, opusBytes: number, encodeMs: number) {
  const savedMs = (1000 * Math.max(0, seconds * MP3_BYTES_PER_S - opusBytes)) / SLOW_LINK;
  return savedMs / Math.max(1, encodeMs);
}

async function encodeOpus(wav: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = execFile('ffmpeg', ['-v', 'error', '-nostdin', '-i', 'pipe:0', '-c:a', 'libopus', '-b:a', String(REPLY_OPUS_BPS), '-application', 'voip', '-f', 'webm', 'pipe:1'], { encoding: 'buffer', maxBuffer: 32 * 1024 * 1024, timeout: 30_000 }, (err, out) => (err ? reject(err) : resolve(out)));
    p.stdin?.on('error', () => {});
    p.stdin?.end(wav);
  });
}

// Magpie is shared by every agent on the machine and loses its process pool ("process pool is not usable", HTTP 422
// until restarted) past ~4 requests at once. Every TTS request this server makes (voice sessions, the panel's
// /api/voice/tts) waits for one of TTS_CONCURRENCY slots (UPA_VOICE_TTS_CONCURRENCY, default 2). Waiters are
// served in order, so reply parts still come out in sequence; one whose caller gave up leaves the queue.
export const TTS_CONCURRENCY = Math.max(1, Number(process.env.UPA_VOICE_TTS_CONCURRENCY ?? 2) || 2);
const slots = { active: 0, waiters: [] as (() => void)[] };

/** What a cancelled TTS request throws: the caller went away, nobody hears about it. */
export class TtsCancelled extends VoiceError {
  constructor() {
    super('cancelled', 499);
  }
}

function ttsSlot(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new TtsCancelled());
  if (slots.active < TTS_CONCURRENCY) {
    slots.active++;
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const go = () => (signal?.removeEventListener('abort', drop), resolve());
    const drop = () => {
      const i = slots.waiters.indexOf(go);
      if (i >= 0) slots.waiters.splice(i, 1);
      reject(new TtsCancelled());
    };
    signal?.addEventListener('abort', drop, { once: true });
    slots.waiters.push(go);
  });
}

function ttsRelease() {
  const next = slots.waiters.shift();
  if (next) next();
  else slots.active--;
}

/** Slots in use and requests waiting, for tests. */
export const ttsLoad = () => ({ active: slots.active, waiting: slots.waiters.length });

const BUSY = 'Speech server is busy';
const OFF = 'Speech server is off';

/** One request to Magpie, in a slot, body read before the slot is given back. Raw failures go to the log only. */
async function magpieOnce(text: string, format: string, voice: string | undefined, signal?: AbortSignal, language?: string): Promise<Speech | { retry: boolean; error: VoiceError }> {
  const svc = service('tts');
  if (!svc) return { retry: false, error: new VoiceError(OFF, 503) };
  const lang = language || svc.language || 'en';
  await ttsSlot(signal);
  try {
    const r = await fetch(svc.url + '/v1/tts', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...authHeaders(svc) },
      body: JSON.stringify({ text, format, language: lang, ...(voice || config.ttsVoice ? { voice: voice || config.ttsVoice } : {}) }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(svc.timeout_ms ?? 60_000)]) : AbortSignal.timeout(svc.timeout_ms ?? 60_000),
    });
    if (r.ok) return { audio: Buffer.from(await r.arrayBuffer()), type: r.headers.get('content-type') ?? 'audio/mpeg' };
    const body = (await r.text().catch(() => '')).slice(0, 500);
    console.error(`tts: Magpie answered ${r.status}: ${body}`);
    // A broken pool (422 "process pool is not usable") doesn't heal by asking again; other 5xx may.
    const pool = r.status === 422 || /process pool/i.test(body);
    return { retry: r.status >= 500 && !pool, error: new VoiceError(r.status === 422 || r.status >= 500 ? BUSY : `Speech server refused the text (${r.status})`, r.status >= 500 || pool ? 503 : 502) };
  } catch (e) {
    if (signal?.aborted) throw new TtsCancelled();
    const timeout = (e as Error).name === 'TimeoutError';
    console.error(`tts: ${svc.label} at ${svc.url} ${timeout ? 'timed out' : `unreachable: ${(e as Error).message}`}`);
    return { retry: !timeout, error: new VoiceError(timeout ? BUSY : OFF, 503) };
  } finally {
    ttsRelease();
  }
}

/**
 * An audio file's part from the speech server (audiorender.ts): WAV, not cached (a long text would only push the
 * replies out of the cache), in a slot like every request. language: the server's language code ("en" by default).
 */
export async function speakWav(text: string, voice: string | undefined, opts: { language?: string; signal?: AbortSignal } = {}): Promise<Buffer> {
  if (config.nativeVoice) {
    try {
      const r = await voiceHost.tts({
        text,
        ...nativeSpeaker(voice),
        language: opts.language || config.nativeVoice.language || 'en',
        signal: opts.signal,
      });
      return r.audio;
    } catch (e) {
      if (opts.signal?.aborted || (e as Error)?.name === 'AbortError') throw new TtsCancelled();
      const err = e as Error & { status?: number };
      throw new VoiceError(err.message, typeof err.status === 'number' ? err.status : 503);
    }
  }
  return (await magpieRetry(text, 'wav', voice, opts.signal, opts.language)).audio;
}

/** The model and voice that speak now (while a new model downloads: the one before). */
const nativeSpeaker = (voice?: string) => {
  const u = nativeUse('tts', config.nativeVoice!, voice || config.nativeVoice!.ttsVoice || '');
  return { model: u.model, voice: u.voice };
};

/** Is a speech server (or local native voice service) set up for text-to-speech? */
export const serverTtsOn = () => !!config.nativeVoice || !!service('tts');

/** Magpie's audio for `text`, retried once after 300 ms (outside the slot) on a network error or a 5xx. */
async function magpieRetry(text: string, format: string, voice: string | undefined, signal?: AbortSignal, language?: string): Promise<Speech> {
  let r = await magpieOnce(text, format, voice, signal, language);
  if ('retry' in r && r.retry) {
    await new Promise((ok) => setTimeout(ok, 300));
    r = await magpieOnce(text, format, voice, signal, language);
  }
  if ('error' in r) throw r.error;
  return r;
}

// The same reply is often wanted more than once: the phone's voice session and a panel reading it aloud, several
// tabs, Repeat. Each (voice, format, text) is made once: a request for one already on its way waits for it, and the
// audio is kept for TTS_CACHE_MS (at most TTS_CACHE_BYTES / TTS_CACHE_ENTRIES, oldest dropped first). A shared
// request is cancelled at Magpie only when everyone waiting for it has gone. Failures aren't kept.
type Speech = { audio: Buffer; type: string };
type Entry = { p: Promise<Speech>; ctl: AbortController; users: number; done: boolean; at: number; bytes: number };
export const TTS_CACHE_MS = 5 * 60_000;
const TTS_CACHE_BYTES = 24 * 1024 * 1024;
const TTS_CACHE_ENTRIES = 200;
const cache = new Map<string, Entry>(); // least recently used first
let cacheBytes = 0;

function uncache(key: string, e: Entry) {
  if (cache.get(key) !== e) return;
  cache.delete(key);
  cacheBytes -= e.bytes;
}

function trimCache() {
  for (const [key, e] of cache) {
    if (cacheBytes <= TTS_CACHE_BYTES && cache.size <= TTS_CACHE_ENTRIES) break;
    if (e.done) uncache(key, e);
  }
}

/** Audio cache stats, and a way to empty it, for tests. */
export const ttsCache = { size: () => cache.size, bytes: () => cacheBytes, clear: () => (cache.clear(), (cacheBytes = 0)) };

function untilAborted<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const off = () => signal.removeEventListener('abort', gone);
    const gone = () => reject(new TtsCancelled());
    signal.addEventListener('abort', gone, { once: true });
    p.then((v) => (off(), resolve(v)), (e) => (off(), reject(e)));
  });
}

async function magpie(text: string, format: string, voice: string | undefined, signal?: AbortSignal, language?: string): Promise<Speech> {
  if (signal?.aborted) throw new TtsCancelled();
  const lang = language || service('tts')?.language || 'en';
  const key = JSON.stringify([voice || config.ttsVoice || '', lang, format, text]);
  let e = cache.get(key);
  if (e?.done && Date.now() - e.at > TTS_CACHE_MS) (uncache(key, e), (e = undefined));
  if (e) {
    cache.delete(key);
    cache.set(key, e);
    if (e.done) return e.p;
  } else {
    const entry: Entry = { p: null!, ctl: new AbortController(), users: 0, done: false, at: 0, bytes: 0 };
    entry.p = magpieRetry(text, format, voice, entry.ctl.signal, lang).then(
      (s) => {
        Object.assign(entry, { done: true, at: Date.now() });
        if (cache.get(key) === entry) ((entry.bytes = s.audio.length), (cacheBytes += entry.bytes), trimCache());
        return s;
      },
      (err) => (uncache(key, entry), Promise.reject(err)),
    );
    entry.p.catch(() => {});
    cache.set(key, (e = entry));
  }
  const shared = e;
  shared.users++;
  try {
    return await (signal ? untilAborted(shared.p, signal) : shared.p);
  } finally {
    if (--shared.users === 0 && !shared.done) (uncache(key, shared), shared.ctl.abort());
  }
}

export type TtsResult = { audio: Buffer; type: string; part: number; parts: number; ttsMs: number; encodeMs: number | null };

/**
 * Speak `text`: all of it (part undefined), or one part of ttsParts(text). format 'opus' asks for WebM/Opus,
 * anything else gets Magpie's MP3. `signal` cancels it, waiting or at Magpie (it throws TtsCancelled).
 */
export const tts = (text: string, voice?: string, opts: TtsOptions = {}): Promise<TtsResult> => (opts.app ? ttsIt(text, voice, opts) : asOwner(() => ttsIt(text, voice, opts)));

type TtsOptions = { part?: number; format?: string; language?: string; signal?: AbortSignal; loopback?: boolean; /** For an app of the SDK (sdkspeech.ts): it waits for the owner. */ app?: boolean };
async function ttsIt(text: string, voice: string | undefined, opts: TtsOptions): Promise<TtsResult> {
  const parts = ttsParts(text);
  if (!parts.length) throw new VoiceError('nothing to say', 400);
  const part = opts.part ?? -1;
  if (part >= parts.length) throw new VoiceError(`no part ${part}: the reply has ${parts.length}`, 400);
  const say = part < 0 ? parts.join(' ') : parts[part]!;
  const n = part < 0 ? 1 : parts.length;
  const t0 = Date.now();
  // V2 Native background voice service: loopback requests get WAV directly (skipping ffmpeg transcode latency),
  // while remote clients (phones over LAN/Tailscale) can still receive compressed Opus when requested.
  if (config.nativeVoice) {
    let wav: Buffer;
    let ttsMs: number;
    try {
      const r = await voiceHost.tts({
        text: say,
        ...nativeSpeaker(voice),
        // Kriya's own pages name no language: they speak the one of the settings, as ever.
        language: opts.language || config.nativeVoice.language || 'en',
        signal: opts.signal,
      });
      wav = r.audio;
      ttsMs = r.ms || Date.now() - t0;
    } catch (e) {
      if (opts.signal?.aborted || (e as Error)?.name === 'AbortError') throw new TtsCancelled();
      const err = e as Error & { status?: number };
      const st = typeof err.status === 'number' ? err.status : /not installed|timed out|ECONNREFUSED|exited/i.test(err.message) ? 503 : 502;
      throw new VoiceError(err.message, st);
    }
    if (opts.format === 'opus' && !opts.loopback && opusStats.use()) {
      const t1 = Date.now();
      const audio = await encodeOpus(wav).catch(() => null);
      if (audio?.length) {
        const encodeMs = Date.now() - t1;
        const seconds = Math.max(0, wav.length - 44) / (24000 * 2);
        opusStats.note(seconds, audio.length, encodeMs);
        return { audio, type: 'audio/webm', part: Math.max(0, part), parts: n, ttsMs, encodeMs };
      }
    }
    return { audio: wav, type: 'audio/wav', part: Math.max(0, part), parts: n, ttsMs, encodeMs: null };
  }
  let opus = opts.format === 'opus';
  if (opus && !opusStats.use()) opus = false;
  if (opus) {
    const wav = (await magpie(say, 'wav', voice, opts.signal, opts.language)).audio;
    const ttsMs = Date.now() - t0;
    const t1 = Date.now();
    const audio = await encodeOpus(wav).catch(() => null);
    if (audio?.length) {
      const encodeMs = Date.now() - t1;
      const seconds = Math.max(0, wav.length - 44) / (22050 * 2);
      opusStats.note(seconds, audio.length, encodeMs);
      return { audio, type: 'audio/webm', part: Math.max(0, part), parts: n, ttsMs, encodeMs };
    }
    // No ffmpeg (or it failed): MP3 it is.
  }
  const r = await magpie(say, 'mp3', voice, opts.signal, opts.language);
  return { audio: r.audio, type: r.type, part: Math.max(0, part), parts: n, ttsMs: Date.now() - t0, encodeMs: null };
}

// VOX1: a SAY line that was broken in the middle of its sentence goes on in the next line; everything else after the line
// is the chat's. Unsure means no: the rest of a reply is never read aloud.
const SENTENCE_END = /[.!?…:。！？।][\s"'”’»)\]*_]*$/;
const GOES_ON = /(?:[,;–—]|\s(?:the|a|an|and|or|but|of|to|for|with|from|your|my|our|its|their|because|than))$/;
const MARKDOWN_BLOCK = /^\s*(?:[-*+•]\s|\d+[.)]\s|#{1,6}\s|[>|]|```|~~~|(?:[-*_]\s*){3,}$)/;
const WRAPPED_AT = 40; // a line shorter than this was not wrapped for its length
const SAY_MORE_LINES = 4;
function sayGoesOn(line: string, next: string | undefined): boolean {
  if (!next?.trim() || MARKDOWN_BLOCK.test(next) || SENTENCE_END.test(line)) return false;
  return GOES_ON.test(line) || (line.length >= WRAPPED_AT && /^\s*\p{Ll}/u.test(next));
}

/** A reply to something spoken starts with "SAY: …": the line to read aloud, and the rest shown in the chat. */
export function splitSay(text: string): { say: string | null; body: string } {
  const m = text.match(/^\s*SAY:\s*(.+?)\s*(?:\n|$)/);
  if (!m) return { say: null, body: text };
  let say = m[1].trim();
  let last = say;
  const rest = text.slice(m[0].length).split('\n');
  // m also takes the blank lines after the line: past one of those nothing is spoken.
  const blank = m[0].slice(m[0].lastIndexOf(m[1]) + m[1].length).split('\n').length > 2;
  for (let i = 0; !blank && i < SAY_MORE_LINES && sayGoesOn(last, rest[0]); i++) say += ` ${(last = rest.shift()!.trim())}`;
  const body = rest.join('\n').trim();
  return { say, body: body || say };
}

/**
 * Low-latency spoken replies: the SAY line of a reply the moment the transcript has the text block that starts with
 * it, instead of after the turn ends (the Stop hook, the transcript's catch-up and the chat post take about a second
 * more). meta: the turn's class so far (inbox.ts turnOrigin()), so the panel applies the same rule (speakrule.js
 * autoRead) as for the chat message. Returns the SAY line, or null when the text has none.
 */
export function earlySay(text: string, meta: Record<string, unknown>): string | null {
  const { say } = splitSay(text);
  if (!say) return null;
  bus.publish({ type: 'say.early', say, meta });
  return say;
}

/** A transcript made elsewhere (the browser's own speech-to-text): the vocabulary's correction pass, as above. */
export async function fixText(text: string): Promise<string> {
  await refreshVocab();
  return fixTranscript(text);
}
