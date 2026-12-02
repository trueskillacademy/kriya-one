#!/usr/bin/env node
// The architecture map: a visual, beginner-friendly page of how the code is organised and how it works end to end,
// built from this repository and its VERSION. The Kriya portal serves it at /docs/architecture/: each release
// refreshes it there with `scripts/portal.sh arch` (docs/RELEASING.md, step 10).
//   node scripts/arch-map.mjs [--out DIR]         writes DIR/index.html (self-contained: inline SVG, light and dark)
//                                                 and one .svg per diagram; DIR defaults to dist/architecture/
//   node scripts/arch-map.mjs --snapshot REF OUT  the web UI's module sizes at a git ref, as JSON (a "before" for the
//                                                 before/after view: --before FILE)
//   node scripts/arch-map.mjs --check             fails when a server file (server/, server/hosts/) or a tool is
//                                                 missing from the map, or the map names one that is gone
// What is drawn: scripts/arch-map/diagrams.mjs; the words: scripts/arch-map/content.mjs. No dependencies.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOST_GROUPS, SERVER_GROUPS, TOOLS, WEB_GROUPS } from './arch-map/content.mjs';
import { DIAGRAMS, setImporters } from './arch-map/diagrams.mjs';
import { PALETTE, PALETTE_DARK, SVG_CSS, esc } from './arch-map/svg.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argOf = (name) => {
  const i = process.argv.indexOf(name);
  if (i < 0) return null;
  if (!process.argv[i + 1]) (console.error(`arch-map: ${name} needs a value`), process.exit(2));
  return path.resolve(process.argv[i + 1]);
};
const OUT = argOf('--out') ?? path.join(REPO, 'dist', 'architecture');
const git = (...a) => spawnSync('git', a, { cwd: REPO, encoding: 'utf8', maxBuffer: 1 << 28 }).stdout;
const WEB_SKIP = /^(vendor\/|pdfview\/|help\/img\/|qrcode\.mjs$|.*\.(png|svg|ico|d\.ts|md|json|txt)$)/;

// ---------------------------------------------------------------- the web UI's modules, now or at a ref

function webModules(ref) {
  const names = (ref ? git('ls-tree', '-r', '--name-only', ref, 'web/') : git('ls-files', '-co', '--exclude-standard', 'web/')).split('\n').filter(Boolean).map((f) => f.slice(4)).filter((f) => !WEB_SKIP.test(f));
  const read = (f) => (ref ? git('show', `${ref}:web/${f}`) : fs.existsSync(path.join(REPO, 'web', f)) ? fs.readFileSync(path.join(REPO, 'web', f), 'utf8') : '');
  const files = [...new Set(names)].sort().map((f) => {
    const src = read(f);
    const imports = /\.m?js$/.test(f)
      ? [...src.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"]((?:\.{1,2}\/|\/ui\/)[^'"]+)['"]/g)].map((m) => (m[1].startsWith('/ui/') ? m[1].slice(4) : path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1])))).filter((p) => !WEB_SKIP.test(p))
      : [];
    return { path: f, lines: src.split('\n').length, bytes: Buffer.byteLength(src), imports: [...new Set(imports)] };
  });
  return { ref: ref ?? 'working tree', files, cycles: cycles(files) };
}

/** Import cycles among the modules (strongly connected components of more than one file). */
function cycles(files) {
  const g = new Map(files.map((f) => [f.path, f.imports.filter((i) => files.some((x) => x.path === i))]));
  const out = [];
  const ix = new Map();
  const low = new Map();
  const on = new Set();
  const st = [];
  let n = 0;
  const visit = (v) => {
    ix.set(v, n);
    low.set(v, n++);
    st.push(v);
    on.add(v);
    for (const w of g.get(v) ?? []) {
      if (!ix.has(w)) (visit(w), low.set(v, Math.min(low.get(v), low.get(w))));
      else if (on.has(w)) low.set(v, Math.min(low.get(v), ix.get(w)));
    }
    if (low.get(v) === ix.get(v)) {
      const c = [];
      let w;
      do (w = st.pop()), on.delete(w), c.push(w);
      while (w !== v);
      if (c.length > 1) out.push(c.sort());
    }
  };
  for (const v of g.keys()) if (!ix.has(v)) visit(v);
  return out;
}

if (process.argv[2] === '--snapshot') {
  const [ref, out] = process.argv.slice(3);
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(webModules(ref), null, 1));
  console.log(`arch-map: ${out} (web/ at ${ref})`);
  process.exit(0);
}

// ---------------------------------------------------------------- checks

