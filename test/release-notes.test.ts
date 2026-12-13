// scripts/release-notes.mjs: release notes say only what shipped. A "## Coming next" (roadmap) section in
// docs/WHATS-NEW.md is refused by --check, and nothing generated from the notes (README, GitHub Release) promises
// what's coming. GitHub Release notes also preserve/include "Known advisories" and fail the gate if dropped.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
// @ts-expect-error: a plain .mjs script, no types
import { OPEN_ADVISORIES } from '../scripts/advisories.mjs';
// @ts-expect-error: a plain .mjs script, no types
import { check, githubNotes, parseChangelog, parseWhatsNew, readmeSection, verifyGithubNotes, visibleGithubNotes } from '../scripts/release-notes.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f: string) => fs.readFileSync(path.join(root, f), 'utf8');
const SCRIPT = path.join(root, 'scripts', 'release-notes.mjs');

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
  assert.deepEqual(check(notes, parseChangelog(read('CHANGELOG.md')), read('README.md'), { openAdvisories: OPEN_ADVISORIES }), []);
});

test('githubNotes does not duplicate Known advisories when WHATS-NEW.md already includes it', () => {
  const notes = parseWhatsNew(
    `# What's new\n\n## 0.4.17 (2026-12-10)\n\n> Summary.\n\n### Security\n\n- **Known security advisories not fixed yet**: npm keeps tar 7.5.24.\n`,
  );
  const changelog = parseChangelog(
    `# Changelog\n\n## 0.4.17 (2026-12-10)\n\nSummary.\n\n### Security\n\n- **Known security advisories not fixed yet**:\n  - npm keeps tar 7.5.24.\n`,
  );
  const gh = githubNotes('0.4.17', notes, changelog, {
    openAdvisories: [{ pkg: 'tar', major: 7, copies: { npm: '/path' }, open: 'stays on tar 7.5.24' }],
  });
  const vis = visibleGithubNotes(gh);
  assert.match(vis, /Known security advisories not fixed yet/);
  assert.doesNotMatch(vis, /^### Known advisories$/m);
});

test('githubNotes preserves Known advisories from an existing github.md when WHATS-NEW.md omits it', () => {
  const notes = parseWhatsNew(notesText());
  const changelog = parseChangelog(changelogText);
  const existing = `**Old summary**\n\n### Install\n\n- Install.\n\n### Known advisories\n\n- npm keeps tar 7.5.24 until npm supports tar 8.\n\nInstall or update: ...\n`;
  const gh = githubNotes('0.4.8', notes, changelog, { existing });
  const vis = visibleGithubNotes(gh);
  assert.match(vis, /^### Known advisories$/m);
  assert.match(vis, /npm keeps tar 7\.5\.24/);
  assert.deepEqual(verifyGithubNotes('0.4.8', gh, { notes, changelog, existing }), []);
});

test('githubNotes includes Known advisories from CHANGELOG.md or OPEN_ADVISORIES when WHATS-NEW.md omits it', () => {
  const notes = parseWhatsNew(notesText());
  const clWithAdv = parseChangelog(
    `# Changelog\n\n## 0.4.8 (2026-12-02)\n\nSummary.\n\n### Security\n\n- **Not fixed yet: npm keeps tar 7.5.24**, awaiting upstream.\n`,
  );
  const fromChangelog = githubNotes('0.4.8', notes, clWithAdv);
  assert.match(visibleGithubNotes(fromChangelog), /^### Known advisories$/m);
  assert.match(visibleGithubNotes(fromChangelog), /Not fixed yet: npm keeps tar 7\.5\.24/);

  const clPlain = parseChangelog(changelogText);
  const openAdvisories = [{ pkg: 'tar', major: 7, copies: { "the image's npm": '/path' }, open: 'CVE-2026-140118 remains in npm only.' }];
  const fromOpen = githubNotes('0.4.8', notes, clPlain, { openAdvisories });
  assert.match(visibleGithubNotes(fromOpen), /^### Known advisories$/m);
  assert.match(visibleGithubNotes(fromOpen), /CVE-2026-140118 remains in npm only\./);
});

test('verifyGithubNotes and --check fail when Known advisories is stripped from visible github.md', () => {
  const notes = parseWhatsNew(notesText());
  const changelog = parseChangelog(
    `# Changelog\n\n## 0.4.8 (2026-12-02)\n\nSummary.\n\n### Security\n\n- **Known security advisories not fixed yet**:\n  - npm keeps tar 7.5.24.\n`,
  );
  const openAdvisories = [{ pkg: 'tar', major: 7, copies: { npm: '/path' }, open: 'CVE-2026-140118' }];
  const stripped = `**The first open-source release.**\n\n### Install\n\n- Install with one command.\n\n<details><summary>Full changelog</summary>\n\n- **Known security advisories not fixed yet**:\n  - npm keeps tar 7.5.24.\n\n</details>\n`;

  const errs: string[] = verifyGithubNotes('0.4.8', stripped, { notes, changelog, openAdvisories });
  assert.equal(errs.length, 1);
  assert.match(errs[0], /dropped the "Known advisories" section/);
  assert.match(errs[0], /OPEN_ADVISORIES/);
  assert.match(errs[0], /CHANGELOG\.md/);

  const checkErrs: string[] = check(notes, changelog, readmeSection(notes.versions[0]), {
    openAdvisories,
    githubMd: stripped,
  });
  assert.equal(checkErrs.length, 1);
  assert.match(checkErrs[0], /dropped the "Known advisories" section/);
});

test('CLI: --github includes Known advisories and --check-github fails when stripped while one is open', async () => {
  const gh = spawnSync('node', [SCRIPT, '--github'], { cwd: root, encoding: 'utf8' });
  assert.equal(gh.status, 0, gh.stderr);
  // The newest notes carry the section exactly while an advisory is open (scripts/advisories.mjs). Native 0.5 has none
  // (4ea32fe emptied OPEN_ADVISORIES with the image), so its notes must not invent one.
  if (OPEN_ADVISORIES.length) assert.match(visibleGithubNotes(gh.stdout), /Known security advisories not fixed yet/);
  else assert.doesNotMatch(visibleGithubNotes(gh.stdout), /Known security advisories not fixed yet/);
  assert.doesNotMatch(visibleGithubNotes(gh.stdout), /^### Known advisories$/m);

  // 0.4.16 WHATS-NEW omitted the "Known advisories" heading while CHANGELOG had "Not fixed yet"
  const gh16 = spawnSync('node', [SCRIPT, '--github', '0.4.16'], { cwd: root, encoding: 'utf8' });
  assert.equal(gh16.status, 0, gh16.stderr);
  assert.match(visibleGithubNotes(gh16.stdout), /^### Known advisories$/m);
  assert.match(visibleGithubNotes(gh16.stdout), /Not fixed yet: the image's own npm keeps tar 7\.5\.24/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-rel-notes-'));
  try {
    const okFile = path.join(tmp, 'ok.md');
    const badFile = path.join(tmp, 'bad.md');
    fs.writeFileSync(okFile, gh.stdout);
    const stripped = gh.stdout.replace(/- \*\*Known security advisories[\s\S]*?(?=\n### |\nInstall or update:)/, '');
    fs.writeFileSync(badFile, stripped);

    const pass = spawnSync('node', [SCRIPT, '--check-github', okFile], { cwd: root, encoding: 'utf8' });
    assert.equal(pass.status, 0, pass.stderr);

    // The gate fails a stripped file only while an advisory is open (scripts/advisories.mjs). The native release has
    // none: the only one was the Docker image's own npm (tar 7), and that image is gone.
    // @ts-ignore: a plain .mjs script
    const { OPEN_ADVISORIES } = await import('../scripts/advisories.mjs');
    const gate = spawnSync('node', [SCRIPT, '--check-github', badFile], { cwd: root, encoding: 'utf8' });
    if (OPEN_ADVISORIES.length) {
      assert.notEqual(gate.status, 0);
      assert.match(gate.stderr, /dropped the "Known advisories" section/);
    } else assert.equal(gate.status, 0, gate.stderr);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('release.mjs preserves existing github.md and runs --check-github gate', () => {
  const rel = read('scripts/release.mjs');
  assert.match(rel, /'--existing', ghPath/);
  assert.match(rel, /'--check-github', ghPath, baseVersion/);
  assert.match(rel, /failed Known advisories gate/);
});
