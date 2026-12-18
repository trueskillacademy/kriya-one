// NAT-UPDBACKUP1 on Linux (deploy/one/install.sh): a light backup of the instance's important pieces before every
// update, `install.sh --rollback` (the previous app AND that backup together), and the automatic rollback after a new
// version that never answers puts the light backup back too. Also the install.sh gap found on 18 Dec while upgrading
// a real 0.5.2 → 0.5.6 instance: (a) with KRIYA_APP_ROOT=~/Kriya/app/current in kriya-one.env, install.sh's own
// rollback pointed `current` at itself ("current -> current") and restarted the NEW app as "the old one".
//
// Real: install.sh, server/updatebackup.mjs (in the release's app), curl, sha256sum, tar, a local HTTPS channel
// (test/inst1-channel.ts). Stand-in: the app's kriya-native.sh (it logs how it was called, "starts" the version of the
// --app-root it was given, and plays a data migration when the release has a MIGRATE file).
// KRIYA_TEST_INSTALL_SH=<file>: run these against another install.sh (to show the gaps on v0.5.6's).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';
import { channel, makeCert } from './inst1-channel.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const SH = process.env.KRIYA_TEST_INSTALL_SH || path.join(REPO, 'deploy', 'one', 'install.sh');
const BACKUP_CLI = path.join(REPO, 'server', 'updatebackup.mjs');
const ROOT = tmpDir('kriya-updbackup-linux-');
const TLS = makeCert(ROOT);
const ARCH = process.arch === 'arm64' ? 'arm64' : 'x64';

const STUB = `#!/bin/sh
echo "kriya-native $*" >>"$NATIVE_LOG"
cmd=$1; app="" name="" data=""
while [ $# -gt 0 ]; do case "$1" in --app-root) app=$2 ;; --name) name=$2 ;; --data) data=$2 ;; esac; shift; done
case "$cmd" in
  install|restart)
    env="$data/$name/kriya-one.env"
    # STUB_UNIT: the systemd mode as 0.5.6's kriya-native.sh has it (NAT-RB2): install, or a restart from another app
    # folder than kriya-one.env names, writes the unit; a restart otherwise starts the unit, whatever --app-root says.
    if [ -n "\${STUB_UNIT:-}" ]; then
      envapp=$(sed -n 's/^KRIYA_APP_ROOT=//p' "$env")
      if [ "$cmd" = install ] || [ "$(cd -P "$envapp" 2>/dev/null && pwd)" != "$(cd -P "$app" && pwd)" ]; then
        mkdir -p "$(dirname "$STUB_UNIT")"; printf 'ConditionPathExists=%s/server/main.ts\\n' "$app" >"$STUB_UNIT"
      fi
      app=$(sed -n 's#^ConditionPathExists=\\(.*\\)/server/main\\.ts$#\\1#p' "$STUB_UNIT")
    fi
    # a data migration by this version (it runs at its first start, before it answers)
    [ ! -f "$app/MIGRATE" ] || { echo "MIGRATED by $(cat "$app/MIGRATE")" >"$data/$name/agent/master/memory/prefs.md"; echo '{"v":2}' >"$data/$name/agent/state/automations.v2.json"; }
    [ -f "$app/BROKEN" ] && { echo stopped >"$FAKE_VERSION"; exit 0; }
    case "$(sed -n 's/^KRIYA_APP_ROOT=//p' "$env")" in */current) ;; *) grep -v '^KRIYA_APP_ROOT=' "$env" >"$env.t"; echo "KRIYA_APP_ROOT=$app" >>"$env.t"; mv "$env.t" "$env" ;; esac
    sed -n 's/.*"version": *"\\([^"]*\\)".*/\\1/p' "$app/package.json" >"$FAKE_VERSION" ;;
  stop) echo stopped >"$FAKE_VERSION" ;;
esac
`;

