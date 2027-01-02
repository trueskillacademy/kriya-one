import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { Duplex } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { CLAUDE_CODE_VERSION, versionNote } from '../claudecode.ts';
import { HARNESS_PINS } from '../harnesspins.ts';
import { scrubbedEnv } from '../safeenv.ts';
import { acceptUpgrade, refuseUpgrade, type WsSocket } from '../ws.ts';
import { emit } from './bus.ts';
import { config, paths } from './config.ts';
import * as registry from './registry.ts';
import { HostError } from './registry.ts';
import * as tar from './tar.ts';
import * as users from './users.ts';
import type { User } from './users.ts';
import { cleanLaunchpadHeal, type LaunchpadHeal } from './heal.ts';
import { cleanClickerCaps, clickerGone, clickerIn, type ClickerCaps } from './hostclicker.ts';
import { applyGuard, cleanGuard, cleanGuardCaps, DEFAULT_GUARD, guardStatus, JOIN_GUARD, type GuardCaps, type GuardSettings } from './guard.ts';
import { cleanHealthCaps, cleanStoredLimits, machineHealthView, parseMachineLimits, type MachineHealthCaps, type MachineLimits } from './limits.ts';

// Kriya Host: machines that join this install with one command and then connect OUTWARD to the launchpad (a WebSocket
// over the launchpad's own HTTPS address; no ssh, no inbound port on the machine). docs/HOST.md has the whole design.
//   Settings → Machines → Add machine: a one-time join code (1 h, owner/admin) and the install command
//   (curl …/host/install.sh | sh -s -- --join <code>, or the PowerShell line). install.sh fetches the kriya-host
//   binary (/host/bin/…), which trades the code for its own machine key at POST /host/join (only the SHA-256 is kept
//   here), installs itself as a user service and connects to /host/connect (bearer: the machine key).
//   Over the socket the machine reports what it has (OS, CPU, RAM, GPU, Docker, disk, tmux, Claude Code and whether it
//   is signed in, the job kinds it runs) and answers a small set of calls for host workers (hostworkers.ts): prepare /
//   start a job in tmux (on Windows in ConPTY, behind the same tmux commands), the job's tmux pane (a fixed list of
//   tmux commands, on the job's own session only), its stop file, task jobs (a fixed script: task / jobstate /
//   jobkill), and copying its folder from the shared folder and back (tar over HTTPS, one-time tickets, size limits,
//   no symlinks).
// The machine decides its own confinement (the root folder jobs may use, set when it joined); the launchpad decides
// who may use it (owner, admins, listed staff) and whether sudo may ever be allowed there. Every step is audited.

export type Caps = {
  cpus?: number;
  cpuModel?: string;
  memTotal?: number;
  memAvail?: number;
  gpus?: { name: string; memMiB?: number | null }[];
  docker?: boolean;
  disk?: { total: number; avail: number } | null;
  tmux?: boolean;
  // Newer kriya-host (Windows support): the job kinds it runs, what interactive jobs run in, the shell of task jobs.
  // Absent: an older kriya-host, which runs Claude Code jobs in tmux only.
  jobs?: JobKind[];
  pty?: 'tmux' | 'conpty' | 'jobd' | null;
  shell?: 'sh' | 'powershell' | null;
  // version: `claude --version`; tokenFile: the Claude token file kriya-host passes to jobs (path, usable, why not).
  claude?: { path: string; found: boolean; login: 'tokenfile' | 'credentials' | 'keychain' | 'env' | 'launcher' | 'none'; version?: string; tokenFile?: { path: string; ok: boolean; error?: string } };
  load?: number[] | null;
  uptimeS?: number | null;
  // The phone bridge on this machine (kriya-host phone-bridge, docs/PHONE-LINK.md "Phone bridge"), when installed.
  phoneBridge?: { installed: boolean; service: string; state: string; line: string; phoneId: string; model: string; paired: boolean; paused: boolean } | null;
  // Desktop control (host/desk.go, launchpad/server/desktoplink.ts): turned on by the machine's user, its input path.
  // supported: false on an OS without a desktop driver yet (macOS, Windows); localOff: its user turned it off there
  // (Kriya One's Computer control switch can't turn it on again). Both absent from an older Kriya Host (Linux only).
  desktop?: { enabled: boolean; input: string; granted: boolean; session: string; supported?: boolean; localOff?: boolean } | null;
  // The launchpad autoheal (host/lpheal.go, server/lpheal.ts), on the machine that runs this launchpad.
  launchpadHeal?: LaunchpadHeal | null;
  // kriya-host's own heartbeat (item 106, host/caps.go selfStats): its memory, when it started, its last error.
  self?: { rssMB: number | null; goroutines: number | null; startedAt: string; lastError: string | null; lastErrorAt: string | null } | null;
  // The presenter it reads for Kriya One (host/clicker.go, hostclicker.ts): on, clicker-only, the devices it holds.
  clicker?: ClickerCaps | null;
  // The coding-agent engines on the machine (host/engines.go, Kriya One 0.4.5 N2d): version, signed in, models.
  engines?: HostEngine[];
  // What Install can use there and its installs (host/harness.go, EN1); absent from an older Kriya Host.
  harnessSetup?: HarnessSetup;
  // HS1: whether host workers there can run inside the guard, and how (host/sandbox.go); absent from an older one.
  guard?: GuardCaps;
  // HW-CAP: machine health telemetry (conntrack, per-worker procs/RSS, scope availability & active limits; host/health.go).
  health?: MachineHealthCaps | null;
  // REMOTENATIVE1: apps made in Kriya can be put on this Mac (host/macapp.go); only: it does nothing else.
  apps?: { v: number; only: boolean; shell: boolean; swift: 'ready' | 'none' | 'old'; minimum: string };
};

/** One install or uninstall on a machine (host/harness.go), as it reports it. */
export type HarnessInstall = { harness: InstallableHarness; version: string | null; action: 'install' | 'uninstall'; state: 'running' | 'done' | 'failed'; method: 'npm' | 'native' | null; bytes: number | null; total: number | null; error: string | null; startedAt: string | null; endedAt: string | null };
export type HarnessSetup = { node: string | null; npm: boolean; prefix: string; native: boolean; gortex: string | null; installs: HarnessInstall[]; gortexSetup?: GortexSetup | null };
/**
 * gortex on the machine (host/gortex.go, 0.4.14 GX): installed by Kriya Host (pinned, checksum-checked) or the user's
 * own; the MCP proxy's argv for the workers' config; its daemon under Kriya Host's supervisor. Absent from an older one.
 */
export type GortexSetup = {
  path: string | null;
  version: string | null;
  by: 'kriya' | 'user' | null;
  pinned: string | null;
  supported: boolean;
  install: { state: 'running' | 'done' | 'failed'; version: string | null; bytes: number | null; total: number | null; error: string | null } | null;
  mcp: string[] | null;
  daemon: { state: 'off' | 'starting' | 'up' | 'backoff' | 'memory'; pid: number | null; rssMB: number | null; peakMB: number | null; restarts: number; lastKill: string | null } | null;
};

/** What a machine says about its gortex, cleaned: short plain strings, known states, numbers. */
export function cleanGortexSetup(raw: any): GortexSetup | null {
  if (!raw || typeof raw !== 'object') return null;
  const line = (v: unknown, n: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, n) : '');
  const ver = (v: unknown) => (typeof v === 'string' && /^v?\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(v) ? v.replace(/^v/, '') : null);
  const i = raw.install && typeof raw.install === 'object' ? raw.install : null;
  const d = raw.daemon && typeof raw.daemon === 'object' ? raw.daemon : null;
  const mcp = Array.isArray(raw.mcp) && raw.mcp.length && raw.mcp.length <= 6 && raw.mcp.every((x: unknown) => typeof x === 'string' && x.length > 0 && x.length <= 400 && !/[\u0000-\u001f]/.test(x)) ? (raw.mcp as string[]) : null;
  return {
    path: line(raw.path, 400) || null,
    version: ver(raw.version),
    by: raw.by === 'kriya' || raw.by === 'user' ? raw.by : null,
    pinned: ver(raw.pinned),
    supported: raw.supported === true,
    install: i ? { state: ['running', 'done', 'failed'].includes(i.state) ? i.state : 'failed', version: ver(i.version), bytes: num(i.bytes), total: num(i.total), error: line(i.error, 400) || null } : null,
    mcp,
    daemon: d ? { state: ['off', 'starting', 'up', 'backoff', 'memory'].includes(d.state) ? d.state : 'off', pid: num(d.pid), rssMB: num(d.rssMB), peakMB: num(d.peakMB), restarts: num(d.restarts) ?? 0, lastKill: line(d.lastKill, 200) || null } : null,
  };
}

