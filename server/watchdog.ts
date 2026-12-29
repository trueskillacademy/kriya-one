import fs from 'node:fs';
import path from 'node:path';
import { digestExtras } from './apiretry.ts';
import { bus } from './bus.ts';
import { paths } from './config.ts';
import * as hostWorkers from './hostworkers.ts';
import { enqueue, reportAwaited, runningAsker, turnEvents } from './inbox.ts';
import { hhmm, newId, store, type InboxItem } from './store.ts';
import { listTools, type Tool } from './tools.ts';
import { gistLine } from './updates.ts';
import { splitSay } from './voice.ts';
import * as workers from './workers.ts';

// The watchdog: every few minutes (UPA_WATCHDOG_MIN, default 15; per agent in the panel's settings) it looks for work
// in flight: workers and host workers that run, stalled or wait for an answer, tool jobs in flight (tools that declare
// a jobs file with the manifest's `watch` field), and what the master registered with `watch`. When there is some and the master is idle, ONE inbox item
// [watchdog · HH:MM] with a status digest wakes the master. The master checks each item and either fixes what is stuck
// and reports (a normal reply), or ends with exactly WATCHDOG_OK (or calls watchdog_ok): that turn is silent, nothing
// in the chat, no update, nothing spoken, only a line in the watchdog log (the Workers view shows it).

export const FROM = 'watchdog';
export const OK = 'WATCHDOG_OK';
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
/** How often the scheduler looks whether a check is due (a check itself runs every `minutes`). */
const POLL_MS = MIN;
const LOG_MAX = 50;

