import { spawn } from 'node:child_process';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { openaiBase } from './asrclient.ts';
import { seedClaudeOnboarding } from './claudeseed.ts';
import { CodexParser, configToml } from './codexproto.ts';
import { config, paths } from './config.ts';
import * as engineInstall from './engineinstall.ts';
import { localEnv, seedScript } from './localproto.ts';
import * as svc from './oneservices.ts';
import { KEY_ENV, OPENCODE_ENV, OPENCODE_NPM, OPENCODE_SIZE, OPENCODE_VERSION, OpenCodeParser, opencodeConfig, REASONING, runArgs } from './opencodeproto.ts';
import * as piProto from './piproto.ts';
import * as qwenProto from './qwenproto.ts';
import { defaultSystemPath } from './runtime.ts';
import { scrubbedEnv } from './safeenv.ts';
import { parseToolset, resolveToolset, savedToolset, SOFT_SHELL_BADGE, softShellSupported, ToolsetError, toolsetText, type Toolset } from './toolset.ts';

// Kriya One EN1: open-source engines = a harness × a model endpoint (Settings → Assistant → Engines → Open source).
//   Harnesses   Claude Code (installed on first use, as ever), OpenAI's Codex CLI (in the image) and OpenCode (MIT;
//               downloaded on demand at the version pinned in opencodeproto.ts: engineinstall.ts).
//   My models   the llm services of Settings → Models & services (oneservices.ts): one registry, two views. Each is a
//               name, a base URL, an API style (what a probe found, else what the user said), a model id and an
//               optional key (kept like every service token: never in a view, a file the agent reads, or a verb).
//   Engines     any harness × model pair, with the harness's own settings (Claude Code: effort; Codex: reasoning
//               effort; OpenCode: temperature and reasoning effort), in $UPA_HOME/.one/oss-engines.json. The exact
//               same harness × model × settings is refused; the same pair with other settings is a named variant.
//               Removing a model removes its engines. Each engine has an id `<harness>·<model>` (`opencode·inkling-2-mini`,
//               a variant `…·<its name>`), which spawn_worker takes as `engine` (or `harness`).
// A worker on an engine: Claude Code runs as the `local` harness (Anthropic Messages) on that llm service; Codex gets a
// model provider of its own in the worker's CODEX_HOME (Responses API only: codexproto.ts) and never the ChatGPT
// sign-in; OpenCode runs headless with an opencode.json of its own (opencode.ts). Codex and OpenCode workers get the
// code graph (gortex, the `code-graph` tool) as an MCP server by default. In v1 only Claude Code engines may run the
// assistant itself; Codex and OpenCode engines are for workers.

export type OssHarness = 'claude' | 'codex' | 'opencode' | 'pi' | 'qwen';
export const OSS_HARNESSES: OssHarness[] = ['claude', 'codex', 'opencode', 'pi', 'qwen'];
/** The headless harnesses that take OpenCode's settings (temperature, reasoning effort) and download on demand. */
const ON_DEMAND_H: OssHarness[] = ['opencode', 'pi', 'qwen'];
const onDemand = (h: OssHarness) => ON_DEMAND_H.includes(h);
export type OssEngine = {
  id: string;
  harness: OssHarness;
  /** The llm service (Models & services) it runs on. */
  model: string;
  /** Its own name (a variant needs one); empty: "<harness> · <model's name>". */
  name: string;
  /** Claude Code: effort; Codex: reasoning effort. */
  effort?: string;
  /** OpenCode: temperature (absent: the model's default) and reasoning effort (absent: the model's default). */
  temperature?: number;
  reasoning?: string;
  /** NAT-SHELL1: the tools its workers' model gets (toolset.ts); absent: full. A worker's own `toolset` wins. */
  toolset?: Toolset;
  /** NAT-SHELL2: opt-in soft shell-first steering via system instruction (OpenCode, Codex). */
  shellSoft?: boolean;
  /** Offered to workers (the worker engine picker, spawn_worker). Off: "disabled". */
  workers: boolean;
  createdAt: string;
  /** The last Test: a tiny real prompt through the harness. */
  test?: { ok: boolean; at: string; ms: number; text: string; tokens?: { input_tokens: number; output_tokens: number } };
};
type Store = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void };

