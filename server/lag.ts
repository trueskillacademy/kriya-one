import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

// The server's event-loop lag (0.4.14, docs/RESPONSIVE.md): perf_hooks' delay histogram at 10 ms resolution, read
// every second into the last 60 seconds (p99 and max of each). /healthz and Settings show it; jobs.ts pauses
// background work when it is high. A spike (a second over SPIKE_MS) is kept with what the jobs process was doing,
// the last 10. It only reads memory: /healthz answers from it at once.

const WINDOW = 60;
export const SPIKE_MS = 200;
type Sec = { at: number; p99: number; max: number };
type Spike = { at: string; ms: number; jobs: string[] };

const h = monitorEventLoopDelay({ resolution: 10 });
h.enable();
const secs: Sec[] = [];
const spikes: Spike[] = [];
let elu = performance.eventLoopUtilization();
let util = 0;
let jobsNow: () => string[] = () => [];
let last = Date.now();

const ms = (ns: number) => Math.round((ns / 1e6) * 10) / 10;

function sample() {
  const now = Date.now();
  // A timer that fired late by more than the histogram saw (a block longer than the interval): count that too.
  const late = Math.max(0, now - last - 1000);
  last = now;
  const s: Sec = { at: now, p99: Math.max(ms(h.percentile(99)), late), max: Math.max(ms(h.max), late) };
  h.reset();
  const e = performance.eventLoopUtilization(elu);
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
