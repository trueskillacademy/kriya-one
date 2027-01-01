import crypto from 'node:crypto';
import type http from 'node:http';
import os from 'node:os';
import { oneHostLink, type OneHostLink, type OneMachine } from './onehostlink.ts';
import { bareIp, fromThisMachine, isLoopback } from './onethismachine.ts';
import { NewAppError } from './osnewapprules.ts';
import { compileProblem } from './osswift.ts';

// REMOTENATIVE1, "Add New App" when Kriya runs on another computer than the one people look from: an app for the Mac in
// front of them. This file knows which Mac that is, and talks to it (host/macapp.go has the other end and decides there
// what it accepts). osnewapp.ts makes the app, as every other one.
//
//   - elsewhere() only decides whether the question "Where should it run?" is shown. It allows nothing.
//   - Which joined Mac the page is on is proven: a one-time secret goes from the page through Kriya's own program on that
//     Mac, and comes back with the Mac's key (POST /host/here). All sign-ins share one cookie, so the proof belongs to the
//     page's own panel token. Kept in memory only.

/** What a Mac's Kriya Host must speak (host/macapp.go macAppProto). */
const PROTO = 1;
const SECRET_MS = 60_000;
const PROOF_MS = 24 * 3600_000;

const ownAddresses = () => new Set(Object.values(os.networkInterfaces()).flatMap((l) => (l ?? []).map((a) => a.address)));

/** Does the person look from another computer than the one Kriya runs on? Not clear: no, and nothing changes for them. */
export function elsewhere(req: Pick<http.IncomingMessage, 'headers'> & { socket: { remoteAddress?: string } }, own = ownAddresses()): boolean {
  if (fromThisMachine(req).local) return false;
  const direct = bareIp(req.socket.remoteAddress ?? '');
  const through = isLoopback(direct) ? bareIp(String(req.headers['x-forwarded-for'] ?? '').split(',')[0]!.trim()) : ''; // tailscale serve, a proxy
  const ip = (through || direct).replace(/%.*$/, '');
  return !!ip && !isLoopback(ip) && !own.has(ip);
}

// ---------------------------------------------------------------- which Mac

const hash = (s: string) => crypto.createHash('sha256').update(s).digest('base64url');
const secrets = new Map<string, { page: string; until: number }>();
const proofs = new Map<string, { machine: string; until: number }>();
const tidy = (m: Map<string, { until: number }>) => {
  for (const [k, v] of m) if (v.until < Date.now() || m.size > 500) m.delete(k);
};

/** A secret for this page, good once and for a minute. */
export function secretFor(panel: string): string {
  tidy(secrets);
  const s = crypto.randomBytes(32).toString('base64url');
  secrets.set(hash(s), { page: hash(panel), until: Date.now() + SECRET_MS });
  return s;
}
/** From /host/here, after the machine's key was checked. False: no such secret, or too late. */
export function proven(machine: string, secret: unknown): boolean {
  const k = typeof secret === 'string' ? hash(secret) : '';
  const s = secrets.get(k);
  secrets.delete(k);
  if (!s || s.until < Date.now()) return false;
  tidy(proofs);
  proofs.set(s.page, { machine, until: Date.now() + PROOF_MS });
  return true;
}
/** The joined machine this page is on, or null: not proven, or removed since. */
export function machineOf(panel: string, link = oneHostLink()): OneMachine | null {
  const p = panel ? proofs.get(hash(panel)) : undefined;
  return (p && p.until > Date.now() && link?.machines().find((m) => m.id === p.machine && !m.revokedAt)) || null;
}
export const _reset = () => (secrets.clear(), proofs.clear());

export interface Apps {
  v: number;
  shell: boolean;
  swift: 'ready' | 'none' | 'old';
  minimum: string;
}
export function appsOf(m: OneMachine | null | undefined): Apps | null {
  const a = m?.caps?.apps as Apps | undefined;
  return a && m?.info?.os === 'darwin' && a.v >= PROTO ? a : null;
}
/**
 * For the page. none: which Mac this is, is not known · off: known, not connected now · old: its Kriya part is too old ·
 * ready: what it can build.
 */
export function macView(m: OneMachine | null, link = oneHostLink()) {
  if (!m || (m.info?.os && m.info.os !== 'darwin')) return { state: 'none' as const };
  const a = appsOf(m);
  if (!link?.online(m.id)) return { state: 'off' as const, name: m.label };
  return a ? { state: 'ready' as const, name: m.label, web: a.shell, swift: a.swift } : { state: 'old' as const, name: m.label };
}

// ---------------------------------------------------------------- what goes there

/** The Mac sleeps or has no network: what was to be done is done when it is back. */
export const AWAY = 'away';
const away = (name: string) => new NewAppError(503, AWAY, `${name} is asleep or not connected.`);

