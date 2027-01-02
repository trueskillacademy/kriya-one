import fs from 'node:fs';
import path from 'node:path';

// Does this shell command delete something? Companion's own session asks before each of its commands (session.ts
// PreToolUse, bin/upa-guard-hook.mjs, companion.ts checkCommand): deleting needs the user's click, except in Companion's
// own folder. It reads the command's text, so it holds an ordinary delete, also one written in an unusual way, and rather
// asks once too often. It can't see what a script or a program does by itself, a name put together while the command runs,
// or a file written over: there the worker's instructions are all there is.

const B = String.raw`(?:^|[\s;&|(){}\x60/=!$<>,\["'])`;
const E = String.raw`(?=$|[\s;&|(){}\x60<>,\]"'])`;
const word = (w: string, flags = '') => new RegExp(`${B}(?:${w})${E}`, flags);
const SIGNS = [
  word('rm|rmdir|unlink|shred|srm|trash|trash-put|rimraf|truncate'),
  /\s-delete\b/,
  /\bgit\b[^;&|\n]*\sclean\b/,
  /--(?:delete|del|remove-source-files)\b/,
  /\bmv\b[^;&|\n]*\/dev\/null/,
  // Python, Node, Perl, Ruby in one line
  /\bos\.(?:remove|unlink|rmdir|removedirs)\b|\brmtree\b|\.unlink\b|\bunlink(?:Sync)?\s*\(|\brm(?:dir)?Sync\b|\bfs(?:\.promises)?\.rm(?:dir)?\b|\bsend2trash\b|\bFileUtils\.rm|\bFile\.delete\b/,
];
// PowerShell too: its short names, a cmdlet with its module's name before it, emptying a file, and .NET's own Delete.
const WINDOWS = [word(String.raw`(?:[\w.]+\\)?(?:rm|rmdir|del|erase|rd|ri|remove-item|clc|clear-content|clear-recyclebin)`, 'i'), /(?:::|\.)delete\s*\(/i];
const REMOVERS = new Set(['rm', 'rmdir', 'unlink', 'shred', 'trash', 'trash-put']);

function deletes(s: string, platform: NodeJS.Platform) {
  const bare = s.replace(/\\\r?\n/g, ' ').replace(/["'\\]/g, ''); // r\m and 'rm' are rm
  const win = platform === 'win32' ? [s, bare, s.replace(/[`^"']/g, '')] : []; // Re`move-Item and d^el are what they say
  return [s, bare].some((t) => SIGNS.some((r) => r.test(t))) || win.some((t) => WINDOWS.some((r) => r.test(t)));
}

/** The command's parts as plain words; null when what it does can only be told by running it. */
function parts(s: string): string[][] | null {
  const out: string[][] = [[]];
  let w: string | null = null;
  let q = '';
  const end = () => (w !== null && out.at(-1)!.push(w), (w = null));
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (q) {
      if (c === q) q = '';
      else if (q === '"' && /[$`\\]/.test(c)) return null;
      else w += c;
    } else if (c === '"' || c === "'") (q = c), (w ??= '');
    else if (/[$`(){}\\~#!]/.test(c)) return null;
    else if (/[;&|\n]/.test(c)) end(), out.push([]);
    else if (/[\s<>]/.test(c)) end();
    else w = (w ?? '') + c;
  }
  if (q) return null;
  end();
  return out.filter((p) => p.length);
}

/** Where a path really is: through every link but its own last part (deleting a link leaves what it points to). */
function really(p: string): string {
  if (p.endsWith(path.sep)) return fs.existsSync(p) ? fs.realpathSync(p) : really(p.replace(/[/\\]+$/, ''));
  let dir = path.dirname(p);
  let rest = path.basename(p);
  while (!fs.existsSync(dir) && dir !== path.dirname(dir)) (rest = path.join(path.basename(dir), rest)), (dir = path.dirname(dir));
  return path.join(fs.realpathSync(dir), rest);
}

/** What the command names for deletion, whole paths; null when it can't be told. */
function targetsOf(command: string, cwd: string, platform: NodeJS.Platform): string[] | null {
  if (platform === 'win32') return null;
  const list = parts(command);
  if (!list || list.some((p) => ['cd', 'pushd', 'popd', 'eval', 'source', '.', 'ln'].includes(p[0]!))) return null;
  const out: string[] = [];
  for (const p of list) {
    if (!deletes(p.join(' '), platform)) continue;
    if (!REMOVERS.has(p[0]!.replace(/^(?:\/usr)?\/bin\//, ''))) return null;
    const dash = p.indexOf('--');
    const names = p.slice(1).filter((x, i) => (dash >= 0 && i + 1 > dash) || !x.startsWith('-'));
    for (const n of names) {
      if (n.split('/').includes('..') || /[*?[]/.test(path.dirname(n))) return null;
      out.push(really(path.isAbsolute(n) ? n : `${cwd}/${n}`));
    }
  }
  return out.length ? out : null;
}

/** null: it deletes nothing we can see. own: only in Companion's own folder (`own`), so no question is needed. */
export function deletion(command: string, o: { cwd: string; own: string; platform?: NodeJS.Platform }): { own: boolean; targets: string[] | null } | null {
  const platform = o.platform ?? process.platform;
  if (!deletes(command, platform)) return null;
  let targets: string[] | null = null;
  let own = false;
  try {
    targets = targetsOf(command, o.cwd, platform);
    const home = fs.realpathSync(o.own) + path.sep;
    own = !!targets?.every((t) => path.normalize(t).startsWith(home) && path.normalize(t) !== home);
  } catch {
    /* can't be told: ask */
  }
  return { own, targets };
}
