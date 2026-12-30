import { type ChildProcess, fork } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import * as health from './health.ts';
import * as lag from './lag.ts';

// The server's side of its jobs process (0.4.14, docs/RESPONSIVE.md; jobsworker.ts is the process). The founder's
// rule: the main thread only routes, anything whose cost grows with the user's data runs in a side process with its
// own database connection. This file:
// - forks the jobs process on first use (its own heap, capped with --max-old-space-size, and its own crash domain),
//   and starts it again with back-off when it dies; the requests it had fail (the server stays up);
// - sends requests with ids and deadlines (`call`), and fans its events out (`on`);
// - pauses its background work while the server's event loop lags (more than PAUSE_MS in the last 5 s) and resumes
//   it after 10 s under RESUME_MS;
// - sends it a heartbeat every second, so it can tell when the server's event loop is blocked (its watchdog: the
//   server's own timers freeze with it) and ask for a diagnostic report;
// - gates heavy work at boot (`whenCalm`): nothing in the first BOOT_DELAY_MS (120 s), then only while the lag is low,
//   memory is free and the job didn't die in its last 2 runs.

const WORKER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'jobsworker.ts');
export const PAUSE_MS = 500;
export const RESUME_MS = 100;
const HEAP_MB = Number(process.env.UPA_JOBS_HEAP_MB || 1536);
const bootDelay = () => Number(process.env.UPA_JOBS_BOOT_DELAY_MS ?? 120_000);
/** LOWMEM1: end the jobs process cleanly after this long with no requests in flight (0 disables). */
const idleExitMs = () => {
  const v = process.env.UPA_JOBS_IDLE_MS;
  return v === undefined ? 60_000 : Number(v);
};
const t0 = Date.now();

export class JobError extends Error {
  status: number;
  constructor(message: string, status = 503) {
    super(message);
    this.status = status;
  }
}

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout | null; op: string; name?: string };
type Listener = (m: any) => void;

let child: ChildProcess | null = null;
let ready = false;
let nextId = 1;
const pending = new Map<number, Pending>();
const listeners = new Map<string, Set<Listener>>();
let restarts = 0;
let backoff = 1000;
let restartTimer: NodeJS.Timeout | null = null;
let upSince = 0;
let lastExit: { at: number; code: number | null; signal: string | null } | null = null;
let stopping = false;
let pausedBy: string | null = null;
let calmSince = 0;
let hb: NodeJS.Timeout | null = null;
let lagWatch: NodeJS.Timeout | null = null;
let idleTimer: NodeJS.Timeout | null = null;
let lastStall: { at: number; ms: number; report: boolean } | null = null;
/** Processes retired cleanly after being idle: their exit is not a crash and never increments restarts. */
const retiring = new WeakSet<ChildProcess>();
/** Jobs that were running when the process died, per name: two in a row and the boot gate stops starting it. */
const crashes = new Map<string, number>();

function emit(ev: string, m: unknown) {
  for (const fn of listeners.get(ev) ?? []) {
    try {
      fn(m);
    } catch (e) {
      console.error(`jobs: ${ev} listener: ${(e as Error).message}`);
    }
  }
}

/** Listen to the jobs process's events: status (an index's counts), stall, restart. */
export function on(ev: 'status' | 'stall' | 'restart', fn: Listener) {
  if (!listeners.has(ev)) listeners.set(ev, new Set());
  listeners.get(ev)!.add(fn);
  return () => listeners.get(ev)!.delete(fn);
}

/**
 * NAT-MACX64: the jobs process and its IPC channel never keep the server alive by themselves (unref), except while a
 * request waits for its answer: then the channel is ref'd, so a caller with nothing else running (a test, a script)
 * still gets the answer. Node 24 kept the loop alive for it anyway; Node 22 (the Intel Mac app's) ended it first.
 */
function holdWhileBusy() {
  const ch = child?.channel as unknown as { ref?: () => void; unref?: () => void } | undefined;
  if (pending.size) ch?.ref?.();
  else ch?.unref?.();
}

function clearIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
}

function stopHeartbeat() {
  if (hb) clearInterval(hb);
  if (lagWatch) clearInterval(lagWatch);
  hb = lagWatch = null;
}

function retireIdle() {
  if (!child || pending.size > 0 || stopping) return;
  const c = child;
  child = null;
  ready = false;
  stopHeartbeat();
  retiring.add(c);
  try {
    if (c.connected) c.send({ op: 'idle_exit' }, () => {});
  } catch {}
  try {
    if (c.connected) c.disconnect();
  } catch {}
  setTimeout(() => {
    if (c.exitCode === null && c.signalCode === null) {
      try {
        c.kill('SIGTERM');
      } catch {}
    }
  }, 2000).unref();
  setTimeout(() => {
    if (c.exitCode === null && c.signalCode === null) {
      try {
        c.kill('SIGKILL');
      } catch {}
    }
  }, 5000).unref();
}

