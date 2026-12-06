import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// scripts/gortex-savings.mjs (0.4.14 GX): the code graph's savings by repo for a release report, from a Kriya's
// savings JSON (this Kriya and its machines) or from gortex ledgers (sidecar.sqlite, as gortex 0.64 writes it).

const SCRIPT = path.join(import.meta.dirname, '..', 'scripts', 'gortex-savings.mjs');
const { rowsOfApi, table } = await import(SCRIPT);

test('the API answer: this Kriya and each machine, by repo, with the total', () => {
  const rows = rowsOfApi({
    here: { byRepo: [{ repo: 'kriya-one-public', saved: 45608, usd: 0.228, calls: 3 }] },
    machines: [{ machine: 'm1', label: 'studio-mac', savings: { byRepo: [{ repo: 'kriya-one-public', saved: 1000, usd: 0.005, calls: 1 }] } }, { machine: 'm2', label: 'off', savings: null }],
  });
  assert.deepEqual(rows.map((r: any) => r.where), ['this Kriya', 'studio-mac']);
  const t = table(rows);
  assert.match(t.text, /\| kriya-one-public \| this Kriya \| 45,608 \| \$0\.23 \| 3 \|/);
  assert.match(t.text, /\*\*46,608\*\*/);
});

test('a gortex home: its ledger by repo, dollars at the input price, --since', () => {
  const home = tmpDir('kriya-gxsav-');
  const fs = require_fs();
  fs.mkdirSync(path.join(home, '.gortex'));
  const db = new DatabaseSync(path.join(home, '.gortex', 'sidecar.sqlite'));
  db.exec('CREATE TABLE savings_events (id INTEGER PRIMARY KEY, ts INTEGER, session_id TEXT, tool TEXT, repo TEXT, language TEXT, model TEXT, client TEXT, returned INTEGER, saved INTEGER)');
  const ins = db.prepare('INSERT INTO savings_events (ts, tool, repo, returned, saved) VALUES (?, ?, ?, ?, ?)');
  const ns = (iso: string) => BigInt(Date.parse(iso)) * 1_000_000n;
  ins.run(ns('2026-11-01T00:00:00Z'), 'explore', 'old', 10, 999_999);
  ins.run(ns('2026-12-05T00:00:00Z'), 'search_symbols', 'kriya-one-public', 100, 200_000);
  ins.run(ns('2026-12-06T00:00:00Z'), 'get_callers', 'kriya-one-public', 100, 100_000);
  db.close();
  const out = execFileSync(process.execPath, [SCRIPT, '--since', '2026-12-01', home], { encoding: 'utf8' });
  assert.match(out, /\| kriya-one-public \| .* \| 300,000 \| \$1\.50 \| 2 \|/);
  assert.doesNotMatch(out, /old/);
});

function require_fs() {
  return process.getBuiltinModule('node:fs') as typeof import('node:fs');
}
