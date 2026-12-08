import { newHarnessSession, type HarnessName, type HarnessSession } from './harness.ts';
import type { SessionSpec } from './session.ts';

// Meeting Coach (MC1, PROTOCOL.md in the job folder; docs/kriya-one/MEETING-COACH.md): the coach's worker. One
// long-running engine session per meeting: primed once with the coach brief (role, the context pack's techniques and
// documents, the rules), then fed only the new transcript lines at each push, in that SAME session, and asked for
// strict JSON nudges. This module holds the brief, the reply's validation (retry once, then one plain "reflect" item)
// and the engine: Claude Code in tmux (harness.ts) for real, or a fake one the tests give (setEngineFactory).

export type NudgeKind = 'ask' | 'technique' | 'reflect' | 'caution';
export interface Nudge {
  kind: NudgeKind;
  text: string;
  technique?: string;
  why?: string;
  priority: 1 | 2 | 3;
}
export interface Line {
  t: number;
  speaker: 'me' | 'them';
  text: string;
}

export const KINDS: NudgeKind[] = ['ask', 'technique', 'reflect', 'caution'];
export const MAX_ITEMS = 3;
export const TEXT_WORDS = 25;
export const WHY_WORDS = 15;

/** What runs the coach: started once, then one turn per push (the session keeps the history), then stopped. */
export interface CoachEngine {
  /** The first turn: the brief. Its reply is not used (only that the session is up). */
  start(brief: string): Promise<void>;
  turn(prompt: string): Promise<string>;
  stop(): Promise<void>;
  /** Where its own transcript is, to delete it with the session (retention). */
  transcriptFile?(): string | null;
}
export interface EngineSpec {
  /** The tmux session's name: the Workers list's `w-<workerId>`, so Stop and Terminal there act on it. */
  sessionName: string;
  harness: HarnessName;
  llmService?: string;
  model: string;
  effort: string;
  folder: string;
}
export type EngineFactory = (s: EngineSpec) => CoachEngine;

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean);
const clip = (s: string, n: number) => {
  const w = words(s);
  return w.length <= n ? w.join(' ') : w.slice(0, n).join(' ').replace(/[,;:]$/, '') + '…';
};

/**
 * A worker's reply as nudges, or null when it isn't the JSON asked for. Lenient about the wrapping (a code fence, a
 * sentence before the object), strict about the shape: {"items": [...]} with a known kind and some text per item.
 * Over-long texts are cut to their word limits, more than 3 items to the first 3, a missing priority is 2.
 */
