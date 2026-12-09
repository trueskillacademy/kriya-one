import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import * as qr from './qr.ts';
import { instance } from './brand.ts';
import { oneHostLink } from './onehostlink.ts';
import { trustedOwner } from './ownfile.ts';

// Kriya One over HTTPS for other devices (phones, other computers): the microphone and the installable app need a
// secure context, which localhost already is, so "off" (localhost only) stays the default. Kriya One settings →
// Settings → Devices → Open Kriya from other devices picks one of (the launchpad's secure access, launchpad/server/secure.ts, for one assistant):
//   tailscale  `tailscale serve` on the host: https://<machine>.<tailnet>.ts.net:<port + 10000>, the tailnet only
//   domain     Caddy with a publicly trusted certificate for *.<sub>.<domain> by a DNS-01 challenge through the DNS
//              provider's API (Cloudflare); the name points at this machine's private address
//   local      Caddy's own certificate authority (tls internal) for a LAN name or IP; each device trusts its root
//              once, from the public Trust page (/trust: download, QR code, per-OS steps, a self-check)
// The container can't run tailscale or Caddy: deploy/one/reach.sh does, on the host (`reach.sh https on`). For the
// Caddy modes this server writes the Caddyfile in $UPA_HOME/.one/https (0600: it may hold the DNS token), and reach.sh
// runs Caddy as this server's uid with that folder as /kriya, so Caddy's local CA and its root key stay in the server's
// own folder: neither the Claude sessions nor anyone else on the host can read the key or swap the root the Trust page
// hands out. The upstreams in the Caddyfile are {$KRIYA_PANEL}/{$KRIYA_CANVAS}, set by reach.sh (Caddy runs on the
// host network). Ports: the panel's port P → https P+10000, its canvas P+100 → https P+10100, the Trust page http
// P+10001.

export const MODES = ['off', 'tailscale', 'domain', 'local'] as const;
export type Mode = (typeof MODES)[number];
export type State = { mode: Mode; host: string; provider: 'cloudflare'; email: string; updatedAt: string | null };
type Own = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void; dir: () => string };

export class HttpsError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const OFF: State = { mode: 'off', host: '', provider: 'cloudflare', email: '', updatedAt: null };
const HTTPS_OFFSET = Number(process.env.KRIYA_ONE_HTTPS_OFFSET ?? 10000);
let own: Own | null = null;

export const init = (o: Own) => void (own = o);
export const load = (): State => {
  const s = own?.read<State>('https.json');
  return s && MODES.includes(s.mode) ? { ...OFF, ...s } : OFF;
};
const token = () => own?.read<{ token?: string }>('https.secret.json')?.token ?? '';
export const caddyDir = () => path.join(own!.dir(), 'https');
export const pkiDir = () => path.join(caddyDir(), 'data', 'caddy', 'pki', 'authorities', 'local');

/** The panel's port on the host: KRIYA_ONE_PORT (install.sh 0.4.2+), else the port of KRIYA_ONE_URL (the host-local
 *  address, which older installs set), default 8810. Never the public URL (KRIYA_ONE_PUBLIC_URL): its port is the
 *  HTTPS one. */
export function hostPort(): number {
  const n = Number(process.env.KRIYA_ONE_PORT);
  if (Number.isInteger(n) && n > 0 && n < 65536) return n;
  try {
    const u = new URL(process.env.KRIYA_ONE_URL || 'http://localhost:8810');
    return Number(u.port) || 8810;
  } catch {
    return 8810;
  }
}

type Report = { tailscale?: { host?: string; port?: number; error?: string; at?: string }; caddy?: { ok?: boolean; error?: string; at?: string } };
const report = (): Report => own?.read<Report>('reach-host.json') ?? {};

/** The HTTPS port tailscale serve uses for the panel, as reach.sh reported it (it picks a free pair when P+10000 or
 *  P+10100 is served for something else), else P+10000. The canvas is always that + 100. */
