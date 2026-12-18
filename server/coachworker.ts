import { newHarnessSession, type HarnessName, type HarnessSession } from './harness.ts';
import type { SessionSpec } from './session.ts';

// Meeting Coach (MC1, MC2; docs/kriya-one/MEETING-COACH.md): the coach's worker. One long-running engine session per
// meeting (any kind: the context pack says what it is): primed once with the coach brief (role, the context pack's
// Markdown and documents, the rules), then fed only the new transcript lines at each push, in that SAME session, and asked for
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
  return parseReply(reply)?.items ?? null;
}

/** NAT-MEETPACK1: what the coach may ask the master (Kriya), at most this many characters. */
export const ASK_CHARS = 500;

/**
 * The whole reply: the nudges (parseNudges' rules) and, NAT-MEETPACK1, an optional `"ask_master": "<question>"` when
 * the coach needs something its context pack doesn't say (coach.ts sends it to the master; the answer comes back as
 * a turn of its own). Not a string, or empty: no question.
 */
export function parseReply(reply: string): { items: Nudge[]; askMaster: string | null } | null {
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
  const q = typeof j.ask_master === 'string' ? j.ask_master.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, ASK_CHARS) : '';
  return { items: out.slice(0, MAX_ITEMS), askMaster: q || null };
}

