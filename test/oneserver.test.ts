import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { installerPort, tmpDir } from './harness.ts';

// 0.4.8-rc.5 (deploy/one/install.sh), Linux, for real, in a throwaway HOME with the fake engine
// (test/fixtures/fake-docker.mjs):
// - the same install command again, for a Kriya One here already (also a stopped one), updates it in place with its
//   saved options and data: "Found your existing Kriya One …", never a setup from scratch;
// - the cheat sheet after an install and an update (not after kriya-one config); kriya-one help --short;
// - the "Kriya One Server" shortcut (the control app), next to "Kriya One": the "Kriya One" one tidying itself away
//   once the app is installed leaves it; uninstall removes both;
// - kriya-one status --json, also when Docker isn't running (the control app shows that).

const REPO = path.resolve(import.meta.dirname, '..');
const SH = path.join(REPO, 'deploy/one/install.sh');
const ROOT = tmpDir('kriya-oneserver-');
const BIN = path.join(ROOT, 'bin');
fs.mkdirSync(BIN, { recursive: true });
fs.copyFileSync(path.join(REPO, 'test/fixtures/fake-docker.mjs'), path.join(BIN, 'docker'));
fs.chmodSync(path.join(BIN, 'docker'), 0o755);
const CALLS = path.join(ROOT, 'calls.log');
for (const cmd of ['xdg-open', 'gio', 'gtk-launch', 'update-desktop-database']) fs.writeFileSync(path.join(BIN, cmd), `#!/bin/sh\nprintf '%s\\n' "${cmd} $*" >>${JSON.stringify(CALLS)}\n`, { mode: 0o755 });
// A control app that says how it was started.
const PANEL = path.join(ROOT, 'kriya-one-panel');
fs.writeFileSync(PANEL, `#!/bin/sh\nprintf '%s\\n' "panel $*" >>${JSON.stringify(CALLS)}\n`, { mode: 0o755 });
const PIDS = path.join(ROOT, 'pids');
after(() => {
  for (const p of (fs.existsSync(PIDS) ? fs.readFileSync(PIDS, 'utf8') : '').split('\n').filter(Boolean)) {
    try {
      process.kill(Number(p));
    } catch {}
  }
});
const linux = process.platform === 'linux' && !/microsoft/i.test(fs.readFileSync('/proc/version', 'utf8'));
const IMAGE = 'kriya-one:local';

