import fs from 'node:fs';
import path from 'node:path';
import { agyConsoleTurn } from './agyproto.ts';
import { codexConsoleTurn, consoleBlock, fmtClock, redactSecrets, stderrLines, type ConsoleOpts, type ConsoleTurn } from './codexproto.ts';

// NAT-AGY4 · The Agent console of an engine that runs one process per turn (Antigravity, Codex): every turn Kriya
// kept (steps.jsonl, enginesteps.ts turnRecorder), not only the last, so the console scrolls back across turns as
// Claude Code's does. Each turn opens with when it started, its engine and model, and its prompt; the engine's own
// renderer (agyproto.ts agyConsoleTurn, codexproto.ts codexConsoleTurn) shows the rest. Between turns: an engine
// switch, a compaction, a new conversation. After the last turn: its stderr when it failed or runs. Never a secret.

export type ConsoleEngine = 'agy' | 'codex';
/** The line agy.ts / codex.ts keep first in each turn: the engine and the model it ran on (no secret in it). */
export type ConsoleMeta = { engine: ConsoleEngine; label?: string; model?: string; effort?: string };
export const consoleMetaLine = (m: ConsoleMeta) => JSON.stringify({ kriya: m });

const LABEL: Record<ConsoleEngine, string> = { agy: 'Antigravity', codex: 'Codex' };
/** How much of steps.jsonl the console reads (its end): the file keeps up to 32 MB. */
export const CONSOLE_TAIL_BYTES = 4 * 1024 * 1024;
/** At most this many turns on screen. */
export const CONSOLE_TURNS = 40;

/** The turns in a steps.jsonl, from its last `maxBytes` (a turn cut at the start of that window is left out). */
export function readConsoleTurns(file: string, maxBytes = CONSOLE_TAIL_BYTES): ConsoleTurn[] {
  let raw = '';
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const from = Math.max(0, size - maxBytes);
      const buf = Buffer.alloc(size - from);
      fs.readSync(fd, buf, 0, buf.length, from);
      raw = buf.toString('utf8');
      if (from > 0) raw = raw.slice(raw.indexOf('\n') + 1);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
  const turns: ConsoleTurn[] = [];
  for (const l of raw.split('\n')) {
    if (!l.trim()) continue;
    let r: any;
    try {
      r = JSON.parse(l);
    } catch {
      continue;
    }
    if (r?.k === 'turn' && typeof r.at === 'number') turns.push({ at: r.at, ...(typeof r.prompt === 'string' ? { prompt: r.prompt } : {}), lines: [] });
    else if (!turns.length) continue;
    else if (r?.k === 'ev' && r.e && typeof r.e === 'object') turns.at(-1)!.lines.push({ ...(typeof r.t === 'number' ? { t: r.t } : {}), e: r.e });
    else if (r?.k === 'end') Object.assign(turns.at(-1)!, { end: typeof r.at === 'number' ? r.at : undefined, code: typeof r.code === 'number' ? r.code : null });
    else if (r?.k === 'cut') turns.at(-1)!.cut = true;
  }
  return turns;
}

/** Which engine wrote a turn: Kriya's own line says, else the shape of its events (agy: `event`, Codex: `type`). */
export function turnMeta(turn: ConsoleTurn, fallback: ConsoleEngine): ConsoleMeta {
  for (const { e } of turn.lines) {
    if (e?.kriya && (e.kriya.engine === 'agy' || e.kriya.engine === 'codex')) return e.kriya as ConsoleMeta;
  }
  for (const { e } of turn.lines) {
    if (typeof e?.event === 'string') return { engine: 'agy' };
    if (typeof e?.type === 'string') return { engine: 'codex' };
  }
  return { engine: fallback };
}
const conversationOf = (turn: ConsoleTurn): string | null => {
  for (const { e } of turn.lines) {
    const id = e?.conversation_id ?? e?.init?.conversation_id ?? e?.step_update?.conversation_id ?? (e?.type === 'thread.started' ? e.thread_id : null);
    if (typeof id === 'string' && id) return id;
  }
  return null;
};

