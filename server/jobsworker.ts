// The server's jobs process (0.4.14, docs/RESPONSIVE.md): a child of the server (jobs.ts forks it) that owns the
// heavy work whose cost grows with the user's data, so the server's main thread only routes:
// - the file-search indexes (File search's, the memory index's and the learnings' FileIndex): the only connection to their SQLite
//   files, every pass, purge, count and search;
// - the tool guard's VACUUM INTO (toolguard.ts).
// Requests come as {id, op, ...} messages and are answered {id, ok, result | error}. Background work waits at
// every batch while the server says `pause` (its event loop is lagging), and a pass can be cancelled. The process
// also watches the server: the server sends a heartbeat every second; one that stops for STALL_MS means its event
// loop is blocked, which is reported (and, past REPORT_MS, a Node diagnostic report is asked for with SIGUSR2).
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Cancelled, FileIndex } from '../tools/file-search/lib/index.mjs';
import { ChatTail, chunkDates, liveDocs, memoryFilter, memorySkip, type MemPaths } from './memsearchdocs.ts';
import { createHeartbeatWatchdog } from './lag.ts';

type Opts = {
  db: string;
  kind: 'files' | 'memory' | 'learnings';
  roots: string[];
  excludes?: string[];
  service: { url: string; model?: string; token?: string } | null;
  promptStyle?: string;
  dims?: string | number;
  mode?: number;
  exts?: string[] | null;
  maxBytes?: number;
  maxBytesBig?: number;
  maxFiles?: number;
  maxRootBytes?: number;
  memory?: MemPaths;
};
type Msg = { id?: number; op: string; name?: string; opts?: Opts; [k: string]: unknown };

const send = (m: unknown) => {
  // The server may be gone (stopped, or a test that ended): nothing to tell it then.
  if (process.connected) process.send?.(m, undefined, {}, () => {});
};
process.on('error', () => {});
const log = (s: string) => console.log(s);

const STALL_MS = Number(process.env.UPA_JOBS_STALL_MS || 5000);
const REPORT_MS = Number(process.env.UPA_JOBS_REPORT_MS || 30_000);

// ---------------------------------------------------------------- pause / cancel

let paused = false;
let resumeWaiters: (() => void)[] = [];
const cancelled = new Set<string>();

/** Awaited between batches of background work: a yield, a wait while paused, a throw when cancelled. */
const gateFor = (name: string) => async () => {
  await new Promise((r) => setImmediate(r));
  while (paused) await new Promise<void>((r) => resumeWaiters.push(r));
  if (cancelled.has(name)) {
    cancelled.delete(name);
    throw new Cancelled();
  }
};

// ---------------------------------------------------------------- the indexes

type Entry = { ix: FileIndex; key: string; opts: Opts; tail?: ChatTail };
const indexes = new Map<string, Entry>();
const lastSent = new Map<string, number>();

function statusOf(name: string) {
  const e = indexes.get(name);
  return e ? e.ix.status() : null;
}

/** The status to the server (at most once a second per index while a pass runs, and always at its end). */
function pushStatus(name: string, force = false) {
  const now = Date.now();
  if (!force && now - (lastSent.get(name) ?? 0) < 1000) return;
  lastSent.set(name, now);
  try {
    send({ ev: 'status', name, status: statusOf(name) });
  } catch {
    /* the server is gone */
  }
}

function open(name: string, opts: Opts): Entry {
  const key = JSON.stringify(opts);
  const had = indexes.get(name);
  if (had && had.opts.db === opts.db) {
    if (had.key !== key) {
      had.ix.configure({ roots: opts.roots, excludes: opts.excludes ?? [], service: opts.service, promptStyle: opts.promptStyle, dims: opts.dims });
      had.key = key;
      had.opts = opts;
    }
    return had;
  }
  if (had) close(name);
  const gate = gateFor(name);
  const status = () => pushStatus(name);
  const g = async () => {
    status();
    await gate();
  };
  let ix: FileIndex;
  let tail: ChatTail | undefined;
  if (opts.kind === 'memory') {
    const m = opts.memory!;
    tail = new ChatTail(m.chatFile);
    const t = tail;
    ix = new FileIndex({ db: opts.db, roots: opts.roots, service: opts.service, keywordOnly: true, docs: () => liveDocs(t, m.lastFile), skip: memorySkip(m.memory), dates: chunkDates(m.memory), mode: opts.mode ?? 0o600, gate: g, log: (s: string) => log(s.replace('file-search', 'memory-search')) });
  } else if (opts.kind === 'learnings') {
    // LRN1 (learnings.ts): one small Markdown file per learning, keyword ranking always (vectors when there is a service).
    ix = new FileIndex({ db: opts.db, roots: opts.roots, service: opts.service, keywordOnly: true, exts: ['md'], mode: opts.mode ?? 0o600, gate: g, log: (s: string) => log(s.replace('file-search', 'learnings')) });
  } else {
    const big = opts.maxBytesBig;
    ix = new FileIndex({ db: opts.db, roots: opts.roots, excludes: opts.excludes ?? [], service: opts.service, promptStyle: opts.promptStyle, dims: opts.dims, exts: opts.exts ?? null, ignoreFiles: true, maxBytes: opts.maxBytes, maxBytesFor: big ? (k: string) => (k === 'pdf' || k === 'docx' ? big : opts.maxBytes!) : null, maxFiles: opts.maxFiles ?? Infinity, maxRootBytes: opts.maxRootBytes ?? Infinity, mode: opts.mode, gate: g, log });
  }
  const e: Entry = { ix, key, opts, tail };
  indexes.set(name, e);
  return e;
}

