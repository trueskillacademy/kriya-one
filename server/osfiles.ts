import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { config, paths } from './config.ts';
import { allowedFile, secretFile } from './files.ts';
import { onScreen } from './livedata.ts';
import { addShare, listShares, normalizeShareName, removeShare, SharesError, validateShareHostPath, type NativeShare } from './oneshares.ts';
import { isNative, kriyaBaseDir, userHomeDir } from './runtime.ts';
import { tellPage } from './universe.ts';

// The OS view's Files (web/universe/panels/files.js): the folders Kriya may see, their files, a search by name, a
// file's bytes for a preview or a download, and linking a folder of this computer. server/os.ts sends
// /api/os/files/<what> here after the same sign-in, token and origin checks as /api/universe/*.
//
// Rules (PLAN.md, "Threats"):
// - The page never names a free path to read. It names a place (an id from `places`) and the names under it, one by
//   one, as `list` gave them. The server joins them, resolves the real path (symlinks, junctions, `..`, case) and checks
//   that it is still inside that place, is not a protected place, and is a file /files would serve (allowedFile).
// - Linking takes a ticket this server made: from `browse` (the folders of this computer one may link), or from
//   `check`, which runs every check on the folder the system's own dialog gave the desktop app. Then the same
//   addShare()/removeShare() as Settings → Shared folders: one list, one way in.
// - Files writes nothing. `mayWrite` is the server's answer for anything that would: never in a "Look only" share.

const LIST_MAX = 500;
const FIND_VISIT = 40_000;
const FIND_HITS = 200;
const FIND_MS = 2500;
export const RAW_MAX = 200 * 1024 * 1024;
const TICKET_MS = 30 * 60_000;

type Ctx = {
  platform: NodeJS.Platform;
  /** The person's home folder. */
  home: string;
  /** Kriya's own folders: its data (state, vault, keys) and its program. */
  kriya: string[];
  /** Folders all users' homes are in (/home, /Users, C:\Users). */
  homes: string[];
};

export class OsFilesError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const pm = (platform: NodeJS.Platform) => (platform === 'win32' ? path.win32 : path.posix);
/** Mac and Windows folders don't care about case: /Users/Me is /users/me. */
const fold = (p: string, platform: NodeJS.Platform) => (platform === 'win32' || platform === 'darwin' ? p.toLowerCase() : p);
const normOf = (x: string, platform: NodeJS.Platform) => {
  const m = pm(platform);
  const n = fold(m.normalize(x), platform);
  return n.length > m.parse(n).root.length ? n.replace(/[\\/]+$/, '') : n;
};
/** Is `child` the folder `parent` or inside it? Both already resolved. */
export function within(child: string, parent: string, platform: NodeJS.Platform = process.platform): boolean {
  const sep = pm(platform).sep;
  const c = normOf(child, platform);
  const p = normOf(parent, platform);
  return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep);
}
const isRoot = (p: string, platform: NodeJS.Platform) => pm(platform).parse(normOf(p, platform)).root === normOf(p, platform);

// Sign-ins, keys and browser profiles, wherever they are.
const KEY_NAMES = new Set(['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.password-store', '.netrc', '.git-credentials', '.kriya-host', '.one', 'keychains', 'keyrings', '.mozilla', '.thunderbird']);
const POSIX_SYSTEM = ['/bin', '/boot', '/dev', '/etc', '/lib', '/lib32', '/lib64', '/libx32', '/opt', '/proc', '/root', '/run', '/sbin', '/snap', '/srv', '/sys', '/tmp', '/usr', '/var', '/System', '/Library', '/Applications', '/private', '/cores', '/Volumes', '/media', '/mnt', '/home', '/Users'];
const R = {
  keys: 'This folder holds sign-ins or keys. Kriya never links it.',
  kriya: 'This is Kriya’s own folder, or holds it. Kriya never links it.',
  hidden: 'Hidden folders of your home hold settings and sign-ins. Kriya never links them.',
  settings: 'This folder holds the computer’s settings and sign-ins for you. Kriya never links it.',
  other: 'This folder belongs to another person on this computer.',
  system: 'This is one of the computer’s own system folders. Kriya never links it.',
};
/** Refusals for which the folder is not even shown in the browser of folders. */
const UNSEEN = new Set([R.keys, R.kriya, R.hidden, R.settings]);
/** Refusals for which one may not look inside either. */
const CLOSED = new Set([...UNSEEN, R.other, R.system]);
const WIN_SYSTEM = ['Windows', 'Program Files', 'Program Files (x86)', 'ProgramData', 'Users', 'Recovery', '$Recycle.Bin', 'System Volume Information', 'PerfLogs'];

