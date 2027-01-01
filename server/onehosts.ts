import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { config, paths } from './config.ts';
import * as githubAccount from './githubaccount.ts';
import { audit as guardAudit } from './guard.ts';
import * as computer from './onecomputer.ts';
import * as companion from './companion.ts';
import * as agentDesktop from './agentdesktop.ts';
import { registerOneSetting } from './onesettingsreg.ts';
import { setOneHostLink } from './onehostlink.ts';
import type * as HostLinkMod from './hosts/hostlink.ts';
import type * as HostUpdateMod from './hosts/hostupdate.ts';
import type * as HostWorkersMod from './hosts/hostworkers.ts';
import type * as RegistryMod from './hosts/registry.ts';

// Kriya One (KRIYA_MODE=one, gap 3): machines joined with Kriya Host straight to this agent, and the host workers and
// task jobs it runs on them, with no launchpad. The launchpad's own modules do the work, in this process:
// launchpad/server/hostlink.ts (join codes, /host/join, the machines' outward WebSocket /host/connect, the folder
// copies /host/files) and launchpad/server/hostworkers.ts (spawn, the turns, task jobs, /hw/mcp, relays). They are
// loaded only in mode=one (a dynamic import: the launchpad's config reads LP_* env when it loads, set here first), with
// their state in $UPA_HOME/.one/hosts (the server's uid, 0700: key hashes, join code hashes, the workers' MCP tokens;
// the sessions run as `agent` and can't read it). There is one user (the owner, who owns every machine) and one agent
// (this one, with host workers on). The agent side (server/hostworkers.ts) calls agentApi() here instead of the
// launchpad's HTTP agent API, and the launchpad side reaches the agent in process (approvals, relays to the inbox).
// No host workers on "master": this is a container; a Kriya Host on the same machine is how to work on the host.

export const AGENT_ID = 'one';
const USER_ID = 'u_one_owner';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

type Mods = { hostlink: typeof HostLinkMod; hostWorkers: typeof HostWorkersMod; registry: typeof RegistryMod; hostUpdate: typeof HostUpdateMod };
let mods: Mods | null = null;
let loading: Promise<Mods | null> | null = null;

export const enabled = () => config.mode === 'one';
export const hostsDir = () => path.join(paths.home, '.one', 'hosts');
const lpRoot = () => path.join(hostsDir(), 'agents');
const lpState = () => path.join(lpRoot(), '_launchpad');

export class OneHostsError extends Error {
  status: number;
  approvalRequired: boolean;
  constructor(message: string, status = 400, approvalRequired = false) {
    super(message);
    this.status = status;
    this.approvalRequired = approvalRequired;
  }
}

// KH1 (0.4.15): autoUpdateHost, "Keep Kriya Host up to date automatically" (on by default, also for a settings.json
// from before it, which has no such key; only an explicit false turns it off).
// 0.4.14: maxHostWorkers, "Most host workers at once" (0 = no limit, the default, also for a settings.json from 0.4.13
// that has no such key; over it a new one waits in a queue, never refused; task jobs never count), and lowMemoryGuard,
// "Wait while a machine is low on memory" (off by default; it queues too).
type Settings = { ask: boolean; autoAllow: boolean; maxHostWorkers: number; lowMemoryGuard: boolean; autoUpdateHost: boolean };
const settingsFile = () => path.join(hostsDir(), 'settings.json');
const MAX_CAP = 1000;
const capOf = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_CAP ? v : 0);
export function settings(): Settings {
  try {
    const j = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    return { ask: j.ask === true, autoAllow: j.autoAllow === true, maxHostWorkers: capOf(j.maxHostWorkers), lowMemoryGuard: j.lowMemoryGuard === true, autoUpdateHost: j.autoUpdateHost !== false };
  } catch {
    return { ask: false, autoAllow: false, maxHostWorkers: 0, lowMemoryGuard: false, autoUpdateHost: true };
  }
}

