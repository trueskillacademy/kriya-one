// Kriya One's first run without a setup code on the machine it runs on (0.4.8): a request from this machine goes
// straight to "Choose a password"; one from another device (LAN, Tailscale) still needs the setup code the
// installer prints, so nobody else on the network can claim an instance before its owner does.
//
// What the server sees of "this machine" depends on how the request reaches it:
//   no container, or --network host  the browser's own address: 127.0.0.1 / ::1 only.
//   Docker's bridge (the default)    never loopback (that is a process inside the container, e.g. the agent's: it
//                                    could otherwise claim a first run it caused by moving the settings away), but
//                                    the published port's proxy: on Linux the bridge's gateway (docker-proxy), with
//                                    Docker Desktop or colima on a Mac (or Windows) its VM's address. Neither tells
//                                    this machine from another device, so the installer binds the port to 127.0.0.1
//                                    (its default) and says so (KRIYA_ONE_BIND): then only this machine can reach the
//                                    port at all. A sibling container on the instance's own network is not this
//                                    machine (its address is on the container's subnet, not the gateway).
// Always: the Host header names localhost (a DNS-rebinding page names its own host), and no proxy put its headers
// on (tailscale serve or a reverse proxy in front forwards other devices from 127.0.0.1).
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';

const PROXY_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded', 'x-real-ip', 'tailscale-user-login', 'via', 'cf-connecting-ip'];

/** The bare address: IPv4-mapped IPv6 (::ffff:172.18.0.1) as IPv4. */
export const bareIp = (a: string) => a.replace(/^::ffff:(?=\d+\.)/i, '');
export const isLoopback = (a: string) => /^127\./.test(bareIp(a)) || bareIp(a) === '::1';

/** The Host header's name, without the port: localhost, 127.0.0.1 or [::1] counts. */
export function localHostHeader(host: string | undefined): boolean {
  const h = String(host ?? '').toLowerCase().trim();
  const name = h.startsWith('[') ? h.slice(0, h.indexOf(']') + 1) : h.replace(/:\d+$/, '');
  return name === 'localhost' || name === '127.0.0.1' || name === '[::1]';
}

const ip4 = (a: string) => a.split('.').reduce((n, x) => n * 256 + Number(x), 0);
/** Is this IPv4 address on one of these networks (os.networkInterfaces' address and netmask)? */
export function onSubnet(addr: string, nets: { address: string; netmask: string; family: string | number; internal?: boolean }[]): boolean {
  const a = bareIp(addr);
  if (!/^\d+(\.\d+){3}$/.test(a)) return false;
  return nets.some((n) => (n.family === 'IPv4' || n.family === 4) && !n.internal && (ip4(a) & ip4(n.netmask)) >>> 0 === (ip4(n.address) & ip4(n.netmask)) >>> 0);
}

/** The container's default gateway (the Docker bridge's address), from /proc/net/route. */
export function defaultGateway(routes = (() => { try { return fs.readFileSync('/proc/net/route', 'utf8'); } catch { return ''; } })()): string {
  for (const line of routes.split('\n').slice(1)) {
    const f = line.trim().split(/\s+/);
    if (f[1] === '00000000' && f[2] && f[2] !== '00000000') {
      const g = f[2];
      return [6, 4, 2, 0].map((i) => parseInt(g.slice(i, i + 2), 16)).join('.');
    }
  }
  return '';
}

export type Where = {
  /** KRIYA_ONE_CONTAINER=1 */
  container: boolean;
  /** KRIYA_ONE_NETWORK: bridge (default) or host */
  network: string;
  /** KRIYA_ONE_BIND: the host address the installer published the port on ('' when it didn't say) */
  bind: string;
  gateway: string;
  nets: { address: string; netmask: string; family: string | number; internal?: boolean }[];
};

export function where(env = process.env): Where {
  const nets = Object.values(os.networkInterfaces()).flat().filter((n): n is os.NetworkInterfaceInfo => !!n);
  return { container: env.KRIYA_RUNTIME !== 'native' && env.KRIYA_ONE_CONTAINER === '1', network: env.KRIYA_RUNTIME === 'native' ? 'host' : env.KRIYA_ONE_NETWORK || 'bridge', bind: (env.KRIYA_ONE_BIND ?? '').trim(), gateway: defaultGateway(), nets };
}

export type Verdict = { local: boolean; why: string };

/** Does this request come from the machine Kriya One runs on? (the setup code is skipped only then) */
export function fromThisMachine(req: Pick<http.IncomingMessage, 'headers'> & { socket: { remoteAddress?: string } }, w: Where = where()): Verdict {
  const remote = bareIp(req.socket.remoteAddress ?? '');
  const proxied = PROXY_HEADERS.find((h) => req.headers[h] !== undefined);
  if (proxied) return { local: false, why: `through a proxy (${proxied})` };
  if (!localHostHeader(req.headers.host)) return { local: false, why: `addressed as ${String(req.headers.host ?? '(no Host)')}` };
  const bridged = w.container && w.network !== 'host';
  if (isLoopback(remote)) return bridged ? { local: false, why: `from inside the container (${remote})` } : { local: true, why: `loopback (${remote})` };
  if (!bridged) return { local: false, why: `from ${remote}` };
  if (!isLoopback(w.bind)) return { local: false, why: w.bind ? `the port is open on ${w.bind}, so ${remote} may be another device` : `from ${remote} (the installer didn't say the port is on 127.0.0.1)` };
  if (remote !== w.gateway && onSubnet(remote, w.nets)) return { local: false, why: `from ${remote}, another container on this network` };
  return { local: true, why: `the port is on ${w.bind} only (via ${remote})` };
}
