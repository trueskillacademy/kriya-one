import { claudeProblem } from './claudeplan.ts';
import fs from 'node:fs';
import path from 'node:path';
import { AGY_EFFORTS, type AgyUsage } from './agyproto.ts';
import * as autoCompact from './autocompact.ts';
import { codexSeen } from './codexlock.ts';
import { config, paths } from './config.ts';
import { claudeModels } from './claudemodels.ts';
import * as engines from './enginelogin.ts';
import * as engineUsage from './engineusage.ts';
import * as engineInstall from './engineinstall.ts';
import { oneHostLink } from './onehostlink.ts';
import * as oss from './ossengines.ts';
import { registerOneSetting } from './onesettingsreg.ts';
import { canonicalSlug, installedOf, listTools, unreadableOf } from './tools.ts';
import { parseToolset, savedToolset, softShellSupported, ToolsetError, toolsetText, type Toolset } from './toolset.ts';
import { rateLimits, type RateLimits, type UsageLimit } from './usage.ts';

// Kriya One's engine registry (0.4.5, N2b/N2/N2c/N2d/N9): what is installed and signed in INSIDE the container (Claude
// Code, Codex, Antigravity, the local model), with the account (never a secret), the models, the effort options and the
// quota left where the engine says; the machines' engines (Kriya Host reports them, host/engines.go); and what workers
// use by default per kind of task. Settings → Assistant → Engines shows it (web/one/cards/engines.js), and the master's
// CLAUDE.md gets it as "## Engines and delegation" (enginesSection), with the rules for handing work to an engine.
// Checked at start, every 15 minutes, and at once (agy asked again: refresh's `fresh`) after an install or upgrade of
// an engine's CLI, a sign-in or sign-out, or when asked; the state view never waits for a check. What Codex and Antigravity
// used of their limits has its own clock (engineusage.ts: after a turn, else hourly): a check reads it only when that is due.
// Its settings live in $UPA_HOME/.one/engines.json: workerDefaults (per task kind), engineDefaults (0.4.7: the model and
// effort a worker on an engine gets when the master names none) and nudgeAfter (the soft guard that keeps the main agent
// free: delegateguard.ts), and (JAIL3 c) workerTools: the tools a worker gets by default per kind of task (absent: the
// built-in KIND_TOOLS).

export type EngineId = engines.EngineId;
export const TASK_KINDS = ['coding', 'research', 'images', 'mechanical'] as const;
export type TaskKind = (typeof TASK_KINDS)[number];
/** `engine`: claude, codex, agy, local, or (EN1) an open-source engine's id (ossengines.ts; its model is its own). */
/** effort (0.4.14): absent or "", the engine's default (its 0.4.7 per-engine effort, else the usual); a 0.4.13 file has none. */
export type WorkerDefault = { engine: EngineId | string; model: string; effort?: string };
/** Is this a worker default's engine: one of the four, or an open-source engine there is? */
const workerEngine = (e: unknown): e is string => engines.isEngine(e) || (typeof e === 'string' && !!oss.get(e));
/**
 * JAIL3 (c), least privilege: the tools a worker gets when the master names none, per kind of task. The user edits them
 * (Settings → Assistant → Engines → Workers use by default); a kind they never saved uses this. mail, android-device
 * and desktop are in no kind's list: a worker gets them only when the master names them (or the user adds them).
 * code-graph and web-devtools count only where they are on (installed, a selected repo, the setting).
 */
export const KIND_TOOLS: Record<TaskKind, string[]> = {
  coding: ['web-browser', 'file-search', 'code-graph', 'web-devtools'],
  research: ['web-browser'],
  images: [],
  mechanical: [],
};
/** Tools that reach the user's own accounts and devices: never a default, only by name. */
export const BY_NAME_ONLY = ['mail', 'gmail', 'android-device', 'desktop'];
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** What a worker on an engine runs with when the master names no model, effort or toolset (Settings → Engines, an engine opened). */
export type EngineDefault = { model: string; effort: string; toolset?: Toolset; shellSoft?: boolean };
export type Quota = { line: string; leftPct: number | null; resetsAt: string | null };
export type EngineRecord = {
  id: EngineId;
  label: string;
  available: boolean;
  why?: string;
  version: string | null;
  signedIn: boolean | null;
  account: string | null;
  models: { id: string; label: string }[];
  efforts: string[];
  quota: Quota | null;
  quotaWhy: string | null;
  goodFor: string;
  checkedAt: string | null;
  /** Kriya One: its CLI here (in the image, or installed on first use: engineinstall.ts). */
  cli?: engineInstall.CliStatus;
  /** NAT-AGY7: the version Kriya One pins and tests (shown second; `version` is what the probe really ran). */
  pinned?: string | null;
  /** NAT-AGY6/CDX2: why "not signed in" (a sign-in only in the OS store) or "not known" (the guard can't start). */
  note?: string;
};
/** autoCompactPct / autoCompactWorkerPct (0.4.9 R16): absent, the env var's (autocompact.ts); 0 off, else 30–95. */
type Conf = { workerDefaults: Partial<Record<TaskKind, WorkerDefault>>; engineDefaults: Partial<Record<EngineId, EngineDefault>>; workerTools: Partial<Record<TaskKind, string[]>>; nudgeAfter: number; autoCompactPct?: number; autoCompactWorkerPct?: number };
type Deps = {
  read: <T>(name: string) => T | null;
  write: (name: string, data: unknown) => void;
  /** The models the Engine card offers (one.ts engineModels). */
  models: (id: EngineId) => { id: string; label: string }[];
};

export class RegistryError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const FILE = 'engines.json';
const EVERY_MS = 15 * 60_000;
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
/** The soft guard's default: a nudge after this many tool calls in one turn without a worker (0: off). */
export const NUDGE_DEFAULT = 12;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9 ._:/()+-]{0,79}$/;

