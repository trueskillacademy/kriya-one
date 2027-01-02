import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// L13: non-destructively ensures ~/.claude.json (or
// $CLAUDE_CONFIG_DIR/.claude.json) has `hasCompletedOnboarding: true` and trusts the given folders so Claude Code
// never blocks on first-run onboarding/theme/trust dialogs in native mode. Never touches credentials or tokens.

export interface SeedClaudeOptions {
  /** Override the directory holding `.claude.json` (defaults to CLAUDE_CONFIG_DIR or user home). */
  configDir?: string;
  /** Optional theme to seed only if none is set yet (e.g. 'dark' for isolated local Claude homes). */
  theme?: string;
  env?: NodeJS.ProcessEnv;
}

/** A folder as Claude Code spells it in .claude.json: on Windows with forward slashes. */
export const claudeFolderName = (folder: string, platform: NodeJS.Platform = process.platform): string => (platform === 'win32' ? folder.replace(/\\/g, '/') : folder);

/** The folder's names Claude Code may look for: as written and, behind a link (/tmp on a Mac, a folder on another disk), the real one. */
function namesOf(folder: string): string[] {
  const written = path.resolve(folder);
  try {
    return [...new Set([written, fs.realpathSync(written)])];
  } catch {
    return [written]; // not there yet
  }
}

export function claudeStateFile(opts: SeedClaudeOptions = {}): string {
  const env = opts.env ?? process.env;
  const dir = opts.configDir || env.CLAUDE_CONFIG_DIR || (process.platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME) || os.homedir();
  return path.join(dir, '.claude.json');
}

/**
 * Pre-seed Claude Code onboarding & trusted folders non-destructively.
 * Leaves malformed existing JSON untouched rather than overwriting user state.
 */
export function seedClaudeOnboarding(
  folders: string[],
  opts: SeedClaudeOptions = {},
): { file: string; changed: boolean } {
  const file = claudeStateFile(opts);
  fs.mkdirSync(path.dirname(file), { recursive: true });

  let current: Record<string, any> = {};
  try {
    const raw = fs.readFileSync(file, 'utf8');
    if (raw.trim()) {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { file, changed: false };
      }
      current = parsed;
    }
  } catch (e: any) {
    if (e?.code !== 'ENOENT') {
      return { file, changed: false };
    }
  }

  const projects: Record<string, any> = current.projects && typeof current.projects === 'object' && !Array.isArray(current.projects)
    ? { ...current.projects }
    : {};

  let changed = current.hasCompletedOnboarding !== true;
  if (opts.theme && !current.theme) {
    changed = true;
  }

  for (const resolved of folders.filter(Boolean).flatMap(namesOf).map((f) => claudeFolderName(f))) {
    if (projects[resolved]?.hasTrustDialogAccepted === true) continue;
    projects[resolved] = { ...(projects[resolved] && typeof projects[resolved] === 'object' ? projects[resolved] : {}), hasTrustDialogAccepted: true };
    changed = true;
  }

  if (!changed) return { file, changed: false };

  const next: Record<string, any> = {
    ...current,
    hasCompletedOnboarding: true,
    ...(opts.theme && !current.theme ? { theme: opts.theme } : {}),
    projects,
  };
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
  return { file, changed: true };
}
