import dns from 'node:dns/promises';
import type http from 'node:http';
import net from 'node:net';
import * as disk from './oneinstall.ts';
import { registerOneSetting } from './onesettingsreg.ts';

// Kriya One's network (item 4; docs/kriya-one/NETWORK.md). Settings → Devices → Network.
//   bridge (the default): Docker NATs the container's outbound traffic, so the LAN is reachable with no port mapping
//     (-p is only for traffic *into* the container). docker/upa-firewall keeps the LAN open (UPA_ALLOW_LAN=1) and
//     closes this machine itself (host.docker.internal, the gateway, UPA_HOST_IPS) except the ports chosen here.
//   host (Linux, opt-in: install.sh --network host, which sets KRIYA_ONE_NETWORK=host): the container shares the
//     host's network; the entrypoint skips the firewall (it would write the host's own iptables), so the assistant
//     reaches this machine and the LAN like any program the user runs. Read-only here: re-run the installer.
// The choice lives in $UPA_HOME/.one/network.json ({ hostPorts, lan, mode }, the server's own 0600 file);
// docker/entrypoint step 4 merges it at the next start, like firewall.json, so a change needs a restart.

export type HostPorts = 'none' | 'all' | string; // a list: "22,11434,8000-8010"
export type NetworkState = { hostPorts: HostPorts; lan: boolean; mode: 'bridge' | 'host' };
type Own = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void };
type Ctx = { json: (res: http.ServerResponse, status: number, body: unknown) => void; readJson: (req: http.IncomingMessage, limit?: number) => Promise<any> };

export class NetworkError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

let own: Own | null = null;
export const mode = (): 'bridge' | 'host' => (process.env.KRIYA_RUNTIME === 'native' || process.env.KRIYA_ONE_NETWORK === 'host' ? 'host' : 'bridge');
const inContainer = () => process.env.KRIYA_RUNTIME !== 'native' && process.env.KRIYA_ONE_CONTAINER === '1';
/** What the container started with (docker/entrypoint exports what it applied). */
export const boot = () => ({ hostPorts: process.env.UPA_HOST_PORTS ?? 'all', lan: (process.env.UPA_ALLOW_LAN ?? '1') === '1' });

// ---------------------------------------------------------------- pure helpers (tests import these)

/** "closed" | "all" | a list of ports and ranges → the stored form; throws a message for people. */
export function parseHostPorts(v: unknown): HostPorts {
  const s = String(v ?? '').trim().toLowerCase();
  if (s === '' || s === 'none' || s === 'closed' || s === 'off') return 'none';
  if (s === 'all' || s === 'open') return 'all';
  const parts = s.split(/[\s,]+/).filter(Boolean);
  if (parts.length > 64) throw new NetworkError('at most 64 ports or ranges');
  const out: string[] = [];
  for (const p of parts) {
    const m = p.match(/^(\d{1,5})(?:-(\d{1,5}))?$/);
    const a = Number(m?.[1]);
    const b = m?.[2] ? Number(m[2]) : a;
    if (!m || a < 1 || b > 65535 || b < a) throw new NetworkError(`"${p}" is not a port (1–65535) or a range like 8000-8010`);
    out.push(m[2] ? `${a}-${b}` : String(a));
  }
  return [...new Set(out)].join(',');
}

/** Does the firewall the container started with already give this? (false: a restart applies it) */
export function applied(want: Pick<NetworkState, 'hostPorts' | 'lan'>, b = boot()): boolean {
  if (mode() === 'host') return true;
  if (want.lan !== b.lan) return false;
  if (b.hostPorts === 'all') return true;
  if (want.hostPorts === 'all') return false;
  if (want.hostPorts === 'none') return true; // the boot list may hold more (UPA_HOST_PORTS, the voice servers)
  const have = b.hostPorts === 'none' ? [] : b.hostPorts.split(',');
  const inList = (n: number) => have.some((r) => { const [x, y] = r.split('-').map(Number); return y ? n >= x! && n <= y : n === x; });
  return want.hostPorts.split(',').every((r) => { const [x, y] = r.split('-').map(Number); for (let n = x!; n <= (y ?? x!); n++) if (!inList(n)) return false; return true; });
}

