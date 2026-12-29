// VS Code in the browser on the canvas (T-VSC, docs/kriya-one/vscode.md): code-server (coder/code-server, MIT), shown
// as the built-in tool app tools/vscode.
// - It runs on this computer on demand: the first request for /tools/vscode/app/ starts it (apps.ts ensureApp, as
//   the session user, tools/vscode/start.sh) on 127.0.0.1 only, and it is stopped once nothing has used it for
//   UPA_VSCODE_IDLE_MIN minutes (default 15) with no window open (an open window holds its WebSocket).
// - It is reached only through this server's proxy, like every tool app: on the canvas origin under a canvas token the
//   panel mints with its panel token (canvasorigin.ts), HTTP (apps.ts proxy) and WebSockets (upgrade below). No port of
//   its own, no password of its own (--auth none on loopback): the panel's sign-in is the gate.
// - The assistant drives it with code_open, code_diff and code_focus (verbs.ts): the folder is the canvas item's state
//   (its URL carries ?folder=), and a file to open or a diff to show is queued here for that folder. The built-in
//   extension tools/vscode/kriya-control long-polls /api/vscode-ext/next with this server's key (in code-server's
//   environment, never on a command line) and runs them with VS Code's own commands (vscode.open, vscode.diff,
//   vscode.changes).
// - code_run({command, args?}) runs any VS Code command there, and code_state() says what it shows (VSC2): the same
//   channel, one window (the newest that has the folder open), every command checked first (vscodecmds.ts: a denylist,
//   terminal typing only with its setting on, files only in the folders above) and written to the audit log.
// - Folders: only those the assistant can see (roots(): /shared, its drafts, the micro apps, canvas pages, workers'
//   folders, skills); never the server's own state or settings, and no folder shared as Look only (VS Code would edit it).
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { ensureApp, proxy, proxyUpgrade, stopApp, stopWhenIdle } from './apps.ts';
import * as canvas from './canvas.ts';
import * as canvasOrigin from './canvasorigin.ts';
import { apiUrl, config, paths } from './config.ts';
import { audit } from './guard.ts';
import { registerOneSetting } from './onesettingsreg.ts';
import { lookOnly } from './osfiles.ts';
import { findOnPath, isNative, userHomeDir } from './runtime.ts';
import { atomicWrite, store, type CanvasItem } from './store.ts';
import { argPaths, checkArgs, checkCommand, type Verdict } from './vscodecmds.ts';
import { getTool } from './tools.ts';
import { refuseUpgrade } from './ws.ts';
import { NOTICE_CSP } from './panelauth.ts';
import { hardenedGitArgs } from './safeenv.ts';
import * as vsInstall from './vscodeinstall.ts';

export const SLUG = 'vscode';
export const APP_KEY = `tool-${SLUG}`;
/** git's empty tree: the base of a repository with no commit before the one asked for. */
export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const MAX_PAIRS = 300;
const CMD_TTL_MS = 10 * 60_000;

export class VsCodeError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/** This server's key for the extension's calls: in code-server's environment only, new on every start. */
export const KEY = crypto.randomBytes(24).toString('base64url');

/**
 * The code-server release: KRIYA_CODE_SERVER_DIR (tests, a hand-made one), else on a native install the one Kriya
 * fetched for this computer (vscodeinstall.ts, NAT-VSC1), else the Docker image's /opt/code-server.
 */
export const codeServerDir = () => {
  if (process.env.KRIYA_CODE_SERVER_DIR) return path.resolve(process.env.KRIYA_CODE_SERVER_DIR);
  if (isNative()) {
    const pin = vsInstall.currentPin();
    if (pin) return vsInstall.installedDir(pin) ?? vsInstall.releaseDir(pin);
  }
  return path.resolve('/opt/code-server');
};

/** Native, no release yet, and one can be fetched for this computer (downloads not turned off). */
export const canFetch = (env: NodeJS.ProcessEnv = process.env) => isNative(env) && !process.env.KRIYA_CODE_SERVER_DIR && !!vsInstall.currentPin() && !vsInstall.downloadsOff(env);
/** Native and the release isn't there (yet): the canvas shows the download, or the user's own VS Code is offered. */
export const needsFetch = () => !codeServerVersion() && isNative();

/** The code-server release this server would run, or null when there is none (an image without it, a dev checkout). */
export function codeServerVersion(dir = codeServerDir()): string | null {
  try {
    if (!fs.existsSync(path.join(dir, 'out', 'node', 'entry.js'))) return null;
    return String(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version ?? '') || null;
  } catch {
    return null;
  }
}

/** Candidate native desktop VS Code CLI binaries across macOS, Windows, and Linux (T4). */
export function desktopVsCodeCandidates(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const out: string[] = [];
  if (env.KRIYA_VSCODE_BIN?.trim()) out.push(env.KRIYA_VSCODE_BIN.trim());
  const home = userHomeDir(env, platform);
  if (platform === 'darwin') {
    out.push(
      '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
      path.posix.join(home, 'Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'),
      '/Applications/Visual Studio Code - Insiders.app/Contents/Resources/app/bin/code',
      '/usr/local/bin/code',
      '/opt/homebrew/bin/code',
    );
  } else if (platform === 'win32') {
    const local = env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local');
    const pf = env.ProgramFiles || 'C:\\Program Files';
    const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    out.push(
      path.win32.join(local, 'Programs', 'Microsoft VS Code', 'bin', 'code.cmd'),
      path.win32.join(pf, 'Microsoft VS Code', 'bin', 'code.cmd'),
      path.win32.join(pf86, 'Microsoft VS Code', 'bin', 'code.cmd'),
      path.win32.join(local, 'Programs', 'Microsoft VS Code Insiders', 'bin', 'code-insiders.cmd'),
    );
  } else {
    out.push('/usr/bin/code', '/usr/local/bin/code', '/snap/bin/code');
  }
  return out;
}

/** Find native desktop VS Code (`code` / `code.cmd` / macOS `.app`) when `/opt/code-server` is absent (T4). */
export function findDesktopVsCode(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (p: string) => boolean = fs.existsSync,
): string | null {
  for (const cand of desktopVsCodeCandidates(env, platform)) {
    if (cand && exists(cand)) return cand;
  }
  const pathVar = platform === 'win32' ? env.PATH || env.Path : env.PATH;
  const names = platform === 'win32' ? ['code.cmd', 'code.exe'] : ['code'];
  for (const n of names) {
    const found = findOnPath(n, pathVar, platform, exists);
    if (found) return found;
  }
  return null;
}

/** Open a folder (and optional file:line:col) in native desktop VS Code (T4). */
export function openDesktopVsCode(
  folder: string,
  opts: {
    file?: string | null;
    line?: number;
    column?: number;
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    exists?: (p: string) => boolean;
    spawner?: typeof spawn;
  } = {},
): { mode: 'desktop'; binary: string; args: string[]; folder: string; file: string | null } {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const bin = findDesktopVsCode(env, platform, opts.exists);
  if (!bin) {
    throw new VsCodeError('VS Code is not installed (install Visual Studio Code and ensure `code` is on PATH)', 404);
  }
  const args = [folder];
  if (opts.file) {
    const target = opts.line ? `${opts.file}:${opts.line}${opts.column ? `:${opts.column}` : ''}` : opts.file;
    args.push('--goto', target);
  }
  const doSpawn = opts.spawner ?? spawn;
  const child = doSpawn(bin, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    shell: platform === 'win32' && /\.cmd$/i.test(bin),
  });
  child.unref?.();
  return { mode: 'desktop', binary: bin, args, folder, file: opts.file ?? null };
}

/**
 * Is VS Code there: the built-in tool with code-server, or (native, NAT-VSC1) code-server that can be fetched for this
 * computer, or the user's own desktop VS Code.
 */
export const available = (env: NodeJS.ProcessEnv = process.env) =>
  getTool(SLUG)?.source === 'builtin' && (!!codeServerVersion() || (isNative(env) && (canFetch(env) || !!findDesktopVsCode(env))));