/** A Claude model as the machine's own Claude Code lists it (host/claudemodels.go): what --model takes, the id it means now, its name. */
export type HostModel = { id: string; means: string; label: string; older?: true };
/** One engine a machine reports: signedIn null is unknown (its check didn't answer). */
export type HostEngine = { id: HostEngineId; label: string; found: boolean; version: string | null; signedIn: boolean | null; login: string | null; models: string[]; modelInfo?: HostModel[]; efforts: string[]; checkedAt: string | null; sandbox?: boolean; sandboxWhy?: string; by?: 'kriya' | 'user' };
export type HostEngineId = 'claude' | 'codex' | 'agy' | 'gemini' | 'opencode' | 'pi' | 'qwen';
export const HOST_ENGINES: HostEngineId[] = ['claude', 'codex', 'agy', 'gemini', 'opencode', 'pi', 'qwen'];
const HOST_ENGINE_LABEL: Record<HostEngineId, string> = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', gemini: 'Gemini CLI', opencode: 'OpenCode', pi: 'Pi', qwen: 'Qwen Code' };
/** The harnesses without an account of their own (EN1): they run on a model endpoint only. */
export const ENDPOINT_ONLY = ['opencode', 'pi', 'qwen'] as const;
export type EndpointOnly = (typeof ENDPOINT_ONLY)[number];
export const endpointOnly = (id: string): id is EndpointOnly => (ENDPOINT_ONLY as readonly string[]).includes(id);
/** The harnesses Kriya installs on a machine on request (EN1, EN2): Settings → Devices → Machines, Install. */
export type InstallableHarness = keyof typeof HARNESS_PINS;
export const INSTALLABLE: InstallableHarness[] = Object.keys(HARNESS_PINS) as InstallableHarness[];
/** The engines Kriya Host can sign in headlessly from Settings (EN3). */
export const SIGNIN_ENGINES = ['claude', 'codex', 'agy'] as const;
export type SigninEngineId = (typeof SIGNIN_ENGINES)[number];
export const isSigninEngine = (v: string): v is SigninEngineId => (SIGNIN_ENGINES as readonly string[]).includes(v);
// dev.5 review: the sign-in link the panel shows must be the engine's own sign-in site (a tampered CLI on the machine
// could print a look-alike page), and a pasted code is checked here as the host checks it (host/signin.go).
const SIGNIN_HOSTS: Record<SigninEngineId, string[]> = {
  claude: ['claude.ai', 'claude.com', 'platform.claude.com', 'console.anthropic.com'],
  codex: ['auth.openai.com'],
  agy: ['accounts.google.com'],
};
export function signinUrlOk(engine: string, url: string): boolean {
  if (!isSigninEngine(engine) || typeof url !== 'string' || url.length > 2000 || /\s/.test(url)) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return u.protocol === 'https:' && !u.username && !u.password && !u.port && SIGNIN_HOSTS[engine].includes(u.hostname);
}
const SIGNIN_CODE: Partial<Record<SigninEngineId, RegExp>> = { claude: /^[A-Za-z0-9_\-#.~]{8,1000}$/, agy: /^[A-Za-z0-9/_.~-]{8,512}$/ };
export const signinCodeOk = (engine: string, code: string): boolean => isSigninEngine(engine) && typeof code === 'string' && !!SIGNIN_CODE[engine]?.test(code);
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/()+-]{0,79}$/;

const MODEL_LABEL = /^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,59}$/;
function cleanModelInfo(raw: unknown, models: string[]): HostModel[] {
  const out: HostModel[] = [];
  for (const m of Array.isArray(raw) ? raw.slice(0, 60) : []) {
    if (!models.includes(m?.id) || out.some((x) => x.id === m.id)) continue;
    out.push({ id: m.id, means: typeof m.means === 'string' && MODEL_ID.test(m.means) ? m.means : m.id, label: typeof m.label === 'string' && MODEL_LABEL.test(m.label) ? m.label : m.id, ...(m.older === true ? { older: true as const } : {}) });
  }
  return out;
}
/** What the aliases mean on that machine now ({opus: 'Opus 5.6'}); null from an older Kriya Host. */
export function modelMeans(e: Pick<HostEngine, 'modelInfo'>): Record<string, string> | null {
  const l = (e.modelInfo ?? []).filter((m) => m.label !== m.id && !m.id.startsWith('claude-'));
  return l.length ? Object.fromEntries(l.map((m) => [m.id, m.label])) : null;
}

/** The engines of a machine's caps, cleaned: known ids only, model ids only, never anything else it sent. */
export function cleanEngines(raw: unknown): HostEngine[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const ids = (v: unknown, max: number) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && MODEL_ID.test(x)))].slice(0, max) : []);
  const out: HostEngine[] = [];
  for (const e of raw.slice(0, 8)) {
    const id = e?.id as HostEngineId;
    if (!HOST_ENGINES.includes(id) || out.some((x) => x.id === id)) continue;
    const models = ids(e.models, 40);
    const modelInfo = cleanModelInfo(e.modelInfo, models);
    out.push({
      id,
      label: HOST_ENGINE_LABEL[id],
      found: e.found === true,
      version: /^\d+\.\d+\.\d+$/.test(e.version) ? e.version : null,
      signedIn: typeof e.signedIn === 'boolean' ? e.signedIn : null,
      login: ['tokenfile', 'credentials', 'keychain', 'env', 'launcher', 'probe'].includes(e.login) ? e.login : null,
      models,
      ...(modelInfo.length ? { modelInfo } : {}),
      efforts: ids(e.efforts, 8),
      checkedAt: typeof e.checkedAt === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(e.checkedAt) ? e.checkedAt : null,
      // Codex on Linux: whether its sandbox can start there (host/engines.go codexSandbox), and the line it said.
      ...(typeof e.sandbox === 'boolean' ? { sandbox: e.sandbox } : {}),
      ...(e.sandbox === false ? { sandboxWhy: str(e.sandboxWhy, 160).replace(/[\u0000-\u001f\u007f]/g, ' ') } : {}),
      ...(e.found === true && (e.by === 'kriya' || e.by === 'user') ? { by: e.by } : {}),
    });
  }
  return out;
}

const ISO = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/;
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/** What a machine says about Install (host/harness.go), cleaned: known harnesses only, short plain strings. */
export function cleanHarnessSetup(raw: any): HarnessSetup | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const line = (v: unknown, n: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, n) : '');
  const installs: HarnessInstall[] = [];
  for (const i of Array.isArray(raw.installs) ? raw.installs.slice(0, 8) : []) {
    if (!INSTALLABLE.includes(i?.harness) || installs.some((x) => x.harness === i.harness)) continue;
    installs.push({
      harness: i.harness,
      version: /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(i.version) ? i.version : null,
      action: i.action === 'uninstall' ? 'uninstall' : 'install',
      state: ['running', 'done', 'failed'].includes(i.state) ? i.state : 'failed',
      method: i.method === 'npm' || i.method === 'native' ? i.method : null,
      bytes: num(i.bytes),
      total: num(i.total),
      error: line(i.error, 400) || null,
      startedAt: ISO.test(i.startedAt) ? i.startedAt : null,
      endedAt: ISO.test(i.endedAt) ? i.endedAt : null,
    });
  }
  return {
    node: typeof raw.node === 'string' && /^v\d+\.\d+\.\d+$/.test(raw.node) ? raw.node : null,
    npm: raw.npm === true,
    prefix: line(raw.prefix, 300),
    native: raw.native === true,
    gortex: line(raw.gortex, 300) || null,
    installs,
    ...(raw.gortexSetup ? { gortexSetup: cleanGortexSetup(raw.gortexSetup) } : {}),
  };
}

/** One harness on a machine, as the Machines card and list_machines show it (the contract: CONTRACT.md §2). */
export type HarnessRow = { id: InstallableHarness; label: string; installed: boolean; version: string | null; by: 'kriya' | 'user' | null; pinned: string; signedIn: boolean | null; canInstall: boolean; why: string | null; method: 'npm' | 'native' | null; install: HarnessInstall | null };

