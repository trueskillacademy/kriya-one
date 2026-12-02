// The weekly Claude limit, pro-rated (item 97): the % used next to the % that "should have been used by now", the
// elapsed share of the week since the weekly reset. Input: the panel's sevenDay window (server/usage.ts):
// { usedPct, resetsAt (epoch seconds) }. Epoch maths only, so the numbers are the same in every time zone; the reset
// label is local time. Pure: no DOM (the tests load it in node).

const WEEK_S = 7 * 86400;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad = (n) => String(n).padStart(2, '0');

/**
 * { used, proRata, under (pts; < 0 = over pace), ahead (under pace: capacity left), left, hoursLeft, perHour, perDay,
 * resetsAt, weekStart (epoch s), stale } or null without a % or a reset time. A reset already past (status.json is
 * written on a turn) means a new week: the next reset, from 0 % used, stale = true.
 */
export function weeklyPace(w, nowMs = Date.now()) {
  if (!w || typeof w.usedPct !== 'number' || !Number.isFinite(w.usedPct)) return null;
  if (typeof w.resetsAt !== 'number' || !Number.isFinite(w.resetsAt) || w.resetsAt <= 0) return null;
  const now = nowMs / 1000;
  let resetsAt = w.resetsAt;
  let used = Math.min(100, Math.max(0, w.usedPct));
  const stale = resetsAt <= now;
  if (stale) {
    resetsAt += Math.ceil((now - resetsAt) / WEEK_S) * WEEK_S;
    if (resetsAt <= now) resetsAt += WEEK_S; // exactly on a boundary
    used = 0;
  }
  const weekStart = resetsAt - WEEK_S;
  const proRata = Math.min(100, Math.max(0, ((now - weekStart) / WEEK_S) * 100));
  const left = 100 - used;
  const hoursLeft = Math.max(0, (resetsAt - now) / 3600);
  const perHour = hoursLeft > 0 ? left / hoursLeft : 0;
  return { used, proRata, under: proRata - used, ahead: used <= proRata, left, hoursLeft, perHour, perDay: perHour * 24, resetsAt, weekStart, stale };
}

const r1 = (n) => (Math.round(n * 10) / 10).toFixed(1);
const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** What the title bar shows: { pace, state: 'under' | 'over', resetLabel ("Thu 22:30", local), title } or null. */
export function paceView(w, nowMs = Date.now()) {
  const pace = weeklyPace(w, nowMs);
  if (!pace) return null;
  const d = new Date(pace.resetsAt * 1000);
  const resetLabel = `${DAYS[d.getDay()]} ${hm(d)}`;
  const state = pace.ahead ? 'under' : 'over';
  const pts = `${r1(Math.abs(pace.under))} pts ${state} pace`;
  const title = `Weekly ${Math.round(pace.used)}% used · pro-rata ${r1(pace.proRata)}% · ${pts} · ${Math.round(pace.left)}% left · resets ${resetLabel} (${r1(pace.hoursLeft)} h) · ${pace.perHour.toFixed(2)}%/h (${r1(pace.perDay)}%/day) uses it all${pace.stale ? ' · new week: the % used updates on the next turn' : ''}`;
  return { pace, state, resetLabel, title };
}

/** The tap sheet's rows: [label, value]. */
export function paceLines(v) {
  const p = v.pace;
  return [
    ['Used this week', `${Math.round(p.used)}%`],
    ['Pro-rata (should have used by now)', `${r1(p.proRata)}%`],
    [v.state === 'under' ? 'Under pace by' : 'Over pace by', `${r1(Math.abs(p.under))} pts`],
    ['Left', `${Math.round(p.left)}%`],
    ['Resets', `${v.resetLabel} · in ${r1(p.hoursLeft)} h`],
    ['To use it all by then', `${p.perHour.toFixed(2)}%/h · ${r1(p.perDay)}%/day`],
  ];
}
