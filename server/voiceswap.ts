// NAT-MODELSAVE1: the voice's slots of modelswap.ts: which model each one wants, which files that is, and which model
// a request uses meanwhile. voice.asr / voice.tts: the background voice on this computer; browser.asr / browser.tts:
// voice in the browser, from this server's mirror (voicemodels.ts).
import { ASR_MODELS, DEFAULT_ASR, modelFiles, PARADEE_VOICES, TTS_MODELS, VAD_MODEL, WHISPER_LANGUAGES } from '../web/browservoicelib.js';
import type { NativeVoiceConfig } from './config.ts';
import * as swap from './modelswap.ts';
import { voiceHost } from './voicehost.ts';
import * as voiceModels from './voicemodels.ts';
import * as voiceRuntime from './voiceruntime.ts';

type Kind = 'asr' | 'tts';
type Info = { repo: string; kind: string; label: string; voices?: Record<string, string> };
type Browser = { asr: string; tts: string; ttsVoice: string; device: string; language: string };
const KINDS: Kind[] = ['asr', 'tts'];
const info = (kind: Kind, id: string) => ((kind === 'asr' ? ASR_MODELS : TTS_MODELS) as Record<string, Info>)[id];
const label = (kind: Kind, id: string) => info(kind, id)?.label ?? id;
const filesOf = (m: Info, device: string) => (modelFiles(m as Parameters<typeof modelFiles>[0], device) as string[]).map((file) => ({ repo: m.repo, file }));

async function fetchAll(files: voiceModels.RepoFile[], kokoro: boolean, onBytes: Parameters<swap.Ops['fetch']>[0], alive: () => boolean, optional = false) {
  await voiceModels.fetchFiles(files, onBytes, alive, optional);
  // Kokoro speaks through eSpeak NG, which isn't shipped (voiceruntime.ts).
  if (kokoro && alive()) await voiceRuntime.ensure();
}

// ---------------------------------------------------------------- voice on this computer

/** What a native slot runs with these settings. files null: not Kriya's to download (audio.cpp has it, or the mirror is off). */
function native(kind: Kind, nv: NativeVoiceConfig): { model: swap.Model; files: voiceModels.RepoFile[] | null } {
  const need = voiceHost.onnxModel(kind, nv[kind], nv.backend);
  const id = need?.id ?? nv[kind];
  const m = info(kind, id);
  const model = { id, label: label(kind, id), ...(kind === 'tts' ? { data: { voice: nv.ttsVoice || '' } } : {}) };
  if (!need || !m || !voiceModels.mirrorOn() || !voiceModels.REVISIONS[m.repo]) return { model, files: null };
  return { model, files: filesOf(m, need.variant) };
}
const here = (n: ReturnType<typeof native>) => !n.files || (voiceModels.filesHere(n.files) && (n.model.id !== 'kokoro' || voiceRuntime.present()));

function nativeOps(kind: Kind, nv: NativeVoiceConfig): { want: swap.Model; ops: swap.Ops } {
  const n = native(kind, nv);
  return {
    want: n.model,
    ops: {
      ready: () => here(n),
      fetch: async (onBytes, alive) => {
        // The first setup downloads the same files in the engine's own process: let it finish, then take what is missing.
        await voiceHost.setupDone();
        // With the small voice detector every listening model uses; alone it holds nothing up (the engine gets it itself).
        const vad = kind === 'asr' ? filesOf(VAD_MODEL as Info, 'wasm') : [];
        if (alive() && n.files) await fetchAll([...n.files, ...vad], n.model.id === 'kokoro', onBytes, alive);
      },
    },
  };
}

/** The models in use, taken before a save changes the settings (then: nativeSaved). */
export const nativeNow = (nv: NativeVoiceConfig | undefined) => (nv ? { asr: native('asr', nv), tts: native('tts', nv) } : null);
export function nativeSaved(nv: NativeVoiceConfig, before: ReturnType<typeof nativeNow>) {
  for (const kind of KINDS) {
    const { want, ops } = nativeOps(kind, nv);
    swap.settle(`voice.${kind}`, want, before && here(before[kind]) ? before[kind].model : null, ops);
  }
}

/** The model a request uses: the one saved, or the one before while that is still on its way. Throws (503) when there is none yet. */
export function nativeUse(kind: Kind, nv: NativeVoiceConfig, voice = ''): { model: string; voice?: string; waitingFor?: string } {
  const r = swap.pending(`voice.${kind}`);
  const say = (v: string | undefined) => (kind === 'tts' ? { voice: v || undefined } : {});
  // 'auto' by name: a running engine keeps the 'auto' it started with, though the language chosen since needs another.
  const want = voiceHost.onnxModel(kind, nv[kind], nv.backend)?.id ?? nv[kind];
  if (!r || r.want.id !== want) return { model: want, ...say(voice) };
  if (r.using) {
    const voices = info(kind, r.using.id)?.voices;
    return { model: r.using.id, waitingFor: r.want.label, ...say(!voice || !voices || voices[voice] ? voice : r.using.data?.voice) };
  }
  if (r.state === 'failed') return { model: want, ...say(voice) }; // nothing else to use: the engine tries, and says why not
  const d = swap.changes(`voice.${kind}`)[0];
  const mb = (n: number) => Math.round(n / 1e6);
  throw Object.assign(new Error(`${r.want.label} is still downloading${d?.bytesTotal ? ` (${mb(d.bytesDone)} of ${mb(d.bytesTotal)} MB)` : ''}. Voice works as soon as it is ready.`), { status: 503 });
}

