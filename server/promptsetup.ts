import { config, platformSecret } from './config.ts';
import * as local from './desktopdriver.ts';
import * as mailAccounts from './mailaccounts.ts';
import * as computer from './onecomputer.ts';
import { oneHostLink } from './onehostlink.ts';
import { pairedNames } from './onephones.ts';
import { entryNames, otpSettings } from './onevault.ts';
import { cardCount } from './onework.ts';
import { toolsFingerprint } from './progtools.ts';
import { getTool } from './tools.ts';

// What the master's instructions depend on (N17, docs/PROMPT.md): which parts of the setup exist, so CLAUDE.md /
// AGENTS.md carry a section or a tool only when it applies. Kriya One only: under a launchpad (multi) the agent can't
// know all of it without a network call, so everything is treated as there (setup() returns null), as before.
// Read on every turn (cheap: small files); `fingerprint` tells master.ts when to tell the running session.

export interface Setup {
  machines: string[];
  /** Machines with computer control on (Settings → Devices → Machines). */
  computer: string[];
  /** Phones paired and used at least once (the Kriya app or a phone bridge). */
  phones: string[];
  vault: number;
  otp: boolean;
  /** A mail account is set up (mailbox.ts, mailaccounts.ts). */
  mail: boolean;
  peers: string[];
  cards: number;
  tools?: string;
}

const safe = <T,>(f: () => T, fallback: T): T => {
  try {
    return f();
  } catch {
    return fallback;
  }
};

/** Kriya One's setup now, or null outside Kriya One (every section applies). */
export function setup(): Setup | null {
  if (config.mode !== 'one' || process.env.UPA_LAUNCHPAD_URL) return null;
  const machines = safe(() => (oneHostLink()?.machines() ?? []).filter((m) => !m.revokedAt), []);
  const entries = safe(entryNames, []);
  const otp = safe(otpSettings, null);
  const gmailHosts = ['gmail.com', 'google.com', 'mail.google.com'];
  const gmailEntry = entries.some((e) => /gmail|e-?mail|mail/i.test(e.name) && e.domains.some((d) => gmailHosts.some((h) => h === d || h.endsWith(`.${d}`))));
  return {
    machines: machines.map((m) => m.label || m.id),
    computer: [...(local.isOn() ? [local.LOCAL_LABEL] : []), ...machines.filter((m) => safe(() => computer.isOn(m.id), false)).map((m) => m.label || m.id)],
    phones: safe(pairedNames, []),
    vault: entries.length,
    otp: !!otp && (otp.email.on || otp.totp.on),
    mail: safe(mailAccounts.added, []).length > 0 || (!safe(mailAccounts.firstOff, false) && (gmailEntry || !!(platformSecret('UPA_IMAP_USER') && platformSecret('UPA_IMAP_PASSWORD')))),
    peers: [] as string[],
    cards: safe(cardCount, 0),
    tools: safe(toolsFingerprint, ''),
  };
}

const MAIL = { ok: (s: Setup) => s.mail, how: 'a mail account in Settings → Sign-ins → Email' };

/** Which tools need something set up first, and where the user does it (Kriya One). */
export const SETUP_TOOLS: Record<string, { ok: (s: Setup) => boolean; how: string }> = {
  'android-device': { ok: (s) => s.phones.length > 0, how: 'a phone paired in Settings → Devices → Phones' },
  desktop: { ok: (s) => s.computer.length > 0, how: 'Companion or Computer control set up in Settings → Devices → Machines' },
  mail: MAIL,
  gmail: MAIL, // its earlier name (MAIL1)
};

/** True when the tool applies to this setup (always outside Kriya One, and for tools that need nothing). */
export const toolApplies = (slug: string, s: Setup | null) => !s || !SETUP_TOOLS[slug] || (slug === 'mail' && getTool(slug)?.source === 'user') || SETUP_TOOLS[slug].ok(s);

/** The master's tool servers without those that aren't set up: no server, no names in the context. They come back when set up (the config changes, so the session restarts and continues before its next turn). */
export const appliedServers = <T,>(servers: Record<string, T>, s: Setup | null): Record<string, T> => Object.fromEntries(Object.entries(servers).filter(([slug]) => toolApplies(slug, s)));

/** A stable string of what the instructions depend on: a change means the running session should hear of it. */
export const fingerprint = (s: Setup | null) =>
  s ? JSON.stringify({ ...s, cards: s.cards > 0, vault: s.vault > 0 }) : '';

/** Plain lines for what changed between two setups ("a phone was paired (Pixel)"). */
export function changes(a: Setup | null, b: Setup | null): string[] {
  if (!a || !b) return [];
  const out: string[] = [];
  const diff = (x: string[], y: string[]) => ({ added: y.filter((v) => !x.includes(v)), removed: x.filter((v) => !y.includes(v)) });
  const list = (what: string, x: string[], y: string[], verbs: [string, string]) => {
    const d = diff(x, y);
    if (d.added.length) out.push(`${what} ${verbs[0]}: ${d.added.join(', ')}`);
    if (d.removed.length) out.push(`${what} ${verbs[1]}: ${d.removed.join(', ')}`);
  };
  list('machine', a.machines, b.machines, ['joined', 'removed']);
  list('computer control', a.computer, b.computer, ['turned on for', 'turned off for']);
  list('phone', a.phones, b.phones, ['paired', 'removed']);
  if (!a.vault !== !b.vault) out.push(b.vault ? 'the vault has entries now' : 'the vault is empty now');
  if (a.otp !== b.otp) out.push(`one-time codes ${b.otp ? 'turned on' : 'turned off'}`);
  if (a.mail !== b.mail) out.push(`Email ${b.mail ? 'set up' : 'no longer set up'}`);
  list('other agent', a.peers, b.peers, ['added', 'removed']);
  if (!a.cards !== !b.cards) out.push(b.cards ? 'the task board has cards now' : 'the task board is empty now');
  if (a.tools !== b.tools) out.push('programming tools on PATH changed');
  return out;
}
