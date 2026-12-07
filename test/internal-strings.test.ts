// The repository is public: no names of the maintainers' own machines, their private addresses, tailnet names or
// job folders, and no personal names, in any tracked file (code, docs, tests, fixtures). 0.4.14 and 0.4.15 each caught
// some only at the release's image scan; this keeps them out of every commit. Examples use neutral names
// (server-main, gpu-01, desk, 192.168.1.50, 10.0.0.7).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PATTERNS: [string, RegExp][] = [
  ['a machine name', /\bspark-(master|[a-d])\b|\bskullsaint\b/i],
  ['a private 10.10.x address', /\b10\.10\.\d{1,3}\.\d{1,3}\b/],
  ["a tailnet name", /\btail(?!1234\.)[0-9a-f]{4,}\.ts\.net\b/i],
  ['a job folder', /~\/kriya-jobs\/host-jobs\//],
  ['a personal name', /\bAbhi\b|\babhis-/],
];
// Files that name the patterns themselves (the checks).
const ALLOWED = new Set(['test/internal-strings.test.ts', 'test/archmap.test.ts', 'scripts/release-notes.mjs']);

test('no internal machine names, addresses, job folders or personal names in tracked files', () => {
  const files = execFileSync('git', ['-C', REPO, 'ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
  const hits: string[] = [];
  for (const f of files) {
    if (ALLOWED.has(f)) continue;
    let s: string;
    try {
      const buf = fs.readFileSync(path.join(REPO, f));
      if (buf.includes(0)) continue; // binary
      s = buf.toString('utf8');
    } catch {
      continue;
    }
    for (const [what, re] of PATTERNS) {
      const m = re.exec(s);
      if (m) hits.push(`${f}:${s.slice(0, m.index).split('\n').length}: ${what} (${m[0]})`);
    }
  }
  assert.deepEqual(hits, []);
});
