import crypto from 'node:crypto';
import { deskConnectedCount } from './desk.ts';
import { deliverIncident } from './deskincident.ts';

// Kriya One (KRIYA_MODE=one) and Kriya Desktop (gap 2): what the launchpad did for a desk PC, here in the agent.
//   - Pairing: Kriya One settings → Kriya Desktop → "Pair Kriya Desktop" makes a one-time code (10 min) and a link
//     kriya://pair?server=<this address>&code=<code>. Kriya Desktop opens /one/pair?code=… once in its window: the code
//     signs that window in (the panel cookie, as the password does) and lands on the panel. The password on the
//     sign-in page works as well; the code is for a PC where nobody wants to type it.
//   - Health (item 106): Kriya Desktop's main process POSTs /api/desk-health (as to the launchpad): the latest summary
//     is kept per host (in memory), shown in the settings and in desktop_link's list, and each new incident goes to
//     the inbox (deskincident.ts).
// The state is in memory only: a restart forgets codes (make a new one) and health (Kriya Desktop reports every minute).

const CODE_TTL_MS = 10 * 60_000;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I
const ATTEMPTS_PER_MIN = 20;

let code: { value: string; until: number } | null = null;
let attempts: number[] = [];
let now = () => Date.now();
/** Tests only. */
export const _setNow = (f: () => number) => void (now = f);
export const _reset = () => void ((code = null), (attempts = []), health.clear(), incidentsSeen.clear());

/** A new pairing code (the old one stops working): XXXX-XXXX. */
export function newCode(): { code: string; expiresAt: string } {
  const bytes = crypto.randomBytes(8);
  const raw = Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('');
  code = { value: raw, until: now() + CODE_TTL_MS };
  return { code: `${raw.slice(0, 4)}-${raw.slice(4)}`, expiresAt: new Date(code.until).toISOString() };
}

/** The code from /one/pair: right, in time, and not used before (one use). Too many tries a minute: refused. */
export function claim(input: unknown): 'ok' | 'bad' | 'expired' | 'slow_down' {
  const t = now();
  attempts = attempts.filter((a) => t - a < 60_000);
  if (attempts.length >= ATTEMPTS_PER_MIN) return 'slow_down';
  attempts.push(t);
  const want = String(input ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!code || want.length !== code.value.length) return 'bad';
  if (!crypto.timingSafeEqual(Buffer.from(want), Buffer.from(code.value))) return 'bad';
  if (t > code.until) return (code = null), 'expired';
  code = null;
  return 'ok';
}

/** The address Kriya Desktop should use: the one this browser reached us on (Host header), http unless forwarded. */
export function serverAddress(headers: Record<string, string | string[] | undefined>): string {
  const host = String(headers['x-forwarded-host'] ?? headers.host ?? 'localhost').split(',')[0]!.trim();
  const proto = String(headers['x-forwarded-proto'] ?? 'http').split(',')[0]!.trim() === 'https' ? 'https' : 'http';
  return `${proto}://${/^[\w.:[\]-]{1,255}$/.test(host) ? host : 'localhost'}/`;
}

export function pairingLink(server: string, c: string, name?: string): string {
  const q = new URLSearchParams({ server, code: c });
  if (name) q.set('name', name);
  return `kriya://pair?${q.toString()}`;
}

// ---- health (the launchpad's deskhealth.ts, cut down to one person and no machine registry) ----

const str = (v: unknown, n: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n) : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
const HOST = /^[\w.-]{1,64}$/;
const STALE_MS = 3 * 60_000;

type Entry = { host: string; os: string; version: string; at: number; health: Record<string, unknown> | null; incidents: { id: string; at: string; line: string }[] };
const health = new Map<string, Entry>();
const incidentsSeen = new Set<string>();

function cleanHealth(h: any): Record<string, unknown> | null {
  if (!h || typeof h !== 'object') return null;
  const rec = h.recovery && typeof h.recovery === 'object' ? { state: str(h.recovery.state, 20) } : null;
  return { at: str(h.at, 40), version: str(h.version, 20), uptimeS: num(h.uptimeS), rendererMB: num(h.rendererMB), totalMB: num(h.totalMB), cpu: num(h.cpu), dom: num(h.dom), lagMs: num(h.lagMs), state: str(h.state, 20), recovery: rec };
}

/** POST /api/desk-health from Kriya Desktop (signed in with the panel cookie). */
export function report(b: any): { ok: true; incidents: { id: string; inbox_id: string | null }[] } {
  const host = str(b?.host, 64);
  if (!HOST.test(host)) throw Object.assign(new Error('host: a hostname'), { status: 400 });
  const key = host.toLowerCase();
  const e: Entry = health.get(key) ?? { host, os: '', version: '', at: 0, health: null, incidents: [] };
  Object.assign(e, { host, os: str(b?.os, 20), version: str(b?.version, 20), at: now() });
  const h = cleanHealth(b?.health);
  if (h) e.health = h;
  const out: { id: string; inbox_id: string | null }[] = [];
  for (const raw of Array.isArray(b?.incidents) ? b.incidents.slice(0, 20) : []) {
    const id = str(raw?.id, 100);
    if (!/^[\w.:-]{4,100}$/.test(id) || incidentsSeen.has(id)) continue;
    incidentsSeen.add(id);
    if (incidentsSeen.size > 500) incidentsSeen.delete(incidentsSeen.values().next().value!);
    const kind = str(raw.kind, 30).toLowerCase().replace(/[^a-z-]/g, '') || 'incident';
    const line = str(raw.line, 400) || `${kind}${raw.outcome ? `, ${str(raw.outcome, 120)}` : ''}`;
    e.incidents = [...e.incidents, { id, at: str(raw.at, 40), line }].slice(-5);
    const text = `[kriya-desktop incident · ${host}] ${line.replace(/^\[kriya-desktop incident · [^\]]*\]\s*/, '')}\n\nKriya Desktop ${e.version} on ${host} (${e.os}). The snapshot is on that machine in ~/.local/state/kriya-desktop/incidents/${id}/.${raw.debug === true ? ' This one was forced with the debug flag (a test).' : ''}`;
    const r = deliverIncident({ id, machine: host, kind: kind.length >= 2 ? kind : 'incident', text });
    out.push({ id, inbox_id: r.inbox_id });
  }
  health.set(key, e);
  return { ok: true, incidents: out };
}

const short = (e: Entry) => ({ up: now() - e.at < STALE_MS, at: new Date(e.at).toISOString(), version: e.version, os: e.os, rendererMB: (e.health?.rendererMB as number) ?? null, state: (e.health?.state as string) ?? null, recovery: ((e.health?.recovery as any)?.state as string) ?? null, lastIncidents: e.incidents.slice(-3).reverse().map((i) => `${i.at.slice(0, 16)} ${i.line}`) });

/** For desktop_link's list: Kriya Desktop's health on the machine with this hostname. */
export function healthFor(hostname: string | null | undefined) {
  const e = hostname ? health.get(hostname.toLowerCase()) : undefined;
  return e ? short(e) : null;
}

/** For the settings page: is a Kriya Desktop connected now (its panel's desk stream), and what it last reported. */
export function view() {
  return { connected: deskConnectedCount() > 0, desktops: [...health.values()].map((e) => ({ host: e.host, ...short(e) })), code: code && now() < code.until ? { expiresAt: new Date(code.until).toISOString() } : null };
}
