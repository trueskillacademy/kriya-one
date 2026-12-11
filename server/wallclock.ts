// Wall-clock drift detection & re-arming for long timers after laptop sleep/wake (X9).
// On macOS, Windows, and Linux laptops, Node's monotonic setTimeout clock pauses during system sleep while wall-clock
// time (Date.now()) advances. This scheduler monitors wall-clock jumps and immediately fires overdue timers or
// re-arms remaining timers against the real wall clock.

export interface WallTimerHandle {
  readonly deadline: number;
  clear(): void;
}

interface Entry {
  id: number;
  deadline: number;
  fn: () => void;
  timer: NodeJS.Timeout | null;
  cleared: boolean;
}

export interface WallClockOptions {
  /** Heartbeat interval for checking wall-clock drift (default 15s). */
  checkMs?: number;
  /** Minimum jump beyond checkMs considered a sleep/wake drift (default 5s). */
  driftMs?: number;
  /** Clock source (injectable for deterministic tests). */
  now?: () => number;
}

const MAX_TIMEOUT_MS = 2_147_483_647; // 32-bit signed int cap in Node setTimeout

export class WallClockScheduler {
  private readonly checkMs: number;
  private readonly driftMs: number;
  private readonly nowFn: () => number;
  private readonly entries = new Map<number, Entry>();
  private readonly wakeListeners = new Set<(jumpMs: number) => void>();
  private nextId = 1;
  private heartbeat: NodeJS.Timeout | null = null;
  private lastWall: number;

  constructor(opts: WallClockOptions = {}) {
    this.checkMs = Math.max(20, opts.checkMs ?? 15_000);
    this.driftMs = Math.max(20, opts.driftMs ?? 5_000);
    this.nowFn = opts.now ?? (() => Date.now());
    this.lastWall = this.nowFn();
  }

  /** Register a listener called whenever a laptop sleep/wake clock jump is detected. */
  onWake(fn: (jumpMs: number) => void): () => void {
    this.wakeListeners.add(fn);
    this.ensureHeartbeat();
    return () => {
      this.wakeListeners.delete(fn);
      this.maybeStopHeartbeat();
    };
  }

  /** Arm a one-shot callback to run at `deadlineMs` (wall-clock epoch ms). */
  armAt(deadlineMs: number, fn: () => void): WallTimerHandle {
    const id = this.nextId++;
    const entry: Entry = { id, deadline: deadlineMs, fn, timer: null, cleared: false };
    this.entries.set(id, entry);
    this.scheduleEntry(entry);
    this.ensureHeartbeat();
    return {
      deadline: deadlineMs,
      clear: () => {
        if (entry.cleared) return;
        entry.cleared = true;
        if (entry.timer) clearTimeout(entry.timer);
        entry.timer = null;
        this.entries.delete(id);
        this.maybeStopHeartbeat();
      },
    };
  }

  /** Arm a one-shot callback `delayMs` from now (wall-clock anchored). */
  arm(delayMs: number, fn: () => void): WallTimerHandle {
    return this.armAt(this.nowFn() + Math.max(0, delayMs), fn);
  }

  /** Check for wall-clock jumps, fire any overdue timers, and re-arm remaining timers. */
  checkNow(currentWall = this.nowFn()): { jumped: boolean; jumpMs: number; fired: number; rearmed: number } {
    const elapsed = currentWall - this.lastWall;
    const jumped = elapsed > this.checkMs + this.driftMs || elapsed < -this.driftMs;
    const jumpMs = jumped ? elapsed - this.checkMs : 0;
    this.lastWall = currentWall;

    let fired = 0;
    let rearmed = 0;
    for (const entry of [...this.entries.values()]) {
      if (entry.cleared) continue;
      if (currentWall >= entry.deadline) {
        this.fireEntry(entry);
        fired++;
      } else if (jumped) {
        this.scheduleEntry(entry, currentWall);
        rearmed++;
      }
    }

    if (jumped) {
      for (const listener of [...this.wakeListeners]) {
        try {
          listener(jumpMs);
        } catch {
          /* listener error must not break scheduler */
        }
      }
    }

    this.maybeStopHeartbeat();
    return { jumped, jumpMs, fired, rearmed };
  }

  /** Number of currently armed timers. */
  get size(): number {
    return this.entries.size;
  }

  /** Stop all armed timers and the drift-detection heartbeat. */
  stop(): void {
    for (const entry of this.entries.values()) {
      entry.cleared = true;
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = null;
    }
    this.entries.clear();
    this.wakeListeners.clear();
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
  }

  private scheduleEntry(entry: Entry, now = this.nowFn()): void {
    if (entry.timer) clearTimeout(entry.timer);
    const remaining = Math.max(0, entry.deadline - now);
    const slice = Math.min(remaining, MAX_TIMEOUT_MS);
    entry.timer = setTimeout(() => {
      entry.timer = null;
      if (entry.cleared) return;
      const cur = this.nowFn();
      if (cur >= entry.deadline) {
        this.fireEntry(entry);
      } else {
        this.scheduleEntry(entry, cur);
      }
    }, slice);
    entry.timer.unref?.();
  }

  private fireEntry(entry: Entry): void {
    if (entry.cleared) return;
    entry.cleared = true;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
    this.entries.delete(entry.id);
    this.maybeStopHeartbeat();
    entry.fn();
  }

  private ensureHeartbeat(): void {
    if (this.heartbeat) return;
    this.lastWall = this.nowFn();
    this.heartbeat = setInterval(() => this.checkNow(), this.checkMs);
    this.heartbeat.unref?.();
  }

  private maybeStopHeartbeat(): void {
    if (this.entries.size === 0 && this.wakeListeners.size === 0 && this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
  }
}

/** Shared server wall-clock scheduler for automations and worker limit-wait timers. */
export const wallClock = new WallClockScheduler();
