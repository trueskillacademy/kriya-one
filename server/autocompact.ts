import type { StatusFile, TurnResult } from './session.ts';
import { store } from './store.ts';

// Auto-compact: when the master's context (status.json context_window.used_percentage) reaches a threshold, the server
// runs the same compaction as compact_conversation (memory saved first, summary carried over) at the next safe moment:
// - between turns only, never mid-turn (nor while a compaction or clear runs or is queued);
// - not while an approval asked for since the user's last message is pending, nor while the panel is in Review mode
//   (the user is deciding or reviewing what the master just showed);
// - not while an awaited watch's reply is due (the user waits for a result);
// - not within 10 minutes of the previous auto-compact.
// Except (0.4.12, CX1) when items wait in the inbox: the next turn adds to the context anyway, so the compaction runs
// first, before the next item is delivered (it waits in the inbox), whatever holds it, and 2 minutes after the previous
// one is enough. (On 4 Dec 2026 the master went to ~87% at a 70% threshold working through back-to-back items while an
// approval it had asked for held the compaction.) An approval holds for at most 30 minutes after it was asked for.
// It is looked at after every turn (before the next inbox item) and every 30 s. Workers in the container get their own threshold:
// between two of their turns they write a summary, start a fresh session and continue from brief + summary.
//
// The thresholds: UPA_AUTOCOMPACT_PCT / UPA_AUTOCOMPACT_WORKER_PCT. Defaults 70 (master) and 80 (workers); 0 turns it off.
// Kriya One (0.4.9 R16): Settings → Assistant (assistant.autoCompactPct / assistant.autoCompactWorkerPct, kept in
// engines.json by engineregistry.ts) wins over them; the env vars stay the install-time default.

export const DEFAULTS = { master: 70, worker: 80 };
export const GAP_MS = 10 * 60_000;
/** The gap when inbox items wait: the context only grows with each of them. */
export const QUEUED_GAP_MS = 2 * 60_000;
/** An approval holds the compaction while the user may be deciding it: this long after it was asked for. */
export const APPROVAL_HOLD_MS = 30 * 60_000;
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
  // Inbox items waiting for the next turn.
  queued?: number;
}

export function decide(s: AutoCompactInput): Decision {
  if (s.threshold <= 0) return { due: false, why: 'off' };
  if (s.pct === null) return { due: false, why: 'unknown' };
  if (s.pct < s.threshold) return { due: false, why: 'below' };
  if (s.busy) return { due: false, why: 'busy' };
  const waiting = (s.queued ?? 0) > 0;
  if (s.hold && !waiting) return { due: false, why: s.hold };
  if (s.lastAt !== null && s.now - s.lastAt < (waiting ? QUEUED_GAP_MS : GAP_MS)) return { due: false, why: 'recent' };
  return { due: true, pct: s.pct, threshold: s.threshold };
}

/** What the master's last message waits on: an approval asked since the user's last message, Review mode, an awaited watch. */
export function masterHold(): AutoCompactInput['hold'] {
  // The whole chat (long back-to-back work can push the user's last message past any window), and only an approval
  // asked for in the last APPROVAL_HOLD_MS: one left longer is not being decided right now (its card is kept anyway).
  const lastUser = store.chatMessages(Number.MAX_SAFE_INTEGER).findLast((m) => m.role === 'user');
  const since = lastUser ? Date.parse(lastUser.ts) : 0;
  const now = Date.now();
  if (store.state.approvals.some((a) => a.status === 'pending' && Date.parse(a.createdAt) >= since && now - Date.parse(a.createdAt) < APPROVAL_HOLD_MS)) return 'approval';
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
  // Inbox items waiting (the master: store.state.inbox.length).
  queued?(): number;
}

const lastAutoAt = () => {
  const t = Date.parse(store.state.autoCompact?.lastAt ?? '');
  return Number.isNaN(t) ? null : t;
};

// The last look (the panel's context tooltip says why a compaction over the threshold waits); logged when it changes.
let last: { due: boolean; why?: string; pct: number | null; threshold: number } | null = null;
let lastLogged = '';
export const lastDecision = () => last;

/** One look: queue a compaction when it's due. Returns the decision (tests look at `why`). */
export function checkMaster(h: MasterHooks): Decision {
  const now = h.now?.() ?? Date.now();
  const pct = h.pct();
  const threshold = h.threshold?.() ?? thresholds().master;
  const busy = h.busy();
  const d = decide({ pct, threshold, busy, hold: busy ? null : (h.hold ?? masterHold)(), lastAt: lastAutoAt(), now, queued: h.queued?.() ?? 0 });
  last = d.due ? { due: true, pct, threshold } : { due: false, why: d.why, pct, threshold };
  // Over the threshold and waiting (not for a running turn): one log line per reason, so a stuck one shows.
  const line = !d.due && pct !== null && threshold > 0 && pct >= threshold && d.why !== 'busy' ? `auto-compact: at ${Math.round(pct)}% (threshold ${threshold}%), waits: ${d.why}` : '';
  if (line && line !== lastLogged) console.log(line);
  lastLogged = line;
  if (d.due) {
    console.log(`auto-compact: at ${Math.round(d.pct)}% (threshold ${d.threshold}%), compacting before the next turn`);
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
  // keep: called with the carry-over before the session is reset, to save it (a crash or a stop right after loses nothing).
  // running: the summary turn starts (true) and is over (false).
  opts: { threshold?: number; now?: number; keep?: (carry: string) => void; running?: (on: boolean) => void } = {},
): Promise<{ carry: string; pct: number; threshold: number } | null> {
  const now = opts.now ?? Date.now();
  const last = Date.parse(w.autoCompactedAt ?? '');
  const d = decide({ pct: usedPct(s.status()), threshold: opts.threshold ?? thresholds().worker, busy: false, hold: null, lastAt: Number.isNaN(last) ? null : last, now });
  if (!d.due) return null;
  store.update(() => (w.autoCompactedAt = new Date(now).toISOString()));
  opts.running?.(true);
  const r = await s.runTurn(WORKER_COMPACT_PROMPT).finally(() => opts.running?.(false));
  const carry = await finishCompaction(r, s, brief, opts.keep);
  return carry ? { carry, pct: d.pct, threshold: d.threshold } : null;
}

/** The summary turn is over: the carry-over saved, then a fresh session. Null when there is no summary (nothing is reset). */
export async function finishCompaction(r: TurnResult, s: Pick<WorkerSessionLike, 'reset'>, brief: string, keep?: (carry: string) => void): Promise<string | null> {
  if (!r.ok || !r.text.trim()) return null;
  const carry = workerCarryOver(brief, r.text);
  keep?.(carry);
  await s.reset();
  return carry;
}