const num = (v: string | undefined, d: number) => (v !== undefined && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
/** No progress for this long flags a worker or host worker (UPA_WATCHDOG_STALL_MIN, default 30). */
const stallMin = () => Math.max(1, num(process.env.UPA_WATCHDOG_STALL_MIN, 30));
/** A worker's question to the master unanswered for this long is flagged. */
const ASK_MIN = 10;
/** "Working" on an idle prompt for this long is flagged, and not only at the next check (COMPACT-STUCK1). */
const IDLE_MIN = 2;
/** NOTIF1: a finished worker whose report is not in the inbox after this long is flagged, the same way. */
const REPORT_MIN = 2;
/** A tool job whose state file hasn't changed for this long is flagged. */
const TOOL_MIN = 30;

export interface Watch {
  id: string;
  what: string;
  checkBy: string | null;
  until: string;
  createdAt: string;
  // The user asked for it and waits for the result: the turn that unwatches it reaches them like a reply (`origin`,
  // the client they asked on, `panel:<tab>` / `voice:<session>`, null when it had no name). `spoken`: they asked by
  // voice, so the result is read aloud, also by another tab when that one is gone (inbox.ts classifyRunning).
  awaited?: boolean;
  origin?: string | null;
  spoken?: boolean;
}

export interface WatchdogLog {
  ts: string;
  result: 'ok' | 'reported' | 'failed';
  items: number; // active items in the digest
  stalls: number;
  note: string;
}

export interface WatchdogState {
  settings?: { on?: boolean; minutes?: number };
  watches: Watch[];
  log: WatchdogLog[];
  lastCheck?: string; // the last time a digest was put in the inbox
}

function wd(): WatchdogState {
  const s = store.state;
  if (!s.watchdog) s.watchdog = { watches: [], log: [] };
  s.watchdog.watches ??= [];
  s.watchdog.log ??= [];
  return s.watchdog;
}

// ---- settings ----

export function watchdogSettings() {
  const envMinutes = num(process.env.UPA_WATCHDOG_MIN, 15);
  const s = wd().settings ?? {};
  const minutes = Math.min(240, Math.max(1, Math.round(s.minutes ?? (envMinutes > 0 ? envMinutes : 15))));
  return { on: s.on ?? envMinutes > 0, minutes, envMinutes };
}

export function setWatchdogSettings(p: { on?: unknown; minutes?: unknown }) {
  const next = { ...(wd().settings ?? {}) };
  if (typeof p.on === 'boolean') next.on = p.on;
  if (p.minutes !== undefined) {
    const m = Number(p.minutes);
    if (!Number.isFinite(m) || m < 1 || m > 240) throw new WatchdogError('minutes is 1 to 240');
    next.minutes = Math.round(m);
  }
  store.update(() => (wd().settings = next));
  publish();
  return watchdogView();
}

export class WatchdogError extends Error {}

// ---- watches (the master's own background tasks) ----

/** "2026-10-25T13:30:00Z", "13:30" (the next time it's 13:30 here) or "+20m" / "+2h" / "45" (minutes from now). */
export function parseWhen(s: string, at = Date.now()): number {
  const t = s.trim();
  const rel = t.match(/^\+?(\d+(?:\.\d+)?)\s*(m|min|mins|minutes|h|hr|hours?)?$/i);
  if (rel) return at + Number(rel[1]) * (/^h/i.test(rel[2] ?? '') ? 60 * MIN : MIN);
  const hm = t.match(/^(\d{1,2}):(\d{2})$/);
  if (hm && Number(hm[1]) < 24 && Number(hm[2]) < 60) {
    const d = new Date(at);
    d.setHours(Number(hm[1]), Number(hm[2]), 0, 0);
    if (d.getTime() <= at) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  const abs = Date.parse(t);
  if (!Number.isNaN(abs)) return abs;
  throw new WatchdogError(`can't read the time "${s}": give an ISO time, HH:MM, or +20m / +2h`);
}

/** An awaited watch without check_by is flagged after this long. */
export const AWAITED_CHECK_MIN = 15;

/**
 * Register (or replace) a watch. `awaited` defaults to true in a turn that carries a user item (the origin of the most
 * recent one is kept), false otherwise; replacing a watch keeps its awaited and origin unless `awaited` is given.
 */
export function watch(a: { id?: string; what: string; check_by?: string; until?: string; awaited?: boolean }, at = Date.now()) {
  const id = (a.id ?? '').trim() || newId('wt');
  if (!/^[\w.:-]{1,64}$/.test(id)) throw new WatchdogError('id is a short slug (letters, digits, - _ . :)');
  const prev = wd().watches.find((x) => x.id === id);
  const asker = runningAsker();
  const awaited = a.awaited ?? (prev ? !!prev.awaited : asker.user);
  const keep = a.awaited === undefined && !!prev?.awaited;
  const origin = keep ? (prev!.origin ?? null) : asker.origin;
  const spoken = keep ? !!prev!.spoken : asker.spoken;
  const checkBy = a.check_by ? parseWhen(a.check_by, at) : awaited ? at + AWAITED_CHECK_MIN * MIN : null;
  const until = a.until ? parseWhen(a.until, at) : Math.max(at + DAY, (checkBy ?? 0) + 6 * 60 * MIN);
  if (until <= at) throw new WatchdogError('until is in the past');
  const w: Watch = {
    id,
    what: a.what.trim(),
    checkBy: checkBy === null ? null : new Date(checkBy).toISOString(),
    until: new Date(until).toISOString(),
    createdAt: prev?.createdAt ?? new Date(at).toISOString(),
    ...(awaited ? { awaited: true, origin, ...(spoken ? { spoken: true } : {}) } : {}),
  };
  store.update(() => {
    const list = wd().watches;
    const i = list.findIndex((x) => x.id === id);
    if (i >= 0) list[i] = w;
    else list.push(w);
  });
  publish();
  const note = awaited
    ? 'Watched, and the user is waiting for it: report the result in the turn where you unwatch it, and your reply reaches them like a normal reply (spoken where they asked).'
    : 'Watched: every watchdog check lists it (overdue after check_by) until you unwatch it or until passes.';
  return { ok: true, watch: w, note };
}

/** Remove a watch. An awaited one makes the running turn's reply part of the conversation where the user asked. */
export function unwatch(id: string) {
  const w = wd().watches.find((x) => x.id === id);
  if (!w) throw new WatchdogError(`no watch ${id}`);
  store.update(() => (wd().watches = wd().watches.filter((x) => x.id !== id)));
  publish();
  if (w.awaited) {
    reportAwaited(w.origin ?? null, !!w.spoken);
    return { ok: true, note: 'The user was waiting for this: your reply in this turn reaches them like a normal reply. Say the result.' };
  }
  return { ok: true };
}

// ---- what is in flight ----

export interface ActiveItem {
  kind: 'worker' | 'host-worker' | 'tool' | 'watch';
  label: string;
  status: string;
  since: number | null;
  last: number | null; // the last sign of progress
  detail?: string;
  flags: string[]; // why it may be stuck
  info?: string[]; // worth knowing, not stuck (e.g. recovered from an API error)
  urgent?: string; // told now, once, instead of at the next check
}

export interface WaitingItem {
  label: string;
  since: number | null;
}

export interface Snapshot {
  active: ActiveItem[];
  waiting: WaitingItem[]; // waiting for the user: fine
  notes: string[];
}

const ms = (ts: unknown) => (typeof ts === 'string' && ts ? Date.parse(ts) || null : null);
export function ago(t: number | null, at: number) {
  if (t === null) return '?';
  const m = Math.max(0, Math.round((at - t) / MIN));
  return m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.round(m / 1440)} days`;
}
const readJson = (f: string): any => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};
const latest = (...ts: (number | null)[]) => ts.reduce<number | null>((a, b) => (b !== null && (a === null || b > a) ? b : a), null);

const idleFlag = (since: number, at: number) => `it counts as working, but its session has shown an empty prompt for ${ago(since, at)}: send it a message, or stop it (its queue is kept)`;

const reportFlag = (status: string, since: number, at: number) => `it finished (${status}) ${ago(since, at)} ago, but its report has not reached you: read its result now (get_worker / get_host_worker)`;

async function localWorkers(at: number): Promise<ActiveItem[]> {
  const out: ActiveItem[] = [];
  for (const w of store.state.workers) {
    const due = ms(w.report?.at);
    if (due !== null && at - due >= REPORT_MIN * MIN) {
      out.push({ kind: 'worker', urgent: `report:${w.id}`, label: `worker "${w.name}" (${w.id})`, status: w.status, since: ms(w.createdAt), last: due, flags: [reportFlag(w.result?.status ?? w.status, due, at)] });
      continue;
    }
    if ((w.companion || w.universe) && w.status !== 'working') continue; // it stands by: nothing in flight
    const stalled = w.status === 'stalled' && at - (ms(w.finishedAt) ?? at) < DAY;
    if (!['starting', 'working', 'idle'].includes(w.status) && !stalled) continue;
    const v = workers.workerView(w);
    const lastProgress = ms(w.progress.at(-1)?.ts);
    const last = latest(lastProgress, ms(w.createdAt));
    const flags: string[] = [];
    if (stalled) flags.push(`its session stalled ${ago(ms(w.finishedAt), at)} ago`);
    else if (v.waitingLabel) {
      // Waiting for the Claude plan's reset (item 44): it is woken by itself, nothing to flag.
    } else if (v.awaitingAnswer) {
      const asked = ms(w.askedAt) ?? last;
      if (asked !== null && at - asked > ASK_MIN * MIN) flags.push(`asked you a question; no answer for ${ago(asked, at)}`);
    } else if (!w.coach && !w.companion && !w.universe && last !== null && at - last > stallMin() * MIN) flags.push(`no progress for ${ago(last, at)} (> ${stallMin()} min)`);
    const x = digestExtras(v);
    flags.push(...x.flags);
    const idle = v.awaitingAnswer || v.waitingLabel ? null : await workers.idleWhileWorking(w, at);
    const stuck = idle !== null && at - idle >= IDLE_MIN * MIN;
    if (stuck) flags.push(idleFlag(idle, at));
    out.push({
      kind: 'worker',
      ...(stuck ? { urgent: `idle:${w.id}` } : {}),
      ...(x.info.length ? { info: x.info } : {}),
      label: `worker "${w.name}" (${w.id})`,
      status: v.waitingLabel ?? (v.awaitingAnswer ? 'asking you' : w.status),
      since: ms(w.createdAt),
      last: lastProgress,
      detail: w.progress.at(-1)?.text,
      flags,
    });
  }
  return out;
}

async function hostItems(at: number, notes: string[]): Promise<ActiveItem[]> {
  if (!hostWorkers.hostWorkersEnabled()) return [];
  let list: Record<string, any>[];
  try {
    list = ((await hostWorkers.listHostWorkers()) ?? []) as Record<string, any>[];
  } catch (e) {
    notes.push(`host workers: couldn't list them (${(e as Error).message})`);
    return [];
  }
  const out: ActiveItem[] = [];
  for (const w of list) {
    const due = ms(w.reportSince);
    if (due !== null && at - due >= REPORT_MIN * MIN) {
      out.push({ kind: 'host-worker', urgent: `report:${w.id}`, label: `host worker "${w.name}" (${w.id})`, status: String(w.status), since: ms(w.createdAt), last: due, flags: [reportFlag(w.result?.status ?? String(w.status), due, at)] });
      continue;
    }
    const stalled = w.status === 'stalled' && at - (ms(w.finishedAt) ?? at) < DAY;
    if (!['starting', 'working', 'idle'].includes(w.status) && !stalled) continue;
    const lastProgress = ms(w.progress?.at?.(-1)?.ts);
    const last = latest(lastProgress, ms(w.createdAt));
    const flags: string[] = [];
    if (stalled) flags.push('its session stalled');
    else if (w.waitingLabel) {
      // Waiting for the Claude plan's reset (the launchpad wakes it).
    } else if (w.awaitingAnswer) {
      if (last !== null && at - last > ASK_MIN * MIN) flags.push(`asked you a question; no answer for ${ago(last, at)}`);
    } else if (last !== null && at - last > stallMin() * MIN) flags.push(`no progress for ${ago(last, at)} (> ${stallMin()} min)`);
    const x = digestExtras(w);
    flags.push(...x.flags);
    const idle = w.awaitingAnswer || w.waitingLabel ? null : ms(w.idleSince);
    const stuck = idle !== null && at - idle >= IDLE_MIN * MIN;
    if (stuck) flags.push(idleFlag(idle, at));
    out.push({
      kind: 'host-worker',
      ...(stuck ? { urgent: `idle:${w.id}` } : {}),
      ...(x.info.length ? { info: x.info } : {}),
      label: `host worker "${w.name}" (${w.id})${w.machine && w.machine !== 'master' ? ` on ${w.machine}` : ''}`,
      status: w.waitingLabel ?? (w.awaitingAnswer ? 'asking you' : String(w.status)),
      since: ms(w.createdAt),
      last: lastProgress,
      detail: w.progress?.at?.(-1)?.text,
      flags,
    });
  }
  return out;
}

