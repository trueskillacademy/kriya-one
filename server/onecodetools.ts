import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { config, paths, splitPathList } from './config.ts';
import { embedding } from './onefilesearch.ts';
import { registerOneSetting } from './onesettingsreg.ts';
import { isNative } from './runtime.ts';
import { hardenedGitArgs } from './safeenv.ts';
import { beforeStartCheck } from './toolguard.ts';
import { loadTools, setOptIn } from './tools.ts';

// Kriya One: code tools (item 3, docs/kriya-one/CODE-TOOLS.md), each a setting in Settings → Code & files.
// - Graphviz: the system's `dot`, when installed; the setting only says whether the master's CLAUDE.md tells it to
//   draw diagrams with `dot`.
// - gortex (https://github.com/zzet/gortex, Apache-2.0): a code knowledge graph as an MCP server. Downloaded only when
//   turned on: the release pinned below, its sha256 checked, unpacked to $UPA_HOME/opt/gortex/<version>/gortex. Then a
//   user tool $UPA_HOME/tools/code-graph (an MCP stdio server through run.sh, read-only navigation tools, for the master
//   and workers), its daemon as the sessions' user with its state (HOME) in $UPA_HOME/state/gortex and telemetry off.
//   MCP only: never `gortex init`/`install` (their Read/Grep/Glob hooks would fight Kriya's own). Off: the tool goes
//   and the daemon stops; the download stays until "Remove download".
//
// 0.4.14 (GX, the founder's decisions of 6 Dec):
// - gortex indexes ONLY the repos the user selected (Settings → Code tools → Repos gortex indexes): never a worktree, a
//   /tmp checkout or a worker's folder by itself. A worktree or another clone of a selected repo (same origin) uses
//   that repo's graph; a worker elsewhere gets no code-graph tool. The upgrade from 0.4.13 keeps the main checkouts it
//   had tracked (marked "carried over") and drops the rest.
// - Dependencies and build output are never indexed: gortex's own skips (node_modules, vendor, .venv, dist, build, …,
//   and .gitignore) plus GORTEX_EXCLUDES; a repo over the file cap is refused with a warning.
// - The daemon runs with GOMEMLIMIT under a supervisor (an RSS hard limit: killed and restarted with backoff; a start
//   waits for free memory); it was OOM-killed at ~6 GB in the container on 4 Dec.
// - Nothing waits on gortex: code_graph_track answers at once (gortex indexes in the background), boot reconciles in
//   the background, the card reads cached state, and the tool's MCP server is a proxy (gortexproxy.mjs) that answers
//   "warming up / unavailable" at once when the daemon is down or slow.
//
// 0.4.15 (GX2-GX4, the founder's GO of 7 Dec, after a diagnosis of a stuck code graph):
// - Embeddings without downtime (GX3): gortex 0.64.11 embeds a store without vectors inside its warm-up and answers no
//   graph query until that is done (636 s for ~57k items on 7 Dec). Turning the switch on now builds the vectors in a
//   shadow daemon (its own HOME, a copy of the store) while the live one, embeddings off, keeps answering; when the
//   shadow is ready the store is swapped and the live daemon restarts with them (a few seconds). The card shows n/N
//   and the minutes left. The vectors are kept per service and model (st.vectorsFor).
// - Vendored bundles (GX3): GORTEX_EXCLUDES v2 (three.js, jQuery, *.bundle.js, *.umd.js, vendor*/ …) and, per repo,
//   files over 256 KB or with a library's @license banner go into the repo's .gortexignore (Kriya's block; the file
//   is kept out of git status through .git/info/exclude). gortex's own max_file_size works only in a repo's
//   .gortex.yaml in 0.64.11 (not the global config: measured), so the size cap is this list.
// - Worktrees (GX4): a session in a worktree of a selected repo stays in its folder: gortex serves the worktree as an
//   automatic overlay (the branch's own commits and changes; refreshed by itself after a commit or checkout) and says
//   in each answer whether it was exact and fresh; the proxy turns exact:false / fresh:false into a note.
// - The assistant may ask to add a repo (GX2): settings_change codetools.gortexRepos, an approval card with the path,
//   size and file count; only inside the folders the assistant works in (repoRoots); the master only.
//
// - Web DevTools (DT1, 0.4.14: tools/web-devtools, Google's chrome-devtools-mcp, Apache-2.0, in the image): a clean
//   test Chromium with DevTools for the web apps workers build. Off by default; "workers" puts it in workers'
//   sessions (never the master's: its ~30 tools' schemas cost every session tokens, and the master delegates web work).

// The pinned release (update all three together; sha256 from the release's checksums.txt, cosign-signed).
export const GORTEX_VERSION = '0.64.11';
export const GORTEX_SHA256: Record<string, string> = {
  amd64: 'dc137254d81fa1dca6a3db4239f2d3c045dbbca66b0b07870b4e512d256a2bc7',
  arm64: '4a6d0ed502673c86451608ad625b52601054a630af627de911a7c6f9d01eeeb0',
};
const gortexUrl = (version: string, arch: string) => `https://github.com/zzet/gortex/releases/download/v${version}/gortex_linux_${arch}.tar.gz`;
/**
 * The MCP tool surface the sessions get: gortex's `nav` preset (21 read-only tools, ~56 KB of schema; `readonly` is
 * 145 tools, ~222 KB, which would eat the tokens gortex saves) plus impact analysis. No edit verbs: those would bypass
 * Kriya's hooks.
 */
export const GORTEX_TOOLS = 'nav,+explain_change_impact';
export const TOOL_SLUG = 'code-graph';
/**
 * Never indexed, on top of gortex's built-in skips (node_modules/, vendor/, .venv/, venv/, dist/, build/, target/,
 * .next/, Pods/, … and the repo's .gitignore, measured on 0.64.11): vendored code under other names, minified and
 * generated files, lockfiles. Added to gortex's global config once (EXCLUDES_V); same list on the machines (host/).
 */
export const GORTEX_EXCLUDES = [
  '_vendor/', 'third_party/', '*.min.js', '*.min.css', '*.map', '**/package-lock.json', '**/yarn.lock', '**/pnpm-lock.yaml', '**/Cargo.lock', '**/go.sum', '**/poetry.lock', '**/Gemfile.lock', '**/composer.lock', '*.generated.*', '*_pb2.py', '*.pb.go',
  // v2 (0.4.15 GX3): libraries copied in unminified, under any folder (lib/three.core.js was 28% of the embed tokens
  // on 7 Dec and caused every timeout), bundles, and vendor folders under other names.
  '**/three.core.js', '**/three.module.js', '**/three.cjs', '**/three.webgpu.js', '**/three.tsl.js', '**/jquery*.js', '**/*.bundle.js', '**/*.umd.js', '**/*.min.mjs', '**/*.min.cjs', '**/*-min.js', '**/vendor*/',
];
const EXCLUDES_V = 2;

