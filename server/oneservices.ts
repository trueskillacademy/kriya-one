import type http from 'node:http';
import { ASR_LANGUAGE, answerText, OPENAI_PATH, openaiBase, openaiForm, pickAsrModel, PROTOCOL_TEXT, PROTOCOLS, type AsrProtocol } from './asrclient.ts';
import * as swap from './modelswap.ts';
import { registerOneSetting } from './onesettingsreg.ts';
import { SERVICE_KINDS, type ServiceKind } from './services.ts';

// Kriya One's own service registry (item 5, docs/kriya-one/SERVICES.md): the speech servers, local models (llm),
// embeddings, image generation and anything else this assistant talks to, kept in $UPA_HOME/.one/registry.json (the
// server's own file, 0600; tokens stay there and in the generated services file, never in a view or a verb's answer).
// one.ts's applyVoice() turns it into .one/services.json (the launchpad's format, which server/services.ts reads
// through UPA_SERVICES_FILE) and firewall.json. The user adds a service in Settings → Models & services, or the
// assistant does with service_add ("the TTS runs at 10.0.0.20:8178, set it up"), after the user's approval.
// Every service is probed when it is added (what it is, which API it speaks, its models and voices) and checked every
// five minutes while it is on (speech services only while voice uses them); the result shows in Settings, and is not
// told to the assistant (0.4.5, N4). The validation and the models parsing are the launchpad's
// (launchpad/server/services.ts), copied: the shapes differ and the agent image doesn't import from the launchpad.

export type Kind = ServiceKind;
export const KINDS = SERVICE_KINDS;
export type Check = { ok: boolean; ms: number; at: string; error?: string };
export type Api = 'anthropic' | 'openai';
/** EN1: which APIs an llm endpoint answered (probe): Anthropic Messages, OpenAI Chat Completions, OpenAI Responses. */
export type Apis = { anthropic: boolean; openai: boolean; responses: boolean | null };
/** EN1: the API style the user says it has (My models → Add model), used until a probe answers. */
export type ApiStyle = 'openai' | 'anthropic' | 'both';
export const API_STYLES: ApiStyle[] = ['openai', 'anthropic', 'both'];
export interface Entry {
  id: string;
  kind: Kind;
  label: string;
  /** The URL as this server calls it (localhost → the host inside the container: one.ts effectiveUrl). */
  url: string;
  /** As the user (or the assistant) typed it. */
  typed: string;
  token?: string;
  /** asr: the language/model; llm and embedding: the model it serves (local.ts asks for it). */
  model?: string;
  /** Every model the endpoint listed when last fetched. */
  models?: string[];
  /** tts: the voice. */
  voice?: string;
  default: boolean;
  enabled: boolean;
  health_path: string;
  addedBy: 'user' | 'agent';
  addedAt: string;
  lastCheck?: Check;
  /** llm: the API it answered on (only anthropic can run the local harness). */
  api?: Api;
  /** llm (EN1): every API it answered on (the open-source engines' harnesses need one of them). */
  apis?: Apis;
  /** llm (EN1): the API style the user gave (until a probe says). */
  apiStyle?: ApiStyle;
  /** asr: Kriya's POST /v1/transcribe (none said: that) or OpenAI's POST /v1/audio/transcriptions (asrclient.ts). */
  protocol?: AsrProtocol;
  /** asr / tts: the language hint (en, hi, en-IN, …; omitted for auto-detect). */
  language?: string;
  /** asr / tts: the language codes the service advertised (from /v1/voices or /v1/models). */
  languages?: string[];
  /** llm: the context window, when the endpoint says. */
  context?: number;
  /** llm (NAT-SHELL1): the model sees images, when the endpoint (or the user) says; absent: unknown (treated as no). */
  vision?: boolean;
  /** embedding: the vector size. */
  dims?: number;
}
interface Reg {
  version: 1;
  services: Entry[];
  /** one.json's voice servers became entries (once). */
  migrated?: boolean;
}
type Voice = { url: string; typed: string; token?: string; voice?: string };
export type Deps = {
  read: <T>(name: string) => T | null;
  write: (name: string, data: unknown) => void;
  /** one.ts effectiveUrl: the URL as this server must call it. */
  effectiveUrl?: (typed: string) => string;
  /** one.ts applyVoice: write services.json and firewall.json again. */
  apply?: () => void;
  /** Does the container need a restart to let these through its firewall? */
  restart?: () => boolean;
  /** Does the firewall the container started with close this (effective) URL? (a probe then says so, not "nothing listens") */
  closed?: (url: string) => boolean;
  /** one.json's voice servers, for the migration. */
  oldVoice?: () => { asr: Voice | null; tts: Voice | null } | null;
  /**
   * Why the speech services (asr, tts) are not used now, e.g. 'voice is set to “In this browser”'; null while voice
   * uses them. Such an entry is not health-checked (its firewall port is closed then) and shows this instead of "down".
   */
  speechUnused?: () => string | null;
  /** The health check's period (ms); 0: none. Default KRIYA_ONE_HEALTH_MS or 5 minutes. */
  healthMs?: number;
  /** Remove one of the server's own files (NAT-MIG2: services-import.json once imported). */
  remove?: (name: string) => void;
};