/**
 * Where a tool's jobs file is (manifest `watch.jobsFile`, relative to the tool folder, e.g. "state/jobs.json"): in the
 * tool folder, and for a path under state/ also in $UPA_HOME/tool-data/<slug>/ (where tools keep state when their
 * folder is read-only).
 */
function jobsFiles(t: Tool): string[] {
  const rel = path.posix.normalize(String(t.watch?.jobsFile ?? ''));
  if (!rel || rel === '.' || path.posix.isAbsolute(rel) || rel.startsWith('..')) return [];
  const out = [path.join(t.dir, rel)];
  if (rel.startsWith('state/')) out.push(path.join(paths.home, 'tool-data', t.slug, rel.slice('state/'.length)));
  return [...new Set(out)].filter((f) => fs.existsSync(f));
}

/** The job records of a jobs file: a list, {jobs: list | map} or a map of id → job. */
function jobRecords(db: any): any[] {
  const jobs = db && typeof db === 'object' && 'jobs' in db ? db.jobs : db;
  if (Array.isArray(jobs)) return jobs;
  return jobs && typeof jobs === 'object' ? Object.entries<any>(jobs).map(([id, j]) => (j && typeof j === 'object' ? { id, ...j } : null)) : [];
}

/**
 * Tool jobs in flight, from every tool whose manifest declares `watch`:
 *   "watch": { "jobsFile": "state/jobs.json", "running": ["running", "uploading"], "waiting": ["needs_approval"], "maxMinutes": 45 }
 * A job ({id, title?, status, started?, updated?, detail?, error?}) whose status is in `running` (default
 * ["running"]) is in flight; one in `waiting` waits for the user. Not updated for 30 min, running longer than
 * maxMinutes or an error is flagged; a record untouched for 2 days is a leftover, not work in flight.
 */