export function parseNudges(reply: string): Nudge[] | null {
  const s = String(reply ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  let j: any;
  try {
    j = JSON.parse(s.slice(a, b + 1));
  } catch {
    return null;
  }
  if (!j || typeof j !== 'object' || !Array.isArray(j.items)) return null;
  const out: Nudge[] = [];
  for (const it of j.items) {
    if (!it || typeof it !== 'object' || !KINDS.includes(it.kind) || typeof it.text !== 'string' || !it.text.trim()) return null;
    const n: Nudge = { kind: it.kind, text: clip(it.text, TEXT_WORDS), priority: [1, 2, 3].includes(it.priority) ? it.priority : 2 };
    if (typeof it.technique === 'string' && it.technique.trim()) n.technique = it.technique.trim().slice(0, 80);
    if (typeof it.why === 'string' && it.why.trim()) n.why = clip(it.why, WHY_WORDS);
    out.push(n);
  }
  return out.slice(0, MAX_ITEMS);
}

/** The reply that was never valid JSON, as one plain "reflect" item (the protocol's fallback). */
export function fallbackNudge(reply: string): Nudge {
  const plain = String(reply ?? '').replace(/```[a-z]*|[{}[\]"]/gi, ' ').replace(/\s+/g, ' ').trim();
  return { kind: 'reflect', text: plain ? clip(plain, TEXT_WORDS) : 'Pause, and reflect back what you just heard.', priority: 3 };
}

export const RETRY_PROMPT = `That reply was not valid. Reply again with ONLY the JSON object {"items":[...]} as the brief describes (0 to 3 items), nothing before or after it.`;

const mmss = (sec: number) => {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

/** The new lines of a push as the worker reads them: `[mm:ss] Therapist: …` / `[mm:ss] Client side: …`. */
export function pushPrompt(p: { seq: number; fromSec?: number; toSec?: number; lines: Line[]; heldWhilePaused?: number }): string {
  const head = `Transcript push ${p.seq}${p.fromSec !== undefined && p.toSec !== undefined ? ` (${mmss(p.fromSec)}–${mmss(p.toSec)})` : ''}: the new lines since the last push.`;
  const held = p.heldWhilePaused ? `\n(The first ${p.heldWhilePaused} line(s) came while the session was paused.)` : '';
  const body = p.lines.map((l) => `[${mmss(l.t)}] ${l.speaker === 'me' ? 'Therapist' : 'Client side'}: ${l.text}`).join('\n');
  return `${head}${held}\n\n${body}\n\nReply with ONLY the JSON object {"items":[...]}: 0 to 3 nudges for the therapist now, or {"items":[]} if nothing is worth saying.`;
}

export const NOTE_PROMPT = `The session has ended. Write a short session-note draft for the therapist (plain text, not JSON, at most 200 words): the themes, what the client side brought, the techniques used or missed, and questions worth asking next time. Keep the tags such as [Client] and [Person A] exactly as they are; don't invent facts about the client.`;

export interface Pack {
  name: string;
  techniques: string[];
  docs: { name: string; text: string }[];
}

/** How much of the pack's documents goes into the brief itself; the rest the worker reads from its folder. */
export const BRIEF_DOC_CHARS = 40_000;

/** The coach brief: the first turn of the session. */
export function coachBrief(o: { title?: string; pack: Pack | null; docsInFolder?: string[] }): string {
  const p = o.pack;
  const techniques = p?.techniques.length ? p.techniques.map((t) => `- ${t}`).join('\n') : '- (none named: use sound, general counselling practice)';
  let docs = '';
  let used = 0;
  for (const d of p?.docs ?? []) {
    const room = BRIEF_DOC_CHARS - used;
    if (room <= 200) break;
    const text = d.text.length > room ? `${d.text.slice(0, room)}\n[… cut here: the whole document is in your folder]` : d.text;
    used += text.length;
    docs += `\n### ${d.name}\n${text.trim()}\n`;
  }
  return `# Meeting Coach brief

You are a calm, brief coach in the style of clinical supervision, sitting beside a therapist during a live session${o.title ? ` ("${o.title}")` : ''}. Your purpose: help the therapist ask the right question in the flow, rather than later regret not having asked it at the right time.

Every few minutes you get the new lines of the session's transcript (already de-identified). "Therapist" is the person you coach; "Client side" is the client (and anyone with them). You answer with 0 to 3 short nudges: **what to ask next**, and **which technique to apply**, grounded in the techniques and documents below.

## The techniques the therapist is practising
${techniques}
${docs ? `\n## Documents to ground your suggestions on${p ? ` (context pack "${p.name}")` : ''}\n${docs}` : ''}${o.docsInFolder?.length ? `\nThe full documents are in your working folder (${o.docsInFolder.join(', ')}); read them with the Read tool only if you need more than is above.\n` : ''}
## Rules
- Never invent facts about the client. Use only what the transcript says.
- Names arrive replaced with tags such as [Client], [Person A], [Place 1]. Keep every tag exactly as it is; never guess a real name.
- Be brief: each nudge's "text" at most 25 words, its "why" at most 15 words. Calm, practical, non-judgemental.
- Prefer one good nudge to three average ones. Nothing useful to say: an empty list.
- Don't repeat a nudge you already gave unless the moment has come back.
- Reply ONLY with this JSON object, nothing before or after it, no code fence:
  {"items":[{"kind":"ask|technique|reflect|caution","text":"≤ 25 words","technique":"e.g. Socratic questioning","why":"≤ 15 words","priority":1}]}
  kind: "ask" (a question to ask now, in the therapist's words), "technique" (a technique to apply now), "reflect" (something to reflect back or notice), "caution" (risk, safety or a boundary). priority: 1 = now, 2 = soon, 3 = if there's room.

The session starts now. Reply {"items":[]} to this brief.`;
}

/** The session's own rules (its system prompt), short: the brief itself is the first turn. */
const SYSTEM = 'You are the Meeting Coach of Kriya One: a calm, brief, clinical-supervision style coach for a therapist in a live session. Follow the brief you are given in the first message. Every reply you give to a transcript push is ONLY the JSON object {"items":[...]} the brief describes. Never invent facts about the client; keep tags such as [Client] as they are.';

/** Claude Code (or Claude Code on a local model) in tmux: the real engine. */
export function harnessEngine(s: EngineSpec): CoachEngine {
  const sess: HarnessSession = newHarnessSession(s.harness, s.sessionName, s.llmService ?? '');
  const spec: SessionSpec = {
    label: 'Meeting Coach',
    cwd: s.folder,
    model: s.model,
    effort: s.effort,
    mcpServers: {},
    allowTools: [],
    addDirs: [],
    // It reads its context pack, nothing else: no shell, no web, no writing, no upa verbs, no skills.
    builtinAllow: ['Read', 'Glob', 'Grep'],
    deny: ['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'WebSearch', 'Task', 'Agent', 'Skill', 'TodoWrite', 'BashOutput', 'KillShell', 'mcp__upa'],
    autoMemory: false,
    appendSystemPrompt: SYSTEM,
  };
  const run = async (prompt: string, timeoutMs: number) => {
    const r = await sess.runTurn(spec, prompt, { timeoutMs });
    if (!r.ok) throw new Error(r.error || `the coach's session ${r.reason}${r.text ? `: ${r.text.slice(0, 200)}` : ''}`);
    return r.text;
  };
  return {
    start: async (brief) => void (await run(brief, 5 * 60_000)),
    turn: (prompt) => run(prompt, 4 * 60_000),
    stop: () => sess.kill(),
    transcriptFile: () => sess.transcriptFile?.(s.folder) ?? null,
  };
}
