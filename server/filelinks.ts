// Stable download links for one file (batch 9, item 61). Since item 56 a canvas page reaches /files only under its
// canvas token (canvasorigin.ts), so a link copied from it died with the token (30 minutes idle, a day at most). A file
// link instead is:
// - on the PANEL's origin: /dl/<id>.<sig>/<name>, served with Content-Disposition: attachment;
// - for that one file only: the link carries no path (the path is kept here, under its random id), so there is
//   nothing to traverse, and /dl/ alone lists nothing;
// - signed: <sig> is an HMAC (a key of this server's, state/file-links.key) over the id, the path and the expiry, so a
//   link is only good with the record it was made for;
// - only for someone signed in to the panel (the cookie: a plain navigation, so a pasted link works; never a canvas
//   page's own request, never a colleague the assistant is merely shared with, who can't read /files either);
// - valid UPA_FILE_LINK_DAYS days (default 7; a caller may ask for fewer), and revocable: revoking deletes the record;
// - never for a secret: the file downloader's rules (upa's state/, *.env, *secret*, *token*, keys, credential folders)
//   are checked when the link is made AND each time it is used, on the path and on what it resolves to, as is
//   allowedFile (the folders /files may read).
// Made by tools (the file downloader's MCP, with its token) and the master through the verbs below, or by the panel
// (POST /api/file-links); listed and revoked by the panel and the verbs.
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { z } from 'zod';
import { paths } from './config.ts';
import { allowedFile } from './files.ts';

export const PREFIX = '/dl/';
const DAY = 86_400_000;
const MAX_LINKS = 5000;
const MAX_DAYS = 365;

export class FileLinkError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/** The default and longest life of a link, in days (UPA_FILE_LINK_DAYS, 7 by default). */
export const linkDays = () => {
  const n = Number(process.env.UPA_FILE_LINK_DAYS);
  return Number.isFinite(n) && n > 0 ? Math.min(MAX_DAYS, n) : 7;
};

export type FileLink = { id: string; path: string; name: string; created: number; expires: number; by: string };

// ---- secrets: the file downloader's own rules (tools/file-downloader/mcp.mjs), so a link is never one to a secret ----

const BAD_NAMES = [
  /\.env$/i, /^\.env(\..*)?$/i, /secret/i, /token/i, /passw(or)?d/i, /api[-_.]?keys?\b/i, /private[-_.]?key/i,
  /\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk|gpg|asc)$/i, /^id_(rsa|dsa|ecdsa|ed25519)/i,
  /^(credentials?|\.netrc|\.npmrc|\.pypirc|\.pgpass|\.htpasswd|authorized_keys|known_hosts)(\..*)?$/i,
];
const BAD_DIRS = new Set(['.ssh', '.gnupg', '.aws', '.docker', '.kube', '.password-store']);

/** Why this path may not be linked, or null. */
export function refusal(p: string): string | null {
  const state = path.resolve(paths.state);
  if (p === state || p.startsWith(state + path.sep)) return 'upa’s state folder holds its secrets';
  // Kriya One's own folder (one.json's password hash and cookie key, the vault, the Telegram bot token).
  const own = path.join(path.resolve(paths.home), '.one');
  if (p === own || p.startsWith(own + path.sep)) return 'Kriya One’s own folder holds its secrets';
  for (const part of p.split(path.sep).filter(Boolean)) {
    if (BAD_DIRS.has(part)) return `"${part}" is a credentials folder`;
    if (BAD_NAMES.some((re) => re.test(part))) return `"${part}" looks like a secret or key`;
  }
  return null;
}

/** The file a link may serve: absolute, allowed by /files' roots, not a secret (as given and as resolved), a regular file. */
function checkFile(p: unknown): string {
  if (typeof p !== 'string' || !p.trim() || !path.isAbsolute(p)) throw new FileLinkError('an absolute file path is required');
  const abs = path.resolve(p);
  const why = refusal(abs);
  if (why) throw new FileLinkError(`refused: ${why}`, 403);
  let real: string;
  try {
    real = fs.realpathSync(abs);
  } catch {
    throw new FileLinkError('no such file', 404);
  }
  const why2 = refusal(real);
  if (why2) throw new FileLinkError(`refused: ${why2}`, 403);
  if (!allowedFile(abs)) throw new FileLinkError('that file is outside the folders the UI may read', 403);
  if (!fs.statSync(real).isFile()) throw new FileLinkError('not a regular file');
  return abs;
}

// ---- the store: state/file-links.json, and the signing key in state/file-links.key ----

const file = () => path.join(paths.state, 'file-links.json');
const keyFile = () => path.join(paths.state, 'file-links.key');
let cache: { file: string; links: FileLink[] } | null = null;
let keyCache: { file: string; key: Buffer } | null = null;