export class ServiceError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const FILE = 'registry.json';
/** NAT-MIG2: an old services.json handed over while the server was stopped (kriya-native.sh import-services). */
export const IMPORT_FILE = 'services-import.json';
const ID_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/;
const TOKEN_RE = /^[\x21-\x7e]{1,4096}$/;
const PATH_RE = /^(\/[A-Za-z0-9._~!$&'()*+,;=:@%-]*)*$/;
const VOICE_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._:/()+'-]{0,79}$/u;
const CALL_MS = 5_000;
const AUDIO_MS = 30_000;
export const CONTEXT_MIN = 32_768;
export const NEEDS_ANTHROPIC = 'needs an Anthropic-compatible endpoint (POST /v1/messages): Ollama ≥ 0.14, llama.cpp llama-server, vLLM, or a LiteLLM proxy in front of it';
export const NEEDS_TOKEN = 'the server asks for a token: add its token in Settings → Models & services';
export const LABELS: Record<Kind, string> = { asr: 'speech-to-text', tts: 'text-to-speech', llm: 'language model', embedding: 'embeddings', image: 'image generation', vision: 'vision', video: 'video', other: 'service' };

let deps: Deps | null = null;
let reg: Reg = { version: 1, services: [] };
let timer: NodeJS.Timeout | null = null;
/** URLs the user typed in the panel (Check or Add) lately: the assistant may add those without asking again. */
const typedByUser = new Map<string, number>();

const d = (): Deps => {
  if (!deps) throw new Error('oneservices: init() first');
  return deps;
};
const listeners: (() => void)[] = [];
/** Called after every change to the registry is saved. */
export const onChange = (fn: () => void) => void listeners.push(fn);
const save = () => {
  d().write(FILE, reg);
  for (const fn of listeners) fn();
};
const now = () => new Date().toISOString();
const eff = (typed: string) => (d().effectiveUrl ?? ((t: string) => new URL(t).toString().replace(/\/+$/, '')))(typed);

// ---------------------------------------------------------------- boot

export function init(x: Deps) {
  deps = x;
  const saved = x.read<Reg>(FILE);
  reg = { version: 1, services: [], ...(saved && Array.isArray(saved.services) ? { services: saved.services.filter((s) => s && ID_RE.test(s.id) && KINDS.includes(s.kind) && typeof s.url === 'string'), migrated: saved.migrated === true } : {}) };
  migrate();
  for (const e of reg.services) registerFor(e);
  // NAT-MIG2: a services.json from before (a move to 0.5 copied it next to an empty registry), or one handed to
  // `kriya-native import-services` while the server was stopped (services-import.json): its services join the
  // registry before one.ts writes services.json again from the registry (which used to reset it to {}).
  booting = true;
  try {
    for (const name of [IMPORT_FILE, 'services.json']) {
      const old = x.read<unknown>(name);
      if (!old) continue;
      const r = importServices(old);
      if (r.added.length || r.skipped.length) console.log(`services: imported from ${name}: ${r.added.length ? `added ${r.added.join(', ')}` : 'nothing new'}${r.skipped.length ? `; skipped ${r.skipped.map((k) => `${k.id} (${k.why})`).join(', ')}` : ''}`);
      if (name === IMPORT_FILE) x.remove?.(IMPORT_FILE);
    }
  } finally {
    booting = false;
  }
  save();
  startHealth(x.healthMs ?? (Number(process.env.KRIYA_ONE_HEALTH_MS) || 5 * 60_000));
}

/** one.json's voice servers (before the registry) become the default asr and tts entries, once. */
function migrate() {
  if (reg.migrated) return;
  const v = d().oldVoice?.();
  for (const kind of ['asr', 'tts'] as const) {
    const o = v?.[kind];
    if (!o?.url || reg.services.some((s) => s.kind === kind && s.url === o.url)) continue;
    const e: Entry = { id: freeId(kind), kind, label: LABELS[kind], url: o.url, typed: o.typed || o.url, ...(o.token ? { token: o.token } : {}), ...(o.voice ? { voice: o.voice } : {}), default: !reg.services.some((s) => s.kind === kind && s.default), enabled: true, health_path: '/health', addedBy: 'user', addedAt: now() };
    reg.services.push(e);
  }
  reg.migrated = true;
}

export function startHealth(ms: number) {
  if (timer) clearInterval(timer);
  timer = null;
  if (ms <= 0) return;
  const run = () => void checkAll().catch((e) => console.error(`services: health: ${(e as Error).message}`));
  (timer = setInterval(run, ms)).unref();
  // Once soon after start too: a restart that opened the firewall for a service shows it up, not the last "down".
  if (ms > 20_000) setTimeout(run, 20_000).unref();
}
export const stop = () => startHealth(0);

// ---------------------------------------------------------------- reading

export const list = (): Entry[] => reg.services;
export const get = (id: string): Entry | null => reg.services.find((s) => s.id === id) ?? null;
const must = (id: string) => {
  const e = get(id);
  if (!e) throw new ServiceError(`no service ${id}`, 404);
  return e;
};
/** The default service of a kind (the first of it when none is marked), enabled or not. */
export const defaultOf = (kind: Kind): Entry | null => reg.services.find((s) => s.kind === kind && s.default) ?? reg.services.find((s) => s.kind === kind) ?? null;
/** The llm services that can run the local harness: on, and answering Anthropic's Messages API. */
export const anthropicLlms = (): Entry[] => reg.services.filter((s) => s.kind === 'llm' && s.enabled && s.api === 'anthropic');

/** Why this entry is not used now (a speech service while voice runs in the browser or is off), else null. */
export const unusedWhy = (e: Pick<Entry, 'kind'>): string | null => ((e.kind === 'asr' || e.kind === 'tts') && d().speechUnused?.()) || null;

// NAT-MODELSAVE1: Kriya can't download a model for a service, but it can see that the server doesn't have it (yet):
// the model before stays in use then (modelswap.ts), and it is asked again now and then, and on "Try again".
const slot = (id: string) => `service.${id}`;
/** The model requests use: the chosen one, or the one before while the server doesn't have it yet. */
export const modelNow = (e: Entry): string => {
  const r = swap.pending(slot(e.id));
  return (r?.using && r.want.id === e.model ? r.using.id : e.model) ?? '';
};
/** Does the server have this model? Its list, else (a list may be partial) a one-word request. Can't tell: true. */
async function hasModel(e: Entry, model: string): Promise<boolean> {
  const headers = headersFor(e.token, { 'anthropic-version': '2023-06-01', 'content-type': 'application/json' });
  const ids = await call(e.url, e.typed, '/v1/models', { headers }).then((a) => (ok2(a) ? parseModels(a.json) : null));
  const bare = (m: string) => m.replace(/:latest$/, ''); // Ollama lists "name:latest"
  if (!ids || ids.some((m) => bare(m) === bare(model))) return true;
  const [p, body] = e.kind === 'embedding' ? ['/v1/embeddings', { model, input: 'ok' }] : ['/v1/chat/completions', { model, max_tokens: 1, messages: [{ role: 'user', content: 'ok' }] }];
  const a = await call(openaiBase(e.url), e.typed, p, { method: 'POST', headers, body: JSON.stringify(body), ms: 60_000 });
  return a.status !== 400 && a.status !== 404;
}
const opsFor = (id: string, model: string, there: boolean): swap.Ops => ({
  ready: () => there,
  fetch: async (onBytes) => {
    const e = must(id);
    onBytes(0, null, `Asking ${e.label}…`);
    if (await hasModel(e, model)) return;
    throw Object.assign(new Error(`${e.label} doesn’t list ${model}`), { shown: { title: `${e.label} doesn’t have ${model} yet`, hint: `Add it on that server${e.models?.some((m) => m.includes(':')) ? ` (Ollama: ollama pull ${model})` : ''}, then try again.` } });
  },
  applied: () => changed(),
});
/** A service's model was saved: is it there? `before`: the model in use until now. */
async function settleModel(id: string, before: string) {
  const e = get(id);
  if (!e || (e.kind !== 'llm' && e.kind !== 'embedding')) return;
  if (!e.model || !before || before === e.model) {
    if (swap.pending(slot(id)) && swap.pending(slot(id))!.want.id !== e.model) swap.cancel(slot(id)), changed();
    return;
  }
  const model = e.model;
  const there = await hasModel(e, model);
  if (get(id)?.model !== model) return; // chosen again meanwhile
  swap.settle(slot(id), { id: model, label: model }, { id: before, label: before }, opsFor(id, model, there));
  changed();
}
/** At start (one.ts), once the registry is read. */
export function resumeModels() {
  for (const key of swap.keys().filter((k) => k.startsWith('service.'))) {
    const e = get(key.slice('service.'.length));
    swap.resume(key, e?.model ?? null, opsFor(e?.id ?? '', e?.model ?? '', false));
  }
}

export const entryView = (s: Entry) => {
  const { token, ...rest } = s;
  const unused = unusedWhy(s);
  const waiting = swap.pending(slot(s.id));
  return { ...rest, hasToken: !!token, ...(waiting ? { modelInUse: modelNow(s) } : {}), ...(unused ? { unused } : {}), ...(s.kind === 'llm' ? { engineReady: s.enabled && s.api === 'anthropic', ...(s.context && s.context < CONTEXT_MIN ? { warning: `its context is ${s.context} tokens: Claude Code’s prompt and tools need about 32k` } : {}) } : {}) };
};
export const view = () => reg.services.map(entryView);

/** The services file (the launchpad's format, server/services.ts reads it): the enabled entries; speech ones only when voice is on servers. */
export function servicesJson(voiceServers: boolean): { services: Record<string, unknown> } {
  const services: Record<string, unknown> = {};
  for (const s of reg.services) {
    if (!s.enabled || ((s.kind === 'asr' || s.kind === 'tts') && !voiceServers)) continue;
    services[s.id] = { kind: s.kind, label: s.label, url: s.url, health_path: s.health_path, ...(s.kind === 'asr' && s.protocol === 'openai' ? { protocol: 'openai' } : {}), ...((s.kind === 'asr' || s.kind === 'tts') && s.language ? { language: s.language } : {}), ...(s.token ? { token: s.token } : {}), ...(s.default ? { default: true } : {}), ...(modelNow(s) ? { model: modelNow(s) } : {}), ...(s.models?.length ? { models: modelNow(s) ? [modelNow(s), ...s.models.filter((m) => m !== modelNow(s))] : s.models } : {}), ...(s.voice ? { voice: s.voice } : {}) };
  }
  return { services };
}
/** The URLs in that file (what the firewall must let through). */
export const urls = (voiceServers: boolean) => Object.values(servicesJson(voiceServers).services).map((s) => (s as { url: string }).url);

// ---------------------------------------------------------------- checking input

/** An address as people say it: a URL, or host:port (http:// then). */
export function normalizeUrl(raw: unknown): { typed: string; url: string } {
  let typed = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!typed) throw new ServiceError('give the service’s address, e.g. http://10.0.0.20:8178');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(typed)) typed = `http://${typed}`;
  let url: string;
  try {
    if (!/^https?:\/\//i.test(typed)) throw new Error();
    const u = new URL(typed);
    if (!u.hostname || u.username || u.password || u.search || u.hash) throw new Error();
    url = eff(typed);
  } catch {
    throw new ServiceError(`“${String(raw).slice(0, 80)}” is not an http:// or https:// address (or host:port)`);
  }
  return { typed, url };
}
function checkLine(v: unknown, what: string, max: number): string {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  if (s.length > max) throw new ServiceError(`the ${what} is at most ${max} characters`);
  if (/[\u0000-\u001f\u007f<>]/.test(s)) throw new ServiceError(`the ${what} has characters it cannot use`);
  return s;
}
export function checkModel(raw: unknown): string {
  const m = String(raw ?? '').trim();
  if (m && !MODEL_RE.test(m)) throw new ServiceError(`“${m.slice(0, 80)}” is not a model name (letters, digits and . _ : / @ + -)`);
  return m;
}
function checkVoice(raw: unknown): string {
  const v = String(raw ?? '').trim();
  if (v && !VOICE_RE.test(v)) throw new ServiceError(`“${v.slice(0, 80)}” is not a voice name`);
  return v;
}
export function checkProtocol(raw: unknown): AsrProtocol | undefined {
  if (raw === undefined || raw === null || raw === '' || raw === 'auto') return undefined;
  if (!PROTOCOLS.includes(raw as AsrProtocol)) throw new ServiceError(`the protocol is kriya (${PROTOCOL_TEXT.kriya}) or openai (${PROTOCOL_TEXT.openai})`);
  return raw as AsrProtocol;
}
function checkLanguage(raw: unknown): string {
  const l = String(raw ?? '').trim();
  if (l && !ASR_LANGUAGE.test(l)) throw new ServiceError(`“${l.slice(0, 40)}” is not a language code (en, hi, en-IN)`);
  return l;
}
function checkKind(raw: unknown): Kind {
  if (!KINDS.includes(raw as Kind)) throw new ServiceError(`the kind is one of ${KINDS.join(', ')}`);
  return raw as Kind;
}
export function checkToken(raw: unknown): string | undefined {
  const t = String(raw ?? '').trim();
  if (!t) return undefined;
  if (!TOKEN_RE.test(t)) throw new ServiceError('the token is up to 4096 printable characters without spaces');
  return t;
}
const freeId = (kind: Kind) => {
  if (!reg.services.some((s) => s.id === kind)) return kind;
  for (let i = 2; ; i++) if (!reg.services.some((s) => s.id === `${kind}-${i}`)) return `${kind}-${i}`;
};

// ---------------------------------------------------------------- changing

export type Input = { apiStyle?: unknown; id?: unknown; url?: unknown; kind?: unknown; label?: unknown; token?: unknown; model?: unknown; models?: unknown; voice?: unknown; default?: unknown; enabled?: unknown; health_path?: unknown; protocol?: unknown; language?: unknown; vision?: unknown };
type Found = Partial<Pick<Entry, 'api' | 'apis' | 'context' | 'vision' | 'dims' | 'models' | 'model' | 'voice' | 'protocol' | 'languages' | 'lastCheck'>>;

/**
 * Add a service, or change one (`id`; or the same address and kind). `token` only from the panel: left out keeps the
 * saved one, empty clears it. The first of a kind is its default. `found`: what a probe learnt.
 */
export function upsert(raw: Input, by: 'user' | 'agent', found: Found = {}, newId?: string): Entry {
  if (!raw || typeof raw !== 'object') throw new ServiceError('a service is an object');
  const old = raw.id !== undefined && raw.id !== null && raw.id !== '' ? must(String(raw.id)) : null;
  const addr = raw.url !== undefined && raw.url !== null && raw.url !== '' ? normalizeUrl(raw.url) : null;
  if (!old && !addr) throw new ServiceError('give the service’s address');
  const kind = raw.kind !== undefined && raw.kind !== null && raw.kind !== '' ? checkKind(raw.kind) : old?.kind ?? null;
  if (!kind) throw new ServiceError('say what kind of service it is (or Check it first)');
  // A service keeps its kind (remove it and add it again to change that).
  if (old && kind !== old.kind) throw new ServiceError(`${old.label} is a ${LABELS[old.kind]} service, not ${LABELS[kind]}`);
  const same = old ?? (addr ? reg.services.find((s) => s.kind === kind && s.url === addr.url) ?? null : null);
  const label = raw.label !== undefined ? checkLine(raw.label, 'label', 60) : '';
  const hp = raw.health_path !== undefined && raw.health_path !== '' ? String(raw.health_path).trim() : same?.health_path ?? '/health';
  if (!hp.startsWith('/') || !PATH_RE.test(hp)) throw new ServiceError('the health path starts with / and has no spaces, ? or #');
  const model = raw.model !== undefined ? checkModel(raw.model) : found.model ?? same?.model ?? '';
  const voice = raw.voice !== undefined ? checkVoice(raw.voice) : found.voice ?? same?.voice ?? '';
  const models = raw.models !== undefined ? (Array.isArray(raw.models) ? [...new Set(raw.models.map(checkModel).filter(Boolean))].slice(0, 200) : []) : found.models ?? same?.models;
  const token = by === 'user' && raw.token !== undefined ? checkToken(raw.token) : same?.token;
  // asr: the protocol given (auto: what the probe found, else what it had) and the language hint.
  const protocol = raw.protocol !== undefined && raw.protocol !== 'auto' && raw.protocol !== '' ? checkProtocol(raw.protocol) : found.protocol ?? same?.protocol;
  const language = raw.language !== undefined ? checkLanguage(raw.language) : same?.language ?? '';
  const e: Entry = {
    // NAT-MIG2: an imported service keeps its old id when that id is valid and free.
    id: same?.id ?? (newId && ID_RE.test(newId) && !reg.services.some((x) => x.id === newId) ? newId : freeId(kind)),
    kind,
    label: label || same?.label || LABELS[kind],
    url: addr?.url ?? same!.url,
    typed: addr?.typed ?? same!.typed,
    ...(token ? { token } : {}),
    ...(model ? { model } : {}),
    ...(models?.length ? { models } : {}),
    ...(voice && kind === 'tts' ? { voice } : {}),
    ...(protocol && kind === 'asr' ? { protocol } : {}),
    ...(language && (kind === 'asr' || kind === 'tts') ? { language } : {}),
    default: raw.default === true ? true : (same?.default ?? !reg.services.some((s) => s.kind === kind && s.default)),
    enabled: raw.enabled === undefined ? same?.enabled ?? true : raw.enabled === true,
    health_path: hp,
    addedBy: same?.addedBy ?? by,
    addedAt: same?.addedAt ?? now(),
    ...(found.lastCheck ?? same?.lastCheck ? { lastCheck: found.lastCheck ?? same!.lastCheck } : {}),
  };
  // What the endpoint answered stays with the address it answered on.
  const sameAddr = same && same.url === e.url;
  const api = found.api ?? (sameAddr ? same.api : undefined);
  const apis = found.apis ?? (sameAddr ? same.apis : undefined);
  if (apis && kind === 'llm') e.apis = apis;
  if (raw.apiStyle !== undefined && raw.apiStyle !== null && raw.apiStyle !== '') {
    if (!API_STYLES.includes(raw.apiStyle as ApiStyle)) throw new ServiceError('the API style is openai, anthropic or both');
    if (kind === 'llm') e.apiStyle = raw.apiStyle as ApiStyle;
  } else if (same?.apiStyle && kind === 'llm') e.apiStyle = same.apiStyle;
  const context = found.context ?? (sameAddr ? same.context : undefined);
  const dims = found.dims ?? (sameAddr ? same.dims : undefined);
  const languages = found.languages ?? (sameAddr ? same.languages : undefined);
  if (api && kind === 'llm') e.api = api;
  if (context) e.context = context;
  // NAT-SHELL1: what the user said (vision: true/false), else what a probe learnt, else what it had.
  const vision = raw.vision !== undefined && raw.vision !== null && raw.vision !== '' ? raw.vision === true || raw.vision === 'true' : found.vision ?? same?.vision;
  if (typeof vision === 'boolean' && kind === 'llm') e.vision = vision;
  if (dims) e.dims = dims;
  if (languages?.length && (kind === 'asr' || kind === 'tts')) e.languages = languages;
  if (same) reg.services[reg.services.indexOf(same)] = e;
  else reg.services.push(e);
  if (e.default) for (const s of reg.services) if (s !== e && s.kind === kind) s.default = false;
  save();
  registerFor(e);
  changed();
  return e;
}

/** EN1: who else follows a removal (ossengines.ts: a model's engines go with it). */
export const removeHooks: ((e: Entry) => void)[] = [];

export function remove(id: string) {
  const e = must(id);
  reg.services = reg.services.filter((s) => s !== e);
  swap.cancel(slot(id));
  for (const h of removeHooks) {
    try {
      h(e);
    } catch (err) {
      console.error(`services: after removing ${e.id}: ${(err as Error).message}`);
    }
  }
  if (e.default) {
    const next = reg.services.find((s) => s.kind === e.kind);
    if (next) next.default = true;
  }
  save();
  changed();
  return e;
}

export function setDefault(id: string) {
  const e = must(id);
  for (const s of reg.services) if (s.kind === e.kind) s.default = s === e;
  save();
  changed();
  return e;
}
export function setEnabled(id: string, on: boolean) {
  const e = must(id);
  e.enabled = on;
  save();
  changed();
  return e;
}
export function setVoice(id: string, voice: unknown) {
  const e = must(id);
  if (e.kind !== 'tts') throw new ServiceError(`${e.label} is not a text-to-speech service`);
  const v = checkVoice(voice);
  if (v) e.voice = v;
  else delete e.voice;
  save();
  changed();
  return e;
}
export function setModel(id: string, model: unknown) {
  const e = must(id);
  const before = modelNow(e);
  const m = checkModel(model);
  if (m) e.model = m;
  else delete e.model;
  save();
  changed();
  void settleModel(id, before);
  return e;
}
export function setLanguage(id: string, language: unknown) {
  const e = must(id);
  if (e.kind !== 'asr' && e.kind !== 'tts') throw new ServiceError(`${e.label} is not a speech service`);
  const l = checkLanguage(language);
  if (l) e.language = l;
  else delete e.language;
  save();
  changed();
  return e;
}

// While init() imports an old services.json (NAT-MIG2) nothing is applied yet: one.ts applies it right after init().
let booting = false;
const changed = () => (booting ? undefined : d().apply?.());
export const restartNeeded = () => d().restart?.() ?? false;

// ---------------------------------------------------------------- NAT-MIG2: an old services.json into the registry

/** Docker's names for this computer (0.4's services.json has them): natively that is this computer, 127.0.0.1. */
const DOCKER_HOSTS = ['host.docker.internal', 'host.containers.internal', 'gateway.docker.internal'];
export type ImportResult = { added: string[]; present: string[]; skipped: { id: string; why: string }[] };

/**
 * The services of a services.json (the generated file of 0.4 / the launchpad: { services: { id: { kind, label, url,
 * health_path, token, default, model, models, voice, protocol, language } } }; a registry.json's { services: [...] }
 * is taken too) added to the registry, as the user adds them in Settings (same checks; no probe now, the health check
 * runs as usual). A service already there (same kind and address) is left as it is; its id is kept when it is free.
 */
export function importServices(data: unknown): ImportResult {
  const out: ImportResult = { added: [], present: [], skipped: [] };
  const src = (data as { services?: unknown } | null)?.services;
  const items: [string, Record<string, unknown>][] = Array.isArray(src)
    ? src.filter((v) => v && typeof v === 'object').map((v, i) => [String((v as { id?: unknown }).id ?? `#${i + 1}`), v as Record<string, unknown>])
    : src && typeof src === 'object'
      ? Object.entries(src as Record<string, unknown>).filter(([, v]) => v && typeof v === 'object') as [string, Record<string, unknown>][]
      : [];
  if (!items.length && (src === undefined || src === null || typeof src !== 'object')) throw new ServiceError('not a services.json: it has no "services"');
  for (const [key, v] of items) {
    try {
      let url = String(v.typed ?? v.url ?? '').trim();
      const u = (() => {
        try {
          return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `http://${url}`);
        } catch {
          return null;
        }
      })();
      if (u && DOCKER_HOSTS.includes(u.hostname)) url = (u.hostname = '127.0.0.1', u.toString().replace(/\/+$/, ''));
      const kind = checkKind(v.kind);
      const addr = normalizeUrl(url);
      if (reg.services.some((x) => x.kind === kind && x.url === addr.url)) {
        out.present.push(key);
        continue;
      }
      const e = upsert(
        {
          url,
          kind,
          ...(typeof v.label === 'string' && v.label.trim() ? { label: v.label } : {}),
          ...(typeof v.token === 'string' && v.token ? { token: v.token } : {}),
          ...(typeof v.model === 'string' && v.model ? { model: v.model } : {}),
          ...(Array.isArray(v.models) ? { models: v.models.filter((m) => typeof m === 'string' && MODEL_RE.test(m)) } : {}),
          ...(typeof v.voice === 'string' && v.voice ? { voice: v.voice } : {}),
          ...(v.protocol === 'openai' ? { protocol: 'openai' } : {}),
          ...(typeof v.language === 'string' && v.language ? { language: v.language } : {}),
          ...(typeof v.health_path === 'string' && v.health_path ? { health_path: v.health_path } : {}),
          // The default of its kind only where there is none yet (an import never takes it from one chosen here).
          ...(v.default === true && !reg.services.some((x) => x.kind === kind && x.default) ? { default: true } : {}),
          ...(v.enabled === false ? { enabled: false } : {}),
        },
        'user',
        {},
        key,
      );
      out.added.push(e.id);
    } catch (err) {
      out.skipped.push({ id: key, why: (err as Error).message });
    }
  }
  if (out.added.length) changed();
  return out;
}