export class OssError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/** What each harness is, speaks and takes (the Open source tab shows it). */
export const HARNESS = {
  claude: {
    label: 'Claude Code',
    slug: 'claude-code',
    by: 'Anthropic',
    cli: 'claude' as engineInstall.CliId,
    licence: 'Proprietary (Anthropic Commercial Terms)',
    src: 'npm @anthropic-ai/claude-code',
    link: 'https://github.com/anthropics/claude-code',
    apis: ['anthropic'],
    knobs: ['effort'],
    packaged: true,
    assistant: true,
    what: 'Anthropic’s coding agent. With a model endpoint it talks Anthropic’s Messages API only (the “Local model” engine).',
  },
  codex: {
    label: 'Codex',
    slug: 'codex',
    by: 'OpenAI',
    cli: 'codex' as engineInstall.CliId,
    licence: 'Apache-2.0',
    src: 'npm @openai/codex (included with Kriya One)',
    link: 'https://github.com/openai/codex',
    apis: ['responses'],
    knobs: ['effort'],
    packaged: true,
    assistant: false,
    what: 'OpenAI’s coding agent. On your endpoint it needs the OpenAI Responses API (POST /v1/responses): current Codex no longer speaks Chat Completions. Its own model provider per worker: your ChatGPT sign-in is never used or touched.',
  },
  opencode: {
    label: 'OpenCode',
    slug: 'opencode',
    by: 'Anomaly (formerly SST)',
    cli: 'opencode' as engineInstall.CliId,
    licence: 'MIT',
    src: `npm ${OPENCODE_NPM} ${OPENCODE_VERSION} (OpenCode V2, + its native package for linux-arm64 / x64)`,
    link: 'https://github.com/anomalyco/opencode',
    apis: ['openai', 'anthropic'],
    knobs: ['temperature', 'reasoning'],
    packaged: false,
    assistant: false,
    what: 'The open-source coding agent for the terminal (formerly sst/opencode). Any OpenAI- or Anthropic-compatible endpoint. Downloaded on demand when you ask.',
  },
  pi: {
    label: 'Pi',
    slug: 'pi',
    by: 'Earendil',
    cli: 'pi' as engineInstall.CliId,
    licence: 'MIT',
    src: `npm ${piProto.PI_NPM} ${piProto.PI_VERSION}`,
    link: 'https://github.com/earendil-works/pi',
    apis: ['openai', 'anthropic'],
    knobs: ['temperature', 'reasoning'],
    packaged: false,
    assistant: false,
    what: 'A minimal, extensible coding agent (Mario Zechner’s pi, now Earendil’s). Any OpenAI- or Anthropic-compatible endpoint. Downloaded on demand when you ask.',
  },
  qwen: {
    label: 'Qwen Code',
    slug: 'qwen',
    by: 'Alibaba Qwen team',
    cli: 'qwen' as engineInstall.CliId,
    licence: 'Apache-2.0',
    src: `npm ${qwenProto.QWEN_NPM} ${qwenProto.QWEN_VERSION}`,
    link: 'https://github.com/QwenLM/qwen-code',
    apis: ['openai', 'anthropic'],
    knobs: ['temperature'],
    packaged: false,
    assistant: false,
    what: 'Qwen’s coding agent for the terminal (a Gemini CLI fork), tuned for Qwen3-Coder but fine with any OpenAI-compatible endpoint. Downloaded on demand when you ask.',
  },
} as const;
export const CODEX_EFFORTS = ['low', 'medium', 'high', 'xhigh'];
export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const NEEDS_RESPONSES = 'Codex needs the OpenAI Responses API (POST /v1/responses), which this endpoint doesn’t answer: use OpenCode for this model, or put a proxy that speaks Responses (e.g. LiteLLM) in front and add that address';
export const CLAUDE_NEEDS_ANTHROPIC = 'Claude Code talks Anthropic’s Messages API only and this model serves only the OpenAI API: use Codex or OpenCode for this model';

const FILE = 'oss-engines.json';
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._:/()+'·-]{0,59}$/u;
let store: Store | null = null;
let engines: OssEngine[] = [];
/** Who else follows a deleted engine (engineregistry.ts: its worker defaults go back to the assistant's engine). */
export const deleteHooks: ((id: string) => void)[] = [];
const testing = new Set<string>();

const save = () => store?.write(FILE, { version: 1, engines });
const now = () => new Date().toISOString();

export function init(s: Store) {
  store = s;
  const saved = s.read<{ engines?: OssEngine[] }>(FILE);
  engines = (Array.isArray(saved?.engines) ? saved!.engines : []).filter((e) => e && typeof e.id === 'string' && OSS_HARNESSES.includes(e.harness) && typeof e.model === 'string');
  // NAT-SHELL1: a saved toolset read leniently (a bad or "full" one: nothing, i.e. full).
  for (const e of engines) {
    const t = savedToolset(e.toolset);
    if (t && t !== 'full') e.toolset = t;
    else delete e.toolset;
    if (e.shellSoft === true && softShellSupported(e.harness)) e.shellSoft = true;
    else delete e.shellSoft;
  }
  // A model removed in Models & services takes its engines with it.
  if (!svc.removeHooks.includes(onModelRemoved)) svc.removeHooks.push(onModelRemoved);
}
/** Tests: back to nothing. */
export const _reset = () => void ((engines = []), (store = null));

const onModelRemoved = (e: svc.Entry) => {
  const gone = engines.filter((x) => x.model === e.id);
  if (!gone.length) return;
  engines = engines.filter((x) => x.model !== e.id);
  save();
  for (const g of gone) for (const h of deleteHooks) h(g.id);
  console.log(`kriya-one: ${e.label} removed with its engines: ${gone.map((g) => g.id).join(', ')}`);
};

export const enabled = () => !!store;
export const list = (): OssEngine[] => engines;
export const get = (id: string): OssEngine | null => engines.find((e) => e.id === id) ?? null;

// ---------------------------------------------------------------- models (the llm services)

const llm = (id: string): svc.Entry | null => {
  const e = svc.get(id);
  return e && e.kind === 'llm' ? e : null;
};
/** The APIs a model answers: what its probe found, else what the user said it speaks; null: not known. */
export function apisOf(m: Pick<svc.Entry, 'apis' | 'api' | 'apiStyle'>): svc.Apis | null {
  if (m.apis) return m.apis;
  if (m.apiStyle) return { anthropic: m.apiStyle !== 'openai', openai: m.apiStyle !== 'anthropic', responses: null };
  if (m.api) return { anthropic: m.api === 'anthropic', openai: m.api === 'openai', responses: null };
  return null;
}
/** "OpenAI + Anthropic" … as the chips say. */
export function styleOf(m: Pick<svc.Entry, 'apis' | 'api' | 'apiStyle'>): svc.ApiStyle | null {
  const a = apisOf(m);
  if (!a) return null;
  return a.anthropic && a.openai ? 'both' : a.anthropic ? 'anthropic' : a.openai ? 'openai' : null;
}
const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};
/** The base URL OpenAI clients get (…/v1), and the one Anthropic clients get (without /v1). */
export const openaiUrl = (url: string) => `${openaiBase(url)}/v1`;
export const anthropicUrl = (url: string) => openaiBase(url);

export const modelName = (m: svc.Entry) => (m.label && m.label !== svc.LABELS.llm ? m.label : m.model || m.id);

// ---------------------------------------------------------------- ids, labels, duplicates

