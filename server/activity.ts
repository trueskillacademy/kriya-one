import { DEFAULT_TZ, validTimeZone, wall } from './cron.ts';

// Screen-time accounting for the user's break reminders (item 71): how long they have been actively using Kriya today
// and in the current session. Activity is any interaction (a message typed or spoken, a clicker press, a click, key,
// scroll or touch in a panel or the launchpad, an approval, a canvas review); the panels send heartbeats (at most one
// every 15 s while the user is active), the agent server adds its own events. A session starts at the first activity
// and ends when there is none for `breakMin` minutes; the idle time after the last activity is not counted. The day
// starts at midnight in the user's time zone, and a session that crosses midnight is split there.
//
// Pure (no files, no clock): the agent server (server/activitylog.ts, a ledger per user when it runs without a
// launchpad) and the launchpad (launchpad/server/activity.ts, the ledger every agent and device of a user shares) both
// keep a Book of these and write it as JSON. web/activity.js formats what view() returns for the top bar.

export interface ActivitySettings {
  /** The session turns red ("time for a break") at this many minutes; amber at 3/4 of it. */
  sessionWarnMin: number;
  /** A gap without activity this long ends the session (the next one starts green). */
  breakMin: number;
  /** Today's total turns red over this. */
  dailyLimitMin: number;
  /** A small toast when the session first turns red. */
  nudge: boolean;
  /** Also one short spoken line then, when spoken replies are on. */
  nudgeVoice: boolean;
}

export const DEFAULTS: ActivitySettings = { sessionWarnMin: 20, breakMin: 5, dailyLimitMin: 180, nudge: true, nudgeVoice: false };

export interface Ledger {
  /** Closed sessions' active time per day ("2026-11-05" in the user's zone), ms. */
  days: Record<string, number>;
  /** The open session: its first and its latest activity (epoch ms). Closed lazily, by the next note() or view(). */
  session: { start: number; last: number } | null;
  settings?: Partial<ActivitySettings>;
}

/** Ledgers by user ('u_…' a staff member, 'owner' the agent's owner without staff accounts). */
export type Book = { schema: 1; users: Record<string, Ledger> };

const MIN = 60_000;
/** Days kept (the agent-readable usage verb can look back a week or two). */
export const KEEP_DAYS = 14;

export const emptyLedger = (): Ledger => ({ days: {}, session: null });
export const emptyBook = (): Book => ({ schema: 1, users: {} });

const zone = (tz: string | undefined) => (tz && validTimeZone(tz) ? tz : DEFAULT_TZ);

/** "2026-11-05": the day t falls on in tz. */
export function dayKey(t: number, tz = DEFAULT_TZ): string {
  const w = wall(t, zone(tz));
  return `${w.year}-${String(w.month).padStart(2, '0')}-${String(w.day).padStart(2, '0')}`;
}

/** The epoch ms of the midnight that starts t's day in tz. */
export function dayStart(t: number, tz = DEFAULT_TZ): number {
  const z = zone(tz);
  const w = wall(t, z);
  // The zone's offset at t (to the minute; wall() has no seconds), then midnight of that wall day.
  const offset = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute) - (t - (t % MIN));
  let mid = Date.UTC(w.year, w.month - 1, w.day) - offset;
  // A zone whose offset changed since midnight (DST): step until the wall clock agrees.
  for (let i = 0; i < 3 && dayKey(mid, z) !== dayKey(t, z); i++) mid += dayKey(mid, z) < dayKey(t, z) ? 3600_000 : -3600_000;
  return mid;
}

/** The next midnight after t in tz. */
export const nextMidnight = (t: number, tz = DEFAULT_TZ) => dayStart(dayStart(t, tz) + 36 * 3600_000, tz);

/** Add [from, to) to the days it falls on, split at midnight. */
function addSpan(days: Record<string, number>, from: number, to: number, tz: string) {
  let a = from;
  while (a < to) {
    const b = Math.min(to, nextMidnight(a, tz));
    const k = dayKey(a, tz);
    days[k] = (days[k] ?? 0) + (b - a);
    a = b;
  }
}

