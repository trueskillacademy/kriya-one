#!/usr/bin/env node
// The code graph's savings for a release report (0.4.14 GX): tokens and dollars gortex saved, by repo, from
//   - a Kriya's Settings → Code graph savings, saved as JSON: GET /api/one/codetools/savings (this Kriya and each
//     joined machine), e.g. from the browser while signed in, or
//   - gortex ledgers themselves: a gortex home (…/state/gortex, a machine's <KRIYA_HOST_HOME>/gortex) or its
//     .gortex/sidecar.sqlite (read-only; dollars at --usd-per-mtok, claude-opus-5's input price by default).
//   node scripts/gortex-savings.mjs [--since 2026-12-01] [--usd-per-mtok 5] [--json] FILE_OR_HOME...
// Prints a Markdown table (repo, where, tokens saved, $, calls) and the total.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Rows of one savings JSON (the /api/one/codetools/savings answer). */
export function rowsOfApi(j) {
  const out = [];
  const add = (where, s) => {
    for (const r of s?.byRepo ?? []) out.push({ repo: r.repo, where, saved: Number(r.saved) || 0, usd: Number(r.usd) || 0, calls: Number(r.calls) || 0 });
  };
  add('this Kriya', j?.here);
  for (const m of j?.machines ?? []) add(m.label ?? m.machine, m.savings);
  return out;
}

/** Rows of a gortex ledger (sidecar.sqlite), grouped by repo; only events since `since` (ms) when given. */
export async function rowsOfLedger(file, where, usdPerMtok = 5, since = 0) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const q = db.prepare('SELECT repo, SUM(saved) AS saved, COUNT(*) AS calls FROM savings_events WHERE ts >= ? GROUP BY repo ORDER BY saved DESC');
    return q.all(BigInt(since) * 1_000_000n).map((r) => ({ repo: r.repo || '(no repo)', where, saved: Number(r.saved), calls: Number(r.calls), usd: Math.round(Number(r.saved) * usdPerMtok * 100) / 1e8 }));
  } finally {
    db.close();
  }
}

export function table(rows) {
  const n = (x) => x.toLocaleString('en-US');
  const sum = rows.reduce((a, r) => ({ saved: a.saved + r.saved, usd: a.usd + r.usd, calls: a.calls + r.calls }), { saved: 0, usd: 0, calls: 0 });
  const lines = ['| Repo | Where | Tokens saved | Saved | Calls |', '|---|---|---:|---:|---:|'];
  for (const r of [...rows].sort((a, b) => b.saved - a.saved)) lines.push(`| ${r.repo} | ${r.where} | ${n(r.saved)} | $${r.usd.toFixed(2)} | ${n(r.calls)} |`);
  lines.push(`| **Total** | | **${n(sum.saved)}** | **$${sum.usd.toFixed(2)}** | **${n(sum.calls)}** |`);
  return { text: lines.join('\n'), total: sum };
}

async function main(argv) {
  let since = 0;
  let usd = 5;
  let json = false;
  const inputs = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--since') since = Date.parse(argv[++i]);
    else if (a === '--usd-per-mtok') usd = Number(argv[++i]);
    else if (a === '--json') json = true;
    else inputs.push(a);
  }
  if (!inputs.length || Number.isNaN(since)) {
    console.error('usage: node scripts/gortex-savings.mjs [--since DATE] [--usd-per-mtok N] [--json] SAVINGS.json|GORTEX_HOME|sidecar.sqlite...');
    process.exit(2);
  }
  const rows = [];
  for (const f of inputs) {
    const st = fs.statSync(f);
    const db = st.isDirectory() ? [path.join(f, '.gortex', 'sidecar.sqlite'), path.join(f, 'sidecar.sqlite')].find((p) => fs.existsSync(p)) : f.endsWith('.json') ? null : f;
    if (db) rows.push(...(await rowsOfLedger(db, f, usd, since)));
    else if (!st.isDirectory()) rows.push(...rowsOfApi(JSON.parse(fs.readFileSync(f, 'utf8'))));
    else throw new Error(`${f}: no gortex ledger (.gortex/sidecar.sqlite) there`);
  }
  const t = table(rows);
  console.log(json ? JSON.stringify({ rows, total: t.total }, null, 2) : t.text);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) await main(process.argv.slice(2));