/** A gitignore-style pattern as a regular expression for one path (no slash: any depth). */
function globRe(pat: string): RegExp {
  let s = '';
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i]!;
    if (c === '*' && pat[i + 1] === '*') {
      i++;
      if (pat[i + 1] === '/') {
        i++;
        s += '(?:.*/)?';
      } else s += '.*';
    } else if (c === '*') s += '[^/]*';
    else if (c === '?') s += '[^/]';
    else s += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${s}$`);
}
/** Whether GORTEX_EXCLUDES leaves this repo-relative path out (gitignore semantics, as gortex applies them). */
export function _excluded(rel: string): boolean {
  const segs = rel.split('/').filter(Boolean);
  return GORTEX_EXCLUDES.some((p) => {
    const dirOnly = p.endsWith('/');
    const pat = dirOnly ? p.slice(0, -1) : p;
    const re = globRe(pat);
    const anchored = pat.includes('/');
    const cands = dirOnly ? segs.slice(0, -1).map((_, i) => segs.slice(0, i + 1).join('/')) : [segs.join('/')];
    return cands.some((c) => re.test(anchored ? c : c.split('/').pop()!));
  });
}
/** A file bigger than this is left out of a repo's graph (.gortexignore): no hand-written source is (GX3). */
const maxFileBytes = () => num(process.env.UPA_GORTEX_MAX_FILE_KB, 256) * 1024;
/** The first lines of a copied-in library: a license banner and its name. */
const LIB_BANNER = /\b(three\.js|three\.module|jquery|lodash|underscore|react(?:-dom)?|vue(?:\.js)?|d3(?:\.js)?|chart\.js|bootstrap|moment(?:\.js)?|backbone|angular(?:js)?|ember|pixi(?:\.js)?|babylon(?:\.js)?|leaflet|mapbox|plotly|highcharts|echarts|socket\.io|axios|codemirror|monaco|tensorflow|gsap|hammer\.js|popper|dompurify|marked|katex|mathjax|prism|highlight\.js)\b/i;
/** The model whose prices turn the tokens gortex saved into dollars (gortex's own price table). */
export const SAVINGS_MODEL = 'claude-opus-5';

export type DevtoolsMode = 'off' | 'workers';
const num = (v: string | undefined, d: number) => (Number(v) > 0 ? Number(v) : d);
let maxFilesOverride: number | null = null;
/** The daemon's memory: GOMEMLIMIT (Go's soft limit: it collects harder near it) and the hard limit (killed above). */
export const limits = () => ({
  goMemLimitMB: num(process.env.UPA_GORTEX_GOMEMLIMIT_MB, 1536),
  maxMB: num(process.env.UPA_GORTEX_MAX_MB, 3072),
  maxFiles: maxFilesOverride ?? num(process.env.UPA_GORTEX_MAX_FILES, 25_000),
});

type Repo = { path: string; remote: string | null; addedAt: string; by: 'user' | 'upgrade' };
/** vectorsFor: the embedding service and model (embedKey) whose vectors the store has; 'legacy': built by 0.4.14. */
type State = { graphviz: boolean; gortex: boolean; gortexEmbeddings: boolean; devtools: DevtoolsMode; tracked: string[]; repos: Repo[]; dropped: string[]; excludesV: number; vectorsFor?: string | null };
type Store = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void };
type Phase = 'idle' | 'downloading' | 'verifying' | 'unpacking' | 'starting' | 'ready' | 'error';
type RepoRow = { path: string; name: string; indexed: boolean; stale: boolean; lastIndexed: string | null; by?: Repo['by']; error?: string | null };

const FILE = 'codetools.json';
const fresh = (): State => ({ graphviz: true, gortex: false, gortexEmbeddings: false, devtools: 'off', tracked: [], repos: [], dropped: [], excludesV: 0 });
export const DEVTOOLS_SLUG = 'web-devtools';
/** = package.json's chrome-devtools-mcp and tools/web-devtools/lib/policy.mjs (test/webdevtools.test.ts checks). */
export const DEVTOOLS_MCP_VERSION = '1.15.0';

export class CodeToolsError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

let store: Store | null = null;
let st: State = fresh();
let release = { version: GORTEX_VERSION, sha256: GORTEX_SHA256, url: gortexUrl };
let install: { phase: Phase; bytes: number; total: number | null; error: string | null; running: Promise<void> | null } = { phase: 'idle', bytes: 0, total: null, error: null, running: null };
let dot: { ok: boolean; version: string | null } | null = null;
let reposCache: { at: number; list: { name: string; path: string; indexed: boolean; stale: boolean; lastIndexed: string | null }[] | null; error: string | null } | null = null;
let reposRun: Promise<void> | null = null;
let reconciling: Promise<void> = Promise.resolve();
const trackErrors = new Map<string, string>();

/** Saved with `tracked` too (the selected repos' paths): a rollback to 0.4.13 reads that. */
const save = () => {
  st.tracked = st.repos.map((r) => r.path);
  store?.write(FILE, st);
};

/** Tests: a local fake release (its URL per arch and sha256). */
export function _setRelease(r: { version: string; sha256: Record<string, string>; url: (version: string, arch: string) => string } | null) {
  release = r ?? { version: GORTEX_VERSION, sha256: GORTEX_SHA256, url: gortexUrl };
}
/** Tests: the install that is running (await it). */
export const _installRun = () => install.running;
/** Tests: the boot reconcile (await it). */
export const _reconciled = () => reconciling;
/** Tests: the track queue (await it). */
export const _trackIdle = () => tracking;
/** Tests: the file cap (null: back to the default). */
export const _setMaxFiles = (n: number | null) => void (maxFilesOverride = n);
/** Tests: the pause between the tracks at boot. */
export const _setStagger = (ms: number) => void (stagger = ms);
export const _clearCaches = () => void ((reposCache = null), (savingsCache = null));
/** Tests: back to the start. */
export function _reset() {
  st = fresh();
  setOptIn(DEVTOOLS_SLUG, false);
  store = null;
  install = { phase: 'idle', bytes: 0, total: null, error: null, running: null };
  reposCache = null;
  savingsCache = null;
  dot = null;
  _stopSupervisor();
  sup = supFresh();
  backoffMs = 0;
  build = buildFresh();
  buildCancel = false;
  liveEmbeds = false;
}

// ---------------------------------------------------------------- where things are

export const archName = (a = process.arch) => (a === 'arm64' ? 'arm64' : a === 'x64' ? 'amd64' : null);
const optRoot = () => path.join(paths.home, 'opt', 'gortex');
const optDir = () => path.join(optRoot(), release.version);
export const gortexBin = () => path.join(optDir(), 'gortex');
export const gortexHome = () => path.join(paths.home, 'state', 'gortex');
const toolDir = () => path.join(paths.userTools, TOOL_SLUG);
const cacheDir = () => path.join(gortexHome(), '.gortex', 'cache');
const PROXY = fileURLToPath(new URL('./gortexproxy.mjs', import.meta.url));

/** The pinned binary is there and is the one whose archive was verified (its sha256 stamp). */
export function installed(): boolean {
  const a = archName();
  if (!a) return false;
  try {
    return fs.statSync(gortexBin()).isFile() && fs.readFileSync(path.join(optDir(), '.sha256'), 'utf8').trim() === release.sha256[a];
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- repos: which one a folder belongs to

/** A git remote as host/owner/name, lowercase, without scheme, user, credentials or .git; null when it isn't one. */
export function normRemote(u: unknown): string | null {
  const s = String(u ?? '').trim();
  if (!s) return null;
  let host = '';
  let p = '';
  if (/^[a-z][\w+.-]*:\/\//i.test(s)) {
    try {
      const x = new URL(s);
      host = x.hostname;
      p = x.pathname;
    } catch {
      return null;
    }
  } else {
    const scp = /^(?:[\w.-]+@)?([\w.-]+):(.+)$/.exec(s);
    if (!scp) return null;
    host = scp[1]!;
    p = scp[2]!;
  }
  p = p.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.git$/, '');
  return host && p ? `${host.toLowerCase()}/${p.toLowerCase()}` : null;
}

/**
 * The git checkout a folder is in (a few small reads, no git process): its top folder, the main checkout (the top
 * itself, or the repo a worktree belongs to) and the common git folder. Null outside any checkout.
 */
export function gitInfo(folder: string): { top: string; main: string; common: string } | null {
  let d: string;
  try {
    d = fs.realpathSync(folder);
  } catch {
    return null;
  }
  const ceilings = new Set(
    splitPathList(process.env.GIT_CEILING_DIRECTORIES)
      .map((p) => {
        try {
          return fs.realpathSync(p);
        } catch {
          return path.resolve(p);
        }
      }),
  );
  // Stray empty `.git/` dirs in system-wide ambient roots (`/`, `/tmp`, `/var/tmp`, `~`) are not git repos unless they have HEAD.
  const ambient = new Set<string>([path.parse(d).root]);
  for (const r of [os.tmpdir(), os.homedir(), '/tmp', '/private/tmp', '/var/tmp']) {
    try {
      ambient.add(fs.realpathSync(r));
    } catch {
      if (r) ambient.add(path.resolve(r));
    }
  }
  for (let i = 0; i < 64; i++) {
    const g = path.join(d, '.git');
    let s: fs.Stats | null = null;
    try {
      s = fs.statSync(g);
    } catch {}
    if (s?.isDirectory() && (!ambient.has(d) || fs.existsSync(path.join(g, 'HEAD')))) return { top: d, main: d, common: g };
    if (s?.isFile()) {
      const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(g, 'utf8'));
      if (!m) return null;
      const gd = path.resolve(d, m[1]!.trim());
      let common = gd;
      try {
        common = path.resolve(gd, fs.readFileSync(path.join(gd, 'commondir'), 'utf8').trim());
      } catch {}
      return { top: d, main: path.basename(common) === '.git' ? path.dirname(common) : d, common };
    }
    const up = path.dirname(d);
    if (up === d || ceilings.has(up)) return null;
    d = up;
  }
  return null;
}

/** The origin remote in a git folder's config (normalized), or null. */
function originOf(common: string): string | null {
  try {
    const cfg = fs.readFileSync(path.join(common, 'config'), 'utf8');
    const sec = /\[remote "origin"\]([^[]*)/.exec(cfg)?.[1] ?? '';
    return normRemote(/^\s*url\s*=\s*(.+)$/m.exec(sec)?.[1]);
  } catch {
    return null;
  }
}

/**
 * The selected repo a folder belongs to: the repo itself or a folder in it, a worktree of it, or another checkout with
 * the same origin. Null: gortex has no graph for it (and must not index it).
 */
export function selectedFor(folder: string): Repo | null {
  if (!st.repos.length) return null;
  const info = gitInfo(folder);
  if (!info) return null;
  const hit = st.repos.find((r) => r.path === info.top || r.path === info.main);
  if (hit) return hit;
  const origin = originOf(info.common);
  return origin ? (st.repos.find((r) => r.remote === origin) ?? null) : null;
}

/** The selected repos, for the workers and the host workers (their origins tell a machine's clone of one). */
export const selectedRepos = () => st.repos.map((r) => ({ path: r.path, name: path.basename(r.path), remote: r.remote }));
/** gortex is on and ready for sessions here. */
export const gortexReady = () => st.gortex && installed();

const tmpRoots = () => (process.env.UPA_GORTEX_TMP_ROOTS ?? '/tmp:/var/tmp').split(':').filter(Boolean);
const isTemp = (p: string) => tmpRoots().some((t) => p === t || p.startsWith(t.replace(/\/+$/, '') + '/'));

/** 0.4.13's tracked list → the selected repos: main checkouts that are still there; never /tmp, worktrees or gone. */
function keepOnUpgrade(p: string) {
  if (!path.isAbsolute(p) || isTemp(p)) return false;
  try {
    return fs.statSync(path.join(p, '.git')).isDirectory();
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- download, verify, unpack

const run = (file: string, args: string[], o: { env?: Record<string, string>; timeout?: number; cwd?: string; maxBuffer?: number } = {}) =>
  new Promise<{ code: number; out: string; err: string }>((resolve) =>
    execFile(file, args, { env: o.env, timeout: o.timeout ?? 60_000, cwd: o.cwd, maxBuffer: o.maxBuffer ?? 8 * 1024 * 1024, encoding: 'utf8' }, (e, out, err) =>
      resolve({ code: e ? (typeof (e as { code?: unknown }).code === 'number' ? ((e as { code: number }).code) : 1) : 0, out: String(out ?? ''), err: String(err ?? (e ? e.message : '')) }),
    ),
  );
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Download the pinned release, check its sha256 (a mismatch is refused and deleted) and unpack the binary. */
export async function download(): Promise<void> {
  const a = archName();
  if (!a) throw new CodeToolsError(`gortex has no Linux build for ${process.arch}`, 409);
  const want = release.sha256[a];
  if (!want) throw new CodeToolsError(`no pinned checksum for gortex on ${a}`, 409);
  if (installed()) return;
  fs.mkdirSync(optRoot(), { recursive: true, mode: 0o755 });
  const part = path.join(optRoot(), `.gortex-${release.version}-${a}.${process.pid}.tar.gz`);
  const tmp = path.join(optRoot(), `.unpack-${release.version}.${process.pid}`);
  try {
    install.phase = 'downloading';
    install.bytes = 0;
    const r = await fetch(release.url(release.version, a), { redirect: 'follow', signal: AbortSignal.timeout(15 * 60_000) });
    if (!r.ok || !r.body) throw new CodeToolsError(`the gortex download failed (HTTP ${r.status})`, 502);
    install.total = Number(r.headers.get('content-length')) || null;
    const hash = crypto.createHash('sha256');
    const body = Readable.fromWeb(r.body as import('node:stream/web').ReadableStream);
    body.on('data', (c: Buffer) => ((install.bytes += c.length), hash.update(c)));
    await pipeline(body, fs.createWriteStream(part, { mode: 0o644 }));
    install.phase = 'verifying';
    const got = hash.digest('hex');
    if (got !== want) throw new CodeToolsError(`the gortex download's checksum is wrong (sha256 ${got.slice(0, 16)}…, expected ${want.slice(0, 16)}…): refused and deleted`, 502);
    install.phase = 'unpacking';
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true, mode: 0o755 });
    const x = await run('tar', ['-xzf', part, '-C', tmp, '--no-same-owner', 'gortex'], { timeout: 5 * 60_000 });
    if (x.code !== 0 || !fs.existsSync(path.join(tmp, 'gortex'))) throw new CodeToolsError(`unpacking gortex failed: ${x.err.trim().slice(0, 200)}`, 502);
    const bin = fs.lstatSync(path.join(tmp, 'gortex'));
    if (!bin.isFile()) throw new CodeToolsError('the gortex archive has no gortex program', 502);
    // Not writable by the sessions' group: a session can't swap the program the next session starts.
    fs.chmodSync(path.join(tmp, 'gortex'), 0o755);
    fs.writeFileSync(path.join(tmp, '.sha256'), want + '\n', { mode: 0o644 });
    fs.chmodSync(tmp, 0o755);
    fs.rmSync(optDir(), { recursive: true, force: true });
    fs.renameSync(tmp, optDir());
  } finally {
    fs.rmSync(part, { force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- the tool and the daemon

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** gortex's environment: its HOME (all its state) under $UPA_HOME/state/gortex, no telemetry, its memory limit. */
function gxEnv(home = gortexHome()): Record<string, string> {
  const e = embedding();
  return {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: home,
    GORTEX_TELEMETRY: '0',
    DO_NOT_TRACK: '1',
    NO_COLOR: '1',
    GOMEMLIMIT: `${limits().goMemLimitMB}MiB`,
    ...(st.gortexEmbeddings && e?.token ? { GORTEX_EMBEDDINGS_API_KEY: e.token } : {}),
  };
}

/** Run gortex (the same OS user as the sessions natively), so the daemon and its files are theirs. `home`: the shadow's. */
export async function gx(args: string[], timeout = 60_000, home = gortexHome()) {
  ensureHome(home);
  const c = { file: gortexBin(), args: args, env: gxEnv(home) };
  return run(c.file, c.args, { env: c.env, timeout, cwd: home });
}

function ensureHome(home = gortexHome()) {
  fs.mkdirSync(home, { recursive: true, mode: 0o2775 });
  try {
    fs.chmodSync(home, 0o2775); // the server (upa) makes it, the sessions' user (agent, same group) writes it
  } catch {}
}

/**
 * git in a repository of the sessions' user, as them (SEC-PATH: its config is theirs, and git runs what it names:
 * core.fsmonitor on an ls-files, …). Nothing of the server's environment but the basics.
 */
const gitAsUser = (args: string[]) => ({ file: 'git', args: [...hardenedGitArgs(), ...args], env: { PATH: process.env.PATH || '/usr/bin:/bin', HOME: process.env.HOME || '/tmp', LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' } });
/** A small script run as the sessions' user (their files: gortex's store, the repos). */
const asUser = (script: string, ...args: string[]) => {
  const c = { file: 'sh', args: ['-c', script, 'sh', ...args], env: { PATH: process.env.PATH || '/usr/bin:/bin' } };
  return run(c.file, c.args, { env: c.env, timeout: 30 * 60_000 });
};
/** A consistent copy of a live SQLite store (its WAL included), in a child process as the sessions' user. */
const COPY_DB_JS = `const fs=require('node:fs'),p=require('node:path');const{DatabaseSync}=require('node:sqlite');const[src,dst]=process.argv.slice(1);fs.mkdirSync(p.dirname(dst),{recursive:true});fs.rmSync(dst,{force:true});const d=new DatabaseSync(src,{readOnly:true});d.exec("VACUUM INTO '"+dst.replace(/'/g,"''")+"'");d.close()`;
async function copyDb(src: string, dst: string) {
  const c = { file: process.execPath, args: ['--no-warnings', '-e', COPY_DB_JS, src, dst], env: { PATH: process.env.PATH || '/usr/bin:/bin' } };
  const r = await run(c.file, c.args, { env: c.env, timeout: 30 * 60_000 });
  if (r.code !== 0) throw new CodeToolsError(`copying gortex's store failed: ${(r.err || r.out).trim().slice(0, 200)}`, 502);
}
/** A file in a folder of the sessions' user, written as them (through a temporary file in gortex's group folder). */
async function writeAsUser(dest: string, text: string) {
  ensureHome();
  const tmp = path.join(gortexHome(), `.kriya-write-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  fs.writeFileSync(tmp, text, { mode: 0o664 });
  try {
    const r = await asUser('cat "$1" > "$2.kriya-tmp" && mv -f "$2.kriya-tmp" "$2"', tmp, dest);
    if (r.code !== 0) throw new CodeToolsError(`writing ${dest} failed: ${(r.err || r.out).trim().slice(0, 200)}`, 502);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * The tool folder: manifest.json and run.sh. run.sh: gortex's HOME and memory limit, the repo gortex answers for (the
 * session's own when it is a selected repo or a worktree of one, else the repo selected last), then the proxy
 * (gortexproxy.mjs) in front of `gortex mcp` with the read-only tool preset.
 */
export function writeTool() {
  const d = toolDir();
  fs.mkdirSync(d, { recursive: true });
  const sel = st.repos.map((r) => r.path);
  const pat = sel.map((t) => `${shq(t + '/')}*`).join('|');
  const sh = [
    '#!/bin/sh',
    '# Written by Kriya One (server/onecodetools.ts; Settings → Code & files → Code tools). Changes are overwritten.',
    `HOME=${shq(gortexHome())}; export HOME`,
    'GORTEX_TELEMETRY=0; DO_NOT_TRACK=1; export GORTEX_TELEMETRY DO_NOT_TRACK',
    `GOMEMLIMIT=${limits().goMemLimitMB}MiB; export GOMEMLIMIT`,
    // gortex finds its daemon under XDG_CACHE_HOME / XDG_RUNTIME_DIR when they are set: an OpenCode worker sets the XDG
    // folders to its own (EN1), and its gortex then saw no daemon ("repository not tracked"). The daemon's HOME only.
    'unset XDG_CACHE_HOME XDG_RUNTIME_DIR XDG_DATA_HOME XDG_STATE_HOME XDG_CONFIG_HOME',
    // gortex answers for the repo the session runs in (its cwd): a selected repo; a worktree of one stays in its own
    // folder (0.4.15 GX4: gortex serves it as an automatic overlay on the repo's graph, with the branch's own commits;
    // it is never tracked by itself); a session elsewhere (the master in its own folder) gets the repo selected last.
    ...(sel.length
      ? [
          'main=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null); main=${main%/.git}',
          `case "$PWD/" in ${pat}) ;; *) case "$main/" in ${pat}) ;; *) cd ${shq(sel.at(-1)!)} 2>/dev/null ;; esac ;; esac`,
        ]
      : []),
    `exec ${shq(process.execPath)} ${shq(PROXY)} ${shq(gortexBin())} mcp --tools ${shq(GORTEX_TOOLS)} "$@"`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(d, 'run.sh'), sh, { mode: 0o755 });
  const manifest = {
    slug: TOOL_SLUG,
    name: 'Code graph (gortex)',
    version: release.version,
    description:
      'A knowledge graph of the code in the git repos the user selected for it (Settings → Code tools → Repos gortex indexes): use it for questions about how code is organised, to find symbols, their callers and callees, usages, dependencies and the impact of a change, and to explore a codebase before reading files one by one (it answers with the relevant symbols and their source, in far fewer tokens). Start with its explore / search tools. It answers for the selected repo the session works in; in a worktree of it, for that worktree (the branch\'s own commits and changes included, as an overlay: an answer marked "not from your checkout" or "catching up" may miss your latest changes). It says "warming up" or "unavailable" when gortex is not ready: then use Read/Grep. Read only: edit files with your own tools.',
    mcp: { command: 'sh', args: ['run.sh'] },
    workers: true,
    untrustedSafe: true,
    _managed: 'Kriya One writes and removes this tool (Settings → Code & files → Code tools)',
  };
  fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  loadTools();
}

export function removeTool() {
  fs.rmSync(toolDir(), { recursive: true, force: true });
  loadTools();
}

export async function daemonRunning(): Promise<boolean> {
  if (!installed()) return false;
  return (await gx(['daemon', 'status', '--format', 'json'], 15_000)).code === 0;
}

let daemonWaitMs = 1500;
/** Tests: how long startDaemon waits between checks after a start that exited. */
export const _setDaemonWait = (ms: number) => void (daemonWaitMs = ms);

/** The daemons Kriya stopped itself (their pid file may stay behind: not a recreated container). */
const stoppedPids = new Set<number>();
/** Whether the live daemon was started with the embedding service. */
let liveEmbeds = false;

/** gortex's daemon.pid from before the container was recreated (the data folder outlives it): when the pid in it isn't
 *  a gortex process here, gortex refuses to start ("daemon already running (pid N)", whatever has that pid now).
 *  Then the pid file and its state file go. True when it removed them (or asked the sessions' user to). */
export function clearStalePid(home = gortexHome(), procDir = '/proc'): boolean {
  const cache = path.join(home, '.gortex', 'cache');
  let pid: number;
  try {
    pid = Number.parseInt(fs.readFileSync(path.join(cache, 'daemon.pid'), 'utf8').trim(), 10);
  } catch {
    return false;
  }
  if (Number.isInteger(pid) && pid > 0) {
    try {
      if (/gortex/.test(fs.readFileSync(path.join(procDir, String(pid), 'cmdline'), 'utf8'))) return false; // it is running
    } catch {
      /* no such process: stale */
    }
  }
  const files = ['daemon.pid', 'daemon.state.json'].map((f) => path.join(cache, f));
  try {
    for (const f of files) fs.rmSync(f, { force: true });
  } catch {
    // The sessions' user made them (gortex runs as that user): it removes them (a child process, not waited on here).
    const c = { file: 'rm', args: ['-f', ...files], env: { PATH: process.env.PATH || '/usr/bin:/bin' } };
    void run(c.file, c.args, { env: c.env, timeout: 15_000 });
  }
  // After Kriya's own `daemon stop` (an embedding setting, a swap) the pid is the daemon it just stopped: not news.
  if (stoppedPids.has(pid)) console.log(`codetools: gortex: removed the daemon.pid of the daemon Kriya stopped (pid ${pid})`);
  else console.log(`codetools: gortex: removed a stale daemon.pid (pid ${pid} is not gortex here: Kriya was restarted)`);
  return true;
}

/** gortex's flags for the embedding service. */
const embedArgs = (e: NonNullable<ReturnType<typeof embedding>>) => ['--embeddings', '--embeddings-url', e.url.replace(/\/+$/, '') + (/\/v1$/.test(e.url) ? '' : '/v1'), '--embeddings-model', e.model];

export async function startDaemon(): Promise<void> {
  ensureHome();
  if (await daemonRunning()) return;
  try {
    clearStalePid();
  } catch (e) {
    console.error(`codetools: gortex: ${(e as Error).message}`);
  }
  // GX3: with the embeddings only once their vectors are in the store (a shadow build makes them): gortex 0.64.11
  // would otherwise embed everything inside its warm-up and answer nothing meanwhile.
  const e = embedLive() ? embedding() : null;
  if (e && st.vectorsFor === 'legacy') ((st.vectorsFor = embedKey()), save());
  const args = ['daemon', 'start', '--detach', '--tools', GORTEX_TOOLS, ...(e ? embedArgs(e) : [])];
  const r = await gx(args, 60_000);
  if (r.code === 0) {
    liveEmbeds = !!e;
    return;
  }
  // A session's `gortex mcp` may have started one at the same moment (it does that by itself): then this start exits
  // and theirs comes up. Wait for whichever won before calling it a failure.
  for (let i = 0; i < 10; i++) {
    if (await daemonRunning()) return void (liveEmbeds = !!e);
    await sleep(daemonWaitMs);
  }
  throw new CodeToolsError(`the gortex daemon didn't start: ${(r.err || r.out).trim().slice(0, 300)}`, 502);
}

/** Stopped on purpose (turned off, a new embedding setting): not a crash, so no backoff before the next start. */
export async function stopDaemon(): Promise<void> {
  if (!installed()) return;
  const pid = await readPid();
  if (pid) stoppedPids.add(pid);
  await gx(['daemon', 'stop'], 60_000);
  liveEmbeds = false;
  backoffMs = 0;
  restartDue = false;
  setSup({ state: 'off', pid: null, rssMB: null, nextTryAt: null, note: null });
}

// ---------------------------------------------------------------- the supervisor (memory limit, restart with backoff)

type SupState = 'off' | 'standby' | 'starting' | 'up' | 'backoff' | 'memory';
type Sup = { state: SupState; pid: number | null; rssMB: number | null; peakMB: number; restarts: number; lastKill: string | null; lastKillAt: string | null; nextTryAt: number | null; since: number; note: string | null };
const supFresh = (): Sup => ({ state: 'off', pid: null, rssMB: null, peakMB: 0, restarts: 0, lastKill: null, lastKillAt: null, nextTryAt: null, since: Date.now(), note: null });
const SUP_DEFAULTS = { tickMs: 5000, backoffMs: 5000, maxBackoffMs: 5 * 60_000, healthyMs: 10 * 60_000 };
let sup: Sup = supFresh();
let supCfg = { ...SUP_DEFAULTS };
let supTimer: NodeJS.Timeout | null = null;
let supBusy: Promise<void> | null = null;
let wantWatch: fs.FSWatcher | null = null;
let wantPoll: NodeJS.Timeout | null = null;
let backoffMs = 0;
let restartDue = false;
let rssReader: ((pid: number) => number | null | Promise<number | null>) | null = null;
let memReader: (() => number | null | Promise<number | null>) | null = null;

export const supervisorState = () => ({ ...sup });
/** Tests: faster ticks and backoff (null: the defaults). */
export function _setSupervisor(c: Partial<typeof SUP_DEFAULTS> | null) {
  supCfg = { ...SUP_DEFAULTS, ...(c ?? {}) };
  backoffMs = 0;
  if (supTimer) (_stopSupervisor(), ensureSupervisor());
}
export const _setRss = (f: typeof rssReader) => void (rssReader = f);
export const _setMemAvailable = (f: typeof memReader) => void (memReader = f);
export const _supervisorTick = () => supervisorTick();
export function _stopSupervisor() {
  if (supTimer) clearInterval(supTimer);
  supTimer = null;
  stopWantWatch();
}

function stopWantWatch() {
  if (wantWatch) {
    try {
      wantWatch.close();
    } catch {}
    wantWatch = null;
  }
  if (wantPoll) {
    clearInterval(wantPoll);
    wantPoll = null;
  }
}

/** LOWMEM1: wake gortex from standby once (single-flight via bringUp). */
function wakeFromStandby(): Promise<void> {
  stopWantWatch();
  if (!st.gortex || !installed()) return Promise.resolve();
  if (sup.state === 'standby') setSup({ state: 'starting', pid: null, rssMB: null, nextTryAt: null, since: Date.now(), note: null });
  return bringUp();
}

/** Watch gortexHome() for kriya-want written by gortexproxy.mjs on first tools/call. */
function watchWant() {
  stopWantWatch();
  ensureHome();
  const dir = gortexHome();
  const wantFile = path.join(dir, 'kriya-want');
  const check = () => {
    if (sup.state !== 'standby' || !st.gortex || !installed()) return;
    if (!fs.existsSync(wantFile)) return;
    stopWantWatch();
    try {
      fs.rmSync(wantFile, { force: true });
    } catch {}
    void wakeFromStandby();
  };
  try {
    wantWatch = fs.watch(dir, (_ev, name) => {
      if (!name || String(name) === 'kriya-want') check();
    });
    wantWatch.on('error', () => {
      stopWantWatch();
      if (sup.state === 'standby' && st.gortex && installed()) {
        wantPoll = setInterval(check, 1000);
        wantPoll.unref();
      }
    });
    wantWatch.unref?.();
  } catch {
    wantPoll = setInterval(check, 1000);
    wantPoll.unref();
  }
  check();
}

/** Whether gortexproxy.mjs has a usable cached tool list (at least one real gortex tool besides code_graph_status). */
function hasToolsCache(): boolean {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(gortexHome(), 'kriya-tools.json'), 'utf8')) as { tools?: unknown };
    return Array.isArray(c?.tools) && c.tools.some((t) => !!t && typeof (t as { name?: unknown }).name === 'string' && !!(t as { name: string }).name && (t as { name: string }).name !== 'code_graph_status');
  } catch {
    return false;
  }
}