/** A model id as an engine id's part: "Qwen/Qwen3-Coder-30B-A3B-Instruct" → "qwen3-coder-30b-a3b-instruct". */
export const slug = (s: string) => s.split('/').pop()!.toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'model';
export function labelOf(e: Pick<OssEngine, 'name' | 'harness' | 'model'>): string {
  if (e.name) return e.name;
  const m = llm(e.model);
  return `${HARNESS[e.harness].label} · ${m ? modelName(m) : e.model}`;
}
const settingsKey = (e: Pick<OssEngine, 'effort' | 'temperature' | 'reasoning' | 'toolset' | 'shellSoft'>) => JSON.stringify([e.effort ?? null, e.temperature ?? null, e.reasoning ?? null, ...(e.toolset ? [e.toolset] : []), ...(e.shellSoft ? ['soft'] : [])]);
const knobText = (e: OssEngine) => [!onDemand(e.harness) && e.effort ? `${e.harness === 'codex' ? 'reasoning effort' : 'effort'} ${e.effort}` : null, typeof e.temperature === 'number' ? `temperature ${e.temperature}` : null, e.reasoning ? `reasoning ${e.reasoning}` : null, e.toolset ? `toolset ${toolsetText(e.toolset)}` : null, e.shellSoft ? SOFT_SHELL_BADGE : null].filter(Boolean).join(' · ');

/** NAT-SHELL1: a toolset as an engine stores it (full: nothing). */
function cleanToolset(v: unknown): Toolset | undefined {
  try {
    const t = parseToolset(v);
    return t === 'full' ? undefined : t;
  } catch (e) {
    throw new OssError((e as ToolsetError).message);
  }
}

/** The settings an engine of this harness takes, checked (the rest is dropped). */
function cleanSettings(h: OssHarness, b: Record<string, unknown>): Pick<OssEngine, 'effort' | 'temperature' | 'reasoning'> {
  const out: Pick<OssEngine, 'effort' | 'temperature' | 'reasoning'> = {};
  if (h === 'claude' || h === 'codex') {
    const list = h === 'claude' ? CLAUDE_EFFORTS : CODEX_EFFORTS;
    const v = String(b.effort ?? 'medium');
    if (!list.includes(v)) throw new OssError(`${h === 'claude' ? 'Effort' : 'Reasoning effort'} is one of ${list.join(', ')}`);
    out.effort = v;
  } else {
    if (b.temperature !== undefined && b.temperature !== null && b.temperature !== '') {
      const t = Number(b.temperature);
      if (!Number.isFinite(t) || t < 0 || t > 2) throw new OssError('Temperature is a number from 0 to 2 (or the model’s default)');
      out.temperature = Math.round(t * 100) / 100;
    }
    if (b.reasoning !== undefined && b.reasoning !== null && b.reasoning !== '') {
      if (!(REASONING as readonly string[]).includes(String(b.reasoning))) throw new OssError(`Reasoning effort is one of ${REASONING.join(', ')} (or the model’s default)`);
      out.reasoning = String(b.reasoning);
    }
  }
  return out;
}

/** Why this harness can't run on this model (an API it doesn't speak), or null. */
export function apiClash(h: OssHarness, m: svc.Entry): string | null {
  const a = apisOf(m);
  if (!a) return null;
  if (h === 'claude' && !a.anthropic) return CLAUDE_NEEDS_ANTHROPIC;
  if (h === 'codex' && !a.openai && !a.responses) return 'Codex talks the OpenAI Responses API only and this model serves only Anthropic’s Messages API: use Claude Code or OpenCode for this model';
  if (onDemand(h) && !a.openai && !a.anthropic) return `${HARNESS[h].label} needs an OpenAI- or Anthropic-compatible endpoint`;
  return null;
}

/** POST /api/one/oss/engines: { harness, model, name?, effort?, temperature?, reasoning?, workers? }. */
export function create(b: Record<string, unknown>): OssEngine {
  if (!store) throw new OssError('open-source engines are in Kriya One only', 409);
  const harness = String(b.harness ?? '') as OssHarness;
  if (!OSS_HARNESSES.includes(harness)) throw new OssError(`the harness is ${OSS_HARNESSES.join(', ')}`);
  const m = llm(String(b.model ?? ''));
  if (!m) throw new OssError('pick a model (My models, or Settings → Models & services → Local models)', 404);
  if (!m.model) throw new OssError(`${modelName(m)} names no model id: edit it and give its model id`);
  const clash = apiClash(harness, m);
  if (clash) throw new OssError(clash, 409);
  const name = String(b.name ?? '').replace(/\s+/g, ' ').trim();
  if (name && !NAME_RE.test(name)) throw new OssError('the name is up to 60 letters, digits, spaces and . _ : / ( ) + · -');
  const e: OssEngine = { id: '', harness, model: m.id, name, ...cleanSettings(harness, b), ...(cleanToolset(b.toolset) ? { toolset: cleanToolset(b.toolset) } : {}), ...(b.shellSoft === true && softShellSupported(harness) ? { shellSoft: true } : {}), workers: b.workers !== false, createdAt: now() };
  const same = engines.filter((x) => x.harness === e.harness && x.model === e.model);
  const twin = same.find((x) => settingsKey(x) === settingsKey(e));
  if (twin) throw new OssError(`${labelOf(twin)} already exists with the same settings: open it in the list, or change a setting and give the variant a name`, 409);
  if (same.length && !name) throw new OssError(`${HARNESS[harness].label} · ${modelName(m)} exists already (${same.map(labelOf).join(', ')}). A variant with other settings is fine: give it a name, e.g. “${HARNESS[harness].label} · ${modelName(m)} (creative)”`, 409);
  if (engines.some((x) => labelOf(x).toLowerCase() === labelOf(e).toLowerCase())) throw new OssError(`An engine is called “${labelOf(e)}” already: pick another name`, 409);
  const base = `${HARNESS[harness].slug}·${slug(m.model)}`;
  let id = same.length ? `${base}·${slug(name)}` : base;
  for (let i = 2; engines.some((x) => x.id === id); i++) id = `${base}·${same.length ? `${slug(name)}-` : ''}${i}`;
  e.id = id;
  engines.push(e);
  save();
  return e;
}

