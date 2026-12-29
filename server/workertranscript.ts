import fs from 'node:fs';
import { MASK, sweeper } from '../tools/web-browser/lib/netlog.mjs';
import { prettyToolName, summarizeTool } from './transcript.ts';

// JAIL3 (d): a worker's Claude Code transcript (its session's .jsonl, which the jail hides from every command) read by
// the server, for the Workers view's Transcript (⋯ → Workers, read-only) and the master's worker_transcript /
// get_worker({transcript: true}). One entry per prompt, text, tool call and tool result; a result Claude Code or the
// jail refused is a "denied" entry, another failed one an "error". Everything is redacted before it leaves here: the
// values of the user's secrets and of every session token (known values), then the patterns the browser's network
// capture already masks (JWTs: tools/web-browser/lib/netlog.mjs) and those of common keys and passwords.

export type Kind = 'user' | 'text' | 'tool' | 'result' | 'denied' | 'error';
export type Entry = { n: number; ts: string | null; kind: Kind; name?: string; text: string; id?: string; sidechain?: true };
export type Counts = { tools: number; results: number; denied: number; errors: number };

const SUMMARY_CHARS = 400;
const FULL_CHARS = 8000;
// What Claude Code's permission rules, the jail (EACCES, EPERM) and the sandbox answer when they refuse.
const DENIED = /denied by your permission settings|permission to use .* (has been|was) denied|permission denied|operation not permitted|EACCES|EPERM|not allowed|refused by the jail|kriya-jail: (blocked|refused)|blocked by (the )?(guard|jail)|isn't available to a worker/i;

