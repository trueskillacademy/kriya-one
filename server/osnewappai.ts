import fs from 'node:fs';
import path from 'node:path';
import { claudeKnownModels } from './claudemodels.ts';
import { config, defaultClaudeModel, paths } from './config.ts';
import * as registry from './engineregistry.ts';
import type { EngineRecord } from './engineregistry.ts';
import { workerHarness } from './onemodels.ts';
import * as oneServices from './oneservices.ts';
import { NewAppError } from './osnewapprules.ts';
import * as oss from './ossengines.ts';
import { atomicWrite } from './store.ts';
import type { SpawnArgs } from './workers.ts';

// "Add New App": which AI builds the app. What can be chosen is what a worker may run on here (engineregistry.ts and the
// open-source engines), what is chosen first is the person's own default for coding workers, and a choice is looked at
// again whenever a worker is about to start: one that is not ready is said, never replaced by another.

/** engine: claude, codex, agy, local or an open-source engine's id; model: as the engine's list has it ('' is its default). */
export interface Ai {
  engine: string;
  model: string;
  effort: string;
}
export interface AiEngine {
  id: string;
  label: string;
  ready: boolean;
  why?: string;
  models: { id: string; label: string }[];
  efforts: string[];
}
const WHERE = 'Settings → AI engines';

function whyNot(e: EngineRecord): string | null {
  if (!e.available) return e.why || `${e.label} is not installed here.`;
  if (e.id === 'local') return e.models.length ? null : `No local model is set up. Add one in ${WHERE}.`;
  if (e.signedIn === false) return `${e.label} is not signed in. Sign it in under ${WHERE}.`;
  if (e.signedIn !== true) return e.note || `Kriya does not know yet whether ${e.label} is signed in. Try again in a moment.`;
  return e.models.length ? null : `${e.label} has no model to choose.`;
}

/** Every engine a worker may run on, those that are not ready with the reason. */
export function engines(l: EngineRecord[] = registry.list()): AiEngine[] {
  const own = l.map((e) => {
    const why = whyNot(e);
    // A model the person typed in Settings for these workers is one of the choices too.
    const typed = registry.settings().workerDefaults.coding;
    const extra = typed?.engine === e.id && typed.model && !e.models.some((m) => m.id === typed.model) && !(e.id === 'claude' && listed(e, typed.model) !== null) ? [{ id: typed.model, label: typed.model }] : [];
    return { id: e.id as string, label: e.label, ready: !why, ...(why ? { why } : {}), models: why ? [] : [...e.models, ...extra].map(({ id, label }) => ({ id, label })), efforts: why ? [] : [...e.efforts] };
  });
  // Switched off for workers in Settings: not a choice here either.
  const open = oss.list().map((e) => ({ e, s: oss.statusOf(e) })).filter(({ s }) => s.state !== 'disabled').map(({ e, s }) => {
    const ready = s.state === 'ready';
    return { id: e.id, label: oss.labelOf(e), ready, ...(ready ? {} : { why: s.why || `${oss.labelOf(e)}: ${s.text}.` }), models: [], efforts: [] };
  });
  return [...own, ...open];
}

/** A Claude model by the id its list has: "opus" and the like are names for one of them. null: not in the list. */
function listed(e: { models: { id: string }[] }, model: string): string | null {
  if (!model || model === defaultClaudeModel()) return '';
  const id = claudeKnownModels().find((m) => m.alias === model)?.id ?? model;
  if (id === claudeKnownModels().find((m) => m.alias === defaultClaudeModel())?.id) return '';
  return e.models.some((m) => m.id === id) ? id : null;
}

/** What a coding worker runs on when nobody names anything (as workers.ts spawnWorker decides it). */
export function usual(l: AiEngine[]): Ai | null {
  const def = registry.settings().workerDefaults.coding ?? null;
  const engine = def?.engine ?? workerHarness() ?? config.masterHarness;
  const e = l.find((x) => x.id === engine);
  if (!e) return null;
  const own = engine === config.masterHarness ? null : registry.engineDefault(engine);
  let model = def?.model || own?.model || (engine === 'claude' ? config.workerModel : engine === config.masterHarness ? config.masterHarnessModel : '');
  if (engine === 'claude') model = listed(e, model) ?? model;
  if (!e.models.some((m) => m.id === model)) model = e.models[0]?.id ?? '';
  return { engine, model, effort: effortOf(e, def?.effort || own?.effort || config.workerEffort) };
}
const effortOf = (e: AiEngine, want: string) => (e.efforts.includes(want) ? want : e.efforts.includes('medium') ? 'medium' : (e.efforts[0] ?? ''));

