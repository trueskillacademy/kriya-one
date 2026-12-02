// Claude plan usage limits, as the panel's toolbar chip and the launchpad's agent tiles show them: "5h 10% · wk 1%".
// Input: the sanitized limits the servers send (server/usage.ts): { fiveHour, sevenDay }, each { usedPct, resetsAt }
// (epoch seconds) or null. Pure: no DOM, so the tests load it in node. launchpad/web/usage.js is a copy of this file
// (the launchpad serves only its own folder); launchpad/test/usage.test.ts keeps the two the same.

export const WARN_PCT = 80;
export const BAD_PCT = 95;

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WINDOWS = [
  ['fiveHour', '5h', '5-hour limit'],
  ['sevenDay', 'wk', 'weekly'],
];

/** '' below 80 %, 'warn' from 80 %, 'bad' from 95 %. */
export function usageLevel(pct) {
  return pct >= BAD_PCT ? 'bad' : pct >= WARN_PCT ? 'warn' : '';
}

const pad = (n) => String(n).padStart(2, '0');

/** A reset time in local time: "14:30" today, else "Mon 09:00". */
export function resetLabel(epochSec, now = new Date()) {
  const d = new Date(epochSec * 1000);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === now.toDateString() ? hm : `${DAYS[d.getDay()]} ${hm}`;
}

/**
 * What to show for the limits, or null when there are none (then the panel shows the session cost instead).
 * items: one per window present: { key: '5h' | 'wk', pct (whole %), level, label }; text: "5h 10% · wk 1%";
 * short: "10% · 1%" (phones); title: both reset times for the tooltip; level: the worst of the two.
 */
export function usageView(limits, now = new Date()) {
  if (!limits) return null;
  const items = [];
  const said = [];
  for (const [field, key, name] of WINDOWS) {
    const w = limits[field];
    if (!w || typeof w.usedPct !== 'number' || !Number.isFinite(w.usedPct)) continue;
    const pct = Math.round(Math.min(100, Math.max(0, w.usedPct)));
    items.push({ key, pct, level: usageLevel(pct), label: `${key} ${pct}%` });
    said.push(`${name} ${pct}% used${w.resetsAt ? `, resets ${resetLabel(w.resetsAt, now)}` : ''}`);
  }
  if (!items.length) return null;
  const level = items.some((i) => i.level === 'bad') ? 'bad' : items.some((i) => i.level === 'warn') ? 'warn' : '';
  const title = said.join(' · ');
  return {
    items,
    level,
    text: items.map((i) => i.label).join(' · '),
    short: items.map((i) => `${i.pct}%`).join(' · '),
    title: title[0].toUpperCase() + title.slice(1),
  };
}

/**
 * "2 workers waiting for the 15:00 reset" (the first one) from worker views that wait for the Claude plan's reset
 * (waitingForReset, waitingLabel "waiting for reset (15:00)": server/limits.ts, item 44), or '' when none do.
 */
export function limitWaitLine(workers, now = new Date()) {
  const ws = (workers ?? []).filter((w) => w?.waitingForReset && w.status !== 'stopped');
  if (!ws.length) return '';
  const first = ws.reduce((a, b) => (b.waitingForReset < a.waitingForReset ? b : a));
  const hm = /\((\d\d:\d\d)\)/.exec(first.waitingLabel ?? '')?.[1] ?? resetLabel(first.waitingForReset, now);
  return `${ws.length} worker${ws.length === 1 ? '' : 's'} waiting for the ${hm} reset`;
}