/** LOWMEM1: at boot with gortex already installed, keep daemon off in standby until first use. */
function prepareLazy() {
  ensureHome();
  writeTool();
  try {
    fs.rmSync(path.join(gortexHome(), 'kriya-want'), { force: true });
  } catch {}
  install.phase = 'ready';
  install.error = null;
  setSup({ state: 'standby', pid: null, rssMB: null, nextTryAt: null, since: Date.now(), note: null });
  watchWant();
}

function ensureSupervisor() {
  if (supTimer) return;
  supTimer = setInterval(() => void supervisorTick(), supCfg.tickMs);
  supTimer.unref();
}

async function readPid(): Promise<number | null> {
  try {
    const n = Number.parseInt((await fsp.readFile(path.join(cacheDir(), 'daemon.pid'), 'utf8')).trim(), 10);
    return n > 0 ? n : null;
  } catch {
    return null;
  }
}

/** The process is there and not a zombie (another user's process: signal 0 says EPERM, which is alive too). */
export async function _alive(pid: number): Promise<boolean> {
  try {
    process.kill(pid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EPERM') return false;
  }
  try {
    return !/^State:\s+Z/m.test(await fsp.readFile(`/proc/${pid}/status`, 'utf8'));
  } catch {
    return true; // no /proc (not Linux): signal 0 said it is there
  }
}

async function rssOf(pid: number): Promise<number | null> {
  if (rssReader) return rssReader(pid);
  try {
    const kb = /^VmRSS:\s+(\d+)\s+kB/m.exec(await fsp.readFile(`/proc/${pid}/status`, 'utf8'))?.[1];
    return kb ? Math.round(Number(kb) / 1024) : null;
  } catch {
    return null;
  }
}

/** Free memory for a start (MB): the container's cgroup room and the machine's MemAvailable, the smaller one. */
async function memAvailable(): Promise<number | null> {
  if (memReader) return memReader();
  const read = (f: string) => fsp.readFile(f, 'utf8').then((s) => s.trim(), () => null);
  const [max, cur, info] = await Promise.all([read('/sys/fs/cgroup/memory.max'), read('/sys/fs/cgroup/memory.current'), read('/proc/meminfo')]);
  const out: number[] = [];
  if (max && max !== 'max' && cur) out.push(Math.round((Number(max) - Number(cur)) / 2 ** 20));
  const avail = info ? /^MemAvailable:\s+(\d+)\s+kB/m.exec(info)?.[1] : null;
  if (avail) out.push(Math.round(Number(avail) / 1024));
  return out.length ? Math.min(...out) : null;
}

/** As the sessions' user (the daemon is theirs): SIGKILL, and the OOM score that makes the kernel pick gortex first. */
const asAgent = (script: string, ...args: string[]) => {
  const c = { file: 'sh', args: ['-c', script, 'sh', ...args], env: { PATH: process.env.PATH || '/usr/bin:/bin' } };
  return run(c.file, c.args, { env: c.env, timeout: 10_000 });
};
const killPid = (pid: number) => asAgent('kill -9 "$1"', String(pid));
const adjustOom = (pid: number | null) => {
  if (pid) void asAgent('echo 900 > /proc/"$1"/oom_score_adj', String(pid)).catch(() => {});
};

function setSup(p: Partial<Sup>) {
  sup = { ...sup, ...p };
  // For the proxy: what to tell a session when gortex can't answer (gortexproxy.mjs statusText).
  try {
    ensureHome();
    const f = path.join(gortexHome(), 'kriya-state.json');
    fs.writeFileSync(f + '.tmp', JSON.stringify({ state: sup.state, note: sup.note, since: sup.since, nextTryAt: sup.nextTryAt }), { mode: 0o664 });
    fs.renameSync(f + '.tmp', f);
  } catch {}
}

function scheduleRestart(note: string) {
  backoffMs = backoffMs ? Math.min(backoffMs * 2, supCfg.maxBackoffMs) : supCfg.backoffMs;
  restartDue = true;
  setSup({ state: 'backoff', note, pid: null, rssMB: null, nextTryAt: Date.now() + backoffMs, since: Date.now() });
}

/**
 * One look at the daemon (every 5 s while gortex is on): over the hard limit it is killed; gone, it is started again
 * after the backoff (5 s, doubling to 5 min; back to 5 s after 10 min up); a start waits while there is less free
 * memory than the hard limit. Async reads of /proc only: never blocks the server.
 */
function supervisorTick(): Promise<void> {
  if (supBusy) return supBusy;
  supBusy = (async () => {
    if (swapping) return; // GX3: the swap stops and starts the daemon itself
    if (!st.gortex || !installed()) {
      if (sup.state !== 'off') setSup({ state: 'off', pid: null, rssMB: null, nextTryAt: null, note: null });
      return;
    }
    const { maxMB } = limits();
    const pid = await readPid();
    if (pid && (await _alive(pid))) {
      const rss = await rssOf(pid);
      sup.rssMB = rss;
      if (rss !== null) sup.peakMB = Math.max(sup.peakMB, rss);
      if (rss !== null && rss > maxMB) {
        await killPid(pid);
        const why = `it used ${rss} MB (limit ${maxMB} MB)`;
        console.error(`codetools: gortex: daemon (pid ${pid}) killed: ${why}; restarting with backoff`);
        sup.lastKill = why;
        sup.lastKillAt = new Date().toISOString();
        scheduleRestart(`it was stopped after ${why}`);
        return;
      }
      if (sup.state !== 'up' || sup.pid !== pid) {
        if (restartDue) sup.restarts++;
        restartDue = false;
        setSup({ state: 'up', pid, note: null, nextTryAt: null, since: Date.now() });
        adjustOom(pid);
      } else if (backoffMs && Date.now() - sup.since > supCfg.healthyMs) backoffMs = 0;
      return;
    }
    // Started and still coming up (its pid file not there yet): give it a minute before calling it gone.
    if (sup.state === 'starting' && Date.now() - sup.since < 60_000) return;
    if (sup.state === 'up') scheduleRestart('it stopped');
    if (sup.nextTryAt && Date.now() < sup.nextTryAt) return;
    const avail = await memAvailable();
    if (avail !== null && avail < maxMB) {
      setSup({ state: 'memory', note: `${avail} MB free; it may use up to ${maxMB} MB`, nextTryAt: Date.now() + supCfg.backoffMs * 6, since: Date.now() });
      return;
    }
    setSup({ state: 'starting', note: null, nextTryAt: null, since: Date.now() });
    try {
      await startDaemon();
    } catch (e) {
      scheduleRestart(`it didn't start: ${(e as Error).message.slice(0, 200)}`);
      return;
    }
    const p2 = await readPid();
    if (!p2 || !(await _alive(p2))) return; // still coming up: the next tick sees it
    if (restartDue) sup.restarts++;
    restartDue = false;
    setSup({ state: 'up', pid: p2, since: Date.now() });
    adjustOom(p2);
  })()
    .catch((e) => console.error(`codetools: gortex supervisor: ${(e as Error).message}`))
    .finally(() => (supBusy = null));
  return supBusy;
}

/** Wait (at most `ms`) for the daemon to be up; the supervisor starts it. True when it is. */
export async function waitUp(ms: number): Promise<boolean> {
  ensureSupervisor();
  const until = Date.now() + ms;
  for (;;) {
    await supervisorTick();
    if (sup.state === 'up') return true;
    if (Date.now() >= until) return false;
    await sleep(Math.min(500, Math.max(0, until - Date.now())));
  }
}

// The tools' start-up check (toolguard.ts) runs right after boot, while gortex may still be warming up: it waits for
// the daemon (15 s at most). The proxy answers `initialize` by itself anyway, so a slow daemon never rolls the tool back.
export const _registerCheckWait = () =>
  beforeStartCheck(TOOL_SLUG, async () => {
    if (st.gortex && installed() && sup.state !== 'standby') await waitUp(num(process.env.UPA_GORTEX_CHECK_WAIT_MS, 15_000));
  });
_registerCheckWait();

// ---------------------------------------------------------------- embeddings without downtime (0.4.15 GX3)
//
// gortex 0.64.11 builds a missing vector corpus inside its warm-up and keeps the whole graph closed until it is done
// (7 Dec: 636 s, ~90 items/s). So the vectors are built by a second daemon in a shadow HOME, on a copy of the store,
// while the live daemon (embeddings off) answers; when the shadow says ready, both stop, the shadow's store replaces
// the live one and the live daemon starts with the embeddings: its warm-up is then the quick "nothing changed" path.
// The shadow's socket is under its own HOME (no XDG variables: gxEnv), so no session ever reaches it.

type BuildState = 'idle' | 'memory' | 'copying' | 'building' | 'swapping' | 'error';
type Build = { state: BuildState; key: string | null; total: number; done: number; etaSec: number | null; retries: number; startedAt: number | null; error: string | null; note: string | null };
const buildFresh = (): Build => ({ state: 'idle', key: null, total: 0, done: 0, etaSec: null, retries: 0, startedAt: null, error: null, note: null });
let build: Build = buildFresh();
let buildRun: Promise<void> | null = null;
let buildCancel = false;
let swapping = false;
let shadowPollMs = 5000;
/** About this many items a second (7 Dec, a single-GPU EmbeddingGemma service): the estimate before a rate is measured. */
const EMBED_RATE = 90;
export const gortexShadowHome = () => path.join(paths.home, 'state', 'gortex-shadow');
/** Tests: how often the shadow build looks at the shadow daemon. */
export const _setShadowPoll = (ms: number) => void (shadowPollMs = ms);
/** Tests: the shadow build (await it). */
export const _shadowDone = () => buildRun ?? Promise.resolve();
/** The embedding service and model the vectors are for (another model needs other vectors). */
const embedKey = () => {
  const e = embedding();
  return e ? `${e.url.replace(/\/+$/, '')}|${e.model}` : null;
};
const vectorsReady = () => !!st.vectorsFor && (st.vectorsFor === 'legacy' || st.vectorsFor === embedKey());
/** The live daemon runs with the embedding service: on, and its vectors are in the store. */
const embedLive = () => st.gortexEmbeddings && !!embedding() && vectorsReady();
export const buildState = () => ({ ...build });

type DaemonStatus = { ready?: boolean; tracked_repos?: { path: string; nodes?: number }[]; search_backend?: { vector_count?: number } };
async function daemonStatus(home = gortexHome()): Promise<DaemonStatus | null> {
  const r = await gx(['daemon', 'status', '--format', 'json'], 15_000, home);
  if (r.code !== 0) return null;
  try {
    return JSON.parse(r.out) as DaemonStatus;
  } catch {
    return null;
  }
}
/** The items gortex embeds: the nodes of the tracked repos (the live daemon's count). */
async function embedItems(): Promise<number> {
  const s = await daemonStatus();
  return (s?.tracked_repos ?? []).reduce((n, r) => n + (Number(r.nodes) || 0), 0);
}
const minutes = (sec: number) => Math.max(1, Math.round(sec / 60));

/** The shadow daemon's progress from its log (gortex logs a repo's vectors when they are published, and timeouts). */
async function readProgress(home: string) {
  const log = path.join(home, '.gortex', 'cache', 'daemon.log');
  const r = await asUser('grep -hE "durable vector corpus published|embedding vector index|embed chunk timed out" "$1" 2>/dev/null || true', log);
  let published = 0;
  let lastAt = 0;
  let retries = 0;
  for (const line of r.out.split('\n')) {
    let j: { msg?: string; ts?: number; vectors?: number };
    try {
      j = JSON.parse(line);
    } catch {
      continue;
    }
    if (j.msg === 'durable vector corpus published') {
      published += Number(j.vectors) || 0;
      lastAt = Math.max(lastAt, (Number(j.ts) || 0) * 1000);
    } else if (j.msg?.startsWith('embed chunk timed out')) retries++;
  }
  const started = build.startedAt ?? Date.now();
  const measured = published && lastAt > started ? (published / (lastAt - started)) * 1000 : 0;
  const rate = measured > 1 ? measured : EMBED_RATE;
  // Between two published repos: what the rate says, never all of it before gortex says so.
  const since = (Date.now() - Math.max(lastAt, started)) / 1000;
  const total = Math.max(build.total, published);
  const done = Math.min(total, Math.round(published + Math.min(rate * since, Math.max(0, total - published - 1))));
  build = { ...build, total, done, retries, etaSec: Math.round(Math.max(0, total - done) / rate) };
}

/** Wait, unless the build is cancelled meanwhile (true: cancelled). */
async function waitOrCancel(ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (buildCancel) return true;
    await sleep(Math.min(250, ms));
  }
  return buildCancel;
}

