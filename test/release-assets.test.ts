// REL1 (0.4.12): the release's loose ends from 0.4.11.
// - scripts/release-source.mjs: the sources tarball asset, `git archive` of the tag v<version>
//   (kriya-one-<version>-source.tar.gz, kriya-one-<version>/ inside), the same bytes every time, in SHA256SUMS.
// U6 (native-only): release.mjs ships native artifacts only: the installers, the native launchers, the app bundle
// (the source tarball, which Kriya Native's self-updater installs), latest.json and SHA256SUMS; no image.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
// @ts-expect-error: a plain .mjs script, no types
import { sourceArchive } from '../scripts/release-source.mjs';
import { tmpDir } from './harness.ts';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = tmpDir('kriya-release-assets-');
const git = (cwd: string, ...a: string[]) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...a], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
function repo() {
  const d = fs.mkdtempSync(path.join(ROOT, 'repo-'));
  git(d, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(d, 'VERSION'), '1.2.3\n');
  fs.mkdirSync(path.join(d, 'server'));
  fs.writeFileSync(path.join(d, 'server', 'a.ts'), 'export const a = 1;\n');
  git(d, 'add', '.');
  git(d, 'commit', '-q', '-m', 'Kriya One 1.2.3');
  return d;
}
const sha = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const tarList = (f: string) => spawnSync('tar', ['-tzf', f], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);

test('sources tarball: git archive of the tag, kriya-one-<version>/ inside, tracked files only, the same bytes twice', () => {
  const d = repo();
  git(d, 'tag', '-a', 'v1.2.3', '-m', 'Kriya One 1.2.3');
  fs.writeFileSync(path.join(d, 'untracked.txt'), 'not in the release\n');
  const out1 = fs.mkdtempSync(path.join(ROOT, 'out-'));
  const out2 = fs.mkdtempSync(path.join(ROOT, 'out-'));
  const a = sourceArchive({ repo: d, version: '1.2.3', out: out1 });
  const b = sourceArchive({ repo: d, version: '1.2.3', out: out2 });
  assert.equal(a.name, 'kriya-one-1.2.3-source.tar.gz');
  assert.equal(a.ref, 'v1.2.3');
  assert.deepEqual(tarList(path.join(out1, a.name)).sort(), ['kriya-one-1.2.3/', 'kriya-one-1.2.3/BUILD_ID', 'kriya-one-1.2.3/VERSION', 'kriya-one-1.2.3/server/', 'kriya-one-1.2.3/server/a.ts']);
  assert.equal(sha(path.join(out1, a.name)), sha(path.join(out2, b.name)), 'reproducible');
  assert.equal(a.sha256, sha(path.join(out1, a.name)));
});

test('NAT-PUB1: the sources tarball carries BUILD_ID (<version>+<commit>.<commit time>), so a Linux /healthz build is not null', () => {
  const d = repo();
  git(d, 'tag', '-a', 'v1.2.3', '-m', 'Kriya One 1.2.3');
  const out = fs.mkdtempSync(path.join(ROOT, 'out-'));
  const a = sourceArchive({ repo: d, version: '1.2.3', out });
  const head = git(d, 'rev-parse', 'HEAD');
  assert.match(a.build, new RegExp(`^1\\.2\\.3\\+${head.slice(0, 12)}\\.\\d{8}T\\d{6}Z$`));
  const r = spawnSync('tar', ['-xzOf', path.join(out, a.name), 'kriya-one-1.2.3/BUILD_ID'], { encoding: 'utf8' });
  assert.equal(r.stdout, `${a.build}\n`);
  // What the server reads (server/config.ts readBuildId accepts it).
  assert.match(a.build, /^[0-9A-Za-z][0-9A-Za-z.+_:-]{0,119}$/);
});

test('NAT-LNX2: release.mjs takes the Linux desktop app (dist/linux-native: .AppImage, .deb) into the assets and SHA256SUMS', () => {
  const src = fs.readFileSync(path.join(REPO, 'scripts/release.mjs'), 'utf8');
  // NAT-MACX64: and the Intel Mac app from the GitHub workflow's artifact (dist/macos-native-x64).
  assert.match(src, /\['dist\/macos-native', 'dist\/macos-native-x64', 'dist\/windows-native', 'dist\/linux-native'\]/);
  assert.match(src, /exe\|AppImage\|deb\)\$\/\.test\(f\)/);
});

test('sources tarball: no tag yet is HEAD (the tag goes on HEAD); a tag on another commit is refused', () => {
  const d = repo();
  const out = fs.mkdtempSync(path.join(ROOT, 'out-'));
  const a = sourceArchive({ repo: d, version: '1.2.3', out });
  assert.equal(a.ref, 'HEAD');
  assert.match(a.note, /no tag v1\.2\.3 yet/);
  git(d, 'tag', '-a', 'v1.2.3', '-m', 'x');
  fs.writeFileSync(path.join(d, 'VERSION'), '1.2.4\n');
  git(d, 'commit', '-qam', 'next');
  assert.throws(() => sourceArchive({ repo: d, version: '1.2.3', out }), /v1\.2\.3 is .* not HEAD/);
});

test('release.mjs: the sources tarball is a Release asset and has its line in SHA256SUMS', () => {
  const src = fs.readFileSync(path.join(REPO, 'scripts/release.mjs'), 'utf8');
  assert.match(src, /import \{ sourceArchive \} from '\.\/release-source\.mjs'/);
  // CHANGELOG.md too: every file of the Release is in SHA256SUMS (NAT-PKG1's --release check).
  assert.match(src, /const names = \[\.\.\.assets, \.\.\.bundles, source\.name, 'latest\.json', 'CHANGELOG\.md', \.\.\.sboms\]/);
  assert.match(src, /scripts\/package-check\.mjs'\), \.\.\.args\]/, 'the package check runs in the release');
  assert.doesNotMatch(src, /docker|ghcr|build-arch|layer-scan|imagetools/i, 'no image step in the release');
  const doc = fs.readFileSync(path.join(REPO, 'docs/RELEASING.md'), 'utf8');
  assert.match(doc, /kriya-one-X\.Y\.Z-source\.tar\.gz/);
});