function armIdle() {
  clearIdleTimer();
  if (stopping || !child || pending.size > 0) return;
  const ms = idleExitMs();
  if (!(ms > 0)) return;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    retireIdle();
  }, ms);
  idleTimer.unref();
}

function start(): ChildProcess {
  if (child) return child;
  clearIdleTimer();
  const c = fork(WORKER, [], { execArgv: [`--max-old-space-size=${HEAP_MB}`], serialization: 'advanced', stdio: ['ignore', 'inherit', 'inherit', 'ipc'], env: { ...process.env, UPA_JOBS_PROCESS: '1' } });
  child = c;
  ready = false;
  upSince = Date.now();
  c.on('message', (m: any) => {
    if (m?.ev === 'ready') {
      ready = true;
      if (pausedBy) c.send({ op: 'pause' });
      armIdle();
      return;
    }
    if (m?.ev) {
      if (m.ev === 'request_report') {
        // L8: Cross-OS diagnostic report written via process.report.writeReport() (works on Windows/macOS/Linux).
        const rep = health.writeStallReport({ reason: 'jobs watchdog stall', stallMs: Number(m.ms) || 0 });
        if (rep.ok) console.error(`kriya: wrote stall diagnostic report to ${rep.file}`);
        return;
      }
      if (m.ev === 'stall') {
        lastStall = { at: Date.now(), ms: m.ms, report: !!m.report };
        lag.noteStall(m.ms);
        console.error(`kriya: the server's event loop was blocked for ${(m.ms / 1000).toFixed(1)} s${m.report ? ' (a diagnostic report was written)' : ''}`);
      }
      return emit(m.ev, m);
    }
    const p = pending.get(m?.id);
    if (!p) return;
    pending.delete(m.id);
    if (p.timer) clearTimeout(p.timer);
    if (p.name) crashes.delete(p.name);
    holdWhileBusy();
    armIdle();
    if (m.ok) p.resolve(m.result);
    else p.reject(Object.assign(new JobError(m.error?.message ?? 'the job failed', m.error?.status ?? 500), { cancelled: !!m.error?.cancelled }));
  });
  c.on('error', (e) => console.error(`jobs: ${e.message}`));
  c.on('exit', (code, signal) => {
    if (retiring.has(c) || child !== c) return;
    child = null;
    ready = false;
    clearIdleTimer();
    stopHeartbeat();
    lastExit = { at: Date.now(), code, signal };
    for (const [id, p] of pending) {
      if (p.timer) clearTimeout(p.timer);
      if (p.name && (p.op === 'pass' || p.op === 'search')) crashes.set(p.name, (crashes.get(p.name) ?? 0) + 1);
      p.reject(new JobError(`the jobs process stopped (${signal ?? `exit ${code}`}); it starts again by itself`));
      pending.delete(id);
    }
    if (stopping) return;
    // Up for 5 minutes: a new problem, the back-off starts over.
    if (Date.now() - upSince > 5 * 60_000) backoff = 1000;
    restarts++;
    console.error(`jobs: the jobs process stopped (${signal ?? `exit ${code}`}); starting it again in ${backoff / 1000} s`);
    restartTimer = setTimeout(() => {
      restartTimer = null;
      start();
      emit('restart', { restarts });
    }, backoff);
    restartTimer.unref();
    backoff = Math.min(backoff * 2, 60_000);
  });
  c.unref();
  (c.channel as unknown as { unref?: () => void })?.unref?.();
  startHeartbeat();
  return c;
}

function startHeartbeat() {
  if (hb) return;
  hb = setInterval(() => {
    if (child?.connected) child.send({ op: 'hb' }, () => {});
  }, 1000);
  hb.unref();
  // Pause background work while the server's own loop lags; resume once it is calm again.
  lagWatch = setInterval(() => {
    const recent = lag.recentMax(5);
    if (!pausedBy && recent > PAUSE_MS) pause(`event-loop lag ${Math.round(recent)} ms`);
    else if (pausedBy?.startsWith('event-loop lag')) {
      if (lag.recentMax(1) < RESUME_MS) {
        calmSince ||= Date.now();
        if (Date.now() - calmSince >= 10_000) resume();
      } else calmSince = 0;
    }
  }, 1000);
  lagWatch.unref();
}

/**
 * A request to the jobs process: `op` with its fields, answered within `timeoutMs` (0: no deadline, for a pass) or
 * rejected (504; a pass past its deadline is cancelled).
 */
