import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// The real Mac on the 0.5.0 RC (mac-rc050-verify REPORT.md, 2b): the one-liner printed
//   install-app.sh: line 188: …/Kriya-One-0.5.0-arm64-unsigned.zip.part: No such file or directory
// In `_d=$(wc -c <"$PART" 2>/dev/null …)` the shell opens <"$PART" before 2>/dev/null applies, the first time round
// the progress loop, before curl has created the file. This runs the script's own download loop (taken from
// deploy/one/install-app.sh, not a copy of it) while the .part file doesn't exist yet, then once it does.

const SCRIPT = path.join(import.meta.dirname, '..', 'deploy', 'one', 'install-app.sh');
const src = fs.readFileSync(SCRIPT, 'utf8');

/** The progress loop over the .part file, exactly as the script has it. */
const loop = src.match(/^while kill -0 "\$_cp" 2>\/dev\/null; do\n[\s\S]*?^done$/m)?.[0] ?? '';

test('install-app.sh: the download loop is where the Mac saw the message', () => {
  assert.ok(loop, 'found the progress loop in install-app.sh');
  assert.match(loop, /wc -c/);
  assert.match(loop, /"\$PART"/);
});

test('install-app.sh: no "No such file or directory" while curl hasn’t created the .part file yet; then the size', () => {
  const dir = tmpDir('upa-inst-part-');
  const part = path.join(dir, 'Kriya-One-0.5.0-arm64-unsigned.zip.part');
  const progress = path.join(dir, 'progress.txt');
  // curl's stand-in: the file appears after ~1.5 s (as a slow first byte does), the loop polls every second.
  const sh = `set -u
PART=${JSON.stringify(part)}; V=0.5.0; TOTAL=4096
progress() { printf '%s %s\\n' "$1" "\${3:-}" >> ${JSON.stringify(progress)}; }
( sleep 1.5; head -c 2048 /dev/zero > "$PART"; sleep 1.2 ) &
_cp=$!
${loop}
`;
  const r = spawnSync('bash', ['-c', sh], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /No such file or directory/, `stderr: ${r.stderr}`);
  assert.equal(r.stderr, '');
  const sizes = fs.readFileSync(progress, 'utf8').trim().split('\n').map((l) => l.split(' ')[1]);
  assert.equal(sizes[0], '0', 'before the file exists: 0 bytes');
  assert.ok(sizes.includes('2048'), `then its size: ${sizes.join(',')}`);
});

// shellcheck as lint-sh runs it: installed, else the koalaman/shellcheck:stable image.
const REPO = path.resolve(import.meta.dirname, '..');
const local = spawnSync('shellcheck', ['--version']).status === 0;
const docker = !local && spawnSync('docker', ['image', 'inspect', 'koalaman/shellcheck:stable'], { stdio: 'ignore' }).status === 0;
test('install-app.sh stays shellcheck-clean', { skip: local || docker ? false : 'no shellcheck and no koalaman/shellcheck image (npm run lint checks it)' }, () => {
  const args = ['-s', 'bash', 'deploy/one/install-app.sh'];
  const r = local ? spawnSync('shellcheck', args, { cwd: REPO, encoding: 'utf8' }) : spawnSync('docker', ['run', '--rm', '-v', `${REPO}:/mnt:ro`, '-w', '/mnt', 'koalaman/shellcheck:stable', ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
