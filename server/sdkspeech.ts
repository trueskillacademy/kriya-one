import { config } from './config.ts';
import { SdkError, type App } from './sdkkeys.ts';
import * as voice from './voice.ts';
import { decodeTo16k, encodeWav } from './voicedaemon/wav.ts';
import { voiceHost } from './voicehost.ts';
import { nativeUse } from './voiceswap.ts';
// @ts-ignore plain JS
import { ASR_MODELS, TTS_MODELS } from '../web/browservoicelib.js';

// Listen and speak for the apps of the Kriya SDK (sdk.ts), over Kriya's own speech code (voice.ts).
//
//   - Fair: one app request at a time, the apps in turn, a short line for each; and only while Kriya is not hearing or
//     speaking for the owner. Pieces are short, so the owner waits for one of them at most.
//   - The language of the request is honoured or refused, never swapped: a model that doesn't know it says so.
//   - An app is told plain words, never an engine's own error (addresses, paths); its recordings are not kept.

export const MAX_SECONDS = 60;
export const MAX_TEXT = 1200; // what voice.ts speaks in one go
/** A minute of 48 kHz stereo WAV. */
export const MAX_AUDIO = 12 * 1024 * 1024;
const MAX_COMPRESSED = 2 * 1024 * 1024;
const LINE = 4;
const RUN_MS = 60_000;

// ---------------------------------------------------------------- whose turn it is

type Job = { run: () => Promise<void>; drop: () => void };
const lines = new Map<string, Job[]>(); // the app served longest ago first
const counts = new Map<string, number>();
let running = false;

async function serve() {
  if (running) return;
  running = true;
  try {
    for (;;) {
      await voice.ownerQuiet();
      const next = [...lines].find(([, l]) => l.length);
      if (!next) return;
      const [id, l] = next;
      lines.delete(id); // to the end of the round
      const job = l.shift()!;
      if (l.length) lines.set(id, l);
      await job.run();
    }
  } finally {
    running = false;
  }
}

// The first recording after a while waits for the speech model to load (seconds). An app that may listen is likely to speak
// soon: when it connects, a moment of silence goes through Kriya's own engine, so that the model is there. It waits its turn
// like an app's request; a phrase said meanwhile comes right after it. A speech server on the network is not sent anything.
const LOADED_MS = 60_000; // the engine puts the model away after two minutes without work (voicedaemon/runtime.ts)
const WARM: App = { id: '', name: 'Kriya' } as App;
let warming = false;
let heardAt = 0;
export function warm() {
  if (!config.nativeVoice || warming || Date.now() - heardAt < LOADED_MS) return;
  warming = true;
  void (async () => {
    if (!(await available()).listen) return;
    await turn(WARM, new AbortController().signal, (signal) => voice.transcribe(encodeWav(new Float32Array(8000), 16_000), 'audio/wav', { app: true, signal }));
    heardAt = Date.now();
  })()
    .catch(() => {}) // the app's own request says what is wrong
    .finally(() => (warming = false));
}

/** Runs `f` when it is this app's turn. The signal takes it out of the line, or ends it. */
function turn<T>(app: App, signal: AbortSignal, f: (s: AbortSignal) => Promise<T>): Promise<T> {
  const n = counts.get(app.id) ?? 0;
  if (n >= LINE) return Promise.reject(new SdkError('busy', `“${app.name}” sent too much at once. Wait for an answer, then send the next.`));
  if (signal.aborted) return Promise.reject(new SdkError('busy', 'Cancelled.'));
  counts.set(app.id, n + 1);
  return new Promise<T>((ok, no) => {
    const over = () => {
      signal.removeEventListener('abort', gone);
      const c = (counts.get(app.id) ?? 1) - 1;
      if (c > 0) counts.set(app.id, c);
      else counts.delete(app.id);
    };
    const job: Job = {
      run: async () => {
        const s = AbortSignal.any([signal, AbortSignal.timeout(RUN_MS)]);
        const end = new Promise<never>((_, bad) => s.addEventListener('abort', () => bad(s.reason), { once: true }));
        end.catch(() => {});
        await Promise.race([f(s), end]).then(ok, no); // an engine that ignores the signal doesn't hold up the others
        over();
      },
      drop: () => (over(), no(new SdkError('busy', 'Cancelled.'))),
    };
    const gone = () => {
      const l = lines.get(app.id);
      const i = l?.indexOf(job) ?? -1;
      if (i < 0) return; // it runs: its own signal ends it
      l!.splice(i, 1);
      if (!l!.length) lines.delete(app.id);
      job.drop();
    };
    signal.addEventListener('abort', gone, { once: true });
    if (!lines.has(app.id)) lines.set(app.id, []);
    lines.get(app.id)!.push(job);
    void serve();
  });
}

// ---------------------------------------------------------------- languages

const nameOf = (lang: string) => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(lang) ?? lang;
  } catch {
    return lang;
  }
};
/** "hi", "en-IN" → "hi", "en"; empty: Kriya's own. */
function langOf(v: unknown): string {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v !== 'string' || !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/i.test(v)) throw new SdkError('bad_request', 'lang is a language code, like “en” or “hi”.');
  return v.split('-')[0]!.toLowerCase();
}

