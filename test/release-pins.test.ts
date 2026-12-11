// 0.4.12: a release never ships with a placeholder pin. Rumble-2-Flash's REVISIONS entry
// (server/voicemodels.ts) is `REPLACE_WITH_HF_COMMIT_SHA` until the model repo is on Hugging Face; the release
// (scripts/release.mjs, not a --dry-run) and the pre-push guard for main and tags (scripts/install-hooks.sh) refuse it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
// @ts-expect-error: a plain .mjs script, no types
import { placeholderPins } from '../scripts/release-pins.mjs';
import { tmpDir } from './harness.ts';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('placeholderPins finds a REPLACE_WITH_… pin and nothing in real ones', () => {
  const bad = "export const REVISIONS = {\n  'a/b': '0123456789abcdef0123456789abcdef01234567',\n  'kriya-local/rumble-2-flash-web': 'REPLACE_WITH_HF_COMMIT_SHA',\n};\n";
  assert.deepEqual(placeholderPins(bad), [{ line: 3, text: "'kriya-local/rumble-2-flash-web': 'REPLACE_WITH_HF_COMMIT_SHA'," }]);
  assert.deepEqual(placeholderPins(bad.replace('REPLACE_WITH_HF_COMMIT_SHA', 'fedcba9876543210fedcba9876543210fedcba98')), []);
  // A comment that names the placeholder (how to fill it in) is not a pin.
  assert.deepEqual(placeholderPins("// put the SHA in place of REPLACE_WITH_HF_COMMIT_SHA\nconst x = 1;\n"), []);
});

test('release-pins --check: exit 1 naming the file and line while a placeholder is in the tree, 0 once it is gone', () => {
  const src = fs.readFileSync(path.join(REPO, 'server/voicemodels.ts'), 'utf8');
  const r = spawnSync('node', [path.join(REPO, 'scripts/release-pins.mjs'), '--check'], { cwd: REPO, encoding: 'utf8' });
  if (placeholderPins(src).length) {
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /server\/voicemodels\.ts:\d+: .*REPLACE_WITH_/);
    assert.match(r.stderr, /commit SHA/);
  } else assert.equal(r.status, 0, r.stderr);
  // The same check on a copy of the repo's files with a real SHA passes, and with the placeholder fails.
  const d = tmpDir('kriya-release-pins-');
  fs.mkdirSync(path.join(d, 'server'));
  fs.writeFileSync(path.join(d, 'server/voicemodels.ts'), src.replace(/'REPLACE_WITH_[A-Z_]+'/g, "'fedcba9876543210fedcba9876543210fedcba98'"));
  assert.equal(spawnSync('node', [path.join(REPO, 'scripts/release-pins.mjs'), '--check', '--repo', d], { encoding: 'utf8' }).status, 0);
  fs.writeFileSync(path.join(d, 'server/voicemodels.ts'), "export const REVISIONS = {\n  'x/y': 'REPLACE_WITH_HF_COMMIT_SHA',\n};\n");
  assert.equal(spawnSync('node', [path.join(REPO, 'scripts/release-pins.mjs'), '--check', '--repo', d], { encoding: 'utf8' }).status, 1);
});

test('the release (not a --dry-run) and the pre-push guard for main and tags run the pins check', () => {
  const rel = fs.readFileSync(path.join(REPO, 'scripts/release.mjs'), 'utf8');
  const at = rel.indexOf('release-pins.mjs');
  assert.ok(at > 0, 'release.mjs runs scripts/release-pins.mjs');
  assert.ok(at < rel.indexOf("run('node', [file('scripts/portal-stage.mjs')"), 'before anything is built');
  assert.match(rel.slice(at - 300, at + 300), /!dry/);
  const hook = fs.readFileSync(path.join(REPO, 'scripts/install-hooks.sh'), 'utf8');
  assert.match(hook, /REPLACE_WITH_/);
  assert.match(hook, /git show "\$sha:server\/voicemodels\.ts"/);
});

test('the pre-push guard refuses a main push of a commit with a placeholder pin, even with a ci:local stamp', () => {
  const d = tmpDir('kriya-release-pins-hook-');
  const git = (...a: string[]) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: d, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git('init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(d, 'scripts'));
  fs.mkdirSync(path.join(d, 'server'));
  fs.copyFileSync(path.join(REPO, 'scripts/install-hooks.sh'), path.join(d, 'scripts/install-hooks.sh'));
  fs.writeFileSync(path.join(d, 'server/voicemodels.ts'), "export const REVISIONS = {\n  'x/y': 'REPLACE_WITH_HF_COMMIT_SHA',\n};\n");
  git('add', '-A');
  git('commit', '-qm', 'placeholder');
  const bad = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(d, 'server/voicemodels.ts'), "export const REVISIONS = {\n  'x/y': 'fedcba9876543210fedcba9876543210fedcba98',\n};\n");
  git('commit', '-qam', 'pinned');
  const good = git('rev-parse', 'HEAD');
  assert.equal(spawnSync('sh', ['scripts/install-hooks.sh'], { cwd: d, encoding: 'utf8' }).status, 0);
  const stamps = path.join(d, '.git/kriya-ci-local');
  fs.mkdirSync(stamps);
  for (const s of [bad, good]) fs.writeFileSync(path.join(stamps, s), '');
  const hook = (sha: string, ref: string) => spawnSync('sh', ['.git/hooks/pre-push', 'origin', 'x'], { cwd: d, encoding: 'utf8', input: `refs/heads/main ${sha} ${ref} 0000000000000000000000000000000000000000\n`, env: { ...process.env, KRIYA_PUSH_WITHOUT_CI: '' } });
  const r = hook(bad, 'refs/heads/main');
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /REPLACE_WITH_/);
  assert.equal(hook(bad, 'refs/tags/v9.9.9').status, 1);
  assert.equal(hook(bad, 'refs/heads/ws/x').status, 0, 'other branches push freely');
  assert.equal(hook(good, 'refs/heads/main').status, 0, hook(good, 'refs/heads/main').stderr);
});
