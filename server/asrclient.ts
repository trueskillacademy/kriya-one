import type { AsrProtocol } from './services.ts';

// The speech-to-text client's two protocols (0.4.8). Kriya's own, POST /v1/transcribe (Granite and the Kriya speech
// servers: multipart file + punctuation, keywords, model, language; answers {text}), and OpenAI's, POST
// /v1/audio/transcriptions (multipart file, model, language, prompt, response_format; answers {text} for json and
// verbose_json, the bare text for text): faster-whisper-server, speaches, vLLM audio models, Groq, OpenAI, and the
// self-hosted speech servers. Every caller builds the Kriya form; postTranscribe() sends it as the
// service speaks and answers as Kriya's server would (a Response with {text}), so the callers don't change.

export type { AsrProtocol };
export type AsrTarget = { url: string; token?: string; model?: string; language?: string; protocol?: AsrProtocol; timeout_ms?: number };

export const KRIYA_PATH = '/v1/transcribe';
export const OPENAI_PATH = '/v1/audio/transcriptions';
export const PROTOCOLS: AsrProtocol[] = ['kriya', 'openai'];
export const PROTOCOL_TEXT: Record<AsrProtocol, string> = { kriya: 'Kriya (POST /v1/transcribe)', openai: 'OpenAI-compatible (POST /v1/audio/transcriptions)' };
/** A language code, as the speech servers take it in `language` (anything else is a model name). */
export const ASR_LANGUAGE = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;
/** OpenAI's prompt is ~224 tokens: the vocabulary's first terms, up to this many characters. */
const PROMPT_MAX = 600;

export const isOpenai = (t: Pick<AsrTarget, 'protocol'> | null | undefined) => t?.protocol === 'openai';
/** An OpenAI base URL may be typed with its /v1 (https://api.groq.com/openai/v1): the paths carry it. */
export const openaiBase = (url: string) => url.replace(/\/+$/, '').replace(/\/v1$/, '');
/** The transcription URL of a service. */
export const asrUrl = (t: AsrTarget) => (isOpenai(t) ? openaiBase(t.url) + OPENAI_PATH : t.url + KRIYA_PATH);
/** The model an OpenAI server is asked for, from the ids GET /v1/models lists: a speech-looking one, else the first. */
export const pickAsrModel = (ids: string[] | null | undefined): string => ids?.find((m) => /whisper|asr|speech|transcri|parakeet|canary|voxtral|stt/i.test(m)) ?? ids?.[0] ?? '';

/** The model and language of a service: `model` may hold a language code (Kriya's servers take that as the model). */
export function modelAndLanguage(t: AsrTarget, formLanguage?: string): { model: string; language: string } {
  const m = t.model ?? '';
  const language = formLanguage || t.language || (ASR_LANGUAGE.test(m) ? m : '');
  return { model: ASR_LANGUAGE.test(m) ? '' : m, language };
}

/** Kriya's `keywords` (a JSON list) → OpenAI's `prompt`: the terms, comma separated, cut at a whole term. */
export function keywordsPrompt(keywords: unknown): string {
  let list: unknown;
  try {
    list = typeof keywords === 'string' ? JSON.parse(keywords) : keywords;
  } catch {
    return '';
  }
  if (!Array.isArray(list)) return '';
  let out = '';
  for (const k of list) {
    if (typeof k !== 'string' || !k.trim()) continue;
    const next = out ? `${out}, ${k.trim()}` : k.trim();
    if (next.length > PROMPT_MAX) break;
    out = next;
  }
  return out;
}

/** Kriya's form → OpenAI's: file, model, language (ISO-639-1: "en-IN" → "en"), prompt, response_format=json. */
export function openaiForm(form: FormData, t: AsrTarget): FormData {
  const out = new FormData();
  const file = form.get('file');
  if (file instanceof Blob) out.set('file', file, (file as File).name || 'speech.wav');
  const str = (k: string) => {
    const v = form.get(k);
    return typeof v === 'string' ? v.trim() : '';
  };
  const { model, language } = modelAndLanguage(t, str('language'));
  if (model) out.set('model', model);
  if (language) out.set('language', language.split('-')[0]!.toLowerCase());
  const prompt = str('prompt') || keywordsPrompt(str('keywords'));
  if (prompt) out.set('prompt', prompt);
  out.set('response_format', 'json');
  return out;
}

/** The text of a transcription answer: {text} (json, verbose_json, Kriya's) or the bare text; null when none. */
export function answerText(body: string, contentType = ''): string | null {
  const t = body.trim();
  if (/json/i.test(contentType) || t.startsWith('{')) {
    try {
      const j = JSON.parse(t) as { text?: unknown; segments?: { text?: unknown }[] };
      if (typeof j?.text === 'string') return j.text;
      if (Array.isArray(j?.segments)) return j.segments.map((s) => (typeof s?.text === 'string' ? s.text.trim() : '')).filter(Boolean).join(' ');
      return null;
    } catch {
      if (/json/i.test(contentType)) return null;
    }
  }
  return /^text\/plain/i.test(contentType) && !t.startsWith('<') ? t : null;
}

const authOf = (t: AsrTarget): Record<string, string> => (t.token ? { authorization: `Bearer ${t.token}` } : {});

/**
 * POST a Kriya transcription form to the service, in its protocol. Kriya's: as is (the service's language hint when
 * the form has none). OpenAI's: mapped (openaiForm), and a good answer comes back as Kriya's JSON {text}; a
 * failed one as the server sent it. Network errors and timeouts throw, as fetch does.
 */
export async function postTranscribe(t: AsrTarget, form: FormData, init: { signal?: AbortSignal; headers?: Record<string, string> } = {}): Promise<Response> {
  const headers = { ...authOf(t), ...(init.headers ?? {}) };
  if (!isOpenai(t)) {
    if (!form.has('language') && t.language) form.set('language', t.language);
    return fetch(asrUrl(t), { method: 'POST', body: form, headers, signal: init.signal });
  }
  const r = await fetch(asrUrl(t), { method: 'POST', body: openaiForm(form, t), headers, signal: init.signal });
  if (!r.ok) return r;
  const body = await r.text();
  const text = answerText(body, r.headers.get('content-type') ?? '');
  if (text === null) return new Response(JSON.stringify({ detail: 'the OpenAI-compatible server answered without a transcript (no "text")' }), { status: 502, headers: { 'content-type': 'application/json' } });
  return new Response(JSON.stringify({ text: text.trim() }), { status: 200, headers: { 'content-type': 'application/json' } });
}
