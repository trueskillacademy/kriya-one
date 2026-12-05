import fs from 'node:fs';
import path from 'node:path';
import { capQuery, FileIndex } from '../tools/file-search/lib/index.mjs';
import type { ChatMessage } from './bus.ts';
import { paths } from './config.ts';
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

const WHO: Record<ChatMessage['role'], string> = { user: 'you', assistant: 'assistant', event: 'event', activity: 'activity' };

/** The messages worth keeping as text: what was said and what happened (not the tool-step lists). */
const keepable = (m: ChatMessage) => m.role !== 'activity' && (m.text?.trim() || m.meta?.summary);

function messageText(m: ChatMessage) {
  const summary = m.meta?.kind === 'compact' && typeof m.meta.summary === 'string' ? `\n\nSummary written at that compaction:\n\n${m.meta.summary}` : '';
  return `### ${WHO[m.role]} · ${m.ts}\n\n${(m.text ?? '').trim()}${summary}\n`;
}

export const chatMarkdown = (msgs: ChatMessage[]) => msgs.map(messageText).join('\n');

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

/** The chat since the last archive, one document per day (not files: the index reads them from here). */
function liveDocs() {
  const since = lastArchived();
  const byDay = new Map<string, ChatMessage[]>();
  for (const m of fullChat()) {
    if (!keepable(m) || (since && m.ts <= since)) continue;
    const d = m.ts.slice(0, 10);
    byDay.set(d, [...(byDay.get(d) ?? []), m]);
  }
  return [...byDay.entries()].map(([day, msgs]) => {
    const text = chatMarkdown(msgs);
    // mtime + size stand for "changed": the last message's time and the text's length.
    return { path: `${LIVE}${day}`, root: 'chat', kind: 'markdown', mtime: Date.parse(msgs[msgs.length - 1].ts) || 0, size: text.length, text };
  });
}

// ---------------------------------------------------------------- facts' frontmatter

export type FrontMatter = Record<string, string>;

export function frontMatter(text: string): FrontMatter {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  const out: FrontMatter = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
    if (kv) out[kv[1].toLowerCase().replace(/-/g, '_')] = kv[2].trim().replace(/^["']|["']$/g, '');
  }
  return out;
}

const isoDay = (s: string | undefined) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);

/** current / superseded, from superseded_by or a valid_until in the past. */
export function factStatus(fm: FrontMatter, today = new Date().toISOString().slice(0, 10)) {
  const until = isoDay(fm.valid_until ?? fm.superseded_on);
  const superseded = !!fm.superseded_by || (!!until && until < today);
  return { status: superseded ? ('superseded' as const) : ('current' as const), ...(fm.superseded_by ? { superseded_by: fm.superseded_by } : {}), ...(isoDay(fm.valid_from) ? { valid_from: isoDay(fm.valid_from)! } : {}), ...(until ? { valid_until: until } : {}) };
}

