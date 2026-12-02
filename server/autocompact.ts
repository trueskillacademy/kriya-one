import type { StatusFile, TurnResult } from './session.ts';
import { store } from './store.ts';

// Auto-compact: when the master's context (status.json context_window.used_percentage) reaches a threshold, the server
// runs the same compaction as compact_conversation (memory saved first, summary carried over) at the next safe moment:
// - between turns only, never mid-turn (nor while a compaction or clear runs or is queued);
// - not while an approval asked for since the user's last message is pending, nor while the panel is in Review mode
//   (the user is deciding or reviewing what the master just showed);
// - not while an awaited watch's reply is due (the user waits for a result);
// - not within 10 minutes of the previous auto-compact.
// A deferred one is tried again (after every turn and every 30 s). Workers in the container get their own threshold:
// between two of their turns they write a summary, start a fresh session and continue from brief + summary.
//
// The thresholds: UPA_AUTOCOMPACT_PCT / UPA_AUTOCOMPACT_WORKER_PCT. Defaults 70 (master) and 80 (workers); 0 turns it off.
// Kriya One (0.4.9 R16): Settings → Assistant (assistant.autoCompactPct / assistant.autoCompactWorkerPct, kept in
// engines.json by engineregistry.ts) wins over them; the env vars stay the install-time default.

export const DEFAULTS = { master: 70, worker: 80 };
export const GAP_MS = 10 * 60_000;
export const RETRY_MS = 30_000;

export type Thresholds = { master: number; worker: number };

/** 0 (off) or 1–100; anything else is null (not set). */
export function pctSetting(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? Math.round(n) : null;
}

/** The install-time default (the env vars, else DEFAULTS). */
export const envThresholds = (): Thresholds => ({
  master: pctSetting(process.env.UPA_AUTOCOMPACT_PCT) ?? DEFAULTS.master,
  worker: pctSetting(process.env.UPA_AUTOCOMPACT_WORKER_PCT) ?? DEFAULTS.worker,
});

let cache: { t: Thresholds } = { t: envThresholds() };

/** The thresholds saved as settings (Kriya One): each one set wins over the env var's. */
let saved: Partial<Thresholds> = {};
export const thresholds = (): Thresholds => ({ master: saved.master ?? cache.t.master, worker: saved.worker ?? cache.t.worker });
/** Kriya One's settings (engineregistry.ts): the saved thresholds, an absent one following the env var. */
export function setSavedThresholds(t: Partial<Thresholds>) {
  saved = { ...(t.master !== undefined ? { master: t.master } : {}), ...(t.worker !== undefined ? { worker: t.worker } : {}) };
}

/** The thresholds come from the environment; nothing to fetch. */
export function refreshThresholds(_force = false): Promise<void> {
  return Promise.resolve();
}

/** For tests: set the thresholds. */
export function setThresholds(t: Partial<Thresholds>) {
  cache = { t: { ...cache.t, ...t } };
}

export const usedPct = (st: StatusFile | null): number | null => {
  const p = st?.context_window?.used_percentage;
  return typeof p === 'number' && Number.isFinite(p) ? p : null;
};

// ---- the decision ----

export type Hold = 'busy' | 'approval' | 'review' | 'awaited' | 'recent';
export type Decision = { due: true; pct: number; threshold: number } | { due: false; why: 'off' | 'unknown' | 'below' | Hold };

export interface AutoCompactInput {
  pct: number | null;
  threshold: number;
  // A turn is running, or housekeeping runs or is queued.
  busy: boolean;
  // Why the master's last message still waits on the user (approval, review, awaited), or null.
  hold: Exclude<Hold, 'busy' | 'recent'> | null;
  lastAt: number | null;
  now: number;
}

export function decide(s: AutoCompactInput): Decision {
  if (s.threshold <= 0) return { due: false, why: 'off' };
  if (s.pct === null) return { due: false, why: 'unknown' };
  if (s.pct < s.threshold) return { due: false, why: 'below' };
  if (s.busy) return { due: false, why: 'busy' };
  if (s.hold) return { due: false, why: s.hold };
  if (s.lastAt !== null && s.now - s.lastAt < GAP_MS) return { due: false, why: 'recent' };
  return { due: true, pct: s.pct, threshold: s.threshold };
}