// ---------------------------------------------------------------- the settings Kriya changes itself (item 8)

const asBool = (v: unknown, what: string) => {
  if (v === true || v === 'on' || v === 'true') return true;
  if (v === false || v === 'off' || v === 'false') return false;
  throw new ServiceError(`${what} is on or off`);
};
/** Its settings, once per entry (a removed entry's read undefined: settings_list leaves them out). */
function registerFor(e: Entry) {
  const id = e.id;
  const k = `services.${id}`;
  const cur = () => get(id);
  const gone = () => new ServiceError(`there is no service ${id} any more`, 404);
  const name = () => `${cur()?.label ?? id} (${cur()?.typed ?? ''})`;
  if (e.kind === 'tts')
    registerOneSetting({ key: `${k}.voice`, category: 'models', title: `Voice of ${name()}`, shape: 'a voice id from the server’s GET /v1/voices ("" for its default)', approval: 'none', get: () => (cur() ? cur()!.voice ?? '' : undefined), set: (v) => (cur() ? (setVoice(id, v), {}) : Promise.reject(gone())) });
  if (e.kind === 'asr' || e.kind === 'tts')
    registerOneSetting({ key: `${k}.language`, category: 'models', title: `Language of ${name()}`, shape: 'a language code (en, en-IN, hi, kn, …; "" for auto-detect)', approval: 'none', get: () => (cur() ? cur()!.language ?? '' : undefined), set: (v) => (cur() ? (setLanguage(id, v), {}) : Promise.reject(gone())) });
  if (e.kind === 'asr' || e.kind === 'llm' || e.kind === 'embedding')
    registerOneSetting({ key: `${k}.model`, category: 'models', title: `Model of ${name()}`, shape: 'a model id the server lists ("" for its default)', approval: 'none', get: () => (cur() ? cur()!.model ?? '' : undefined), set: (v) => (cur() ? (setModel(id, v), {}) : Promise.reject(gone())) });
  registerOneSetting({ key: `${k}.default`, category: 'models', title: `${name()} is the default ${LABELS[e.kind]}`, shape: 'true (makes it the default of its kind)', approval: 'none', get: () => (cur() ? cur()!.default : undefined), set: (v) => (!cur() ? Promise.reject(gone()) : asBool(v, 'default') ? (setDefault(id), {}) : Promise.reject(new ServiceError('make another service the default instead'))) });
  registerOneSetting({ key: `${k}.enabled`, category: 'models', title: `${name()} is on`, shape: 'on | off', approval: 'ask', get: () => (cur() ? cur()!.enabled : undefined), set: (v) => (cur() ? (setEnabled(id, asBool(v, 'enabled')), { restart: restartNeeded() }) : Promise.reject(gone())) });
}