/** What each engine is good for: the master reads it to pick one (the user can name another). */
export const GOOD_FOR: Record<EngineId, string> = {
  claude: 'planning, careful multi-step coding and writing, anything subtle; it is the main plan, so save it for what needs it',
  codex: 'coding: features, refactors, tests, debugging and code review (OpenAI GPT models)',
  agy: 'Gemini models (long context, research, web-heavy summaries, front-end work) and image generation with Nano Banana',
  local: 'bounded, mechanical jobs (renames, format conversions, extraction, boilerplate): no quota, weaker at planning',
};
const KIND_TEXT: Record<TaskKind, string> = { coding: 'coding (apps, games, scripts)', research: 'research and reports', images: 'images', mechanical: 'mechanical jobs' };

let deps: Deps | null = null;
let conf: Conf = { workerDefaults: {}, engineDefaults: {}, workerTools: {}, nudgeAfter: NUDGE_DEFAULT };
let records: EngineRecord[] = [];
/** Tests and the prompt-size fixtures (test/promptrender.ts): the engines as if checked. */
export const _setRecords = (r: EngineRecord[]) => void (records = r);
let checking: Promise<EngineRecord[]> | null = null;
let timer: NodeJS.Timeout | null = null;
const listeners = new Set<() => void>();

// ---------------------------------------------------------------- settings

function cleanConf(raw: Partial<Conf> | null): Conf {
  const d: Partial<Record<TaskKind, WorkerDefault>> = {};
  for (const k of TASK_KINDS) {
    const v = raw?.workerDefaults?.[k];
    if (v && engines.isEngine(v.engine)) {
      const effort = typeof v.effort === 'string' && EFFORTS.includes(v.effort) ? v.effort : '';
      d[k] = { engine: v.engine, model: typeof v.model === 'string' && (v.model === '' || MODEL_RE.test(v.model)) ? v.model : '', ...(effort ? { effort } : {}) };
    }
    // An open-source engine's id is kept as saved (ossengines.ts may load after this: an unknown one is skipped at spawn).
    else if (v && typeof v.engine === 'string' && /^[a-z][a-z0-9-]*·[^\s]{1,120}$/.test(v.engine)) d[k] = { engine: v.engine, model: '' };
  }
  const ed: Partial<Record<EngineId, EngineDefault>> = {};
  for (const [id, v] of Object.entries(raw?.engineDefaults ?? {})) {
    if (!engines.isEngine(id) || !v || typeof v !== 'object') continue;
    const model = typeof v.model === 'string' && (v.model === '' || MODEL_RE.test(v.model)) && id !== 'local' ? v.model : '';
    const effort = typeof v.effort === 'string' && EFFORTS.includes(v.effort) ? v.effort : '';
    const t = savedToolset(v.toolset);
    const toolset = t && t !== 'full' ? t : undefined;
    const shellSoft = v.shellSoft === true && softShellSupported(id) ? true : undefined;
    if (model || effort || toolset || shellSoft) ed[id] = { model, effort, ...(toolset ? { toolset } : {}), ...(shellSoft ? { shellSoft: true } : {}) };
  }
  const wt: Partial<Record<TaskKind, string[]>> = {};
  for (const k of TASK_KINDS) {
    const v = raw?.workerTools?.[k];
    if (Array.isArray(v)) wt[k] = [...new Set(v.filter((x): x is string => typeof x === 'string' && SLUG_RE.test(x)))];
  }
  const n = Number(raw?.nudgeAfter);
  const m = compactPct(raw?.autoCompactPct);
  const w = compactPct(raw?.autoCompactWorkerPct);
  return { workerDefaults: d, engineDefaults: ed, workerTools: wt, nudgeAfter: Number.isInteger(n) && n >= 0 && n <= 200 ? n : NUDGE_DEFAULT, ...(m !== null ? { autoCompactPct: m } : {}), ...(w !== null ? { autoCompactWorkerPct: w } : {}) };
}

/** An auto-compaction threshold: 0 (off) or a whole 30–95; anything else is null. */
function compactPct(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && (n === 0 || (n >= 30 && n <= 95)) ? n : null;
}
/** The saved thresholds into autocompact.ts (it reads them on each check). */
const applyCompact = () => autoCompact.setSavedThresholds({ master: conf.autoCompactPct, worker: conf.autoCompactWorkerPct });

export function init(d: Deps) {
  deps = d;
  // EN1: a deleted open-source engine is no worker default any more.
  if (!oss.deleteHooks.includes(dropDefaultsOf)) oss.deleteHooks.push(dropDefaultsOf);
  conf = cleanConf(d.read<Partial<Conf>>(FILE));
  applyCompact();
  engineUsage.init({
    read: d.read, write: d.write, changed: usageChanged,
    signedIn: (e) => records.find((r) => r.id === e)?.signedIn ?? null,
    ask: (e) => (e === 'codex' ? engines.codexUsage() : engines.agyUsage(true)),
  });
}
const save = () => deps?.write(FILE, conf);
function dropDefaultsOf(id: string) {
  const kinds = TASK_KINDS.filter((k) => conf.workerDefaults[k]?.engine === id);
  if (!kinds.length) return;
  conf = { ...conf, workerDefaults: { ...conf.workerDefaults } };
  for (const k of kinds) delete conf.workerDefaults[k];
  save();
  emit();
}

export const settings = (): Conf => conf;
/** The soft guard's threshold (0: off). Outside Kriya One (no init): off. */
export const nudgeAfter = () => (deps ? conf.nudgeAfter : 0);

/**
 * POST /api/one/engines/settings: { workerDefaults?: {kind: {engine, model} | null}, engineDefaults?: {engine: {model,
 * effort} | null}, nudgeAfter? } (a partial change). A Local model's workers keep the model of Models & services: only
 * its effort is kept.
 */
