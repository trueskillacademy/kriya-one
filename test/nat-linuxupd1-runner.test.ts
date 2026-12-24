// NAT-LINUXUPD1: "Update now" on Linux (server/linuxupdate.mjs runs deploy/one/install.sh in a process of its own).
// Real: the runner, its watcher, install.sh, the light backup, curl, tar, a local release channel. Stand-in: the app's
// kriya-native.sh (it "starts" the version of the --app-root it is given, or none for a BROKEN one) and /healthz.
// The real systemd --user run, with a real Kriya One, is in the job's REPORT (throwaway t2-059 installs).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const lu = await import('../server/linuxupdate.mjs');
const up = await import('../server/nativeupdater.ts');
const skip = process.platform !== 'linux' && 'Linux only';
const ROOT = tmpDir('kriya-linuxupd1-');
const ARCH = process.arch === 'arm64' ? 'arm64' : 'x64';
const NAME = 't2-059-stub';
const servers: http.Server[] = [];
after(() => servers.forEach((s) => (s.closeAllConnections(), s.close())));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// HOLD_<step> (a file in the machine's folder): the step waits there, so the test can kill things at that point.
const STUB = `#!/bin/sh
echo "kriya-native $* nosystemd=\${KRIYA_NO_SYSTEMD:-}" >>"$M/native.log"
cmd=$1; app="" name="" data=""
while [ $# -gt 0 ]; do case "$1" in --app-root) app=$2 ;; --name) name=$2 ;; --data) data=$2 ;; esac; shift; done
hold() { [ ! -f "$M/HOLD_$1" ] || { echo $$ >"$M/held_$1"; while [ -f "$M/HOLD_$1" ]; do sleep 0.05; done; }; }
cmd_prepare() { [ ! -f "$M/OFFLINE" ] || exit 1; }
case "$cmd" in
  prepare)
cmd_prepare ;;
  install|restart)
    echo stopped >"$M/version"; hold stopped
    env="$data/$name/kriya-one.env"
    grep -v '^KRIYA_APP_ROOT=' "$env" >"$env.t"; echo "KRIYA_APP_ROOT=$app" >>"$env.t"; mv "$env.t" "$env"
    [ ! -f "$app/MIGRATE" ] || echo MIGRATED >"$data/$name/agent/master/memory/prefs.md"
    if [ -f "$app/BROKEN" ]; then hold broken; exit 0; fi
    sed -n 's/.*"version": *"\\([^"]*\\)".*/\\1/p' "$app/package.json" >"$M/version"; hold started ;;
  stop) echo stopped >"$M/version" ;;
esac
`.replace('cmd_prepare() {', 'cmd_prepare() {');

function appTree(app: string, version: string, o: { broken?: boolean; migrate?: boolean } = {}) {
  for (const d of ['server', 'deploy/one', 'scripts']) fs.mkdirSync(path.join(app, d), { recursive: true });
  fs.writeFileSync(path.join(app, 'server', 'main.ts'), '// app\n');
  fs.copyFileSync(path.join(REPO, 'server', 'updatebackup.mjs'), path.join(app, 'server', 'updatebackup.mjs'));
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'kriya-one', version }));
  fs.writeFileSync(path.join(app, 'deploy', 'one', 'kriya-native.sh'), STUB);
  fs.copyFileSync(path.join(REPO, 'deploy', 'one', 'install.sh'), path.join(app, 'deploy', 'one', 'install.sh'));
  if (o.broken) fs.writeFileSync(path.join(app, 'BROKEN'), '');
  if (o.migrate) fs.writeFileSync(path.join(app, 'MIGRATE'), '');
}