const V4_PRIVATE: [number, number][] = [
  [0x0a000000, 8], // 10/8
  [0xac100000, 12], // 172.16/12
  [0xc0a80000, 16], // 192.168/16
  [0x64400000, 10], // 100.64/10 (CGNAT, the tailnet)
  [0xa9fe0000, 16], // 169.254/16
  [0x7f000000, 8], // loopback
];
const v4num = (ip: string) => ip.split('.').reduce((n, o) => n * 256 + Number(o), 0);
/** An address on this machine, the LAN or the tailnet (never the internet). */
export function isLocalAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const n = v4num(ip);
    return V4_PRIVATE.some(([base, bits]) => Math.floor(n / 2 ** (32 - bits)) === Math.floor(base / 2 ** (32 - bits)));
  }
  if (net.isIPv6(ip)) {
    const s = ip.toLowerCase();
    if (s === '::1') return true;
    const m = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (m) return isLocalAddress(m[1]!);
    return /^f[cd][0-9a-f]{2}:/.test(s) || /^fe[89ab][0-9a-f]:/.test(s);
  }
  return false;
}

/** "host:port" for the probe → { host, port }; throws a message for people. */
export function parseTarget(v: unknown): { host: string; port: number } {
  const s = String(v ?? '').trim();
  const m = s.match(/^\[([0-9a-fA-F:.]+)\]:(\d{1,5})$/) ?? s.match(/^([A-Za-z0-9.-]{1,253}):(\d{1,5})$/);
  const port = Number(m?.[2]);
  if (!m || !(port >= 1 && port <= 65535)) throw new NetworkError('type host:port, e.g. 10.0.0.20:8123 or localhost:11434');
  return { host: m[1]!.toLowerCase(), port };
}

const HOST_NAMES = new Set(['localhost', 'host.docker.internal', 'host.containers.internal', 'gateway.docker.internal']);
/** The address the probe connects to, or a refusal: only this machine, the LAN and the tailnet. */
export async function resolveTarget(host: string, lookup: (h: string) => Promise<string[]> = defaultLookup): Promise<string> {
  // In native mode, host.docker.internal is this machine (127.0.0.1); in Docker bridge, localhost is host.docker.internal.
  const h = process.env.KRIYA_RUNTIME === 'native' && ['host.docker.internal', 'host.containers.internal', 'gateway.docker.internal'].includes(host)
    ? '127.0.0.1'
    : host === 'localhost' && inContainer() && mode() !== 'host'
      ? 'host.docker.internal'
      : host;
  if (net.isIP(h)) {
    if (!isLocalAddress(h)) throw new NetworkError(`${h} is on the internet: the test is for this machine and your local network only`);
    return h;
  }
  const local = HOST_NAMES.has(h) || /\.(lan|local|home|internal|arpa|ts\.net)$/.test(h) || !h.includes('.');
  let ips: string[];
  try {
    ips = await lookup(h);
  } catch {
    throw new NetworkError(`${h} doesn't resolve from here`);
  }
  const ip = ips.find(isLocalAddress);
  if (!ip) throw new NetworkError(`${h} is ${local ? 'not on your local network' : 'on the internet'} (${ips[0] ?? '?'}): the test is for this machine and your local network only`);
  return ip;
}
const defaultLookup = async (h: string) => (await dns.lookup(h, { all: true })).map((a) => a.address);

/** A TCP connect with a timeout: can this server (and so the assistant: the firewall is the container's) reach it? */
export function connect(ip: string, port: number, timeoutMs = 3000): Promise<{ ok: boolean; ms: number; error?: string }> {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const sock = net.connect({ host: ip, port });
    const done = (ok: boolean, error?: string) => {
      sock.destroy();
      resolve({ ok, ms: Date.now() - t0, ...(error ? { error } : {}) });
    };
    sock.setTimeout(timeoutMs, () => done(false, `no answer in ${Math.round(timeoutMs / 1000)} s (a firewall drops it, or nothing is there)`));
    sock.once('connect', () => done(true));
    sock.once('error', (e: NodeJS.ErrnoException) => done(false, e.code === 'ECONNREFUSED' ? 'refused (nothing listens there, or the firewall closes it)' : e.code === 'EHOSTUNREACH' || e.code === 'ENETUNREACH' ? 'no route to it' : e.message));
  });
}