export function setSettings(b: { workerDefaults?: unknown; engineDefaults?: unknown; workerTools?: unknown; nudgeAfter?: unknown; autoCompactPct?: unknown; autoCompactWorkerPct?: unknown }) {
  const next: Conf = { ...conf, workerDefaults: { ...conf.workerDefaults }, engineDefaults: { ...conf.engineDefaults }, workerTools: { ...conf.workerTools } };
  if (b.workerDefaults !== undefined) {
    if (!b.workerDefaults || typeof b.workerDefaults !== 'object') throw new RegistryError('workerDefaults is { coding|research|images|mechanical: { engine, model, effort? } | null }');
    for (const [k, v] of Object.entries(b.workerDefaults as Record<string, unknown>)) {
      if (!TASK_KINDS.includes(k as TaskKind)) throw new RegistryError(`the task kinds are ${TASK_KINDS.join(', ')}`);
      if (v === null || (v as any)?.engine === '' || (v as any)?.engine === 'own') {
        delete next.workerDefaults[k as TaskKind];
        continue;
      }
      const e = (v as any)?.engine;
      if (!workerEngine(e)) throw new RegistryError('the engine is claude, codex, agy, local or an open-source engine’s id (Settings → Engines → Open source)');
      // An open-source engine's model is its own.
      const model = engines.isEngine(e) ? String((v as any)?.model ?? '').trim() : '';
      if (model && !MODEL_RE.test(model)) throw new RegistryError('the model is a model id like gpt-6.1-sol or gemini-3.8-pro');
      // 0.4.14: the effort for this kind ("" or absent: the engine's default). An open-source engine's effort is its own.
      const effort = engines.isEngine(e) ? String((v as any)?.effort ?? '').trim() : '';
      if (effort && !EFFORTS.includes(effort)) throw new RegistryError(`effort is one of ${EFFORTS.join(', ')}, or "" for the engine's default`);
      next.workerDefaults[k as TaskKind] = { engine: e, model, ...(effort ? { effort } : {}) };
    }
  }
  if (b.engineDefaults !== undefined) {
    if (!b.engineDefaults || typeof b.engineDefaults !== 'object') throw new RegistryError('engineDefaults is { claude|codex|agy|local: { model, effort, toolset? } | null }');
    for (const [id, v] of Object.entries(b.engineDefaults as Record<string, unknown>)) {
      if (!engines.isEngine(id)) throw new RegistryError('the engine is claude, codex, agy or local');
      if (v === null) {
        delete next.engineDefaults[id];
        continue;
      }
      const prev = next.engineDefaults[id];
      const o = (v ?? {}) as Record<string, unknown>;
      const model = id === 'local' ? '' : o.model !== undefined ? String(o.model ?? '').trim() : (prev?.model ?? '');
      const effort = o.effort !== undefined ? String(o.effort ?? '').trim() : (prev?.effort ?? '');
      let toolset = prev?.toolset;
      if (o.toolset !== undefined) {
        try {
          const parsed = parseToolset(o.toolset);
          toolset = parsed && parsed !== 'full' ? parsed : undefined;
        } catch (e) {
          throw new RegistryError((e as ToolsetError).message);
        }
      }
      let shellSoft = prev?.shellSoft;
      if (o.shellSoft !== undefined) {
        shellSoft = o.shellSoft === true && softShellSupported(id) ? true : undefined;
      }
      if (model && !MODEL_RE.test(model)) throw new RegistryError('the model is a model id like gpt-6.1-sol or gemini-3.8-pro');
      if (effort && !EFFORTS.includes(effort)) throw new RegistryError(`effort is one of ${EFFORTS.join(', ')}`);
      if (!model && !effort && !toolset && !shellSoft) delete next.engineDefaults[id];
      else next.engineDefaults[id] = { model, effort, ...(toolset ? { toolset } : {}), ...(shellSoft ? { shellSoft: true } : {}) };
    }
  }
  // JAIL3 (c): { kind: [tool slugs] | null } (null: back to the built-in list). A slug not installed is kept (it may be
  // installed later) and skipped at spawn.
  if (b.workerTools !== undefined) {
    if (!b.workerTools || typeof b.workerTools !== 'object' || Array.isArray(b.workerTools)) throw new RegistryError('workerTools is { coding|research|images|mechanical: [tool slugs] | null }');
    for (const [k, v] of Object.entries(b.workerTools as Record<string, unknown>)) {
      if (!TASK_KINDS.includes(k as TaskKind)) throw new RegistryError(`the task kinds are ${TASK_KINDS.join(', ')}`);
      if (v === null) {
        delete next.workerTools[k as TaskKind];
        continue;
      }
      if (!Array.isArray(v)) throw new RegistryError(`the tools for ${k} are a list of tool slugs, or null for the built-in ones`);
      const bad = v.find((x) => typeof x !== 'string' || !SLUG_RE.test(x));
      if (bad !== undefined) throw new RegistryError(`"${String(bad)}" is not a tool slug (lowercase letters, digits and dashes)`);
      next.workerTools[k as TaskKind] = [...new Set(v as string[])];
    }
  }
  if (b.nudgeAfter !== undefined) {
    const n = Number(b.nudgeAfter);
    if (!Number.isInteger(n) || n < 0 || n > 200) throw new RegistryError('nudgeAfter is a whole number of tool calls, 0 (off) to 200');
    next.nudgeAfter = n;
  }
  // 0.4.9 R16: the auto-compaction thresholds; null or "" goes back to the env var's (the install-time default).
  for (const k of ['autoCompactPct', 'autoCompactWorkerPct'] as const) {
    if (b[k] === undefined) continue;
    if (b[k] === null || b[k] === '') {
      delete next[k];
      continue;
    }
    const n = compactPct(b[k]);
    if (n === null) throw new RegistryError(`${k === 'autoCompactPct' ? 'The assistant' : 'A worker'} compacts at 0 (off) or 30 to 95 (% of its context), a whole number`);
    next[k] = n;
  }
  conf = next;
  applyCompact();
  save();
  emit();
  return conf;
}

