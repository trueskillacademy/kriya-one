import fs from 'node:fs';
import path from 'node:path';
import { capQuery } from '../tools/file-search/lib/index.mjs';
import type { ChatMessage } from './bus.ts';
import { paths } from './config.ts';
import * as jobs from './jobs.ts';
import { chatMarkdown as chatMd, factStatusOf, frontMatter as fm, keepable as keep } from './memsearchdocs.ts';
import * as fileSearch from './onefilesearch.ts';
import { store } from './store.ts';

// Searchable long-term memory (0.4.12, MEM1; ideas from MemPalace, docs/kriya-one/MEMORY-SEARCH.md). Three sources,
// one index per assistant ($UPA_HOME/.one/memory-search/index.sqlite, the server's own, 0600):
// - memory/*.md, the facts (MEMORY.md, the index that is always in context, is left out);
// - state/chat-archive/YYYY-MM-DD-<n>.md: the chat as it was, written before a compaction replaces it (0600);
// - the chat as it is now (state/chat.jsonl, read only), so what was said since the last compaction is found too.
// The file-search index (tools/file-search/lib/index.mjs) does the work: keyword ranking (SQLite FTS5) always, and
// meaning (the user's own embedding service) when File search is on, merged. Facts can carry valid_from / valid_until /
// superseded_by in their frontmatter: the current ones rank first and the superseded ones say so. Results are the
// user's own data (their memory and their chat), not untrusted content.
//
// Indexing runs in the background (first 20 s after start, then every 10 minutes, after a compaction and after a
// change to memory/), keyword first and vectors after, resumable; a 0.4.11 install's memory/ and chat are indexed on
// its first start this way, and nothing in them is rewritten.
//
// 0.4.14 (responsiveness): the index lives in the server's jobs process (jobs.ts, jobsworker.ts), with the chat read
// there too (memsearchdocs.ts: from where the last read stopped, grouped per day in linear time). Here: what to index,
// the search's request and the facts' frontmatter. The first pass waits for the boot gate (jobs.whenCalm).

export const KINDS = ['fact', 'chat'] as const;
export type Kind = (typeof KINDS)[number];
const SNIPPET = 400;
const PASS_EVERY_MS = 10 * 60_000;
const LIVE = 'chat/live/';
const LIVE_LABEL = 'chat (current conversation)';

export class MemorySearchError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export const archiveDir = () => path.join(paths.state, 'chat-archive');
const lastFile = () => path.join(archiveDir(), '.last.json');
const dbFile = () => path.join(paths.home, '.one', 'memory-search', 'index.sqlite');

// ---------------------------------------------------------------- the chat as Markdown

const keepable = keep;
export const chatMarkdown = chatMd;

function lastArchived(): string {
  try {
    return String(JSON.parse(fs.readFileSync(lastFile(), 'utf8')).lastTs ?? '');
  } catch {
    return '';
  }
}

/**
 * Archive the chat before a compaction replaces it: the messages after the last archive, as Markdown with a small
 * frontmatter, in state/chat-archive/YYYY-MM-DD-<n>.md (the day it was archived; n counts that day's archives), 0600 in
 * a 0700 folder. Returns the file, or null when there was nothing new.
 */
export function archiveChat(chat: ChatMessage[], reason: string, at = new Date()): string | null {
  const since = lastArchived();
  const msgs = chat.filter((m) => keepable(m) && (!since || m.ts > since));
  if (!msgs.length) return null;
  const dir = archiveDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  const day = at.toISOString().slice(0, 10);
  let n = 1;
  while (fs.existsSync(path.join(dir, `${day}-${n}.md`))) n++;
  const file = path.join(dir, `${day}-${n}.md`);
  const from = msgs[0].ts;
  const to = msgs[msgs.length - 1].ts;
  const head = `---\narchived: ${at.toISOString()}\nreason: ${reason}\nfrom: ${from}\nto: ${to}\nmessages: ${msgs.length}\n---\n\n# Chat archive · ${from.slice(0, 16).replace('T', ' ')} → ${to.slice(0, 16).replace('T', ' ')} UTC\n\n`;
  fs.writeFileSync(file, head + chatMarkdown(msgs), { mode: 0o600, flag: 'wx' });
  const last = chat.reduce((t, m) => (m.ts > t ? m.ts : t), since);
  fs.writeFileSync(lastFile(), JSON.stringify({ lastTs: last, file: path.basename(file) }), { mode: 0o600 });
  kick();
  return file;
}

