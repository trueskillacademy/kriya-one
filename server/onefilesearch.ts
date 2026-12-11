import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { SKIP_DIRS } from '../tools/file-search/lib/index.mjs';
import { config, paths, splitPathList } from './config.ts';
import * as jobs from './jobs.ts';
import { registerOneSetting } from './onesettingsreg.ts';
import { service, type Endpoint } from './services.ts';

// Kriya One: semantic file search (item 7, docs/kriya-one/FILE-SEARCH.md) through the user's own embedding service
// (the `embedding` service: e.g. EmbeddingGemma 2 on Ollama, TEI, vLLM or llama.cpp; Settings → Models & services).
// The index is $UPA_HOME/.one/file-search/index.sqlite (the server's own, which the sessions can't plant). The
// file-search tool's verbs (tools/file-search/mcp.mjs) reach it through file_search_query / _status / _reindex
// (verbs.ts). File text goes to that service only.
//
// 0.4.14 (FS1, the founder's 6 Dec rule): File search indexes NOTHING by default. The user picks folders, any folder
// inside the mapped folders (UPA_FILE_ROOTS, e.g. /shared/company/Docs or /shared/Outputs), and can leave a folder
// inside one out (it stays out). Documents only (DOC_EXTS: no code), with .gitignore / .kriyaignore, the built-in
// skips (SKIP_DIRS, dot folders) and caps per file and per folder. A folder of more than CONFIRM_ABOVE documents
// waits for the user's OK after a dry run says how many. An install from 0.4.13 (File search over all of /shared) has
// no folders picked after the upgrade, its old index is cleared, and Settings says so (`note`).
//
// 0.4.14 (responsiveness): the index lives in the server's jobs process (jobs.ts, jobsworker.ts): passes, purges,
// counts and searches run there, never in the main thread. The status the card shows is the last one that process
// sent (its counts are kept in the index's meta, no scan), so a Settings load never touches the index; while File
// search is off the index is not even open. Nothing indexes in the first 2 minutes after a start, or while the
// server is busy (jobs.whenCalm), and every 30 minutes after.

export type PromptStyle = 'auto' | 'embeddinggemma' | 'none';
export type Dims = 'auto' | 512 | 256 | 128;
type Snapshot = { files: number | null; chunks: number | null; pendingVectors: number | null; dims: number | null; promptStyle: string; lastPass: any; errorCount: number | null; errors: { path: string; error: string }[]; running: boolean; phase?: string | null; unavailable?: string[]; capped?: { root: string; cap: string; files: number; bytes: number }[]; interrupted?: boolean };
type Pending = { files: number | null; bytes: number | null; capped: boolean; at: string };
type State = { v: 2; on: boolean | null; folders: Record<string, boolean>; pending: Record<string, Pending>; promptStyle: PromptStyle; dims: Dims; note: 'upgraded' | null; last: Snapshot | null };
type Store = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void };

const FILE = 'filesearch.json';
const NAME = 'files';
const DEFAULTS = (): State => ({ v: 2, on: null, folders: {}, pending: {}, promptStyle: 'auto', dims: 'auto', note: null, last: null });
const STYLES: PromptStyle[] = ['auto', 'embeddinggemma', 'none'];
const DIMS: Dims[] = ['auto', 512, 256, 128];
export const PASS_EVERY_MS = 30 * 60_000;
/** The model asked for when the embedding service names none (Ollama's name for EmbeddingGemma 2). */
export const DEFAULT_MODEL = 'embeddinggemma-2';
/** Documents only (FS1): what File search reads. */
export const DOC_EXTS = ['md', 'markdown', 'mdx', 'txt', 'text', 'rst', 'org', 'pdf', 'docx', 'csv', 'tsv', 'html', 'htm'];
export const LIMITS = {
  /** A folder with more documents than this waits for the user's OK (after a dry run). */
  confirmAbove: Number(process.env.UPA_FILESEARCH_CONFIRM_ABOVE || 20_000),
  /** A text document's size cap; PDF and Word documents may be bigger. */
  maxBytes: 5 * 1024 * 1024,
  maxBytesBig: 25 * 1024 * 1024,
  /** Per picked folder: the walk stops there and Settings says so. */
  maxFiles: Number(process.env.UPA_FILESEARCH_MAX_FILES || 100_000),
  maxRootBytes: 5 * 1024 * 1024 * 1024,
};

