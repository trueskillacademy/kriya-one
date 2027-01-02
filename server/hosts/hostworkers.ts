import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { ApiErrors, apiErrorView, DELIVERY_NOTE, graceMs as apiErrorGraceMs, HELD_NOTE, waitingNote, isApiErrorText, type Delivery } from '../apiretry.ts';
import * as limits from '../limits.ts';
import { LOGIN_EXPIRED_TEXT, promptHead, promptLostMs, promptOnScreen, PROMPT_TRIES, promptStillPending, readScreen, ScreenAge, unstick, type ScreenRead } from '../screen.ts';
import { rateLimits } from '../usage.ts';
import * as engineUsage from '../engineusage.ts';
import { emit } from './bus.ts';
import * as users from './users.ts';
import { config, HOME, paths } from './config.ts';
import * as gortexhost from './gortexhost.ts';
import * as hostlink from './hostlink.ts';
import * as machines from './machines.ts';
import { shQuote, type Machine } from './machines.ts';
import * as registry from './registry.ts';
import { HostError, type Agent } from './registry.ts';
import { agentUsage } from './usage.ts';
import { agyScreen, hostAgySignedIn, runAgyTurn } from './agyhost.ts';
import { codexScreen, hostCodexSandbox, hostCodexSignedIn, NO_SANDBOX_NOTE, runCodexTurn } from './codexhost.ts';
import { joinedEngineScreen, runJoinedEngineTurn, type Engine } from './enginehost.ts';
import { AGY_MODEL_RE, HOST_NOT_SIGNED_IN as AGY_HOST_NOT_SIGNED_IN } from '../agyproto.ts';
import { HOST_NOT_SIGNED_IN } from '../codexproto.ts';
import { claudeLines, ENGINE_LABEL, engineSession, isEngineHarness, NO_STEPS_NOTE, rawTurn, STEPS_FILE, turnRecorder, type EngineHarness } from '../enginesteps.ts';
import { localEnv, localLabel, NO_LLM, seedScript } from '../localproto.ts';
import { taskLine } from '../taskline.ts';
import { claudeTranscriptPath, remoteTranscriptTest } from '../claudetranscript.ts';
import { winHookWord, withPowerShell } from '../claudecode.ts';
import { cliBinDir, cliPathShellSnippet, endedWithoutReportResult } from '../kriyatool.ts';
import { buildToolsEnv, progToolsPathShellSnippet, toolsView } from '../progtools.ts';
import type { Endpoint } from './opencodehost.ts';
import { cleanFolderAsks, extraFolders, guardBriefLine, guardEvents, guardHint, guardStatus, policyFor, type FolderAsk } from './guard.ts';
import { CLAUDE_SLIM_ENV, claudeEssentialAllow, claudeToolNames, claudeToolsArg, parseToolset, resolveToolset, shellRulesLine, slim, softShellSupported, ToolsetError, toolsShown, type Resolved, type Toolset } from '../toolset.ts';

/** The shared folder as the agent's container sees it. */
const sharedMount = () => ({ host: config.sharedDir, container: '/shared', mode: 'rw' as const });
/** The llm service for `local` host workers. Kriya One has none for machines yet (the agent's own llm services are
 * addressed from inside its container), so a `local` host worker is refused with NO_LLM. */
/**
 * EN1: an engine (harness × model endpoint) by its id, for spawn_host_worker's `engine`. Kriya One's engine registry
 * provides it (onehosts.ts setEngineResolver); none here: `engine` is refused.
 */
export type ResolvedEngine = { id: string; label: string; harness: 'claude' | 'codex' | 'opencode' | 'pi' | 'qwen'; endpoint: Endpoint | null; effort?: string; temperature?: number; toolset?: Toolset; shellSoft?: boolean };
export const services = {
  localLlm: (_agentId: string): { url: string; model?: string; token?: string } | null => null,
  resolveEngine: (_agentId: string, _engineId: string): ResolvedEngine | null => null,
};
export const setEngineResolver = (fn: typeof services.resolveEngine) => void (services.resolveEngine = fn);

// Host workers: Claude Code sessions the launchpad runs directly on the host (tmux socket upa-host, as the launchpad's
// user) for an agent that may ask for them (agent.hostWorkers). By default one starts at once from the brief the agent
// sends; with the agent's "Ask me before each host worker" (agent.hostWorkersAsk), or a brief that lifts a guard rail
// (`allow`), only with an approval the user granted in that agent (the spec comes from the approval, read back from
// the agent's server). Every start is logged in host-workers-audit.jsonl. They report with the same MCP verbs
// as upa workers (progress / ask_master / finish, served on /hw/mcp), and what the agent must know (finished, asks,
// stalled, stopped) is relayed into its inbox through POST /api/inbound/host-worker. State survives restarts.
// A worker can also run on another machine of the cluster (machines.ts; `target` in the approved brief): the same
// session in tmux on that node, driven over ssh, reporting to the launchpad's ConnectX address (or a reverse tunnel).
// Or on a machine joined with Kriya Host (hostlink.ts): the same session in tmux there, driven through the machine's own
// outward connection (a fixed set of calls), reporting to the launchpad's HTTPS address; the folder is copied from the
// shared folder before the start and back at the finish. Codex and Antigravity host workers run there too: the
// machine's own engine, one turn at a time in its job supervisor (enginehost.ts, host/engine.go).

const execFileP = promisify(execFile);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();

// queued (0.4.14): waits to start, for the agent's "Most host workers at once" or its machine's free memory (queuedBecause).
export type HostWorkerStatus = 'queued' | 'starting' | 'working' | 'idle' | 'done' | 'failed' | 'blocked' | 'stalled' | 'stopped';
export const ALLOW_KEYS = ['sudo', 'restart-controlpanel', 'delete-outside-folder'] as const;
type AllowKey = (typeof ALLOW_KEYS)[number];

/** What the agent asked for (in the request, or stored in the approval the user granted). */
export type Spec = {
  name: string;
  task: string;
  approach: string;
  verification: string;
  folder: string;
  extra_dirs: string[];
  model: string;
  effort: string;
  allow: AllowKey[];
  // The machine (machines.ts id); absent = master.
  target?: string;
  // What it runs on (docs/HARNESSES.md); absent = Claude Code.
  harness?: 'codex' | 'agy' | 'local' | 'opencode' | 'pi' | 'qwen';
  // EN1: the engine it was asked for (its id and name) and the model endpoint the harness runs on (Claude Code, Codex
  // on a joined machine; OpenCode always). Without one, the harness's own account.
  engine?: { id: string; label: string };
  endpoint?: Endpoint;
  // HS1: folders on the joined machine the brief asks for beyond its guard settings (one approval for them).
  machine_folders?: FolderAsk[];
  // NAT-SHELL1 (0.5.4): tools the worker's model gets ("shell" | custom list; absent = full).
  toolset?: Toolset;
  // NAT-SHELL2 (0.5.5): opt-in soft shell-first steering via system instruction (Codex, Antigravity, OpenCode).
  shellSoft?: boolean;
  // (network / docker: an older brief's; ignored since 9 Dec 2026: the network and Docker are open.)
  // A task job (joined machines): a fixed script, no AI session; its timeout in seconds.
  kind?: 'task';
  script?: string;
  timeout_s?: number;
};

export type HostWorker = {
  id: string;
  agent: string;
  // '' when it started without an approval.
  approvalId: string;
  name: string;
  task: string;
  approach: string;
  verification: string;
  // Host paths (container paths under one of the agent's mounts are translated).
  folder: string;
  extraDirs: string[];
  model: string;
  effort: string;
  allow: AllowKey[];
  // Where it runs (machines.ts id). Older state has none: master.
  machine?: string;
  // rsync machines: the folder was copied to the node.
  synced?: boolean;
  // Joined machines: the folder there (under the machine's root), and the launchpad's address the worker reports to.
  remoteFolder?: string;
  reportUrl?: string;
  status: HostWorkerStatus;
  // While queued: why it waits, in words for people.
  queuedBecause?: string;
  progress: { ts: string; text: string }[];
  result: { status: string; summary: string; verification: string; outputs: string[] } | null;
  pending: string[];
  // What it was given last and is not known to have reached its session yet: put back when it doesn't (COMPACT-STUCK1).
  inflight?: { brief: boolean; messages: string[] } | null;
  briefSent: boolean;
  nudges: number;
  awaitingAnswer: boolean;
  // The open question from ask_master (cleared by the answer).
  question?: string | null;
  finishedThisTurn: boolean;
  // NOTIF1: its finish report is not on its way yet (the folder is being copied back); sent again after a restart.
  reportDue?: { status: string; text: string; at: string } | null;
  // The turn in flight (sentAt in ms): resumed after a launchpad restart. `delivered`: messages pasted into it mid-turn.
  // `head`: how its prompt begins, to see after a restart whether it ever arrived.
  turn: { sentAt: number; delivered?: number; head?: string } | null;
  // Waiting for the Claude plan's reset (server/limits.ts): its turn hit the usage limit, or new turns are held at 95%.
  limitWait?: { until: number; kind: 'limit' | 'hold' } | null;
  // Codex (codexhost.ts) or Antigravity (agyhost.ts) instead of Claude Code, and the thread / conversation its next
  // turn resumes; or Claude Code on the agent's llm service (local: its own Claude Code home, no login).
  harness?: 'codex' | 'agy' | 'local' | 'opencode' | 'pi' | 'qwen';
  threadId?: string | null;
  // EN1: the engine (harness × model endpoint) and its endpoint (the key with it: kept in this state file only).
  engine?: { id: string; label: string };
  endpoint?: Endpoint;
  // Codex only: its sandbox can't start on that machine, so it runs without it (codexhost.ts NO_SANDBOX_NOTE).
  noSandbox?: boolean;
  // HS1: the folders its approved brief added to the machine's guard (guard.ts).
  guardFolders?: FolderAsk[];
  // NAT-SHELL1 (0.5.4): the worker's toolset ("shell" | custom list; absent = full), and the card's "Tools the model got" line.
  toolset?: Toolset;
  toolsShown?: string;
  toolsetNote?: string;
  // NAT-SHELL2 (0.5.5): opt-in soft shell-first steering via system instruction (Codex, Antigravity, OpenCode).
  shellSoft?: boolean;
  // A task job: the script (PowerShell on Windows, sh elsewhere) run once in the folder on a joined machine, no AI
  // session; started there (taskStarted) and polled until it exits, then copied back and reported.
  kind?: 'task';
  script?: string;
  timeoutS?: number;
  taskStarted?: boolean;
  sessionId: string;
  token: string;
  createdAt: string;
  finishedAt: string | null;
};

type Relay = { id: string; agent: string; worker: string; status: string; from: string; text: string; ts: string; tries: number; next: number; error?: string };
type State = { workers: HostWorker[]; relays: Relay[]; usedApprovals: string[] };

const TERMINAL: HostWorkerStatus[] = ['done', 'failed', 'blocked', 'stalled', 'stopped'];
const NUDGES = 2;
const TURN_TIMEOUT_MS = 4 * 60 * 60_000;
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

let state: State = { workers: [], relays: [], usedApprovals: [] };

// Machines joined with Kriya Host, as machines.ts machines (share 'joined', no ssh): a revoked one is disabled.
const joinedMachine = (j: hostlink.Joined): Machine => ({ id: j.id, label: j.label, ssh: null, cxIp: null, launchpadIp: null, claude: j.caps?.claude?.path || 'claude', share: 'joined', home: j.info?.home || '/', report: 'direct', tunnelPort: 0, enabled: !j.revokedAt });
machines.setJoined(() => hostlink.all().map(joinedMachine));
const pumping = new Set<string>();
// Item 93: turns that ended on an API error (server/apiretry.ts), and finish reports held until their turn ends.
const apiErrors = new ApiErrors();
const heldReports = new Set<string>();

// ---------------------------------------------------------------- state

export function load() {
  try {
    const s = JSON.parse(fs.readFileSync(paths.hostWorkers, 'utf8'));
    state = { workers: s.workers ?? [], relays: s.relays ?? [], usedApprovals: s.usedApprovals ?? [] };
  } catch {
    state = { workers: [], relays: [], usedApprovals: [] };
  }
}

function save() {
  // 0600: it holds the workers' MCP tokens.
  registry.writeJson(paths.hostWorkers, state, 0o600);
}

function update<T>(fn: () => T): T {
  const r = fn();
  save();
  return r;
}

const publish = () => emit({ type: 'host-workers' });

export function find(id: string) {
  return state.workers.find((w) => w.id === id) ?? null;
}

function need(id: string, agent?: string) {
  const w = find(id) ?? (agent ? state.workers.findLast((x) => x.agent === agent && x.name === id) : null);
  if (!w || (agent && w.agent !== agent)) throw new HostError(`no host worker ${id}`, 404);
  return w;
}

const tmuxName = (w: HostWorker) => `upa-hw-${w.id}`;
const isTask = (w: HostWorker) => w.kind === 'task';

// ---------------------------------------------------------------- the queue (0.4.14)
// No fixed cap on host workers (0.4.13 refused a 7th per agent). The user may set one ("Most host workers at once",
// agent.hostWorkersMax; 0 or absent = no limit, the default) and turn on a per-machine low-memory guard
// (agent.hostWorkersLowMemory, off by default). Either way a new host worker over it waits in a queue, with the reason
// said, and starts by itself in order; it is never refused. Task jobs (no AI session) never count and never wait.

const minFreeBytes = () => (Number(process.env.LP_HOST_MIN_FREE_MB) || 2048) * 1024 * 1024;

/** The machine's free memory in bytes (MemAvailable), or null when unknown (then the guard doesn't hold it). */
function freeMemory(machineId: string | undefined): number | null {
  const j = hostlink.find(machineId ?? '');
  if (j) return typeof j.caps?.memAvail === 'number' && j.caps.memAvail > 0 ? j.caps.memAvail : null;
  if ((machineId ?? machines.MASTER) !== machines.MASTER) return null;
  try {
    const kb = Number(/^MemAvailable:\s+(\d+)/m.exec(fs.readFileSync('/proc/meminfo', 'utf8'))?.[1]);
    if (kb > 0) return kb * 1024;
  } catch {}
  return os.freemem();
}

const mb = (b: number) => `${Math.round(b / 1024 / 1024).toLocaleString('en')} MB`;
const machineName = (w: HostWorker) => hostlink.find(w.machine ?? '')?.label ?? machines.find(w.machine ?? machines.MASTER)?.label ?? w.machine ?? machines.MASTER;

/** Why this host worker must wait to start now, or null. */
function waitReason(w: HostWorker): string | null {
  if (isTask(w)) return null;
  const a = registry.load(w.agent);
  const cap = Number(a?.hostWorkersMax);
  if (Number.isInteger(cap) && cap > 0) {
    const running = state.workers.filter((x) => x.agent === w.agent && x.id !== w.id && !isTask(x) && x.status !== 'queued' && !TERMINAL.includes(x.status)).length;
    if (running >= cap) return `${a?.name ?? w.agent} runs at most ${cap} host worker${cap === 1 ? '' : 's'} at once (Settings → Machines → "Most host workers at once"), and ${running} ${running === 1 ? 'is' : 'are'} running; it starts when one ends`;
  }
  if (a?.hostWorkersLowMemory === true) {
    const free = freeMemory(w.machine);
    if (free !== null && free < minFreeBytes()) return `${machineName(w)} has ${mb(free)} of free memory, under ${mb(minFreeBytes())} (Settings → Machines → "Wait while a machine is low on memory"); it starts when there is enough, or when that is turned off`;
  }
  return null;
}

/** Start what waited and may start now, oldest first (each start counts for the next). */
export function releaseQueued() {
  const queued = state.workers.filter((w) => w.status === 'queued').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const held = new Set<string>();
  for (const w of queued) {
    // In order per agent: one that must wait keeps the later ones of its agent waiting too (except for memory, per machine).
    const why = held.has(w.agent) ? w.queuedBecause ?? null : waitReason(w);
    if (why) {
      if (why !== w.queuedBecause) update(() => (w.queuedBecause = why));
      if (!/free memory/.test(why)) held.add(w.agent);
      continue;
    }
    update(() => {
      w.status = 'starting';
      delete w.queuedBecause;
      w.progress.push({ ts: now(), text: 'Started: it waited in the queue until now.' });
    });
    relay(w, 'started', 'It waited in the queue and has started now.');
    publish();
    void pump(w.id);
  }
}
/** A Codex or Antigravity worker: its turns are processes of their own, not a session typed into. */
const isEngine = (w: HostWorker) => w.harness === 'codex' || w.harness === 'agy' || w.harness === 'opencode' || w.harness === 'pi' || w.harness === 'qwen';
/** Paths on a joined machine, in its own OS's form (Windows: C:\\Users\\…). */
const jpath = (j: Machine) => (hostlink.find(j.id)?.info?.os === 'windows' ? path.win32 : path.posix);
const onWindows = (j: Machine | null) => !!j && hostlink.find(j.id)?.info?.os === 'windows';
// On another machine the state folder is on that node, under its home (the launchpad's root is not there).
const remoteRoot = (m: Machine) => path.posix.join(m.home, '.upa-host-workers');
const stateDir = (w: HostWorker) => {
  const j = joinedOf(w);
  if (j) return jpath(j).join(hostlink.find(j.id)?.info?.stateRoot || jpath(j).join(j.home, '.kriya-host', 'jobs'), w.id);
  const m = remoteOf(w);
  return m ? path.posix.join(remoteRoot(m), w.id) : paths.hostWorkerDir(w.id);
};
const label = (w: HostWorker) => `host worker ${w.name}`;
export const attachCommand = (w: HostWorker) => {
  const local = `tmux -L ${config.hostTmuxSocket} attach -t ${tmuxName(w)}`;
  const j = joinedOf(w);
  if (j && (isTask(w) || isEngine(w) || hostlink.find(j.id)?.caps?.pty === 'conpty' || hostlink.find(j.id)?.caps?.pty === 'jobd')) return `(no attach on ${j.label}: get_host_worker with screen shows its ${isTask(w) ? 'output' : isEngine(w) ? 'last turn' : 'screen'})`;
  if (j) return `tmux -L ${hostlink.TMUX_SOCKET} attach -t ${tmuxName(w)}   (on ${j.label})`;
  const m = remoteOf(w);
  return m ? `ssh -t -F ${machines.sshConfig()} ${m.ssh} ${local}` : local;
};

function setStatus(w: HostWorker, status: HostWorkerStatus) {
  const was = w.status;
  update(() => {
    w.status = status;
    w.finishedAt = TERMINAL.includes(status) ? now() : null;
    if (status !== 'queued') delete w.queuedBecause;
  });
  publish();
  // One ended (or a queued one was stopped): one that waits may start.
  if (TERMINAL.includes(status) && !TERMINAL.includes(was)) queueMicrotask(releaseQueued);
}

// ---------------------------------------------------------------- views

function statusFile(w: HostWorker): any {
  if (remoteOf(w) || joinedOf(w)) return remoteStatus.get(w.id) ?? null;
  try {
    return JSON.parse(fs.readFileSync(path.join(stateDir(w), 'status.json'), 'utf8'));
  } catch {
    return null;
  }
}

/** NAT-SHELL1/2: resolve a host worker's toolset for its harness and model vision. */
export function resolvedToolsetOf(w: HostWorker): Resolved {
  const h = w.harness ?? 'claude';
  const vision = w.endpoint ? w.endpoint.vision === true : h === 'local' ? false : true;
  return resolveToolset(w.toolset, h, vision, { shellSoft: !!w.shellSoft });
}

