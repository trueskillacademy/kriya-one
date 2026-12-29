import fs from 'node:fs';
import path from 'node:path';
import { paths } from './config.ts';
import { aboutTokens } from './memcap.ts';
import { atomicWrite } from './store.ts';

// What the main assistant has read before it answers anything, part by part (MEMCAP1 item 7; Settings → Your assistant
// → What it reads at the start). Two kinds of numbers, never mixed up: `measured` is what the model itself counted for
// the first answer of this conversation (Claude Code's transcript); the parts are Kriya's own texts, counted in
// characters and turned into tokens by a rule of thumb. What Kriya can't see one by one is a single line, the engine's.
// Before the first answer that line is what the last counted conversation on this model left for it
// (state/startup-engine.json), else a usual value. Only Claude Code is counted: the other engines get no number there.

/**
 * What Claude Code brings itself, in tokens: 27,798 counted for a first answer (one measurement, signed in, 2.1.358, 29 Dec
 * 2026) less Kriya's own texts as this page counts them, about. What the rule of thumb misses in those texts is in it too.
 */
export const ENGINE_USUAL_TOKENS = 21_700;

export interface StartupPart {
  id: 'instructions' | 'own' | 'memory' | 'skills' | 'engine';
  title: string;
  /** Null: Kriya has no number for it. */
  tokens: number | null;
  /** `rest`: the measured total less the parts above; `last`: what that was the last time; `usual`: a usual value; `unknown`: not counted. */
  how: 'estimated' | 'rest' | 'last' | 'usual' | 'unknown';
}

/** The first answer in a Claude Code transcript: every token that went in, and when. Null: none yet, or not readable. */
export function firstUsage(file: string, max = 4 * 1024 * 1024): { tokens: number; at: string | null } | null {
  let text = '';
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const b = Buffer.alloc(Math.min(fs.fstatSync(fd).size, max));
      text = b.subarray(0, fs.readSync(fd, b, 0, b.length, 0)).toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  for (const line of text.split('\n')) {
    if (!line.includes('"usage"')) continue;
    try {
      const e = JSON.parse(line);
      const u = e.type === 'assistant' && !e.isSidechain ? e.message?.usage : null;
      const n = (u?.input_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0);
      if (n > 0) return { tokens: n, at: typeof e.timestamp === 'string' ? e.timestamp : null };
    } catch {
      /* the line cut at `max` */
    }
  }
  return null;
}

interface Texts { instructions: number; own: number; memory: number; skills: number | null }
const partsOf = (a: Texts) => {
  const part = (id: StartupPart['id'], title: string, chars: number) => ({ id, title, tokens: aboutTokens(chars), how: 'estimated' as const });
  return [
    part('instructions', 'Kriya’s instructions', a.instructions),
    ...(a.own ? [part('own', 'Your own instructions', a.own)] : []),
    part('memory', 'Memory index', a.memory),
    ...(a.skills === null ? [] : [part('skills', 'Skills: names and descriptions', a.skills)]),
  ];
};
const sum = (parts: { tokens: number }[]) => parts.reduce((n, p) => n + p.tokens, 0);

/** claude: this conversation runs on Claude Code, signed in. last: the engine's part the last time it was counted. */
export function startupSize(a: Texts & { claude: boolean; last?: number | null; measured: { tokens: number; at: string | null } | null }) {
  const parts = partsOf(a);
  const known = sum(parts);
  const rest = a.measured ? a.measured.tokens - known : 0;
  // Texts edited since the conversation started can be larger than what was measured then: not the rest, but as before it.
  const own: Pick<StartupPart, 'tokens' | 'how'> = !a.claude ? { tokens: null, how: 'unknown' } : rest > 0 ? { tokens: rest, how: 'rest' } : a.last ? { tokens: a.last, how: 'last' } : { tokens: ENGINE_USUAL_TOKENS, how: 'usual' };
  const engine: StartupPart = { id: 'engine', title: 'The engine itself: its instructions, its tools, your first message', ...own };
  return { measured: a.measured, about: known + (engine.tokens ?? 0), parts: [...parts, engine] as StartupPart[] };
}

// ---------------------------------------------------------------- the engine's part, the last time it was counted

type Last = Record<string, { tokens: number; at: string }>;
const lastFile = () => path.join(paths.state, 'startup-engine.json');
function readLast(): Last {
  try {
    const v = JSON.parse(fs.readFileSync(lastFile(), 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}
export function lastEngine(model: string): number | null {
  const n = readLast()[model]?.tokens;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}
/**
 * After a turn that began at `since`: was it the conversation's first, its count tells the engine's part. The message
 * (`said`, in characters) is taken off: after a compaction it is long, and no part of what the next one starts with.
 */
export function noteEngine(a: { model: string; first: { tokens: number; at: string | null } | null; since: number; texts: Texts; said: number }): boolean {
  const at = Date.parse(a.first?.at ?? '');
  if (!a.first || !(at >= a.since)) return false;
  const tokens = a.first.tokens - sum(partsOf(a.texts)) - aboutTokens(a.said);
  if (tokens <= 0) return false;
  const { [a.model]: _, ...others } = readLast();
  atomicWrite(lastFile(), JSON.stringify(Object.fromEntries([...Object.entries(others).slice(-19), [a.model, { tokens, at: new Date(at).toISOString() }]])));
  return true;
}
