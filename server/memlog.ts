import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { paths } from './config.ts';

// The memory write log (0.4.12, MEM1; MemPalace's write-ahead log, as a change log): every change to memory/*.md is
// one line in state/memory-log/log.jsonl: who (the assistant, you in the panel, a worker, "outside Kriya"), when, which
// file, created / edited / deleted, the lines added and removed with a short preview, and the content before and after
// by hash (the contents in blobs/, 0600). memory_undo reverts one change when the file is still as that change left it.
//
// Changes are found by comparing memory/ with the last snapshot: right after a Write/Edit the session's guard hook
// reports (guard.ts toolEvent, which also flags a write soon after an untrusted read), after every turn of the master,
// after a panel edit, and every minute (what changed outside Kriya). The first start (an upgrade) only takes the
// snapshot: nothing is logged and nothing in memory/ is touched.

export interface Entry {
  id: string;
  at: string;
  who: string;
  file: string;
  op: 'created' | 'edited' | 'deleted';
  before: string | null;
  after: string | null;
  added: number;
  removed: number;
  preview: string;
  flagged?: true;
  undo_of?: string;
}

export class MemLogError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const dir = () => path.join(paths.state, 'memory-log');
const logFile = () => path.join(dir(), 'log.jsonl');
const snapFile = () => path.join(dir(), 'snapshot.json');
const blob = (h: string) => path.join(dir(), 'blobs', h);
const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');

let timer: NodeJS.Timeout | null = null;
const listeners: ((e: Entry[]) => void)[] = [];
/** Called with the new entries after a scan that found changes (memsearch.ts reindexes). */
export const onChange = (fn: (e: Entry[]) => void) => void listeners.push(fn);

function ensureDir() {
  fs.mkdirSync(path.join(dir(), 'blobs'), { recursive: true, mode: 0o700 });
  fs.chmodSync(dir(), 0o700);
}

/** memory/'s Markdown files (rel → content), never through a link. */
function current(): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const walk = (d: string) => {
    let ents: fs.Dirent[];
    try {
      ents = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory() && !e.name.startsWith('.')) walk(p);
      else if (e.isFile() && e.name.endsWith('.md')) {
        try {
          out.set(path.relative(paths.memory, p), fs.readFileSync(p));
        } catch {}
      }
    }
  };
  walk(paths.memory);
  return out;
}

function keep(content: Buffer) {
  const h = sha(content);
  if (!fs.existsSync(blob(h))) fs.writeFileSync(blob(h), content, { mode: 0o600 });
  return h;
}

function readSnap(): Record<string, string> | null {
  try {
    return JSON.parse(fs.readFileSync(snapFile(), 'utf8'));
  } catch {
    return null;
  }
}
const writeSnap = (s: Record<string, string>) => fs.writeFileSync(snapFile(), JSON.stringify(s), { mode: 0o600 });

/** A small line diff: counts, and the first changed lines ("- old" / "+ new"). */
function diff(a: string, b: string) {
  const A = a.split('\n');
  const B = b.split('\n');
  const inA = new Map<string, number>();
  for (const l of A) inA.set(l, (inA.get(l) ?? 0) + 1);
  const inB = new Map<string, number>();
  for (const l of B) inB.set(l, (inB.get(l) ?? 0) + 1);
  const removed = A.filter((l) => {
    const n = inB.get(l) ?? 0;
    if (n > 0) return inB.set(l, n - 1), false;
    return true;
  }).filter((l) => l.trim());
  const added = B.filter((l) => {
    const n = inA.get(l) ?? 0;
    if (n > 0) return inA.set(l, n - 1), false;
    return true;
  }).filter((l) => l.trim());
  const preview = [...removed.slice(0, 3).map((l) => `- ${l}`), ...added.slice(0, 3).map((l) => `+ ${l}`)].join('\n').slice(0, 400);
  return { added: added.length, removed: removed.length, preview };
}

function append(e: Entry) {
  fs.appendFileSync(logFile(), JSON.stringify(e) + '\n', { mode: 0o600 });
}

/**
 * Compare memory/ with the snapshot and log what changed (by `who`; `flagged` when the guard flagged the write).
 * The first call ever only takes the snapshot. Returns the new entries.
 */
export function scan(who: string, o: { flagged?: boolean; undoOf?: string } = {}): Entry[] {
  ensureDir();
  const now = current();
  const snap = readSnap();
  const next: Record<string, string> = {};
  for (const [rel, content] of now) next[rel] = keep(content);
  if (!snap) {
    writeSnap(next);
    return [];
  }
  const out: Entry[] = [];
  const at = new Date().toISOString();
  const text = (h: string | null) => (h ? fs.readFileSync(blob(h), 'utf8') : '');
  for (const rel of [...new Set([...Object.keys(snap), ...Object.keys(next)])].sort()) {
    const before = snap[rel] ?? null;
    const after = next[rel] ?? null;
    if (before === after) continue;
    const d = diff(text(before), text(after));
    const e: Entry = { id: `ml-${crypto.randomBytes(5).toString('hex')}`, at, who, file: `memory/${rel}`, op: !before ? 'created' : !after ? 'deleted' : 'edited', before, after, ...d, ...(o.flagged ? { flagged: true as const } : {}), ...(o.undoOf ? { undo_of: o.undoOf } : {}) };
    append(e);
    out.push(e);
  }
  if (out.length) {
    writeSnap(next);
    for (const fn of listeners) {
      try {
        fn(out);
      } catch {}
    }
  }
  return out;
}

