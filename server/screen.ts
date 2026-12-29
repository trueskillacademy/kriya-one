// Reads an interactive Claude Code screen (tmux capture-pane text) and says what the session is doing.
// The TUI is the source of truth for idle/working/attention. Pure; unit-tested.
//
// Only Claude Code's own live areas count, never conversation text (#43: a reply quoting "esc to interrupt" read as
// working for 6 hours): the spinner block directly above the input box, the footer under it, and a dialog drawn at
// the bottom under its own rule. Claude Code draws those flush left; replies and tool output are indented or start
// with ●, the user's prompts with ❯.
import { isPlanText } from './claudeplan.ts';

export type ScreenStatus = 'starting' | 'working' | 'attention' | 'idle' | 'exited';

export const TRUST = /Do you trust|trust (this|the files in this) folder|Is this a project you/i;
// Asked for each --add-dir folder it doesn't know (2.1.358). Its folder is on the lines up to "This session hasn't…";
// "No" is selected, and Escape ends Claude Code.
const ADD_DIR = /^\s*Adding a new directory:\s*\n([\s\S]*?)\n\s*This session hasn['’]t worked here/m;
const IMPORTS = /Allow external CLAUDE\.md file imports/i;
// A question in a dialog (permission prompt, selection list).
const ASK = /Do you want to|Would you like to|^[\s│]*[❯>]\s*1\.\s/m;
// A dialog has an option selected with ❯ (or ASCII "> 1." under C locale).
const MENU = /^[\s│]*(?:❯\s*\S|>\s*\d+\.\s)/m;
// The spinner line: a glyph, a verb ending in "…", then (time · tokens · …) or nothing ("✢ Grooving… (46s · ↓ 3.6k
// tokens)"); older Claude Code says "esc to interrupt" in the brackets. A finished turn's line has no "…" ("✻ Baked for
// 42s · done 11:53 AM").
const SPINNER = /^[·✢✳✶✻✽*] \S.*…(\s+\((\d+h )?(\d+m )?\d+s\b.*\))?\s*$|^[·✢✳✶✻✽*] \S.*\(.*esc to interrupt.*\)\s*$/;
// Newer Claude Code says it in the footer under the box instead ("⏵⏵ don't ask on (shift+tab to cycle) · esc to interrupt").
const FOOTER_BUSY = /(^|·)\s*esc to interrupt\s*$/;
// The rules around the input box; the upper one may carry the session name ("──── assistant ─" or ASCII "----").
const RULE = /^[─-]{8,}(\s+\S.*[─-]+)?\s*$/;
const INPUT = /^[❯>](?:\s|$)/;
// Claude Code's status/mode footer right beneath the input box (fallback when no ─── rule is drawn above the prompt,
// e.g. Claude Code v2.1.345 on macOS or under C locale).
const FOOTER_HINT = /don't ask on|shift\+tab to cycle|context \d+%|bypass permissions|plan mode/i;
// Claude Code without a credential: its footer (and every reply) says so. Below the last input box only, so an old
// reply from before a sign-in doesn't count.
const SIGNED_OUT = /Not logged in\s*·\s*(Please\s+)?run \/login/i;
// Kriya One (KRIYA_MODE=one) signs in on its own settings page (server/one.ts); env, not config: the launchpad imports this file.
export const NOT_SIGNED_IN = process.env.KRIYA_MODE === 'one' ? 'Not signed in to Claude: sign in (⋯ → Kriya One settings → Engine → Sign in to Claude)' : 'Not signed in to Claude: sign in (launchpad → this agent → Sign in to Claude)';
// A login that stopped working mid-session (Claude Code 2.1.318+: a stored claude.ai login past its time limit, an
// expired or revoked token): the turn ends on this line, with no Stop hook. Only at the start of a line of the last
// reply (after the last prompt), so a reply that quotes it, or an old one, doesn't count.
const LOGIN_EXPIRED = /^\s*(?:[⎿●]\s*)?(?:API Error: \d+\s+)?(?:(?:Login reached its time limit|Login expired|OAuth token revoked)\s*·\s*Please run \/login|Failed to authenticate: this login reached its time limit)/;
export const LOGIN_EXPIRED_TEXT = 'Claude login expired';
// The turn ended on an API error after Claude Code's own retries (item 93: no Stop hook; apiretry.ts continues it).
// Same placement rule as LOGIN_EXPIRED; "API Error (…) · Retrying in 4 seconds…" is a retry still in progress.
const API_ERROR = /^\s*(?:[⎿●]\s*)?(API Error\b(?!.*Retrying in).*)$/;

export interface ScreenRead {
  status: ScreenStatus;
  waitingFor: string | null;
  // The spinner line while working ("✻ Rendering carousel…").
  activity: string | null;
  trustPrompt?: boolean;
  // The added folder it asks about ("Adding a new directory").
  addDirPrompt?: string;
  // "Allow external CLAUDE.md file imports?": Escape declines them.
  importsPrompt?: boolean;
  // Claude Code has no login: a turn would get "Not logged in" back and never finish (no Stop hook).
  signedOut?: boolean;
  // The login stopped working: the last reply says it reached its time limit, expired or was revoked.
  loginExpired?: boolean;
  // The last reply ends on an API error (the error line): the turn is over though no Stop hook fired.
  apiError?: string;
  // The safety net turned a stale "working" into idle (unstick).
  staleBusy?: boolean;
}

/** Index of the last input box (a ❯/> line directly under a ───/--- rule, or directly above a Claude Code footer), or -1. */
function lastInputBox(lines: string[]) {
  let ruled = -1;
  for (let i = lines.length - 1; i > 0; i--) {
    if (INPUT.test(lines[i]) && RULE.test(lines[i - 1])) {
      ruled = i;
      break;
    }
  }
  let footed = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!INPUT.test(lines[i])) continue;
    const below = lines.slice(i + 1, i + 5);
    // Do not mistake a numbered dialog option ("❯ 1. Yes" / "  2. ...") for an input prompt.
    if (/^[❯>]\s*1\.\s/.test(lines[i]) && below.some((l) => /^\s*2\.\s/.test(l))) continue;
    if (below.some((l) => FOOTER_HINT.test(l))) {
      footed = i;
      break;
    }
  }
  return Math.max(ruled, footed);
}

