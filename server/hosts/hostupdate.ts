import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cmpVersion, MIN_HOST } from './guard.ts';
import * as hostlink from './hostlink.ts';
import type { Joined } from './hostlink.ts';
import { HostError } from './registry.ts';
import * as registry from './registry.ts';
import { emit } from './bus.ts';
import { paths } from './config.ts';
import * as users from './users.ts';
import type { User } from './users.ts';
import { redactSecrets } from '../codexproto.ts';

export { cmpVersion };

// KH1 (founder 7 Dec): Kriya Host updates itself along with Kriya One. When this server's version is newer than a
// joined machine's Kriya Host (checked at start, when a machine joins, rejoins or reconnects, and every few minutes),
// the machine is updated, safely:
//   - only while it is idle (no host worker or task job of this Kriya One running there);
//   - one machine at a time; the first one of a version is the canary. A failure pauses the rest and says why (the
//     row, the card's banner, the audit log, and the master's inbox: failures only);
//   - the binary is the Kriya portal's for the server's version (<portal>/host/<v>/kriya-host-<os>-<arch>), checked
//     against the SHA-256 this server read from the portal's SHA256SUMS (install.sh refuses anything else);
//   - after the swap install.sh waits until this server sees the machine rejoin with the new version
//     (/host/update-check/<token>), and puts the previous binary back without it; the server also gives up after
//     UPDATE_TIMEOUT_MS. Either way the machine shows "update failed: <reason>" and isn't retried by itself for that
//     version (Update now retries; a newer Kriya One starts a new rollout);
//   - an offline machine is updated when it reconnects; a machine that can't update itself from here (Windows for
//     now, a Kriya Host without task jobs) shows "update by hand" with the command, which is checked the same way.
// The owner's switch (Settings → Devices → Machines, "Keep Kriya Host up to date automatically", on by default) only
// stops the automatic part: Update now works either way. State: host-updates.json beside host-machines.json.
// KH2: a development build (built from the source, never published) is not part of that. It says so, and the owner is
// offered the latest published Kriya Host; an older one, or one that can't be compared, only after a confirmation.

const UPDATE_TIMEOUT_MS = 10 * 60_000;
/** The update's job there may run this long: install.sh waits up to 30 min for a lost network, and 25 to report. */
const JOB_TIMEOUT_S = 3600;
/** After the machine is back with its old version: this long until its job is asked how the update ended. */
const SETTLE_MS = 20_000;
/** How long install.sh waits for the rejoin before it rolls back. */
const REJOIN_WAIT_S = 180;
const PORTAL_TTL_MS = 10 * 60_000;
const TICK_MS = 5 * 60_000;

export type UpdateState = 'up-to-date' | 'dev' | 'updating' | 'waiting-back' | 'queued' | 'waiting-idle' | 'waiting-online' | 'paused' | 'failed' | 'manual' | 'off' | 'unknown';
type Rec = { target: string; from: string | null; state: 'updating' | 'ok' | 'failed'; by: 'auto' | 'owner'; canary: boolean; job: string; tokenHash: string; startedAt: string; deadline: number; endedAt: string | null; reason: string | null;
  /** HOST-UPD1: offline during its update since (it was said once, `awayTold`); others may go on meanwhile (`aside`). */
  awaySince?: number | null; awayTold?: boolean; aside?: boolean;
  /** This server gave up waiting (no word from the machine): what the machine says later still counts. */
  guessed?: boolean;
  /** KH2: in place of a development build. Its own thing: the rollout to the other machines neither waits nor pauses. */
  dev?: boolean };
type Rollout = { target: string; canary: string | null; canaryOk: boolean; paused: { machine: string; label: string; reason: string; at: string } | null };
type State = { machines: Record<string, Rec>; rollout: Rollout | null };