export function view(w: HostWorker, full = true) {
  const st = statusFile(w);
  const agent = registry.load(w.agent);
  const ts = isTask(w) ? null : resolvedToolsetOf(w);
  const shown = ts ? (w.toolsShown ?? toolsShown(ts, w.harness ?? 'claude')) : null;
  const tsNote = ts ? (w.toolsetNote ?? ts.note) : undefined;
  return {
    id: w.id,
    name: w.name,
    agent: w.agent,
    agentName: agent?.name ?? w.agent,
    status: w.status,
    harness: w.harness ?? 'claude',
    harnessLabel: isTask(w) ? `Task (${hostlink.find(w.machine ?? '')?.caps?.shell ?? 'script'})` : w.engine ? w.engine.label : w.harness === 'codex' ? 'Codex' : w.harness === 'agy' ? 'Antigravity' : w.harness === 'opencode' ? 'OpenCode' : w.harness === 'pi' ? 'Pi' : w.harness === 'qwen' ? 'Qwen Code' : w.harness === 'local' ? localLabel(w.model) : 'Claude Code',
    kind: w.kind ?? 'claude',
    ...(isTask(w) && full ? { script: w.script, timeoutS: w.timeoutS } : {}),
    ...(!isTask(w) ? { toolset: w.toolset ?? 'full', toolsShown: shown, ...(tsNote ? { toolsetNote: tsNote } : {}), ...(ts?.shellSoft ? { shellSoft: true } : {}) } : {}),
    machine: w.machine ?? machines.MASTER,
    machineLabel: machines.find(w.machine ?? machines.MASTER)?.label ?? w.machine ?? machines.MASTER,
    model: w.model,
    effort: w.effort,
    // On a joined machine: where it works there, and the shared folder it is copied from and back to.
    folder: w.remoteFolder ?? w.folder,
    ...(w.remoteFolder ? { sharedFolder: containerFolder(w) } : {}),
    extraDirs: w.extraDirs,
    allow: w.allow,
    ...(w.noSandbox ? { noSandbox: true, sandboxNote: NO_SANDBOX_NOTE } : {}),
    ...(w.guardFolders?.length ? { guardFolders: w.guardFolders } : {}),
    // FG1: the task in one line, redacted, also in the short view (the Fleet map's popover).
    taskLine: taskLine(w.task),
    ...(full ? { task: w.task, approach: w.approach, verification: w.verification } : {}),
    progress: w.progress.slice(full ? -20 : -3),
    result: w.result,
    awaitingAnswer: w.awaitingAnswer,
    queued: w.pending.length,
    // NOTIF1: it finished, and the report has not reached the agent since then.
    ...(reportSince(w) ? { reportSince: reportSince(w) } : {}),
    // COMPACT-STUCK1: it counts as working, but its session shows an idle prompt since then (the watchdog flags it).
    ...(w.status === 'working' && w.turn && looks.get(w.id)?.idleAt ? { idleSince: new Date(looks.get(w.id)!.idleAt!).toISOString() } : {}),
    ...(w.status === 'queued' ? { queuedBecause: w.queuedBecause ?? null } : {}),
    apiError: apiErrorView(apiErrors.get(w.id)),
    question: w.awaitingAnswer ? (w.question ?? null) : null,
    // What the harness can't report (Codex: cost, context; local: Claude Code's estimates of them) is null: unknown.
    costUsd: w.harness === 'local' || w.endpoint ? null : (st?.cost?.total_cost_usd ?? null),
    contextPct: w.harness === 'local' || w.endpoint ? null : (st?.context_window?.used_percentage ?? null),
    tokens: st?.usage ?? null,
    attach: attachCommand(w),
    waitingForReset: w.limitWait?.until ?? null,
    waitingLabel: w.limitWait ? `waiting for reset (${limits.resetClock(w.limitWait.until, config.timezone)})` : null,
    approvalId: w.approvalId,
    createdAt: w.createdAt,
    finishedAt: w.finishedAt,
  };
}

const reportSince = (w: HostWorker) => w.reportDue?.at ?? state.relays.find((r) => r.worker === w.id && ['done', 'failed', 'blocked'].includes(r.status))?.ts ?? null;

export const list = (agent?: string) =>
  state.workers
    .filter((w) => !agent || w.agent === agent)
    .slice(-50)
    .reverse()
    .map((w) => view(w, false));

// ---------------------------------------------------------------- tmux on the host (or on another machine, over ssh)

/** The environment a host worker gets: the basics of a login, nothing from the launchpad's secrets. */
export function workerEnv(): Record<string, string> {
  const basePath = [path.join(HOME, '.local', 'bin'), process.env.PATH || '/usr/local/bin:/usr/bin:/bin', cliBinDir()].join(':');
  // NAT-TOOLS1 + NAT-SHELL1: expose bundled Node.js (without shadowing a user's newer node), Kriya managed tools,
  // Kriya npm cache/prefix, and bin/kriya-cli (`kriya` / `kriya-tool`).
  const toolsEnv = buildToolsEnv({ env: { ...process.env, HOME, PATH: basePath } });
  const env: Record<string, string> = {
    HOME,
    USER: process.env.USER || os.userInfo().username,
    LOGNAME: process.env.LOGNAME || os.userInfo().username,
    SHELL: process.env.SHELL || '/bin/bash',
    ...toolsEnv,
    LANG: process.env.LANG || 'C.UTF-8',
    TERM: 'xterm-256color',
  };
  // systemctl --user and systemd-run need these; they carry no secrets.
  for (const k of ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'TZ']) if (process.env[k]) env[k] = process.env[k]!;
  for (const k of config.hostWorkerEnv) if (process.env[k] !== undefined) env[k] = process.env[k]!;
  return env;
}

/** The launchpad env vars passed on to workers (LP_HOST_WORKER_ENV): on another machine they go in a 0600 file, read once at start. */
function passedEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of config.hostWorkerEnv) if (process.env[k] !== undefined && /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) env[k] = process.env[k]!;
  return env;
}

type Res = { code: number; stdout: string; stderr: string };

const machineOf = (w: HostWorker): Machine => machines.find(w.machine ?? machines.MASTER) ?? (w.machine && w.machine !== machines.MASTER ? goneMachine(w.machine) : machines.need(machines.MASTER));
// A joined machine that was forgotten: nothing reaches it any more (never the master in its place).
const goneMachine = (id: string): Machine => ({ id, label: id, ssh: null, cxIp: null, launchpadIp: null, claude: 'claude', share: 'joined', home: '/', report: 'direct', tunnelPort: 0, enabled: false });
const remoteOf = (w: HostWorker) => {
  const m = machineOf(w);
  return machines.isRemote(m) ? m : null;
};
const joinedOf = (w: HostWorker) => {
  const m = w.machine ? machines.find(w.machine) : null;
  return m?.share === 'joined' ? m : null;
};
// ssh failed (unreachable node, timeout), as opposed to the command failing on the node.
const sshFailed = (r: Res) => r.code === 255 || r.code === 124 || r.code === 127;

async function localTmux(args: string[], timeoutMs = 10_000): Promise<Res> {
  try {
    const r = await execFileP('tmux', ['-L', config.hostTmuxSocket, ...args], { timeout: timeoutMs, env: workerEnv(), maxBuffer: 8 * 1024 * 1024 });
    return { code: 0, stdout: r.stdout, stderr: r.stderr };
  } catch (e: any) {
    return { code: typeof e.code === 'number' ? e.code : 1, stdout: String(e.stdout ?? ''), stderr: String(e.stderr ?? e.message) };
  }
}

const tmuxLine = (args: string[]) => ['tmux', '-L', config.hostTmuxSocket, ...args].map(shQuote).join(' ');

/** tmux for this worker, where it runs. `input` is stdin (remote load-buffer). */
function tmux(w: HostWorker, args: string[], input?: string): Promise<Res> {
  const j = joinedOf(w);
  if (j) return joinedCall<Res>(j, 'tmux', { args, input: input ?? null }).catch((e) => ({ code: 255, stdout: '', stderr: (e as Error).message }));
  const m = remoteOf(w);
  return m ? machines.sh(m, tmuxLine(args), { input }) : localTmux(args);
}

const hasSession = async (w: HostWorker) => (await tmux(w, ['has-session', '-t', `=${tmuxName(w)}`])).code === 0;
const capture = async (w: HostWorker, lines = 120) => {
  const r = await tmux(w, ['capture-pane', '-p', '-J', '-t', `=${tmuxName(w)}:`, '-S', `-${lines}`]);
  return r.code === 0 ? r.stdout : '';
};

async function localClaudeRunning(name: string) {
  const r = await localTmux(['display-message', '-p', '-t', `=${name}:`, '#{pane_pid} #{pane_current_command}']);
  if (r.code !== 0) return false;
  const [pid, ...cmd] = r.stdout.trim().split(' ');
  if (/claude|node/.test(cmd.join(' '))) return true;
  try {
    for (const c of fs.readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim().split(/\s+/).filter(Boolean)) {
      // comm can be a thread name (node 24 says "MainThread"), so look at the command line too.
      const cmdline = fs.readFileSync(`/proc/${c}/cmdline`, 'utf8').split('\0').slice(0, 2).join(' ');
      if (/claude|node/.test(fs.readFileSync(`/proc/${c}/comm`, 'utf8')) || /claude|node/.test(cmdline)) return true;
    }
  } catch {}
  return false;
}

/** The same check on another machine, in one round trip with the screen: @exists, @running, then the pane. */
function remotePaneScript(name: string, lines: number) {
  const t = (args: string[]) => tmuxLine(args);
  return [
    `${t(['has-session', '-t', `=${name}`])} 2>/dev/null || { echo @gone; exit 0; }`,
    'echo @exists',
    `set -- $(${t(['display-message', '-p', '-t', `=${name}:`, '#{pane_pid} #{pane_current_command}'])} 2>/dev/null)`,
    'run=no',
    'case "$2" in *claude*|*node*) run=yes ;; esac',
    'if [ $run = no ] && [ -n "$1" ]; then for c in $(cat /proc/$1/task/$1/children 2>/dev/null); do',
    '  if grep -qE "claude|node" /proc/$c/comm 2>/dev/null || tr "\\0" " " < /proc/$c/cmdline 2>/dev/null | grep -qE "claude|node"; then run=yes; break; fi',
    'done; fi',
    'echo "@running $run"',
    'echo @pane',
    `${t(['capture-pane', '-p', '-J', '-t', `=${name}:`, '-S', `-${lines}`])}`,
  ].join('\n');
}

/**
 * A call on a joined machine. Once revoked its connection is closed, so calls fail; until then (stopping its jobs
 * while it is being revoked) they still go through.
 */
function joinedCall<T>(m: Machine, op: string, args: Record<string, unknown>, timeoutMs?: number) {
  return hostlink.call<T>(m.id, op, args, timeoutMs);
}

type Pane = { exists: boolean; running: boolean; text: string };
const joinedPane = (w: HostWorker, j: Machine, lines: number) => joinedCall<Pane>(j, 'pane', { job: w.id, lines });

async function claudeRunning(w: HostWorker) {
  const j = joinedOf(w);
  if (j) return (await joinedPane(w, j, 1).catch(() => null))?.running === true;
  const m = remoteOf(w);
  if (!m) return localClaudeRunning(tmuxName(w));
  const r = await machines.sh(m, remotePaneScript(tmuxName(w), 1));
  return /^@running yes$/m.test(r.stdout);
}

async function readPane(w: HostWorker): Promise<ScreenRead & { exists: boolean }> {
  const j = joinedOf(w);
  if (j) {
    const r = await joinedPane(w, j, 120).catch(() => null);
    // Offline: nothing is known, so nothing is concluded (a turn keeps waiting until the machine is back).
    if (!r) return { exists: true, status: 'starting', waitingFor: `${j.id} offline`, activity: null };
    if (!r.exists) return { exists: false, status: 'exited', waitingFor: null, activity: null };
    return { exists: true, ...(await settle(w, r.text, readScreen(r.text, r.running))) };
  }
  const m = remoteOf(w);
  if (!m) {
    if (!(await hasSession(w))) return { exists: false, status: 'exited', waitingFor: null, activity: null };
    const [text, running] = await Promise.all([capture(w), localClaudeRunning(tmuxName(w))]);
    return { exists: true, ...(await settle(w, text, readScreen(text, running))) };
  }
  const r = await machines.sh(m, remotePaneScript(tmuxName(w), 120));
  // The node didn't answer: nothing is known, so nothing is concluded (a turn keeps waiting).
  if (sshFailed(r) || !/^@(gone|exists)$/m.test(r.stdout)) return { exists: true, status: 'starting', waitingFor: `${m.id} unreachable`, activity: null };
  if (/^@gone$/m.test(r.stdout)) return { exists: false, status: 'exited', waitingFor: null, activity: null };
  const text = r.stdout.split(/^@pane$/m)[1]?.replace(/^\n/, '') ?? '';
  return { exists: true, ...(await settle(w, text, readScreen(text, /^@running yes$/m.test(r.stdout)))) };
}

const ages = new Map<string, ScreenAge>();
// The screen as last read, how long it has not changed, and since when it shows an idle prompt (null: it doesn't).
const looks = new Map<string, { text: string; unchangedMs: number; idleAt: number | null }>();

/** The safety net for a misread (screen.ts unstick): working on a screen unchanged for a while, after the Stop hook, is idle. */
async function settle(w: HostWorker, text: string, r: ScreenRead): Promise<ScreenRead> {
  let age = ages.get(w.id);
  if (!age) ages.set(w.id, (age = new ScreenAge()));
  const unchanged = age.unchangedFor(text);
  if (r.status === 'working' && unchanged >= config.staleBusyMs) r = unstick(r, unchanged, !!(await stopFile(w).catch(() => null)), config.staleBusyMs);
  looks.set(w.id, { text, unchangedMs: unchanged, idleAt: r.status === 'idle' ? (looks.get(w.id)?.idleAt ?? Date.now()) : null });
  return r;
}

/**
 * The tmux server runs in its own systemd user scope, so host workers outlive a restart of the launchpad's unit.
 * It is started with workerEnv(), which every session then inherits. On another machine, with the same clean env.
 */