// ---------------------------------------------------------------- talking to a service

type Answer = { status: number | null; ms: number; json: any; text: string; error?: string };
const headersFor = (token?: string, extra: Record<string, string> = {}) => ({ ...extra, ...(token ? { authorization: `Bearer ${token}`, 'x-api-key': token } : {}) });

function netError(e: unknown, typed: string, ms: number): string {
  const err = e as Error & { cause?: { code?: string; message?: string } };
  const code = err.cause?.code;
  return err.name === 'TimeoutError' ? `no answer from ${typed} within ${Math.round(ms / 1000)} s`
    : code === 'ECONNREFUSED' ? `nothing listens at ${typed} (connection refused)`
    : code === 'ENOTFOUND' || code === 'EAI_AGAIN' ? `unknown host in ${typed}`
    : code === 'EHOSTUNREACH' || code === 'ENETUNREACH' ? `${typed} is unreachable from here`
    : `not reachable at ${typed}: ${err.cause?.message ?? err.message}`;
}

async function call(base: string, typed: string, p: string, init: RequestInit & { ms?: number } = {}): Promise<Answer> {
  const t0 = performance.now();
  const ms = init.ms ?? CALL_MS;
  try {
    const r = await fetch(base + p, { ...init, signal: AbortSignal.timeout(ms), redirect: 'manual' });
    const isAudio = /^audio\//.test(r.headers.get('content-type') ?? '');
    const buf = Buffer.from(await r.arrayBuffer().catch(() => new ArrayBuffer(0)));
    const text = isAudio ? '' : buf.subarray(0, 512 * 1024).toString('utf8');
    let json: any = null;
    try {
      json = isAudio ? null : JSON.parse(text);
    } catch {}
    return { status: r.status, ms: Math.round(performance.now() - t0), json: isAudio ? { bytes: buf.length } : json, text };
  } catch (e) {
    return { status: null, ms: Math.round(performance.now() - t0), json: null, text: '', error: netError(e, typed, ms) };
  }
}
/** Why a call failed, with the server's own words (FastAPI's detail, an OpenAI/Anthropic error message). */
const failed = (what: string, a: Answer) => {
  if (a.status === null) return `${what}: ${a.error}`;
  const said = a.json?.detail ?? a.json?.error?.message ?? a.json?.error ?? a.json?.message;
  return `${what}: HTTP ${a.status}${typeof said === 'string' && said ? `: ${said.slice(0, 160)}` : ''}`;
};
const ok2 = (a: Answer) => a.status !== null && a.status >= 200 && a.status < 300;
const denied = (a: Answer) => a.status === 401 || a.status === 403;
const missing = (a: Answer) => a.status === 404 || a.status === 405;

