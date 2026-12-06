import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

// The 0.4.14-dev.1 bug (6 Dec 2026) against the real image (npm run test:image; needs Docker and the image, default
// kriya-agent:local, or KRIYA_TEST_IMAGE): /shared/Outputs is 755 agent:agent, as a session, the host user or a host
// worker's copy-back leaves it, and render_audio runs in the server's own user (upa, group agent, UPA_SESSION_USER=agent).
// Before the fix the MP3 failed with "Permission denied" on Outputs/<name>.mp3.part; now the server has the session
// user open Outputs to the group (2775) and the file lands. KRIYA_OUTPUTS_OVERLAY=1 runs this checkout's server/ on an
// older image (how the fix was checked before an image was built). test/shared-folders.test.ts has the unit tests.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const IMAGE = process.env.KRIYA_TEST_IMAGE || 'kriya-agent:local';
const docker = (...args: string[]) => spawnSync('docker', args, { encoding: 'utf8', timeout: 300_000 });
const hasImage = docker('image', 'inspect', IMAGE).status === 0;

const SCRIPT = `set -e
SRV=/opt/upa/server; [ "$OVERLAY" = 1 ] && SRV=/src/server
install -d -o agent -g agent -m 755 /shared /shared/Outputs /shared/Inbox
install -d -o upa -g agent -m 700 /tmp/upa-home
stat -c 'BEFORE %a %U:%G' /shared/Outputs
cd /tmp && sudo -n -u upa env UPA_HOME=/tmp/upa-home UPA_SHARED_DIR=/shared UPA_SESSION_USER=agent KRIYA_SERVER_DIR="$SRV" PATH=/usr/local/bin:/usr/bin:/bin \\
  sh -c 'umask 002; exec node /src/test/image/shared-outputs-driver.mjs'
stat -c 'AFTER %a %U:%G' /shared/Outputs
ls -ln /shared/Outputs`;

describe('render_audio into a 755 Outputs in the image', { skip: hasImage ? false : `no image ${IMAGE}` }, () => {
  test('the server (upa) writes the MP3 into /shared/Outputs that is 755 agent:agent', () => {
    const r = docker('run', '--rm', '--network', 'none', '-e', `OVERLAY=${process.env.KRIYA_OUTPUTS_OVERLAY ?? '0'}`, '-v', `${ROOT}:/src:ro`, '--entrypoint', 'bash', IMAGE, '-c', SCRIPT);
    const log = `${r.stdout}\n${r.stderr}`;
    assert.match(log, /BEFORE 755 agent:agent/, log);
    const line = log.split('\n').find((l) => l.startsWith('RESULT '));
    assert.ok(line, log);
    const res = JSON.parse(line!.slice(7));
    assert.equal(res.status, 'done', `${res.error}\n${log}`);
    assert.match(res.file, /^\/shared\/Outputs\/Outputs-check(-\d+)?\.mp3$/);
    assert.equal(res.outMode, '2775', log);
    assert.match(log, /AFTER 2775 agent:agent/, 'still the session user\'s, opened to the group');
    assert.deepEqual(res.inbox, { ok: true, mode: '2775', uid: 1000 }, 'Inbox/telegram in a 755 Inbox: made by the session user, open to the group');
  });
});
