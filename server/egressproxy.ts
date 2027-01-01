import dns from 'node:dns/promises';
import http from 'node:http';
import net from 'node:net';

// S6 · Native egress control: a small loopback HTTP / CONNECT proxy for guarded worker shells and engines.
//
// The rule: no cloud metadata, no LAN, the web open (NETOPEN). Without root there
// is no per-process firewall without root, so guarded commands get HTTP_PROXY / HTTPS_PROXY / ALL_PROXY pointing here
// (nativeguard.ts guardedEnv). Every request is resolved first and refused when ANY resolved address is:
//   - cloud metadata / link-local (169.254.0.0/16, fe80::/10, fd00:ec2::254, metadata.google.internal …), always;
//   - private LAN (RFC1918, CGNAT 100.64/10, ULA fc00::/7) unless LAN access is allowed (KRIYA_EGRESS_LAN=allow);
//   - loopback / unspecified, except the ports Kriya itself allows (the panel API);
//   - not on the allowlist, when one is set (KRIYA_EGRESS_ALLOW=host,*.example.com: deny by default).
// The connection then goes to the address that was checked (no second lookup: no DNS-rebinding window).
//
// Honest limit: this covers proxy-aware clients (curl, git, npm, pip, Node/Python HTTP libraries, the engines). A
// program that ignores *_PROXY and opens raw sockets is not stopped by it; Settings → Security says so.

export interface EgressPolicy {
  allowLan: boolean;
  /** Hostname patterns (exact or *.suffix). Empty: the public internet is open (NETOPEN). */
  allow: string[];
  /** Loopback ports that stay reachable (the panel API). */
  loopbackPorts: number[];
}

export interface EgressDecision {
  ok: boolean;
  reason: string;
  address?: string;
  /** All of them, each checked. */
  addresses?: string[];
}

const METADATA_HOSTS = new Set(['metadata.google.internal', 'metadata.goog', 'metadata', 'instance-data', 'instance-data.ec2.internal', 'metadata.azure.com']);

function ipv4ToInt(ip: string): number {
  return ip.split('.').reduce((a, o) => (a << 8) + Number(o), 0) >>> 0;
}
function inV4(ip: string, cidr: string): boolean {
  const [base, bits] = cidr.split('/') as [string, string];
  const mask = Number(bits) === 0 ? 0 : (~0 << (32 - Number(bits))) >>> 0;
  return (ipv4ToInt(ip) & mask) === (ipv4ToInt(base) & mask);
}

export type AddressClass = 'metadata' | 'loopback' | 'private' | 'unspecified' | 'public';

/** An IPv6 address as its eight numbers, however it is written (long, short, with an IPv4 tail, with a %zone). */
function ipv6Groups(ip: string): number[] {
  const [head = '', tail] = new URL(`http://[${ip.replace(/%.*$/, '')}]`).hostname.slice(1, -1).split('::');
  const nums = (s: string) => (s ? s.split(':').map((g) => parseInt(g, 16)) : []);
  const [h, t] = [nums(head), nums(tail ?? '')];
  return [...h, ...Array<number>(8 - h.length - t.length).fill(0), ...t];
}