function toolJobs(at: number, waiting: WaitingItem[]): ActiveItem[] {
  const out: ActiveItem[] = [];
  for (const t of listTools()) {
    if (t.error || !t.watch) continue;
    const running = Array.isArray(t.watch.running) && t.watch.running.length ? t.watch.running.map(String) : ['running'];
    const waits = Array.isArray(t.watch.waiting) ? t.watch.waiting.map(String) : [];
    const maxMin = Number(t.watch.maxMinutes) > 0 ? Number(t.watch.maxMinutes) : null;
    for (const file of jobsFiles(t)) {
      for (const j of jobRecords(readJson(file))) {
        if (!j || typeof j !== 'object') continue;
        const status = String(j.status ?? j.state ?? '');
        const id = j.id ?? j.job_id;
        const label = `${t.slug}: ${j.title ?? j.name ?? j.label ?? 'job'}${id !== undefined ? ` (job ${id})` : ''}`;
        const since = ms(j.started ?? j.started_at ?? j.created ?? j.created_at);
        const last = latest(ms(j.updated ?? j.updated_at ?? j.checked_at), since);
        if (last !== null && at - last > 2 * DAY) continue;
        if (waits.includes(status)) {
          waiting.push({ label: `${label}: ${status}`, since: last });
          continue;
        }
        if (!running.includes(status)) continue;
        const flags: string[] = [];
        if (last !== null && at - last > TOOL_MIN * MIN) flags.push(`not updated for ${ago(last, at)} (the tool's worker may have died)`);
        if (maxMin !== null && since !== null && at - since > maxMin * MIN) flags.push(`running for ${ago(since, at)} (usually done within ${maxMin} min)`);
        if (j.error) flags.push(`error: ${String(j.error).slice(0, 200)}`);
        const detail = typeof (j.detail ?? j.phase) === 'string' ? String(j.detail ?? j.phase).slice(0, 300) : '';
        out.push({ kind: 'tool', label, status, since, last, ...(detail ? { detail } : {}), flags });
      }
    }
  }
  return out;
}