/** The kind of a task when the master didn't say: images, research, mechanical, else coding. */
export function guessKind(text: string): TaskKind {
  const t = text.toLowerCase();
  if (/\b(image|images|picture|illustration|logo|icon|banner|thumbnail|poster|nano banana|photo|artwork)\b/.test(t)) return 'images';
  if (/\b(research|report|compare|comparison|survey|find out|look up|investigate|summari[sz]e|market)\b/.test(t)) return 'research';
  if (/\b(rename|convert|reformat|batch|bulk|extract|csv|transcode|resize|dedupe|mechanical)\b/.test(t)) return 'mechanical';
  return 'coding';
}

/** Codex's sign-in file, as the worker spawn gate reads it (codex.ts codexSignedIn): false only when it is not there. */
function codexAuthFile(): boolean {
  try {
    return fs.statSync(path.join(config.codexAuthDir, 'auth.json')).size > 0;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

/**
 * What a worker runs on when the master names no harness: the user's default for this kind of task, when that engine
 * is signed in here (a default on a signed-out engine is skipped, with why). null: no default for it.
 */
export function workerDefault(kind: TaskKind | undefined, text: string): { engine: EngineId | string; model: string; effort?: string; kind: TaskKind; skipped?: string } | null {
  if (!deps) return null;
  const k = kind && TASK_KINDS.includes(kind) ? kind : guessKind(text);
  const d = conf.workerDefaults[k];
  if (!d) return null;
  const r = records.find((x) => x.id === d.engine);
  // An open-source engine (EN1): spawn_worker checks it is ready (and skips it when not).
  if (r && (r.signedIn === false || !r.available)) return { ...d, kind: k, skipped: `the default for ${k} is ${r.label}, which is not signed in here` };
  // NAT-CI1 / NAT-PUB1: the record may be up to a minute old (codexStatus caches its answer), so a Codex default right
  // after a sign-out passed here and then hit the spawn gate ("Codex is not signed in"). Ask the gate's own cheap
  // check (the sign-in file, as workers.ts does) and fall back to the own engine with the note instead.
  if (d.engine === 'codex' && !codexAuthFile()) return { ...d, kind: k, skipped: `the default for ${k} is ${r?.label ?? 'Codex'}, which is not signed in here` };
  return { ...d, kind: k };
}

/** JAIL3 (c): the tools a worker of this kind gets when the master names none (the user's list, else KIND_TOOLS). */
export const kindTools = (kind: TaskKind): string[] => conf.workerTools[kind]?.map(canonicalSlug) ?? KIND_TOOLS[kind];
/** MAIL1: the saved lists by the names the tools have now (a list saved with "gmail" shows mail ticked). */
export const withNewNames = (saved: Conf['workerTools']): Conf['workerTools'] => Object.fromEntries(Object.entries(saved).map(([k, v]) => [k, [...new Set(v.map(canonicalSlug))]]));

/**
 * A worker's default tools for its kind (given, or guessed from the brief): those of the list installed here, and
 * (WORKERTOOL1) those that can't be read, which workers.ts leaves out and names to the master.
 */
export function defaultWorkerTools(kind: TaskKind | undefined, text: string): string[] {
  const k = kind && TASK_KINDS.includes(kind) ? kind : guessKind(text);
  return [...installedOf(kindTools(k)), ...unreadableOf(kindTools(k))];
}

/** What Settings shows: the built-in lists, the user's, what each kind gets now, and the tools a worker can have. */
export function workerToolsView() {
  return {
    builtin: KIND_TOOLS,
    saved: withNewNames(conf.workerTools),
    effective: Object.fromEntries(TASK_KINDS.map((k) => [k, installedOf(kindTools(k))])) as Record<TaskKind, string[]>,
    byNameOnly: BY_NAME_ONLY,
    available: listTools().filter((t) => !t.error && t.mcp).map((t) => ({ slug: t.slug, name: t.name, workers: !!t.workers, byNameOnly: BY_NAME_ONLY.includes(t.slug) })),
  };
}

/** The model and effort a worker on this engine gets when the master names none (Kriya One only). */
export const engineDefault = (id: string): EngineDefault | null => (deps && engines.isEngine(id) ? conf.engineDefaults[id] ?? null : null);

// ---------------------------------------------------------------- the check

const onChange = (fn: () => void) => (listeners.add(fn), () => listeners.delete(fn));
export { onChange };
function emit() {
  for (const fn of listeners) {
    try {
      fn();
    } catch {}
  }
}

const verRe = /\b\d+\.\d+\.\d+\b/;
async function version(bin: string): Promise<string | null> {
  const r = await engines.runCli(bin, ['--version'], 15_000);
  return r.code === 0 ? (r.out.match(verRe)?.[0] ?? null) : null;
}

/** `claude auth status --json`: how it signed in, its subscription and the account's email (never a token). */
export function claudeAccount(out: string): string | null {
  try {
    const j = JSON.parse(out.slice(out.indexOf('{')));
    if (j?.loggedIn === false) return null;
    const how = j.subscriptionType ? `Claude ${String(j.subscriptionType).slice(0, 20)}` : j.authMethod === 'claude.ai' ? 'Claude.ai' : j.authMethod ? String(j.authMethod).slice(0, 30) : null;
    const email = typeof j.email === 'string' && /^[^\s@]{1,64}@[^\s@]{1,190}$/.test(j.email) ? j.email : null;
    const org = typeof j.orgName === 'string' ? j.orgName.slice(0, 60) : null;
    return [how, email, org].filter(Boolean).join(' · ') || null;
  } catch {
    return null;
  }
}

/** `codex login status`: "Logged in using ChatGPT" / "Logged in using an API key …" (the key's tail is dropped). */
export function codexAccount(out: string): string | null {
  const l = out.split('\n').find((x) => /logged in/i.test(x));
  if (!l || /not logged in/i.test(l)) return null;
  if (/chatgpt/i.test(l)) return 'ChatGPT account';
  if (/api key/i.test(l)) return 'OpenAI API key';
  return 'signed in';
}

/** Codex's models cache in its CODEX_HOME: the listed slugs and their effort levels (nothing else of the file). */
export function codexCache(dir: string): { models: string[]; efforts: string[] } {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, 'models_cache.json'), 'utf8'));
    const models: string[] = [];
    const efforts = new Set<string>();
    for (const m of Array.isArray(j?.models) ? j.models : []) {
      if (typeof m?.slug !== 'string' || !MODEL_RE.test(m.slug) || (m.visibility && m.visibility !== 'list') || models.length >= 40) continue;
      models.push(m.slug);
      for (const l of Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : []) if (EFFORTS.includes(l?.effort)) efforts.add(l.effort);
    }
    return { models, efforts: EFFORTS.filter((e) => efforts.has(e)) };
  } catch {
    return { models: [], efforts: [] };
  }
}

