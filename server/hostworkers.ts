import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { z } from 'zod';
import * as canvas from './canvas.ts';
import { config, paths } from './config.ts';
import { bus } from './bus.ts';
import { agyRunEffort } from './agyproto.ts';
import { engineDefault } from './engineregistry.ts';
import { enqueue } from './inbox.ts';
import { atomicWrite, store, type HostWorkerSpec } from './store.ts';
import { readSecrets } from './tools.ts';
import { parseToolset, ToolsetError, toolsetText, type Toolset } from './toolset.ts';
import { redactor, redactResult } from './workertranscript.ts';

// Host workers (agent side): Claude Code (or Codex, Antigravity) sessions and task jobs run on machines joined to this
// Kriya One with Kriya Host, e.g. to set up a GPU service. spawn_host_worker with a brief goes to the host subsystem
// (server/hosts/hostworkers.ts, in this process: onehosts.ts), which starts it at once unless the "Ask me before each
// host worker" setting is on or the brief lifts a guard rail (`allow`); then (approval_required) it asks the user: an
// approval that stores the brief, and with the approved id the subsystem runs exactly that brief. What happens
// (finished / asks / stalled / stopped) is relayed back and lands in the master's inbox. Kriya One only.

export class HostWorkerError extends Error {
  status: number;
  // From the host subsystem: its status and reply.
  upstream?: { status: number; body: Record<string, any> };
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

// Kriya One (KRIYA_MODE=one): always on, on the machines joined straight to it with Kriya Host (server/onehosts.ts).
const isOne = () => config.mode === 'one';
// Tests only: UPA_TEST_HOST_API, the URL of a fake of the host subsystem's API (the panel's Workers view tests).
const testApi = () => (process.env.UPA_TEST_HOST_API ?? '').replace(/\/$/, '');
export const hostWorkersEnabled = () => isOne() || !!testApi();
export const ALLOW = ['sudo', 'restart-controlpanel', 'delete-outside-folder'] as const;

const ALLOW_TEXT: Record<string, string> = {
  sudo: 'use sudo',
  'restart-controlpanel': "restart the host's service manager",
  'delete-outside-folder': 'delete outside its folder',
};

export interface SpawnHostArgs {
  approval_id?: string;
  name?: string;
  task?: string;
  approach?: string;
  verification?: string;
  folder?: string;
  extra_dirs?: string[];
  model?: string;
  effort?: string;
  allow?: string[];
  target?: string;
  harness?: 'claude' | 'codex' | 'agy' | 'local';
  // EN1: an engine (harness × model endpoint) by its id, instead of harness + model.
  engine?: string;
  // NAT-SHELL1 (0.5.4): "full" | "shell" | custom list of generic tool names; overrides the engine's toolset.
  toolset?: Toolset | string;
  // NAT-SHELL2 (0.5.5): opt-in soft shell-first steering via system instruction (Codex, Antigravity, OpenCode).
  shell_soft?: boolean;
  shellSoft?: boolean;
  kind?: 'claude' | 'task';
  script?: string;
  timeout_s?: number;
  // HS1: folders on the joined machine beyond its guard (one approval).
  machine_folders?: { path: string; access?: 'rw' | 'ro' }[];
  // An older brief's network / docker: accepted, ignored (the network and Docker are open since 9 Dec 2026).
  network?: string;
  docker?: boolean;
}

async function workApi(method: 'GET' | 'POST', p: string, payload?: unknown) {
  if (testApi()) {
    const r = await fetch(`${testApi()}${p}`, { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload), signal: AbortSignal.timeout(30_000) });
    const res = (await r.json().catch(() => ({}))) as Record<string, any>;
    if (!r.ok) throw Object.assign(new HostWorkerError(typeof res.error === 'string' ? res.error : `HTTP ${r.status}`, r.status === 404 ? 404 : r.status >= 500 ? 502 : 400), { upstream: { status: r.status, body: res } });
    return res;
  }
  // Kriya One: the host subsystem's agent API, answered in this process (server/hosts/hostworkers.ts, onehosts.ts).
  if (!isOne()) throw new HostWorkerError('host workers are in Kriya One only (KRIYA_MODE=one)');
  const one = await import('./onehosts.ts');
  try {
    return await one.agentApi(method, p, payload);
  } catch (e) {
    const err = e as { status?: number; message?: string; approvalRequired?: boolean };
    const status = typeof err.status === 'number' ? err.status : 500;
    throw Object.assign(new HostWorkerError(err.message ?? 'failed', status === 404 ? 404 : status >= 500 ? 502 : 400), { upstream: { status, body: { error: err.message, ...(err.approvalRequired ? { approval_required: true } : {}) } } });
  }
}

