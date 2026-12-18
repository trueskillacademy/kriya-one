// NAT-UPDBACKUP1 · Settings → Updates → "Roll back to <previous version>": the server finds the version to go back to
// (the newest light backup whose app is still on this computer), says which installer made it, and starts that
// installer's rollback so it outlives the server it stops. Real: nativeupdater.ts, updatebackup.mjs, a detached child.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { tmpDir } from './harness.ts';
import * as nu from '../server/nativeupdater.ts';
import * as ub from '../server/updatebackup.mjs';

const NATIVE = { KRIYA_RUNTIME: 'native' } as NodeJS.ProcessEnv;
const put = (f: string, body = '') => (fs.mkdirSync(path.dirname(f), { recursive: true }), fs.writeFileSync(f, body));

/** ~/Kriya with app/<0.5.6>, app/<0.5.7>, app/current → 0.5.7 and an instance (install.sh's layout). */
function linuxKriya() {
  const kdir = path.join(tmpDir('kriya-updbackup-srv-'), 'Kriya');
  for (const v of ['0.5.6', '0.5.7']) put(path.join(kdir, 'app', v, 'deploy', 'one', 'install.sh'), '#!/bin/sh\n');
  fs.symlinkSync('0.5.7', path.join(kdir, 'app', 'current'));
  const inst = path.join(kdir, 't2-057-upd');
  put(path.join(inst, 'kriya-one.env'), 'KRIYA_ONE_PORT=1\n');
  put(path.join(inst, 'agent', 'master', 'memory', 'prefs.md'), 'likes short answers\n');
  return { kdir, inst, cur: path.join(kdir, 'app', 'current') };
}

