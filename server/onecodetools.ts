import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { paths } from './config.ts';
import { embedding } from './onefilesearch.ts';
import { registerOneSetting } from './onesettingsreg.ts';
import { asSessionUser } from './safeenv.ts';
import { loadTools, setOptIn } from './tools.ts';

// Kriya One: code tools (item 3, docs/kriya-one/CODE-TOOLS.md), each a setting in Settings → Code & files.
// - Graphviz: in the image (docker/one.Dockerfile); the setting only says whether the master's CLAUDE.md tells it to
//   draw diagrams with `dot`.
// - gortex (https://github.com/zzet/gortex, Apache-2.0): a code knowledge graph as an MCP server. Downloaded only when
//   turned on: the release pinned below, its sha256 checked, unpacked to $UPA_HOME/opt/gortex/<version>/gortex. Then a
//   user tool $UPA_HOME/tools/code-graph (an MCP stdio server through run.sh, read-only navigation tools, for the master and workers), its daemon
//   as the sessions' user with its state (HOME) in $UPA_HOME/state/gortex and telemetry off. MCP only: never
//   `gortex init`/`install` (their Read/Grep/Glob hooks would fight Kriya's own). Off: the tool goes and the daemon
//   stops; the download stays until "Remove download".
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

export type DevtoolsMode = 'off' | 'workers';
type State = { graphviz: boolean; gortex: boolean; gortexEmbeddings: boolean; devtools: DevtoolsMode; tracked: string[] };
type Store = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void };
type Phase = 'idle' | 'downloading' | 'verifying' | 'unpacking' | 'starting' | 'ready' | 'error';

const FILE = 'codetools.json';
const DEFAULTS: State = { graphviz: true, gortex: false, gortexEmbeddings: false, devtools: 'off', tracked: [] };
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
let st: State = { ...DEFAULTS, tracked: [] };
let release = { version: GORTEX_VERSION, sha256: GORTEX_SHA256, url: gortexUrl };
let install: { phase: Phase; bytes: number; total: number | null; error: string | null; running: Promise<void> | null } = { phase: 'idle', bytes: 0, total: null, error: null, running: null };
let dot: { ok: boolean; version: string | null } | null = null;
let reposCache: { at: number; list: { path: string; name: string; indexed: boolean; stale: boolean; lastIndexed: string | null }[] | null; error: string | null } | null = null;

const save = () => store?.write(FILE, st);

/** Tests: a local fake release (its URL per arch and sha256). */
export function _setRelease(r: { version: string; sha256: Record<string, string>; url: (version: string, arch: string) => string } | null) {
  release = r ?? { version: GORTEX_VERSION, sha256: GORTEX_SHA256, url: gortexUrl };
}
/** Tests: the install that is running (await it). */
export const _installRun = () => install.running;
/** Tests: back to the start. */
export function _reset() {
  st = { ...DEFAULTS, tracked: [] };
  setOptIn(DEVTOOLS_SLUG, false);
  store = null;
  install = { phase: 'idle', bytes: 0, total: null, error: null, running: null };
  reposCache = null;
  dot = null;
}

// ---------------------------------------------------------------- where things are

export const archName = (a = process.arch) => (a === 'arm64' ? 'arm64' : a === 'x64' ? 'amd64' : null);
const optRoot = () => path.join(paths.home, 'opt', 'gortex');
const optDir = () => path.join(optRoot(), release.version);
export const gortexBin = () => path.join(optDir(), 'gortex');
export const gortexHome = () => path.join(paths.home, 'state', 'gortex');
const toolDir = () => path.join(paths.userTools, TOOL_SLUG);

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

// ---------------------------------------------------------------- download, verify, unpack

