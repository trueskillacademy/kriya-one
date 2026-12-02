#!/usr/bin/env node
// Code coverage, server and browser, in one report (docs/COVERAGE.md). No dependencies: V8's own precise coverage.
//   node scripts/coverage.mjs run [test.mjs arguments]     (npm run coverage = run all)
//       runs scripts/test.mjs with coverage on, then writes the report. Its exit code is the test run's.
//   node scripts/coverage.mjs report <partial.json…>       merge partial results (CI: one per job) into the report
// Options: --out DIR (coverage/)   --partial FILE (also write the merged hits, for a later `report`)
//          --baseline FILE (docs/coverage-baseline.json): compare, and warn about drops (never fails)
//          --write-baseline (rewrite that file from this run)   --github (annotations + the job summary)
// How: every Node process of the run writes V8 coverage when it exits (NODE_V8_COVERAGE: the test files, and the
// servers they start, straight from the TypeScript sources: Node strips types in place, so offsets are the file's).
// In a browser test, scripts/coverage-hook.mjs records the same from Chromium for each page (Playwright's
// page.coverage). A line counts as covered when any code on it ran; comment and blank lines don't count.
// Out: <out>/index.html (areas, then per-file tables, least covered first; each file opens with its lines marked),
// <out>/coverage-summary.json. Not measured: Kriya Host (Go: `go test -cover`), service and audio workers, code that
// only runs inside the agent sessions' scrubbed environment (tool MCP servers started by the server).
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = fs.realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
const argv = process.argv.slice(2);
const mode = argv.shift();
const opt = { out: path.join(REPO, 'coverage'), partial: '', baseline: path.join(REPO, 'docs', 'coverage-baseline.json'), writeBaseline: false, github: !!process.env.GITHUB_ACTIONS, rest: [] };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--out') opt.out = path.resolve(argv[++i]);
  else if (a === '--partial') opt.partial = path.resolve(argv[++i]);
  else if (a === '--baseline') (opt.baseline = path.resolve(argv[++i])), (opt.baselineSet = true);
  else if (a === '--write-baseline') opt.writeBaseline = true;
  else if (a === '--github') opt.github = true;
  else opt.rest.push(a);
}
// A run that writes a partial (a CI job's share: one browser shard, or unit + tools) covers only part of the code:
// against the whole suite's baseline every area "dropped" (CI 0.4.6 warned 10 times per job). The coverage job compares
// the merged result; a partial run compares only when --baseline is given.
const partialRun = mode === 'run' && !!opt.partial;
if (partialRun && !opt.baselineSet && !opt.writeBaseline) opt.baseline = '';
if (!['run', 'report'].includes(mode)) {
  console.error('usage: node scripts/coverage.mjs run [test.mjs arguments] | report <partial.json…>  [--out DIR] [--partial FILE] [--baseline FILE] [--write-baseline] [--github]');
  process.exit(2);
}

// ---------------------------------------------------------------- what is measured

/** The areas of the report, in order: [name, what it is, a test for a repo path]. */
// (bootguard.js runs inlined into the page HTML, never as a script file of its own: like sw.js and the worklets, its
// code can't be matched to a served file; test/bootguard-browser.test.ts drives it.)
const AREAS = [
  ['server', 'the agent server', (f) => /^server\/.*\.ts$/.test(f)],
  ['web', 'the panel and Settings (browser)', (f) => /^web\/.*\.m?js$/.test(f) && !/^web\/(vendor|pdfview)\/|^web\/(qrcode\.mjs|sw\.js|rec-worklet\.js|voiceworker\.js|kit\/bootguard\.js)$/.test(f)],
  ['tools', 'the tools’ MCP servers, libraries and apps', (f) => /^tools\/[^/]+\/.*\.m?js$/.test(f) && !/\/(test|node_modules|vendor)\//.test(f) && !/\.min\./.test(f)],
];
const areaOf = (f) => AREAS.find(([, , test]) => test(f))?.[0] ?? null;
const sources = () =>
  spawnSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: REPO, encoding: 'utf8', maxBuffer: 1 << 28 }).stdout.split('\n').filter((f) => f && areaOf(f) && fs.existsSync(path.join(REPO, f)));

// ---------------------------------------------------------------- merging V8 coverage