const COMPACTED = /^\s*\[upa · conversation compacted\]/;
const MOVED = /This assistant moved from (.+?) to (.+?);/;

export type RenderOpts = { harness: ConsoleEngine; model?: string | null; now?: number; live?: boolean; stderr?: string; turns?: number };

/** Turns as the console shows them (not yet redacted: consoleScreen does that). */
export function renderConsoleTurns(turns: ConsoleTurn[], o: RenderOpts): string[] {
  const out: string[] = [];
  const shown = turns.slice(-(o.turns ?? CONSOLE_TURNS));
  if (turns.length > shown.length) out.push(`◇ ${turns.length - shown.length} earlier turns are not shown here (How it was done keeps them)`);
  let prevEngine: ConsoleEngine | null = null;
  let prevConv: string | null = null;
  shown.forEach((turn, i) => {
    const last = i === shown.length - 1;
    const meta = turnMeta(turn, o.harness);
    const label = meta.label || LABEL[meta.engine];
    const conv = conversationOf(turn);
    const prompt = turn.prompt ?? '';
    const moved = MOVED.exec(prompt);
    if (out.length) out.push('');
    if (moved) out.push(`⇄ Engine switch: ${moved[1]} → ${moved[2]}. A new conversation; the last messages were carried over`);
    else if (prevEngine && prevEngine !== meta.engine) out.push(`⇄ Engine switch: ${LABEL[prevEngine]} → ${label}`);
    if (COMPACTED.test(prompt) && !moved) out.push('⟲ Compacted: a new conversation starts from the summary and the last messages');
    else if (!moved && prevEngine === meta.engine && prevConv && conv && conv !== prevConv) out.push(`⟲ New conversation ${conv}`);
    const model = meta.model || (last ? o.model : null) || null;
    out.push(`╭─ ${fmtClock(turn.at)} · ${label}${model ? ` · ${model}` : ' · its default model'}${meta.effort ? ` · effort ${meta.effort}` : ''}`);
    if (prompt) out.push(...consoleBlock('❯', prompt));
    else out.push('❯ (the prompt of a turn resumed after a restart is not kept)');
    const opts: ConsoleOpts = { now: o.now, live: last && !!o.live, model };
    out.push(...(meta.engine === 'agy' ? agyConsoleTurn(turn, opts) : codexConsoleTurn(turn, opts)));
    if (last && o.stderr && (o.live || (turn.end !== undefined && turn.code !== 0))) out.push(...stderrLines(o.stderr));
    prevEngine = meta.engine;
    if (conv) prevConv = conv;
  });
  return out;
}

/**
 * The console of the session in `dir`: its kept turns (steps.jsonl), else its last turn (turn.jsonl, a session from
 * before 0.4.15), with the last turn's stderr; the last `lines` lines, secrets redacted.
 */
export function consoleScreen(dir: string, o: { harness: ConsoleEngine; model?: string | null; live?: boolean; lines?: number; now?: number }): string {
  const read = (n: string) => {
    try {
      return fs.readFileSync(path.join(dir, n), 'utf8');
    } catch {
      return '';
    }
  };
  let turns = readConsoleTurns(path.join(dir, 'steps.jsonl'));
  if (!turns.length) {
    const raw = read('turn.jsonl');
    if (raw.trim()) {
      let at = Date.now();
      try {
        at = fs.statSync(path.join(dir, 'turn.jsonl')).mtimeMs;
      } catch {}
      const exit = read('turn.exit').trim();
      const lines = raw.split('\n').flatMap((l) => {
        try {
          const e = JSON.parse(l);
          return e && typeof e === 'object' ? [{ e }] : [];
        } catch {
          return [];
        }
      });
      turns = [{ at, lines, ...(exit ? { end: at, code: Number(exit) } : {}) }];
    }
  }
  const text = renderConsoleTurns(turns, { harness: o.harness, model: o.model, live: o.live, now: o.now, stderr: read('turn.err') }).join('\n');
  return redactSecrets(text)
    .split('\n')
    .slice(-(o.lines ?? 400))
    .join('\n');
}