// MACGUARD1: until the guard gave Claude Code a temp folder of its own, a Mac worker's commands printed these two about
// the guard's surroundings, not about the command: the login shell's start file, and Claude Code's note of the folder the
// command ended in. That note is written only after a command that worked, and its failure made the exit code 1.
const START_FILE = /^\S*bash: \S*\/\.(profile|bash_profile|bash_login|bashrc): (Operation not permitted|Permission denied)$/;
const CWD_NOTE = /^\S*bash: (line \d+: )?(\/private)?\/tmp\/claude-\w+-cwd: (Operation not permitted|Permission denied)$/;
// A line that says the system or the guard refused: "cat: x: Operation not permitted", "[Errno 13] Permission denied: 'x'".
// Not ssh's "Permission denied (publickey)": another machine said that.
const REFUSED_LINE = /(^|[:\]-] ?)(operation not permitted|permission denied)( \((EPERM|EACCES|os error \d+)\))?(: .*|, .*)?[.'"]*$|\b(EPERM|EACCES): |refused by the jail|kriya-jail: (blocked|refused)|blocked by (the )?(guard|jail)/i;
const NODE_REFUSED = /\n\s+code: 'E(PERM|ACCES)'[^]*\nNode\.js v[\d.]+$/;

/** An error result without the two lines above. */
export const withoutGuardNoise = (text: string) => text.split('\n').filter((l) => !START_FILE.test(l.trim()) && !CWD_NOTE.test(l.trim())).join('\n');

/**
 * What an error result is. A command that ran ("Exit code N") is denied only when what ended it was a refusal: its last
 * line says so. The words elsewhere in its output (a log, an earlier part it went on after) don't count. Anything else (a
 * refused tool call, another tool's error) is told by its text.
 */
export function errorStatus(text: string): 'ok' | 'denied' | 'failed' {
  const code = text.match(/^Exit code (\d+)(\n|$)/)?.[1];
  if (!code) return DENIED.test(text) ? 'denied' : 'failed';
  if (code === '1' && text.split('\n').some((l) => CWD_NOTE.test(l.trim()))) return 'ok';
  const out = withoutGuardNoise(text).trimEnd();
  return REFUSED_LINE.test(out.slice(out.lastIndexOf('\n') + 1)) || NODE_REFUSED.test(out) ? 'denied' : 'failed';
}

// Secrets by their shape: API keys, tokens and private keys that need no context to be recognised, then a value after
// a secret-named key (password=…, "token": "…", Authorization: Bearer …).
const PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, MASK],
  [/\bsk-(ant-)?[A-Za-z0-9_-]{16,}/g, MASK],
  [/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, MASK],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, MASK],
  [/\bAKIA[0-9A-Z]{16}\b/g, MASK],
  [/\bksk_[A-Za-z0-9_-]{8,}/g, MASK], // an app's key for Kriya (sdkkeys.ts)
  [/\bAIza[0-9A-Za-z_-]{30,}/g, MASK],
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${MASK}`],
  [/(["']?[A-Za-z0-9_-]*(?:pass(?:word|wd|phrase)?|secret|token|api[_-]?key|apikey|private[_-]?key|credential|cookie)[A-Za-z0-9_-]*["']?\s*[:=]\s*["']?)([^\s"'&,;}]{4,})/gi, `$1${MASK}`],
];

/** A function that takes every secret out of a string: the known values first (longest first), then the patterns. */
/**
 * A worker's result (container or host) as the panel shows it: its summary and verification through redact, as the
 * timeline's end card already is (0.4.15: the Result section showed them as written, secrets included).
 */
export function redactResult<R extends { summary?: unknown; verification?: unknown }>(r: R, redact: (s: string) => string): R {
  if (!r || typeof r !== 'object') return r;
  return {
    ...r,
    ...(typeof r.summary === 'string' ? { summary: redact(r.summary) } : {}),
    ...(typeof r.verification === 'string' && r.verification ? { verification: redact(r.verification) } : {}),
  };
}

export function redactor(known: Iterable<string>): (s: string) => string {
  const vals = [...new Set([...known].map((v) => String(v ?? '').trim()).filter((v) => v.length >= 6))];
  const sweep = sweeper(new Set(vals)) as (s: string) => string;
  return (s: string) => {
    let t = sweep(String(s ?? ''));
    for (const [re, to] of PATTERNS) t = t.replace(re, to);
    return t;
  };
}

const textOf = (c: unknown): string =>
  typeof c === 'string' ? c : Array.isArray(c) ? c.map((x: any) => (typeof x === 'string' ? x : x?.type === 'text' ? x.text ?? '' : x?.type === 'image' ? '[image]' : '')).join('\n') : '';

/** The transcript's lines as entries (unredacted: redact() them before they leave). Lines that aren't JSON are skipped. */
export function parse(lines: string[]): Entry[] {
  const out: Entry[] = [];
  const names = new Map<string, string>();
  const push = (e: Omit<Entry, 'n'>) => out.push({ n: out.length, ...e });
  for (const line of lines) {
    let ev: any;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (!ev || typeof ev !== 'object') continue;
    const ts = typeof ev.timestamp === 'string' ? ev.timestamp : null;
    const side = ev.isSidechain || ev.parent_tool_use_id ? { sidechain: true as const } : {};
    const content = ev.message?.content;
    if (ev.type === 'assistant' && Array.isArray(content)) {
      for (const c of content) {
        if (c?.type === 'text' && String(c.text ?? '').trim()) push({ ts, kind: 'text', text: c.text, ...side });
        else if (c?.type === 'tool_use') {
          names.set(c.id, c.name);
          push({ ts, kind: 'tool', id: c.id, name: prettyToolName(String(c.name)), text: `${summarizeTool(c.name, c.input)}\n${JSON.stringify(c.input ?? {}, null, 1)}`, ...side });
        }
      }
    } else if (ev.type === 'user') {
      if (typeof content === 'string') {
        if (content.trim()) push({ ts, kind: 'user', text: content, ...side });
        continue;
      }
      if (!Array.isArray(content)) continue;
      for (const c of content) {
        if (c?.type === 'tool_result') {
          const text = textOf(c.content);
          const name = prettyToolName(names.get(c.tool_use_id) ?? 'tool');
          const st = c.is_error ? errorStatus(text) : 'ok';
          push({ ts, kind: st === 'ok' ? 'result' : st === 'denied' ? 'denied' : 'error', id: c.tool_use_id, name, text, ...side });
        } else if (c?.type === 'text' && String(c.text ?? '').trim()) push({ ts, kind: 'user', text: c.text, ...side });
      }
    }
  }
  return out;
}

export const countsOf = (es: Entry[]): Counts => ({
  tools: es.filter((e) => e.kind === 'tool').length,
  results: es.filter((e) => e.kind === 'result').length,
  denied: es.filter((e) => e.kind === 'denied').length,
  errors: es.filter((e) => e.kind === 'error').length,
});

export type Page = { file: string | null; total: number; offset: number; next: number | null; counts: Counts; entries: Entry[]; note?: string };

/**
 * A page of a transcript file, redacted. No offset: the last `limit` entries. only: 'tools' (calls and their results),
 * 'problems' (denials and errors). full: each entry's text up to 8000 characters (else 400).
 */
export function readPage(file: string | null, o: { offset?: number; limit?: number; only?: 'all' | 'tools' | 'problems'; full?: boolean; redact: (s: string) => string }): Page {
  let raw = '';
  try {
    if (file) raw = fs.readFileSync(file, 'utf8');
  } catch {
    raw = '';
  }
  return pageOfLines(raw.split('\n').filter((l) => l.trim()), file, o);
}

/** readPage over lines already read (0.4.15: a host worker's, fetched from its machine: hostworkertimeline.ts). */
export function pageOfLines(lines: string[], file: string | null, o: { offset?: number; limit?: number; only?: 'all' | 'tools' | 'problems'; full?: boolean; redact: (s: string) => string }): Page {
  const limit = Math.max(1, Math.min(500, Math.floor(o.limit ?? 40)));
  if (!lines.length) return { file, total: 0, offset: 0, next: null, counts: countsOf([]), entries: [], note: 'No transcript yet: the worker hasn’t started its first turn, or it ran on another session.' };
  const all = parse(lines);
  const pick = o.only === 'problems' ? all.filter((e) => e.kind === 'denied' || e.kind === 'error') : o.only === 'tools' ? all.filter((e) => e.kind !== 'text' && e.kind !== 'user') : all;
  const offset = o.offset === undefined ? Math.max(0, pick.length - limit) : Math.max(0, Math.floor(o.offset));
  const cap = o.full ? FULL_CHARS : SUMMARY_CHARS;
  const entries = pick.slice(offset, offset + limit).map((e) => {
    const t = o.redact(e.text);
    return { ...e, text: t.length > cap ? `${t.slice(0, cap - 1)}…` : t };
  });
  return { file, total: pick.length, offset, next: offset + limit < pick.length ? offset + limit : null, counts: countsOf(all), entries };
}
