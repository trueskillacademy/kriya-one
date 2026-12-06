import fs from 'node:fs';
import path from 'node:path';
import { paths } from './config.ts';
import { JAIL_DIR } from './jail.ts';
import { registerOneSetting } from './onesettingsreg.ts';

// JAIL-NET (0.4.14): the hosts the command jail lets commands reach besides its built-in list (docker/jail/policy.json).
// - Every ENABLED service in Settings → Models & services, of any kind, exactly its host:port (an IP address or
//   host.docker.internal too): a command can call the speech server or the local model the user saved, nothing else on
//   that machine or the LAN.
// - "Extra hosts commands may reach" (Settings → Security & logins → Command jail): the user's own list; the assistant
//   changes it only with the user's approval (settings_change security.jail.extraHosts).
// The server writes them to state/jail-net.json, its own file (0644: the jail reads it as the agent user, state/ is
// sticky so nobody else replaces it); kriya-jail reads it at every command (jail/policy.go readNetFile), so a change
// applies to the next command, with no restart. The container's KRIYA_JAIL_HOSTS still works: the jail adds it itself.

type Svc = { id: string; kind: string; label: string; url: string; typed?: string; enabled: boolean };
type Deps = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void; services: () => Svc[] };
type Saved = { version: 1; extraHosts: string[] };

const OWN = 'jail.json';
const MAX = 100;
let deps: Deps | null = null;
let extra: string[] = [];

export const netFile = () => path.join(paths.state, 'jail-net.json');

const LOOPBACK = (h: string) => h === 'localhost' || h.endsWith('.localhost') || /^127\./.test(h) || h === '0.0.0.0';
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const NAME = /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** Each enabled service's host:port (the scheme's port when none is typed); never loopback or IPv6 (the jail refuses those). */
export function serviceHosts(list: Svc[]): string[] {
  const out = new Set<string>();
  for (const s of list) {
    if (!s.enabled) continue;
    let u: URL;
    try {
      u = new URL(s.url);
    } catch {
      continue;
    }
    const h = u.hostname.toLowerCase();
    if (!h || h.startsWith('[') || LOOPBACK(h)) continue;
    out.add(`${h}:${u.port || (u.protocol === 'https:' ? '443' : '80')}`);
  }
  return [...out];
}

/** One extra host as people type it: host, host:port, *.domain, an IPv4 address with or without its port. */
function checkHost(raw: string): string {
  const x = raw.trim().toLowerCase();
  const bad = () => new Error(`not an extra host: "${raw.trim().slice(0, 80)}" (a host, host:port, *.domain or an IPv4 address, e.g. 192.168.1.15:8197; this machine’s own loopback is never allowed)`);
  const m = /^([^:]+)(?::(\d{1,5}))?$/.exec(x);
  if (!m) throw bad();
  const [, h, port] = m;
  if (port && (Number(port) < 1 || Number(port) > 65535)) throw bad();
  if (LOOPBACK(h!)) throw bad();
  const ip = /^[\d.]+$/.test(h!);
  if (ip ? !IPV4.test(h!) : !NAME.test(h!) || h!.length > 253) throw bad();
  if (h!.startsWith('*.') && !h!.slice(2).includes('.')) throw bad(); // *.com: a whole top-level domain, no
  return port ? `${h}:${port}` : h!;
}

/** The field's text (commas or lines) or a list → the clean list; throws with a message for people on a bad entry. */
export function parseExtraHosts(v: unknown): string[] {
  const items = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,\n]/) : null;
  if (!items || items.some((x) => typeof x !== 'string')) throw new Error('extra hosts: a list of hosts, or one text with commas or one per line');
  const out = [...new Set((items as string[]).map((x) => x.trim()).filter(Boolean).map(checkHost))];
  if (out.length > MAX) throw new Error(`extra hosts: at most ${MAX}`);
  return out;
}

/** The list kriya-jail reads (services first, then the extra hosts). */
export function hosts(): string[] {
  return [...new Set([...serviceHosts(deps?.services() ?? []), ...extra])];
}

/** Write state/jail-net.json now (a service changed, the extra hosts changed, boot). */
export function refresh() {
  try {
    fs.mkdirSync(paths.state, { recursive: true });
    const f = netFile();
    const tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, hosts: hosts() }, null, 2) + '\n', { mode: 0o644 });
    fs.chmodSync(tmp, 0o644);
    fs.renameSync(tmp, f);
  } catch (e) {
    console.error(`kriya-one: the command jail's list (${netFile()}) was not written: ${(e as Error).message}`);
  }
}

export function setExtraHosts(v: unknown): string[] {
  const list = parseExtraHosts(v);
  extra = list;
  deps?.write(OWN, { version: 1, extraHosts: list } satisfies Saved);
  refresh();
  return list;
}

/** The built-in list the jail ships with (its policy file, root's, in the image). */
function builtIn(): string[] {
  for (const f of [process.env.KRIYA_JAIL_POLICY, path.join(JAIL_DIR, 'policy.json'), path.join(import.meta.dirname, '..', 'docker', 'jail', 'policy.json')]) {
    if (!f) continue;
    try {
      const p = JSON.parse(fs.readFileSync(f, 'utf8')) as { net?: { hosts?: unknown } };
      if (Array.isArray(p.net?.hosts)) return p.net.hosts.filter((x): x is string => typeof x === 'string');
    } catch {
      /* next */
    }
  }
  return [];
}

/** The Command jail card: the effective allow-list for commands, by where each part comes from. */
export function view() {
  const svcs = (deps?.services() ?? []).filter((s) => s.enabled);
  const services = serviceHosts(svcs).map((host) => {
    const s = svcs.find((x) => serviceHosts([x])[0] === host)!;
    return { host, label: s.label, kind: s.kind, id: s.id };
  });
  return {
    full: process.env.KRIYA_JAIL_NET === 'full',
    builtIn: builtIn(),
    env: (process.env.KRIYA_JAIL_HOSTS ?? '').split(',').map((x) => x.trim()).filter(Boolean),
    services,
    extra: [...extra],
  };
}

export function init(x: Deps) {
  deps = x;
  const saved = x.read<Saved>(OWN);
  try {
    extra = saved && Array.isArray(saved.extraHosts) ? parseExtraHosts(saved.extraHosts) : [];
  } catch {
    extra = [];
  }
  registerOneSetting({
    key: 'security.jail.extraHosts',
    category: 'security',
    title: 'Command jail: extra hosts commands may reach (the services in Models & services are allowed already)',
    shape: 'a list of host, host:port, *.domain or IPv4[:port], e.g. ["192.168.1.15:8197", "*.corp.example"] ([] for none)',
    approval: 'ask',
    get: () => [...extra],
    set: (v) => (setExtraHosts(v), { note: 'applies to the next command' }),
  });
  refresh();
}