/** NAT-MEETPACK1: the master's answer to the coach's ask_master, as a turn of its own. */
export function masterPrompt(answer: string): string {
  return `The master (Kriya) answered your question:\n\n${answer.trim().slice(0, 8000)}\n\nUse it from now on if it helps the user. ${REPLY_LINE}`;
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

const NOW_LINE = 'The user pressed “Suggest now”: they want advice at this moment. Give the 1 to 3 most useful nudges for right now ({"items":[]} only if there is truly nothing worth saying).';
const REPLY_LINE = 'Reply with ONLY the JSON object {"items":[...]}: 0 to 3 nudges for the user now, or {"items":[]} if nothing is worth saying.';

/**
 * The new lines of a push as the worker reads them: `[mm:ss] Me: …` / `[mm:ss] Them: …` (MC2: any meeting; "Me" is the
 * user the coach helps, "Them" everyone else). `now`: the Mac's "Suggest now" (the user wants advice at this moment).
 */
export function pushPrompt(p: { seq: number; fromSec?: number; toSec?: number; lines: Line[]; heldWhilePaused?: number; now?: boolean }): string {
  const head = `Transcript push ${p.seq}${p.fromSec !== undefined && p.toSec !== undefined ? ` (${mmss(p.fromSec)}–${mmss(p.toSec)})` : ''}: the new lines since the last push.`;
  const held = p.heldWhilePaused ? `\n(The first ${p.heldWhilePaused} line(s) came while the session was paused.)` : '';
  const body = p.lines.map((l) => `[${mmss(l.t)}] ${l.speaker === 'me' ? 'Me' : 'Them'}: ${l.text}`).join('\n');
  return `${head}${held}\n\n${body}\n\n${p.now ? `${NOW_LINE}\n` : ''}${REPLY_LINE}`;
}

/** MC2: a "Suggest now" with no new lines (nudge.request): advice on the meeting so far, or how to open it. */
export function nowPrompt(p: { seq: number }): string {
  return `Request ${p.seq}: No new lines since the last push. ${NOW_LINE} Base it on the meeting so far; if nothing has been said yet, on how to open it, given the context pack.\n\n${REPLY_LINE}`;
}

export const NOTE_PROMPT = `The session has ended. Write a short note draft of the meeting for the user (plain text, not JSON, at most 200 words): what it was about, what the other side brought or asked, what was agreed or decided, which goals of the context pack were met or are still open, and next steps or questions for next time. Keep the tags such as [Person A] and [Client] exactly as they are; don't invent facts about anyone.`;

export interface Pack {
  name: string;
  /** MC2: the pack itself (coachpacks.ts TEMPLATE): the meeting's type, the user's role, who they meet, goals, … */
  markdown: string;
  docs: { name: string; text: string }[];
}

/** How much of the pack's documents goes into the brief itself; the rest the worker reads from its folder. */
export const BRIEF_DOC_CHARS = 40_000;

/** The coach brief: the first turn of the session. Generic (MC2): what the meeting is comes from the context pack. */
export function coachBrief(o: { title?: string; pack: Pack | null; docsInFolder?: string[] }): string {
  const p = o.pack;
  let docs = '';
  let used = 0;
  for (const d of p?.docs ?? []) {
    const room = BRIEF_DOC_CHARS - used;
    if (room <= 200) break;
    const text = d.text.length > room ? `${d.text.slice(0, room)}\n[… cut here: the whole document is in your folder]` : d.text;
    used += text.length;
    docs += `\n### ${d.name}\n${text.trim()}\n`;
  }
  // The pack's own headings sit one level below the brief's (its "# Title" becomes "### Title").
  const packMd = p ? p.markdown.trim().replace(/^(#{1,4}) /gm, (_m, h: string) => `${'#'.repeat(Math.min(6, h.length + 2))} `) : '';
  const context = p
    ? `## The context pack: "${p.name}"
This is what the user wrote for this meeting: its type and purpose, their role and company, who they are meeting, their goals, the talking points and techniques they want to use, and what to avoid. Ground every nudge in it.

${packMd}
`
    : `## No context pack
The user gave no context pack. Work out from the transcript what kind of meeting this is, and use sound, general practice: listen well, ask open questions, check understanding, keep to the point, and move toward a clear next step.
`;
  return `# Meeting Coach brief

You are a calm, brief coach sitting beside the user during a live meeting${o.title ? ` ("${o.title}")` : ''}. It can be any kind of meeting: a sales pitch, a client meeting, an interview, a negotiation, a therapy session, a team meeting. Your purpose: help the user say or ask the right thing in the flow, rather than later regret not having said it at the right time.

Every few minutes you get the new lines of the meeting's transcript (already de-identified). "Me" is the user you coach; "Them" is everyone else in the meeting. You answer with 0 to 3 short nudges: **what to ask or say next**, and **which talking point or technique to use**, grounded in the context pack and documents below.

${context}${docs ? `\n## Documents to ground your suggestions on${p ? ` (context pack "${p.name}")` : ''}\n${docs}` : ''}${o.docsInFolder?.length ? `\nThe full documents are in your working folder (${o.docsInFolder.join(', ')}); read them with the Read tool only if you need more than is above.\n` : ''}
## Rules
- Never invent facts about anyone. Use only what the transcript and the context pack say.
- Names arrive replaced with tags such as [Person A], [Client], [Company 1], [Place 1]. Keep every tag exactly as it is; never guess a real name.
- Be brief: each nudge's "text" at most 25 words, its "why" at most 15 words. Calm, practical, non-judgemental.
- Prefer one good nudge to three average ones. Nothing useful to say: an empty list.
- Don't repeat a nudge you already gave unless the moment has come back.
- When the user presses "Suggest now", they want advice at that moment: give your best nudge then.
- When you need a fact the context pack doesn't give and the user would know it from their own records (a price, a date, what was agreed before, a colleague's name), you may ask the master assistant (Kriya), who knows the user's files and history: add "ask_master": "<one short question>" to your JSON (one question at a time, at most 3 in a meeting). Keep the tags as they are in it. The answer arrives later as a message of its own; meanwhile coach with what you have.
- Reply ONLY with this JSON object, nothing before or after it, no code fence:
  {"items":[{"kind":"ask|technique|reflect|caution","text":"≤ 25 words","technique":"e.g. SPIN questions","why":"≤ 15 words","priority":1}]}
  (optionally with "ask_master":"<question>" next to "items", as above)
  kind: "ask" (a question to ask now, in the user's words), "technique" (a talking point or technique to use now), "reflect" (something to reflect back, acknowledge or notice), "caution" (a risk, a boundary, something the pack says to avoid, a commitment not to make). priority: 1 = now, 2 = soon, 3 = if there's room.

The meeting starts now. Reply {"items":[]} to this brief.`;
}

/** The session's own rules (its system prompt), short: the brief itself is the first turn. */
const SYSTEM = 'You are the Meeting Coach of Kriya One: a calm, brief coach for the user in a live meeting of any kind (the context pack in the brief says what it is). Follow the brief you are given in the first message. Every reply you give to a transcript push or a "Suggest now" request is ONLY the JSON object {"items":[...]} the brief describes. Never invent facts about anyone; keep tags such as [Person A] as they are.';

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