/** POST /api/one/oss/engines/<id>: { name?, effort?, temperature?, reasoning?, toolset?, workers? } (a partial change). */
export function update(id: string, b: Record<string, unknown>): OssEngine {
  const e = get(id);
  if (!e) throw new OssError(`no engine ${id}`, 404);
  const next: OssEngine = { ...e };
  if (b.workers !== undefined) next.workers = b.workers === true;
  if (['effort', 'temperature', 'reasoning'].some((k) => b[k] !== undefined)) {
    const s = cleanSettings(e.harness, { effort: e.effort, temperature: e.temperature, reasoning: e.reasoning, ...b });
    delete next.effort, delete next.temperature, delete next.reasoning;
    Object.assign(next, s);
  }
  if (b.toolset !== undefined) {
    const t = cleanToolset(b.toolset);
    delete next.toolset;
    if (t) next.toolset = t;
  }
  if (b.shellSoft !== undefined) {
    delete next.shellSoft;
    if (b.shellSoft === true && softShellSupported(e.harness)) next.shellSoft = true;
  }
  if (b.name !== undefined) {
    const name = String(b.name ?? '').replace(/\s+/g, ' ').trim();
    if (name && !NAME_RE.test(name)) throw new OssError('the name is up to 60 letters, digits, spaces and . _ : / ( ) + · -');
    next.name = name;
  }
  const others = engines.filter((x) => x !== e);
  if (others.some((x) => x.harness === next.harness && x.model === next.model && settingsKey(x) === settingsKey(next))) throw new OssError('another engine has these exact settings on this model already', 409);
  if (others.some((x) => labelOf(x).toLowerCase() === labelOf(next).toLowerCase())) throw new OssError(`An engine is called “${labelOf(next)}” already: pick another name`, 409);
  if (settingsKey(next) !== settingsKey(e)) delete next.test;
  engines[engines.indexOf(e)] = next;
  save();
  return next;
}

export function remove(id: string) {
  const e = get(id);
  if (!e) throw new OssError(`no engine ${id}`, 404);
  engines = engines.filter((x) => x !== e);
  save();
  for (const h of deleteHooks) h(id);
}

/** Remove a model (Models & services' llm service) and every engine on it. */
export function removeModel(modelId: string) {
  const m = llm(modelId);
  if (!m) throw new OssError(`no model ${modelId}`, 404);
  svc.remove(m.id); // onModelRemoved drops its engines
}

// ---------------------------------------------------------------- status

export type Status = { state: 'ready' | 'disabled' | 'harness-missing' | 'downloading' | 'model-unreachable' | 'model-missing' | 'api' | 'needs-responses'; text: string; why: string | null; fix: 'download' | 'model' | 'api' | null };

const cliState = (h: OssHarness): engineInstall.CliStatus | null => (engineInstall.enabled() ? engineInstall.status(HARNESS[h].cli) : null);
/** Is the harness's CLI here? (outside the container, where nothing is installed by Kriya: on the PATH or not) */
export function harnessReady(h: OssHarness): boolean {
  const s = cliState(h);
  if (s) return s.state === 'installed' || s.state === 'outdated';
  return !!engineInstall.resolveBin(HARNESS[h].cli);
}

export function statusOf(e: OssEngine): Status {
  const H = HARNESS[e.harness];
  const m = llm(e.model);
  if (!m) return { state: 'model-missing', text: 'model removed', why: 'Its model is not in Models & services any more.', fix: null };
  const cli = cliState(e.harness);
  if (cli?.state === 'installing') return { state: 'downloading', text: `downloading ${H.label}`, why: `${H.label} is being downloaded: the engine is ready when it finishes.`, fix: null };
  if (!harnessReady(e.harness)) return { state: 'harness-missing', text: 'harness not installed', why: `${H.label} isn’t installed here yet${H.packaged ? '' : ' (downloaded on demand)'}.${cli?.error ? ` ${cli.error}` : ''}`, fix: 'download' };
  const clash = apiClash(e.harness, m);
  if (clash) return { state: 'api', text: e.harness === 'claude' ? 'needs Anthropic API' : 'API not spoken', why: `${clash}.`, fix: 'api' };
  if (e.harness === 'codex' && apisOf(m)?.responses === false) return { state: 'needs-responses', text: 'needs Responses API', why: `${NEEDS_RESPONSES}.`, fix: 'api' };
  if (!m.enabled) return { state: 'model-unreachable', text: 'model turned off', why: `${modelName(m)} is turned off in Models & services.`, fix: 'model' };
  if (m.lastCheck && !m.lastCheck.ok) return { state: 'model-unreachable', text: 'model unreachable', why: `${modelName(m)} didn’t answer at ${m.typed}${m.lastCheck.error ? ` (${m.lastCheck.error})` : ''}.`, fix: 'model' };
  if (!e.workers) return { state: 'disabled', text: 'disabled', why: null, fix: null };
  return { state: 'ready', text: 'ready', why: null, fix: null };
}
/** Can a worker run on it now? (disabled: not offered to workers) */
export const usable = (e: OssEngine) => statusOf(e).state === 'ready';

// ---------------------------------------------------------------- views

