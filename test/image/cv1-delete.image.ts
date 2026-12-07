import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

// CV1 against the real image (npm run test:image; needs Docker and the image, KRIYA_TEST_IMAGE, default
// kriya-agent:local): in the container the server runs as upa (group agent) and the files a session made are agent's,
// not group-writable (umask 022). files_delete, once approved, moves them into UPA_HOME/trash/<id>/ through
// `sudo -n -u agent env mv` (the image's upa → agent sudoers rule), which works only when the server made trash/ and
// trash/<id>/files 2775 with group agent; Restore moves them back the same way. /agent is laid out as
// docker/entrypoint does it (owner agent, group-writable folders, state 1775 upa:agent), and the driver runs with the
// server's own identity (setpriv --reuid=upa --regid=agent --init-groups, UPA_SESSION_USER=agent).
// KRIYA_CV1_OVERLAY=1 runs this checkout's server/ on an older image. test/deletes.test.ts has the unit tests.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const IMAGE = process.env.KRIYA_TEST_IMAGE || 'kriya-agent:local';
const docker = (...args: string[]) => spawnSync('docker', args, { encoding: 'utf8', timeout: 300_000 });
const hasImage = docker('image', 'inspect', IMAGE).status === 0;
const hasSplit = hasImage && docker('run', '--rm', '--network', 'none', '--entrypoint', 'id', IMAGE, 'upa').status === 0;
const hasCv1 = hasImage && (process.env.KRIYA_CV1_OVERLAY === '1' || docker('run', '--rm', '--network', 'none', '--entrypoint', 'test', IMAGE, '-f', '/opt/upa/server/deletes.ts').status === 0);
const skip = !hasImage ? `no image ${IMAGE}` : !hasSplit ? `${IMAGE} has no server user (built before the uid split)` : !hasCv1 ? `${IMAGE} is from before CV1 (no server/deletes.ts)` : false;

const SCRIPT = `set -e
SRV=/opt/upa/server; [ "$OVERLAY" = 1 ] && SRV=/src/server
A=/agent
mkdir -p $A/state && chown agent:agent $A $A/state
for d in master canvas tools workspaces uploads public brand; do install -d -o agent -g agent $A/$d; done
chown upa:agent $A/state && chmod 1775 $A/state
find $A -xdev -type d ! -perm -g=rwx -exec chmod g+rwx {} +
# What a session leaves: agent's, umask 022 (the folder and files are not group-writable).
setpriv --reuid=agent --regid=agent --init-groups sh -c 'umask 022; mkdir -p /agent/workspaces/job1/out/sub && echo a > /agent/workspaces/job1/out/a.txt && echo b > /agent/workspaces/job1/out/sub/b.txt && echo r > /agent/workspaces/job1/report.md'
ls -ln /agent/workspaces/job1
cd $A && setpriv --reuid=upa --regid=agent --init-groups env HOME=/home/agent USER=agent LOGNAME=agent UPA_HOME=/agent UPA_SESSION_USER=agent UPA_TOOLS=none KRIYA_SERVER_DIR="$SRV" PATH=/usr/local/bin:/usr/bin:/bin \\
  sh -c 'umask 002; exec node /src/test/image/cv1-delete-driver.mjs'
ls -lnR /agent/trash 2>/dev/null || echo "trash: (none)"`;

describe('CV1 delete and restore in the image', { skip }, () => {
  test('the server (upa) moves agent-owned files into the trash and back with sudo -u agent mv', () => {
    const r = docker('run', '--rm', '--network', 'none', '-e', `OVERLAY=${process.env.KRIYA_CV1_OVERLAY ?? '0'}`, '-v', `${ROOT}:/src:ro`, '--entrypoint', 'bash', IMAGE, '-c', SCRIPT);
    const log = `${r.stdout}\n${r.stderr}`;
    const line = log.split('\n').find((l) => l.startsWith('RESULT '));
    assert.ok(line, log);
    const res = JSON.parse(line!.slice(7));
    assert.equal(res.error, undefined, `${res.error}\n${log}`);
    const agent = res.before['/agent/workspaces/job1/out'].uid;
    assert.notEqual(res.who.uid, agent, 'the driver runs as upa, not as the session user');
    assert.equal(res.who.gid, res.before['/agent/workspaces/job1/out'].gid, 'with the group agent, as the server does');
    assert.equal(res.before['/agent/workspaces/job1/out'].mode, '755', 'the folder is not group-writable: only agent can move it');
    assert.deepEqual(res.ask, { status: 'pending', files: 2 });
    assert.equal(res.movedWhilePending, false, 'nothing moves before the approval');
    assert.equal(res.done.ok, true, JSON.stringify(res.done));
    assert.deepEqual(res.done.deleted, ['/agent/workspaces/job1/out', '/agent/workspaces/job1/report.md']);
    assert.deepEqual(res.done.skipped, []);
    const a = res.afterDelete;
    assert.equal(a.gone, true, 'both are gone from the workspace');
    for (const d of [a.trashRoot, a.trashDir, a.files]) {
      assert.equal(d.mode, '2775', JSON.stringify(a));
      assert.equal(d.gid, res.who.gid, 'group agent, so the session user can move into it');
    }
    assert.equal(a.moved[0].uid, agent, 'moved (still agent’s), not copied by upa');
    assert.equal(a.moved[0].dir, true);
    assert.equal(a.moved[1].uid, agent);
    assert.equal(a.nested.uid, agent);
    assert.equal(res.list.length, 1);
    assert.deepEqual(res.restore, { ok: true, paths: ['/agent/workspaces/job1/out', '/agent/workspaces/job1/report.md'] });
    const b = res.afterRestore;
    assert.equal(b.back['/agent/workspaces/job1/out'].uid, agent, 'back where it was, still agent’s');
    assert.equal(b.back['/agent/workspaces/job1/report.md'].uid, agent);
    assert.equal(b.content, 'b\n');
    assert.equal(b.trashDirGone, true, 'the trash entry is removed after the restore');
    assert.equal(b.list, 0);
  });
});