function watchItems(at: number, expired: Watch[]): ActiveItem[] {
  const out: ActiveItem[] = [];
  for (const w of wd().watches) {
    const until = ms(w.until)!;
    const checkBy = ms(w.checkBy);
    const flags: string[] = [];
    if (until <= at) flags.push(`past its until (${hhmm(until)}); removed from the watch list`);
    else if (checkBy !== null && checkBy <= at) flags.push(`overdue: expected by ${hhmm(checkBy)}, ${ago(checkBy, at)} ago`);
    if (until <= at) expired.push(w);
    out.push({ kind: 'watch', label: `watch "${w.id}"${w.awaited ? ' (the user is waiting for this)' : ''}: ${w.what}`, status: checkBy !== null ? `check by ${hhmm(checkBy)}` : 'watching', since: ms(w.createdAt), last: null, flags });
  }
  return out;
}

/** Everything in flight now. Expired watches are listed once, then dropped (`drop`). */
export async function snapshot(at = Date.now(), drop = false): Promise<Snapshot> {
  const notes: string[] = [];
  const waiting: WaitingItem[] = [];
  const expired: Watch[] = [];
  const active = [...(await localWorkers(at)), ...(await hostItems(at, notes)), ...toolJobs(at, waiting), ...watchItems(at, expired)];
  for (const a of store.state.approvals.filter((x) => x.status === 'pending')) waiting.unshift({ label: `approval ${a.id} "${a.title}"`, since: ms(a.createdAt) });
  if (drop && expired.length) store.update(() => (wd().watches = wd().watches.filter((w) => !expired.includes(w))));
  return { active, waiting, notes };
}