// HS1: the machine folders a brief asks for, as the approval card says them ("~": the home, minus the key files).
const folderAsks = (s: HostWorkerSpec) =>
  s.machine_folders?.length ? [`ALSO ON THE MACHINE (outside its guard; never the key files): ${s.machine_folders.map((f) => `${f.path === '~' ? '~ (the whole home folder)' : f.path} (${f.access === 'ro' ? 'read-only' : 'read-write'})`).join(', ')}`] : [];
const askArg = (a: SpawnHostArgs) => ({
  ...(a.machine_folders?.length ? { machine_folders: a.machine_folders.map((f) => ({ path: String(f?.path ?? '').trim(), access: f?.access === 'ro' ? ('ro' as const) : ('rw' as const) })) } : {}),
});

const program = (s: HostWorkerSpec) => (s.engine ? `the engine ${s.engine}` : s.harness === 'codex' ? 'Codex' : s.harness === 'agy' ? 'Antigravity' : s.harness === 'local' ? 'Claude Code on the local model' : 'Claude Code');

function approvalText(s: HostWorkerSpec) {
  if (s.kind === 'task') {
    const lines = [
      `Runs a task job directly on ${s.target} (a machine joined with Kriya Host) as its user: the script below, once, in the job folder (PowerShell on Windows, sh elsewhere). No AI session; it can do whatever that user can.`,
      `Machine: ${s.target}`,
      `Folder: ${s.folder} (copied there and back)`,
      `Timeout: ${s.timeout_s ?? 3600} s`,
      ...folderAsks(s),
      '',
      `Task: ${s.task}`,
      '',
      'Script:',
      s.script ?? '',
    ];
    return lines.join('\n');
  }
  const lifted = s.allow.map((k) => ALLOW_TEXT[k] ?? k);
  const kept = ALLOW.filter((k) => !s.allow.includes(k)).map((k) => ALLOW_TEXT[k]);
  const on = s.target && s.target !== 'master' ? s.target : null;
  const lines = [
    on ? `Runs ${program(s)} directly on ${on} (${isOne() ? 'a machine joined to Kriya One with Kriya Host' : 'another machine registered in the launchpad'}) as your user (its GPU, programs and services).` : `Runs ${program(s)} directly on the host as your user (its GPU, programs and services).`,
    `Machine: ${on ?? 'master (this host)'}`,
    `Folder: ${s.folder}${s.extra_dirs.length ? ` (also ${s.extra_dirs.join(', ')})` : ''}${isOne() ? ' (copied there and back)' : ''}`,
    s.engine ? `Engine: ${s.engine} (its harness on its model endpoint)` : `Model: ${s.model || (s.harness === 'local' ? 'the local model' : s.harness === 'agy' ? 'Antigravity default' : 'Codex default')} · effort ${s.harness === 'agy' ? agyRunEffort(s.model, s.effort) : s.effort}`,
    ...(s.toolset && s.toolset !== 'full' ? [`Toolset: ${toolsetText(s.toolset)}`] : []),
  ];
  if (lifted.length) lines.push(`ALSO ALLOWED: ${lifted.join(', ')}`);
  lines.push(...folderAsks(s));
  if (kept.length) lines.push(`Not allowed: ${kept.join(', ')}`);
  lines.push('', `Task: ${s.task}`);
  if (s.approach) lines.push('', `Approach: ${s.approach}`);
  if (s.verification) lines.push('', `Verification: ${s.verification}`);
  return lines.join('\n');
}

/** The launchpad wants an approval for this brief: its setting says so, or (an older launchpad) it always does. */
const wantsApproval = (e: unknown) =>
  e instanceof HostWorkerError && e.upstream?.status === 403 && (e.upstream.body.approval_required === true || /approval_id/.test(String(e.upstream.body.error ?? '')));

