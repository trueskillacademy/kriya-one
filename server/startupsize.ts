import fs from 'node:fs';
import { aboutTokens } from './memcap.ts';

// What the main assistant has read before it answers anything, part by part (MEMCAP1 item 7; Settings → Your assistant
// → What it reads at the start). Two kinds of numbers, never mixed up: `measured` is what the model itself counted for
// the first answer of this conversation (Claude Code's transcript); the parts are Kriya's own texts, counted in
// characters and turned into tokens by a rule of thumb. What Kriya can't see one by one is a single line.

/** Claude Code's own instructions and tools, the tools' names and the rest, in characters: seen in 2.1.358 (RESEARCH, MEMCAP1). */
export const ENGINE_OWN_CHARS = 33_000;

export interface StartupPart {
  id: 'instructions' | 'own' | 'memory' | 'skills' | 'engine';
  title: string;
  tokens: number;
  /** `rest`: the measured total less the parts above; `usual`: a usual value, nothing was measured yet. */
  how: 'estimated' | 'rest' | 'usual';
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

export function startupSize(a: { instructions: number; own: number; memory: number; skills: number | null; measured: { tokens: number; at: string | null } | null }) {
  const part = (id: StartupPart['id'], title: string, chars: number): StartupPart => ({ id, title, tokens: aboutTokens(chars), how: 'estimated' });
  const parts = [
    part('instructions', 'Kriya’s instructions', a.instructions),
    ...(a.own ? [part('own', 'Your own instructions', a.own)] : []),
    part('memory', 'Memory index', a.memory),
    ...(a.skills === null ? [] : [part('skills', 'Skills: names and descriptions', a.skills)]),
  ];
  const known = parts.reduce((n, p) => n + p.tokens, 0);
  const rest = a.measured ? a.measured.tokens - known : 0;
  // Texts edited since the conversation started can be larger than what was measured then: a usual value again.
  const engine: StartupPart = { id: 'engine', title: 'The engine itself: its instructions, its tools, your first message', ...(rest > 0 ? { tokens: rest, how: 'rest' as const } : { tokens: aboutTokens(ENGINE_OWN_CHARS), how: 'usual' as const }) };
  return { measured: a.measured, about: known + engine.tokens, parts: [...parts, engine] };
}