/** The dialog at the bottom of the screen (lines under its rule, with a ❯ option), or null. */
function dialog(lines: string[], box: number) {
  let rule = -1;
  for (let i = lines.length - 1; i >= 0 && rule === -1; i--) if (RULE.test(lines[i])) rule = i;
  // The last rule is the input box's own (above or under it): no dialog. With no rule at all (an older full-screen
  // dialog), the bottom of the screen.
  if (box !== -1 && rule <= box + 1) return null;
  const region = rule === -1 ? lines.filter((l) => l.trim()).slice(-15) : lines.slice(rule + 1);
  const text = region.join('\n');
  return MENU.test(text) ? text : null;
}

/** The live spinner line directly above the input box (past its tip, todo list and queued messages), or null. */
function spinnerAbove(lines: string[], box: number) {
  const start = box > 0 && RULE.test(lines[box - 1]) ? box - 2 : box - 1;
  for (let i = start, n = 0; i >= 0 && n < 40; i--, n++) {
    const l = lines[i];
    if (!l.trim() || /^\s/.test(l) || INPUT.test(l)) continue;
    return SPINNER.test(l) ? l : null;
  }
  return null;
}

export function readScreen(text: string, claudeRunning: boolean): ScreenRead {
  if (!claudeRunning) return { status: 'exited', waitingFor: null, activity: null };
  const lines = text.split('\n').map((l) => l.trimEnd());
  const box = lastInputBox(lines);
  const ask = dialog(lines, box);
  if (ask && TRUST.test(ask)) return { status: 'attention', waitingFor: 'Folder trust prompt', activity: null, trustPrompt: true };
  const added = ask && ADD_DIR.exec(ask);
  if (added) return { status: 'attention', waitingFor: 'Added folder prompt', activity: null, addDirPrompt: added[1]!.split('\n').map((l) => l.trim()).join('') };
  if (ask && IMPORTS.test(ask)) return { status: 'attention', waitingFor: 'External CLAUDE.md imports prompt', activity: null, importsPrompt: true };
  if (ask) return { status: 'attention', waitingFor: firstMatchLine(ask, ASK) ?? firstMatchLine(ask, /\S/), activity: null };
  if (box === -1) return { status: 'starting', waitingFor: null, activity: null };

  const spin = spinnerAbove(lines, box);
  const close = lines.findIndex((l, i) => i > box && RULE.test(l));
  const footer = lines.slice(close === -1 ? box + 1 : close + 1);
  if (spin || footer.some((l) => FOOTER_BUSY.test(l))) return { status: 'working', waitingFor: null, activity: spin ? cleanSpinner(spin) : null };
  if (SIGNED_OUT.test(lines.slice(box).join('\n'))) return { status: 'idle', waitingFor: NOT_SIGNED_IN, activity: null, signedOut: true };
  const reply = lastReply(lines, box);
  if (reply.some((l) => LOGIN_EXPIRED.test(l))) return { status: 'idle', waitingFor: LOGIN_EXPIRED_TEXT, activity: null, loginExpired: true };
  const apiError = reply.map((l) => API_ERROR.exec(l)?.[1]).find(Boolean);
  if (apiError) return { status: 'idle', waitingFor: null, activity: null, apiError: apiError.trim().slice(0, 300) };
  // NAT-PLAN1: "There's an issue with the selected model … you may not have access to it" (no "API Error" prefix):
  // the same end of the turn, read as a plan problem by session.ts.
  const planLine = reply.find((l) => isPlanText(l));
  if (planLine) return { status: 'idle', waitingFor: null, activity: null, apiError: planLine.replace(/^\s*[⎿●]\s*/, '').trim().slice(0, 300) };
  return { status: 'idle', waitingFor: null, activity: null };
}