type Deps = {
  version: () => string;
  enabled: () => boolean;
  online: (id: string) => boolean;
  jobsOn: (id: string) => number;
  call: (id: string, op: string, args: Record<string, unknown>, timeoutMs: number) => Promise<unknown>;
  notify: (text: string) => void;
  now: () => number;
  /** A tick soon (after a hello or a success); tests drive the ticks themselves. */
  schedule: (fn: () => void) => void;
};
const deps: Deps = {
  version: () => {
    try {
      return String(JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', '..', 'package.json'), 'utf8')).version || 'dev');
    } catch {
      return 'dev';
    }
  },
  enabled: () => true,
  online: (id) => hostlink.online(id),
  jobsOn: () => 0,
  call: (id, op, args, ms) => hostlink.call(id, op, args, ms),
  notify: () => {},
  now: () => Date.now(),
  schedule: (fn) => void setTimeout(fn, 5000).unref(),
};
export function configure(d: Partial<Deps>) {
  Object.assign(deps, d);
}

// ---------------------------------------------------------------- state

const file = () => path.join(path.dirname(paths.hostMachines), 'host-updates.json');
let state: State | null = null;
function load(): State {
  if (state) return state;
  try {
    const j = JSON.parse(fs.readFileSync(file(), 'utf8'));
    state = { machines: j.machines && typeof j.machines === 'object' ? j.machines : {}, rollout: j.rollout ?? null };
  } catch {
    state = { machines: {}, rollout: null };
  }
  return state;
}
function save() {
  registry.writeJson(file(), load(), 0o600);
  emit({ type: 'host-machines' });
}
const iso = (t: number) => new Date(t).toISOString();
const hash = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

// ---------------------------------------------------------------- KH2: development builds

/**
 * A Kriya Host built from the source (host/build.sh: `git describe --always --dirty`, or "dev"; the CI's "ci-<sha>"), or
 * null for a published version (also a pre-release, 0.4.15-dev.2) and for anything else. base: the version it was built
 * on, if its name says so; ahead: it has changes made after that version.
 */
export function devBuild(v: string | null | undefined): { base: string | null; ahead: boolean } | null {
  if (typeof v !== 'string') return null;
  if (/^(dev|[0-9a-f]{7,40}(-dirty)?|ci-[0-9a-f]{7,40})$/.test(v)) return { base: null, ahead: false };
  const m = v.match(/^(v?)(\d+\.\d+\.\d+)(-[0-9A-Za-z.]+)??(-\d+-g[0-9a-f]{4,40})?(-dirty)?$/);
  if (!m || !(m[1] || m[4] || m[5])) return null;
  return { base: m[2]!, ahead: !m[3] && !!(m[4] || m[5]) };
}

export type DevOffer = { version: string; change: 'newer' | 'older' | 'same' | 'unknown'; warning: string | null };

/** The published Kriya Host offered in place of a development build: the portal's latest, else this Kriya One's own. */
function offerFor(v: string | null | undefined): DevOffer | null {
  const d = devBuild(v);
  if (!d || !portal) return null;
  const version = portal.latest && portal.latestSums ? portal.latest : portal.sums ? portal.version : null;
  if (!version) return null;
  const c = cmpVersion(version, d.base);
  const change = c === null ? 'unknown' : c === 1 ? 'newer' : c === -1 || d.ahead ? 'older' : 'same';
  const warning =
    change === 'older'
      ? `This is a downgrade: the build there was made after ${version === d.base ? version : `Kriya Host ${d.base}, which is newer than ${version}`}. What was added since then is lost.`
      : change === 'unknown'
        ? `Kriya can’t tell whether ${version} is older than the build there: it may be a downgrade.`
        : null;
  return { version, change, warning };
}

// ---------------------------------------------------------------- the Kriya portal (latest.json, SHA256SUMS)

type Portal = { version: string; at: number; sums: Map<string, string> | null; latest: string | null; latestSums: Map<string, string> | null; error: string | null };
let portal: Portal | null = null;
let portalLoading: Promise<Portal> | null = null;

/** The portal's SHA256SUMS for the server's version (and its latest.json, shown beside it), cached for 10 minutes. */
export function refreshPortal(force = false): Promise<Portal> {
  const v = deps.version();
  if (!force && portal && portal.version === v && deps.now() - portal.at < (portal.error ? 60_000 : PORTAL_TTL_MS)) return Promise.resolve(portal);
  portalLoading ??= (async () => {
    const base = hostlink.portalUrl();
    const get = async (p: string) => {
      const r = await fetch(`${base}${p}`, { signal: AbortSignal.timeout(20_000), redirect: 'error' });
      if (!r.ok) throw new Error(`${base}${p}: HTTP ${r.status}`);
      return r.text();
    };
    const sumsOf = async (ver: string) => {
      const sums = new Map<string, string>();
      for (const line of (await get(`/host/${ver}/SHA256SUMS`)).split('\n')) {
        const m = line.trim().match(/^([0-9a-f]{64})\s+\*?(kriya-host-[\w.-]+)$/);
        if (m) sums.set(m[2]!, m[1]!);
      }
      if (!sums.size) throw new Error(`${base}/host/${ver}/SHA256SUMS lists no kriya-host binary`);
      return sums;
    };
    const out: Portal = { version: v, at: deps.now(), sums: null, latest: null, latestSums: null, error: null };
    try {
      const j = JSON.parse(await get('/host/latest.json'));
      out.latest = typeof j.version === 'string' && cmpVersion(j.version, j.version) === 0 ? j.version : null;
    } catch {}
    try {
      if (cmpVersion(v, v) !== 0) throw new Error(`this Kriya One's version (${v}) isn't a release`);
      out.sums = await sumsOf(v);
    } catch (e) {
      out.error = `the Kriya portal has no Kriya Host ${v} yet (${(e as Error).message})`;
    }
    // KH2: offered in place of a development build, also when this Kriya One's own version isn't published.
    if (out.latest) out.latestSums = out.latest === v ? out.sums : await sumsOf(out.latest).catch(() => null);
    portal = out;
    return out;
  })().finally(() => (portalLoading = null));
  return portalLoading;
}
export function _resetPortalCache() {
  portal = null;
}

const binName = (m: Joined) => `kriya-host-${m.info?.os}-${m.info?.arch}${m.info?.os === 'windows' ? '.exe' : ''}`;
const shaFor = (m: Joined, version = deps.version()) => (version === portal?.version ? portal?.sums : version === portal?.latest ? portal?.latestSums : null)?.get(binName(m)) ?? null;

// ---------------------------------------------------------------- what a machine can do

/** Whether Kriya One can update Kriya Host there by itself (a task job running install.sh); why not, if not. */
function selfUpdate(m: Joined): string | null {
  const v = m.info?.version ?? '?';
  if (!m.info?.url) return `${m.label} hasn't said which Kriya address it uses`;
  if (m.info.os === 'windows') return `Windows: Kriya Host isn't updated automatically there yet. Use Update now, or run this in PowerShell on ${m.label}`;
  if (m.info.os !== 'linux' && m.info.os !== 'darwin') return `${m.info.os} can't update itself from here`;
  if (m.caps?.apps?.only) return `${m.label} is set up for apps only. It is updated from Kriya’s own program there`;
  if (!m.caps?.jobs?.includes('task') || !m.info.root) return `Kriya Host ${v} there is too old to update itself from here. Run this on ${m.label}`;
  return null;
}

/** Windows: not automatic yet (install.ps1's checked update has not run on a real Windows host), but the owner's
 *  Update now runs it there as a task job, as the one click did before KH1. */
const windowsByOwner = (m: Joined) => m.info?.os === 'windows' && !!m.info.url && !!m.info.root && !!m.caps?.jobs?.includes('task');

/** The checked command (the portal's binary, its SHA-256), for by hand; null when the portal's sum isn't known yet. */
function handCommand(m: Joined, version = deps.version()): string | null {
  const sha = shaFor(m, version);
  if (!sha) return null;
  try {
    return hostlink.updateCommand(m, undefined, { portal: hostlink.portalUrl(), version, sha256: sha }).script;
  } catch {
    return null;
  }
}

export type HostUpdateView = {
  version: string | null;
  latest: string;
  portalLatest: string | null;
  state: UpdateState;
  reason: string | null;
  canary: boolean;
  startedAt: string | null;
  endedAt: string | null;
  command: string | null;
  minimum: string;
  warning: string | null;
  auto: boolean;
  /** Whether Update now can run there now. */
  canUpdateNow: boolean;
  /** KH2: a development build runs there: the published version offered in its place, and what that means. */
  offer: DevOffer | null;
};

/** Settings → Machines, per machine: its Kriya Host version, the latest, and where its update stands. */
export function view(m: Joined): HostUpdateView {
  const target = deps.version();
  // A machine behind, and the portal not read yet (or long ago): read it in the background (the panel asks again
  // within seconds). Nothing is fetched while every machine is up to date.
  if ((cmpVersion(m.info?.version, target) === -1 || devBuild(m.info?.version)) && !portalLoading && (!portal || portal.version !== target || deps.now() - portal.at > PORTAL_TTL_MS)) void refreshPortal().catch(() => {});
  const v = m.info?.version || null;
  const s = load();
  const rec = s.machines[m.id] ?? null;
  const base = { version: v, latest: target, portalLatest: portal?.latest ?? null, canary: !!rec?.canary && rec.target === target, startedAt: rec?.startedAt ?? null, endedAt: rec?.endedAt ?? null, command: null as string | null, minimum: MIN_HOST, warning: null as string | null, auto: deps.enabled(), offer: null as DevOffer | null };
  if (v && cmpVersion(v, MIN_HOST) === -1) {
    base.warning =
      m.caps?.guard?.backend === 'bwrap'
        ? `Kriya Host ${v} is older than ${MIN_HOST}, the minimum for the guard on bubblewrap: guarded host workers are refused there until it is updated.`
        : `Kriya Host ${v} is older than ${MIN_HOST}, the minimum this Kriya One asks for: update it soon.`;
  }
  const out = (state: UpdateState, reason: string | null, extra: Partial<HostUpdateView> = {}): HostUpdateView => ({
    ...base,
    state,
    reason,
    canUpdateNow: deps.online(m.id) && !['updating', 'waiting-back', 'up-to-date', 'unknown'].includes(state) && (state !== 'manual' || windowsByOwner(m)),
    ...extra,
  });
  // HOST-UPD1: it went offline in the middle (asleep, no network, switched off): said, not silence. The machine finishes
  // or undoes the update by itself (install.sh, host/updateguard.go) and this row says which once it is back.
  if (rec?.state === 'updating' && !deps.online(m.id) && deps.now() - (rec.awaySince ?? deps.now()) > 60_000) {
    return out('waiting-back', `Waiting for ${m.label}: it went offline during the update from ${rec.from ?? '?'} to ${rec.target} (started ${rec.startedAt.slice(0, 16).replace('T', ' ')} UTC). Is it asleep, switched off or without a network? Once it is back, this says whether the update finished or the old version was kept.`);
  }
  if (rec?.state === 'updating') return out('updating', `From ${rec.from ?? '?'} to ${rec.target}${rec.canary ? ' (the first machine: the canary)' : ''}; started ${rec.startedAt.slice(11, 16)} UTC.`);
  if (devBuild(v)) {
    const offer = offerFor(v);
    const why = selfUpdate(m);
    const says = `This is a development build of Kriya Host (${v}). Kriya doesn’t update it by itself.`;
    const next = !offer
      ? 'The latest published version can’t be read now: Kriya looks again in a few minutes.'
      : offer.change === 'newer'
        ? `The latest published version, ${offer.version}, is newer.`
        : `The latest published version is ${offer.version}.`;
    const last = rec?.state === 'failed' && rec.dev && rec.from === v ? ` The last try failed: ${rec.reason}.` : '';
    return out('dev', `${says} ${next}${last}`, { latest: offer?.version ?? target, offer, command: offer && why ? handCommand(m, offer.version) : null, canUpdateNow: !!offer && deps.online(m.id) && (!why || windowsByOwner(m)) });
  }
  const cmp = cmpVersion(v, target);
  if (cmp === null) return out('unknown', v ? `Kriya Host reports “${v}”, not a release: it is left alone.` : 'Kriya Host hasn’t reported its version yet.');
  if (cmp >= 0) return out('up-to-date', null);
  if (rec?.state === 'failed' && rec.target === target) return out('failed', rec.reason, { command: handCommand(m) });
  const why = selfUpdate(m);
  if (why) return out('manual', `${why}:`, { command: handCommand(m) });
  if (!deps.enabled()) return out('off', 'Automatic updates are off: use Update now, or turn them on above.');
  if (!deps.online(m.id)) return out('waiting-online', `${m.label} is offline: it is updated when it reconnects.`);
  const jobs = deps.jobsOn(m.id);
  if (jobs > 0) return out('waiting-idle', `${jobs} ${jobs === 1 ? 'job' : 'jobs'} running there: it is updated once ${jobs === 1 ? 'it ends' : 'they end'}.`);
  const ro = s.rollout?.target === target ? s.rollout : null;
  if (ro?.paused) return out('paused', `Paused: the update on ${ro.paused.label} failed (${ro.paused.reason}). Resume, or use Update now.`);
  if (portal?.error) return out('queued', `Waiting for the Kriya portal: ${portal.error}.`);
  const busy = Object.entries(s.machines).find(([, r]) => r.state === 'updating' && !r.aside);
  if (busy && busy[1].awayTold) return out('queued', `Waiting for ${hostlink.find(busy[0])?.label ?? busy[0]}, which went offline during its update. Resume, or use Update now.`);
  if (busy) return out('queued', `One machine at a time: after ${hostlink.find(busy[0])?.label ?? busy[0]}.`);
  return out('queued', ro?.canary ? 'Next in the rollout.' : 'Next: it will be the first one (the canary).');
}

/** The machine the others wait for because it went offline during its update (Resume lets them go on). */
function waitingFor(s: State): { machine: string; label: string } | null {
  const w = Object.entries(s.machines).find(([, r]) => r.state === 'updating' && r.awayTold && !r.aside);
  return w ? { machine: w[0], label: hostlink.find(w[0])?.label ?? w[0] } : null;
}

export function rolloutView() {
  const s = load();
  const target = deps.version();
  const ro = s.rollout?.target === target ? s.rollout : null;
  return { auto: deps.enabled(), target, portalLatest: portal?.latest ?? null, portalError: portal?.error ?? null, canary: ro?.canary ?? null, canaryOk: ro?.canaryOk ?? false, waiting: waitingFor(s), paused: ro?.paused ?? null };
}

// ---------------------------------------------------------------- the rollout

const rolloutFor = (s: State, target: string): Rollout => {
  if (s.rollout?.target !== target) s.rollout = { target, canary: null, canaryOk: false, paused: null };
  return s.rollout;
};

/** Run install.sh there as a task job (checked; with the rejoin wait). Throws HostError when it can't. `dev`: KH2, the
 *  published version in place of the development build there. */
async function start(m: Joined, by: 'auto' | 'owner', actor: User | 'cli' | 'host', dev?: string) {
  const target = dev ?? deps.version();
  const p = await refreshPortal();
  if (p.error && !dev) throw new HostError(`${p.error}: try again later`, 502);
  const sha = shaFor(m, target);
  if (!sha) throw new HostError(`the Kriya portal's SHA256SUMS doesn't list ${binName(m)} for Kriya Host ${target}: ${m.label} can't be updated from the portal`, 409);
  const token = crypto.randomBytes(16).toString('hex');
  const u = hostlink.updateCommand(m, undefined, { portal: hostlink.portalUrl(), version: target, sha256: sha, token, wait: REJOIN_WAIT_S });
  if (!u.folder) throw new HostError(`${m.label} has no job folder to run the update in`, 409);
  const job = `hwupd${crypto.randomBytes(5).toString('hex')}`;
  // Written down before the machine is asked: a quick one reports how it ended before its answer to this call is here.
  const s = load();
  const ro = rolloutFor(s, deps.version());
  const canary = by === 'auto' && !ro.canary;
  const was = s.machines[m.id];
  const t = deps.now();
  const rec: Rec = { target, from: m.info?.version ?? null, state: 'updating', by, canary, job, tokenHash: hash(token), startedAt: iso(t), deadline: t + UPDATE_TIMEOUT_MS, endedAt: null, reason: null, ...(dev ? { dev: true } : {}) };
  if (canary) ro.canary = m.id;
  s.machines[m.id] = rec;
  save();
  try {
    await deps.call(m.id, 'task', { job, folder: u.folder, script: u.script, timeoutS: JOB_TIMEOUT_S }, 30_000);
  } catch (e) {
    // Not started: as it was before.
    if (s.machines[m.id] === rec && rec.state === 'updating') {
      if (was) s.machines[m.id] = was;
      else delete s.machines[m.id];
      if (canary) ro.canary = null;
      save();
    }
    throw e;
  }
  users.audit(actor, 'host.autoupdate.start', { machine: m.id, from: m.info?.version ?? null, to: target, by, canary, job, sha256: sha });
  return { ok: true, job, command: u.script };
}

/** What a machine says about its update, fit to show: one line, no key, token, join code or sign-in in it. */
function plain(reason: string) {
  const s = reason
    .replace(/\bkh_[\w-]+/g, '…')
    .replace(/\/\/[^\s/@]+@/g, '//')
    .replace(/(update-check\/|(?:--?check-?token|--?join|--?code)[ =]+)[^\s;]+/gi, '$1…')
    .replace(/\b[0-9A-Z]{4}(?:-[0-9A-Z]{4}){1,2}\b/g, '…')
    .replace(/\b[0-9a-f]{32}\b/gi, '…');
  return redactSecrets(s).replace(/\s+/g, ' ').trim().slice(0, 300);
}

/** The last line an installer printed (not the lines PowerShell adds below an error). */
function lastLine(output: string) {
  const lines = output
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .split(/[\r\n]+/)
    .map((l) => l.trim())
    .filter((l) => l && !/^(\+ |At line:|At .*:\d+ char:|[|~+\s]+$)/.test(l));
  return (lines.at(-1) ?? '').replace(/^\| +/, '').slice(0, 400);
}

function failed(id: string, reason: string, guessed = false) {
  const s = load();
  const rec = s.machines[id];
  if (rec?.state === 'failed' && rec.guessed && !guessed) {
    // This server had given up; now the machine says how it really ended.
    rec.guessed = false;
    rec.reason = plain(reason) || rec.reason;
    if (s.rollout?.paused?.machine === id) s.rollout.paused.reason = rec.reason ?? '';
    save();
    users.audit('host', 'host.autoupdate.failed', { machine: id, from: rec.from, to: rec.target, by: rec.by, canary: rec.canary, reason: rec.reason });
    return;
  }
  if (!rec || rec.state !== 'updating') return;
  rec.guessed = guessed;
  const m = hostlink.find(id);
  const label = m?.label ?? id;
  rec.state = 'failed';
  rec.reason = plain(reason) || 'failed';
  rec.endedAt = iso(deps.now());
  if (!rec.dev) rolloutFor(s, rec.target).paused = { machine: id, label, reason: rec.reason, at: rec.endedAt };
  save();
  users.audit('host', 'host.autoupdate.failed', { machine: id, from: rec.from, to: rec.target, by: rec.by, canary: rec.canary, reason: rec.reason });
  if (rec.dev) return deps.notify(`Kriya Host update failed on ${label} (${rec.from ?? '?'} → ${rec.target}): ${rec.reason}. The owner can try again in Settings → Devices → Machines.`);
  deps.notify(
    `Kriya Host update failed on ${label} (${rec.from ?? '?'} → ${rec.target}): ${rec.reason}. ${rec.canary ? 'It was the first machine of this update (the canary). ' : ''}` +
      `Automatic updates of the other machines are paused; the owner can resume them, or update by hand, in Settings → Devices → Machines.`,
  );
}

function succeeded(m: Joined) {
  const s = load();
  const rec = s.machines[m.id]!;
  rec.state = 'ok';
  rec.endedAt = iso(deps.now());
  if (!rec.dev) {
    const ro = rolloutFor(s, rec.target);
    if (ro.canary === m.id) ro.canaryOk = true;
    if (ro.paused?.machine === m.id) ro.paused = null;
  }
  save();
  users.audit('host', 'host.autoupdate.ok', { machine: m.id, from: rec.from, to: rec.target, by: rec.by, canary: rec.canary });
  deps.schedule(() => void tick());
}

/** Whether the machine runs what its update installs: that version or a later one; after a development build exactly it. */
const arrived = (rec: Rec, v: string | null | undefined) => (rec.dev ? v === rec.target : (cmpVersion(v, rec.target) ?? -1) >= 0);
/** Whether it still runs what it had before. */
const still = (rec: Rec, v: string | null | undefined) => (rec.dev ? !!v && v !== rec.target : cmpVersion(v, rec.target) === -1);

/**
 * The machine is back with its old version while its update is open: its job there says how it ended (it also covers a
 * Kriya Host too old to report by itself). Still running: it goes on (install.sh reports). Asked again on every tick.
 */
async function settle(id: string) {
  const rec = load().machines[id];
  const m = hostlink.find(id);
  if (!rec || !m || rec.state !== 'updating' || !rec.job || !deps.online(id)) return;
  if (!still(rec, m.info?.version)) return;
  let st: { exists?: boolean; running?: boolean; exit?: { code?: number; timedOut?: boolean }; output?: string };
  try {
    st = (await deps.call(id, 'jobstate', { job: rec.job, lines: 40 }, 20_000)) as typeof st;
  } catch {
    return; // gone again, or it can't say: the deadline decides
  }
  if (load().machines[id] !== rec || rec.state !== 'updating' || !still(rec, hostlink.find(id)?.info?.version)) return;
  // Only a clear answer decides: the job ended, or there is no such job (it never started there).
  if (!st || st.running === true || (st.running !== false && st.exists !== false)) return;
  const said = [...String(st?.output ?? '').matchAll(/^kriya-host update: (.+)$/gm)].at(-1)?.[1];
  if (said) return failed(id, said);
  // HOST-UPD2: it ended by itself without saying so the usual way: its own last line is the reason. Killed, timed out or
  // never started: cut off, with the last line it got to.
  const last = lastLine(String(st?.output ?? ''));
  const code = st?.exit?.code;
  const stays = `Kriya Host ${m.info?.version ?? '?'} still runs there`;
  if (last && !st?.exit?.timedOut && typeof code === 'number' && code >= 0 && code < 128) return failed(id, `the update stopped on ${m.label}: ${last.slice(0, 200)}; ${stays}`);
  failed(id, `the update was cut off on ${m.label} before it was finished${st?.exit?.timedOut ? ' (it took too long)' : ''}; ${stays}${last ? ` (its last line: ${last.slice(0, 120)})` : ''}`);
}

/** hostlink: a machine said hello (joined, rejoined, reconnected) with its version. */
export function onHello(m: Joined) {
  const rec = load().machines[m.id];
  if (rec?.awaySince && rec.state === 'updating') {
    // Back: the wait for its new version starts again.
    rec.awaySince = null;
    rec.deadline = deps.now() + UPDATE_TIMEOUT_MS;
    save();
  }
  // Also after this server had given up on it: it came back late, but with the new version.
  const open = rec?.state === 'updating' || (rec?.state === 'failed' && !!rec.guessed);
  if (open && rec && arrived(rec, m.info?.version)) return succeeded(m);
  if (rec?.state === 'updating') setTimeout(() => void settle(m.id), SETTLE_MS).unref();
  deps.schedule(() => void tick());
}

let running = false;
/** One pass: time out an update that never came back; else start the next machine, if any may go now. */
export async function tick() {
  if (running) return;
  running = true;
  try {
    const s = load();
    const target = deps.version();
    // A machine removed meanwhile: its update is forgotten (it neither blocks nor pauses the rest).
    for (const id of Object.keys(s.machines)) {
      const jm = hostlink.find(id);
      if (!jm || jm.revokedAt) {
        delete s.machines[id];
        if (s.rollout?.paused?.machine === id) s.rollout.paused = null;
        save();
      }
    }
    for (const [id, rec] of Object.entries(s.machines)) {
      if (rec.state !== 'updating') continue;
      const label = hostlink.find(id)?.label ?? id;
      if (!deps.online(id)) {
        // HOST-UPD1: offline is not failed: it is waited for, however long, and said once.
        if (!rec.awaySince) (rec.awaySince = deps.now()), save();
        if (!rec.awayTold && deps.now() > rec.deadline) {
          rec.awayTold = true;
          save();
          users.audit('host', 'host.autoupdate.waiting', { machine: id, from: rec.from, to: rec.target, by: rec.by, canary: rec.canary });
          deps.notify(`${label} went offline during its Kriya Host update (${rec.from ?? '?'} → ${rec.target}) and is not back yet: asleep, switched off or without a network? Settings → Devices → Machines says how the update ended once it is back. The other machines wait; the owner can resume them there.`);
        }
        continue;
      }
      if (rec.awaySince) (rec.awaySince = null), (rec.deadline = deps.now() + UPDATE_TIMEOUT_MS), save();
      if (deps.now() - Date.parse(rec.startedAt) > SETTLE_MS) await settle(id);
      if (rec.state === 'updating' && deps.now() > rec.deadline) failed(id, `${hostlink.find(id)?.label ?? id} did not come back with Kriya Host ${rec.target} within ${Math.round(UPDATE_TIMEOUT_MS / 60_000)} min`, true);
    }
    if (!deps.enabled() || cmpVersion(target, target) !== 0) return;
    const ro = rolloutFor(s, target);
    if (ro.paused || Object.values(s.machines).some((r) => r.state === 'updating' && !r.aside)) return;
    const next = hostlink.all().find((m) => {
      if (m.revokedAt || devBuild(m.info?.version) || cmpVersion(m.info?.version, target) !== -1) return false;
      const rec = s.machines[m.id];
      if (rec?.state === 'failed' && rec.target === target) return false;
      if (rec?.state === 'updating') return false; // still open (aside: the others go on, it isn't started twice)
      return !selfUpdate(m) && deps.online(m.id) && deps.jobsOn(m.id) === 0;
    });
    if (!next) return;
    const p = await refreshPortal();
    if (p.error) return;
    try {
      await start(next, 'auto', 'host');
    } catch (e) {
      // Gone offline meanwhile: it waits for the reconnect (not a failure).
      if ((e as { status?: number }).status === 503) return;
      if (!ro.canary) ro.canary = next.id;
      // It never started (the call failed, the portal doesn't list its binary): recorded as a failure, so it shows why.
      const t = deps.now();
      s.machines[next.id] = { target, from: next.info?.version ?? null, state: 'updating', by: 'auto', canary: ro.canary === next.id, job: '', tokenHash: '', startedAt: iso(t), deadline: t, endedAt: null, reason: null };
      failed(next.id, `it couldn't start: ${(e as Error).message}`);
    }
  } finally {
    running = false;
  }
}

/**
 * The owner's Update now (also while paused, on a failed machine, or with the switch off). Takes no URL or sum. KH2, a
 * development build: `version` is the one the owner was shown, `downgrade: true` that they confirmed the warning.
 */
export async function updateNow(actor: User | 'cli', id: string, body?: { version?: unknown; downgrade?: unknown } | null) {
  const m = hostlink.find(id);
  if (!m || m.revokedAt) throw new HostError(`no machine ${id}`, 404);
  if (!deps.online(id)) throw new HostError(`${m.label} is offline: it is updated when it reconnects`, 503);
  if (load().machines[id]?.state === 'updating') throw new HostError(`${m.label} is being updated already`, 409);
  let dev: string | undefined;
  if (devBuild(m.info?.version)) {
    await refreshPortal();
    const offer = offerFor(m.info?.version);
    if (!offer) throw new HostError('the latest published Kriya Host can’t be read from the Kriya portal now: try again later', 502);
    if (offer.warning && body?.downgrade !== true) throw new HostError(`${m.label} runs a development build of Kriya Host. ${offer.warning} Confirm the downgrade to go on.`, 409);
    if (body?.version !== offer.version) throw new HostError(`the latest published Kriya Host is ${offer.version} now: look at it again, then confirm`, 409);
    dev = offer.version;
  }
  const why = selfUpdate(m);
  if (why && !windowsByOwner(m)) {
    await refreshPortal();
    const cmd = handCommand(m, dev);
    throw new HostError(`${why}: ${cmd ?? '(the Kriya portal can’t be reached for the checksum yet: try again later)'}`, 409);
  }
  return start(m, 'owner', actor, dev);
}

/** Resume a paused rollout (the owner). */
export function resume(actor: User | 'cli') {
  const s = load();
  const ro = rolloutFor(s, deps.version());
  const was = ro.paused;
  ro.paused = null;
  for (const r of Object.values(s.machines)) if (r.state === 'updating' && r.awayTold) r.aside = true;
  save();
  users.audit(actor, 'host.autoupdate.resumed', { to: ro.target, was: was?.machine ?? null });
  deps.schedule(() => void tick());
  return rolloutView();
}

/** /host/update-check/<token>: install.sh asks whether the machine is back (GET), or says why it failed (POST). */
export async function checkRoute(token: string, method: string, body?: any): Promise<{ status: number; body: unknown }> {
  const nf = { status: 404, body: { error: 'not found' } };
  if (!/^[0-9a-f]{32}$/.test(token)) return nf;
  const h = hash(token);
  const entry = Object.entries(load().machines).find(([, r]) => r.tokenHash === h);
  if (!entry) return nf;
  const [id, rec] = entry;
  if (method === 'POST') {
    const why = typeof body?.failed === 'string' ? body.failed : '';
    if (!why) return { status: 400, body: { error: 'failed: why' } };
    failed(id, why);
    return { status: 200, body: { ok: true } };
  }
  if (rec.state === 'ok') return { status: 200, body: { state: 'ok' } };
  if (rec.state === 'failed') return { status: 409, body: { state: 'failed', reason: rec.reason } };
  return { status: 202, body: { state: 'waiting' } };
}

let timer: NodeJS.Timeout | null = null;
/** Kriya One's start: hook into hostlink, a first pass shortly after the start, then every few minutes. */
export function init() {
  hostlink.setUpdateHooks({ hello: onHello, check: checkRoute });
  if (timer) return;
  setTimeout(() => void tick(), 30_000).unref();
  timer = setInterval(() => void tick(), TICK_MS);
  timer.unref();
}