async function stopShadow(home: string) {
  if (fs.existsSync(path.join(home, '.gortex'))) await gx(['daemon', 'stop'], 120_000, home).catch(() => null);
}
async function removeShadow(home: string) {
  await asUser('rm -rf "$1"', home).catch(() => null);
  fs.rmSync(home, { recursive: true, force: true });
}

function startShadowBuild(): void {
  if (buildRun) return;
  buildCancel = false;
  const key = embedKey();
  build = { ...buildFresh(), state: 'copying', key, startedAt: Date.now() };
  buildRun = shadowBuild(key)
    .catch(async (e) => {
      const msg = (e as Error).message.slice(0, 300);
      console.error(`codetools: gortex: building the vectors in the background failed: ${msg}`);
      await stopShadow(gortexShadowHome());
      await removeShadow(gortexShadowHome());
      build = { ...buildFresh(), state: 'error', key, error: msg };
      if (st.gortex && installed() && !(await daemonRunning())) await startDaemon().catch(() => {});
    })
    .finally(() => {
      buildRun = null;
      swapping = false;
    });
}

async function shadowBuild(key: string | null): Promise<void> {
  const home = gortexShadowHome();
  const cancelled = async () => {
    await stopShadow(home);
    await removeShadow(home);
    build = buildFresh();
    console.log('codetools: gortex: the background vector build was stopped (the switch went off)');
  };
  // What a restart of Kriya left behind.
  await stopShadow(home);
  await removeShadow(home);
  ensureHome(home);
  // Two daemons for a while: the shadow waits for room for its hard limit too.
  for (;;) {
    const avail = await memAvailable();
    if (avail === null || avail >= limits().maxMB) break;
    build = { ...build, state: 'memory', note: `${avail} MB free; the background build may use up to ${limits().maxMB} MB` };
    if (await waitOrCancel(Math.max(shadowPollMs, 30_000))) return cancelled();
  }
  build = { ...build, state: 'copying', note: null, total: await embedItems() };
  const liveStore = path.join(gortexHome(), '.gortex', 'store', 'store.sqlite');
  if (fs.existsSync(liveStore)) await copyDb(liveStore, path.join(home, '.gortex', 'store', 'store.sqlite'));
  await asUser('[ -f "$1" ] && mkdir -p "$(dirname "$2")" && cp "$1" "$2"; true', path.join(gortexHome(), '.gortex', 'config.yaml'), path.join(home, '.gortex', 'config.yaml'));
  if (buildCancel) return cancelled();
  const e = embedding();
  if (!e) throw new CodeToolsError('the embedding service is gone (Settings → Models & services)', 409);
  build = { ...build, state: 'building', startedAt: Date.now() };
  console.log(`codetools: gortex: building the code search vectors in the background (about ${build.total} items); the live graph keeps answering`);
  const r = await gx(['daemon', 'start', '--detach', '--tools', GORTEX_TOOLS, ...embedArgs(e)], 60_000, home);
  if (r.code !== 0) throw new CodeToolsError(`the background daemon didn't start: ${(r.err || r.out).trim().slice(0, 200)}`, 502);
  let gone = 0;
  for (;;) {
    if (buildCancel) return cancelled();
    const s = await daemonStatus(home);
    await readProgress(home);
    if (s?.ready) break;
    gone = s ? 0 : gone + 1;
    if (gone >= 12) throw new CodeToolsError('the background daemon stopped answering', 502);
    const pid = Number.parseInt(await fsp.readFile(path.join(home, '.gortex', 'cache', 'daemon.pid'), 'utf8').catch(() => ''), 10);
    const rss = pid > 0 ? await rssOf(pid) : null;
    if (pid > 0 && rss !== null && rss > limits().maxMB) {
      await killPid(pid);
      throw new CodeToolsError(`the background build used ${rss} MB (limit ${limits().maxMB} MB)`, 507);
    }
    await sleep(shadowPollMs);
  }
  // Ready: swap. Nothing cancels it from here (a few seconds).
  build = { ...build, state: 'swapping', done: build.total, etaSec: 0 };
  await gx(['daemon', 'stop'], 120_000, home);
  // The copy next to the live store first, while the live daemon still answers: the graph is down only for the
  // stop, the rename and the start (7 Dec measure with 0.64.11: queryable again 0.08 s after its start).
  await copyDb(path.join(home, '.gortex', 'store', 'store.sqlite'), liveStore + '.kriya-new');
  swapping = true;
  setSup({ state: 'starting', note: 'switching to the search vectors built in the background', since: Date.now() });
  // A session's `gortex mcp` may start a daemon by itself in that moment: stopped again before the rename.
  for (let i = 0; i < 3; i++) {
    await stopDaemon();
    setSup({ state: 'starting', note: 'switching to the search vectors built in the background', since: Date.now() });
    if (!(await daemonRunning())) break;
  }
  const mv = await asUser('rm -f "$1-wal" "$1-shm" && mv -f "$1.kriya-new" "$1"', liveStore);
  if (mv.code !== 0) throw new CodeToolsError(`swapping the store failed: ${(mv.err || mv.out).trim().slice(0, 200)}`, 502);
  st.vectorsFor = key;
  save();
  swapping = false;
  build = buildFresh();
  if (st.gortex && installed()) {
    await startDaemon();
    ensureSupervisor();
    await supervisorTick();
  }
  await removeShadow(home);
  console.log('codetools: gortex: the code search vectors are built; gortex uses the embedding service now');
  reconciling = reconcile(false).catch((err) => console.error(`codetools: gortex: reconcile: ${(err as Error).message}`));
}