/** Per harness Kriya can install: installed there (and its version, who installed it), and whether Install can run. */
export function harnessInventory(m: Pick<Joined, 'id' | 'label' | 'info' | 'caps' | 'revokedAt'>): HarnessRow[] {
  const hs = m.caps?.harnessSetup;
  const engines = enginesOf(m.caps);
  const why = m.revokedAt ? `${m.label} was revoked` : !conns.has(m.id) ? `${m.label} is offline` : !hs ? `${m.label} runs an older Kriya Host without Install; update Kriya Host there (run the install command from Settings → Machines again)` : null;
  const defaultMethod: HarnessRow['method'] = hs ? (hs.node && hs.npm ? 'npm' : hs.native ? 'native' : null) : null;
  const agySupported = m.info ? (m.info.os === 'linux' || m.info.os === 'darwin') && (m.info.arch === 'arm64' || m.info.arch === 'amd64' || m.info.arch === 'x64') : hs?.native === true;
  return INSTALLABLE.map((id) => {
    const e = engines.find((x) => x.id === id);
    const install = hs?.installs.find((i) => i.harness === id) ?? null;
    const isNativeOnly = HARNESS_PINS[id].npm === null;
    const method: HarnessRow['method'] = !hs ? null : isNativeOnly ? (agySupported ? 'native' : null) : defaultMethod;
    const noWay = !hs
      ? null
      : isNativeOnly
        ? agySupported
          ? null
          : `${HARNESS_PINS[id].label} has no native download for ${m.label} (${m.info ? `${m.info.os}/${m.info.arch}` : 'unknown'}): Linux and macOS (arm64/x64) only`
        : !method
          ? `Node.js is not installed on ${m.label} and its system (${m.info ? `${m.info.os}/${m.info.arch}` : 'unknown'}) has no native package: install Node.js (with npm) there, then Install`
          : null;
    return {
      id,
      label: HARNESS_PINS[id].label,
      installed: !!e?.found,
      version: e?.found ? e.version : null,
      by: e?.found ? (e.by ?? 'user') : null,
      pinned: HARNESS_PINS[id].version,
      signedIn: endpointOnly(id) ? null : (e?.signedIn ?? null),
      canInstall: !why && !noWay && install?.state !== 'running',
      why: m.revokedAt ? why : isNativeOnly && noWay ? noWay : (why ?? noWay),
      method,
      install,
    };
  });
}

/**
 * The engines a machine has, in a line each for the assistant and the Machines list. An older kriya-host reports no
 * `engines`: then Claude Code from its `claude` caps (what it always reported).
 */
export function enginesOf(caps: Caps | null | undefined): HostEngine[] {
  if (caps?.engines) return caps.engines;
  const c = caps?.claude;
  if (!c) return [];
  return [{ id: 'claude', label: 'Claude Code', found: c.found, version: c.version || null, signedIn: c.found ? c.login !== 'none' : false, login: c.login === 'none' ? null : c.login, models: [], efforts: [], checkedAt: null }];
}

/**
 * claude: a Claude Code session (tmux, or ConPTY on Windows); codex, agy: a Codex or Antigravity CLI session, one turn
 * at a time in the machine's job supervisor (host/engine.go; on Windows only when switched on); task: a fixed script, no AI session.
 */
export type JobKind = 'claude' | 'codex' | 'agy' | 'opencode' | 'pi' | 'qwen' | 'task';
export const JOB_KINDS: JobKind[] = ['claude', 'codex', 'agy', 'opencode', 'pi', 'qwen', 'task'];
/** The harnesses of host workers (job kinds with an AI session). */
export const HARNESSES = ['claude', 'codex', 'agy', 'opencode', 'pi', 'qwen'] as const;

export type Info = {
  version: string;
  hostname: string;
  os: string;
  arch: string;
  user: string;
  home: string;
  exe: string;
  root: string;
  stateRoot: string;
  // The launchpad's address as the machine reaches it (what it was installed from): workers report there.
  url: string;
  // What it speaks beyond 0.4.14's calls (absent: 1). 2 (0.4.15): worker.transcript (host/transcript.go).
  proto?: number;
};

export type Joined = {
  id: string;
  label: string;
  owner: string;
  // Staff (user ids) who may use it besides its owner and the admins.
  users: string[];
  keyHash: string;
  createdAt: string;
  revokedAt: string | null;
  sudo: boolean;
  info: Info | null;
  caps: Caps | null;
  lastSeen: string | null;
  // HS1: the guard's settings for host workers there (guard.ts). Written at join; a record from before the guard has
  // none and is migrated to "guard pending" when loaded (migrateGuard).
  guard?: GuardSettings;
  // HW-CAP: optional power-user per-machine worker scope limits (limits.ts); absent = liberal defaults.
  limits?: MachineLimits | null;
  // GH2b: a stored "githubOwnLogin" (the per-machine switch, removed) is ignored: host workers use the machine's own
  // GitHub login when it has one, else Kriya's sign-in. Nothing reads or writes it now; the next save drops it.
};

type Code = { hash: string; label: string; owner: string; users: string[]; createdAt: string; expiresAt: string; usedAt: string | null; machine: string | null };
type State = { machines: Joined[]; codes: Code[] };

const CODE_TTL_MS = 60 * 60_000;
/** The tmux socket kriya-host runs its jobs on. */
export const TMUX_SOCKET = 'kriya-host';
const ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const sha = (s: string) => 'sha256:' + crypto.createHash('sha256').update(s).digest('hex');
const now = () => new Date().toISOString();
const file = () => paths.hostMachines;

// ---------------------------------------------------------------- state (re-read when the file changes: the CLI writes it too)

let state: State = { machines: [], codes: [] };
let mtime = -2;

function load(): State {
  let st: fs.Stats | null = null;
  try {
    st = fs.statSync(file());
  } catch {}
  const m = st?.mtimeMs ?? -1;
  if (m === mtime) return state;
  try {
    const j = st ? JSON.parse(fs.readFileSync(file(), 'utf8')) : {};
    state = { machines: Array.isArray(j.machines) ? j.machines : [], codes: Array.isArray(j.codes) ? j.codes : [] };
  } catch (e) {
    console.error(`launchpad: ${file()}: ${(e as Error).message}`);
  }
  mtime = m;
  if (migrateGuard(state)) save();
  return state;
}

/**
 * HS1 rollout: the machines joined before the guard (no guard settings on their record) run an older Kriya Host, which
 * can't guard. Requiring the guard there would stop all their host workers the moment Kriya One updates. So they
 * move to "guard pending": their workers keep running unguarded (a yellow badge says so) until Kriya Host is updated
 * there (Update Kriya Host), and the guard turns on by itself once it reports it (settleGuard). Machines joined from
 * now on get guard settings at join: guard required.
 */
function migrateGuard(s: State) {
  let n = 0;
  for (const m of s.machines) {
    if (m.guard && typeof m.guard === 'object') continue;
    m.guard = { ...DEFAULT_GUARD, pending: true, updatedAt: now() };
    n++;
    users.audit('host', 'host.guard-pending', { machine: m.id, why: 'joined before the guard: runs unguarded until Kriya Host is updated there' });
  }
  return n > 0;
}

/** HS1 rollout: a pending machine whose Kriya Host now reports the guard: the guard is on from now on. */
export function settleGuard(m: Joined) {
  if (!m.guard?.pending || !m.caps?.guard?.available) return false;
  const { pending: _, ...rest } = m.guard;
  m.guard = { ...rest, updatedAt: now() };
  hostUpdates.delete(m.id);
  save();
  users.audit('host', 'host.guard-on', { machine: m.id, backend: m.caps.guard.backend, why: 'Kriya Host there reports the guard' });
  return true;
}

function save() {
  // 0600: key hashes and join code hashes only, but nobody else needs them.
  registry.writeJson(file(), state, 0o600);
  try {
    mtime = fs.statSync(file()).mtimeMs;
  } catch {}
}

const publish = () => emit({ type: 'host-machines' });

export const all = () => load().machines;
export const find = (id: string) => all().find((m) => m.id === id) ?? null;
const active = (id: string) => {
  const m = find(id);
  return m && !m.revokedAt ? m : null;
};

// ---------------------------------------------------------------- join codes

/** A code people can read out and type: 12 characters of Crockford base32 in three groups (60 bits). */
function newCode() {
  const A = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const b = crypto.randomBytes(12);
  let s = '';
  for (const x of b) s += A[x & 31];
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
}
const normCode = (c: unknown) => String(c ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');

export function createCode(actor: User | 'cli', b: { label?: unknown; users?: unknown } = {}) {
  const s = load();
  const ownerId = actor === 'cli' ? (users.owner()?.id ?? '') : actor.id;
  const label = String(b.label ?? '').trim().slice(0, 40);
  const list = Array.isArray(b.users) ? b.users.map(String).filter((id) => !!users.byId(id)) : [];
  const code = newCode();
  const c: Code = { hash: sha(normCode(code)), label, owner: ownerId, users: list, createdAt: now(), expiresAt: new Date(Date.now() + CODE_TTL_MS).toISOString(), usedAt: null, machine: null };
  s.codes = s.codes.filter((x) => Date.parse(x.expiresAt) > Date.now() - 24 * 3600_000).slice(-50);
  s.codes.push(c);
  save();
  users.audit(actor, 'host.join-code', { label, expiresAt: c.expiresAt });
  return { code, expiresAt: c.expiresAt, label };
}

const joinTries = new Map<string, number[]>();

function slug(s: string) {
  return (
    s
      .toLowerCase()
      .replace(/\..*$/, '')
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24) || 'machine'
  );
}