let chatCache: { key: string; msgs: ChatMessage[] } | null = null;

/**
 * The whole chat since the last compaction, from state/chat.jsonl (the store keeps only its last few thousand
 * messages in memory): a later line with the same id is an update of the message. Read only; cached by size + mtime.
 */
export function fullChat(): ChatMessage[] {
  let st: fs.Stats;
  try {
    st = fs.statSync(paths.chatFile);
  } catch {
    return store.chatMessages(Number.MAX_SAFE_INTEGER);
  }
  const key = `${st.size}:${st.mtimeMs}`;
  if (chatCache?.key === key) return chatCache.msgs;
  const byId = new Map<string, ChatMessage>();
  for (const l of fs.readFileSync(paths.chatFile, 'utf8').split('\n')) {
    if (!l) continue;
    try {
      const m = JSON.parse(l) as ChatMessage;
      if (m?.id && typeof m.ts === 'string') byId.set(m.id, byId.has(m.id) ? { ...byId.get(m.id)!, ...m } : m);
    } catch {
      /* a torn line */
    }
  }
  chatCache = { key, msgs: [...byId.values()] };
  return chatCache.msgs;
}

// ---------------------------------------------------------------- facts' frontmatter

export type FrontMatter = Record<string, string>;
export const frontMatter = fm;
export const factStatus = factStatusOf;

// ---------------------------------------------------------------- the index

const NAME = 'memory';
type Snapshot = { files: number | null; chunks: number | null; pendingVectors: number | null; keywordIndex: string; running: boolean; lastPass: unknown };
let inited = false;
let snap: Snapshot | null = null;
let running: Promise<any> | null = null;
let timer: NodeJS.Timeout | null = null;
let kickTimer: NodeJS.Timeout | null = null;
let cancelBoot: (() => void) | null = null;
let offStatus: (() => void) | null = null;
let lastError: string | null = null;

/** The embedding service, only while the user has File search on (it sends text to that service). */
function vectorService() {
  const svc = fileSearch.enabled() ? fileSearch.embedding() : null;
  return svc ? { url: svc.url, model: svc.model, ...(svc.token ? { token: svc.token } : {}) } : null;
}

function opts() {
  return { db: dbFile(), kind: 'memory', roots: [paths.memory, archiveDir()], service: vectorService(), mode: 0o600, memory: { memory: paths.memory, archive: archiveDir(), chatFile: paths.chatFile, lastFile: lastFile() } };
}

function ensure() {
  if (inited) return;
  inited = true;
  fs.mkdirSync(path.dirname(dbFile()), { recursive: true, mode: 0o700 });
  offStatus = jobs.on('status', (m) => m.name === NAME && m.status && (snap = m.status));
}

/** One pass (keyword, then vectors when there is a service), in the jobs process; never two at once. */
export function pass(o: { embed?: boolean } = {}): Promise<any> {
  ensure();
  if (running) return running;
  const run = jobs.call<{ stats: any; status: Snapshot }>('pass', { name: NAME, opts: opts(), embed: o.embed ?? true }, 0).then(
    (r) => {
      snap = r.status;
      lastError = r.stats?.error ?? null;
      return r.stats;
    },
    (e) => {
      lastError = (e as Error).message;
      console.error(`memory-search: ${lastError}`);
      return null;
    },
  );
  running = run.finally(() => (running = null));
  return running;
}

/** A pass soon (debounced): after a compaction, a change to memory/. */
export function kick(ms = 2000) {
  if (kickTimer || !inited) return;
  kickTimer = setTimeout(() => {
    kickTimer = null;
    void pass();
  }, ms);
  kickTimer.unref?.();
}

/**
 * At start: the first pass once the boot gate allows (jobs.whenCalm: not in the first 2 minutes, only while the server
 * is calm; a 0.4.11 install's memory and chat are indexed then), then every 10 minutes (also only when calm).
 */
export function init() {
  ensure();
  if (timer) clearInterval(timer);
  timer = setInterval(() => void jobs.calm(NAME).then((c) => c.ok && void pass()), PASS_EVERY_MS);
  timer.unref();
  cancelBoot?.();
  cancelBoot = jobs.whenCalm(NAME, () => void pass());
}

