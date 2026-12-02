import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { FileIndex } from '../tools/file-search/lib/index.mjs';
import { paths } from './config.ts';
import { registerOneSetting } from './onesettingsreg.ts';
import { service, type Endpoint } from './services.ts';

// Kriya One: semantic file search (item 7, docs/kriya-one/FILE-SEARCH.md). The user's folders (UPA_FILE_ROOTS, each on
// or off) indexed through the user's own embedding service (the `embedding` service: e.g. EmbeddingGemma 2 on Ollama,
// TEI, vLLM or llama.cpp; Settings → Models & services), one indexer in this server for every session: a pass 30 s
// after start, then every 30 minutes and on file_reindex. The index is $UPA_HOME/.one/file-search/index.sqlite (the
// server's own, which the sessions can't plant). The file-search tool's verbs (tools/file-search/mcp.mjs) reach it
// through the tool verbs file_search_query / _status / _reindex (verbs.ts). File text goes to that service only.

export type PromptStyle = 'auto' | 'embeddinggemma' | 'none';
export type Dims = 'auto' | 512 | 256 | 128;
type State = { on: boolean | null; folders: Record<string, boolean>; promptStyle: PromptStyle; dims: Dims };
type Store = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void };

const FILE = 'filesearch.json';
const DEFAULTS: State = { on: null, folders: {}, promptStyle: 'auto', dims: 'auto' };
const STYLES: PromptStyle[] = ['auto', 'embeddinggemma', 'none'];
const DIMS: Dims[] = ['auto', 512, 256, 128];
export const PASS_EVERY_MS = 30 * 60_000;
const FIRST_PASS_MS = 30_000;
/** The model asked for when the embedding service names none (Ollama's name for EmbeddingGemma 2). */
export const DEFAULT_MODEL = 'embeddinggemma-2';

export class FileSearchError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

let store: Store | null = null;
let st: State = { ...DEFAULTS };
let index: FileIndex | null = null;
let timer: NodeJS.Timeout | null = null;
let lastError: string | null = null;

const save = () => store?.write(FILE, st);

/** The embedding service this assistant uses (workstream A's `embedding` kind), or null. */
export function embedding(): (Endpoint & { model: string }) | null {
  const s = service('embedding');
  if (!s) return null;
  return { ...s, model: s.model || s.models?.[0] || DEFAULT_MODEL };
}

/** The folders file search may index: UPA_FILE_ROOTS (/shared in the image; shared host folders join it). */
export const roots = () => [...new Set((process.env.UPA_FILE_ROOTS ?? '').split(':').filter(Boolean).map((p) => path.resolve(p)))];
const activeRoots = () => roots().filter((r) => st.folders[r] !== false);

/** On: the user's choice; until they make one, on exactly when there is an embedding service. */
export const enabled = () => st.on ?? !!embedding();

function ix(): FileIndex {
  const svc = embedding();
  const service = svc ? { url: svc.url, model: svc.model, ...(svc.token ? { token: svc.token } : {}) } : null;
  if (!index) {
    const dir = path.join(paths.home, '.one', 'file-search');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    index = new FileIndex({ db: path.join(dir, 'index.sqlite'), roots: activeRoots(), service, promptStyle: st.promptStyle, dims: st.dims, log: (s: string) => console.log(s) });
  } else index.configure({ roots: activeRoots(), service, promptStyle: st.promptStyle, dims: st.dims });
  return index;
}

/** One pass now, in the background (the result is in the status). Never two at once. */
export function startPass(folder: string | null = null): Promise<unknown> | null {
  if (!enabled() || !embedding()) return null;
  const run = ix().pass({ folder });
  run.then(
    (s) => ((lastError = null), console.log(`file-search: pass ${JSON.stringify(s)}`)),
    (e) => ((lastError = (e as Error).message), console.error(`file-search: ${(e as Error).message}`)),
  );
  return run;
}

function schedule() {
  if (timer) clearInterval(timer);
  timer = null;
  if (!enabled()) return;
  timer = setInterval(() => void startPass(), PASS_EVERY_MS);
  timer.unref();
}

export function init(s: Store) {
  store = s;
  const saved = s.read<Partial<State>>(FILE) ?? {};
  st = {
    on: typeof saved.on === 'boolean' ? saved.on : null,
    folders: saved.folders && typeof saved.folders === 'object' ? Object.fromEntries(Object.entries(saved.folders).filter(([, v]) => typeof v === 'boolean')) : {},
    promptStyle: STYLES.includes(saved.promptStyle as PromptStyle) ? (saved.promptStyle as PromptStyle) : 'auto',
    dims: DIMS.includes(saved.dims as Dims) ? (saved.dims as Dims) : 'auto',
  };
  schedule();
  if (enabled()) setTimeout(() => void startPass(), FIRST_PASS_MS).unref();
}

/** Tests: forget the index (and close its file). */
export function _reset() {
  index?.close();
  index = null;
  if (timer) clearInterval(timer);
  timer = null;
  st = { ...DEFAULTS };
  store = null;
  lastError = null;
}

// ---------------------------------------------------------------- settings

export function setOn(v: unknown) {
  if (typeof v !== 'boolean') throw new FileSearchError('file search is on or off (true or false)');
  st.on = v;
  save();
  schedule();
  if (v) void startPass();
}

export function setFolders(v: unknown) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new FileSearchError('folders are { "<folder>": true | false }');
  const known = roots();
  const next = { ...st.folders };
  for (const [k, on] of Object.entries(v as Record<string, unknown>)) {
    const p = path.resolve(k);
    if (!known.includes(p)) throw new FileSearchError(`${k} is not one of the folders file search may index (${known.join(', ') || 'none'})`);
    if (typeof on !== 'boolean') throw new FileSearchError(`${k}: true or false`);
    next[p] = on;
  }
  st.folders = next;
  save();
  void startPass(); // a folder turned off leaves the index in this pass; one turned on comes in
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

