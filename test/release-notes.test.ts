// scripts/release-notes.mjs: release notes say only what shipped. A "## Coming next" (roadmap) section in
// docs/WHATS-NEW.md is refused by --check, and nothing generated from the notes (README, GitHub Release) promises
// what's coming.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
// @ts-expect-error: a plain .mjs script, no types
import { check, githubNotes, parseChangelog, parseWhatsNew, readmeSection } from '../scripts/release-notes.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f: string) => fs.readFileSync(path.join(root, f), 'utf8');

const notesText = (extra = '') =>
  `# What's new\n\n${extra}## 0.4.8 (2026-12-02)\n\n> The first open-source release.\n\n### Install\n\n- Install with one command.\n`;
const changelogText = '# Changelog\n\n## Unreleased\n\n## 0.4.8 (2026-12-02)\n\nThe first open-source release.\n';

test('--check passes notes without a "Coming next" section', () => {
  const notes = parseWhatsNew(notesText());
  const changelog = parseChangelog(changelogText);
  assert.deepEqual(check(notes, changelog, readmeSection(notes.versions[0])), []);
});

test('--check refuses a "## Coming next" section: release notes say only what shipped', () => {
  const notes = parseWhatsNew(notesText('## Coming next\n\n> Planned.\n\n- **Something**: later.\n\n'));
  const changelog = parseChangelog(changelogText);
  const errs: string[] = check(notes, changelog, readmeSection(notes.versions[0]));
  assert.equal(errs.length, 1);
  assert.match(errs[0], /Coming next/);
});

test('the README section and the GitHub notes do not mention what is coming', () => {
  const notes = parseWhatsNew(notesText());
  const changelog = parseChangelog(changelogText);
  assert.doesNotMatch(readmeSection(notes.versions[0]), /coming/i);
  assert.doesNotMatch(githubNotes('0.4.8', notes, changelog), /coming/i);
});

test('this tree: docs/WHATS-NEW.md and README.md have no "Coming next", and --check passes', () => {
  assert.doesNotMatch(read('docs/WHATS-NEW.md'), /^## Coming next/m);
  assert.doesNotMatch(read('README.md'), /coming next/i);
  const notes = parseWhatsNew(read('docs/WHATS-NEW.md'));
  assert.deepEqual(check(notes, parseChangelog(read('CHANGELOG.md')), read('README.md')), []);
});
