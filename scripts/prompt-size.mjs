#!/usr/bin/env node
// The size of the master's instructions (CLAUDE.md; AGENTS.md / GEMINI.md for Codex and Antigravity carry the same
// text with the @-includes inlined) for the fixture setups of test/promptrender.ts, with a table per `## ` section and
// per tool line. The size gate is test/promptsize.test.ts (the limits are in LIMITS there and here).
//   node scripts/prompt-size.mjs [fresh|professional|everything …] [--file CLAUDE.md]   (default: all three)
//   --file PATH   the table for an instruction file you already have (e.g. a copy of an instance's CLAUDE.md)
//   --json        the raw numbers
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The gate (test/promptsize.test.ts). The goals are lower: a fresh install under 20k, one joined machine about 25k, everything
// under 32k; Claude Code warns over 40k.
export const LIMITS = { fresh: 22_000, professional: 28_000, everything: 34_000 };

/** `## ` sections and their sizes (characters), the text before the first heading as "(top)"; tool lines apart. */
export function sections(text) {
  const out = [];
  let cur = { name: '(top)', size: 0 };
  const tools = [];
  for (const line of text.split('\n')) {
    if (line.startsWith('## ')) out.push(cur), (cur = { name: line.slice(3).trim(), size: 0 });
    cur.size += line.length + 1;
    const t = cur.name === 'Tools' && line.match(/^- \*\*([\w-]+)\*\*/);
    if (t) tools.push({ name: t[1], size: line.length + 1 });
  }
  out.push(cur);
  return { sections: out.filter((s) => s.size), tools };
}

export function render(fixture) {
  const r = spawnSync(process.execPath, [path.join(REPO, 'test', 'promptrender.ts'), fixture], { cwd: REPO, encoding: 'utf8', maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`promptrender ${fixture} failed (${r.status}):\n${r.stderr}`);
  const j = JSON.parse(r.stdout.trim().split('\n').pop());
  fs.rmSync(path.dirname(j.home), { recursive: true, force: true });
  return j;
}

function table(title, text) {
  const { sections: s, tools } = sections(text);
  const lines = [`${title}: ${text.length} chars`, ...s.map((x) => `  ${String(x.size).padStart(6)}  ${x.name}`)];
  if (tools.length) lines.push('  tools:', ...tools.map((t) => `    ${String(t.size).padStart(6)}  ${t.name}`));
  return lines.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2);
  const json = argv.includes('--json');
  const fi = argv.indexOf('--file');
  if (fi >= 0) {
    console.log(table(argv[fi + 1], fs.readFileSync(argv[fi + 1], 'utf8')));
    process.exit(0);
  }
  const want = argv.filter((a) => !a.startsWith('--'));
  const out = [];
  for (const f of want.length ? want : Object.keys(LIMITS)) {
    const r = render(f);
    out.push({ fixture: f, claude: r.claude.length, agents: r.agents.length, limit: LIMITS[f], ...sections(r.claude), reference: r.reference });
    if (!json) console.log(`${table(`${f} CLAUDE.md (limit ${LIMITS[f]})`, r.claude)}\n  AGENTS.md (Codex / Antigravity): ${r.agents.length} chars\n  reference files: ${r.reference.length}\n`);
  }
  if (json) console.log(JSON.stringify(out, null, 2));
}