const CAT = 'code';
registerOneSetting({ key: 'files.search', category: CAT, title: 'File search (sends file text to your embedding service)', shape: 'on | off', approval: 'ask', get: () => enabled(), set: (v) => (setOn(v === 'on' ? true : v === 'off' ? false : v), { note: enabled() ? 'File search is on: the first pass starts now.' : 'File search is off.' }) });
registerOneSetting({ key: 'files.folders', category: CAT, title: 'Folders file search indexes', shape: '{ "<folder>": true | false }', approval: 'ask', get: () => Object.fromEntries(roots().map((r) => [r, st.folders[r] !== false])), set: (v) => (setFolders(v), {}) });
registerOneSetting({ key: 'files.promptStyle', category: CAT, title: 'Embedding prompt style', shape: 'auto | embeddinggemma | none', approval: 'none', get: () => st.promptStyle, set: (v) => (setPromptStyle(v), { note: 'The index is rebuilt with the new style.' }) });
registerOneSetting({ key: 'files.dims', category: CAT, title: 'Embedding dimensions', shape: 'auto | 512 | 256 | 128', approval: 'none', get: () => st.dims, set: (v) => (setDims(v), { note: 'The index is rebuilt with the new dimensions.' }) });

// ---------------------------------------------------------------- the verbs (tools/file-search through verbs.ts)

const KINDS = ['text', 'markdown', 'code', 'csv', 'json', 'html', 'pdf', 'docx'];
function check<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    throw new FileSearchError((e as Error).message, (e as { status?: number }).status ?? 400);
  }
}
function needOn() {
  if (!enabled()) throw new FileSearchError(embedding() ? 'File search is off: the user turns it on in Settings → Code & files → File search.' : 'No embedding service: add one in Settings → Models & services (for example EmbeddingGemma 2 on Ollama), then turn on File search in Settings → Code & files.', 409);
}
function inRoots(folder: unknown): string | null {
  if (folder === undefined || folder === null || folder === '') return null;
  const p = path.resolve(String(folder));
  if (!activeRoots().some((r) => p === r || p.startsWith(r + path.sep))) throw new FileSearchError(`${folder} is not in a folder file search indexes (${activeRoots().join(', ') || 'none'})`);
  return p;
}

export async function query(a: { query: string; k?: number; folder?: string; kind?: string }) {
  needOn();
  if (a.kind && !KINDS.includes(a.kind)) throw new FileSearchError(`kind is one of ${KINDS.join(', ')}`);
  const folder = inRoots(a.folder);
  try {
    return { results: await ix().search(String(a.query), { k: a.k ?? 8, folder, kind: a.kind ?? null }) };
  } catch (e) {
    throw new FileSearchError((e as Error).message, (e as { status?: number }).status ?? 502);
  }
}

export function reindex(a: { folder?: string } = {}) {
  needOn();
  const folder = inRoots(a.folder);
  if (!embedding()) throw new FileSearchError('No embedding service: add one in Settings → Models & services.', 409);
  const running = !!index?.running;
  void startPass(folder);
  return { started: !running, running: true, note: running ? 'a pass is running already; this folder is in it' : 'a pass started: file_index_status shows its progress' };
}

/** What the card and file_index_status show (never the service's token). */
export function status() {
  const svc = embedding();
  const s = check(() => ix().status());
  return {
    on: enabled(),
    choice: st.on,
    service: svc ? { id: svc.id, label: svc.label, url: svc.url, model: svc.model } : null,
    folders: roots().map((r) => ({ path: r, on: st.folders[r] !== false })),
    promptStyle: st.promptStyle,
    dims: st.dims,
    index: { files: s.files, chunks: s.chunks, dims: s.dims, promptStyle: s.promptStyle, running: s.running, lastPass: s.lastPass, errorCount: s.errorCount, errors: s.errors },
    lastError,
    everyMinutes: PASS_EVERY_MS / 60_000,
  };
}

/** The settings page's summary (one.ts view()). */
export function view() {
  try {
    const s = index?.status();
    return { on: enabled(), service: !!embedding(), files: s?.files ?? null };
  } catch {
    return { on: enabled(), service: !!embedding(), files: null };
  }
}

// ---------------------------------------------------------------- HTTP (/api/one/files*, one.ts delegates)

type Ctx = { json: (res: http.ServerResponse, status: number, body: unknown) => void; readJson: (req: http.IncomingMessage, limit?: number) => Promise<any> };

export async function route(req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, ctx: Ctx): Promise<boolean> {
  try {
    if (p === '/api/one/files' && method === 'GET') return ctx.json(res, 200, status()), true;
    if (p === '/api/one/files' && method === 'POST') {
      const b = await ctx.readJson(req);
      if (b.on !== undefined) setOn(b.on);
      if (b.folders !== undefined) setFolders(b.folders);
      if (b.promptStyle !== undefined) setPromptStyle(b.promptStyle);
      if (b.dims !== undefined) setDims(b.dims);
      return ctx.json(res, 200, status()), true;
    }
    if (p === '/api/one/files/reindex' && method === 'POST') {
      const r = reindex(await ctx.readJson(req).catch(() => ({})));
      return ctx.json(res, 200, { ...r, state: status() }), true;
    }
    return false;
  } catch (e) {
    if (e instanceof FileSearchError) return ctx.json(res, e.status, { error: e.message }), true;
    throw e;
  }
}