/** The last few lines above the input box, back to the last prompt (❯ or >). */
function lastReply(lines: string[], box: number) {
  const out: string[] = [];
  const start = box > 0 && RULE.test(lines[box - 1]) ? box - 2 : box - 1;
  for (let i = start; i >= 0 && out.length < 8; i--) {
    const l = lines[i];
    if (!l.trim()) continue;
    if (/^\s*[❯>]\s/.test(l)) break;
    out.push(l);
  }
  return out;
}

function cleanSpinner(line: string) {
  return line.trim().replace(/\s*\(.*(esc to interrupt|\d+s\b).*\)\s*$/i, '').slice(0, 160);
}

function firstMatchLine(text: string, re: RegExp) {
  const line = text.split('\n').find((l) => re.test(l));
  return line ? line.trim().slice(0, 160) : null;
}

/** True when pasted text is still sitting in the input box (the paste landed but Enter didn't submit). */
export function promptStillPending(text: string): boolean {
  const lines = text.split('\n');
  const box = lastInputBox(lines);
  if (box === -1) return false;
  return lines[box].replace(INPUT, '').trim().length > 0;
}

/** How a prompt begins, as the screen shows it. */
export const promptHead = (text: string) => (text.split('\n').find((l) => l.trim()) ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);

/**
 * COMPACT-STUCK1: where a pasted prompt is. 'input': still in the input box (Enter didn't submit it); 'sent': in the
 * conversation above it; 'nowhere': the paste was lost (a session that had only just started may not take it).
 */
export function promptOnScreen(text: string, head: string): 'input' | 'sent' | 'nowhere' {
  const lines = text.split('\n').map((l) => l.trimEnd());
  const box = lastInputBox(lines);
  const flat = (ls: string[]) => ls.join('\n').replace(/\s+/g, ' ');
  const has = (s: string) => /\[Pasted text/.test(s) || (!!head && s.includes(head));
  if (box === -1) return has(flat(lines)) ? 'sent' : 'nowhere';
  if (has(flat(lines.slice(box)))) return 'input';
  return has(flat(lines.slice(0, box))) ? 'sent' : 'nowhere';
}

/** A prompt that shows nowhere on an unchanged, idle screen for this long never arrived (UPA_PROMPT_LOST_MS). */
export const promptLostMs = () => Math.max(500, Number(process.env.UPA_PROMPT_LOST_MS) || 15_000);
/** It is pasted again this many times before the turn is given up as not sent. */
export const PROMPT_TRIES = 2;

// Safety net for a misread: a live spinner's clock changes the screen every second, so "working" on a screen that
// hasn't changed for this long, with the Stop hook fired since the last prompt was sent, is idle.
export const STALE_BUSY_MS = 2 * 60_000;

/** How long a session's screen has looked exactly the same, as seen by the reads. */
export class ScreenAge {
  private text: string | null = null;
  private since = 0;

  unchangedFor(text: string, now = Date.now()) {
    if (text !== this.text) {
      this.text = text;
      this.since = now;
    }
    return now - this.since;
  }
}

export function unstick(r: ScreenRead, unchangedMs: number, stopFired: boolean, staleMs = STALE_BUSY_MS): ScreenRead {
  if (r.status !== 'working' || !stopFired || unchangedMs < staleMs) return r;
  return { status: 'idle', waitingFor: null, activity: null, staleBusy: true };
}
