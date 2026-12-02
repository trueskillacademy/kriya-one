// Which test files a change touches (scripts/test.mjs --changed, `npm run test:changed`).
// A test file is picked when a changed path is
//   - the test file itself,
//   - in its import closure: its relative imports, followed through every module they import, plus the files it names
//     in path.join(..., 'server', 'main.ts')-style literals (the servers and fakes it spawns), followed the same way,
//   - under web/ and the file drives Chromium against that server (with the map of a coverage
//     run, node_modules/.cache/kriya-test/touch-map.json: only the browser tests that loaded that file),
//   - in the same tools/<slug>/ folder, or in the folder of a tool the test names ('music-player' in its UPA_TOOLS),
//   - one that every test depends on (package.json, the lock file, a tsconfig, scripts/test.mjs).
// Docs and other files no test reaches pick nothing; the caller lists them.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CODE = /\.(ts|mjs|js|cjs|sh)$/;
const EVERYTHING = new Set(['package.json', 'package-lock.json', 'tsconfig.json', 'scripts/test.mjs', 'scripts/test-select.mjs']);

function git(repo, args) {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.split('\n').filter(Boolean) : null;
}

/** Changed paths (repo-relative) since the merge base with `ref`, plus staged, unstaged and untracked files. */
export function changedPaths(repo, ref) {
  const refs = ref ? [ref] : ['main', 'origin/main'];
  let base = null;
  for (const r of refs) {
    const b = git(repo, ['merge-base', r, 'HEAD']);
    if (b?.length) {
      base = b[0];
      break;
    }
  }
  if (!base) throw new Error(`no merge base with ${refs.join(' or ')}`);
  const out = new Set([...(git(repo, ['diff', '--name-only', base]) ?? []), ...(git(repo, ['ls-files', '--others', '--exclude-standard']) ?? [])]);
  return { base, paths: [...out].sort() };
}

const IMPORT = /(?:^|[^\w.])(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|(?:^|[^\w.])import\s*\(\s*['"]([^'"]+)['"]\s*\)|(?:^|[^\w.])import\s+['"]([^'"]+)['"]/gm;
// path.join(BASE, 'a', 'b.ts') / path.resolve(...): the string pieces, in order.
const JOIN = /path\.(?:join|resolve)\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g;
const STR = /'([^'\\\n]*)'|"([^"\\\n]*)"/g;

function resolveImport(from, spec) {
  if (!spec.startsWith('.')) return null;
  const p = path.resolve(path.dirname(from), spec);
  for (const c of [p, `${p}.ts`, `${p}.mjs`, `${p}.js`, path.join(p, 'index.ts'), path.join(p, 'index.mjs')]) if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  return null;
}

function namedFiles(repo, file, src) {
  const out = [];
  for (const m of src.matchAll(JOIN)) {
    const parts = [...m[1].matchAll(STR)].map((s) => s[1] ?? s[2]);
    const rel = parts.join('/');
    if (!CODE.test(rel)) continue;
    // Relative to the file's folder (path.join(HERE, '..', 'server', 'main.ts')), else to the nearest folder above it
    const bases = [];
    for (let d = path.dirname(file); d.startsWith(repo); d = path.dirname(d)) bases.push(d);
    for (const base of bases) {
      const c = path.resolve(base, rel);
      if (c.startsWith(repo + path.sep) && fs.existsSync(c) && fs.statSync(c).isFile()) {
        out.push(c);
        break;
      }
    }
  }
  return out;
}

/** Every file `file` reaches through imports and named spawn targets. */
export function closure(repo, file, cache = new Map()) {
  const seen = new Set();
  const todo = [file];
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    let deps = cache.get(f);
    if (!deps) {
      let src = '';
      try {
        src = fs.readFileSync(f, 'utf8');
      } catch {
        /* unreadable: no deps */
      }
      deps = [];
      if (/\.(ts|mjs|js|cjs)$/.test(f)) {
        for (const m of src.matchAll(IMPORT)) {
          const r = resolveImport(f, m[1] ?? m[2] ?? m[3]);
          if (r) deps.push(r);
        }
        deps.push(...namedFiles(repo, f, src));
      }
      cache.set(f, deps);
    }
    todo.push(...deps.filter((d) => !d.includes(`${path.sep}node_modules${path.sep}`)));
  }
  return seen;
}

/**
 * Pick the jobs (from scripts/test.mjs: { file, kind }) that `changed` (repo-relative paths) touch.
 * Returns { picked: Map<job, reason>, uncovered: string[] }.
 */
export function select(repo, jobs, changed, touch = null) {
  // touch: { tests: { <test file>: [source files it ran] } } from the last full coverage run (scripts/coverage.mjs).
  // For a changed web file that run knows, only the browser tests that loaded it are picked; a file or a test the
  // map doesn't know falls back to "every browser test of that UI".
  const known = touch?.tests ?? null;
  const mapped = new Set(known ? Object.values(known).flat() : []);
  const picked = new Map();
  const covered = new Set();
  const cache = new Map();
  const all = changed.find((c) => EVERYTHING.has(c));
  // A test outside tools/ that runs a tool names its slug: in UPA_TOOLS, canvas_open_tool, a path under tools/<slug>.
  const sources = new Map();
  const usesTool = (file, slug) => {
    if (!slug) return false;
    if (!sources.has(file)) sources.set(file, fs.readFileSync(file, 'utf8'));
    return new RegExp(`['"\`/,]${slug}['"\`/,]`).test(sources.get(file));
  };
  for (const j of jobs) {
    const rel = path.relative(repo, j.file);
    if (all) {
      picked.set(j, `${all} (every test depends on it)`);
      continue;
    }
    const reach = closure(repo, j.file, cache);
    const tool = rel.match(/^tools\/([^/]+)\//)?.[1];
    for (const c of changed) {
      const abs = path.join(repo, c);
      let why = null;
      if (c === rel) why = 'the test itself';
      else if (reach.has(abs)) why = c;
      else if (tool && c.startsWith(`tools/${tool}/`)) why = `${c} (same tool)`;
      else if (usesTool(j.file, c.match(/^tools\/([^/]+)\//)?.[1])) why = `${c} (a tool this test names)`;
      else if (j.kind === 'browser' && known?.[rel] && mapped.has(c) && /^web\/.*\.m?js$/.test(c)) why = known[rel].includes(c) ? `${c} (this test loaded it in the last coverage run)` : null;
      else if (j.kind === 'browser' && c.startsWith('web/') && !tool) why = `${c} (the agent UI)`;
      if (why) {
        covered.add(c);
        if (!picked.has(j)) picked.set(j, why);
      }
    }
  }
  if (all) changed.forEach((c) => covered.add(c));
  return { picked, uncovered: changed.filter((c) => !covered.has(c)) };
}
