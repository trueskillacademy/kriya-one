// The top bar's usage timers for the break reminders (item 71): "Today 1h 42m · Now 18m". The server keeps the
// ledger (server/activity.ts, per user; the panels and the agent's own events add to it): this formats its view and
// throttles the panel's heartbeats. Pure apart from the timer functions passed in, so the tests load it in node.

/** At most one heartbeat this often while the user is active (a trailing one keeps the latest activity). */
export const BEAT_MS = 15_000;
const MIN = 60_000;

/** "1h 42m", "18m" (whole minutes). */
export function fmt(ms) {
  const m = Math.floor(Math.max(0, Number(ms) || 0) / MIN);
  return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`;
}

/** "3h", "2h 30m", "45m" for a limit in minutes. */
const limitText = (min) => (min % 60 ? (min > 60 ? `${Math.floor(min / 60)}h ${min % 60}m` : `${min}m`) : `${min / 60}h`);

const hm = (t) => {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/**
 * The timers from the server's view (GET/POST /api/activity), or null without one.
 * today / now: { text, level: '' | 'warn' | 'bad' }; now.onBreak when no session is open; title for the tooltip.
 */
export function timersView(v) {
  if (!v || typeof v.todayMs !== 'number') return null;
  const s = v.settings ?? { sessionWarnMin: 20, breakMin: 5, dailyLimitMin: 180 };
  const onBreak = v.sessionStart === null || v.sessionStart === undefined;
  const today = { text: fmt(v.todayMs), level: v.todayLevel === 'bad' ? 'bad' : '' };
  const now = { text: fmt(onBreak ? 0 : v.sessionMs), level: onBreak ? '' : v.sessionLevel || '', onBreak };
  const sess = onBreak
    ? 'No session now: the next activity starts one'
    : `This session ${fmt(v.sessionMs)}, since ${hm(v.sessionStart)}${now.level === 'bad' ? ': time for a break' : ''}`;
  const title = [
    `Active in Kriya today ${today.text} (limit ${limitText(s.dailyLimitMin)})`,
    sess,
    `A session turns amber at ${Math.round(s.sessionWarnMin * 0.75)} min and red at ${s.sessionWarnMin} min; ${s.breakMin} min without activity is a break`,
  ].join(' · ');
  return { today, now, title, aria: `Today ${today.text} active, current session ${now.text}` };
}

/**
 * Whether to nudge now: the session has just turned red, nudges are on, and this session was not nudged yet
 * (nudgedFor: the sessionStart of the last one nudged). Returns the session start to remember, or null.
 */
export function nudgeFor(v, nudgedFor) {
  if (!v?.settings?.nudge || v.sessionLevel !== 'bad' || v.sessionStart === null || v.sessionStart === undefined) return null;
  return v.sessionStart === nudgedFor ? null : v.sessionStart;
}

/** The toast and the spoken line. */
export const nudgeText = (v) => `${v?.settings?.sessionWarnMin ?? 20} minutes — time to rest your neck`;
export const nudgeSpoken = (v) => `${v?.settings?.sessionWarnMin ?? 20} minutes. Time for a short break.`;

/**
 * A heartbeat throttle: poke() on every interaction; send() runs at most once per `every` ms, with one trailing call
 * when pokes came in between (so the server hears about the latest activity within `every`).
 */
export function createBeat(send, { every = BEAT_MS, now = () => Date.now(), later = (fn, ms) => setTimeout(fn, ms) } = {}) {
  let last = -Infinity;
  let pending = null;
  const fire = () => {
    pending = null;
    last = now();
    send();
  };
  return {
    poke() {
      const t = now();
      if (t - last >= every) return fire();
      pending ??= later(fire, every - (t - last));
    },
    get waiting() {
      return pending !== null;
    },
  };
}
