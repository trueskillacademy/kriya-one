import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { emit } from './bus.ts';
import { config, HOME, paths } from './config.ts';
import * as registry from './registry.ts';
import { HostError } from './registry.ts';

// The machines host workers can run on: this host ("master", local) and other machines of a cluster, reached
// over ConnectX with `ssh -F <cluster config> <alias>` (BatchMode, the launchpad's key). The registry lives in
// _launchpad/machines.json, seeded once from cluster-jobs/cluster.json. Health (GPU, RAM, disk, load, host workers)
// is polled every ~15 s with one cheap command per machine. Every command goes through an injectable runner, so
// tests can fake ssh; secrets only ever travel on stdin, never in argv.

// joined: a Kriya Host machine (hostlink.ts), reached over its own outward connection; folders are copied there and back.
export type Share = 'local' | 'nfs' | 'rsync' | 'joined';
export type ReportMode = 'auto' | 'direct' | 'tunnel';

export type Machine = {
  id: string;
  label: string;
  // The alias in the cluster ssh config; null for this host.
  ssh: string | null;
  cxIp: string | null;
  // The launchpad's address as the node sees it (its end of the ConnectX link): where remote workers report.
  launchpadIp: string | null;
  claude: string;
  // How folders reach the node: the same path over NFS, or rsync to the node at the start and back at the finish.
  share: Share;
  home: string;
  // direct: the node reports to launchpadIp:clusterPort; tunnel: through ssh -R on 127.0.0.1:tunnelPort; auto: direct
  // when the launchpad could bind launchpadIp, else the tunnel.
  report: ReportMode;
  tunnelPort: number;
  enabled: boolean;
};

export const MASTER = 'master';
const ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

// ---------------------------------------------------------------- the runner (injectable)

export type RunResult = { code: number; stdout: string; stderr: string };
export type RunOpts = { input?: string; timeoutMs?: number; env?: Record<string, string> };
export type Runner = (cmd: string, args: string[], opts?: RunOpts) => Promise<RunResult>;

export const defaultRunner: Runner = (cmd, args, o = {}) =>
  new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (r: RunResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    const p = spawn(cmd, args, { env: o.env ?? sshEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      p.kill('SIGKILL');
      finish({ code: 124, stdout, stderr: `${stderr}timed out after ${o.timeoutMs ?? 15_000} ms` });
    }, o.timeoutMs ?? 15_000);
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('error', (e) => finish({ code: 127, stdout, stderr: e.message }));
    p.on('close', (code) => finish({ code: code ?? 1, stdout, stderr }));
    p.stdin.on('error', () => {});
    p.stdin.end(o.input ?? '');
  });

let runner: Runner = defaultRunner;
/** Tests: replace how commands run (returns the previous runner). */
export function setRunner(r: Runner) {
  const prev = runner;
  runner = r;
  return prev;
}
export const run: Runner = (cmd, args, opts) => runner(cmd, args, opts);