let n = 0;
/** An installed, running 0.5.9 and a channel with 0.5.10. */
async function machine(o: { broken?: boolean; migrate?: boolean; badSum?: boolean; cut?: boolean; stall?: boolean } = {}) {
  const M = path.join(ROOT, `m${++n}`);
  const kdir = path.join(M, 'home', 'Kriya');
  const inst = path.join(kdir, NAME);
  const other = path.join(kdir, 't2-059-other');
  const chan = path.join(M, 'chan');
  const app = path.join(kdir, 'app', '0.5.9');
  appTree(app, '0.5.9');
  fs.symlinkSync('0.5.9', path.join(kdir, 'app', 'current'));
  fs.mkdirSync(path.join(inst, 'agent', 'master', 'memory'), { recursive: true });
  fs.mkdirSync(other, { recursive: true });
  const port = await freePort(2);
  fs.writeFileSync(path.join(inst, 'kriya-one.env'), `KRIYA_RUNTIME=native\nKRIYA_APP_ROOT=${app}\nKRIYA_ONE_PORT=${port}\n`);
  fs.writeFileSync(path.join(other, 'kriya-one.env'), `KRIYA_RUNTIME=native\nKRIYA_APP_ROOT=${app}\nKRIYA_ONE_PORT=${port + 1}\n`);
  fs.writeFileSync(path.join(inst, 'agent', 'master', 'memory', 'prefs.md'), 'likes short answers\n');
  fs.writeFileSync(path.join(M, 'version'), '0.5.9');
  const hz = http.createServer((_q, r) => {
    const v = fs.readFileSync(path.join(M, 'version'), 'utf8').trim();
    r.writeHead(v === 'stopped' ? 503 : 200).end(JSON.stringify({ ok: true, version: v, master: 'idle' }));
  });
  await new Promise<void>((r) => hz.listen(port, '127.0.0.1', r));
  const src = path.join(chan, 'src');
  appTree(path.join(src, 'kriya-one-0.5.10'), '0.5.10', o);
  fs.writeFileSync(path.join(src, 'kriya-one-0.5.10', 'pad.bin'), crypto.randomBytes(300_000));
  const tar = path.join(chan, 'app.tar.gz');
  assert.equal(spawnSync('tar', ['-czf', tar, '-C', src, 'kriya-one-0.5.10']).status, 0);
  const sha = o.badSum ? 'a'.repeat(64) : crypto.createHash('sha256').update(fs.readFileSync(tar)).digest('hex');
  const ch = http.createServer((q, r) => {
    if (q.url === '/latest.json') return void r.end(JSON.stringify({ version: '0.5.10', assets: { [`linux-${ARCH}`]: { url: `http://127.0.0.1:${(ch.address() as any).port}/app.tar.gz`, sha256: sha, size: fs.statSync(tar).size } } }));
    if (q.url === '/SHA256SUMS') return void r.end(`${sha}  app.tar.gz\n`);
    const b = fs.readFileSync(tar);
    r.writeHead(200, { 'content-length': b.length });
    if (o.cut || o.stall) {
      r.write(b.subarray(0, 50_000));
      if (o.cut) setTimeout(() => r.destroy(), 50);
      return;
    }
    r.end(b);
  });
  await new Promise<void>((r) => ch.listen(0, '127.0.0.1', r));
  servers.push(hz, ch);
  const env = { PATH: process.env.PATH, HOME: path.join(M, 'home'), M, KRIYA_UPDATE_MANIFEST_URL: `http://127.0.0.1:${(ch.address() as any).port}/latest.json`, KRIYA_POLL_S: '0.05', KRIYA_HEALTH_TIMEOUT_S: '2', KRIYA_STALL_S: '1' } as NodeJS.ProcessEnv;
  const before = fs.readFileSync(path.join(other, 'kriya-one.env'), 'utf8');
  return {
    M, kdir, inst, app, env, chan,
    hold: (s: string) => fs.writeFileSync(path.join(M, `HOLD_${s}`), ''),
    release: (s: string) => fs.rmSync(path.join(M, `HOLD_${s}`), { force: true }),
    held: async (s: string) => {
      for (let k = 0; k < 400 && !fs.existsSync(path.join(M, `held_${s}`)); k++) await sleep(50);
      assert.ok(fs.existsSync(path.join(M, `held_${s}`)), `reached ${s}`);
    },
    version: () => fs.readFileSync(path.join(M, 'version'), 'utf8').trim(),
    current: () => fs.readlinkSync(path.join(kdir, 'app', 'current')),
    memory: () => fs.readFileSync(path.join(inst, 'agent', 'master', 'memory', 'prefs.md'), 'utf8'),
    log: () => fs.readFileSync(path.join(M, 'native.log'), 'utf8'),
    otherUntouched: () => assert.equal(fs.readFileSync(path.join(other, 'kriya-one.env'), 'utf8'), before),
  };
}
type Mc = Awaited<ReturnType<typeof machine>>;
// M reaches the installer although only known names are kept: the test writes it into the saved environment.
function start(m: Mc) {
  let job: any;
  lu.startUpdate({
    inst: m.inst, appRoot: m.app, from: '0.5.9', to: '0.5.10', how: 'detached', env: m.env,
    launcher: (x) => (job = x),
  });
  const f = lu.files.env!(m.inst);
  fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), M: m.M }));
  relaunch(m, job.job.id);
  return job.job.id as string;
}
function relaunch(m: Mc, id: string) {
  // As linuxupdate.mjs starts it without systemd.
  const r = spawnSync('sh', ['-c', `setsid "$0" "$1" watch --inst "$2" --job "$3" >/dev/null 2>&1 &`, process.execPath, path.join(REPO, 'server', 'linuxupdate.mjs'), m.inst, id], { env: m.env });
  assert.equal(r.status, 0);
}
async function ended(m: Mc, ms = 40_000) {
  const t0 = Date.now();
  for (;;) {
    const j = lu.readJob(m.inst)!;
    if (j.state !== 'running' && !lu.runnerAlive(m.inst)) return j;
    assert.ok(Date.now() - t0 < ms, `still ${j.state} ${j.phase}: ${fs.existsSync(j.log) ? fs.readFileSync(j.log, 'utf8') : ''}`);
    await sleep(50);
  }
}
const runnerPid = (m: Mc) => JSON.parse(fs.readFileSync(lu.files.lock!(m.inst), 'utf8')).pid as number;
const pidsWith = (s: string) => spawnSync('pgrep', ['-f', s], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).map(Number);

