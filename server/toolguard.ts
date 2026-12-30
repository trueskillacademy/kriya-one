import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureApp, stopApp } from './apps.ts';
import { paths } from './config.ts';
import { enqueue } from './inbox.ts';
import * as jobs from './jobs.ts';
import { userToolJail } from './jail.ts';
import { hardenedGitArgs, scrubbedEnv } from './safeenv.ts';
import { atomicWrite, store } from './store.ts';
import { listTools, loadTools, stdioEntry, toolSecrets, toolServices, type Tool } from './tools.ts';

// The agent's own tools (UPA_HOME/tools/<slug>; the first-party tools in the image's tools/ are read-only and not
// copied per agent, so they are left alone) are kept in git, and their data is backed up before a code change:
//
// 1. Every tool folder is a git repo: `git init` + a first commit when it is first loaded. Its data (state/, data/),
//    node_modules and logs are in .gitignore.
// 2. When a tool's code changed (found at reload_tools and at boot, e.g. after an image or tool update), its data is
//    snapshotted first (state/tool-backups/<slug>/<stamp>/, the last 5 kept), then the change is committed.
// 3. The start-up check: the MCP server must answer `initialize`, an app backend (app.start) must listen on $PORT.
//    When it fails, the latest data snapshot is restored, the code goes back with `git revert` (one commit, so the
//    broken version stays in the history) and the master gets an inbox item [tool "<slug>" · update failed].
//
// git runs with the scrubbed environment, as "Kriya <kriya@localhost>"
// set per command; the global and system git config are not read. Every write into a tool folder or the backups (the
// .gitignore, snapshots, restores, pruning) runs as the session user too (asAgent): the tool folders are the session
// user's, and the server's own user may only read them.
//
// Data tiers, picked by the manifest's "data": "files" (the default: copy the tool's state/ and data/ folders) or
// "sqlite" (files, plus every SQLite database in them (*.db, *.sqlite, *.sqlite3) as a consistent copy made with
// node:sqlite's VACUUM INTO, so a database written while it is copied is never torn; the files tier leaves those out).
// A tier is snapshot(tool, dest) (writes under dest,
// returns whether there was anything) and restore(tool, src), either may be async.
//
// 0.4.14 (responsiveness): every child (cp, rm, find, git) runs asynchronously with a deadline, and VACUUM INTO runs
// in the server's jobs process (jobs.ts) with its own connection: 0.4.13 ran them with spawnSync and an in-process
// DatabaseSync, which held the server's main thread for the whole copy (up to 300 s allowed per call) at boot and at
// every reload_tools.

export interface DataTier {
  /** Copy the tool's data of this tier under `dest`; false when the tool has none. */
  snapshot(tool: Tool, dest: string): boolean | Promise<boolean>;
  /** Put a snapshot made by `snapshot` back. */
  restore(tool: Tool, src: string): void | Promise<void>;
}

const DATA_DIRS = ['state', 'data'];

type Ran = { status: number | null; stdout: string; stderr: string; error?: Error };

/** A child process, asynchronously, killed at its deadline (its output kept up to 1 MB). */
export function run(file: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<Ran> {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let done = false;
    let timedOut = false;
    const p = spawn(file, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const end = (r: Ran) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        p.kill('SIGKILL');
      } catch {}
    }, timeoutMs);
    p.stdout.on('data', (d) => out.length < 1e6 && (out += d));
    p.stderr.on('data', (d) => err.length < 1e6 && (err += d));
    p.on('error', (e) => end({ status: null, stdout: out, stderr: err, error: e }));
    p.on('close', (code) => end({ status: timedOut ? null : code, stdout: out, stderr: timedOut ? `${err}\ntimed out after ${timeoutMs / 1000} s` : err }));
  });
}

/** A shell script run as the session user (the owner of the tool folders): sh -c script with $1… = args. */
async function asAgent(script: string, ...args: string[]) {
  const c = { file: 'sh', args: ['-c', script, 'sh', ...args], env: scrubbedEnv() };
  const r = await run(c.file, c.args, c.env, 300_000);
  if (r.status !== 0) throw new Error(`${script.split(' ')[0]}: ${(r.stderr || r.error?.message || `exit ${r.status}`).trim().slice(0, 300)}`);
  return r.stdout;
}
const DB_RE = /\.(db|sqlite3?)$/;