/** POST /host/join: a valid unused code → a new machine and its key (shown to the machine once, kept as a hash). */
export function join(body: any, ip: string) {
  const t = Date.now();
  const tries = (joinTries.get(ip) ?? []).filter((x) => x > t - 60_000);
  if (tries.length >= 10) throw new HostError('too many join attempts; wait a minute', 429);
  joinTries.set(ip, [...tries, t]);
  const s = load();
  const c = s.codes.find((x) => x.hash === sha(normCode(body?.code)));
  if (!c || c.usedAt || Date.parse(c.expiresAt) < t) {
    users.audit('host', 'host.join-refused', { ip, reason: !c ? 'unknown code' : c.usedAt ? 'used' : 'expired' });
    throw new HostError(!c ? 'unknown join code' : c.usedAt ? 'this join code was already used; make a new one in Settings → Machines' : 'this join code has expired; make a new one in Settings → Machines', 403);
  }
  const info = cleanInfo(body?.info);
  let base = ID.test(String(body?.name ?? '')) ? String(body.name) : slug(c.label || info?.hostname || 'machine');
  if (base === 'master') base = 'master-2';
  let id = base;
  for (let i = 2; s.machines.some((m) => m.id === id); i++) id = `${base}-${i}`.slice(0, 32);
  const key = `kh_${crypto.randomBytes(32).toString('base64url')}`;
  const m: Joined = { id, label: c.label || info?.hostname || id, owner: c.owner, users: c.users, keyHash: sha(key), createdAt: now(), revokedAt: null, sudo: false, info, caps: null, lastSeen: null, guard: { ...JOIN_GUARD } };
  c.usedAt = now();
  c.machine = id;
  s.machines.push(m);
  save();
  users.audit('host', 'host.joined', { machine: id, ip, hostname: info?.hostname ?? null, os: info?.os ?? null, arch: info?.arch ?? null, owner: c.owner });
  publish();
  return { machine: { id, label: m.label }, key };
}

function machineForKey(key: string | undefined): Joined | null {
  if (!key || !key.startsWith('kh_')) return null;
  const h = Buffer.from(sha(key));
  return all().find((m) => !m.revokedAt && m.keyHash.length === h.length && crypto.timingSafeEqual(Buffer.from(m.keyHash), h)) ?? null;
}

const str = (v: unknown, n = 200) => (typeof v === 'string' ? v.slice(0, n) : '');

function cleanInfo(raw: any): Info | null {
  if (!raw || typeof raw !== 'object') return null;
  return {
    version: str(raw.version, 40),
    hostname: str(raw.hostname, 100),
    os: str(raw.os, 20),
    arch: str(raw.arch, 20),
    user: str(raw.user, 64),
    home: str(raw.home, 400),
    exe: str(raw.exe, 400),
    root: str(raw.root, 400),
    stateRoot: str(raw.stateRoot, 400),
    url: /^https?:\/\/[\w.:[\]-]+\/?$/.test(str(raw.url, 300)) ? str(raw.url, 300) : '',
    ...(Number.isInteger(raw.proto) && raw.proto > 1 && raw.proto < 1000 ? { proto: raw.proto } : {}),
  };
}

export function cleanCaps(raw: any): Caps {
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const login = ['tokenfile', 'credentials', 'keychain', 'env', 'launcher', 'none'].includes(raw?.claude?.login) ? raw.claude.login : 'none';
  return {
    cpus: n(raw?.cpus),
    cpuModel: str(raw?.cpuModel, 120) || undefined,
    memTotal: n(raw?.memTotal),
    memAvail: n(raw?.memAvail),
    gpus: Array.isArray(raw?.gpus) ? raw.gpus.slice(0, 16).map((g: any) => ({ name: str(g?.name, 120), memMiB: n(g?.memMiB) ?? null })) : [],
    docker: raw?.docker === true,
    disk: raw?.disk && n(raw.disk.total) !== undefined ? { total: n(raw.disk.total)!, avail: n(raw.disk.avail) ?? 0 } : null,
    tmux: raw?.tmux === true,
    ...(Array.isArray(raw?.jobs) ? { jobs: raw.jobs.filter((k: unknown) => (JOB_KINDS as unknown[]).includes(k)) } : {}),
    ...(raw?.pty !== undefined ? { pty: ['tmux', 'conpty', 'jobd'].includes(raw.pty) ? raw.pty : null } : {}),
    ...(raw?.shell !== undefined ? { shell: ['sh', 'powershell'].includes(raw.shell) ? raw.shell : null } : {}),
    claude: { path: str(raw?.claude?.path, 400), found: raw?.claude?.found === true, login },
    load: Array.isArray(raw?.load) ? raw.load.slice(0, 3).map(Number).filter(Number.isFinite) : null,
    uptimeS: n(raw?.uptimeS) ?? null,
    phoneBridge: raw?.phoneBridge && typeof raw.phoneBridge === 'object'
      ? { installed: raw.phoneBridge.installed === true, service: str(raw.phoneBridge.service, 30), state: str(raw.phoneBridge.state, 30), line: str(raw.phoneBridge.line, 300), phoneId: /^d[a-f0-9]{4,16}$/.test(raw.phoneBridge.phoneId) ? raw.phoneBridge.phoneId : '', model: str(raw.phoneBridge.model, 80), paired: raw.phoneBridge.paired === true, paused: raw.phoneBridge.paused === true }
      : null,
    desktop: raw?.desktop && typeof raw.desktop === 'object'
      ? { enabled: raw.desktop.enabled === true, input: ['auto', 'portal', 'ydotool'].includes(raw.desktop.input) ? raw.desktop.input : '', granted: raw.desktop.granted === true, session: ['wayland', 'x11', 'tty'].includes(raw.desktop.session) ? raw.desktop.session : '',
          ...(raw.desktop.supported === false ? { supported: false } : {}), ...(raw.desktop.localOff === true ? { localOff: true } : {}) }
      : null,
    launchpadHeal: cleanLaunchpadHeal(raw?.launchpadHeal),
    self: raw?.self && typeof raw.self === 'object'
      ? { rssMB: n(raw.self.rssMB) ?? null, goroutines: n(raw.self.goroutines) ?? null, startedAt: str(raw.self.startedAt, 40), lastError: str(raw.self.lastError, 300) || null, lastErrorAt: str(raw.self.lastErrorAt, 40) || null }
      : null,
    clicker: cleanClickerCaps(raw?.clicker),
    ...(Array.isArray(raw?.engines) ? { engines: cleanEngines(raw.engines) } : {}),
    ...(raw?.harnessSetup ? { harnessSetup: cleanHarnessSetup(raw.harnessSetup) } : {}),
    ...(raw?.guard ? { guard: cleanGuardCaps(raw.guard) } : {}),
    ...(raw?.health ? { health: cleanHealthCaps(raw.health) } : {}),
    ...(raw?.apps && Number.isInteger(raw.apps.v)
      ? { apps: { v: raw.apps.v, only: raw.apps.only === true, shell: raw.apps.shell === true, swift: ['ready', 'old'].includes(raw.apps.swift) ? raw.apps.swift : 'none', minimum: /^\d{2}\.0$/.test(raw.apps.minimum) ? raw.apps.minimum : '14.0' } }
      : {}),
  };
}

// ---------------------------------------------------------------- who may use a machine

/** A person may use a joined machine (and set up a phone bridge on it) when they own it, are an admin, or are listed. */
export const userMayUse = (m: Joined, u: User) => u.id === m.owner || users.isAdmin(u) || m.users.includes(u.id);

/** An agent may run host workers on a joined machine when its owner is the machine's owner, an admin, or listed. */
export function mayUse(m: Joined, agent: registry.Agent) {
  const u = users.byId(agent.owner);
  if (!u) return false;
  return u.id === m.owner || users.isAdmin(u) || m.users.includes(u.id);
}

// ---------------------------------------------------------------- the connections

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };
type Conn = { ws: WsSocket; machine: string; since: string; ip: string; pending: Map<number, Pending>; seq: number };
const conns = new Map<string, Conn>();

export const online = (id: string) => conns.has(id);

// Kriya starts, and its machines connect again by themselves: a few seconds later, a minute at most between two tries
// (host/main.go). Until they had time for that, not being connected says nothing about a machine.
const reconnectMs = () => Number(process.env.LP_RECONNECT_MS) || 120_000;
let startedAt = -Infinity;
/** Kriya starts now (hostworkers.ts init). */
export const starting = () => void (startedAt = Date.now());
/** Not connected, and Kriya has started so recently that it may just not be back yet. */
export const reconnecting = (id: string) => !conns.has(id) && Date.now() - startedAt < reconnectMs();
/** Is it connected? After a start it gets its time to come back first (`stop`: no need to wait any longer). */
export async function back(id: string, stop: () => boolean = () => false): Promise<boolean> {
  while (reconnecting(id) && !stop()) await new Promise((ok) => setTimeout(ok, 250));
  return conns.has(id);
}
/** The address a machine's Kriya Host is connected from ('' offline): its own panels come from it too (R20, oneclicker.ts). */
export const machineIp = (id: string) => conns.get(id)?.ip ?? '';