function tailscalePort(p: number, r = report()): number {
  const t = Number(r.tailscale?.port);
  return Number.isInteger(t) && t > 1024 && t < 65436 ? t : p + HTTPS_OFFSET;
}
export const ports = (p = hostPort(), mode: Mode = load().mode) => {
  const https = mode === 'tailscale' ? tailscalePort(p) : p + HTTPS_OFFSET;
  return { panel: p, canvas: p + 100, https, canvasHttps: https + 100, trust: p + HTTPS_OFFSET + 1 };
};

/** The host devices use, once known: the one set here, or (tailscale) the machine's tailnet name from reach.sh. */
export function linkHost(s = load(), r = report()): string | null {
  if (s.mode === 'tailscale') return r.tailscale?.host && /^[a-z0-9.-]+\.ts\.net$/i.test(r.tailscale.host) ? r.tailscale.host.toLowerCase() : null;
  return s.mode !== 'off' && s.host ? s.host : null;
}
const at = (host: string, port: number) => `https://${host}${port === 443 ? '' : `:${port}`}`;
/** The HTTPS address of the panel, or ''. */
export const panelUrl = (s = load()) => {
  const h = linkHost(s);
  return h ? at(h, ports(hostPort(), s.mode).https) : '';
};
/** The address other devices use for this Kriya One: KRIYA_ONE_PUBLIC_URL when the installer was given one, else the
 *  HTTPS address once known, else the host-local one (KRIYA_ONE_URL). For links in mails and the setup line. */
export function publicUrl(): string {
  const set = (process.env.KRIYA_ONE_PUBLIC_URL ?? '').trim().replace(/\/+$/, '');
  if (/^https?:\/\/[\w.:[\]-]+$/.test(set)) return set;
  return panelUrl() || localUrl();
}
/** This machine's own address of the panel (http://localhost:PORT). */
export const localUrl = () => (process.env.KRIYA_ONE_URL || `http://localhost:${hostPort()}`).replace(/\/+$/, '');
export const trustUrl = (s = load()) => (s.mode === 'local' && s.host ? `http://${s.host}:${ports().trust}/trust` : '');

// ---------------------------------------------------------------- validation (as secure.ts)

const LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?';
const HOSTNAME_RE = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})*$`);
const TOKEN_RE = /^[A-Za-z0-9._~+/=:-]{8,512}$/;
const CF_TOKEN_RE = /^(?:[A-Za-z0-9_-]{35,50}|cf(?:ut|at)_[A-Za-z0-9_-]{32,256})$/;
const EMAIL_RE = /^[^\s@"{}\\]{1,64}@[A-Za-z0-9.-]{1,190}$/;

export function checkHost(raw: unknown, mode: Mode): string {
  const host = String(raw ?? '').trim().toLowerCase().replace(/\.$/, '');
  if (!host) throw new HttpsError('enter the address other devices use for this machine (a LAN name or IP)');
  if (net.isIP(host)) {
    if (mode === 'domain') throw new HttpsError('a domain certificate needs a name, not an IP address');
    if (net.isIPv6(host)) throw new HttpsError('use an IPv4 address or a name');
    return host;
  }
  if (!HOSTNAME_RE.test(host) || /^\d+(\.\d+)*$/.test(host)) throw new HttpsError(`${host} isn't a valid hostname`);
  if (mode === 'domain' && host.split('.').length < 3) throw new HttpsError('use a name under a subdomain, e.g. kriya.office.example.com (the certificate is *.office.example.com)');
  return host;
}

/** The settings from a POST body on top of the saved ones; the token only when given ('' removes it). */
export function validate(b: any, prev = load(), prevToken = token()): { state: State; token: string } {
  const mode = String(b?.mode ?? prev.mode) as Mode;
  if (!MODES.includes(mode)) throw new HttpsError(`mode is one of ${MODES.join(', ')}`);
  const state: State = { ...prev, mode, updatedAt: new Date().toISOString() };
  let tok = prevToken;
  if (mode === 'off' || mode === 'tailscale') return { state: { ...state, host: mode === 'tailscale' ? '' : prev.host }, token: tok };
  state.host = checkHost(b?.host ?? prev.host, mode);
  if (mode === 'domain') {
    state.provider = 'cloudflare';
    state.email = String(b?.email ?? prev.email ?? '').trim();
    if (state.email && !EMAIL_RE.test(state.email)) throw new HttpsError('that email address looks wrong');
    if (b?.token !== undefined) tok = String(b.token).trim();
    if (!tok) throw new HttpsError('paste a Cloudflare API token (it only needs Zone → DNS → Edit for the domain)');
    if (!TOKEN_RE.test(tok) || !CF_TOKEN_RE.test(tok)) throw new HttpsError('that is not a Cloudflare API token (create one under My Profile → API Tokens, not the Global API Key)');
  }
  return { state, token: tok };
}