export function digest(s: Snapshot, at = Date.now()): string {
  const stalls = s.active.filter((a) => a.flags.length).length;
  const line = (a: ActiveItem) => {
    const parts = [`${a.label}: ${a.status}`];
    if (a.since !== null) parts.push(`started ${ago(a.since, at)} ago`);
    if (a.kind !== 'watch') parts.push(a.last !== null ? `last progress ${ago(a.last, at)} ago` : 'no progress reported yet');
    return `- ${a.flags.length ? '⚠ ' : ''}${parts.join(' · ')}${a.detail ? `\n  latest: ${a.detail.slice(0, 200)}` : ''}${(a.info ?? []).map((f) => `\n  ℹ ${f}`).join('')}${a.flags.map((f) => `\n  ⚠ ${f}`).join('')}`;
  };
  const out = [
    `Watchdog check: ${s.active.length} item${s.active.length === 1 ? '' : 's'} in flight, ${stalls ? `${stalls} possibly stuck (⚠)` : 'none flagged'}.`,
    'Check them (see "## Watchdog" in your CLAUDE.md). All fine: reply exactly WATCHDOG_OK. Fixed or found a problem: say so briefly.',
    '',
    ...s.active.map(line),
  ];
  if (s.waiting.length) out.push('', 'Waiting for the user (fine, nothing to do):', ...s.waiting.map((w) => `- ${w.label}${w.since !== null ? ` · ${ago(w.since, at)}` : ''}`));
  if (s.notes.length) out.push('', ...s.notes.map((n) => `Note: ${n}`));
  return out.join('\n');
}

// ---- the schedule ----

export interface Tick {
  ts: string;
  result: 'off' | 'idle' | 'busy' | 'queued' | 'injected' | 'refreshed';
  items?: number;
}

let last: Tick | null = null;
let busyFn: () => boolean = () => false;
let timer: NodeJS.Timeout | null = null;

const pendingItem = () => store.state.inbox.find((i) => i.from === FROM) ?? null;

/**
 * One look (every POLL_MS; tests call it with a fake clock). Due when `minutes` have passed since the last digest.
 * Skips when off, when nothing is in flight, or while the master is busy (tried again at the next look). Never more
 * than one watchdog item waits in the inbox: a digest not yet picked up is refreshed in place.
 */
export async function check(at = Date.now(), opts: { force?: boolean } = {}): Promise<Tick> {
  const st = watchdogSettings();
  const ts = new Date(at).toISOString();
  const done = (t: Tick) => {
    last = t;
    publish();
    return t;
  };
  if (!st.on && !opts.force) return done({ ts, result: 'off' });
  const prev = ms(wd().lastCheck);
  if (!opts.force && prev !== null && at - prev < st.minutes * MIN) return last ?? { ts, result: 'idle' };
  if (busyFn() || (store.state.inbox.length && !pendingItem())) return done({ ts, result: 'busy' });
  const s = await snapshot(at, true);
  if (!s.active.length) {
    // Nothing in flight: the next look is a full interval later.
    store.update(() => (wd().lastCheck = ts));
    return done({ ts, result: 'idle', items: 0 });
  }
  const text = digest(s, at);
  store.update(() => (wd().lastCheck = ts));
  for (const a of s.active) if (a.urgent) told.add(a.urgent);
  const waiting = pendingItem();
  if (waiting) {
    // The master hasn't picked up the last one (down, or restarting): one item, with the newest digest.
    store.update(() => Object.assign(waiting, { ts, text }));
    return done({ ts, result: 'refreshed', items: s.active.length });
  }
  enqueue(FROM, text);
  return done({ ts, result: 'injected', items: s.active.length });
}

// What was told between two checks and is still so.
const told = new Set<string>();

