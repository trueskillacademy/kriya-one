// NAT-UPG2: after an in-place upgrade done the founder's way (replace /Applications/Kriya One.app while the old app
// and its backend still run, Cmd+Q, open the new app), launchd kept the OLD backend running from the deleted bundle.
// The Electron shell saw /healthz answer and never ran the launcher, so the new app talked to the old server, the
// plist still pointed at the bundle, and every turn printed getcwd errors (112 lines in the real drill:
// /shared/host-jobs/mac-upg1-drill/REPORT.md, variant A, evidence/A2-*.txt) until something restarted the backend.
//
// The fix: the backend says who it is on /healthz (build id, app folder id, whether its app folder was replaced since
// it started); the shell compares that with the app it would start itself, looks at the backend process (its program
// or folder deleted / replaced: macOS lsof, Linux /proc), waits for a turn in progress, and restarts the backend the
// normal way (macOS: the bundle launcher → sync_launch_agent_plist → launchctl kickstart -k; Linux: kriya-native.sh
// restart → the systemd unit, rewritten when it ran another app folder; Windows: kriya-native.ps1 restart).
// Everything below runs the real code: lib.mjs's logic, the packaged launcher, kriya-native.sh, the real server.
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { freePort, installerPort, tmpDir } from './harness.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-upg2-');
process.env.UPA_HOME ??= path.join(ROOT, 'upa-home');
fs.mkdirSync(process.env.UPA_HOME, { recursive: true });
const lib = await import(pathToFileURL(path.join(REPO, 'desktop', 'lib.mjs')).href);
const config = await import(pathToFileURL(path.join(REPO, 'server', 'config.ts')).href);
const read = (...p: string[]) => fs.readFileSync(path.join(REPO, ...p), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const VERSION = JSON.parse(read('package.json')).version as string;

const kids = new Set<ChildProcess>();
after(() => {
  for (const k of kids) k.kill('SIGKILL');
});

// ---------------------------------------------------------------- real captures from the Mac drill (variant A)
// evidence/A2-opened.txt: the new app opened after Cmd+Q, and the OLD backend (pid 29026, started 11:34) answers. The
// drill's state.sh kept the first 200 bytes of /healthz; the rest of `jobs` is closed here.
const A2_HEALTHZ = JSON.parse(
  '{"ok":true,"runtime":"native","agent":null,"version":"0.4.19","master":"idle","lag":{"p99Ms":49.1,"maxMs":112.2,"windowS":60,"utilization":0.008,"degraded":false},"degraded":false,"jobs":{"up":false}}',
);
// The drill's point: the old backend reported the SAME version as the new app (both 0.4.19 then) and only lacked a
// build id. Kept the same whatever package.json says now (0.5.0 on), so the build is the one difference.
A2_HEALTHZ.version = JSON.parse(fs.readFileSync(path.join(path.resolve(import.meta.dirname, '..'), 'package.json'), 'utf8')).version;
// evidence/A2-opened.txt: `lsof -a -p 29026 -d cwd -Fin` of that old backend (its cwd: the bundle path, old inode).
const A2_LSOF = 'p29026\nfcwd\ni129326943\nn/Applications/Kriya One.app/Contents/Resources/kriya\n';
// evidence/A2-poll.txt: what its turns printed.
const A2_GETCWD = 'shell-init: error retrieving current directory: getcwd: cannot access parent directories: No such file or directory';

/** A fake Kriya app folder (what the shell's paths.appRoot points at): package.json version and a BUILD_ID. */
function fakeApp(dir: string, { version = VERSION, build = '' } = {}) {
  fs.mkdirSync(path.join(dir, 'server'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'server', 'main.ts'), '');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'kriya-one', version }));
  if (build) fs.writeFileSync(path.join(dir, 'BUILD_ID'), `${build}\n`);
  return dir;
}

function clock() {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => void (t += ms), get t() { return t; } };
}

// ---------------------------------------------------------------- 1. the backend says who it is

