import fs from 'node:fs';
import path from 'node:path';
import { HOME, paths } from './config.ts';

// The agent record the host subsystem reads for "this agent" (<root>/<id>/agent.json): its name, owner and
// host-worker settings. Kriya One writes it (server/onehosts.ts writeAgent); there is one agent.

export class HostError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}


export type Mount = { host: string; container: string; mode: 'ro' | 'rw' };
export type Harness = { name: 'claude' | 'codex' | 'agy' | 'local'; model?: string; service?: string };

export type Agent = {
  id: string;
  name: string;
  port: number;
  harness?: Harness;
  mounts: Mount[];
  timezone: string;
  owner?: string;
  // May ask for host workers; ask before each; lift guard rails without asking (onehosts.ts settings).
  hostWorkers?: boolean;
  hostWorkersAsk?: boolean;
  hostWorkersAutoAllow?: boolean;
  // 0.4.14: the most host workers at once (0 or absent: no limit; task jobs never count), and whether a new one waits
  // while its machine is low on free memory (absent: no).
  hostWorkersMax?: number;
  hostWorkersLowMemory?: boolean;
  [k: string]: unknown;
};

export const ID_RE = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;

export function writeJson(file: string, data: unknown, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode });
  fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, file);
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

export const agentDir = (id: string) => paths.agent(id);

export function load(id: string): Agent | null {
  if (!ID_RE.test(id)) return null;
  return readJson<Agent>(path.join(agentDir(id), 'agent.json'));
}

export function all(): Agent[] {
  if (!fs.existsSync(paths.root)) return [];
  const out: Agent[] = [];
  for (const d of fs.readdirSync(paths.root).sort()) {
    const a = load(d);
    if (a) out.push(a);
  }
  return out;
}

/** The agent's platform secrets (none in Kriya One: the agent is in process). */
export function readSecrets(id: string): Record<string, string> {
  return readJson<Record<string, string>>(path.join(agentDir(id), 'run', 'secrets.json')) ?? {};
}

/** A path for messages, with the home folder as ~. */
export const display = (p: string) => (p === HOME || p.startsWith(HOME + '/') ? '~' + p.slice(HOME.length) : p);