/** Between two checks: a worker that is stuck for sure is told at once (not again while it stays so). */
export async function urgentLook(at = Date.now()): Promise<Tick | null> {
  if (!watchdogSettings().on) return null;
  const now = [...(await localWorkers(at)), ...(await hostItems(at, []))].map((a) => a.urgent).filter((k): k is string => !!k);
  for (const k of told) if (!now.includes(k)) told.delete(k);
  if (now.every((k) => told.has(k))) return null;
  return check(at, { force: true });
}

/** Start the schedule. `busy`: the master is in a turn right now. */
export function startWatchdog(busy: () => boolean) {
  busyFn = busy;
  if (timer) return;
  timer = setInterval(() => void check().then(() => urgentLook()).catch((e) => console.error('watchdog:', e)), POLL_MS);
  timer.unref();
}

/** For tests: the busy check without a timer. */
export function setBusyCheck(busy: () => boolean) {
  busyFn = busy;
}

// ---- the watchdog's turn ----

export const isWatchdogItem = (i: Pick<InboxItem, 'from'>) => i.from === FROM;

// watchdog_ok, called during the turn: the turn is silent like a WATCHDOG_OK reply.
let okCalled = false;
turnEvents.on('start', () => (okCalled = false));
export function watchdogOk() {
  okCalled = true;
  return { ok: true, note: 'Noted: this watchdog check is silent. End your turn now (no reply needed).' };
}

const OK_LINE = /^\s*`?WATCHDOG_OK`?\.?\s*$/;

/**
 * After a turn: what of its reply reaches the chat. A turn of watchdog items only that ends with WATCHDOG_OK (or called
 * watchdog_ok) is silent: nothing is posted, it's logged. Any other reply is posted as usual (a stray WATCHDOG_OK line
 * in a turn that also had the user's items is dropped from it).
 */
export function settleTurn(items: Pick<InboxItem, 'from' | 'text'>[], text: string, at = Date.now()): { silent: boolean; text: string } {
  const dog = items.filter(isWatchdogItem);
  const ok = okCalled || OK_LINE.test(text);
  okCalled = false;
  if (!dog.length) return { silent: false, text };
  const counts = dog.at(-1)!.text.match(/^Watchdog check: (\d+) items? in flight, (?:(\d+) possibly stuck|none flagged)/);
  const entry = (result: WatchdogLog['result'], note: string): WatchdogLog => ({ ts: new Date(at).toISOString(), result, items: Number(counts?.[1] ?? 0), stalls: Number(counts?.[2] ?? 0), note });
  if (dog.length === items.length && ok) {
    log(entry('ok', 'all OK'));
    return { silent: true, text: '' };
  }
  const kept = text.split('\n').filter((l) => !OK_LINE.test(l)).join('\n').trim();
  if (dog.length === items.length) log(entry('reported', gistLine(splitSay(kept).say || splitSay(kept).body) || '(reported)'));
  else if (ok) log(entry('ok', 'all OK (checked with other messages)'));
  return { silent: false, text: kept || text };
}

/** A watchdog turn that failed (didn't reach the master, or ended early). */
export function noteFailed(items: Pick<InboxItem, 'from'>[], why: string, at = Date.now()) {
  if (items.some(isWatchdogItem)) log({ ts: new Date(at).toISOString(), result: 'failed', items: 0, stalls: 0, note: why });
}

function log(e: WatchdogLog) {
  store.update(() => {
    const l = wd().log;
    l.push(e);
    if (l.length > LOG_MAX) l.splice(0, l.length - LOG_MAX);
  });
  publish();
}

// ---- the panel ----

export function watchdogView() {
  const s = watchdogSettings();
  const w = wd();
  return { ...s, watches: w.watches, log: w.log.slice(-20).reverse(), lastCheck: w.lastCheck ?? null, lastTick: last, pending: !!pendingItem() };
}

let lastSent = '';
function publish() {
  const v = watchdogView();
  const key = JSON.stringify({ ...v, lastTick: v.lastTick?.result });
  if (key === lastSent) return;
  lastSent = key;
  bus.publish({ type: 'watchdog', watchdog: v });
}