/** Per file: the source, which characters some process ran (hit) or at least loaded (seen), and its functions. */
const files = new Map();
const byHash = new Map(); // sha1 of a browser-served file → its repo path
function entry(rel) {
  let e = files.get(rel);
  if (!e) {
    const src = fs.readFileSync(path.join(REPO, rel), 'utf8');
    e = { src, hit: new Uint8Array(src.length), seen: new Uint8Array(src.length), fns: new Map() };
    files.set(rel, e);
  }
  return e;
}
function init() {
  for (const f of sources()) {
    const e = entry(f);
    if (/^(web|tools)\//.test(f)) byHash.set(createHash('sha1').update(e.src).digest('hex'), f);
  }
}

/** One script's V8 function coverage painted onto the file: inner ranges over outer ones. */
function paint(rel, functions) {
  const e = entry(rel);
  const len = e.src.length;
  const ranges = [];
  for (const fn of functions) {
    fn.ranges.forEach((r, i) => ranges.push(r));
    const top = fn.ranges[0];
    if (top && !(top.startOffset === 0 && top.endOffset >= len)) {
      const k = `${top.startOffset}:${top.endOffset}`;
      const old = e.fns.get(k);
      e.fns.set(k, { name: fn.functionName || old?.name || '', hit: (old?.hit ?? false) || top.count > 0 });
    }
  }
  ranges.sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
  // The last word on a character is its innermost range: paint in order, into a scratch copy, then merge.
  const scratch = new Int8Array(len).fill(-1);
  for (const r of ranges) scratch.fill(r.count > 0 ? 1 : 0, Math.max(0, r.startOffset), Math.min(len, r.endOffset));
  for (let i = 0; i < len; i++) {
    if (scratch[i] < 0) continue;
    e.seen[i] = 1;
    if (scratch[i] > 0) e.hit[i] = 1;
  }
}

let rawFiles = 0;
let skippedChanged = 0;
const touched = new Map(); // the runner's file number → the source files its processes and pages ran
function consume(file, sub = '') {
  let j;
  try {
    j = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return false; // still being written, or cut short by a kill
  }
  rawFiles++;
  for (const s of j.result ?? []) {
    let rel = null;
    if (s.hash) rel = byHash.get(s.hash) ?? null;
    else if (s.url?.startsWith('file://')) {
      let p;
      try {
        p = fs.realpathSync(fileURLToPath(s.url));
      } catch {
        continue;
      }
      if (p.startsWith(REPO + path.sep) && !p.includes(`${path.sep}node_modules${path.sep}`)) rel = path.relative(REPO, p).split(path.sep).join('/');
    }
    if (!rel) {
      if (s.hash && /\/ui\/|\/app\//.test(s.url ?? '')) skippedChanged++;
      continue;
    }
    if (!areaOf(rel)) continue;
    paint(rel, s.functions ?? []);
    // Ran, not only loaded: some function of the file was called (the module's own top level doesn't count for .ts
    // and .mjs, which every importer loads).
    if (sub && (s.functions ?? []).some((fn) => fn.ranges[0]?.count > 0 && fn.functionName)) (touched.get(sub) ?? touched.set(sub, new Set()).get(sub)).add(rel);
  }
  return true;
}

// ---------------------------------------------------------------- lines

/** Which lines hold code (not blank, not only a comment), as a Uint8Array indexed by line (0-based). */
function codeLines(src) {
  const lines = src.split('\n');
  const code = new Uint8Array(lines.length);
  let block = false;
  lines.forEach((l, i) => {
    let t = l.trim();
    if (block) {
      const k = t.indexOf('*/');
      if (k < 0) return;
      block = false;
      t = t.slice(k + 2).trim();
    }
    while (t.startsWith('/*')) {
      const k = t.indexOf('*/', 2);
      if (k < 0) return void (block = true);
      t = t.slice(k + 2).trim();
    }
    if (t && !t.startsWith('//')) code[i] = 1;
  });
  return code;
}

/** A file's result: coverable lines, covered ones, the uncovered line numbers, functions. */
function measure(e) {
  const code = codeLines(e.src);
  const covered = new Uint8Array(code.length);
  let line = 0;
  let any = false;
  for (let i = 0; i <= e.src.length; i++) {
    const ch = e.src.charCodeAt(i);
    if (i === e.src.length || ch === 10) {
      if (any) covered[line] = 1;
      line++;
      any = false;
    } else if (e.hit[i] && ch !== 32 && ch !== 9 && ch !== 13) any = true;
  }
  const hitLines = [];
  let total = 0;
  for (let i = 0; i < code.length; i++) {
    if (!code[i]) continue;
    total++;
    if (covered[i]) hitLines.push(i + 1);
  }
  const fns = [...e.fns.values()];
  return { lines: { total, covered: hitLines.length }, functions: { total: fns.length, covered: fns.filter((f) => f.hit).length }, hitLines, loaded: e.seen.some((x) => x) };
}

// ---------------------------------------------------------------- partial results (one per CI job)

const toPartial = () => {
  const out = {};
  for (const [rel, e] of files) {
    const m = measure(e);
    out[rel] = { h: createHash('sha1').update(e.src).digest('hex').slice(0, 12), l: m.hitLines, f: [...e.fns].filter(([, f]) => f.hit).map(([k]) => k), a: [...e.fns].map(([k]) => k), loaded: m.loaded };
  }
  return { version: 1, files: out };
};

/** Merged results by file, from partials: { lines, functions, hitLines, loaded }. */
function mergePartials(list) {
  const res = new Map();
  for (const f of sources()) {
    const src = fs.readFileSync(path.join(REPO, f), 'utf8');
    res.set(f, { src, h: createHash('sha1').update(src).digest('hex').slice(0, 12), hit: new Set(), fnAll: new Set(), fnHit: new Set(), loaded: false });
  }
  let stale = 0;
  for (const p of list) {
    for (const [rel, v] of Object.entries(p.files)) {
      const r = res.get(rel);
      if (!r) continue;
      if (r.h !== v.h) {
        stale++;
        continue; // measured on another version of the file
      }
      for (const n of v.l) r.hit.add(n);
      for (const k of v.a) r.fnAll.add(k);
      for (const k of v.f) r.fnHit.add(k);
      r.loaded ||= v.loaded;
    }
  }
  if (stale) console.warn(`coverage: ${stale} file result(s) left out: measured on a different version of the file`);
  const out = new Map();
  for (const [rel, r] of res) {
    const code = codeLines(r.src);
    let total = 0;
    const hitLines = [];
    for (let i = 0; i < code.length; i++) {
      if (!code[i]) continue;
      total++;
      if (r.hit.has(i + 1)) hitLines.push(i + 1);
    }
    out.set(rel, { src: r.src, lines: { total, covered: hitLines.length }, functions: { total: r.fnAll.size, covered: r.fnHit.size }, hitLines, loaded: r.loaded });
  }
  return out;
}

// ---------------------------------------------------------------- the report

const pct = (c, t) => (t ? Math.round((c / t) * 1000) / 10 : 100);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function report(results) {
  const rows = [...results].map(([file, r]) => ({ file, area: areaOf(file), lines: r.lines, functions: r.functions, pct: pct(r.lines.covered, r.lines.total), uncovered: r.lines.total - r.lines.covered, loaded: r.loaded }));
  const sum = (rs) => rs.reduce((a, r) => ({ lt: a.lt + r.lines.total, lc: a.lc + r.lines.covered, ft: a.ft + r.functions.total, fc: a.fc + r.functions.covered }), { lt: 0, lc: 0, ft: 0, fc: 0 });
  const tot = (rs) => {
    const s = sum(rs);
    return { files: rs.length, lines: { total: s.lt, covered: s.lc, pct: pct(s.lc, s.lt) }, functions: { total: s.ft, covered: s.fc, pct: pct(s.fc, s.ft) }, neverLoaded: rs.filter((r) => !r.loaded).length };
  };
  const commit = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).stdout.trim();
  const summary = {
    generated: new Date().toISOString(),
    commit,
    total: tot(rows),
    areas: Object.fromEntries(AREAS.map(([a]) => [a, tot(rows.filter((r) => r.area === a))])),
    files: Object.fromEntries(rows.sort((a, b) => a.file.localeCompare(b.file)).map((r) => [r.file, { lines: { ...r.lines, pct: r.pct }, functions: r.functions, loaded: r.loaded }])),
  };
  const least = (rs) => [...rs].sort((a, b) => a.pct - b.pct || b.uncovered - a.uncovered);
  summary.leastCovered = least(rows.filter((r) => r.lines.total >= 30)).slice(0, 25).map((r) => ({ file: r.file, pct: r.pct, uncovered: r.uncovered, lines: r.lines.total }));

  fs.rmSync(path.join(opt.out, 'files'), { recursive: true, force: true });
  fs.mkdirSync(path.join(opt.out, 'files'), { recursive: true });
  fs.writeFileSync(path.join(opt.out, 'coverage-summary.json'), JSON.stringify(summary, null, 1));

  const CSS = `
  :root { color-scheme: light dark; --bg: #f6f8fc; --card: #fff; --ink: #0b1433; --muted: #5b6478; --line: #d5dbea; --ok: #16784f; --warn: #b7791f; --bad: #c8323b; --okbg: #e6f3ec; --badbg: #fbeaeb; --mono: "IBM Plex Mono", ui-monospace, Menlo, Consolas, monospace; }
  @media (prefers-color-scheme: dark) { :root { --bg: #08090c; --card: #12141a; --ink: #e8ebf5; --muted: #a0a8bd; --line: #2a2f3c; --ok: #3fbf87; --warn: #e0a53a; --bad: #f0707a; --okbg: #0f2a1e; --badbg: #3a1418; } }
  * { box-sizing: border-box; } body { margin: 0; background: var(--bg); color: var(--ink); font: 15px/1.5 "IBM Plex Sans", system-ui, sans-serif; }
  main { width: 94%; margin: 0 auto; padding: 24px 0 80px; } h1 { font: 700 28px/1.2 "Roboto Slab", Georgia, serif; margin: 0 0 4px; } h2 { font: 700 19px/1.3 "Roboto Slab", Georgia, serif; margin: 34px 0 8px; }
  .muted { color: var(--muted); } code, .mono { font-family: var(--mono); font-size: 13px; }
  .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 10px; margin: 16px 0; }
  .tile { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 12px 14px; text-decoration: none; color: inherit; display: block; }
  .tile b { font: 700 26px/1.1 var(--mono); display: block; } .tile span { font-size: 12.5px; color: var(--muted); }
  table { width: 100%; border-collapse: collapse; background: var(--card); border: 1px solid var(--line); border-radius: 12px; overflow: hidden; font-size: 13.5px; }
  th, td { padding: 6px 10px; border-bottom: 1px solid var(--line); text-align: left; white-space: nowrap; } tr:last-child td { border-bottom: 0; }
  th { font: 500 11.5px/1.3 var(--mono); text-transform: uppercase; letter-spacing: .05em; color: var(--muted); cursor: pointer; user-select: none; position: sticky; top: 0; background: var(--card); }
  td.n, th.n { text-align: right; font-family: var(--mono); } td.f { white-space: normal; overflow-wrap: anywhere; } td a { color: inherit; }
  .bar { display: inline-block; width: 110px; height: 8px; border-radius: 99px; background: var(--badbg); overflow: hidden; vertical-align: middle; } .bar i { display: block; height: 100%; background: var(--ok); }
  .p-low { color: var(--bad); } .p-mid { color: var(--warn); } .p-high { color: var(--ok); } .tag { font: 500 11px/1 var(--mono); color: var(--muted); border: 1px dashed var(--line); border-radius: 99px; padding: 2px 7px; margin-left: 6px; }
  .wrap { overflow-x: auto; } pre.src { margin: 0; background: var(--card); border: 1px solid var(--line); border-radius: 12px; overflow: auto; font: 12.5px/1.5 var(--mono); padding: 8px 0; }
  pre.src span { display: block; padding: 0 12px 0 0; white-space: pre; } pre.src span::before { content: attr(data-n); display: inline-block; width: 4.5em; text-align: right; padding-right: 1em; color: var(--muted); user-select: none; }
  pre.src .u { background: var(--badbg); } pre.src .c { background: var(--okbg); }`;
  const cls = (p) => (p < 50 ? 'p-low' : p < 80 ? 'p-mid' : 'p-high');
  const slug = (f) => f.replace(/[^\w.-]/g, '__');
  const table = (rs, id) =>
    `<div class="wrap"><table id="${id}"><thead><tr><th>File</th><th class="n">Lines</th><th></th><th class="n">Covered</th><th class="n">Uncovered</th><th class="n">Functions</th></tr></thead><tbody>${least(rs).map((r) => `<tr><td class="f"><a href="files/${slug(r.file)}.html"><code>${esc(r.file)}</code></a>${r.loaded ? '' : '<span class="tag">never loaded</span>'}</td><td class="n ${cls(r.pct)}" data-v="${r.pct}">${r.pct.toFixed(1)}%</td><td><span class="bar"><i style="width:${r.pct}%"></i></span></td><td class="n" data-v="${r.lines.covered}">${r.lines.covered} / ${r.lines.total}</td><td class="n" data-v="${r.uncovered}">${r.uncovered}</td><td class="n" data-v="${pct(r.functions.covered, r.functions.total)}">${r.functions.total ? `${r.functions.covered} / ${r.functions.total}` : '–'}</td></tr>`).join('')}</tbody></table></div>`;
  const t = summary.total;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Kriya: code coverage</title><style>${CSS}</style></head><body><main>
  <h1>Code coverage</h1>
  <p class="muted">Server and browser code in one report, from V8’s own coverage of the test run. Commit <code>${esc(commit)}</code>, ${esc(summary.generated.slice(0, 16).replace('T', ' '))} UTC. Least covered first; click a column to sort, a file to see its lines.</p>
  <div class="tiles"><div class="tile"><b class="${cls(t.lines.pct)}">${t.lines.pct.toFixed(1)}%</b><span>of ${t.lines.total.toLocaleString('en')} lines, ${t.files} files · functions ${t.functions.pct.toFixed(1)}%</span></div>
  ${AREAS.map(([a, what]) => `<a class="tile" href="#${a.replace('/', '-')}"><b class="${cls(summary.areas[a].lines.pct)}">${summary.areas[a].lines.pct.toFixed(1)}%</b><span><code>${a}/</code> ${esc(what)} · ${summary.areas[a].files} files${summary.areas[a].neverLoaded ? `, ${summary.areas[a].neverLoaded} never loaded` : ''}</span></a>`).join('')}</div>
  <h2>The 25 least covered files (30 lines or more)</h2>
  ${table(rows.filter((r) => summary.leastCovered.some((l) => l.file === r.file)), 't-least')}
  ${AREAS.map(([a, what]) => `<h2 id="${a.replace('/', '-')}"><code>${a}/</code> <span class="muted" style="font-weight:400;font-size:15px">${esc(what)}: ${summary.areas[a].lines.pct.toFixed(1)}% of ${summary.areas[a].lines.total.toLocaleString('en')} lines</span></h2>${table(rows.filter((r) => r.area === a), `t-${a.replace('/', '-')}`)}`).join('')}
  <p class="muted" style="margin-top:28px">A line counts as covered when any code on it ran in some process of the run; blank and comment lines don’t count. “Never loaded”: no test process or page loaded the file at all. Not measured: Kriya Host (Go), service and audio workers, tool servers started inside agent sessions. See docs/COVERAGE.md.</p>
  </main><script>
  for (const th of document.querySelectorAll('th')) th.addEventListener('click', () => {
    const tb = th.closest('table').tBodies[0]; const i = th.cellIndex; const dir = th.dataset.dir = th.dataset.dir === 'a' ? 'd' : 'a';
    const val = (tr) => { const c = tr.cells[i]; return c.dataset.v !== undefined ? Number(c.dataset.v) : c.textContent; };
    [...tb.rows].sort((x, y) => (val(x) > val(y) ? 1 : val(x) < val(y) ? -1 : 0) * (dir === 'a' ? 1 : -1)).forEach((r) => tb.append(r));
  });
  </script></body></html>`;
  fs.writeFileSync(path.join(opt.out, 'index.html'), html);
  for (const [file, r] of results) {
    const code = codeLines(r.src);
    const hit = new Set(r.hitLines);
    const body = r.src.split('\n').map((l, i) => `<span data-n="${i + 1}"${code[i] ? ` class="${hit.has(i + 1) ? 'c' : 'u'}"` : ''}>${esc(l) || ' '}</span>`).join('');
    const p = pct(r.lines.covered, r.lines.total);
    fs.writeFileSync(path.join(opt.out, 'files', `${slug(file)}.html`), `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(file)}: coverage</title><style>${CSS}</style></head><body><main><p><a href="../index.html">← all files</a></p><h1><code style="font-size:20px">${esc(file)}</code></h1><p class="muted"><b class="${cls(p)}">${p.toFixed(1)}%</b> of ${r.lines.total} lines covered${r.functions.total ? `, ${r.functions.covered} of ${r.functions.total} functions` : ''}. Red: never ran.</p><pre class="src">${body}</pre></main></body></html>`);
  }

  // The words: to the terminal, and to the job summary on GitHub.
  const line = (name, a) => `${name.padEnd(18)} ${a.lines.pct.toFixed(1).padStart(5)}% lines  ${a.functions.pct.toFixed(1).padStart(5)}% functions  ${String(a.files).padStart(4)} files`;
  console.log(`\ncoverage (${commit})\n  ${line('total', t)}\n${AREAS.map(([a]) => `  ${line(a, summary.areas[a])}`).join('\n')}`);
  console.log(`least covered: ${summary.leastCovered.slice(0, 8).map((l) => `${l.file} ${l.pct}%`).join(', ')}`);
  console.log(`report: ${path.relative(process.cwd(), path.join(opt.out, 'index.html'))}  summary: ${path.relative(process.cwd(), path.join(opt.out, 'coverage-summary.json'))}`);

  const notes = compare(summary);
  if (opt.github && process.env.GITHUB_STEP_SUMMARY) {
    const md = [`## Code coverage${partialRun ? ' (this job\'s tests only: the merged numbers are in the coverage job)' : ''}: ${t.lines.pct.toFixed(1)}% of lines`, '', '| Area | Lines | Functions | Files |', '|---|---:|---:|---:|', `| **total** | **${t.lines.pct.toFixed(1)}%** | ${t.functions.pct.toFixed(1)}% | ${t.files} |`, ...AREAS.map(([a]) => `| \`${a}/\` | ${summary.areas[a].lines.pct.toFixed(1)}% | ${summary.areas[a].functions.pct.toFixed(1)}% | ${summary.areas[a].files} |`), '', notes.length ? `**Against the baseline:**\n${notes.map((n) => `- ${n}`).join('\n')}` : partialRun ? 'Not compared with the baseline: a part of the suite (the coverage job compares the merged result).' : 'No drop against the baseline (docs/coverage-baseline.json).', '', '<details><summary>The 15 least covered files</summary>', '', '| File | Lines | Uncovered |', '|---|---:|---:|', ...summary.leastCovered.slice(0, 15).map((l) => `| \`${l.file}\` | ${l.pct}% | ${l.uncovered} |`), '', '</details>', ''];
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md.join('\n'));
  }
  if (opt.writeBaseline && opt.baseline) {
    const base = { note: 'The coverage baseline (docs/COVERAGE.md): CI warns when a number drops below it. Rewrite with: npm run coverage -- --write-baseline', commit, date: summary.generated.slice(0, 10), total: { lines: t.lines.pct, functions: t.functions.pct }, areas: Object.fromEntries(AREAS.map(([a]) => [a, { lines: summary.areas[a].lines.pct, functions: summary.areas[a].functions.pct }])), files: Object.fromEntries(Object.entries(summary.files).map(([f, v]) => [f, v.lines.pct])) };
    fs.writeFileSync(opt.baseline, `${JSON.stringify(base, null, 1)}\n`);
    console.log(`baseline written: ${path.relative(process.cwd(), opt.baseline)}`);
  }
  return summary;
}