function started(r: Record<string, any>, name: string) {
  const where = r.machine && r.machine !== 'master' ? `on ${r.machine}` : 'on the host';
  // 0.4.14: over the user's "Most host workers at once" (or low on memory) it waits in a queue: said, not "Running".
  const queued = r.status === 'queued';
  store.postChat('event', `${queued ? 'Queued' : 'Started'} host worker "${name}" ${where}`, { kind: 'host-worker', hostWorkerId: r.host_worker_id, folder: r.folder, machine: r.machine ?? 'master' });
  // An open Workers view shows it now, not at the next poll.
  if (watchers) void refreshHostPanel();
  const mine = `${queued ? 'Queued' : 'Running'} ${where}. End your turn; its result arrives in your inbox as [host worker …].`;
  return { ...r, note: r.note ? `${r.note} ${mine}` : mine };
}

/** No target named: master under the launchpad; in Kriya One the one joined machine (several: it must be named). */
async function defaultTarget() {
  if (!isOne()) return 'master';
  const ids = await (await import('./onehosts.ts')).joinedIds();
  if (ids.length === 1) return ids[0]!;
  throw new HostWorkerError(ids.length ? `name the machine as target: ${ids.join(', ')} (list_machines)` : 'no machine is joined to Kriya One yet: the user adds one in Kriya One settings → Machines (Kriya Host)');
}

export async function spawnHostWorker(a: SpawnHostArgs) {
  if (a.approval_id) {
    const ap = store.state.approvals.find((x) => x.id === a.approval_id);
    if (!ap) throw new HostWorkerError(`no approval ${a.approval_id}`);
    if (!ap.hostWorker) throw new HostWorkerError(`approval ${ap.id} is not for a host worker; call spawn_host_worker with the brief to ask for one`);
    if (ap.status === 'pending') throw new HostWorkerError(`approval ${ap.id} is still pending; end your turn and wait for the user's decision`);
    if (ap.status !== 'approved') throw new HostWorkerError(`approval ${ap.id} is ${ap.status}${ap.comment ? ` (“${ap.comment}”)` : ''}; change the brief and ask again`);
    return started(await workApi('POST', '/host-workers', { approval_id: ap.id }), ap.hostWorker.name);
  }
  const name = (a.name ?? '').trim();
  if (!/^[a-z0-9][a-z0-9._-]{0,47}$/i.test(name)) throw new HostWorkerError('name is a short slug like "tts-setup"');
  if (a.kind === 'task') return spawnTask(a, name);
  if (!a.task?.trim()) throw new HostWorkerError('task is required');
  // Kriya One: only joined machines, so the folder is one under /shared (default /shared/host-jobs/<name>).
  const folder = path.posix.normalize((a.folder ?? '').trim() || (isOne() ? `/shared/host-jobs/${name}` : ''));
  if (!path.posix.isAbsolute(folder) || folder === '/') throw new HostWorkerError('folder is required: an absolute path on the host, e.g. a project folder under ~/projects');
  const target = (a.target ?? '').trim() || (await defaultTarget());
  let parsedToolset: Toolset | undefined;
  try {
    parsedToolset = parseToolset(a.toolset);
  } catch (e) {
    throw new HostWorkerError((e as ToolsetError).message);
  }
  // NAT-SHELL1: for built-in harnesses (no open-source engine), inherit the engine card's toolset when not set on the brief.
  const effToolset = parsedToolset !== undefined ? (parsedToolset === 'full' ? 'full' : parsedToolset) : !a.engine ? engineDefault(a.harness ?? 'claude')?.toolset : undefined;
  const effSoft = typeof a.shell_soft === 'boolean' ? a.shell_soft : typeof a.shellSoft === 'boolean' ? a.shellSoft : !a.engine ? engineDefault(a.harness ?? 'claude')?.shellSoft : undefined;
  const spec: HostWorkerSpec = {
    name,
    task: a.task.trim(),
    approach: (a.approach ?? '').trim(),
    verification: (a.verification ?? '').trim(),
    folder,
    extra_dirs: (a.extra_dirs ?? []).map((d) => path.posix.normalize(d.trim())),
    // Codex, Antigravity: their own default model unless one is named; local: the llm service's (the launchpad fills it in).
    model: a.engine ? '' : a.model || (a.harness === 'codex' || a.harness === 'agy' || a.harness === 'local' ? '' : config.workerModel),
    effort: a.effort || config.workerEffort,
    allow: [...new Set(a.allow ?? [])],
    ...(target !== 'master' ? { target } : {}),
    ...(a.engine ? { engine: a.engine.trim() } : a.harness === 'codex' || a.harness === 'agy' || a.harness === 'local' ? { harness: a.harness } : {}),
    ...(effToolset ? { toolset: effToolset } : {}),
    ...(typeof effSoft === 'boolean' ? { shellSoft: effSoft } : {}),
    ...askArg(a),
  };
  // Straight to the launchpad: it starts the worker unless the user's settings want an approval for this brief.
  let why = '';
  try {
    return started(await workApi('POST', '/host-workers', spec), name);
  } catch (e) {
    if (!wantsApproval(e)) throw e;
    why = String((e as HostWorkerError).upstream!.body.error ?? '').replace(/: this host worker needs the approval_id.*$/, '');
  }
  if (target !== 'master') {
    // Ask the launchpad before asking the user: only a machine it has registered can be named.
    const known = ((await workApi('GET', '/machines')).machines ?? []) as { id: string }[];
    if (!known.some((m) => m.id === target)) throw new HostWorkerError(`unknown machine "${target}"; ${isOne() ? 'Kriya One has' : 'the launchpad knows'} ${known.map((m) => m.id).join(', ') || (isOne() ? 'none joined' : 'master')}`);
  }
  const r = canvas.requestApproval({ title: `Run host worker "${name}" on ${target === 'master' ? 'this machine' : target}`, details: approvalText(spec), hostWorker: spec });
  return {
    ...r,
    ...(why && !/approval_id/.test(why) ? { why } : {}),
    note: 'This host worker needs the user\'s approval, so it asked. End your turn now. When the approval arrives APPROVED, call spawn_host_worker with only this approval_id (the brief is stored in the approval; to change it, ask again).',
  };
}

