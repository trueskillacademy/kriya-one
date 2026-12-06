import fs from 'node:fs';
import path from 'node:path';
import type { ChatMessage } from './bus.ts';

// The memory index's documents that are not files (memsearch.ts), for the jobs process (jobsworker.ts): the chat as
// it is now (state/chat.jsonl), one document per day since the last archive. 0.4.14: read from where the last read
// stopped (a tail read; the whole file again only when it was replaced: smaller, or a new inode), and grouped with
// push (0.4.13 re-read the whole file after every message and copied each day's array per message: O(n²)).
// It runs in the jobs process only, never in the server's main thread.

export type MemPaths = { memory: string; archive: string; chatFile: string; lastFile: string };

const WHO: Record<ChatMessage['role'], string> = { user: 'you', assistant: 'assistant', event: 'event', activity: 'activity' };
const LIVE = 'chat/live/';

/** The messages worth keeping as text: what was said and what happened (not the tool-step lists). */
export const keepable = (m: ChatMessage) => m.role !== 'activity' && (m.text?.trim() || m.meta?.summary);

export function messageText(m: ChatMessage) {
  const summary = m.meta?.kind === 'compact' && typeof m.meta.summary === 'string' ? `\n\nSummary written at that compaction:\n\n${m.meta.summary}` : '';
  return `### ${WHO[m.role]} · ${m.ts}\n\n${(m.text ?? '').trim()}${summary}\n`;
}

export const chatMarkdown = (msgs: ChatMessage[]) => msgs.map(messageText).join('\n');

export async function lastArchived(lastFile: string): Promise<string> {
  try {
    return String(JSON.parse(await fs.promises.readFile(lastFile, 'utf8')).lastTs ?? '');
  } catch {
    return '';
  }
}

/** chat.jsonl read incrementally: the messages by id (a later line with the same id updates the message). */
export class ChatTail {
  private ino = -1;
  private offset = 0;
  private rest = '';
  private byId = new Map<string, ChatMessage>();
  private file: string;
  constructor(file: string) {
    this.file = file;
  }

  /** The whole chat, reading only what was appended since the last call. */
  async messages(): Promise<ChatMessage[]> {
    let st: fs.Stats;
    try {
      st = await fs.promises.stat(this.file);
    } catch {
      this.reset(-1);
      return [];
    }
    if (st.ino !== this.ino || st.size < this.offset) this.reset(st.ino);
    if (st.size > this.offset) {
      const fh = await fs.promises.open(this.file, 'r');
      try {
        const CHUNK = 4 * 1024 * 1024;
        let pos = this.offset;
        while (pos < st.size) {
          const buf = Buffer.alloc(Math.min(CHUNK, st.size - pos));
          const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
          if (!bytesRead) break;
          pos += bytesRead;
          this.take(buf.subarray(0, bytesRead).toString('utf8'));
          await new Promise((r) => setImmediate(r));
        }
        this.offset = pos;
      } finally {
        await fh.close();
      }
    }
    return [...this.byId.values()];
  }

  private reset(ino: number) {
    this.ino = ino;
    this.offset = 0;
    this.rest = '';
    this.byId.clear();
  }

  private take(text: string) {
    const lines = (this.rest + text).split('\n');
    this.rest = lines.pop() ?? '';
    for (const l of lines) {
      if (!l) continue;
      try {
        const m = JSON.parse(l) as ChatMessage;
        if (m?.id && typeof m.ts === 'string') {
          const had = this.byId.get(m.id);
          this.byId.set(m.id, had ? { ...had, ...m } : m);
        }
      } catch {
        /* a torn line */
      }
    }
  }
}

/** The chat since the last archive, one document per day (grouped with push: linear). */
export async function liveDocs(tail: ChatTail, lastFile: string) {
  const since = await lastArchived(lastFile);
  const byDay = new Map<string, ChatMessage[]>();
  for (const m of await tail.messages()) {
    if (!keepable(m) || (since && m.ts <= since)) continue;
    const d = m.ts.slice(0, 10);
    const day = byDay.get(d);
    if (day) day.push(m);
    else byDay.set(d, [m]);
  }
  return [...byDay.entries()].map(([day, msgs]) => {
    const text = chatMarkdown(msgs);
    // mtime + size stand for "changed": the last message's time and the text's length.
    return { path: `${LIVE}${day}`, root: 'chat', kind: 'markdown', mtime: Date.parse(msgs[msgs.length - 1].ts) || 0, size: text.length, text };
  });
}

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

export const isoDay = (s: string | undefined) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);

/** A date per chunk: a chat message's own time (the heading above it); a fact's valid_from, else when it was written. */
export function chunkDates(memoryDir: string) {
  return (text: string, chunks: { line: number }[], doc: { path: string; mtime: number }): (string | null)[] => {
    if (doc.path.startsWith(memoryDir + path.sep)) {
      const d = isoDay(frontMatter(text).valid_from) ?? new Date(doc.mtime).toISOString();
      return chunks.map(() => d);
    }
    const heads: { line: number; ts: string }[] = [];
    text.split('\n').forEach((l, i) => {
      const m = l.match(/^### \S+ · (\d{4}-\d{2}-\d{2}T[\d:.]+Z)$/);
      if (m) heads.push({ line: i + 1, ts: m[1] });
    });
    return chunks.map((c) => heads.findLast((h) => h.line <= c.line)?.ts ?? heads[0]?.ts ?? null);
  };
}

/** memory/MEMORY.md (the index that is always in context) and anything not Markdown are not indexed. */
export const memorySkip = (memoryDir: string) => (p: string) => p === path.join(memoryDir, 'MEMORY.md') || !p.endsWith('.md');

/** memory_search's filter: fact or chat, and a chunk's date from `since`. */
export const memoryFilter = (memoryDir: string, kind: string | null, since: string | null) => (p: string, _kind: string, ts: string | null) => (!kind || (p.startsWith(memoryDir + path.sep) ? 'fact' : 'chat') === kind) && (!since || (!!ts && ts >= since));

/** current / superseded, from superseded_by or a valid_until in the past. */
export function factStatusOf(fm: FrontMatter, today = new Date().toISOString().slice(0, 10)) {
  const until = isoDay(fm.valid_until ?? fm.superseded_on);
  const superseded = !!fm.superseded_by || (!!until && until < today);
  return { status: superseded ? ('superseded' as const) : ('current' as const), ...(fm.superseded_by ? { superseded_by: fm.superseded_by } : {}), ...(isoDay(fm.valid_from) ? { valid_from: isoDay(fm.valid_from)! } : {}), ...(until ? { valid_until: until } : {}) };
}