const hhmm = (epochS: number) => new Date(epochS * 1000).toISOString().slice(11, 16) + ' UTC';
/** Claude's plan windows as one line: "5-hour window 66% left (resets 14:00 UTC) · weekly 88% left". */
export function claudeQuota(rl: RateLimits | null): Quota | null {
  if (!rl) return null;
  const part = (name: string, w: RateLimits['fiveHour']) => (w ? `${name} ${Math.round(100 - w.usedPct)}% left${w.resetsAt ? ` (resets ${hhmm(w.resetsAt)})` : ''}` : null);
  const left = [rl.fiveHour, rl.sevenDay].filter(Boolean).map((w) => 100 - w!.usedPct);
  const first = rl.fiveHour ?? rl.sevenDay;
  return { line: [part('5-hour window', rl.fiveHour), part('weekly', rl.sevenDay)].filter(Boolean).join(' · '), leftPct: left.length ? Math.round(Math.min(...left)) : null, resetsAt: first?.resetsAt ? new Date(first.resetsAt * 1000).toISOString() : null };
}

/** Codex's limits as one line, in the same words: "5-hour window 94% left (resets 14:00 UTC) · weekly 88% left". */
export function codexQuota(limits: UsageLimit[]): Quota | null {
  if (!limits.length) return null;
  const name = (m: number | null) => (!m ? 'limit' : m === 10_080 ? 'weekly' : m % 1440 ? `${Math.round(m / 60)}-hour window` : `${m / 1440}-day window`);
  const resets = (l: UsageLimit) => (l.resetsAt ? ` (resets ${(l.minutes ?? 0) > 1440 ? `${new Date(l.resetsAt * 1000).toISOString().slice(0, 10)} ` : ''}${hhmm(l.resetsAt)})` : '');
  const least = limits.reduce((a, b) => (b.usedPct > a.usedPct ? b : a));
  return { line: limits.map((l) => `${name(l.minutes)} ${Math.round(100 - l.usedPct)}% left${resets(l)}`).join(' · '), leftPct: Math.round(100 - least.usedPct), resetsAt: least.resetsAt ? new Date(least.resetsAt * 1000).toISOString() : null };
}

const IMAGE_QUOTA_GROUP = /\b(image|images|imagen|nano\s*banana)\b/i;

/**
 * Antigravity's /usage as one line: each model group with the least left of its buckets.
 * AGY-IMG-QUOTA: "Gemini Models" is labeled "Gemini text models" because agy's /usage reports text model pools;
 * if agy exposes a separate image-gen / Nano Banana bucket it is surfaced directly, otherwise a concise note is added.
 */
export function agyQuota(u: AgyUsage | null): Quota | null {
  if (!u?.groups.length) return null;
  let min: number | null = null;
  let resets: string | null = null;
  const hasImageGroup = u.groups.some((g) => IMAGE_QUOTA_GROUP.test(g.name) || g.models.some((m) => IMAGE_QUOTA_GROUP.test(m)));
  const parts = u.groups.map((g) => {
    const label = /^gemini models$/i.test(g.name) ? 'Gemini text models' : g.name;
    const left = g.buckets.map((b) => b.remaining).filter((x): x is number => x !== null);
    if (!left.length) return `${label}: unknown`;
    const m = Math.min(...left);
    if (min === null || m < min) (min = m), (resets = g.buckets.find((b) => b.remaining === m)?.resetsAt ?? null);
    return `${label} ${Math.round(m * 100)}% left`;
  });
  if (!hasImageGroup) parts.push('Nano Banana image-gen has a separate rate limit');
  return { line: parts.join(' · '), leftPct: min === null ? null : Math.round(min * 100), resetsAt: resets };
}

function claudeRateLimits(): RateLimits | null {
  // The master's last status (the plan is shared by every Claude session), else the newest Claude worker's.
  try {
    const dirs = fs.readdirSync(paths.sessions).map((n) => path.join(paths.sessions, n, 'status.json'));
    const withTime = dirs.flatMap((p) => {
      try {
        return [{ p, t: fs.statSync(p).mtimeMs }];
      } catch {
        return [];
      }
    });
    for (const { p } of withTime.sort((a, b) => b.t - a.t)) {
      const rl = rateLimits(JSON.parse(fs.readFileSync(p, 'utf8')));
      if (rl) return rl;
    }
  } catch {}
  return null;
}