/** The settings with defaults filled in and every number clamped to something sensible. */
export function settingsOf(raw: Partial<ActivitySettings> | undefined | null): ActivitySettings {
  const num = (v: unknown, def: number, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : def);
  const r = raw ?? {};
  return {
    sessionWarnMin: num(r.sessionWarnMin, DEFAULTS.sessionWarnMin, 2, 240),
    breakMin: num(r.breakMin, DEFAULTS.breakMin, 1, 60),
    dailyLimitMin: num(r.dailyLimitMin, DEFAULTS.dailyLimitMin, 10, 24 * 60),
    nudge: typeof r.nudge === 'boolean' ? r.nudge : DEFAULTS.nudge,
    nudgeVoice: typeof r.nudgeVoice === 'boolean' ? r.nudgeVoice : DEFAULTS.nudgeVoice,
  };
}

/** A patch of settings from untrusted input: only known fields, the right types (then clamped by settingsOf). */
export function settingsPatch(raw: unknown): Partial<ActivitySettings> {
  const out: Partial<ActivitySettings> = {};
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;
  for (const k of ['sessionWarnMin', 'breakMin', 'dailyLimitMin'] as const) if (typeof r[k] === 'number' && Number.isFinite(r[k])) out[k] = r[k] as number;
  for (const k of ['nudge', 'nudgeVoice'] as const) if (typeof r[k] === 'boolean') out[k] = r[k] as boolean;
  return out;
}

/** A ledger from a file (anything malformed is dropped). */
export function ledgerOf(raw: unknown): Ledger {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const days: Record<string, number> = {};
  if (r.days && typeof r.days === 'object') for (const [k, v] of Object.entries(r.days)) if (/^\d{4}-\d\d-\d\d$/.test(k) && typeof v === 'number' && v > 0 && Number.isFinite(v)) days[k] = v;
  const s = r.session;
  const session = s && Number.isFinite(s.start) && Number.isFinite(s.last) && s.last >= s.start ? { start: s.start, last: s.last } : null;
  return { days, session, ...(r.settings && typeof r.settings === 'object' ? { settings: settingsPatch(r.settings) } : {}) };
}

export function bookOf(raw: unknown): Book {
  const users = (raw as { users?: unknown } | null)?.users;
  const out = emptyBook();
  if (users && typeof users === 'object') for (const [k, v] of Object.entries(users)) if (/^(u_[a-f0-9]{4,40}|owner)$/.test(k)) out.users[k] = ledgerOf(v);
  return out;
}

/** Close the open session if it has been idle for the break gap by `now` (its active time goes to its days). */
export function settle(l: Ledger, now: number, tz = DEFAULT_TZ): Ledger {
  const s = settingsOf(l.settings);
  if (l.session && now - l.session.last >= s.breakMin * MIN) {
    addSpan(l.days, l.session.start, l.session.last, zone(tz));
    l.session = null;
  }
  return l;
}

/** Forget days older than KEEP_DAYS. */
export function prune(l: Ledger, now: number, tz = DEFAULT_TZ): Ledger {
  const oldest = dayKey(now - KEEP_DAYS * 86400_000, zone(tz));
  for (const k of Object.keys(l.days)) if (k < oldest) delete l.days[k];
  return l;
}

/** The user did something at t. Mutates and returns the ledger. */
export function note(l: Ledger, t: number, tz = DEFAULT_TZ): Ledger {
  settle(l, t, tz);
  if (!l.session) l.session = { start: t, last: t };
  // A late or out-of-order beat (another device's clock is never used: t is the server's) only ever extends.
  else if (t > l.session.last) l.session.last = t;
  return prune(l, t, tz);
}

export type Level = '' | 'warn' | 'bad';