function key(): Buffer {
  if (keyCache?.file === keyFile()) return keyCache.key;
  let k: Buffer;
  try {
    k = Buffer.from(fs.readFileSync(keyFile(), 'utf8').trim(), 'base64url');
    if (k.length < 32) throw new Error('short');
  } catch {
    k = crypto.randomBytes(32);
    fs.mkdirSync(paths.state, { recursive: true });
    fs.writeFileSync(keyFile(), k.toString('base64url'), { mode: 0o600 });
  }
  keyCache = { file: keyFile(), key: k };
  return k;
}

function load(): FileLink[] {
  if (cache?.file === file()) return cache.links;
  let links: FileLink[] = [];
  try {
    const j = JSON.parse(fs.readFileSync(file(), 'utf8'));
    if (Array.isArray(j.links)) links = j.links.filter((l: FileLink) => l && typeof l.id === 'string' && typeof l.path === 'string');
  } catch {
    /* none yet */
  }
  cache = { file: file(), links };
  return links;
}

function save(links: FileLink[]) {
  fs.mkdirSync(paths.state, { recursive: true });
  const tmp = `${file()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ links }, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, file());
  cache = { file: file(), links };
}

const sign = (l: FileLink) => crypto.createHmac('sha256', key()).update(`upa-file-link\n${l.id}\n${l.path}\n${l.expires}`).digest('base64url');
const safeName = (n: string) => encodeURIComponent(n.replace(/[\u0000-\u001f"\\/]/g, '_').slice(0, 200) || 'file');
/** The link's URL path on the panel's origin. */
export const urlOf = (l: FileLink) => `${PREFIX}${l.id}.${sign(l)}/${safeName(l.name)}`;
const view = (l: FileLink) => ({ id: l.id, path: l.path, name: l.name, url: urlOf(l), created: new Date(l.created).toISOString(), expires: new Date(l.expires).toISOString(), by: l.by });

/**
 * A link to this file, valid `days` (default and at most linkDays()). A live link to the same file that still has at
 * least half the asked-for life left is handed out again, so listing a file twice doesn't pile up links.
 */
export function create(p: unknown, opts: { days?: number; by?: string } = {}, now = Date.now()) {
  const abs = checkFile(p);
  const max = linkDays();
  const days = opts.days && opts.days > 0 ? Math.min(max, opts.days) : max;
  const links = load().filter((l) => l.expires > now);
  const reuse = links.find((l) => l.path === abs && l.expires - now >= (days * DAY) / 2 && l.expires - now <= days * DAY);
  if (reuse) return view(reuse);
  const l: FileLink = { id: crypto.randomBytes(16).toString('base64url'), path: abs, name: path.basename(abs), created: now, expires: now + Math.round(days * DAY), by: String(opts.by ?? 'panel').slice(0, 60) };
  links.push(l);
  while (links.length > MAX_LINKS) links.shift();
  save(links);
  return view(l);
}

/** The live links (newest first), optionally only those to one path. */
export function list(opts: { path?: string } = {}, now = Date.now()) {
  const want = opts.path ? path.resolve(opts.path) : null;
  return load()
    .filter((l) => l.expires > now && (!want || l.path === want))
    .sort((a, b) => b.created - a.created)
    .map(view);
}

/** Revoke links: by id, or every link to a path. Returns how many went. */
export function revoke(opts: { id?: string; path?: string }) {
  if (!opts.id && !opts.path) throw new FileLinkError('give the link id or the file path');
  const want = opts.path ? path.resolve(opts.path) : null;
  const links = load();
  const keep = links.filter((l) => !(opts.id ? l.id === opts.id : l.path === want));
  if (keep.length !== links.length) save(keep);
  return links.length - keep.length;
}

const LINK_RE = /^\/dl\/([\w-]{22})\.([\w-]{43})(?:\/[^/]*)?$/;

/** The file a /dl/ path stands for, or why not (the same 404 for unknown, tampered, revoked and expired links). */
export function resolve(urlPath: string, now = Date.now()): { file: string; name: string } | { error: number; message: string } {
  const m = urlPath.match(LINK_RE);
  const gone = { error: 404, message: 'this download link is unknown, expired or revoked' };
  if (!m) return gone;
  const l = load().find((x) => x.id === m[1]);
  if (!l) return gone;
  const want = Buffer.from(sign(l));
  const got = Buffer.from(m[2]);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return gone;
  if (l.expires <= now) return gone;
  try {
    return { file: checkFile(l.path), name: l.name };
  } catch (e) {
    return { error: (e as FileLinkError).status === 404 ? 410 : 403, message: `this link’s file can no longer be served: ${(e as Error).message}` };
  }
}

// ---- the panel: GET /dl/… (download), GET/POST /api/file-links, DELETE /api/file-links/<id> ----

type Viewer = { role: string; name?: string };
type Send = (req: http.IncomingMessage, res: http.ServerResponse, file: string, opts: { download: boolean; sandbox: boolean; cache: string }) => void;
type Json = (res: http.ServerResponse, status: number, body: unknown) => void;

/**
 * The panel's routes. Called after the viewer is known, never for a canvas page's own request (`entered`): a page
 * holding a canvas token can't make, list, revoke or use links.
 */
export async function panelRoute(req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, who: Viewer, entered: boolean, h: { json: Json; send: Send; readJson: (req: http.IncomingMessage) => Promise<any> }): Promise<boolean> {
  if (!p.startsWith(PREFIX) && p !== '/api/file-links' && !p.startsWith('/api/file-links/')) return false;
  if (entered) return (h.json(res, 403, { error: 'outside this page’s canvas scope' }), true);
  if (who.role === 'shared') return (h.json(res, 403, { error: 'this assistant is shared with you: chat and canvas only' }), true);
  try {
    if (p.startsWith(PREFIX)) {
      if (method !== 'GET' && method !== 'HEAD') return (res.writeHead(405, { allow: 'GET, HEAD' }).end(), true);
      const r = resolve(p);
      if ('error' in r) return (h.json(res, r.error, { error: r.message }), true);
      res.setHeader('referrer-policy', 'no-referrer');
      h.send(req, res, r.file, { download: true, sandbox: true, cache: 'private, no-store' });
      return true;
    }
    if (p === '/api/file-links' && method === 'GET') return (h.json(res, 200, { links: list(), days: linkDays() }), true);
    if (p === '/api/file-links' && method === 'POST') {
      const b = await h.readJson(req);
      return (h.json(res, 200, create(b?.path, { days: Number(b?.days) || undefined, by: who.name ?? who.role })), true);
    }
    const m = p.match(/^\/api\/file-links\/([\w-]{22})$/);
    if (m && method === 'DELETE') return (h.json(res, 200, { revoked: revoke({ id: m[1] }) }), true);
    return (h.json(res, 404, { error: 'not found' }), true);
  } catch (e) {
    if (e instanceof FileLinkError) return (h.json(res, e.status, { error: e.message }), true);
    throw e;
  }
}

/**
 * A link opened on the canvas origin (a page shown in a tab of its own copies its own origin): send it to the panel's
 * port, the canvas port − `offset` on the same host name (the launchpad's ports and their HTTPS twins keep the same
 * offset). Only a GET of a well-formed link, and only when the Host header names a port.
 */
export function canvasRedirect(req: http.IncomingMessage, p: string, offset: number): string | null {
  if (!offset || !LINK_RE.test(p) || (req.method !== 'GET' && req.method !== 'HEAD')) return null;
  const m = String(req.headers.host ?? '').match(/^([\w.-]+|\[[\da-f:.]+\]):(\d{2,5})$/i);
  const port = m ? Number(m[2]) - offset : 0;
  return m && port > 0 && port < 65536 ? `//${m[1]}:${port}${p}` : null;
}

