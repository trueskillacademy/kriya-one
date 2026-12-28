import { DEFAULT_TZ, validTimeZone, wall } from './cron.ts';
import type { RateLimits } from './usage.ts';

// Limit-aware workers (item 44). The Claude plan's 5-hour window is shared by the master and its workers: at
// HOLD_PCT of it, new worker and host-worker turns wait for the reset (the master stays the priority), and a worker
// whose turn ends on Claude Code's "usage limit reached … resets …" waits for that reset instead of being nudged and
// called stalled, then gets continueText() a minute after it. Pure; the launchpad imports it too (its host workers).

export const HOLD_PCT = 95;
/** How long after the reset a waiting worker is woken (the reset is not always on the dot). */
export const GRACE_MS = 60_000;
/** With the limit reached and no reset time known: look again after this. */
const RECHECK_S = 15 * 60;

// What Claude Code ends a turn with when the plan limit is reached (several generations of wording). A warning
// ("Approaching usage limit") is not one, and neither is a reply that talks about limits at length.
// Claude Code 2.1.311+ names the window: "You've hit your 5-hour limit", "… weekly limit", "… Opus limit", "You've
// reached your Fable limit."
const HIT = /\b(usage limit reached|limit reached|hit your (usage |session |5-hour |weekly |opus |sonnet |fable )?limit|reached your (5-hour|weekly|opus|sonnet|fable) limit|out of (extra )?usage)\b/i;
const EPOCH = /\|(\d{10})\b/;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const CLOCK = /\bresets?\b(?:\s+at)?\s+(?:([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?:\s*\(([^)]+)\))?/i;

/** A usage-limit message, and its reset time (epoch s) when it says one. Null for anything else. */
export function limitHit(text: string, now = Date.now(), tz = DEFAULT_TZ): { resetsAt: number | null } | null {
  const t = String(text ?? '').trim();
  if (!t || t.length > 600 || !HIT.test(t) || /\bapproaching\b/i.test(t)) return null;
  const e = t.match(EPOCH);
  if (e) return { resetsAt: Number(e[1]) };
  const m = t.match(CLOCK);
  if (!m) return { resetsAt: null };
  let hour = Number(m[3]);
  const minute = Number(m[4] ?? 0);
  const ampm = m[5]?.toLowerCase();
  if (ampm === 'pm' && hour < 12) hour += 12;
  if (ampm === 'am' && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return { resetsAt: null };
  const zone = m[6] && validTimeZone(m[6].trim()) ? m[6].trim() : tz;
  // The next such wall-clock time in that zone (the date when it gives one).
  const w = wall(now, zone);
  const wallNow = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);
  const month = m[1] ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
  let target = month >= 0 ? Date.UTC(w.year, month, Number(m[2]), hour, minute) : Date.UTC(w.year, w.month - 1, w.day, hour, minute);
  if (target <= wallNow) target = month >= 0 ? Date.UTC(w.year + 1, month, Number(m[2]), hour, minute) : target + 86_400_000;
  return { resetsAt: Math.floor((now - (now % 60_000) + (target - wallNow)) / 1000) };
}

/** A short "too many requests" and not a used-up plan (Codex: "exceeded retry limit, last status: 429 Too Many Requests"). */
export const busyOnly = (text: string) => /\b429\b|too many requests/i.test(text) && !/hit your|reached your|quota|try again in|\|\d{10}\b/i.test(text);

/** Until when (epoch s) new worker turns wait, from the plan limits; null when they may start. */
export function holdUntil(rl: RateLimits | null, now = Date.now(), pct = HOLD_PCT): number | null {
  const nowS = Math.floor(now / 1000);
  const over = (w: RateLimits['fiveHour'], at: number) => !!w && w.usedPct >= at && (w.resetsAt === null || w.resetsAt > nowS);
  const ends = [over(rl?.fiveHour ?? null, pct) && rl!.fiveHour, over(rl?.sevenDay ?? null, 100) && rl!.sevenDay].filter(Boolean) as NonNullable<RateLimits['fiveHour']>[];
  if (!ends.length) return null;
  return Math.max(...ends.map((w) => w.resetsAt ?? nowS + RECHECK_S));
}

/** When to wake a worker that waits for a reset at `until` (epoch s): ms. */
export const wakeAt = (until: number, grace = GRACE_MS) => until * 1000 + grace;

/** "15:00" on the user's clock. */
export function resetClock(until: number, tz = DEFAULT_TZ) {
  const w = wall(until * 1000, tz);
  return `${String(w.hour).padStart(2, '0')}:${String(w.minute).padStart(2, '0')}`;
}

/** "3 workers waiting for the 15:00 reset" (the first reset), or '' with none. */
export function waitingLine(untils: number[], tz = DEFAULT_TZ) {
  if (!untils.length) return '';
  return `${untils.length} worker${untils.length === 1 ? '' : 's'} waiting for the ${resetClock(Math.min(...untils), tz)} reset`;
}

/** The message that resumes a worker the limit stopped. */
export const continueText = (until: number, tz = DEFAULT_TZ) => `The usage limit has reset (${resetClock(until, tz)}): continue where you stopped.`;

/** When a worker that hit the limit can go on: the message's time, else the plan's own reset, else a re-check. */
export function limitUntil(hit: { resetsAt: number | null }, rl: RateLimits | null, now = Date.now()) {
  const nowS = Math.floor(now / 1000);
  if (hit.resetsAt && hit.resetsAt > nowS - 60) return hit.resetsAt;
  const fh = rl?.fiveHour?.resetsAt;
  return fh && fh > nowS ? fh : nowS + RECHECK_S;
}