function writeJson(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** The registry record the launchpad's modules read for "this agent": its name, owner and host-worker settings (live). */
function writeAgent(s = settings()) {
  const file = path.join(lpRoot(), AGENT_ID, 'agent.json');
  const name = process.env.UPA_AGENT_NAME || 'Kriya One';
  writeJson(file, {
    id: AGENT_ID, name, description: '', brand: 'kriya', port: config.port, image: '', models: {}, tools: 'all', mounts: [], addDirs: [], compatLinks: {}, hostPorts: [], allowLan: true, gpu: false,
    timezone: process.env.TZ || 'UTC', createdAt: new Date(0).toISOString(), imported: false,
    owner: USER_ID, sharedWith: [], hostWorkers: true, hostWorkersAsk: s.ask, hostWorkersAutoAllow: s.autoAllow,
    hostWorkersMax: s.maxHostWorkers, hostWorkersLowMemory: s.lowMemoryGuard,
  });
}

/** The one user (owner) the launchpad's modules know: it owns every joined machine. Only written when missing. */
function ensureUser() {
  const file = path.join(lpState(), 'users.json');
  if (fs.existsSync(file)) return;
  writeJson(file, { users: [{ id: USER_ID, name: 'Owner', login: 'owner', role: 'owner', passwordHash: '', createdAt: new Date().toISOString(), disabled: false, mustChangePassword: false }] });
}

/** Load the launchpad's host modules (once), with their env pointed at .one/hosts. Mode=one only. */
export function load(): Promise<Mods | null> {
  if (!enabled()) return Promise.resolve(null);
  loading ??= (async () => {
    const dir = hostsDir();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    const shared = config.sharedDir || (config.runtime === 'native' ? path.join(path.dirname(paths.home), 'shared') : '/shared');
    Object.assign(process.env, {
      HOSTS_ROOT: lpRoot(),
      HOSTS_SHARED_DIR: shared,
      HOSTS_PORT: String(config.port),
      // No host workers of its own (this is a container) and no ssh cluster: only machines joined with Kriya Host.
      HOSTS_HOST_WORKERS: '0',
      HOSTS_CLUSTER_BIND: 'off',
      HOSTS_MACHINES_POLL_S: '0',
      HOSTS_HOST_DIST: process.env.KRIYA_HOST_DIST || path.join(REPO, 'host-dist'),
    });
    delete process.env.HOSTS_CLUSTER_JSON;
    ensureUser();
    writeAgent();
    const [hostlink, hostWorkers, registry, hostUpdate] = await Promise.all([import('./hosts/hostlink.ts'), import('./hosts/hostworkers.ts'), import('./hosts/registry.ts'), import('./hosts/hostupdate.ts')]);
    mods = { hostlink, hostWorkers, registry, hostUpdate };
    hostlink.setGitCredentialHook((machine, body) => hostGitCredential(hostWorkers, machine, body));
    return mods;
  })();
  return loading;
}

const need = async () => {
  const m = await load();
  if (!m) throw new OneHostsError('Kriya Host machines are only in Kriya One here', 404);
  return m;
};

const agent = (m: Mods) => {
  const a = m.registry.load(AGENT_ID);
  if (!a) throw new OneHostsError('the host-worker registry is missing', 500);
  return a;
};

/** main.ts (mode=one): load the modules, link them to the agent in process, resume the host workers. */
export async function init() {
  const m = await load();
  if (!m) return;
  const agentSide = await import('./hostworkers.ts');
  m.hostWorkers.setAgentLink({
    approval: async (_a, id) => agentSide.approvalView(id),
    relay: async (_a, payload) => {
      try {
        agentSide.receiveRelay(payload);
        return '';
      } catch (e) {
        return (e as Error).message;
      }
    },
  });
  // EN1: spawn_host_worker's `engine` (engineresolve.ts until the engine registry sets its own resolver).
  // The registry's engine ids first (`pi·inkling-2-mini`: INTEGRATION.md step 3, made here so Pi and Qwen Code host
  // workers could be tested end to end), else engineresolve.ts's `<harness>:<llm service>`.
  const { resolveEngine } = await import('./engineresolve.ts');
  const oss = await import('./ossengines.ts');
  m.hostWorkers.setEngineResolver((_agent, id) => (oss.enabled() ? oss.hostEngine(id) : null) ?? resolveEngine(id));
  m.hostWorkers.init();
  setOneHostLink({
    machines: () => m.hostlink.all().map((j) => ({ id: j.id, label: j.label, caps: (j.caps ?? null) as Record<string, unknown> | null, info: j.info, revokedAt: j.revokedAt })),
    online: (id) => m.hostlink.online(id),
    call: (id, op, args, timeoutMs) => m.hostlink.call(id, op, args, timeoutMs),
    give: (id, folder, f) => m.hostlink.give(id, folder, f),
  });
  // REMOTENATIVE1: which joined Mac Kriya's page is on. Only the owner's own machines count.
  const { proven } = await import('./osnewappmac.ts');
  m.hostlink.setHereHook((machine, secret) => machine.owner === USER_ID && proven(machine.id, secret));
  // A machine's presenter (Kriya Host --clicker): its buttons go to the panel on that machine, else the one the user is
  // at (oneclicker.ts, R20).
  (await import('./oneclicker.ts')).init(await import('./hosts/hostclicker.ts'), (id) => m.hostlink.find(id)?.label ?? id, (id) => m.hostlink.machineIp(id));
  // KH1: Kriya Host updates itself along with Kriya One (hosts/hostupdate.ts): this Kriya One's version, the owner's
  // switch, the machine's running jobs (host workers and task jobs), and the master's inbox for failures only.
  const { version } = await import('./oneversion.ts');
  const { enqueue } = await import('./inbox.ts');
  m.hostUpdate.configure({
    version,
    enabled: () => settings().autoUpdateHost,
    jobsOn: (id) => activeJobsOn(m, id),
    notify: (text) => void enqueue('kriya host · update', text),
  });
  m.hostUpdate.init();
  const n = m.hostlink.all().filter((j) => !j.revokedAt).length;
  console.log(`kriya-one: Kriya Host machines on (${n} joined; state in ${hostsDir()})`);
}

/** The name changed (Kriya One settings): the briefs say it. */
export const nameChanged = () => void (enabled() && mods && writeAgent());

// ---------------------------------------------------------------- the agent API, in process

function apiError(e: unknown): never {
  const err = e as { status?: number; message?: string; approvalRequired?: boolean };
  throw new OneHostsError(err.message ?? String(e), typeof err.status === 'number' ? err.status : 500, err.approvalRequired === true);
}

/** What the agent side asked the launchpad for (`/machines`, `/host-workers…`), answered here: the result, or OneHostsError. */
export async function agentApi(method: string, p: string, payload?: unknown) {
  const m = await need();
  const u = new URL(`http://local/agent-api${p}`);
  try {
    const r = await m.hostWorkers.agentApi(agent(m), method, u.pathname, u.searchParams, async () => payload ?? {});
    if (r === undefined) throw new OneHostsError('not found', 404);
    return r as Record<string, any>;
  } catch (e) {
    if (e instanceof OneHostsError) throw e;
    apiError(e);
  }
}

/** The machines this agent may name, for defaults (no network). */
export async function joinedIds(): Promise<string[]> {
  const m = await load();
  return m ? m.hostlink.all().filter((j) => !j.revokedAt).map((j) => j.id) : [];
}

// ---------------------------------------------------------------- HTTP: the machines' own routes (no cookie)

type Json = (res: http.ServerResponse, status: number, body: unknown) => void;

/** /host/* (install scripts, binaries, join, file copies) and /hw/mcp, on the panel port, mode=one. True when handled. */
export async function publicRoute(req: http.IncomingMessage, res: http.ServerResponse, url: URL, json: Json, readJson: (req: http.IncomingMessage, limit?: number) => Promise<any>): Promise<boolean> {
  if (!enabled()) return false;
  const p = url.pathname;
  if (p !== '/hw/mcp' && !p.startsWith('/host/')) return false;
  const m = await need();
  try {
    if (p === '/hw/mcp') return await m.hostWorkers.handleMcp(req, res, req.method === 'POST' ? await readJson(req, 1024 * 1024) : undefined), true;
    if (await m.hostlink.publicRoute(req, res, p, req.method ?? 'GET')) return true;
  } catch (e) {
    const err = e as { status?: number; message?: string };
    if (res.headersSent) return res.end(), true;
    json(res, typeof err.status === 'number' ? err.status : 500, { error: err.message ?? 'failed' });
    return true;
  }
  return false;
}

/** The WebSocket of a joined machine (/host/connect, bearer: its key). True when it was that path. */
export function upgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): boolean {
  if (!enabled() || !mods || new URL(req.url ?? '/', 'http://local').pathname !== '/host/connect') return false;
  mods.hostlink.upgrade(req, socket, head);
  return true;
}