/** The zone a domain-mode name lives in, for the Cloudflare check: kriya.office.example.com → example.com. */
export const zoneOf = (host: string) => host.split('.').slice(-2).join('.');

/**
 * Ask Cloudflare whether the token works and can see the zone, before Caddy tries (and fails quietly). The API base
 * is KRIYA_ONE_CLOUDFLARE_API in tests (a fake provider). Returns null when fine, else what's wrong.
 */
export async function checkCloudflare(host: string, tok: string, base = process.env.KRIYA_ONE_CLOUDFLARE_API || 'https://api.cloudflare.com/client/v4'): Promise<string | null> {
  const get = async (p: string) => {
    const r = await fetch(base + p, { headers: { authorization: `Bearer ${tok}` }, signal: AbortSignal.timeout(15_000) });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  try {
    const v = await get('/user/tokens/verify');
    if (v.status === 401 || v.status === 403 || !v.body?.success) return 'Cloudflare refused the token (check it, and that it is an API token, not the Global API Key)';
    if (v.body?.result?.status && v.body.result.status !== 'active') return `the token is ${v.body.result.status} at Cloudflare`;
    const zone = zoneOf(host);
    const z = await get(`/zones?name=${encodeURIComponent(zone)}`);
    if (!z.body?.success || !Array.isArray(z.body.result) || !z.body.result.length) return `the token can't see the zone ${zone} (give it Zone → DNS → Edit for ${zone})`;
    return null;
  } catch (e) {
    return `Cloudflare is not reachable from here (${(e as { cause?: { code?: string } }).cause?.code ?? (e as Error).name})`;
  }
}

// ---------------------------------------------------------------- Caddyfile

const q = (s: string) => `"${s.replace(/["\\]/g, '')}"`;

/** The Caddyfile for a state (pure). */
export function caddyfile(s: State, tok: string, p = ports()): string {
  const head = ['# Written by Kriya One (settings → Open Kriya from other devices); edits here are overwritten.', '# Caddy reloads it on change (caddy run --watch). Upstreams: {$KRIYA_PANEL}, {$KRIYA_CANVAS} (deploy/one/reach.sh).'];
  if ((s.mode !== 'local' && s.mode !== 'domain') || !s.host) {
    return [...head, '{', '\tadmin off', '}', `http://:${p.trust} {`, '\trespond "HTTPS for other devices is off in Kriya One settings." 503', '}', ''].join('\n');
  }
  const ip = !!net.isIP(s.host);
  const domain = s.mode === 'domain';
  const name = domain ? `*.${s.host.split('.').slice(1).join('.')}` : s.host;
  const g = ['{', '\tadmin off', '\tauto_https disable_redirects', '\tskip_install_trust', '\tservers {', '\t\tprotocols h1 h2', '\t}'];
  if (ip) g.push(`\tdefault_sni ${s.host}`);
  if (domain && s.email) g.push(`\temail ${s.email}`);
  if (!domain) g.push('\tpki {', '\t\tca local {', '\t\t\tname "Kriya One"', `\t\t\troot_cn ${q(`Kriya One Root CA (${s.host})`)}`, '\t\t\tintermediate_cn "Kriya One Intermediate CA"', '\t\t}', '\t}');
  g.push('}');
  const tls = domain ? ['(kriya_tls) {', '\ttls {', `\t\tdns cloudflare ${q(tok)}`, '\t\tresolvers 1.1.1.1 8.8.8.8', '\t}', '}'] : ['(kriya_tls) {', '\ttls internal', '}'];
  // The panel and its canvas origin side by side (the panel finds the canvas at its own port + 100).
  const site = (port: number, up: string, label: string) => [`# ${label}`, `https://${name}:${port} {`, '\timport kriya_tls', `\treverse_proxy ${up}`, '}'];
  return [
    ...head,
    ...g,
    '',
    ...tls,
    '',
    ...site(p.https, `{$KRIYA_PANEL:127.0.0.1:${p.panel}}`, 'the panel'),
    '',
    ...site(p.canvasHttps, `{$KRIYA_CANVAS:127.0.0.1:${p.canvas}}`, 'its canvas origin'),
    '',
    // Plain HTTP: the Trust page (a device can't use HTTPS before it trusts the CA); everything else goes to HTTPS.
    `http://:${p.trust} {`,
    '\t@trust path /trust /trust/*',
    '\thandle @trust {',
    `\t\treverse_proxy {$KRIYA_PANEL:127.0.0.1:${p.panel}}`,
    '\t}',
    '\thandle {',
    `\t\tredir ${at(s.host, p.https)}{uri}`,
    '\t}',
    '}',
    '',
  ].join('\n');
}

/** Write the Caddyfile (0600) when it changed; the folder 0700. Caddy (reach.sh) picks it up. */
export function sync(s = load(), tok = token()) {
  const dir = caddyDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  const text = caddyfile(s, tok);
  const f = path.join(dir, 'Caddyfile');
  try {
    if (fs.readFileSync(f, 'utf8') === text) return false;
  } catch {}
  const tmp = path.join(dir, '.Caddyfile.tmp');
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, f);
  return true;
}

