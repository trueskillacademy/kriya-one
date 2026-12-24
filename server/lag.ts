import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

// The server's event-loop lag (0.4.14, docs/RESPONSIVE.md): perf_hooks' delay histogram at 10 ms resolution, read
// every second into the last 60 seconds (p99 and max of each). /healthz and Settings show it; jobs.ts pauses
// background work when it is high. A spike (a second over SPIKE_MS) is kept with what the jobs process was doing,
// the last 10. It only reads memory: /healthz answers from it at once.

const WINDOW = 60;
export const SPIKE_MS = 200;
export const SLEEP_SKEW_MS = 2000;
type Sec = { at: number; p99: number; max: number };
type Spike = { at: string; ms: number; jobs: string[] };

const h = monitorEventLoopDelay({ resolution: 10 });
h.enable();
const secs: Sec[] = [];
const spikes: Spike[] = [];
let elu = performance.eventLoopUtilization();
let util = 0;
let jobsNow: () => string[] = () => [];
let lastMono = performance.now();
let lastWall = Date.now();

const ms = (ns: number) => Math.round((ns / 1e6) * 10) / 10;

/**
 * Compute timer lateness using a monotonic clock so system sleep or wall-clock jumps
 * do not masquerade as event-loop stalls. On macOS and Windows Node's monotonic clock counts sleep too; there the
 * loop's own busy time (`activeMs`, performance.eventLoopUtilization) tells them apart: asleep it was idle, in a block
 * it was busy. What it was busy with after waking is still counted.
 */
export function sampleLag(
  nowMono: number,
  nowWall: number,
  prevMono: number,
  prevWall: number,
  intervalMs = 1000,
  activeMs?: number,
): { late: number; slept: boolean } {
  const monoDelta = Math.max(0, nowMono - prevMono);
  const wallDelta = nowWall - prevWall;
  const late = Math.max(0, monoDelta - intervalMs);
  const busy = Math.max(0, (activeMs ?? 0) - intervalMs);
  const idleSleep = activeMs !== undefined && monoDelta - activeMs > intervalMs + SLEEP_SKEW_MS;
  if (idleSleep || wallDelta - monoDelta > SLEEP_SKEW_MS) return { late: Math.min(late, busy), slept: true };
  return { late, slept: false };
}

export type WatchdogAction =
  | { kind: 'none' }
  | { kind: 'sleep_reset' }
  | { kind: 'stall_start'; gapMs: number }
  | { kind: 'request_report'; gapMs: number }
  | { kind: 'stall_end'; ms: number; report: boolean };

/**
 * Monotonic heartbeat watchdog for the jobs child process.
 * Detects real server event-loop stalls while ignoring gaps caused by system sleep
 * (whether monotonic time pauses during sleep as on macOS/Linux, or jumps with wall time).
 */
export function createHeartbeatWatchdog(opts: {
  stallMs: number;
  reportMs: number;
  tickIntervalMs?: number;
  sleepSkewMs?: number;
  sleepTickGapMs?: number;
  nowMono?: () => number;
  nowWall?: () => number;
}) {
  const nowMono = opts.nowMono ?? (() => performance.now());
  const nowWall = opts.nowWall ?? (() => Date.now());
  const sleepSkewMs = opts.sleepSkewMs ?? SLEEP_SKEW_MS;
  const tickIntervalMs = opts.tickIntervalMs ?? 1000;
  const sleepTickGapMs = opts.sleepTickGapMs ?? Math.max(tickIntervalMs * 4, opts.stallMs);

  let lastBeatMono = nowMono();
  let lastTickMono = lastBeatMono;
  let lastTickWall = nowWall();
  let stallStartMono = 0;
  let reported = false;

  const checkSleep = (mNow: number, wNow: number) => {
    const monoTickDelta = Math.max(0, mNow - lastTickMono);
    const wallTickDelta = wNow - lastTickWall;
    return wallTickDelta - monoTickDelta > sleepSkewMs || monoTickDelta > sleepTickGapMs;
  };

  return {
    tick(): WatchdogAction[] {
      const mNow = nowMono();
      const wNow = nowWall();
      const slept = checkSleep(mNow, wNow);
      lastTickMono = mNow;
      lastTickWall = wNow;
      if (slept) {
        lastBeatMono = mNow;
        stallStartMono = 0;
        reported = false;
        return [{ kind: 'sleep_reset' }];
      }
      const actions: WatchdogAction[] = [];
      const gap = Math.max(0, mNow - lastBeatMono);
      if (gap > opts.stallMs && !stallStartMono) {
        stallStartMono = lastBeatMono;
        actions.push({ kind: 'stall_start', gapMs: gap });
      }
      if (stallStartMono && gap > opts.reportMs && !reported) {
        reported = true;
        actions.push({ kind: 'request_report', gapMs: gap });
      }
      return actions;
    },
    heartbeat(): WatchdogAction {
      const mNow = nowMono();
      const wNow = nowWall();
      if (checkSleep(mNow, wNow)) {
        lastTickMono = mNow;
        lastTickWall = wNow;
        lastBeatMono = mNow;
        stallStartMono = 0;
        reported = false;
        return { kind: 'sleep_reset' };
      }
      let action: WatchdogAction = { kind: 'none' };
      if (stallStartMono) {
        action = { kind: 'stall_end', ms: Math.max(0, mNow - stallStartMono), report: reported };
        stallStartMono = 0;
        reported = false;
      }
      lastBeatMono = mNow;
      return action;
    },
  };
}

function sample() {
  const nowMono = performance.now();
  const nowWall = Date.now();
  const e = performance.eventLoopUtilization(elu);
  const { late, slept } = sampleLag(nowMono, nowWall, lastMono, lastWall, 1000, e.active);
  lastMono = nowMono;
  lastWall = nowWall;
  if (slept && !late) {
    h.reset();
    elu = performance.eventLoopUtilization();
    return;
  }
  // After sleep the histogram holds the sleep itself: only the busy time counts.
  const s: Sec = slept ? { at: nowWall, p99: late, max: late } : { at: nowWall, p99: Math.max(ms(h.percentile(99)), late), max: Math.max(ms(h.max), late) };
  h.reset();
  elu = performance.eventLoopUtilization();
  util = Math.round(e.utilization * 1000) / 1000;
  secs.push(s);
  if (secs.length > WINDOW) secs.shift();
  if (s.max > SPIKE_MS) addSpike(s.max);
}

function addSpike(v: number) {
  spikes.push({ at: new Date().toISOString(), ms: Math.round(v), jobs: jobsNow() });
  if (spikes.length > 10) spikes.shift();
}

const timer = setInterval(sample, 1000);
timer.unref();

/** What jobs were running (for a spike's record). */
export function setJobsProbe(fn: () => string[]) {
  jobsNow = fn;
}

/** The worst lag in the last n seconds (ms), including the second being measured now. */
export function recentMax(n: number) {
  let m = ms(h.max);
  for (let i = Math.max(0, secs.length - n); i < secs.length; i++) m = Math.max(m, secs[i].max);
  return m;
}

/** A block the jobs process saw (the heartbeat stopped): kept as a spike. */
export function noteStall(v: number) {
  addSpike(v);
}

/** {p99Ms, maxMs, windowS, utilization, degraded, spikes}: the last 60 s (p99: the worst second's p99). */
export function view() {
  const p99 = secs.reduce((m, s) => Math.max(m, s.p99), 0);
  const max = recentMax(WINDOW);
  return { p99Ms: p99, maxMs: max, windowS: Math.min(WINDOW, secs.length), utilization: util, degraded: p99 > SPIKE_MS };
}

export const recentSpikes = () => [...spikes];