/** The log, newest first. */
export function log(o: { limit?: number; file?: string } = {}): Entry[] {
  let lines: string[];
  try {
    lines = fs.readFileSync(logFile(), 'utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
  const all: Entry[] = [];
  for (const l of lines) {
    try {
      all.push(JSON.parse(l));
    } catch {}
  }
  const want = o.file ? (o.file.startsWith('memory/') ? o.file : `memory/${o.file}`) : null;
  return all.reverse().filter((e) => !want || e.file === want).slice(0, Math.max(1, Math.min(500, o.limit ?? 50)));
}

/** Who made a change, as the panel groups it (MEM2): the assistant, a worker, you (the panel), or outside Kriya. */
export type WhoKind = 'assistant' | 'worker' | 'you' | 'outside';
export const kindOf = (who: string): WhoKind => (/^assistant\b/.test(who) ? 'assistant' : /^worker\b/.test(who) ? 'worker' : /^you\b/.test(who) ? 'you' : 'outside');

/** The log for the panel, newest first, with kind: read asynchronously (the server stays responsive). */
export async function logAsync(o: { limit?: number; file?: string } = {}): Promise<(Entry & { kind: WhoKind })[]> {
  let text: string;
  try {
    text = await fs.promises.readFile(logFile(), 'utf8');
  } catch {
    return [];
  }
  const want = o.file ? (o.file.startsWith('memory/') ? o.file : `memory/${o.file}`) : null;
  const limit = Math.max(1, Math.min(500, o.limit ?? 50));
  const out: (Entry & { kind: WhoKind })[] = [];
  const lines = text.split('\n');
  // Newest last in the file: walk back and stop at the limit (no parse of the whole log).
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
    if (!lines[i]) continue;
    try {
      const e = JSON.parse(lines[i]!) as Entry;
      if (!want || e.file === want) out.push({ ...e, kind: kindOf(e.who) });
    } catch {}
  }
  return out;
}

const SHOW_MAX = 256 * 1024;
/** One change's content before and after (text; null: the file wasn't there), for the diff view. Large files are cut. */
export async function change(id: string): Promise<{ entry: Entry & { kind: WhoKind }; before: string | null; after: string | null; cut: boolean }> {
  const entry = (await logAsync({ limit: 500 })).find((x) => x.id === id);
  if (!entry) throw new MemLogError(`no change ${id} in the memory log`, 404);
  let cut = false;
  const read = async (h: string | null) => {
    if (!h || !/^[0-9a-f]{64}$/.test(h)) return null;
    const fh = await fs.promises.open(blob(h), 'r').catch(() => null);
    if (!fh) return null;
    try {
      const { size } = await fh.stat();
      const buf = Buffer.alloc(Math.min(size, SHOW_MAX));
      await fh.read(buf, 0, buf.length, 0);
      if (size > SHOW_MAX) cut = true;
      return buf.toString('utf8');
    } finally {
      await fh.close();
    }
  };
  const [before, after] = await Promise.all([read(entry.before), read(entry.after)]);
  return { entry, before, after, cut };
}

/**
 * Revert one change: the file back to its content before it (deleted again when the change created it). Only when the
 * file is still as that change left it; else 409 naming the later change. The undo is logged as a change of its own.
 */
export function undo(id: string, who: string, o: { flagged?: boolean } = {}): { undone: Entry; entry: Entry | null } {
  scan('outside Kriya'); // anything not logged yet comes first
  const all = log({ limit: 500 });
  const e = all.find((x) => x.id === id);
  if (!e) throw new MemLogError(`no change ${id} in the memory log (memory_log lists them)`, 404);
  const rel = e.file.replace(/^memory\//, '');
  const abs = path.join(paths.memory, rel);
  if (path.relative(paths.memory, abs).startsWith('..')) throw new MemLogError('not a memory file', 400);
  const latest = all.find((x) => x.file === e.file)!;
  const snap = readSnap() ?? {};
  if ((snap[rel] ?? null) !== e.after) throw new MemLogError(`${e.file} changed since (${latest.id}, ${latest.op} by ${latest.who} at ${latest.at}): undo that one first`, 409);
  if (fs.existsSync(abs) && fs.lstatSync(abs).isSymbolicLink()) throw new MemLogError('not a memory file', 400);
  if (e.before) {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, fs.readFileSync(blob(e.before)));
  } else fs.rmSync(abs, { force: true });
  const [entry] = scan(who, { undoOf: e.id, flagged: o.flagged });
  return { undone: e, entry: entry ?? null };
}

/** At start: the snapshot (the first time) or what changed while the server was down; then a look every minute. */
export function init(o: { everyMs?: number } = {}) {
  try {
    scan('outside Kriya');
  } catch (e) {
    console.error(`memory log: ${(e as Error).message}`);
  }
  const every = o.everyMs ?? 60_000;
  if (timer) clearInterval(timer);
  timer = null;
  if (every > 0) {
    timer = setInterval(() => {
      try {
        scan('outside Kriya');
      } catch {}
    }, every);
    timer.unref();
  }
}

/** Tests: stop the timer. */
export function _reset() {
  if (timer) clearInterval(timer);
  timer = null;
}

/** Who a session is, as the log says it. */
export const whoOf = (session: string) => (session === 'master' ? 'assistant' : session.startsWith('w-') ? `worker ${session.slice(2)}` : session);