/** Whether a path is a real folder or file (not a link), asynchronously. */
const realEntry = async (p: string) => {
  const st = await fs.promises.lstat(p).catch(() => null);
  return !!st && !st.isSymbolicLink();
};

/** The SQLite databases in the tool's data folders, relative to the tool folder. */
async function databases(tool: Tool): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string) => {
    for (const e of await fs.promises.readdir(path.join(tool.dir, rel), { withFileTypes: true })) {
      const r = path.join(rel, e.name);
      if (e.isDirectory()) await walk(r);
      else if (e.isFile() && DB_RE.test(e.name)) out.push(r);
    }
  };
  for (const d of DATA_DIRS) if (await realEntry(path.join(tool.dir, d))) await walk(d);
  return out;
}

export const TIERS: Record<string, DataTier> = {
  files: {
    async snapshot(tool, dest) {
      let any = false;
      for (const d of DATA_DIRS) {
        const src = path.join(tool.dir, d);
        if (!(await realEntry(src))) continue;
        await asAgent('mkdir -p "$2" && cp -a "$1" "$2/"', src, dest);
        // A sqlite tool's databases are the sqlite tier's (a raw copy of a database in use can be torn).
        if (tool.data === 'sqlite') await asAgent(`find "$1" -type f \\( -name '*.db' -o -name '*.db-wal' -o -name '*.db-shm' -o -name '*.db-journal' -o -name '*.sqlite' -o -name '*.sqlite-wal' -o -name '*.sqlite-shm' -o -name '*.sqlite-journal' -o -name '*.sqlite3' -o -name '*.sqlite3-wal' -o -name '*.sqlite3-shm' -o -name '*.sqlite3-journal' \\) -delete`, path.join(dest, d));
        any = true;
      }
      return any;
    },
    async restore(tool, src) {
      for (const d of DATA_DIRS) {
        const from = path.join(src, d);
        const to = path.join(tool.dir, d);
        if (!(await fs.promises.lstat(from).catch(() => null))) continue;
        await asAgent('rm -rf "$2" && cp -a "$1" "$2"', from, to);
      }
    },
  },
};

TIERS.sqlite = {
  async snapshot(tool, dest) {
    const dbs = await databases(tool);
    for (const rel of dbs) {
      const to = path.join(dest, rel);
      await asAgent('mkdir -p "$1"', path.dirname(to));
      // VACUUM INTO a file of the server's own (in the jobs process), then the session user copies it in.
      const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'kriya-sqlite-'));
      try {
        await fs.promises.chmod(tmp, 0o755);
        const out = path.join(tmp, 'db');
        await jobs.call('vacuumInto', { src: path.join(tool.dir, rel), dest: out }, 300_000);
        await fs.promises.chmod(out, 0o644);
        await asAgent('cp "$1" "$2"', out, to);
      } catch {
        // Not readable as a database here (or locked): the file as it is, with its write-ahead log.
        await asAgent('cp "$1" "$2" && { [ ! -f "$1-wal" ] || cp "$1-wal" "$2-wal"; }', path.join(tool.dir, rel), to);
      } finally {
        await fs.promises.rm(tmp, { recursive: true, force: true });
      }
    }
    return dbs.length > 0;
  },
  async restore(tool, src) {
    const walk = async (rel: string) => {
      for (const e of await fs.promises.readdir(path.join(src, rel), { withFileTypes: true })) {
        const r = path.join(rel, e.name);
        if (e.isDirectory()) await walk(r);
        else if (DB_RE.test(e.name)) {
          const to = path.join(tool.dir, r);
          await asAgent('rm -f "$2-wal" "$2-shm" "$2-journal" && mkdir -p "$(dirname "$2")" && cp "$1" "$2" && { [ ! -f "$1-wal" ] || cp "$1-wal" "$2-wal"; }', path.join(src, r), to);
        }
      }
    };
    if (await fs.promises.lstat(src).catch(() => null)) await walk('');
  },
};