/** A task job: a fixed script on a joined machine (target), its folder under /shared; same approvals as a host worker. */
async function spawnTask(a: SpawnHostArgs, name: string) {
  if (!a.script?.trim()) throw new HostWorkerError('a task job needs its script');
  const target = (a.target ?? '').trim() || (isOne() ? await defaultTarget() : '');
  if (!target || target === 'master') throw new HostWorkerError('a task job runs on a machine joined with Kriya Host: name it as target (list_machines)');
  const folder = (a.folder ?? '').trim() ? path.posix.normalize(a.folder!.trim()) : `/shared/host-jobs/${name}`;
  const spec: HostWorkerSpec = {
    name,
    task: (a.task ?? '').trim() || `Run the script of task job ${name}`,
    approach: '',
    verification: (a.verification ?? '').trim(),
    folder,
    extra_dirs: [],
    model: '',
    effort: '',
    allow: [],
    target,
    kind: 'task',
    script: a.script,
    ...(a.timeout_s !== undefined ? { timeout_s: a.timeout_s } : {}),
    ...askArg(a),
  };
  let why = '';
  try {
    return started(await workApi('POST', '/host-workers', spec), name);
  } catch (e) {
    if (!wantsApproval(e)) throw e;
    why = String((e as HostWorkerError).upstream!.body.error ?? '').replace(/: this host worker needs the approval_id.*$/, '');
  }
  const known = ((await workApi('GET', '/machines')).machines ?? []) as { id: string }[];
  if (!known.some((m) => m.id === target)) throw new HostWorkerError(`unknown machine "${target}"; ${isOne() ? 'Kriya One has' : 'the launchpad knows'} ${known.map((m) => m.id).join(', ') || (isOne() ? 'none joined' : 'master')}`);
  const r = canvas.requestApproval({ title: `Run task job "${name}" on ${target}`, details: approvalText(spec), hostWorker: spec });
  return {
    ...r,
    ...(why && !/approval_id/.test(why) ? { why } : {}),
    note: 'This task job needs the user\'s approval, so it asked. End your turn now. When the approval arrives APPROVED, call spawn_host_worker with only this approval_id.',
  };
}