describe('the update, run outside the server', { skip, concurrency: 12 }, () => {
  test('0.5.9 → 0.5.10: done, the data kept, a light backup, no systemd forced on it, the other instance untouched', async () => {
    const m = await machine();
    start(m);
    const j = await ended(m);
    assert.equal(j.state, 'done', j.reason ?? '');
    assert.equal(m.version(), '0.5.10');
    assert.equal(m.current(), '0.5.10');
    assert.equal(m.memory(), 'likes short answers\n');
    assert.equal(fs.readdirSync(path.join(m.inst, 'update-backups')).length, 1);
    assert.match(m.log(), /^kriya-native prepare .*\nkriya-native restart .* nosystemd=1$/m, 'made ready before the restart');
    assert.ok(!fs.existsSync(lu.files.swap!(m.inst)) && !fs.existsSync(lu.files.env!(m.inst)), 'nothing left behind');
    m.otherUntouched();
  });

  for (const [what, o, why] of [
    ['a wrong checksum', { badSum: true }, /SHA-256 doesn't match/],
    ['a download that is cut off', { cut: true }, /connection was lost while downloading .*nothing was changed/],
    ['a download that stalls', { stall: true }, /connection was lost while downloading .*nothing was changed/],
  ] as const) {
    test(`${what}: failed, says why, the old version never stopped`, async () => {
      const m = await machine(o);
      start(m);
      const j = await ended(m);
      assert.equal(j.state, 'failed');
      assert.match(j.reason!, why);
      assert.equal(m.version(), '0.5.9');
      assert.equal(m.current(), '0.5.9');
      assert.ok(!fs.existsSync(path.join(m.M, 'native.log')), 'kriya-native.sh was never called');
      assert.deepEqual(fs.readdirSync(path.join(m.kdir, 'app')).sort(), ['0.5.9', 'current']);
    });
  }

  test('the network goes away before the new version’s parts are there: failed, the old version never stopped', async () => {
    const m = await machine();
    fs.writeFileSync(path.join(m.M, 'OFFLINE'), '');
    start(m);
    const j = await ended(m);
    assert.equal(j.state, 'failed');
    assert.match(j.reason!, /nothing was changed/);
    assert.equal(m.version(), '0.5.9');
    assert.doesNotMatch(m.log(), /restart/);
  });

  test('a new version that never answers: 0.5.9 is back, with the data from before (its migration undone)', async () => {
    const m = await machine({ broken: true, migrate: true });
    start(m);
    const j = await ended(m);
    assert.equal(j.state, 'rolled_back', j.reason ?? '');
    assert.match(j.reason!, /0\.5\.10 didn't start.*previous version \(0\.5\.9\) is back/);
    assert.equal(m.version(), '0.5.9');
    assert.equal(m.current(), '0.5.9');
    assert.equal(m.memory(), 'likes short answers\n');
  });

  test('the runner killed while Kriya is stopped: started again, one installer only, the update finishes', async () => {
    const m = await machine();
    m.hold('stopped');
    start(m);
    await m.held('stopped');
    assert.equal(m.version(), 'stopped');
    process.kill(runnerPid(m), 'SIGKILL');
    await sleep(2500);
    assert.ok(pidsWith(`${m.inst}/update/install.sh`).length <= 1, 'the orphaned installer was ended');
    m.release('stopped');
    const j = await ended(m);
    assert.equal(j.state, 'done', j.reason ?? '');
    assert.equal(j.attempt, 2);
    assert.equal(m.version(), '0.5.10');
    assert.match(fs.readFileSync(j.log, 'utf8'), /picking up a cut-off update/);
  });

  test('killed on the way back (the new version is broken): picked up, and still ends on 0.5.9 with its data', async () => {
    const m = await machine({ broken: true, migrate: true });
    m.hold('broken');
    start(m);
    await m.held('broken');
    process.kill(runnerPid(m), 'SIGKILL');
    await sleep(300);
    m.release('broken');
    const j = await ended(m);
    assert.equal(j.state, 'rolled_back', j.reason ?? '');
    assert.equal(m.version(), '0.5.9');
    assert.equal(m.memory(), 'likes short answers\n');
  });

  test('everything killed after the swap (a power cut): the server’s next look starts a runner, which finishes it', async () => {
    const m = await machine();
    m.hold('stopped');
    const id = start(m);
    await m.held('stopped');
    for (const p of pidsWith(m.inst)) try { process.kill(p, 'SIGKILL'); } catch {}
    m.release('stopped');
    await sleep(300);
    assert.equal(lu.readJob(m.inst)!.state, 'running');
    let asked = 0;
    const soon = lu.reconcile({ inst: m.inst, env: m.env, launcher: () => void asked++ });
    assert.equal(soon!.state, 'running');
    assert.equal(asked, 0, 'left alone at first: systemd or the watcher may be starting it again');
    lu.reconcile({ inst: m.inst, env: m.env, now: Date.now() + 60_000, launcher: () => void asked++ });
    assert.equal(asked, 1);
    relaunch(m, id);
    const j = await ended(m);
    assert.equal(j.state, 'done', j.reason ?? '');
    assert.equal(m.version(), '0.5.10');
  });

  test('cut off before the swap with everything killed: reported as failed, nothing changed; a new try works', async () => {
    const m = await machine();
    lu.startUpdate({ inst: m.inst, appRoot: m.app, from: '0.5.9', to: '0.5.10', how: 'detached', env: m.env, launcher: () => {} });
    const j = lu.reconcile({ inst: m.inst, current: '0.5.9', env: m.env, now: Date.now() + 60_000, launcher: () => assert.fail('nothing to finish') })!;
    assert.equal(j.state, 'failed');
    assert.match(j.reason!, /cut off.*nothing was changed/);
    start(m);
    assert.equal((await ended(m)).state, 'done');
  });

  test('two clicks at once: one update; a second runner of the same job does nothing', async () => {
    const m = await machine();
    const id = start(m);
    assert.throws(() => start(m), (e: Error & { code?: string }) => e.code === 'in_flight');
    relaunch(m, id);
    const j = await ended(m);
    assert.equal(j.state, 'done');
    assert.equal((m.log().match(/^kriya-native restart/gm) ?? []).length, 1);
  });
});

describe('who can update with one click, and why not', { skip }, () => {
  const ok = { status: 0 };
  function layout(o: { unit?: boolean; app?: string } = {}) {
    const home = path.join(ROOT, `w${++n}`);
    const kdir = path.join(home, 'Kriya');
    const appRoot = path.join(kdir, 'app', o.app ?? '0.5.9');
    fs.mkdirSync(path.join(appRoot, 'deploy', 'one'), { recursive: true });
    fs.writeFileSync(path.join(appRoot, 'deploy', 'one', 'install.sh'), '');
    const instDir = path.join(kdir, 't2-059-who');
    fs.mkdirSync(instDir, { recursive: true });
    fs.writeFileSync(path.join(instDir, 'kriya-one.env'), '');
    if (o.unit) {
      const d = path.join(home, '.config', 'systemd', 'user');
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'kriya-one-t2-059-who.service'), '');
    }
    return { appRoot, instDir, env: { HOME: home, PATH: process.env.PATH } as NodeJS.ProcessEnv, uid: 1000 };
  }
  test('systemd: yes when the service manager answers; no, in plain words, when it doesn’t', () => {
    assert.deepEqual(lu.canUpdate({ ...layout({ unit: true }), run: () => ok }), { ok: true, how: 'systemd' });
    const r = lu.canUpdate({ ...layout({ unit: true }), run: () => ({ status: 1 }) });
    assert.equal(r.code, 'no_bus');
    assert.match(r.reason!, /can’t reach the service manager/);
  });
  test('no systemd: yes; the main process of a hand-made service: no', () => {
    assert.deepEqual(lu.canUpdate({ ...layout(), run: () => assert.fail('not asked') }), { ok: true, how: 'detached' });
    const l = layout();
    assert.equal(lu.canUpdate({ ...l, pid: 77, env: { ...l.env, INVOCATION_ID: 'x', SYSTEMD_EXEC_PID: '77' } }).code, 'own_service');
  });
  test('a package (the AppImage’s copy, a .deb), a missing program: no', () => {
    assert.equal(lu.canUpdate(layout({ app: 'desktop-0123456789abcdef' })).code, 'package');
    const l = layout();
    assert.equal(lu.canUpdate({ ...l, env: { ...l.env, PATH: '/nowhere' } }).code, 'missing_tool');
  });
  test('LXD: the missing XDG_RUNTIME_DIR and DBUS_SESSION_BUS_ADDRESS are filled in, only when they exist', () => {
    const has = (...p: string[]) => (x: string) => p.includes(x);
    assert.deepEqual(lu.busEnv({}, 1000, has('/run/user/1000', '/run/user/1000/bus')), { XDG_RUNTIME_DIR: '/run/user/1000', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' });
    assert.deepEqual(lu.busEnv({}, 1000, has()), {});
    assert.deepEqual(lu.busEnv({ XDG_RUNTIME_DIR: '/x', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/y' }, 1000, has('/x')), { XDG_RUNTIME_DIR: '/x', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/y' });
  });
  test('the saved environment has no secrets', async () => {
    const m = await machine();
    lu.startUpdate({ inst: m.inst, appRoot: m.app, from: '0.5.9', to: '0.5.10', how: 'detached', env: { ...m.env, UPA_PASSWORD: 'x', ANTHROPIC_API_KEY: 'x', KRIYA_ONE_SECRET: 'x' }, launcher: () => {} });
    const e = JSON.parse(fs.readFileSync(lu.files.env!(m.inst), 'utf8'));
    assert.deepEqual(Object.keys(e).filter((k) => /PASS|KEY|SECRET/.test(k)), []);
    assert.equal(fs.statSync(lu.files.env!(m.inst)).mode & 0o777, 0o600);
  });
  test('the server’s status says so', () => {
    const l = layout();
    const s = up.status(l.instDir, { ...l.env, KRIYA_RUNTIME: 'native' }, l.appRoot);
    assert.equal(s.oneClick?.ok, true);
    assert.equal(s.job, null);
  });
});