// ---------------------------------------------------------------- Kriya One settings → Machines (one.ts routes them)

/** The address a machine uses for this Kriya One: what the browser that asked uses (or KRIYA_ONE_URL). */
export function baseFor(req: http.IncomingMessage, typed?: unknown): string {
  const t = String(typed ?? '').trim().replace(/\/+$/, '');
  if (t) {
    if (!/^https?:\/\/[\w.:[\]-]+$/.test(t)) throw new OneHostsError('the address is like http://10.0.0.20:8810');
    return t;
  }
  const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').split(',')[0]!.trim();
  const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]!.trim() === 'https' ? 'https' : 'http';
  return host ? `${proto}://${host}` : (process.env.KRIYA_ONE_URL || `http://localhost:${config.port}`).replace(/\/+$/, '');
}

/** The host workers and task jobs of this Kriya One still running on a machine. */
const activeJobsOn = (m: Mods, id: string) => m.hostWorkers.list(AGENT_ID).filter((w: any) => w.machine === id && !['done', 'failed', 'blocked', 'stalled', 'stopped'].includes(w.status)).length;

export async function machinesView(req: http.IncomingMessage) {
  const m = await need();
  const s = m.hostWorkers;
  const jobsOn = (id: string) => activeJobsOn(m, id);
  const st = readCodes(m);
  return {
    // computer: Kriya One's Computer control switch and what the machine says (server/onecomputer.ts, item B4)
    // update (KH1): its Kriya Host version, the latest, and where its update stands (hosts/hostupdate.ts)
    machines: m.hostlink.views(jobsOn).filter((x) => !x.revokedAt).map((x) => ({ ...x, computer: computer.view(x), update: m.hostUpdate.view(m.hostlink.find(x.id)!) })),
    desktopSetup: await agentDesktop.desktopSetup({ maxAgeMs: 60_000 }),
    companion: companion.isOn(),
    updates: m.hostUpdate.rolloutView(),
    codes: st,
    base: baseFor(req),
    built: m.hostlink.builtTargets(),
    syncMaxMB: Math.round(m.hostlink.syncMax() / 2 ** 20),
    settings: settings(),
    hostWorkers: s.list(AGENT_ID).slice(0, 20),
  };
}

