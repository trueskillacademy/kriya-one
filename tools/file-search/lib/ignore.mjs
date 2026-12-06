// .gitignore / .kriyaignore for file search (0.4.14, FS1): the usual gitignore patterns, read from each folder as the
// walk enters it. A pattern with a slash (other than at its end) is anchored to the folder its file is in, else it
// matches a name at any depth; a trailing slash matches folders only; `!` brings back what an earlier pattern left
// out (the last matching pattern wins, the deeper file after the shallower one); `*`, `?`, `[…]` and `**` as in git.
// As in git, a folder left out takes everything in it along.
import fs from 'node:fs';
import path from 'node:path';

export const IGNORE_FILES = ['.gitignore', '.kriyaignore'];

function globToRe(g) {
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        // `**/` any folders (or none), `/**` everything inside, `**` alone everything.
        const slash = g[i + 2] === '/';
        re += slash ? '(?:.*/)?' : '.*';
        i += slash ? 2 : 1;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '[') {
      const end = g.indexOf(']', i + 2);
      if (end < 0) re += '\\[';
      else {
        let cls = g.slice(i + 1, end).replace(/\\/g, '\\\\');
        if (cls[0] === '!') cls = `^${cls.slice(1)}`;
        re += `[${cls}]`;
        i = end;
      }
    } else if (c === '\\' && i + 1 < g.length) re += `\\${g[++i]}`;
    else re += /[.+^${}()|\]\\/]/.test(c) ? `\\${c}` : c;
  }
  return re;
}

/** The rules of one ignore file's text: [{neg, dir, re}] (re matches a path relative to its folder, with `/`). */
export function parseIgnore(text) {
  const rules = [];
  for (let line of String(text).split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    line = line.replace(/(?<!\\)\s+$/, '');
    if (!line) continue;
    let neg = false;
    if (line.startsWith('!')) {
      neg = true;
      line = line.slice(1);
    } else if (line.startsWith('\\!') || line.startsWith('\\#')) line = line.slice(1);
    const dir = line.endsWith('/');
    if (dir) line = line.replace(/\/+$/, '');
    if (!line) continue;
    const anchored = line.includes('/');
    if (line.startsWith('/')) line = line.slice(1);
    const body = globToRe(line);
    rules.push({ neg, dir, re: new RegExp(anchored ? `^${body}$` : `(?:^|/)${body}$`) });
  }
  return rules;
}

/** The ignore rules of a folder (its .gitignore and .kriyaignore), or null when it has none. */
export function readIgnore(dir) {
  let rules = null;
  for (const f of IGNORE_FILES) {
    let text;
    try {
      const st = fs.statSync(path.join(dir, f));
      if (!st.isFile() || st.size > 256 * 1024) continue;
      text = fs.readFileSync(path.join(dir, f), 'utf8');
    } catch {
      continue;
    }
    rules = [...(rules ?? []), ...parseIgnore(text)];
  }
  return rules ? { base: dir, rules } : null;
}

/**
 * Whether `p` (absolute; `isDir` for a folder) is left out by these ignore sets ([{base, rules}], shallow first).
 * The last matching rule wins.
 */
export function ignored(sets, p, isDir) {
  let out = false;
  for (const s of sets) {
    if (!(p === s.base || p.startsWith(s.base + path.sep))) continue;
    const rel = path.relative(s.base, p).split(path.sep).join('/');
    if (!rel) continue;
    for (const r of s.rules) {
      if (r.dir && !isDir) continue;
      if (r.re.test(rel)) out = !r.neg;
    }
  }
  return out;
}