/** Cancel a running build (the switch went off, gortex went off) and wait for it. True when one was running. */
async function cancelBuild(): Promise<boolean> {
  if (!buildRun) {
    if (build.state === 'error') build = buildFresh();
    return false;
  }
  buildCancel = true;
  await buildRun;
  return true;
}

// ---------------------------------------------------------------- turning it on and off, boot

/** gortex's global excludes (GORTEX_EXCLUDES), added once; the repos indexed before are indexed again (reconcile). */
async function ensureExcludes(): Promise<boolean> {
  if (st.excludesV >= EXCLUDES_V) return false;
  for (const p of GORTEX_EXCLUDES) {
    const r = await gx(['config', 'exclude', 'add', '--global', p], 30_000);
    if (r.code !== 0 && !/already/i.test(r.err + r.out)) console.error(`codetools: gortex: exclude ${p}: ${(r.err || r.out).trim().slice(0, 200)}`);
  }
  st.excludesV = EXCLUDES_V;
  save();
  return true;
}

/**
 * At boot (and when turned on), in the background: what gortex tracks that wasn't selected goes (0.4.13 tracked
 * workers' worktrees and /tmp checkouts by itself), a selected repo gortex lacks is tracked, one at a time, a pause
 * between them; one indexed before the excludes changed is indexed again. The ones gortex has are not re-tracked: its
 * store keeps them across restarts.
 */
async function reconcile(reindex: boolean): Promise<void> {
  const r = await gx(['repos', '--json'], 20_000);
  let have: { path: string }[];
  try {
    have = JSON.parse(r.out);
  } catch {
    console.error(`codetools: gortex: reconcile: ${(r.err || r.out).trim().slice(0, 200)}`);
    return;
  }
  const sel = new Set(st.repos.map((x) => x.path));
  for (const x of have) {
    if (sel.has(x.path)) continue;
    const u = await gx(['untrack', x.path, '--confirm'], 60_000);
    console.log(`codetools: gortex: untracked ${x.path} (not a selected repo)${u.code ? `: ${(u.err || u.out).trim().slice(0, 120)}` : ''}`);
  }
  const known = new Set(have.map((x) => x.path));
  let n = 0;
  for (const p of sel) {
    if (!fs.existsSync(p)) continue;
    if (known.has(p) && !reindex) continue;
    if (known.has(p)) await gx(['untrack', p, '--confirm'], 60_000);
    void enqueueTrack(p, n++ ? stagger : 0);
  }
  await tracking;
  reposCache = null;
}

/** Turned on: download (once), the tool, the excludes, the daemon (supervised), the selected repos. */
function bringUp(): Promise<void> {
  stopWantWatch();
  if (install.running) return install.running;
  install.error = null;
  install.running = (async () => {
    try {
      await download();
      if (!st.gortex) return; // turned off meanwhile
      install.phase = 'starting';
      writeTool();
      const reindex = await ensureExcludes();
      await startDaemon();
      ensureSupervisor();
      await supervisorTick();
      install.phase = 'ready';
      reconciling = reconcile(reindex)
        .catch((e) => console.error(`codetools: gortex: reconcile: ${(e as Error).message}`))
        // GX3: on, but no vectors for this service yet (a restart mid-build, another model): built in the background.
        .then(() => {
          if (st.gortex && st.gortexEmbeddings && embedding() && !vectorsReady()) startShadowBuild();
        });
    } catch (e) {
      install.phase = 'error';
      install.error = (e as Error).message;
      console.error(`codetools: gortex: ${install.error}`);
    } finally {
      install.running = null;
      reposCache = null;
    }
  })();
  return install.running;
}

export async function setGortex(on: unknown): Promise<{ note: string }> {
  if (typeof on !== 'boolean') throw new CodeToolsError('gortex is on or off (true or false)');
  if (on && !archName()) throw new CodeToolsError(`gortex has no Linux build for ${process.arch}`, 409);
  st.gortex = on;
  save();
  if (on) {
    void bringUp();
    return { note: installed() ? 'gortex is on: its tool is in new sessions.' : `Downloading gortex ${release.version} (about 55 MB), then it is in new sessions.` };
  }
  _stopSupervisor();
  removeTool();
  await cancelBuild();
  await stopDaemon().catch(() => {});
  setSup({ state: 'off', pid: null, rssMB: null, nextTryAt: null, note: null });
  install.phase = 'idle';
  reposCache = null;
  return { note: 'gortex is off: new sessions don’t get its tool; its daemon stopped (the download is kept).' };
}

/**
 * DT2 (0.4.15): the one line a coding worker with Web DevTools gets (workers.ts workerRules), and the master puts in
 * its briefs: pages it built are checked in the clean test browser, not in the user's (web-browser stays for real sites).
 */
export const DEVTOOLS_CHECK_LINE =
  "to check a web page you built, use Web DevTools' clean test browser (console, network, screenshots); the web browser is for real sites and carries the user's logins";
/** Web DevTools is on for workers (Settings → Code & files). */
export const devtoolsForWorkers = () => st.devtools === 'workers';

/** Web DevTools (tools/web-devtools): off, or in workers' sessions. */
export function setDevtools(mode: unknown) {
  const m = mode === true ? 'workers' : mode === false ? 'off' : mode;
  if (m !== 'off' && m !== 'workers') throw new CodeToolsError('Web DevTools is off or workers');
  st.devtools = m;
  save();
  setOptIn(DEVTOOLS_SLUG, m === 'workers');
  return {
    note:
      m === 'workers'
        ? 'Web DevTools is on for workers: new workers get a clean test browser with Chrome DevTools (traces, console, network) for the web apps they build.'
        : 'Web DevTools is off: new workers don’t get it.',
  };
}

export function setGraphviz(on: unknown) {
  if (typeof on !== 'boolean') throw new CodeToolsError('Graphviz is on or off (true or false)');
  st.graphviz = on;
  save();
  return { note: `Diagrams with Graphviz ${on ? 'on' : 'off'}: the assistant’s instructions say so from its next start.` };
}