export const listMachines = async () => (await workApi('GET', '/machines')).machines;
export const listHostWorkers = async () => (await workApi('GET', '/host-workers')).host_workers;
export const getHostWorker = (id: string, screen = false) => workApi('GET', `/host-workers/${encodeURIComponent(id)}${screen ? '?screen=1' : ''}`);
export const messageHostWorker = (id: string, text: string, from?: 'user') => workApi('POST', `/host-workers/${encodeURIComponent(id)}/message`, from ? { text, from } : { text });
// 0.4.15: its session's lines, fetched from its machine (or kept here): hostworkertimeline.ts redacts and summarises them.
export const hostWorkerTranscript = (id: string) => workApi('GET', `/host-workers/${encodeURIComponent(id)}/transcript`);
export const stopHostWorker = (id: string) => workApi('POST', `/host-workers/${encodeURIComponent(id)}/stop`, {});

/**
 * `## Host workers` for the master's CLAUDE.md; empty when they are off. Kriya One (N17): a few lines when machines are
 * joined (the how-to is reference/host-workers.md, hostWorkersReference), one line when none is.
 */
export function hostWorkersSection(machines: string[] | null = null): string {
  if (!hostWorkersEnabled()) return '';
  if (isOne()) {
    if (machines && !machines.length)
      return `## Machines

No machine is joined with Kriya Host. For work on another computer (its GPU, a service, files on a PC), tell the
user to add one (Settings → Machines → Add machine: one command there).

`;
    return `## Host workers (machines joined with Kriya Host)

${machines ? `Joined: ${machines.join(', ')}. ` : ''}For work that needs another machine (its GPU, its programs, a service,
files on a PC): \`spawn_host_worker\` with a brief like \`spawn_worker\`'s plus \`target\` (\`list_machines\`: id, online, which
\`harnesses\` are ok) and \`folder\` under /shared (copied there and back); \`kind: "task"\` runs a fixed script once, no AI.
When it returns an \`approval_id\` instead of a worker, tell the user what you asked for and end your turn; on APPROVED
call it again with only that \`approval_id\`. Its news arrives like a worker's (\`[host worker "…" (hw…) finished|asks|
stalled|stopped · …]\`); \`message_host_worker\`, \`get_host_worker\`, \`list_host_workers\`, \`stop_host_worker\`. **Read
reference/host-workers.md before your first host worker in a session** (allow flags, harnesses, task jobs, ports).

`;
  }
  return MULTI_SECTION;
}

/** The whole how-to (reference/host-workers.md). */
export function hostWorkersReference(): string {
  if (!hostWorkersEnabled()) return '';
  return isOne() ? ONE_SECTION : MULTI_SECTION;
}

