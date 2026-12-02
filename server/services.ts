import fs from 'node:fs';
import { config } from './config.ts';

// Service endpoints this agent uses (speech, video, vision, a local LLM, …), as the launchpad configured them in Settings →
// Services: UPA_SERVICES_FILE (/run/upa/services.json, read-only, only the services enabled for this agent, with
// their tokens). Re-read when the file changes, so a new address applies without a restart. Without the file (a
// standalone server, tests) the speech services come from UPA_ASR_URL / UPA_TTS_URL; there is no built-in default.

// embedding and image: Kriya One's own registry (oneservices.ts) adds them; service('embedding') gives {url, model, token}.
export type ServiceKind = 'asr' | 'tts' | 'video' | 'vision' | 'llm' | 'embedding' | 'image' | 'other';
export const SERVICE_KINDS: ServiceKind[] = ['asr', 'tts', 'llm', 'embedding', 'image', 'vision', 'video', 'other'];
export type Endpoint = { id: string; kind: ServiceKind; label: string; url: string; token?: string; timeout_ms?: number; health_path: string; default?: boolean; model?: string; models?: string[]; voice?: string; protocol?: AsrProtocol; language?: string };
/** An ASR service's API (asrclient.ts): Kriya's POST /v1/transcribe (the default), or OpenAI's POST /v1/audio/transcriptions. */
export type AsrProtocol = 'kriya' | 'openai';

let cache: { file: string; stamp: string; services: Endpoint[] } | null = null;

/** Every service in the services file; null when there is no file (then the env fallback applies). */
export function all(): Endpoint[] | null {
  const file = process.env.UPA_SERVICES_FILE;
  if (!file) return null;
  let stamp: string;
  try {
    const st = fs.statSync(file);
    stamp = `${st.ino}:${st.mtimeMs}:${st.size}`; // the launchpad replaces the file (a new inode) on every change
  } catch {
    return null;
  }
  if (cache && cache.file === file && cache.stamp === stamp) return cache.services;
  let services: Endpoint[] = [];
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))?.services ?? {};
    services = Object.entries(raw as Record<string, any>)
      .filter(([, s]) => s && typeof s.url === 'string' && /^https?:\/\//.test(s.url))
      .map(([id, s]) => ({
        id,
        kind: s.kind,
        label: String(s.label ?? id),
        url: s.url.replace(/\/+$/, ''),
        ...(typeof s.token === 'string' && s.token ? { token: s.token } : {}),
        ...(Number(s.timeout_ms) > 0 ? { timeout_ms: Number(s.timeout_ms) } : {}),
        health_path: typeof s.health_path === 'string' && s.health_path.startsWith('/') ? s.health_path : '/health',
        ...(s.default === true ? { default: true } : {}),
        // An llm service (the local harness, local.ts): the model it serves.
        ...(typeof s.model === 'string' && s.model ? { model: s.model } : {}),
        // …and every model it offers (Settings → Services, Fetch models), the default one first.
        ...(Array.isArray(s.models) ? { models: s.models.filter((m: unknown) => typeof m === 'string' && m) } : {}),
        // A TTS service's chosen voice (Kriya One's voice picker).
        ...(typeof s.voice === 'string' && s.voice ? { voice: s.voice } : {}),
        // An ASR service's protocol (Kriya's, unless it says openai) and its language hint.
        ...(s.protocol === 'openai' ? { protocol: 'openai' as const } : {}),
        ...(typeof s.language === 'string' && s.language ? { language: s.language } : {}),
      }));
  } catch (e) {
    console.error(`services: ${file} unreadable: ${(e as Error).message}`);
  }
  cache = { file, stamp, services };
  return services;
}

/** The env fallback for the speech services (config.asrUrl / ttsUrl: UPA_ASR_URL / UPA_TTS_URL, tests set them). */
function fromEnv(kind: ServiceKind): Endpoint | null {
  const url = kind === 'asr' ? config.asrUrl : kind === 'tts' ? config.ttsUrl : '';
  return url ? { id: kind, kind, label: kind === 'asr' ? 'speech-to-text' : 'text-to-speech', url, health_path: '/health' } : null;
}

/**
 * The service of a kind this agent uses: the one the launchpad marked default (Settings → Services), else the one whose
 * id is the kind (a file from an older launchpad), else the first of that kind. With a services file that is all (a
 * service turned off there stays off); without one, the env fallback.
 */
export function service(kind: ServiceKind): Endpoint | null {
  const list = all();
  if (!list) return fromEnv(kind);
  return ofKind(kind)[0] ?? null;
}

/** One service by its id (the llm service a local agent chose), or null. */
export const byId = (id: string): Endpoint | null => all()?.find((s) => s.id === id) ?? null;

/** Every service of a kind this agent has, the default first (a tool that switches between them, e.g. vision models). */
export function ofKind(kind: ServiceKind): Endpoint[] {
  const list = all();
  if (!list) return [fromEnv(kind)].filter((s): s is Endpoint => !!s);
  const rank = (s: Endpoint) => (s.default ? 0 : s.id === kind ? 1 : 2);
  return list.filter((s) => s.kind === kind).sort((a, b) => rank(a) - rank(b)); // stable: file order within a rank
}

/** The services for these kinds (one each, as service() picks it), e.g. a tool's manifest "services": ["vision"]. */
export const forKinds = (kinds: string[]) => [...new Set(kinds)].map((k) => service(k as ServiceKind)).filter((s): s is Endpoint => !!s);

/** Every service of these kinds, the default of each first: what a tool that declares them may switch between. */
export const allOfKinds = (kinds: string[]) => [...new Set(kinds)].flatMap((k) => ofKind(k as ServiceKind));

/** Request headers for a service: its bearer token, if it has one. */
export const authHeaders = (s: Endpoint | null): Record<string, string> => (s?.token ? { authorization: `Bearer ${s.token}` } : {});

/** Tests: forget the cached file. */
export const resetServices = () => void (cache = null);