/** Drops against the baseline, as sentences; printed as warnings (never an error). */
function compare(summary) {
  if (!opt.baseline || opt.writeBaseline || !fs.existsSync(opt.baseline)) return [];
  const base = JSON.parse(fs.readFileSync(opt.baseline, 'utf8'));
  const notes = [];
  const d = (now, was) => Math.round((now - was) * 10) / 10;
  if (d(summary.total.lines.pct, base.total.lines) <= -0.5) notes.push(`total line coverage ${summary.total.lines.pct}% is ${-d(summary.total.lines.pct, base.total.lines)} points below the baseline (${base.total.lines}%)`);
  for (const [a, v] of Object.entries(base.areas ?? {})) {
    const now = summary.areas[a]?.lines.pct;
    if (now !== undefined && d(now, v.lines) <= -1) notes.push(`${a}/ ${now}% is ${-d(now, v.lines)} points below the baseline (${v.lines}%)`);
  }
  const dropped = Object.entries(base.files ?? {}).map(([f, was]) => ({ f, was, now: summary.files[f]?.lines.pct })).filter((x) => x.now !== undefined && x.now - x.was <= -5).sort((a, b) => a.now - a.was - (b.now - b.was));
  for (const x of dropped.slice(0, 10)) notes.push(`${x.f}: ${x.now}% (was ${x.was}%)`);
  if (dropped.length > 10) notes.push(`… and ${dropped.length - 10} more files dropped 5 points or more`);
  const fresh = Object.entries(summary.files).filter(([f, v]) => !(f in (base.files ?? {})) && v.lines.total >= 30 && v.lines.pct < 50);
  for (const [f, v] of fresh.slice(0, 10)) notes.push(`new file ${f}: ${v.lines.pct}% covered`);
  for (const n of notes) console.log(opt.github ? `::warning title=Coverage::${n}` : `⚠ coverage: ${n}`);
  if (!notes.length) console.log(`coverage: no drop against the baseline (${base.total.lines}% lines at ${base.commit})`);
  return notes;
}