export function modelView(m: svc.Entry) {
  return {
    id: m.id,
    name: modelName(m),
    url: m.typed,
    host: hostOf(m.typed),
    modelId: m.model ?? '',
    models: m.models ?? [],
    style: styleOf(m),
    apis: apisOf(m),
    declared: m.apiStyle ?? null,
    hasKey: !!m.token,
    context: m.context ?? null,
    vision: m.vision ?? null,
    enabled: m.enabled,
    lastCheck: m.lastCheck ?? null,
    usedBy: engines.filter((e) => e.model === m.id).map((e) => ({ id: e.id, label: labelOf(e) })),
  };
}
export function engineView(e: OssEngine) {
  const m = llm(e.model);
  const cli = cliState(e.harness);
  // NAT-SHELL1: what its workers' toolset is, and whether this harness honours it (else plainly: full tools).
  const ts = resolveToolset(e.toolset, e.harness, m?.vision === true, { shellSoft: !!e.shellSoft });
  return {
    ...e,
    toolset: e.toolset ?? 'full',
    toolsetSupported: ts.mode !== 'full' || !e.toolset,
    toolsetNote: ts.note ?? null,
    shellSoft: !!e.shellSoft,
    softShellSupported: softShellSupported(e.harness),
    label: labelOf(e),
    harnessLabel: HARNESS[e.harness].label,
    harnessVersion: cli?.version ?? null,
    modelId: m?.model ?? '',
    modelName: m ? modelName(m) : e.model,
    host: m ? hostOf(m.typed) : '',
    knobs: knobText(e),
    status: statusOf(e),
    testing: testing.has(e.id),
    assistantOk: HARNESS[e.harness].assistant,
  };
}
export function harnessView(h: OssHarness) {
  const H = HARNESS[h];
  const cli = cliState(h);
  return {
    id: h,
    label: H.label,
    by: H.by,
    licence: H.licence,
    src: H.src,
    link: H.link,
    apis: H.apis,
    knobs: H.knobs,
    packaged: H.packaged,
    assistant: H.assistant,
    what: H.what,
    ready: harnessReady(h),
    cli,
    ...(h === 'opencode' ? { size: OPENCODE_SIZE, want: OPENCODE_VERSION } : h === 'pi' ? { size: piProto.PI_SIZE, want: piProto.PI_VERSION } : h === 'qwen' ? { size: qwenProto.QWEN_SIZE, want: qwenProto.QWEN_VERSION } : {}),
    usedBy: engines.filter((e) => e.harness === h).length,
  };
}
export const view = () => ({
  harnesses: OSS_HARNESSES.map(harnessView),
  models: svc.list().filter((s) => s.kind === 'llm').map(modelView),
  engines: engines.map(engineView),
  efforts: { claude: CLAUDE_EFFORTS, codex: CODEX_EFFORTS, reasoning: REASONING },
  installs: engineInstall.enabled(),
});

// ---------------------------------------------------------------- what a worker runs on

/**
 * An engine for a host worker on a joined machine (en1-hosts' spawn_host_worker, CONTRACT §4): at merge time
 * `setEngineResolver((_agent, ref) => oss.hostEngine(ref))`. The endpoint as the harness wants it (OpenAI: …/v1;
 * Anthropic: without /v1), the key only here (it travels in the call's env on the machine, never in files or argv).
 */
export function hostEngine(ref: string): { id: string; label: string; harness: OssHarness; endpoint: { url: string; api: 'openai' | 'anthropic'; model: string; key?: string; context?: number; vision?: boolean }; effort?: string; temperature?: number; reasoning?: string; toolset?: Toolset; shellSoft?: boolean } | null {
  const e = resolve(ref);
  if (!e || !llm(e.model)) return null;
  const r = runtime(e.id);
  const api: 'openai' | 'anthropic' = e.harness === 'claude' ? 'anthropic' : e.harness === 'codex' ? 'openai' : r.api === 'anthropic' ? 'anthropic' : 'openai';
  // NAT-PI1 / NAT-SHELL1 / NAT-SHELL2: the probed context and vision travel with the endpoint (Pi's models.json there), plus toolset and soft steering.
  return { id: e.id, label: r.label, harness: e.harness, endpoint: { url: api === 'anthropic' ? r.anthropicUrl : r.openaiUrl, api, model: r.modelId, ...(r.key ? { key: r.key } : {}), ...(r.context ? { context: r.context } : {}), vision: r.vision }, ...(e.effort ? { effort: e.effort } : {}), ...(typeof e.temperature === 'number' ? { temperature: e.temperature } : {}), ...(e.reasoning ? { reasoning: e.reasoning } : {}), ...(e.toolset ? { toolset: e.toolset } : {}), ...(e.shellSoft ? { shellSoft: true } : {}) };
}

/** An engine named by id (or by its label, case aside). */
export function resolve(ref: string): OssEngine | null {
  const r = ref.trim();
  return get(r) ?? engines.find((e) => e.id.toLowerCase() === r.toLowerCase() || labelOf(e).toLowerCase() === r.toLowerCase()) ?? null;
}

/** The endpoint, model and settings a worker's Codex or OpenCode runs with (the key from the service, never shown). */
export function runtime(id: string) {
  const e = get(id);
  if (!e) throw new OssError(`no engine ${id} (deleted?)`, 404);
  const m = llm(e.model);
  if (!m) throw new OssError(`${labelOf(e)}: its model is gone from Models & services`, 404);
  const a = apisOf(m);
  return {
    engine: e,
    label: labelOf(e),
    name: modelName(m),
    modelId: svc.modelNow(m),
    openaiUrl: openaiUrl(m.url),
    anthropicUrl: anthropicUrl(m.url),
    /** OpenCode: the OpenAI API when the model speaks it (or nothing is known), else Anthropic's. */
    api: (a && !a.openai && a.anthropic ? 'anthropic' : 'openai') as 'openai' | 'anthropic',
    context: m.context,
    /** NAT-SHELL1: the model sees images (the service's probe, or the user said); unknown: no. */
    vision: m.vision === true,
    key: m.token ?? '',
  };
}

/** The code-graph tool's lines in an open-source worker's instructions (gortex comes pre-configured). */
export const GORTEX_LINE = 'The `code-graph` MCP server (gortex) indexes the repo you work in: use its tools (search_symbols, get_callers, explore, get_repo_outline) to find code before reading files one by one.';

// ---------------------------------------------------------------- Test: a tiny real prompt through the harness

const TEST_PROMPT = 'Reply with the single word: ready';

