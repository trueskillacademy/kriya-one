#!/usr/bin/env node
// shellcheck on every shell script in the repo: the tracked *.sh files plus the extensionless ones that start with a
// sh/bash shebang (bin/upa, deploy/one/kriya-native.sh, ...). Uses shellcheck when it is installed (CI: apt install shellcheck);
// else the koalaman/shellcheck:stable Docker image when Docker is there; else it says so and checks nothing.
// An intended split or a single-quoted $ gets a `# shellcheck disable=SCnnnn # why` line, never a blanket exclude.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tracked = spawnSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: REPO, encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
const SHEBANG = /^#!\s*(\/usr\/bin\/env\s+)?(\/bin\/|\/usr\/bin\/)?(ba)?sh\b/;
const isShell = (f) => {
  if (f.includes('node_modules/') || f.startsWith('dist/')) return false;
  if (f.endsWith('.sh')) return true;
  if (path.extname(f)) return false;
  try {
    const fd = fs.openSync(path.join(REPO, f), 'r');
    const buf = Buffer.alloc(64);
    fs.readSync(fd, buf, 0, 64, 0);
    fs.closeSync(fd);
    return SHEBANG.test(buf.toString('utf8'));
  } catch {
    return false;
  }
};
const files = tracked.filter(isShell);
const args = ['-x', '-P', 'SCRIPTDIR', ...files];
let r = spawnSync('shellcheck', args, { cwd: REPO, encoding: 'utf8' });
let how = 'shellcheck';
if (r.error) {
  r = spawnSync('docker', ['run', '--rm', '-v', `${REPO}:/mnt:ro`, '-w', '/mnt', 'koalaman/shellcheck:stable', ...args], { cwd: REPO, encoding: 'utf8' });
  how = 'shellcheck in Docker';
  // Docker itself failing (not there, no daemon, no image and no network) is not a finding: shellcheck exits 1 with output.
  if (r.error || (r.status !== 0 && !r.stdout)) {
    console.log(`lint-sh: shellcheck isn't installed and Docker can't run koalaman/shellcheck; ${files.length} scripts not checked`);
    process.exit(0);
  }
}
process.stdout.write(r.stdout);
console.log(`lint-sh: ${files.length} scripts ${r.status === 0 ? 'OK' : 'with findings'} (${how})`);
process.exit(r.status === 0 ? 0 : 1);