export class FileSearchError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

let store: Store | null = null;
let st: State = DEFAULTS();
/** The index's last status from the jobs process (null: never opened since the start). */
let snap: Snapshot | null = null;
let indexOpen = false;
let running: Promise<unknown> | null = null;
let timer: NodeJS.Timeout | null = null;
let cancelBoot: (() => void) | null = null;
let waiting: string | null = null;
let lastError: string | null = null;
let refreshing = false;
let offEvents: (() => void) | null = null;

const save = () => store?.write(FILE, st);
const dbFile = () => path.join(paths.home, '.one', 'file-search', 'index.sqlite');

/** The embedding service this assistant uses (workstream A's `embedding` kind), or null. */
export function embedding(): (Endpoint & { model: string }) | null {
  const s = service('embedding');
  if (!s) return null;
  return { ...s, model: s.model || s.models?.[0] || DEFAULT_MODEL };
}

/** The mapped folders, inside which the user picks what File search indexes (UPA_FILE_ROOTS: /shared in the image). */
export const roots = (env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform) => {
  const pm = platform === 'win32' ? path.win32 : path;
  return [...new Set(splitPathList(env.UPA_FILE_ROOTS, platform).map((p) => (platform === 'win32' ? pm.normalize(p.replace(/\//g, '\\')) : path.resolve(p))))];
};
const within = (p: string, dir: string) => p === dir || p.startsWith(dir + path.sep);
const inMapped = (p: string) => roots().some((r) => within(p, r));
/** The folders the user picked (and OK'd), and the ones left out. */
export const picked = () => Object.keys(st.folders).filter((p) => st.folders[p] === true && !st.pending[p]).sort();
export const excluded = () => Object.keys(st.folders).filter((p) => st.folders[p] === false).sort();

/** On: the user's choice; until they make one, on exactly when there is an embedding service. */
export const enabled = () => st.on ?? !!embedding();
/** Anything to index: on, a service, and at least one folder picked. */
const active = () => enabled() && !!embedding() && picked().length > 0;

function opts() {
  const svc = embedding();
  const service = svc ? { url: svc.url, model: svc.model, ...(svc.token ? { token: svc.token } : {}) } : null;
  return { db: dbFile(), kind: 'files', roots: picked(), excludes: excluded(), service, promptStyle: st.promptStyle, dims: st.dims, exts: DOC_EXTS, maxBytes: LIMITS.maxBytes, maxBytesBig: LIMITS.maxBytesBig, maxFiles: LIMITS.maxFiles, maxRootBytes: LIMITS.maxRootBytes };
}

function take(s: Snapshot | null) {
  if (!s) return;
  snap = s;
  indexOpen = true;
}

/** One pass now, in the jobs process (the result is in the status). Never two at once. */
export function startPass(folder: string | null = null): Promise<unknown> | null {
  if (!active()) return null;
  if (running) return running;
  fs.mkdirSync(path.dirname(dbFile()), { recursive: true, mode: 0o700 });
  const run = jobs.call<{ stats: unknown; status: Snapshot }>('pass', { name: NAME, opts: opts(), folder }, 0).then(
    (r) => {
      lastError = null;
      take(r.status);
      st.last = r.status;
      save();
      console.log(`file-search: pass ${JSON.stringify(r.stats)}`);
      return r.stats;
    },
    (e) => {
      if (!(e as { cancelled?: boolean }).cancelled) {
        lastError = (e as Error).message;
        console.error(`file-search: ${lastError}`);
      }
      return null;
    },
  );
  running = run.finally(() => (running = null));
  return running;
}

/** Every 30 minutes, and once after the start (both only when calm: jobs.whenCalm). */
function schedule() {
  if (timer) clearInterval(timer);
  timer = setInterval(() => {
    if (!active() || running) return;
    void jobs.calm(NAME).then((c) => ((waiting = c.why), c.ok && void startPass()));
  }, PASS_EVERY_MS);
  timer.unref();
  cancelBoot?.();
  // The first pass (and an interrupted purge or index) resumes only through the boot gate, whatever the order the
  // services file is set in (0.4.13 decided at init, before one.ts pointed UPA_SERVICES_FILE at the registry, so
  // an "on by default" install never got a pass).
  cancelBoot = jobs.whenCalm(NAME, () => ((waiting = null), active() && void startPass()), (why) => (waiting = active() ? why : null));
}

export function init(s: Store) {
  store = s;
  const saved = s.read<Partial<State> & { v?: number }>(FILE);
  st = DEFAULTS();
  if (saved && saved.v === 2) {
    st.on = typeof saved.on === 'boolean' ? saved.on : null;
    st.folders = saved.folders && typeof saved.folders === 'object' ? Object.fromEntries(Object.entries(saved.folders).filter(([k, v]) => typeof v === 'boolean' && path.isAbsolute(k)).map(([k, v]) => [path.resolve(k), v])) : {};
    st.pending = saved.pending && typeof saved.pending === 'object' ? Object.fromEntries(Object.entries(saved.pending).filter(([k]) => st.folders[k] === true)) : {};
    st.note = saved.note === 'upgraded' ? 'upgraded' : null;
    st.last = saved.last && typeof saved.last === 'object' ? saved.last : null;
  } else if (saved || fs.existsSync(dbFile())) {
    // 0.4.13 (or older): File search covered every mapped folder (all of /shared). After the upgrade nothing is
    // picked, the old index is cleared (in the jobs process), and Settings says why.
    st.on = typeof saved?.on === 'boolean' ? saved.on : null;
    st.note = 'upgraded';
    if (fs.existsSync(dbFile())) void jobs.call('drop', { name: NAME, db: dbFile() }, 120_000).catch((e) => console.error(`file-search: clearing the old index: ${(e as Error).message}`));
    console.log('file-search: 0.4.14 indexes only the folders the user picks; the index of all the mapped folders (0.4.13) is cleared');
  }
  if (saved) {
    st.promptStyle = STYLES.includes(saved.promptStyle as PromptStyle) ? (saved.promptStyle as PromptStyle) : 'auto';
    st.dims = DIMS.includes(saved.dims as Dims) ? (saved.dims as Dims) : 'auto';
  }
  if (!saved || saved.v !== 2) save();
  offEvents?.();
  const offStatus = jobs.on('status', (m) => m.name === NAME && m.status && take(m.status));
  const offRestart = jobs.on('restart', () => (indexOpen = false));
  offEvents = () => (offStatus(), offRestart());
  schedule();
}

/** Tests: forget the index (and close it in the jobs process). */
export function _reset() {
  if (indexOpen) void jobs.call('close', { name: NAME }).catch(() => {});
  if (timer) clearInterval(timer);
  cancelBoot?.();
  offEvents?.();
  timer = cancelBoot = offEvents = null;
  st = DEFAULTS();
  snap = null;
  indexOpen = false;
  running = null;
  store = null;
  lastError = waiting = null;
}

// ---------------------------------------------------------------- settings

export function setOn(v: unknown) {
  if (typeof v !== 'boolean') throw new FileSearchError('file search is on or off (true or false)');
  st.on = v;
  save();
  if (v) void startPass();
  else {
    // Off: the pass stops at its next batch and the index is closed (Settings shows its last counts).
    if (running) void jobs.call('cancel', { name: NAME }).catch(() => {});
    if (indexOpen) void jobs.call('close', { name: NAME }).then(() => (indexOpen = false), () => {});
  }
}

const fmt = (n: number) => n.toLocaleString('en-US');

/**
 * Pick (true), leave out (false) or forget (null) folders inside the mapped folders. A new pick is counted first (a
 * dry run in the jobs process): above LIMITS.confirmAbove documents it waits for confirm(). Returns a note.
 */
export async function setFolders(v: unknown): Promise<{ note: string }> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new FileSearchError('folders are { "<folder>": true | false | null }');
  const changes: [string, boolean | null][] = [];
  for (const [k, on] of Object.entries(v as Record<string, unknown>)) {
    if (typeof k !== 'string' || !path.isAbsolute(k)) throw new FileSearchError(`${k}: a folder is an absolute path, e.g. ${roots()[0] ?? (config.sharedDir || '/shared')}/Docs`);
    const p = path.resolve(k);
    if (!inMapped(p)) throw new FileSearchError(`${k} is not inside a folder this assistant can see (${roots().join(', ') || 'none'})`);
    if (on !== true && on !== false && on !== null) throw new FileSearchError(`${k}: true (index it), false (leave it out) or null (forget it)`);
    if (on !== null) {
      const real = await fs.promises.stat(p).catch(() => null);
      if (!real?.isDirectory()) throw new FileSearchError(`${k} is not a folder`);
    }
    changes.push([p, on]);
  }
  const notes: string[] = [];
  for (const [p, on] of changes) {
    if (on === null) {
      delete st.folders[p];
      delete st.pending[p];
      notes.push(`${p}: forgotten.`);
      continue;
    }
    if (on === false) {
      st.folders[p] = false;
      delete st.pending[p];
      notes.push(`${p}: left out (and taken out of the index).`);
      continue;
    }
    if (st.folders[p] === true && !st.pending[p]) continue;
    st.folders[p] = true;
    let est: { files: number; bytes: number; capped: unknown[] } | null = null;
    try {
      est = await jobs.call('estimate', { name: NAME, opts: opts(), folder: p, limit: LIMITS.maxFiles }, 120_000);
    } catch (e) {
      notes.push(`${p}: could not be counted (${(e as Error).message}).`);
    }
    if (!est || est.files > LIMITS.confirmAbove) {
      st.pending[p] = { files: est?.files ?? null, bytes: est?.bytes ?? null, capped: !!est?.capped.length, at: new Date().toISOString() };
      notes.push(est ? `${p} has ${est.capped.length ? 'more than ' : ''}${fmt(est.files)} documents (${(est.bytes / 1e9).toFixed(1)} GB): it is indexed after you confirm.` : `${p} is indexed after you confirm.`);
    } else {
      delete st.pending[p];
      notes.push(`${p}: ${fmt(est.files)} documents, indexing now.`);
    }
  }
  if (picked().length) st.note = null;
  save();
  void startPass(); // a folder left out leaves the index in this pass (in batches); a new one comes in
  return { note: notes.join(' ') };
}

/** The user's OK for a big folder (after its dry run). */
export function confirm(folder: unknown) {
  const p = typeof folder === 'string' ? path.resolve(folder) : '';
  if (!st.pending[p]) throw new FileSearchError(`${folder} is not waiting for an OK`);
  delete st.pending[p];
  st.note = null;
  save();
  void startPass();
}

export function setPromptStyle(v: unknown) {
  if (!STYLES.includes(v as PromptStyle)) throw new FileSearchError(`the prompt style is one of ${STYLES.join(', ')}`);
  st.promptStyle = v as PromptStyle;
  save();
  void startPass();
}

export function setDims(v: unknown) {
  const d = v === 'auto' ? 'auto' : Number(v);
  if (!DIMS.includes(d as Dims)) throw new FileSearchError('the dimensions are auto, 512, 256 or 128');
  st.dims = d as Dims;
  save();
  void startPass();
}

/** The folders inside a mapped folder (for the card's folder picker): at most 500, no dot or build folders. */
export async function browse(dir: unknown): Promise<{ path: string | null; folders: string[]; roots: string[] }> {
  if (dir === undefined || dir === null || dir === '') return { path: null, folders: roots(), roots: roots() };
  const p = path.resolve(String(dir));
  if (!inMapped(p)) throw new FileSearchError(`${dir} is not inside a folder this assistant can see`);
  const ents = await fs.promises.readdir(p, { withFileTypes: true }).catch(() => null);
  if (!ents) throw new FileSearchError(`${dir} can't be read`, 404);
  const folders = ents.filter((e) => e.isDirectory() && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name)).map((e) => path.join(p, e.name)).sort().slice(0, 500);
  return { path: p, folders, roots: roots() };
}

const CAT = 'code';
registerOneSetting({ key: 'files.search', category: CAT, title: 'File search (sends the text of the folders you pick to your embedding service)', shape: 'on | off', approval: 'ask', get: () => enabled(), set: (v) => (setOn(v === 'on' ? true : v === 'off' ? false : v), { note: enabled() ? (picked().length ? 'File search is on: indexing the picked folders.' : 'File search is on; no folders are picked yet (files.folders).') : 'File search is off.' }) });
registerOneSetting({ key: 'files.folders', category: CAT, title: 'Folders file search indexes (picked: true, left out: false, forget: null)', shape: '{ "<folder>": true | false | null }', approval: 'ask', get: () => ({ ...st.folders }), set: (v) => setFolders(v) });
registerOneSetting({ key: 'files.promptStyle', category: CAT, title: 'Embedding prompt style', shape: 'auto | embeddinggemma | none', approval: 'none', get: () => st.promptStyle, set: (v) => (setPromptStyle(v), { note: 'The index is rebuilt with the new style.' }) });
registerOneSetting({ key: 'files.dims', category: CAT, title: 'Embedding dimensions', shape: 'auto | 512 | 256 | 128', approval: 'none', get: () => st.dims, set: (v) => (setDims(v), { note: 'The index is rebuilt with the new dimensions.' }) });

// ---------------------------------------------------------------- the verbs (tools/file-search through verbs.ts)

const KINDS = ['text', 'markdown', 'csv', 'html', 'pdf', 'docx'];
const NO_FOLDERS = 'No folders are picked for File search: the user picks them in Settings → Code & files → File search.';
function needOn() {
  if (!enabled()) throw new FileSearchError(embedding() ? 'File search is off: the user turns it on in Settings → Code & files → File search.' : 'No embedding service: add one in Settings → Models & services (for example EmbeddingGemma 2 on Ollama), then turn on File search in Settings → Code & files.', 409);
}
function inPicked(folder: unknown): string | null {
  if (folder === undefined || folder === null || folder === '') return null;
  const p = path.resolve(String(folder));
  if (!picked().some((r) => within(p, r))) throw new FileSearchError(`${folder} is not in a folder file search indexes (${picked().join(', ') || 'none'})`);
  return p;
}

export async function query(a: { query: string; k?: number; folder?: string; kind?: string }) {
  needOn();
  if (!embedding()) throw new FileSearchError('No embedding service: add one in Settings → Models & services (for example EmbeddingGemma 2 on Ollama), then turn on File search in Settings → Code & files.', 409);
  if (!picked().length) throw new FileSearchError(NO_FOLDERS, 409);
  if (a.kind && !KINDS.includes(a.kind)) throw new FileSearchError(`kind is one of ${KINDS.join(', ')}`);
  const folder = inPicked(a.folder);
  try {
    const results = await jobs.call('search', { name: NAME, opts: opts(), query: String(a.query), k: a.k ?? 8, folder, kind: a.kind ?? null }, 15_000);
    indexOpen = true;
    return { results };
  } catch (e) {
    throw new FileSearchError((e as Error).message, (e as { status?: number }).status ?? 502);
  }
}

export function reindex(a: { folder?: string } = {}) {
  needOn();
  if (!embedding()) throw new FileSearchError('No embedding service: add one in Settings → Models & services.', 409);
  if (!picked().length) throw new FileSearchError(NO_FOLDERS, 409);
  const folder = inPicked(a.folder);
  const was = !!running;
  void startPass(folder);
  return { started: !was, running: true, note: was ? 'a pass is running already; this folder is in it' : 'a pass started: file_index_status shows its progress' };
}

/** Ask the jobs process for fresh counts (when the index is open there already); the next load shows them. */
function refresh() {
  if (refreshing || !indexOpen || !enabled()) return;
  refreshing = true;
  void jobs
    .call<Snapshot>('status', { name: NAME, opts: opts() }, 5000)
    .then(take, () => {})
    .finally(() => (refreshing = false));
}

/** What the card and file_index_status show (never the service's token), from memory: no index read here. */
export function status() {
  const svc = embedding();
  refresh();
  const s = snap ?? st.last;
  return {
    on: enabled(),
    choice: st.on,
    service: svc ? { id: svc.id, label: svc.label, url: svc.url, model: svc.model } : null,
    roots: roots(),
    folders: Object.keys(st.folders).sort().map((p) => ({ path: p, on: st.folders[p], ...(st.pending[p] ? { pending: st.pending[p] } : {}) })),
    promptStyle: st.promptStyle,
    dims: st.dims,
    index: { files: s?.files ?? 0, chunks: s?.chunks ?? 0, pendingVectors: s?.pendingVectors ?? 0, dims: s?.dims ?? null, promptStyle: s?.promptStyle ?? st.promptStyle, running: !!running, phase: running ? (snap?.phase ?? null) : null, lastPass: s?.lastPass ?? null, errorCount: s?.errorCount ?? 0, errors: s?.errors ?? [], unavailable: s?.unavailable ?? [], capped: s?.capped ?? [], open: indexOpen, counted: !!s && s.files !== null },
    waiting: active() && !running ? waiting : null,
    lastError,
    note: st.note === 'upgraded' && !picked().length ? 'Since 0.4.14 File search indexes only the folders you pick (documents only, no code). Your old index of every shared folder was cleared: pick the folders to index below.' : null,
    kinds: DOC_EXTS,
    limits: LIMITS,
    everyMinutes: PASS_EVERY_MS / 60_000,
  };
}

/** The settings page's summary (one.ts view()): from memory, never the index. */
export function view() {
  const s = snap ?? st.last;
  return { on: enabled(), service: !!embedding(), files: s?.files ?? null, folders: picked().length };
}

// ---------------------------------------------------------------- HTTP (/api/one/files*, one.ts delegates)

type Ctx = { json: (res: http.ServerResponse, status: number, body: unknown) => void; readJson: (req: http.IncomingMessage, limit?: number) => Promise<any> };

export async function route(req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, ctx: Ctx): Promise<boolean> {
  try {
    if (p === '/api/one/files' && method === 'GET') return ctx.json(res, 200, status()), true;
    if (p === '/api/one/files' && method === 'POST') {
      const b = await ctx.readJson(req);
      let note: string | null = null;
      if (b.on !== undefined) setOn(b.on);
      if (b.folders !== undefined) note = (await setFolders(b.folders)).note;
      if (b.confirm !== undefined) confirm(b.confirm);
      if (b.promptStyle !== undefined) setPromptStyle(b.promptStyle);
      if (b.dims !== undefined) setDims(b.dims);
      return ctx.json(res, 200, { ...status(), ...(note ? { saved: note } : {}) }), true;
    }
    if (p === '/api/one/files/reindex' && method === 'POST') {
      const r = reindex(await ctx.readJson(req).catch(() => ({})));
      return ctx.json(res, 200, { ...r, state: status() }), true;
    }
    if (p === '/api/one/files/browse' && method === 'GET') {
      const u = new URL(req.url ?? '/', 'http://x');
      return ctx.json(res, 200, await browse(u.searchParams.get('path'))), true;
    }
    return false;
  } catch (e) {
    if (e instanceof FileSearchError) return ctx.json(res, e.status, { error: e.message }), true;
    throw e;
  }
}