describe('NAT-UPG2 server: /healthz carries the build id, the app folder id and whether that folder was replaced', () => {
  test('readBuildId: BUILD_ID trimmed; missing, empty or odd content is null', () => {
    const d = fakeApp(path.join(ROOT, 'srv-build'), { build: '0.4.20+abc123def456.20261212T120000Z' });
    assert.equal(config.readBuildId(d), '0.4.20+abc123def456.20261212T120000Z');
    assert.equal(config.readBuildId(path.join(ROOT, 'nope')), null);
    fs.writeFileSync(path.join(d, 'BUILD_ID'), '\n');
    assert.equal(config.readBuildId(d), null);
    fs.writeFileSync(path.join(d, 'BUILD_ID'), 'x'.repeat(500));
    assert.equal(config.readBuildId(d), null, 'not a build id: never echoed on /healthz');
    fs.writeFileSync(path.join(d, 'BUILD_ID'), '<script>');
    assert.equal(config.readBuildId(d), null);
  });

  test('appRootId: a short hash of the real path (no user name on the open /healthz); case-blind on Windows', () => {
    const d = fakeApp(path.join(ROOT, 'srv-id'));
    const id = config.appRootId(d);
    assert.match(id, /^[0-9a-f]{16}$/);
    assert.ok(!id.includes(os.userInfo().username));
    fs.symlinkSync(d, path.join(ROOT, 'srv-id-link'));
    assert.equal(config.appRootId(path.join(ROOT, 'srv-id-link')), id, 'a symlink names the same app');
    assert.notEqual(config.appRootId(fakeApp(path.join(ROOT, 'srv-id-2'))), id);
    assert.equal(config.appRootId('C:\\Program Files\\Kriya One\\app', 'win32'), config.appRootId('c:\\program files\\kriya one\\APP', 'win32'));
  });

  test('appRootStale: the app folder replaced at the same path (new inode, as the drag-in upgrade does) or removed', () => {
    const d = fakeApp(path.join(ROOT, 'Kriya One.app', 'Contents', 'Resources', 'kriya'));
    const boot = config.appRootStamp(d);
    assert.ok(boot);
    assert.equal(config.appRootStale(d, boot), false);
    // Finder's Replace: the old bundle goes (its inode with it) and a new one lands at the same path
    fs.renameSync(path.join(ROOT, 'Kriya One.app'), path.join(ROOT, 'old.app'));
    fakeApp(d);
    fs.rmSync(path.join(ROOT, 'old.app'), { recursive: true, force: true });
    assert.equal(config.appRootStale(d, boot), true);
    fs.rmSync(path.join(ROOT, 'Kriya One.app'), { recursive: true, force: true });
    assert.equal(config.appRootStale(d, boot), true, 'removed');
    assert.equal(config.appRootStale(d, null), false, 'no stamp at boot: nothing to compare');
  });

  test('the real server answers /healthz with build, app and appStale', { timeout: 60_000 }, async () => {
    const home = tmpDir('kriya-upg2-srv-');
    const port = await freePort(2);
    const srv = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
      env: { ...process.env, UPA_HOME: home, UPA_PORT: String(port), UPA_CANVAS_PORT: String(port + 1), UPA_NO_AGENTS: '1', UPA_PASSWORD: 'pw-upg2', UPA_TMUX_SOCKET: `upa-upg2-${port}`, UPA_BUILD_ID: '0.4.20+feedc0ffee12.20261212T120000Z' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    kids.add(srv);
    try {
      await new Promise<void>((resolve, reject) => {
        srv.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
        srv.on('exit', (c) => reject(new Error(`server exited ${c}`)));
      });
      const hz = (await (await fetch(`http://127.0.0.1:${port}/healthz`)).json()) as any;
      assert.equal(hz.version, VERSION);
      assert.equal(hz.build, '0.4.20+feedc0ffee12.20261212T120000Z');
      assert.equal(hz.app, config.appRootId(REPO));
      assert.equal(hz.appStale, false);
      assert.equal(lib.appIdentity(REPO).appId, hz.app, 'the shell computes the same app id as the server');
    } finally {
      srv.kill();
      spawnSync('tmux', ['-L', `upa-upg2-${port}`, 'kill-server']);
    }
  });
});

// ---------------------------------------------------------------- 2. the shell compares

describe('NAT-UPG2 shell: is the running backend the app this shell would start?', () => {
  const app = fakeApp(path.join(ROOT, 'shell-app'), { build: '0.4.19+5a5ca37aaaaa.20261212T130000Z' });
  const own = lib.appIdentity(app);

  test('appIdentity: version from package.json (what the server reports), BUILD_ID, app id = the server\'s', () => {
    assert.deepEqual({ version: own.version, build: own.build }, { version: VERSION, build: '0.4.19+5a5ca37aaaaa.20261212T130000Z' });
    assert.equal(own.appId, config.appRootId(app));
    assert.equal(lib.appIdentity(''), null);
    assert.equal(lib.appIdentity(fakeApp(path.join(ROOT, 'shell-dev'))).build, '', 'a dev checkout has no BUILD_ID');
  });

  test('the drill\'s old backend (A2 /healthz: same 0.4.19, no build id) is not this app: restart', () => {
    const r = lib.upgradeReasons(A2_HEALTHZ, own);
    assert.equal(r.length, 1);
    assert.match(r[0], /^build \(none: an older Kriya\) → 0\.4\.19\+5a5ca37aaaaa/);
  });

  test('another build, another version, a replaced app folder, another app folder: each is a reason', () => {
    const same = { ...A2_HEALTHZ, version: own.version, build: own.build, app: own.appId, appStale: false };
    assert.deepEqual(lib.upgradeReasons(same, own), []);
    assert.match(lib.upgradeReasons({ ...same, build: '0.4.19+803b0a7bbbbb.20261211T100000Z' }, own).join(), /^build 0\.4\.19\+803b0a7/);
    assert.match(lib.upgradeReasons({ ...same, version: '0.4.18' }, own).join(), /version 0\.4\.18 → /);
    assert.match(lib.upgradeReasons({ ...same, appStale: true }, own).join(), /its app folder was replaced or removed since it started/);
    assert.match(lib.upgradeReasons({ ...same, app: 'ffffffffffffffff' }, own).join(), /it runs from another Kriya app folder/);
    assert.match(lib.upgradeReasons(same, own, { proc: { stale: true, reason: 'its cwd /x was deleted' } }).join(), /its cwd \/x was deleted/);
  });

  test('never restarts what it cannot manage or cannot judge', () => {
    assert.deepEqual(lib.upgradeReasons({ ...A2_HEALTHZ, runtime: 'docker' }, own), [], 'a Docker Kriya is not the shell\'s to restart');
    assert.deepEqual(lib.upgradeReasons(null, own), []);
    assert.deepEqual(lib.upgradeReasons(A2_HEALTHZ, null), []);
    const dev = lib.appIdentity(fakeApp(path.join(ROOT, 'shell-dev2')));
    assert.deepEqual(lib.upgradeReasons({ ...A2_HEALTHZ, version: VERSION }, dev), [], 'no BUILD_ID on either side (dev): no build check');
  });

  test('masterBusy: only a turn in progress ("working") holds the restart', () => {
    assert.equal(lib.masterBusy({ master: 'working' }), true);
    for (const m of ['idle', 'stopped', 'attention', 'exited', 'starting', null, undefined]) assert.equal(lib.masterBusy({ master: m }), false, String(m));
    assert.equal(lib.masterBusy(null), false);
  });
});

// ---------------------------------------------------------------- 3. the backend process: its program and folder

describe('NAT-UPG2 shell: a backend running from a deleted or replaced bundle (macOS lsof, Linux /proc)', () => {
  test('parseLsofFiles reads the drill\'s real lsof -Fin output', () => {
    assert.deepEqual(lib.parseLsofFiles(A2_LSOF), [{ pid: 29026, fd: 'cwd', ino: '129326943', name: '/Applications/Kriya One.app/Contents/Resources/kriya' }]);
    assert.deepEqual(lib.parseLsofFiles(''), []);
  });

  test('macOS: the drill\'s backend cwd is the bundle path with an old inode → stale; same inode → not', () => {
    const appRoot = '/Applications/Kriya One.app/Contents/Resources/kriya';
    const exec = (file: string, args: string[]) => (file.endsWith('lsof') && args.includes('29026') ? A2_LSOF : '');
    const newInode = lib.inspectBackendProcess({ pid: 29026, appRoot, platform: 'darwin', exec, statIno: () => '129413298' });
    assert.equal(newInode.stale, true);
    assert.match(newInode.reason, /its cwd \/Applications\/Kriya One\.app\/Contents\/Resources\/kriya was replaced \(inode 129326943, now 129413298\)/);
    const gone = lib.inspectBackendProcess({ pid: 29026, appRoot, platform: 'darwin', exec, statIno: () => null });
    assert.match(gone.reason, /was deleted/);
    assert.equal(lib.inspectBackendProcess({ pid: 29026, appRoot, platform: 'darwin', exec, statIno: () => '129326943' }).stale, false);
    // files outside the bundle (system libraries, the agent folder) never count
    const other = 'p29026\nfcwd\ni5\nn/Users/a/Kriya/assistant/agent\nftxt\ni6\nn/usr/lib/dyld\n';
    assert.equal(lib.inspectBackendProcess({ pid: 29026, appRoot, platform: 'darwin', exec: () => other, statIno: () => '1' }).stale, false);
    assert.equal(lib.inspectBackendProcess({ pid: 1, appRoot, platform: 'win32' }), null, 'Windows: no lsof; the installer stops the old backend');
  });

  test('Linux, for real: a process whose program and cwd sit in a bundle that is then replaced at the same path', { skip: process.platform !== 'linux' }, async () => {
    const bundle = path.join(ROOT, 'proc', 'Kriya One.app');
    const appRoot = path.join(bundle, 'Contents', 'Resources', 'kriya');
    const nodeDir = path.join(bundle, 'Contents', 'Resources', 'node', 'bin');
    fakeApp(appRoot);
    fs.mkdirSync(nodeDir, { recursive: true });
    // The bundle's "node": this Node itself (one program everywhere; /bin/sleep is a uutils multicall binary on
    // Ubuntu 26.04, which runs nothing when called "node"). A hard link when on the same disk, else a copy.
    try {
      fs.linkSync(process.execPath, path.join(nodeDir, 'node'));
    } catch {
      fs.copyFileSync(process.execPath, path.join(nodeDir, 'node'));
      fs.chmodSync(path.join(nodeDir, 'node'), 0o755);
    }
    const p = spawn(path.join(nodeDir, 'node'), ['-e', 'setTimeout(() => {}, 300_000)'], { cwd: appRoot, stdio: 'ignore' });
    kids.add(p);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(lib.inspectBackendProcess({ pid: p.pid, appRoot, platform: 'linux' }).stale, false, 'before the upgrade');
    fs.renameSync(bundle, `${bundle}.old`);
    fakeApp(appRoot);
    fs.rmSync(`${bundle}.old`, { recursive: true, force: true });
    const st = lib.inspectBackendProcess({ pid: p.pid, appRoot, platform: 'linux' });
    assert.equal(st.stale, true);
    // Linux names a deleted file by its last path: the bundle renamed aside (.old) before it was removed
    assert.match(st.reason, /^its program .*\/Kriya One\.app\.old\/Contents\/Resources\/node\/bin\/node was deleted \(the app was replaced while it ran\)$/);
    p.kill('SIGKILL');
  });

  test('backendPid: kriya-native.pid first (CRLF too), else the process listening on the port (lsof on macOS)', () => {
    const inst = path.join(ROOT, 'pidinst');
    fs.mkdirSync(inst, { recursive: true });
    fs.writeFileSync(path.join(inst, 'kriya-native.pid'), `${process.pid}\r\n`);
    assert.equal(lib.backendPid({ instDir: inst, port: 8810, platform: 'linux', exec: () => '' }), process.pid);
    fs.rmSync(path.join(inst, 'kriya-native.pid'));
    const exec = (file: string, args: string[]) => (file.endsWith('lsof') && args.includes('-iTCP:8810') ? '29026\n' : '');
    assert.equal(lib.backendPid({ instDir: inst, port: 8810, platform: 'darwin', exec }), 29026);
    const ss = 'LISTEN 0      511        127.0.0.1:8810       0.0.0.0:*    users:(("node",pid=4242,fd=23))\n';
    assert.equal(lib.backendPid({ instDir: inst, port: 8810, platform: 'linux', exec: (f: string) => (f.endsWith('ss') ? ss : '') }), 4242);
    assert.equal(lib.backendPid({ instDir: inst, port: 8810, platform: 'linux', exec: () => '' }), 0);
  });
});

// ---------------------------------------------------------------- 4. turn safety

describe('NAT-UPG2 shell: a turn in progress is waited for (with a limit, and the splash says so)', () => {
  const own = { version: VERSION, build: 'B-new', appId: 'aaaaaaaaaaaaaaaa', root: '/x' };
  const oldHz = { ...A2_HEALTHZ, version: VERSION };
  const newHz = { ...A2_HEALTHZ, version: VERSION, build: 'B-new', app: 'aaaaaaaaaaaaaaaa', appStale: false };

  /** A world: the master works until `idleAt`, the restart swaps the backend. */
  function world(c: ReturnType<typeof clock>, { idleAt = 0 } = {}) {
    let restartedAt = -1;
    return {
      get restartedAt() { return restartedAt; },
      getHealth: async () => (restartedAt >= 0 ? { ...newHz, master: 'idle' } : { ...oldHz, master: c.now() < idleAt ? 'working' : 'idle' }),
      runRestart: () => {
        restartedAt = c.now();
        return { state: { running: false, code: 0, out: '' }, promise: Promise.resolve({ running: false, code: 0, out: '' }) };
      },
    };
  }

  test('mid-turn: the restart waits until the master is idle (twice in a row), the splash says why', async () => {
    const c = clock();
    const w = world(c, { idleAt: 47_000 });
    const shown: string[] = [];
    const res = await lib.upgradeBackend({ own, health: { ...oldHz, master: 'working' }, getHealth: w.getHealth, runRestart: w.runRestart, onStatus: (s: string, d: string) => shown.push(`${s}|${d}`), now: c.now, sleep: c.sleep });
    assert.equal(res.ok, true);
    assert.equal(res.restarted, true);
    assert.ok(w.restartedAt >= 47_000 && w.restartedAt < 47_000 + 3 * lib.UPGRADE_LIMITS.intervalMs, `restarted at ${w.restartedAt}`);
    assert.equal(res.turnTimedOut, false);
    assert.equal(shown[0], `${lib.UPDATE_STATUS}|`);
    assert.ok(shown.some((s) => s.startsWith(`${lib.UPDATE_TURN_STATUS}|`) && s.includes('0:30')), shown.join('\n'));
    assert.equal(lib.UPDATE_STATUS, 'Updating Kriya… restarting the assistant server');
    assert.equal(lib.UPDATE_TURN_STATUS, 'Updating Kriya… waiting for the assistant to finish its reply');
  });

  test('a turn that does not end within the limit: the restart goes ahead, and the splash and log say so', async () => {
    const c = clock();
    const w = world(c, { idleAt: Number.POSITIVE_INFINITY });
    const shown: string[] = [];
    const logged: string[] = [];
    const res = await lib.upgradeBackend({ own, health: oldHz, getHealth: w.getHealth, runRestart: w.runRestart, onStatus: (s: string, d: string) => shown.push(`${s}|${d}`), log: (l: string) => logged.push(l), now: c.now, sleep: c.sleep });
    assert.equal(res.ok, true);
    assert.equal(res.turnTimedOut, true);
    assert.ok(w.restartedAt >= lib.UPGRADE_LIMITS.turnWaitMs);
    assert.ok(shown.some((s) => s.includes('still replying after 10 min')), shown.slice(-3).join('\n'));
    assert.ok(logged.some((l) => /turn still running after 600 s: restarting anyway/.test(l)), logged.join('\n'));
  });

  test('switching to Remote (or a newer boot) during the wait: no restart at all', async () => {
    const c = clock();
    const w = world(c, { idleAt: Number.POSITIVE_INFINITY });
    const res = await lib.upgradeBackend({ own, health: oldHz, getHealth: w.getHealth, runRestart: w.runRestart, shouldStop: () => c.now() > 5_000, now: c.now, sleep: c.sleep });
    assert.deepEqual([res.ok, res.reason, w.restartedAt], [false, 'stopped', -1]);
  });

  test('nothing to do when the backend is this app: no restart, no splash text', async () => {
    const c = clock();
    const w = world(c);
    const shown: string[] = [];
    const res = await lib.upgradeBackend({ own, health: newHz, getHealth: w.getHealth, runRestart: w.runRestart, onStatus: (s: string) => shown.push(s), now: c.now, sleep: c.sleep });
    assert.deepEqual([res.ok, res.restarted, w.restartedAt, shown.length], [true, false, -1, 0]);
  });

  test('a restart that brings back the same old build is accepted after a while (no loop), and logged', async () => {
    const c = clock();
    const logged: string[] = [];
    const res = await lib.upgradeBackend({
      own,
      health: oldHz,
      getHealth: async () => oldHz,
      runRestart: () => ({ state: { running: false, code: 0, out: '' }, promise: Promise.resolve({}) }),
      log: (l: string) => logged.push(l),
      now: c.now,
      sleep: c.sleep,
    });
    assert.equal(res.ok, true);
    assert.equal(res.restarted, true);
    assert.match(res.stillDifferent.join(), /build \(none/);
    assert.ok(c.t <= lib.UPGRADE_LIMITS.settleMs + 60_000);
    assert.ok(logged.some((l) => /still not this app after the restart/.test(l)));
  });
});

// ---------------------------------------------------------------- 5. end to end through the real macOS launcher

describe('NAT-UPG2 end to end: the shell restarts an old backend through the packaged launcher (launchctl kickstart -k)', () => {
  const pkgOut = path.join(ROOT, 'pkg');
  const pkg = spawnSync('bash', [path.join(REPO, 'scripts', 'package-macos-native.sh'), '--out', pkgOut, '--arch', 'arm64', '--no-electron', '--no-node-bundle', '--no-node-modules', '--no-tar', '--no-dmg'], {
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, KRIYA_BUILD_ID: '' },
  });
  const res = path.join(pkgOut, 'Kriya One.app', 'Contents', 'Resources');
  const appRoot = path.join(res, 'kriya');
  const launcher = path.join(res, 'kriya-launcher');

  test('the packager stamps Resources/kriya/BUILD_ID: <version>+<commit>.<UTC time>', () => {
    assert.equal(pkg.status, 0, pkg.stderr);
    const id = fs.readFileSync(path.join(appRoot, 'BUILD_ID'), 'utf8').trim();
    assert.match(id, new RegExp(`^${VERSION.replace(/\./g, '\\.')}\\+([0-9a-f]{12}(\\.dirty)?|nogit)\\.\\d{8}T\\d{6}Z$`));
    assert.equal(config.readBuildId(appRoot), id, 'the server reads what the packager wrote');
  });

  /** Old backend (A2's /healthz), a fake launchctl whose kickstart -k replaces it with one that reports `next`. */
  async function rig(name: string, oldHz: object) {
    const dir = path.join(ROOT, `e2e-${name}`);
    const bin = path.join(dir, 'bin');
    const la = path.join(dir, 'LaunchAgents');
    fs.mkdirSync(bin, { recursive: true });
    fs.mkdirSync(la, { recursive: true });
    const port = await freePort(2);
    const own = lib.appIdentity(appRoot);
    const next = { ...A2_HEALTHZ, build: own.build, app: own.appId, appStale: false };
    fs.writeFileSync(path.join(dir, 'old.json'), JSON.stringify(oldHz));
    fs.writeFileSync(path.join(dir, 'new.json'), JSON.stringify(next));
    const backend = path.join(dir, 'backend.mjs');
    fs.writeFileSync(
      backend,
      `import http from 'node:http'; import fs from 'node:fs';
const [port, file, pidFile] = process.argv.slice(2);
fs.writeFileSync(pidFile, String(process.pid));
http.createServer((q, r) => { r.writeHead(q.url === '/healthz' ? 200 : 404, { 'content-type': 'application/json' }); r.end(fs.readFileSync(file)); }).listen(Number(port), '127.0.0.1');
`,
    );
    const log = path.join(dir, 'launchctl.log');
    fs.writeFileSync(
      path.join(bin, 'launchctl'),
      `#!/bin/sh
printf '%s\\n' "$*" >> '${log}'
case "$1" in
  print) exit 0 ;;
  kickstart)
    kill "$(cat '${dir}/backend.pid')" 2>/dev/null
    sleep 0.2
    nohup '${process.execPath}' '${backend}' ${port} '${dir}/new.json' '${dir}/backend.pid' >/dev/null 2>&1 &
    exit 0 ;;
esac
exit 0
`,
      { mode: 0o755 },
    );
    const old = spawn(process.execPath, [backend, String(port), path.join(dir, 'old.json'), path.join(dir, 'backend.pid')], { stdio: 'ignore' });
    kids.add(old);
    const base = `http://127.0.0.1:${port}/`;
    assert.ok(await lib.waitHealthy(base, { timeoutMs: 5000, intervalMs: 50 }));
    const cleanup = () => {
      try {
        process.kill(Number(fs.readFileSync(path.join(dir, 'backend.pid'), 'utf8')), 'SIGKILL');
      } catch {}
      old.kill('SIGKILL');
    };
    return { dir, la, log, port, base, own, next, bin, cleanup };
  }

  /** What main.mjs does on connecting to a running backend, with the launcher run as main.run('restart') runs it. */
  async function connect(r: Awaited<ReturnType<typeof rig>>) {
    const inst = { name: 't2-upg2', dataDir: path.join(r.dir, 'Kriya'), instDir: path.join(r.dir, 'Kriya', 't2-upg2') };
    const cmd = lib.backendCommand('restart', { platform: 'darwin', appRoot, launcher, inst, port: null, node: { bin: process.execPath, env: {} } });
    assert.deepEqual([cmd[0], cmd[1]], ['/bin/sh', [launcher, '--restart']], 'macOS restarts through the bundle launcher');
    const shown: string[] = [];
    const logged: string[] = [];
    const out: string[] = [];
    const health = await lib.fetchHealth(r.base);
    const res = await lib.upgradeBackend({
      base: r.base,
      own: r.own,
      health,
      getHealth: () => lib.fetchHealth(r.base),
      runRestart: () => {
        const state = { running: true, code: undefined as number | undefined, out: '' };
        const child = spawn(cmd[0], cmd[1], { env: { ...process.env, ...cmd[2], PATH: `${r.bin}:${process.env.PATH}`, KRIYA_LAUNCH_AGENTS_DIR: r.la, KRIYA_ONE_PORT: String(r.port) }, stdio: ['ignore', 'pipe', 'pipe'] });
        child.stdout.on('data', (d) => ((state.out += d), out.push(String(d))));
        child.stderr.on('data', (d) => ((state.out += d), out.push(String(d))));
        const promise = new Promise((resolve) => child.on('exit', (code) => resolve(Object.assign(state, { running: false, code }))));
        return { state, promise };
      },
      onStatus: (s: string, d: string) => shown.push(`${s}|${d}`),
      log: (l: string) => logged.push(l),
      limits: { ...lib.UPGRADE_LIMITS, intervalMs: 50 },
      startLimits: { ...lib.START_LIMITS, intervalMs: 100 },
    });
    return { res, shown, logged, out: out.join('') };
  }

  test('variant A (the founder\'s way): the old backend has no build id → launcher --restart → kickstart -k → the new build answers', { timeout: 60_000 }, async () => {
    assert.equal(pkg.status, 0, pkg.stderr);
    const r = await rig('a', A2_HEALTHZ);
    try {
      const { res, shown, logged, out } = await connect(r);
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.equal(res.restarted, true);
      assert.equal(shown[0], `${lib.UPDATE_STATUS}|`, 'the splash says what is happening');
      assert.match(logged[0], /NAT-UPG2: the running backend is not this app \(build \(none: an older Kriya\) → .*\): restarting it/);
      assert.match(fs.readFileSync(r.log, 'utf8'), new RegExp(`^print gui/${process.getuid!()}/in\\.getkriya\\.one\\.t2-upg2\\nkickstart -k gui/${process.getuid!()}/in\\.getkriya\\.one\\.t2-upg2\\n`, 'm'));
      assert.match(out, /Kriya One: restarting in\.getkriya\.one\.t2-upg2 \(launchctl kickstart -k\): NAT-UPG2/);
      const hz = await lib.fetchHealth(r.base);
      assert.equal(hz.build, r.own.build, 'the new build answers /healthz');
      assert.deepEqual(lib.upgradeReasons(hz, r.own), []);
    } finally {
      r.cleanup();
    }
  });

  test('same build, but its app folder was replaced (appStale) and the plist still runs from the bundle: plist re-synced, then kickstart -k', { timeout: 60_000 }, async () => {
    assert.equal(pkg.status, 0, pkg.stderr);
    const own = lib.appIdentity(appRoot);
    const r = await rig('b', { ...A2_HEALTHZ, build: own.build, app: own.appId, appStale: true });
    // a pre-NAT-UPG1 plist: WorkingDirectory = the bundle
    const plist = path.join(r.la, 'in.getkriya.one.t2-upg2.plist');
    fs.writeFileSync(plist, `<plist><dict><key>WorkingDirectory</key><string>${appRoot}</string><key>ProgramArguments</key><array><string>${appRoot}/server/main.ts</string></array></dict></plist>\n`);
    try {
      const { res, out } = await connect(r);
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.match(res.reasons.join(), /its app folder was replaced or removed since it started/);
      assert.match(out, /updated LaunchAgent plist paths/);
      assert.ok(fs.readFileSync(plist, 'utf8').includes(`<string>${path.join(r.dir, 'Kriya', 't2-upg2')}</string>`), 'WorkingDirectory is the instance folder now');
      assert.match(fs.readFileSync(r.log, 'utf8'), /kickstart -k gui\/\d+\/in\.getkriya\.one\.t2-upg2/);
      assert.equal((await lib.fetchHealth(r.base)).appStale, false);
    } finally {
      r.cleanup();
    }
  });

  test('the launcher without --restart still leaves a healthy backend alone (the normal start path is unchanged)', { timeout: 30_000 }, async () => {
    assert.equal(pkg.status, 0, pkg.stderr);
    const r = await rig('c', A2_HEALTHZ);
    try {
      const run = spawnSync('/bin/sh', [launcher], { encoding: 'utf8', env: { ...process.env, KRIYA_NO_OPEN: '1', KRIYA_DIR: path.join(r.dir, 'Kriya'), PATH: `${r.bin}:${process.env.PATH}`, KRIYA_LAUNCH_AGENTS_DIR: r.la, KRIYA_ONE_NAME: 't2-upg2', KRIYA_ONE_PORT: String(r.port) } });
      assert.equal(run.status, 0, run.stderr);
      assert.ok(!fs.existsSync(r.log) || !fs.readFileSync(r.log, 'utf8').includes('kickstart'));
      assert.equal((await lib.fetchHealth(r.base)).build, undefined, 'still the old backend');
    } finally {
      r.cleanup();
    }
  });
});

// ---------------------------------------------------------------- 6. Linux: kriya-native.sh restart from the shell's app folder

describe('NAT-UPG2 kriya-native.sh restart: brings the backend back from the app folder it is given', () => {
  /** A minimal app folder whose native-start.mjs serves /healthz naming the folder it ran from. */
  function miniApp(dir: string, build: string) {
    fakeApp(dir, { build });
    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'scripts', 'native-start.mjs'),
      `import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const a = process.argv.slice(2); const port = Number(a[a.indexOf('--port') + 1]);
const root = path.resolve(import.meta.dirname, '..');
const build = fs.readFileSync(path.join(root, 'BUILD_ID'), 'utf8').trim();
http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'application/json' }); r.end(JSON.stringify({ ok: true, runtime: 'native', build, root })); }).listen(port, '127.0.0.1');
`,
    );
    fs.mkdirSync(path.join(dir, 'deploy', 'one'), { recursive: true });
    fs.copyFileSync(path.join(REPO, 'deploy', 'one', 'kriya-native.sh'), path.join(dir, 'deploy', 'one', 'kriya-native.sh'));
    return dir;
  }

  test('restart --app-root NEW after an upgrade to another folder: kriya-one.env and the backend move to NEW', { timeout: 90_000 }, async () => {
    const kdir = path.join(ROOT, 'lin', 'Kriya');
    const oldApp = miniApp(path.join(ROOT, 'lin', 'app', '0.4.19'), 'old-build');
    const newApp = miniApp(path.join(ROOT, 'lin', 'app', '0.4.20'), 'new-build');
    const port = await installerPort();
    // KRIYA_LAUNCH_AGENTS_DIR: a test folder. On a Mac, stop/restart boot out the launchd job named by a plist there
    // (--no-launchd or not): with the real ~/Library/LaunchAgents this test stopped the computer's own Kriya
    // (in.getkriya.one.assistant). TMUX_TMPDIR: a test folder too, or `stop` ends the real -L kriya-one-assistant.
    const tmuxDir = fs.mkdtempSync(fs.existsSync('/tmp') ? '/tmp/upg2-' : path.join(ROOT, 'tmux-'));
    const env = { ...process.env, KRIYA_NO_OPEN: '1', KRIYA_NO_NODE_DOWNLOAD: '1', KRIYA_LAUNCH_AGENTS_DIR: path.join(ROOT, 'lin', 'LaunchAgents'), TMUX_TMPDIR: tmuxDir };
    const sh = (app: string, ...a: string[]) => spawnSync('sh', [path.join(app, 'deploy', 'one', 'kriya-native.sh'), ...a, '--name', 't2-upg2', '--port', String(port), '--data', kdir, '--app-root', app, '--no-systemd', '--no-launchd', '--no-open'], { encoding: 'utf8', env, timeout: 60_000 });
    try {
      const inst = sh(oldApp, 'install');
      assert.equal(inst.status, 0, inst.stderr + inst.stdout);
      assert.equal((await lib.fetchHealth(`http://127.0.0.1:${port}/`)).build, 'old-build');
      const rs = sh(newApp, 'restart');
      assert.equal(rs.status, 0, rs.stderr + rs.stdout);
      assert.match(rs.stdout + rs.stderr, /NAT-UPG2: kriya-one\.env ran .*0\.4\.19; now .*0\.4\.20/);
      const hz = await lib.fetchHealth(`http://127.0.0.1:${port}/`);
      assert.equal(hz.build, 'new-build');
      const envText = fs.readFileSync(path.join(kdir, 't2-upg2', 'kriya-one.env'), 'utf8');
      assert.match(envText, new RegExp(`^KRIYA_APP_ROOT=${newApp.replace(/[.]/g, '\\.')}$`, 'm'));
      assert.match(envText, new RegExp(`^UPA_NODE_MODULES=${newApp.replace(/[.]/g, '\\.')}/node_modules$`, 'm'));
      // the same folder again: a plain restart, no rewrite
      const again = sh(newApp, 'restart');
      assert.equal(again.status, 0, again.stderr);
      assert.doesNotMatch(again.stdout + again.stderr, /NAT-UPG2: kriya-one\.env ran/);
    } finally {
      sh(newApp, 'stop');
      fs.rmSync(tmuxDir, { recursive: true, force: true });
    }
  });

  test('systemd: the unit is rewritten (as install does) when kriya-one.env names another app folder', () => {
    const sh = read('deploy', 'one', 'kriya-native.sh');
    const fn = sh.slice(sh.indexOf('cmd_restart() {'), sh.indexOf('\n}\n', sh.indexOf('cmd_restart() {')));
    assert.match(fn, /cmd_stop --keep-sessions/);
    assert.match(fn, /NO_OPEN=1\n\s*cmd_install/);
    assert.match(sh, /restart\) cmd_restart ;;/);
  });
});