/** FG1: the joined machines and the latest Kriya Host (KH1's rollout target), for the Fleet map (onefleet.ts). */
export async function fleetMachines() {
  const m = await need();
  return { machines: m.hostlink.views().filter((x) => !x.revokedAt), latestHost: m.hostUpdate.rolloutView().target ?? null };
}

function readCodes(_m: Mods) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(lpState(), 'host-machines.json'), 'utf8'));
    return (Array.isArray(j.codes) ? j.codes : []).filter((c: any) => !c.usedAt && Date.parse(c.expiresAt) > Date.now()).map((c: any) => ({ label: String(c.label ?? ''), expiresAt: c.expiresAt }));
  } catch {
    return [];
  }
}

export async function joinCode(req: http.IncomingMessage, b: { label?: unknown; base?: unknown }) {
  const m = await need();
  const base = baseFor(req, b.base);
  const owner = { id: USER_ID, login: 'owner' } as any;
  const r = m.hostlink.createCode(owner, { label: b.label });
  const c = instanceCommands(m.hostlink.commands(base, r.code), `kriya-host join --url ${base} --code ${r.code}`);
  return { ...r, base, ...c, ...joinNotes(m.hostlink, base, 'instance' in c) };
}

/** NAT-HOST3: what the Add machine dialog says about the install command: where kriya-host comes from (this Kriya One's
 *  own downloads, else the Kriya portal's, checked against its SHA256SUMS), and, when the commands don't name a folder
 *  of their own, the one a machine already joined to another Kriya gets (install.sh: that join is left alone). */
export function joinNotes(hl: Pick<Mods['hostlink'], 'builtTargets' | 'portalUrl' | 'serverVersion' | 'urlSlug'>, base: string, named: boolean) {
  const local = hl.builtTargets().length > 0;
  const download = { from: local ? ('this' as const) : ('portal' as const), portal: hl.portalUrl(), version: hl.serverVersion() };
  if (named) return { download };
  const slug = hl.urlSlug(base);
  return { download, profile: { slug, home: `~/.kriya-host-${slug}`, unit: `kriya-host-${slug}` } };
}

/** Several Kriya Ones on one machine (KRIYA_ONE_NAME other than assistant): a machine joins each one with a Kriya
 *  Host of its own (~/.kriya-host-<name>, the service kriya-host-<name>), so a second join never replaces the first
 *  one's key or service. The commands set that; later kriya-host commands for this one need the same two variables. */
export function instanceCommands(c: { sh: string; ps: string; npx: string }, join: string, name = process.env.KRIYA_ONE_NAME ?? '') {
  if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(name) || name === 'assistant') return { ...c, join };
  const env = { KRIYA_HOST_HOME: `~/.kriya-host-${name}`, KRIYA_HOST_UNIT: `kriya-host-${name}`, KRIYA_HOST_LAUNCHPAD_HEAL: 'off' };
  const sh = Object.entries(env).map(([k, v]) => `${k}=${v}`).join(' ');
  const ps = Object.entries(env).map(([k, v]) => `$env:${k}="${v.replace(/^~\//, '$HOME/')}"; `).join('');
  return {
    sh: c.sh.replace(/\| sh -s --/, `| ${sh} sh -s --`),
    ps: `${ps}${c.ps}`,
    npx: `${sh} ${c.npx}`,
    join: `${sh} ${join}`,
    instance: { name, env, note: `Later kriya-host commands for this Kriya One need the same settings: ${sh} kriya-host status` },
  };
}