export function view(m: Joined, jobs = 0) {
  const c = conns.get(m.id);
  const owner = users.byId(m.owner);
  return {
    id: m.id,
    label: m.label,
    owner: m.owner,
    ownerName: owner?.name ?? null,
    users: m.users,
    usersNames: m.users.map((id) => users.byId(id)?.name ?? id),
    createdAt: m.createdAt,
    revokedAt: m.revokedAt,
    online: !!c,
    connectedAt: c?.since ?? null,
    lastSeen: c ? now() : m.lastSeen,
    info: m.info,
    caps: m.caps,
    sudo: m.sudo,
    jobs,
    ready: readiness(m),
    claudeCode: claudeCodeView(m.caps),
    engines: enginesOf(m.caps),
    harnesses: harnessesOf(m),
    harnessInventory: harnessInventory(m),
    guard: guardStatus(m),
    // HW-CAP: machine health telemetry, warnings, and per-machine worker scope limits (limits.ts).
    health: machineHealthView(m),
    limits: cleanStoredLimits(m.limits),
    // HS1 rollout: "Update Kriya Host" was clicked (until the machine reports the guard, or 15 minutes).
    hostUpdate: hostUpdateOf(m.id),
  };
}

/** The machine's Claude Code next to the version Kriya is tested with (item 82): the Machines board shows it. */
export function claudeCodeView(caps: Joined['caps']) {
  const version = caps?.claude?.version || null;
  return { version, pinned: CLAUDE_CODE_VERSION, note: versionNote(version) };
}

/** Why a job (of this kind) can't start there right now, or null. */
export function readiness(m: Joined, kind: JobKind = 'claude', o: { endpoint?: boolean } = {}): string | null {
  if (m.revokedAt) return `${m.label} was revoked`;
  if (reconnecting(m.id)) return `${m.label} has not connected again yet since Kriya started; try again in a minute`;
  if (!conns.has(m.id)) return `${m.label} is offline (last seen ${m.lastSeen ?? 'never'})`;
  return jobReadiness(m, kind, o);
}

/**
 * What the machine reports, for a job of this kind. A kriya-host that reports `jobs` says itself what it runs (Windows:
 * Claude Code in ConPTY, tasks in PowerShell); an older one runs Claude Code in tmux only, so Windows is refused there.
 */
export function jobReadiness(m: Pick<Joined, 'label' | 'info' | 'caps'>, kind: JobKind = 'claude', o: { endpoint?: boolean } = {}): string | null {
  if (endpointOnly(kind)) return opencodeReadiness(m, kind);
  if (kind === 'codex' || kind === 'agy') return engineReadiness(m, kind, o);
  const jobs = m.caps?.jobs;
  const update = 'update Kriya Host there (run the install command from Settings → Machines again)';
  if (!jobs) {
    if (kind === 'task') return `${m.label} runs an older Kriya Host without task jobs; ${update}`;
    if (m.info?.os === 'windows') return `${m.label} runs Windows with an older Kriya Host, which can't run jobs; ${update}`;
    if (m.caps && !m.caps.tmux) return `tmux is not installed on ${m.label}; install it there (apt install tmux / brew install tmux)`;
  } else if (!jobs.includes(kind)) {
    if (kind === 'task') return `${m.label} doesn't run task jobs`;
    return m.info?.os === 'windows' ? `${m.label} can't run Claude Code jobs (no pseudo-console: Windows 10 1809 or later is needed)` : `tmux is not installed on ${m.label}; install it there (apt install tmux / brew install tmux)`;
  }
  if (kind === 'task') return null;
  if (m.caps?.claude && !m.caps.claude.found) return `Claude Code is not installed on ${m.label} (${m.caps.claude.path || 'claude'} not found); install it there and run claude /login`;
  // On a model endpoint (EN1) Claude Code needs no login there; a Kriya Host that knows endpoints (harnessSetup).
  if (o.endpoint) return m.caps?.harnessSetup ? null : `${m.label} runs an older Kriya Host without model endpoints; update Kriya Host there`;
  if (m.caps?.claude?.login === 'none') return `Claude Code on ${m.label} is not signed in: its owner runs \`claude\` there and /login, then tries again`;
  return null;
}

/**
 * Codex or Antigravity there (Kriya One 0.4.7, N10): a Kriya Host that runs them (on Windows only when switched on there) with the engine
 * installed and signed in, as the machine reported it on its last check (host/engines.go, N2d).
 */
/** OpenCode, Pi or Qwen Code there (EN1): a Kriya Host that runs it, with it installed (no account: the endpoint is Kriya's). */
function opencodeReadiness(m: Pick<Joined, 'label' | 'info' | 'caps'>, kind: EndpointOnly = 'opencode'): string | null {
  const name = HOST_ENGINE_LABEL[kind];
  if (!m.caps?.jobs?.includes(kind)) return `${m.label} runs an older Kriya Host without ${name} host workers; update Kriya Host there (run the install command from Settings → Machines again)`;
  if (!m.caps.engines) return `${m.label} hasn't reported its engines yet (Kriya Host checks them when it connects); try again in a minute`;
  if (!m.caps.engines.find((x) => x.id === kind)?.found) return `${name} is not installed on ${m.label}: Install it in Settings → Devices → Machines (${m.label}), then try again`;
  return null;
}

function engineReadiness(m: Pick<Joined, 'label' | 'info' | 'caps'>, kind: 'codex' | 'agy', o: { endpoint?: boolean } = {}): string | null {
  const name = kind === 'codex' ? 'Codex' : 'Antigravity';
  if (m.info?.os === 'windows' && !m.caps?.jobs?.includes(kind)) return `${name} host workers don't run on Windows machines yet (${m.label}); use Claude Code (harness claude) or a task job there`;
  if (!m.caps?.jobs?.includes(kind)) return `${m.label} runs an older Kriya Host without ${name} host workers; update Kriya Host there (run the install command from Settings → Machines again)`;
  if (!m.caps.engines) return `${m.label} hasn't reported its engines yet (Kriya Host checks them when it connects); try again in a minute`;
  const e = m.caps.engines.find((x) => x.id === kind);
  if (!e?.found) return `${name} is not installed on ${m.label}: Install it in Settings → Devices → Machines (${m.label}), then sign in`;
  if (o.endpoint) return kind === 'codex' && m.caps.harnessSetup ? null : `${name} doesn't run on a model endpoint on ${m.label} (an older Kriya Host, or Antigravity)`;
  if (e.signedIn === false) return `${name} on ${m.label} is not signed in: sign in from Settings → Devices → Machines (${m.label}), then try again`;
  return null;
}

/** The job kinds a machine can run now (for the agent's list of machines). */
export const jobKinds = (m: Joined): JobKind[] => JOB_KINDS.filter((k) => readiness(m, k) === null);

/**
 * Codex's sandbox can't start on that machine (host/engines.go: bubblewrap without unprivileged user namespaces, as
 * Ubuntu 24.04 and later ship): a sandboxed Codex would fail every command there, so a Codex host worker there runs
 * without it (hostworkers.ts noSandbox; the founder's decision for 0.4.7) and says so. The note for the machine's
 * harnesses, or null.
 */
export function codexSandboxBlocked(m: Pick<Joined, 'label' | 'caps'>): string | null {
  const e = m.caps?.engines?.find((x) => x.id === 'codex');
  if (e?.sandbox !== false) return null;
  return `Codex's sandbox can't start on ${m.label}${e.sandboxWhy ? ` (${e.sandboxWhy})` : ''}: Codex host workers there run without it. It needs unprivileged user namespaces, which that machine blocks (Ubuntu 24.04 and later); its owner can allow them (an AppArmor profile for bwrap, or sudo sysctl kernel.apparmor_restrict_unprivileged_userns=0)`;
}

/** Which host-worker harnesses a machine can run, and why not (whether it is online aside): the Machines lists. */
export const harnessesOf = (m: Pick<Joined, 'label' | 'info' | 'caps'>) =>
  HARNESSES.map((id) => {
    const why = jobReadiness(m, id);
    const note = id === 'codex' && why === null ? codexSandboxBlocked(m) : null;
    return { id, label: HOST_ENGINE_LABEL[id], ok: why === null, why, ...(note ? { note } : {}) };
  });

export const views = (jobsOn: (id: string) => number = () => 0) => all().map((m) => view(m, jobsOn(m.id)));

