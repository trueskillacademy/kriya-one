// The sources of a release as one Release asset: `git archive` of the tag v<version> (kriya-one-<version>/ inside),
// gzipped by git itself (no timestamp), so the same tag gives the same bytes and the same line in SHA256SUMS.
// No tag yet (npm run release without --git-tag): HEAD, which is the commit the tag goes on; a tag v<version> that
// is on another commit is refused (the asset would not be the release's source).
//   sourceArchive({ repo, version, out }) → { name, ref, sha256, note, build }
// BUILD_ID (NAT-PUB1) is added at the archive's root: git archive --add-virtual-file (git 2.39+).
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function sourceArchive({ repo, version, out }) {
  const git = (...a) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' });
  const tag = `v${version}`;
  const head = git('rev-parse', 'HEAD').stdout.trim();
  const tagged = git('rev-parse', '-q', '--verify', `refs/tags/${tag}^{commit}`);
  let ref = tag;
  let note = '';
  if (tagged.status !== 0) {
    ref = 'HEAD';
    note = `no tag ${tag} yet: the archive is of HEAD (${head.slice(0, 7)}), the commit the tag goes on`;
  } else if (tagged.stdout.trim() !== head) {
    throw new Error(`${tag} is ${tagged.stdout.trim().slice(0, 7)}, not HEAD (${head.slice(0, 7)}): check out the tag to make its sources`);
  }
  const name = `kriya-one-${version}-source.tar.gz`;
  fs.mkdirSync(out, { recursive: true });
  const file = path.join(out, name);
  // NAT-PUB1: the app's BUILD_ID (what /healthz reports as `build`, NAT-UPG2), as the Mac and Windows packagers write
  // it, from the commit itself (its id and commit time, not the clock), so the same tag still gives the same bytes.
  const build = buildIdOf(repo, version, ref);
  const r = spawnSync('git', ['archive', '--format=tar.gz', `--prefix=kriya-one-${version}/`, `--add-virtual-file=kriya-one-${version}/BUILD_ID:${build}\n`, '-o', file, ref], { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git archive ${ref} failed: ${r.stderr.trim()}`);
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  return { name, ref, sha256, note, build };
}

/** <version>+<commit, 12 hex>.<the commit's UTC time, YYYYMMDDTHHMMSSZ>: the BUILD_ID of the sources of `ref`. */
export function buildIdOf(repo, version, ref = 'HEAD') {
  const r = spawnSync('git', ['log', '-1', '--format=%H %ct', ref], { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git log ${ref} failed: ${r.stderr.trim()}`);
  const [sha, ct] = r.stdout.trim().split(' ');
  const t = new Date(Number(ct) * 1000).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  return `${version}+${sha.slice(0, 12)}.${t}`;
}