/** ssh and rsync get the basics of a login only: no launchpad secret can be forwarded (SendEnv) by accident. */
export function sshEnv(): Record<string, string> {
  const env: Record<string, string> = { HOME, PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin', LANG: process.env.LANG || 'C.UTF-8', USER: process.env.USER || os.userInfo().username };
  if (process.env.SSH_AUTH_SOCK) env.SSH_AUTH_SOCK = process.env.SSH_AUTH_SOCK;
  return env;
}

export const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

// ---------------------------------------------------------------- the registry

type ClusterJson = { master?: string; ssh_config?: string; nodes?: Record<string, any> };

function readCluster(): ClusterJson | null {
  try {
    return JSON.parse(fs.readFileSync(config.clusterJson, 'utf8'));
  } catch {
    return null;
  }
}

export const sshConfig = () => config.sshConfig || readCluster()?.ssh_config || path.join(HOME, '.ssh', 'upa_cluster_config');

const masterMachine = (): Machine => ({ id: MASTER, label: 'master', ssh: null, cxIp: null, launchpadIp: null, claude: config.hostClaudeBin, share: 'local', home: HOME, report: 'direct', tunnelPort: 0, enabled: true });

/** The registry seeded from cluster.json: its master node is "master", the others keep their names. */
export function seedFromCluster(c: ClusterJson | null): Machine[] {
  const out = [masterMachine()];
  if (!c?.nodes) return out;
  const masterName = c.master ?? os.hostname();
  let i = 0;
  for (const [name, n] of Object.entries(c.nodes)) {
    if (name === masterName || !n?.ssh_alias) continue;
    const id = name.toLowerCase();
    if (!ID.test(id)) continue;
    const sameRoot = !!n.job_root_as_seen && n.job_root_as_seen === (c as any).job_root;
    out.push({
      id,
      label: id,
      ssh: String(n.ssh_alias),
      cxIp: typeof n.cx_ip === 'string' ? n.cx_ip : null,
      launchpadIp: typeof n.master_cx_ip === 'string' ? n.master_cx_ip : null,
      claude: path.join(HOME, '.local', 'bin', 'claude'),
      share: n.share === 'nfs' || sameRoot ? 'nfs' : 'rsync',
      home: HOME,
      report: 'auto',
      tunnelPort: 17909 + ++i,
      enabled: true,
    });
  }
  return out;
}

function clean(raw: any): Machine | null {
  const id = String(raw?.id ?? '').trim();
  if (!ID.test(id)) return null;
  if (id === MASTER) return { ...masterMachine(), label: String(raw.label || MASTER) };
  const ssh = String(raw.ssh ?? '').trim();
  if (!/^[\w.@-]{1,64}$/.test(ssh)) return null;
  const ip = (v: unknown) => (typeof v === 'string' && /^[\d.]{7,15}$|^[0-9a-f:]{2,39}$/i.test(v) ? v : null);
  return {
    id,
    label: String(raw.label || id).slice(0, 40),
    ssh,
    cxIp: ip(raw.cxIp),
    launchpadIp: ip(raw.launchpadIp),
    claude: path.posix.isAbsolute(String(raw.claude ?? '')) ? String(raw.claude) : path.join(HOME, '.local', 'bin', 'claude'),
    share: (['nfs', 'rsync'] as const).includes(raw.share) ? raw.share : 'rsync',
    home: path.posix.isAbsolute(String(raw.home ?? '')) ? path.posix.normalize(String(raw.home)) : HOME,
    report: (['auto', 'direct', 'tunnel'] as const).includes(raw.report) ? raw.report : 'auto',
    tunnelPort: Number.isInteger(raw.tunnelPort) && raw.tunnelPort > 1024 && raw.tunnelPort < 65536 ? raw.tunnelPort : 17910,
    enabled: raw.enabled !== false,
  };
}

let cache: { mtimeMs: number; list: Machine[] } | null = null;

/** All machines, master first. Missing file: seeded from cluster.json (and written, so it can be edited). */
export function all(): Machine[] {
  let st: fs.Stats | null = null;
  try {
    st = fs.statSync(paths.machines);
  } catch {}
  if (!st) {
    if (cache?.mtimeMs === -1) return cache.list;
    const seeded = seedFromCluster(readCluster());
    if (seeded.length > 1) registry.writeJson(paths.machines, { machines: seeded });
    // Nothing to write (no cluster.json): remembered until the file appears.
    cache = { mtimeMs: seeded.length > 1 ? 0 : -1, list: seeded };
    return seeded;
  }
  if (cache && cache.mtimeMs === st.mtimeMs) return cache.list;
  let list: Machine[] = [];
  try {
    const j = JSON.parse(fs.readFileSync(paths.machines, 'utf8'));
    list = (Array.isArray(j.machines) ? j.machines : []).map(clean).filter((m: Machine | null): m is Machine => !!m);
  } catch (e) {
    console.error(`launchpad: ${paths.machines}: ${(e as Error).message}`);
  }
  const seen = new Set<string>();
  list = list.filter((m) => !seen.has(m.id) && seen.add(m.id));
  if (!list.some((m) => m.id === MASTER)) list.unshift(masterMachine());
  list.sort((a, b) => Number(b.id === MASTER) - Number(a.id === MASTER));
  cache = { mtimeMs: st.mtimeMs, list };
  return list;
}

// Kriya Host machines (hostlink.ts, supplied by hostworkers.ts to avoid a cycle), after the ssh ones.
let joinedMachines: () => Machine[] = () => [];
export function setJoined(fn: typeof joinedMachines) {
  joinedMachines = fn;
}
export const find = (id: string) => all().find((m) => m.id === id) ?? joinedMachines().find((m) => m.id === id) ?? null;
export const isRemote = (m: Machine) => m.id !== MASTER && !!m.ssh;

/** The machine a host worker may run on: registered and enabled, else refused. */
export function need(id: unknown): Machine {
  const t = String(id ?? MASTER).trim() || MASTER;
  const m = find(t);
  if (!m) throw new HostError(`unknown machine "${t}"; the launchpad knows ${[...all(), ...joinedMachines()].map((x) => x.id).join(', ')}`);
  if (!m.enabled) throw new HostError(`machine "${t}" is disabled in the launchpad`, 403);
  return m;
}

// ---------------------------------------------------------------- ssh

const controlPath = (m: Machine) => path.join(paths.state, `ssh-${m.id}.sock`);

/** ssh options (without the alias). `master`: the one connection that others share (ControlMaster=yes). */
export function sshOpts(m: Machine, role: 'client' | 'master' = 'client') {
  if (!m.ssh) throw new Error(`${m.id} is not reached over ssh`);
  const mux = !config.sshMux ? [] : role === 'master' ? ['-o', `ControlPath=${controlPath(m)}`, '-o', 'ControlMaster=yes', '-o', 'ControlPersist=no'] : ['-o', `ControlPath=${controlPath(m)}`, '-o', 'ControlMaster=no'];
  return ['-F', sshConfig(), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'ServerAliveInterval=15', ...mux];
}

export const sshArgs = (m: Machine) => [...sshOpts(m), m.ssh!];

/** Run a shell script on the machine (bash -c on the node; on master locally). Secrets go in `input`, never in the script. */
export function sh(m: Machine, script: string, opts: RunOpts = {}) {
  if (!isRemote(m)) return run('bash', ['-c', script], { timeoutMs: 15_000, ...opts });
  return run(config.sshBin, [...sshArgs(m), `bash -c ${shQuote(script)}`], { timeoutMs: 20_000, ...opts });
}

/** `rsync -a` between a local folder and the same path on the node (no --delete). */
export function rsync(m: Machine, dir: string, direction: 'push' | 'pull') {
  // -s: the remote path is not parsed by a shell on the node (old and new rsync alike).
  const remote = `${m.ssh}:${dir.replace(/\/?$/, '/')}`;
  const local = dir.replace(/\/?$/, '/');
  const e = [config.sshBin, ...sshOpts(m)].map(shQuote).join(' ');
  const args = ['-a', '-s', '-e', e, ...(direction === 'push' ? [local, remote] : ['--update', remote, local])];
  return run('rsync', args, { timeoutMs: 30 * 60_000 });
}

// ---------------------------------------------------------------- the link: one ssh -M per machine, + ssh -R

type Link = { proc: ChildProcess; tunnel: boolean; startedAt: number; error?: string };
const links = new Map<string, Link>();
const linkErrors = new Map<string, string>();
// Where remote workers report: CX addresses the launchpad could bind, and the loopback port the tunnels forward to.
const bound = new Map<string, boolean>();
let loopbackPort = 0;

export function setReportListener(ip: string, ok: boolean) {
  bound.set(ip, ok);
}
export function setLoopbackPort(p: number) {
  loopbackPort = p;
}

/** The addresses the report listener should bind (LP_CLUSTER_BIND, or the machines' launchpadIp). */
export function reportAddresses(): string[] {
  if (config.clusterBind === 'off') return [];
  if (config.clusterBind) return config.clusterBind.split(',').map((s) => s.trim()).filter(Boolean);
  return [...new Set(all().filter((m) => isRemote(m) && m.enabled && m.report !== 'tunnel' && m.launchpadIp).map((m) => m.launchpadIp!))];
}

export type ReportRoute = { mode: 'direct' | 'tunnel'; url: string };

/** How a worker on this machine reaches /hw/mcp. */
export function reportRoute(m: Machine): ReportRoute {
  if (!isRemote(m)) return { mode: 'direct', url: `http://127.0.0.1:${config.port}/hw/mcp` };
  const direct = m.launchpadIp && bound.get(m.launchpadIp) === true;
  if (m.report !== 'tunnel' && direct) return { mode: 'direct', url: `http://${m.launchpadIp}:${config.clusterPort}/hw/mcp` };
  if (m.report === 'direct') throw new HostError(`the launchpad can't listen on ${m.launchpadIp ?? '(no launchpadIp)'}:${config.clusterPort}, so a worker on ${m.id} couldn't report (set report to "auto" or "tunnel" in machines.json)`, 503);
  if (!loopbackPort) throw new HostError('the report listener for tunnels is not up', 503);
  return { mode: 'tunnel', url: `http://127.0.0.1:${m.tunnelPort}/hw/mcp` };
}

export function linkArgs(m: Machine, tunnel: boolean) {
  return [
    ...sshOpts(m, 'master'),
    '-o', 'ExitOnForwardFailure=yes',
    '-N',
    ...(tunnel ? ['-R', `127.0.0.1:${m.tunnelPort}:127.0.0.1:${loopbackPort}`] : []),
    m.ssh!,
  ];
}

/** Keep the machine's link up (when muxing, or when a tunnel is needed). Spawned directly: it is a long-lived child. */
export function ensureLink(m: Machine, tunnel: boolean) {
  if (!isRemote(m) || (!config.sshMux && !tunnel)) return;
  const cur = links.get(m.id);
  if (cur && cur.proc.exitCode === null && (cur.tunnel || !tunnel)) return;
  if (cur && cur.proc.exitCode === null) cur.proc.kill();
  try {
    fs.rmSync(controlPath(m), { force: true });
  } catch {}
  const proc = spawn(config.sshBin, linkArgs(m, tunnel), { env: sshEnv(), stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  proc.stderr!.on('data', (d) => (err = (err + d).slice(-500)));
  proc.on('error', (e) => linkErrors.set(m.id, e.message));
  proc.on('exit', (code) => {
    if (links.get(m.id)?.proc === proc) links.delete(m.id);
    if (code) linkErrors.set(m.id, err.trim() || `ssh exited ${code}`);
  });
  links.set(m.id, { proc, tunnel, startedAt: Date.now() });
  linkErrors.delete(m.id);
}

export function closeLinks() {
  for (const l of links.values()) l.proc.kill();
  links.clear();
}

// ---------------------------------------------------------------- health

export type Health = {
  online: boolean;
  checkedAt: string;
  error: string | null;
  hostname: string | null;
  gpu: { name: string; util: number | null; temp: number | null; memUsedMiB: number | null; memTotalMiB: number | null }[];
  mem: { total: number; used: number; available: number } | null;
  disk: { total: number; used: number; avail: number } | null;
  load: [number, number, number] | null;
  cpus: number | null;
  uptimeS: number | null;
  claude: boolean;
  sessions: string[];
};

/** One cheap command: nvidia-smi (GB10 reports memory as [N/A], so RAM comes from free), df, loadavg, tmux. */
export function healthScript(m: Machine) {
  return [
    'echo @host; hostname',
    'echo @gpu; nvidia-smi --query-gpu=name,utilization.gpu,temperature.gpu,memory.used,memory.total --format=csv,noheader,nounits 2>/dev/null',
    'echo @mem; free -b',
    `echo @disk; df -P -B1 ${shQuote(m.home)} | tail -n 1`,
    'echo @load; cat /proc/loadavg; nproc',
    'echo @uptime; cut -d" " -f1 /proc/uptime',
    `echo @claude; command -v ${shQuote(m.claude)} >/dev/null && echo yes`,
    `echo @tmux; tmux -L ${shQuote(config.hostTmuxSocket)} list-sessions -F '#{session_name}' 2>/dev/null`,
    'echo @end',
  ].join('\n');
}

const num = (s: string | undefined) => {
  const n = Number(String(s ?? '').trim());
  return s === undefined || String(s).trim() === '' || !Number.isFinite(n) ? null : n;
};

export function parseHealth(out: string): Omit<Health, 'online' | 'checkedAt' | 'error'> {
  const sec: Record<string, string[]> = {};
  let cur = '';
  for (const line of out.split('\n')) {
    const m = line.match(/^@(\w+)$/);
    if (m) cur = m[1];
    else if (cur) (sec[cur] ??= []).push(line);
  }
  const lines = (k: string) => (sec[k] ?? []).map((l) => l.trim()).filter(Boolean);
  const gpu = lines('gpu').map((l) => {
    const [name, util, temp, used, total] = l.split(',').map((x) => x.trim());
    return { name, util: num(util), temp: num(temp), memUsedMiB: num(used), memTotalMiB: num(total) };
  });
  const memLine = lines('mem').find((l) => /^Mem:/.test(l))?.split(/\s+/);
  // free -b: Mem: total used free shared buff/cache available
  const mem = memLine ? { total: num(memLine[1]) ?? 0, used: num(memLine[2]) ?? 0, available: num(memLine[6]) ?? num(memLine[3]) ?? 0 } : null;
  const d = lines('disk')[0]?.split(/\s+/);
  // df -P -B1: Filesystem 1-blocks Used Available Capacity Mounted
  const disk = d && d.length >= 4 && num(d[1]) !== null ? { total: num(d[1])!, used: num(d[2]) ?? 0, avail: num(d[3]) ?? 0 } : null;
  const [la, np] = lines('load');
  const l = la?.split(/\s+/).slice(0, 3).map(Number);
  return {
    hostname: lines('host')[0] ?? null,
    gpu,
    mem,
    disk,
    load: l && l.length === 3 && l.every(Number.isFinite) ? (l as [number, number, number]) : null,
    cpus: num(np),
    uptimeS: num(lines('uptime')[0]),
    claude: lines('claude')[0] === 'yes',
    sessions: lines('tmux'),
  };
}

const health = new Map<string, Health>();
const checking = new Map<string, Promise<Health>>();

export function check(m: Machine): Promise<Health> {
  const inflight = checking.get(m.id);
  if (inflight) return inflight;
  const p = (async () => {
    const r = await sh(m, healthScript(m), { timeoutMs: 8_000 });
    const ok = r.stdout.includes('@end');
    const h: Health = { ...parseHealth(r.stdout), online: ok, checkedAt: new Date().toISOString(), error: ok ? null : (r.stderr.trim().split('\n').pop() || `exit ${r.code}`).slice(0, 300) };
    health.set(m.id, h);
    return h;
  })().finally(() => checking.delete(m.id));
  checking.set(m.id, p);
  return p;
}

export const lastHealth = (id: string) => health.get(id) ?? null;

// Supplied by hostworkers.ts (avoids an import cycle): active workers per machine, and which machines need a tunnel.
let activeOn: (id: string) => number = () => 0;
let needsTunnel: (id: string) => boolean = () => false;
export function setWorkerInfo(fns: { activeOn: typeof activeOn; needsTunnel: typeof needsTunnel }) {
  activeOn = fns.activeOn;
  needsTunnel = fns.needsTunnel;
}

export function view(m: Machine) {
  const h = health.get(m.id) ?? null;
  const link = links.get(m.id);
  let report: { mode: string; url: string | null; error: string | null };
  try {
    const r = reportRoute(m);
    report = { mode: r.mode, url: r.url, error: null };
  } catch (e) {
    report = { mode: m.report, url: null, error: (e as Error).message };
  }
  return {
    ...m,
    remote: isRemote(m),
    health: h,
    hostWorkers: activeOn(m.id),
    report,
    link: isRemote(m) ? { up: !!link && link.proc.exitCode === null, tunnel: !!link?.tunnel, error: linkErrors.get(m.id) ?? null } : null,
    attachPrefix: isRemote(m) ? `ssh -t -F ${sshConfig()} ${m.ssh}` : null,
  };
}

export const list = () => all().map(view);

/** Check every enabled machine once (in parallel) and tell the UI. Keeps the links (mux, tunnels) up. */
export async function refresh() {
  await Promise.all(
    all()
      .filter((m) => m.enabled)
      .map(async (m) => {
        if (isRemote(m)) ensureLink(m, needsTunnel(m.id));
        await check(m).catch(() => null);
      }),
  );
  emit({ type: 'machines' });
}

let timer: NodeJS.Timeout | null = null;
export function startPolling() {
  if (timer || config.machinesPollMs <= 0) return;
  void refresh();
  timer = setInterval(() => void refresh(), config.machinesPollMs);
  timer.unref();
}

export function stopPolling() {
  if (timer) clearInterval(timer);
  timer = null;
  closeLinks();
}

/** Tests: forget the cache, health and links. */
export function _reset() {
  cache = null;
  health.clear();
  bound.clear();
  loopbackPort = 0;
  closeLinks();
}