/** Start fetching code-server (native, not there yet), in the background. Resolves when it is ready or failed. */
export function startFetch(): Promise<string | null> {
  if (!canFetch() || codeServerVersion()) return Promise.resolve(null);
  return vsInstall.install().catch((e) => {
    console.error(`vscode: code-server could not be installed: ${(e as Error).message}`);
    return null;
  });
}

/** What a verb says while code-server is being fetched (null once it's there). */
function fetchNote(): { installing: string; note: string } | null {
  if (!needsFetch()) return null;
  const st = vsInstall.status();
  const mb = (n?: number | null) => Math.round((n ?? 0) / 1048576);
  return {
    installing: st.state,
    note: `VS Code is being set up for the first time (code-server ${st.version}, ${mb(st.size)} MB download${st.state === 'downloading' ? `: ${mb(st.bytes)} MB so far` : ''}). It shows on the canvas by itself when ready (usually a minute or two); what you asked for happens then. Settings → VS Code shows the progress.`,
  };
}

/** Why VS Code can't be on the canvas here, and the desktop VS Code offer (native: no download possible, or it failed). */
function offerDesktop(why: string): never {
  const desk = findDesktopVsCode();
  throw new VsCodeError(
    desk
      ? `${why} The user's own VS Code is installed on this computer (${desk}): offer to open it there, and if they want that, call code_open({folder, file?, line?, desktop: true}).`
      : `${why} No desktop VS Code was found on this computer either (install Visual Studio Code, or set KRIYA_VSCODE_BIN).`,
    desk ? 409 : 404,
  );
}

/** Native without code-server: fetch it (waiting briefly to catch a download that can't even start), or offer the desktop VS Code. */
async function fetchOrOffer() {
  if (!needsFetch()) return;
  const st = vsInstall.status();
  if (st.state === 'unsupported') offerDesktop(`VS Code for the canvas (code-server) has no build for this computer (${process.platform} ${process.arch}).`);
  if (st.state === 'disabled' || !canFetch()) offerDesktop('Downloading VS Code for the canvas is turned off on this computer (KRIYA_VSCODE_DOWNLOAD=0).');
  const p = startFetch();
  const quick = await Promise.race([p.then((dir) => ({ dir })), new Promise<null>((r) => setTimeout(() => r(null), Number(process.env.UPA_VSCODE_FETCH_PEEK_MS) || 8000).unref?.())]);
  if (quick && !quick.dir) offerDesktop(`VS Code for the canvas could not be downloaded (${vsInstall.status().error ?? 'unknown error'}).`);
}

// ---------------------------------------------------------------- folders

export type Root = { label: string; path: string };

const real = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};
const within = (p: string, root: string) => p === root || p.startsWith(root + path.sep);

/** The folders the assistant can see, as the picker offers them (those that exist). */
export function roots(): Root[] {
  const out: Root[] = [];
  const add = (label: string, p: string | undefined) => {
    if (!p) return;
    const r = real(path.resolve(p));
    if (r && fs.statSync(r).isDirectory() && !out.some((x) => x.path === r)) out.push({ label, path: r });
  };
  add('Shared files', config.sharedDir);
  for (const f of config.fileRoots) add(f, f);
  add('Assistant: drafts and notes', paths.master);
  add('Micro apps (tools)', paths.userTools);
  add('Canvas pages', paths.canvas);
  add('Worker folders', paths.workspaces);
  add('Skills', paths.skills);
  for (const w of store.state.workers ?? []) for (const d of [w.folder, ...(w.extraDirs ?? [])]) if (d && !out.some((x) => within(path.resolve(d), x.path))) add(`Worker ${w.id}`, d);
  return out.filter((r) => !denied(r.path));
}

/** Never shown, whatever the roots: the server's state and settings (tokens, the vault), and what is shared only to look at. */
function denied(p: string) {
  const no = [path.join(paths.home, '.one'), paths.state].map((d) => real(d) ?? path.resolve(d));
  return no.some((d) => within(p, d)) || lookOnly(p) !== null;
}

/** The real path of a folder the assistant can see, or null. */
export function allowedFolder(p: unknown): string | null {
  if (typeof p !== 'string' || !path.isAbsolute(p)) return null;
  const r = real(p);
  if (!r || !fs.statSync(r).isDirectory() || denied(r)) return null;
  return roots().some((x) => within(r, x.path)) ? r : null;
}

/** The real path of a file in a folder the assistant can see, or null. */
export function allowedFile(p: unknown): string | null {
  if (typeof p !== 'string' || !path.isAbsolute(p)) return null;
  const r = real(p);
  if (!r || !fs.statSync(r).isFile()) return null;
  return allowedFolder(path.dirname(r)) ? r : null;
}

const whereTo = () => `Folders VS Code can open: ${roots().map((r) => r.path).join(', ')}.`;

/** The picker's listing: the roots (no path), or a folder's sub-folders. */
export function listFolders(p?: string | null) {
  const places = roots();
  if (!p) return { path: null, parent: null, places, dirs: [] };
  const dir = allowedFolder(p);
  if (!dir) throw new VsCodeError(`${p} is not a folder the assistant can see. ${whereTo()}`, 403);
  const dirs: { name: string; path: string; git: boolean }[] = [];
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    if (d.name === '.git' || d.name === 'node_modules') continue;
    const full = path.join(dir, d.name);
    if (!(d.isDirectory() || (d.isSymbolicLink() && allowedFolder(full)))) continue;
    dirs.push({ name: d.name, path: full, git: fs.existsSync(path.join(full, '.git')) });
    if (dirs.length >= 500) break;
  }
  dirs.sort((a, b) => Number(a.name.startsWith('.')) - Number(b.name.startsWith('.')) || a.name.localeCompare(b.name));
  const isRoot = places.some((r) => r.path === dir);
  return { path: dir, parent: isRoot ? null : path.dirname(dir), git: !!gitRoot(dir), places, dirs };
}

// ---------------------------------------------------------------- git

function git(repo: string, args: string[]): string {
  // safe.directory: the folders belong to the session user, not this server's. No optional locks: a status here must
  // not write the repository's index. SEC-PATH: run AS the session user: the repository's own config (and the home's
  // ~/.gitconfig) is theirs, and git runs what it names (core.fsmonitor on a status or diff, …).
  const c = { file: 'git', args: [...hardenedGitArgs(), '-C', repo, ...args], env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' } as Record<string, string> };
  return execFileSync(c.file, c.args, { encoding: 'utf8', timeout: 20_000, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], env: c.env });
}
const tryGit = (repo: string, args: string[]) => {
  try {
    return git(repo, args).trim();
  } catch {
    return null;
  }
};

/** The top folder of the git repository `dir` is in, or null. */
export function gitRoot(dir: string): string | null {
  const top = tryGit(dir, ['rev-parse', '--show-toplevel']);
  return top ? (real(top) ?? top) : null;
}

export type Base = { sha: string; ref: string; label: string };

/** Local midnight of `now`, as git reads a date. */
const midnight = (now: Date) => new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();