/** The IPv4 address an IPv6 one stands for: mapped (::ffff:), translated (64:ff9b::, ::ffff:0:), 6to4 (2002::) or the old ::a.b.c.d. */
function ipv4Within(g: number[]): string {
  const v4 = (hi: number, lo: number) => [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');
  const start = g.slice(0, 6).map((n) => n.toString(16)).join(':');
  if (['0:0:0:0:0:ffff', '0:0:0:0:ffff:0', '64:ff9b:0:0:0:0'].includes(start)) return v4(g[6]!, g[7]!);
  if (start === '0:0:0:0:0:0' && g[6]) return v4(g[6]!, g[7]!);
  return g[0] === 0x2002 ? v4(g[1]!, g[2]!) : '';
}

/** What kind of address this is, for the egress rules, however it is written. IPv6 that stands for an IPv4 is judged as that. */
export function classifyAddress(addr: string): AddressClass {
  let ip = addr.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const g = net.isIPv6(ip) ? ipv6Groups(ip) : null;
  if (g) ip = ipv4Within(g) || ip;
  if (net.isIPv4(ip)) {
    if (inV4(ip, '169.254.0.0/16') || ip === '100.100.100.200') return 'metadata';
    if (inV4(ip, '127.0.0.0/8')) return 'loopback';
    if (inV4(ip, '0.0.0.0/8')) return 'unspecified';
    if (inV4(ip, '10.0.0.0/8') || inV4(ip, '172.16.0.0/12') || inV4(ip, '192.168.0.0/16') || inV4(ip, '100.64.0.0/10') || inV4(ip, '198.18.0.0/15')) return 'private';
    if (inV4(ip, '224.0.0.0/4') || inV4(ip, '240.0.0.0/4')) return 'private';
    return 'public';
  }
  if (g) {
    const first = g[0]!;
    if (g.slice(0, 7).every((n) => n === 0)) return g[7] === 1 ? 'loopback' : 'unspecified'; // ::1, ::, and the unused rest
    if (g.map((n) => n.toString(16)).join(':') === 'fd00:ec2:0:0:0:0:0:254') return 'metadata';
    if ((first & 0xffc0) === 0xfe80) return 'metadata'; // fe80::/10 link-local
    if ((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfec0) return 'private'; // fc00::/7 ULA, and the old fec0::/10
    if (first === 0x64 && g[1] === 0xff9b) return 'private'; // 64:ff9b:1::/48: a network's own translation
    if (first >= 0xff00) return 'private'; // multicast
    return 'public';
  }
  return 'public';
}

function hostAllowed(host: string, allow: string[]): boolean {
  if (!allow.length) return true;
  const h = host.toLowerCase().replace(/\.$/, '');
  return allow.some((p) => {
    const q = p.trim().toLowerCase();
    if (!q) return false;
    if (q.startsWith('*.')) return h.endsWith(q.slice(1)) || h === q.slice(2);
    return h === q;
  });
}

/** Decide one destination (pure; given its resolved addresses). */
export function decideEgress(host: string, port: number, addresses: string[], policy: EgressPolicy): EgressDecision {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (METADATA_HOSTS.has(h)) return { ok: false, reason: `cloud metadata host ${h} is blocked` };
  if (!addresses.length) return { ok: false, reason: `${h} did not resolve` };
  for (const a of addresses) {
    const c = classifyAddress(a);
    if (c === 'metadata') return { ok: false, reason: `${a} is a cloud-metadata / link-local address: blocked` };
    if (c === 'unspecified') return { ok: false, reason: `${a} is not a valid destination` };
    if (c === 'loopback' && !policy.loopbackPorts.includes(port)) return { ok: false, reason: `loopback ${a}:${port} is not reachable from a guarded worker` };
    if (c === 'private' && !policy.allowLan) return { ok: false, reason: `${a} is on the local network (LAN access is off)` };
  }
  const isIp = net.isIP(h) !== 0;
  if (!isIp && !hostAllowed(h, policy.allow)) return { ok: false, reason: `${h} is not on the egress allowlist` };
  if (isIp && policy.allow.length && classifyAddress(h) === 'public') return { ok: false, reason: `${h}: raw IP destinations are not on the egress allowlist` };
  return { ok: true, reason: '', address: addresses[0], addresses };
}

export function egressPolicyFromEnv(env: NodeJS.ProcessEnv = process.env, panelPort?: number): EgressPolicy {
  const ports = (env.KRIYA_EGRESS_LOOPBACK_PORTS || '').split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0 && n < 65536);
  if (panelPort) ports.push(panelPort);
  return {
    allowLan: env.KRIYA_EGRESS_LAN === 'allow',
    allow: (env.KRIYA_EGRESS_ALLOW || '').split(',').map((s) => s.trim()).filter(Boolean),
    loopbackPorts: [...new Set(ports)],
  };
}

/**
 * Connect to one of the addresses that were just checked, in turn: on a network whose IPv6 doesn't work, the first one
 * (IPv6) never answers. The name is not looked up again, so nothing unchecked can come in between.
 */
const checkedOnly = (d: EgressDecision) => ({
  // Never a kept-open connection: those are shared by name, so it could lead to an address of an earlier check.
  agent: false as const,
  autoSelectFamily: true,
  autoSelectFamilyAttemptTimeout: 1000,
  lookup: ((_host, o, cb) => {
    const all = (d.addresses ?? []).map((address) => ({ address, family: net.isIP(address) }));
    if (o.all) cb(null, all);
    else cb(null, all[0]!.address, all[0]!.family);
  }) as net.LookupFunction,
});

export type Resolver = (host: string) => Promise<string[]>;
const defaultResolver: Resolver = async (host) => {
  if (net.isIP(host.replace(/^\[|\]$/g, ''))) return [host.replace(/^\[|\]$/g, '')];
  const rs = await dns.lookup(host, { all: true, verbatim: true });
  return rs.map((r) => r.address);
};

export interface EgressProxy {
  server: http.Server;
  port: number;
  url: string;
  close(): Promise<void>;
  /** Refusals so far (newest last, bounded) for Settings → Security. */
  refusals: { at: number; host: string; port: number; reason: string }[];
}

function splitHostPort(s: string, defPort: number): { host: string; port: number } {
  const m = s.match(/^\[([^\]]+)\](?::(\d+))?$/) || s.match(/^([^:]+)(?::(\d+))?$/);
  if (!m) return { host: s, port: defPort };
  return { host: m[1]!, port: m[2] ? Number(m[2]) : defPort };
}

