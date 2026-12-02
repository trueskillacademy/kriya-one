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

// The newest model of each family, and its base price in USD per million input / output tokens, from Anthropic's
// pricing page (platform.claude.com/docs/en/about-claude/pricing, checked 2026-11-11; Haiku 5.5: prompts up to 100k
// tokens). Fable sits next to Opus. Claude Code 2.1.322's own catalog has the same ids and prices; its `fable` alias
// is Fable 5.2 (item 83).
export const FAMILIES = {
  opus: { id: 'claude-opus-5-5', label: 'Opus 5.5', price: { input: 4, output: 20 } },
  fable: { id: 'claude-fable-5-2', label: 'Fable 5.2', price: { input: 8, output: 40 } },
  sonnet: { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', price: { input: 2, output: 10 } },
  haiku: { id: 'claude-haiku-5-5', label: 'Haiku 5.5', price: { input: 0.1, output: 0.5 } },
} as const;

const usd = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
/** "$8 / $40 per MTok" (input / output). */
export const priceLine = (p: { input: number; output: number }) => `${usd(p.input)} / ${usd(p.output)} per MTok`;
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export const MODES = ['compact', 'clear', 'keep'] as const;
export type Mode = (typeof MODES)[number];
/** The phone mode preset: cheaper and faster for a stretch of phone errands, with the phone's live view on the canvas. */
export const PHONE_PRESET = { model: 'sonnet', effort: 'low' } as const;

const FULL_ID = /^claude-(opus|fable|sonnet|haiku)-(\d{1,2})(?:-(\d{1,2}))?(?:-(\d{8}))?(\[1m\])?$/;
const SPOKEN = /^(?:claude[\s-]+)?(opus|fable|sonnet|haiku)(?:[\s-]+(\d{1,2})(?:[.\-](\d{1,2}))?)?$/;
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

/** "claude-sonnet-4-5-20250929" → "Sonnet 4.5"; anything else as it is. */
export function modelLabel(id: string): string {
  const m = FULL_ID.exec(id);
  return m ? `${cap(m[1])} ${m[2]}${m[3] ? `.${m[3]}` : ''}` : id;
}
const family = (id: string) => FULL_ID.exec(id)?.[1] ?? null;

/** opus / fable / sonnet / haiku (the latest), their spoken names ("Sonnet 5.5"), or a full id like claude-sonnet-5-5. */
export function resolveModel(raw: unknown): { id: string; label: string } {
  const v = typeof raw === 'string' ? raw.trim() : '';
  if (FULL_ID.test(v)) return { id: v, label: modelLabel(v) };
  const s = SPOKEN.exec(v.toLowerCase());
  if (s) {
    const f = FAMILIES[s[1] as keyof typeof FAMILIES];
    const id = s[2] ? `claude-${s[1]}-${s[2]}${s[3] ? `-${s[3]}` : ''}` : f.id;
    return { id, label: modelLabel(id) };
  }
  throw new ModelSwitchError(`“${String(raw).slice(0, 60)}” isn't a model this agent can run on: opus, fable, sonnet or haiku, or a full id such as claude-sonnet-5-5`);
}

export type SwitchRequest = { model: string; label: string; effort: string; mode: Mode; preset: 'phone' | null };

/** Validate a switch_model call (or the chip menu's). No effort: the current one stays. */
export function parseSwitch(a: { model?: unknown; effort?: unknown; mode?: unknown; preset?: unknown }, currentEffort = 'medium'): SwitchRequest {
  const preset = a.preset === 'phone' ? 'phone' : null;
  if (a.preset !== undefined && a.preset !== null && !preset) throw new ModelSwitchError('the only preset is "phone"');
  const model = a.model ?? (preset ? PHONE_PRESET.model : undefined);
  if (model === undefined || model === '') throw new ModelSwitchError('which model? opus, fable, sonnet or haiku');
  const { id, label } = resolveModel(model);
  const effort = a.effort ?? (preset ? PHONE_PRESET.effort : currentEffort);
  if (!EFFORTS.includes(effort as never)) throw new ModelSwitchError(`effort must be one of ${EFFORTS.join(', ')}`);
  const mode = a.mode ?? 'compact';
  if (!MODES.includes(mode as never)) throw new ModelSwitchError('mode is compact, clear or keep');
  return { model: id, label, effort: effort as string, mode: mode as Mode, preset };
}

/** "Now on Sonnet 5.5 (low); say 'back to Opus' to return" (no way back when it's the same family). */
export function switchLine(to: string, effort: string, from: string): string {
  const back = family(from) && family(from) !== family(to) ? `; say 'back to ${cap(family(from)!)}' to return` : '';
  return `Now on ${modelLabel(to)} (${effort})${back}`;
}

type Env = { model: string; effort: string };

/** The model and effort the assistant runs on: the switch, unless Settings changed the model since. */
export function current(env: Env): Env {
  const o = store.state.modelSwitch;
  if (!o) return env;
  const same = (a: Env, b: Env) => a.model === b.model && a.effort === b.effort;
  if (same(env, { model: o.envModel, effort: o.envEffort }) || same(env, o)) return { model: o.model, effort: o.effort };
  store.update((s) => (s.modelSwitch = null));
  return env;
}

export function setOverride(to: Env, env: Env) {
  store.update((s) => (s.modelSwitch = to.model === env.model && to.effort === env.effort ? null : { ...to, envModel: env.model, envEffort: env.effort, at: new Date().toISOString() }));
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