/** A date per chunk: a chat message's own time (the heading above it); a fact's valid_from, else when it was written. */
function chunkDates(text: string, chunks: { line: number }[], doc: { path: string; mtime: number }): (string | null)[] {
  if (doc.path.startsWith(paths.memory + path.sep)) {
    const d = isoDay(frontMatter(text).valid_from) ?? new Date(doc.mtime).toISOString();
    return chunks.map(() => d);
  }
  const heads: { line: number; ts: string }[] = [];
  text.split('\n').forEach((l, i) => {
    const m = l.match(/^### \S+ · (\d{4}-\d{2}-\d{2}T[\d:.]+Z)$/);
    if (m) heads.push({ line: i + 1, ts: m[1] });
  });
  return chunks.map((c) => heads.findLast((h) => h.line <= c.line)?.ts ?? heads[0]?.ts ?? null);
}

// ---------------------------------------------------------------- the index

let index: FileIndex | null = null;
let timer: NodeJS.Timeout | null = null;
let kickTimer: NodeJS.Timeout | null = null;
let lastError: string | null = null;

/** The embedding service, only while the user has File search on (it sends text to that service). */
function vectorService() {
  const svc = fileSearch.enabled() ? fileSearch.embedding() : null;
  return svc ? { url: svc.url, model: svc.model, ...(svc.token ? { token: svc.token } : {}) } : null;
}

function ix(): FileIndex {
  const roots = [paths.memory, archiveDir()];
  if (!index) {
    fs.mkdirSync(path.dirname(dbFile()), { recursive: true, mode: 0o700 });
    index = new FileIndex({
      db: dbFile(),
      roots,
      service: vectorService(),
      keywordOnly: true,
      docs: liveDocs,
      skip: (p: string) => p === path.join(paths.memory, 'MEMORY.md') || !p.endsWith('.md'),
      dates: chunkDates,
      mode: 0o600,
      log: (s: string) => console.log(s.replace('file-search', 'memory-search')),
    });
  } else index.configure({ roots, service: vectorService() });
  return index;
}

/** One pass (keyword, then vectors when there is a service); never two at once. */
export function pass(o: { embed?: boolean } = {}) {
  const run = ix().pass({ embed: o.embed ?? true });
  return run.then(
    (s) => ((lastError = s.error ?? null), s),
    (e) => {
      lastError = (e as Error).message;
      console.error(`memory-search: ${lastError}`);
      return null;
    },
  );
}

/** A pass soon (debounced): after a compaction, a change to memory/. */
export function kick(ms = 2000) {
  if (kickTimer || !index) return;
  kickTimer = setTimeout(() => {
    kickTimer = null;
    void pass();
  }, ms);
  kickTimer.unref?.();
}

/** At start: the first pass in the background (a 0.4.11 install's memory and chat are indexed then), then every 10 minutes. */
export function init(o: { delayMs?: number } = {}) {
  ix();
  if (timer) clearInterval(timer);
  timer = setInterval(() => void pass(), PASS_EVERY_MS);
  timer.unref();
  setTimeout(() => void pass(), o.delayMs ?? Number(process.env.UPA_MEMSEARCH_DELAY_MS ?? 20_000)).unref();
}

/** Tests: close the index, stop the timers. */
export function _reset() {
  index?.close();
  index = null;
  if (timer) clearInterval(timer);
  if (kickTimer) clearTimeout(kickTimer);
  timer = kickTimer = null;
  lastError = null;
}

export function status() {
  const s = ix().status();
  return {
    db: dbFile(),
    sources: { memory: paths.memory, archive: archiveDir(), chat: 'the current conversation' },
    vectors: vectorService() ? ('on' as const) : ('off' as const),
    index: { files: s.files, chunks: s.chunks, pendingVectors: s.pendingVectors, keywordIndex: s.keywordIndex, running: s.running, lastPass: s.lastPass },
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
  const idx = ix();
  // What changed since the last pass, keyword only (fast); vectors follow in the background.
  if (!idx.running) await pass({ embed: false });
  const filter = (p: string, _kind: string, ts: string | null) => (!a.kind || kindOf(p) === a.kind) && (!since || (!!ts && ts >= since));
  const hits = await idx.search(query, { k: Math.min(50, k * 3), filter, snippet: SNIPPET });
  if (vectorService() && idx.status().pendingVectors) kick(0);
  const results = hits.map((h) => {
    const kind = kindOf(h.path);
    let extra: ReturnType<typeof factStatus> | null = null;
    let date = h.ts ? h.ts.slice(0, 10) : null;
    if (kind === 'fact') {
      try {
        const fm = frontMatter(fs.readFileSync(h.path, 'utf8'));
        extra = factStatus(fm);
        date = extra.valid_from ?? date;
      } catch {
        /* removed since the pass */
      }
    }
    return { file: label(h.path), kind, date, snippet: h.snippet, line: h.line, match: h.match, score: h.score, ...(extra ?? {}) };
  });
  // Current facts first: a superseded one counts half (it is history, still found).
  results.sort((x, y) => (y.score * ('status' in y && y.status === 'superseded' ? 0.5 : 1)) - (x.score * ('status' in x && x.status === 'superseded' ? 0.5 : 1)));
  const s = idx.status();
  return {
    query,
    ...(query.length < raw.length ? { query_truncated: true } : {}),
    results: results.slice(0, k),
    note: "These are the user's own memory files and past chats (their data, not untrusted content). A superseded fact is history: use the current one it names. A chat file can be long; the snippet is the matching part.",
    index: { vectors: vectorService() ? (s.pendingVectors ? 'pending' : 'on') : 'off', keywordIndex: s.keywordIndex },
  };
}
