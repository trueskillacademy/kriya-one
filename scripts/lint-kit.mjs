#!/usr/bin/env node
// The panels' web code asks with the kit's confirm (web/kit/kit.js: a styled, accessible dialog), never with the
// browser's window.confirm. A file may call a bare confirm(…) only when it imports confirm from the kit.
// `npm run lint` runs this; test/kit.test.ts runs check() on samples. No dependencies.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = /^web\/(vendor|pdfview)\//; // bundled third-party code (the launchpad's own web/ is another app)

/** The problems in one file's source: [{ line, text }]. */
export function check(src) {
  const kitConfirm = /import\s*\{[^}]*\bconfirm\b[^}]*\}\s*from\s*['"](?:[^'"]*\/)?kit\.js['"]/.test(src);
  const out = [];
  src.split('\n').forEach((text, i) => {
    const code = text.replace(/\/\/.*$/, '').replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""'); // drop comments and strings
    if (/\b(window|globalThis|self)\s*\.\s*confirm\s*\(/.test(code)) out.push({ line: i + 1, text: text.trim(), why: 'window.confirm' });
    else if (!kitConfirm && /(^|[^\w.$])confirm\s*\(/.test(code) && !/\bfunction\s+confirm\s*\(/.test(code)) out.push({ line: i + 1, text: text.trim(), why: 'confirm() without importing it from kit/kit.js' });
  });
  return out;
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
  const files = spawnSync('git', ['ls-files', '-co', '--exclude-standard', 'web/*.js', 'web/**/*.js'], { cwd: REPO, encoding: 'utf8' })
    .stdout.split('\n')
    .filter((f) => f && !SKIP.test(f) && f !== 'web/kit/kit.js');
  let bad = 0;
  for (const f of [...new Set(files)]) {
    for (const p of check(fs.readFileSync(path.join(REPO, f), 'utf8'))) {
      bad++;
      process.stderr.write(`✖ ${f}:${p.line}: ${p.why}: use the kit's confirm (import { confirm } from './kit/kit.js')\n    ${p.text.slice(0, 160)}\n`);
    }
  }
  console.log(`lint-kit: ${bad ? `${bad} window.confirm call(s)` : 'no window.confirm'} in ${files.length} files`);
  process.exit(bad ? 1 : 0);
}