/** A choice, or why it can't be. `l`: the engines as they are now. */
export function check(b: unknown, l: AiEngine[]): Ai {
  const o = b as Partial<Ai> | null;
  if (!o || typeof o !== 'object' || typeof o.engine !== 'string') throw new NewAppError(400, 'ai', 'Choose which AI builds the app.');
  if (!l.length) throw new NewAppError(503, 'ai_wait', 'Kriya has just started and is still checking which AI is here. Try again in a moment.');
  const e = l.find((x) => x.id === o.engine);
  if (!e) throw new NewAppError(409, 'ai', 'The AI chosen for this app is not on this computer any more. Choose another one.');
  if (!e.ready) throw new NewAppError(409, 'ai', `${e.label} can’t build it now. ${e.why}`);
  const model = o.model ?? '';
  if (e.models.length ? !e.models.some((m) => m.id === model) : model !== '') throw new NewAppError(409, 'ai', `${e.label} does not offer the chosen model any more. Choose another one.`);
  const effort = o.effort ?? '';
  if (e.efforts.length ? !e.efforts.includes(effort) : effort !== '') throw new NewAppError(400, 'ai', e.efforts.length ? `The effort is one of ${e.efforts.join(', ')}.` : `${e.label} has no effort to choose.`);
  return { engine: e.id, model, effort };
}

/** A checked choice as a worker is started with it. */
export function asSpawn(a: Ai): Pick<SpawnArgs, 'harness' | 'engine' | 'model' | 'effort' | 'llmService'> {
  if (oss.get(a.engine)) return { engine: a.engine };
  const model = a.model || (a.engine === 'claude' ? defaultClaudeModel() : '');
  const service = a.engine === 'local' ? oneServices.anthropicLlms().find((s) => s.model === model || (s.models ?? []).includes(model))?.id : undefined;
  return { harness: a.engine, ...(model ? { model } : {}), ...(a.effort ? { effort: a.effort } : {}), ...(service ? { llmService: service } : {}) };
}

/** "Claude Code · Sonnet 5.6 · medium effort" */
export function words(a: Ai, l: AiEngine[]): string {
  const e = l.find((x) => x.id === a.engine);
  const model = e?.models.find((m) => m.id === a.model)?.label ?? a.model;
  return [e?.label ?? a.engine, model, a.effort && `${a.effort} effort`].filter(Boolean).join(' · ');
}

// ---------------------------------------------------------------- the last choice

const file = () => path.join(paths.home, '.one', 'osnewapp-ai.json');
const same = (a: Ai | null, b: Ai | null) => !!a && !!b && a.engine === b.engine && a.model === b.model && a.effort === b.effort;
function last(): Ai | null {
  try {
    const a = JSON.parse(fs.readFileSync(file(), 'utf8'));
    return typeof a?.engine === 'string' && typeof a.model === 'string' && typeof a.effort === 'string' ? { engine: a.engine, model: a.model, effort: a.effort } : null;
  } catch {
    return null;
  }
}
/** Kept for the next app. The usual one is not kept: then the form goes on following Settings. */
export function remember(a: Ai, l: AiEngine[]) {
  if (same(a, usual(l))) fs.rmSync(file(), { force: true });
  else atomicWrite(file(), JSON.stringify(a), 0o600);
}

/** For the form: what there is, what is chosen first, and why that is not what was chosen last. */
export function view(l: AiEngine[]) {
  const ok = (a: Ai | null) => {
    try {
      return a && check(a, l);
    } catch {
      return null;
    }
  };
  const [was, def] = [last(), usual(l)];
  const first = l.find((e) => e.ready);
  const choice = ok(was) ?? ok(def) ?? (first ? { engine: first.id, model: first.models[0]?.id ?? '', effort: effortOf(first, 'medium') } : null);
  const wanted = was ?? def;
  let note = '';
  if (choice && wanted && !same(choice, wanted)) {
    try {
      check(wanted, l);
    } catch (e) {
      note = (e as Error).message;
    }
  }
  return { engines: l, choice, ...(note ? { note } : {}), ...(l.length ? {} : { checking: true }) };
}
