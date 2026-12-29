#!/usr/bin/env node
// The panels' web code is plain ES modules with no build step, so nothing else checks its imports: this does.
// For every .js under web/ (not the bundled third-party code) it fails on
//   - an import of a file that doesn't exist ('/ui/x.js' is web/x.js; './x.js' is next to the importing file), and
//   - an import cycle (a → b → … → a): modules in a cycle run in an order nobody chose, and a `const` of one can be
//     read by the other before it exists.
// Only static imports make a cycle; a dynamic import('…') is checked for existing. Imports are found with a regular
// expression at the start of a statement, which is enough for this code (none are built from strings).
// `npm run lint` runs this. No dependencies.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = /^web\/(vendor|pdfview)\//; // bundled third-party code (the launchpad's own web/ is another app)
// Served by http.ts from outside web/: marked (node_modules) and xterm.js (the image's VS Code: server/devterm.ts).
const EXTERNAL = new Set(['/vendor/marked.js', '/vendor/xterm/xterm.mjs']);

const STATIC = /(?:^|[\n;])[ \t]*(?:import|export)\s+(?:[^'";]*?\sfrom\s*)?['"]([^'"\n]+)['"]/g;
const DYNAMIC = /\bimport\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g;

/** The import specifiers in a source: [{ spec, dynamic, line }]. */
export function importsOf(src) {
  const out = [];
  for (const [re, dynamic] of [[STATIC, false], [DYNAMIC, true]]) {
    for (const m of src.matchAll(re)) out.push({ spec: m[1], dynamic, line: src.slice(0, m.index + m[0].length).split('\n').length });
  }
  return out;
}

/** The repo path a specifier in `from` (a repo path under web/) points at; null for one that isn't a file of web/. */
export function resolve(spec, from) {
  if (EXTERNAL.has(spec) || /^[a-z][a-z0-9+.-]*:/i.test(spec)) return null;
  if (spec.startsWith('/ui/')) return path.posix.join('web', spec.slice(4).split(/[?#]/)[0]);
  if (spec.startsWith('./') || spec.startsWith('../')) return path.posix.join(path.posix.dirname(from), spec.split(/[?#]/)[0]);
  return undefined; // a bare name, or another absolute path: nothing in web/ is served there
}

/**
 * Check a set of files: { [repoPath]: source }. exists(repoPath) says whether a file outside the set is there.
 * → { missing: [{ file, line, spec, why }], cycles: [[a, b, …, a]] }.
 */
export function check(sources, exists = () => false) {
  const missing = [];
  const graph = new Map(); // file → the files it imports statically
  for (const [file, src] of Object.entries(sources)) {
    const edges = new Set();
    for (const { spec, dynamic, line } of importsOf(src)) {
      const to = resolve(spec, file);
      if (to === null) continue;
      if (to === undefined) missing.push({ file, line, spec, why: 'not a path the panel serves (use /ui/… or a relative path)' });
      else if (!(to in sources) && !exists(to)) missing.push({ file, line, spec, why: `${to} doesn't exist` });
      else if (!dynamic && to in sources) edges.add(to);
    }
    graph.set(file, [...edges]);
  }
  return { missing, cycles: cyclesOf(graph) };
}

/** One cycle per strongly connected group of more than one file (or a file that imports itself). */
function cyclesOf(graph) {
  let n = 0;
  const index = new Map(), low = new Map(), stack = [], onStack = new Set(), groups = [];
  const visit = (v) => {
    index.set(v, n);
    low.set(v, n++);
    stack.push(v);
    onStack.add(v);
    for (const w of graph.get(v) ?? []) {
      if (!index.has(w)) (visit(w), low.set(v, Math.min(low.get(v), low.get(w))));
      else if (onStack.has(w)) low.set(v, Math.min(low.get(v), index.get(w)));
    }
    if (low.get(v) !== index.get(v)) return;
    const group = [];
    let w;
    do {
      w = stack.pop();
      onStack.delete(w);
      group.push(w);
    } while (w !== v);
    if (group.length > 1 || graph.get(v).includes(v)) groups.push(group);
  };
  for (const v of graph.keys()) if (!index.has(v)) visit(v);
  // A path through each group, from its first file (by name) back to it.
  return groups.map((group) => {
    const inGroup = new Set(group);
    const start = [...group].sort()[0];
    const prev = new Map([[start, null]]);
    const queue = [start];
    while (queue.length) {
      const v = queue.shift();
      for (const w of graph.get(v)) {
        if (w === start) {
          const back = [start];
          for (let x = v; x !== null; x = prev.get(x)) back.push(x);
          return back.reverse();
        }
        if (inGroup.has(w) && !prev.has(w)) (prev.set(w, v), queue.push(w));
      }
    }
    return [start, start];
  });
}

const isMain = () => {
  if (!process.argv[1]) return false;
  try {
    const a = fs.realpathSync(process.argv[1]);
    const b = fs.realpathSync(fileURLToPath(import.meta.url));
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
};

if (isMain()) {
  const files = [...new Set(spawnSync('git', ['ls-files', '-co', '--exclude-standard', 'web/*.js', 'web/**/*.js'], { cwd: REPO, encoding: 'utf8' })
    .stdout.split('\n')
    .filter((f) => f && !SKIP.test(f) && fs.existsSync(path.join(REPO, f))))];
  const sources = Object.fromEntries(files.map((f) => [f, fs.readFileSync(path.join(REPO, f), 'utf8')]));
  const { missing, cycles } = check(sources, (f) => fs.existsSync(path.join(REPO, f)));
  for (const m of missing) process.stderr.write(`✖ ${m.file}:${m.line}: import '${m.spec}': ${m.why}\n`);
  for (const c of cycles) process.stderr.write(`✖ import cycle: ${c.join(' → ')}\n`);
  const bad = missing.length + cycles.length;
  console.log(`lint-imports: ${bad ? `${missing.length} missing import(s), ${cycles.length} cycle(s)` : 'no missing imports, no cycles'} in ${files.length} files`);
  process.exit(bad ? 1 : 0);
}