export async function save(b: unknown) {
  const { state, token: tok } = validate(b);
  if (state.mode === 'domain' && (b as any)?.check !== false) {
    const why = await checkCloudflare(state.host, tok);
    if (why) throw new HttpsError(why);
  }
  own!.write('https.json', state);
  own!.write('https.secret.json', tok ? { token: tok } : {});
  sync(state, tok);
  return state;
}

// ---------------------------------------------------------------- the root certificate and the view

export function rootPem(): string | null {
  try {
    const f = path.join(pkiDir(), 'root.crt');
    // Caddy writes it as this server's uid (reach.sh runs it so); anything else isn't ours to hand out.
    if (!trustedOwner(fs.lstatSync(f)) || !fs.lstatSync(f).isFile()) return null;
    const pem = fs.readFileSync(f, 'utf8');
    return pem.includes('BEGIN CERTIFICATE') ? pem : null;
  } catch {
    return null;
  }
}

export function rootInfo(pem = rootPem()) {
  if (!pem) return null;
  const c = new crypto.X509Certificate(pem);
  return { subject: c.subject.replace(/\n/g, ', '), fingerprint256: c.fingerprint256, validTo: new Date(c.validTo).toISOString(), der: c.raw };
}

export const ADMIN_DNS_URL = 'https://login.tailscale.com/admin/dns';
export const TAILSCALE_DOWNLOAD_URL = 'https://tailscale.com/download';
const PORTAL_INSTALL_SH = 'https://getkriya.in/install.sh';

/** The one real command a user can paste on the host (with this instance's own name, never a repo path). */
export function hostCommand(s = load(), name = instance().name): string {
  const httpsArg =
    s.mode === 'tailscale'
      ? 'tailscale'
      : s.mode === 'local'
        ? (s.host ? `local:${s.host}` : 'local')
        : s.mode === 'domain'
          ? 'domain'
          : 'off';
  return `curl -fsSL ${PORTAL_INSTALL_SH} | sh -s -- --name ${name} --https ${httpsArg}`;
}

function writeHostReport(key: 'tailscale' | 'caddy', value: Record<string, unknown> | null) {
  const all: Record<string, unknown> = { ...(own?.read<Record<string, unknown>>('reach-host.json') ?? {}) };
  if (value === null) delete all[key];
  else all[key] = { ...value, at: new Date().toISOString() };
  own!.write('reach-host.json', all);
}

