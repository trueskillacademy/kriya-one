import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Settings of the Kriya Host subsystem (server/hosts/): machines joined with Kriya Host, and the host workers and task
// jobs Kriya One runs on them. server/onehosts.ts sets the HOSTS_* env below before this module loads, with the state
// in $UPA_HOME/.one/hosts.

const env = (name: string) => process.env[`HOSTS_${name}`];

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const HOME = os.homedir();

/** The subsystem's state root: <root>/<agent>/agent.json (the agent record) and <root>/_launchpad/ (its own state; the
 * folder name is kept so the state of earlier versions still loads). */
const root = path.resolve(env('ROOT') ?? path.join(HOME, '.kriya-hosts', 'agents'));

export const config = {
  port: Number(env('PORT') ?? 7800),
  // Host workers: "working" on a screen unchanged this long after the Stop hook is idle (screen.ts unstick).
  staleBusyMs: Math.max(1000, Number(env('STALE_BUSY_MS')) || 120_000),
  timezone: process.env.TZ || localTimezone(),
  // Host workers on this machine itself (off in Kriya One: it is a container; a Kriya Host on the same machine is how
  // to work on the host).
  hostWorkers: env('HOST_WORKERS') !== '0',
  hostClaudeBin: env('HOST_CLAUDE_BIN') || hostClaude(),
  hostTmuxSocket: env('HOST_TMUX_SOCKET') || 'kriya-host',
  hostCodexBin: env('HOST_CODEX_BIN') || 'codex',
  hostCodexAuthDir: env('HOST_CODEX_AUTH_DIR') || path.join(HOME, '.codex'),
  hostAgyBin: env('HOST_AGY_BIN') || (fs.existsSync(path.join(HOME, '.local', 'bin', 'agy')) ? path.join(HOME, '.local', 'bin', 'agy') : 'agy'),
  hostAgyHome: env('HOST_AGY_HOME') || HOME,
  // Names of env vars a host worker also gets (default none). Nothing else from the server's environment reaches it.
  hostWorkerEnv: (env('HOST_WORKER_ENV') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  // Machines reached over ssh (machines.ts): off unless CLUSTER_JSON names a cluster file. Kriya One leaves this off
  // and uses machines joined with Kriya Host.
  sshBin: env('SSH_BIN') || 'ssh',
  sshConfig: env('SSH_CONFIG') || '',
  sshMux: env('SSH_MUX') !== '0',
  clusterJson: env('CLUSTER_JSON') || '',
  clusterBind: env('CLUSTER_BIND') ?? (env('CLUSTER_JSON') ? '' : 'off'),
  clusterPort: Number(env('CLUSTER_PORT') || 8809),
  machinesPollMs: Number(env('MACHINES_POLL_S') ?? 15) * 1000,
  // The shared folder (/shared in the container, or KRIYA_SHARED_ROOT / UPA_SHARED_DIR natively).
  sharedDir: path.resolve(env('SHARED_DIR') || process.env.UPA_SHARED_DIR || process.env.KRIYA_SHARED_ROOT || '/shared'),
  // Kriya Host: the most a job folder may hold when it is copied to a joined machine or back.
  hostSyncMaxBytes: Number(env('HOST_SYNC_MAX_MB') ?? 2048) * 2 ** 20,
};

const state = path.join(root, '_launchpad');
export const paths = {
  root,
  state,
  hostWorkers: path.join(state, 'host-workers.json'),
  // One JSON line per host worker started: who, when, where, how (approved or not) and the brief's summary.
  hostWorkersAudit: path.join(state, 'host-workers-audit.jsonl'),
  hostWorkerDir: (id: string) => path.join(state, 'host-workers', id),
  hostWorkerHook: path.join(REPO, 'bin', 'host-worker-hook'),
  machines: path.join(state, 'machines.json'),
  // Kriya Host: joined machines (key hashes) and join codes; the kriya-host binaries (host/build.sh) and install scripts.
  hostMachines: path.join(state, 'host-machines.json'),
  hostDist: path.resolve(env('HOST_DIST') || path.join(REPO, 'host-dist')),
  hostScripts: path.join(REPO, 'host', 'install'),
  users: path.join(state, 'users.json'),
  audit: path.join(state, 'audit.jsonl'),
  agent: (id: string) => path.join(root, id),
};

function hostClaude() {
  const local = path.join(HOME, '.local', 'bin', 'claude');
  return fs.existsSync(local) ? local : 'claude';
}

function localTimezone() {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  return tz === 'Asia/Calcutta' ? 'Asia/Kolkata' : tz; // the ICU alias, spelled the canonical way
}