async function check(id: EngineId, fresh = false): Promise<EngineRecord> {
  const a = engines.available(id);
  const cliId = config.mode === 'one' && engineInstall.enabled() ? engineInstall.cliFor(id) : null;
  const base = { id, label: engines.LABEL[id], available: a.ok, ...(a.why ? { why: a.why } : {}), goodFor: GOOD_FOR[id], checkedAt: new Date().toISOString(), ...(cliId ? { cli: await engineInstall.check(cliId) } : {}) };
  const models = deps?.models(id) ?? [];
  if (!a.ok) return { ...base, version: null, signedIn: null, account: null, models, efforts: [], quota: null, quotaWhy: a.why ?? null };
  if (id === 'claude') {
    const signedIn = await engines.signedIn('claude');
    const [v, acct] = await Promise.all([version(config.claudeBin), signedIn ? engines.runCli(config.claudeBin, ['auth', 'status', '--json'], 15_000) : null, claudeModels(fresh)]);
    const q = signedIn ? claudeQuota(claudeRateLimits()) : null;
    const plan = claudeProblem(); // NAT-PLAN1: signed in, but the plan has no Claude Code / no access to the model
    return { ...base, version: v, ...(plan ? { note: plan } : {}), signedIn, account: acct ? claudeAccount(acct.out) : null, models: deps?.models('claude') ?? models, efforts: EFFORTS, quota: q, quotaWhy: q ? null : signedIn ? 'shows after a Claude turn (Claude Code reports it with each answer; Pro/Max plans only)' : 'sign in to see it' };
  }
  if (id === 'codex') {
    // NAT-CDX2: `codex login status` asked as a session runs Codex (its guard, CODEX_HOME, the file store): signed in
    // means a session can use it, and its "Logged in using …" is the account (no model turn).
    const [st, v] = await Promise.all([engines.codexStatus(fresh), version(config.codexBin)]);
    codexSeen(v);
    const why = st.signedIn && (fresh || engineUsage.due('codex')) ? await engines.codexUsage() : null;
    const q = st.signedIn ? codexQuota(engineUsage.here('codex')?.limits ?? []) : null;
    const cache = codexCache(config.codexAuthDir);
    const list = [...models, ...cache.models.filter((m) => !models.some((x) => x.id === m)).map((m) => ({ id: m, label: m }))];
    return { ...base, version: v ?? (engines.VERSION.codex || null), pinned: engines.VERSION.codex || null, ...(st.note ? { note: st.note } : {}), signedIn: st.signedIn, account: st.account, models: list, efforts: cache.efforts.length ? cache.efforts : EFFORTS, quota: q, quotaWhy: q ? null : st.signedIn === false ? 'sign in to see it' : why ? `Codex gave no limits: ${why}` : 'not known yet' };
  }
  if (id === 'agy') {
    const m = await engines.agyModels(fresh);
    const u = m.signedIn ? ((!fresh && !engineUsage.due('agy') && engines.agyUsageKnown()) || (await engines.agyUsage(fresh))) : null;
    const q = agyQuota(u?.usage ?? null);
    // NAT-AGY7: the version of the agy the probe ran (it updates itself outside Kriya), the pin second.
    const note = engines.agyNote();
    return { ...base, version: engines.agyKnownVersion() ?? (engines.VERSION.agy || null), pinned: engines.VERSION.agy || null, ...(note ? { note } : {}), signedIn: m.signedIn, account: m.signedIn ? 'Google account' : null, models: deps?.models('agy') ?? [], efforts: AGY_EFFORTS, quota: q, quotaWhy: q ? null : (u?.why ?? (m.signedIn === false ? 'sign in to see it' : 'not known yet')) };
  }
  // local: no sign-in; the llm services it can run on are its "account".
  return { ...base, version: null, signedIn: models.length ? true : false, account: models.length ? 'your own model server (no account)' : null, models, efforts: EFFORTS, quota: null, quotaWhy: 'your own model: no quota' };
}

/**
 * Check every engine again now (one check at a time; a second caller gets the same answer). `fresh` (0.4.9 R1: after an
 * install or upgrade, a sign-in or sign-out, or a check asked for) asks agy again rather than reuse its last minute's
 * answer, and never shares a check already running (it may have asked before the install ended): it runs after it.
 */
export function refresh(reason = 'asked', o: { fresh?: boolean } = {}): Promise<EngineRecord[]> {
  if (o.fresh && checking) return checking.catch(() => records).then(() => refresh(reason, o));
  checking ??= Promise.all(engines.ENGINES.map((id) => check(id, !!o.fresh).catch((e) => ({ ...records.find((r) => r.id === id), id, label: engines.LABEL[id], available: true, version: null, signedIn: null, account: null, models: [], efforts: [], quota: null, quotaWhy: `the check failed: ${(e as Error).message}`, goodFor: GOOD_FOR[id], checkedAt: new Date().toISOString() }) as EngineRecord)))
    .then((r) => {
      records = r;
      if (reason !== 'timer') console.log(`kriya-one: engines checked (${reason}): ${r.map((x) => `${x.id} ${x.signedIn === true ? 'signed in' : x.signedIn === false ? 'not signed in' : 'unknown'}`).join(', ')}`);
      // Signed out here: what it said of its limits goes, and a joined machine is asked.
      for (const e of engineUsage.USAGE_ENGINES) if (usageOn && engineUsage.here(e) && r.find((x) => x.id === e)?.signedIn === false) void engineUsage.read(e);
      emit();
      return r;
    })
    .finally(() => (checking = null));
  return checking;
}

/** The last check (empty before the first one ends). */
export const list = (): EngineRecord[] => records;

/** A reading of an engine's limits came between two checks: its quota line follows. */
function usageChanged(id: engineUsage.UsageEngine) {
  const q = id === 'codex' ? codexQuota(engineUsage.here('codex')?.limits ?? []) : agyQuota(engines.agyUsageKnown()?.usage ?? null);
  const r = records.find((x) => x.id === id);
  if (!q || !r || r.signedIn !== true || r.quota?.line === q.line) return;
  records = records.map((x) => (x === r ? { ...x, quota: q, quotaWhy: null } : x));
  emit();
}
let usageOn = false;

/** At start, then every 15 minutes. */
export function start() {
  void refresh('start').then(() => ((usageOn = true), engineUsage.start()));
  timer ??= setInterval(() => void refresh('timer'), EVERY_MS);
  timer.unref?.();
}

// ---------------------------------------------------------------- the machines' engines (Kriya Host)

// EN1 (CONTRACT with en1-hosts, kriya-host caps.engines[]): OpenCode is listed too (no sign-in: signedIn null), and each
// engine says who installed it (by: kriya | user).
type MachineEngine = { id: string; label?: string; found?: boolean; version?: string | null; signedIn?: boolean | null; models?: string[]; by?: 'kriya' | 'user' };
/** A machine engine's state in a word: OpenCode has no sign-in (it runs on the user's own endpoints). */
export const machineEngineState = (e: MachineEngine) => (e.id === 'opencode' || e.id === 'pi' || e.id === 'qwen' ? 'installed' : e.signedIn === true ? 'signed in' : e.signedIn === false ? 'not signed in' : 'unknown');
export type MachineEngines = { id: string; label: string; online: boolean; engines: MachineEngine[] };