const run = (file: string, args: string[], o: { env?: Record<string, string>; timeout?: number; cwd?: string } = {}) =>
  new Promise<{ code: number; out: string; err: string }>((resolve) =>
    execFile(file, args, { env: o.env, timeout: o.timeout ?? 60_000, cwd: o.cwd, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (e, out, err) =>
      resolve({ code: e ? (typeof (e as { code?: unknown }).code === 'number' ? ((e as { code: number }).code) : 1) : 0, out: String(out ?? ''), err: String(err ?? (e ? e.message : '')) }),
    ),
  );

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

/** gortex's environment: its HOME (all its state) under $UPA_HOME/state/gortex, no telemetry. */
function gxEnv(): Record<string, string> {
  const e = embedding();
  return {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: gortexHome(),
    GORTEX_TELEMETRY: '0',
    DO_NOT_TRACK: '1',
    NO_COLOR: '1',
    ...(st.gortexEmbeddings && e?.token ? { GORTEX_EMBEDDINGS_API_KEY: e.token } : {}),
  };
}

/** Run gortex as the sessions' user (asSessionUser), so the daemon and its files are theirs. */
export async function gx(args: string[], timeout = 60_000) {
  ensureHome();
  const c = asSessionUser(gortexBin(), args, gxEnv());
  return run(c.file, c.args, { env: c.env, timeout, cwd: gortexHome() });
}

function ensureHome() {
  fs.mkdirSync(gortexHome(), { recursive: true, mode: 0o2775 });
  try {
    fs.chmodSync(gortexHome(), 0o2775); // the server (upa) makes it, the sessions' user (agent, same group) writes it
  } catch {}
}

/** The tool folder: manifest.json and run.sh (gortex mcp with its HOME and the read-only tool preset). */
export function writeTool() {
  const d = toolDir();
  fs.mkdirSync(d, { recursive: true });
  const sh = [
    '#!/bin/sh',
    '# Written by Kriya One (server/onecodetools.ts; Settings → Code & files → Code tools). Changes are overwritten.',
    `HOME=${shq(gortexHome())}; export HOME`,
    'GORTEX_TELEMETRY=0; DO_NOT_TRACK=1; export GORTEX_TELEMETRY DO_NOT_TRACK',
    // gortex finds its daemon under XDG_CACHE_HOME / XDG_RUNTIME_DIR when they are set: an OpenCode worker sets the XDG
    // folders to its own (EN1), and its gortex then saw no daemon ("repository not tracked"). The daemon's HOME only.
    'unset XDG_CACHE_HOME XDG_RUNTIME_DIR XDG_DATA_HOME XDG_STATE_HOME XDG_CONFIG_HOME',
    // gortex answers for the repo the session runs in (its cwd). A session outside every tracked repo (the master in
    // its own folder) gets the repo tracked last; a worker started in a repo keeps its own.
    ...(st.tracked.length ? [`case "$PWD/" in ${st.tracked.map((t) => `${shq(t + '/')}*`).join('|')}) ;; *) cd ${shq(st.tracked.at(-1)!)} 2>/dev/null ;; esac`] : []),
    `exec ${shq(gortexBin())} mcp --tools ${shq(GORTEX_TOOLS)} "$@"`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(d, 'run.sh'), sh, { mode: 0o755 });
  const manifest = {
    slug: TOOL_SLUG,
    name: 'Code graph (gortex)',
    version: release.version,
    description:
      'A knowledge graph of the code in the git repos tracked with code_graph_track (gortex): use it for questions about how code is organised, to find symbols, their callers and callees, usages, dependencies and the impact of a change, and to explore a codebase before reading files one by one (it answers with the relevant symbols and their source, in far fewer tokens). Start with its explore / search tools; a repo must be tracked first (code_graph_track({folder}) once per repo). Read only: edit files with your own tools.',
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

/** gortex's daemon.pid from before the container was recreated (the data folder outlives it): when the pid in it isn't
 *  a gortex process here, gortex refuses to start ("daemon already running (pid N)", whatever has that pid now).
 *  Then the pid file and its state file go. True when it removed them. */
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
    // The sessions' user made them (gortex runs as that user): it removes them.
    const c = asSessionUser('rm', ['-f', ...files], { PATH: process.env.PATH || '/usr/bin:/bin' });
    execFileSync(c.file, c.args, { env: c.env, stdio: 'ignore', timeout: 15_000 });
  }
  console.log(`codetools: gortex: removed a stale daemon.pid (pid ${pid} is not gortex here: the container was recreated)`);
  return true;
}

export async function startDaemon(): Promise<void> {
  ensureHome();
  if (await daemonRunning()) return;
  try {
    clearStalePid();
  } catch (e) {
    console.error(`codetools: gortex: ${(e as Error).message}`);
  }
  const e = st.gortexEmbeddings ? embedding() : null;
  const args = ['daemon', 'start', '--detach', '--tools', GORTEX_TOOLS, ...(e ? ['--embeddings', '--embeddings-url', e.url.replace(/\/+$/, '') + (/\/v1$/.test(e.url) ? '' : '/v1'), '--embeddings-model', e.model] : [])];
  const r = await gx(args, 60_000);
  if (r.code === 0) return;
  // A session's `gortex mcp` may have started one at the same moment (it does that by itself): then this start exits
  // and theirs comes up. Wait for whichever won before calling it a failure.
  for (let i = 0; i < 10; i++) {
    if (await daemonRunning()) return;
    await new Promise((res) => setTimeout(res, daemonWaitMs));
  }
  throw new CodeToolsError(`the gortex daemon didn't start: ${(r.err || r.out).trim().slice(0, 300)}`, 502);
}

export async function stopDaemon(): Promise<void> {
  if (!installed()) return;
  await gx(['daemon', 'stop'], 60_000);
}

/** Turned on: download (once), the tool, the daemon, the repos tracked before. Progress in view().install. */
function bringUp(): Promise<void> {
  if (install.running) return install.running;
  install.error = null;
  install.running = (async () => {
    try {
      await download();
      if (!st.gortex) return; // turned off meanwhile
      install.phase = 'starting';
      writeTool();
      await startDaemon();
      for (const f of st.tracked) if (fs.existsSync(f)) await gx(['track', f], 120_000);
      install.phase = 'ready';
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
  removeTool();
  await stopDaemon().catch(() => {});
  install.phase = 'idle';
  reposCache = null;
  return { note: 'gortex is off: new sessions don’t get its tool; its daemon stopped (the download is kept).' };
}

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

export async function setGortexEmbeddings(on: unknown) {
  if (typeof on !== 'boolean') throw new CodeToolsError('on or off (true or false)');
  if (on && !embedding()) throw new CodeToolsError('No embedding service: add one in Settings → Models & services first.', 409);
  st.gortexEmbeddings = on;
  save();
  if (st.gortex && installed()) {
    await stopDaemon().catch(() => {});
    await startDaemon();
  }
  return { note: on ? 'gortex uses your embedding service for code search.' : 'gortex uses its built-in word vectors.' };
}

export async function removeDownload() {
  if (st.gortex) throw new CodeToolsError('turn gortex off first', 409);
  fs.rmSync(optRoot(), { recursive: true, force: true });
  return { ok: true };
}

// ---------------------------------------------------------------- repos

/** Track a git repo (the master's or a worker's folder): gortex indexes it; waits up to 90 s for the first index. */
// One `gortex track` at a time: three at once (three workers spawned together, EN1 on Inkling) made gortex 0.64.11 log
// "indexed repos missing per-repo counters — graph mutation cleared per-repo index?" and answer "repository not
// tracked" for the last one until a later reconcile, a minute or two on.
let tracking: Promise<unknown> = Promise.resolve();
export function track(folder: unknown): Promise<{ ok: true; folder: string; note: string }> {
  const run = tracking.then(() => trackNow(folder));
  tracking = run.catch(() => {});
  return run;
}

async function trackNow(folder: unknown): Promise<{ ok: true; folder: string; note: string }> {
  if (!st.gortex) throw new CodeToolsError('the code graph (gortex) is off: the user turns it on in Settings → Code & files → Code tools', 409);
  if (!installed()) throw new CodeToolsError(install.running ? `gortex is still being set up (${install.phase}): try again in a minute` : `gortex isn't installed${install.error ? `: ${install.error}` : ''}`, 409);
  const f = path.resolve(String(folder ?? ''));
  if (!folder || !path.isAbsolute(String(folder))) throw new CodeToolsError('folder: the absolute path of a git repo');
  let real: string;
  try {
    real = fs.realpathSync(f);
  } catch {
    throw new CodeToolsError(`${f} doesn't exist`, 404);
  }
  if (!fs.statSync(real).isDirectory() || !fs.existsSync(path.join(real, '.git'))) throw new CodeToolsError(`${f} is not a git repo (no .git): track the repo's top folder`);
  if (real === '/' || real === paths.home) throw new CodeToolsError(`${f} is too wide to track: give a repo's folder`);
  await startDaemon();
  const r = await gx(['track', real, '--wait', '--wait-timeout', '90s'], 120_000);
  if (r.code !== 0 && !/timed out|timeout|still/i.test(r.err + r.out)) throw new CodeToolsError(`gortex track failed: ${(r.err || r.out).trim().slice(0, 300)}`, 502);
  st.tracked = [...st.tracked.filter((x) => x !== real), real];
  save();
  writeTool();
  reposCache = null;
  return { ok: true, folder: real, note: r.code === 0 ? 'indexed: ask the code-graph tools about it' : 'tracked; the first index is still running (try the code-graph tools in a minute)' };
}

export async function untrack(folder: unknown) {
  const f = path.resolve(String(folder ?? ''));
  if (!st.tracked.includes(f)) throw new CodeToolsError(`${f} is not tracked`, 404);
  if (installed() && (await daemonRunning())) {
    const r = await gx(['untrack', f, '--confirm'], 60_000);
    if (r.code !== 0) throw new CodeToolsError(`gortex untrack failed: ${(r.err || r.out).trim().slice(0, 300)}`, 502);
  }
  st.tracked = st.tracked.filter((x) => x !== f);
  save();
  if (st.gortex) writeTool();
  reposCache = null;
  return { ok: true };
}

/** The tracked repos with their index state (gortex repos --json, cached 15 s). */
async function repos() {
  if (!st.gortex || !installed()) return st.tracked.map((p) => ({ path: p, name: path.basename(p), indexed: false, stale: false, lastIndexed: null }));
  if (reposCache && Date.now() - reposCache.at < 15_000) return reposCache.list ?? [];
  const r = await gx(['repos', '--json'], 20_000);
  let list: NonNullable<NonNullable<typeof reposCache>['list']> | null = null;
  try {
    const j = JSON.parse(r.out) as { name: string; path: string; indexed?: boolean; stale?: boolean; last_indexed?: string }[];
    const by = new Map(j.map((x) => [x.path, x]));
    list = [...new Set([...st.tracked, ...j.map((x) => x.path)])].map((p) => ({ path: p, name: by.get(p)?.name ?? path.basename(p), indexed: !!by.get(p)?.indexed, stale: !!by.get(p)?.stale, lastIndexed: by.get(p)?.last_indexed ?? null }));
  } catch {}
  reposCache = { at: Date.now(), list, error: list ? null : (r.err || r.out).trim().slice(0, 200) };
  return list ?? st.tracked.map((p) => ({ path: p, name: path.basename(p), indexed: false, stale: false, lastIndexed: null }));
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
  if (st.gortex && installed())
    lines.push(
      '- **Code knowledge graph (gortex, the `code-graph` tool; workers get it too)**: before a coding task in a git repo, call `code_graph_track({folder})` once for that repo; then ask the code-graph tools (explore, search_symbols, get_callers, find_usages, explain_change_impact) how the code is organised before reading files one by one. They answer for the repo the session runs in: a worker whose folder is the repo gets that repo; your own session gets the repo tracked last (from your next start). Tell workers on code to use them.',
    );
  if (st.devtools === 'workers')
    lines.push(
      '- **Web DevTools (the `web-devtools` tool, workers only)**: a worker building or checking a web app gets a clean test Chromium with Chrome DevTools (performance traces with LCP/CLS, console errors, network requests, Lighthouse, slow CPU/network/phone emulation) on its localhost dev server. Tell workers on web apps, and release checks of one, to audit the page with it and report the numbers. It is not the user\'s browser: for the user\'s sites use web-browser.',
    );
  return lines.length ? `## Code tools\n\n${lines.join('\n')}\n\n` : '';
}

// ---------------------------------------------------------------- settings

const CAT = 'code';
registerOneSetting({ key: 'codetools.graphviz', category: CAT, title: 'Diagrams with Graphviz', shape: 'on | off', approval: 'none', get: () => st.graphviz, set: (v) => setGraphviz(v === 'on' ? true : v === 'off' ? false : v) });
registerOneSetting({ key: 'codetools.gortex', category: CAT, title: 'Code knowledge graph (gortex): downloads and runs a program', shape: 'on | off', approval: 'ask', get: () => st.gortex, set: (v) => setGortex(v === 'on' ? true : v === 'off' ? false : v) });
registerOneSetting({ key: 'codetools.devtools', category: CAT, title: 'Web DevTools for workers (a clean test browser with Chrome DevTools)', shape: 'off | workers', approval: 'ask', get: () => st.devtools, set: (v) => setDevtools(v === 'on' ? 'workers' : v) });
registerOneSetting({ key: 'codetools.gortexEmbeddings', category: CAT, title: 'gortex uses my embedding service for code search', shape: 'on | off', approval: 'ask', get: () => st.gortexEmbeddings, set: (v) => setGortexEmbeddings(v === 'on' ? true : v === 'off' ? false : v) });

export function init(s: Store) {
  store = s;
  const saved = s.read<Partial<State>>(FILE) ?? {};
  st = {
    graphviz: typeof saved.graphviz === 'boolean' ? saved.graphviz : true,
    gortex: saved.gortex === true,
    gortexEmbeddings: saved.gortexEmbeddings === true,
    devtools: saved.devtools === 'workers' ? 'workers' : 'off',
    tracked: Array.isArray(saved.tracked) ? saved.tracked.filter((x): x is string => typeof x === 'string' && path.isAbsolute(x)) : [],
  };
  // On at the last start: the tool and the daemon again (the download is there; a missing one is fetched again).
  if (st.gortex) void bringUp();
  setOptIn(DEVTOOLS_SLUG, st.devtools === 'workers');
}

/** The summary for the settings page (one.ts view()). */
export const view = () => ({ graphviz: st.graphviz, devtools: st.devtools, gortex: st.gortex, installed: installed(), phase: install.phase, tracked: st.tracked.length });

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
      daemon: st.gortex && installed() ? await daemonRunning() : false,
      repos: await repos(),
      embeddings: { on: st.gortexEmbeddings, service: e ? { label: e.label, model: e.model } : null },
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
    if (p === '/api/one/codetools/untrack' && method === 'POST') return await untrack((await ctx.readJson(req)).folder), ctx.json(res, 200, await cardView()), true;
    if (p === '/api/one/codetools/remove-download' && method === 'POST') return await removeDownload(), ctx.json(res, 200, await cardView()), true;
    return false;
  } catch (e) {
    if (e instanceof CodeToolsError) return ctx.json(res, e.status, { error: e.message }), true;
    throw e;
  }
}