/**
 * GX3: on with no vectors for this service yet: built in the background (shadow daemon) while the graph answers, then
 * swapped in. Off: a running build is stopped (the live daemon is untouched); a daemon using them restarts without.
 */
export async function setGortexEmbeddings(on: unknown) {
  if (typeof on !== 'boolean') throw new CodeToolsError('on or off (true or false)');
  if (on && !embedding()) throw new CodeToolsError('No embedding service: add one in Settings → Models & services first.', 409);
  st.gortexEmbeddings = on;
  save();
  if (!st.gortex || !installed()) return { note: on ? 'Saved: gortex uses your embedding service once it is on (it builds the vectors in the background first).' : 'gortex uses its built-in word vectors.' };
  if (!on) {
    const stopped = await cancelBuild();
    if (liveEmbeds) {
      await stopDaemon().catch(() => {});
      await startDaemon();
    }
    return { note: stopped ? 'Building the code search vectors stopped; gortex uses its built-in word vectors (the code graph kept answering).' : 'gortex uses its built-in word vectors.' };
  }
  if (vectorsReady()) {
    if (!liveEmbeds) {
      await stopDaemon().catch(() => {});
      await startDaemon();
    }
    return { note: 'gortex uses your embedding service for code search.' };
  }
  if (buildRun) return { note: 'The code search vectors are being built in the background; the code graph answers meanwhile.' };
  if (sup.state === 'standby') await wakeFromStandby();
  const n = await embedItems();
  startShadowBuild();
  return {
    note: `Building the code search vectors in the background${n ? ` (about ${n.toLocaleString('en-US')} items, about ${minutes(n / EMBED_RATE)} min at ~${EMBED_RATE} a second)` : ''}; the code graph answers meanwhile and switches to them when they are ready (Settings → Code tools shows the progress).`,
  };
}

export async function removeDownload() {
  if (st.gortex) throw new CodeToolsError('turn gortex off first', 409);
  fs.rmSync(optRoot(), { recursive: true, force: true });
  return { ok: true };
}

// ---------------------------------------------------------------- repos: the user's selection, tracking

// One `gortex track` at a time: three at once (three workers spawned together, EN1 on Inkling) made gortex 0.64.11 log
// "indexed repos missing per-repo counters — graph mutation cleared per-repo index?" and answer "repository not
// tracked" for the last one until a later reconcile, a minute or two on. Without --wait: gortex indexes in its daemon
// and nobody waits for it (the track verb used to hold the assistant's tool call for up to 90 s).
let tracking: Promise<unknown> = Promise.resolve();
let stagger = 15_000;
const queued = new Set<string>();
function enqueueTrack(p: string, delayMs = 0): Promise<void> {
  if (queued.has(p)) return tracking.then(() => {});
  queued.add(p);
  const job = tracking.then(async () => {
    try {
      if (delayMs) await sleep(delayMs);
      if (!st.gortex || !installed() || !st.repos.some((r) => r.path === p)) return;
      const avail = await memAvailable();
      if (avail !== null && avail < limits().maxMB / 2) {
        trackErrors.set(p, `not indexed yet: only ${avail} MB free`);
        return;
      }
      // GX3: the vendored and large files out first (gortex reads .gortexignore when it indexes).
      try {
        await leaveOutVendored(p, (await repoFacts(p)).vendored);
      } catch (e) {
        console.error(`codetools: gortex: .gortexignore in ${p}: ${(e as Error).message}`);
      }
      const r = await gx(['track', p], 60_000);
      if (r.code !== 0) trackErrors.set(p, (r.err || r.out).trim().slice(0, 300));
      else trackErrors.delete(p);
    } finally {
      queued.delete(p);
      reposCache = null;
    }
  });
  tracking = job.catch(() => {});
  return job;
}

