// NAT-FV1 Layer 4: the native self-updater's fault-injection drill on this machine's real file system, signals and
// processes (specs/nativeUpdater.qnt: AlwaysBootable F4, NeverKeepBadBuild F5, NeverRollBackGoodBuild F6).
//   F4  a real `kill -9` between the swap's two renames (KRIYA_UPDATE_FAULT=after-rename-1: stageAndApply SIGKILLs its
//       own process there), so appDir is gone and only <appDir>.prev is left; the launcher (kriya-native.sh start, and
//       kriya-native.ps1 recover under PowerShell when it is installed) puts .prev back and boots it. Also a kill before
//       the first rename (after-pending): the next boot marks the update interrupted, the old build is kept.
//   F5  the real server (server/main.ts, native) with a pending update: killed -9 after listen() but before the soak
//       window ends, three times; it is never confirmed, and the third boot rolls back (exit 75, .prev restored). One
//       that stays up through the soak is confirmed.
//   F6  the real server holding the instance lock with a pending update; three duplicate launches exit 78 and leave
//       update-pending.json untouched (no attempt counted, no rollback); the good build is then confirmed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';
import { appVersion, makeAppTree, REPO, startNative, until, type NativeServer } from './formal-helpers.ts';
import * as updater from '../server/nativeupdater.ts';

const OLD = '1.0.0';
const NEW = '2.0.0';
const LAUNCHER = path.join(REPO, 'deploy', 'one', 'kriya-native.sh');
const PWSH = [process.env.PWSH, path.join(os.homedir(), '.cache', 'kriya-formal', 'pwsh', 'pwsh'), ...(process.env.PATH ?? '').split(path.delimiter).map((d) => path.join(d, 'pwsh'))].find((p) => p && fs.existsSync(p)) ?? '';

/** An instance: <kdir>/<name> (update-pending.json), the app at <dir>/app with an old build, a new build's tarball. */
function instance(name = 'drill') {
  const dir = tmpDir('kriya-fault-');
  const kdir = path.join(dir, 'Kriya');
  const inst = path.join(kdir, name);
  const appDir = path.join(dir, 'app');
  makeAppTree(appDir, OLD);
  const src = path.join(dir, 'new-src');
  makeAppTree(src, NEW);
  const tgz = path.join(dir, 'kriya-new.tar.gz');
  spawnSync('tar', ['-czf', tgz, '-C', src, '.']);
  fs.mkdirSync(inst, { recursive: true });
  return { dir, kdir, name, inst, appDir, tgz };
}

/** stageAndApply in a child process that the fault point SIGKILLs: a real crash, nothing after it runs. */
function applyAndCrash(i: ReturnType<typeof instance>, point: string) {
  const script = `import * as u from ${JSON.stringify(path.join(REPO, 'server', 'nativeupdater.ts'))};
u.stageAndApply({ instDir: ${JSON.stringify(i.inst)}, appDir: ${JSON.stringify(i.appDir)}, fromVersion: '${OLD}', toVersion: '${NEW}', sourcePath: ${JSON.stringify(i.tgz)}, maxAttempts: 2, onRestart: () => {} });
console.log('the swap finished: the fault did not fire');`;
  return spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env: { ...process.env, KRIYA_UPDATE_FAULT: point } });
}

/** A stand-in app whose scripts/native-start.mjs (what kriya-native.sh start runs) answers /healthz with its version. */
function makeLaunchableApp(dir: string, version: string) {
  makeAppTree(dir, version);
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'scripts', 'native-start.mjs'),
    `import http from 'node:http';
const a = process.argv; const port = Number(a[a.indexOf('--port') + 1]);
http.createServer((q, s) => { s.setHeader('content-type', 'application/json'); s.end(JSON.stringify({ ok: true, version: ${JSON.stringify(version)} })); }).listen(port, '127.0.0.1');
process.on('SIGTERM', () => process.exit(0));
`,
  );
}

// NAT-TESTSAFE2: a KRIYA_LAUNCH_AGENTS_DIR of its own (in the test's home), so on a Mac the NAT-TESTSAFE1 guard lets it run
// and nothing can reach ~/Library/LaunchAgents.
const launcherEnv = (home: string) => ({ ...process.env, HOME: home, PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, NO_SYSTEMD: '1', KRIYA_NODE_BIN: process.execPath, KRIYA_LAUNCH_AGENTS_DIR: path.join(home, 'LaunchAgents') });