/** Call `op` on the machine; rejects when it is offline, the call fails there, or it takes too long. */
export function call<T = any>(id: string, op: string, args: Record<string, unknown> = {}, timeoutMs = 20_000): Promise<T> {
  const c = conns.get(id);
  if (!c) return Promise.reject(new HostError(`${find(id)?.label ?? id} is offline`, 503));
  const seq = ++c.seq;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      c.pending.delete(seq);
      reject(new HostError(`${id} did not answer ${op} within ${Math.round(timeoutMs / 1000)} s`, 504));
    }, timeoutMs);
    c.pending.set(seq, { resolve, reject, timer });
    if (!c.ws.send({ t: 'call', id: seq, op, args })) {
      clearTimeout(timer);
      c.pending.delete(seq);
      reject(new HostError(`${id} is offline`, 503));
    }
  });
}

function dropConn(c: Conn, why: string) {
  if (conns.get(c.machine) === c) conns.delete(c.machine);
  for (const p of c.pending.values()) {
    clearTimeout(p.timer);
    p.reject(new HostError(`${c.machine}: ${why}`, 503));
  }
  c.pending.clear();
}

let lastSeenSaved = new Map<string, number>();

// A machine revoked from the CLI (another process) is noticed here: its connection closes within a few seconds.
let watcher: NodeJS.Timeout | null = null;
const closing = new Set<Conn>();
function watch() {
  if (watcher) return;
  watcher = setInterval(() => {
    for (const c of [...conns.values()]) {
      if (active(c.machine) || closing.has(c)) continue;
      closing.add(c);
      void onRevoke(c.machine)
        .catch(() => {})
        .finally(() => {
          closing.delete(c);
          c.ws.send({ t: 'revoked' });
          dropConn(c, 'revoked');
          c.ws.close(4401, 'this machine was revoked');
          publish();
        });
    }
  }, 3000);
  watcher.unref();
}

function touch(id: string, patch: Partial<Joined> = {}, force = false) {
  const m = active(id);
  if (!m) return;
  Object.assign(m, patch);
  m.lastSeen = now();
  const t = Date.now();
  // lastSeen alone is written at most once a minute.
  if (force || Object.keys(patch).length || t - (lastSeenSaved.get(id) ?? 0) > 60_000) {
    lastSeenSaved.set(id, t);
    save();
  }
}

/** The `upgrade` listener of the UI server: /host/connect only. */
export function upgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer) {
  const p = new URL(req.url ?? '/', 'http://local').pathname;
  if (p !== '/host/connect') return refuseUpgrade(socket, 404, 'not found');
  const m = machineForKey(req.headers.authorization?.replace(/^Bearer\s+/i, ''));
  if (!m) return refuseUpgrade(socket, 401, 'unknown or revoked machine key');
  let ws: WsSocket;
  try {
    ws = acceptUpgrade(req, socket, head, { maxMessage: 8 * 1024 * 1024, pingMs: 20_000 });
  } catch (e) {
    return refuseUpgrade(socket, 400, (e as Error).message);
  }
  const ip = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0]!.trim();
  const old = conns.get(m.id);
  if (old) {
    dropConn(old, 'replaced by a new connection');
    old.ws.close(4000, 'replaced by a new connection');
  }
  const c: Conn = { ws, machine: m.id, since: now(), ip, pending: new Map(), seq: 0 };
  conns.set(m.id, c);
  watch();
  touch(m.id, {}, true);
  users.audit('host', 'host.connected', { machine: m.id, ip });
  publish();
  ws.on('text', (text) => {
    let msg: any;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (msg.t !== 'result' && !active(m.id)) return; // the watcher closes it (after stopping its jobs)
    if (msg.t === 'hello') {
      touch(m.id, { info: cleanInfo(msg.info), caps: cleanCaps(msg.caps) });
      const mh = active(m.id);
      if (mh) settleGuard(mh);
      if (mh) {
        try {
          helloHook(mh);
        } catch (e) {
          console.error(`host ${m.id} update check:`, (e as Error).message);
        }
      }
      publish();
    } else if (msg.t === 'caps') {
      // Only what doesn't change all the time (load, free memory) is news for the UI.
      const steady = (c: Caps | null | undefined) => JSON.stringify(c ? { ...c, load: null, memAvail: null, uptimeS: null, disk: null } : null);
      const caps = cleanCaps(msg.caps);
      const mm = active(m.id);
      const changed = steady(mm?.caps) !== steady(caps);
      if (mm) mm.caps = caps;
      touch(m.id);
      if (mm && settleGuard(mm)) publish();
      else if (changed) publish();
    } else if (msg.t === 'clicker') {
      clickerIn(m.id, msg.ev); // a presenter button (hostclicker.ts: cleaned, rate-limited, to Kriya One's panels)
    } else if (msg.t === 'result' && typeof msg.id === 'number') {
      const p = c.pending.get(msg.id);
      if (!p) return;
      clearTimeout(p.timer);
      c.pending.delete(msg.id);
      if (msg.ok) p.resolve(msg.result ?? null);
      else p.reject(new HostError(`${m.id}: ${String(msg.error ?? 'failed')}`, 502));
    }
  });
  ws.on('close', () => {
    if (conns.get(m.id) !== c) return dropConn(c, 'disconnected');
    dropConn(c, 'disconnected');
    clickerGone(m.id);
    touch(m.id, {}, true);
    users.audit('host', 'host.disconnected', { machine: m.id });
    publish();
  });
}

// ---------------------------------------------------------------- folder copies (one-time tickets)

type Ticket = { machine: string; dir: 'in' | 'out'; folder: string; expires: number };
const tickets = new Map<string, Ticket>();
export const syncMax = () => config.hostSyncMaxBytes;

function ticket(machine: string, dir: 'in' | 'out', folder: string, ttlMs = 10 * 60_000) {
  const t = crypto.randomBytes(24).toString('base64url');
  for (const [k, v] of tickets) if (v.expires < Date.now()) tickets.delete(k);
  tickets.set(t, { machine, dir, folder, expires: Date.now() + ttlMs });
  return t;
}

/** While `f` runs, `machine` can fetch `folder` once (REMOTENATIVE1: an app for that Mac). */
export async function give<T>(machine: string, folder: string, f: (path: string) => Promise<T>): Promise<T> {
  const t = ticket(machine, 'in', folder, 30 * 60_000);
  try {
    return await f(`/host/files/${t}`);
  } finally {
    tickets.delete(t);
  }
}

/**
 * R17: the job folder's folders writable for the copy-back. The master (in Kriya One the session user `agent`, while
 * this server is `upa`, the same group) makes the folder and sub-folders before the start, often 0755: the copy-back
 * couldn't put a single file there. Ours are opened up here; the master's by a chmod g+rwx run as the session user
 * (UPA_SESSION_USER). At the start, and again before the copy-back (folders
 * made meanwhile). Returns the folders still not writable (relative), for the report.
 */
export function openUpFolder(folder: string): string[] {
  const user = process.env.UPA_SESSION_USER || '';
  const asOwner = user
    ? (dirs: string[]) => {
        const c = { file: 'chmod', args: ['g+rwx', '--', ...dirs], env: scrubbedEnv() };
        spawnSync(c.file, c.args, { env: c.env, stdio: 'ignore', timeout: 60_000 });
        return true;
      }
    : undefined;
  try {
    return tar.openUp(folder, asOwner).left;
  } catch {
    return [];
  }
}

/** Copy the launchpad's `folder` to `remote` on the machine (before a job starts). */
export async function syncIn(machine: string, job: string, folder: string, remote: string) {
  fs.mkdirSync(folder, { recursive: true });
  openUpFolder(folder);
  const t = ticket(machine, 'in', folder);
  try {
    return await call(machine, 'syncin', { job, folder: remote, path: `/host/files/${t}`, maxBytes: syncMax() }, 30 * 60_000);
  } finally {
    tickets.delete(t);
  }
}

/**
 * Copy `remote` on the machine back into the launchpad's `folder` (after a job finishes): no deletions. Unchanged files
 * are not written (`unchanged`); `skipped` names each file not written and why (tar.unpack).
 */
export async function syncOut(machine: string, job: string, folder: string, remote: string) {
  if (fs.existsSync(folder)) openUpFolder(folder);
  const t = ticket(machine, 'out', folder);
  try {
    return await call(machine, 'syncout', { job, folder: remote, path: `/host/files/${t}`, maxBytes: syncMax() }, 30 * 60_000);
  } finally {
    tickets.delete(t);
  }
}

async function filesRoute(req: http.IncomingMessage, res: http.ServerResponse, t: string, method: string) {
  const m = machineForKey(req.headers.authorization?.replace(/^Bearer\s+/i, ''));
  if (!m) throw new HostError('unknown or revoked machine key', 401);
  const tk = tickets.get(t);
  if (!tk || tk.machine !== m.id || tk.expires < Date.now()) throw new HostError('no such transfer', 404);
  if (tk.dir === 'in' && method === 'GET') {
    const { entries, bytes } = tar.walk(tk.folder, { maxBytes: syncMax() });
    tickets.delete(t);
    res.writeHead(200, { 'content-type': 'application/x-tar', 'cache-control': 'no-store', 'x-kriya-bytes': String(bytes) });
    Readable.from(tar.pack(entries)).pipe(res);
    return;
  }
  if (tk.dir === 'out' && method === 'PUT') {
    tickets.delete(t);
    const r = await tar.unpack(req, tk.folder, { maxBytes: syncMax() });
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ ok: true, ...r, skipped: r.skipped.slice(0, 50) }));
    return;
  }
  throw new HostError('not found', 404);
}