const MULTI_SECTION = `## Host workers

Some work can't be done where you run: it needs the GPU, the host's programs, or a new service on this machine,
e.g. "set up the new TTS model as a service". For that, ask the launchpad for a **host worker**: a
worker that runs directly on this machine (the host) as the user, with full host access.

1. \`spawn_host_worker\` with the brief, like \`spawn_worker\`: \`name\`, \`task\`, \`approach\`, \`verification\`,
   \`folder\` (an absolute path **on the host**, e.g. a project under ~/projects; a path under one of your
   mounted folders works, \`${paths.home}/…\` does not), \`model\`, \`effort\`, \`extra_dirs\`. It is not allowed to use
   sudo, restart the host's service manager or delete outside its folder unless you add \`allow\` (\`sudo\`,
   \`restart-controlpanel\`, \`delete-outside-folder\`); add it only when the task needs it. \`target\` runs it on
   another machine instead of this host (one of the machines registered in the
   launchpad; default \`master\`, this host); the folder is then the same path on that machine (shared, or copied
   there and back by the launchpad). \`harness\`: \`claude\` (default), \`codex\` or \`agy\` (Antigravity) run on this host
   (its sign-in) or on a machine joined with Kriya Host where that engine is installed and signed in (not Windows
   yet); a message to a working Codex or Antigravity worker waits for its next turn.
2. It **starts immediately** and returns the running worker (\`host_worker_id\`, \`machine\`, \`status\`, \`attach\`),
   unless the brief has \`allow\` or the user turned on "Ask me before each host worker" in the launchpad. Then it
   asks the user (an approval card naming the machine) and returns an \`approval_id\`: tell the user what you asked
   for and **end your turn**. When \`[approval · …] … APPROVED\` arrives, call \`spawn_host_worker\` with only that
   \`approval_id\`. If the user requested changes, change the brief and ask again.
3. A **task job** (\`kind: "task"\`) runs a fixed \`script\` once on a machine joined with Kriya Host (\`target\`; also
   Windows: PowerShell there, sh elsewhere) in its job folder under /shared (copied there and back), with
   \`timeout_s\` (default 3600): no AI session, no messages; it finishes with its exit code and the end of its output.
   Same approvals as a host worker (the user sees the script). For mechanical jobs, e.g. dropping generated import
   files into a folder on a Windows PC.

Its news arrives in your inbox like a worker's: \`[host worker "tts" (hwab12cd) finished: done · …]\`,
\`[host worker … asks · …]\` (answer with \`message_host_worker\`; a message to one that is working reaches it at once), \`[host worker … stalled · …]\` and
\`[host worker … stopped · …]\` (the user stopped it in the launchpad). \`get_host_worker\` (with \`screen: true\` for
its terminal), \`list_host_workers\` (each with its \`machine\`), \`stop_host_worker\`. It can't read your files: put what it needs in the brief
or in a host folder. A service it starts on a new port is reachable from you only after the user adds
that port to your host ports (launchpad → your settings → Network) and restarts you; ask for that in your reply.

`;

const ONE_SECTION = `## Host workers (machines joined with Kriya Host)

For work that needs another machine (its GPU, its programs, a service, files on a PC), the user
joins that machine to you with **Kriya Host** (Kriya One settings → Machines → Add machine: one command on the
machine). \`list_machines\` shows them: \`id\`, \`online\`, \`os\`, \`jobs\` (claude, codex, agy, opencode, task), \`notReady\`
(why one can't take a job now, e.g. Claude Code not signed in there), \`harnesses\` (claude / codex / agy / opencode:
ok, or why not), \`engines\` and \`harnessInventory\` (claude / codex / opencode installed there, version, by kriya or
the user). No machine joined yet: tell the user how to add one. An engine (harness × model endpoint) runs there too:
\`engine\` (e.g. \`opencode:<llm service>\`) instead of \`harness\`+\`model\`; a harness missing there is installed by the
user (Settings → Devices → Machines → Install), not by you.

1. \`spawn_host_worker\` with the brief, like \`spawn_worker\`: \`name\`, \`task\`, \`approach\`, \`verification\`, \`model\`,
   \`effort\`, \`target\` (the machine id; may be left out when only one is joined) and \`folder\`: a folder under
   /shared (default \`/shared/host-jobs/<name>\`), copied to the machine before the start and back at the finish. Put
   what it needs in the brief or in that folder. It is not allowed to use sudo, restart the machine's service manager
   or delete outside its folder unless you add \`allow\` (\`sudo\`, \`restart-controlpanel\`, \`delete-outside-folder\`);
   add it only when the task needs it. \`harness\`: \`claude\` (Claude Code, default), \`codex\` (Codex CLI) or \`agy\`
   (Antigravity CLI): the machine's own engine, signed in there (not on Windows machines yet). Pick a machine whose
   \`harnesses\` says ok for it; otherwise it is refused with a plain reason (not installed, not signed in): tell the
   user that in one line. Codex keeps its sandbox (its folder writable); on a machine where that sandbox can't start
   (\`harnesses\` codex has a \`note\`) it runs without it by itself, and its progress and report say "running without
   Codex's sandbox (it can't start on this machine)": pass that on to the user in one line. A message to a working
   Codex or Antigravity worker waits for its next turn.
2. It **starts immediately** and returns the running worker (\`host_worker_id\`, \`machine\`, \`status\`), unless the
   brief has \`allow\` or the user turned on "Ask me before each host worker" (Kriya One settings → Machines). Then it
   asks the user (an approval card) and returns an \`approval_id\`: tell the user what you asked for and **end your
   turn**. When \`[approval · …] … APPROVED\` arrives, call \`spawn_host_worker\` with only that \`approval_id\`.
3. A **task job** (\`kind: "task"\`) runs a fixed \`script\` once on a joined machine (PowerShell on Windows, sh
   elsewhere) in its job folder, with \`timeout_s\` (default 3600): no AI session, no messages; it finishes with its
   exit code and the end of its output. Same approvals (the user sees the script).
4. **The machine's guard** (\`list_machines\`: \`guard\`) limits files only: any command, the full network and Docker ${''/* native-copy: allow (a joined machine) */}
   are the worker's, with no approval (\`network\` / \`docker\` in a brief are ignored). ${''/* native-copy: allow */} It sees its job folder, the
   folders the machine's owner allowed and the read-only system paths. A folder it needs beyond those:
   \`machine_folders\` [{path, access}] (\`"~"\` is the whole home, e.g. to install an app and set up PATH); the user
   approves it with the brief, once. The key files (SSH and GPG keys, Claude Code's sign-in, git's sign-ins, Kriya's
   own keys and tokens, browser profiles, cloud credentials, password stores) stay hidden even inside a folder given.
   With Docker, workers can reach everything on this machine, including the hidden key files: say so if the user asks. ${''/* native-copy: allow (Docker on a joined machine) */}

Its news arrives in your inbox: \`[host worker "tts" (hwab12cd) finished: done · …]\`, \`[host worker … asks · …]\`
(answer with \`message_host_worker\`), \`[host worker … stalled · …]\`, \`[host worker … stopped · …]\`.
\`get_host_worker\` (with \`screen: true\` for its terminal), \`list_host_workers\`, \`stop_host_worker\`. A service it
starts on a machine may not be reachable from you: it says on which port it listens.

`;