describe('NAT-FV1 Layer 4: updater fault injection on the real OS', () => {
  const servers: NativeServer[] = [];
  after(async () => {
    for (const s of servers) await s.stop();
  });

  test('F4: kill -9 between the two renames → appDir gone; kriya-native.sh start puts .prev back and boots it (AlwaysBootable)', { timeout: 120_000 }, async () => {
    const i = instance();
    fs.rmSync(i.appDir, { recursive: true });
    makeLaunchableApp(i.appDir, OLD);
    const r = applyAndCrash(i, 'after-rename-1');
    assert.equal(r.signal, 'SIGKILL', `the updater was killed mid-swap (${r.status} ${r.stdout}${r.stderr})`);
    assert.equal(fs.existsSync(i.appDir), false, 'the crash left no appDir (nothing to boot without the fix)');
    assert.equal(appVersion(`${i.appDir}.prev`), OLD, 'the old build is in .prev');
    assert.equal(updater.readPendingState(i.inst)?.status, 'pending');

    const port = await freePort(2);
    const home = path.join(i.dir, 'home');
    fs.mkdirSync(home, { recursive: true });
    const args = ['--name', i.name, '--data', i.kdir, '--app-root', i.appDir, '--port', String(port), '--no-systemd', '--no-launchd'];
    try {
      const start = spawnSync('sh', [LAUNCHER, 'start', ...args], { encoding: 'utf8', env: launcherEnv(home), timeout: 60_000 });
      assert.equal(start.status, 0, `kriya-native.sh start:\n${start.stdout}\n${start.stderr}`);
      assert.match(start.stderr, /cut off mid-swap: the previous version was put back/);
      assert.equal(appVersion(i.appDir), OLD, 'the launcher put the old build back');
      assert.equal(fs.existsSync(`${i.appDir}.prev`), false);
      const hz = (await (await fetch(`http://127.0.0.1:${port}/healthz`)).json()) as { ok: boolean; version: string };
      assert.deepEqual(hz, { ok: true, version: OLD }, 'and it boots');
      const st = updater.readPendingState(i.inst);
      assert.equal(st?.status, 'interrupted', 'update-pending.json says the update was interrupted');
      // The server's own boot then has nothing to do (it would have found it too: .prev gone while pending).
      const boot = await updater.bootAfterLock({ native: true, instDir: i.inst, acquireLock: () => null });
      assert.equal(boot.update?.action, 'none');
    } finally {
      spawnSync('sh', [LAUNCHER, 'stop', ...args], { encoding: 'utf8', env: launcherEnv(home), timeout: 30_000 });
    }
  });

  test('F4 (Windows launcher): kriya-native.ps1 recover puts .prev back and marks the update interrupted', { skip: !PWSH ? 'no PowerShell (pwsh) here' : false, timeout: 120_000 }, () => {
    const i = instance('drillps');
    const r = applyAndCrash(i, 'after-rename-1');
    assert.equal(r.signal, 'SIGKILL');
    assert.equal(fs.existsSync(i.appDir), false);
    const rec = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', path.join(REPO, 'deploy', 'one', 'kriya-native.ps1'), 'recover', '-Name', i.name, '-Data', i.kdir, '-AppRoot', i.appDir], { encoding: 'utf8', timeout: 90_000 });
    assert.equal(rec.status, 0, `kriya-native.ps1 recover:\n${rec.stdout}\n${rec.stderr}`);
    assert.equal(appVersion(i.appDir), OLD);
    assert.equal(updater.readPendingState(i.inst)?.status, 'interrupted');
  });

  test('F4: kill -9 before the first rename → the next boot marks the update interrupted and keeps the old build', async () => {
    const i = instance();
    const r = applyAndCrash(i, 'after-pending');
    assert.equal(r.signal, 'SIGKILL');
    assert.equal(appVersion(i.appDir), OLD);
    assert.equal(updater.readPendingState(i.inst)?.status, 'pending');
    const boot = await updater.bootAfterLock({ native: true, instDir: i.inst, acquireLock: () => null });
    assert.equal(boot.update?.action, 'interrupted');
    assert.equal(appVersion(i.appDir), OLD);
    // Not counted as a failed boot of the new build, so the next boots don't roll anything back.
    for (let k = 0; k < 3; k++) assert.equal((await updater.bootAfterLock({ native: true, instDir: i.inst, acquireLock: () => null })).update?.action, 'none');
  });

  /** A pending update for a real server: its instance is <dir>/inst (UPA_HOME <dir>/inst/agent), app + .prev swapped. */
  function pendingForServer() {
    const i = instance();
    const inst = path.join(i.dir, 'inst');
    fs.mkdirSync(path.join(inst, 'agent'), { recursive: true });
    const applied = updater.stageAndApply({ instDir: inst, appDir: i.appDir, fromVersion: OLD, toVersion: NEW, sourcePath: i.tgz, maxAttempts: 2, onRestart: () => {} });
    assert.equal(applied.ok, true);
    assert.equal(appVersion(i.appDir), NEW);
    assert.equal(appVersion(`${i.appDir}.prev`), OLD);
    return { ...i, inst };
  }

  test('F5: killed -9 after listen() but before the soak ends, three times → never confirmed; the third boot rolls back (exit 75)', { timeout: 180_000 }, async () => {
    const u = pendingForServer();
    const env = { KRIYA_UPDATE_SOAK_MS: '60000' };
    for (let k = 1; k <= 2; k++) {
      const srv = await startNative({ instDir: u.inst, env });
      servers.push(srv);
      const hz = await fetch(`${srv.base}/healthz`);
      assert.equal(hz.status, 200, 'it listens and answers /healthz');
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(updater.readPendingState(u.inst)?.status, 'pending', `boot ${k}: listening is not confirming (F5)`);
      assert.equal(updater.readPendingState(u.inst)?.attempts, k, `boot ${k} counted`);
      srv.proc.kill('SIGKILL');
      assert.equal(await srv.exited, 'SIGKILL');
    }
    const third = await startNative({ instDir: u.inst, env, waitFor: 'exit' });
    servers.push(third);
    assert.equal(await third.exited, 75, `the third boot rolls back and asks to be restarted:\n${third.out()}`);
    assert.match(third.out(), /rolled back to 1\.0\.0/);
    const st = updater.readPendingState(u.inst);
    assert.equal(st?.status, 'rolled_back');
    assert.equal(appVersion(u.appDir), OLD, 'the old build is back in appDir');
  });

  test('F5: a build that stays up through the soak window and answers its own /healthz is confirmed', { timeout: 120_000 }, async () => {
    const u = pendingForServer();
    const srv = await startNative({ instDir: u.inst, env: { KRIYA_UPDATE_SOAK_MS: '1500' } });
    servers.push(srv);
    assert.equal(updater.readPendingState(u.inst)?.status, 'pending', 'not at listen()');
    await until(() => updater.readPendingState(u.inst)?.status === 'confirmed', 'the soak confirmation', 20_000);
    assert.match(srv.out(), /update 2\.0\.0 confirmed healthy/);
    assert.equal(appVersion(u.appDir), NEW);
    await srv.stop();
  });

  test('F6: duplicate launches while the good build runs exit 78 and count nothing; the good build is then confirmed', { timeout: 180_000 }, async () => {
    const u = pendingForServer();
    const soak = 12_000;
    const srv = await startNative({ instDir: u.inst, env: { KRIYA_UPDATE_SOAK_MS: String(soak) } });
    servers.push(srv);
    const t0 = Date.now();
    assert.equal(updater.readPendingState(u.inst)?.attempts, 1);
    for (let k = 0; k < 3; k++) {
      const dup = await startNative({ instDir: u.inst, port: await freePort(2), env: { KRIYA_UPDATE_SOAK_MS: String(soak) }, waitFor: 'exit' });
      servers.push(dup);
      assert.equal(await dup.exited, 78, `duplicate ${k + 1} exits 78 (already running):\n${dup.out()}`);
      const st = updater.readPendingState(u.inst);
      assert.equal(st?.status, 'pending', `duplicate ${k + 1} did not roll the good build back`);
      assert.equal(st?.attempts, 1, `duplicate ${k + 1} counted no boot attempt (F6)`);
    }
    assert.ok(Date.now() - t0 < soak, 'the duplicates ran inside the soak window');
    assert.equal(appVersion(u.appDir), NEW, 'the good build is still in place');
    await until(() => updater.readPendingState(u.inst)?.status === 'confirmed', 'the soak confirmation', soak + 15_000);
    await srv.stop();
  });
});