// The server's files: server/*.ts and server/hosts/*.ts (as hosts/<file>).
const tsIn = (dir) => (fs.existsSync(path.join(REPO, dir)) ? fs.readdirSync(path.join(REPO, dir)).filter((f) => f.endsWith('.ts')).sort() : []);
const serverFiles = [...tsIn('server'), ...tsIn('server/hosts').map((f) => `hosts/${f}`)];
const mapped = new Set(SERVER_GROUPS.flatMap((g) => Object.keys(g.files)));
const toolDirs = fs.readdirSync(path.join(REPO, 'tools'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
const toolsMapped = new Set(TOOLS.map(([n]) => n));
const unmapped = [...serverFiles.filter((f) => !mapped.has(f)), ...toolDirs.filter((t) => !toolsMapped.has(t)).map((t) => `tools/${t}`)];
const gone = [...[...mapped].filter((f) => !serverFiles.includes(f)), ...[...toolsMapped].filter((t) => !toolDirs.includes(t)).map((t) => `tools/${t}`)];
if (unmapped.length || gone.length) {
  console.error(`arch-map: scripts/arch-map/content.mjs is out of date.${unmapped.length ? `\n  not in the map: ${unmapped.join(', ')}` : ''}${gone.length ? `\n  in the map but gone: ${gone.join(', ')}` : ''}`);
  process.exit(1);
}
if (process.argv[2] === '--check') {
  console.log(`arch-map: ${serverFiles.length} server files in ${SERVER_GROUPS.length} groups and ${toolDirs.length} tools, all mapped`);
  process.exit(0);
}
// How many server files import each one (the core's numbers in the server-layers diagram).
const importers = new Map();
for (const f of serverFiles) {
  const src = fs.readFileSync(path.join(REPO, 'server', f), 'utf8');
  for (const m of src.matchAll(/(?:from\s+|import\s*\(\s*)['"](\.{1,2}\/[^'"]+\.ts)['"]/g)) {
    const t = path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1]));
    if (!importers.has(t)) importers.set(t, new Set());
    importers.get(t).add(f);
  }
}
setImporters((f) => importers.get(f)?.size ?? 0);

// ---------------------------------------------------------------- the page

const count = (dir, re) => (fs.existsSync(path.join(REPO, dir)) ? fs.readdirSync(path.join(REPO, dir)).filter((f) => re.test(f)).length : 0);
const toolTests = fs.readdirSync(path.join(REPO, 'tools')).reduce((a, t) => ({ scripts: a.scripts + count(`tools/${t}/test`, /-test\.mjs$/), browser: a.browser + count(`tools/${t}/test`, /\.browser\.mjs$/) }), { scripts: 0, browser: 0 });
const goTests = fs.readdirSync(path.join(REPO, 'host')).filter((f) => f.endsWith('_test.go')).reduce((a, f) => a + (fs.readFileSync(path.join(REPO, 'host', f), 'utf8').match(/^func Test/gm) ?? []).length, 0);
const T = {
  unit: count('test', /\.test\.ts$/) - count('test', /-browser\.test\.ts$/) + count('test/injection', /\.test\.ts$/) - count('test/injection', /-browser\.test\.ts$/),
  browser: count('test', /-browser\.test\.ts$/) + count('test/injection', /-browser\.test\.ts$/),
  ...toolTests,
  go: goTests,
  image: count('test/image', /\.image\.ts$/),
  e2e: count('test/e2e', /\.test\.ts$/),
};

const now = webModules(null);
// --before FILE: a --snapshot of an earlier tree, for the before/after view; without it, the modules as they are.
const beforeFile = argOf('--before') ?? '';
const before = fs.existsSync(beforeFile) ? JSON.parse(fs.readFileSync(beforeFile, 'utf8')) : null;

const same = !!before && JSON.stringify(before.files.map((f) => [f.path, f.lines])) === JSON.stringify(now.files.map((f) => [f.path, f.lines]));
const groupOf = (p) => WEB_GROUPS.find(([, , test]) => test(p))[0];
function structure(snap, label) {
  const js = snap.files.filter((f) => /\.(js|mjs)$/.test(f.path));
  const max = Math.max(...snap.files.map((f) => f.lines), 1);
  const byGroup = new Map(WEB_GROUPS.map(([g]) => [g, []]));
  for (const f of snap.files) byGroup.get(groupOf(f.path)).push(f);
  const big = js.filter((f) => f.lines > 800);
  const stats = [
    [js.length, 'JS modules'],
    [js.reduce((a, f) => a + f.lines, 0).toLocaleString('en'), 'lines of JS'],
    [Math.max(...js.map((f) => f.lines)).toLocaleString('en'), `lines in the biggest (${js.reduce((a, f) => (f.lines > a.lines ? f : a)).path})`],
    [big.length, 'modules over 800 lines'],
    [Math.round(js.reduce((a, f) => a + f.lines, 0) / js.length), 'lines per module on average'],
    [snap.cycles.length, snap.cycles.length === 1 ? 'import cycle' : 'import cycles'],
  ];
  return `<div class="ba-col"><h3>${esc(label)}</h3>
    <dl class="stats">${stats.map(([n, t]) => `<div><dt>${n}</dt><dd>${esc(t)}</dd></div>`).join('')}</dl>
    ${WEB_GROUPS.map(([g, what]) => {
      const fs_ = byGroup.get(g).sort((a, b) => b.lines - a.lines);
      if (!fs_.length) return '';
      return `<details class="ba-group"${fs_.some((f) => f.lines > 800) || g === 'kit/' || g === 'app/' || g === 'one/' ? ' open' : ''}><summary><b>${esc(g)}</b> <span class="muted">${fs_.length} files · ${fs_.reduce((a, f) => a + f.lines, 0).toLocaleString('en')} lines · ${esc(what)}</span></summary>
        <ul class="bars">${fs_.map((f) => `<li${f.lines > 800 ? ' class="big"' : ''}><code>${esc(f.path)}</code><span class="bar"><i style="width:${Math.max(1, Math.round((f.lines / max) * 100))}%"></i></span><span class="n">${f.lines.toLocaleString('en')}</span></li>`).join('')}</ul></details>`;
    }).join('')}
    ${snap.cycles.length ? `<p class="muted small">Import cycles: ${snap.cycles.map((c) => `<code>${c.map(esc).join(' ↔ ')}</code>`).join('; ')}</p>` : '<p class="muted small">No import cycles (checked by <code>npm run lint</code>).</p>'}
  </div>`;
}