// ---- the panel's Workers view ----
// The panel lists this agent's host workers next to its own workers. While a panel is connected (an /api/events
// stream), the list is polled from the launchpad every 5 s and sent as a 'host-workers' event when it changes, together
// with the host-worker approvals still waiting for the user. The launchpad's agent API shows an agent only its own.

export interface HostPanel {
  // A quiet one-line note instead of errors: host workers off for this agent, or the launchpad not reachable.
  note: string | null;
  workers: Record<string, unknown>[];
  approvals: { id: string; title: string; details: string; createdAt: string; hostWorker: HostWorkerSpec }[];
}

const POLL_MS = 5_000;
let listed: { note: string | null; workers: Record<string, unknown>[] } = { note: null, workers: [] };
let lastSent = '';
let refreshing: Promise<void> | null = null;
let watchers = 0;
let pollTimer: NodeJS.Timeout | null = null;

export function hostPanelView(): HostPanel {
  const approvals = store.state.approvals
    .filter((a) => a.status === 'pending' && a.hostWorker)
    .map((a) => ({ id: a.id, title: a.title, details: a.details, createdAt: a.createdAt, hostWorker: a.hostWorker! }));
  const redact = panelRedactor();
  return { ...listed, workers: listed.workers.map((w) => withResultRedacted(w, redact)), approvals };
}

// The Result section's summary and verification redacted, as the timeline's end card is (container workers: workerView):
// the user's secret values, the session tokens and key shapes (workertranscript.ts).
const panelRedactor = () => redactor([...Object.values(readSecrets()), ...Object.values(store.state.sessions).map((r) => r.token)]);
function withResultRedacted<W>(w: W, redact = panelRedactor()): W {
  const r = (w as { result?: unknown } | null)?.result;
  return r && typeof r === 'object' ? { ...w, result: redactResult(r as { summary?: unknown }, redact) } : w;
}

/** A host worker's full view for the panel (GET /api/host-workers/<id>): its result redacted as in the list. */
export const hostWorkerForPanel = async (id: string, screen = false) => withResultRedacted(await getHostWorker(id, screen));

function offNote() {
  return null;
}