/** Start the loopback egress proxy (127.0.0.1, ephemeral port unless given). */
export async function startEgressProxy(policy: EgressPolicy, opts: { port?: number; resolver?: Resolver; log?: (line: string) => void } = {}): Promise<EgressProxy> {
  const resolve = opts.resolver ?? defaultResolver;
  const refusals: EgressProxy['refusals'] = [];
  const refuse = (host: string, port: number, reason: string) => {
    refusals.push({ at: Date.now(), host, port, reason });
    if (refusals.length > 200) refusals.splice(0, refusals.length - 200);
    opts.log?.(`egress refused ${host}:${port}: ${reason}`);
  };
  const check = async (host: string, port: number): Promise<EgressDecision> => {
    let addrs: string[] = [];
    try {
      addrs = await resolve(host);
    } catch (e) {
      return { ok: false, reason: `${host}: ${(e as Error).message}` };
    }
    return decideEgress(host, port, addrs, policy);
  };

  const server = http.createServer(async (req, res) => {
    // Plain-HTTP forward proxy: absolute-form request line.
    let target: URL;
    try {
      target = new URL(req.url || '');
      if (target.protocol !== 'http:') throw new Error('only http:// is forwarded (https goes through CONNECT)');
    } catch (e) {
      res.writeHead(400, { 'content-type': 'text/plain' }).end(`kriya egress proxy: ${(e as Error).message}\n`);
      return;
    }
    const port = Number(target.port || 80);
    const host = target.hostname.replace(/^\[|\]$/g, '');
    const d = await check(host, port);
    if (!d.ok) {
      refuse(host, port, d.reason);
      res.writeHead(403, { 'content-type': 'text/plain', 'x-kriya-egress': 'blocked' }).end(`kriya egress proxy: blocked: ${d.reason}\n`);
      return;
    }
    const headers = { ...req.headers };
    delete headers['proxy-connection'];
    delete headers['proxy-authorization'];
    const up = http.request({ host, ...checkedOnly(d), port, method: req.method, path: `${target.pathname}${target.search}`, headers, servername: host } as http.RequestOptions, (r) => {
      res.writeHead(r.statusCode || 502, r.headers);
      r.pipe(res);
    });
    up.on('error', (e) => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
      res.end(`kriya egress proxy: ${e.message}\n`);
    });
    req.pipe(up);
  });

  const tunnels = new Set<net.Socket>();
  server.on('connect', async (req: http.IncomingMessage, sock: net.Socket, head: Buffer) => {
    const { host, port } = splitHostPort(req.url || '', 443);
    sock.on('error', () => {});
    tunnels.add(sock);
    sock.on('close', () => tunnels.delete(sock));
    const d = await check(host, port);
    if (!d.ok) {
      refuse(host, port, d.reason);
      sock.end(`HTTP/1.1 403 Forbidden\r\nX-Kriya-Egress: blocked\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nkriya egress proxy: blocked: ${d.reason}\n`);
      return;
    }
    const up = net.connect({ port, host, ...checkedOnly(d) }, () => {
      sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) up.write(head);
      up.pipe(sock);
      sock.pipe(up);
    });
    up.on('error', (e) => {
      if (sock.writable) sock.end(`HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n${e.message}\n`);
    });
    sock.on('close', () => up.destroy());
  });

  await new Promise<void>((r, j) => {
    server.once('error', j);
    server.listen(opts.port ?? 0, '127.0.0.1', () => r());
  });
  const port = (server.address() as net.AddressInfo).port;
  return {
    server,
    port,
    url: `http://127.0.0.1:${port}`,
    refusals,
    close: () =>
      new Promise<void>((r) => {
        server.close(() => r());
        server.closeAllConnections();
        for (const t of tunnels) t.destroy();
      }),
  };
}