/**
 * Why this real folder may not be linked, in one plain sentence; null when it may. `real` is already resolved
 * (realpath): symlinks, junctions, `..`, short names and case are gone. Pure: the Windows and Mac rules are tested on Linux.
 */
export function linkRefusal(real: string, ctx: Ctx): string | null {
  const { platform } = ctx;
  const m = pm(platform);
  if (platform === 'win32') {
    if (/^\\\\[?.]\\/.test(real)) return 'That is a device path, not a folder. Choose a folder on one of the drives.';
    if (/^\\\\/.test(real)) return 'Folders on another computer of the network can’t be linked here yet.';
    if (!/^[a-z]:\\/i.test(real)) return 'Choose a folder on one of this computer’s drives.';
    const parts = real.slice(3).split('\\').filter(Boolean);
    if (parts.some((x) => /[:*?"<>|]/.test(x) || /[. ]$/.test(x))) return 'This folder name can’t be used. Choose the folder itself.';
    if (parts.some((x) => /~\d/.test(x))) return 'Choose the folder by its full name.';
  }
  if (isRoot(real, platform)) return 'A whole drive can’t be linked. Choose one folder in it.';
  const parts = real.split(/[\\/]+/).filter(Boolean).map((x) => x.toLowerCase());
  if (parts.some((x) => KEY_NAMES.has(x))) return R.keys;
  if (within(ctx.home, real, platform)) return 'Your whole home folder can’t be linked: it holds your sign-ins and keys. Choose one folder in it.';
  for (const k of ctx.kriya) if (within(real, k, platform) || within(k, real, platform)) return R.kriya;
  if (within(real, ctx.home, platform)) {
    const first = m.relative(normOf(ctx.home, platform), normOf(real, platform)).split(/[\\/]/)[0] ?? '';
    if (first.startsWith('.')) return R.hidden;
    if (/^(library|appdata)$/i.test(first)) return R.settings;
    return null;
  }
  for (const h of ctx.homes) if (within(real, h, platform)) return R.other;
  const system = platform === 'win32' ? WIN_SYSTEM.map((x) => `${real.slice(0, 3)}${x}`) : POSIX_SYSTEM;
  for (const s of system) {
    if (!within(real, s, platform)) continue;
    // A drive of its own (a USB stick, a second disk) is fine: /media/<you>/<disk>, /mnt/<disk>, /Volumes/<disk>.
    const rest = m.relative(s, real).split(/[\\/]/).filter(Boolean);
    const user = m.basename(ctx.home);
    if (s === '/Volumes' && rest.length >= 1) return null;
    if (s === '/mnt' && rest.length >= 1) return null;
    if (s === '/media' && rest.length >= 2 && rest[0] === user) return null;
    if (s === '/media' && rest.length >= 1 && rest[0] !== user) return R.other;
    return R.system;
  }
  return null;
}

/** This computer's rules. */
export function hereCtx(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Ctx {
  const home = realOr(userHomeDir(env, platform));
  const kriya = [paths.home, paths.appRoot, paths.state, kriyaBaseDir(env, platform)].map(realOr);
  const homes = platform === 'win32' ? [path.win32.join(home.slice(0, 3), 'Users')] : platform === 'darwin' ? ['/Users'] : ['/home', path.dirname(home)];
  return { platform, home, kriya: [...new Set(kriya)], homes: [...new Set(homes)] };
}
function realOr(p: string) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

/** One name the page sent, as `list` gave it: never a path of its own. */
export function badName(n: unknown, platform: NodeJS.Platform = process.platform): boolean {
  if (typeof n !== 'string' || !n || n.length > 255 || n === '.' || n === '..' || n.includes('\0') || /[\\/]/.test(n)) return true;
  if (platform === 'win32' && (/[:*?"<>|]/.test(n) || /[. ]$/.test(n))) return true;
  return false;
}

// ---------------------------------------------------------------- places

export type Place = { id: string; name: string; kind: 'here' | 'linked'; mode: 'ro' | 'rw'; root: string; share?: string };

function places(): Place[] {
  const out: Place[] = [];
  const add = (p: Place) => {
    try {
      if (!fs.statSync(p.root).isDirectory()) return;
    } catch {
      return;
    }
    p.root = realOr(p.root);
    if (out.some((x) => within(x.root, p.root) && within(p.root, x.root))) return;
    out.push(p);
  };
  const shared = config.sharedDir || paths.shared;
  if (shared) add({ id: 'shared', name: 'Shared with Kriya', kind: 'here', mode: 'rw', root: shared });
  add({ id: 'made', name: 'Made in the OS view', kind: 'here', mode: 'rw', root: path.join(paths.home, 'universe', 'files') });
  for (const s of listShares()) add({ id: `s:${s.name}`, name: s.name, kind: 'linked', mode: s.mode, root: s.host || s.path, share: s.name });
  return out;
}
function placeOf(id: unknown): Place {
  const p = places().find((x) => x.id === id);
  if (!p) throw new OsFilesError(404, 'no_place', 'This folder is not linked any more.');
  return p;
}

/** Why a real path may not be read (a key, Kriya's state, outside what /files serves); null when it may. */
function readRefusal(real: string): string | null {
  if (secretFile(real) || real.split(/[\\/]+/).some((x) => KEY_NAMES.has(x.toLowerCase()))) return 'This holds sign-ins or keys. Kriya never shows it.';
  if (!allowedFile(real)) return 'Kriya may not open this.';
  return null;
}

/** The real path of names under a place, checked. Throws a plain sentence. */
export function inside(place: Place, names: unknown[]): string {
  for (const n of names) if (badName(n)) throw new OsFilesError(400, 'bad_name', 'That name can’t be opened.');
  const joined = path.join(place.root, ...(names as string[]));
  let real: string;
  try {
    real = fs.realpathSync.native(joined);
  } catch (e) {
    throw (e as NodeJS.ErrnoException).code === 'ENOENT' ? new OsFilesError(404, 'gone', 'This is not there any more.') : new OsFilesError(403, 'denied', 'Kriya can’t open this.');
  }
  if (!within(real, place.root)) throw new OsFilesError(403, 'outside', 'This is a link to a place outside this folder. Kriya doesn’t follow it.');
  const why = readRefusal(real);
  if (why) throw new OsFilesError(403, 'protected', why);
  return real;
}

/** The path with symlinks and `..` resolved, also of a file that isn't there yet. */
function trulyAt(p: string): string {
  const real = path.resolve(p);
  // The nearest folder that exists, resolved: a new file in a linked folder through a symlink is still in it.
  for (let at = real, rest: string[] = []; ; ) {
    try {
      return path.join(fs.realpathSync.native(at), ...rest);
    } catch {
      if (path.dirname(at) === at) return real;
      rest = [path.basename(at), ...rest];
      at = path.dirname(at);
    }
  }
}
/** The name of the "Look only" folder this path is in, or null. The closest link counts: one below it may be "Look and change". */
export function lookOnly(p: string): string | null {
  const real = trulyAt(p);
  const over = listShares().map((s) => ({ s, at: realOr(s.host || s.path) })).filter((x) => within(real, x.at)).sort((a, b) => b.at.length - a.at.length)[0];
  return over?.s.mode === 'ro' ? over.s.name : null;
}
/** May anything write to this path? Never in a "Look only" share, after symlinks and `..` are resolved. */
export function mayWrite(p: string): { ok: true } | { ok: false; why: string } {
  const only = lookOnly(p);
  if (only) return { ok: false, why: `“${only}” is linked as Look only. Kriya doesn’t change anything there.` };
  const why = readRefusal(trulyAt(p));
  return why ? { ok: false, why } : { ok: true };
}

// ---------------------------------------------------------------- what a file is

const KINDS: Record<string, string> = {};
for (const [k, list] of Object.entries({
  picture: 'png jpg jpeg gif webp avif bmp ico svg',
  pdf: 'pdf',
  text: 'txt md markdown log json jsonl xml yaml yml toml ini cfg conf js mjs cjs ts tsx jsx py rb go rs java c h cpp hpp cs sh bash zsh ps1 bat css scss sql tex srt vtt html htm',
  sound: 'mp3 wav ogg oga m4a flac aac opus weba',
  video: 'mp4 webm mov m4v ogv',
  presentation: 'pptx',
  sheets: 'xlsx csv',
  document: 'docx',
})) for (const e of list.split(' ')) KINDS[e] = k;
export const kindOf = (name: string) => KINDS[path.extname(name).slice(1).toLowerCase()] ?? 'other';

type Item = { name: string; kind: string; size: number; at: number; items?: number };
function itemOf(dir: string, d: fs.Dirent, root: string): Item | null {
  if (d.name.startsWith('.')) return null; // hidden: settings, not the person's files
  const full = path.join(dir, d.name);
  let st: fs.Stats;
  let real = full;
  try {
    if (d.isSymbolicLink()) {
      real = fs.realpathSync.native(full);
      if (!within(real, root)) return { name: d.name, kind: 'outside', size: 0, at: 0 };
    }
    st = fs.statSync(real);
  } catch {
    return null; // vanished, or a broken link
  }
  if (readRefusal(real)) return null;
  if (st.isDirectory()) return { name: d.name, kind: 'folder', size: 0, at: st.mtimeMs };
  if (!st.isFile()) return null;
  return { name: d.name, kind: kindOf(d.name), size: st.size, at: st.mtimeMs };
}
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const order = (a: Item, b: Item) => Number(b.kind === 'folder') - Number(a.kind === 'folder') || collator.compare(a.name, b.name);

async function list(place: Place, names: string[], from: number, sort: string) {
  const dir = inside(place, names);
  const st = fs.statSync(dir);
  if (!st.isDirectory()) throw new OsFilesError(400, 'not_folder', 'This is a file, not a folder.');
  // Watched before it is read, so nothing falls between. The desk hears the place and the names, as it asked for them.
  onScreen('files', dir, null, () => tellPage({ type: 'folder', place: place.id, dir: names }));
  const all = (await fs.promises.readdir(dir, { withFileTypes: true })).map((d) => itemOf(dir, d, place.root)).filter((x): x is Item => !!x);
  all.sort(sort === 'new' ? (a, b) => Number(b.kind === 'folder') - Number(a.kind === 'folder') || b.at - a.at : order);
  return { place: place.id, dir: names, total: all.length, from, items: all.slice(from, from + LIST_MAX), more: all.length > from + LIST_MAX };
}

/** Folded for a search: no case, no accents. */
const plainOf = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

async function find(place: Place, names: string[], q: string) {
  const want = plainOf(q.trim());
  if (!want) return { place: place.id, hits: [], done: true };
  const start = inside(place, names);
  const hits: (Item & { dir: string[] })[] = [];
  const queue: [string, string[]][] = [[start, names]];
  const end = Date.now() + FIND_MS;
  let seen = 0;
  let done = true;
  while (queue.length) {
    if (seen > FIND_VISIT || Date.now() > end || hits.length >= FIND_HITS) {
      done = false;
      break;
    }
    const [dir, at] = queue.shift()!;
    let ds: fs.Dirent[] = [];
    try {
      ds = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of ds) {
      seen++;
      if (d.name.startsWith('.')) continue;
      const it = itemOf(dir, d, place.root);
      if (!it || it.kind === 'outside') continue;
      if (plainOf(d.name).includes(want) && hits.length < FIND_HITS) hits.push({ ...it, dir: at });
      if (it.kind === 'folder' && !d.isSymbolicLink()) queue.push([path.join(dir, d.name), [...at, d.name]]);
    }
  }
  hits.sort(order);
  return { place: place.id, hits, done };
}

// ---------------------------------------------------------------- linking

const tickets = new Map<string, { real: string; at: number }>();
function ticketFor(real: string): string {
  const now = Date.now();
  for (const [k, t] of tickets) if (now - t.at > TICKET_MS) tickets.delete(k);
  if (tickets.size > 2000) tickets.delete(tickets.keys().next().value!);
  const id = crypto.randomBytes(12).toString('base64url');
  tickets.set(id, { real, at: now });
  return id;
}
function ticketOf(id: unknown): string {
  const t = typeof id === 'string' ? tickets.get(id) : undefined;
  if (!t || Date.now() - t.at > TICKET_MS) throw new OsFilesError(410, 'ticket', 'Choose the folder again.');
  return t.real;
}

type Folder = { ticket: string; name: string; path: string; linked: string | null; why: string | null };
function folderOf(real: string, name: string, ctx: Ctx, shares: NativeShare[]): Folder {
  const linked = shares.find((s) => within(realOr(s.host || s.path), real, ctx.platform) && within(real, realOr(s.host || s.path), ctx.platform))?.name ?? null;
  return { ticket: ticketFor(real), name, path: real, linked, why: linkRefusal(real, ctx) };
}

const LETTERS = "const l=process.argv[1];for(const d of l)require('fs').access(d+':/',(e)=>e||process.stdout.write(d))";
/** Windows: the drives that answer now. Asked in a program of its own: for one that doesn't (a dead or lost drive) the whole server would stand still. */
export function existingDrives(ask = LETTERS, waitMs = 2000): Promise<string[]> {
  return new Promise((ok) => {
    let out = '';
    const letters = 'DEFGHIJKLMNOPQRSTUVWXYZ';
    const c = spawn(process.execPath, ['-e', ask, letters], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, env: { ...process.env, UV_THREADPOOL_SIZE: String(letters.length) } });
    const done = () => {
      clearTimeout(late);
      c.kill();
      ok([...out].sort().map((l) => `${l}:\\`));
    };
    const late = setTimeout(done, waitMs);
    c.stdout.on('data', (d) => (out += d));
    c.on('error', done);
    c.on('close', done);
  });
}

/** Where one may start looking: the folders in the person's home, and drives of their own. */
async function starts(ctx: Ctx): Promise<string[]> {
  const out: string[] = [];
  const kids = (d: string) => {
    try {
      return fs.readdirSync(d, { withFileTypes: true }).filter((x) => x.isDirectory() && !x.name.startsWith('.')).map((x) => path.join(d, x.name));
    } catch {
      return [];
    }
  };
  out.push(...kids(ctx.home));
  if (ctx.platform === 'darwin') out.push(...kids('/Volumes'));
  else if (ctx.platform === 'win32') out.push(...(await existingDrives()));
  else out.push(...kids(path.join('/media', path.basename(ctx.home))), ...kids('/mnt'));
  return out;
}

async function browse(ticket: unknown) {
  const ctx = hereCtx();
  const shares = listShares();
  if (ticket === undefined || ticket === '') {
    const folders = (await starts(ctx)).map((p) => realOr(p)).map((p) => folderOf(p, path.basename(p) || p, ctx, shares));
    return { at: null, up: null, folders: folders.filter((f) => !UNSEEN.has(f.why ?? '')).sort((a, b) => collator.compare(a.name, b.name)) };
  }
  const real = ticketOf(ticket);
  const at = folderOf(real, path.basename(real) || real, ctx, shares);
  if (CLOSED.has(at.why ?? '')) throw new OsFilesError(403, 'protected', at.why!);
  let ds: fs.Dirent[] = [];
  try {
    ds = fs.readdirSync(real, { withFileTypes: true });
  } catch {
    throw new OsFilesError(404, 'gone', 'This folder is not there any more.');
  }
  const folders: Folder[] = [];
  for (const d of ds) {
    if (d.name.startsWith('.') || !(d.isDirectory() || d.isSymbolicLink())) continue;
    let r: string;
    try {
      r = fs.realpathSync.native(path.join(real, d.name));
      if (!fs.statSync(r).isDirectory()) continue;
    } catch {
      continue;
    }
    const f = folderOf(r, d.name, ctx, shares);
    if (UNSEEN.has(f.why ?? '')) continue;
    folders.push(f);
    if (folders.length >= 1000) break;
  }
  const parent = path.dirname(real);
  const up = parent !== real && within(real, ctx.home) && real !== ctx.home && within(parent, ctx.home) && parent !== ctx.home ? folderOf(parent, path.basename(parent), ctx, shares).ticket : null;
  return { at, up, folders: folders.sort((a, b) => collator.compare(a.name, b.name)) };
}

/** A folder the system's dialog gave the desktop app: every check, then a ticket. */
function check(raw: unknown) {
  if (typeof raw !== 'string' || !raw.trim() || raw.includes('\0') || raw.length > 4096) throw new OsFilesError(400, 'bad_path', 'Choose a folder.');
  let real: string;
  try {
    if (!path.isAbsolute(raw.trim())) throw new Error('relative');
    real = fs.realpathSync.native(raw.trim());
    if (!fs.statSync(real).isDirectory()) throw new OsFilesError(400, 'not_folder', 'That is a file. Choose a folder.');
  } catch (e) {
    if (e instanceof OsFilesError) throw e;
    throw new OsFilesError(404, 'gone', 'This folder is not there.');
  }
  const ctx = hereCtx();
  const f = folderOf(real, path.basename(real) || real, ctx, listShares());
  return { folder: f };
}

function linkable() {
  if (!isNative()) return { can: false, why: 'This Kriya takes its folders from how it was started. Linking works in Kriya installed on a computer.' };
  return { can: true, why: null };
}

function link(ticket: unknown, mode: unknown) {
  const l = linkable();
  if (!l.can) throw new OsFilesError(409, 'not_here', l.why!);
  if (mode !== 'ro' && mode !== 'rw') throw new OsFilesError(400, 'bad_mode', 'Choose what Kriya may do.');
  const real = ticketOf(ticket);
  const ctx = hereCtx();
  const why = linkRefusal(realOr(real), ctx);
  if (why) throw new OsFilesError(403, 'protected', why);
  const shares = listShares();
  if (shares.some((s) => within(realOr(s.host || s.path), real) && within(real, realOr(s.host || s.path)))) throw new OsFilesError(409, 'linked', 'This folder is linked already.');
  let name = '';
  const base = normalizeShareName(undefined, real);
  for (let i = 1; i < 50 && !name; i++) {
    const n = i === 1 ? base : `${base.slice(0, 60)}-${i}`;
    if (!shares.some((s) => s.name.toLowerCase() === n.toLowerCase())) name = n;
  }
  try {
    // The same check and the same list as Settings → Shared folders.
    validateShareHostPath(real);
    const out = addShare({ path: real, name, mode });
    return { place: `s:${out.share.name}`, name: out.share.name, mode: out.share.mode };
  } catch (e) {
    if (e instanceof SharesError) throw new OsFilesError(e.status, 'refused', plainShareError(e.message));
    throw e;
  }
}
const plainShareError = (m: string) =>
  /root/.test(m) ? 'A whole drive can’t be linked. Choose one folder in it.'
    : /home directory/.test(m) ? 'Your whole home folder can’t be linked. Choose one folder in it.'
    : /sensitive|internal/.test(m) ? 'This folder holds sign-ins, keys or Kriya’s own files. Kriya never links it.'
    : /exist/.test(m) ? 'This folder is not there any more.'
    : /already/.test(m) ? 'This folder is linked already.'
    : 'This folder can’t be linked.';

function unlink(id: unknown) {
  const p = placeOf(id);
  if (!p.share) throw new OsFilesError(400, 'not_linked', 'Only a linked folder can be unlinked.');
  try {
    removeShare(p.share);
  } catch (e) {
    if (e instanceof SharesError) throw new OsFilesError(e.status, 'refused', e.status === 409 ? linkable().why ?? 'This folder can’t be unlinked here.' : 'This folder is not linked any more.');
    throw e;
  }
  return { ok: true };
}

// ---------------------------------------------------------------- the route

const namesOf = (v: string | null): string[] => {
  if (!v) return [];
  let a: unknown;
  try {
    a = JSON.parse(v);
  } catch {
    throw new OsFilesError(400, 'bad_name', 'That name can’t be opened.');
  }
  if (!Array.isArray(a) || a.length > 64) throw new OsFilesError(400, 'bad_name', 'That name can’t be opened.');
  return a as string[];
};

type Json = (res: http.ServerResponse, status: number, body: unknown) => void;
type ReadJson = (req: http.IncomingMessage, limit?: number) => Promise<any>;

/** /api/os/files/<places|list|find|raw|browse|check|link|unlink> */
export async function route(req: http.IncomingMessage, res: http.ServerResponse, url: URL, _who: unknown, json: Json, readJson: ReadJson): Promise<void> {
  const what = url.pathname.replace(/^\/api\/os\/files\/?/, '');
  const q = url.searchParams;
  const get = req.method === 'GET';
  try {
    if (get && what === 'places') return json(res, 200, { places: places().map(({ root, share: _s, ...p }) => ({ ...p, path: root })), link: linkable() });
    if (get && what === 'list') return json(res, 200, await list(placeOf(q.get('place')), namesOf(q.get('dir')), Math.max(0, Number(q.get('from')) || 0), q.get('sort') ?? ''));
    if (get && what === 'find') return json(res, 200, await find(placeOf(q.get('place')), namesOf(q.get('dir')), String(q.get('q') ?? '').slice(0, 200)));
    if (get && what === 'raw') return await raw(res, placeOf(q.get('place')), namesOf(q.get('dir')), q.get('name'));
    if (get && what === 'browse') return json(res, 200, await browse(q.get('at') ?? ''));
    if (req.method === 'POST' && what === 'check') return json(res, 200, check((await readJson(req, 16_384))?.path));
    if (req.method === 'POST' && what === 'link') {
      const b = await readJson(req, 4096);
      return json(res, 200, link(b?.ticket, b?.mode));
    }
    if (req.method === 'POST' && what === 'unlink') return json(res, 200, unlink((await readJson(req, 4096))?.place));
    throw new OsFilesError(404, 'not_found', 'Not found.');
  } catch (e) {
    if (e instanceof OsFilesError) return json(res, e.status, { error: e.message, code: e.code });
    return json(res, 500, { error: 'Something went wrong while reading the folder.', code: 'failed' });
  }
}

async function raw(res: http.ServerResponse, place: Place, dir: string[], name: string | null) {
  const real = inside(place, [...dir, name]);
  const st = await fs.promises.stat(real).catch(() => null);
  if (!st) throw new OsFilesError(404, 'gone', 'This file is not there any more.');
  if (!st.isFile()) throw new OsFilesError(400, 'not_file', 'This is a folder, not a file.');
  if (st.size > RAW_MAX) throw new OsFilesError(413, 'too_big', 'This file is too big to show here.');
  const meta = encodeURIComponent(JSON.stringify({ name: path.basename(real), size: st.size, at: st.mtimeMs, kind: kindOf(real) }));
  // Bytes only: never a page of this origin, whatever is inside (an HTML or SVG file runs nothing here).
  res.writeHead(200, {
    'content-type': 'application/octet-stream',
    'content-length': String(st.size),
    'content-disposition': 'attachment',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "sandbox; default-src 'none'",
    'cache-control': 'no-store',
    'x-os-meta': meta,
  });
  await new Promise<void>((resolve) => {
    const s = fs.createReadStream(real);
    s.on('error', () => (res.destroy(), resolve()));
    s.on('end', () => resolve());
    s.pipe(res);
  });
}
