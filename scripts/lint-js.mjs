#!/usr/bin/env node
// Syntax check of every plain JavaScript file (the panels' web/, the launchpad's web/, tools, scripts, bin) with
// `node --check`. The TypeScript side is checked by tsc (npm run lint). No dependencies.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = spawnSync('git', ['ls-files', '-co', '--exclude-standard', '*.js', '*.mjs'], { cwd: REPO, encoding: 'utf8' })
  .stdout.split('\n')
  .filter(Boolean);
let bad = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, ['--check', f], { cwd: REPO, encoding: 'utf8' });
  if (r.status !== 0) {
    bad++;
    process.stderr.write(`✖ ${f}\n${r.stderr}\n`);
  }
}
console.log(`lint-js: ${files.length - bad}/${files.length} files OK`);
process.exit(bad ? 1 : 0);