function appTree(app: string, version: string, extra: { broken?: boolean; migrate?: boolean; noBackup?: boolean } = {}) {
  fs.mkdirSync(path.join(app, 'server'), { recursive: true });
  fs.mkdirSync(path.join(app, 'deploy', 'one'), { recursive: true });
  fs.mkdirSync(path.join(app, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(app, 'server', 'main.ts'), '// app\n');
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'kriya-one', version }));
  fs.writeFileSync(path.join(app, 'deploy', 'one', 'kriya-native.sh'), STUB);
  if (!extra.noBackup) fs.copyFileSync(BACKUP_CLI, path.join(app, 'server', 'updatebackup.mjs'));
  if (extra.broken) fs.writeFileSync(path.join(app, 'BROKEN'), '');
  if (extra.migrate) fs.writeFileSync(path.join(app, 'MIGRATE'), version);
}

let ch: Awaited<ReturnType<typeof channel>>;
let n = 0;
const servers: http.Server[] = [];
before(async () => {
  ch = await channel(path.join(ROOT, 'channel'), TLS);
});
after(() => {
  ch?.close();
  for (const s of servers) s.close();
});

function release(version: string, extra: Parameters<typeof appTree>[2] = {}) {
  const dir = path.join(ROOT, 'channel');
  fs.rmSync(dir, { recursive: true, force: true });
  const src = path.join(dir, 'src');
  appTree(path.join(src, `kriya-one-${version}`), version, extra);
  const name = `kriya-one-${version}-source.tar.gz`;
  assert.equal(spawnSync('tar', ['-czf', path.join(dir, name), '-C', src, `kriya-one-${version}`]).status, 0);
  const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, name))).digest('hex');
  fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify({ version, assets: { [`linux-${ARCH}`]: { url: `${ch.base}/ch/${name}`, sha256: sha, size: 1 } } }, null, 2));
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), `${sha}  ${name}\n`);
}

/** A Linux user with an installed, running 0.5.6 "t2-057-upd" instance and some data. */
async function machine(opts: { envApp?: 'version' | 'current'; running?: boolean } = {}) {
  const dir = path.join(ROOT, `m${++n}`);
  const home = path.join(dir, 'home');
  const kdir = path.join(home, 'Kriya');
  const inst = path.join(kdir, 't2-057-upd');
  const fakeVersion = path.join(dir, 'version');
  const port = await freePort(2);
  const app = path.join(kdir, 'app', '0.5.6');
  appTree(app, '0.5.6');
  fs.symlinkSync('0.5.6', path.join(kdir, 'app', 'current'));
  const envApp = opts.envApp === 'current' ? path.join(kdir, 'app', 'current') : app;
  fs.mkdirSync(path.join(inst, 'agent', 'master', 'memory'), { recursive: true });
  fs.mkdirSync(path.join(inst, 'agent', 'state'), { recursive: true });
  fs.mkdirSync(path.join(inst, 'agent', 'skills', 'pdf'), { recursive: true });
  fs.mkdirSync(path.join(inst, 'agent', 'canvas'), { recursive: true });
  fs.writeFileSync(path.join(inst, 'kriya-one.env'), `KRIYA_RUNTIME=native\nKRIYA_APP_ROOT=${envApp}\nKRIYA_ONE_PORT=${port}\nKRIYA_ONE_BIND=127.0.0.1\n`);
  fs.writeFileSync(path.join(inst, 'agent', 'master', 'memory', 'prefs.md'), 'likes short answers\n');
  fs.writeFileSync(path.join(inst, 'agent', 'state', 'automations.json'), '[{"id":"a1"}]\n');
  fs.writeFileSync(path.join(inst, 'agent', 'skills', 'pdf', 'SKILL.md'), '# pdf\n');
  fs.writeFileSync(path.join(inst, 'agent', 'canvas', 'page.html'), '<p>canvas</p>');
  fs.writeFileSync(fakeVersion, opts.running === false ? 'stopped' : '0.5.6');
  if (opts.running !== false) {
    const srv = http.createServer((q, r) => {
      const v = fs.readFileSync(fakeVersion, 'utf8').trim();
      if (q.url !== '/healthz' || v === 'stopped') return void (r.writeHead(503), r.end());
      r.writeHead(200, { 'content-type': 'application/json' });
      r.end(JSON.stringify({ ok: true, runtime: 'native', version: v, master: 'idle' }));
    });
    await new Promise<void>((res) => srv.listen(port, '127.0.0.1', res));
    servers.push(srv);
  }
  return { dir, home, kdir, inst, port, fakeVersion, log: path.join(dir, 'native.log') };
}
type M = Awaited<ReturnType<typeof machine>>;