export interface ActivityView {
  /** Active ms today (closed sessions and the open one's part since midnight). */
  todayMs: number;
  /** The current session's active ms (first to latest activity); 0 when there is none (a break). */
  sessionMs: number;
  /** When the current session started and its latest activity (epoch ms), or null. */
  sessionStart: number | null;
  lastAt: number | null;
  /** How long since the latest activity, ms (null: none yet). */
  idleMs: number | null;
  day: string;
  sessionLevel: Level;
  todayLevel: Level;
  settings: ActivitySettings;
  tz: string;
  now: number;
}

/** '' (green), 'warn' (amber) from 3/4 of the session limit, 'bad' (red) from it. */
export function sessionLevel(ms: number, s: ActivitySettings): Level {
  const red = s.sessionWarnMin * MIN;
  return ms >= red ? 'bad' : ms >= Math.round(red * 0.75) ? 'warn' : '';
}
export const todayLevel = (ms: number, s: ActivitySettings): Level => (ms > s.dailyLimitMin * MIN ? 'bad' : '');

/** What the panels show. Settles the ledger first (so call it on a copy if it must not change). */
export function view(l: Ledger, now: number, tz = DEFAULT_TZ): ActivityView {
  const z = zone(tz);
  settle(l, now, z);
  const s = settingsOf(l.settings);
  const day = dayKey(now, z);
  let todayMs = l.days[day] ?? 0;
  const open = l.session;
  if (open) {
    const mid = dayStart(now, z);
    todayMs += Math.max(0, open.last - Math.max(open.start, mid));
  }
  const sessionMs = open ? open.last - open.start : 0;
  const lastAt = open?.last ?? null;
  return {
    todayMs,
    sessionMs,
    sessionStart: open?.start ?? null,
    lastAt,
    idleMs: lastAt === null ? null : Math.max(0, now - lastAt),
    day,
    sessionLevel: sessionLevel(sessionMs, s),
    todayLevel: todayLevel(todayMs, s),
    settings: s,
    tz: z,
    now,
  };
}

// ---- a Book: the ledgers of every user, as the stores keep them ----

const ledger = (b: Book, user: string) => (b.users[user] ??= emptyLedger());

export function beat(b: Book, user: string, now: number, tz = DEFAULT_TZ): ActivityView {
  return view(note(ledger(b, user), now, tz), now, tz);
}

export const viewFor = (b: Book, user: string, now: number, tz = DEFAULT_TZ): ActivityView => view(ledger(b, user), now, tz);

export function setSettings(b: Book, user: string, patch: unknown, now: number, tz = DEFAULT_TZ): ActivityView {
  const l = ledger(b, user);
  l.settings = settingsPatch({ ...l.settings, ...settingsPatch(patch) });
  return view(l, now, tz);
}

/** "1h 42m", "18m" (whole minutes, rounded down). */
export function duration(ms: number): string {
  const m = Math.floor(Math.max(0, ms) / MIN);
  return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`;
}

/** One line for the agent (the usage_today verb): "Today 1h 42m active · current session 18m (since 10:05)". */
export function summary(v: ActivityView): string {
  const since = v.sessionStart === null ? '' : (() => {
    const w = wall(v.sessionStart, v.tz);
    return ` (since ${String(w.hour).padStart(2, '0')}:${String(w.minute).padStart(2, '0')})`;
  })();
  const sess = v.sessionMs > 0 || v.sessionStart !== null ? `current session ${duration(v.sessionMs)}${since}` : 'on a break now';
  const flags = [v.sessionLevel === 'bad' ? `the session is past ${v.settings.sessionWarnMin} min: suggest a break` : '', v.todayLevel === 'bad' ? `over the ${duration(v.settings.dailyLimitMin * MIN)} daily limit` : ''].filter(Boolean);
  return `Today ${duration(v.todayMs)} active · ${sess}${flags.length ? ` · ${flags.join(' · ')}` : ''}`;
}