/** Supertonic 3's (voicedaemon/drivers.ts SUPERTONIC_LANGS; test/sdkvoice.test.ts: they agree). */
export const SPEAKS_MANY = new Set(['en', 'ko', 'ja', 'ar', 'bg', 'cs', 'da', 'de', 'el', 'es', 'et', 'fi', 'fr', 'hi', 'hr', 'hu', 'id', 'it', 'lt', 'lv', 'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sv', 'tr', 'uk', 'vi']);
/** The built-in engine: does the model in use know the language? Only what is known for sure counts. */
function knows(kind: 'asr' | 'tts', lang: string, v?: string) {
  const nv = config.nativeVoice!;
  if (lang === 'en') return;
  const id = nativeUse(kind, nv, v || nv.ttsVoice || '').model;
  const onnx = voiceHost.onnxModel(kind, id, nv.backend) !== null;
  const ok = kind === 'asr' ? (onnx ? (ASR_MODELS as Record<string, { languages?: unknown }>)[id]?.languages === 'many' && nameOf(lang) !== lang : false) : onnx && id === 'supertonic-3' && SPEAKS_MANY.has(lang);
  if (ok) return;
  const label = ((kind === 'asr' ? ASR_MODELS : TTS_MODELS) as Record<string, { label?: string }>)[id]?.label ?? 'The model in use';
  throw new SdkError('not_ready', `${label} does not ${kind === 'asr' ? 'understand' : 'speak'} ${nameOf(lang)}. Choose a ${kind === 'asr' ? 'listening' : 'speaking'} model that does in Kriya’s Settings, under Voice.`);
}

// ---------------------------------------------------------------- the two calls

const OFF = { asr: 'Speech to text is not set up for apps. Choose a voice engine that runs on this computer, or a speech server, in Kriya’s Settings under Voice.', tts: 'Speaking is not set up for apps. Choose a voice engine that runs on this computer, or a speech server, in Kriya’s Settings under Voice.' };

/** Is there an engine behind it? Voice that runs in Kriya's own window is of no use to an app. */
export async function available(): Promise<{ listen: boolean; speak: boolean }> {
  if (!config.nativeVoice && config.browserVoice) return { listen: false, speak: false };
  const s = await voice.voiceStatus().catch(() => null);
  const down = (s as { fallback?: { down?: { asr?: boolean; tts?: boolean } } } | null)?.fallback?.down;
  return { listen: s?.asr === true && !down?.asr, speak: s?.tts === true && !down?.tts };
}

function told(e: unknown, signal: AbortSignal): SdkError {
  if (e instanceof SdkError) return e;
  if (signal.aborted) return new SdkError('busy', 'Cancelled.');
  const err = e as Error & { status?: number };
  if (err.status === 400) return new SdkError('bad_request', 'Kriya could not use what was sent.');
  if (err.name === 'TimeoutError' || err.name === 'AbortError' || err.status === 499) return new SdkError('busy', 'It took too long. Try again.');
  console.error(`sdk: speech failed (${err.name}, ${err.status ?? 'no status'})`);
  return new SdkError('not_ready', 'Kriya’s speech engine did not answer. See Voice in Kriya’s Settings.');
}

export async function listen(app: App, a: { body: Buffer; type: string; lang?: unknown }, signal: AbortSignal): Promise<{ text: string; lang: string; ms: number }> {
  const asked = langOf(a.lang);
  const ext = voice.audioExt(a.type);
  if (!ext) throw new SdkError('bad_request', 'Send a recording as audio/wav.');
  if (!a.body.length) throw new SdkError('bad_request', 'The recording is empty.');
  if (a.body.length > (ext === 'wav' ? MAX_AUDIO : MAX_COMPRESSED)) throw new SdkError('too_large', `Send at most ${MAX_SECONDS} seconds at a time.`);
  if (!config.nativeVoice && config.browserVoice) throw new SdkError('not_ready', OFF.asr);
  const t0 = Date.now();
  try {
    return await turn(app, signal, async (s) => {
      // Always the same plain WAV from here on: any WAV works, and other kinds where ffmpeg is there.
      const pcm = await decodeTo16k(a.body, a.type).catch(() => {
        throw new SdkError('bad_request', ext === 'wav' ? 'This is not a WAV recording Kriya can read.' : 'Kriya could not read this recording. Send it as WAV.');
      });
      if (pcm.length > MAX_SECONDS * 16_000 * 1.01) throw new SdkError('too_large', `Send at most ${MAX_SECONDS} seconds at a time.`);
      const lang = asked || langOf(config.nativeVoice?.language) || (config.nativeVoice ? 'en' : '');
      if (config.nativeVoice && lang) knows('asr', lang);
      const r = await voice.transcribe(encodeWav(pcm, 16_000), 'audio/wav', { language: asked || undefined, app: true, signal: s });
      heardAt = Date.now();
      return { text: r.text, lang, ms: Date.now() - t0 };
    });
  } catch (e) {
    throw told(e, signal);
  }
}

export async function speak(app: App, b: { text?: unknown; lang?: unknown; voice?: unknown } | null, signal: AbortSignal): Promise<{ audio: Buffer; type: string }> {
  const text = typeof b?.text === 'string' ? b.text.trim() : '';
  if (!text) throw new SdkError('bad_request', 'Send the text to speak.');
  if (text.length > MAX_TEXT) throw new SdkError('too_large', `Send at most ${MAX_TEXT} characters at a time.`);
  const asked = langOf(b?.lang);
  const v = b?.voice;
  if (v !== undefined && v !== null && (typeof v !== 'string' || !/^[\w .:-]{0,80}$/.test(v))) throw new SdkError('bad_request', 'voice is the name of a voice.');
  if (!voice.serverTtsOn()) throw new SdkError('not_ready', OFF.tts);
  try {
    return await turn(app, signal, async (s) => {
      if (config.nativeVoice) knows('tts', asked || langOf(config.nativeVoice.language) || 'en', (v as string) || undefined);
      const r = await voice.tts(text, (v as string) || undefined, { language: asked || undefined, app: true, signal: s });
      return { audio: r.audio, type: r.type };
    });
  } catch (e) {
    throw told(e, signal);
  }
}

/** Tests only. */
export const _test = { reset: () => (lines.clear(), counts.clear(), (heardAt = 0)) };