/** Lists the host workers again and sends a 'host-workers' event when the view changed. */
export function refreshHostPanel(): Promise<void> {
  refreshing ??= (async () => {
    if (!hostWorkersEnabled()) listed = { note: offNote(), workers: [] };
    else {
      try {
        listed = { note: null, workers: (await listHostWorkers()) ?? [] };
      } catch (e) {
        // Keep showing the last list; the note says it may be stale.
        const unreachable = e instanceof HostWorkerError && e.status === 502;
        listed = { note: unreachable ? 'The host machines aren’t reachable right now; host workers may be out of date.' : `Host workers: ${(e as Error).message}`, workers: listed.workers };
      }
    }
    publishHostPanel();
  })().finally(() => (refreshing = null));
  return refreshing;
}

function publishHostPanel() {
  const v = hostPanelView();
  const json = JSON.stringify(v);
  if (json === lastSent) return;
  lastSent = json;
  bus.publish({ type: 'host-workers', ...v });
}

// An approval asked for or decided: the waiting cards change.
bus.on('event', (e: { type: string }) => e.type === 'approval' && publishHostPanel());

/** http.ts, for each open event stream: polls the launchpad while at least one panel is connected. Returns the release. */
export function watchHostPanel() {
  if (watchers++ === 0) {
    void refreshHostPanel();
    pollTimer = setInterval(() => void refreshHostPanel(), POLL_MS);
    pollTimer.unref();
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--watchers === 0 && pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };
}

/** The panel's Stop: the master is told, as when the user stops one in the launchpad. */
export async function stopHostWorkerFromPanel(id: string) {
  const w = await getHostWorker(id);
  const r = await stopHostWorker(id);
  if (w.status !== 'stopped') {
    const from = `host worker "${w.name}" (${w.id}) stopped`;
    store.postChat('event', `Host worker "${w.name}" (${w.id}) stopped from the panel`, { kind: 'host-worker', hostWorkerId: w.id, status: 'stopped' });
    enqueue(from, 'The user stopped this host worker from the panel.');
  }
  void refreshHostPanel();
  return r;
}

// ---- inbound from the launchpad ----

const Relay = z.object({
  id: z.string().regex(/^[\w-]{1,64}$/),
  worker_id: z.string().max(64),
  status: z.string().max(32),
  from: z.string().min(1).max(300),
  text: z.string().max(60_000),
  ts: z.string().optional(),
});

const seenFile = () => path.join(paths.state, 'host-workers-in.json');
let seen: { id: string; inbox_id: string }[] | null = null;
function seenList() {
  if (seen) return seen;
  try {
    const l = JSON.parse(fs.readFileSync(seenFile(), 'utf8'));
    seen = Array.isArray(l) ? l : [];
  } catch {
    seen = [];
  }
  return seen;
}

/** One status change of a host worker into the inbox, e.g. [host worker "tts" (hwab12cd) finished: done · 14:02]. */
export function receiveRelay(raw: unknown) {
  const parsed = Relay.safeParse(raw);
  if (!parsed.success) throw new HostWorkerError(parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; '));
  const r = parsed.data;
  if (!r.from.startsWith('host worker ')) throw new HostWorkerError('from must start with "host worker"');
  const list = seenList();
  const dup = list.find((s) => s.id === r.id);
  if (dup) return { ok: true, inbox_id: dup.inbox_id, duplicate: true };
  if (!['asks'].includes(r.status)) store.postChat('event', r.from.replace(/^host worker/, 'Host worker'), { kind: 'host-worker', hostWorkerId: r.worker_id, status: r.status });
  // NOTIF1: on disk before it is noted as seen (and the sender forgets it). A crash between the two: found in the inbox.
  const item = store.state.inbox.find((i) => i.from === r.from && i.text === r.text) ?? enqueue(r.from, r.text);
  store.flush();
  list.push({ id: r.id, inbox_id: item.id });
  if (list.length > 500) list.splice(0, list.length - 500);
  atomicWrite(seenFile(), JSON.stringify(list));
  return { ok: true, inbox_id: item.id };
}

/** An approval as the launchpad reads it back (over HTTP, or in process in Kriya One), or null. */
export function approvalView(id: string) {
  const a = store.state.approvals.find((x) => x.id === id);
  return a ? { id: a.id, status: a.status, title: a.title, comment: a.comment, decidedAt: a.decidedAt, hostWorker: a.hostWorker ?? null } : null;
}

