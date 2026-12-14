// NAT-MACMIN1 · the Apple-chip app said it runs on macOS 13.0 (LSMinimumSystemVersion) but bundles Node.js 24, which
// needs macOS 13.5: on 13.0–13.4 the app opened and its server could not start. The app now says 13.5, the one-line
// installer stops with a clear message on an older macOS before downloading anything, and the docs say 13.5.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './harness.ts';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = tmpDir('kriya-nat-macmin1-');
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

describe('NAT-MACMIN1 macOS 13.5 or newer', () => {
  test('Info.plist: LSMinimumSystemVersion 13.5', { skip: process.platform === 'win32' && 'bash packager' }, () => {
    const out = path.join(ROOT, 'pkg');
    const r = spawnSync('bash', [path.join(REPO, 'scripts', 'package-macos-native.sh'), '--out', out, '--arch', 'arm64', '--no-electron', '--no-node-bundle', '--no-node-modules', '--no-tar', '--no-dmg'], { encoding: 'utf8', timeout: 120_000 });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const plist = fs.readFileSync(path.join(out, 'Kriya One.app', 'Contents', 'Info.plist'), 'utf8');
    assert.match(plist, /<key>LSMinimumSystemVersion<\/key>\s*<string>13\.5<\/string>/);
  });

  // install-app.sh as on an Apple-chip Mac (KRIYA_NATIVE_OS=Darwin, KRIYA_MACOS_VERSION in place of sw_vers); the
  // channel is unreachable, so a run that passes the check stops at the download.
  const run = (ver: string, arch = 'arm64') => {
    const bin = path.join(ROOT, `bin-${arch}`);
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'uname'), `#!/bin/sh\n[ "$1" = -m ] && echo ${arch} && exit 0\necho Darwin\n`, { mode: 0o755 });
    return spawnSync('bash', [path.join(REPO, 'deploy', 'one', 'install-app.sh'), '--no-open'], {
      encoding: 'utf8',
      timeout: 60_000,
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: path.join(ROOT, 'home'), KRIYA_NATIVE_OS: 'Darwin', KRIYA_MACOS_VERSION: ver, KRIYA_APPLICATIONS: path.join(ROOT, 'apps'), KRIYA_CHANNEL: 'http://127.0.0.1:9/ch' },
    });
  };

  test('install-app.sh on an Apple-chip Mac with macOS 13.4 (or 13.0) stops first and says why', { skip: process.platform === 'win32' && 'bash' }, () => {
    fs.mkdirSync(path.join(ROOT, 'apps'), { recursive: true });
    for (const v of ['13.4', '13.0', '12.7.6']) {
      const r = run(v);
      assert.equal(r.status, 1, v);
      assert.match(r.stderr, new RegExp(`needs macOS 13\\.5 or newer; this Mac has macOS ${v.replace(/\./g, '\\.')}`), v);
    }
  });

  test('macOS 13.5, 13.10, 14 and 15 pass the check (an Intel Mac is not this check’s)', { skip: process.platform === 'win32' && 'bash' }, () => {
    for (const v of ['13.5', '13.5.1', '13.10', '14.0', '15.6.1']) assert.doesNotMatch(run(v).stderr, /needs macOS/, v);
    assert.doesNotMatch(run('13.0', 'x86_64').stderr, /needs macOS/, 'the Intel lane sets its own minimum');
  });

  test('the docs say 13.5', () => {
    assert.match(fs.readFileSync(path.join(REPO, 'docs', 'install.md'), 'utf8'), /\*\*macOS\*\* \(Apple silicon: macOS 13\.5 or newer; Intel: macOS 12 or newer\)/);
    assert.match(fs.readFileSync(path.join(REPO, 'README.md'), 'utf8'), /Apple silicon \(macOS 13\.5 or newer\) or Intel \(macOS 12 or newer\)/);
  });
});