function install(m: M, args: string[] = [], env: Record<string, string> = {}): Promise<{ status: number | null; out: string; log: string }> {
  const copy = path.join(m.dir, 'install.sh');
  fs.copyFileSync(SH, copy);
  return new Promise((res) => {
    const c = spawn('sh', [copy, '--no-open', '--no-app', '--name', 't2-057-upd', ...args], {
      env: {
        PATH: process.env.PATH!,
        HOME: m.home,
        NATIVE_LOG: m.log,
        FAKE_VERSION: m.fakeVersion,
        CURL_CA_BUNDLE: TLS.certFile,
        KRIYA_UPDATE_MANIFEST_URL: `${ch.base}/ch/latest.json`,
        KRIYA_NATIVE_OS: 'Linux',
        KRIYA_POLL_S: '0.2',
        KRIYA_HEALTH_TIMEOUT_S: '3',
        ...env,
      },
    });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    c.stderr.on('data', (d) => (out += d));
    c.on('close', (status) => res({ status, out, log: fs.existsSync(m.log) ? fs.readFileSync(m.log, 'utf8') : '' }));
  });
}
const backups = (m: M) => {
  const d = path.join(m.inst, 'update-backups');
  return fs.existsSync(d) ? fs.readdirSync(d).filter((x) => !x.endsWith('.partial')).sort() : [];
};
const manifest = (m: M, id: string) => JSON.parse(fs.readFileSync(path.join(m.inst, 'update-backups', id, 'manifest.json'), 'utf8'));
const memory = (m: M) => fs.readFileSync(path.join(m.inst, 'agent', 'master', 'memory', 'prefs.md'), 'utf8');

test('an upgrade over a running instance takes the light backup first (the old app, both versions, the important pieces only)', async () => {
  release('0.5.7');
  const m = await machine();
  const r = await install(m);
  assert.equal(r.status, 0, r.out);
  assert.equal(fs.readFileSync(m.fakeVersion, 'utf8').trim(), '0.5.7');
  const ids = backups(m);
  assert.equal(ids.length, 1, r.out);
  const b = manifest(m, ids[0]!);
  assert.equal(b.fromVersion, '0.5.6');
  assert.equal(b.toVersion, '0.5.7');
  assert.equal(b.fromApp, path.join(m.kdir, 'app', '0.5.6'));
  const files = b.files.map((f: any) => f.path);
  for (const f of ['kriya-one.env', 'agent/master/memory/prefs.md', 'agent/state/automations.json', 'agent/skills/pdf/SKILL.md']) assert.ok(files.includes(f), f);
  assert.ok(!files.some((f: string) => f.includes('canvas')), 'no canvas history');
  assert.match(r.out, /light backup of "t2-057-upd" before 0\.5\.6 → 0\.5\.7: \d+ files/);
  assert.match(r.out, /to go back: --rollback/);
  // The light backup is taken before the restart (the new version never ran on unsaved data).
  assert.ok(b.createdAt <= new Date().toISOString());
});

test('gap (a): KRIYA_APP_ROOT=app/current and a new version that never answers: current points back at 0.5.6 (never at itself) and 0.5.6 restarts', async () => {
  release('0.5.7', { broken: true });
  const m = await machine({ envApp: 'current' });
  const r = await install(m);
  assert.notEqual(r.status, 0);
  const cur = fs.readlinkSync(path.join(m.kdir, 'app', 'current'));
  assert.notEqual(cur, 'current', 'app/current must never point at itself');
  assert.equal(cur, '0.5.6');
  assert.match(r.log, new RegExp(`^kriya-native restart --name t2-057-upd --data ${m.kdir} --app-root ${path.join(m.kdir, 'app', '0.5.6')}$`, 'm'), r.log);
  assert.equal(fs.readFileSync(m.fakeVersion, 'utf8').trim(), '0.5.6', 'the old version runs again');
  assert.match(r.out, /The previous version \(0\.5\.6\) is back/);
});