/** Remove a machine: its key stops working, its jobs stop, it disconnects, and it is forgotten. */
export async function remove(id: string) {
  const m = await need();
  if (!m.hostlink.find(id)) throw new OneHostsError(`no machine ${id}`, 404);
  const owner = { id: USER_ID, login: 'owner' } as any;
  try {
    await m.hostlink.revoke(owner, id);
    m.hostlink.forget(owner, id);
    computer.forget(id);
    agentDesktop.forgetDesktopBeta(id);
  } catch (e) {
    apiError(e);
  }
  return { ok: true, id };
}

/**
 * Install or uninstall a harness on a machine (EN1, Settings → Devices → Machines): the pinned version, run there by
 * Kriya Host (host/harness.go: npm where Node.js is, else the harness's native package). It answers at once; the
 * machine's caps carry the progress, and its row in the list shows it.
 */
export async function harness(id: string, b: { harness?: unknown; action?: unknown }) {
  const m = await need();
  const j = m.hostlink.find(id);
  if (!j || j.revokedAt) throw new OneHostsError(`no machine ${id}`, 404);
  const h = String(b.harness ?? '');
  const action = b.action === 'uninstall' ? 'uninstall' : b.action === 'install' ? 'install' : null;
  if (!action) throw new OneHostsError('action is install or uninstall');
  const row = m.hostlink.harnessInventory(j).find((r) => r.id === h);
  if (!row) throw new OneHostsError(`harness is ${m.hostlink.INSTALLABLE.join(', ')}, not “${h}”`);
  if (action === 'install' && !row.canInstall) throw new OneHostsError(row.why ?? `${row.label} is being installed on ${j.label} already`, 409);
  if (action === 'uninstall' && row.by !== 'kriya') throw new OneHostsError(row.installed ? `${row.label} on ${j.label} is the machine's own install: Kriya leaves it alone` : `${row.label} is not installed on ${j.label}`, 409);
  try {
    const r = await m.hostlink.call<{ ok: boolean; state: string; method?: string; error?: string }>(id, 'harness', { harness: h, action, ...(action === 'install' ? { version: row.pinned } : {}) }, 30_000);
    if (r.ok === false) throw new OneHostsError(r.error ?? `${row.label} could not be installed on ${j.label}`, 409);
    return { ok: true, harness: h, action, version: action === 'install' ? row.pinned : null, method: r.method ?? null };
  } catch (e) {
    if (e instanceof OneHostsError) throw e;
    apiError(e);
  }
}

/**
 * EN3: Headless engine sign-in on a joined machine (Claude Code, Codex, Antigravity).
 * Kriya Host runs the engine's own login flow on that machine; credentials stay in the engine's own config there.
 * Kriya never stores or logs codes or tokens, and writes a clean audit line for each action.
 */
export type HostSigninFlow = {
  engine: 'claude' | 'codex' | 'agy';
  status: 'signed-in' | 'idle' | 'starting' | 'waiting-code' | 'waiting-user' | 'checking' | 'timed-out' | 'finished';
  url: string | null;
  code: string | null;
  signedIn: boolean;
  expiresAt?: string | null;
  error?: string | null;
  screen: string;
};

function cleanSigninFlow(engine: 'claude' | 'codex' | 'agy', raw: any, signinUrlOk: (engine: string, url: string) => boolean): HostSigninFlow {
  const statuses = ['signed-in', 'idle', 'starting', 'waiting-code', 'waiting-user', 'checking', 'timed-out', 'finished'] as const;
  const status = statuses.includes(raw?.status) ? raw.status : 'idle';
  // Only the engine's own sign-in site (dev.5 review): a look-alike link from a tampered CLI is dropped.
  const url = typeof raw?.url === 'string' && signinUrlOk(engine, raw.url) ? raw.url : null;
  const code = typeof raw?.code === 'string' && /^[A-Z0-9-]{4,32}$/.test(raw.code) ? raw.code : null;
  return {
    engine,
    status,
    url,
    code,
    signedIn: raw?.signedIn === true,
    expiresAt: typeof raw?.expiresAt === 'string' ? raw.expiresAt.slice(0, 40) : null,
    error: typeof raw?.error === 'string' && raw.error ? raw.error.slice(0, 400) : null,
    screen: typeof raw?.screen === 'string' ? raw.screen.slice(0, 2000) : '',
  };
}