const KEEP_SNAPSHOTS = 5;
/** The tiers a tool's data is snapshotted with ("data" in its manifest). */
export const tiersFor = (tool: Tool) => (tool.data === 'sqlite' ? ['files', 'sqlite'] : ['files']);
const backupRoot = (slug: string) => path.join(paths.state, 'tool-backups', slug);
const IGNORED = ['state/', 'data/', 'node_modules/', '.venv/', 'venv/', '__pycache__/', '*.log'];

// ---------------------------------------------------------------- git

async function git(dir: string, args: string[]): Promise<{ ok: boolean; out: string; err: string }> {
  const env = { ...scrubbedEnv(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
  const ident = [...hardenedGitArgs(), '-c', 'user.name=Kriya', '-c', 'user.email=kriya@localhost', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main'];
  const c = { file: 'git', args: [...ident, '-C', dir, ...args], env: env };
  const r = await run(c.file, c.args, c.env, 60_000);
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr || r.error?.message || '').trim() };
}

const head = async (dir: string) => {
  const r = await git(dir, ['rev-parse', '--verify', '-q', 'HEAD']);
  return r.ok ? r.out : null;
};

/** git init (with .gitignore) when the folder isn't a repo yet. True when it was made now. */
export async function ensureRepo(dir: string): Promise<boolean> {
  if (await fs.promises.lstat(path.join(dir, '.git')).catch(() => null)) return false;
  // The tool's own .gitignore is kept; what Kriya keeps out is added to it.
  const file = path.join(dir, '.gitignore');
  const had = await fs.promises.readFile(file, 'utf8').catch(() => '');
  const missing = IGNORED.filter((l) => !had.split('\n').some((x) => x.trim() === l));
  if (missing.length) await asAgent('printf %s "$2" >> "$1"', file, `${had && !had.endsWith('\n') ? '\n' : ''}# Kept out of git by Kriya: the tool's data (backed up separately), installs and logs.\n${missing.join('\n')}\n`);
  const r = await git(dir, ['init', '-q']);
  if (!r.ok) throw new Error(`git init: ${r.err}`);
  return true;
}

/** Commit everything that changed; the new commit, or null when nothing did. */
export async function commitAll(dir: string, message: string): Promise<string | null> {
  await git(dir, ['add', '-A']);
  if ((await git(dir, ['diff', '--cached', '--quiet'])).ok && (await head(dir))) return null;
  const r = await git(dir, ['commit', '-q', '--allow-empty-message', '-m', message]);
  if (!r.ok) throw new Error(`git commit: ${r.err}`);
  return head(dir);
}

const dirty = async (dir: string) => (await git(dir, ['status', '--porcelain'])).out !== '';

// ---------------------------------------------------------------- data snapshots

/** Snapshot every tier of the tool's data; the snapshot folder. Older ones beyond the last 5 are removed. */
export async function snapshotData(tool: Tool, reason: string): Promise<string> {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const root = backupRoot(tool.slug);
  let dir = path.join(root, stamp);
  for (let i = 1; await fs.promises.lstat(dir).catch(() => null); i++) dir = path.join(root, `${stamp}-${i}`);
  await asAgent('mkdir -p "$1"', dir);
  const tiers: string[] = [];
  for (const t of tiersFor(tool)) if (await TIERS[t]?.snapshot(tool, path.join(dir, t))) tiers.push(t);
  await asAgent('printf %s "$2" > "$1"', path.join(dir, 'meta.json'), JSON.stringify({ tool: tool.slug, at: new Date().toISOString(), reason, commit: await head(tool.dir), tiers }, null, 2));
  const all = (await fs.promises.readdir(root)).sort();
  const old = all.slice(0, Math.max(0, all.length - KEEP_SNAPSHOTS)).map((o) => path.join(root, o));
  if (old.length) await asAgent('rm -rf "$@"', ...old);
  return dir;
}

export async function restoreData(tool: Tool, snapshot: string) {
  const meta = JSON.parse(await fs.promises.readFile(path.join(snapshot, 'meta.json'), 'utf8')) as { tiers: string[] };
  for (const t of meta.tiers) await TIERS[t]?.restore(tool, path.join(snapshot, t));
}

// ---------------------------------------------------------------- the start-up check

const checkMs = () => Math.max(2, Number(process.env.UPA_TOOL_CHECK_S) || 20) * 1000;

/** The tool's MCP server answers `initialize` on stdio. Null when it does, else why not. */
async function checkMcp(tool: Tool): Promise<string | null> {
  const entry = stdioEntry(tool, '');
  if (!entry) return null;
  return new Promise((resolve) => {
    const c = { file: entry.command, args: entry.args, env: { ...scrubbedEnv(), ...entry.env } };
    let err = '';
    let out = '';
    let done = false;
    const finish = (why: string | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        p.kill();
      } catch {}
      resolve(why);
    };
    const p = spawn(c.file, c.args, { cwd: tool.dir, env: c.env, stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => finish(`its MCP server did not answer initialize within ${checkMs() / 1000}s${err ? `: ${tail(err)}` : ''}`), checkMs());
    p.on('error', (e) => finish(`its MCP server did not start: ${e.message}`));
    p.stderr.on('data', (d) => (err = (err + d).slice(-4000)));
    p.stdout.on('data', (d) => {
      out += d;
      for (const line of out.split('\n').slice(0, -1)) {
        try {
          const m = JSON.parse(line);
          if (m.id === 1) return finish(m.result ? null : `its MCP server answered initialize with an error: ${JSON.stringify(m.error ?? m).slice(0, 300)}`);
        } catch {}
      }
    });
    p.on('exit', (code, sig) => finish(`its MCP server exited (${sig ?? `code ${code}`}) before answering initialize${err ? `: ${tail(err)}` : ''}`));
    p.stdin.on('error', () => {});
    p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'kriya-start-check', version: '1' } } })}\n`);
  });
}

/** The tool's app backend (app.start) listens on $PORT. */
async function checkApp(tool: Tool): Promise<string | null> {
  if (!tool.app?.start) return null;
  const key = `check-${tool.slug}`;
  try {
    await ensureApp(key, path.join(tool.dir, tool.app.start), { ...toolSecrets(tool), ...toolServices(tool), UPA_TOOL_DIR: tool.dir, UPA_BASE: `/tools/${tool.slug}/app/` }, {}, userToolJail(tool));
    return null;
  } catch (e) {
    return `its app backend: ${(e as Error).message}`;
  } finally {
    stopApp(key);
  }
}

/** The useful end of a stderr: its error lines when there are any (a stack trace's message), else the last lines. */
function tail(s: string) {
  const lines = s.trim().split('\n').map((l) => l.trimEnd()).filter(Boolean);
  const errors = lines.filter((l) => /error|exception|cannot|not found/i.test(l) && !/^\s+at /.test(l));
  return (errors.length ? errors.slice(-3) : lines.slice(-6)).join('\n').slice(-800);
}

/**
 * What must be ready before a tool's start-up check, per tool slug (0.4.14 GX): the code-graph tool's gortex daemon,
 * which warms up for a while after a restart (on 5 Dec the boot check ran before it was up, failed with "gortex daemon
 * is unavailable and embedded MCP mode is disabled" and rolled the tool back). Each waits at most PREP_MS.
 */
const preps = new Map<string, () => Promise<unknown>>();
const PREP_MS = 30_000;
export function beforeStartCheck(slug: string, fn: () => Promise<unknown>) {
  preps.set(slug, fn);
}

/** The start-up check of one tool: null when it passes, else what failed. */
export async function startCheck(tool: Tool): Promise<string | null> {
  if (tool.error) return `its manifest: ${tool.error}`;
  const prep = preps.get(tool.slug);
  if (prep) {
    let t: NodeJS.Timeout | undefined;
    await Promise.race([prep().catch((e) => console.error(`tools: ${tool.slug}: before its check: ${(e as Error).message}`)), new Promise((r) => (t = setTimeout(r, PREP_MS)))]);
    clearTimeout(t);
  }
  return (await checkMcp(tool)) ?? (await checkApp(tool));
}

// ---------------------------------------------------------------- the guard

let chain: Promise<unknown> = Promise.resolve();

/** What happened to one tool; `reason`: why its new code did not start (rolled back). */
export type ToolChange = { slug: string; result: string; reason?: string };
const reasons = new Map<string, string>();

/**
 * Re-scan the tools and handle the agent's own: a repo for each, and for each changed one a data snapshot, a commit and
 * the start-up check (rolled back when it fails). `why` goes into the commit message (reload_tools, boot). Runs one at a
 * time. Returns what happened per tool.
 */
export function guardTools(why: string): Promise<ToolChange[]> {
  const run = chain.then(() => guardOnce(why));
  chain = run.catch(() => {});
  return run;
}

/** Something else that changes a tool's files, never while the guard looks at them. */
export function alone<T>(f: () => Promise<T>): Promise<T> {
  const run = chain.then(f);
  chain = run.catch(() => {});
  return run;
}

async function guardOnce(why: string) {
  loadTools();
  const results: ToolChange[] = [];
  reasons.clear();
  let rolledBack = false;
  for (const tool of listTools().filter((t) => t.source === 'user')) {
    try {
      const r = await guardOne(tool, why);
      const reason = reasons.get(tool.slug);
      if (r) results.push({ slug: tool.slug, result: r, ...(reason ? { reason } : {}) });
      if (r === 'rolled back') rolledBack = true;
    } catch (e) {
      console.error(`tools: ${tool.slug}: ${(e as Error).message}`);
      results.push({ slug: tool.slug, result: `error: ${(e as Error).message}` });
    }
  }
  if (rolledBack) loadTools();
  return results;
}

/** A tool Kriya sees for the first time: it has to be live before it counts as done (livecheck.ts). Older ones only get a note. */
const isNew = (slug: string) => store.update((s) => void (s.liveTools = [...(s.liveTools ?? []).filter((x) => x !== slug), slug].slice(-500)));

async function guardOne(tool: Tool, why: string): Promise<string | null> {
  if (await ensureRepo(tool.dir)) {
    if (tool.app) isNew(tool.slug);
    await commitAll(tool.dir, `Add ${tool.slug} (${why})`);
    return 'repo created';
  }
  if (!(await head(tool.dir))) {
    await commitAll(tool.dir, `Add ${tool.slug} (${why})`);
    return 'first commit';
  }
  if (!(await dirty(tool.dir))) return null;
  const snapshot = await snapshotData(tool, `before the ${why} change`);
  const commit = await commitAll(tool.dir, `Update ${tool.slug} (${why})`);
  if (!commit) return null;
  stopApp(`tool-${tool.slug}`); // the next request starts the new code
  const failed = await startCheck(tool);
  if (!failed) {
    // TL1: the sessions' running servers of this tool, and only of this one, start again with it (bin/kriya-tool-run.mjs).
    atomicWrite(path.join(tool.dir, '.git', 'kriya-version'), commit);
    return 'committed';
  }
  reasons.set(tool.slug, failed);

  // Broken: data back, code back, the master told.
  stopApp(`tool-${tool.slug}`);
  let restored = false;
  try {
    await restoreData(tool, snapshot);
    restored = true;
  } catch (e) {
    console.error(`tools: ${tool.slug}: restoring the data: ${(e as Error).message}`);
  }
  const rev = await git(tool.dir, ['revert', '--no-edit', 'HEAD']);
  const short = commit.slice(0, 8);
  const lines = [
    `The update of tool "${tool.slug}" (commit ${short}) failed its start-up check: ${failed}`,
    rev.ok ? `Its code was rolled back to the previous version (git revert of ${short} in ${tool.dir}; the broken change is still in the history: \`git -C ${tool.dir} show ${short}\`).` : `Rolling its code back failed (${rev.err.slice(0, 200)}); fix it in ${tool.dir}.`,
    restored ? `Its data (state/) was restored from the snapshot taken before the update (${snapshot}).` : `Restoring its data from ${snapshot} failed; look at it.`,
    'Fix the tool, then call reload_tools again.',
  ];
  console.error(`tools: ${tool.slug}: update failed the start-up check (${failed}); rolled back`);
  enqueue(`tool "${tool.slug}" · update failed`, lines.join('\n'));
  return 'rolled back';
}