test('a new version that migrates the data and never answers: the automatic rollback puts the light backup back too', async () => {
  release('0.5.7', { broken: true, migrate: true });
  const m = await machine();
  const r = await install(m);
  assert.notEqual(r.status, 0);
  assert.equal(memory(m), 'likes short answers\n', 'the migration is undone');
  assert.ok(!fs.existsSync(path.join(m.inst, 'agent', 'state', 'automations.v2.json')));
  assert.match(r.out, /your data is as it was before the update \(light backup /);
  assert.match(r.log, /^kriya-native stop --name t2-057-upd/m, 'stopped before the data was put back');
  assert.equal(fs.readlinkSync(path.join(m.kdir, 'app', 'current')), '0.5.6');
  assert.equal(fs.readFileSync(m.fakeVersion, 'utf8').trim(), '0.5.6');
});

test('install.sh --rollback: the previous app AND the light backup together; what the newer version wrote is moved aside', async () => {
  release('0.5.7', { migrate: true });
  const m = await machine({ envApp: 'current' });
  const up = await install(m);
  assert.equal(up.status, 0, up.out);
  assert.equal(memory(m), 'MIGRATED by 0.5.7\n');
  fs.writeFileSync(m.log, '');
  const r = await install(m, ['--rollback']);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /rolling "t2-057-upd" back from 0\.5\.7 to 0\.5\.6/);
  const lines = r.log.trim().split('\n');
  assert.match(lines[0]!, new RegExp(`^kriya-native stop --name t2-057-upd --data ${m.kdir} --app-root ${path.join(m.kdir, 'app', '0.5.7')}$`));
  assert.match(lines.at(-1)!, new RegExp(`^kriya-native restart --name t2-057-upd --data ${m.kdir} --app-root ${path.join(m.kdir, 'app', '0.5.6')}$`));
  assert.equal(fs.readlinkSync(path.join(m.kdir, 'app', 'current')), '0.5.6');
  assert.equal(fs.readFileSync(m.fakeVersion, 'utf8').trim(), '0.5.6');
  assert.equal(memory(m), 'likes short answers\n');
  assert.ok(!fs.existsSync(path.join(m.inst, 'agent', 'state', 'automations.v2.json')));
  assert.equal(fs.readFileSync(path.join(m.inst, 'agent', 'canvas', 'page.html'), 'utf8'), '<p>canvas</p>', 'canvas untouched');
  const id = backups(m)[0]!;
  const aside = fs.readdirSync(path.join(m.inst, 'update-backups', id)).find((d) => d.startsWith('replaced-'))!;
  assert.equal(fs.readFileSync(path.join(m.inst, 'update-backups', id, aside, 'agent', 'master', 'memory', 'prefs.md'), 'utf8'), 'MIGRATED by 0.5.7\n', 'moved aside, not deleted');
  assert.match(r.out, /Rolled back: Kriya One 0\.5\.6 is running again/);
});

test('--rollback with no light backup, or with the previous app gone: refused, nothing changed', async () => {
  const m = await machine();
  const none = await install(m, ['--rollback']);
  assert.notEqual(none.status, 0);
  assert.match(none.out, /no light backup from an update/);
  assert.equal(none.log, '');
  release('0.5.7');
  assert.equal((await install(m)).status, 0);
  fs.rmSync(path.join(m.kdir, 'app', '0.5.6'), { recursive: true });
  fs.writeFileSync(m.log, '');
  const gone = await install(m, ['--rollback']);
  assert.notEqual(gone.status, 0);
  assert.match(gone.out, /the app of Kriya One 0\.5\.6 .* is no longer on this computer: nothing was changed\. Install it again with {2}--version 0\.5\.6/);
  assert.equal(gone.log, '');
  assert.equal(fs.readFileSync(m.fakeVersion, 'utf8').trim(), '0.5.7');
});

test('an upgrade of a stopped instance takes the light backup too; KRIYA_UPDATE_BACKUP=0 skips it', async () => {
  release('0.5.7');
  const m = await machine({ running: false });
  const r = await install(m);
  assert.equal(r.status, 0, r.out);
  assert.equal(backups(m).length, 1);
  assert.equal(manifest(m, backups(m)[0]!).fromVersion, '0.5.6');
  const m2 = await machine();
  const r2 = await install(m2, [], { KRIYA_UPDATE_BACKUP: '0' });
  assert.equal(r2.status, 0, r2.out);
  assert.deepEqual(backups(m2), []);
  assert.match(r2.out, /without the light backup/);
});