// ---------------------------------------------------------------- voice in the browser

/** NAT-TINYTTS1: each Paradee voice is a file of its own, so there a voice is what a model is elsewhere. Heart is built in. */
const tiny = (b: Browser) => (b.tts === 'paradee' ? b.ttsVoice || 'heart' : '');
/** 'auto' is the browser's own choice: which models that can be depends on the language only. */
const browserId = (kind: Kind, b: Browser) => (kind === 'tts' ? (tiny(b) ? `paradee:${tiny(b)}` : b.tts) : b.asr === 'auto' ? `auto-${b.language === 'en' || !b.language ? 'en' : 'other'}` : b.asr);
function browserModel(kind: Kind, b: Browser): swap.Model {
  const id = browserId(kind, b);
  const voice = kind === 'tts' && tiny(b);
  if (voice) return { id, label: `Paradee · ${(PARADEE_VOICES as Record<string, { label: string }>)[voice]?.label ?? voice}`, data: { tts: b.tts, ttsVoice: voice } };
  if (kind === 'tts') return { id, label: label('tts', id), data: { tts: b.tts, ttsVoice: b.ttsVoice } };
  return { id, label: b.asr === 'auto' ? `Automatic (${(WHISPER_LANGUAGES as Record<string, string>)[b.language] ?? 'English'})` : label('asr', id), data: { asr: b.asr, language: b.language } };
}
const browserFiles = (kind: Kind, b: Browser, device = b.device) =>
  voiceModels.choiceFiles({ asr: kind === 'asr' ? b.asr || DEFAULT_ASR : '', tts: kind === 'tts' ? b.tts : '', device, language: b.language }).filter((f) => voiceModels.REVISIONS[f.repo]);
function browserOps(kind: Kind, b: Browser, applied: () => void): { want: swap.Model; ops: swap.Ops } {
  const voice = kind === 'tts' && tiny(b);
  if (voice) return { want: browserModel(kind, b), ops: { ready: () => voiceModels.isParadeeVoiceReady(voice), fetch: (onBytes, alive) => voiceModels.downloadParadeeVoice(voice, onBytes, alive), applied } };
  const files = browserFiles(kind, b);
  const kokoro = kind === 'tts' && b.tts === 'kokoro';
  return {
    want: browserModel(kind, b),
    ops: {
      ready: () => !voiceModels.mirrorOn() || (voiceModels.filesHere(files) && (!kokoro || voiceRuntime.present())),
      // A variant a repo doesn't have isn't an error: the browsers use the other one.
      fetch: (onBytes, alive) => fetchAll(files, kokoro, onBytes, alive, true),
      applied,
    },
  };
}
/** What speaks while a Paradee voice is still to come and the model before can't: it is part of Kriya. */
const heart = (b: Browser) => browserModel('tts', { ...b, ttsVoice: 'heart' });
/** Voice in the browser was saved. True: some of it is still to come (then `changed` is called when it is). */
export function browserSaved(b: Browser, old: Browser | null, applied: () => void) {
  for (const kind of KINDS) {
    const key = `browser.${kind}`;
    if (old && browserId(kind, old) === browserId(kind, b) && !swap.pending(key)) continue; // the same model: nothing changes
    const { want, ops } = browserOps(kind, b, applied);
    // The old one, if a browser can still get it here (one device's files are enough).
    const own = (d: string) => browserFiles(kind, old!, d).filter((f) => f.repo !== VAD_MODEL.repo);
    const usable = old && (kind === 'tts' && tiny(old) ? voiceModels.isParadeeVoiceReady(tiny(old)) : ['webgpu', 'wasm'].some((d) => own(d).length > 0 && voiceModels.filesHere(own(d))));
    swap.settle(key, want, usable ? browserModel(kind, old) : kind === 'tts' && tiny(b) ? heart(b) : null, ops);
  }
}
/** The settings the browsers get: the saved ones, with the models before while the new ones are on their way. */
export function browserUse<B extends Browser>(b: B): B {
  const out = { ...b };
  for (const kind of KINDS) {
    const r = swap.pending(`browser.${kind}`);
    if (r?.using?.data && r.want.id === browserId(kind, b)) Object.assign(out, r.using.data);
  }
  return out;
}

// ---------------------------------------------------------------- both

/** At start: go on with what a restart interrupted, and get a chosen Paradee voice that isn't here. */
export function resume(nv: NativeVoiceConfig | null, b: Browser | null, applied: () => void) {
  for (const kind of KINDS) {
    if (swap.pending(`voice.${kind}`)) {
      const o = nv && nativeOps(kind, nv);
      if (o) swap.resume(`voice.${kind}`, o.want.id, o.ops);
      else swap.cancel(`voice.${kind}`);
    }
    if (swap.pending(`browser.${kind}`)) {
      const o = b && browserOps(kind, b, applied);
      if (o) swap.resume(`browser.${kind}`, o.want.id, o.ops);
      else swap.cancel(`browser.${kind}`);
    } else if (b && kind === 'tts' && tiny(b) && !voiceModels.isParadeeVoiceReady(tiny(b))) {
      // Settings from a backup, or a cleared folder: the voice's file isn't here (any more).
      const o = browserOps(kind, b, applied);
      swap.settle(`browser.${kind}`, o.want, heart(b), o.ops);
    }
  }
}
/** Voice left this place ("voice" or "browser"): its unfinished changes are off. */
export const drop = (place: 'voice' | 'browser') => KINDS.forEach((k) => swap.cancel(`${place}.${k}`));
