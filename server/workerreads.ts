import fs from 'node:fs';
import path from 'node:path';
import { paths } from './config.ts';
import { findSecrets, prefs, SHIPPED_BUNDLED, skillFingerprint, skillNames } from './skills.ts';
import { listTools, readSecrets } from './tools.ts';

// GUARD-RELAX1 (b) · What of the master's how-tos (master/reference/) and of the skills (agent/skills/) a worker may
// READ. Briefs and tool notes point there, and workers got "No such file". The guard opens each entry by itself
// (engineguard.ts), never the two folders, so what is put there later or is not on this list stays closed:
//
// - the how-tos Kriya writes itself, by name; not a file the assistant put beside them;
// - the notes of the tools Kriya ships. The note of a tool the user added is in the user's words: only with the tool
//   (jail.ts userToolGrant);
// - a skill that is switched on: as Kriya ships it, or when every file in it could be checked and none holds a secret,
//   a number of an account or card, an email address or phone number, or state. A link in it leaves it out.
//
// Only for a normal worker (workers.ts spec): an untrusted one gets nothing of it.

/** Every how-to in master.ts referenceFiles, looked at: general text about Kriya, nothing of the user's. */
export const HOW_TOS = ['canvas.md', 'workers.md', 'memory.md', 'services.md', 'making-tools.md', 'housekeeping.md', 'watchdog.md', 'host-workers.md', 'vault.md', 'automations.md', 'skills.md', 'engines.md'];

const MAX_FILES = 200;
const MAX_BYTES = 256 * 1024; // as skills.ts checkSkill
const STATE = /^(state|data|\.env.*|\.git)$/i;
const PICTURE = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf)$/i;
const PERSONAL = /[\w.+-]+@(?!example\.)[\w-]+\.[a-z]{2,}|\+\d{1,3}[ -]?\d[\d -]{7,}\d/i;

/** `p` with the links of the folders above the agent's resolved; null when it or a folder below the agent's is a link. */
function unlinked(...rel: string[]): string | null {
  try {
    const p = path.join(fs.realpathSync(paths.home), ...rel);
    return fs.realpathSync(p) === p ? p : null;
  } catch {
    return null;
  }
}

function skillIsOpen(name: string, dir: string, secrets: string[]): boolean {
  const files: string[] = [];
  const walk = (d: string): boolean =>
    fs.readdirSync(d, { withFileTypes: true }).every((e) => {
      if (e.isDirectory()) return walk(path.join(d, e.name));
      return e.isFile() && files.push(path.join(d, e.name)) > 0; // a link, a socket: no
    });
  try {
    if (!walk(dir)) return false;
    if ((SHIPPED_BUNDLED[name] ?? []).includes(skillFingerprint(dir) ?? '')) return true;
    if (files.length > MAX_FILES) return false;
    return files.every((f) => {
      const rel = path.relative(dir, f);
      if (rel.split(path.sep).some((x) => STATE.test(x)) || fs.statSync(f).size > MAX_BYTES) return false;
      if (PICTURE.test(f)) return true;
      const text = fs.readFileSync(f, 'utf8');
      return !text.includes('\u0000') && !findSecrets(text).length && !PERSONAL.test(text) && !secrets.some((s) => text.includes(s));
    });
  } catch {
    return false;
  }
}

/** The files and skill folders the guard shows a worker, read only (real paths; what is not there is left out). */
export function workerReads(): string[] {
  const under = (abs: string) => path.relative(paths.home, abs);
  const reference = path.join(under(paths.master), 'reference');
  const notes = listTools().filter((t) => t.source === 'builtin' && !t.error).map((t) => path.join('tools', `${t.slug}.md`));
  const out = [...HOW_TOS, ...notes].map((f) => unlinked(reference, f)).filter((p): p is string => !!p && fs.statSync(p).isFile());
  const off = new Set(prefs().disabled);
  const secrets = Object.values(readSecrets()).filter((v) => v.length >= 8);
  for (const n of skillNames()) {
    const dir = off.has(n) ? null : unlinked(under(paths.skills), n);
    if (dir && skillIsOpen(n, dir, secrets)) out.push(dir);
  }
  return out;
}