const signinCompleted = new Set<string>();

export async function signinStatus(id: string, engineRaw: string): Promise<HostSigninFlow> {
  const m = await need();
  if (!m.hostlink.isSigninEngine(engineRaw)) throw new OneHostsError(`engine is ${m.hostlink.SIGNIN_ENGINES.join(', ')}, not “${engineRaw}”`, 400);
  const j = m.hostlink.find(id);
  if (!j || j.revokedAt) throw new OneHostsError(`no machine ${id}`, 404);
  if (!m.hostlink.online(id)) throw new OneHostsError(`${j.label} is offline`, 503);
  try {
    const raw = await m.hostlink.call(id, 'signin', { engine: engineRaw, action: 'status' }, 30_000);
    const flow = cleanSigninFlow(engineRaw, raw, m.hostlink.signinUrlOk);
    const key = `${id}:${engineRaw}`;
    if (flow.signedIn && signinCompleted.delete(key)) {
      m.hostlink.auditSignin({ id: USER_ID, login: 'owner' } as any, id, { engine: engineRaw, step: 'complete', status: flow.status, signedIn: true });
    }
    return flow;
  } catch (e) {
    if (e instanceof OneHostsError) throw e;
    apiError(e);
  }
}

export async function signinAct(id: string, engineRaw: string, action: 'start' | 'code' | 'cancel', b: { method?: unknown; code?: unknown } = {}): Promise<HostSigninFlow> {
  const m = await need();
  if (!m.hostlink.isSigninEngine(engineRaw)) throw new OneHostsError(`engine is ${m.hostlink.SIGNIN_ENGINES.join(', ')}, not “${engineRaw}”`, 400);
  const j = m.hostlink.find(id);
  if (!j || j.revokedAt) throw new OneHostsError(`no machine ${id}`, 404);
  if (!m.hostlink.online(id)) throw new OneHostsError(`${j.label} is offline`, 503);
  const row = m.hostlink.harnessInventory(j).find((r) => r.id === engineRaw);
  if (action !== 'cancel' && !row?.installed) throw new OneHostsError(`${row?.label ?? engineRaw} is not installed on ${j.label}: install it first`, 409);

  const payload: Record<string, unknown> = { engine: engineRaw, action };
  let method: string | undefined;
  if (action === 'start' && b.method !== undefined && b.method !== '') {
    if (b.method !== 'claudeai' && b.method !== 'console') throw new OneHostsError('method is claudeai or console', 400);
    method = b.method;
    payload.method = method;
  }
  if (action === 'code') {
    const code = String(b.code ?? '').trim();
    if (!code) throw new OneHostsError('paste the code shown after signing in', 400);
    if (!m.hostlink.signinCodeOk(engineRaw, code)) throw new OneHostsError(engineRaw === 'codex' ? 'Codex signs in with the code in your browser: nothing to paste here' : 'that doesn’t look like the code the sign-in page showed (copy all of it, no spaces)', 400);
    payload.code = code;
  }

  try {
    const raw = await m.hostlink.call(id, 'signin', payload, 35_000);
    const flow = cleanSigninFlow(engineRaw, raw, m.hostlink.signinUrlOk);
    const key = `${id}:${engineRaw}`;
    if (action === 'start' && !flow.signedIn) signinCompleted.add(key);
    else if (action === 'cancel' || flow.signedIn) signinCompleted.delete(key);
    // Audit every sign-in action without ever recording the submitted code or any token.
    m.hostlink.auditSignin({ id: USER_ID, login: 'owner' } as any, id, {
      engine: engineRaw,
      step: action,
      status: flow.status,
      ...(method ? { method } : {}),
      ...(flow.signedIn ? { signedIn: true } : {}),
    });
    return flow;
  } catch (e) {
    if (e instanceof OneHostsError) throw e;
    apiError(e);
  }
}

/** HS1: a machine's guard settings (Settings → Devices → Machines → Guard). */
export async function guard(id: string, b: any) {
  const m = await need();
  const j = m.hostlink.find(id);
  if (!j || j.revokedAt) throw new OneHostsError(`no machine ${id}`, 404);
  try {
    const r = m.hostlink.update({ id: USER_ID, login: 'owner' } as any, id, { guard: b ?? {} });
    return { ok: true, id: r.id, guard: m.hostlink.view(r).guard };
  } catch (e) {
    apiError(e);
  }
}