/** A Tailscale MagicDNS name (machine.tailnet.ts.net), lower case; else ''. */
export function tsName(v: unknown): string {
  const n = typeof v === 'string' ? v.trim().toLowerCase().replace(/\.$/, '') : '';
  return n.length <= 253 && /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*\.ts\.net$/.test(n) ? n : '';
}

function isLocalMachine(info: Record<string, unknown> | null | undefined): boolean {
  const u = typeof info?.url === 'string' ? info.url : '';
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(u);
}

export function hostMachinesView() {
  const link = oneHostLink();
  if (!link) return [];
  return link
    .machines()
    .filter((m) => !m.revokedAt)
    .map((m) => ({
      id: m.id,
      label: m.label,
      os: typeof m.info?.os === 'string' ? m.info.os : '',
      online: link.online(m.id),
      local: isLocalMachine(m.info),
    }))
    .sort((a, b) => Number(b.online) - Number(a.online) || Number(b.local) - Number(a.local));
}

export type PhoneAccessResult = {
  ok: boolean;
  state: 'on' | 'off' | 'ready' | 'no_host' | 'host_outdated' | 'no_cli' | 'not_running' | 'needs_https_certs' | 'needs_operator' | 'port_busy' | 'error';
  instanceName: string;
  machine?: { id: string; label: string };
  dnsName?: string;
  httpsPort?: number;
  url?: string;
  magicDns?: boolean;
  certDomains?: string[];
  adminUrl: string;
  downloadUrl: string;
  command: string;
  error?: string;
};

/**
 * Turn Tailscale phone access on/off or check its host status via Kriya Host (`tsserve` op, no Terminal).
 * Reuses the exact same port-picking and tailnet-HTTPS rules as deploy/one/reach.sh.
 */
export async function phoneAccess(action: 'check' | 'on' | 'off', opts: { machineId?: string } = {}): Promise<PhoneAccessResult> {
  const name = instance().name;
  const cmd = hostCommand({ ...load(), mode: 'tailscale' }, name);
  const base = { instanceName: name, adminUrl: ADMIN_DNS_URL, downloadUrl: TAILSCALE_DOWNLOAD_URL, command: cmd };
  const link = oneHostLink();
  const list = hostMachinesView();
  // Only Kriya Host on the machine Kriya One runs on (dev.5 review): another joined machine would publish its own
  // 127.0.0.1 ports on the tailnet, and its name would become Kriya One's address and QR code.
  const here = list.filter((m) => m.online && m.local);
  const chosen = opts.machineId ? here.find((m) => m.id === opts.machineId) : here[0];
  if (!link || !chosen) {
    return { ...base, ok: false, state: 'no_host' };
  }
  const machine = { id: chosen.id, label: chosen.label };
  const savedPort = Number(report().tailscale?.port);
  const args: Record<string, unknown> = {
    action: action === 'off' ? 'phone_off' : action === 'check' ? 'phone_status' : 'phone_on',
    port: hostPort(),
    ...(Number.isInteger(savedPort) && savedPort > 1024 && savedPort < 65436 ? { httpsPort: savedPort } : {}),
  };
  let r: any;
  try {
    r = await link.call(chosen.id, 'tsserve', args, 35_000);
  } catch (e) {
    const msg = (e as Error).message || String(e);
    if (/unknown serve action|unknown call/i.test(msg)) {
      return { ...base, ok: false, state: 'host_outdated', machine, error: msg };
    }
    return { ...base, ok: false, state: 'error', machine, error: msg };
  }
  const st = typeof r?.state === 'string' ? r.state : (r?.ok ? (action === 'off' ? 'off' : 'on') : 'error');
  // The name must be a Tailscale one before it becomes Kriya One's address and QR code (dev.5 review).
  if (r && typeof r.dnsName === 'string' && !tsName(r.dnsName)) {
    return { ...base, ok: false, state: 'error', machine, error: 'Kriya Host reported an address that isn’t a Tailscale name (*.ts.net): nothing was changed.' };
  }
  if (action === 'on' && r?.ok === true && typeof r.dnsName === 'string' && typeof r.httpsPort === 'number') {
    const next: State = { ...load(), mode: 'tailscale', host: '', updatedAt: new Date().toISOString() };
    own!.write('https.json', next);
    sync(next, token());
    writeHostReport('tailscale', { host: r.dnsName.toLowerCase(), port: r.httpsPort });
    return { ...base, ok: true, state: 'on', machine, dnsName: r.dnsName.toLowerCase(), httpsPort: r.httpsPort, url: panelUrl(next) || r.url };
  }
  if (action === 'off' && r?.ok === true) {
    const next: State = { ...load(), mode: 'off', updatedAt: new Date().toISOString() };
    own!.write('https.json', next);
    sync(next, token());
    writeHostReport('tailscale', null);
    return { ...base, ok: true, state: 'off', machine };
  }
  if (action === 'check' && r?.ok === true && r?.serving && typeof r.dnsName === 'string' && typeof r.httpsPort === 'number') {
    if (load().mode === 'tailscale') writeHostReport('tailscale', { host: r.dnsName.toLowerCase(), port: r.httpsPort });
    return { ...base, ok: true, state: 'on', machine, dnsName: r.dnsName.toLowerCase(), httpsPort: r.httpsPort, url: r.url || at(r.dnsName.toLowerCase(), r.httpsPort) };
  }
  return {
    ...base,
    ok: r?.ok === true,
    state: st,
    machine,
    ...(typeof r?.dnsName === 'string' ? { dnsName: r.dnsName } : {}),
    ...(typeof r?.httpsPort === 'number' ? { httpsPort: r.httpsPort } : {}),
    ...(typeof r?.url === 'string' ? { url: r.url } : {}),
    ...(typeof r?.magicDns === 'boolean' ? { magicDns: r.magicDns } : {}),
    ...(Array.isArray(r?.certDomains) ? { certDomains: r.certDomains } : {}),
    ...(typeof r?.error === 'string' && r.error ? { error: r.error } : {}),
  };
}