const fig = (id, caption) => `<figure class="fig" id="fig-${id}"><div class="svgwrap">${DIAGRAMS[id]({ standalone: false })}</div><figcaption>${caption}</figcaption></figure>`;
const version = fs.readFileSync(path.join(REPO, 'VERSION'), 'utf8').trim();
const repo = JSON.parse(fs.readFileSync(path.join(REPO, 'release-identity.json'), 'utf8')).repo;

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Kriya: the architecture map</title>
<style>
  :root {${PALETTE}
    --mono: "IBM Plex Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace; --sans: "IBM Plex Sans", system-ui, -apple-system, "Segoe UI", sans-serif; --display: "Roboto Slab", Rockwell, Georgia, serif;
    --page: #f6f8fc; --grid: rgba(17, 38, 114, .09); color-scheme: light; }
  @media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) {${PALETTE_DARK} --page: #08090c; --grid: rgba(136, 157, 231, .12); color-scheme: dark; } }
  :root[data-theme="dark"] {${PALETTE_DARK} --page: #08090c; --grid: rgba(136, 157, 231, .12); color-scheme: dark; }
  * { box-sizing: border-box; }
  html { scroll-behavior: smooth; scroll-padding-top: 64px; }
  @media (prefers-reduced-motion: reduce) { html { scroll-behavior: auto; } }
  body { margin: 0; background: var(--page); color: var(--d-ink); font: 16px/1.6 var(--sans); background-image: radial-gradient(var(--grid) 1px, transparent 1.4px); background-size: 18px 18px; }
  header.top { position: sticky; top: 0; z-index: 5; display: flex; gap: 14px; align-items: center; padding: 8px 3%; background: color-mix(in srgb, var(--d-bg) 88%, transparent); backdrop-filter: blur(8px); border-bottom: 1px solid var(--d-line); }
  header.top b { font: 700 16px/1 var(--display); white-space: nowrap; }
  header.top nav { display: flex; gap: 4px; overflow-x: auto; flex: 1; scrollbar-width: thin; }
  header.top a { font: 500 12.5px/1 var(--mono); color: var(--d-muted); text-decoration: none; padding: 7px 9px; border-radius: 7px; white-space: nowrap; }
  header.top a:hover, header.top a:focus-visible { color: var(--d-ink); background: var(--d-soft); }
  button.theme { font: 500 12px/1 var(--mono); padding: 7px 10px; border-radius: 7px; border: 1px solid var(--d-line); background: var(--d-bg); color: var(--d-ink); cursor: pointer; }
  :focus-visible { outline: 2px solid var(--d-ui-b); outline-offset: 2px; }
  main { width: 94%; margin: 0 auto; padding: 28px 0 96px; }
  section { margin-top: 56px; }
  h1 { font: 700 clamp(30px, 4vw, 46px)/1.1 var(--display); margin: 18px 0 10px; text-wrap: balance; }
  h2 { font: 700 26px/1.2 var(--display); margin: 0 0 6px; display: flex; gap: 10px; align-items: baseline; }
  h2::before { content: "#"; font: 500 20px/1 var(--mono); color: var(--d-accent); }
  h3 { font: 700 17px/1.3 var(--display); margin: 0 0 4px; }
  p { margin: 0 0 12px; max-width: 86ch; }
  .lead { font-size: 18px; color: var(--d-muted); max-width: 80ch; }
  .kicker { font: 500 12px/1 var(--mono); letter-spacing: .1em; text-transform: uppercase; color: var(--d-muted); display: flex; gap: 8px; align-items: center; }
  .kicker::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: var(--d-store-b); }
  .muted { color: var(--d-muted); } .small { font-size: 13.5px; }
  code { font: 13px var(--mono); background: var(--d-soft); border: 1px solid var(--d-line); border-radius: 5px; padding: 0 4px; overflow-wrap: anywhere; }
  .fig { margin: 18px 0 8px; background: var(--d-bg); border: 1px solid var(--d-line); border-radius: 16px; padding: 14px; }
  .svgwrap { overflow-x: auto; }
  .svgwrap svg { display: block; width: 100%; min-width: 860px; height: auto; }
  figcaption { font-size: 13.5px; color: var(--d-muted); padding: 8px 4px 0; max-width: 100ch; }
  ${SVG_CSS}
  .cards { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(min(340px, 100%), 1fr)); margin-top: 14px; }
  .card { background: var(--d-bg); border: 1px solid var(--d-line); border-radius: 14px; padding: 14px 16px; border-top: 3px solid var(--kc, var(--d-line)); }
  .card[data-k="srv"] { --kc: var(--d-srv-b); } .card[data-k="eng"] { --kc: var(--d-eng-b); } .card[data-k="store"] { --kc: var(--d-store-b); }
  .card[data-k="ui"] { --kc: var(--d-ui-b); } .card[data-k="host"] { --kc: var(--d-host-b); } .card[data-k="ext"] { --kc: var(--d-ext-b); }
  .card p { font-size: 14px; color: var(--d-muted); margin: 0 0 8px; }
  .card .count { font: 500 11.5px/1 var(--mono); color: var(--d-muted); float: right; margin-top: 5px; }
  .files { list-style: none; margin: 0; padding: 0; display: grid; gap: 3px; font-size: 13px; }
  .files li { display: grid; grid-template-columns: minmax(0, 13.5em) 1fr; gap: 8px; align-items: baseline; }
  .files code { border: 0; background: none; padding: 0; color: var(--d-ink); font-size: 12.5px; }
  .files span { color: var(--d-muted); }
  details.more > summary { cursor: pointer; font: 500 12.5px/1.4 var(--mono); color: var(--d-muted); margin-top: 6px; }
  .legend { display: flex; gap: 14px; flex-wrap: wrap; font: 500 12px/1 var(--mono); color: var(--d-muted); margin: 10px 0 0; }
  .legend i { display: inline-block; width: 12px; height: 12px; border-radius: 4px; border: 1.5px solid; margin-right: 6px; vertical-align: -2px; }
  table { border-collapse: collapse; width: 100%; background: var(--d-bg); border: 1px solid var(--d-line); border-radius: 12px; overflow: hidden; font-size: 14.5px; margin-top: 12px; }
  th, td { text-align: left; padding: 9px 12px; border-bottom: 1px solid var(--d-line); vertical-align: top; }
  th { font: 500 12px/1.3 var(--mono); letter-spacing: .05em; text-transform: uppercase; color: var(--d-muted); background: var(--d-soft); }
  tr:last-child td { border-bottom: 0; }
  .tablewrap { overflow-x: auto; }
  .ba { display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(min(480px, 100%), 1fr)); margin-top: 14px; align-items: start; }
  .ba-col { background: var(--d-bg); border: 1px solid var(--d-line); border-radius: 14px; padding: 16px; min-width: 0; }
  .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 8px; margin: 10px 0 12px; }
  .stats div { background: var(--d-soft); border-radius: 10px; padding: 9px 11px; }
  .stats dt { font: 700 22px/1.1 var(--mono); } .stats dd { margin: 2px 0 0; font-size: 12px; color: var(--d-muted); }
  .ba-group { border-top: 1px solid var(--d-line); padding: 8px 0; }
  .ba-group summary { cursor: pointer; font-size: 13.5px; }
  .bars { list-style: none; margin: 8px 0 0; padding: 0; display: grid; gap: 3px; }
  .bars li { display: grid; grid-template-columns: minmax(0, 15em) 1fr 4em; gap: 8px; align-items: center; font-size: 12px; }
  .bars code { border: 0; background: none; padding: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bars .bar { height: 8px; background: var(--d-soft); border-radius: 99px; overflow: hidden; }
  .bars .bar i { display: block; height: 100%; background: var(--d-ui-b); border-radius: 99px; }
  .bars li.big .bar i { background: var(--d-accent); } .bars .n { font-family: var(--mono); text-align: right; color: var(--d-muted); }
  .steps { counter-reset: s; list-style: none; padding: 0; display: grid; gap: 10px; grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr)); margin: 14px 0; }
  .steps li { counter-increment: s; background: var(--d-bg); border: 1px solid var(--d-line); border-radius: 12px; padding: 12px 14px 12px 46px; position: relative; font-size: 14.5px; }
  .steps li::before { content: counter(s, decimal-leading-zero); position: absolute; left: 12px; top: 13px; font: 700 13px/1 var(--mono); color: var(--d-accent); }
  footer { margin-top: 64px; font: 500 12px/1.6 var(--mono); color: var(--d-muted); }
  @media print { header.top { position: static; } body { background: #fff; } .fig { break-inside: avoid; } }
</style>
</head>
<body>
<header class="top">
  <b>Kriya · architecture</b>
  <nav aria-label="Sections">
    <a href="#picture">big picture</a><a href="#one">Kriya One</a><a href="#repo">repo</a><a href="#server">server</a><a href="#web">web UI</a><a href="#flows">flows</a><a href="#tools">tools</a><a href="#host">Kriya Host</a><a href="#tests">tests</a><a href="#before-after">${before ? 'before / after' : 'web modules'}</a><a href="#glossary">glossary</a>
  </nav>
  <button class="theme" type="button" id="theme" aria-label="Switch between light and dark">◐ theme</button>
</header>
<main>
  <p class="kicker">Kriya One ${esc(version)} · generated by scripts/arch-map.mjs</p>
  <h1>How Kriya is built, and how it works end to end</h1>
  <p class="lead">Kriya is a personal assistant you talk to in a browser: <b>chat on the left, a canvas on the right</b>. Behind it, one small server keeps an AI coding agent (the <b>master</b>) running in a terminal, gives it tools, lets it start helper agents (<b>workers</b>), and shows you what they made, asking before anything goes out. This page is a map of that code for someone opening the repository for the first time.</p>
  <div class="legend" aria-label="Colour key"><span><i style="background:var(--d-ui);border-color:var(--d-ui-b)"></i>what you see</span><span><i style="background:var(--d-srv);border-color:var(--d-srv-b)"></i>server code</span><span><i style="background:var(--d-eng);border-color:var(--d-eng-b)"></i>AI sessions</span><span><i style="background:var(--d-store);border-color:var(--d-store-b)"></i>stored data, events</span><span><i style="background:var(--d-host);border-color:var(--d-host-b)"></i>Kriya Host</span><span><i style="background:var(--d-ext);border-color:var(--d-ext-b)"></i>outside Kriya</span></div>

  <section id="picture">
    <h2>The big picture</h2>
    <p>Four ideas explain most of the code:</p>
    <ol class="steps">
      <li><b>The agent is a real terminal program.</b> Kriya doesn’t call an AI API itself. It runs an AI command-line tool (Claude Code, Codex, Antigravity or a local model) inside <code>tmux</code>, pastes your message in, and reads what it does.</li>
      <li><b>Everything for the agent goes through an inbox.</b> Your messages, worker reports and approval decisions queue up; the master takes them one turn at a time, so nothing is lost if something restarts.</li>
      <li><b>The agent acts through “verbs”.</b> Show a page, start a worker, ask for approval: each is a small, typed function the server offers to the session (over MCP).</li>
      <li><b>State is plain files.</b> One folder (the “data home”) holds the conversation, the canvas pages, memory and settings. No database, no build step, no framework.</li>
    </ol>
    ${fig('big-picture', 'The pieces and who talks to whom. Solid arrows are requests; dashed arrows are things the server reaches out to.')}
  </section>

  <section id="one">
    <h2>Kriya One: one person, one container</h2>
    <p>Kriya One is one Docker container per person. The installer (<code>deploy/one/install.sh</code>, or <code>install.ps1</code> on Windows) makes it, updates it and changes its options, and stays on the machine as the <code>kriya-one</code> command; the control app, “Kriya One Server”, is buttons for that command. Inside the container the agent server runs with <code>KRIYA_MODE=one</code>: it has a first-run setup and a Settings page of its own, and keeps the vault, the task board and the machines joined with Kriya Host in the same process.</p>
    ${fig('one', 'The container publishes its panel (8810) and canvas (8910) on 127.0.0.1 by default; other devices reach it over HTTPS (Tailscale, or a Caddy in front: <code>deploy/one/reach.sh</code>). Several Kriya Ones on one machine each get their own pair of ports, data folder and network.')}
    <div class="tablewrap"><table>
      <tr><th></th><th>Kriya One</th></tr>
      <tr><td>Signing in</td><td>one password, set at first run (<code>onethismachine.ts</code>: no setup code on this machine)</td></tr>
      <tr><td>Settings live in</td><td><code>/setup</code>: <code>web/one.html</code>, <code>web/one/</code>, <code>server/one*.ts</code>; also from a terminal: <code>kriya-one services | voice | vocab | brand | join-code</code></td></tr>
      <tr><td>Vault, board, vocabulary</td><td>in-process (<code>onevault.ts</code>, <code>onework.ts</code>, through <code>localwork.ts</code>)</td></tr>
      <tr><td>Kriya Host machines join</td><td>the agent itself (<code>onehosts.ts</code> runs <code>server/hosts/</code>)</td></tr>
      <tr><td>Engines</td><td>Claude Code, Codex and Antigravity pre-installed, or a local model</td></tr>
      <tr><td>Where it is defined</td><td><code>docker/one.Dockerfile</code> (on top of the agent image), <code>deploy/one/</code></td></tr>
    </table></div>
  </section>

  <section id="repo">
    <h2>The repository at a glance</h2>
    <div class="cards">
      <div class="card" data-k="srv"><span class="count">${serverFiles.length} files · TypeScript</span><h3><code>server/</code></h3><p>The agent server. Runs straight from TypeScript on Node 24: no build step. A flat folder; the <a href="#server">groups below</a> are how to read it.</p></div>
      <div class="card" data-k="ui"><span class="count">${now.files.filter((f) => /\.m?js$/.test(f.path)).length} modules · plain JS</span><h3><code>web/</code></h3><p>The control panel and the Settings page: hand-written ES modules and CSS, served as they are. <code>web/kit/</code> holds the shared building blocks.</p></div>
      <div class="card" data-k="eng"><span class="count">${TOOLS.length} tools</span><h3><code>tools/</code></h3><p>Plug-ins the agent can use. Each is a folder with a <code>manifest.json</code>, an MCP server and usually a canvas app.</p></div>
      <div class="card" data-k="host"><span class="count">Go · ${T.go} tests</span><h3><code>host/</code></h3><p>Kriya Host: one dependency-free binary for your other machines (Linux, macOS, Windows).</p></div>
      <div class="card" data-k="ext"><span class="count">Docker, installers</span><h3><code>docker/</code> · <code>deploy/</code> · <code>npm/</code></h3><p>The images (agent, Kriya One), the entrypoint and firewall, the installers and the control app (<code>deploy/one/</code>), and the <code>npx</code> wrappers for Kriya Host.</p></div>
      <div class="card" data-k="store"><span class="count">${T.unit + T.browser} files</span><h3><code>test/</code> · <code>scripts/</code></h3><p>Tests for the agent (unit and real-browser), the fakes they use, and the scripts that run, lint and release.</p></div>
      <div class="card" data-k="ui"><span class="count">tokens, logos</span><h3><code>brands/</code> · <code>templates/</code> · <code>docs/</code></h3><p>Design tokens (<code>--ts-*</code> colours, fonts) per brand pack, starter templates, and the guides.</p></div>
    </div>
  </section>

  <section id="server">
    <h2>The server, module by module</h2>
    <p>The server is one Node process. Its ${serverFiles.length} files sit in one flat folder (and <code>server/hosts/</code> for Kriya Host), but they fall into ${SERVER_GROUPS.length} groups. Read them in layers: entry points call features, features use the agent API and the engines, and everything stands on a small core.</p>
    ${fig('server-layers', 'Arrows point from the caller to what it uses. The core (bottom) is imported by almost every file and imports almost nothing back. Where two features need each other, the code breaks the loop with a lazy <code>await import()</code> or by passing a callback.')}
    <div class="cards">
      ${SERVER_GROUPS.map((g) => {
        const fl = Object.entries(g.files);
        const li = ([f, t]) => `<li><code>${esc(f)}</code><span>${esc(t)}</span></li>`;
        return `<div class="card" data-k="${g.kind}" id="srv-${g.id}"><span class="count">${fl.length} files</span><h3>${esc(g.name)}</h3><p>${esc(g.what)}</p><ul class="files">${fl.slice(0, 6).map(li).join('')}</ul>${fl.length > 6 ? `<details class="more"><summary>+ ${fl.length - 6} more</summary><ul class="files">${fl.slice(6).map(li).join('')}</ul></details>` : ''}</div>`;
      }).join('\n      ')}
    </div>
  </section>

  <section id="web">
    <h2>The web UI</h2>
    <p>The browser side is plain JavaScript modules: the browser loads them directly from <code>/ui/…</code> (the <code>web/</code> folder), so what you read is what runs. There are three pages, and a kit of shared pieces under them.</p>
    <div class="cards">
      <div class="card" data-k="ui"><h3>The panel · <code>index.html</code> → <code>app.js</code></h3><p>Chat, canvas, workers, memory, the terminal view. <code>app.js</code> is a thin entry; each feature is a module in <code>web/app/</code> (chat, composer, canvas, workers, voice…). They share one store (<code>state.js</code>) and a paint scheduler (<code>render.js</code>): events mark what changed, and it is drawn once per frame.</p></div>
      <div class="card" data-k="ui"><h3>Setup and Settings · <code>one.html</code> → <code>one.js</code></h3><p>Kriya One’s first-run steps and its Settings: a left nav of sections, cards in a grid, search. Each card is a module in <code>web/one/cards/</code>; the shell (routing, nav, search, inline feedback) is in <code>web/one/</code>.</p></div>
      <div class="card" data-k="ui"><h3>The kit · <code>web/kit/</code></h3><p>Small functions that return real DOM elements: <code>button</code>, <code>chip</code>, <code>toggle</code>, <code>tabs</code>, <code>card</code>, <code>formRow</code>, <code>status</code>, <code>dialog</code>, <code>toast</code>… styled only with brand tokens, so light and dark just work. See them live at <code>/kit</code>.</p></div>
      <div class="card" data-k="ext"><h3>Canvas pages · <code>bridge.js</code></h3><p>Pages on the canvas run in an iframe on their own origin. <code>bridge.js</code> is the small API they get (<code>UPA.setState</code>, <code>UPA.send</code>, <code>UPA.decide</code>) to talk to the panel safely.</p></div>
    </div>
    <p class="small muted" style="margin-top:12px">The full module list with sizes is in <a href="#before-after">${before ? 'before / after' : 'web modules'}</a>.</p>
  </section>

  <section id="flows">
    <h2>How it works: the main flows</h2>
    <p>Each diagram reads top to bottom. Columns are parts of the system; numbered arrows are what happens, in order.</p>
    <h3 id="flow-chat">1 · A chat turn</h3>
    ${fig('flow-chat', 'Why an inbox? If you send three messages while the master is busy, they wait and arrive together as one prompt. The reply is found by reading the engine’s own transcript file, and “done” is a small file written by a Stop hook, which is why Kriya works with a real, unmodified CLI.')}
    <h3 id="flow-workers">2 · Master → workers</h3>
    ${fig('flow-workers', 'The master writes a brief: the task, how to do it, and what must be verified before reporting back. Workers can only talk to the master through three verbs: <code>progress</code>, <code>ask_master</code>, <code>finish</code>.')}
    <h3 id="flow-canvas">3 · Canvas and approvals</h3>
    ${fig('flow-canvas', 'Canvas pages are untrusted (the agent wrote them, maybe from web content), so they load from a different origin than the panel and can’t click “Approve” themselves. Outbound tools check with the server that an approval was really given.')}
    <h3 id="flow-voice">4 · Voice in and out</h3>
    ${fig('flow-voice', 'In Kriya One the same flow can run with no speech servers at all: “In this browser” mode runs the speech models in a web worker (<code>web/browservoice.js</code>, <code>web/voiceworker.js</code>).')}
    <h3 id="flow-services">5 · Services (Settings → Models &amp; services)</h3>
    ${fig('flow-services', 'A “service” is anything Kriya talks to besides its engine: speech, local models, embeddings, image generation. You add one by its address; Kriya works out what it is.')}
    <h3 id="flow-host">6 · The Kriya Host link</h3>
    ${fig('flow-host', 'The joined machine keeps one outgoing connection, so it needs no open ports. Kriya can only ask for operations from a fixed list (<code>host/ops.go</code>), confined to the folders you allowed.')}
    <h3 id="flow-settings">7 · Settings</h3>
    ${fig('flow-settings', 'Two doors to the same settings. The page’s changes need both the sign-in cookie and a per-page token, so a canvas page can’t change settings. The assistant’s changes go through <code>onesettingsreg.ts</code>, where each setting declares whether it needs your approval.')}
  </section>

  <section id="tools">
    <h2>Tools</h2>
    <p>A tool is a folder: <code>manifest.json</code> names it, <code>mcp.mjs</code> is the processing the agent calls, and <code>app/</code> is what the canvas shows. The agent can write new tools into its data home, so its toolbox grows; each of those is kept in git and rolled back if a change breaks it (<code>toolguard.ts</code>).</p>
    <div class="tablewrap"><table><tr><th>Tool</th><th>What it does</th></tr>${TOOLS.map(([n, t]) => `<tr><td><code>tools/${esc(n)}</code></td><td>${esc(t)}</td></tr>`).join('')}</table></div>
  </section>

  <section id="host">
    <h2>Kriya Host (Go)</h2>
    <p>One small program, <code>kriya-host</code>, that you install on another computer to let Kriya work there: run workers on its GPU, control its desktop, bridge a phone plugged into it, or listen to a presenter clicker. It is written in Go with no dependencies, so it is a single file to download.</p>
    <div class="tablewrap"><table><tr><th>Part</th><th>Files (<code>host/</code>)</th><th>What it does</th></tr>${HOST_GROUPS.map(([a, b, c]) => `<tr><td><b>${esc(a)}</b></td><td><code>${esc(b)}</code></td><td>${esc(c)}</td></tr>`).join('')}</table></div>
  </section>

  <section id="tests">
    <h2>The tests</h2>
    <p>Tests use the real server and a real browser wherever they can, and fakes only for what costs money or needs a login: a fake Claude that behaves like the terminal app, fake speech servers, a fake Docker.</p>
    ${fig('tests-runner', 'Every file runs in its own process with its own temp folder, data folder, ports and tmux socket, so many can run at once and two checkouts can test at the same time.')}
    <div class="tablewrap"><table>
      <tr><th>Kind</th><th>Where</th><th>Files</th><th>What they check</th></tr>
      <tr><td>Unit</td><td><code>test/*.test.ts</code>, <code>test/injection/</code></td><td>${T.unit}</td><td>server modules, alone or against a real server on a free port</td></tr>
      <tr><td>Browser</td><td><code>test/*-browser.test.ts</code></td><td>${T.browser}</td><td>the panel and Settings in headless Chromium: these are the UI’s contract</td></tr>
      <tr><td>Tools</td><td><code>tools/*/test/</code></td><td>${T.scripts} + ${T.browser ? toolTests.browser : 0} browser</td><td>each tool’s MCP server and app</td></tr>
      <tr><td>Kriya Host</td><td><code>host/*_test.go</code></td><td>${T.go} tests</td><td><code>go test ./...</code> (also in the image build)</td></tr>
      <tr><td>Image, end-to-end</td><td><code>test/image/</code>, <code>test/e2e/</code></td><td>${T.image} + ${T.e2e}</td><td>the real Docker image; real containers (run by hand before a release)</td></tr>
    </table></div>
    <p class="small muted" style="margin-top:10px">Commands: <code>npm test</code> (everything but Docker), <code>npm run test:changed</code> (only what your branch touches), <code>npm run coverage</code> (one merged report for server and browser code), <code>npm run lint</code>. Details: CONTRIBUTING.md.</p>
  </section>

  <section id="before-after">
    <h2>The web UI’s modules${before ? ': before and after' : ''}</h2>
    <p>${!before ? 'Every module of <code>web/</code> in this tree, by group: the panel and Settings are feature modules built on the kit, with a lint rule that forbids import cycles.' : same ? 'Both columns show the same code.' : 'The earlier tree beside this one.'} Bars show each file’s length; amber marks files over 800 lines.</p>
    <div class="ba">${before ? structure(before, 'Before (0.4.5)') : ''}${structure(now, before ? 'After (this tree)' : 'Now')}</div>
  </section>

  <section id="glossary">
    <h2>Glossary</h2>
    <div class="tablewrap"><table>
      <tr><td><b>Master</b></td><td>The main assistant session you chat with.</td></tr>
      <tr><td><b>Worker</b></td><td>A helper session the master starts for one job, with a brief and checks to pass. A <i>host worker</i> runs on a joined machine.</td></tr>
      <tr><td><b>Engine / harness</b></td><td>The AI command-line tool a session runs: Claude Code, Codex, Antigravity (agy), or Claude Code on a local model.</td></tr>
      <tr><td><b>Verb</b></td><td>One action the server offers to agents (<code>canvas_show</code>, <code>spawn_worker</code>…), defined in <code>verbs.ts</code>.</td></tr>
      <tr><td><b>MCP</b></td><td>Model Context Protocol: the standard way an AI tool calls outside functions. The server and every tool speak it.</td></tr>
      <tr><td><b>Canvas</b></td><td>The right-hand pane. A canvas <i>item</i> is a page or a tool’s app; each update is a new <i>version</i>.</td></tr>
      <tr><td><b>Approval</b></td><td>The assistant asks; nothing goes out (a post, an email, a setting that matters) until you say yes.</td></tr>
      <tr><td><b>SSE</b></td><td>Server-sent events: the one-way live stream (<code>/api/events</code>) that keeps the panel up to date.</td></tr>
      <tr><td><b>tmux</b></td><td>A terminal multiplexer: lets the server keep terminal programs running and read their screens. You can attach to any agent yourself.</td></tr>
      <tr><td><b>Data home</b></td><td>The one folder with all state (<code>$UPA_HOME</code>). “UPA” is the project’s older name, still in many identifiers.</td></tr>
      <tr><td><b>Kit</b></td><td>The UI building blocks in <code>web/kit/</code>.</td></tr>
    </table></div>
  </section>
  <footer>Generated from the code of Kriya One ${esc(version)} by <code>node scripts/arch-map.mjs</code> (<a href="https://${esc(repo)}">${esc(repo)}</a>). The deeper reference is ARCHITECTURE.md at the repository root.</footer>
</main>
<script>
  // Light / dark: follows the system until the button is used; remembered for this page.
  (() => {
    const root = document.documentElement;
    try { const t = localStorage.getItem('kriya-arch-theme'); if (t) root.dataset.theme = t; } catch {}
    document.getElementById('theme').addEventListener('click', () => {
      const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
      root.dataset.theme = dark ? 'light' : 'dark';
      try { localStorage.setItem('kriya-arch-theme', root.dataset.theme); } catch {}
    });
  })();
</script>
</body>
</html>
`;

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'index.html'), html);
for (const [id, draw] of Object.entries(DIAGRAMS)) fs.writeFileSync(path.join(OUT, `${id}.svg`), `${draw({ standalone: true })}\n`);
const shown = path.relative(process.cwd(), path.join(OUT, 'index.html'));
console.log(`arch-map: ${shown.startsWith('..') ? path.join(OUT, 'index.html') : shown} (Kriya One ${version}, ${Math.round(html.length / 1024)} KB) and ${Object.keys(DIAGRAMS).length} diagrams`);
