// Claude plan usage limits from a session's status.json (Claude Code's statusLine JSON): rate_limits.five_hour and
// rate_limits.seven_day, each { used_percentage: 0–100, resets_at: epoch seconds }. Only Pro/Max logins carry them
// (an API-key login has none). Sanitized to the two numbers per window, so nothing else of status.json leaves.
// Pure; the launchpad imports it too (launchpad/server/usage.ts).

export interface UsageWindow {
  usedPct: number;
  // Epoch seconds, or null when Claude Code did not say.
  resetsAt: number | null;
}

export interface RateLimits {
  fiveHour: UsageWindow | null;
  sevenDay: UsageWindow | null;
}

/** One limit of Codex's or Antigravity's plan (engineusage.ts): how long it runs (null: not said), used, and when it is new again. */
export interface UsageLimit {
  minutes: number | null;
  usedPct: number;
  /** Epoch seconds. */
  resetsAt: number | null;
}

function window(w: unknown): UsageWindow | null {
  if (!w || typeof w !== 'object') return null;
  const { used_percentage: pct, resets_at: at } = w as Record<string, unknown>;
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return null;
  return { usedPct: Math.min(100, Math.max(0, pct)), resetsAt: typeof at === 'number' && Number.isFinite(at) && at > 0 ? at : null };
}

/** The plan limits in a status.json object, or null when it has none. */
export function rateLimits(status: unknown): RateLimits | null {
  const rl = (status as { rate_limits?: unknown } | null | undefined)?.rate_limits;
  if (!rl || typeof rl !== 'object') return null;
  const r = rl as Record<string, unknown>;
  const fiveHour = window(r.five_hour);
  const sevenDay = window(r.seven_day);
  return fiveHour || sevenDay ? { fiveHour, sevenDay } : null;
}