// ---------------------------------------------------------------- the server's one proxy (native mode)

let running: EgressProxy | null = null;
let startError = '';

/** Start the native egress proxy once (main.ts, native only) and publish its URL for guard plans. */
export async function ensureEgressProxy(panelPort: number, env: NodeJS.ProcessEnv = process.env): Promise<EgressProxy | null> {
  if (running) return running;
  if (env.KRIYA_EGRESS_PROXY === 'off') return null;
  try {
    running = await startEgressProxy(egressPolicyFromEnv(env, panelPort), { log: (l) => console.log(`kriya-one: ${l}`) });
    process.env.KRIYA_EGRESS_PROXY_URL = running.url;
    startError = '';
  } catch (e) {
    startError = (e as Error).message;
    console.error(`kriya-one: egress proxy did not start: ${startError}`);
  }
  return running;
}

export async function stopEgressProxy(): Promise<void> {
  const r = running;
  running = null;
  delete process.env.KRIYA_EGRESS_PROXY_URL;
  if (r) await r.close();
}

export interface EgressStatus {
  on: boolean;
  url: string;
  allowLan: boolean;
  allowlist: string[];
  refused: number;
  reason: string;
}

export function egressStatus(env: NodeJS.ProcessEnv = process.env): EgressStatus {
  const p = egressPolicyFromEnv(env);
  return {
    on: !!running,
    url: running?.url ?? '',
    allowLan: p.allowLan,
    allowlist: p.allow,
    refused: running?.refusals.length ?? 0,
    reason: running
      ? `Guarded commands go through ${running.url}: cloud metadata${p.allowLan ? '' : ', the LAN'} and other local services are blocked${p.allow.length ? '; only allowlisted sites are reachable' : ''} (proxy-aware programs)`
      : env.KRIYA_EGRESS_PROXY === 'off'
        ? 'turned off (KRIYA_EGRESS_PROXY=off)'
        : startError || 'not started',
  };
}

/** Proxy env for a guarded process (empty when the proxy is not running). */
export function egressEnv(url: string | undefined = process.env.KRIYA_EGRESS_PROXY_URL, noProxyExtra: string[] = []): Record<string, string> {
  if (!url) return {};
  // Loopback stays direct only for the hosts named here (the panel API); everything else goes through the proxy.
  const noProxy = [...new Set(noProxyExtra.filter(Boolean))].join(',');
  return {
    HTTP_PROXY: url,
    HTTPS_PROXY: url,
    ALL_PROXY: url,
    http_proxy: url,
    https_proxy: url,
    all_proxy: url,
    NO_PROXY: noProxy,
    no_proxy: noProxy,
    KRIYA_EGRESS_PROXY_URL: url,
  };
}
