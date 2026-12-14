// NAT-PLAN1 · Why Claude Code would not take a turn, in plain words.
//   · A Claude plan without Claude Code, or without the model Kriya asks for (an Enterprise seat: "There's an issue
//     with the selected model (…). It may not exist or you may not have access to it."): Claude Code quits at start, or
//     answers every prompt with that line. Kriya says "your Claude plan doesn't include Claude Code / this model: pick
//     another model or engine" in the chat (kind 'engine-plan', with the way to Settings → AI engines) and on Claude's
//     sign-in box in Settings (claudeProblem()), until a turn works again.
//   · Any other exit at start carries what Claude Code said (the end of its pane), never a bare "session not ready
//     (exited)"; with nothing said, it says that.
// Pure text work plus one remembered note: session.ts reads the pane, master.ts and enginelogin.ts show it.

export const MODEL_ACCESS_RE = /There(?:'|’)s an issue with the selected model|may not exist or you may not have access to it|you (?:may )?(?:do not|don(?:'|’)t) have access to (?:this|the) model|model [^\n]{0,80} is not available (?:on|for|with) your (?:plan|organization|account)/i;
export const PLAN_RE = /(?:doesn(?:'|’)t|does not|do not|don(?:'|’)t) (?:include|have access to) Claude Code|Claude Code (?:is not|isn(?:'|’)t) (?:available|enabled|included)(?: (?:on|for|with|in) (?:your|this))?|(?:organization|admin(?:istrator)?) has (?:disabled|not enabled) Claude Code|Claude Code (?:access )?(?:has been )?disabled (?:by|for) your organization|(?:plan|subscription|seat) (?:does not|doesn(?:'|’)t) include Claude Code/i;
export const NO_TTY_RE = /Input must be provided either through stdin or as a prompt argument when using --print/i;

export const CLAUDE_PLAN_TEXT = 'Your Claude plan doesn’t include Claude Code or this model';
export const PLAN_ADVICE = 'pick another model, or switch the assistant to another engine (Codex, Antigravity or a local model) in Settings → AI engines';
/** Settings → AI engines (web/one/routes.js resolves the older #settings/<category>/<card> address). */
export const PLAN_HREF = '/setup#settings/assistant/engines';

export const isPlanText = (t: string) => MODEL_ACCESS_RE.test(t) || PLAN_RE.test(t);

const clean = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
/** The lines Claude Code printed, without Kriya's own marker, the shell prompt after it and TUI frames. */
function said(screen: string): string[] {
  const lines = clean(screen).split('\n');
  const cut = lines.findIndex((l) => /\[claude exited; upa restarts it/.test(l));
  return (cut >= 0 ? lines.slice(0, cut) : lines)
    .map((l) => l.replace(/^\s*[⎿●]\s*/, '').trim())
    .filter((l) => l && !/^[─━═\-]{8,}$/.test(l) && !/^[❯>]\s*$/.test(l) && !/^\S*[$#%]\s*$/.test(l));
}
const lineOf = (lines: string[], re: RegExp) => lines.find((l) => re.test(l))?.slice(0, 300) ?? '';

export const planText = (claudeSaid = '') => `${CLAUDE_PLAN_TEXT}: ${PLAN_ADVICE}.${claudeSaid ? ` (Claude Code said: ${claudeSaid})` : ''}`;

/** What a Claude Code that quit (or refused a turn) said, as Kriya says it. */
export function explainClaudeExit(screen: string): { kind: 'plan' | 'notty' | 'other'; text: string } {
  const lines = said(screen);
  const all = lines.join('\n');
  if (isPlanText(all)) return { kind: 'plan', text: planText(lineOf(lines, MODEL_ACCESS_RE) || lineOf(lines, PLAN_RE)) };
  if (NO_TTY_RE.test(all)) return { kind: 'notty', text: 'Claude Code quit as it started: it ran without a terminal (no tmux on this computer?) and fell into --print mode, which needs a prompt on stdin' };
  const last = lines.slice(-3).join(' ').replace(/\s+/g, ' ').slice(-300);
  return { kind: 'other', text: last ? `Claude Code quit as it started. It said: ${last}` : 'Claude Code quit as it started, without saying why (Settings → System & diagnostics → Logs has the server’s side)' };
}

let problem: { text: string; at: number } | null = null;
/** Remember (or, null, forget: a turn worked) the plan/model problem, for Settings. */
export function noteClaudeProblem(text: string | null): void {
  if (text && text !== problem?.text) console.log(`claude: ${text}`);
  problem = text ? { text, at: Date.now() } : null;
}
export const claudeProblem = (): string | null => problem?.text ?? null;

/** The chat line for a turn Claude's plan refused: what to do, the message kept or not. */
export function planChatLine(label: string, error: string | undefined, sent: boolean): { text: string; meta: { error: true; kind: 'engine-plan' } } {
  const why = error || planText();
  return { text: `${why.replace(/\.$/, '')}. ${sent ? 'This message was not answered.' : `Your message is kept and is sent once ${label} can answer.`}`, meta: { error: true, kind: 'engine-plan' } };
}