// ---------------------------------------------------------------- the public routes (no cookie)

function base(req: http.IncomingMessage) {
  const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? `127.0.0.1:${config.port}`).split(',')[0]!.trim();
  const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]!.trim() || 'http';
  return `${proto === 'https' ? 'https' : 'http'}://${host}`;
}

/** The address a machine should use for Kriya in the install command: the address this request came in on. */
export async function preferredBase(req?: http.IncomingMessage) {
  return req ? base(req) : `http://127.0.0.1:${config.port}`;
}

const BINARIES = /^kriya-host-(linux|darwin|windows)-(amd64|arm64)(\.exe)?$/;

/** This Kriya One's version (package.json), the Kriya Host version its install scripts ask the portal for. */
export function serverVersion() {
  try {
    return String(JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', '..', 'package.json'), 'utf8')).version || 'dev');
  } catch {
    return 'dev';
  }
}

/**
 * /host/install.sh and /host/install.ps1 with this Kriya's address, the Kriya portal and its version filled in.
 * NAT-HOST3: a Kriya One without Kriya Host downloads of its own (the native installs: no host-dist) 404'd the
 * download; the scripts now fall back to the portal's binary, checked against the portal's SHA256SUMS.
 */
export function installScript(name: 'install.sh' | 'install.ps1', b: string) {
  const v = serverVersion();
  return fs
    .readFileSync(path.join(paths.hostScripts, name), 'utf8')
    .replaceAll('__KRIYA_URL__', b)
    .replaceAll('__KRIYA_PORTAL__', portalUrl())
    .replaceAll('__KRIYA_HOST_VERSION__', /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(v) ? v : '');
}

/** The Kriya Host folder name a machine already joined to another Kriya gets for joining `u` (install.sh's url_slug and
 *  kriya-host's urlSlug): "https://Big-Box.tail1.ts.net:18850" → "big-box-18850". */
export function urlSlug(u: string) {
  let h = u.toLowerCase().replace(/^[a-z]*:\/\//, '').replace(/[/?#].*$/, '');
  let port = '';
  const i = h.lastIndexOf(':');
  if (i >= 0 && !h.endsWith(']')) (port = h.slice(i + 1)), (h = h.slice(0, i));
  h = h.replace(/[[\]]/g, '');
  if (!/^[0-9.]+$|:/.test(h)) h = h.split('.')[0]!;
  const s = `${h}-${port}`.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return s || 'other';
}

function readBody(req: http.IncomingMessage, limit = 64 * 1024): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let n = 0;
    req.on('data', (c: Buffer) => {
      n += c.length;
      if (n > limit) {
        reject(new HostError('request too large', 413));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(new HostError('invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

const sendJson = (res: http.ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

/** /host/*: the install scripts, the binaries, joining, and the machines' own file transfers. */
export async function publicRoute(req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string): Promise<boolean> {
  if (!p.startsWith('/host/')) return false;
  if ((p === '/host/install.sh' || p === '/host/install.ps1') && (method === 'GET' || method === 'HEAD')) {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    res.end(installScript(path.basename(p) as 'install.sh' | 'install.ps1', base(req)));
    return true;
  }
  let m = p.match(/^\/host\/bin\/([\w.-]+)$/);
  if (m && (method === 'GET' || method === 'HEAD')) {
    if (!BINARIES.test(m[1]!)) throw new HostError('not found', 404);
    const f = path.join(paths.hostDist, m[1]!);
    let st: fs.Stats;
    try {
      st = fs.statSync(f);
    } catch {
      throw new HostError(`${m[1]} is not built in this install (host/build.sh)`, 404);
    }
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(st.size), 'cache-control': 'no-cache' });
    if (method === 'HEAD') return res.end(), true;
    fs.createReadStream(f).pipe(res);
    return true;
  }
  if (p === '/host/join' && method === 'POST') {
    const ip = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0]!.trim();
    sendJson(res, 200, join(await readBody(req), ip));
    return true;
  }
  m = p.match(/^\/host\/update-check\/([^/]{1,80})$/);
  if (m && (method === 'GET' || method === 'POST')) {
    const r = await updateCheckHook(m[1]!, method, method === 'POST' ? await readBody(req, 4096) : undefined);
    sendJson(res, r.status, r.body);
    return true;
  }
  // GH2: a host worker's git or gh asks for Kriya's GitHub sign-in (host/gitcred.go: the job's guard, with this
  // machine's key, after its own checks of who is asking). The answer is for that one git process; never kept there.
  if (p === '/host/git-credential' && method === 'POST') {
    const mk = machineForKey(req.headers.authorization?.replace(/^Bearer\s+/i, ''));
    if (!mk) throw new HostError('unknown or revoked machine key', 401);
    const r = await gitCredentialHook(mk, await readBody(req, 4096));
    sendJson(res, r.status, r.body);
    return true;
  }
  // REMOTENATIVE1: Kriya's own program on a joined computer says, with that computer's key, that the page with this
  // one-time secret is on it (host/macapp.go cmdHere, osnewappmac.ts).
  if (p === '/host/here' && method === 'POST') {
    const mk = machineForKey(req.headers.authorization?.replace(/^Bearer\s+/i, ''));
    if (!mk) throw new HostError('unknown or revoked machine key', 401);
    if (!hereHook(mk, (await readBody(req, 1024))?.secret)) throw new HostError('no such page, or too late', 403);
    sendJson(res, 200, { ok: true });
    return true;
  }
  m = p.match(/^\/host\/files\/([\w-]{20,64})$/);
  if (m) return await filesRoute(req, res, m[1]!, method), true;
  if (p === '/host/connect') throw new HostError('this is a WebSocket endpoint', 426);
  throw new HostError('not found', 404);
}

// ---------------------------------------------------------------- machine settings (Kriya One: Settings → Machines)

export function update(actor: User | 'cli', id: string, b: any) {
  const m = find(id);
  if (!m) throw new HostError(`no machine ${id}`, 404);
  const fields: string[] = [];
  if (typeof b.label === 'string' && b.label.trim()) (m.label = b.label.trim().slice(0, 40)), fields.push('label');
  if (Array.isArray(b.users)) (m.users = b.users.map(String).filter((u: string) => !!users.byId(u)).slice(0, 200)), fields.push('users');
  if (typeof b.sudo === 'boolean') (m.sudo = b.sudo), fields.push('sudo');
  // HS1: the guard's settings (checked by guard.ts; throws on a bad folder).
  if (b.guard && typeof b.guard === 'object') {
    try {
      m.guard = applyGuard(cleanGuard(m.guard), b.guard);
    } catch (e) {
      throw new HostError((e as Error).message, 400);
    }
    fields.push('guard');
  }
  // HW-CAP: optional power-user per-machine TasksMax / MemoryMax limits (limits.ts).
  if (b.limits !== undefined) {
    try {
      m.limits = b.limits === null ? null : parseMachineLimits(b.limits);
    } catch (e) {
      throw new HostError((e as Error).message, 400);
    }
    fields.push('limits');
  }
  save();
  users.audit(actor, 'host.update', { machine: id, fields, ...(fields.includes('sudo') ? { sudo: m.sudo } : {}), ...(fields.includes('guard') ? { guard: { allowAll: m.guard!.allowAll, unguarded: m.guard!.unguarded, rw: m.guard!.rw, ro: m.guard!.ro, blocked: m.guard!.blocked } } : {}), ...(fields.includes('limits') ? { limits: m.limits ?? null } : {}) });
  publish();
  return m;
}

// ---------------------------------------------------------------- Update Kriya Host (one click, HS1 rollout)

const hostUpdates = new Map<string, { at: number; job: string }>();
const hostUpdateOf = (id: string) => {
  const u = hostUpdates.get(id);
  return u && Date.now() - u.at < 15 * 60_000 ? { at: new Date(u.at).toISOString(), job: u.job } : null;
};

/**
 * The command that updates Kriya Host on a machine in place (docs/HOST.md: the install command without --join updates
 * the binary and restarts the service; its jobs keep running), from this Kriya One's own address as the machine knows
 * it; for several Kriya Ones on one machine, this one's Kriya Host folder and service (onehosts.ts instanceCommands).
 * KH1 `checked`: the binary comes from the Kriya portal for that version and is refused unless its SHA-256 is the one
 * given (from the portal's SHA256SUMS); with a token, install.sh waits for the rejoin and rolls back without it
 * (hostupdate.ts). HOST-UPD2: that one is Kriya's own job there: it is given the address as the machine knows it (install.sh
 * compares it with that Kriya Host's settings) and finds its folder and service by its job (hwupd…), so the instance's
 * folder is not guessed here. Every value is checked here: nothing else reaches the shell line.
 */
export function updateCommand(m: Joined, name = process.env.KRIYA_ONE_NAME ?? '', checked?: { portal: string; version: string; sha256: string; token?: string; wait?: number }) {
  const b = (m.info?.url ?? '').replace(/\/+$/, '');
  if (!b) throw new HostError(`${m.label} hasn't said which Kriya address it uses: run the install command from Settings → Machines there`, 409);
  if (!/^https?:\/\/[^\s'"`;|&$<>()\\]+$/.test(b)) throw new HostError(`${m.label}'s Kriya address isn't a plain http(s) address: run the install command from Settings → Machines there`, 409);
  const named = /^[a-z0-9][a-z0-9-]{0,30}$/.test(name) && name !== 'assistant';
  const env = named && !checked?.token ? { KRIYA_HOST_HOME: `~/.kriya-host-${name}`, KRIYA_HOST_UNIT: `kriya-host-${name}`, KRIYA_HOST_LAUNCHPAD_HEAL: 'off' } : {};
  const win = m.info?.os === 'windows';
  const root = m.info?.root || '';
  const folder = root ? (win ? `${root.replace(/[\\/]+$/, '')}\\.kriya-host-update` : `${root.replace(/\/+$/, '')}/.kriya-host-update`) : '';
  let sh = '';
  let ps = '';
  if (checked) {
    const { portal, version, sha256, token, wait } = checked;
    if (!/^https?:\/\/[^\s'"`;|&$<>()\\]+$/.test(portal)) throw new HostError('the Kriya portal address is not a plain http(s) address', 500);
    if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) throw new HostError(`not a version: ${version}`, 500);
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw new HostError('not a SHA-256', 500);
    if (token !== undefined && !/^[0-9a-f]{32}$/.test(token)) throw new HostError('not an update token', 500);
    const w = Number.isInteger(wait) && wait! > 0 && wait! < 10_000 ? wait! : 180;
    sh = ` -s --${token ? ` --url ${b}` : ''} --portal ${portal} --version ${version} --sha256 ${sha256}${token ? ` --check-token ${token} --wait ${w}` : ''}`;
    ps = `${token ? ` -Url ${b}` : ''} -Portal ${portal} -Version ${version} -Sha256 ${sha256}${token ? ` -CheckToken ${token} -Wait ${w}` : ''}`;
  }
  if (win) {
    const pe = Object.entries(env).map(([k, v]) => `$env:${k}="${v.replace(/^~\//, '$HOME/')}"; `).join('');
    return { shell: 'powershell' as const, folder, script: `${pe}& ([scriptblock]::Create((irm ${b}/host/install.ps1)))${ps}` };
  }
  const se = Object.entries(env).map(([k, v]) => `${k}=${v} `).join('');
  return { shell: 'sh' as const, folder, script: `curl -fsSL ${b}/host/install.sh | ${se}sh${sh}` };
}

/** Update Kriya Host there now: the update command as a task job on the machine (every Kriya Host with task jobs). */
export async function updateHost(actor: User | 'cli', id: string) {
  const m = active(id);
  if (!m) throw new HostError(`no machine ${id}`, 404);
  if (!conns.has(id)) throw new HostError(`${m.label} is offline: update Kriya Host when it is back, or run the install command there`, 503);
  const u = updateCommand(m);
  if (!m.caps?.jobs?.includes('task') || !u.folder) throw new HostError(`${m.label}’s Kriya Host is too old to update itself from here: run this there: ${u.script}`, 409);
  const job = `hwupd${crypto.randomBytes(5).toString('hex')}`;
  await call(id, 'task', { job, folder: u.folder, script: u.script, timeoutS: 900 }, 30_000);
  hostUpdates.set(id, { at: Date.now(), job });
  users.audit(actor, 'host.update-kriya-host', { machine: id, job, from: m.info?.version ?? null });
  publish();
  return { ok: true, job, command: u.script };
}

// KH1, supplied by hostupdate.ts (no import cycle): a machine said hello (joined, rejoined, reconnected), and the
// update check install.sh polls (/host/update-check/<token>: the token is the only key; it reveals one update's state).
type CheckAnswer = { status: number; body: unknown };
let helloHook: (m: Joined) => void = () => {};
/** GH2: Kriya One's GitHub sign-in for a host worker (onehosts.ts sets it); none: "not signed in". */
type CredAnswer = { status: number; body: { username?: string; password?: string; error?: string } };
let gitCredentialHook: (m: Joined, body: any) => Promise<CredAnswer> = async () => ({ status: 404, body: { error: 'not signed in (no GitHub sign-in here)' } });
export function setGitCredentialHook(fn: typeof gitCredentialHook) {
  gitCredentialHook = fn;
}

let hereHook: (m: Joined, secret: unknown) => boolean = () => false;
export const setHereHook = (fn: typeof hereHook) => void (hereHook = fn);

let updateCheckHook: (token: string, method: string, body: any) => Promise<CheckAnswer> = async () => ({ status: 404, body: { error: 'not found' } });
export function setUpdateHooks(fns: { hello: typeof helloHook; check: typeof updateCheckHook }) {
  helloHook = fns.hello;
  updateCheckHook = fns.check;
}

// Supplied by hostworkers.ts (no import cycle): stop the jobs of a revoked machine, count the active ones.
let onRevoke: (id: string) => Promise<void> = async () => {};
let jobsOn: (id: string) => number = () => 0;
export function setJobHooks(fns: { onRevoke: typeof onRevoke; jobsOn: typeof jobsOn }) {
  onRevoke = fns.onRevoke;
  jobsOn = fns.jobsOn;
}

/** Revoke: the key stops working at once, the connection closes, its jobs are stopped. */
export async function revoke(actor: User | 'cli', id: string) {
  const m = find(id);
  if (!m) throw new HostError(`no machine ${id}`, 404);
  if (!m.revokedAt) {
    await onRevoke(id).catch((e) => console.error(`host ${id} revoke:`, (e as Error).message));
    m.revokedAt = now();
    save();
  }
  const c = conns.get(id);
  if (c) {
    c.ws.send({ t: 'revoked' });
    dropConn(c, 'revoked');
    c.ws.close(4401, 'this machine was revoked');
  }
  users.audit(actor, 'host.revoke', { machine: id });
  publish();
  return { ok: true, id, revokedAt: m.revokedAt };
}

/** EN3: record a headless engine sign-in action on a machine (never logs codes or tokens). */
export function auditSignin(actor: User | 'cli', machine: string, details: { engine: SigninEngineId; step: string; status?: string; method?: string; signedIn?: boolean }) {
  users.audit(actor, 'host.engine-signin', { machine, ...details });
  if (details.signedIn) publish();
}

export function forget(actor: User | 'cli', id: string) {
  const s = load();
  const m = s.machines.find((x) => x.id === id);
  if (!m) throw new HostError(`no machine ${id}`, 404);
  if (!m.revokedAt) throw new HostError('revoke it first', 409);
  s.machines = s.machines.filter((x) => x !== m);
  save();
  users.audit(actor, 'host.forget', { machine: id });
  publish();
  return { ok: true };
}

export function commands(b: string, code: string) {
  return {
    sh: `curl -fsSL ${b}/host/install.sh | sh -s -- --join ${code}`,
    ps: `& ([scriptblock]::Create((irm ${b}/host/install.ps1))) -Join ${code}`,
    // With Node.js on the machine (any OS): the launcher from the Kriya portal, which downloads the checked binary
    // (docs/KRIYA-HOST-NPX.md); joins and starts the service.
    npx: `npx -y ${portalUrl()}/kriya-host.tgz join ${b} ${code}`,
  };
}

/** The Kriya portal that serves kriya-host.tgz and the binaries: $KRIYA_PORTAL_URL, else https://getkriya.in. */
export function portalUrl() {
  const u = (process.env.KRIYA_PORTAL_URL || '').replace(/\/+$/, '');
  return /^https?:\/\/[^\s'"`;|&$<>]+$/.test(u) ? u : 'https://getkriya.in';
}

export function builtTargets() {
  try {
    return fs.readdirSync(paths.hostDist).filter((f) => BINARIES.test(f));
  } catch {
    return [];
  }
}

/** Tests: forget connections and the cached state. */
export function _reset() {
  for (const c of conns.values()) dropConn(c, 'reset');
  conns.clear();
  tickets.clear();
  joinTries.clear();
  lastSeenSaved = new Map();
  mtime = -2;
}