/** The files gortex would look at (git's view: tracked plus untracked, not ignored); null when git can't say. */
async function listFiles(dir: string): Promise<string[] | null> {
  const c = gitAsUser(['-C', dir, 'ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  const r = await run(c.file, c.args, { env: c.env, timeout: 30_000, maxBuffer: 256 * 1024 * 1024 });
  if (r.code !== 0) return null;
  return r.out.split('\0').filter(Boolean);
}
async function countFiles(dir: string): Promise<number | null> {
  return (await listFiles(dir))?.length ?? null;
}

type Vendored = { path: string; bytes: number; why: string };
const CODE_EXT = /\.(?:[cm]?js|jsx|ts|tsx|css)$/i;
const kb = (b: number) => (b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
/**
 * A repo's size and the files gortex should leave out (GX3): over maxFileBytes(), or a copied-in library (its first
 * KB has a license banner and a known library's name; 16 KB and up). Never follows a symlink.
 */
export async function repoFacts(dir: string, cap = limits().maxFiles + 1): Promise<{ files: number | null; bytes: number; vendored: Vendored[] }> {
  const list = await listFiles(dir);
  if (!list) return { files: null, bytes: 0, vendored: [] };
  let bytes = 0;
  const vendored: Vendored[] = [];
  const max = maxFileBytes();
  for (const rel of list.slice(0, cap)) {
    let st0: fs.Stats;
    try {
      st0 = await fsp.lstat(path.join(dir, rel));
    } catch {
      continue;
    }
    if (!st0.isFile()) continue;
    bytes += st0.size;
    if (rel === '.gortexignore') continue;
    if (st0.size > max) {
      vendored.push({ path: rel, bytes: st0.size, why: kb(st0.size) });
      continue;
    }
    if (st0.size >= 16 * 1024 && CODE_EXT.test(rel)) {
      const fd = await fsp.open(path.join(dir, rel), 'r').catch(() => null);
      if (!fd) continue;
      try {
        const { bytesRead, buffer } = await fd.read(Buffer.alloc(1024), 0, 1024, 0);
        const head = buffer.subarray(0, bytesRead).toString('utf8');
        const lib = /@license|\/\*!/.test(head) ? LIB_BANNER.exec(head)?.[1] : null;
        if (lib) vendored.push({ path: rel, bytes: st0.size, why: `${lib}, ${kb(st0.size)}` });
      } finally {
        await fd.close();
      }
    }
  }
  vendored.sort((a, b) => b.bytes - a.bytes);
  return { files: list.length, bytes, vendored: vendored.slice(0, 500) };
}

const IGNORE_BEGIN = '# >>> Kriya: vendored and large files left out of the code graph (Settings → Code tools). Kriya keeps this block up to date.';
const IGNORE_END = '# <<< Kriya';
/**
 * The repo's .gortexignore (gortex reads it; its global config has no max_file_size in 0.64.11): Kriya's block lists
 * the vendored and large files, the user's own lines stay. A .gortexignore git doesn't track goes into
 * .git/info/exclude, so it never shows up in git status (or a worker's commit).
 */
const ignoreWrites = new Map<string, Promise<void>>();
function leaveOutVendored(dir: string, vendored: Vendored[]): Promise<void> {
  // One at a time per repo (an add and its queued track may both get here).
  const job = (ignoreWrites.get(dir) ?? Promise.resolve()).then(() => writeIgnore(dir, vendored));
  const tail = job.catch(() => {});
  ignoreWrites.set(dir, tail);
  void tail.then(() => ignoreWrites.get(dir) === tail && ignoreWrites.delete(dir));
  return job;
}
async function writeIgnore(dir: string, vendored: Vendored[]): Promise<void> {
  const file = path.join(dir, '.gortexignore');
  let old = '';
  try {
    old = fs.readFileSync(file, 'utf8');
  } catch {}
  // The user's own lines: all but Kriya's block.
  const a = old.indexOf(IGNORE_BEGIN);
  const b = a < 0 ? -1 : old.indexOf(IGNORE_END, a);
  const mine = a < 0 || b < 0 ? old : old.slice(0, a) + old.slice(b + IGNORE_END.length).replace(/^\n/, '');
  const block = vendored.length ? `${IGNORE_BEGIN}\n${vendored.map((v) => `/${v.path.replace(/([*?[\]!#\\])/g, '\\$1')}`).join('\n')}\n${IGNORE_END}\n` : '';
  const next = mine.trim() ? `${mine.replace(/\n*$/, '\n')}${block}` : block;
  if (next === old) return;
  if (!next) await asUser('rm -f "$1"', file);
  else await writeAsUser(file, next);
  if (!next) return;
  const info = gitInfo(dir);
  const g = gitAsUser(['-C', dir, 'ls-files', '--error-unmatch', '.gortexignore']);
  const tracked = await run(g.file, g.args, { env: g.env, timeout: 15_000 });
  if (!info || tracked.code === 0) return;
  const ex = path.join(info.common, 'info', 'exclude');
  let cur = '';
  try {
    cur = fs.readFileSync(ex, 'utf8');
  } catch {}
  if (!cur.split('\n').includes('/.gortexignore')) await asUser('mkdir -p "$(dirname "$1")" && printf "%s\\n" "/.gortexignore" >> "$1"', ex);
}
const vendoredNote = (v: Vendored[]) => (v.length ? `${v.length} vendored or large file${v.length === 1 ? '' : 's'} left out: ${v.slice(0, 5).map((x) => `${x.path} (${x.why})`).join(', ')}${v.length > 5 ? ', …' : ''}` : '');

/** Settings → Code tools → Repos gortex indexes: add one (a worktree or a folder in a repo adds the repo). */
export async function addRepo(folder: unknown): Promise<{ ok: true; folder: string; note: string }> {
  if (!folder || !path.isAbsolute(String(folder))) throw new CodeToolsError('folder: the absolute path of a git repo');
  let real: string;
  try {
    real = fs.realpathSync(String(folder));
  } catch {
    throw new CodeToolsError(`${folder} doesn't exist`, 404);
  }
  const info = gitInfo(real);
  if (!info) throw new CodeToolsError(`${real} is not a git repo (no .git): pick the repo's top folder`);
  const main = info.main;
  if (main === '/' || main === paths.home) throw new CodeToolsError(`${main} is too wide to index: pick a repo's folder`);
  if (st.repos.some((r) => r.path === main)) return { ok: true, folder: main, note: 'already in the list' };
  const facts = await repoFacts(main);
  const n = facts.files;
  const { maxFiles } = limits();
  if (n !== null && n > maxFiles) throw new CodeToolsError(`${main} has ${n} files, more than the ${maxFiles} gortex indexes per repo: it is left out (dependencies or generated files checked in? add them to its .gitignore)`, 409);
  // GX3: the vendored and large files go into its .gortexignore before gortex sees it.
  await leaveOutVendored(main, facts.vendored).catch((e) => console.error(`codetools: gortex: .gortexignore in ${main}: ${(e as Error).message}`));
  st.repos.push({ path: main, remote: originOf(info.common), addedAt: new Date().toISOString(), by: 'user' });
  save();
  if (st.gortex) writeTool();
  if (st.gortex && installed()) {
    if (sup.state === 'standby') void wakeFromStandby();
    void enqueueTrack(main);
  }
  reposCache = null;
  const left = vendoredNote(facts.vendored);
  return { ok: true, folder: main, note: `${st.gortex ? 'indexing in the background: the code-graph tools answer for it in a minute or two' : 'saved: gortex indexes it once it is on'}${left ? `; ${left}` : ''}` };
}

// ---------------------------------------------------------------- the assistant asks to add a repo (0.4.15 GX2)

const within = (p: string, dir: string) => p === dir || p.startsWith(dir.replace(/\/+$/, '') + '/');
const realOr = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};
/**
 * Where the assistant may ask to add a repo: the folders it and its workers work in (its drafts, the workers'
 * folders, the shared folder, the mapped folders). UPA_GORTEX_REPO_ROOTS replaces them (colon-separated). Never
 * Kriya's own state or programs. The user's own Add in Settings is not limited by this.
 */
export function repoRoots(): string[] {
  const env = process.env.UPA_GORTEX_REPO_ROOTS;
  const list = env
    ? splitPathList(env)
    : [paths.master, paths.workspaces, config.sharedDir || (isNative() ? '' : '/shared'), ...splitPathList(process.env.UPA_FILE_ROOTS)];
  return [...new Set(list.filter(Boolean).map((p) => realOr(path.resolve(p))).filter((p): p is string => !!p && p !== '/'))];
}
/** A folder the assistant names: the repo it belongs to, when that is a git repo inside repoRoots() (else why not). */
function assistantRepo(folder: string): { main: string; top: string; common: string } {
  if (!path.isAbsolute(folder)) throw new CodeToolsError(`${folder}: a repo is an absolute path`);
  const real = realOr(folder);
  if (!real) throw new CodeToolsError(`${folder} doesn't exist`, 404);
  const roots = repoRoots();
  const ok = (p: string) => roots.some((r) => within(p, r)) && !within(p, paths.state) && !within(p, optRoot()) && p !== paths.home;
  if (!ok(real)) throw new CodeToolsError(`${folder} is not inside the folders the assistant may add repos from (${roots.join(', ') || 'none'}): the user adds it in Settings → Code & files → Code tools → Repos gortex indexes`, 403);
  const info = gitInfo(real);
  if (!info) throw new CodeToolsError(`${real} is not a git repo (no .git)`);
  const main = realOr(info.main) ?? info.main;
  if (!ok(main)) throw new CodeToolsError(`${real} belongs to the repo ${main}, which is not inside the folders the assistant may add repos from (${roots.join(', ')})`, 403);
  return { main, top: info.top, common: info.common };
}

const REPOS_SHAPE = '{ "<repo folder>": true (add) | false (remove) }';
function reposValue(v: unknown): [string, boolean][] {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new CodeToolsError(`codetools.gortexRepos is ${REPOS_SHAPE}`);
  const e = Object.entries(v as Record<string, unknown>);
  if (!e.length || e.length > 5) throw new CodeToolsError(`codetools.gortexRepos: one to five repos at a time, ${REPOS_SHAPE}`);
  for (const [k, on] of e) {
    if (on !== true && on !== false) throw new CodeToolsError(`${k}: true (add it) or false (remove it); ${REPOS_SHAPE}`);
    if (!path.isAbsolute(k)) throw new CodeToolsError(`${k}: a repo is an absolute path`);
  }
  return e as [string, boolean][];
}

/** The approval card's text: each repo's path, files, size and what is left out (settings_change, before asking). */
async function previewRepos(v: unknown): Promise<{ title: string; details: string }> {
  const lines: string[] = [];
  const names: string[] = [];
  for (const [k, on] of reposValue(v)) {
    if (!on) {
      const p = path.resolve(k);
      if (!st.repos.some((r) => r.path === p)) throw new CodeToolsError(`${p} is not one of the repos gortex indexes`, 404);
      names.push(`remove ${path.basename(p)}`);
      lines.push(`Remove ${p} from the code graph (gortex forgets its graph; its files are untouched).`);
      continue;
    }
    const { main, common } = assistantRepo(k);
    names.push(path.basename(main));
    if (st.repos.some((r) => r.path === main)) {
      lines.push(`${main}: already indexed.`);
      continue;
    }
    const f = await repoFacts(main);
    const { maxFiles } = limits();
    if (f.files !== null && f.files > maxFiles) throw new CodeToolsError(`${main} has ${f.files} files, more than the ${maxFiles} gortex indexes per repo`, 409);
    const origin = originOf(common);
    lines.push(
      `Add the git repo ${main}${origin ? ` (origin ${origin})` : ''} to the code graph.`,
      `Size: ${f.files === null ? 'unknown' : `${f.files.toLocaleString('en-US')} files`}, ${kb(f.bytes)} (git's view: tracked and untracked, not ignored).`,
      f.vendored.length ? `Left out as vendored or large (.gortexignore): ${f.vendored.slice(0, 8).map((x) => `${x.path} (${x.why})`).join(', ')}${f.vendored.length > 8 ? `, and ${f.vendored.length - 8} more` : ''}.` : 'Nothing left out as vendored or large.',
    );
  }
  lines.push('gortex indexes it on this computer, in the background; the assistant and workers in it (and its worktrees) get the code-graph tools.');
  return { title: `Code graph: ${names.join(', ')}`, details: lines.join('\n') };
}

/** Apply an approved change (checked again: the folder may have changed since the card). */
async function setRepos(v: unknown): Promise<{ note: string }> {
  const notes: string[] = [];
  for (const [k, on] of reposValue(v)) {
    if (on) {
      const { main } = assistantRepo(k);
      const r = await addRepo(main);
      notes.push(`${r.folder}: ${r.note}`);
    } else {
      await removeRepo(k);
      notes.push(`${path.resolve(k)}: removed from the code graph`);
    }
  }
  return { note: notes.join('; ') };
}

/**
 * A worker or session in a git repo nobody picked: what the master can do (null when there is nothing to say: not a
 * git repo, a picked one, or gortex off).
 */
export function codeGraphHint(folder: string): string | null {
  if (!st.gortex) return null;
  const info = gitInfo(folder);
  if (!info || selectedFor(folder)) return null;
  try {
    const { main } = assistantRepo(folder);
    return `${main} is a git repo the user hasn't picked for the code graph. The master can ask the user to add it: settings_change({key: "codetools.gortexRepos", value: {"${main}": true}, reason}) shows them an approval card with its size; or they add it in Settings → Code & files → Code tools → Repos gortex indexes.`;
  } catch {
    return `${info.main} is a git repo the user hasn't picked for the code graph; only the user can add it (Settings → Code & files → Code tools → Repos gortex indexes).`;
  }
}

/** Settings: take a repo out of the list; gortex forgets its graph. */
export async function removeRepo(folder: unknown) {
  const f = path.resolve(String(folder ?? ''));
  const r = st.repos.find((x) => x.path === f);
  if (!r) throw new CodeToolsError(`${f} is not one of the repos gortex indexes`, 404);
  st.repos = st.repos.filter((x) => x !== r);
  save();
  if (st.gortex) writeTool();
  trackErrors.delete(f);
  if (installed()) {
    const job = tracking.then(() => gx(['untrack', f, '--confirm'], 60_000));
    tracking = job.catch(() => {});
  }
  reposCache = null;
  return { ok: true };
}
/** The old name (0.4.13's Untrack button). */
export const untrack = removeRepo;

/**
 * code_graph_track: which repo the assistant (or a worker) works in. Only a selected repo (or a worktree / clone of
 * one): it is indexed in the background if gortex doesn't have it yet, and the answer comes at once.
 */
export async function track(folder: unknown): Promise<{ ok: true; folder: string; note: string; worktree?: string }> {
  if (!st.gortex) throw new CodeToolsError('the code graph (gortex) is off: the user turns it on in Settings → Code & files → Code tools', 409);
  if (!installed()) throw new CodeToolsError(install.running ? `gortex is still being set up (${install.phase}): try again in a minute` : `gortex isn't installed${install.error ? `: ${install.error}` : ''}`, 409);
  if (!folder || !path.isAbsolute(String(folder))) throw new CodeToolsError('folder: the absolute path of a git repo');
  if (!fs.existsSync(String(folder))) throw new CodeToolsError(`${folder} doesn't exist`, 404);
  const sel = selectedFor(String(folder));
  if (!sel)
    throw new CodeToolsError(
      `${folder} is not one of the repos the user picked for the code graph: gortex indexes only those. ${codeGraphHint(String(folder)) ?? 'The user adds a repo in Settings → Code & files → Code tools → Repos gortex indexes.'} Use Read/Grep there meanwhile.`,
      409,
    );
  if (sup.state === 'standby') void wakeFromStandby();
  const known = reposCache?.list?.find((r) => r.path === sel.path && r.indexed);
  if (!known) void enqueueTrack(sel.path);
  const base = known ? 'indexed: ask the code-graph tools about it' : 'indexing in the background: the code-graph tools answer for it in a minute or two (until then they say "warming up")';
  // GX4: a worktree is never tracked by itself; gortex overlays it on the repo's graph for sessions running in it.
  const info = gitInfo(String(folder));
  if (info && info.top !== sel.path && realOr(info.main) === sel.path)
    return {
      ok: true,
      folder: sel.path,
      worktree: info.top,
      note: `${base}. ${info.top} is a worktree of it: sessions running there get it as an automatic overlay (its branch's own commits and uncommitted changes included; gortex refreshes it by itself after a commit or checkout). An answer marked "not from your checkout" or "catching up" may miss the newest changes: then pass require_fresh:true or Read/Grep the files changed.`,
    };
  return { ok: true, folder: sel.path, note: base };
}

/** Workers: wait (at most `ms`) until gortex has indexed the repo; false when it hasn't by then. */
export async function whenIndexed(repo: string, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  for (;;) {
    reposCache = null;
    if ((await reposFast(5000)).some((r) => r.path === repo && r.indexed)) return true;
    if (Date.now() >= until) return false;
    await sleep(3000);
  }
}

/** gortex's tracked repos (gortex repos --json), refreshed in the background, at most every 15 s. */
function refreshRepos(): Promise<void> {
  if (reposRun) return reposRun;
  reposRun = (async () => {
    const r = await gx(['repos', '--json'], 20_000);
    let list: NonNullable<NonNullable<typeof reposCache>['list']> | null = null;
    try {
      const j = JSON.parse(r.out) as { name: string; path: string; indexed?: boolean; stale?: boolean; last_indexed?: string }[];
      list = j.map((x) => ({ name: x.name, path: x.path, indexed: !!x.indexed, stale: !!x.stale, lastIndexed: x.last_indexed ?? null }));
    } catch {}
    reposCache = { at: Date.now(), list, error: list ? null : (r.err || r.out).trim().slice(0, 200) };
  })().finally(() => (reposRun = null));
  return reposRun;
}

/** The selected repos with their index state; never waits on gortex longer than `ms` (the cached state then). */
async function reposFast(ms = 1500): Promise<RepoRow[]> {
  if (st.gortex && installed() && sup.state !== 'standby' && (!reposCache || Date.now() - reposCache.at > 15_000)) {
    let t: NodeJS.Timeout | undefined;
    await Promise.race([refreshRepos(), new Promise((r) => (t = setTimeout(r, ms)))]);
    clearTimeout(t);
  }
  const by = new Map((reposCache?.list ?? []).map((x) => [x.path, x]));
  return st.repos.map((r) => ({ path: r.path, name: by.get(r.path)?.name ?? path.basename(r.path), indexed: !!by.get(r.path)?.indexed, stale: !!by.get(r.path)?.stale, lastIndexed: by.get(r.path)?.lastIndexed ?? null, by: r.by, error: trackErrors.get(r.path) ?? null }));
}

// ---------------------------------------------------------------- savings (gortex's ledger, by repo)

export type Savings = { model: string; total: { saved: number; returned: number; calls: number; usd: number }; byRepo: { repo: string; path: string | null; saved: number; returned: number; calls: number; usd: number }[]; error: string | null; at: string };
let savingsCache: { at: number; v: Savings } | null = null;
let savingsRun: Promise<Savings> | null = null;
const empty = (error: string | null): Savings => ({ model: SAVINGS_MODEL, total: { saved: 0, returned: 0, calls: 0, usd: 0 }, byRepo: [], error, at: new Date().toISOString() });
// Read in a child process as the sessions' user (the ledger is theirs; node:sqlite, read-only): never on this thread.
const LEDGER_JS = `const{DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(process.argv[1],{readOnly:true});process.stdout.write(JSON.stringify(d.prepare("SELECT repo, SUM(saved) AS saved, SUM(returned) AS returned, COUNT(*) AS calls FROM savings_events GROUP BY repo ORDER BY SUM(saved) DESC").all()))`;

/** The tokens and dollars gortex saved, by repo (cached a minute; a refresh never holds the caller past the cache). */
export async function savings(): Promise<Savings> {
  if (!installed()) return empty(null);
  if (savingsCache && Date.now() - savingsCache.at < 60_000) return savingsCache.v;
  savingsRun ??= savingsNow()
    .then((v) => ((savingsCache = { at: Date.now(), v }), v))
    .finally(() => (savingsRun = null));
  return savingsCache ? savingsCache.v : savingsRun;
}

async function savingsNow(): Promise<Savings> {
  const db = path.join(gortexHome(), '.gortex', 'sidecar.sqlite');
  const ledger = () => {
    const c = { file: process.execPath, args: ['--no-warnings', '-e', LEDGER_JS, db], env: { PATH: process.env.PATH || '/usr/bin:/bin' } };
    return run(c.file, c.args, { env: c.env, timeout: 15_000 });
  };
  const [totals, rows] = await Promise.all([gx(['savings', '--json'], 15_000), fs.existsSync(db) ? ledger() : Promise.resolve({ code: 0, out: '[]', err: '' })]);
  let t: { tokens_saved?: number; tokens_returned?: number; calls_counted?: number; cost_avoided_usd?: Record<string, number> };
  try {
    t = JSON.parse(totals.out);
  } catch {
    return empty(`gortex savings: ${(totals.err || totals.out).trim().slice(0, 200)}`);
  }
  let by: { repo: string; saved: number; returned: number; calls: number }[] = [];
  try {
    by = JSON.parse(rows.out);
  } catch {}
  // gortex names a repo by its folder's name: the selected repos first, then whatever else gortex reported.
  const pathOf = new Map([...(reposCache?.list ?? []).map((x) => [x.name, x.path] as const), ...st.repos.map((r) => [path.basename(r.path), r.path] as const)]);
  const total = { saved: t.tokens_saved ?? 0, returned: t.tokens_returned ?? 0, calls: t.calls_counted ?? 0, usd: t.cost_avoided_usd?.[SAVINGS_MODEL] ?? 0 };
  const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
  return {
    model: SAVINGS_MODEL,
    total,
    byRepo: by.map((x) => ({ repo: x.repo || '(no repo)', path: pathOf.get(x.repo) ?? null, saved: x.saved, returned: x.returned, calls: x.calls, usd: total.saved ? r4((total.usd * x.saved) / total.saved) : 0 })),
    error: rows.code ? `the ledger: ${rows.err.trim().slice(0, 200)}` : null,
    at: new Date().toISOString(),
  };
}

/** The joined machines' savings (server/hosts/gortexhost.ts registers it): Settings → Engines shows both. */
export type MachineSavings = { machine: string; label: string; savings: Savings | null; error: string | null };
let machineSavings: (() => Promise<MachineSavings[]>) | null = null;
export const setMachineSavings = (f: typeof machineSavings) => void (machineSavings = f);
export async function allSavings() {
  const [here, machines] = await Promise.all([savings(), machineSavings ? machineSavings().catch((e): MachineSavings[] => [{ machine: '', label: '', savings: null, error: (e as Error).message }]) : Promise.resolve([] as MachineSavings[])]);
  return { here, machines };
}

// ---------------------------------------------------------------- Graphviz

export async function dotVersion() {
  if (!dot) {
    const r = await run('dot', ['-V'], { timeout: 10_000 });
    dot = { ok: r.code === 0, version: (r.err || r.out).match(/version\s+([\d.]+)/)?.[1] ?? null };
  }
  return dot;
}

// ---------------------------------------------------------------- the master's CLAUDE.md

/** The Code tools section of the master's CLAUDE.md (master.ts): only the tools that are on. */
export function codeToolsSection(): string {
  const lines: string[] = [];
  if (st.graphviz) lines.push('- **Diagrams with Graphviz**: for an architecture, flow, dependency or org diagram, write DOT and render it with `dot -Tsvg in.dot -o /shared/Outputs/<name>.svg` (or -Tpng), then show the SVG on the canvas or link the file. Prefer this to ASCII art.');
  if (st.gortex && installed()) {
    const names = st.repos.map((r) => `\`${r.path}\``).join(', ');
    lines.push(
      st.repos.length
        ? `- **Code knowledge graph (gortex, the \`code-graph\` tool; workers in these repos get it too)**: it indexes only the repos the user selected: ${names}. Before a coding task in one of them (or a worktree of one), call \`code_graph_track({folder})\` (it answers at once), then ask the code-graph tools (explore, search_symbols, get_callers, find_usages, explain_change_impact) how the code is organised before reading files one by one. A worker whose folder is in one of them gets that repo; your own session gets the repo selected last. A worktree of one of them gets its own overlay (its branch's commits included) when the session runs in it. Other repos: Read/Grep; when the user wants one in the code graph (or a coding task there would gain from it), ask: \`settings_change({key: "codetools.gortexRepos", value: {"<repo folder>": true}, reason})\` (an approval card shows its size; the user can also add it in Settings → Code tools → Repos gortex indexes). When it says "warming up" or "unavailable", use Read/Grep.`
        : '- **Code knowledge graph (gortex)**: on, but no repo is selected yet: the user picks the repos it indexes in Settings → Code & files → Code tools → Repos gortex indexes, or you ask with `settings_change({key: "codetools.gortexRepos", value: {"<repo folder>": true}, reason})` (an approval card).',
    );
  }
  if (st.devtools === 'workers')
    lines.push(
      '- **Web DevTools (the `web-devtools` tool, workers only)**: a worker building or checking a web app gets a clean test Chromium with Chrome DevTools (performance traces with LCP/CLS, console errors, network requests, Lighthouse, slow CPU/network/phone emulation) on its localhost dev server. Tell workers on web apps, and release checks of one, to audit the page with it and report the numbers. It is not the user\'s browser: for the user\'s sites use web-browser. ' +
        `When you write a coding worker's brief, add (and keep web-browser in its tools): "${DEVTOOLS_CHECK_LINE}".`,
    );
  return lines.length ? `## Code tools\n\n${lines.join('\n')}\n\n` : '';
}

// ---------------------------------------------------------------- settings

const CAT = 'code';
registerOneSetting({ key: 'codetools.graphviz', category: CAT, title: 'Diagrams with Graphviz', shape: 'on | off', approval: 'none', get: () => st.graphviz, set: (v) => setGraphviz(v === 'on' ? true : v === 'off' ? false : v) });
registerOneSetting({ key: 'codetools.gortex', category: CAT, title: 'Code knowledge graph (gortex): downloads and runs a program', shape: 'on | off', approval: 'ask', get: () => st.gortex, set: (v) => setGortex(v === 'on' ? true : v === 'off' ? false : v) });
registerOneSetting({ key: 'codetools.devtools', category: CAT, title: 'Web DevTools for workers (a clean test browser with Chrome DevTools)', shape: 'off | workers', approval: 'ask', get: () => st.devtools, set: (v) => setDevtools(v === 'on' ? 'workers' : v) });
registerOneSetting({
  key: 'codetools.gortexRepos',
  category: CAT,
  title: 'Repos gortex indexes (the code graph): add or remove a git repo',
  shape: REPOS_SHAPE,
  approval: 'ask',
  get: () => Object.fromEntries(st.repos.map((r) => [r.path, true])),
  preview: previewRepos,
  set: setRepos,
});
registerOneSetting({ key: 'codetools.gortexEmbeddings', category: CAT, title: 'gortex uses my embedding service for code search', shape: 'on | off', approval: 'ask', get: () => st.gortexEmbeddings, set: (v) => setGortexEmbeddings(v === 'on' ? true : v === 'off' ? false : v) });

export function init(s: Store) {
  store = s;
  const saved = s.read<Partial<State>>(FILE) ?? {};
  const tracked = Array.isArray(saved.tracked) ? saved.tracked.filter((x): x is string => typeof x === 'string' && path.isAbsolute(x)) : [];
  st = {
    ...fresh(),
    graphviz: typeof saved.graphviz === 'boolean' ? saved.graphviz : true,
    gortex: saved.gortex === true,
    gortexEmbeddings: saved.gortexEmbeddings === true,
    excludesV: typeof saved.excludesV === 'number' ? saved.excludesV : 0,
    // 0.4.14 built the vectors inside gortex's warm-up: on there means they are in the store.
    vectorsFor: typeof saved.vectorsFor === 'string' ? saved.vectorsFor : saved.gortexEmbeddings === true ? 'legacy' : null,
    dropped: Array.isArray(saved.dropped) ? saved.dropped.filter((x): x is string => typeof x === 'string') : [],
    devtools: saved.devtools === 'workers' ? 'workers' : 'off',
  };
  if (Array.isArray(saved.repos)) {
    st.repos = saved.repos
      .filter((r): r is Repo => !!r && typeof r.path === 'string' && path.isAbsolute(r.path))
      .map((r) => ({ path: r.path, remote: typeof r.remote === 'string' ? r.remote : null, addedAt: String(r.addedAt ?? ''), by: r.by === 'upgrade' ? 'upgrade' : 'user' }));
  } else if (tracked.length) {
    // From 0.4.13: its tracked list was whatever the assistant and its workers tracked. The main checkouts carry over
    // (marked, for the user to review); worktrees, /tmp checkouts and folders that are gone don't.
    const at = new Date().toISOString();
    for (const p of tracked) {
      if (keepOnUpgrade(p)) st.repos.push({ path: p, remote: originOf(path.join(p, '.git')), addedAt: at, by: 'upgrade' });
      else st.dropped.push(p);
    }
    save();
    if (st.dropped.length) console.log(`codetools: gortex: from 0.4.13, not carried over (not a selected repo): ${st.dropped.join(', ')}`);
  }
  st.tracked = st.repos.map((r) => r.path);
  // On at the last start: if already installed with a usable tool-list cache (and no pending vector build), stay on
  // standby until first use (LOWMEM1); otherwise download/bring up now.
  if (st.gortex) {
    if (installed() && hasToolsCache() && !(st.gortexEmbeddings && embedding() && !vectorsReady()) && process.env.UPA_GORTEX_LAZY !== '0') {
      prepareLazy();
    } else {
      void bringUp();
    }
  }
  setOptIn(DEVTOOLS_SLUG, st.devtools === 'workers');
}

/** The summary for the settings page (one.ts view()). */
export const view = () => ({ graphviz: st.graphviz, devtools: st.devtools, gortex: st.gortex, installed: installed(), phase: install.phase, tracked: st.repos.length });

export async function cardView() {
  const e = embedding();
  return {
    graphviz: { on: st.graphviz, ...(await dotVersion()) },
    devtools: { mode: st.devtools, version: DEVTOOLS_MCP_VERSION },
    gortex: {
      on: st.gortex,
      version: release.version,
      arch: archName(),
      supported: !!archName(),
      installed: installed(),
      install: { phase: install.phase, bytes: install.bytes, total: install.total, error: install.error },
      daemon: sup.state === 'up',
      supervisor: supervisorState(),
      limits: limits(),
      repos: await reposFast(),
      dropped: st.dropped,
      excludes: GORTEX_EXCLUDES,
      embeddings: { on: st.gortexEmbeddings, service: e ? { label: e.label, model: e.model } : null, active: liveEmbeds, build: build.state === 'idle' ? null : buildState() },
      tools: GORTEX_TOOLS,
    },
  };
}

// ---------------------------------------------------------------- HTTP (/api/one/codetools*, one.ts delegates)

type Ctx = { json: (res: http.ServerResponse, status: number, body: unknown) => void; readJson: (req: http.IncomingMessage, limit?: number) => Promise<any> };

export async function route(req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, ctx: Ctx): Promise<boolean> {
  try {
    if (p === '/api/one/codetools' && method === 'GET') return ctx.json(res, 200, await cardView()), true;
    if (p === '/api/one/codetools' && method === 'POST') {
      const b = await ctx.readJson(req);
      const notes: string[] = [];
      if (b.graphviz !== undefined) notes.push(setGraphviz(b.graphviz).note);
      if (b.devtools !== undefined) notes.push(setDevtools(b.devtools).note);
      if (b.gortex !== undefined) notes.push((await setGortex(b.gortex)).note);
      if (b.gortexEmbeddings !== undefined) notes.push((await setGortexEmbeddings(b.gortexEmbeddings)).note);
      return ctx.json(res, 200, { notes, state: await cardView() }), true;
    }
    if (p === '/api/one/codetools/repos' && method === 'POST') {
      const r = await addRepo((await ctx.readJson(req)).folder);
      return ctx.json(res, 200, { note: r.note, folder: r.folder, state: await cardView() }), true;
    }
    if (p === '/api/one/codetools/untrack' && method === 'POST') return await removeRepo((await ctx.readJson(req)).folder), ctx.json(res, 200, await cardView()), true;
    if (p === '/api/one/codetools/savings' && method === 'GET') return ctx.json(res, 200, await allSavings()), true;
    if (p === '/api/one/codetools/remove-download' && method === 'POST') return await removeDownload(), ctx.json(res, 200, await cardView()), true;
    return false;
  } catch (e) {
    if (e instanceof CodeToolsError) return ctx.json(res, e.status, { error: e.message }), true;
    throw e;
  }
}
