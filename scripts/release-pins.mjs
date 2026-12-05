#!/usr/bin/env node
// A release never ships with a placeholder pin (0.4.12). A model whose files aren't published yet is pinned as
// 'REPLACE_WITH_…' (e.g. Rumble-2-Flash's REVISIONS entry in server/voicemodels.ts until its Hugging Face repo
// exists); replace it with the real commit SHA before the release.
//   node scripts/release-pins.mjs --check [--repo DIR]   exit 1, naming each file:line, while a placeholder is left
// Run by scripts/release.mjs (every real release, not --dry-run) and by the pre-push guard for main and tags
// (scripts/install-hooks.sh). ci:local doesn't: the release gates run before the model is uploaded.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const PIN_FILES = ['server/voicemodels.ts'];

/** The lines of `text` that pin something to a 'REPLACE_WITH_…' value (comments that name it don't count). */
export function placeholderPins(text) {
  const out = [];
  text.split('\n').forEach((l, i) => {
    const code = l.replace(/\/\/.*$/, '');
    if (/['"`]REPLACE_WITH_[A-Z0-9_]*['"`]/.test(code)) out.push({ line: i + 1, text: l.trim() });
  });
  return out;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values: o } = parseArgs({ options: { check: { type: 'boolean', default: false }, repo: { type: 'string' } } });
  const repo = o.repo ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const found = [];
  for (const f of PIN_FILES) {
    const p = path.join(repo, f);
    if (!fs.existsSync(p)) continue;
    for (const h of placeholderPins(fs.readFileSync(p, 'utf8'))) found.push(`${f}:${h.line}: ${h.text}`);
  }
  if (found.length) {
    console.error(`release-pins: placeholder pin(s) left; put the published repo's commit SHA in their place first:\n  ${found.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`release-pins: no placeholder pins (${PIN_FILES.join(', ')})`);
}