/** The model ids in a /v1/models answer: OpenAI and Anthropic `{data: [{id}]}`, Ollama `{models: [{name}]}`, or a list. */
export function parseModels(body: unknown): string[] | null {
  const b = body as any;
  const items = Array.isArray(b) ? b : Array.isArray(b?.data) ? b.data : Array.isArray(b?.models) ? b.models : null;
  if (!items) return null;
  const out: string[] = [];
  for (const it of items) {
    const id = typeof it === 'string' ? it : it?.id ?? it?.name ?? it?.model;
    if (typeof id === 'string' && MODEL_RE.test(id.trim()) && !out.includes(id.trim())) out.push(id.trim());
  }
  return out;
}
/** The context window a /v1/models answer gives for a model (vLLM max_model_len, llama.cpp/LiteLLM/OpenRouter names). */
function contextIn(body: any, model: string): number | undefined {
  const items = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
  const it = items.find((x: any) => (x?.id ?? x?.name) === model) ?? items[0];
  for (const k of ['context_length', 'max_model_len', 'context_window', 'max_context_length', 'n_ctx']) {
    const n = Number(it?.[k] ?? it?.meta?.[k] ?? it?.meta?.n_ctx_train);
    if (Number.isInteger(n) && n > 0) return n;
  }
  return undefined;
}

/**
 * NAT-SHELL1: whether a /v1/models answer says the model sees images: OpenRouter's architecture.input_modalities (and a
 * bare input_modalities), LiteLLM's supports_vision (also under model_info), a capabilities list naming "vision".
 * undefined: the endpoint doesn't say (vLLM, llama.cpp): unknown, treated as text-only (no image tool).
 */
export function visionIn(body: any, model: string): boolean | undefined {
  const items = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
  const it = items.find((x: any) => (x?.id ?? x?.name) === model);
  if (!it || typeof it !== 'object') return undefined;
  const mods = it.architecture?.input_modalities ?? it.input_modalities ?? it.modalities?.input;
  if (Array.isArray(mods)) return mods.includes('image');
  const sv = it.supports_vision ?? it.model_info?.supports_vision ?? it.info?.supports_vision;
  if (typeof sv === 'boolean') return sv;
  if (Array.isArray(it.capabilities)) return it.capabilities.includes('vision');
  return undefined;
}

/** Language codes a speech server advertised in /v1/voices or /v1/models (top-level `languages`, per-item `language`/`languages`/`locale`, or language-code ids). */
export function parseLanguages(body: unknown): string[] {
  const b = body as any;
  const out: string[] = [];
  const add = (raw: unknown) => {
    const code = typeof raw === 'string' ? raw.trim() : typeof (raw as any)?.code === 'string' ? (raw as any).code.trim() : typeof (raw as any)?.id === 'string' ? (raw as any).id.trim() : typeof (raw as any)?.language === 'string' ? (raw as any).language.trim() : typeof (raw as any)?.locale === 'string' ? (raw as any).locale.trim() : '';
    if (code && ASR_LANGUAGE.test(code) && !out.includes(code)) out.push(code);
  };
  const addList = (arr: unknown) => {
    if (Array.isArray(arr)) for (const x of arr) add(x);
  };
  if (b && typeof b === 'object') {
    addList(b.languages);
    for (const key of ['voices', 'data', 'models']) {
      if (!Array.isArray(b[key])) continue;
      for (const it of b[key]) {
        if (typeof it === 'string') {
          if (key !== 'voices') add(it);
        } else if (it && typeof it === 'object') {
          add(it.language);
          add(it.locale);
          addList(it.languages);
          if (key !== 'voices') add(it.id ?? it.name ?? it.model);
        }
      }
    }
  } else if (Array.isArray(b)) {
    for (const it of b) {
      if (typeof it === 'string') add(it);
      else if (it && typeof it === 'object') {
        add((it as any).language);
        add((it as any).locale);
        addList((it as any).languages);
        add((it as any).id ?? (it as any).name);
      }
    }
  }
  return out.slice(0, 200);
}