/** The default branch a branch point is measured from: origin's HEAD, else main or master. */
function defaultBranch(repo: string): string | null {
  const o = tryGit(repo, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  if (o) return o;
  for (const b of ['main', 'master', 'origin/main', 'origin/master']) if (tryGit(repo, ['rev-parse', '--verify', '--quiet', `${b}^{commit}`])) return b;
  return null;
}

/**
 * The commit a diff compares the working tree with. `base`:
 * - 'auto' (default): HEAD when the folder has changes not committed yet, else the commit before HEAD (what the last
 *   commit changed);
 * - 'HEAD': the last commit (only what isn't committed); 'last-commit': the commit before HEAD;
 * - 'branch-point': where this branch left the default branch (origin's HEAD, main or master);
 * - 'today': the last commit before local midnight (everything changed today, committed or not);
 * - any other commit, branch or tag name ('main', 'v1.2', 'a1b2c3d', 'HEAD~3').
 */
export function resolveBase(repo: string, base = 'auto', spec = '.', now = new Date()): Base {
  const b = String(base || 'auto').trim();
  const head = tryGit(repo, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  const empty = (label: string): Base => ({ sha: EMPTY_TREE, ref: 'empty', label });
  if (!head) return empty('nothing yet (no commit in this repository)');
  const parent = () => tryGit(repo, ['rev-parse', '--verify', '--quiet', 'HEAD~1^{commit}']);
  const lc = b.toLowerCase();
  if (lc === 'auto') {
    const dirty = tryGit(repo, ['status', '--porcelain', '--untracked-files=normal', '--', spec]);
    if (dirty) return { sha: head, ref: 'HEAD', label: 'the last commit (changes not committed yet)' };
    const p = parent();
    return p ? { sha: p, ref: 'HEAD~1', label: 'the commit before the last one (what the last commit changed)' } : empty('nothing (the only commit: everything in it)');
  }
  if (lc === 'head') return { sha: head, ref: 'HEAD', label: 'the last commit (changes not committed yet)' };
  if (lc === 'last-commit' || lc === 'previous') {
    const p = parent();
    return p ? { sha: p, ref: 'HEAD~1', label: 'the commit before the last one (what the last commit changed)' } : empty('nothing (the only commit: everything in it)');
  }
  if (lc === 'branch-point' || lc === 'merge-base') {
    const main = defaultBranch(repo);
    if (!main) throw new VsCodeError(`${repo} has no main, master or origin/HEAD branch to measure a branch point from: give base a branch or commit`);
    const mb = tryGit(repo, ['merge-base', 'HEAD', main]);
    if (!mb) throw new VsCodeError(`HEAD and ${main} in ${repo} have no common commit`);
    if (mb === head) throw new VsCodeError(`HEAD is on ${main} in ${repo} (no branch point): use base "HEAD", "last-commit", "today" or a commit`);
    return { sha: mb, ref: `merge-base(HEAD, ${main})`, label: `where this branch left ${main} (${mb.slice(0, 7)})` };
  }
  if (lc === 'today') {
    const sha = tryGit(repo, ['rev-list', '-1', `--before=${midnight(now)}`, 'HEAD']);
    return sha ? { sha, ref: 'today', label: `the start of today (${sha.slice(0, 7)})` } : empty('nothing (the repository started today: everything in it)');
  }
  if (!/^[\w./~^@{}+-]{1,200}$/.test(b) || b.startsWith('-')) throw new VsCodeError(`base "${b}" is not a commit, branch or tag name`);
  const sha = tryGit(repo, ['rev-parse', '--verify', '--quiet', `${b}^{commit}`]);
  if (!sha) throw new VsCodeError(`there is no commit, branch or tag "${b}" in ${repo}`);
  return { sha, ref: b, label: `${b} (${sha.slice(0, 7)})` };
}

export type Side = { kind: 'file'; path: string } | { kind: 'git'; repo: string; sha: string; path: string; abs: string } | { kind: 'empty'; label: string; abs?: string };
export type Pair = { status: 'M' | 'A' | 'D' | 'R'; path: string; original: Side; modified: Side };

/** The working tree of `spec` (relative to `repo`) against `sha`, file by file, untracked files as added ones. */
export function gitPairs(repo: string, sha: string, spec = '.'): Pair[] {
  const out: Pair[] = [];
  const at = (p: string) => path.join(repo, p);
  const g = (p: string): Side => ({ kind: 'git', repo, sha, path: p, abs: at(p) });
  const f = (p: string): Side => ({ kind: 'file', path: at(p) });
  const e = (p: string): Side => ({ kind: 'empty', label: p, abs: at(p) });
  const parts = git(repo, ['diff', '--name-status', '-z', '-M', '--no-ext-diff', sha, '--', spec]).split('\0').filter((x, i, a) => x !== '' || i < a.length - 1);
  for (let i = 0; i < parts.length && parts[i]; ) {
    const st = parts[i]![0]!;
    if (st === 'R' || st === 'C') {
      const [from, to] = [parts[i + 1]!, parts[i + 2]!];
      out.push(st === 'R' ? { status: 'R', path: to, original: g(from), modified: f(to) } : { status: 'A', path: to, original: e(to), modified: f(to) });
      i += 3;
      continue;
    }
    const p = parts[i + 1]!;
    if (st === 'A') out.push({ status: 'A', path: p, original: e(p), modified: f(p) });
    else if (st === 'D') out.push({ status: 'D', path: p, original: g(p), modified: e(p) });
    else out.push({ status: 'M', path: p, original: g(p), modified: f(p) });
    i += 2;
  }
  for (const p of git(repo, ['ls-files', '--others', '--exclude-standard', '-z', '--', spec]).split('\0').filter(Boolean)) {
    if (!out.some((x) => x.path === p)) out.push({ status: 'A', path: p, original: e(p), modified: f(p) });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

// ---------------------------------------------------------------- canvas page snapshots (folders without git)

/** A canvas page's version folder (canvas/<item>/v<n>) and the version to compare it with, or null. */
function canvasSnapshot(dir: string, base: string | undefined): { cur: string; prev: string; label: string; item: string } | null {
  const root = real(paths.canvas);
  if (!root || !within(dir, root)) return null;
  const m = path.relative(root, dir).split(path.sep);
  if (m.length < 2 || !/^v\d+$/.test(m[1]!)) return null;
  const item = store.state.canvas.items.find((i) => i.id === m[0]);
  if (!item) return null;
  const n = Number(m[1]!.slice(1));
  const want = base && base !== 'auto' && base !== 'previous' && base !== 'last-commit' ? base : null;
  let prev: CanvasItem['versions'][number] | undefined;
  if (want) {
    const k = Number(String(want).replace(/^v/i, ''));
    prev = item.versions.find((v) => v.n === k && v.dir);
    if (!prev) throw new VsCodeError(`"${item.title}" has no version ${want} with files (base is a version: v1, v2 …)`);
  } else prev = [...item.versions].reverse().find((v) => v.n < n && v.dir);
  if (!prev?.dir) return null;
  return { cur: path.join(root, m[0]!, m[1]!), prev: real(prev.dir) ?? prev.dir, label: `version ${prev.n} of the canvas page "${item.title}"`, item: item.id };
}

function walk(dir: string, rel = '', out = new Map<string, string>()) {
  if (out.size > 5000) return out;
  for (const d of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    if (d.name === '.git' || d.name === 'node_modules') continue;
    const r = rel ? path.join(rel, d.name) : d.name;
    if (d.isDirectory()) walk(dir, r, out);
    else if (d.isFile()) out.set(r, path.join(dir, r));
  }
  return out;
}

function snapshotPairs(prev: string, cur: string): Pair[] {
  const a = walk(prev);
  const b = walk(cur);
  const out: Pair[] = [];
  for (const [r, p] of b) {
    const old = a.get(r);
    if (!old) out.push({ status: 'A', path: r, original: { kind: 'empty', label: r, abs: p }, modified: { kind: 'file', path: p } });
    else if (!fs.readFileSync(old).equals(fs.readFileSync(p))) out.push({ status: 'M', path: r, original: { kind: 'file', path: old }, modified: { kind: 'file', path: p } });
  }
  for (const [r, p] of a) if (!b.has(r)) out.push({ status: 'D', path: r, original: { kind: 'file', path: p }, modified: { kind: 'empty', label: r } });
  return out.sort((x, y) => x.path.localeCompare(y.path));
}

// ---------------------------------------------------------------- the diff plan

export type Plan = { folder: string; repo: string | null; base: Base | { sha: null; ref: string; label: string }; title: string; pairs: Pair[]; total: number };

/** What code_diff shows: the folder (or file) against its base, as pairs of sides for the extension. */
export function diffPlan(a: { folder?: string; file?: string; base?: string }, now = new Date()): Plan {
  if (!a.folder && !a.file) throw new VsCodeError('give folder or file');
  const target = a.file ? allowedFile(a.file) : allowedFolder(a.folder);
  if (!target) throw new VsCodeError(`${a.file ?? a.folder} is not a ${a.file ? 'file' : 'folder'} the assistant can see. ${whereTo()}`, 403);
  const dir = a.file ? path.dirname(target) : target;
  const name = path.basename(target);
  const repo = gitRoot(dir);
  if (repo) {
    const spec = path.relative(repo, target) || '.';
    const base = resolveBase(repo, a.base, spec, now);
    const all = gitPairs(repo, base.sha, spec);
    return { folder: a.file ? repo : target, repo, base, title: `${name}: changes since ${base.label}`, pairs: all.slice(0, MAX_PAIRS), total: all.length };
  }
  const snap = canvasSnapshot(dir, a.base);
  if (snap) {
    let all = snapshotPairs(snap.prev, snap.cur);
    if (a.file) all = all.filter((p) => p.modified.kind === 'file' && p.modified.path === target);
    return { folder: snap.cur, repo: null, base: { sha: null, ref: 'snapshot', label: snap.label }, title: `${name}: changes since ${snap.label}`, pairs: all.slice(0, MAX_PAIRS), total: all.length };
  }
  throw new VsCodeError(`${dir} is not a git repository and has no earlier snapshot (a canvas page's previous version) to compare with, so there is no diff to show. To diff it from now on: git init there and commit.`, 409);
}

// ---------------------------------------------------------------- commands for the extension

/**
 * A queued command. Every window with its folder open gets it once (`to`: the windows that have it), until one reports
 * it done: a tab closed or reloaded leaves its extension host running for a while (code-server keeps it for a
 * reconnect), and such a window, which nobody sees, must not be the only one to get it.
 */
export type Cmd = { id: string; folder: string; at: number; taken: number | null; to: Set<string>; result: Record<string, unknown> | null; body: Record<string, unknown>; once?: boolean };
const cmds: Cmd[] = [];
const wake = new Set<() => void>();
const poke = () => {
  for (const f of [...wake]) f();
};

/** The next change here (a command, a report, a page that comes or goes), or `ms`. */
const woken = (ms: number) =>
  new Promise<void>((r) => {
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      wake.delete(done);
      r();
    }
    wake.add(done);
  });

/** Queue a command for the VS Code window that has `folder` open. */
export function enqueue(folder: string, body: Record<string, unknown>, now = Date.now(), once = false): Cmd {
  for (let i = cmds.length - 1; i >= 0; i--) if (now - cmds[i]!.at > CMD_TTL_MS) cmds.splice(i, 1);
  const c: Cmd = { id: crypto.randomBytes(6).toString('hex'), folder, at: now, taken: null, to: new Set(), result: null, body, ...(once ? { once } : {}) };
  cmds.push(c);
  poke();
  return c;
}

/**
 * The panel's theme for VS Code: 'system' (VS Code follows the browser's light / dark, as a panel on System does) or
 * the panel's own choice, 'light' or 'dark'. A frame on another origin doesn't get the panel's colour scheme, so the
 * extension applies it (its poll says which it has applied; a change answers the poll at once). The last panel wins.
 */
let theme: 'system' | 'light' | 'dark' = 'system';
export function setTheme(mode: unknown) {
  if (mode !== 'system' && mode !== 'light' && mode !== 'dark') throw new VsCodeError('mode is system, light or dark');
  if (theme !== mode) {
    theme = mode;
    poke();
  }
  return theme;
}

/**
 * The commands for the window `win` with `folder` open that it hasn't had yet, waiting up to `ms` for one, or for a
 * theme other than the one it has `applied`.
 */
export async function takeFor(folder: string, ms = 25_000, win = 'w', applied: string | null = theme): Promise<Record<string, unknown>[]> {
  return (await poll(folder, ms, applied, win)).commands;
}

/**
 * The windows that poll, by folder: a command for one window only (code_run, code_state: `once`) goes to the newest
 * window with the folder open that polled lately. A tab closed or reloaded leaves its extension host running for a
 * while; the window that replaced it is newer.
 */
const windows = new Map<string, { folder: string; first: number; last: number }>();
const LIVE_MS = 45_000;
export function newestWindow(folder: string, now = Date.now()): string | null {
  let best: string | null = null;
  let first = -1;
  for (const [w, x] of windows) if (x.folder === folder && now - x.last <= LIVE_MS && x.first > first && !unseen(w)) (best = w), (first = x.first);
  return best;
}

/**
 * The VS Code pages that were loaded (serve), by their canvas token: the folder in their address, and their connections
 * to code-server now (upgrade). One without any is on nobody's screen: its window was closed, or it lost its network. Its
 * extension goes on for a while all the same, and must not take a command that a page on screen is waiting for.
 */
const pages = new Map<string, { folder: string; loaded: number; sockets: number }>();
const realOr = (folder: string) => real(folder) ?? folder;
export function pageLoaded(token: string, folder: string | null, now = Date.now()) {
  for (const [t, p] of pages) if (pages.size >= 200 && !p.sockets) pages.delete(t);
  pages.set(token, { folder: folder ? realOr(folder) : '', loaded: now, sockets: pages.get(token)?.sockets ?? 0 });
}
/** A connection of that page is there; call the answer when it is gone. */
export function pageConnected(token: string): () => void {
  const p = pages.get(token);
  if (p) p.sockets++;
  poke();
  let on = !!p;
  return () => {
    const now = on && pages.get(token);
    on = false;
    if (now && now.sockets) now.sockets--;
    poke();
  };
}
/** Is VS Code on somebody's screen with this folder? */
export const onScreen = (folder: string) => [...pages.values()].some((p) => p.sockets > 0 && p.folder === realOr(folder));
/** Is this window's page (the last one loaded with its folder before it first asked) on nobody's screen? */
function unseen(win: string): boolean {
  const w = windows.get(win);
  const all = w ? [...pages.values()].filter((p) => p.folder === w.folder) : [];
  const own = all.filter((p) => p.loaded <= w!.first).sort((a, b) => b.loaded - a.loaded)[0];
  return !!all.length && !own?.sockets;
}
/** Waits up to `ms` for VS Code to be on screen with this folder. */
async function shownWithin(folder: string, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; !onScreen(folder); ) {
    if (Date.now() >= end) return false;
    await woken(Math.min(end - Date.now(), 1000));
  }
  return true;
}
/** Why VS Code isn't there with this folder, as far as this server can tell. */
function notShown(folder: string) {
  const other = [...pages.values()].filter((p) => p.sockets > 0).at(-1);
  return other ? `VS Code is on screen with ${other.folder || 'no folder'} open, not with ${folder}` : 'no open Kriya page has VS Code on screen';
}

const seen = (win: string, folder: string, now: number) => {
  const w = windows.get(win);
  if (w && w.folder === folder) w.last = now;
  else windows.set(win, { folder, first: now, last: now });
  for (const [k, x] of windows) if (now - x.last > 10 * 60_000) windows.delete(k);
};

export async function poll(folder: string, ms = 25_000, applied: string | null = theme, win = 'w'): Promise<{ commands: Record<string, unknown>[]; theme: string }> {
  const f = real(folder) ?? folder;
  const end = Date.now() + ms;
  for (;;) {
    const now = Date.now();
    seen(win, f, now);
    const newest = newestWindow(f, now);
    const mine = unseen(win) ? [] : cmds.filter((c) => !c.result && !c.to.has(win) && c.folder === f && now - c.at <= CMD_TTL_MS && (!c.once || (!c.taken && newest === win)));
    if (mine.length) {
      for (const c of mine) (c.taken ??= now), c.to.add(win);
      poke();
      return { commands: mine.map((c) => ({ id: c.id, ...c.body })), theme };
    }
    if (now >= end || applied !== theme) return { commands: [], theme };
    await woken(Math.min(end - now, 5000));
  }
}

/** The extension's report on a command. */
export function report(id: unknown, result: Record<string, unknown>) {
  const c = cmds.find((x) => x.id === id);
  if (!c) return false;
  c.result = result;
  poke();
  return true;
}

/** A command's outcome, waiting up to `ms`: 'done' (with the extension's report), 'taken' (a window has it) or 'queued'. */
export async function outcome(c: Cmd, ms: number): Promise<{ state: 'done' | 'taken' | 'queued'; result?: Record<string, unknown> }> {
  const end = Date.now() + ms;
  while (!c.result && Date.now() < end) {
    await woken(Math.min(end - Date.now(), 1000));
  }
  return c.result ? { state: 'done', result: c.result } : { state: c.taken ? 'taken' : 'queued' };
}

/** Tests. */
export function _reset() {
  cmds.length = 0;
  windows.clear();
  pages.clear();
  theme = 'system';
  bridge = null;
}

/** A command no window took within the wait: never delivered later (a step or a click minutes late would surprise). */
export function cancel(c: Cmd, why = 'not delivered: no VS Code window took it in time') {
  if (!c.taken && !c.result) c.result = { ok: false, error: why };
}

// ---------------------------------------------------------------- the canvas item

/** The VS Code item on the canvas (open, or the newest closed one), or null. */
export function currentItem(): CanvasItem | null {
  const all = store.state.canvas.items.filter((i) => i.kind === 'tool' && i.tool === SLUG);
  return all.filter((i) => !i.closed).at(-1) ?? all.at(-1) ?? null;
}

/** The folder VS Code shows (its item's state), or null. */
export const itemFolder = (item: CanvasItem | null) => (typeof item?.state?.folder === 'string' ? (item.state.folder as string) : null);

/** Show VS Code on the canvas with `folder` open (one item: it reloads on the new folder); in front unless focus is false. */
export function openItem(folder: string, focus = true) {
  if (!available()) throw new VsCodeError('VS Code is not in this installation', 404);
  // NAT-VSC1: native, not fetched yet: fetch it; meanwhile the item shows the download (serve below).
  if (needsFetch()) void startFetch();
  const item = currentItem();
  const title = `VS Code · ${path.basename(folder) || folder}`;
  return canvas.openTool({ tool: SLUG, title, ...(item ? { item_id: item.id } : {}), state: { folder }, focus, front: focus });
}

/**
 * openItem, when VS Code may be on screen with another folder: that page goes, so it first gets the time to write down what
 * was just typed (the extension's `leave`; at once when nothing is unsaved). → the item, and what to say about it.
 */
async function openFolder(folder: string) {
  const others = [...new Set([...pages.values()].filter((p) => p.sockets > 0 && p.folder && p.folder !== realOr(folder)).map((p) => p.folder))];
  const unsaved: string[] = [];
  let unknown = false;
  await Promise.all(others.map(async (from) => {
    const c = enqueue(from, { type: 'leave' }, Date.now(), true);
    const o = await outcome(c, 10_000);
    cancel(c);
    if (o.state !== 'done' || o.result?.ok === false) unknown = true;
    else if (Array.isArray(o.result?.unsaved)) unsaved.push(...(o.result.unsaved as string[]));
  }));
  const shown = openItem(folder);
  return {
    shown,
    left: {
      ...(unsaved.length ? { unsaved, unsaved_note: 'Not saved in the folder VS Code had open before: VS Code kept these edits and shows them again when that folder is opened. Tell the user.' } : {}),
      ...(unknown ? { unsaved_unknown: 'VS Code did not say whether the folder it had open before had unsaved edits. Tell the user to look there.' } : {}),
    },
  };
}

/** The folder a file opens in: the one VS Code has open when the file is in it, else its repository's top, else its own. */
function folderFor(file: string): string {
  const open = itemFolder(currentItem());
  if (open && within(file, open) && allowedFolder(open)) return open;
  const repo = gitRoot(path.dirname(file));
  if (repo && allowedFolder(repo)) return repo;
  return path.dirname(file);
}

const WAIT_MS = () => Number(process.env.UPA_VSCODE_WAIT_MS) || 20_000;
const deliveryNote = (o: { state: string; result?: Record<string, unknown> }, folder: string) =>
  o.state === 'done'
    ? o.result?.ok === false
      ? `VS Code could not do it: ${o.result.error}`
      : 'done in VS Code'
    : o.state === 'taken'
      ? 'VS Code has it (still working on it)'
      : `queued, not done yet: ${onScreen(folder) ? 'VS Code is on screen but has not answered' : notShown(folder)}. It is done if VS Code opens there within ten minutes`;

// ---------------------------------------------------------------- the verbs

export async function codeOpen(a: { folder?: string; file?: string; line?: number; column?: number; desktop?: boolean }): Promise<Record<string, any>> {
  if (!a.folder && !a.file) throw new VsCodeError('give folder (and optionally file and line) or file');
  const file = a.file ? allowedFile(a.file) : null;
  if (a.file && !file) throw new VsCodeError(`${a.file} is not a file the assistant can see (or it doesn't exist). ${whereTo()}`, 403);
  let folder = a.folder ? allowedFolder(a.folder) : null;
  if (a.folder && !folder) throw new VsCodeError(`${a.folder} is not a folder the assistant can see (or it doesn't exist). ${whereTo()}`, 403);
  if (file && folder && !within(file, folder)) folder = null;
  folder ??= folderFor(file!);
  // The user's own desktop VS Code, when they asked for it (NAT-VSC1: offered when code-server can't be fetched).
  if (a.desktop) {
    if (!isNative()) throw new VsCodeError('desktop: true opens the VS Code installed on the computer Kriya runs on: only on a native install', 400);
    const opened = openDesktopVsCode(folder, { file, line: a.line, column: a.column });
    return {
      item_id: '',
      mode: 'desktop' as const,
      binary: opened.binary,
      folder,
      ...(file ? { file, line: a.line ?? null } : {}),
      shown: `Opened in the desktop VS Code on this computer (${opened.binary})`,
    };
  }
  await fetchOrOffer();
  const { shown, left } = await openFolder(folder);
  const fetching = fetchNote();
  if (!file) return { item_id: shown.item_id, folder, ...left, ...(fetching ? { shown: 'The canvas shows the download of VS Code', ...fetching } : await inFront(folder, ' with the folder open')) };
  const c = enqueue(folder, { type: 'open', file, ...(a.line ? { line: a.line } : {}), ...(a.column ? { column: a.column } : {}) });
  if (fetching) return { item_id: shown.item_id, folder, ...left, file, line: a.line ?? null, delivery: 'queued', ...fetching };
  const o = await outcome(c, WAIT_MS());
  return { item_id: shown.item_id, folder, ...left, file, line: a.line ?? null, delivery: o.state, note: deliveryNote(o, folder) };
}

export async function codeDiff(a: { folder?: string; file?: string; base?: string }): Promise<Record<string, any>> {
  const plan = diffPlan(a);
  const folder = a.file && itemFolder(currentItem()) && within(allowedFile(a.file) ?? '', itemFolder(currentItem())!) ? itemFolder(currentItem())! : plan.folder;
  await fetchOrOffer();
  const { shown, left } = await openFolder(folder);
  const fetching = fetchNote();
  const files = plan.pairs.map((p) => `${p.status} ${p.path}`);
  if (!plan.pairs.length) return { item_id: shown.item_id, folder, ...left, base: plan.base, files: [], note: `no changes since ${plan.base.label}: nothing to diff (VS Code is open on the folder)`, ...(fetching ? { installing: fetching.installing } : {}) };
  const c = enqueue(folder, { type: 'diff', title: plan.title, pairs: plan.pairs.map((p) => ({ original: p.original, modified: p.modified })) });
  if (fetching) return { item_id: shown.item_id, folder, ...left, base: plan.base, files, delivery: 'queued', ...fetching };
  const o = await outcome(c, WAIT_MS());
  return { item_id: shown.item_id, folder, ...left, base: plan.base, files, ...(plan.total > plan.pairs.length ? { shown_files: plan.pairs.length, total_files: plan.total } : {}), delivery: o.state, note: deliveryNote(o, folder) };
}

/** What to say once VS Code was brought to the front: whether a page really has it. */
async function inFront(folder: string, more = '') {
  const on = await shownWithin(folder, Math.min(WAIT_MS(), 5000)); // it is there in two or three seconds, or nobody looks
  return { on_screen: on, shown: on ? `VS Code is in front on the canvas${more}` : `VS Code is not on screen yet: ${notShown(folder)}` };
}

export function codeFocus() {
  const item = currentItem();
  const folder = itemFolder(item);
  if (!item || !folder) throw new VsCodeError('VS Code is not on the canvas yet: code_open({folder}) first');
  const r = canvas.openTool({ tool: SLUG, item_id: item.id, focus: true, front: true });
  return { item_id: r.item_id, folder };
}
/** The verb: brought to the front, and whether a page has it. */
export async function codeFocused() {
  const r = codeFocus();
  return { ...r, ...(await inFront(r.folder)) };
}

// ---------------------------------------------------------------- code_run / code_state (VSC2)

/** The settings of the assistant's hand in VS Code (Settings → Code & files → VS Code): state/vscode-bridge.json. */
export type Bridge = { terminalTyping: boolean };
let bridge: Bridge | null = null;
const bridgeFile = () => path.join(paths.state, 'vscode-bridge.json');
export function bridgeSettings(): Bridge {
  if (!bridge) {
    try {
      const j = JSON.parse(fs.readFileSync(bridgeFile(), 'utf8'));
      bridge = { terminalTyping: j?.terminalTyping === true };
    } catch {
      bridge = { terminalTyping: false };
    }
  }
  return bridge;
}
export function setBridgeSettings(patch: unknown): Bridge {
  const p = (patch ?? {}) as Record<string, unknown>;
  if (p.terminalTyping !== undefined && typeof p.terminalTyping !== 'boolean') throw new VsCodeError('terminalTyping is true or false');
  bridge = { ...bridgeSettings(), ...(typeof p.terminalTyping === 'boolean' ? { terminalTyping: p.terminalTyping } : {}) };
  atomicWrite(bridgeFile(), JSON.stringify(bridge));
  return bridge;
}
registerOneSetting({
  key: 'vscode.terminalTyping',
  category: 'code',
  title: 'Let the assistant type into VS Code’s terminal (code_run sendSequence)',
  shape: 'on | off',
  approval: 'ask',
  get: () => bridgeSettings().terminalTyping,
  set: (v) => {
    const on = v === 'on' || v === true ? true : v === 'off' || v === false ? false : null;
    if (on === null) throw new Error('on or off');
    setBridgeSettings({ terminalTyping: on });
    return { note: on ? 'The assistant may now type into VS Code’s terminal.' : 'The assistant can no longer type into VS Code’s terminal.' };
  },
});

/** Is code_run allowed to ask for this, files and all? */
export function judge(command: unknown, args: unknown): Verdict {
  let v = checkCommand(command, bridgeSettings());
  if (v.ok) v = checkArgs(command as string, args);
  if (v.ok)
    for (const p of argPaths(command as string, (args ?? []) as unknown[])) {
      if (!allowedFile(p) && !allowedFolder(p)) return { ok: false, reason: `${p} is not a file or folder the assistant can see (or it doesn't exist). ${whereTo()}` };
    }
  return v;
}

/** Every code_run in the audit log (state/guard-audit.jsonl, the launchpad's Audit view), allowed or refused. */
function logRun(command: string, args: unknown, v: Verdict) {
  try {
    const a = JSON.stringify(args ?? []);
    audit({ kind: 'verb', tool: SLUG, action: `code_run ${command}`.slice(0, 220), result: v.ok ? 'allowed' : 'refused', session: 'master', target: a === '[]' ? null : a.slice(0, 300), ...(v.ok ? {} : { reason: v.reason.slice(0, 300) }), untrusted: [] });
  } catch (e) {
    console.error('vscode: the audit log failed:', (e as Error).message);
  }
}

/**
 * The folder VS Code has open, the canvas item showing it (opened again when it was closed; in front when `front`).
 * Without one: says so plainly (code_open picks the folder).
 */
function shownFolder(front: boolean): { item_id: string; folder: string; reopened: boolean } {
  if (!available()) throw new VsCodeError('VS Code is not in this installation', 404);
  const fetching = fetchNote();
  if (fetching) throw new VsCodeError(`VS Code is not on the canvas yet: ${fetching.note}`, 409);
  const item = currentItem();
  const folder = itemFolder(item) ? allowedFolder(itemFolder(item)) : null;
  if (!item || !folder) throw new VsCodeError('VS Code is not open on the canvas: code_open({folder}) first (the folder its commands work in), then code_run / code_state.', 409);
  if (item.closed) return { item_id: openItem(folder, true).item_id, folder, reopened: true };
  // Kriya's focused item may have no window: the OS view's was closed, or Kriya was opened again.
  if (front && (store.state.canvas.focus !== item.id || !onScreen(folder))) canvas.openTool({ tool: SLUG, item_id: item.id, focus: true, front: true });
  return { item_id: item.id, folder, reopened: false };
}

const notAnswered = (o: { state: string }, reopened: boolean, folder: string) =>
  o.state === 'taken'
    ? 'VS Code has it and is still working on it'
    : reopened
      ? 'VS Code was closed: it is open again on the canvas but had not loaded within the wait; ask again in a moment'
      : `no VS Code window answered within the wait (${onScreen(folder) ? 'VS Code is on screen, but it may still be loading' : `${notShown(folder)}; code_focus shows it`}): nothing was done`;

export async function codeRun(a: { command?: string; args?: unknown[] }) {
  const command = String(a.command ?? '');
  const args = a.args ?? [];
  const v = judge(command, args);
  logRun(command, args, v);
  if (!v.ok) throw new VsCodeError(v.reason, 403);
  const shown = shownFolder(true);
  const c = enqueue(shown.folder, { type: 'run', command, args }, Date.now(), true);
  // The debug helpers wait for the debugger to stop (up to 30 s in the extension).
  const o = await outcome(c, /^kriya\.(debug|waitForStop)$/.test(command) ? Math.max(WAIT_MS(), 40_000) : WAIT_MS());
  if (o.state === 'queued') cancel(c);
  if (o.state !== 'done') return { item_id: shown.item_id, command, delivery: o.state, note: notAnswered(o, shown.reopened, shown.folder) };
  if (o.result?.ok === false) throw new VsCodeError(`VS Code could not run ${command}: ${o.result.error}`, 422);
  const { ok: _ok, ...rest } = o.result ?? {};
  return { command, ...rest };
}

export async function codeState() {
  const shown = shownFolder(false);
  const c = enqueue(shown.folder, { type: 'state' }, Date.now(), true);
  const o = await outcome(c, WAIT_MS());
  if (o.state === 'queued') cancel(c);
  if (o.state !== 'done') return { item_id: shown.item_id, folder: shown.folder, running: false, delivery: o.state, note: notAnswered(o, shown.reopened, shown.folder) };
  if (o.result?.ok === false) throw new VsCodeError(`VS Code could not say: ${o.result.error}`, 422);
  return { item_id: shown.item_id, running: true, ...((o.result?.state as Record<string, unknown>) ?? {}) };
}

/**
 * canvas_check on VS Code: what the one on the person's screen says. It is not opened a second time to look at it: that
 * would be another window on the same folder, and later commands could go to it instead of the one the person sees.
 */
export async function look(item: CanvasItem): Promise<{ ok: boolean; problem?: string; text?: string; note: string }> {
  const note = 'VS Code is not opened a second time for a check, so there is no screenshot: this is what the VS Code on the person’s screen says.';
  const folder = itemFolder(item);
  const fetching = fetchNote();
  if (fetching) return { ok: false, problem: fetching.note, note };
  if (!folder) return { ok: false, problem: 'VS Code has no folder open: code_open({folder}) first.', note };
  if (item.closed || !onScreen(folder)) return { ok: false, problem: `${item.closed ? 'VS Code was closed on the canvas' : notShown(folder)}: code_focus shows it.`, note };
  const c = enqueue(folder, { type: 'state' }, Date.now(), true);
  const o = await outcome(c, WAIT_MS());
  if (o.state === 'queued') cancel(c);
  if (o.state !== 'done' || o.result?.ok === false) return { ok: false, problem: `VS Code is on screen with ${folder} open but did not answer${o.result?.error ? `: ${o.result.error}` : ' (it may still be loading)'}.`, note };
  const st = (o.result?.state ?? {}) as { active_editor?: { file?: string; line?: number } | null };
  return { ok: true, text: `VS Code is on screen with ${folder} open${st.active_editor?.file ? `, at ${st.active_editor.file}:${st.active_editor.line}` : ', no file in front'}.`, note };
}

// ---------------------------------------------------------------- serving it

/** Start code-server (once) and return its port. */
export async function ensure(): Promise<number> {
  const tool = getTool(SLUG);
  if (!tool || tool.source !== 'builtin' || !codeServerVersion()) throw new VsCodeError(needsFetch() ? 'VS Code is being set up (Settings → VS Code)' : 'VS Code is not in this installation', needsFetch() ? 503 : 404);
  stopWhenIdle(APP_KEY, Math.max(1, Number(process.env.UPA_VSCODE_IDLE_MIN) || 15) * 60_000);
  const dir = codeServerDir();
  const env: Record<string, string> = { KRIYA_VSCODE_API: apiUrl(), KRIYA_CODE_SERVER_DIR: dir, UPA_BASE: `/tools/${SLUG}/app/` };
  if (process.env.KRIYA_VSCODE_DATA) env.KRIYA_VSCODE_DATA = process.env.KRIYA_VSCODE_DATA;
  else if (isNative()) env.KRIYA_VSCODE_DATA = vsInstall.vscodeDataDir();
  // NAT-VSC1: the release Kriya fetched gets this Kriya's extension (a Kriya upgrade brings its new one).
  if (isNative() && !process.env.KRIYA_CODE_SERVER_DIR) vsInstall.refreshKriyaControl(dir);
  return ensureApp(APP_KEY, path.join(tool.dir, 'start.sh'), env, { KRIYA_VSCODE_KEY: KEY });
}

/**
 * The browser sends this server's sign-in cookie to the canvas origin too (cookies are per host, not port): it never
 * reaches code-server, which runs as the session user. Its own cookies (none with --auth none) would pass.
 */
export function withoutOurCookie(req: http.IncomingMessage) {
  const ours = new Set([config.cookieName, config.legacyCookieName].filter(Boolean));
  const kept = String(req.headers.cookie ?? '')
    .split(/;\s*/)
    .filter((c) => c && !ours.has(c.split('=')[0]!.trim()));
  if (kept.length) req.headers.cookie = kept.join('; ');
  else delete req.headers.cookie;
}

/** An HTTP request for the app (http.ts, after the canvas token and the CSP): to code-server, the Host header kept. */
export async function serve(req: http.IncomingMessage, res: http.ServerResponse, upstreamPath: string, token?: string) {
  if (needsFetch()) return settingUp(res, upstreamPath);
  const at = new URL(upstreamPath, 'http://local');
  if (token && req.method === 'GET' && at.pathname === '/') pageLoaded(token, at.searchParams.get('folder'));
  const port = await ensure();
  withoutOurCookie(req);
  return proxy(req, res, port, upstreamPath, true);
}

/**
 * VS Code asked for on the panel's own port (http.ts): the panel framed it there (canvasframe.js). That frame is an
 * opaque origin (the sandbox, csp.ts), where VS Code's workbench can't start (no localStorage, IndexedDB or service
 * worker): it stayed a blank white page (fix/0411-vscode-blank). Say what is wrong and what to do instead. `why` is the
 * check that failed, as the panel saw it (VSC3, canvasframe.js notHereWhy):
 * - token: the canvas token was refused: the panel page is from before Kriya restarted (panel tokens live in memory);
 * - insecure: the panel is on plain http at an address other than this computer (no secure context, no panel token);
 * - origin (or anything else): the canvas origin doesn't answer from the browser.
 * os: in a window of the OS view, which has no Reload of its own.
 */
export function needsCanvasOrigin(res: http.ServerResponse, why?: string | null, os = false) {
  const offset = config.canvasPort ? config.canvasPort - config.port : 0;
  const where = config.canvasUrl
    ? `the canvas origin, ${config.canvasUrl.replace(/[<>&"]/g, '')}`
    : offset
      ? `the canvas origin: this panel's port + ${offset} (behind tailscale serve or a forwarder, that port has to be passed too)`
      : 'the canvas origin, which is turned off on this server (UPA_CANVAS_PORT=0)';
  const kind = why === 'token' || why === 'insecure' ? why : 'origin';
  const say = {
    token: ['VS Code can\'t open: Kriya restarted', `<p>This panel page is from before Kriya restarted, so the server no longer knows it and refused to open VS Code for it. Nothing is wrong with the network.</p><p><b>Reload the panel</b> (F5${os ? '' : ', or Reload in the banner at the top'}) to reconnect VS Code.</p>`],
    insecure: ['VS Code can\'t open on this address', '<p>This panel is open over plain http on an address other than this computer (a LAN address such as http://192.168.x.x). Browsers don\'t give such a page what VS Code needs (a secure context), and the panel can\'t start VS Code for it.</p><p>Open Kriya through its <b>HTTPS</b> address (the tailnet one, https://&lt;machine&gt;.ts.net:&lt;port&gt;), or on this computer through http://localhost.</p>'],
    origin: ['VS Code can\'t open on this address', `<p>VS Code runs on ${where}. This browser couldn't reach it, so the panel opened VS Code on its own port, where it can't start.</p><p>The panel keeps trying${os ? ', and VS Code opens here by itself when it answers' : ': press Reload above'}. If you reach the panel through a forwarder or a proxy, it has to pass the canvas origin's port as well.</p>`],
  }[kind];
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': NOTICE_CSP });
  res.end(`<!doctype html><meta charset="utf-8"><title>VS Code</title>
<style>body{font:15px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;color:#334;background:#f6f7fb}
@media (prefers-color-scheme:dark){body{color:#dde;background:#1e1f24}}main{max-width:36em;padding:24px}h1{font-size:18px;margin:0 0 8px}</style>
<main id="kriya-vscode-needs-canvas-origin" data-why="${kind}"><h1>${say[0]}</h1>
${say[1]}</main>`);
}

/**
 * NAT-VSC1: the VS Code item while code-server is fetched (native, first use): the download's progress, a page that
 * reloads itself every 2 s and becomes VS Code when it is there; or why it can't be, and what to do instead.
 */
export function settingUp(res: http.ServerResponse, upstreamPath = '/') {
  const st = vsInstall.status();
  if (canFetch() && (st.state === 'not-installed')) void startFetch();
  const now = vsInstall.status();
  const busy = now.state === 'downloading' || now.state === 'installing' || now.state === 'not-installed';
  const mb = (n?: number | null) => Math.round((n ?? 0) / 1048576);
  const pct = now.size ? Math.min(100, Math.floor(((now.bytes ?? 0) / now.size) * 100)) : 0;
  const esc = (t: string) => t.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);
  const steps: Record<string, string> = { download: 'Downloading', unpack: 'Unpacking', licence: 'Checking licences', patch: 'Applying security fixes', extension: 'Adding Kriya’s extension', check: 'Checking it starts' };
  const desk = findDesktopVsCode();
  const [title, body] = busy
    ? [
        'Setting up VS Code',
        `<p>${now.state === 'installing' ? esc(steps[now.step ?? ''] ?? 'Installing') + '…' : `Downloading VS Code for the canvas (code-server ${esc(now.version)}): ${mb(now.bytes)} of ${mb(now.size)} MB.`}</p>
<progress max="100" value="${now.state === 'installing' ? 100 : pct}"></progress>
<p class="s">Only the first time. It opens here by itself when it’s ready.</p>`,
      ]
    : [
        'VS Code can’t open on the canvas here',
        `<p>${
          now.state === 'unsupported'
            ? `VS Code for the canvas has no build for this computer (${esc(process.platform)} ${esc(process.arch)}).`
            : now.state === 'disabled'
              ? 'Downloading VS Code for the canvas is turned off on this computer.'
              : `The download didn’t work: ${esc(now.error ?? 'unknown error')}.`
        }</p><p>${now.state === 'error' ? 'Try again from <b>Settings → VS Code</b>. ' : ''}${desk ? 'You can also open the folder in the VS Code installed on this computer: ask the assistant, or use <b>Settings → VS Code</b>.' : ''}</p>`,
      ];
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(`<!doctype html><meta charset="utf-8"><title>VS Code</title>${busy ? `<meta http-equiv="refresh" content="2">` : ''}
<style>body{font:15px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;color:#334;background:#f6f7fb}
@media (prefers-color-scheme:dark){body{color:#dde;background:#1e1f24}}main{max-width:36em;padding:24px}h1{font-size:18px;margin:0 0 8px}
progress{width:100%;height:10px}.s{opacity:.7;font-size:13px}</style>
<main id="kriya-vscode-setting-up" data-state="${now.state}" data-path="${esc(upstreamPath.slice(0, 200))}"><h1>${title}</h1>
${body}</main>`);
}

const UPGRADE = /^\/_c\/([\w-]{32})\/tools\/vscode\/app(\/[^?#]*)?(\?.*)?$/;

/**
 * A WebSocket for VS Code (its connection to code-server): only under a live canvas token of the VS Code app. While
 * it is open, the token's idle time doesn't run out. Returns false when the request isn't one of these.
 */
export function upgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): boolean {
  const m = String(req.url ?? '').match(UPGRADE);
  if (!m) return false;
  const grant = canvasOrigin.lookup(m[1]!);
  if (!grant) return (refuseUpgrade(socket, 401, 'this page’s canvas token expired: reload it from the panel'), true);
  if (grant.scope.kind !== 'tool' || grant.scope.slug !== SLUG) return (refuseUpgrade(socket, 403, 'outside this page’s canvas scope'), true);
  ensure().then(
    (port) => {
      const keep = setInterval(() => canvasOrigin.lookup(m[1]!), 60_000);
      socket.once('close', () => clearInterval(keep));
      withoutOurCookie(req);
      proxyUpgrade(req, socket, head, port, (m[2] || '/') + (m[3] ?? ''), () => {
        const gone = pageConnected(m[1]!);
        if (socket.destroyed) gone();
        else socket.once('end', gone).once('close', gone); // (end: the page left; code-server may take a while to let go)
      });
    },
    (e) => refuseUpgrade(socket, 503, (e as Error).message),
  );
  return true;
}

// ---------------------------------------------------------------- routes

type Json = (res: http.ServerResponse, status: number, body: unknown) => void;

const keyOk = (req: http.IncomingMessage) => {
  const k = String(req.headers['x-kriya-vscode'] ?? '');
  return k.length === KEY.length && crypto.timingSafeEqual(Buffer.from(k), Buffer.from(KEY));
};

/** The extension's calls (no cookie: this server's key). */
export async function extRoute(req: http.IncomingMessage, res: http.ServerResponse, url: URL, json: Json, readJson: (r: http.IncomingMessage) => Promise<any>): Promise<boolean> {
  if (!url.pathname.startsWith('/api/vscode-ext/')) return false;
  if (!keyOk(req)) return (json(res, 401, { error: 'not this server’s VS Code' }), true);
  if (url.pathname === '/api/vscode-ext/next' && req.method === 'GET') {
    let gone = false;
    res.once('close', () => (gone = true));
    const win = (url.searchParams.get('window') ?? '').slice(0, 64) || crypto.randomBytes(6).toString('hex');
    const r = await poll(url.searchParams.get('folder') ?? '', Math.min(30_000, Number(url.searchParams.get('wait')) || 25_000), url.searchParams.get('theme'), win);
    // The window went away while it waited: it may have them again when it comes back.
    if (gone)
      for (const c of cmds)
        if (r.commands.some((x) => x.id === c.id)) {
          c.to.delete(win);
          if (!c.to.size) c.taken = null;
        }
    return (json(res, 200, r), true);
  }
  if (url.pathname === '/api/vscode-ext/done' && req.method === 'POST') {
    const b = await readJson(req);
    const { id, ...rest } = b ?? {};
    return (json(res, report(id, rest) ? 200 : 404, { ok: true }), true);
  }
  return (json(res, 404, { error: 'not found' }), true);
}

/** Where VS Code comes from here, for the panel (Settings → VS Code, the picker). */
export function installInfo() {
  const native = isNative();
  const own = !native || !!process.env.KRIYA_CODE_SERVER_DIR;
  let desktop: string | null = null;
  try {
    desktop = native ? findDesktopVsCode() : null;
  } catch {}
  return {
    native,
    // 'bundled': code-server comes with the installation (KRIYA_CODE_SERVER_DIR, the Docker image) or there is none.
    install: own ? { state: codeServerVersion() ? 'ready' : 'none', version: codeServerVersion(), bundled: true } : vsInstall.status(),
    desktop,
  };
}

/** The panel's calls (signed in, on the panel's port: never a canvas page's token): status, the folder picker, open, the theme. */
export async function panelRoute(req: http.IncomingMessage, res: http.ServerResponse, url: URL, json: Json, readJson: (r: http.IncomingMessage) => Promise<any>): Promise<boolean> {
  const p = url.pathname;
  if (!p.startsWith('/api/vscode')) return false;
  try {
    if (p === '/api/vscode' && req.method === 'GET') {
      const item = currentItem();
      return (json(res, 200, { available: available(), version: codeServerVersion(), folder: item && !item.closed ? itemFolder(item) : null, places: roots(), ...installInfo() }), true);
    }
    // NAT-VSC1: Settings → VS Code: fetch code-server now (or again after a failure), remove it, or open a folder in the
    // desktop VS Code instead.
    if (p === '/api/vscode/install' && req.method === 'POST') {
      if (!canFetch()) throw new VsCodeError(isNative() ? 'VS Code for the canvas can’t be downloaded on this computer' : 'VS Code comes with this installation', 409);
      void startFetch();
      return (json(res, 200, installInfo()), true);
    }
    if (p === '/api/vscode/uninstall' && req.method === 'POST') {
      if (!isNative() || process.env.KRIYA_CODE_SERVER_DIR) throw new VsCodeError('only a VS Code Kriya downloaded can be removed', 409);
      stopApp(APP_KEY);
      try {
        vsInstall.uninstall();
      } catch (e) {
        throw new VsCodeError((e as Error).message, 409);
      }
      return (json(res, 200, installInfo()), true);
    }
    if (p === '/api/vscode/desktop' && req.method === 'POST') {
      const b = await readJson(req);
      const folder = allowedFolder(b?.folder);
      if (!folder) throw new VsCodeError(`${b?.folder} is not a folder the assistant can see. ${whereTo()}`, 403);
      if (!isNative()) throw new VsCodeError('only on a native install', 409);
      const o = openDesktopVsCode(folder);
      return (json(res, 200, { folder, binary: o.binary }), true);
    }
    if (p === '/api/vscode/theme' && req.method === 'POST') return (json(res, 200, { theme: setTheme((await readJson(req))?.mode) }), true);
    if (p === '/api/vscode/bridge' && req.method === 'GET') return (json(res, 200, { ...bridgeSettings(), available: available(), ...installInfo() }), true);
    if (p === '/api/vscode/bridge' && req.method === 'POST') return (json(res, 200, { ...setBridgeSettings(await readJson(req)), available: available(), ...installInfo() }), true);
    if (p === '/api/vscode/folders' && req.method === 'GET') return (json(res, 200, listFolders(url.searchParams.get('path'))), true);
    if (p === '/api/vscode/open' && req.method === 'POST') {
      const b = await readJson(req);
      const folder = allowedFolder(b?.folder);
      if (!folder) throw new VsCodeError(`${b?.folder} is not a folder the assistant can see. ${whereTo()}`, 403);
      const { shown, left } = await openFolder(folder);
      return (json(res, 200, { ...shown, folder, ...left }), true);
    }
  } catch (e) {
    if (e instanceof VsCodeError) return (json(res, e.status, { error: e.message }), true);
    throw e;
  }
  return false;
}