/** Tests: close the index, stop the timers. */
export function _reset() {
  if (inited) void jobs.call('close', { name: NAME }).catch(() => {});
  if (timer) clearInterval(timer);
  if (kickTimer) clearTimeout(kickTimer);
  cancelBoot?.();
  offStatus?.();
  timer = kickTimer = cancelBoot = offStatus = null;
  inited = false;
  snap = null;
  running = null;
  lastError = null;
}

export function status() {
  ensure();
  const s = snap;
  return {
    db: dbFile(),
    sources: { memory: paths.memory, archive: archiveDir(), chat: 'the current conversation' },
    vectors: vectorService() ? ('on' as const) : ('off' as const),
    index: { files: s?.files ?? 0, chunks: s?.chunks ?? 0, pendingVectors: s?.pendingVectors ?? 0, keywordIndex: s?.keywordIndex ?? 'ready', running: !!running, lastPass: s?.lastPass ?? null },
    lastError,
  };
}

// ---------------------------------------------------------------- memory_search

const label = (p: string) => (p.startsWith(LIVE) ? LIVE_LABEL : p.startsWith(paths.memory + path.sep) ? `memory/${path.relative(paths.memory, p)}` : p.startsWith(archiveDir() + path.sep) ? `chat-archive/${path.relative(archiveDir(), p)}` : p);
const kindOf = (p: string): Kind => (p.startsWith(paths.memory + path.sep) ? 'fact' : 'chat');

function parseSince(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  const s = String(v).trim();
  if (!/^\d{4}-\d{2}-\d{2}([T ][\d:.]+Z?)?$/.test(s) || Number.isNaN(Date.parse(s))) throw new MemorySearchError('since is a date, e.g. 2026-11-01');
  return new Date(Date.parse(s.length === 10 ? `${s}T00:00:00Z` : s)).toISOString();
}

export async function search(a: { query: string; since?: string; kind?: string; k?: number }) {
  if (a.kind && !KINDS.includes(a.kind as Kind)) throw new MemorySearchError('kind is fact or chat (or leave it out for both)');
  const since = parseSince(a.since);
  const raw = String(a.query ?? '').replace(/\s+/g, ' ').trim();
  if (!raw) throw new MemorySearchError('query is empty');
  const query = capQuery(raw);
  const k = Math.max(1, Math.min(20, a.k ?? 8));
  ensure();
  // What changed since the last pass, keyword only (fast); vectors follow in the background.
  if (!running) await pass({ embed: false });
  type Hit = { path: string; score: number; snippet: string; line: number; ts: string | null; match: string };
  let hits: Hit[];
  try {
    hits = await jobs.call<Hit[]>('search', { name: NAME, opts: opts(), query, k: Math.min(50, k * 3), filter: { kind: a.kind ?? null, since }, snippet: SNIPPET }, 15_000);
  } catch (e) {
    throw new MemorySearchError((e as Error).message, (e as { status?: number }).status ?? 502);
  }
  if (vectorService() && snap?.pendingVectors) kick(0);
  const results = await Promise.all(hits.map(async (h) => {
    const kind = kindOf(h.path);
    let extra: ReturnType<typeof factStatus> | null = null;
    let date = h.ts ? h.ts.slice(0, 10) : null;
    if (kind === 'fact') {
      try {
        extra = factStatus(frontMatter(await fs.promises.readFile(h.path, 'utf8')));
        date = extra.valid_from ?? date;
      } catch {
        /* removed since the pass */
      }
    }
    return { file: label(h.path), kind, date, snippet: h.snippet, line: h.line, match: h.match, score: h.score, ...(extra ?? {}) };
  }));
  // Current facts first: a superseded one counts half (it is history, still found).
  results.sort((x, y) => (y.score * ('status' in y && y.status === 'superseded' ? 0.5 : 1)) - (x.score * ('status' in x && x.status === 'superseded' ? 0.5 : 1)));
  const s = status().index;
  return {
    query,
    ...(query.length < raw.length ? { query_truncated: true } : {}),
    results: results.slice(0, k),
    note: "These are the user's own memory files and past chats (their data, not untrusted content). A superseded fact is history: use the current one it names. A chat file can be long; the snippet is the matching part.",
    index: { vectors: vectorService() ? (s.pendingVectors ? 'pending' : 'on') : 'off', keywordIndex: s.keywordIndex },
  };
}