/** A silent second of 16 kHz WAV, for an ASR test without a TTS (as one.ts tests the voice servers). */
export function silence(): Buffer {
  const pcm = Buffer.alloc(32000);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
const transcribe = (base: string, typed: string, token?: string, model?: string, language?: string) => {
  const form = new FormData();
  form.set('file', new Blob([new Uint8Array(silence())], { type: 'audio/wav' }), 'silence.wav');
  if (model) form.set('model', model);
  if (language) form.set('language', language);
  return call(base, typed, '/v1/transcribe', { method: 'POST', body: form, headers: headersFor(token), ms: AUDIO_MS });
};
/** The same second of silence to an OpenAI-compatible server (POST /v1/audio/transcriptions, asrclient.ts's form). */
const transcribeOpenai = async (base: string, typed: string, token?: string, model?: string, language?: string) => {
  const form = new FormData();
  form.set('file', new Blob([new Uint8Array(silence())], { type: 'audio/wav' }), 'silence.wav');
  const a = await call(openaiBase(base), typed, OPENAI_PATH, { method: 'POST', body: openaiForm(form, { url: base, ...(model ? { model } : {}), ...(language ? { language } : {}), protocol: 'openai' }), headers: headersFor(token), ms: AUDIO_MS });
  // A plain-text or verbose_json answer counts as {text} too.
  if (ok2(a) && typeof a.json?.text !== 'string') {
    const text = answerText(a.text, a.json === null ? 'text/plain' : 'application/json');
    if (text !== null) a.json = { ...(a.json ?? {}), text };
  }
  return a;
};
/** An OpenAI-compatible transcription answer: 2xx with a transcript. */
const heard = (a: Answer | null) => !!a && ok2(a) && typeof a.json?.text === 'string';

export type Probe = {
  ok: boolean;
  url: string;
  kind: Kind | null;
  /** The kind was worked out from what answered (none was given). */
  guessed: boolean;
  reachable: boolean;
  ms: number;
  api?: Api;
  apis?: Apis;
  engineReady?: boolean;
  models?: string[];
  model?: string;
  context?: number;
  /** llm (NAT-SHELL1): whether the model sees images, when the endpoint says. */
  vision?: boolean;
  voices?: string[];
  voice?: string;
  dims?: number;
  /** asr: the protocol it answered on. */
  protocol?: AsrProtocol;
  /** asr / tts: language codes the service advertised. */
  languages?: string[];
  needsToken?: boolean;
  /** Not reachable because the container's firewall (as it started) closes it: a restart after adding opens it. */
  firewalled?: boolean;
  error?: string;
  notes: string[];
};

/**
 * What is at this address: health, then per kind — llm: GET /v1/models and a 1-token POST /v1/messages (Anthropic),
 * else POST /v1/chat/completions (OpenAI); tts: GET /v1/voices and a short POST /v1/tts; asr: POST /v1/transcribe with a
 * second of silence, else (protocol auto, or openai) POST /v1/audio/transcriptions with the model GET /v1/models
 * lists; embedding: POST /v1/embeddings → its size; image: GET /v1/models or /health. No kind: the first of
 * /v1/voices (tts), /v1/transcribe or /v1/audio/transcriptions (asr), /v1/models (embedding when an id says "embed",
 * else llm) that answers. Health is the service's own path (`healthPathIn`, e.g. a video server's /ready) when it is a
 * valid one, else /health.
 */
export async function probe(rawUrl: unknown, kindIn?: unknown, token?: string, modelIn?: unknown, protocolIn?: unknown, languageIn?: unknown, healthPathIn?: unknown): Promise<Probe> {
  const { typed, url } = normalizeUrl(rawUrl);
  const hp = typeof healthPathIn === 'string' && healthPathIn.trim().startsWith('/') && PATH_RE.test(healthPathIn.trim()) ? healthPathIn.trim() : '/health';
  const given = kindIn !== undefined && kindIn !== null && kindIn !== '' ? checkKind(kindIn) : null;
  const wanted = checkModel(modelIn ?? '');
  const proto = checkProtocol(protocolIn);
  const language = checkLanguage(languageIn);
  const t0 = performance.now();
  const out: Probe = { ok: false, url: typed, kind: given, guessed: !given, reachable: false, ms: 0, notes: [] };
  let fail = '';
  const done = () => ((out.ms = Math.round(performance.now() - t0)), out);
  let health = await call(url, typed, hp, { headers: headersFor(token) });
  // An OpenAI-style base (https://host/v1) answers nothing at /health: its /v1/models says it is there.
  if (health.error && /\/v1$/.test(url)) health = await call(openaiBase(url), typed, '/v1/models', { headers: headersFor(token) });
  if (health.error) {
    out.error = health.error;
    if (d().closed?.(url)) {
      out.firewalled = true;
      out.error = firewallHint(url, typed);
    }
    return done();
  }
  out.reachable = true;
  if (denied(health)) out.needsToken = true;
  let kind = given;
  let voicesA: Answer | null = null;
  let modelsA: Answer | null = null;
  let asrA: Answer | null = null;
  let openaiA: Answer | null = null;
  if (!kind) {
    voicesA = await call(url, typed, '/v1/voices', { headers: headersFor(token) });
    if (ok2(voicesA) && Array.isArray(voicesA.json?.voices)) kind = 'tts';
    if (!kind && proto !== 'openai') {
      asrA = await transcribe(url, typed, token);
      if (asrA.status !== null && !missing(asrA)) kind = 'asr';
    }
    if (!kind) modelsA = await call(openaiBase(url), typed, '/v1/models', { headers: headersFor(token, { 'anthropic-version': '2023-06-01' }) });
    // An OpenAI-compatible speech server: only a transcript counts (an LLM server may answer the path with an error).
    if (!kind && proto !== 'kriya') {
      openaiA = await transcribeOpenai(url, typed, token, wanted || pickAsrModel(ok2(modelsA!) ? parseModels(modelsA!.json) : null), language);
      if (heard(openaiA)) kind = 'asr';
    }
    if (!kind) {
      modelsA ??= await call(openaiBase(url), typed, '/v1/models', { headers: headersFor(token, { 'anthropic-version': '2023-06-01' }) });
      const ids = ok2(modelsA) ? parseModels(modelsA.json) : null;
      kind = ids?.some((m) => /embed/i.test(m)) ? 'embedding' : ids ? 'llm' : denied(modelsA) || denied(voicesA) ? null : null;
      if (!kind && (denied(modelsA) || denied(voicesA))) out.needsToken = true;
    }
    if (!kind) {
      out.kind = 'other';
      out.notes.push(ok2(health) ? `it answers ${hp} but none of the speech, model or embedding APIs Kriya knows: added as “other”` : 'it answers, but none of the APIs Kriya knows');
      if (out.needsToken) out.error = NEEDS_TOKEN;
      out.ok = ok2(health) && !out.needsToken;
      return done();
    }
    out.kind = kind;
    out.notes.push(`it looks like ${LABELS[kind]} (${kind})`);
  }
  if (kind === 'llm') {
    modelsA ??= await call(openaiBase(url), typed, '/v1/models', { headers: headersFor(token, { 'anthropic-version': '2023-06-01' }) });
    const ids = ok2(modelsA) ? parseModels(modelsA.json) ?? [] : [];
    if (denied(modelsA)) out.needsToken = true;
    if (ids.length) out.models = ids;
    const model = wanted || ids[0] || '';
    if (!model) {
      out.notes.push('it lists no models: type the model’s name');
      out.error = out.needsToken ? NEEDS_TOKEN : 'no model to ask: the endpoint lists none';
      return done();
    }
    out.model = model;
    out.context = contextIn(modelsA.json, model);
    const seen = visionIn(modelsA.json, model);
    if (seen !== undefined) out.vision = seen;
    const ping = { model, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] };
    // A base typed with /v1 (as the OpenAI APIs want it) is asked at <host>/v1/messages, not /v1/v1/messages.
    const msg = await call(openaiBase(url), typed, '/v1/messages', { method: 'POST', headers: headersFor(token || 'local-no-key', { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' }), body: JSON.stringify(ping), ms: AUDIO_MS });
    if (ok2(msg) || (msg.status === 400 && msg.json?.type === 'error')) out.api = 'anthropic';
    else if (denied(msg)) out.needsToken = true;
    // EN1: the OpenAI APIs too (OpenCode speaks Chat Completions, Codex only Responses), whatever Messages said.
    const base = openaiBase(url);
    const chat = await call(base, typed, '/v1/chat/completions', { method: 'POST', headers: headersFor(token, { 'content-type': 'application/json' }), body: JSON.stringify(ping), ms: AUDIO_MS });
    if (ok2(chat) && !out.api) out.api = 'openai';
    else if (denied(chat) && !out.api) out.needsToken = true;
    let responses: boolean | null = null;
    if (ok2(chat) || out.api) {
      const r = await call(base, typed, '/v1/responses', { method: 'POST', headers: headersFor(token, { 'content-type': 'application/json' }), body: JSON.stringify({ model, input: 'ping', max_output_tokens: 16 }), ms: AUDIO_MS });
      responses = ok2(r) && r.json?.object === 'response' ? true : r.status === null ? null : false;
    }
    out.apis = { anthropic: out.api === 'anthropic', openai: ok2(chat), responses };
    // Ollama says the context in /api/show (and NAT-SHELL1: whether it sees images, in `capabilities`).
    if (!out.context || out.vision === undefined) {
      const show = await call(url, typed, '/api/show', { method: 'POST', headers: headersFor(token, { 'content-type': 'application/json' }), body: JSON.stringify({ model }) });
      const info = ok2(show) ? show.json?.model_info ?? {} : {};
      const k = Object.keys(info).find((x) => x.endsWith('.context_length'));
      const n = k ? Number(info[k]) : NaN;
      if (!out.context && Number.isInteger(n) && n > 0) out.context = n;
      if (out.vision === undefined && ok2(show) && Array.isArray(show.json?.capabilities)) out.vision = show.json.capabilities.includes('vision');
    }
    out.engineReady = out.api === 'anthropic';
    if (out.api === 'anthropic') out.notes.push(`it speaks Anthropic’s Messages API: it can run Claude Code (workers, or the main agent) on ${model}`);
    else if (out.api === 'openai') out.notes.push(`it speaks only the OpenAI API: ${NEEDS_ANTHROPIC}`);
    else out.notes.push((fail = failed('it didn’t answer a message (POST /v1/messages)', msg)));
    if (out.context && out.context < CONTEXT_MIN) out.notes.push(`its context is ${out.context} tokens: Claude Code’s prompt and tools need about 32k, so expect it to fail`);
    out.ok = !!out.api && !out.needsToken;
  } else if (kind === 'tts') {
    voicesA ??= await call(url, typed, '/v1/voices', { headers: headersFor(token) });
    if (denied(voicesA)) out.needsToken = true;
    const vs = ok2(voicesA) && Array.isArray(voicesA.json?.voices) ? (voicesA.json.voices as any[]).map((v) => (typeof v === 'string' ? v : v?.id)).filter((v): v is string => typeof v === 'string' && !!v) : [];
    if (vs.length) out.voices = vs.slice(0, 500);
    const langs = ok2(voicesA) ? parseLanguages(voicesA.json) : [];
    if (langs.length) out.languages = langs;
    const dv = typeof voicesA.json?.default === 'string' ? voicesA.json.default : undefined;
    if (dv) out.voice = dv;
    const ttsLang = language || (langs.length && !langs.includes('en') ? langs[0]! : 'en');
    const say = await call(url, typed, '/v1/tts', { method: 'POST', headers: headersFor(token, { 'content-type': 'application/json' }), body: JSON.stringify({ text: 'Hello.', format: 'wav', language: ttsLang, ...(dv ? { voice: dv } : {}) }), ms: AUDIO_MS });
    const bytes = Number(say.json?.bytes ?? 0);
    if (denied(say)) out.needsToken = true;
    out.ok = ok2(say) && bytes > 44 && !out.needsToken;
    out.notes.push(ok2(say) ? `it spoke a test line (${bytes} bytes in ${say.ms} ms)` : (fail = failed('POST /v1/tts', say)));
    if (vs.length) out.notes.push(`${vs.length} voice${vs.length === 1 ? '' : 's'}${dv ? `, default ${dv}` : ''}`);
    if (langs.length) out.notes.push(`${langs.length} language${langs.length === 1 ? '' : 's'} (${langs.slice(0, 8).join(', ')}${langs.length > 8 ? ', …' : ''})`);
  } else if (kind === 'asr') {
    const m = modelsA && ok2(modelsA) ? modelsA : await call(openaiBase(url), typed, '/v1/models', { headers: headersFor(token) });
    const ids = ok2(m) ? parseModels(m.json) : null;
    if (ids?.length) out.models = ids;
    const langs = ok2(m) ? parseLanguages(m.json) : [];
    if (langs.length) out.languages = langs;
    const model = wanted || pickAsrModel(ids);
    // Kriya's protocol first (unless openai is given); auto: OpenAI's when /v1/transcribe isn't there.
    let a: Answer;
    let used: AsrProtocol = 'kriya';
    if (proto === 'openai' || (!proto && openaiA)) {
      a = openaiA ??= await transcribeOpenai(url, typed, token, model, language);
      used = 'openai';
    } else {
      a = asrA ??= await transcribe(url, typed, token, wanted, language);
      if (!proto && missing(asrA)) {
        openaiA = await transcribeOpenai(url, typed, token, model, language);
        if (!missing(openaiA)) (a = openaiA), (used = 'openai');
        else out.notes.push(`neither POST /v1/transcribe nor POST ${OPENAI_PATH} is there`);
      }
    }
    if (used === 'openai' && model && !wanted) out.model = model;
    if (denied(a)) out.needsToken = true;
    out.ok = heard(a) && !out.needsToken;
    if (out.ok || proto) out.protocol = proto ?? used;
    const path = used === 'openai' ? `POST ${OPENAI_PATH}` : 'POST /v1/transcribe';
    out.notes.push(out.ok ? `it transcribed a second of silence in ${a.ms} ms (${PROTOCOL_TEXT[used]}${used === 'openai' && (wanted || out.model) ? `, model ${wanted || out.model}` : ''})` : (fail = failed(path, a)));
  } else if (kind === 'embedding') {
    modelsA ??= await call(openaiBase(url), typed, '/v1/models', { headers: headersFor(token) });
    const ids = ok2(modelsA) ? parseModels(modelsA.json) ?? [] : [];
    if (ids.length) out.models = ids;
    const model = wanted || ids.find((m) => /embed/i.test(m)) || ids[0] || '';
    if (model) out.model = model;
    const emb = await call(url, typed, '/v1/embeddings', { method: 'POST', headers: headersFor(token, { 'content-type': 'application/json' }), body: JSON.stringify({ input: ['hello'], ...(model ? { model } : {}) }) });
    if (denied(emb)) out.needsToken = true;
    const vec = emb.json?.data?.[0]?.embedding;
    if (ok2(emb) && Array.isArray(vec) && vec.length) {
      out.dims = vec.length;
      out.ok = !out.needsToken;
      out.notes.push(`it embeds into ${vec.length} dimensions${model ? ` with ${model}` : ''}`);
    } else out.notes.push((fail = failed('POST /v1/embeddings', emb)));
  } else if (kind === 'image') {
    modelsA ??= await call(openaiBase(url), typed, '/v1/models', { headers: headersFor(token) });
    const ids = ok2(modelsA) ? parseModels(modelsA.json) : null;
    if (ids?.length) out.models = ids;
    if (denied(modelsA)) out.needsToken = true;
    out.ok = (ok2(modelsA) || ok2(health)) && !out.needsToken;
  } else {
    out.ok = ok2(health) && !out.needsToken;
    if (!ok2(health)) out.notes.push((fail = failed(`GET ${hp}`, health)));
  }
  if (out.needsToken) {
    out.ok = false;
    out.error = NEEDS_TOKEN;
  } else if (!out.ok && !out.error) out.error = fail || 'it didn’t answer as expected';
  return done();
}

/** What a probe learnt, to keep on the entry. */
export const foundOf = (p: Probe): Found => ({
  ...(p.api ? { api: p.api } : {}),
  ...(p.apis ? { apis: p.apis } : {}),
  ...(p.context ? { context: p.context } : {}),
  ...(typeof p.vision === 'boolean' ? { vision: p.vision } : {}),
  ...(p.dims ? { dims: p.dims } : {}),
  ...(p.models ? { models: p.models } : {}),
  ...(p.model ? { model: p.model } : {}),
  ...(p.voice ? { voice: p.voice } : {}),
  ...(p.protocol ? { protocol: p.protocol } : {}),
  ...(p.languages?.length ? { languages: p.languages } : {}),
  lastCheck: { ok: p.ok, ms: p.ms, at: now(), ...(p.error ? { error: p.error } : {}) },
});

/** Test a saved service (its own token): the probe, kept on it. */
export async function test(id: string): Promise<Probe> {
  const e = must(id);
  const p = await probe(e.typed, e.kind, e.token, e.kind === 'tts' ? '' : e.model, e.kind === 'asr' ? e.protocol : undefined, e.kind === 'asr' || e.kind === 'tts' ? e.language : undefined, e.health_path);
  // The entry's own address (as the server calls it) wins over the typed one.
  const cur = get(id);
  if (cur) {
    const f = foundOf(p);
    if (f.api) cur.api = f.api;
    if (f.apis) cur.apis = f.apis;
    if (f.context) cur.context = f.context;
    if (typeof f.vision === 'boolean' && cur.kind === 'llm') cur.vision = f.vision;
    if (f.dims) cur.dims = f.dims;
    if (f.models) cur.models = f.models;
    if (f.languages?.length && (cur.kind === 'asr' || cur.kind === 'tts')) cur.languages = f.languages;
    if (!cur.model && f.model && cur.kind !== 'tts') cur.model = f.model;
    if (cur.kind === 'asr' && !cur.protocol && f.protocol) cur.protocol = f.protocol;
    cur.lastCheck = f.lastCheck;
    save();
    changed();
  }
  return p;
}

/** A TTS service's voices (GET /v1/voices): ids, labels as the server gives them, its default. */
export async function voices(id: string) {
  const e = must(id);
  if (e.kind !== 'tts') throw new ServiceError(`${e.label} is not a text-to-speech service`);
  const a = await call(e.url, e.typed, '/v1/voices', { headers: headersFor(e.token) });
  if (a.error) return { ok: false, voices: [], default: null, error: a.error };
  if (denied(a)) return { ok: false, voices: [], default: null, error: NEEDS_TOKEN };
  if (!ok2(a) || !Array.isArray(a.json?.voices)) return { ok: false, voices: [], default: null, error: `it has no voice list (GET /v1/voices: HTTP ${a.status})` };
  const vs = (a.json.voices as any[])
    .map((v) => (typeof v === 'string' ? { id: v, label: v } : { id: String(v?.id ?? ''), label: [v?.name ?? v?.id, v?.gender, v?.native ?? v?.language].filter((x) => typeof x === 'string' && x).join(' · ') }))
    .filter((v) => v.id && VOICE_RE.test(v.id))
    .slice(0, 500);
  const langs = parseLanguages(a.json);
  const cur = get(id);
  if (cur && langs.length) {
    cur.languages = langs;
    save();
  }
  return { ok: true, voices: vs, default: typeof a.json.default === 'string' ? a.json.default : null, chosen: e.voice ?? null, languages: langs.length ? langs : e.languages ?? [], language: e.language ?? null };
}

/** Fetch models: GET /v1/models (for an ASR, its languages/models when it has the list), kept on the entry. */
export async function models(id: string) {
  const e = must(id);
  const a = await call(e.url, e.typed, '/v1/models', { headers: headersFor(e.token, { 'anthropic-version': '2023-06-01' }) });
  if (a.error) return { ok: false, models: e.models ?? [], languages: e.languages ?? [], language: e.language ?? null, error: a.error };
  if (denied(a)) return { ok: false, models: e.models ?? [], languages: e.languages ?? [], language: e.language ?? null, error: NEEDS_TOKEN };
  const ids = ok2(a) ? parseModels(a.json) : null;
  if (!ids) return { ok: false, models: e.models ?? [], languages: e.languages ?? [], language: e.language ?? null, error: a.status === 404 ? 'the endpoint has no /v1/models (type the model name instead)' : `no model list (HTTP ${a.status})` };
  const langs = e.kind === 'asr' ? parseLanguages(a.json) : [];
  const cur = get(id);
  if (cur) {
    cur.models = ids;
    if (langs.length && cur.kind === 'asr') cur.languages = langs;
    const ctx = cur.model ? contextIn(a.json, cur.model) : undefined;
    if (ctx) cur.context = ctx;
    const seen = cur.model ? visionIn(a.json, cur.model) : undefined;
    if (seen !== undefined && cur.kind === 'llm') cur.vision = seen;
    save();
    changed();
  }
  return { ok: true, models: ids, chosen: e.model ?? null, ...(e.kind === 'asr' ? { languages: langs.length ? langs : e.languages ?? [], language: e.language ?? null } : {}), ...(cur?.context ? { context: cur.context } : {}) };
}

/** An address not saved yet (the first-run Engine step): GET /v1/models there. */
export async function modelsAt(rawUrl: unknown, token?: string) {
  const { typed, url } = normalizeUrl(rawUrl);
  const a = await call(url, typed, '/v1/models', { headers: headersFor(token, { 'anthropic-version': '2023-06-01' }) });
  if (a.error) return { ok: false, models: [] as string[], error: d().closed?.(url) ? `Kriya One's firewall closes ${typed} until it restarts: type the model name, Save it anyway, and Finish restarts Kriya One onto it` : a.error };
  if (denied(a)) return { ok: false, models: [] as string[], error: NEEDS_TOKEN.replace('add its token in Settings → Models & services', 'give its API key') };
  const ids = ok2(a) ? parseModels(a.json) : null;
  if (!ids) return { ok: false, models: [] as string[], error: missing(a) ? 'the endpoint has no /v1/models: type the model name' : `no model list (HTTP ${a.status})` };
  const first = ids[0];
  const context = first ? contextIn(a.json, first) : undefined;
  return { ok: true, models: ids, ...(context ? { context } : {}) };
}

export type LlmCheck = { ok: boolean; ms: number; reply?: string; error?: string; tools: { ok: boolean; note: string } | null };

/**
 * A real request to an Anthropic-compatible endpoint, as Claude Code makes them: a short message (it must answer with
 * text), then one with a tool (does the model call it?). The tool check only warns: some models answer in text.
 */
export async function llmCheck(rawUrl: unknown, token: string | undefined, model: string): Promise<LlmCheck> {
  const { typed, url } = normalizeUrl(rawUrl);
  const headers = headersFor(token || 'local-no-key', { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' });
  const say = await call(openaiBase(url), typed, '/v1/messages', { method: 'POST', headers, body: JSON.stringify({ model, max_tokens: 512, messages: [{ role: 'user', content: 'Reply with the single word: ready' }] }), ms: 120_000 });
  const textOf = (a: Answer) => (Array.isArray(a.json?.content) ? (a.json.content as any[]).filter((c) => c?.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('').trim() : '');
  if (!ok2(say)) return { ok: false, ms: say.ms, error: denied(say) ? NEEDS_TOKEN.replace('add its token in Settings → Models & services', 'give its API key') : failed('POST /v1/messages', say), tools: null };
  const reply = textOf(say);
  if (say.json?.type !== 'message' || !Array.isArray(say.json?.content)) return { ok: false, ms: say.ms, error: 'POST /v1/messages answered, but not with an Anthropic message (type "message", content blocks)', tools: null };
  const tool = { name: 'get_time', description: 'The current time in a time zone.', input_schema: { type: 'object', properties: { zone: { type: 'string', description: 'An IANA time zone, e.g. UTC' } }, required: ['zone'] } };
  const t = await call(openaiBase(url), typed, '/v1/messages', { method: 'POST', headers, body: JSON.stringify({ model, max_tokens: 1024, tools: [tool], messages: [{ role: 'user', content: 'What time is it in UTC? Use the get_time tool.' }] }), ms: 120_000 });
  const used = ok2(t) && Array.isArray(t.json?.content) && (t.json.content as any[]).some((c) => c?.type === 'tool_use' && c.name === 'get_time');
  const tools = used ? { ok: true, note: 'it called a tool when asked' } : { ok: false, note: ok2(t) ? 'it answered without calling the tool it was given: Claude Code needs a model with good tool calling' : `a request with a tool failed (${failed('POST /v1/messages', t)}): Claude Code sends tools with every request` };
  return { ok: true, ms: say.ms, reply: reply.slice(0, 200), tools };
}

/**
 * Why the firewall closes this address, and what to do. One already added (the firewall file has it unless voice
 * leaves it out): Restart, or nothing while voice doesn't use it. Not added yet: add it, then Restart.
 */
function firewallHint(url: string, typed: string): string {
  const known = reg.services.find((s) => s.url === url && s.enabled);
  const why = known ? unusedWhy(known) : null;
  if (known && why) return `${known.label} is added, but not used now: ${why}. Kriya One's firewall closes ${typed} until voice uses your servers and Kriya One restarts`;
  if (known) return `${known.label} is added: Kriya One's firewall lets ${typed} through after a restart. Restart Kriya One`;
  return `Kriya One's firewall closes ${typed} until it restarts: add it with its kind (the firewall then lets it through), then Restart`;
}

// ---------------------------------------------------------------- health

async function healthOf(e: Entry): Promise<Check> {
  let a = await call(e.url, e.typed, e.health_path, { headers: headersFor(e.token) });
  // An llm server without /health (llama.cpp has one, Ollama and vLLM's OpenAI server answer /v1/models).
  if (e.kind === 'llm' && missing(a)) a = await call(e.url, e.typed, '/v1/models', { headers: headersFor(e.token, { 'anthropic-version': '2023-06-01' }) });
  // Nor an OpenAI-compatible speech server (Groq, OpenAI): its GET /v1/models.
  if (e.kind === 'asr' && e.protocol === 'openai' && (missing(a) || (a.error && /\/v1$/.test(e.url)))) a = await call(openaiBase(e.url), e.typed, '/v1/models', { headers: headersFor(e.token) });
  // The firewall the container started with closes it (a tcp reset looks like "nothing listens"): say that.
  if (a.error && d().closed?.(e.url)) return { ok: false, ms: a.ms, at: now(), error: `Kriya One's firewall closes ${e.typed} until Kriya One restarts` };
  return { ok: ok2(a), ms: a.ms, at: now(), ...(ok2(a) ? {} : { error: a.error ?? (denied(a) ? NEEDS_TOKEN : `HTTP ${a.status}`) }) };
}

/**
 * Check every enabled service now, and keep the result for Settings → Models & services. A change (down ↔ up) is not
 * told to the assistant (0.4.5, N4): it mentions a service only when a task needs it and the call fails. The speech
 * services voice doesn't use now are not checked (unusedWhy): their result would be a misleading "down".
 */
export async function checkAll() {
  const on = reg.services.filter((s) => s.enabled);
  for (const e of on) if (unusedWhy(e)) delete e.lastCheck;
  const used = on.filter((e) => !unusedWhy(e));
  const results = await Promise.all(used.map(async (e) => [e, await healthOf(e)] as const));
  for (const [e, c] of results) {
    const cur = get(e.id);
    if (cur) cur.lastCheck = c;
    // A model this server didn't have when it was chosen: there now?
    const waits = cur && c.ok && swap.pending(slot(cur.id));
    if (waits && (await hasModel(cur, waits.want.id))) swap.retry(slot(cur.id));
  }
  save();
  return results.map(([e, c]) => ({ id: e.id, ...c }));
}

const rechecked = new Map<string, number>();
/**
 * Check these services again now when their last check says down (at most every 30 s each): the title bar's voice chip
 * asks, so a speech server that came back stops showing "down" (or "Using this browser's voice") within a minute, not
 * at the next five-minute check. Its result is kept like any check's (Settings shows it).
 */
export async function recheckDown(ids: string[], at = Date.now()) {
  await Promise.all(
    ids.map(async (id) => {
      const e = get(id);
      if (!e || !e.enabled || unusedWhy(e) || !e.lastCheck || e.lastCheck.ok || at - (rechecked.get(id) ?? 0) < 30_000) return;
      rechecked.set(id, at);
      const c = await healthOf(e);
      const cur = get(id);
      if (cur) cur.lastCheck = c;
    }),
  );
  save();
}

// ---------------------------------------------------------------- the panel and the assistant

/** The user typed this address in the panel lately (the last hour): the assistant may add it without asking. */
export const typedLately = (rawUrl: unknown, at = Date.now()) => {
  try {
    const t = typedByUser.get(normalizeUrl(rawUrl).url);
    return t !== undefined && at - t < 60 * 60_000;
  } catch {
    return false;
  }
};
const noteTyped = (rawUrl: unknown) => {
  try {
    typedByUser.set(normalizeUrl(rawUrl).url, Date.now());
  } catch {}
};

type Ctx = { json: (res: http.ServerResponse, status: number, body: unknown) => void; readJson: (req: http.IncomingMessage, limit?: number) => Promise<any> };
const answer = (extra: Record<string, unknown> = {}) => ({ ok: true, ...extra, services: view(), restart: restartNeeded() });

/** /api/one/services…: the panel (one.ts has checked the cookie and, for a change, the panel token). True: handled. */
export async function route(req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, ctx: Ctx): Promise<boolean> {
  try {
    if (p === '/api/one/services' && method === 'GET') return ctx.json(res, 200, { services: view(), kinds: KINDS, labels: LABELS }), true;
    if (p === '/api/one/services/probe' && method === 'POST') {
      const b = await ctx.readJson(req);
      noteTyped(b.url);
      return ctx.json(res, 200, await probe(b.url, b.kind, checkToken(b.token), b.model, b.protocol, b.language, b.health_path)), true;
    }
    if (p === '/api/one/services' && method === 'POST') {
      const b = await ctx.readJson(req);
      if (b.url) noteTyped(b.url);
      const old = b.id ? must(String(b.id)) : null;
      // A new address: what is there first (its kind when none is given, its API, models, voices).
      const moved = !old || (b.url && normalizeUrl(b.url).url !== old.url);
      const pr = moved && b.probe !== false ? await probe(b.url ?? old!.typed, b.kind || old?.kind || undefined, b.token === undefined ? old?.token : checkToken(b.token), b.model, b.protocol ?? old?.protocol, b.language ?? old?.language, b.health_path || old?.health_path) : null;
      const kind = b.kind || old?.kind || (pr?.kind ?? undefined);
      const before = old && !moved ? modelNow(old) : '';
      const e = upsert({ ...b, kind }, 'user', pr ? foundOf(pr) : {});
      await settleModel(e.id, before);
      return ctx.json(res, 200, answer({ service: entryView(e), probe: pr })), true;
    }
    const m = p.match(/^\/api\/one\/services\/([a-z][a-z0-9_-]{0,31})(?:\/(test|default|enable|disable|voices|models))?$/);
    if (!m) return false;
    const id = m[1]!;
    if (!m[2] && method === 'DELETE') return remove(id), ctx.json(res, 200, answer()), true;
    if (m[2] === 'voices' && method === 'GET') return ctx.json(res, 200, await voices(id)), true;
    if (m[2] === 'models' && method === 'GET') return ctx.json(res, 200, await models(id)), true;
    if (method !== 'POST' || !m[2]) return false;
    if (m[2] === 'test') {
      const pr = await test(id);
      return ctx.json(res, 200, answer({ probe: pr, service: entryView(must(id)) })), true;
    }
    if (m[2] === 'default') return setDefault(id), ctx.json(res, 200, answer()), true;
    return setEnabled(id, m[2] === 'enable'), ctx.json(res, 200, answer()), true;
  } catch (e) {
    if (e instanceof ServiceError) return ctx.json(res, e.status, { error: e.message }), true;
    throw e;
  }
}

/** Tests only: forget everything in memory. */
export const _reset = () => {
  stop();
  reg = { version: 1, services: [] };
  deps = null;
  typedByUser.clear();
  rechecked.clear();
};