// NAT-RB2 (Desk x86 gate, 0.5.7 RC): under systemd --user the light backup puts kriya-one.env (naming the older app)
// back before the restart, so 0.5.6's kriya-native.sh `restart` only started the unit, which still ran 0.5.7.
// install.sh now sees the unit run another app folder and has the older app's kriya-native.sh `install` it again.
const unitOf = (m: M) => path.join(m.home, '.config', 'systemd', 'user', 'kriya-one-t2-057-upd.service');
const unitApp = (m: M) => fs.readFileSync(unitOf(m), 'utf8').match(/^ConditionPathExists=(.*)\/server\/main\.ts$/m)?.[1];
function systemdMode(m: M) {
  fs.mkdirSync(path.dirname(unitOf(m)), { recursive: true });
  fs.writeFileSync(unitOf(m), `ConditionPathExists=${path.join(m.kdir, 'app', '0.5.6')}/server/main.ts\n`);
  return { STUB_UNIT: unitOf(m) };
}

test('NAT-RB2 systemd: install.sh --rollback brings back 0.5.6 itself (the unit runs app/0.5.6 again), with the data', async () => {
  release('0.5.7', { migrate: true });
  const m = await machine();
  const env = systemdMode(m);
  const up = await install(m, [], env);
  assert.equal(up.status, 0, up.out);
  assert.equal(unitApp(m), path.join(m.kdir, 'app', '0.5.7'));
  assert.equal(fs.readFileSync(m.fakeVersion, 'utf8').trim(), '0.5.7');
  fs.writeFileSync(m.log, '');
  const r = await install(m, ['--rollback'], env);
  assert.equal(r.status, 0, r.out + r.log);
  assert.equal(unitApp(m), path.join(m.kdir, 'app', '0.5.6'), r.log);
  assert.equal(fs.readFileSync(m.fakeVersion, 'utf8').trim(), '0.5.6', r.log);
  assert.equal(memory(m), 'likes short answers\n');
  assert.match(r.log.trim().split('\n').at(-1)!, new RegExp(`^kriya-native install --name t2-057-upd --data ${m.kdir} --app-root ${path.join(m.kdir, 'app', '0.5.6')} --no-open$`));
  assert.match(r.out, /Rolled back: Kriya One 0\.5\.6 is running again/);
});

test('NAT-RB2 systemd: the automatic rollback after a new version that never answers runs 0.5.6 again too', async () => {
  release('0.5.7', { broken: true, migrate: true });
  const m = await machine();
  const env = systemdMode(m);
  const r = await install(m, [], env);
  assert.notEqual(r.status, 0);
  assert.equal(unitApp(m), path.join(m.kdir, 'app', '0.5.6'), r.log);
  assert.equal(fs.readFileSync(m.fakeVersion, 'utf8').trim(), '0.5.6', r.log);
  assert.equal(memory(m), 'likes short answers\n');
  assert.match(r.out, /The previous version \(0\.5\.6\) is back; your data is as it was before the update/);
});

test('NAT-RB2 systemd: an update over an instance whose unit runs another app than kriya-one.env names labels the light backup with the app that runs (version AND folder)', async () => {
  // the state an unfixed rollback left (Desk gate): kriya-one.env names app/0.5.6, the unit (and /healthz) run 0.5.7
  const m = await machine();
  const env = systemdMode(m);
  appTree(path.join(m.kdir, 'app', '0.5.7'), '0.5.7');
  fs.writeFileSync(unitOf(m), `ConditionPathExists=${path.join(m.kdir, 'app', '0.5.7')}/server/main.ts\n`);
  fs.writeFileSync(m.fakeVersion, '0.5.7');
  release('0.5.8');
  const r = await install(m, [], env);
  assert.equal(r.status, 0, r.out + r.log);
  const b = manifest(m, backups(m)[0]!);
  assert.equal(b.fromVersion, '0.5.7');
  assert.equal(b.fromApp, path.join(m.kdir, 'app', '0.5.7'), 'the app that ran (and wrote the data), not the one kriya-one.env named');
  assert.equal(fs.readFileSync(m.fakeVersion, 'utf8').trim(), '0.5.8');
});
