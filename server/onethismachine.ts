// Kriya One's first run without a setup code on the computer it runs on (0.4.8): a request from this computer goes
// straight to "Choose a password"; one from another device (LAN, Tailscale) still needs the setup code Kriya prints,
// so nobody else on the network can claim an instance before its owner does.
//
// Kriya runs on this computer (native only), so "this computer" is the browser's own address: 127.0.0.1 / ::1 only.
// Always: the Host header names localhost (a DNS-rebinding page names its own host), and no proxy put its headers
// on (tailscale serve or a reverse proxy in front forwards other devices from 127.0.0.1).
import type http from 'node:http';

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

export type Where = {
  /** KRIYA_ONE_BIND: the address the panel listens on ('' when not set) */
  bind: string;
};

export function where(env = process.env): Where {
  return { bind: (env.KRIYA_ONE_BIND ?? '').trim() };
}

export type Verdict = { local: boolean; why: string };

/** Does this request come from the machine Kriya One runs on? (the setup code is skipped only then) */
export function fromThisMachine(req: Pick<http.IncomingMessage, 'headers'> & { socket: { remoteAddress?: string } }, w: Where = where()): Verdict {
  const remote = bareIp(req.socket.remoteAddress ?? '');
  const proxied = PROXY_HEADERS.find((h) => req.headers[h] !== undefined);
  if (proxied) return { local: false, why: `through a proxy (${proxied})` };
  if (!localHostHeader(req.headers.host)) return { local: false, why: `addressed as ${String(req.headers.host ?? '(no Host)')}` };
  void w;
  if (isLoopback(remote)) return { local: true, why: `loopback (${remote})` };
  return { local: false, why: `from ${remote}` };
}
