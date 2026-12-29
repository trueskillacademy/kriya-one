// Turns that end on an Anthropic API error (item 93). Claude Code prints "API Error: 500 …" (or "Connection error.",
// "Request timed out.", …) after its own retries and goes back to the input box WITHOUT firing the Stop hook, so the
// worker's turn would wait hours for a stop that never comes, with the master's messages queued behind it.
// The session code sees the error on the screen (screen.ts `apiError`) and ends the turn as 'api-error'; the worker
// loop (server/workers.ts, launchpad/server/hostworkers.ts) then sends "continue" after a backoff, a bounded number of
// times, with the messages that came meanwhile, and the watchdog digest says so. Pure and shared (no server imports).

const num = (v: string | undefined, d: number) => (v !== undefined && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : d);

/** Auto-continues in a row before the worker is reported stalled (UPA_API_ERROR_RETRIES, default 3). */
export const maxRetries = () => Math.max(0, num(process.env.UPA_API_ERROR_RETRIES, 3));
/** First backoff (UPA_API_ERROR_BACKOFF_MS, default 30 s); doubled each time, at most 10 min. */
export const backoffMs = (n: number) => Math.min(10 * 60_000, Math.max(0, num(process.env.UPA_API_ERROR_BACKOFF_MS, 30_000)) * 2 ** Math.max(0, n - 1));
/** The error must stay on an idle screen this long before the turn counts as ended by it (UPA_API_ERROR_GRACE_MS, default 10 s). */
export const graceMs = () => Math.max(0, num(process.env.UPA_API_ERROR_GRACE_MS, 10_000));

/** A reply that is only Claude Code's API error line (a Stop hook's last_assistant_message). */
export const isApiErrorText = (t: string) => /^API Error\b/.test(t.trim()) && !/Retrying in/.test(t);

export const continueText = (error: string, n: number, max: number) =>
  `[upa] Your last turn stopped on an API error (${error.slice(0, 300)}), most likely a temporary one. Continue where you left off (automatic retry ${n} of ${max}).`;

export interface ApiErrorInfo {
  // In a row, since the last turn that ended normally; reset by such a turn.
  streak: number;
  // All of them in this process, for the digest.
  total: number;
  lastAt: number;
  last: string;
  // The retries ran out: the worker was reported stalled.
  gaveUp: boolean;
}

/** Per worker id: the API errors its turns ended on. In memory (a restart forgets the streak; it stays bounded per run). */
export class ApiErrors {
  private m = new Map<string, ApiErrorInfo>();

  /** A turn ended on `error`: retry (after `delayMs`, with `prompt`), or give up. */
  hit(id: string, error: string, at = Date.now()): { retry: true; n: number; max: number; delayMs: number; prompt: string } | { retry: false; n: number; max: number } {
    const e = this.m.get(id) ?? { streak: 0, total: 0, lastAt: 0, last: '', gaveUp: false };
    e.streak++;
    e.total++;
    e.lastAt = at;
    e.last = error.slice(0, 300);
    const max = maxRetries();
    e.gaveUp = e.streak > max;
    this.m.set(id, e);
    if (e.gaveUp) return { retry: false, n: e.streak - 1, max };
    return { retry: true, n: e.streak, max, delayMs: backoffMs(e.streak), prompt: continueText(error, e.streak, max) };
  }

  /** A turn ended normally: the streak is over (the record stays for the digest). */
  ok(id: string) {
    const e = this.m.get(id);
    if (e) {
      e.streak = 0;
      e.gaveUp = false;
    }
  }

  get(id: string): ApiErrorInfo | null {
    return this.m.get(id) ?? null;
  }

  forget(id: string) {
    this.m.delete(id);
  }
}

/** For a worker's view (and so the watchdog digest): null when its turns never ended on an API error. */
export function apiErrorView(e: ApiErrorInfo | null) {
  if (!e) return null;
  return { count: e.total, streak: e.streak, last: e.last, lastAt: new Date(e.lastAt).toISOString(), retrying: e.streak > 0 && !e.gaveUp, gaveUp: e.gaveUp };
}

/** The digest's words for it: [flag?, note?]. A streak in progress or given up is flagged (⚠); one that recovered is a note. */
export function apiErrorDigest(v: ReturnType<typeof apiErrorView> | undefined | null, maxR = maxRetries()): { flag?: string; note?: string } {
  if (!v) return {};
  const what = `API error${v.count === 1 ? '' : `s ×${v.count}`} (last: ${v.last.slice(0, 120)})`;
  if (v.gaveUp) return { flag: `its turn stopped on an ${what}; ${maxR} automatic "continue" retries didn't help` };
  if (v.retrying) return { flag: `its turn stopped on an ${what}; automatic "continue" ${v.streak} of ${maxR} in progress` };
  return { note: `recovered from ${what} by automatic "continue"` };
}

// ---- the queued-message delivery words (item 93 b), shared by message_worker and message_host_worker ----

/** Put ahead of the messages that came after the worker called finish but before its turn ended. */
export const HELD_NOTE =
  '[upa] These messages arrived before the turn in which you called finish ended. The master has that report. Handle them, then call finish again with the complete report.';
/** Said in a finish report that goes out while messages for the worker wait. */
export const waitingNote = (n: number) => (n ? `\n(${n} message${n === 1 ? '' : 's'} you sent it ${n === 1 ? 'waits' : 'wait'}: it takes ${n === 1 ? 'it' : 'them'} next and reports again.)` : '');

export type Delivery = 'now' | 'next-turn' | 'resumed' | 'waiting-for-reset' | 'typed-in';

export const DELIVERY_NOTE: Record<Delivery, string> = {
  now: 'Delivered: it starts a new turn with this message now.',
  'next-turn': 'Queued: the worker is in a turn; it gets this as its next prompt when the turn ends. A report it has already finished still reaches you first; it reports again after this message.',
  resumed: 'The worker had already ended (its report, if any, was sent before this message): it is resumed with this message and will report again.',
  'waiting-for-reset': "Queued: the worker waits for the Claude plan's limit reset; it gets this message then.",
  'typed-in': 'Delivered: typed into its running session; it reads it at its next step (or as its next prompt if the turn ends first).',
};

/**
 * The watchdog digest's extra lines for a worker or host worker view (item 93): its API errors, and messages that sit
 * in its queue while nothing is running to deliver them.
 */
export function digestExtras(v: { apiError?: ReturnType<typeof apiErrorView>; queued?: number; status?: string; waitingLabel?: string | null; awaitingAnswer?: boolean }) {
  const flags: string[] = [];
  const info: string[] = [];
  const a = apiErrorDigest(v.apiError);
  if (a.flag) flags.push(a.flag);
  if (a.note) info.push(a.note);
  const n = Number(v.queued) || 0;
  if (n && !v.waitingLabel && v.status !== 'working' && v.status !== 'starting') flags.push(`${n} message${n === 1 ? '' : 's'} queued for it but not delivered (status ${v.status})`);
  return { flags, info };
}