function run(file: string, args: string[], env: Record<string, string>, cwd: string, ms: number, stdinText?: string): Promise<{ code: number | null; out: string; err: string }> {
  const c = { file: file, args: args, env: env };
  return new Promise((resolve) => {
    const p = spawn(c.file, c.args, { env: c.env, cwd, stdio: [stdinText !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'], windowsHide: true });
    if (stdinText !== undefined) p.stdin?.end(stdinText);
    let out = '';
    let err = '';
    p.stdout?.on('data', (d) => (out += d).length > 4_000_000 && p.kill('SIGKILL'));
    p.stderr?.on('data', (d) => (err = (err + d).slice(-20_000)));
    const t = setTimeout(() => p.kill('SIGKILL'), ms);
    p.on('error', (e) => (clearTimeout(t), resolve({ code: 127, out, err: e.message })));
    p.on('close', (code) => (clearTimeout(t), resolve({ code, out, err })));
  });
}

/** Remove a test folder: the harness ran as the sessions' user and may have left 0700 folders (Claude Code's config). */
async function removeTree(d: string) {
  try {
    fs.rmSync(d, { recursive: true, force: true });
    return;
  } catch {}
  if (process.platform === 'win32') return;
  const c = { file: 'rm', args: ['-rf', '--', d], env: { PATH: defaultSystemPath() } };
  await new Promise<void>((resolve) => {
    const p = spawn(c.file, c.args, { env: c.env, stdio: 'ignore', windowsHide: true });
    p.on('error', () => resolve());
    p.on('close', () => resolve());
  });
  fs.rmSync(d, { recursive: true, force: true });
}

/** A folder for a test run, writable by the sessions' user (as a worker's state folder). */
async function testDir(id: string) {
  const d = paths.session(`etest-${slug(id)}`);
  await removeTree(d);
  fs.mkdirSync(path.join(d, 'work'), { recursive: true });
  return d;
}

/** The environment a harness gets on an engine (tests and workers alike): the key in KRIYA_ENGINE_KEY / Anthropic's. */
export function harnessEnv(id: string, dir: string): Record<string, string> {
  const r = runtime(id);
  const e = r.engine;
  // DT3: a worker's (and a test run's) Claude Code keeps no auto-memory.
  if (e.harness === 'claude') return { ...localEnv({ url: r.anthropicUrl, model: r.modelId, ...(r.key ? { token: r.key } : {}) }, path.join(dir, 'claude-local')), CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' };
  if (e.harness === 'codex') return { CODEX_HOME: path.join(dir, 'codex'), [KEY_ENV]: r.key || 'none' };
  if (e.harness === 'pi') return { ...piProto.PI_ENV, [KEY_ENV]: r.key || 'none', PI_CODING_AGENT_DIR: path.join(dir, 'pi') };
  if (e.harness === 'qwen') return { ...qwenProto.QWEN_ENV, [KEY_ENV]: r.key || 'none', QWEN_HOME: path.join(dir, 'qwen'), ...qwenProto.keyEnv({ api: r.api, baseUrl: r.api === 'anthropic' ? r.anthropicUrl : r.openaiUrl, key: r.key }) };
  return { ...OPENCODE_ENV, [KEY_ENV]: r.key || 'none', OPENCODE_CONFIG: path.join(dir, 'opencode', 'opencode.json'), XDG_CONFIG_HOME: path.join(dir, 'opencode', 'config'), XDG_DATA_HOME: path.join(dir, 'opencode', 'data'), XDG_STATE_HOME: path.join(dir, 'opencode', 'state'), XDG_CACHE_HOME: path.join(dir, 'opencode', 'cache') };
}

/** Test: the harness answers a tiny prompt on the model (Claude Code -p, codex exec, opencode run). */
export async function testEngine(id: string): Promise<OssEngine['test']> {
  const e = get(id);
  if (!e) throw new OssError(`no engine ${id}`, 404);
  const st = statusOf(e);
  if (!['ready', 'disabled', 'model-unreachable', 'needs-responses'].includes(st.state)) throw new OssError(st.why ?? st.text, 409);
  if (testing.has(id)) throw new OssError('a test of it is running', 409);
  testing.add(id);
  const t0 = Date.now();
  try {
    const r = runtime(id);
    const dir = await testDir(id);
    const cwd = path.join(dir, 'work');
    const env: Record<string, string> = { ...scrubbedEnv(), HOME: process.env.HOME || process.env.USERPROFILE || os.tmpdir(), ...harnessEnv(id, dir) };
    let res: NonNullable<OssEngine['test']>;
    if (e.harness === 'claude') {
      const cd = env.CLAUDE_CONFIG_DIR!;
      const o = process.platform === 'win32'
        ? (seedClaudeOnboarding([cwd], { configDir: cd, theme: 'dark' }), await run(config.claudeBin, ['-p', TEST_PROMPT, '--output-format', 'json', '--model', r.modelId, '--effort', e.effort ?? 'medium'], env, cwd, 240_000))
        : await run('bash', ['-c', `${seedScript(cd, cwd)}exec "$0" -p "$1" --output-format json --model "$2" --effort "$3"`, config.claudeBin, TEST_PROMPT, r.modelId, e.effort ?? 'medium'], env, cwd, 240_000);
      let j: any = null;
      try {
        j = JSON.parse(o.out.slice(o.out.indexOf('{')));
      } catch {}
      const ok = o.code === 0 && j && !j.is_error && typeof j.result === 'string';
      res = { ok, at: now(), ms: Date.now() - t0, text: ok ? `${labelOf(e)} answered “${short(j.result, 60)}” in ${secs(Date.now() - t0)}.` : `Claude Code: ${short(j?.result ?? (o.err || o.out) ?? `exit ${o.code}`, 300)}`, ...(j?.usage ? { tokens: { input_tokens: Number(j.usage.input_tokens) || 0, output_tokens: Number(j.usage.output_tokens) || 0 } } : {}) };
    } else if (e.harness === 'codex') {
      fs.mkdirSync(env.CODEX_HOME!, { recursive: true });
      fs.writeFileSync(path.join(env.CODEX_HOME!, 'config.toml'), configToml({ model: r.modelId, effort: e.effort, sandbox: 'danger-full-access', upaUrl: 'http://127.0.0.1:9/mcp', tokenEnv: 'UPA_TOKEN', provider: { name: r.name, baseUrl: r.openaiUrl, envKey: KEY_ENV, context: r.context } }).replace(/\n\[mcp_servers\.upa\][\s\S]*?(?=\n\[|$)/, '\n'), { mode: 0o640 });
      const o = await run(config.codexBin, ['exec', '--json', '--skip-git-repo-check', TEST_PROMPT], env, cwd, 240_000);
      const p = new CodexParser();
      for (const l of o.out.split('\n')) p.feed(l);
      const ok = p.completed && !p.failed && !!p.lastText;
      const err = p.error ?? o.err.trim().split('\n').pop() ?? `exit ${o.code}`;
      res = { ok, at: now(), ms: Date.now() - t0, text: ok ? `${labelOf(e)} answered “${short(p.lastText, 60)}” in ${secs(Date.now() - t0)}.` : /404|not found/i.test(err) && /responses/i.test(err) ? `${NEEDS_RESPONSES} (${short(err, 160)}).` : `Codex: ${short(err, 300)}`, ...(p.usage ? { tokens: p.usage } : {}) };
      // What it learnt about the endpoint: Responses answered (or a 404 on it).
      const m = llm(e.model);
      if (m && ok) m.apis = { ...(apisOf(m) ?? { anthropic: false, openai: true, responses: null }), responses: true };
      else if (m && /404/.test(err) && /responses/i.test(err)) m.apis = { ...(apisOf(m) ?? { anthropic: false, openai: true, responses: null }), responses: false };
    } else if (e.harness === 'pi' || e.harness === 'qwen') {
      res = await testHeadless(e, dir, env, cwd, t0);
    } else {
      fs.mkdirSync(path.dirname(env.OPENCODE_CONFIG!), { recursive: true });
      fs.writeFileSync(env.OPENCODE_CONFIG!, JSON.stringify(opencodeConfig({ baseUrl: r.api === 'anthropic' ? `${r.anthropicUrl}/v1` : r.openaiUrl, api: r.api, modelId: r.modelId, modelName: r.name, context: r.context, temperature: e.temperature ?? null }), null, 2), { mode: 0o640 });
      const o = await run(config.opencodeBin, [...runArgs({ modelId: r.modelId, reasoning: e.reasoning }), '--', TEST_PROMPT], env, cwd, 240_000);
      const p = new OpenCodeParser();
      for (const l of o.out.split('\n')) p.feed(l);
      const ok = o.code === 0 && !p.failed && !!p.lastText;
      res = { ok, at: now(), ms: Date.now() - t0, text: ok ? `${labelOf(e)} answered “${short(p.lastText, 60)}” in ${secs(Date.now() - t0)}.` : `OpenCode: ${short(p.error ?? (o.err.trim().split('\n').slice(-2).join(' ') || `exit ${o.code}`), 300)}`, ...(p.usage ? { tokens: p.usage } : {}) };
    }
    const cur = get(id);
    if (cur) {
      cur.test = res;
      save();
    }
    await removeTree(dir).catch(() => {});
    return res;
  } finally {
    testing.delete(id);
  }
}
/** Test on Pi or Qwen Code: one headless run of the tiny prompt (no MCP servers: the endpoint and harness only). */
async function testHeadless(e: OssEngine, dir: string, env: Record<string, string>, cwd: string, t0: number): Promise<NonNullable<OssEngine['test']>> {
  const { ADAPTERS } = await import('./osssession.ts');
  const h = e.harness as 'pi' | 'qwen';
  const a = ADAPTERS[h];
  const w = a.prepare(dir, null, e.id, null);
  const o = await run(a.bin(), w.args, { ...env, ...(h === 'qwen' ? { OPENAI_API_KEY: env.OPENAI_API_KEY ?? env[KEY_ENV] ?? 'none' } : {}) }, cwd, 240_000, TEST_PROMPT);
  const p = a.parser();
  for (const l of o.out.split('\n')) p.feed(l);
  const ok = o.code === 0 && !p.failed && !!p.lastText;
  const err = p.error ?? (o.err.split('\n').filter((l) => l.trim() && !/^Warning: Node\.js/.test(l)).slice(-2).join(' ') || `exit ${o.code}`);
  return { ok, at: now(), ms: Date.now() - t0, text: ok ? `${labelOf(e)} answered “${short(p.lastText, 60)}” in ${secs(Date.now() - t0)}.` : `${HARNESS[h].label}: ${short(err, 300)}`, ...(p.usage ? { tokens: p.usage } : {}) };
}
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const short = (s: unknown, n: number) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

// ---------------------------------------------------------------- Test a model (My models → Test)

/** Does the model call a tool it is given, over the OpenAI Chat API? (Anthropic-only models: svc.llmCheck.) */
export async function openaiToolCheck(url: string, token: string | undefined, model: string, fetcher: typeof fetch = fetch): Promise<{ ok: boolean; note: string; ms: number; tps: number | null }> {
  const t0 = performance.now();
  const tool = { type: 'function', function: { name: 'get_time', description: 'The current time in a time zone.', parameters: { type: 'object', properties: { zone: { type: 'string', description: 'An IANA time zone, e.g. UTC' } }, required: ['zone'] } } };
  try {
    const r = await fetcher(`${openaiUrl(url)}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ model, max_tokens: 1024, tools: [tool], messages: [{ role: 'user', content: 'What time is it in UTC? Use the get_time tool.' }] }), signal: AbortSignal.timeout(120_000) });
    const j: any = await r.json().catch(() => null);
    const ms = Math.round(performance.now() - t0);
    const out = Number(j?.usage?.completion_tokens) || 0;
    const tps = out && ms ? Math.round((out / ms) * 1000) : null;
    if (!r.ok) return { ok: false, note: `a request with a tool failed (HTTP ${r.status})`, ms, tps };
    const used = (j?.choices?.[0]?.message?.tool_calls ?? []).some((c: any) => c?.function?.name === 'get_time');
    return { ok: used, note: used ? 'it called a tool when asked' : 'it answered without calling the tool it was given: coding agents need a model with good tool calling', ms, tps };
  } catch (e) {
    return { ok: false, note: `a request with a tool failed (${(e as Error).message})`, ms: Math.round(performance.now() - t0), tps: null };
  }
}

/** My models → Test: reachable, its APIs and context (the probe, kept on it), and tool calling. */
export async function testModel(id: string) {
  const m = llm(id);
  if (!m) throw new OssError(`no model ${id}`, 404);
  const probe = await svc.test(id);
  const cur = llm(id)!;
  const a = apisOf(cur);
  let tools: { ok: boolean; note: string } | null = null;
  let tps: number | null = null;
  if (probe.ok && cur.model) {
    if (a?.openai) {
      const t = await openaiToolCheck(cur.url, cur.token, cur.model);
      tools = { ok: t.ok, note: t.note };
      tps = t.tps;
    } else if (a?.anthropic) tools = (await svc.llmCheck(cur.typed, cur.token, cur.model)).tools;
  }
  const parts = probe.ok ? [`${cur.model || 'its model'} answered`, cur.context ? `${Math.round(cur.context / 1024)}k context` : null, styleOf(cur) ? { both: 'OpenAI + Anthropic APIs', openai: 'OpenAI API', anthropic: 'Anthropic API' }[styleOf(cur)!] : null, a?.responses === true ? 'Responses API too' : a?.responses === false ? 'no Responses API (Codex can’t use it)' : null, tps ? `${tps} tok/s` : null, tools ? (tools.ok ? 'tool calling works' : tools.note) : null].filter(Boolean) : [];
  return { ok: probe.ok && (tools?.ok ?? true), text: probe.ok ? `${parts.join(' · ')}.` : probe.error ?? probe.notes.join('; ') ?? 'it didn’t answer', probe, tools, tps, model: modelView(cur) };
}

// ---------------------------------------------------------------- the master's CLAUDE.md and list_engines

/** For list_engines: each engine, its status and whether a worker can use it. */
export const forAssistant = () =>
  engines.map((e) => {
    const s = statusOf(e);
    const m = llm(e.model);
    return { engine: e.id, label: labelOf(e), harness: HARNESS[e.harness].label, model: m?.model ?? '', endpoint: m ? hostOf(m.typed) : '', settings: knobText(e) || null, status: s.text, ...(s.why ? { why: s.why } : {}), workers: e.workers, assistant: HARNESS[e.harness].assistant };
  });

/** The lines of `## Engines and delegation` about open-source engines (empty when there are none). */
export function section(): string {
  if (!engines.length) return '';
  const lines = engines.map((e) => {
    const s = statusOf(e);
    return `- **${labelOf(e)}** (\`engine: "${e.id}"\`): ${s.state === 'ready' ? 'ready' : s.text}${s.state !== 'ready' && s.why ? ` (${short(s.why, 140)})` : ''}${knobText(e) ? `; ${knobText(e)}` : ''}.`;
  });
  return `Open-source engines (a harness on the user's own model endpoint; no quota; workers only, except Claude Code ones):

${lines.join('\n')}

Run a worker on one with \`spawn_worker({…, engine: "<id>"})\` (only when it is ready; one that is disabled or not ready:
say so and why). They suit bounded, well-specified coding and mechanical jobs; check their work.
`;
}

// ---------------------------------------------------------------- the panel

type Ctx = { json: (res: http.ServerResponse, status: number, body: unknown) => void; readJson: (req: http.IncomingMessage, limit?: number) => Promise<any> };

/** /api/one/oss…: Settings → Assistant → Engines → Open source (one.ts checked the cookie and the panel token). */
export async function route(req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, ctx: Ctx): Promise<boolean> {
  if (!p.startsWith('/api/one/oss')) return false;
  try {
    if (p === '/api/one/oss' && method === 'GET') {
      // The harnesses' versions (the on-demand ones aren't looked at when Kriya One starts): a minute-old answer is kept.
      if (engineInstall.enabled()) await Promise.all(OSS_HARNESSES.map((h) => engineInstall.check(HARNESS[h].cli).catch(() => null)));
      return ctx.json(res, 200, view()), true;
    }
    if (p === '/api/one/oss/engines' && method === 'POST') {
      const e = create(await ctx.readJson(req));
      return ctx.json(res, 200, { engine: engineView(e), ...view() }), true;
    }
    const h = p.match(/^\/api\/one\/oss\/harness\/(claude|codex|opencode|pi|qwen)\/(install|uninstall)$/);
    if (h && method === 'POST') {
      const cli = HARNESS[h[1] as OssHarness].cli;
      if (!engineInstall.enabled()) throw new OssError('downloads happen in an installed Kriya One only', 409);
      if (h[2] === 'install') void engineInstall.install(cli, 'Download in Settings → Engines → Open source');
      else await engineInstall.uninstall(cli).catch((e) => Promise.reject(new OssError((e as Error).message, 409)));
      return ctx.json(res, 200, view()), true;
    }
    const mm = p.match(/^\/api\/one\/oss\/models\/([a-z][a-z0-9_-]{0,31})$/);
    if (mm && method === 'DELETE') return removeModel(mm[1]!), ctx.json(res, 200, view()), true;
    const mt = p.match(/^\/api\/one\/oss\/models\/([a-z][a-z0-9_-]{0,31})\/test$/);
    if (mt && method === 'POST') return ctx.json(res, 200, { result: await testModel(mt[1]!), ...view() }), true;
    const em = p.match(/^\/api\/one\/oss\/engines\/([^/]{1,140})(?:\/(test))?$/);
    if (em) {
      const id = decodeURIComponent(em[1]!);
      if (!em[2] && method === 'DELETE') return remove(id), ctx.json(res, 200, view()), true;
      if (!em[2] && method === 'POST') return ctx.json(res, 200, { engine: engineView(update(id, await ctx.readJson(req))), ...view() }), true;
      if (em[2] === 'test' && method === 'POST') {
        const t = await testEngine(id);
        return ctx.json(res, 200, { test: t, ...view() }), true;
      }
    }
    return ctx.json(res, 404, { error: 'not found' }), true;
  } catch (e) {
    if (e instanceof OssError || e instanceof svc.ServiceError) return ctx.json(res, e.status, { error: e.message }), true;
    throw e;
  }
}