// ---------------------------------------------------------------- state

export function get(): NetworkState {
  const s = own?.read<Partial<NetworkState>>('network.json');
  let hostPorts: HostPorts = 'none';
  try {
    hostPorts = parseHostPorts(s?.hostPorts ?? 'none');
  } catch {}
  return { hostPorts, lan: s?.lan !== false, mode: mode() };
}
function put(next: Partial<Pick<NetworkState, 'hostPorts' | 'lan'>>): NetworkState {
  if (!own) throw new NetworkError('not ready', 503);
  const cur = get();
  const s: NetworkState = { hostPorts: next.hostPorts !== undefined ? parseHostPorts(next.hostPorts) : cur.hostPorts, lan: next.lan !== undefined ? next.lan : cur.lan, mode: mode() };
  own.write('network.json', s);
  return s;
}
const restartNeeded = (s = get()) => inContainer() && !applied(s);
const resultOf = (s: NetworkState) => (restartNeeded(s) ? { restart: true, note: 'Kriya One restarts to apply it (Settings → Devices → Network → Restart now)' } : {});

export function view() {
  const s = get();
  const b = boot();
  const sp = servicePorts();
  return {
    ...s,
    boot: b,
    servicePorts: sp,
    // A service added in Models & services whose port the running firewall doesn't open yet needs the restart too.
    restart: restartNeeded(s) || (inContainer() && sp.length > 0 && !applied({ hostPorts: sp.join(','), lan: s.lan }, b)),
    note: s.mode === 'host' ? 'host network: the assistant can reach this machine and the LAN like any program you run' : 'bridge: the LAN is reachable; this machine is closed except the ports you open here',
    disk: disk.view(),
  };
}

// ---------------------------------------------------------------- registry (item 8) and HTTP

registerOneSetting({
  key: 'network.hostPorts',
  category: 'devices',
  title: 'This machine (the host): which of its ports the assistant may reach',
  shape: 'none | all | "22,11434,8000-8010"',
  approval: 'ask',
  get: () => get().hostPorts,
  set: (v) => resultOf(put({ hostPorts: parseHostPorts(v) })),
});
registerOneSetting({
  key: 'network.lan',
  category: 'devices',
  title: 'The local network (other machines on the LAN and the tailnet)',
  shape: 'on | off',
  approval: 'ask',
  get: () => (get().lan ? 'on' : 'off'),
  set: (v) => {
    const s = String(v).toLowerCase();
    if (!['on', 'off', 'true', 'false'].includes(s)) throw new NetworkError('on or off');
    return resultOf(put({ lan: s === 'on' || s === 'true' }));
  },
});

/** The host ports the services in Settings → Models & services open (one.ts: the registry's firewall.json), shown on the card. */
let servicePorts: () => string[] = () => [];
export function init(o: Own, services?: () => string[]) {
  own = o;
  if (services) servicePorts = services;
  disk.init(o);
}

/** /api/one/network*, after one.ts's sign-in and panel-token checks. True when handled. */
export async function route(req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, ctx: Ctx): Promise<boolean> {
  try {
    if (p === '/api/one/network' && method === 'GET') return ctx.json(res, 200, view()), true;
    if (p === '/api/one/network' && method === 'POST') {
      const b = await ctx.readJson(req);
      if (b.lan !== undefined && typeof b.lan !== 'boolean') throw new NetworkError('lan: true or false');
      put({ ...(b.hostPorts !== undefined ? { hostPorts: b.hostPorts } : {}), ...(b.lan !== undefined ? { lan: b.lan } : {}) });
      return ctx.json(res, 200, view()), true;
    }
    if (p === '/api/one/network/probe' && method === 'POST') {
      const { host, port } = parseTarget((await ctx.readJson(req)).target);
      const ip = await resolveTarget(host);
      return ctx.json(res, 200, { target: `${host}:${port}`, ip, ...(await connect(ip, port)) }), true;
    }
    if (p === '/api/one/network/disk' && method === 'POST') return ctx.json(res, 200, await disk.check(true)), true;
    return false;
  } catch (e) {
    if (e instanceof NetworkError) return ctx.json(res, e.status, { error: e.message }), true;
    throw e;
  }
}