/**
 * NAT-HOST6: "Allow sudo" on a machine (Settings → Devices → Machines → Actions; off by default, the panel asks the
 * owner before turning it on). With it off, no host worker there gets sudo (hostworkers.ts); with it on, a worker gets
 * it only when its own brief allows sudo. Audited (hostlink.update: host.update with sudo).
 */
export async function sudo(id: string, b: any) {
  const m = await need();
  const j = m.hostlink.find(id);
  if (!j || j.revokedAt) throw new OneHostsError(`no machine ${id}`, 404);
  if (typeof b?.on !== 'boolean') throw new OneHostsError('on must be true or false', 400);
  try {
    const r = m.hostlink.update({ id: USER_ID, login: 'owner' } as any, id, { sudo: b.on });
    return { ok: true, id: r.id, sudo: r.sudo };
  } catch (e) {
    apiError(e);
  }
}

/** HW-CAP: optional power-user per-machine worker scope limits (Settings → Devices → Machines → Advanced limits). */
export async function limits(id: string, b: any) {
  const m = await need();
  const j = m.hostlink.find(id);
  if (!j || j.revokedAt) throw new OneHostsError(`no machine ${id}`, 404);
  try {
    const r = m.hostlink.update({ id: USER_ID, login: 'owner' } as any, id, { limits: b ?? null });
    // Best-effort sync to Kriya Host's config.json when online (also sent on every job start/task/engine call).
    if (m.hostlink.online(id)) {
      const payload = { tasksMax: r.limits?.tasksMax ?? 0, memoryMax: r.limits?.memoryMax ?? '' };
      await m.hostlink.call(id, 'limits', payload, 10_000).catch(() => {});
    }
    const v = m.hostlink.view(r);
    return { ok: true, id: r.id, limits: v.limits, health: v.health };
  } catch (e) {
    apiError(e);
  }
}

/**
 * GH2 · part 3: a host worker's git or gh asks for Kriya's GitHub sign-in (POST /host/git-credential, with its
 * machine's key; host/gitcred.go checked who is asking there). Kriya checks again: a host worker of THAT machine, still
 * running; github.com only (githubaccount.credential, the same as for the jail's broker); every answer audited (never
 * the token). The token goes to that one git process; Kriya Host never writes it down.
 */
const RUNNING = new Set(['starting', 'working', 'idle', 'stalled']);
export async function hostGitCredential(hw: typeof HostWorkersMod, machine: { id: string; label: string }, b: any): Promise<{ status: number; body: { username?: string; password?: string; error?: string } }> {
  const job = typeof b?.job === 'string' ? b.job.slice(0, 80) : '';
  const purpose = b?.purpose === 'gh' ? 'gh' : 'git';
  const op = typeof b?.op === 'string' ? b.op.replace(/[^a-z-]/g, '').slice(0, 20) : '';
  const action = `github.credential.host.${purpose}`;
  const session = `hw:${job || '?'}`;
  const refuse = (status: number, error: string) => {
    guardAudit({ kind: 'host', result: 'refused', action, target: machine.label, session, reason: error, untrusted: [] });
    return { status, body: { error } };
  };
  const w = job ? hw.find(job) : null;
  if (!w || (w.machine ?? '') !== machine.id) return refuse(403, `not a host worker of ${machine.label}`);
  if (!RUNNING.has(w.status)) return refuse(403, `host worker "${w.name}" isn't running`);
  try {
    const c = await githubAccount.credential({ host: b?.host, purpose }, { session, role: 'worker', untrusted: false });
    guardAudit({ kind: 'host', result: 'allowed', action, target: `${c.login}: ${op || purpose} by host worker "${w.name}" on ${machine.label}`, session, untrusted: [] });
    return { status: 200, body: { username: c.username, password: c.password } };
  } catch (e) {
    const err = e as { status?: number; message?: string };
    return refuse(typeof err.status === 'number' ? err.status : 500, err.message ?? 'failed');
  }
}

/**
 * Update now (Settings → Machines; HS1 rollout's one click): KH1's checked update there (hosts/hostupdate.ts: the
 * portal's binary for this version, its SHA-256, the rejoin check and the rollback). KH2, a development build there: the
 * request says which published version the owner was shown and that a downgrade is confirmed; nothing else is used.
 */
export async function updateHost(id: string, b?: any) {
  const m = await need();
  try {
    return await m.hostUpdate.updateNow({ id: USER_ID, login: 'owner' } as any, id, { version: b?.version, downgrade: b?.downgrade });
  } catch (e) {
    apiError(e);
  }
}