const WORDS: Record<string, (app: string, mac: string) => [status: number, text: string]> = {
  name_taken: (app, mac) => [409, `There is already a program called ${app} on ${mac}. Kriya leaves it alone. Give the app another name.`],
  running: (app, mac) => [409, `${mac} could not replace ${app}. Close it there, then try again.`],
  no_swift: (_a, mac) => [409, `This app needs Apple’s tools on ${mac}: Xcode from the App Store, or the smaller Command Line Tools from developer.apple.com/download/all. Then try again.`],
  swift_old: (_a, mac) => [409, `Apps in Swift need macOS 12 or newer on ${mac}.`],
  no_shell: (_a, mac) => [409, `Apps from web pages can’t be made for ${mac} yet: it has an Intel processor.`],
  not_ours: (_a, mac) => [409, `${mac} did not accept the app: it expects another version of Kriya’s ready-made window. Update Kriya on both computers, then try again.`],
  refused: (_a, mac) => [409, `You said no on ${mac}, so nothing was built.`],
  no_answer: (_a, mac) => [409, `${mac} asked whether it may build the app, and nobody answered. Try again and press “Build it” there.`],
  no_write: (_a, mac) => [409, `Kriya may not write to the Applications folder of your home on ${mac}.`],
  gone: (app, mac) => [410, `${app} was moved or deleted on ${mac}.`],
  open: (app, mac) => [409, `${app} did not open on ${mac}. Open it from the Applications folder in your home.`],
  signing: (_a, mac) => [500, `${mac} could not sign the finished app. Try again. If it stays like this, the Command Line Tools from Apple may be missing.`],
};
function wrong(r: { code?: unknown; error?: unknown }, app: string, mac: string): NewAppError {
  const code = String(r.code ?? '');
  const text = String(r.error ?? '').slice(0, 200_000);
  if (code === 'compile') return compileProblem(text);
  if (code === 'late') return new NewAppError(422, 'compile', 'It took longer than 5 minutes to compile. Split long expressions and views into smaller ones.');
  if (code === 'files') return new NewAppError(422, 'files', `${mac} did not accept the app’s files: ${text.slice(0, 200)}`);
  const w = Object.hasOwn(WORDS, code) ? WORDS[code]!(app, mac) : null;
  if (!w) console.error(`newapp: ${mac}: ${code} ${text.slice(0, 300)}`);
  return new NewAppError(w?.[0] ?? 500, code || 'mac', w?.[1] ?? `It did not work on ${mac}. Try again.`);
}

export interface Target {
  id: string;
  name: string;
}
function linked(to: Target, link = oneHostLink()): OneHostLink {
  const m = link?.machines().find((x) => x.id === to.id);
  if (!link || !m || m.revokedAt) throw new NewAppError(410, 'removed', `${to.name} is not set up in Kriya any more. Make the app again on the Mac you want it on.`);
  if (!link.online(to.id)) throw away(to.name);
  if (!appsOf(m)) throw new NewAppError(409, 'old_host', `Kriya’s part on ${to.name} is from an older version. It is updated by itself soon; then try again.`);
  return link;
}
async function ask(to: Target, app: string, args: Record<string, unknown>, ms: number): Promise<{ note?: string }> {
  let r: any;
  try {
    r = await linked(to).call(to.id, 'app', args, ms);
  } catch (e) {
    if (e instanceof NewAppError) throw e;
    // The connection ended meanwhile. The Mac either finished (the same again does no harm) or has nothing of it.
    if (!oneHostLink()?.online(to.id) || (e as { status?: number }).status === 503) throw away(to.name);
    console.error(`newapp: ${to.name}:`, (e as Error).message);
    throw new NewAppError(502, 'mac', `${to.name} did not finish it. Try again.`);
  }
  if (r?.ok !== true) throw wrong(r ?? {}, app, to.name);
  return r;
}

/** `folder` holds the laid-out .app and, for Swift, its sources in src/. Nothing else is told to the Mac. */
export async function put(to: Target, a: { id: string; file: string; kind: 'web' | 'swift'; folder: string; open: boolean }) {
  const link = linked(to);
  if (!link.give) throw away(to.name);
  const app = a.file.replace(/\.app$/, '');
  // The question on the Mac may stand for ten minutes, compiling may take five for each copy of Apple's tools.
  return await link.give(to.id, a.folder, (at) => ask(to, app, { action: 'put', id: a.id, name: a.file, kind: a.kind, path: at, open: a.open }, 30 * 60_000));
}
export const open = (to: Target, id: string, file: string) => ask(to, file.replace(/\.app$/, ''), { action: 'open', id, name: file }, 40_000);
export const isOnline = (to: Target) => !!oneHostLink()?.online(to.id);
const target = (to: Target) => appsOf(oneHostLink()?.machines().find((m) => m.id === to.id && !m.revokedAt));
export const canSwift = (to: Target) => target(to)?.swift === 'ready';
export const macMinimum = (to: Target) => target(to)?.minimum ?? '14.0';
