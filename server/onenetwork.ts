import dns from 'node:dns/promises';
import type http from 'node:http';
import net from 'node:net';
import * as disk from './oneinstall.ts';

// Kriya One's network (Settings → Devices → Network). Kriya runs on this computer (native only), so the assistant
// reaches this computer and the local network like any program you run; its commands' outgoing traffic goes through
// the guarded network door (egressproxy.ts, Settings → Safety shield). This card answers "Can Kriya reach…?" (a TCP
// connect to this computer, the LAN or the tailnet, never the internet) and shows the Kriya data folder's disk use.

type Own = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void };
type Ctx = { json: (res: http.ServerResponse, status: number, body: unknown) => void; readJson: (req: http.IncomingMessage, limit?: number) => Promise<any> };

export class NetworkError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

// ---------------------------------------------------------------- pure helpers (tests import these)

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

const HOST_NAMES = new Set(['localhost']);
/** The address the probe connects to, or a refusal: only this machine, the LAN and the tailnet. */
export async function resolveTarget(host: string, lookup: (h: string) => Promise<string[]> = defaultLookup): Promise<string> {
  // An address saved by an older version that named this computer host.docker.internal is this computer (127.0.0.1).
  const h = ['host.docker.internal', 'host.containers.internal', 'gateway.docker.internal'].includes(host) ? '127.0.0.1' : host;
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

/** A TCP connect with a timeout: can this server (and so the assistant, on the same computer) reach it? */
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
    sock.once('error', (e: NodeJS.ErrnoException) => done(false, e.code === 'ECONNREFUSED' ? 'refused (nothing listens there, or a firewall closes it)' : e.code === 'EHOSTUNREACH' || e.code === 'ENETUNREACH' ? 'no route to it' : e.message));
  });
}

// ---------------------------------------------------------------- the view and HTTP

export function view() {
  return {
    mode: 'native' as const,
    note: 'Kriya runs on this computer: the assistant can reach this computer and your local network like any program you run',
    disk: disk.view(),
  };
}

export function init(o: Own) {
  disk.init(o);
}

/** /api/one/network*, after one.ts's sign-in and panel-token checks. True when handled. */
export async function route(req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, ctx: Ctx): Promise<boolean> {
  try {
    if (p === '/api/one/network' && method === 'GET') return ctx.json(res, 200, view()), true;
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