// A turn started or ended: the panel's "checking…" (a digest waiting in the inbox) follows.
turnEvents.on('start', () => publish());
turnEvents.on('end', () => publish());

// ---- the master's CLAUDE.md ----

/** `## Watchdog` for the master's CLAUDE.md: the rules that matter every turn; the procedure is reference/watchdog.md. */
export function watchdogSection(): string {
  const s = watchdogSettings();
  return `## Watchdog

${s.on ? `Every ${s.minutes} minutes while work is in flight` : 'When the user turns it on (panel settings), while work is in flight'}, ONE \`[watchdog · HH:MM]\` digest arrives in your inbox (workers, host
workers, tool jobs, your watches; \`⚠\` where something may be stuck). Read reference/watchdog.md before
the first one that shows work. Check what matters, ⚠ first (\`get_worker\` / \`get_host_worker\` with \`screen: true\`, a
tool's status verb), fix what is stuck and say briefly what you did. All fine, or only waiting for the user:
reply exactly \`${OK}\` (or call \`watchdog_ok\`), nothing else. Never ask the user anything in a watchdog turn unless an
action needs their approval. Your own background work: \`watch({id, what, check_by, until, awaited?})\`, \`unwatch(id)\`
when done. A watch made while you handle the user's message is awaited: in the turn where you \`unwatch\` it, lead your reply
with the result (\`SAY:\` if they asked by voice); it reaches them like a normal reply.

`;
}

/** The whole procedure (reference/watchdog.md). */
export function watchdogReference(): string {
  const s = watchdogSettings();
  return `## Watchdog

${s.on ? `Every ${s.minutes} minutes, while work is in flight` : 'When the user turns it on (panel settings), while work is in flight'}, the server puts ONE item \`[watchdog · HH:MM]\`
in your inbox: a digest of what is running (workers, host workers, questions they asked you, tool jobs, your watches),
each with its age and last progress, \`⚠\` where it may be stuck, and what waits for the user. Nobody asked for it, so:

1. Check each item that matters, ⚠ first: \`get_worker\` / \`get_host_worker\` with \`screen: true\`, the tool's own
   status verb, its logs. Waiting for the user's approval is fine; leave it.
2. Stuck for any other reason (an error it keeps polling past, a worker waiting on something that will never come, a
   dead job): fix it. Answer or correct the worker (\`message_worker\`), restart the failed step, re-run the job, stop a
   dead worker, fix the obvious cause. Then reply briefly: what was stuck, what you did, what's next.
3. All fine (or only waiting for the user): reply exactly \`${OK}\` (or call \`watchdog_ok\`), nothing else. That
   turn stays out of the chat, isn't spoken and doesn't notify the phone.

Never ask the user anything in a watchdog turn unless an action needs their approval. No \`say\` progress notes in it.
If the digest came together with other messages, answer those as usual and mention the watchdog only if you fixed or
found something. A stalled worker you no longer need: \`stop_worker\`, so the digest stops listing it.

Your own background work (an upload, a deploy, anything you started and expect to end): \`watch({id, what, check_by,
until, awaited?})\` registers it (times: ISO, \`HH:MM\` or \`+20m\`), so every digest lists it and flags it once
\`check_by\` has passed. \`unwatch(id)\` when it's done. A watch ends by itself at \`until\` (default a day).

When you started something the user is waiting for, register it with \`watch\` (awaited); report the result in the turn where you unwatch it, and it reaches the user like a normal reply.
A watch made while you handle the user's message is awaited by default (\`awaited: false\` for work they don't wait
on); the server remembers where they asked (the phone or the panel tab), speaks your reply there even an hour later,
and doesn't turn it into a background update. Without \`check_by\` an awaited watch is flagged after 15 minutes; the
digest marks it "(the user is waiting for this)". So in that turn: \`unwatch(id)\`, then lead your reply with the
result (a \`SAY:\` line if they asked by voice). A watch made in a watchdog or worker turn is not awaited.

`;
}