export function call<T = any>(op: string, args: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<T> {
  clearIdleTimer();
  const c = start();
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    const name = typeof args.name === 'string' ? args.name : undefined;
    const timer = timeoutMs
      ? setTimeout(() => {
          pending.delete(id);
          holdWhileBusy();
          armIdle();
          if (name && op === 'pass') c.connected && c.send({ id: nextId++, op: 'cancel', name });
          reject(new JobError(`${op} took longer than ${Math.round(timeoutMs / 1000)} s`, 504));
        }, timeoutMs)
      : null;
    timer?.unref();
    pending.set(id, { resolve, reject, timer, op, name });
    holdWhileBusy();
    try {
      c.send({ ...args, id, op });
    } catch (e) {
      pending.delete(id);
      holdWhileBusy();
      armIdle();
      if (timer) clearTimeout(timer);
      reject(new JobError(`the jobs process is not reachable: ${(e as Error).message}`));
    }
  });
}

/** Background work waits at its next batch (what the user does still runs). */
export function pause(why: string) {
  if (pausedBy) return;
  pausedBy = why;
  calmSince = 0;
  console.log(`jobs: background work paused (${why}; running: ${running().join(', ') || 'nothing'})`);
  if (child?.connected) child.send({ op: 'pause' });
}

export function resume() {
  if (!pausedBy) return;
  console.log(`jobs: background work resumed (was paused for ${pausedBy})`);
  pausedBy = null;
  if (child?.connected) child.send({ op: 'resume' });
}

/** The jobs running now (by name). */
export function running(): string[] {
  return [...new Set([...pending.values()].filter((p) => p.op === 'pass' && p.name).map((p) => p.name!))];
}

/** /healthz and Settings: the jobs process and what it does. */
export function view() {
  return { up: !!child && ready, pid: child?.pid ?? null, restarts, lastExit, running: running(), paused: pausedBy, lastStall };
}

/** cgroup v2 memory left (limit - usage), else the machine's free memory, in bytes. */
async function freeMemory(): Promise<number> {
  try {
    const [max, cur] = await Promise.all(['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory.current'].map((f) => fs.promises.readFile(f, 'utf8')));
    if (max.trim() !== 'max') return Math.min(Number(max) - Number(cur), os.freemem());
  } catch {
    /* no cgroup v2 limit */
  }
  return os.freemem();
}

export type Calm = { ok: boolean; why: string | null };

/**
 * May a heavy background job start now? Not in the first BOOT_DELAY_MS after boot, not while the event loop's p99
 * lag is over 50 ms, not with less than its memory free, not after it died in its last 2 runs.
 */
export async function calm(name: string, needBytes = (HEAP_MB + 256) * 1024 * 1024): Promise<Calm> {
  const left = bootDelay() - (Date.now() - t0);
  if (left > 0) return { ok: false, why: `starts ${Math.ceil(left / 1000)} s after the server started` };
  const l = lag.view();
  if (l.p99Ms > 50) return { ok: false, why: `waits for the server to be calm (lag p99 ${l.p99Ms} ms)` };
  const free = await freeMemory();
  if (free < needBytes) return { ok: false, why: `waits for free memory (${Math.round(free / 1e6)} MB free)` };
  if ((crashes.get(name) ?? 0) >= 2) return { ok: false, why: 'stopped: the jobs process died during its last 2 runs (start it by hand: Reindex now)' };
  return { ok: true, why: null };
}

/**
 * Run `fn` once the job may start (calm()), checking every `everyMs`; `onWait(why)` says why it waits. Returns a
 * cancel function.
 */
export function whenCalm(name: string, fn: () => void, onWait: (why: string | null) => void = () => {}, everyMs = 30_000): () => void {
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  const tryNow = async () => {
    if (stopped) return;
    const c = await calm(name);
    onWait(c.why);
    if (stopped) return;
    if (c.ok) return fn();
    const left = bootDelay() - (Date.now() - t0);
    timer = setTimeout(() => void tryNow(), left > 0 ? Math.min(left + 50, everyMs) : everyMs);
    timer.unref();
  };
  const first = Math.max(0, bootDelay() - (Date.now() - t0));
  timer = setTimeout(() => void tryNow(), first ? first + 50 : 0);
  timer.unref();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}

/** The server is stopping: the jobs process ends with it (its IPC channel closes). */
export function stop() {
  stopping = true;
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = null;
  clearIdleTimer();
  stopHeartbeat();
  const c = child;
  child = null;
  ready = false;
  for (const [id, p] of pending) {
    if (p.timer) clearTimeout(p.timer);
    p.reject(new JobError('the server is stopping'));
    pending.delete(id);
  }
  if (c) {
    try {
      c.disconnect();
    } catch {}
    setTimeout(() => {
      try {
        c.kill('SIGKILL');
      } catch {}
    }, 2000).unref();
  }
}

/** Tests: forget everything (the process too) and allow a new one. */
export function _reset() {
  stop();
  stopping = false;
  restarts = 0;
  backoff = 1000;
  pausedBy = null;
  lastStall = null;
  crashes.clear();
}
