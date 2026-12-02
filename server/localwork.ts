import { config } from './config.ts';

// Kriya One's own work services, answered in this process: the task board, site playbooks and vocabulary
// (onework.ts) and the browser vault and one-time codes (onevault.ts). The modules that use them call workApi() with
// the same paths and payloads they always used; nothing leaves the process. Off outside Kriya One (KRIYA_MODE=one).

export class WorkError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/** Kriya One: the task board, playbooks and vocabulary are the agent's own (onework.ts). */
export const localWork = () => config.mode === 'one';
/** The task board, playbooks and vocabulary work (Kriya One only). */
export const workEnabled = () => localWork();
/** The browser vault and one-time codes (Kriya One's own, onevault.ts). */
export const vaultEnabled = () => process.env.KRIYA_MODE === 'one';

export async function workApi(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', p: string, payload?: unknown, _timeoutMs = 15_000): Promise<any> {
  const copy = payload === undefined ? undefined : structuredClone(payload);
  if (vaultEnabled()) {
    const v = await import('./onevault.ts');
    if (v.handles(p)) return v.local(method, p, copy);
  }
  if (localWork()) return (await import('./onework.ts')).call(method, p, copy, 'agent');
  throw new WorkError('this works in Kriya One only (KRIYA_MODE=one)', 409);
}

/** The vault and one-time codes paragraphs: the launchpad's, or Kriya One's own (`where`: its settings). */
const vaultText = (where: string, codes: string) => `**Vault.** The user keeps logins and confidential details (an Income Tax login: PAN, password) in ${where}'s
vault. In the web browser, \`browser_list_secrets\` shows the entry names and field labels, and
\`browser_fill_secret({entry, field, target})\` types a value into the page without you ever seeing it (only on the
entry's sites; the first use in your session asks the user). To check what a page shows against the vault (a
portal's secure access message before you type the password, an account name), use
\`browser_check_secret({entry, field, target})\` (the text at that place on the page) or
\`browser_check_secret({entry, field, text})\` (the text you read there): case and spaces are ignored and it answers
only "matches" or "doesn't match", with the same site rule, approval and log; you get only a few checks per field and
session, so never use it to guess. If it doesn't match, stop and tell the user. A site's HTTP login (a username and
password prompt) and an expired session in the middle of a task are logged in again from the site's entry by the
browser itself (same approval); \`browser_unlock_pdf({path, entry, field})\` opens a password-protected PDF (a
statement, Form 16) with a vault field such as the date of birth as its password, into an unlocked copy. Never ask the
user to tell you a password the vault has, and never try to read a filled field back.

**One-time codes and hand-offs.** For "enter the code we sent you", try \`browser_fill_otp({source: "email" | "sms" |
"totp", entry?})\`: it types the code where the user allowed it (${codes})
and tells you only who it came from. When it is refused, nothing arrives, or the page needs a human (a CAPTCHA, an
"is this you?" check), call \`browser_handoff({reason})\` and end your turn: the user is notified on their phone and
panels, takes over in the live view, and \`[browser handoff done · <session>]\` arrives in your inbox when they hand
back (look at the page, then carry on). Never ask the user to type a code into the chat.

`;

/**
 * The task board, vocabulary and vault part of the master's CLAUDE.md (Kriya One: its own board, onework.ts, and its
 * own vault, onevault.ts). Empty outside Kriya One.
 */
export function workSection(setup: { vault: number; otp: boolean; cards: number } | null = null): string {
  if (!localWork()) return '';
  return `${oneWorkSection(setup ? setup.cards > 0 : true)}${oneVaultSection(setup ? setup.vault > 0 || setup.otp : true)}`;
}

/** The whole vault how-to (reference/vault.md). */
export function vaultReference(): string {
  return vaultEnabled() ? `## Vault and one-time codes\n\n${vaultText('Kriya One', ONE_CODES)}` : '';
}

const ONE_CODES = 'Kriya One settings → One-time codes: email and authenticator codes, off by default; SMS is not in Kriya One yet';

/** The rules that hold with or without entries: never a password or a code through the chat; hand-offs. */
const NEVER_TYPED = `Never ask the user to tell you a password or a code in the chat, never type one they wrote there, and never read a
filled field back. A CAPTCHA or an "is this you?" check: \`browser_handoff({reason})\` and end your turn (the user takes
over in the live view; \`[browser handoff done · <session>]\` arrives when they hand back).`;

/** Kriya One's vault section (N17): the tools when there are entries or one-time codes, else the rules only. */
function oneVaultSection(used: boolean): string {
  if (!used)
    return `## Vault

The vault (Kriya One settings → Vault) is empty: when a site needs a login, ask the user to add an entry there (they
type the values there, not in the chat). ${NEVER_TYPED}

`;
  return `## Vault and one-time codes

The user keeps logins in Kriya One's vault. In the browser, \`browser_list_secrets\` shows entry names and field labels,
\`browser_fill_secret\` types a value without you seeing it (only on the entry's sites), \`browser_check_secret\` compares
what a page shows with it (only "matches" / "doesn't match"; a few tries: never guess), \`browser_fill_otp\` types a
one-time code where the user allowed it (${ONE_CODES}), \`browser_unlock_pdf\` opens a protected PDF. **Read
reference/vault.md before the first use in a session.** ${NEVER_TYPED}

`;
}

/** Kriya One: the user's own task board and vocabulary (onework.ts); the playbooks are in playbooksSection. */
function oneWorkSection(cards = true): string {
  if (!cards)
    return `## Task board and vocabulary

You and the user share a task board (Inbox, To do, Doing, Review, Done), empty so far: \`task_create\`, \`task_list\`,
\`task_board_show\` (the canvas); use it for work that takes more than one sitting. **Vocabulary**: when a name keeps
being misheard, propose it with \`vocab_suggest({term, sounds_like})\`; several at once as one list,
\`vocab_suggest({words: [{term, sounds_like}, …]})\`: one approval (added only if the user approves).

`;
  return `## Your task board and vocabulary

**Task board.** You and the user share one task board (Inbox, To do, Doing, Review, Done), kept by you: \`my_inbox\`,
\`task_list\`, \`task_get\`, \`task_create\`, \`task_move\`, \`task_comment\`, \`task_assign\` (only "me", the user, or
nobody: there are no colleagues here); \`task_board_show\` puts it on the canvas, where the user drags cards between
columns. When the user assigns a card to themself on the board, it arrives in your inbox as \`[task t_… · assigned by
you]\`: that is the user handing you the task. Look at it (\`task_get\`), move it to Doing when you start, comment what
you did, then move it to Review (for the user to check) or Done. Put work that takes more than one sitting, or that
the user should see or pick up, on a card; automation workers can add cards too (task_create), and automations can
start on board events (a card moved, assigned, overdue). Links are files in /shared.

**Vocabulary.** Speech recognition uses the user's own words (Kriya One settings → Vocabulary). When a name keeps
being misheard, propose it with \`vocab_suggest({term, sounds_like})\`, or several in one list with
\`vocab_suggest({words: [{term, sounds_like}, …]})\` (one approval for all); added only if the user approves.

`;
}