/** The joined machines and the engines each reports (an older Kriya Host: Claude Code from its claude caps). */
export function machineEngines(): MachineEngines[] {
  const link = oneHostLink();
  if (!link) return [];
  return link
    .machines()
    .filter((m) => !m.revokedAt)
    .map((m) => {
      const caps = (m.caps ?? {}) as { engines?: MachineEngine[]; claude?: { found?: boolean; login?: string; version?: string } };
      const list = Array.isArray(caps.engines) ? caps.engines : caps.claude ? [{ id: 'claude', label: 'Claude Code', found: caps.claude.found, version: caps.claude.version ?? null, signedIn: caps.claude.found ? caps.claude.login !== 'none' : false }] : [];
      return { id: m.id, label: m.label, online: link.online(m.id), engines: list.filter((e) => e.found) };
    });
}

// ---------------------------------------------------------------- the master's CLAUDE.md

const state = (r: EngineRecord) =>
  r.cli && !['installed', 'outdated'].includes(r.cli.state) ? `its CLI is ${r.cli.state === 'installing' ? 'being installed' : `not installed (${r.cli.state})`}` : r.id === 'local' ? (r.signedIn ? 'ready (no sign-in)' : 'no local model set up') : r.signedIn === true ? 'signed in' : r.signedIn === false ? 'NOT signed in' : 'not checked yet';

/** `## Engines and delegation` (Kriya One): the engines here and on the machines, the defaults, and the rules (N17: the
 *  long form of rule 1, a host machine's engines, is reference/engines.md, enginesReference). */
export function enginesSection(running: { id: EngineId; label: string; model: string }): string {
  if (config.mode !== 'one') return '';
  // Only the engines that work now have a line; the rest are named in one, so the assistant can offer the sign-in.
  const works = records.filter((r) => r.id === running.id || (r.available && r.signedIn !== false));
  const others = records.filter((r) => !works.includes(r)).map((r) => `${r.label} (${state(r)})`);
  const lines = records.length
    ? works
        .map((r) => {
          const bits = [`**${r.label}** (\`harness: "${r.id}"\`): ${state(r)}${r.id === running.id ? '; you run on it' : ''}.`];
          if (r.available && r.signedIn && r.models.length) bits.push(`Models: ${r.models.slice(0, 6).map((m) => (m.id ? `\`${m.id}\`` : m.label)).join(', ')}${r.models.length > 6 ? ', …' : ''}.`);
          if (r.quota) bits.push(`Quota: ${r.quota.line}.`);
          if (r.signedIn) bits.push(`Good for: ${r.goodFor}.`);
          return `- ${bits.join(' ')}`;
        })
        .join('\n')
    : '- (not checked yet: the list fills in a few seconds after the start)';
  const defLabel = (e: string) => (engines.isEngine(e) ? engines.LABEL[e] : oss.get(e) ? `${oss.labelOf(oss.get(e)!)} (\`engine: "${e}"\`)` : e);
  const defaults = TASK_KINDS.filter((k) => conf.workerDefaults[k]).map((k) => `${KIND_TEXT[k]} → ${defLabel(conf.workerDefaults[k]!.engine)}${conf.workerDefaults[k]!.model ? ` \`${conf.workerDefaults[k]!.model}\`` : ''}${conf.workerDefaults[k]!.effort ? ` (effort ${conf.workerDefaults[k]!.effort})` : ''}`);
  const ossLines = oss.enabled() ? oss.section() : '';
  const perEngine = (Object.entries(conf.engineDefaults) as [EngineId, EngineDefault][])
    .map(([id, d]) => {
      const bits = [id !== running.id && d.model ? `\`${d.model}\`` : null, id !== running.id && d.effort ? `effort ${d.effort}` : null, d.toolset ? `toolset ${toolsetText(d.toolset)}` : null].filter(Boolean);
      return bits.length ? `${engines.LABEL[id]} → ${bits.join(', ')}` : null;
    })
    .filter(Boolean);
  const machines = machineEngines();
  const mLines = machines.map((m) => `- **${m.label}** (\`target: "${m.id}"\`, ${m.online ? 'online' : 'offline'}): ${m.engines.length ? m.engines.map((e) => `${e.label ?? e.id}${e.version ? ` ${e.version}` : ''} ${machineEngineState(e)}`).join(', ') : 'no engine reported yet'}`);
  const signed = records.filter((r) => r.signedIn === true && r.available).map((r) => r.label);
  return `## Engines and delegation (Kriya One)

Engines on this computer (Settings → Assistant → Engines; last checked ${records[0]?.checkedAt?.slice(11, 16) ?? '—'} UTC):

${lines}${others.length ? `\nNot ready: ${others.join(', ')}.` : ''}
${ossLines ? `\n${ossLines}` : ''}${machines.length ? `\nOn the machines joined with Kriya Host:\n\n${mLines.join('\n')}\n` : ''}
${defaults.length ? `Workers use by default (when you pass no \`harness\`; give \`kind\`: coding, research, images or mechanical): ${defaults.join('; ')}.
Other kinds run on your own engine.` : `Workers run on your own engine unless you pass \`harness\` (the user can set a default per \`kind\` of task: coding,
research, images, mechanical).`}
${perEngine.length ? `A worker on these engines gets the user's model and effort for it when you name none: ${perEngine.join('; ')}.\n` : ''}
1. **"Hand this to <engine> [on <model>]"**: \`spawn_worker\` with that \`harness\` and \`model\`, here. Not signed in here:
   say so in one line and offer to sign it in (Settings → Assistant → Engines); never silently use another engine. On
   a joined machine, or Gemini (offer Antigravity, \`agy\`): reference/engines.md.
2. **Spread the load to save the main plan.** ${signed.length > 1 ? `Use all that are signed in: the one whose "good for" fits and whose quota has room;
   keep Claude for what needs it; below about 15% quota left, move work off it.` : 'When more engines are signed in, spread work over them (reference/engines.md).'}
3. **Stay free for the user.** Coding, building, research and long jobs (an app, a game, a script, a report: anything
   past a few tool calls or a couple of minutes) go to a worker on a signed-in engine. Spawn it first, then reply at once
   with one or two lines on what is happening (who does it, on what, what comes back); don't build it yourself. Do only
   quick answers and small edits in your own turn.${nudgeAfter() ? ` If a turn of yours passes ${nudgeAfter()} tool calls without a worker,
   you get a short reminder: hand the rest to a worker then.` : ''}

`;
}