describe('NAT-UPDBACKUP1 the server side of "Roll back to <previous version>"', () => {
  test('the installer that rolls back is the one that installed: install.sh, the Mac app, the Windows app; else none', () => {
    const k = linuxKriya();
    assert.equal(nu.rollbackHow(k.cur, k.inst, 'linux'), 'install.sh');
    assert.equal(nu.rollbackHow(k.cur, k.inst, 'darwin'), 'install.sh', 'install.sh on a Mac without the desktop app too');
    const mac = path.join(tmpDir('kriya-updbackup-mac-'), 'Applications', 'Kriya One.app', 'Contents', 'Resources', 'kriya');
    put(path.join(mac, 'deploy', 'one', 'install-app.sh'));
    assert.equal(nu.rollbackHow(mac, k.inst, 'darwin'), 'install-app.sh');
    const win = path.join(tmpDir('kriya-updbackup-win-'), 'Kriya', 'One');
    put(path.join(win, 'app', 'deploy', 'one', 'install-app.ps1'));
    fs.mkdirSync(path.join(win, 'runtime'));
    assert.equal(nu.rollbackHow(path.join(win, 'app'), k.inst, 'win32'), 'install-app.ps1');
    assert.equal(nu.rollbackHow(tmpDir('kriya-updbackup-src-'), k.inst, 'linux'), null, 'a source checkout or a package: no rollback');
  });

  test('previous version: the newest backup whose app is still here, never the running one, only in native mode', () => {
    const k = linuxKriya();
    assert.equal(nu.previousVersion(k.inst, k.cur, NATIVE, 'linux'), null, 'no backup yet');
    ub.createBackup({ instDir: k.inst, fromVersion: '0.5.6', toVersion: '0.5.7', fromApp: path.join(k.kdir, 'app', '0.5.6'), reason: 'test' });
    const p = nu.previousVersion(k.inst, k.cur, NATIVE, 'linux')!;
    assert.equal(p.version, '0.5.6');
    assert.equal(p.how, 'install.sh');
    assert.match(p.id, /^\d{8}T\d{6}Z-0\.5\.6$/);
    assert.equal(nu.previousVersion(k.inst, k.cur, {} as NodeJS.ProcessEnv, 'linux'), null, 'not in a source checkout');
    // already rolled back (current → 0.5.6): nothing to go back to
    fs.rmSync(path.join(k.kdir, 'app', 'current'));
    fs.symlinkSync('0.5.6', path.join(k.kdir, 'app', 'current'));
    assert.equal(nu.previousVersion(k.inst, k.cur, NATIVE, 'linux'), null);
    // its app removed: nothing to go back to either
    fs.rmSync(path.join(k.kdir, 'app', 'current'));
    fs.symlinkSync('0.5.7', path.join(k.kdir, 'app', 'current'));
    fs.rmSync(path.join(k.kdir, 'app', '0.5.6'), { recursive: true });
    assert.equal(nu.previousVersion(k.inst, k.cur, NATIVE, 'linux'), null);
  });

  test('the in-place updater: its .prev app and the backup taken before the swap', () => {
    const k = linuxKriya();
    const app = path.join(k.kdir, 'inplace', 'app');
    put(path.join(app, 'BUILD_ID'), '0.5.7');
    put(path.join(`${app}.prev`, 'BUILD_ID'), '0.5.6');
    fs.writeFileSync(path.join(k.inst, nu.PENDING_FILE), JSON.stringify({ appDir: app, prevDir: `${app}.prev`, fromVersion: '0.5.6', toVersion: '0.5.7', status: 'confirmed' }));
    ub.createBackup({ instDir: k.inst, fromVersion: '0.5.6', toVersion: '0.5.7', fromApp: `${app}.prev`, reason: 'in-place update' });
    assert.equal(nu.previousVersion(k.inst, app, NATIVE, 'darwin')?.how, 'in-place');
  });

  test('the rollback command of each installer', () => {
    const k = linuxKriya();
    const prev = (how: nu.RollbackHow) => ({ version: '0.5.6', id: 'x', at: '', how, app: '' });
    assert.deepEqual(nu.rollbackCommand(prev('install.sh'), k.inst, k.cur), { cmd: 'sh', args: [path.join(k.cur, 'deploy/one/install.sh'), '--rollback', '--name', 't2-057-upd', '--data', k.kdir, '--no-open'] });
    assert.deepEqual(nu.rollbackCommand(prev('install-app.sh'), k.inst, '/A/Kriya One.app/Contents/Resources/kriya').args, ['/A/Kriya One.app/Contents/Resources/kriya/deploy/one/install-app.sh', '--rollback', '--name', 't2-057-upd', '--data', k.kdir, '--from-app']);
    const w = nu.rollbackCommand(prev('install-app.ps1'), k.inst, '/W/One/app', { SystemRoot: 'C:\\Windows' } as NodeJS.ProcessEnv);
    assert.match(w.cmd, /powershell\.exe$/);
    assert.deepEqual(w.args.slice(-5), ['/W/One/app/deploy/one/install-app.ps1', '-Rollback', '-Name', 't2-057-upd', '-FromApp']);
  });

  // Linux only: it reads the session with ps -o sid (macOS ps calls it sess) and the server's from /proc
  test('the rollback runs on its own (a session of its own), its output in logs/rollback.log, without INVOCATION_ID', { skip: process.platform !== 'linux' && 'Linux only (ps -o sid, /proc)' }, async () => {
    const k = linuxKriya();
    const script = path.join(k.kdir, 'fake-rollback.sh');
    fs.writeFileSync(script, 'echo "rolling back $1 node=$KRIYA_NODE_BIN inv=${INVOCATION_ID:-none} sid=$(ps -o sid= -p $$ | tr -d " ") parent=$PPID"\n');
    const r = nu.launchRollback({ cmd: 'sh', args: [script, 'now'] }, k.inst, { ...process.env, INVOCATION_ID: '' });
    assert.equal(r.log, path.join(k.inst, 'logs', 'rollback.log'));
    const t0 = Date.now();
    while (!/rolling back/.test(fs.existsSync(r.log) ? fs.readFileSync(r.log, 'utf8') : '')) {
      assert.ok(Date.now() - t0 < 10_000, 'it ran');
      await new Promise((res) => setTimeout(res, 50));
    }
    const line = fs.readFileSync(r.log, 'utf8');
    assert.match(line, new RegExp(`node=${process.execPath.replace(/[.]/g, '\\.')} inv=none`));
    const sid = Number(/sid=(\d+)/.exec(line)![1]);
    assert.notEqual(sid, Number(fs.readFileSync(`/proc/${process.pid}/stat`, 'utf8').split(' ')[5]), 'not in the server\'s session');
  });
});
