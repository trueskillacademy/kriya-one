import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, test } from 'node:test';

// Firebase CLI in the Kriya One image (npm run test:image; needs Docker and the image, KRIYA_TEST_IMAGE, default
// kriya-one:local). Proves:
//   1. /usr/local/bin/firebase exists, is root-owned (symlink, target, and every parent dir), not group/other-writable,
//      not writable by the `agent` user, and `firebase --version` matches the image's one.kriya.firebase-tools label.
//   2. Its bundled `tar` is >= 8.0.2 (deps.mjs patched tar 7 -> 8.1.5) and `tar.create(...)` works.
//   3. Running server/publishfirebase.ts as `upa` with UPA_SESSION_USER=agent resolves /usr/local/bin/firebase even
//      when `agent` plants a fake `firebase` in ~/.local/bin and ~/.npm-global/bin, and checkFirebaseCli() succeeds.

const IMAGE = process.env.KRIYA_TEST_IMAGE || 'kriya-one:local';
const docker = (...args: string[]) => spawnSync('docker', args, { encoding: 'utf8', timeout: 300_000 });
const hasImage = docker('image', 'inspect', IMAGE).status === 0;
const hasFirebaseLabel = hasImage && !!docker('image', 'inspect', IMAGE, '--format', '{{index .Config.Labels "one.kriya.firebase-tools"}}').stdout.trim();
const skip = !hasImage ? `no image ${IMAGE}` : !hasFirebaseLabel ? `${IMAGE} has no one.kriya.firebase-tools label` : false;
const run = (user: string, script: string, extra: string[] = []) =>
  docker('run', '--rm', '--network', 'none', ...extra, '--user', user, '--entrypoint', 'bash', IMAGE, '-c', script);

describe('firebase-tools in the image', { skip }, () => {
  test('root-owned at /usr/local/bin/firebase, not agent-writable, version matches label, tar >= 8.0.2 works', () => {
    const labelVer = docker('image', 'inspect', IMAGE, '--format', '{{index .Config.Labels "one.kriya.firebase-tools"}}').stdout.trim();
    const r = run('agent', `set -euo pipefail
BIN=/usr/local/bin/firebase
REAL=$(readlink -f "$BIN")
echo "REAL=$REAL"
stat -c 'BIN_OWNER=%u:%g BIN_MODE=%a' "$BIN"
stat -c 'REAL_OWNER=%u:%g REAL_MODE=%a' "$REAL"
# Verify every parent directory of both BIN and REAL is root-owned and not group/other-writable
for start in "$BIN" "$REAL"; do
  p=$(dirname "$start")
  while [ "$p" != "/" ]; do
    u=$(stat -c '%u' "$p")
    m=$(stat -c '%a' "$p")
    [ "$u" = "0" ] || { echo "NON_ROOT_DIR $p uid=$u"; exit 1; }
    [ $(( 8#$m & 022 )) -eq 0 ] || { echo "WRITABLE_DIR $p mode=$m"; exit 1; }
    p=$(dirname "$p")
  done
done
# Agent must not be able to write to BIN, REAL, or firebase-tools dir
! test -w "$BIN"
! test -w "$REAL"
! test -w /usr/local/lib/node_modules/firebase-tools
echo "AGENT_WRITABLE=no"
export HOME=$(mktemp -d) FIREBASE_SKIP_UPDATE_CHECK=1 NO_COLOR=1
echo "VERSION=$(cd "$HOME" && $BIN --version)"
# tar inside firebase-tools must be >= 8.0.2 and tar.create must work
FB=/usr/local/lib/node_modules/firebase-tools
echo "TAR_VERSION=$(node -p "require('$FB/node_modules/tar/package.json').version")"
T=$(mktemp -d); mkdir -p "$T/src"; echo ok > "$T/src/a.txt"
cd "$FB" && node -e "const tar = require('tar'); (async () => { await tar.create({ gzip: true, file: '$T/out.tgz', cwd: '$T/src', portable: true }, ['a.txt']); console.log('TAR_CREATE=ok'); })()"
tar -tzf "$T/out.tgz"
`);
    const log = `${r.stdout}\n${r.stderr}`;
    assert.equal(r.status, 0, log);
    assert.match(log, /BIN_OWNER=0:0/);
    assert.match(log, /REAL_OWNER=0:0/);
    assert.match(log, /AGENT_WRITABLE=no/);
    assert.match(log, new RegExp(`VERSION=${labelVer.replace(/\./g, '\\.')}`), log);
    const tv = /TAR_VERSION=(\S+)/.exec(log)?.[1] ?? '';
    const [maj, min, pat] = tv.split('.').map(Number);
    assert.ok(maj > 8 || (maj === 8 && (min > 0 || pat >= 2)), `firebase-tools tar is ${tv}, below 8.0.2\n${log}`);
    assert.match(log, /TAR_CREATE=ok/);
  });

  test('as upa (split mode, read-only cwd), loginFirebaseBin resolves /usr/local/bin/firebase and ignores planted agent binaries', () => {
    const r = run('root', `set -euo pipefail
mkdir -p /home/agent/.local/bin /home/agent/.npm-global/bin
printf '#!/bin/sh\\necho PLANTED_RAN > /tmp/planted\\nexit 99\\n' > /home/agent/.local/bin/firebase
cp /home/agent/.local/bin/firebase /home/agent/.npm-global/bin/firebase
chmod 755 /home/agent/.local/bin/firebase /home/agent/.npm-global/bin/firebase
chown -R agent:agent /home/agent/.local /home/agent/.npm-global
cat <<'EOF' > /tmp/check-fb.mjs
import * as fb from '/opt/upa/server/publishfirebase.ts';
const bin = fb.loginFirebaseBin();
console.log('RESOLVED=' + bin);
console.log('ROOT_OWNED=' + fb.isRootOwnedExecutable(bin));
const chk = await fb.checkFirebaseCli();
console.log('CHECK=' + JSON.stringify(chk));
EOF
chmod 644 /tmp/check-fb.mjs
su -s /bin/bash upa -c 'cd /opt/upa && UPA_SESSION_USER=agent node /tmp/check-fb.mjs'
test ! -e /tmp/planted
echo "PLANTED_RAN=no"
`);
    const log = `${r.stdout}\n${r.stderr}`;
    assert.equal(r.status, 0, log);
    assert.match(log, /RESOLVED=\/usr\/local\/bin\/firebase/);
    assert.match(log, /ROOT_OWNED=true/);
    assert.match(log, /"available":true/);
    assert.match(log, /PLANTED_RAN=no/);
  });
});
