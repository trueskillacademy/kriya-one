import fs from 'node:fs';
import path from 'node:path';
import { paths } from './config.ts';
import { NEVER_PASSED } from './safeenv.ts';

// Settings → Secrets → "Commands may use this" (SEC1, 0.4.12): which of the user's own secrets (secrets.json, e.g.
// GH_TOKEN for `git push`) reach the commands the assistant runs in the command jail. Every secret reaches the engines
// and tools as before; the jail clears them for commands unless switched on here. Off for every secret until the user
// turns it on, in the panel only (POST /api/one/secrets/commands, never an agent verb). Both files are the server's
// own (.one, upa 0700, files 0600): nothing the agent user runs can read or change the choice.

const dir = () => path.join(paths.home, '.one');
const file = () => path.join(dir(), 'secrets-commands.json');
const PLATFORM = /^(UPA_|LP_|CLAUDE_|KRIYA_)/;

function own<T>(f: string): T | null {
  try {
    const st = fs.lstatSync(f);
    if (!st.isFile() || st.uid !== process.getuid?.()) return null;
    return JSON.parse(fs.readFileSync(f, 'utf8')) as T;
  } catch {
    return null;
  }
}

const savedSecrets = () => Object.keys(own<Record<string, unknown>>(path.join(dir(), 'secrets.json')) ?? {});
/** S13: the names of the user's saved secrets (scrubbed from guarded commands unless passed on). */
export const savedSecretNames = (): string[] => savedSecrets();
const passable = (n: string) => !PLATFORM.test(n) && !NEVER_PASSED.has(n);

/** The secrets the user lets commands use: switched on and still saved. */
export function commandSecrets(): string[] {
  const on = own<unknown>(file());
  const saved = new Set(savedSecrets());
  return Array.isArray(on) ? [...new Set(on.filter((n): n is string => typeof n === 'string' && saved.has(n) && passable(n)))].sort() : [];
}

/** The switch, from the panel. */
export function setCommandSecret(name: unknown, on: unknown): string[] {
  const n = String(name ?? '');
  if (!passable(n) || !savedSecrets().includes(n)) throw new Error(`no secret ${n || '(none)'} to pass on`);
  const next = new Set(commandSecrets());
  if (on === true) next.add(n);
  else next.delete(n);
  const list = [...next].sort();
  fs.mkdirSync(dir(), { recursive: true, mode: 0o700 });
  const tmp = `${file()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list) + '\n', { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file());
  return list;
}