// ---------------------------------------------------------------- run / report

fs.mkdirSync(opt.out, { recursive: true });
if (mode === 'report') {
  if (!opt.rest.length) throw new Error('report: name the partial files');
  report(mergePartials(opt.rest.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')))));
  process.exit(0);
}

init();
const RAW = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-coverage-'));
fs.mkdirSync(path.join(RAW, 'node'));
fs.mkdirSync(path.join(RAW, 'browser'));
const hook = pathToFileURL(path.join(REPO, 'scripts', 'coverage-hook.mjs')).href;
const env = { ...process.env, NODE_V8_COVERAGE: path.join(RAW, 'node'), KRIYA_COVERAGE_DIR: RAW, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${hook}`.trim() };
// The raw files are large and many (one per process): take them in while the tests run, and delete each.
const sweep = (final) => {
  for (const kind of ['node', 'browser']) {
    // One folder per test file (scripts/test.mjs names it by the file's number), or the files directly.
    for (const d of fs.readdirSync(path.join(RAW, kind), { withFileTypes: true })) {
      const list = d.isDirectory() ? fs.readdirSync(path.join(RAW, kind, d.name)).map((f) => [path.join(RAW, kind, d.name, f), d.name]) : [[path.join(RAW, kind, d.name), '']];
      for (const [p, sub] of list) {
        try {
          if (!final && Date.now() - fs.statSync(p).mtimeMs < 4000) continue;
          if (consume(p, sub) || final) fs.rmSync(p, { force: true });
        } catch {
          /* gone */
        }
      }
    }
  }
};
/** Which test file ran which source files: kept for `scripts/test.mjs --changed` (merged into the last map). */
function touchMap() {
  try {
    const cache = path.join(REPO, 'node_modules', '.cache', 'kriya-test');
    const file = path.join(cache, 'touch-map.json');
    const index = fs.readFileSync(path.join(RAW, 'index.tsv'), 'utf8').split('\n').filter(Boolean).map((l) => l.split('\t'));
    let old = {};
    try {
      old = JSON.parse(fs.readFileSync(file, 'utf8')).tests ?? {};
    } catch {
      /* the first one */
    }
    for (const [i, rel] of index) old[rel] = [...(touched.get(i) ?? [])].sort();
    fs.mkdirSync(cache, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ commit: spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).stdout.trim(), date: new Date().toISOString().slice(0, 10), tests: old }));
  } catch {
    /* no cache folder: no map */
  }
}
const args = opt.rest.length ? opt.rest : ['all'];
console.log(`▶ coverage run: node scripts/test.mjs ${args.join(' ')}`);
const child = spawn(process.execPath, [path.join(REPO, 'scripts', 'test.mjs'), ...args], { cwd: REPO, env, stdio: 'inherit' });
const timer = setInterval(() => sweep(false), 3000);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
child.on('close', (code) => {
  clearInterval(timer);
  sweep(true);
  touchMap();
  fs.rmSync(RAW, { recursive: true, force: true });
  console.log(`coverage: ${rawFiles} process and page results merged${skippedChanged ? ` (${skippedChanged} page scripts not served byte for byte: left out)` : ''}`);
  if (opt.partial) (fs.mkdirSync(path.dirname(opt.partial), { recursive: true }), fs.writeFileSync(opt.partial, JSON.stringify(toPartial())));
  const results = new Map([...files].map(([rel, e]) => [rel, { src: e.src, ...measure(e) }]));
  report(results);
  process.exit(code ?? 1);
});
