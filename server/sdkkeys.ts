import crypto from 'node:crypto';

// The Kriya SDK's app keys (docs/sdk/README.md). The owner names an app in Settings → Sign-ins → Connected apps and
// gets its key once: `ksk_<id>_<secret>`. Only the secret's SHA-256 is kept (.one/sdk.json, 0600). A key opens
// /api/sdk/v1/* and nothing else (sdk.ts); it is taken from a header or the first WebSocket message, never an address.
// Whatever is not clearly right is refused.

export type Permission = 'listen' | 'speak' | 'worker';
export const PERMISSIONS: Permission[] = ['listen', 'speak', 'worker'];
export type Code = 'no_key' | 'bad_key' | 'not_allowed' | 'busy' | 'not_ready' | 'bad_request' | 'too_large';
const STATUS: Record<Code, number> = { no_key: 401, bad_key: 401, not_allowed: 403, busy: 429, not_ready: 503, bad_request: 400, too_large: 413 };

/** What an app is told: a code of the contract, and plain words. */
export class SdkError extends Error {
  code: Code;
  status: number;
  constructor(code: Code, message: string) {
    super(message);
    this.code = code;
    this.status = STATUS[code];
  }
}

export interface Choice {
  engine: string;
  model: string;
  effort: string;
  auto: boolean;
}
export interface App {
  id: string;
  name: string;
  permissions: Permission[];
  hash: string;
  created: string;
  lastUsed: string | null;
  /** The engine it chose last. */
  last?: Choice;
}
type Io = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void };

const FILE = 'sdk.json';
const MAX_APPS = 50;
const NAME_MAX = 60;
const KEY = /^ksk_([a-z0-9]{10})_([A-Za-z0-9_-]{43})$/;
const HASH = /^[0-9a-f]{64}$/;

let io: Io | null = null;
let apps: App[] = [];
const removed = new Set<(id: string) => void>();
const written = new Map<string, number>(); // when "last used" last went to disk

const sha = (s: string) => crypto.createHash('sha256').update(s).digest();
const save = () => io?.write(FILE, { apps });

export function init(o: Io) {
  io = o;
  fails.clear();
  written.clear();
  const l = io.read<{ apps?: unknown }>(FILE)?.apps;
  apps = (Array.isArray(l) ? l : []).filter((a): a is App => !!a && typeof a.id === 'string' && typeof a.name === 'string' && typeof a.hash === 'string' && HASH.test(a.hash) && Array.isArray(a.permissions));
  for (const a of apps) a.permissions = PERMISSIONS.filter((p) => a.permissions.includes(p));
}

// ---------------------------------------------------------------- the owner's side

const view = ({ id, name, permissions, created, lastUsed }: App) => ({ id, name, permissions, created, lastUsed });
export const list = () => apps.map(view);
export const get = (id: string): App | null => apps.find((a) => a.id === id) ?? null;

/** A new app and its key: the only time the key is told. */
export function create(b: { name?: unknown; permissions?: unknown } | null) {
  const name = typeof b?.name === 'string' ? b.name.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim() : '';
  if (!name || name.length > NAME_MAX) throw new SdkError('bad_request', `Give the app a name of at most ${NAME_MAX} characters.`);
  const asked = b?.permissions;
  if (!Array.isArray(asked) || !asked.length || asked.some((p) => !PERMISSIONS.includes(p))) throw new SdkError('bad_request', 'Choose what the app may do.');
  if (apps.length >= MAX_APPS) throw new SdkError('bad_request', `There are ${MAX_APPS} apps already. Remove one first.`);
  const id = Array.from({ length: 10 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[crypto.randomInt(36)]).join('');
  const secret = crypto.randomBytes(32).toString('base64url');
  const app: App = { id, name, permissions: PERMISSIONS.filter((p) => asked.includes(p)), hash: sha(secret).toString('hex'), created: new Date().toISOString(), lastUsed: null };
  apps.push(app);
  save();
  return { key: `ksk_${id}_${secret}`, app: view(app) };
}

/** Told when a key is removed: its connections and its worker end now. */
export function onRemoved(f: (id: string) => void) {
  removed.add(f);
  return () => void removed.delete(f);
}
export function remove(id: string): boolean {
  const n = apps.length;
  apps = apps.filter((a) => a.id !== id);
  if (apps.length === n) return false;
  save();
  for (const f of removed) f(id);
  return true;
}

export function setLast(id: string, last: Choice) {
  const a = get(id);
  if (a) (a.last = last), save();
}

// ---------------------------------------------------------------- the app's side

const FAILS = 20;
const WINDOW = 10 * 60_000;
const fails = new Map<string, { first: number; n: number }>();
const NOBODY = sha('nobody');

function wrong(ip: string): never {
  const now = Date.now();
  let f = fails.get(ip);
  if (!f || now - f.first > WINDOW) {
    fails.delete(ip);
    fails.set(ip, (f = { first: now, n: 0 }));
    if (fails.size > 5000) fails.delete(fails.keys().next().value!);
  }
  if (++f.n > FAILS) throw new SdkError('busy', 'Too many wrong keys from here. Try again in a few minutes.');
  throw new SdkError('bad_key', 'Kriya does not know this key. Make a new one in Kriya’s Settings, under Connected apps.');
}

/**
 * The app a key belongs to; throws no_key, bad_key or busy. A right key is taken even from an address with many wrong
 * tries: with 32 random bytes nothing is guessed, and no other program can lock a good app out.
 */
export function check(key: unknown, ip: string): App {
  if (typeof key !== 'string' || !key) throw new SdkError('no_key', 'This needs an app key. Make one in Kriya’s Settings, under Connected apps.');
  const m = key.length < 100 && !/\s/.test(key) ? KEY.exec(key) : null;
  const app = m ? get(m[1]!) : null;
  const same = crypto.timingSafeEqual(sha(m?.[2] ?? ''), app ? Buffer.from(app.hash, 'hex') : NOBODY);
  if (!app || !same) wrong(ip);
  const now = Date.now();
  app.lastUsed = new Date(now).toISOString();
  if (now - (written.get(app.id) ?? 0) > 60_000) written.set(app.id, now), save();
  return app;
}

export function need(app: App, p: Permission) {
  if (!app.permissions.includes(p)) throw new SdkError('not_allowed', `“${app.name}” may not ${{ listen: 'turn speech into text', speak: 'speak', worker: 'use an AI worker' }[p]}. Make a new key that allows it in Kriya’s Settings, under Connected apps.`);
}
