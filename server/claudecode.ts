import { execFile } from 'node:child_process';
import os from 'node:os';
import { defaultSystemPath } from './runtime.ts';

// The Claude Code version Kriya is built and tested against (item 82). The ONE place it is set: CI installs it
// (.github/workflows/ci.yml reads it here, checked by test/claudecode.test.ts), server/engineinstall.ts installs it on
// first use, and Kriya
// One compares the joined machines' own Claude Code with it (Kriya Host machines run their owner's `claude`; Kriya never
// installs it there).
export const CLAUDE_CODE_VERSION = '2.1.322';

/** "2.1.322 (Claude Code)" → "2.1.322"; null when there is no version in it. */
export function parseVersion(out: unknown): string | null {
  // "2.1.302 (Claude Code)", "codex-cli 0.166.0", "opencode v2.4.4" (no word boundary after the v).
  return /(?<![\w.])v?(\d+\.\d+\.\d+)(?![\d.])/.exec(String(out ?? ''))?.[1] ?? null;
}

/** -1, 0 or 1, like a sort comparator; versions are a.b.c. */
export function compareVersions(a: string, b: string): number {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0) ? -1 : 1;
  return 0;
}

/** What a machine's Claude Code is next to the pinned one: '' (same or newer, or unknown) or a short note. */
export function versionNote(found: string | null | undefined, fix = 'update it there (claude update)'): string {
  if (!found) return '';
  return compareVersions(found, CLAUDE_CODE_VERSION) < 0 ? `older than ${CLAUDE_CODE_VERSION}, the version Kriya is tested with: ${fix}` : '';
}

let cached: { bin: string; at: number; version: string | null } | null = null;
/** The installed Claude Code's version (`<bin> --version`), looked up once an hour; null when it doesn't answer. */
export async function installedVersion(bin = 'claude', now = Date.now()): Promise<string | null> {
  if (cached && cached.bin === bin && now - cached.at < 3600_000) return cached.version;
  const version = await new Promise<string | null>((resolve) =>
    // SEC-PATH: as the session user (Claude Code is theirs: in the container, in their own ~/.npm-global).
    ((c) => execFile(c.file, c.args, { timeout: 10_000, env: c.env, windowsHide: true }, (err, stdout) => resolve(err ? null : parseVersion(stdout))))(
      { file: bin, args: ['--version'], env: { PATH: defaultSystemPath(), HOME: process.env.HOME ?? process.env.USERPROFILE ?? os.tmpdir(), DISABLE_AUTOUPDATER: '1' } },
    ),
  );
  cached = { bin, at: now, version };
  return version;
}

/**
 * A path as one word of a hook command on Windows. Claude Code runs the hooks in Git Bash, and on a PC without it in
 * PowerShell, where a command that starts with a quoted path is a string and not a call (the turn's end was never seen):
 * forward slashes, and only what needs it in quotes, inside the word, which both read the same way. (PowerShell takes the
 * typographic apostrophes for quotes too.)
 */
export const winHookWord = (p: string) => p.replace(/\\/g, '/').replace(/['‘’‚‛]+|[^A-Za-z0-9_/:.~'‘’‚‛-]+/g, (m) => (/['‘’‚‛]/.test(m) ? `"${m}"` : `'${m}'`));

/** Claude Code's tools (or rules for them) with its PowerShell tool beside Bash: the only shell it has on Windows without Git for Windows. */
export const withPowerShell = (tools: string[]) => tools.flatMap((t) => (t === 'Bash' || t.startsWith('Bash(') ? [t, `PowerShell${t.slice(4)}`] : [t]));
