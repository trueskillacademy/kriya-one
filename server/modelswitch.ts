import { claudeKnownModels } from './claudemodels.ts';
import { defaultClaudeModel } from './config.ts';
import { store } from './store.ts';

// Switching the assistant's model (item 76): "switch to Sonnet for phone work", the model chip's menu, or the
// switch_model verb. master.ts runs it between turns (never while an approval, a canvas review or an awaited watch's
// reply is pending, as auto-compact): memory saved and the chat compacted (or compacted and cleared, or kept as is),
// then the Claude session restarts on the new model and effort and the chat gets one line.
//
// Sticky per agent: the choice is kept in the agent's state (an override of UPA_MASTER_MODEL / UPA_MASTER_EFFORT,
// with the values it overrode), so a restart starts on it too. When the setting changed since (the environment is
// neither the old value nor the new one), Settings wins and the override is dropped.

export class ModelSwitchError extends Error {
  status = 400;
}

// USD per million input / output tokens, from Anthropic's pricing page (platform.claude.com/docs/en/about-claude/pricing,
// checked 2026-12-22; Haiku 5.5: prompts up to 100k tokens). Only a note beside a model in the menu: which models there
// are comes from Claude Code (claudemodels.ts), and one without a price here just shows none.
const PRICES: Record<string, { input: number; output: number }> = {
  'claude-opus-5-6': { input: 4, output: 20 },
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-fable-5-2': { input: 8, output: 40 },
  'claude-sonnet-5-6': { input: 2, output: 10 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
};

/** The chip menu's models: Claude Code's list, each with its price when known. */
export const modelChoices = () => claudeKnownModels().map((m) => ({ ...m, ...(PRICES[m.id] ? { price: PRICES[m.id] } : {}) }));

const usd = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
/** "$8 / $40 per MTok" (input / output). */
export const priceLine = (p: { input: number; output: number }) => `${usd(p.input)} / ${usd(p.output)} per MTok`;
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export const MODES = ['compact', 'clear', 'keep'] as const;
export type Mode = (typeof MODES)[number];
/** The phone mode preset: cheaper and faster for a stretch of phone errands, with the phone's live view on the canvas. */
export const PHONE_PRESET = { model: 'sonnet', effort: 'low' } as const;

const FULL_ID = /^claude-(opus|fable|sonnet|haiku)-(\d{1,2})(?:-(\d{1,2}))?(?:-(\d{8}))?(\[1m\])?$/;
// The same for a family Kriya hasn't heard of: to name one, not to accept it (that takes Claude Code's list).
const ANY_ID = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-(\d{8}))?(\[1m\])?$/;
const SPOKEN = /^(?:claude[\s-]+)?(opus|fable|sonnet|haiku)(?:[\s-]+(\d{1,2})(?:[.\-](\d{1,2}))?)?$/;
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

/** "claude-sonnet-4-5-20250929" → "Sonnet 4.5", an alias → the model it means now; anything else as it is. */
export function modelLabel(id: string): string {
  const m = ANY_ID.exec(id);
  if (m) return `${cap(m[1])} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
  return claudeKnownModels().find((x) => x.alias === id || x.id === id)?.label ?? (SPOKEN.test(id) ? cap(id) : id);
}
/** The id a model setting means now: an alias (the default, `opus`) → Claude Code's newest of it; the alias itself until its list is there. */
export const modelNow = (id: string): string => claudeKnownModels().find((m) => m.alias === id)?.id ?? id;
/** The chip's name for the model it runs on: its label; with no list to say which version an alias is, the version Claude Code's status names (of the same family). */
export function runningLabel(id: string, status: string | null | undefined): string {
  const label = modelLabel(id);
  return !/\d/.test(label) && status?.startsWith(`${label} `) ? status : label;
}
const family = (id: string) => ANY_ID.exec(id)?.[1] ?? (SPOKEN.test(id) ? id : null);

/**
 * A model as Claude Code's list names it (an alias is the newest of its family, "Sonnet 5.5", a full id), or a full id
 * or name of a known family that the list doesn't have. An alias stays one until the list is there: Claude Code
 * resolves it then.
 */
export function resolveModel(raw: unknown): { id: string; label: string } {
  const v = typeof raw === 'string' ? raw.trim() : '';
  const name = v.toLowerCase().replace(/^claude\s+/, '');
  const known = claudeKnownModels();
  const hit = known.find((m) => m.alias === v || m.id === v) ?? known.find((m) => m.alias === name || m.label.toLowerCase() === name);
  if (hit) return { id: hit.id, label: modelLabel(hit.id) };
  if (FULL_ID.test(v)) return { id: v, label: modelLabel(v) };
  const s = SPOKEN.exec(v.toLowerCase());
  if (s) {
    const id = s[2] ? `claude-${s[1]}-${s[2]}${s[3] ? `-${s[3]}` : ''}` : s[1];
    return { id, label: modelLabel(id) };
  }
  throw new ModelSwitchError(`“${String(raw).slice(0, 60)}” isn't a model this agent can run on: opus, fable, sonnet or haiku, or a full model id (claude-…)`);
}

export type SwitchRequest = { model: string; label: string; effort: string; mode: Mode; preset: 'phone' | null };