// ---- verbs: the file downloader's MCP (its token) and the master ----

export const VERBS = {
  file_link_create: {
    description: 'A stable download link for one local file, on the control panel’s own address: /dl/<id>.<sig>/<name> (prefix it with the panel URL). It works for anyone signed in to the panel, for UPA_FILE_LINK_DAYS days (default 7) or `days` if fewer, until revoked. Secrets are refused.',
    input: { path: z.string().min(1).max(4096), days: z.number().positive().max(MAX_DAYS).optional() },
    roles: ['master'] as ('master' | 'worker')[],
    forTools: true,
    run: (a: { path: string; days?: number }, c: { session: string }) => create(a.path, { days: a.days, by: c.session }),
  },
  file_link_list: {
    description: 'The live download links (newest first), optionally only those to one file.',
    input: { path: z.string().max(4096).optional() },
    roles: ['master'] as ('master' | 'worker')[],
    forTools: true,
    run: (a: { path?: string }) => ({ links: list(a) }),
  },
  file_link_revoke: {
    description: 'Revoke download links: one by its id, or every link to a file by its path.',
    input: { id: z.string().regex(/^[\w-]{22}$/).optional(), path: z.string().max(4096).optional() },
    roles: ['master'] as ('master' | 'worker')[],
    forTools: true,
    run: (a: { id?: string; path?: string }) => ({ revoked: revoke(a) }),
  },
};

/** Tests. */
export function _reset() {
  cache = null;
  keyCache = null;
}