export function view() {
  const s = load();
  const r = report();
  const root = s.mode === 'local' ? rootInfo() : null;
  const p = ports();
  const name = instance().name;
  const hostMachines = hostMachinesView();
  return {
    mode: s.mode,
    host: s.host,
    email: s.email,
    provider: s.provider,
    tokenSet: !!token(),
    url: panelUrl(s) || null,
    trustUrl: trustUrl(s) || null,
    ports: p,
    root: root && { subject: root.subject, fingerprint256: root.fingerprint256, validTo: root.validTo },
    host_report: { tailscale: r.tailscale ?? null, caddy: r.caddy ?? null },
    instanceName: name,
    adminUrl: ADMIN_DNS_URL,
    downloadUrl: TAILSCALE_DOWNLOAD_URL,
    hostMachines,
    canTurnOn: hostMachines.some((m) => m.online && m.local),
    command: hostCommand(s, name),
    tailscaleCommand: hostCommand({ ...s, mode: 'tailscale' }, name),
  };
}

// ---------------------------------------------------------------- the Trust page (public)

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; connect-src https:";

const send = (res: http.ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

/** /trust, /trust/ca.crt, /trust/ca.der, /trust/check: no session (a device that doesn't trust Kriya One yet). */
export function publicRoute(req: http.IncomingMessage, res: http.ServerResponse, p: string): boolean {
  if (p !== '/trust' && !p.startsWith('/trust/')) return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'GET' }), true;
  const s = load();
  if (p === '/trust/check') {
    // The self-check: fetched over HTTPS from the page; it only loads if this device trusts the certificate.
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
    return res.end(JSON.stringify({ ok: true, mode: s.mode })), true;
  }
  if (s.mode !== 'local' && s.mode !== 'domain') return send(res, 404, { error: 'HTTPS for other devices is off' }), true;
  const pem = s.mode === 'local' ? rootPem() : null;
  if (p === '/trust/ca.crt' || p === '/trust/ca.der') {
    if (!pem) return send(res, 404, { error: `no root certificate yet: run ${hostCommand(s)} on the host` }), true;
    const der = p.endsWith('.der');
    const body = der ? rootInfo(pem)!.der : Buffer.from(pem);
    res.writeHead(200, { 'content-type': 'application/x-x509-ca-cert', 'content-disposition': `attachment; filename="kriya-one-root-ca.${der ? 'cer' : 'crt'}"`, 'content-length': String(body.length), 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
    return res.end(body), true;
  }
  if (p !== '/trust') return send(res, 404, { error: 'not found' }), true;
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'content-security-policy': PAGE_CSP, 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' });
  return res.end(trustPage(s, pem)), true;
}

export function trustPage(s: State, pem: string | null): string {
  const host = esc(s.host);
  const open = esc(panelUrl(s));
  const check = JSON.stringify(`${panelUrl(s)}/trust/check`).replace(/</g, '\\u003c');
  const info = rootInfo(pem);
  const domain = s.mode === 'domain';
  const file = 'kriya-one-root-ca.crt';
  const name = `Kriya One Root CA (${host})`;
  const steps: [string, string, string][] = [
    ['windows', 'Windows', `<ol><li>Download the certificate and open it, then <b>Install Certificate…</b></li><li>Choose <b>Current User</b> (or <b>Local Machine</b> for every user; needs an administrator).</li><li><b>Place all certificates in the following store</b> → Browse → <b>Trusted Root Certification Authorities</b> → OK → Next → Finish, and Yes to the warning (check the fingerprint below first).</li><li>Close and reopen the browser.</li></ol><p>From an administrator prompt instead: <code>certutil -addstore -f Root ${file}</code></p>`],
    ['mac', 'macOS', `<ol><li>Download the certificate and double-click it: Keychain Access adds it.</li><li>Double-click <b>${name}</b>, open <b>Trust</b>, set <b>When using this certificate</b> to <b>Always Trust</b>, close the window and enter your password.</li><li>Reopen the browser.</li></ol><p>From Terminal: <code>sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain ${file}</code></p>`],
    ['linux', 'Linux', `<pre>sudo cp ${file} /usr/local/share/ca-certificates/${file}\nsudo update-ca-certificates</pre><p>Chrome and Chromium keep their own list as well (libnss3-tools):</p><pre>certutil -d sql:$HOME/.pki/nssdb -A -t "C,," -n "Kriya One Root CA" -i ${file}</pre>`],
    ['android', 'Android', `<ol><li>Tap <b>Download certificate</b>.</li><li><b>Settings</b> → <b>Security &amp; privacy</b> → <b>More security settings</b> → <b>Encryption &amp; credentials</b> → <b>Install a certificate</b> → <b>CA certificate</b> (search Settings for "CA certificate" if the words differ).</li><li><b>Install anyway</b>, confirm with the screen lock, and pick <code>${file}</code>.</li><li>Open Kriya One in Chrome.</li></ol>`],
    ['ios', 'iPhone and iPad', `<ol><li>Open this page in <b>Safari</b> and tap <b>Download certificate</b>, then <b>Allow</b>.</li><li><b>Settings</b> → <b>Profile Downloaded</b> → <b>Install</b>.</li><li><b>Settings</b> → <b>General</b> → <b>About</b> → <b>Certificate Trust Settings</b>: turn on <b>${name}</b>.</li></ol>`],
    ['firefox', 'Firefox', `<p>Settings → Privacy &amp; Security → Certificates → <b>View Certificates…</b> → <b>Authorities</b> → <b>Import…</b> → <code>${file}</code>, and tick <b>Trust this CA to identify websites</b>.</p>`],
  ];
  const body = domain
    ? `<p>Kriya One uses a certificate for <b>${esc(`*.${s.host.split('.').slice(1).join('.')}`)}</b> from Let's Encrypt, which every device already trusts: nothing to install.</p>`
    : `<p>Kriya One at <b>${host}</b> uses its own certificate authority, so the microphone, the installable app and the padlock work on your network without a public domain. Each device trusts it once: download the certificate and follow the steps for the device.</p>
${pem ? `<p class="actions"><a class="btn" href="/trust/ca.crt" download="${file}">Download certificate</a> <a class="btn ghost" href="/trust/ca.der" download="kriya-one-root-ca.cer">DER format (.cer)</a></p>
<p class="small">Check before trusting it: <b>${esc(info!.subject)}</b><br>SHA-256 fingerprint <code>${esc(info!.fingerprint256)}</code><br>Kriya One settings → Devices → Open Kriya from other devices shows the same fingerprint: compare the start and the end.</p>` : `<p class="warn">The certificate isn't there yet: on the host, run <code>${esc(hostCommand(s))}</code>.</p>`}
<div class="qr"><div>${qr.svg(trustUrl(s), 200)}</div><p class="small">On a phone: scan to open this page there, then download the certificate.<br><code>${esc(trustUrl(s))}</code></p></div>
${steps.map(([id, title, html]) => `<details data-os="${id}"><summary>${title}</summary>${html}</details>`).join('\n')}
<p class="small">This certificate can sign for any name: install only the one from your own Kriya One, and remove it from devices you give away.</p>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Trust this device · Kriya One</title>
<style>
body{font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;background:#f6f8fc;color:#11151c}
main{max-width:720px;margin:0 auto;padding:24px 18px 48px}h1{font-size:1.5rem;margin:.2em 0 .6em}
.btn{display:inline-block;padding:10px 16px;border-radius:10px;background:#1f5eff;color:#fff;text-decoration:none;font-weight:600;margin:4px 6px 4px 0;border:0;font-size:1rem;cursor:pointer}
.btn.ghost{background:transparent;color:#1f5eff;border:1px solid #1f5eff}.small{font-size:.88rem;color:#4a5260}
code,pre{font:13px ui-monospace,Menlo,Consolas,monospace;background:#eceff5;border-radius:6px;padding:1px 5px;word-break:break-all}pre{padding:10px;white-space:pre-wrap}
details{background:#fff;border:1px solid #dde2ea;border-radius:12px;padding:10px 14px;margin:10px 0}summary{font-weight:600;cursor:pointer}
.qr{display:flex;gap:16px;align-items:center;flex-wrap:wrap;margin:14px 0}.qr svg{border-radius:8px}.check{padding:12px 14px;border-radius:12px;background:#fff;border:1px solid #dde2ea;font-weight:600}
.ok{color:#127a3a}.bad{color:#a11d1d}.warn{color:#8a5a00}
@media (prefers-color-scheme:dark){body{background:#08090c;color:#e8ebf1}details,.check{background:#12151b;border-color:#262b35}code,pre{background:#1b1f27}.small{color:#9aa3b2}.btn.ghost{color:#8fb0ff;border-color:#8fb0ff}}
</style></head><body><main>
<h1>Trust this device</h1>
<p class="check" id="check">Checking whether this device trusts Kriya One…</p>
${body}
<p><a class="btn" href="${open}">Open Kriya One</a> <button class="btn ghost" id="again" type="button">Check again</button></p>
</main><script>
const el = document.getElementById('check');
async function check() {
  el.className = 'check'; el.textContent = 'Checking whether this device trusts Kriya One…';
  try {
    const r = await fetch(${check}, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    el.className = 'check ok'; el.textContent = ${JSON.stringify(`✓ This device trusts Kriya One: ${domain ? 'nothing to install' : 'you are done'}.`)};
  } catch {
    el.className = 'check bad'; el.textContent = ${JSON.stringify(`✗ This device doesn’t trust Kriya One yet (or can’t reach it)${domain ? '' : ': follow the steps below, reopen the browser and check again'}.`)};
  }
}
document.getElementById('again').onclick = check;
check();
const ua = navigator.userAgent, os = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? 'ios' : /Android/.test(ua) ? 'android' : /Windows/.test(ua) ? 'windows' : /Mac OS X/.test(ua) ? 'mac' : /Linux|CrOS/.test(ua) ? 'linux' : '';
for (const d of document.querySelectorAll('details')) if (d.dataset.os === os || (d.dataset.os === 'firefox' && /Firefox[/]/.test(ua))) d.open = true;
</script></body></html>`;
}