let n = 0;
function box() {
  const home = path.join(ROOT, `home${++n}`);
  fs.mkdirSync(path.join(home, 'Desktop'), { recursive: true });
  const env: Record<string, string> = {
    PATH: `${BIN}:${process.env.PATH}`,
    HOME: home,
    TZ: 'UTC',
    DISPLAY: ':99',
    FAKE_DOCKER_LOG: path.join(home, 'docker.log'),
    FAKE_DOCKER_STATE: path.join(home, 'docker.json'),
    FAKE_DOCKER_PIDS: PIDS,
    FAKE_DOCKER_STATUS: path.join(home, 'status.json'),
    KRIYA_ONE_WAIT: '20',
    KRIYA_ONE_DOWNLOAD: 'http://127.0.0.1:9',
    KRIYA_ONE_PANEL: PANEL,
    KRIYA_TAILSCALE: path.join(home, 'no-tailscale'),
  };
  for (const k of ['XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'WSL_DISTRO_NAME', 'KRIYA_ONE_IMAGE', 'KRIYA_DIR', 'KRIYA_ONE_YES']) delete env[k];
  const run = (args: string[], o: { cli?: boolean; file?: string; env?: Record<string, string> } = {}) => {
    fs.writeFileSync(CALLS, '');
    const r = spawnSync('sh', [o.file ?? (o.cli ? path.join(home, '.local/bin/kriya-one') : SH), ...args], { env: { ...env, ...o.env }, encoding: 'utf8', timeout: 90_000, stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout, calls: fs.readFileSync(CALLS, 'utf8').split('\n').filter(Boolean) };
  };
  const status = (s: object) => fs.writeFileSync(env.FAKE_DOCKER_STATUS!, JSON.stringify(s));
  const docker = () => fs.readFileSync(env.FAKE_DOCKER_LOG!, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]);
  const containers = () => Object.keys(JSON.parse(fs.readFileSync(env.FAKE_DOCKER_STATE!, 'utf8')).containers).sort();
  return { home, env, run, status, docker, containers, apps: path.join(home, '.local/share/applications'), desk: path.join(home, 'Desktop'), launchers: path.join(home, '.config/kriya-one/launchers') };
}
const SET_UP = { mode: 'one', pending: false, setupDone: true, engine: 'agy', appInstalled: false, appName: 'Kriya One · Therapist' };

test('the same install command again over a stopped Kriya One updates it in place: its options and data kept, the old container kept, no setup', { skip: !linux && 'Linux only' }, async () => {
  const b = box();
  const port = await installerPort();
  b.status(SET_UP);
  const cmd = ['--yes', '--no-open', '--name', 'therapist', '--port', String(port)];
  const first = b.run(cmd, { env: { FAKE_DOCKER_VERSION: '0.4.7' } });
  assert.equal(first.code, 0, first.out);
  const data = path.join(b.home, 'Kriya/therapist/data');
  fs.mkdirSync(path.join(data, '.one.untrusted-1796141165466'), { recursive: true });
  fs.writeFileSync(path.join(data, '.one.untrusted-1796141165466/one.json'), '{"password":{"scrypt":{"hash":"h"}},"setupDone":true}');
  fs.writeFileSync(path.join(data, 'chat.txt'), 'her chats');
  // An install from before rc.5 saved a version tag; the portal's command names no image.
  const envf = path.join(b.home, 'Kriya/therapist/kriya-one.env');
  fs.writeFileSync(envf, fs.readFileSync(envf, 'utf8').replace(/^KRIYA_ONE_IMAGE=.*$/m, 'KRIYA_ONE_IMAGE=ghcr.io/trueskillacademy/kriya-one:0.4.7'));
  assert.equal(b.run(['stop'], { cli: true }).code, 0);

  const again = b.run(cmd, { env: { FAKE_DOCKER_VERSION: '0.4.8-rc.5' } });
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /Found your existing Kriya One "therapist" \(0\.4\.7\): updating it and keeping its settings, sign-in and data/);
  assert.match(again.out, /Found your existing Kriya One "therapist": updated to 0\.4\.8-rc\.5 and kept your settings\./);
  assert.match(again.out, /Sign in with the password you chose before\./);
  assert.doesNotMatch(again.out, /Finish the setup|Name \(the container/);
  const runs = b.docker().filter((a) => a[0] === 'run' && !a.includes('--rm'));
  assert.equal(runs.length, 2);
  const last = runs.at(-1)!;
  assert.equal(last.at(-1), 'ghcr.io/trueskillacademy/kriya-one:latest', 'a saved version tag follows latest');
  assert.ok(b.docker().some((a) => a[0] === 'pull' && a[1] === 'ghcr.io/trueskillacademy/kriya-one:latest'), 'pulled');
  assert.ok(last.includes('KRIYA_ONE_BIND=127.0.0.1'), 'the new container has the new options');
  assert.ok(last.includes(`127.0.0.1:${port}:7800`), 'the same port');
  assert.ok(last.includes(`${data}:/agent`), 'the same data folder');
  const cs = b.containers();
  assert.equal(cs.length, 2);
  assert.match(cs.join(' '), /kriya-one-therapist-old-\d{8}-\d{6}/, 'the old one kept for rollback');
  assert.equal(fs.readFileSync(path.join(data, 'chat.txt'), 'utf8'), 'her chats', 'data untouched');
  assert.ok(fs.existsSync(path.join(data, '.one.untrusted-1796141165466/one.json')), 'the moved-aside setup is left for the server to bring back');
  assert.match(fs.readFileSync(envf, 'utf8'), /^KRIYA_ONE_IMAGE=ghcr\.io\/trueskillacademy\/kriya-one:latest$/m);
  assert.match(again.out, /kriya-one rollback +go back to the version before the last update/, 'the cheat sheet');

  // The default command (no --name), no questions, one Kriya One here: that one again, not a new "assistant".
  const plain = b.run(['--yes', '--no-open'], { env: { FAKE_DOCKER_VERSION: '0.4.8-rc.5' } });
  assert.equal(plain.code, 0, plain.out);
  assert.match(plain.out, /Found your existing Kriya One "therapist": it is up to date \(0\.4\.8-rc\.5\), started again with your settings kept\./);
  assert.ok(!fs.existsSync(path.join(b.home, 'Kriya/assistant')), 'no second instance');
});

test('the images moved: the same install command again moves a saved image at the old address (the mirror) to the new one, same tag; a custom image stays', { skip: !linux && 'Linux only' }, async () => {
  const b = box();
  const port = await installerPort();
  b.status(SET_UP);
  const OLD = 'ghcr.io/abhishekashokvkumar/kriya-one'; // the mirror: release-identity.json keeps this line as it is
  const cmd = ['--yes', '--no-open', '--name', 'moved', '--port', String(port)];
  assert.equal(b.run([...cmd, '--image', `${OLD}:latest`], { env: { FAKE_DOCKER_VERSION: '0.4.8' } }).code, 0);
  const envf = path.join(b.home, 'Kriya/moved/kriya-one.env');
  assert.match(fs.readFileSync(envf, 'utf8'), new RegExp(`^KRIYA_ONE_IMAGE=${OLD.replace(/[./]/g, '\\$&')}:latest$`, 'm'));
  const again = b.run(cmd, { env: { FAKE_DOCKER_VERSION: '0.4.8' } });
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /Kriya One now comes from ghcr\.io\/trueskillacademy\/kriya-one\x1B\[0m\n/);
  assert.match(again.out, /Found your existing Kriya One "moved"/);
  const last = b.docker().filter((a) => a[0] === 'run').at(-1)!;
  assert.equal(last.at(-1), 'ghcr.io/trueskillacademy/kriya-one:latest', 'the same tag at the new address');
  assert.ok(b.docker().some((a) => a[0] === 'pull' && a[1] === 'ghcr.io/trueskillacademy/kriya-one:latest'), 'pulled from the new address');
  assert.match(fs.readFileSync(envf, 'utf8'), /^KRIYA_ONE_IMAGE=ghcr\.io\/trueskillacademy\/kriya-one:latest$/m, 'saved');
  assert.match(b.containers().join(' '), /kriya-one-moved-old-\d{8}-\d{6}/, 'the old one kept for rollback');
  // Once moved, nothing to say again.
  assert.doesNotMatch(b.run(cmd, { env: { FAKE_DOCKER_VERSION: '0.4.8' } }).out, /now comes from/);

  // A custom image (another registry) is never moved.
  const c = ['--yes', '--no-open', '--name', 'custom', '--port', String(await installerPort())];
  assert.equal(b.run([...c, '--image', 'registry.example.com/me/kriya-one:mine'], { env: { FAKE_DOCKER_VERSION: '0.4.8' } }).code, 0);
  const c2 = b.run(c, { env: { FAKE_DOCKER_VERSION: '0.4.8' } });
  assert.equal(c2.code, 0, c2.out);
  assert.doesNotMatch(c2.out, /now comes from/);
  assert.equal(b.docker().filter((a) => a[0] === 'run').at(-1)!.at(-1), 'registry.example.com/me/kriya-one:mine');
});

test('the cheat sheet after install, not after config; help --short without Docker', { skip: !linux && 'Linux only' }, async () => {
  const b = box();
  const port = await installerPort();
  b.status(SET_UP);
  const inst = b.run(['--yes', '--no-open', '--name', 'coach', '--port', String(port), '--image', IMAGE]);
  assert.equal(inst.code, 0, inst.out);
  const from = inst.out.indexOf('Your Kriya One');
  const sheet = inst.out.slice(from, inst.out.indexOf('\n', inst.out.indexOf('The command is in', from)));
  assert.match(sheet, /^Your Kriya One "Coach": the kriya-one command(\x1b\[0m)?$/m);
  for (const c of ['open', 'status', 'stop / start', 'restart', 'update', 'logs', 'config', 'services', 'voice', 'rollback', 'uninstall', 'menu', 'help']) assert.match(sheet, new RegExp(`^  kriya-one ${c.replace('/', '\\/')} +\\S`, 'm'), c);
  assert.match(sheet, new RegExp(`The command is in ${path.join(b.home, '.local/bin').replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\. The control app: "Kriya One Server \\(Coach\\)" on your Desktop`));
  assert.ok(sheet.split('\n').filter(Boolean).length <= 18, 'about 15 lines (18 with R8: vocab, brand, join-code)');
  const cf = b.run(['config', '--memory', '3g', '--yes'], { cli: true });
  assert.equal(cf.code, 0, cf.out);
  assert.doesNotMatch(cf.out, /Your Kriya One/);
  const h = b.run(['help', '--short'], { cli: true, env: { PATH: `${path.join(ROOT, 'nodocker')}:/usr/bin:/bin` } });
  assert.equal(h.code, 0, h.out);
  assert.match(h.out, /kriya-one uninstall +remove it \(your data stays\)/);
});

test('"Kriya One Server": made with the install, opens the control app; the "Kriya One" shortcut tidying itself leaves it; uninstall removes both', { skip: !linux && 'Linux only' }, async () => {
  const b = box();
  const port = await installerPort();
  b.status(SET_UP);
  const inst = b.run(['--yes', '--no-open', '--name', 'therapist', '--port', String(port), '--image', IMAGE]);
  assert.equal(inst.code, 0, inst.out);
  const bin = path.join(b.home, '.local/bin/kriya-one-panel');
  assert.equal(fs.readFileSync(bin, 'utf8'), fs.readFileSync(PANEL, 'utf8'), 'the control app next to the kriya-one command');
  const sApp = path.join(b.apps, 'kriya-one-server-therapist.desktop');
  const sDesk = path.join(b.desk, 'kriya-one-server-therapist.desktop');
  const mDesk = path.join(b.desk, 'kriya-one-therapist.desktop');
  const sl = path.join(b.launchers, 'therapist-server.sh');
  for (const f of [sApp, sDesk]) {
    const t = fs.readFileSync(f, 'utf8');
    assert.match(t, /^Name=Kriya One Server \(Therapist\)$/m);
    assert.match(t, /^X-Kriya-One-Server=therapist$/m);
    assert.doesNotMatch(t, /X-Kriya-One-Instance/, 'not one of the "Kriya One" shortcut\'s files');
    assert.ok(t.includes(`Exec=sh "${sl}"`));
  }
  assert.equal(spawnSync('sh', ['-n', sl]).status, 0);
  let l = b.run([], { file: sl });
  assert.equal(l.code, 0, l.out);
  assert.deepEqual(l.calls, ['panel --name therapist'], 'the launcher opens the control app');

  // The app installed: the "Kriya One" launcher removes its desktop copy; "Kriya One Server" stays.
  b.status({ ...SET_UP, appInstalled: true });
  l = b.run([], { file: path.join(b.launchers, 'therapist.sh') });
  assert.equal(l.code, 0, l.out);
  assert.ok(!fs.existsSync(mDesk), 'the "Kriya One" desktop copy tidied itself');
  assert.ok(fs.existsSync(sDesk) && fs.existsSync(sApp), '"Kriya One Server" untouched');
  // An update remakes it (the desktop copy too, since it is there); one deleted by hand doesn't come back.
  b.status(SET_UP);
  assert.equal(b.run(['config', '--memory', '3g', '--yes'], { cli: true }).code, 0);
  assert.ok(fs.existsSync(sDesk));
  fs.rmSync(sDesk);
  assert.equal(b.run(['config', '--memory', '4g', '--yes'], { cli: true }).code, 0);
  assert.ok(!fs.existsSync(sDesk) && fs.existsSync(sApp), 'deleted by hand: stays deleted; the app list keeps it');
  // No control app: the launcher falls back to kriya-one menu in a terminal.
  fs.rmSync(bin);
  // Only an xterm here (no other terminal of this machine): sh, uname and printf are all the launcher needs besides.
  const tools = path.join(ROOT, 'tools-xterm');
  fs.mkdirSync(tools, { recursive: true });
  for (const t of ['sh', 'uname']) if (!fs.existsSync(path.join(tools, t))) fs.symlinkSync(spawnSync('sh', ['-c', `command -v ${t}`], { encoding: 'utf8' }).stdout.trim(), path.join(tools, t));
  fs.writeFileSync(path.join(tools, 'xterm'), `#!/bin/sh\nprintf '%s\\n' "xterm $*" >>${JSON.stringify(CALLS)}\n`, { mode: 0o755 });
  l = b.run([], { file: sl, env: { PATH: tools } });
  assert.deepEqual(l.calls, [`xterm -e sh -c sh '${path.join(b.home, '.local/bin/kriya-one')}' menu --name therapist`], l.out);

  const un = b.run(['uninstall', '--yes'], { cli: true });
  assert.equal(un.code, 0, un.out);
  assert.match(un.out, /removed the shortcut "Kriya One \(Therapist\)"/);
  assert.match(un.out, /removed the shortcut "Kriya One Server \(Therapist\)"/);
  for (const f of [sApp, sDesk, sl, path.join(b.apps, 'kriya-one-therapist.desktop')]) assert.ok(!fs.existsSync(f), `${f} removed`);
});

test('kriya-one status --json: running, stopped, and Docker not running', { skip: !linux && 'Linux only' }, async () => {
  const b = box();
  const port = await installerPort();
  b.status(SET_UP);
  assert.equal(b.run(['--yes', '--no-open', '--name', 'therapist', '--port', String(port), '--image', IMAGE], { env: { FAKE_DOCKER_VERSION: '0.4.8-rc.5' } }).code, 0);
  let r = b.run(['status', '--json'], { cli: true });
  assert.equal(r.code, 0, r.out);
  let j = JSON.parse(r.stdout);
  assert.equal(j.name, 'therapist');
  assert.equal(j.display, 'Therapist');
  assert.equal(j.docker, true);
  assert.equal(j.installed, true);
  assert.equal(j.state, 'running');
  assert.equal(j.health, 'healthy');
  assert.equal(j.version, '0.4.8-rc.5');
  assert.equal(j.url, `http://localhost:${port}/`);
  assert.equal(j.engine, 'agy');
  assert.equal(j.setupDone, true);
  assert.equal(j.pending, false);
  assert.equal(j.port, port);
  assert.equal(b.run(['stop'], { cli: true }).code, 0);
  j = JSON.parse(b.run(['status', '--json'], { cli: true }).stdout);
  assert.equal(j.state, 'exited');
  assert.equal(j.health, 'stopped');
  r = b.run(['status', '--json'], { cli: true, env: { FAKE_DOCKER_DOWN: '1' } });
  assert.equal(r.code, 0, r.out);
  j = JSON.parse(r.stdout);
  assert.equal(j.docker, false);
  assert.equal(j.name, 'therapist');
  assert.match(j.dockerHint, /^Docker isn't running\. Start it in a terminal: sudo systemctl start docker$/);
  assert.equal(j.saved, true);
});

test('kriya-one status --json: the setup code for the control app only (KRIYA_ONE_PANEL=1), only while setup is pending (0.4.9 R6)', { skip: !linux && 'Linux only' }, async () => {
  const b = box();
  const port = await installerPort();
  // No status file: the fake server answers "setup pending"; its log has "first-run setup code: ABCD-EF23".
  assert.equal(b.run(['--yes', '--no-open', '--name', 'therapist', '--port', String(port), '--image', IMAGE], { env: { FAKE_DOCKER_VERSION: '0.4.9' } }).code, 0);
  const panel = { KRIYA_ONE_PANEL: '1', KRIYA_ONE_YES: '1' };
  let j = JSON.parse(b.run(['status', '--json'], { cli: true, env: panel }).stdout);
  assert.equal(j.pending, true);
  assert.equal(j.setupCode, 'ABCD-EF23', 'the control app gets the code');
  j = JSON.parse(b.run(['status', '--json'], { cli: true }).stdout);
  assert.equal(j.setupCode, undefined, 'not for anything else');
  b.status(SET_UP);
  j = JSON.parse(b.run(['status', '--json'], { cli: true, env: panel }).stdout);
  assert.equal(j.pending, false);
  assert.equal(j.setupCode, undefined, 'not once setup is done');
  assert.equal(b.run(['stop'], { cli: true }).code, 0);
  j = JSON.parse(b.run(['status', '--json'], { cli: true, env: panel }).stdout);
  assert.equal(j.setupCode, undefined, 'not while stopped');
});

test('macOS (as generated, not run on a Mac): "Kriya One Server" is its own .app (name, bundle id), its launcher parses', () => {
  const lib = path.join(ROOT, 'install-lib.sh');
  const src = fs.readFileSync(SH, 'utf8').split('\n');
  fs.writeFileSync(lib, src.slice(0, src.findLastIndex((l) => l.startsWith('{ entry "$@"; }'))).join('\n'));
  const home = path.join(ROOT, 'machome');
  fs.mkdirSync(home, { recursive: true });
  const app = path.join(home, 'Kriya One Server (Therapist).app');
  fs.writeFileSync(path.join(home, 'launch.sh'), '#!/bin/sh\n');
  const r = spawnSync('sh', ['-c', `. ${JSON.stringify(lib)}\nNAME=therapist DISPLAY_NAME=Therapist CFGDIR=${home}/cfg; mac_app ${JSON.stringify(app)} ${JSON.stringify(path.join(home, 'launch.sh'))} /nonexistent "$(server_label)" "one.kriya.server.$NAME"; server_launcher > ${home}/server.sh`], { encoding: 'utf8', env: { PATH: process.env.PATH!, HOME: home } });
  assert.equal(r.status, 0, r.stderr);
  const plist = fs.readFileSync(path.join(app, 'Contents/Info.plist'), 'utf8');
  assert.match(plist, /<key>CFBundleIdentifier<\/key><string>one\.kriya\.server\.therapist<\/string>/);
  assert.match(plist, /<key>CFBundleName<\/key><string>Kriya One Server \(Therapist\)<\/string>/);
  assert.doesNotMatch(plist, /one\.kriya\.shortcut\./, 'not the "Kriya One" shortcut\'s id (its tidying looks for that)');
  const py = spawnSync('python3', ['-c', 'import plistlib,sys; d=plistlib.load(open(sys.argv[1],"rb")); print(d["CFBundleName"], d["CFBundleExecutable"])', path.join(app, 'Contents/Info.plist')], { encoding: 'utf8' });
  if (py.status === 0) assert.equal(py.stdout.trim(), 'Kriya One Server (Therapist) launch');
  const l = fs.readFileSync(path.join(home, 'server.sh'), 'utf8');
  assert.equal(spawnSync('sh', ['-n', path.join(home, 'server.sh')]).status, 0);
  assert.match(l, /kriya-one-menu-\$NAME\.command/, 'macOS without the control app: kriya-one menu in Terminal (a .command)');
  assert.match(l, /exec "\$PANEL" --name "\$NAME"/);
});