/**
 * Validate a switch_model call (or the chip menu's). No effort: the current one stays. Naming the setting's own alias
 * (the default is `opus`) goes back to that alias, so it follows the next release; any other choice is kept as an id.
 */
export function parseSwitch(a: { model?: unknown; effort?: unknown; mode?: unknown; preset?: unknown }, currentEffort = 'medium', setting = ''): SwitchRequest {
  const preset = a.preset === 'phone' ? 'phone' : null;
  if (a.preset !== undefined && a.preset !== null && !preset) throw new ModelSwitchError('the only preset is "phone"');
  const model = a.model ?? (preset ? PHONE_PRESET.model : undefined);
  if (model === undefined || model === '') throw new ModelSwitchError('which model? opus, fable, sonnet or haiku');
  const { id, label } = resolveModel(model);
  const named = String(model).trim().toLowerCase().replace(/^claude\s+/, '');
  const effort = a.effort ?? (preset ? PHONE_PRESET.effort : currentEffort);
  if (!EFFORTS.includes(effort as never)) throw new ModelSwitchError(`effort must be one of ${EFFORTS.join(', ')}`);
  const mode = a.mode ?? 'compact';
  if (!MODES.includes(mode as never)) throw new ModelSwitchError('mode is compact, clear or keep');
  return { model: named === setting ? setting : id, label, effort: effort as string, mode: mode as Mode, preset };
}

/** "Now on Sonnet 5.5 (low); say 'back to Opus' to return" (no way back when it's the same family). */
export function switchLine(to: string, effort: string, from: string): string {
  const back = family(from) && family(from) !== family(to) ? `; say 'back to ${cap(family(from)!)}' to return` : '';
  return `Now on ${modelLabel(to)} (${effort})${back}`;
}

type Env = { model: string; effort: string };

const OLD_DEFAULT = 'claude-opus-5-5';

/** The model and effort the assistant runs on: the switch, unless Settings changed the model since. */
export function current(env: Env): Env {
  let o = store.state.modelSwitch;
  if (!o) return env;
  // Saved before 0.5.8, when the default was this id: the default is an alias now, the user's switch over it stays.
  if (!o.v && o.envModel === OLD_DEFAULT && env.model === defaultClaudeModel()) {
    o = { ...o, envModel: env.model, v: 2 };
    store.update((s) => (s.modelSwitch = o));
  }
  const same = (a: Env, b: Env) => a.model === b.model && a.effort === b.effort;
  if (same(env, { model: o.envModel, effort: o.envEffort }) || same(env, o)) return { model: o.model, effort: o.effort };
  store.update((s) => (s.modelSwitch = null));
  return env;
}

export function setOverride(to: Env, env: Env) {
  store.update((s) => (s.modelSwitch = to.model === env.model && to.effort === env.effort ? null : { ...to, envModel: env.model, envEffort: env.effort, at: new Date().toISOString(), v: 2 }));
}

const LOG_KEEP = 100;
export function logSwitch(e: { from: string; to: string; effort: string; mode: string; at?: number }) {
  store.update((s) => {
    s.modelLog = [...(s.modelLog ?? []), { at: new Date(e.at ?? Date.now()).toISOString(), from: e.from, to: e.to, effort: e.effort, mode: e.mode }].slice(-LOG_KEEP);
  });
}

const dayStart = (t: number, tz: string) => {
  // Midnight in tz: the offset between the zone's wall clock and UTC at t.
  const wall = new Date(new Date(t).toLocaleString('en-US', { timeZone: tz }));
  const utc = new Date(new Date(t).toLocaleString('en-US', { timeZone: 'UTC' }));
  const offset = wall.getTime() - utc.getTime();
  const d = new Date(t + offset);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - offset;
};
const dur = (min: number) => (min >= 60 ? `${Math.floor(min / 60)}h ${min % 60}m` : `${min}m`);

/** For usage_today: the current model, today's switches and the minutes on each model today (so the savings show). */
export function usageToday(currentModel: string, now = Date.now(), tz = process.env.TZ || 'UTC') {
  const start = dayStart(now, tz);
  const log = (store.state.modelLog ?? []).map((e) => ({ ...e, t: Date.parse(e.at) })).filter((e) => !Number.isNaN(e.t));
  const today = log.filter((e) => e.t >= start && e.t <= now);
  const before = log.filter((e) => e.t < start).at(-1);
  let model = before?.to ?? today[0]?.from ?? currentModel;
  let at = start;
  const ms: Record<string, number> = {};
  for (const e of [...today, { t: now, to: currentModel }]) {
    const label = modelLabel(model);
    ms[label] = (ms[label] ?? 0) + Math.max(0, e.t - at);
    model = e.to;
    at = e.t;
  }
  const minutes = Object.fromEntries(Object.entries(ms).map(([k, v]) => [k, Math.round(v / 60_000)]).filter(([, v]) => (v as number) > 0));
  const summary = `Model: ${modelLabel(currentModel)} now${today.length ? ` · ${today.length} switch${today.length === 1 ? '' : 'es'} today` : ''} · ${Object.entries(minutes).map(([k, v]) => `${k} ${dur(v as number)}`).join(', ')}`;
  return { current: modelLabel(currentModel), switches_today: today.length, minutes_by_model: minutes, summary };
}