/** What the master's last message waits on: an approval asked since the user's last message, Review mode, an awaited watch. */
export function masterHold(): AutoCompactInput['hold'] {
  const lastUser = store.chatMessages(200).findLast((m) => m.role === 'user');
  const since = lastUser ? Date.parse(lastUser.ts) : 0;
  if (store.state.approvals.some((a) => a.status === 'pending' && Date.parse(a.createdAt) >= since)) return 'approval';
  if (store.state.canvas.review?.on) return 'review';
  if ((store.state.watchdog?.watches ?? []).some((w) => w.awaited && Date.parse(w.until) > Date.now())) return 'awaited';
  return null;
}

export const note = (pct: number, threshold: number) => `Auto-compacted at ${Math.round(pct)}% (threshold ${threshold}%)`;

// ---- the master ----

export interface MasterHooks {
  pct(): number | null;
  busy(): boolean;
  // Queue the compaction (the loop runs it before the next turn).
  run(d: { pct: number; threshold: number }): void;
  hold?(): AutoCompactInput['hold'];
  threshold?(): number;
  now?(): number;
}

const lastAutoAt = () => {
  const t = Date.parse(store.state.autoCompact?.lastAt ?? '');
  return Number.isNaN(t) ? null : t;
};

/** One look: queue a compaction when it's due. Returns the decision (tests look at `why`). */
export function checkMaster(h: MasterHooks): Decision {
  const now = h.now?.() ?? Date.now();
  const d = decide({ pct: h.pct(), threshold: h.threshold?.() ?? thresholds().master, busy: h.busy(), hold: h.busy() ? null : (h.hold ?? masterHold)(), lastAt: lastAutoAt(), now });
  if (d.due) {
    store.update((s) => (s.autoCompact = { ...(s.autoCompact ?? {}), lastAt: new Date(now).toISOString() }));
    h.run(d);
  }
  return d;
}

let timer: NodeJS.Timeout | null = null;

/** Look every RETRY_MS (and refresh the settings); the loop also looks after every turn. */
export function startAutoCompact(h: MasterHooks) {
  if (timer) return;
  void refreshThresholds(true);
  timer = setInterval(() => {
    void refreshThresholds();
    try {
      checkMaster(h);
    } catch (e) {
      console.error('auto-compact:', e);
    }
  }, RETRY_MS);
  timer.unref();
}

// ---- workers ----

export const WORKER_COMPACT_PROMPT = `[upa · housekeeping]
Your context is filling up, so this session ends after this turn and you continue in a fresh one. This turn is
housekeeping only: don't call progress, ask_master or finish, and don't start new work.

Reply with only a summary for your future self, who continues from it with your brief: what is done (files, commands,
results), what you found out, what is in progress and the exact next steps, open questions to the master and their
answers, anything you promised. Plain Markdown, at most 400 words. No preamble.`;

export function workerCarryOver(brief: string, summary: string) {
  return `[upa · session compacted]
Your context filled up, so you continue in a fresh session. Your brief, then the summary you wrote before the
compaction:

${brief.trim()}

## Summary of your work so far

${summary.trim()}

[end of the compacted context; continue from here]`;
}

export interface WorkerSessionLike {
  status(): StatusFile | null;
  runTurn(prompt: string): Promise<TurnResult>;
  reset(): Promise<void>;
}

/**
 * Between two turns of a worker: when its context is over the worker threshold (and it wasn't compacted in the last
 * 10 minutes), it writes a summary, the session is reset, and the carry-over (brief + summary) is returned to send
 * ahead of its next prompt. Null when nothing was done (or the summary failed: it continues in the same session).
 */
export async function compactWorkerIfDue(
  w: { autoCompactedAt?: string | null },
  s: WorkerSessionLike,
  brief: string,
  opts: { threshold?: number; now?: number } = {},
): Promise<{ carry: string; pct: number; threshold: number } | null> {
  const now = opts.now ?? Date.now();
  const last = Date.parse(w.autoCompactedAt ?? '');
  const d = decide({ pct: usedPct(s.status()), threshold: opts.threshold ?? thresholds().worker, busy: false, hold: null, lastAt: Number.isNaN(last) ? null : last, now });
  if (!d.due) return null;
  store.update(() => (w.autoCompactedAt = new Date(now).toISOString()));
  const r = await s.runTurn(WORKER_COMPACT_PROMPT);
  if (!r.ok || !r.text.trim()) return null;
  await s.reset();
  return { carry: workerCarryOver(brief, r.text), pct: d.pct, threshold: d.threshold };
}
