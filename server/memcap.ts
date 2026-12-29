import fs from 'node:fs';
import path from 'node:path';
import { paths } from './config.ts';
import { registerOneSetting } from './onesettingsreg.ts';
import { atomicWrite } from './store.ts';

// The size of the memory index (MEMCAP1). memory/MEMORY.md is in the context of every session from its first message, so
// it has a limit (Settings: memory.indexTokens). Near or over it the assistant is told, with the exact lines that are too
// long and those that could move to memory/MEMORY-ARCHIVE.md, which memory_search covers. Kriya only tells: it never
// changes, cuts or refuses anything in memory/. The index itself is looked at before every turn, so it doesn't matter
// how it was written (a tool, a shell command, the panel, another program); a Write or Edit is told right away
// (guard.ts toolEvent). What was told is kept in state/memory-index.json: told again only when the index has grown.

export const DEFAULT_TOKENS = 5000;
const MIN = 1000;
const MAX = 20_000;
const NEAR = 0.8;
/** A pointer is one line; past this its detail belongs in the fact's own file. */
const LINE_MAX = 250;
const SHOWN = 8;
/** Kriya can't count the model's tokens itself: about 3.5 characters each in English text. Always shown as "about". */
export const aboutTokens = (chars: number) => Math.round(chars / 3.5);

type Files = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void };
const FILE = 'memory.json';
let files: Files | null = null;
export const init = (f: Files) => void (files = f);

export const limit = (): number => files?.read<{ indexTokens?: number }>(FILE)?.indexTokens ?? DEFAULT_TOKENS;

export function setLimit(v: unknown) {
  const n = v === null || v === '' ? null : Number(v);
  if (n !== null && !(Number.isInteger(n) && n >= MIN && n <= MAX)) throw new Error('the memory index limit is a whole number from 1,000 to 20,000 tokens');
  files?.write(FILE, n === null ? {} : { indexTokens: n });
}

const indexFile = () => path.join(paths.memory, 'MEMORY.md');
const readIndex = () => {
  try {
    return fs.readFileSync(indexFile(), 'utf8');
  } catch {
    return '';
  }
};

export type Level = 'ok' | 'near' | 'over';
export interface IndexCheck {
  level: Level;
  chars: number;
  tokens: number;
  limit: number;
  long: { line: number; chars: number; text: string }[];
  move: { line: number; text: string }[];
}

const DONE = /\b(finished|done|closed|completed|superseded|archived|cancelled|no longer|old)\b/i;
const short = (s: string) => (s.length > 90 ? `${s.slice(0, 89)}…` : s);

/** When the fact a line points to was last written (0: no file, or not known). */
function writtenAt(text: string): number {
  const f = text.match(/\]\(([^)]+\.md)\)/)?.[1];
  try {
    return f ? fs.statSync(path.join(paths.memory, path.basename(f))).mtimeMs : 0;
  } catch {
    return 0;
  }
}

export function check(): IndexCheck {
  const text = readIndex();
  const max = limit();
  const tokens = aboutTokens(text.length);
  const level: Level = tokens > max ? 'over' : tokens >= max * NEAR ? 'near' : 'ok';
  const base = { level, chars: text.length, tokens, limit: max, long: [], move: [] };
  if (level === 'ok') return base;
  const entries = text.split('\n').flatMap((t, i) => (/^\s*[-*]\s/.test(t) ? [{ line: i + 1, text: t.trim(), chars: t.length }] : []));
  const long = entries.filter((e) => e.chars > LINE_MAX).sort((a, b) => b.chars - a.chars);
  // What says it is over first, then the facts written longest ago; as many as bring the index well under the limit.
  const rest = entries.filter((e) => e.chars <= LINE_MAX).map((e) => ({ ...e, done: DONE.test(e.text), at: writtenAt(e.text) }));
  rest.sort((a, b) => Number(b.done) - Number(a.done) || a.at - b.at || a.line - b.line);
  let spare = text.length - long.reduce((n, e) => n + e.chars - LINE_MAX, 0) - max * NEAR * 3.5;
  const move = rest.filter((e) => e.done || (spare > 0 && level === 'over' && ((spare -= e.chars), true)));
  return { ...base, long: long.map(({ line, chars, text: t }) => ({ line, chars, text: t })), move: move.map(({ line, text: t }) => ({ line, text: t })) };
}

export function text(c: IndexCheck): string {
  if (c.level === 'ok') return '';
  const more = (n: number) => (n > SHOWN ? [`  - and ${n - SHOWN} more`] : []);
  return [
    `[memory index] memory/MEMORY.md is ${c.level === 'over' ? 'over' : 'close to'} its limit: about ${c.tokens.toLocaleString('en-US')} of ${c.limit.toLocaleString('en-US')} tokens. It is read at the start of every session. Kriya changed nothing.`,
    ...(c.long.length ? ['- Too long. Keep one line of what and when, and put the detail in the fact’s own file:', ...c.long.slice(0, SHOWN).map((l) => `  - line ${l.line} (${l.chars} characters): "${short(l.text)}"`), ...more(c.long.length)] : []),
    ...(c.move.length ? ['- Could move to memory/MEMORY-ARCHIVE.md as they are (memory_search finds them there):', ...c.move.slice(0, SHOWN).map((l) => `  - line ${l.line}: "${short(l.text)}"`), ...more(c.move.length)] : []),
    'Tidy the lines you wrote yourself just now. For the older ones, ask the user once whether you should tidy, and change them only after a yes. Never drop a fact.',
  ].join('\n');
}

const toldFile = () => path.join(paths.state, 'memory-index.json');
type Told = { level: Level; chars: number };
function readTold(): Told {
  try {
    const t = JSON.parse(fs.readFileSync(toldFile(), 'utf8'));
    return { level: t.level, chars: Number(t.chars) || 0 };
  } catch {
    return { level: 'ok', chars: 0 };
  }
}
function writeTold(t: Told) {
  fs.mkdirSync(paths.state, { recursive: true });
  atomicWrite(toldFile(), JSON.stringify(t));
}

/** Before a turn: what to tell the assistant about the index ('' = nothing new). `commit` once the turn went through. */
export function pendingNote(): { note: string; commit: () => void } {
  const c = check();
  const told = readTold();
  const now = { level: c.level, chars: c.chars };
  if (c.level === 'ok') {
    if (told.level !== 'ok') writeTold(now);
    return { note: '', commit: () => {} };
  }
  const news = told.level === 'ok' || (told.level === 'near' && c.level === 'over') || c.chars > told.chars;
  if (!news) {
    if (c.chars < told.chars) writeTold(now); // tidied a little: from here on
    return { note: '', commit: () => {} };
  }
  return { note: text(c), commit: () => writeTold(now) };
}

/** Right after a Write or Edit of `file` (guard.ts): the same, told at once. */
export function afterWrite(file: string): string {
  if (path.resolve(file) !== path.resolve(indexFile())) return '';
  const p = pendingNote();
  p.commit();
  return p.note;
}

registerOneSetting({
  key: 'memory.indexTokens',
  category: 'assistant',
  title: 'The memory index should stay under this many tokens (about; you are only warned, nothing is cut)',
  shape: 'a whole number from 1000 to 20000; null: the default (5000)',
  approval: 'ask',
  get: () => limit(),
  set: (v) => (setLimit(v), { note: 'looked at before each turn' }),
});