function close(name: string) {
  const e = indexes.get(name);
  if (!e) return;
  e.ix.close();
  indexes.delete(name);
}

const err = (e: unknown) => ({ message: (e as Error)?.message ?? String(e), status: (e as { status?: number })?.status, cancelled: e instanceof Cancelled });

// ---------------------------------------------------------------- requests

async function handle(m: Msg): Promise<unknown> {
  const name = m.name ?? '';
  switch (m.op) {
    case 'pass': {
      const e = open(name, m.opts!);
      try {
        const stats = await e.ix.pass({ folder: (m.folder as string) ?? null, embed: m.embed !== false });
        return { stats, status: e.ix.status() };
      } finally {
        pushStatus(name, true);
      }
    }
    case 'search': {
      const e = open(name, m.opts!);
      const f = m.filter as { kind: string | null; since: string | null } | undefined;
      const filter = f && e.opts.memory ? memoryFilter(e.opts.memory.memory, f.kind, f.since) : null;
      return e.ix.search(String(m.query), { k: m.k as number, folder: (m.folder as string) ?? null, kind: (m.kind as string) ?? null, filter, snippet: m.snippet as number });
    }
    case 'status':
      return open(name, m.opts!).ix.status();
    case 'estimate': {
      // A dry run over one folder, with the index's own rules (a throwaway FileIndex on no file: nothing written).
      const o = m.opts!;
      const tmp = new FileIndex({ db: ':memory:', roots: [String(m.folder)], excludes: o.excludes ?? [], service: null, keywordOnly: true, exts: o.exts ?? null, ignoreFiles: true, maxBytes: o.maxBytes, maxBytesFor: o.maxBytesBig ? (k: string) => (k === 'pdf' || k === 'docx' ? o.maxBytesBig! : o.maxBytes!) : null, maxFiles: (m.limit as number) ?? Infinity, gate: gateFor(`estimate:${name}`) });
      try {
        return await tmp.estimate();
      } finally {
        tmp.close();
      }
    }
    case 'close':
      close(name);
      return true;
    case 'drop': {
      // The index file and its WAL away (File search's upgrade to picked folders; a reset).
      close(name);
      const db = String(m.db);
      for (const f of [db, `${db}-wal`, `${db}-shm`]) await fs.promises.rm(f, { force: true });
      return true;
    }
    case 'cancel':
      if (indexes.get(name)?.ix.running) cancelled.add(name);
      return true;
    case 'vacuumInto': {
      // The tool guard's copy of a tool's database (toolguard.ts), never torn by a write while it is copied.
      const out = String(m.dest);
      await fs.promises.mkdir(path.dirname(out), { recursive: true });
      await fs.promises.rm(out, { force: true });
      const db = new DatabaseSync(String(m.src), { readOnly: true });
      try {
        db.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`);
      } finally {
        db.close();
      }
      return true;
    }
    case 'ping':
      return { pid: process.pid, running: [...indexes].filter(([, e]) => e.ix.running).map(([n]) => n), paused };
    default:
      throw new Error(`unknown job op ${m.op}`);
  }
}

// ---------------------------------------------------------------- the server's heartbeat

const watchdog = createHeartbeatWatchdog({ stallMs: STALL_MS, reportMs: REPORT_MS });
const watch = setInterval(() => {
  for (const action of watchdog.tick()) {
    if (action.kind === 'stall_start') {
      log(`jobs: the server's event loop has not answered for ${Math.round(action.gapMs / 1000)} s`);
    } else if (action.kind === 'request_report') {
      // L8: Cross-OS diagnostic report request over IPC (parent calls process.report.writeReport());
      // keep SIGUSR2 as an extra POSIX-only fallback if the parent event loop is completely wedged.
      send({ ev: 'request_report', ms: action.gapMs });
      if (process.platform !== 'win32') {
        try {
          if (process.ppid > 1) process.kill(process.ppid, 'SIGUSR2');
        } catch {}
      }
    }
  }
}, 1000);
watch.unref();

process.on('message', (m: Msg) => {
  if (m?.op === 'idle_exit') {
    for (const n of [...indexes.keys()]) close(n);
    process.exit(0);
  }
  if (m?.op === 'hb') {
    const action = watchdog.heartbeat();
    if (action.kind === 'stall_end') {
      send({ ev: 'stall', ms: action.ms, report: action.report });
    }
    return;
  }
  if (m?.op === 'pause') {
    paused = true;
    return;
  }
  if (m?.op === 'resume') {
    paused = false;
    const w = resumeWaiters;
    resumeWaiters = [];
    for (const r of w) r();
    return;
  }
  void handle(m).then(
    (result) => send({ id: m.id, ok: true, result }),
    (e) => send({ id: m.id, ok: false, error: err(e) }),
  );
});

// The server went away (its IPC channel closed): nothing left to do for it.
process.on('disconnect', () => {
  for (const n of [...indexes.keys()]) close(n);
  process.exit(0);
});
send({ ev: 'ready', pid: process.pid });