/** Rule 1 in full, with a joined machine's engines (reference/engines.md). */
export function enginesReference(): string {
  if (config.mode !== 'one') return '';
  return `## Handing work to an engine

**"Hand this to <engine> [on <model>]"** (Codex, Antigravity/agy/Gemini, Claude, the local model): \`spawn_worker\` with
\`harness\` set to that engine and \`model\` to that model, **on this computer**. If that engine is not signed in
here, say so plainly in one line and offer to sign it in (Settings → Assistant → Engines → open the engine → Sign in);
don't silently use another engine. Only when the user says it is signed in on a host machine (or names a joined machine
with it signed in) run a host worker there instead: \`spawn_host_worker\` with \`target\`, \`harness\` and \`model\`. Kriya
Host runs Claude Code, Codex and Antigravity host workers (\`harness\`: claude, codex, agy) with that machine's own
engine, signed in there; not Codex or Antigravity on Windows machines yet. If the engine is not installed or not signed
in on that machine (list_machines → \`harnesses\`), say so in one line and offer it on this computer or another
engine on that machine. Gemini CLI is not a harness Kriya runs: offer Antigravity (\`harness: "agy"\`, Gemini models)
instead.

**Engines and what they are good for:**
${(Object.keys(GOOD_FOR) as EngineId[]).map((id) => `- ${engines.LABEL[id]} (\`${id}\`): ${GOOD_FOR[id]}`).join('\n')}

Images → Antigravity's Nano Banana; plain coding → Codex; bounded mechanical jobs → the local model; keep Claude for
what needs it. Below about 15% quota left on one, move work off it. Codex's and Antigravity's are read after their turns
and every hour (Codex: a ChatGPT sign-in only); Claude's shows after a Claude turn (Pro/Max plans).
`;
}

// Item 8: the assistant may read these and, after the user approves, change them.
registerOneSetting({
  key: 'engines.workerDefaults',
  category: 'assistant',
  title: 'Workers use by default (engine, model and effort per kind of task)',
  shape: '{ coding|research|images|mechanical: { engine: "claude"|"codex"|"agy"|"local"|"<open-source engine id>", model, effort?: "low"|"medium"|"high"|"xhigh"|"max"|"" } | null } (effort absent or "": the engine\'s default; an open-source engine: its own model and effort)',
  approval: 'ask',
  get: () => (deps ? conf.workerDefaults : undefined),
  set: (v) => (setSettings({ workerDefaults: v }), { note: 'spawn_worker uses them when no harness is given (an effort you pass still wins)' }),
});
registerOneSetting({
  key: 'engines.workerTools',
  category: 'assistant',
  title: 'Tools workers get by default (per kind of task)',
  shape: '{ coding|research|images|mechanical: [tool slugs] | null } (null: the built-in list: coding web-browser, file-search, code-graph, web-devtools; research web-browser; images and mechanical none). mail, android-device and desktop are best named per worker instead',
  approval: 'ask',
  get: () => (deps ? conf.workerTools : undefined),
  set: (v) => (setSettings({ workerTools: v }), { note: 'spawn_worker uses them when no tools are given (a tools list you pass still wins)' }),
});
registerOneSetting({
  key: 'engines.engineDefaults',
  category: 'assistant',
  title: 'The model, effort and toolset workers get on each engine when none is named',
  shape: '{ claude|codex|agy|local: { model, effort: "low"|"medium"|"high"|"xhigh"|"max"|"", toolset?: "full"|"shell-web"|"shell"|[tools] } | null } (local: effort and toolset only)',
  approval: 'ask',
  get: () => (deps ? conf.engineDefaults : undefined),
  set: (v) => (setSettings({ engineDefaults: v }), { note: 'spawn_worker uses them when no model, effort or toolset is given' }),
});
registerOneSetting({
  key: 'assistant.autoCompactPct',
  category: 'assistant',
  title: 'Compact the assistant’s conversation by itself at this % of its context (0: off)',
  shape: '0 (off) or a whole number 30 to 95; null: the install-time default (UPA_AUTOCOMPACT_PCT, else 70)',
  approval: 'ask',
  get: () => (deps ? autoCompact.thresholds().master : undefined),
  set: (v) => (setSettings({ autoCompactPct: v }), { note: 'from the next check between turns' }),
});
registerOneSetting({
  key: 'assistant.autoCompactWorkerPct',
  category: 'assistant',
  title: 'Compact a worker’s conversation by itself at this % of its context (0: off)',
  shape: '0 (off) or a whole number 30 to 95; null: the install-time default (UPA_AUTOCOMPACT_WORKER_PCT, else 80)',
  approval: 'ask',
  get: () => (deps ? autoCompact.thresholds().worker : undefined),
  set: (v) => (setSettings({ autoCompactWorkerPct: v }), { note: 'from each worker’s next turn' }),
});
registerOneSetting({
  key: 'engines.nudgeAfter',
  category: 'assistant',
  title: 'Remind the assistant to delegate after this many tool calls in one turn (0: off)',
  shape: 'a whole number, 0 to 200',
  approval: 'ask',
  get: () => (deps ? conf.nudgeAfter : undefined),
  set: (v) => (setSettings({ nudgeAfter: v }), {}),
});