async function ensureServer(w: HostWorker) {
  const m = remoteOf(w);
  if (m) {
    const env = 'env -i HOME="$HOME" USER="$(id -un)" LOGNAME="$(id -un)" SHELL=/bin/bash PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin" LANG=C.UTF-8 TERM=xterm-256color ${XDG_RUNTIME_DIR:+XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR"} ${DBUS_SESSION_BUS_ADDRESS:+DBUS_SESSION_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS"}';
    const start = tmuxLine(['new-session', '-d', '-s', 'upa-host-keepalive', 'tail -f /dev/null']);
    await machines.sh(m, `${tmuxLine(['list-sessions'])} >/dev/null 2>&1 && exit 0\n[ -n "$XDG_RUNTIME_DIR" ] || export XDG_RUNTIME_DIR=/run/user/$(id -u)\n${env} systemd-run --user --scope --quiet --collect --unit=upa-host-tmux-$(date +%s%N) ${start} 2>/dev/null || ${env} ${start}`);
    return;
  }
  if ((await localTmux(['list-sessions'])).code === 0) return;
  try {
    await execFileP('systemd-run', ['--user', '--scope', '--quiet', '--collect', `--unit=upa-host-tmux-${Date.now()}`, 'tmux', '-L', config.hostTmuxSocket, 'new-session', '-d', '-s', 'upa-host-keepalive', 'tail -f /dev/null'], {
      timeout: 10_000,
      env: { ...workerEnv(), XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.() ?? 1000}` },
    });
  } catch {
    /* no systemd user session (tests, containers): the first new-session starts the server */
  }
}

/** A local worker's own Claude Code home (no login in it), in its state folder. */
const localHome = (w: HostWorker) => path.join(stateDir(w), 'claude-local');

// NAT-SESSRP1: the realpath of the folder, as Claude Code names it (server/claudetranscript.ts).
const transcriptPath = (home: string, cwd: string, sid: string, claudeHome = path.join(home, '.claude')) => claudeTranscriptPath(claudeHome, cwd, sid);

/** Permission rules: upa's worker set, plus the host's guard rails unless the approval lifts them. */
export function settingsFor(w: HostWorker) {
  const m = remoteOf(w);
  const j = joinedOf(w);
  const info = j ? hostlink.find(j.id)?.info : null;
  const home = j ? (info?.home ?? j.home) : (m?.home ?? HOME);
  // On a joined machine the kriya-host binary is the hook (no bash or jq needed there).
  // Windows: one word that Git Bash and PowerShell both run (claudecode.ts winHookWord).
  // R14: as that Kriya Host (KRIYA_HOST_HOME), also a second one: else the hook checks HW_STATE against
  // ~/.kriya-host/jobs, writes no stop.json, and the turn never ends here. Windows: kriya-host sets it (newer ones).
  const base = j ? joinedHostBase(j) : null;
  const windows = info?.os === 'windows';
  const asHost = base && !windows ? `KRIYA_HOST_HOME=${shQuote(base)} ` : '';
  const hook = j ? `${windows ? winHookWord(info?.exe || 'kriya-host.exe') : `${asHost}${shQuote(info?.exe || 'kriya-host')}`} hook` : m ? path.posix.join(stateDir(w), 'host-worker-hook') : paths.hostWorkerHook;
  const deny = ['AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode'];
  if (!w.allow.includes('sudo')) deny.push('Bash(sudo:*)', 'Bash(su:*)', 'Bash(pkexec:*)', 'Bash(doas:*)');
  // Windows has a sudo too (11 24H2), and runas; its worker can't answer the question either would ask.
  if (windows && !w.allow.includes('sudo')) deny.push('PowerShell(sudo:*)', ...['PowerShell', 'Bash'].flatMap((t) => [`${t}(runas:*)`, `${t}(*-Verb*RunAs*)`]));
  if (!w.allow.includes('restart-controlpanel')) {
    for (const verb of ['restart', 'stop', 'kill', 'disable', 'reload', 'try-restart', 'reload-or-restart']) deny.push(`Bash(systemctl ${verb} controlpanel:*)`, `Bash(systemctl --user ${verb} controlpanel:*)`);
  }
  // The launchpad's state and every agent's secrets, and the host's Claude login, are off limits for the file tools
  // (on another machine also its workers' state folder, which holds their MCP tokens).
  const abs = (p: string) => `/${p}`; // "//abs/path" is an absolute path in permission rules
  // Claude Code matches Windows paths in their POSIX form: C:\\Users\\a → /c/Users/a.
  const posix = (p: string) => (info?.os === 'windows' ? p.replace(/^([A-Za-z]):[\\/]?/, (_, d: string) => `/${d.toLowerCase()}/`).replace(/\\/g, '/') : p);
  const off = j
    ? [...new Set([path.posix.join(posix(home), '.kriya-host'), ...(base ? [posix(base)] : [])])].map((d) => `${abs(d)}/**`).concat(abs(path.posix.join(posix(home), '.claude', '.credentials.json')))
    : [`${abs(paths.root)}/**`, abs(path.join(home, '.claude', '.credentials.json')), ...(m ? [`${abs(remoteRoot(m))}/**`] : [])];
  for (const p of off) deny.push(`Read(${p})`, `Edit(${p})`, `Write(${p})`);
  const ts = resolvedToolsetOf(w);
  const shells = windows ? withPowerShell : (t: string[]) => t;
  const allow = slim(ts)
    ? [...shells(claudeToolNames(ts)), ...claudeEssentialAllow()]
    : [...shells(['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash', 'WebFetch', 'WebSearch', 'TodoWrite', 'NotebookEdit', 'Task', 'Agent']), 'mcp__upa__*', ...(j && codeGraphOf(w) ? ['mcp__code-graph__*'] : [])];
  return {
    permissions: {
      allow,
      deny,
      defaultMode: 'dontAsk',
      additionalDirectories: w.extraDirs,
    },
    statusLine: { type: 'command', command: `${hook} statusline`, padding: 0 },
    hooks: { Stop: [{ hooks: [{ type: 'command', command: `${hook} stop`, timeout: 5 }] }] },
  };
}

const mcpConfig = (w: HostWorker, url: string) => {
  const g = codeGraphOf(w);
  return { mcpServers: { upa: { type: 'http', url, headers: { Authorization: `Bearer ${w.token}` } }, ...(g ? { 'code-graph': { type: 'stdio', ...g } } : {}) } };
};

/**
 * 0.4.14 GX: the code graph for a host worker on a joined machine: Kriya Host's `gortex-mcp` proxy there (gortex
 * installed by Kriya Host, its daemon supervised), while the code graph is on here and some repo is selected. It
 * answers for the job's checkout once that is tracked (a clone or worktree of a selected repo only). Null: none.
 */
function codeGraphOf(w: HostWorker) {
  if (slim(resolvedToolsetOf(w))) return null;
  const j = joinedOf(w);
  if (!j) return null;
  const jm = hostlink.find(j.id);
  return gortexhost.codeGraphServer(jm, joinedHostBase(j));
}

function writeConfig(w: HostWorker) {
  const dir = stateDir(w);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  registry.writeJson(path.join(dir, 'mcp.json'), mcpConfig(w, `http://127.0.0.1:${config.port}/hw/mcp`), 0o600);
  registry.writeJson(path.join(dir, 'settings.json'), settingsFor(w), 0o600);
}

/**
 * On another machine, one round trip: the state folder (0700) with mcp.json, settings.json, the hook and the env file
 * (0600, read and removed by the session at start), all sent on stdin; the folders; and whether the transcript exists.
 */
async function prepareRemote(w: HostWorker, m: Machine, reportUrl: string) {
  const dir = stateDir(w);
  const files: [string, string, string][] = [
    ['mcp.json', '600', JSON.stringify(mcpConfig(w, reportUrl), null, 2)],
    ['settings.json', '600', JSON.stringify(settingsFor(w), null, 2)],
    ['host-worker-hook', '700', fs.readFileSync(paths.hostWorkerHook, 'utf8')],
  ];
  const env = passedEnv();
  if (Object.keys(env).length) files.push(['env', '600', Object.entries(env).map(([k, v]) => `export ${k}=${shQuote(v)}\n`).join('')]);
  const input = files.map(([n, mode, c]) => `${n} ${mode} ${Buffer.from(c).toString('base64')}\n`).join('');
  const script = [
    'umask 077',
    `d=${shQuote(dir)}`,
    'mkdir -p "$d" && chmod 700 "$d" || exit 3',
    'rm -f "$d/stop.json" "$d/env"',
    'while read -r name mode b64; do printf %s "$b64" | base64 -d > "$d/.$name.tmp" && chmod "$mode" "$d/.$name.tmp" && mv -f "$d/.$name.tmp" "$d/$name" || exit 4; done',
    `mkdir -p ${[w.folder, ...w.extraDirs].map(shQuote).join(' ')} || exit 5`,
    `{ ${remoteTranscriptTest(path.posix.join(m.home, '.claude'), w.folder, w.sessionId)}; } && echo @resume`,
    'echo @ok',
  ].join('\n');
  const r = await machines.sh(m, script, { input, timeoutMs: 30_000 });
  if (!/^@ok$/m.test(r.stdout)) throw new Error(`couldn't prepare ${m.id}: ${r.code === 5 ? `can't create ${w.folder} there` : r.stderr.trim().split('\n').pop() || `exit ${r.code}`}`);
  return { resume: /^@resume$/m.test(r.stdout) };
}

const SYSTEM =
  'You are a host worker of the Unified Personal Assistant: a Claude Code session running directly on the host machine, ' +
  'started for one of the user\'s agents. Nobody watches this terminal, so never wait for a human. ' +
  'Report with the upa MCP tools: progress for milestones, ask_master when blocked on a decision, and finish exactly once at the end.';

async function startSession(w: HostWorker) {
  const name = tmuxName(w);
  if (await hasSession(w)) {
    if (await claudeRunning(w)) return;
    await tmux(w, ['kill-session', '-t', `=${name}`]);
  }
  const j = joinedOf(w);
  if (j) return startJoined(w, j);
  const m = remoteOf(w);
  const dir = stateDir(w);
  let resume: boolean;
  if (m) {
    const route = machines.reportRoute(m);
    if (route.mode === 'tunnel') {
      machines.ensureLink(m, true);
      await sleep(1500);
    }
    resume = (await prepareRemote(w, m, route.url)).resume;
    if (m.share === 'rsync' && !w.synced) {
      if (fs.existsSync(w.folder)) {
        const r = await machines.rsync(m, w.folder, 'push');
        if (r.code !== 0) throw new Error(`couldn't copy ${w.folder} to ${m.id}: ${r.stderr.trim().split('\n').pop()}`);
      }
      update(() => (w.synced = true));
    }
  } else {
    writeConfig(w);
    fs.mkdirSync(w.folder, { recursive: true });
    fs.rmSync(path.join(dir, 'stop.json'), { force: true });
    resume = fs.existsSync(transcriptPath(HOME, w.folder, w.sessionId, w.harness === 'local' ? localHome(w) : undefined));
  }
  const args = [
    m ? m.claude : config.hostClaudeBin,
    ...claudeArgs(w, dir, resume),
  ];
  // Remote: the passed env (LP_HOST_WORKER_ENV) comes from the 0600 file, which is removed once read.
  // Local: HW_TOKEN + KRIYA_MCP_URL (for `kriya` / `kriya-tool`) + any local llm env go in the same 0600 env file.
  const envFile = path.join(dir, 'env');
  if (!m) {
    const base: Record<string, string> = { HW_TOKEN: w.token, KRIYA_MCP_URL: `http://127.0.0.1:${config.port}/hw/mcp` };
    if (w.harness === 'local') {
      const llm = services.localLlm(w.agent);
      if (!llm) throw new Error(NO_LLM);
      Object.assign(base, localEnv({ ...llm, model: w.model || llm.model || '' }, localHome(w)));
    }
    fs.writeFileSync(envFile, Object.entries(base).map(([k, v]) => `export ${k}=${shQuote(v)}\n`).join('') + progToolsPathShellSnippet() + cliPathShellSnippet(), { mode: 0o600 });
  }
  const pre = `if [ -f ${shQuote(envFile)} ]; then set -a; . ${shQuote(envFile)}; set +a; rm -f ${shQuote(envFile)}; fi; ${w.harness === 'local' ? seedScript(localHome(w), w.folder) : ''}`;
  const cmd = `${pre}${args.map(shQuote).join(' ')}; echo; echo '[claude exited; the launchpad restarts it before the next turn]'; exec bash -l`;
  const env = sessionEnv(w, dir);
  await ensureServer(w);
  const r = await tmux(w, ['new-session', '-d', '-s', name, '-x', '200', '-y', '50', '-c', w.folder, ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), 'bash', '-lc', cmd]);
  if (r.code !== 0) throw new Error(`could not start tmux session ${name}${m ? ` on ${m.id}` : ''}: ${r.stderr.trim()}`);
  await tmux(w, ['set-option', '-t', `=${name}`, 'history-limit', '20000']);
}

/**
 * R14: the Kriya Host folder on a joined machine (the parent of its state root): ~/.kriya-host, or another one when a
 * second Kriya Host runs there (KRIYA_HOST_HOME, as `kriya-host join` makes one for a second Kriya). null: unknown.
 */
const joinedHostBase = (j: Machine) => {
  const root = hostlink.find(j.id)?.info?.stateRoot;
  return root ? jpath(j).dirname(root) : null;
};

export const sessionEnv = (w: HostWorker, dir: string) => ({
  HW_STATE: dir,
  HW_ID: w.id,
  HW_LABEL: label(w),
  CLAUDECODE: '',
  COLORTERM: 'truecolor',
  CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN: '1',
  ...(slim(resolvedToolsetOf(w)) ? CLAUDE_SLIM_ENV : {}),
});

/** Claude Code's flags for this worker (the binary comes first: the host's, the node's, or the joined machine's own). */
export function claudeArgs(w: HostWorker, dir: string, resume: boolean, p: path.PlatformPath = path) {
  const ts = resolvedToolsetOf(w);
  const j = joinedOf(w);
  const tools = claudeToolsArg(ts, !!j && hostlink.find(j.id)?.info?.os === 'windows');
  const tsLine = shellRulesLine(ts);
  const sys = tsLine ? `${SYSTEM} ${tsLine}` : SYSTEM;
  return [
    '--model', w.model,
    '--effort', w.effort,
    '--permission-mode', 'dontAsk',
    ...(tools !== null ? ['--tools', tools] : []),
    '--settings', p.join(dir, 'settings.json'),
    '--mcp-config', p.join(dir, 'mcp.json'),
    '--strict-mcp-config',
    '--name', label(w),
    ...w.extraDirs.flatMap((d) => ['--add-dir', d]),
    '--append-system-prompt', sys,
    ...(resume ? ['--resume', w.sessionId] : ['--session-id', w.sessionId]),
  ];
}

/**
 * On a joined machine: check it can run a job (online, tmux, Claude Code signed in), write the job's state folder
 * (prepare), copy the folder there once (syncin), and start the session (start: the machine runs its own claude with
 * these flags, in the job folder under its root, on its own tmux socket). Nothing from the launchpad's env goes there.
 */
async function startJoined(w: HostWorker, j: Machine) {
  const jm = hostlink.find(j.id);
  const why = !j.enabled || !jm ? `${j.id} was revoked` : hostlink.readiness(jm, 'claude', { endpoint: !!w.endpoint });
  if (why) throw new Error(why);
  const dir = stateDir(w);
  const files = [
    { name: 'mcp.json', mode: 0o600, content: JSON.stringify(mcpConfig(w, w.reportUrl ?? ''), null, 2) },
    { name: 'settings.json', mode: 0o600, content: JSON.stringify(settingsFor(w), null, 2) },
  ];
  if (jm) gortexhost.ensureInstalled(jm);
  const r = await joinedCall<{ resume: boolean; folder: string }>(j, 'prepare', { job: w.id, folder: w.remoteFolder, sessionId: w.sessionId, files, ...(w.endpoint ? { endpoint: true } : {}) }, 30_000);
  // The job folder, when it is a checkout of a selected repo (else the worker names its repo with code_graph_track).
  if (jm && codeGraphOf(w)) void gortexhost.trackOn(jm, w.remoteFolder!).catch(() => {});
  if (!w.synced) {
    const s = await hostlink.syncIn(j.id, w.id, w.folder, w.remoteFolder!);
    update(() => (w.synced = true));
    if (s?.skipped?.length) console.log(`host worker ${w.id}: copying to ${j.id} skipped ${s.skipped.length}: ${s.skipped.slice(0, 5).join(', ')}`);
  }
  // EN1: Claude Code on a model endpoint there (host/ops.go endpointClaude: its own config folder, no login).
  await joinedCall(j, 'start', { job: w.id, folder: w.remoteFolder, args: claudeArgs(w, dir, r.resume, jpath(j)), env: sessionEnv(w, dir), ...(w.endpoint ? { endpoint: w.endpoint } : {}), ...guardArg(w, j), ...limitsArg(j) }, 30_000);
}

/** HW-CAP: per-machine worker scope limits override (when configured by a power user in Settings → Machines). */
function limitsArg(j: Machine): Record<string, unknown> {
  const lim = hostlink.find(j.id)?.limits;
  if (!lim || (lim.tasksMax == null && !lim.memoryMax)) return {};
  return { limits: { ...(lim.tasksMax ? { tasksMax: lim.tasksMax } : {}), ...(lim.memoryMax ? { memoryMax: lim.memoryMax } : {}) } };
}

// Right after new-session the pane is still `bash -lc` sourcing the login profile, with no claude child yet, which
// reads as "exited". Believe "exited" only once claude was seen, the session is gone, or this long has passed.
const START_GRACE_MS = 15_000;

/** Wait for an idle input box, accepting the folder trust prompt on the way (the brief names this folder). */
async function waitReady(w: HostWorker, timeoutMs = Number(process.env.LP_READY_WAIT_MS) || 90_000) {
  const name = tmuxName(w);
  const started = Date.now();
  const until = started + timeoutMs;
  let seen = false;
  let r = await readPane(w);
  while (Date.now() < until && find(w.id)?.status !== 'stopped') {
    if (r.status !== 'exited') seen = true;
    if (r.status === 'exited' && r.exists && !seen && Date.now() - started <= START_GRACE_MS) {
      await sleep(500);
    } else if (r.trustPrompt) {
      const selected = (await capture(w, 40)).split('\n').findLast((l) => /^\s*❯\s*\S/.test(l)) ?? '';
      await tmux(w, ['send-keys', '-t', `=${name}:`, /\byes\b/i.test(selected) ? 'Enter' : 'Down']);
      await sleep(/\byes\b/i.test(selected) ? 1500 : 300);
    } else if (r.status === 'idle' || r.status === 'exited' || !r.exists) {
      return r;
    } else if (r.status === 'attention') {
      await tmux(w, ['send-keys', '-t', `=${name}:`, 'Escape']);
      await sleep(1000);
    } else {
      await sleep(500);
    }
    r = await readPane(w);
  }
  return r;
}

async function pasteAndSubmit(w: HostWorker, text: string) {
  const name = tmuxName(w);
  const buf = `hw-${name}`;
  // Remote: the text goes on stdin (load-buffer -), so a long message isn't a command line on the node.
  if (remoteOf(w) || joinedOf(w)) await tmux(w, ['load-buffer', '-b', buf, '-'], text);
  else await tmux(w, ['set-buffer', '-b', buf, '--', text]);
  await tmux(w, ['paste-buffer', '-p', '-d', '-b', buf, '-t', `=${name}:`]);
  await sleep(500);
  await tmux(w, ['send-keys', '-t', `=${name}:`, 'Enter']);
}

// status.json of remote workers (cost, context), as last read with stop.json.
const remoteStatus = new Map<string, any>();

/**
 * stop.json, written by the Stop hook at the end of a turn. Remote: read over ssh; it is removed before every prompt,
 * so its presence is enough (the node's clock may differ from ours).
 */
async function stopFile(w: HostWorker): Promise<{ data: any; mtimeMs: number } | null> {
  const j = joinedOf(w);
  if (j) {
    const r = await joinedCall<{ status: any; stop: any; present: boolean }>(j, 'stopfile', { job: w.id }).catch(() => null);
    if (r?.status) remoteStatus.set(w.id, r.status);
    return r?.present ? { data: r.stop ?? {}, mtimeMs: Infinity } : null;
  }
  const m = remoteOf(w);
  if (m) {
    const d = shQuote(stateDir(w));
    const r = await machines.sh(m, `cat ${d}/status.json 2>/dev/null; echo; echo @stop; cat ${d}/stop.json 2>/dev/null && echo && echo @present`);
    const [status, stop] = r.stdout.split(/^@stop$/m);
    try {
      if (status?.trim()) remoteStatus.set(w.id, JSON.parse(status));
    } catch {}
    if (!stop || !/^@present$/m.test(stop)) return null;
    try {
      return { data: JSON.parse(stop.replace(/^@present$/m, '')), mtimeMs: Infinity };
    } catch {
      return { data: {}, mtimeMs: Infinity };
    }
  }
  const f = path.join(stateDir(w), 'stop.json');
  try {
    return { data: JSON.parse(fs.readFileSync(f, 'utf8')), mtimeMs: fs.statSync(f).mtimeMs };
  } catch {
    return null;
  }
}

async function clearStop(w: HostWorker) {
  const j = joinedOf(w);
  if (j) return void (await joinedCall(j, 'clearstop', { job: w.id }));
  const m = remoteOf(w);
  if (m) await machines.sh(m, `rm -f ${shQuote(path.join(stateDir(w), 'stop.json'))}`);
  else fs.rmSync(path.join(stateDir(w), 'stop.json'), { force: true });
}

/**
 * The Claude login on the worker's machine stopped working mid-turn (item 82): blocked at once, the agent told how to
 * fix it, and the prompt kept for the next turn. The session is ended so the next one starts with the new login.
 */
async function loginExpired(w: HostWorker, isBrief: boolean, prompt: string | null) {
  if (isBrief) update(() => (w.briefSent = false));
  else if (prompt) update(() => w.pending.unshift(prompt));
  await tmux(w, ['kill-session', '-t', `=${tmuxName(w)}`]).catch(() => null);
  setStatus(w, 'blocked');
  const where = joinedOf(w)?.label ?? remoteOf(w)?.label ?? 'the launchpad host';
  relay(w, 'blocked', `blocked: ${LOGIN_EXPIRED_TEXT} on ${where} ("Login reached its time limit · Please run /login"). ` +
    'Its owner signs in again there (`claude auth login`), or makes a long-lived token with `claude setup-token` and puts it in the Claude token file ' +
    '(CLAUDE_CODE_OAUTH_TOKEN=… in ~/.config/claude-token.env, or kriya-host join --claude-token-file). Then message_host_worker continues it with the same prompt.');
}

type TurnResult = { ok: boolean; sent: boolean; text: string; reason: 'done' | 'timeout' | 'stopped' | 'exited' | 'login-expired' | 'api-error' | 'error'; error?: string };

/**
 * The session is working on a turn the launchpad didn't send (0.4.14: Claude Code starts one by itself when a background
 * task it started ends, or takes text typed in near a turn's end as its next prompt): wait for it to end, however long
 * it works (up to the turn timeout), instead of reporting "session not ready (working)" as stalled while it goes on.
 * The prompt waits meanwhile. The screen as it is at the end (idle, exited, …).
 */
async function waitWhileBusy(w: HostWorker, screen: Awaited<ReturnType<typeof readPane>>) {
  const remote = !!remoteOf(w) || !!joinedOf(w);
  const until = Date.now() + TURN_TIMEOUT_MS;
  while (screen.status === 'working' && Date.now() < until && find(w.id)?.status !== 'stopped') {
    await sleep(remote ? 2000 : 500);
    screen = await waitReady(w);
  }
  return screen;
}

/**
 * One turn: paste the prompt, wait for the Stop hook. `prompt === null` re-attaches to the turn in flight. `nudge`: the
 * prompt is only the launchpad's reminder, dropped when the worker called finish while its session was busy.
 */
async function runTurn(w: HostWorker, prompt: string | null, nudge = false): Promise<TurnResult> {
  const name = tmuxName(w);
  const remote = !!remoteOf(w) || !!joinedOf(w);
  let sent = false;
  let head = '';
  try {
    let sentAt: number;
    if (prompt === null && w.turn) {
      sentAt = w.turn.sentAt;
      head = w.turn.head ?? '';
      sent = true;
    } else {
      if (prompt === null) return { ok: false, sent, text: '', reason: 'error', error: 'no turn to resume' };
      await startSession(w);
      const screen = await waitWhileBusy(w, await waitReady(w));
      if (find(w.id)?.status === 'stopped') return { ok: false, sent, text: '', reason: 'stopped' };
      if (nudge && find(w.id)?.finishedThisTurn) return { ok: true, sent: false, text: '', reason: 'done' };
      if (screen.status === 'working') return { ok: false, sent, text: '', reason: 'timeout', error: 'the session stayed busy for more than 4 hours' };
      if (screen.status !== 'idle') return { ok: false, sent, text: '', reason: 'error', error: `session not ready (${screen.status}${screen.waitingFor ? `: ${screen.waitingFor}` : ''})` };
      await clearStop(w);
      sentAt = Date.now();
      head = promptHead(prompt);
      update(() => (w.turn = { sentAt, head }));
      sent = true;
      looks.delete(w.id);
      await pasteAndSubmit(w, prompt);
      await sleep(1500);
      if (promptStillPending(await capture(w, 60))) await tmux(w, ['send-keys', '-t', `=${name}:`, 'Enter']);
    }
    let lastCheck = 0;
    // Item 93: an API error on an idle screen, no Stop hook: the turn is over once it has stayed there a moment.
    let apiSince = 0;
    // COMPACT-STUCK1: whether the prompt arrived. One that shows nowhere on an idle screen is pasted again.
    let reached = false;
    let pastedAt = Date.now();
    let pastes = 0;
    while (true) {
      let s = await stopFile(w);
      if (s && s.mtimeMs >= sentAt - 500) {
        arrived(w);
        if (w.turn?.delivered) s = await followUp(w, s, sentAt);
        const text = String(s.data?.last_assistant_message ?? '').trim();
        if (isApiErrorText(text)) return { ok: false, sent, text, reason: 'api-error', error: text };
        return { ok: true, sent, text, reason: 'done' };
      }
      if (find(w.id)?.status === 'stopped') return { ok: false, sent, text: '', reason: 'stopped' };
      if (Date.now() - lastCheck > (apiSince ? 1000 : remote ? (reached ? 10_000 : 4000) : reached ? 5000 : 1000)) {
        lastCheck = Date.now();
        const pane = await readPane(w);
        if (pane.status === 'exited') return { ok: false, sent, text: (await capture(w, 30)).trim().slice(-1500), reason: 'exited', error: 'claude exited' };
        // The login stopped working (item 82): this turn never ends by itself (no Stop hook).
        if (pane.loginExpired) return { ok: false, sent, text: '', reason: 'login-expired', error: LOGIN_EXPIRED_TEXT };
        apiSince = pane.apiError ? apiSince || Date.now() : 0;
        if (pane.apiError && Date.now() - apiSince >= apiErrorGraceMs()) return { ok: false, sent, text: pane.apiError, reason: 'api-error', error: pane.apiError };
        const look = looks.get(w.id);
        if (!reached && (pane.status === 'working' || w.turn?.delivered)) reached = true;
        else if (!reached && pane.status === 'idle' && !pane.apiError && look && Math.min(look.unchangedMs, Date.now() - pastedAt) >= promptLostMs()) {
          const where = promptOnScreen(look.text, head);
          if (where === 'sent') reached = true;
          else if (prompt !== null && pastes < PROMPT_TRIES) {
            pastes++;
            console.warn(`host worker ${w.id}: the prompt did not arrive (${where === 'input' ? 'still in the input box' : 'an empty prompt'}); sending it again (${pastes} of ${PROMPT_TRIES})`);
            if (where === 'input') await tmux(w, ['send-keys', '-t', `=${name}:`, 'Enter']);
            else await pasteAndSubmit(w, prompt);
            pastedAt = Date.now();
          } else {
            // Never taken in: not sent, so the message is kept. The session starts afresh for the next try.
            await tmux(w, ['kill-session', '-t', `=${name}`]);
            return { ok: false, sent: false, text: '', reason: 'error', error: 'Claude Code did not take the message in' };
          }
        }
        if (reached) arrived(w);
        // UI5: an idle prompt on a screen that no longer changes, and no Stop hook (Esc in its terminal, a lost hook): over.
        if (reached && pane.status === 'idle' && !pane.apiError && look && Math.min(look.unchangedMs, Date.now() - pastedAt) >= config.staleBusyMs && !(await stopFile(w))) {
          return { ok: true, sent, text: '', reason: 'done' };
        }
      }
      if (Date.now() > sentAt + TURN_TIMEOUT_MS) {
        await tmux(w, ['send-keys', '-t', `=${name}:`, 'Escape']);
        return { ok: false, sent, text: '', reason: 'timeout', error: 'the turn took more than 4 hours' };
      }
      // Over ssh, a look every 2 s is plenty (and cheap on the shared connection).
      await sleep(remote ? 2000 : 400);
    }
  } catch (e) {
    return { ok: false, sent, text: '', reason: 'error', error: (e as Error).message };
  } finally {
    if (w.turn) update(() => (w.turn = null));
  }
}

/**
 * A message pasted mid-turn that Claude Code had not taken in yet when the turn ended is submitted by Claude Code as
 * the next prompt right away: wait for that turn too (a new stop.json), until the session is no longer working.
 */
async function followUp(w: HostWorker, first: { data: any; mtimeMs: number }, sentAt: number) {
  let last = first;
  let seen = JSON.stringify(first.data);
  const remote = !!remoteOf(w) || !!joinedOf(w);
  let enter = false;
  await sleep(FOLLOW_UP_MS);
  while (find(w.id)?.status !== 'stopped' && Date.now() < sentAt + TURN_TIMEOUT_MS) {
    const s = await stopFile(w);
    if (s && JSON.stringify(s.data) !== seen) {
      last = s;
      seen = JSON.stringify(s.data);
      await sleep(FOLLOW_UP_MS);
      continue;
    }
    if ((await readPane(w)).status !== 'working') {
      // Item 93 b: typed in as the turn ended, it may still sit in the input box: submit it, and wait for that turn.
      if (enter || !promptStillPending(await capture(w, 60))) break;
      enter = true;
      await tmux(w, ['send-keys', '-t', `=${tmuxName(w)}:`, 'Enter']);
      await sleep(FOLLOW_UP_MS);
      continue;
    }
    await sleep(remote ? 2000 : 400);
  }
  return last;
}
const FOLLOW_UP_MS = 2500;

// ---------------------------------------------------------------- the Claude plan's limits (item 44)

const graceMs = () => Number(process.env.LP_LIMIT_GRACE_MS) || limits.GRACE_MS;
const wakeTimers = new Map<string, NodeJS.Timeout>();

/** The plan limits as this worker's session last reported them, else as the agent's master did. Not Codex's: unknown. */
const planLimits = (w: HostWorker) => (w.harness === 'codex' || w.harness === 'agy' || hostlink.endpointOnly(w.harness ?? '') || w.harness === 'local' || w.endpoint ? null : (rateLimits(statusFile(w)) ?? agentUsage(registry.agentDir(w.agent))));

/** Wait for the reset at `until` (epoch s): no nudges, not stalled; woken a minute after it. */
function waitForReset(w: HostWorker, until: number, kind: 'limit' | 'hold') {
  update(() => (w.limitWait = { until, kind }));
  setStatus(w, 'idle');
  armWake(w);
}

function armWake(w: HostWorker) {
  clearTimeout(wakeTimers.get(w.id));
  wakeTimers.delete(w.id);
  if (!w.limitWait) return;
  const t = setTimeout(() => wake(w.id), Math.max(0, limits.wakeAt(w.limitWait.until, graceMs()) - Date.now()));
  t.unref();
  wakeTimers.set(w.id, t);
}

function wake(id: string) {
  wakeTimers.delete(id);
  const w = find(id);
  if (!w?.limitWait || w.status === 'stopped') return;
  const { until, kind } = w.limitWait;
  update(() => {
    w.limitWait = null;
    w.nudges = 0;
    // Stopped by the limit mid-work: tell it to go on (messages that came meanwhile follow). Held: its prompt as is.
    if (kind === 'limit') w.pending.unshift(limits.continueText(until, config.timezone));
  });
  publish();
  void pump(id);
}

/** The resets (epoch s) the agent's host workers wait for. */
export const waitingUntils = (agent?: string) => state.workers.filter((w) => w.limitWait && w.status !== 'stopped' && (!agent || w.agent === agent)).map((w) => w.limitWait!.until);

const NUDGE = `Reminder from the launchpad: your turn ended without calling \`finish\`. If the work is complete, verify it as the brief asks and call finish. If you're blocked, call ask_master or finish with status "blocked". Otherwise keep going.`;

// Stopped so many times: a loop that was running at the stop ends, also when the worker was resumed meanwhile.
const stops = new Map<string, number>();

/** What it was given last is in its session now. */
function arrived(w: HostWorker) {
  if (w.inflight) update(() => (w.inflight = null));
}

/** What it was given last never got there: first in its queue again (the brief: sent again). */
function putBack(w: HostWorker) {
  const f = w.inflight;
  if (!f) return;
  update(() => {
    if (f.brief) w.briefSent = false;
    w.pending.unshift(...f.messages);
    w.inflight = null;
  });
}

/** Feed the worker its next prompt (brief, messages, nudges) until there's nothing left to send. */
async function pump(id: string, resume = false) {
  if (pumping.has(id)) return;
  pumping.add(id);
  const stop = stops.get(id) ?? 0;
  const stopped = () => find(id)?.status === 'stopped' || (stops.get(id) ?? 0) !== stop;
  try {
    const t = find(id);
    if (t && isTask(t)) return await runTask(t);
    while (true) {
      const w = find(id);
      if (!w || stopped()) break;
      // Left by a launchpad that ended before the prompt went in.
      if (!(resume && w.turn)) putBack(w);
      // Waiting for the plan's reset: its timer pumps again. At 95% of the 5-hour window, new turns wait for it.
      if (w.limitWait) break;
      if (!(resume && w.turn) && (!w.briefSent || w.pending.length)) {
        const hold = limits.holdUntil(planLimits(w));
        if (hold) {
          waitForReset(w, hold, 'hold');
          break;
        }
        const j = joinedOf(w);
        const there = !j || (await hostlink.back(j.id, stopped));
        if (stopped()) break;
        // Its work is done and reported: that its machine is away now makes nothing of it stall. Only the message waits.
        if (j && !there && w.result && ['done', 'failed', 'blocked'].includes(w.status)) {
          const n = w.pending.length;
          relay(w, 'waiting', `${j.label} is offline, so ${n === 1 ? 'the last message' : `${n} messages`} to this host worker could not go in. Its result stands. Use message_host_worker when ${j.label} is back: what waits goes in with it.`);
          break;
        }
      }
      let prompt: string | null = null;
      let isBrief = false;
      if (resume && w.turn) prompt = null;
      else if (!w.briefSent) {
        prompt = briefText(w);
        isBrief = true;
        update(() => ((w.briefSent = true), (w.inflight = { brief: true, messages: [] })));
      } else if (w.pending.length) {
        // Out of the queue, but kept (inflight) until it has reached the session.
        const messages = update(() => (w.inflight = { brief: false, messages: w.pending.splice(0) })).messages;
        prompt = messages.join('\n\n');
      } else break;
      resume = false;
      update(() => (w.finishedThisTurn = false));
      if (w.status !== 'working') setStatus(w, 'working');
      const r = w.harness === 'codex' ? await codexTurn(w, prompt) : w.harness === 'agy' ? await agyTurn(w, prompt) : hostlink.endpointOnly(w.harness ?? '') ? await opencodeTurn(w, prompt) : await runTurn(w, prompt, prompt === NUDGE);
      if (r.sent && w.machine && !w.endpoint) engineUsage.ran(w.harness ?? '', w.machine);
      releaseShellAsk(w);
      if (stopped()) break;
      if (r.sent || (r.ok && prompt === NUDGE)) arrived(w);
      else putBack(w);
      // Finished in this turn and nothing came meanwhile: the finish stands, however the turn ended (reported below).
      if (w.finishedThisTurn && !w.pending.length) break;
      // A local model has no plan, so no plan limit.
      const hit = w.finishedThisTurn || w.harness === 'local' || hostlink.endpointOnly(w.harness ?? '') || w.endpoint ? null : limits.limitHit(r.text || r.error || '', Date.now(), config.timezone);
      if (hit) {
        // Codex's or Antigravity's limit message, plainly (Claude's own shows as the wait alone).
        if (w.harness === 'codex' || w.harness === 'agy') callTool(w, 'progress', { text: (r.error || r.text).replace(/\|\d{10}\b/, '').slice(0, 300) });
        waitForReset(w, limits.limitUntil(hit, planLimits(w)), 'limit');
        break;
      }
      if (r.reason === 'login-expired') {
        await loginExpired(w, isBrief, r.sent ? prompt : null);
        break;
      }
      // Item 93: ended on an API error: "continue" after a backoff, a few times (messages meanwhile go with it).
      const api = r.reason === 'api-error' ? apiErrors.hit(id, r.error ?? '') : (r.ok && apiErrors.ok(id), null);
      if (api?.retry) {
        // Shown in its view (apiError) and so in the agent's watchdog digest; not as the worker's own progress.
        console.log(`host worker ${id}: API error (${(r.error ?? '').slice(0, 200)}); automatic continue ${api.n} of ${api.max} in ${Math.round(api.delayMs / 1000)} s`);
        publish();
        await sleep(api.delayMs);
        if (stopped()) break;
        update(() => w.pending.unshift(api.prompt));
        continue;
      }
      if (!r.ok) {
        if (!w.result) update(() => (w.result = endedWithoutReportResult(r.text, api ? `API error: ${r.error}` : r.error ?? r.reason)));
        setStatus(w, 'stalled');
        const why = api ? `turn stopped on an API error (${r.error}) again after ${api.max} automatic "continue" retries.` : `session failed: ${r.error ?? r.reason}. Last words: ${r.text.slice(0, 1500) || '(none)'}`;
        relay(w, 'stalled', `The host worker's ${why}\nUse message_host_worker to retry, or stop_host_worker.`);
        break;
      }
      if (w.finishedThisTurn) {
        // Messages came before the turn ended: its report goes out now all the same (COMPACT-STUCK1), then it handles
        // them and reports again.
        if (w.pending.length) {
          heldReports.delete(id);
          finishNow(w);
          update(() => ((w.finishedThisTurn = false), w.pending.unshift(HELD_NOTE)));
          continue;
        }
        break;
      }
      if (w.awaitingAnswer) {
        setStatus(w, 'idle');
        if (w.pending.length) continue;
        break;
      }
      if (w.pending.length) continue;
      if (w.nudges < NUDGES) {
        update(() => {
          w.nudges++;
          w.pending.push(NUDGE);
        });
        continue;
      }
      if (!w.result) update(() => (w.result = endedWithoutReportResult(r.text, `after ${w.nudges} reminders`)));
      setStatus(w, 'stalled');
      relay(w, 'stalled', `The host worker stopped without calling finish (after ${w.nudges} reminders). Its last message:\n${r.text.slice(0, 3000) || '(none)'}\nUse message_host_worker to continue, or stop_host_worker.`);
      break;
    }
  } catch (e) {
    console.error(`host worker ${id}:`, e);
  } finally {
    // A finish held for the end of the turn (R12): done now, the folder copied back and the master told. Also after a
    // launchpad restart mid-turn (the turn resumed, finishedThisTurn kept). Not when stopped or stalled meanwhile.
    heldReports.delete(id);
    const w = find(id);
    if (w?.finishedThisTurn && w.result && !TERMINAL.includes(w.status) && !isTask(w) && (stops.get(id) ?? 0) === stop) finishNow(w);
    pumping.delete(id);
    publish();
    // Resumed while the stopped loop was still ending.
    if (w && (stops.get(id) ?? 0) !== stop && w.status !== 'stopped' && w.pending.length) void pump(id);
  }
}

/**
 * NAT-HOST2 (oldwindows 13 Dec: "no trace of it (its state folder is gone)" right after Kriya Host reconnected): one
 * read of a task job. `st` is jobstate's answer (null: the machine did not answer, e.g. offline or reconnecting).
 * A job is lost only when the machine keeps saying it has no such job for `lostMs` (an older Kriya Host said so for a
 * supervisor that was merely slow to answer); any read that sees it resets that. Kriya Host 0.5.1 reports a killed
 * supervisor as an exit (code -1, its output kept), which ends the job like any other exit.
 */
export const TASK_LOST_MS = Number(process.env.UPA_TASK_LOST_MS) || 60_000;
export function taskJobRead(st: { exists?: boolean; running?: boolean; exit?: unknown } | null, missSince: number, now: number, lostMs = TASK_LOST_MS): { verdict: 'ended' | 'lost' | 'wait'; missSince: number } {
  if (st && !st.running && st.exit) return { verdict: 'ended', missSince: 0 };
  if (!st) return { verdict: 'wait', missSince }; // no answer says nothing about the job
  if (st.exists) return { verdict: 'wait', missSince: 0 };
  const since = missSince || now;
  return { verdict: now - since >= lostMs ? 'lost' : 'wait', missSince: since };
}

/**
 * A task job on its joined machine: copy the folder there, start the script (once: after a launchpad restart it is
 * polled again, not restarted), wait for it to end (offline meanwhile: keep waiting, up to its timeout and 10 minutes),
 * then finish like a worker would: done on exit code 0, else failed, with the end of its output; the folder is copied
 * back first (callTool finish).
 */
async function runTask(w: HostWorker) {
  const j = joinedOf(w);
  const fail = (why: string) => {
    setStatus(w, 'stalled');
    relay(w, 'stalled', `The task job could not run: ${why}\nFix it and ask for a new one (stop_host_worker ends this one).`);
  };
  if (!j) return fail(`its machine ${w.machine} is gone`);
  if (!w.taskStarted) {
    await hostlink.back(j.id, () => find(w.id)?.status === 'stopped');
    if (find(w.id)?.status === 'stopped') return;
    const jm = hostlink.find(j.id);
    const why = !j.enabled || !jm ? `${j.id} was revoked` : hostlink.readiness(jm, 'task');
    if (why) return fail(why);
    try {
      if (!w.synced) {
        const s = await hostlink.syncIn(j.id, w.id, w.folder, w.remoteFolder!);
        update(() => (w.synced = true));
        if (s?.skipped?.length) console.log(`task job ${w.id}: copying to ${j.id} skipped ${s.skipped.length}: ${s.skipped.slice(0, 5).join(', ')}`);
      }
      if (find(w.id)?.status === 'stopped') return;
      await joinedCall(j, 'task', { job: w.id, folder: w.remoteFolder, script: w.script, timeoutS: w.timeoutS ?? TASK_TIMEOUT_S, ...guardArg(w, j), ...limitsArg(j) }, 60_000);
    } catch (e) {
      return fail((e as Error).message);
    }
    update(() => (w.taskStarted = true));
    setStatus(w, 'working');
  }
  const until = Date.parse(w.createdAt) + ((w.timeoutS ?? TASK_TIMEOUT_S) + 600) * 1000;
  let st: any = null;
  let missSince = 0;
  while (find(w.id)?.status !== 'stopped') {
    st = await joinedCall<any>(j, 'jobstate', { job: w.id, lines: 60 }).catch(() => null);
    const r = taskJobRead(st, missSince, Date.now());
    missSince = r.missSince;
    if (r.verdict === 'ended') break;
    if (r.verdict === 'lost') return fail(`${j.label} has no such job: no supervisor and no exit code for ${Math.round(TASK_LOST_MS / 1000)} s (Kriya Host there was restarted and the job with it, or its state folder was removed)`);
    if (Date.now() > until) return fail(`no end reported by ${j.label} within its timeout`);
    await sleep(2000);
  }
  if (find(w.id)?.status === 'stopped') return;
  const e = st.exit ?? {};
  const code = typeof e.code === 'number' ? e.code : -1;
  const how = e.timedOut ? `timed out after ${w.timeoutS} s` : e.killed ? 'stopped' : e.error ? `could not run: ${e.error}` : `exit code ${code}`;
  const out = String(st.output ?? '').slice(-3000);
  callTool(w, 'finish', {
    status: code === 0 && !e.timedOut && !e.error ? 'done' : 'failed',
    summary: `Task job ${how}. The end of its output:\n${out || '(none)'}`,
    verification: `kriya-host on ${j.label} reported ${how}${e.endedAt ? ` at ${e.endedAt}` : ''}`,
  });
}

/**
 * A Codex or Antigravity turn on a joined machine (enginehost.ts): it must still be able to run one (online, the
 * engine installed and signed in there: a plain message otherwise), and the folder is copied there before the first.
 */
async function joinedEngineTurn(w: HostWorker, j: Machine, engine: Engine, prompt: string | null): Promise<TurnResult> {
  if (prompt !== null) {
    const jm = hostlink.find(j.id);
    const why = !j.enabled || !jm ? `${j.id} was revoked` : hostlink.readiness(jm, engine, { endpoint: !!w.endpoint });
    if (why) return { ok: false, sent: false, text: '', reason: 'error', error: why };
    gortexhost.ensureInstalled(jm!);
    if (codeGraphOf(w)) void gortexhost.trackOn(jm!, w.remoteFolder!).catch(() => {});
    if (!w.synced) {
      try {
        const s = await hostlink.syncIn(j.id, w.id, w.folder, w.remoteFolder!);
        update(() => (w.synced = true));
        if (s?.skipped?.length) console.log(`host worker ${w.id}: copying to ${j.id} skipped ${s.skipped.length}: ${s.skipped.slice(0, 5).join(', ')}`);
      } catch (e) {
        return { ok: false, sent: false, text: '', reason: 'error', error: `couldn't copy the folder to ${j.label}: ${(e as Error).message}` };
      }
    }
  }
  return runJoinedEngineTurn(engine, { ...w, toolset: resolvedToolsetOf(w) }, prompt, {
    id: j.id,
    label: j.label,
    folder: w.remoteFolder!,
    reportUrl: w.reportUrl ?? '',
    // 0.4.14: only Kriya Host's gortex (installed and supervised by it, only the selected repos), never one on PATH.
    gortex: codeGraphOf(w),
    // HS1: each turn starts inside the machine's guard.
    call: (op, args, timeoutMs) => joinedCall(j, op, op === 'engine' ? { ...args, ...guardArg(w, j), ...limitsArg(j) } : args, timeoutMs),
    stopped: () => find(w.id)?.status === 'stopped',
    save: (fn) => update(fn),
    status: (st) => remoteStatus.set(w.id, st),
    timeoutMs: TURN_TIMEOUT_MS,
    record: stepsRecorder(w),
  }).finally(() => w.turn && update(() => (w.turn = null)));
}

/**
 * WT3: an engine worker's turns kept here as they are followed (Kriya's own copy, never on the machine: no Kriya Host
 * call is needed), for its Transcript and "How it was done" (enginesteps.ts).
 */
const stepsFile = (w: HostWorker) => path.join(paths.hostWorkerDir(w.id), STEPS_FILE);
const stepsRecorder = (w: HostWorker) => (sentAt: number, prompt: string | null) => {
  fs.mkdirSync(paths.hostWorkerDir(w.id), { recursive: true, mode: 0o700 });
  return turnRecorder(stepsFile(w), sentAt, prompt);
};

/** A Codex turn (codexhost.ts) in this worker's tmux session on the launchpad's host, or on its joined machine. */
const codexTurn = (w: HostWorker, prompt: string | null) => {
  const j = joinedOf(w);
  if (j) return joinedEngineTurn(w, j, 'codex', prompt);
  return runCodexTurn({ ...w, toolset: resolvedToolsetOf(w) }, prompt, {
    dir: stateDir(w),
    tmuxName: tmuxName(w),
    tmux: (args) => tmux(w, args),
    ensureServer: () => ensureServer(w),
    stopped: () => find(w.id)?.status === 'stopped',
    save: (fn) => update(fn),
    timeoutMs: TURN_TIMEOUT_MS,
    record: stepsRecorder(w),
  }).finally(() => w.turn && update(() => (w.turn = null)));
};

/** An OpenCode, Pi or Qwen Code turn (EN1): on a joined machine only (enginehost.ts, host/engine.go). */
const opencodeTurn = async (w: HostWorker, prompt: string | null): Promise<TurnResult> => {
  const j = joinedOf(w);
  const h = w.harness as hostlink.EndpointOnly;
  if (!j) return { ok: false, sent: false, text: '', reason: 'error', error: `${h === 'pi' ? 'Pi' : h === 'qwen' ? 'Qwen Code' : 'OpenCode'} host workers run on machines joined with Kriya Host` };
  return joinedEngineTurn(w, j, h, prompt);
};

/** An Antigravity turn (agyhost.ts) in this worker's tmux session on the launchpad's host, or on its joined machine. */
const agyTurn = (w: HostWorker, prompt: string | null) => {
  const j = joinedOf(w);
  if (j) return joinedEngineTurn(w, j, 'agy', prompt);
  return runAgyTurn({ ...w, toolset: resolvedToolsetOf(w) }, prompt, {
    dir: stateDir(w),
    tmuxName: tmuxName(w),
    tmux: (args) => tmux(w, args),
    ensureServer: () => ensureServer(w),
    stopped: () => find(w.id)?.status === 'stopped',
    save: (fn) => update(fn),
    timeoutMs: TURN_TIMEOUT_MS,
    record: stepsRecorder(w),
  }).finally(() => w.turn && update(() => (w.turn = null)));
};

// ---------------------------------------------------------------- the brief

const RULES: Record<AllowKey, string> = {
  sudo: "Don't use sudo (or su): you have no password and nobody can type one. If root is needed, finish with status \"blocked\" and say exactly which commands the user should run.",
  'restart-controlpanel': "Don't restart, stop or reconfigure the host's service manager (the `controlpanel` unit, if there is one). Adding a service to its configuration is fine; the user restarts it.",
  'delete-outside-folder': "Don't delete or overwrite anything outside your working folder and the extra folders listed above.",
};

export function briefText(w: HostWorker) {
  const agent = registry.load(w.agent);
  const who = agent?.name ?? w.agent;
  const rules = ALLOW_KEYS.filter((k) => !w.allow.includes(k)).map((k) => `- ${RULES[k]}`);
  const lifted = w.allow.length ? `\n- ${w.approvalId ? "The user's approval allows" : "The user's settings allow"}: ${w.allow.join(', ')}.` : '';
  const m = remoteOf(w);
  const j = joinedOf(w);
  // HS1b: the machine's guard, and how to ask for more when it blocks something.
  const jg = j ? hostlink.find(j.id) : null;
  if (jg) {
    const line = guardBriefLine(guardStatus(jg));
    if (line) rules.push(line);
  }
  if (j) return joinedBrief(w, j, who, rules, lifted);
  const where = m
    ? `You run directly on ${m.label}, one of the other machines registered in the launchpad (not the master host where the agents and the launchpad run), as ${os.userInfo().username}: you have ${m.label}'s GPU, programs, services and network.${m.cxIp ? ` The master host reaches it at ${m.cxIp} over the cluster network${m.launchpadIp ? ` (and it reaches the master at ${m.launchpadIp})` : ''}.` : ''}`
    : `You run directly on the host as ${os.userInfo().username}: you have the host's GPUs, programs, services and network.`;
  const share = !m
    ? ''
    : m.share === 'rsync'
      ? `\n- This folder is not shared with the master host: the launchpad copied it to ${m.label} (same path) before you started and copies it back (rsync --update, no deletions) when you call finish. The extra folders are not copied. List your outputs by their paths on ${m.label}.`
      : `\n- The folder is the same path on ${m.label} and on the master host (shared over NFS).`;
  const ports = m
    ? `- A service you start on ${m.label} may not be reachable from the agent. Say on which port it listens and how the master host reaches it (${m.cxIp ?? m.label}:port).`
    : "- A service you start on a new port may not be reachable from the agent until the user allows that port (launchpad → agent settings → Network). Say which port in your report.";
  const localTools = !m ? `\n- ${toolsView().promptLine}` : '';
  return `# Brief from the master assistant

You are host worker "${w.name}" (${w.id}). The master assistant of the agent "${who}" delegated this work to you${w.approvalId ? ', and the user approved it' : ''}. ${where} The master is waiting for your report.

## Task
${w.task.trim()}

## How to do it
${w.approach.trim() || 'Use your judgment.'}

## Verify before reporting back
${w.verification.trim() || 'Check that the result does what the task asks, and say how you checked.'}

## Where
- Working folder: ${w.folder}${w.extraDirs.length ? `\n- Also allowed: ${w.extraDirs.join(', ')}` : ''}${share}${localTools}

## Rules on this ${m ? 'machine' : 'host'}
${rules.join('\n')}
- Never read, copy or print the launchpad's files (${registry.display(paths.root)}), other agents' tokens or any credentials.${lifted}
${ports}

## Protocol (upa MCP tools)
- \`progress(text)\`: one-line updates at milestones, so the master can see where you are.
- \`ask_master(question)\`: only when you're blocked on a decision you can't make yourself. Then end your turn; the answer arrives as your next message.
- \`finish({status, summary, verification, outputs})\`: exactly once, at the end. status is "done", "failed" (it can't be done) or "blocked" (you need something). summary says what you did and found; verification says what you checked, how, and the results; outputs lists the absolute paths of the files you produced.

Do the verification yourself before calling finish. Don't stop with a question in plain text: nobody reads this terminal, only the master reads what you send through these tools.`;
}

/** The same brief for a joined machine: where it runs, the copied folder, and that machine's rules. */
function joinedBrief(w: HostWorker, j: Machine, who: string, rules: string[], lifted: string) {
  const info = hostlink.find(j.id)?.info;
  const os_ = info ? `${info.os}/${info.arch}` : 'its own OS';
  return `# Brief from the master assistant

You are host worker "${w.name}" (${w.id}). The master assistant of the agent "${who}" delegated this work to you${w.approvalId ? ', and the user approved it' : ''}. You run directly on ${j.label} (${os_}), a machine joined to Kriya with Kriya Host, as its user ${info?.user ?? 'its owner'}: you have ${j.label}'s CPU, GPU, programs and network, whatever it has. The master is waiting for your report.

## Task
${w.task.trim()}

## How to do it
${w.approach.trim() || 'Use your judgment.'}

## Verify before reporting back
${w.verification.trim() || 'Check that the result does what the task asks, and say how you checked.'}

## Where
- Working folder: ${w.remoteFolder}
- It is a copy of the shared folder ${containerFolder(w)}: Kriya copied it here before you started and copies it back when you call finish (new and changed files; nothing is deleted there; symlinks are not copied; at most ${Math.round(hostlink.syncMax() / 2 ** 20)} MB). Put everything the master should get in this folder. List your outputs by their paths here.

## Rules on this machine
${rules.join('\n')}
- Stay inside your working folder for your files. Never read, copy or print ~/.kriya-host (this machine's key for Kriya), other people's files, tokens or any credentials.${lifted}
- A service you start on ${j.label} may not be reachable from the agent. Say on which port it listens.

${codeGraphBrief(w)}## Protocol (upa MCP tools)
- \`progress(text)\`: one-line updates at milestones, so the master can see where you are.
- \`ask_master(question)\`: only when you're blocked on a decision you can't make yourself. Then end your turn; the answer arrives as your next message.
- \`finish({status, summary, verification, outputs})\`: exactly once, at the end. status is "done", "failed" (it can't be done) or "blocked" (you need something). summary says what you did and found; verification says what you checked, how, and the results; outputs lists the absolute paths of the files you produced.

Do the verification yourself before calling finish. Don't stop with a question in plain text: nobody reads this terminal, only the master reads what you send through these tools.`;
}

/** 0.4.14 GX: the brief's code graph section, for a worker on a joined machine that has it. */
function codeGraphBrief(w: HostWorker) {
  if (!codeGraphOf(w)) return '';
  const repos = gortexhost.selectedRemotes();
  return `## Code graph (gortex)
- The code-graph tools cover only the repos the user selected for it: ${repos.map((r) => `\`${r}\``).join(', ')}. When you work in a checkout of one of them on this machine (a clone or a worktree), call \`code_graph_track({folder})\` with its folder first: it answers at once and gortex indexes in the background. Then ask the code-graph tools (explore, search_symbols, get_callers, find_usages, explain_change_impact) how the code is organised before reading files one by one.
- They say "warming up" until the index is ready, or "unavailable" when gortex is down: then use Read/Grep. Any other repo: Read/Grep.

`;
}

/** The job folder as the agent sees it (/shared/…). */
const containerFolder = (w: HostWorker) => path.posix.join(sharedMount().container, path.relative(config.sharedDir, w.folder).split(path.sep).join('/'));

// ---------------------------------------------------------------- spawning (agent API)

const under = (p: string, dir: string) => p === dir || p.startsWith(dir.endsWith('/') ? dir : dir + '/');

/** A folder the agent named, as a host path: its container mounts are translated; it must be inside $HOME. */
export function hostPath(a: Agent, raw: unknown, what = 'folder'): string {
  const p = path.posix.normalize(String(raw ?? '').trim());
  if (!path.posix.isAbsolute(p)) throw new HostError(`${what} must be an absolute path: ${raw}`);
  let host = p;
  const m = [...a.mounts, sharedMount()].find((m) => under(p, m.container));
  if (m) host = path.join(m.host, path.posix.relative(m.container, p));
  else if (under(p, '/agent')) throw new HostError(`${what} ${p} is the agent's own folder; give a host folder (e.g. one under a folder shared with the agent)`);
  host = path.resolve(host);
  if (host === HOME || !under(host, HOME)) throw new HostError(`${what} ${p} must be inside ${HOME} (not the home folder itself)`);
  if (under(host, paths.root) || under(paths.root, host)) throw new HostError(`${what} ${p} overlaps the launchpad's agents folder`);
  return host;
}

/**
 * A joined machine's job folder: one inside the shared folder (/shared/… as the agent sees it; default
 * /shared/host-jobs/<name>), copied to <the machine's root>/<the same relative path> and back.
 */
export function sharedJobFolder(a: Agent, raw: unknown, name: string) {
  const shared = sharedMount();
  const p = raw === undefined || raw === null || String(raw).trim() === '' ? path.posix.join(shared.container, 'host-jobs', name) : path.posix.normalize(String(raw).trim());
  if (!path.posix.isAbsolute(p)) throw new HostError(`folder must be an absolute path: ${raw}`);
  let rel: string;
  if (under(p, shared.container)) rel = path.posix.relative(shared.container, p);
  else if (under(p, config.sharedDir)) rel = path.relative(config.sharedDir, p).split(path.sep).join('/');
  else throw new HostError(`on a joined machine the folder is one inside the shared folder (${shared.container}/…): it is copied there before the start and back at the finish`);
  if (!rel || rel.startsWith('..')) throw new HostError(`the folder is a folder inside ${shared.container}, not ${shared.container} itself`);
  const parts = rel.split('/');
  // Someone's private folder only for their own assistants.
  const login = users.byId(a.owner)?.login;
  if (parts[0] === 'Staff' && (parts.length < 2 || parts[1] !== login)) throw new HostError("that is someone else's private folder", 403);
  return { host: path.join(config.sharedDir, ...parts), rel };
}

export function checkSpec(a: Agent, raw: any): Spec & { hostFolder: string; hostExtraDirs: string[]; machine: Machine; remoteFolder?: string; reportUrl?: string; noSandbox?: boolean } {
  if (!raw || typeof raw !== 'object') throw new HostError('that approval is not for a host worker', 403);
  const name = String(raw.name ?? '').trim();
  if (!/^[a-z0-9][a-z0-9._-]{0,47}$/i.test(name)) throw new HostError('the name is a short slug like "tts-setup"');
  if (raw.kind !== undefined && raw.kind !== null && raw.kind !== 'claude' && raw.kind !== 'task') throw new HostError('kind is claude (a Claude Code session, default) or task (a fixed script, no AI session)');
  if (raw.kind === 'task') return checkTaskSpec(a, raw, name);
  const task = String(raw.task ?? '').trim();
  if (!task || task.length > 50_000) throw new HostError('the task is required (at most 50 000 characters)');
  // EN1: an engine (harness × model endpoint) from Kriya One's registry instead of harness + model.
  const eng = raw.engine === undefined || raw.engine === null || raw.engine === '' ? null : resolveEngineArg(a, raw);
  const harness = eng ? (eng.harness === 'claude' ? undefined : eng.harness) : raw.harness === undefined || raw.harness === null || raw.harness === 'claude' ? undefined : String(raw.harness);
  if (harness !== undefined && harness !== 'codex' && harness !== 'agy' && harness !== 'local' && !hostlink.endpointOnly(harness)) throw new HostError('harness is claude or codex, agy (Antigravity), or local (the llm service); OpenCode, Pi and Qwen Code come with an engine');
  if (harness !== undefined && hostlink.endpointOnly(harness) && !eng?.endpoint) throw new HostError(`${harness === 'pi' ? 'a Pi' : harness === 'qwen' ? 'a Qwen Code' : 'an OpenCode'} host worker runs on a model endpoint: name the engine (engine: its id, Settings → Assistant → Engines)`);
  // Local: the agent's llm service (Settings → Services), on the launchpad's own host; its model unless one is named.
  const llm = harness === 'local' ? services.localLlm(a.id) : null;
  if (harness === 'local' && !llm) throw new HostError(NO_LLM, 409);
  const model = eng?.endpoint ? eng.endpoint.model : String(raw.model ?? '').trim() || llm?.model || '';
  if (harness === 'local' && !model) throw new HostError(`${NO_LLM} (the llm service names no model)`, 409);
  // Codex, Antigravity: no model = their own default (agy's model names are labels: "Gemini 4 Hydrogen (High)").
  if (eng?.endpoint ? !/^[A-Za-z0-9][A-Za-z0-9 ._:/()+[\]-]{0,79}$/.test(model) : harness === 'local' ? !/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/.test(model) : harness === 'agy' ? !!model && !AGY_MODEL_RE.test(model) : !(harness === 'codex' && !model) && !/^[a-z0-9][a-z0-9.\-[\]]{1,60}$/i.test(model)) throw new HostError(`“${model}” isn't a model name`);
  const effort = String(raw.effort ?? '') || eng?.effort || '';
  if (!EFFORTS.includes(effort)) throw new HostError(`effort must be one of ${EFFORTS.join(', ')}`);
  let parsedToolset: Toolset | undefined;
  try {
    parsedToolset = parseToolset(raw.toolset);
  } catch (e) {
    throw new HostError((e as ToolsetError).message);
  }
  const effToolset = parsedToolset !== undefined ? (parsedToolset === 'full' ? undefined : parsedToolset) : eng?.toolset && eng.toolset !== 'full' ? eng.toolset : undefined;
  const reqSoft = typeof raw.shell_soft === 'boolean' ? raw.shell_soft : typeof raw.shellSoft === 'boolean' ? raw.shellSoft : !!eng?.shellSoft;
  const effSoft = reqSoft && softShellSupported(harness ?? 'claude') ? true : undefined;
  const allow = Array.isArray(raw.allow) ? raw.allow.map(String) : [];
  for (const k of allow) if (!(ALLOW_KEYS as readonly string[]).includes(k)) throw new HostError(`allow takes ${ALLOW_KEYS.join(', ')}, not ${k}`);
  const extra = Array.isArray(raw.extra_dirs) ? raw.extra_dirs.map(String) : [];
  // Only a machine registered (and enabled) in the launchpad; an approved brief names it, so it can't change later.
  const machine = machines.need(raw.target ?? machines.MASTER);
  // Codex, Antigravity: on the launchpad's own host (its sign-in there), or on a joined machine (that machine's own
  // engine: hostlink.readiness below says plainly when it isn't installed or signed in there); not over ssh.
  if ((harness === 'codex' || harness === 'agy') && machine.id !== machines.MASTER && machine.share !== 'joined') throw new HostError(`${harness === 'codex' ? 'a Codex' : 'an Antigravity'} host worker runs on the launchpad's own host or on a machine joined with Kriya Host, not on ${machine.label}`);
  if (harness === 'codex' && machine.id === machines.MASTER && !hostCodexSignedIn()) throw new HostError(HOST_NOT_SIGNED_IN, 409);
  // Refused when agy said so within the last minute; when nobody asked it lately the first turn tells.
  if (harness === 'agy' && machine.id === machines.MASTER && hostAgySignedIn() === false) throw new HostError(AGY_HOST_NOT_SIGNED_IN, 409);
  if (harness === 'local' && machine.id !== machines.MASTER) throw new HostError(`a local-model host worker runs on the launchpad's own host only, not on ${machine.label}`);
  // EN1: an engine on a model endpoint runs on a machine joined with Kriya Host (it passes the endpoint to the harness).
  if (eng?.endpoint && machine.share !== 'joined') throw new HostError(`the engine ${eng.label} runs host workers on machines joined with Kriya Host, not on ${machine.label}`);
  let joined: { hostFolder: string; hostExtraDirs: string[]; remoteFolder: string; reportUrl: string } | null = null;
  let noSandbox = false;
  let asks: FolderAsk[] = [];
  if (machine.share !== 'joined' && raw.machine_folders?.length) throw new HostError('machine_folders are for machines joined with Kriya Host (their guard)');
  if (machine.share === 'joined') {
    const jm = hostlink.find(machine.id)!;
    if (!hostlink.mayUse(jm, a)) throw new HostError(`${a.name} may not use ${jm.label} (Settings → Machines: its owner, the admins and the people listed there)`, 403);
    if (extra.length) throw new HostError(`extra_dirs are not copied to a joined machine; put what ${jm.label} needs inside the folder`);
    asks = guardAsks(jm, raw);
    if (allow.includes('sudo') && !jm.sudo) throw new HostError(`sudo is off for ${jm.label} (Settings → Machines → ${jm.label} → Allow sudo with an approval)`, 403);
    const why = hostlink.readiness(jm, harness === 'codex' || harness === 'agy' || (harness !== undefined && hostlink.endpointOnly(harness)) ? (harness as hostlink.JobKind) : 'claude', { endpoint: !!eng?.endpoint });
    if (why) throw new HostError(why, 503);
    // Codex's sandbox can't start there (founder's decision, 0.4.7): Codex runs without it, and says so.
    if (harness === 'codex' && !allow.includes('delete-outside-folder') && hostlink.codexSandboxBlocked(jm)) noSandbox = true;
    if (eng?.endpoint && harness === undefined && eng.endpoint.api !== 'anthropic') throw new HostError(`Claude Code talks Anthropic's Messages API only: ${eng.label}'s endpoint speaks ${eng.endpoint.api}`);
    joined = joinedFolders(a, jm, raw.folder, name);
  }
  return {
    name,
    task,
    approach: String(raw.approach ?? '').slice(0, 20_000),
    verification: String(raw.verification ?? '').slice(0, 20_000),
    folder: String(raw.folder ?? ''),
    extra_dirs: extra,
    model,
    effort,
    allow: [...new Set(allow)] as AllowKey[],
    target: machine.id,
    ...(harness ? { harness: harness as 'codex' | 'agy' | 'local' | 'opencode' | 'pi' | 'qwen' } : {}),
    ...(eng ? { engine: { id: eng.id, label: eng.label }, ...(eng.endpoint ? { endpoint: eng.endpoint } : {}) } : {}),
    ...(noSandbox ? { noSandbox } : {}),
    ...(asks.length ? { machine_folders: asks } : {}),
    ...(effToolset ? { toolset: effToolset } : {}),
    ...(effSoft ? { shellSoft: true } : {}),
    machine,
    ...(joined ?? { hostFolder: hostPath(a, raw.folder), hostExtraDirs: extra.map((d: string) => hostPath(a, d, 'extra folder')) }),
  };
}

/** An engine id: the fallback's `<harness>[:<service>[@<model>]]`, or Kriya One's registry's `<harness>·<model>` (ossengines.ts). */
export const ENGINE_ID = /^[A-Za-z0-9][A-Za-z0-9._:@/+·-]{0,127}$/u;

/** The engine named in a brief (EN1), through Kriya One's registry; a plain error when it isn't one. */
function resolveEngineArg(a: Agent, raw: any): ResolvedEngine {
  const id = String(raw.engine).trim();
  if (!ENGINE_ID.test(id)) throw new HostError(`“${id}” isn't an engine id`);
  if (raw.harness !== undefined && raw.harness !== null && raw.harness !== '') throw new HostError('name the engine or the harness, not both (the engine says its harness)');
  const e = services.resolveEngine(a.id, id);
  if (!e) throw new HostError(`no engine “${id}” (Settings → Assistant → Engines lists them; list_machines shows the harnesses each machine has)`, 404);
  if (e.endpoint && (!/^https?:\/\//.test(e.endpoint.url) || (e.endpoint.api !== 'openai' && e.endpoint.api !== 'anthropic') || !e.endpoint.model)) throw new HostError(`the engine ${e.label} has no usable model endpoint`);
  return e;
}

/**
 * HS1: the folders a brief asks for on a joined machine (machine_folders), checked; and whether a worker can start there
 * at all (the guard unavailable and "Run unguarded" not chosen: refused now, not at the start).
 */
function guardAsks(jm: hostlink.Joined, raw: any): FolderAsk[] {
  // (raw.network / raw.docker: an older brief's, ignored: the network and Docker are open.)
  try {
    const asks = cleanFolderAsks(raw.machine_folders);
    policyFor(jm, asks);
    return asks;
  } catch (e) {
    throw new HostError((e as Error).message, 409);
  }
}

/** HS1: the machine's guard as list_machines shows it to the assistant. */
function guardBrief(j: hostlink.Joined) {
  const g = hostlink.view(j).guard;
  return { state: g.state, line: g.line, rw: g.settings.rw, ro: g.settings.ro, allowAll: g.settings.allowAll };
}

/** HS1: the guard policy Kriya Host gets with a start of this worker (the machine's settings + its approved folders). */
function guardArg(w: HostWorker, j: Machine): { guard?: ReturnType<typeof policyFor> } {
  const jm = hostlink.find(j.id);
  // GH2: Kriya's GitHub sign-in for the job's git and gh (host/gitcred.go): the fallback when the machine has no GitHub
  // login of its own (GH2b: no setting; a machine's own login is used first).
  return jm ? { guard: { ...policyFor(jm, w.guardFolders ?? []), github: { kriya: true } } } : {};
}

/** A joined machine's job folder: in the shared folder here, under the machine's root there (in its OS's path form). */
function joinedFolders(a: Agent, jm: hostlink.Joined, folder: unknown, name: string) {
  const f = sharedJobFolder(a, folder, name);
  const p = jm.info?.os === 'windows' ? path.win32 : path.posix;
  return { hostFolder: f.host, hostExtraDirs: [] as string[], remoteFolder: p.join(jm.info!.root, ...f.rel.split('/')), reportUrl: `${jm.info!.url.replace(/\/+$/, '')}/hw/mcp` };
}

const TASK_TIMEOUT_S = 3600;
const TASK_MAX_TIMEOUT_S = 7 * 24 * 3600;

/**
 * A task job: a fixed script (PowerShell on Windows, sh elsewhere) run once in its folder on a joined machine, no AI
 * session. It can do anything the machine's user can, so it goes through the same approvals as a host worker (the
 * script is part of the brief the user approves); `allow` doesn't apply (no Claude Code permission rules to lift).
 */
function checkTaskSpec(a: Agent, raw: any, name: string) {
  const script = String(raw.script ?? '');
  if (!script.trim() || script.length > 200_000) throw new HostError('a task job needs its script (at most 200 000 characters)');
  const task = String(raw.task ?? '').trim().slice(0, 50_000) || `Run the script of task job ${name}`;
  if (raw.harness !== undefined && raw.harness !== null && raw.harness !== 'claude') throw new HostError('a task job runs no harness');
  if (Array.isArray(raw.allow) && raw.allow.length) throw new HostError('allow does not apply to a task job (it runs no Claude Code session)');
  if (Array.isArray(raw.extra_dirs) && raw.extra_dirs.length) throw new HostError('extra_dirs are not copied to a joined machine; put what the task needs inside the folder');
  const t = raw.timeout_s === undefined || raw.timeout_s === null ? TASK_TIMEOUT_S : Number(raw.timeout_s);
  if (!Number.isInteger(t) || t < 1 || t > TASK_MAX_TIMEOUT_S) throw new HostError(`timeout_s is a whole number of seconds, 1 to ${TASK_MAX_TIMEOUT_S}`);
  const machine = machines.need(raw.target ?? machines.MASTER);
  if (machine.share !== 'joined') throw new HostError(`task jobs run on machines joined with Kriya Host (Settings → Machines), not on ${machine.label}`);
  const jm = hostlink.find(machine.id)!;
  if (!hostlink.mayUse(jm, a)) throw new HostError(`${a.name} may not use ${jm.label} (Settings → Machines: its owner, the admins and the people listed there)`, 403);
  const why = hostlink.readiness(jm, 'task');
  if (why) throw new HostError(why, 503);
  const asks = guardAsks(jm, raw);
  return {
    name,
    task,
    approach: '',
    verification: String(raw.verification ?? '').slice(0, 20_000),
    folder: String(raw.folder ?? ''),
    extra_dirs: [],
    model: '',
    effort: '',
    allow: [] as AllowKey[],
    target: machine.id,
    kind: 'task' as const,
    script,
    timeout_s: t,
    ...(asks.length ? { machine_folders: asks } : {}),
    machine,
    ...joinedFolders(a, jm, raw.folder, name),
  };
}

/**
 * How this module reaches the agent: over HTTP to its server (the launchpad), or in the same process (Kriya One,
 * server/onehosts.ts, where the agent and these host workers are one server). approval: the approval as the agent
 * reports it, null when it has none. relay: '' when delivered, else the error.
 */
export type AgentLink = {
  approval: (a: Agent, approvalId: string) => Promise<any | null>;
  relay: (a: Agent, payload: { id: string; worker_id: string; status: string; from: string; text: string; ts: string }) => Promise<string>;
};
let agentLink: AgentLink | null = null;
export const setAgentLink = (l: AgentLink | null) => void (agentLink = l);

/** The approval as the agent's own server reports it (bearer UPA_INBOUND_TOKEN). */
async function fetchApproval(a: Agent, approvalId: string): Promise<any> {
  if (agentLink) {
    const ap = await agentLink.approval(a, approvalId);
    if (!ap) throw new HostError(`no approval ${approvalId} in ${a.name}`, 403);
    return ap;
  }
  throw new HostError(`${a.name} is not linked to the host subsystem`, 503);
}

/**
 * Whether this agent may start a host worker with this brief without an approval: only when the user hasn't turned on
 * "Ask me before each host worker", and the brief lifts no guard rail (`allow`) unless "…also for sudo / control-panel
 * restarts" is on too. The live settings, so a change takes effect at once. The reason, or null when it may.
 */
export function needsApproval(a: Agent, allow: readonly string[]): string | null {
  const live = registry.load(a.id);
  if (live?.hostWorkersAsk === true) return `${a.name} asks the user before each host worker (launchpad → agent settings → Network → "Ask me before each host worker")`;
  if (allow.length && live?.hostWorkersAutoAllow !== true) return `a brief with allow (${allow.join(', ')}) lifts a guard rail`;
  return null;
}

function audit(w: HostWorker, a: Agent, how: string) {
  const line = { ts: w.createdAt, agent: a.id, agentName: a.name, id: w.id, name: w.name, machine: w.machine ?? machines.MASTER, ...(w.harness ? { harness: w.harness } : {}), how, folder: w.folder, ...(w.remoteFolder ? { remoteFolder: w.remoteFolder } : {}), model: w.model, effort: w.effort, allow: w.allow, task: w.task.replace(/\s+/g, ' ').slice(0, 300) };
  console.log(`host worker ${w.id} "${w.name}" for ${a.id} on ${line.machine} (${how}): ${line.task.slice(0, 120)}`);
  try {
    fs.mkdirSync(path.dirname(paths.hostWorkersAudit), { recursive: true });
    fs.appendFileSync(paths.hostWorkersAudit, JSON.stringify(line) + '\n', { mode: 0o600 });
  } catch (e) {
    console.error('host worker audit:', (e as Error).message);
  }
}

/**
 * POST /agent-api/host-workers. With `approval_id`: the brief stored in that approval, once granted (the two-step
 * flow; what an older agent image always sends). Without: the brief in the body, started at once when needsApproval()
 * says it may; otherwise refused with 403 and `approval_required`, and the agent asks the user first.
 */
export async function spawn(a: Agent, body: any) {
  const off = () => new HostError('host workers on this host are off in this install; a machine joined with Kriya Host (Settings → Machines) can run them', 403);
  // Only joined machines when the launchpad has no host of its own (in a container): told before any approval is read.
  if (!config.hostWorkers && !body?.approval_id && (body?.target === undefined || machines.find(String(body.target))?.share !== 'joined')) throw off();
  // The live setting, not the applied one: switching it off takes effect at once.
  if (registry.load(a.id)?.hostWorkers !== true) throw new HostError(`${a.name} may not request host workers (launchpad → agent settings → Network → "May request host workers")`, 403);
  const hasApproval = body?.approval_id !== undefined && body?.approval_id !== null && body?.approval_id !== '';
  let approvalId = '';
  let key = '';
  let spec: ReturnType<typeof checkSpec>;
  if (hasApproval) {
    approvalId = String(body.approval_id).trim();
    if (!/^[\w-]{1,64}$/.test(approvalId)) throw new HostError('a host worker needs the approval_id of an approval the user granted', 403);
    key = `${a.id}:${approvalId}`;
    if (state.usedApprovals.includes(key)) throw new HostError(`approval ${approvalId} was already used for a host worker; ask the user again`, 409);
    const ap = await fetchApproval(a, approvalId);
    if (ap.status !== 'approved') throw new HostError(`approval ${approvalId} is ${ap.status ?? 'unknown'}, not approved`, 403);
    if (!ap.hostWorker) throw new HostError(`approval ${approvalId} is not for a host worker`, 403);
    spec = checkSpec(a, ap.hostWorker);
    // The machine is the one in the approval: a different one in the request is refused, not substituted.
    if (body?.target !== undefined && body.target !== null && String(body.target) !== spec.machine.id) throw new HostError(`approval ${approvalId} is for ${spec.machine.id}, not ${body.target}; ask the user again`, 403);
  } else {
    const allow = Array.isArray(body?.allow) ? body.allow.map(String) : [];
    const why = needsApproval(a, allow);
    if (why) throw Object.assign(new HostError(`${why}: this host worker needs the approval_id of an approval the user granted`, 403), { approvalRequired: true });
    spec = checkSpec(a, body);
    // HS1: a folder on the machine beyond its guard settings needs the user's approval (one card for the brief).
    const more = spec.machine.share === 'joined' ? extraFolders(hostlink.find(spec.machine.id)?.guard, spec.machine_folders ?? []) : [];
    const what = more.map((f) => `${f.path} (${f.access === 'ro' ? 'read-only' : 'read-write'})`);
    if (what.length) throw Object.assign(new HostError(`the brief asks for ${what.join(', ')} on ${spec.machine.label}, outside its guard: this host worker needs the approval_id of an approval the user granted`, 403), { approvalRequired: true });
  }
  if (!config.hostWorkers && spec.machine.share !== 'joined') throw off();
  // Codex on the launchpad's own host: its sandbox checked here (a joined machine reports it: checkSpec).
  if (spec.harness === 'codex' && spec.machine.id === machines.MASTER && !spec.allow.includes('delete-outside-folder') && (await hostCodexSandbox()).ok === false) spec.noSandbox = true;
  if (machines.isRemote(spec.machine)) {
    const h = await machines.check(spec.machine);
    if (!h.online) throw new HostError(`${spec.machine.label} is not reachable right now (${h.error ?? 'no answer'}); try again later`, 503);
  }
  if (key && state.usedApprovals.includes(key)) throw new HostError(`approval ${approvalId} was already used for a host worker; ask the user again`, 409);
  const w: HostWorker = {
    id: `hw${crypto.randomBytes(4).readUInt32BE().toString(36).padStart(6, '0').slice(-6)}`,
    agent: a.id,
    approvalId,
    name: spec.name,
    task: spec.task,
    approach: spec.approach,
    verification: spec.verification,
    folder: spec.hostFolder,
    extraDirs: spec.hostExtraDirs,
    model: spec.model,
    effort: spec.effort,
    allow: spec.allow,
    machine: spec.machine.id,
    ...(spec.harness === 'codex' || spec.harness === 'agy' || hostlink.endpointOnly(spec.harness ?? '') ? { harness: spec.harness, threadId: null } : spec.harness ? { harness: spec.harness } : {}),
    ...(spec.engine ? { engine: spec.engine } : {}),
    ...(spec.endpoint ? { endpoint: spec.endpoint } : {}),
    ...(spec.noSandbox ? { noSandbox: true } : {}),
    ...(spec.machine_folders?.length ? { guardFolders: spec.machine_folders } : {}),
    ...(spec.toolset ? { toolset: spec.toolset } : {}),
    ...(spec.shellSoft ? { shellSoft: true } : {}),
    ...(spec.remoteFolder ? { remoteFolder: spec.remoteFolder, reportUrl: spec.reportUrl } : {}),
    ...(spec.kind === 'task' ? { kind: 'task' as const, script: spec.script, timeoutS: spec.timeout_s } : {}),
    status: 'starting',
    progress: spec.noSandbox ? [{ ts: now(), text: NO_SANDBOX_NOTE }] : [],
    result: null,
    pending: [],
    briefSent: false,
    nudges: 0,
    awaitingAnswer: false,
    finishedThisTurn: false,
    turn: null,
    sessionId: crypto.randomUUID(),
    token: crypto.randomBytes(32).toString('base64url'),
    createdAt: now(),
    finishedAt: null,
  };
  if (!isTask(w)) {
    const ts = resolvedToolsetOf(w);
    w.toolsShown = toolsShown(ts, w.harness ?? 'claude');
    if (ts.note) w.toolsetNote = ts.note;
  }
  // Over the user's limit or low on memory (0.4.14): it waits in the queue, behind any that already wait.
  const ahead = isTask(w) ? 0 : state.workers.filter((x) => x.agent === a.id && x.status === 'queued' && !/free memory/.test(x.queuedBecause ?? '')).length;
  const why = waitReason(w) ?? (ahead ? `${ahead} host worker${ahead === 1 ? '' : 's'} of ${a.name} already wait${ahead === 1 ? 's' : ''} to start (Settings → Machines → "Most host workers at once"); it starts after them` : null);
  if (why) {
    w.status = 'queued';
    w.queuedBecause = why;
    w.progress.push({ ts: now(), text: `Waiting in the queue: ${why}.` });
  }
  update(() => {
    state.workers.push(w);
    if (key) state.usedApprovals.push(key);
    if (state.usedApprovals.length > 2000) state.usedApprovals.splice(0, 1000);
    // Keep the newest 300 (dropping the oldest finished ones).
    while (state.workers.length > 300) {
      const i = state.workers.findIndex((x) => TERMINAL.includes(x.status));
      if (i < 0) break;
      // Its kept transcript (0.4.15) goes with it.
      for (const f of ['transcript.jsonl', 'transcript.json', STEPS_FILE]) fs.rmSync(path.join(paths.hostWorkerDir(state.workers[i]!.id), f), { force: true });
      state.workers.splice(i, 1);
    }
  });
  audit(w, a, approvalId ? `approved ${approvalId}` : 'no approval (setting off)');
  publish();
  if (!why) void pump(w.id);
  const notes = [...(why ? [`It waits in the queue, not refused: ${why}. You get a message when it starts; message_host_worker meanwhile goes with its brief.`] : []), ...(w.noSandbox ? [NO_SANDBOX_NOTE] : []), ...(w.toolsetNote ? [w.toolsetNote] : [])];
  return { ok: true, host_worker_id: w.id, name: w.name, machine: spec.machine.id, ...(w.harness ? { harness: w.harness } : {}), ...(w.toolset ? { toolset: w.toolset } : {}), ...(w.shellSoft ? { shell_soft: true } : {}), ...(w.toolsShown ? { tools_given: w.toolsShown } : {}), ...(notes.length ? { note: notes.join(' ') } : {}), ...(w.kind ? { kind: w.kind } : {}), status: w.status, folder: w.remoteFolder ?? w.folder, ...(w.remoteFolder ? { sharedFolder: containerFolder(w) } : {}), model: w.model, effort: w.effort, allow: w.allow, approved: !!approvalId, attach: attachCommand(w) };
}

/**
 * The agent API's host-worker routes (/agent-api/machines and /agent-api/host-workers…): the launchpad's agent
 * listener (http.ts) and Kriya One's in-process calls (server/onehosts.ts) both answer through here. The result to
 * send (200), or undefined when the path is not one of these.
 */
export async function agentApi(caller: Agent, method: string, p: string, query: URLSearchParams, body: () => Promise<any>): Promise<unknown> {
  if (p === '/agent-api/machines' && method === 'GET') {
    const own = config.hostWorkers ? machines.all().filter((m) => m.enabled).map((m) => ({ id: m.id, label: m.label, remote: machines.isRemote(m), online: machines.isRemote(m) ? (machines.lastHealth(m.id)?.online ?? null) : true, share: m.share })) : [];
    // Joined machines (Kriya Host) its owner may use, with why one can't take a job right now.
    const joined = hostlink.all().filter((j) => !j.revokedAt && hostlink.mayUse(j, caller)).map((j) => ({ id: j.id, label: j.label, remote: true, online: hostlink.online(j.id), share: 'joined', os: j.info ? `${j.info.os}/${j.info.arch}` : null, notReady: hostlink.readiness(j), jobs: hostlink.jobKinds(j), notReadyTask: hostlink.readiness(j, 'task'), harnesses: hostlink.harnessesOf(j).map((h) => ({ id: h.id, ok: h.ok, ...(h.why ? { why: h.why } : {}), ...(h.note ? { note: h.note } : {}) })), engines: hostlink.enginesOf(j.caps).filter((e) => e.found).map((e) => ({ id: e.id, version: e.version, signedIn: e.signedIn, ...(e.models.length ? { models: e.models.slice(0, 12) } : {}), ...(hostlink.modelMeans(e) ? { modelsMean: hostlink.modelMeans(e) } : {}) })), harnessInventory: hostlink.harnessInventory(j).map((h) => ({ id: h.id, installed: h.installed, version: h.version, by: h.by })), guard: guardBrief(j) }));
    return { machines: [...own, ...joined] };
  }
  if (p === '/agent-api/host-workers' && method === 'POST') return spawn(caller, await body());
  if (p === '/agent-api/host-workers' && method === 'GET') return { host_workers: list(caller.id) };
  const t = p.match(/^\/agent-api\/host-workers\/([\w.-]{1,64})\/transcript$/);
  if (t && method === 'GET') return transcript(t[1]!, caller.id);
  const m = p.match(/^\/agent-api\/host-workers\/([\w.-]{1,64})(?:\/(message|stop))?$/);
  if (!m) return undefined;
  if (!m[2] && method === 'GET') return get(m[1]!, caller.id, query.get('screen') === '1');
  if (m[2] === 'message' && method === 'POST') {
    const b = await body();
    return message(m[1]!, caller.id, b.text, b.from);
  }
  if (m[2] === 'stop' && method === 'POST') return stop(m[1]!, { agent: caller.id });
  return undefined;
}

// Per worker: the message being delivered (the next one waits for it).
const delivering = new Map<string, Promise<void>>();

/**
 * A message from the agent, or from the user in the agent's panel (`from: 'user'`). While the worker is in a turn it is
 * typed into its running session at once (Claude Code takes it in at its next step, or as the next prompt when the turn
 * ends first): `{delivered: true}`. Otherwise, or when that fails, it waits in the queue for the next turn: `{queued: n}`.
 * One message at a time per worker, so they arrive in the order sent (with any still queued in front).
 */
export function message(id: string, agent: string, text: unknown, from?: unknown) {
  const w = need(id, agent);
  const t = String(text ?? '').trim();
  if (!t) throw new HostError('text is required');
  if (w.status === 'stopped' && !revivable(w)) throw new HostError(`host worker ${w.id} was stopped; ask for a new one`, 409);
  if (isTask(w)) throw new HostError(`host worker ${w.id} is a task job (a fixed script): it takes no messages`, 409);
  const line = `[${from === 'user' ? 'user' : 'master'}] ${t.slice(0, 50_000)}`;
  const r = (delivering.get(w.id) ?? Promise.resolve()).then(() => deliver(w, line));
  const tail = r.catch(() => {}).then(() => {
    if (delivering.get(w.id) === tail) delivering.delete(w.id);
  });
  delivering.set(w.id, tail);
  return r;
}

/** Stopped with messages it never got: a message resumes it with them (COMPACT-STUCK1). */
const revivable = (w: HostWorker) => w.status === 'stopped' && w.briefSent && w.pending.length > 0;

/**
 * HY1 (leftovers.ts): the workers of a machine as the clean-up there must see them. ended: over, and no message brings it
 * back (a task job, or one that was stopped). resumable: a message continues it, in its folder and session. due: its
 * report, or the copy of its folder, is not through yet. nocopy: the copy in the shared folder is gone, so the machine
 * may have the only one.
 */
export type LeftoverWorker = { job: string; name: string; folder: string; state: 'running' | 'resumable' | 'due' | 'nocopy' | 'ended'; endedAt: string | null };
export function leftoverWorkers(machineId: string): LeftoverWorker[] {
  const stateOf = (w: HostWorker): LeftoverWorker['state'] => {
    if (!TERMINAL.includes(w.status) || pumping.has(w.id) || delivering.has(w.id)) return 'running';
    if (w.reportDue || state.relays.some((r) => r.worker === w.id && r.status !== 'stopped')) return 'due';
    if (w.status === 'stopped' ? revivable(w) : !isTask(w)) return 'resumable';
    try {
      if (!fs.readdirSync(w.folder).length) return 'nocopy';
    } catch {
      return 'nocopy';
    }
    return 'ended';
  };
  return state.workers.filter((w) => (w.machine ?? '') === machineId).map((w) => ({ job: w.id, name: w.name, folder: w.remoteFolder ?? '', state: stateOf(w), endedAt: w.finishedAt }));
}

async function deliver(w: HostWorker, line: string): Promise<{ ok: true; delivered: true; delivery: Delivery; note: string } | { ok: true; queued?: number; delivery: Delivery; note: string }> {
  update(() => {
    w.awaitingAnswer = false;
    w.nudges = 0;
  });
  // NAT-SHELL1: its shell waits for this (`kriya ask`): it gets it there, in the same turn.
  const asked = shellAsks.get(w.id);
  if (asked) {
    asked.answers.push(line);
    return { ok: true, delivered: true, delivery: 'now', note: 'It was waiting for an answer in its shell (kriya ask): it has this now, in the same turn.' };
  }
  if (w.status === 'queued') {
    const queued = update(() => w.pending.push(line));
    return { ok: true, delivery: 'next-turn', queued, note: `It hasn't started yet (it waits in the queue: ${w.queuedBecause ?? 'its turn'}); the message goes in with its brief when it starts.` };
  }
  const turn = w.status === 'stopped' ? null : await inTurn(w);
  // Counted before typing (synchronously with the check that the turn is still the same): a turn that ends meanwhile
  // then waits for the prompt Claude Code makes of it (followUp).
  if (turn && w.turn === turn) {
    update(() => (turn.delivered = (turn.delivered ?? 0) + 1));
    if (await typeIn(w, [...w.pending, line].join('\n\n'))) {
      update(() => w.pending.splice(0));
      publish();
      return { ok: true, delivered: true, delivery: 'typed-in', note: DELIVERY_NOTE['typed-in'] };
    }
  }
  // What happens to it (item 93 b): the agent is told, not left with a bare queue count. A session busy on a turn of
  // its own (0.4.14: nothing sent by the launchpad) gets it when that turn ends.
  const busyAlone = !turn && !pumping.has(w.id) && !w.limitWait && !TERMINAL.includes(w.status) && tuiHarness(w) && (await readPane(w).catch(() => null))?.status === 'working';
  const delivery: Delivery = w.status === 'stopped' ? 'resumed' : w.limitWait ? 'waiting-for-reset' : pumping.has(w.id) || busyAlone ? 'next-turn' : TERMINAL.includes(w.status) ? 'resumed' : 'now';
  if (delivery === 'resumed') apiErrors.ok(w.id);
  const queued = update(() => w.pending.push(line));
  if (w.status === 'stopped') setStatus(w, 'idle');
  void pump(w.id);
  return { ok: true, delivery, ...(delivery === 'next-turn' || delivery === 'waiting-for-reset' ? { queued } : {}), note: DELIVERY_NOTE[delivery] };
}

/** Claude Code in tmux (a turn is typed into its screen), not Codex exec, agy print mode or an endpoint engine. */
const tuiHarness = (w: HostWorker) => !(w.harness === 'codex' || w.harness === 'agy' || hostlink.endpointOnly(w.harness ?? ''));

/** A turn is in flight: sent, its Stop hook not fired yet, and the session working on it. */
async function inTurn(w: HostWorker) {
  const turn = w.turn;
  // Codex exec and agy print mode take nothing mid-turn: the message waits for the next turn.
  if (w.harness === 'codex' || w.harness === 'agy' || hostlink.endpointOnly(w.harness ?? '')) return null;
  if (!pumping.has(w.id) || !turn || !w.briefSent || w.status !== 'working') return null;
  const s = await stopFile(w).catch(() => null);
  if (s && s.mtimeMs >= turn.sentAt - 500) return null;
  return (await readPane(w).catch(() => null))?.status === 'working' ? turn : null;
}

/** Paste the text into the running session and press Enter (Enter once more if it still sits in the input box). */
async function typeIn(w: HostWorker, text: string) {
  const name = tmuxName(w);
  const buf = `hw-${name}`;
  const loaded = remoteOf(w) || joinedOf(w) ? await tmux(w, ['load-buffer', '-b', buf, '-'], text) : await tmux(w, ['set-buffer', '-b', buf, '--', text]);
  if (loaded.code !== 0) return false;
  if ((await tmux(w, ['paste-buffer', '-p', '-d', '-b', buf, '-t', `=${name}:`])).code !== 0) return false;
  await sleep(500);
  if ((await tmux(w, ['send-keys', '-t', `=${name}:`, 'Enter'])).code !== 0) return false;
  await sleep(1000);
  if (promptStillPending(await capture(w, 60))) await tmux(w, ['send-keys', '-t', `=${name}:`, 'Enter']);
  return true;
}

export async function stop(id: string, by: { agent?: string; user?: boolean }) {
  const w = need(id, by.agent);
  const wasQueued = w.status === 'queued';
  if (w.status !== 'stopped') {
    stops.set(w.id, (stops.get(w.id) ?? 0) + 1);
    update(() => (w.limitWait = null));
    // What it was given but never got stays in its queue.
    putBack(w);
    update(() => (w.awaitingAnswer = false));
    releaseShellAsk(w); // an answer its shell never took waits with the rest (WORKERSTOP1)
    armWake(w);
    setStatus(w, 'stopped');
    // Told only when the user stopped it; the agent knows when it did it itself.
    if (by.user) relay(w, 'stopped', 'The user stopped this host worker from the launchpad.');
  }
  if (wasQueued) return { ok: true, status: w.status };
  const j = joinedOf(w);
  if ((isTask(w) || isEngine(w)) && j) await joinedCall(j, 'jobkill', { job: w.id }).catch(() => null);
  else await tmux(w, ['kill-session', '-t', `=${tmuxName(w)}`]);
  const queued = w.pending.length;
  return { ok: true, status: w.status, ...(queued ? { queued, note: `${queued} message${queued === 1 ? '' : 's'} it never got ${queued === 1 ? 'is' : 'are'} kept: message_host_worker resumes it with ${queued === 1 ? 'it' : 'them'}.` } : {}) };
}

export async function screen(id: string, agent?: string, lines = 60) {
  const w = need(id, agent);
  const jw = joinedOf(w);
  if (jw && isEngine(w)) return joinedEngineScreen(w.harness as Engine, w.id, (op, args, t) => joinedCall(jw, op, args, t), lines);
  if (w.harness === 'codex') return codexScreen(stateDir(w), lines);
  if (w.harness === 'agy') return agyScreen(stateDir(w), lines);
  if (isTask(w)) {
    const j = joinedOf(w);
    const st = j ? await joinedCall<any>(j, 'jobstate', { job: w.id, lines }).catch((e: Error) => ({ output: `(${e.message})` })) : null;
    return String(st?.output ?? '');
  }
  const text = await capture(w, Math.max(lines, 60));
  return text.split('\n').slice(-lines).join('\n');
}

export async function get(id: string, agent?: string, withScreen = false) {
  const w = need(id, agent);
  if (!withScreen) return view(w);
  const text = await screen(w.id, agent);
  return { ...view(w), screen: text, ...(await guardView(w, text)) };
}

// ---------------------------------------------------------------- the session's transcript (0.4.15, JAIL3e)
// "How it was done" and the Transcript for host workers: the worker's Claude Code session (.jsonl) read from its joined
// machine through Kriya Host's worker.transcript (host/transcript.go: that job's recorded session only), paged, and
// kept here (paths.hostWorkerDir(id)/transcript.jsonl, 0600) so a finished worker's still shows when the machine is
// offline. New lines are fetched from where the copy ends. The agent side (server/hostworkertimeline.ts) redacts and
// summarises it exactly as for its own workers; the host workers' MCP tokens are taken out here first.

const TRANSCRIPT_MAX = 32 * 1024 * 1024;
export const UPDATE_HOST_NOTE = (machine: string) => `Update Kriya Host on ${machine} to see this (0.4.15 or newer; Kriya Host updates itself unless that is turned off in Settings → Devices → Machines).`;
type TranscriptMeta = { size: number; complete: boolean; at: string; sessionId: string; truncated?: boolean };
export type TranscriptRead = {
  id: string;
  kind: 'claude' | 'task' | 'engine';
  machine: string;
  lines: string[];
  source: 'live' | 'cache' | 'local' | null;
  note?: string;
  outdated?: boolean;
  task?: { script: string; createdAt: string; finishedAt: string | null; status: string; output: string | null; exit: string | null };
};
const txFile = (w: HostWorker) => path.join(paths.hostWorkerDir(w.id), 'transcript.jsonl');
const txMetaFile = (w: HostWorker) => path.join(paths.hostWorkerDir(w.id), 'transcript.json');
const fetching = new Map<string, Promise<TranscriptRead>>();

function txMeta(w: HostWorker): TranscriptMeta | null {
  try {
    const m = JSON.parse(fs.readFileSync(txMetaFile(w), 'utf8'));
    return m.sessionId === w.sessionId && Number.isInteger(m.size) ? m : null;
  } catch {
    return null;
  }
}
const txCached = (w: HostWorker, meta: TranscriptMeta | null) => {
  if (!meta) return '';
  try {
    return fs.readFileSync(txFile(w), 'utf8');
  } catch {
    return '';
  }
};
/** The host workers' MCP tokens out of a transcript (the agent side then redacts as for its own workers). */
function noTokens(raw: string) {
  let t = raw;
  for (const x of state.workers) if (x.token && x.token.length >= 16) t = t.split(x.token).join('••••••');
  return t;
}
const linesOf = (raw: string) => raw.split('\n').filter((l) => l.trim());

/** A task job's timeline facts: what's recorded (its script, its times, its result) and, while it runs, its output. */
async function taskRead(w: HostWorker, j: Machine | null): Promise<TranscriptRead> {
  let output: string | null = null;
  let exit: string | null = null;
  const r = w.result;
  if (r) {
    const m = /^Task job (.+?)\. The end of its output:\n([\s\S]*)$/.exec(r.summary);
    exit = m ? m[1]! : r.status;
    output = m ? m[2]! : r.summary;
  } else if (j && w.taskStarted && hostlink.online(j.id)) {
    const st = await joinedCall<any>(j, 'jobstate', { job: w.id, lines: 60 }, 10_000).catch(() => null);
    output = st ? String(st.output ?? '') : null;
  }
  return {
    id: w.id, kind: 'task', machine: j?.label ?? machineName(w), lines: [], source: null,
    task: { script: w.script ?? '', createdAt: w.createdAt, finishedAt: w.finishedAt, status: w.status, output: output === null ? null : noTokens(output.slice(-3000)), exit },
  };
}

async function fetchTranscript(w: HostWorker): Promise<TranscriptRead> {
  const j = joinedOf(w);
  const machine = j?.label ?? machineName(w);
  const base = { id: w.id, kind: 'claude' as const, machine };
  if (!j) {
    // The launchpad's own host: the file is here. Another machine of an ssh cluster: not fetched.
    if (remoteOf(w)) return { ...base, lines: [], source: null, note: `Its session is on ${machine}; only machines joined with Kriya Host send it.` };
    try {
      return { ...base, lines: linesOf(noTokens(fs.readFileSync(transcriptPath(HOME, w.folder, w.sessionId, w.harness === 'local' ? localHome(w) : undefined), 'utf8'))), source: 'local' };
    } catch {
      return { ...base, lines: [], source: null };
    }
  }
  const meta = txMeta(w);
  let raw = txCached(w, meta);
  const cached = (note?: string, outdated?: boolean): TranscriptRead => ({ ...base, lines: linesOf(noTokens(raw)), source: meta ? 'cache' : null, ...(note ? { note } : {}), ...(outdated ? { outdated } : {}) });
  // Finished and all here (a worker messaged again after it finished is read on from where the copy ends).
  if (meta?.complete && TERMINAL.includes(w.status)) return cached(meta.truncated ? `Only its first ${Math.round(TRANSCRIPT_MAX / 1024 / 1024)} MB are kept.` : undefined);
  const jm = hostlink.find(j.id);
  if (!hostlink.online(j.id)) return cached(meta ? `${machine} is offline: this is its session as of ${meta.at.replace('T', ' ').slice(0, 16)} UTC.` : `${machine} is offline: its session shows when it is back.`);
  if ((jm?.info?.proto ?? 1) < 2) return cached(UPDATE_HOST_NOTE(machine), true);
  let off = meta?.size ?? 0;
  let add = '';
  let eof = false;
  let truncated = false;
  let restarted = false;
  try {
    for (let pages = 0; pages < 64 && !eof; pages++) {
      const r = await joinedCall<any>(j, 'worker.transcript', { job: w.id, offset: off }, 30_000);
      if (r?.sessionId !== w.sessionId) throw new HostError(`${machine} answered with another session`, 502);
      if (typeof r.size === 'number' && r.size < off) {
        // The file is shorter than the copy (a new session in its place): start over.
        raw = '';
        add = '';
        off = 0;
        restarted = true;
        continue;
      }
      add += String(r.data ?? '');
      off = Number(r.next) || off;
      eof = r.eof === true;
      if (raw.length + add.length >= TRANSCRIPT_MAX) {
        truncated = true;
        break;
      }
    }
  } catch (e) {
    const msg = (e as Error).message;
    if (/unknown call/.test(msg)) return cached(UPDATE_HOST_NOTE(machine), true);
    if (/no session recorded/.test(msg)) return cached(`${machine} has no session recorded for it: it started before Kriya Host there was updated to 0.4.15, so its steps can't be read.`);
    if (!add) return cached(`Couldn't read its session from ${machine}: ${msg}`);
  }
  raw += add;
  if (add || !meta || (TERMINAL.includes(w.status) && eof)) {
    try {
      fs.mkdirSync(paths.hostWorkerDir(w.id), { recursive: true, mode: 0o700 });
      if (meta && !restarted) fs.appendFileSync(txFile(w), add, { mode: 0o600 });
      else fs.writeFileSync(txFile(w), raw, { mode: 0o600 });
      const next: TranscriptMeta = { size: off, complete: TERMINAL.includes(w.status) && (eof || truncated), at: now(), sessionId: w.sessionId, ...(truncated ? { truncated } : {}) };
      fs.writeFileSync(txMetaFile(w), JSON.stringify(next), { mode: 0o600 });
    } catch (e) {
      console.error(`host worker ${w.id}: couldn't keep its transcript: ${(e as Error).message}`);
    }
  }
  return { ...base, lines: linesOf(noTokens(raw)), source: 'live', ...(truncated ? { note: `Only its first ${Math.round(TRANSCRIPT_MAX / 1024 / 1024)} MB are shown.` } : {}) };
}

/**
 * WT3: an engine worker's session (Codex, Antigravity, OpenCode, Pi, Qwen Code) as Claude Code lines
 * (enginesteps.ts): the turns kept here as they were followed (stepsRecorder), else, for a worker from before 0.4.15,
 * its last turn: turn.jsonl in its state folder on this host, or on its joined machine through the same `enginestate`
 * call that follows its turns (no new Kriya Host call).
 */
async function engineRead(w: HostWorker, j: Machine | null): Promise<TranscriptRead> {
  const machine = j?.label ?? machineName(w);
  const h = w.harness as EngineHarness;
  const engine = isEngineHarness(h) ? ENGINE_LABEL[h] : view(w, false).harnessLabel;
  const base = { id: w.id, kind: 'claude' as const, machine };
  if (!isEngineHarness(h)) return { ...base, kind: 'engine', lines: [], source: null, note: NO_STEPS_NOTE(engine) };
  const anchor = Date.parse(w.createdAt) || Date.now();
  let lines = engineSession(h, j || remoteOf(w) ? null : stateDir(w), anchor, stepsFile(w));
  let source: TranscriptRead['source'] = lines.length ? 'local' : null;
  if (!lines.length && j && hostlink.online(j.id)) {
    // Its last turn, read from the machine (a worker from before Kriya kept its turns).
    try {
      let raw = '';
      let off = 0;
      for (let pages = 0; pages < 32; pages++) {
        const st = await joinedCall<any>(j, 'enginestate', { job: w.id, offset: off }, 30_000);
        const chunk = Buffer.from(String(st?.chunk ?? ''), 'base64');
        if (!chunk.length) break;
        raw += chunk.toString('utf8');
        off = (Number(st.offset) || 0) + chunk.length;
        if (raw.length >= TRANSCRIPT_MAX) break;
      }
      const turn = linesOf(raw);
      if (turn.length) {
        lines = claudeLines(h, [rawTurn(turn, anchor)]);
        source = 'live';
      }
    } catch {}
  }
  if (lines.length) return { ...base, lines: linesOf(noTokens(lines.join('\n'))), source };
  // Not started yet: the views say so; else there is nothing to read.
  const started = !!w.turn || TERMINAL.includes(w.status) || w.status === 'idle';
  return { ...base, lines: [], source: null, ...(started ? { note: NO_STEPS_NOTE(engine) } : {}) };
}

/** A host worker's session for the agent that owns it (agent API GET /agent-api/host-workers/<id>/transcript). */
export async function transcript(id: string, agent?: string): Promise<TranscriptRead> {
  const w = need(id, agent);
  const j = joinedOf(w);
  if (isTask(w)) return taskRead(w, j);
  if (isEngine(w)) return engineRead(w, j);
  let p = fetching.get(w.id);
  if (!p) {
    p = fetchTranscript(w).finally(() => fetching.delete(w.id));
    fetching.set(w.id, p);
  }
  return p;
}

/** HS1: what the guard did for a worker on a joined machine (its log there, denials in its output). */
async function guardView(w: HostWorker, text: string) {
  const j = joinedOf(w);
  if (!j) return {};
  const log = await joinedCall<any>(j, 'guardlog', { job: w.id, lines: 200 }, 10_000).catch(() => null);
  const events = guardEvents(log, text);
  const hint = guardHint(events);
  return { guard: { events, ...(hint ? { hint } : {}) } };
}

// ---------------------------------------------------------------- relays to the agent's inbox

function relay(w: HostWorker, status: string, text: string) {
  const what = status === 'asks' ? 'asks' : status === 'stalled' ? 'stalled' : status === 'stopped' ? 'stopped' : status === 'waiting' ? 'has a message waiting' : `finished: ${status}`;
  update(() => {
    state.relays.push({ id: `e_${crypto.randomBytes(6).toString('hex')}`, agent: w.agent, worker: w.id, status, from: `host worker "${w.name}" (${w.id}) ${what}`, text, ts: now(), tries: 0, next: 0 });
    if (state.relays.length > 500) state.relays.splice(0, state.relays.length - 500);
  });
  void flush();
}

let flushing = false;
/** Deliver the waiting relays (oldest first per agent); failures retry with backoff (5 s … 5 min), across restarts. */
export async function flush() {
  if (flushing) return;
  flushing = true;
  try {
    const failed = new Set<string>();
    for (const r of [...state.relays]) {
      if (r.next > Date.now() || failed.has(r.agent)) continue;
      const a = registry.load(r.agent);
      if (!a) {
        update(() => state.relays.splice(state.relays.indexOf(r), 1));
        continue;
      }
      let error = '';
      const payload = { id: r.id, worker_id: r.worker, status: r.status, from: r.from, text: r.text, ts: r.ts };
      if (agentLink) error = await agentLink.relay(a, payload).catch((e: Error) => e.message || 'failed');
      else error = 'the agent is not linked';
      if (!error) {
        update(() => state.relays.splice(state.relays.indexOf(r), 1));
        continue;
      }
      // Keep the order per agent: later events wait for this one.
      failed.add(r.agent);
      update(() => {
        r.tries++;
        r.error = error;
        r.next = Date.now() + Math.min(300_000, 5000 * 2 ** Math.min(r.tries - 1, 6));
      });
    }
  } finally {
    flushing = false;
  }
}

export const pendingRelays = () => state.relays.map(({ id, agent, worker, from, tries, error }) => ({ id, agent, worker, from, tries, error: error ?? null }));

// ---------------------------------------------------------------- MCP for the host workers (POST /hw/mcp)

const TOOLS = [
  { name: 'progress', description: 'Tell the master where you are (one line, at milestones).', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
  {
    name: 'ask_master',
    description: "Ask the master a question you can't decide yourself. Then end your turn; the answer arrives as your next message.",
    inputSchema: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'] },
  },
  {
    name: 'finish',
    description: 'Report the end of your work to the master, exactly once, after verifying it.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['done', 'failed', 'blocked'] },
        summary: { type: 'string', description: 'What you did and found' },
        verification: { type: 'string', description: 'What you checked, how, and the results' },
        outputs: { type: 'array', items: { type: 'string' }, description: 'Absolute paths of files you produced' },
      },
      required: ['status', 'summary', 'verification'],
    },
  },
];

const TRACK_TOOL = {
  name: 'code_graph_track',
  description: 'The code graph (gortex): name the git checkout you work in on this machine (a clone or worktree of a repo the user selected for the code graph). Answers at once; gortex indexes it in the background and the code-graph tools then answer for it.',
  inputSchema: { type: 'object', properties: { folder: { type: 'string', description: 'The absolute path of the checkout on this machine' } }, required: ['folder'] },
};
/** The tools a host worker gets: code_graph_track only on a joined machine whose worker has the code graph. */
const toolsFor = (w: HostWorker) => (codeGraphOf(w) ? [...TOOLS, TRACK_TOOL] : TOOLS);

async function codeGraphTrack(w: HostWorker, args: any) {
  const j = joinedOf(w);
  const jm = j ? hostlink.find(j.id) : null;
  if (!jm || !codeGraphOf(w)) throw new Error('the code graph is not available to this worker');
  const folder = String(args?.folder ?? '').trim();
  if (!folder) throw new Error('folder is required');
  const r = await gortexhost.trackOn(jm, folder);
  return r.tracked ? { ok: true, folder, note: `${r.note}: the code-graph tools answer for it in a minute or two (they say "warming up" until then)` } : { ok: false, folder, note: `${r.note}. Use Read/Grep there.` };
}

function workerForToken(token: string | undefined) {
  if (!token) return null;
  const got = crypto.createHash('sha256').update(token).digest();
  return state.workers.find((w) => crypto.timingSafeEqual(got, crypto.createHash('sha256').update(w.token).digest())) ?? null;
}

export function callTool(w: HostWorker, name: string, args: any) {
  if (w.status === 'stopped') throw new Error('this host worker was stopped');
  if (name === 'progress') {
    const text = String(args?.text ?? '').slice(0, 2000);
    update(() => {
      w.progress.push({ ts: now(), text });
      if (w.progress.length > 200) w.progress.splice(0, 100);
    });
    publish();
    return { ok: true };
  }
  if (name === 'ask_master') {
    const q = String(args?.question ?? '').trim();
    if (!q) throw new Error('question is required');
    update(() => {
      w.awaitingAnswer = true;
      w.question = q.slice(0, 8000);
    });
    relay(w, 'asks', `${q.slice(0, 8000)}\n(Answer with message_host_worker.)`);
    publish();
    return { ok: true, note: 'Sent to the master. End your turn now; the answer arrives as your next message.' };
  }
  if (name === 'finish') {
    const status = String(args?.status ?? '');
    if (!['done', 'failed', 'blocked'].includes(status)) throw new Error('status is done, failed or blocked');
    const outputs = Array.isArray(args?.outputs) ? args.outputs.map(String).slice(0, 100) : [];
    const result = { status, summary: String(args?.summary ?? '').slice(0, 20_000), verification: String(args?.verification ?? '').slice(0, 20_000), outputs };
    shellAsks.delete(w.id);
    update(() => {
      w.result = result;
      w.nudges = 0;
      w.finishedThisTurn = true;
      w.awaitingAnswer = false;
    });
    // In a turn (item 93 b, R12): still working until the turn ends; then (pump) done, the folder copied back, the
    // master told, unless a message comes first (then the worker handles it). A task job has no turn: at once.
    if (pumping.has(w.id) && !isTask(w)) heldReports.add(w.id);
    else finishNow(w);
    return { ok: true, note: 'Reported to the master. End your turn now.' };
  }
  throw new Error(`unknown tool ${name}`);
}

/** A finish takes effect: its status, then the report (the folder copied back first). */
function finishNow(w: HostWorker) {
  const result = w.result!;
  setStatus(w, result.status as HostWorkerStatus);
  const out = result.outputs.length ? `\nOutputs:\n${result.outputs.map((o: string) => `- ${o}`).join('\n')}` : '';
  const text = `Summary: ${w.noSandbox ? `(${NO_SANDBOX_NOTE}) ` : ''}${result.summary}\nVerification: ${result.verification || '(none given)'}${out}${waitingNote(w.pending.length)}`;
  reportFinish(w, result.status, text);
}

/** After a restart: a joined machine is not connected yet, so its folder waits for it. */
async function reportAgain(w: HostWorker) {
  const due = w.reportDue!;
  const j = joinedOf(w);
  if (j) await hostlink.back(j.id);
  if (w.reportDue === due) reportFinish(w, due.status, due.text, due.at);
}

/** The finish report to the agent, with the folder copied back first where it isn't shared. */
function reportFinish(w: HostWorker, status: string, text: string, at = now()) {
  const due = { status, text, at };
  update(() => (w.reportDue = due));
  // The report on its way and no longer due, in one save. (A newer one may be due by now: that stays.)
  const send = (line: string) => {
    if (w.reportDue === due) w.reportDue = null;
    relay(w, status, line);
  };
  const m = remoteOf(w);
  const j = joinedOf(w);
  if (j) {
    // Copy the folder back into the shared folder first, so the outputs are there when the master reads the news.
    void hostlink
      .syncOut(j.id, w.id, w.folder, w.remoteFolder!)
      .then((r: any) => `copied back to ${containerFolder(w)} (${r?.files ?? 0} files${r?.unchanged ? `, ${r.unchanged} unchanged` : ''}${r?.skipped?.length ? `; NOT copied: ${r.skipped.length}: ${r.skipped.slice(0, 5).join('; ')}${r.skipped.length > 5 ? '; …' : ''}` : ''})`)
      .catch((e: Error) => `NOT copied back (${e.message}); it is on ${j.label} only`)
      .then((synced: string) => send(`${text}\nFolder (on ${j.label}): ${w.remoteFolder}, ${synced}`));
  } else if (!m) send(`${text}\nFolder (on the host): ${w.folder}`);
  else if (m.share !== 'rsync') send(`${text}\nFolder (on ${m.label}, shared with the host): ${w.folder}`);
  else {
    // Not shared: copy the folder back first (rsync --update, no delete), so the outputs are on the host too.
    void machines.rsync(m, w.folder, 'pull').then((r) => {
      const synced = r.code === 0 ? `copied back to the host at the same path` : `NOT copied back (${r.stderr.trim().split('\n').pop() || `rsync exit ${r.code}`}); it is on ${m.label} only`;
      send(`${text}\nFolder (on ${m.label}): ${w.folder}, ${synced}`);
    });
  }
}

/**
 * NAT-SHELL1 · `kriya ask` on a host worker (bin/kriya-cli, tools/call ask_master_wait: not in tools/list, so no MCP
 * client sees it): ask_master, then the master's next message is kept for the shell (deliver) instead of typed in or
 * queued, until the shell takes it (ack). Not taken by the end of the turn: it goes to the next prompt, as ask_master's
 * answer would. In memory only: a launchpad restart drops the wait (the answer then arrives as a message).
 */
const shellAsks = new Map<string, { answers: string[]; delivered: number }>();

async function askMasterWait(w: HostWorker, a: any) {
  if (a?.ack || a?.give_up) {
    const s = shellAsks.get(w.id);
    shellAsks.delete(w.id);
    const rest = a.give_up ? s?.answers ?? [] : s ? s.answers.slice(s.delivered) : [];
    if (rest.length) {
      update(() => w.pending.push(...rest));
      void pump(w.id);
    }
    return { ok: true };
  }
  const q = String(a?.question ?? '').trim();
  if (q) {
    callTool(w, 'ask_master', { question: q });
    shellAsks.set(w.id, { answers: [], delivered: 0 });
  } else if (!shellAsks.has(w.id)) throw new Error('no question is waiting for an answer: give the question');
  const end = Date.now() + Math.max(1, Math.min(300, Number(a?.timeout_s) || 60)) * 1000;
  while (Date.now() < end) {
    if (find(w.id)?.status === 'stopped') break;
    const s = shellAsks.get(w.id);
    if (!s) break;
    if (s.answers.length) {
      s.delivered = s.answers.length;
      return { answered: true, answer: s.answers.join('\n\n') };
    }
    await sleep(100);
  }
  return { answered: false, note: 'No answer yet. Wait again, or end your turn: the answer then arrives as your next message.' };
}

function releaseShellAsk(w: HostWorker) {
  const s = shellAsks.get(w.id);
  if (!s) return;
  shellAsks.delete(w.id);
  if (s.answers.length) update(() => w.pending.push(...s.answers));
}

async function rpc(w: HostWorker, msg: any) {
  const id = msg?.id;
  const ok = (result: unknown) => ({ jsonrpc: '2.0', id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return fail(-32600, 'invalid request');
  if (id === undefined) return null; // a notification (notifications/initialized, …)
  switch (msg.method) {
    case 'initialize':
      return ok({ protocolVersion: String(msg.params?.protocolVersion ?? '2025-06-18'), capabilities: { tools: {} }, serverInfo: { name: 'upa', version: '0.1.0' } });
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: toolsFor(w) });
    case 'tools/call':
      try {
        const name = String(msg.params?.name ?? '');
        const r = name === TRACK_TOOL.name ? await codeGraphTrack(w, msg.params?.arguments ?? {}) : name === 'ask_master_wait' ? await askMasterWait(w, msg.params?.arguments ?? {}) : callTool(w, name, msg.params?.arguments ?? {});
        return ok({ content: [{ type: 'text', text: JSON.stringify(r, null, 2) }] });
      } catch (e) {
        return ok({ content: [{ type: 'text', text: `Error: ${(e as Error).message}` }], isError: true });
      }
    default:
      return fail(-32601, `method not found: ${msg.method}`);
  }
}

/** Streamable HTTP MCP, stateless with JSON responses (like upa's own /mcp), bearer = the worker's token. */
export async function handleMcp(req: http.IncomingMessage, res: http.ServerResponse, body: unknown) {
  const send = (status: number, b?: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(b === undefined ? '' : JSON.stringify(b));
  };
  const w = workerForToken(req.headers.authorization?.replace(/^Bearer\s+/i, ''));
  if (!w) return send(401, { error: 'unknown host worker token' });
  if (req.method !== 'POST') return void res.writeHead(405, { allow: 'POST' }).end();
  const replies = (await Promise.all((Array.isArray(body) ? body : [body]).map((m) => rpc(w, m)))).filter((r) => r !== null);
  if (!replies.length) return send(202);
  send(200, Array.isArray(body) ? replies : replies[0]);
}

// ---------------------------------------------------------------- start-up

let timer: NodeJS.Timeout | null = null;

/** Load the state, pick up turns in flight and waiting messages, and keep delivering relays. */
export function init() {
  hostlink.starting();
  load();
  hostlink.setJobHooks({
    jobsOn: (id) => state.workers.filter((w) => w.machine === id && !TERMINAL.includes(w.status)).length,
    onRevoke: async (id) => {
      for (const w of state.workers.filter((x) => x.machine === id && x.status !== 'stopped')) {
        const live = !TERMINAL.includes(w.status);
        await stop(w.id, {}).catch(() => null);
        if (live) relay(w, 'stopped', `The machine ${id} was revoked in the launchpad, so this host worker was stopped.`);
      }
    },
  });
  machines.setWorkerInfo({
    activeOn: (id) => state.workers.filter((w) => (w.machine ?? machines.MASTER) === id && !TERMINAL.includes(w.status)).length,
    needsTunnel: (id) => {
      const m = machines.find(id);
      if (!m || !machines.isRemote(m) || !state.workers.some((w) => w.machine === id && w.status !== 'stopped')) return false;
      try {
        return machines.reportRoute(m).mode === 'tunnel';
      } catch {
        return false;
      }
    },
  });
  for (const w of state.workers) {
    // It finished, and the launchpad ended before the report was on its way.
    if (w.reportDue) void reportAgain(w);
    if (w.status === 'stopped' || w.status === 'queued') continue;
    if (w.limitWait) {
      armWake(w);
      continue;
    }
    if (TERMINAL.includes(w.status) && !w.pending.length && !w.turn) continue;
    if (!TERMINAL.includes(w.status) && w.status !== 'idle' && w.briefSent && !w.turn && !w.pending.length && !w.inflight) {
      // The launchpad went down between starting a turn and sending it: nothing to wait for.
      setStatus(w, 'stalled');
      relay(w, 'stalled', 'The launchpad restarted while this host worker was starting a turn, so that prompt was lost. Use message_host_worker to continue, or stop_host_worker.');
      continue;
    }
    void pump(w.id, true);
  }
  void flush();
  releaseQueued();
  // Free memory and the settings change by themselves: what waits is looked at again every 5 s.
  timer = setInterval(() => {
    void flush();
    releaseQueued();
  }, 5000);
  timer.unref();
}

export function shutdown() {
  if (timer) clearInterval(timer);
  timer = null;
}

/** Tests: forget in-memory state (the file stays). */
export function _reset() {
  pumping.clear();
  shutdown();
  load();
}