// ---------------------------------------------------------------- 7. the wiring: main.mjs, the commands, Windows

describe('NAT-UPG2 wiring: main.mjs, backendCommand, the launcher, Windows', () => {
  const main = read('desktop', 'main.mjs');

  test('ensureBackend: a backend that answers is checked (once per shell) before the window opens on it', () => {
    const fn = main.slice(main.indexOf('async function ensureBackend('), main.indexOf('\nfunction setSplash'));
    assert.match(fn, /if \(action === 'start' && \(await lib\.healthy\(ports\.base\)\)\) return checkRunningBackend\(seq\);/);
    assert.match(fn, /if \(action === 'start' && \(await lib\.waitHealthy\(ports\.base, \{ timeoutMs: lib\.START_LIMITS\.graceMs \}\)\)\) return checkRunningBackend\(seq\);/);
    const chk = main.slice(main.indexOf('async function checkRunningBackend('), main.indexOf('\nasync function ensureBackend('));
    assert.match(chk, /if \(upgradeChecked\) return true;\s*upgradeChecked = true;/);
    assert.match(chk, /lib\.appIdentity\(paths\.appRoot\)/);
    assert.match(chk, /lib\.inspectBackendProcess\(/);
    assert.match(chk, /lib\.upgradeBackend\(\{/);
    assert.match(chk, /runRestart: \(\) => runTracked\('restart', \{ timeoutMs: 10 \* 60_000 \}\)/);
    assert.match(chk, /onStatus: \(text, detail\) => setSplash\(text, detail\)/);
    assert.match(chk, /shouldStop: \(\) => seq !== bootSeq \|\| activeMode !== 'local'/);
    // the splash is on screen while it runs (bootLocal loads it before ensureBackend)
    const boot = main.slice(main.indexOf('async function bootLocal'), main.indexOf('async function bootRemote'));
    assert.ok(boot.indexOf('loadFile(SPLASH_FILE') < boot.indexOf('ensureBackend(seq)'));
  });

  test('backendCommand restart: macOS → the bundle launcher --restart; Linux → kriya-native.sh restart --app-root; Windows → kriya-native.ps1 restart -NoWait', () => {
    const inst = { name: 'assistant', dataDir: '/Users/a/Kriya' };
    const node = { bin: '/n/node', env: {} };
    const [mf, ma, me] = lib.backendCommand('restart', { platform: 'darwin', appRoot: '/A/kriya', launcher: '/A/kriya-launcher', inst, port: null, node });
    assert.deepEqual([mf, ma], ['/bin/sh', ['/A/kriya-launcher', '--restart']]);
    assert.deepEqual(me, { KRIYA_NO_OPEN: '1', KRIYA_ONE_NAME: 'assistant', KRIYA_DIR: '/Users/a/Kriya' });
    const [, la] = lib.backendCommand('restart', { platform: 'linux', appRoot: REPO, inst, port: null, node });
    assert.deepEqual(la.slice(0, 2), [path.join(REPO, 'deploy', 'one', 'kriya-native.sh'), 'restart']);
    assert.equal(la[la.indexOf('--app-root') + 1], REPO);
    const [, wa] = lib.backendCommand('restart', { platform: 'win32', appRoot: 'C:\\K\\app', inst, port: null, node, env: {} });
    assert.deepEqual(wa.slice(wa.indexOf('-File') + 2, wa.indexOf('-File') + 4), ['restart', '-NoWait']);
  });

  test('the launcher: --restart syncs the plist, then kickstart -k (or kriya-native.sh restart when launchd has no job)', () => {
    const pkgSh = read('scripts', 'package-macos-native.sh');
    const l = pkgSh.slice(pkgSh.indexOf('write_launcher() {'), pkgSh.indexOf('# --no-electron test builds'));
    assert.match(l, /--restart\) RESTART=1/);
    const sync = l.indexOf('\nsync_launch_agent_plist\n');
    const restart = l.indexOf('restart_backend', sync);
    assert.ok(sync > 0 && restart > sync, 'the plist is synced before the restart');
    assert.match(l, /launchctl kickstart -k "\$_dom\/\$_lbl"/);
    assert.match(l, /sh "\$APP_ROOT\/deploy\/one\/kriya-native\.sh" restart --name "\$NAME"/);
  });

  test('Windows: the packager stamps BUILD_ID; the installer still stops the old backend first, so the shell finds the new one', () => {
    const ps = read('scripts', 'package-windows-native.ps1');
    assert.match(ps, /BUILD_ID/);
    const iss = read('deploy', 'one', 'windows', 'kriya-one-native.iss');
    assert.match(iss, /function PrepareToInstall[\s\S]*?" stop -AppRoot "/);
    // the shell's restart there is kriya-native.ps1 restart = stop + start, from the shell's own app folder
    const ps1 = read('deploy', 'one', 'kriya-native.ps1');
    assert.match(ps1, /'restart' \{\s*\$Command = 'stop'; Invoke-KriyaNative\s*\$Command = 'start'; Invoke-KriyaNative/);
  });
});

// keep the real getcwd text in this file: it is what NAT-UPG2 ends
assert.ok(A2_GETCWD.includes('getcwd'));
