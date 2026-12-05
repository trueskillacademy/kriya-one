// The sources of a release as one Release asset: `git archive` of the tag v<version> (kriya-one-<version>/ inside),
// gzipped by git itself (no timestamp), so the same tag gives the same bytes and the same line in SHA256SUMS.
// No tag yet (npm run release without --git-tag): HEAD, which is the commit the tag goes on; a tag v<version> that
// is on another commit is refused (the asset would not be the release's source).
//   sourceArchive({ repo, version, out }) → { name, ref, sha256, note }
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
  const r = spawnSync('git', ['archive', '--format=tar.gz', `--prefix=kriya-one-${version}/`, '-o', file, ref], { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git archive ${ref} failed: ${r.stderr.trim()}`);
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  return { name, ref, sha256, note };
}