/** HY1: what old workers left on a machine (hosts/leftovers.ts): look; move the approved lines to the trash; put back or delete. */
export async function leftovers(id: string, b: any) {
  await need();
  const l = await import('./hosts/leftovers.ts');
  const owner = { id: USER_ID, login: 'owner' } as any;
  try {
    if (b?.action === 'list') return await l.list(id);
    if (b?.action === 'remove') return await l.remove(owner, id, b);
    if (b?.action === 'restore' || b?.action === 'purge') return await l.trash(owner, id, b.action, b);
  } catch (e) {
    apiError(e);
  }
  throw new OneHostsError('action is list, remove, restore or purge', 400);
}

/** KH1: resume the automatic updates after a failure paused them. */
export async function resumeUpdates() {
  const m = await need();
  return m.hostUpdate.resume({ id: USER_ID, login: 'owner' } as any);
}

export async function rename(id: string, label: unknown) {
  const m = await need();
  try {
    const j = m.hostlink.update({ id: USER_ID, login: 'owner' } as any, id, { label });
    return { ok: true, id: j.id, label: j.label };
  } catch (e) {
    apiError(e);
  }
}

export async function setSettings(b: { ask?: unknown; autoAllow?: unknown; maxHostWorkers?: unknown; lowMemoryGuard?: unknown; autoUpdateHost?: unknown }) {
  const m = await need();
  const cur = settings();
  let max = cur.maxHostWorkers;
  if (b.maxHostWorkers !== undefined) {
    const n = typeof b.maxHostWorkers === 'string' && /^\d+$/.test(b.maxHostWorkers.trim()) ? Number(b.maxHostWorkers) : b.maxHostWorkers;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > MAX_CAP) throw new OneHostsError(`"Most host workers at once" is a whole number from 0 (no limit) to ${MAX_CAP}`);
    max = n;
  }
  const bool = (v: unknown, was: boolean) => (typeof v === 'boolean' ? v : was);
  const next: Settings = { ask: bool(b.ask, cur.ask), autoAllow: bool(b.autoAllow, cur.autoAllow), maxHostWorkers: max, lowMemoryGuard: bool(b.lowMemoryGuard, cur.lowMemoryGuard), autoUpdateHost: bool(b.autoUpdateHost, cur.autoUpdateHost) };
  writeJson(settingsFile(), next);
  writeAgent(next);
  // Turned on: the machines that are behind are looked at now, not at the next check.
  if (next.autoUpdateHost && !cur.autoUpdateHost) void m.hostUpdate.tick();
  // A higher limit, or the guard off: whatever waited for it may start now.
  m.hostWorkers.releaseQueued();
  return next;
}

// settings_list / settings_change (approval none: the user's own limits on their own machines).
registerOneSetting({
  key: 'machines.maxHostWorkers',
  category: 'devices',
  title: 'Most host workers at once (0 = no limit; task jobs never count; over it a new one waits in a queue)',
  shape: `a whole number, 0 (no limit) to ${MAX_CAP}`,
  approval: 'none',
  get: () => (enabled() ? settings().maxHostWorkers : undefined),
  set: async (v) => (await setSettings({ maxHostWorkers: v }), {}),
});
registerOneSetting({
  key: 'machines.lowMemoryGuard',
  category: 'devices',
  title: 'A new host worker waits while its machine is low on free memory',
  shape: 'true | false',
  approval: 'none',
  get: () => (enabled() ? settings().lowMemoryGuard : undefined),
  set: async (v) => {
    const b = v === true || v === 'on' || v === 'true' ? true : v === false || v === 'off' || v === 'false' ? false : null;
    if (b === null) throw new OneHostsError('the low-memory guard is true or false');
    await setSettings({ lowMemoryGuard: b });
    return {};
  },
});

registerOneSetting({
  key: 'machines.autoUpdateHost',
  category: 'devices',
  title: 'Keep Kriya Host up to date automatically on joined machines (when idle, one at a time; a failure pauses the rest)',
  shape: 'true | false',
  approval: 'ask',
  get: () => (enabled() ? settings().autoUpdateHost : undefined),
  set: async (v) => {
    const b = v === true || v === 'on' || v === 'true' ? true : v === false || v === 'off' || v === 'false' ? false : null;
    if (b === null) throw new OneHostsError('automatic Kriya Host updates are true or false');
    await setSettings({ autoUpdateHost: b });
    return {};
  },
});

/** A user-side stop (the settings page): the master is told, as from the panel. */
export async function stopFromSettings(id: string) {
  const agentSide = await import('./hostworkers.ts');
  return agentSide.stopHostWorkerFromPanel(id);
}
