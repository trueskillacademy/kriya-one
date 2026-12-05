import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { freePort, installerPort, tmpDir } from './harness.ts';

// 0.4.8-rc.5 for Windows (deploy/one/install.ps1), as test/oneserver.test.ts is for install.sh: run by pwsh on Linux
// against the fake engine (test/fixtures/fake-docker.mjs), in a throwaway home:
// - the same install command again, for a Kriya One here already (also a stopped one), updates it in place;
// - the cheat sheet after an install and an update (not after kriya-one config); kriya-one help --short;
// - kriya-one status --json (also with Docker down), and every subcommand the control app (deploy/one/panel) runs,
//   non-interactively (KRIYA_ONE_YES=1, no stdin), with what they say on stdout/stderr;
// - kriya-one-panel.exe next to the kriya-one command (KRIYA_ONE_PANEL, or the portal's, checked against SHA256SUMS);
// - the pure parts (the "Kriya One Server" shortcut's label, target and identification; the status JSON; the
//   reinstall decision and its image; the cheat sheet's lines). The .lnk files themselves need Windows.

const REPO = path.resolve(import.meta.dirname, '..');
const PS1 = path.join(REPO, 'deploy/one/install.ps1');
const ROOT = tmpDir('kriya-oneserver-ps1-');
const BIN = path.join(ROOT, 'bin');
fs.mkdirSync(BIN, { recursive: true });
fs.copyFileSync(path.join(REPO, 'test/fixtures/fake-docker.mjs'), path.join(BIN, 'docker'));
fs.chmodSync(path.join(BIN, 'docker'), 0o755);
const CALLS = path.join(ROOT, 'calls.log');
for (const cmd of ['xdg-open']) fs.writeFileSync(path.join(BIN, cmd), `#!/bin/sh\nprintf '%s\\n' "${cmd} $*" >>${JSON.stringify(CALLS)}\n`, { mode: 0o755 });
// A control app that says how it was started.
const PANEL = path.join(ROOT, 'kriya-one-panel.exe');
fs.writeFileSync(PANEL, `#!/bin/sh\nprintf '%s\\n' "panel $*" >>${JSON.stringify(CALLS)}\n`, { mode: 0o755 });
const PIDS = path.join(ROOT, 'pids');
const which = (cmd: string) => (process.env.PATH ?? '').split(':').map((d) => path.join(d, cmd)).find((p) => fs.existsSync(p)) ?? '';
const PWSH = process.env.PWSH || which('pwsh');
const linux = process.platform === 'linux';
const skip = (!PWSH || !linux) && 'needs pwsh (PWSH or pwsh on PATH) on Linux';

// The portal (the panel's download and SHA256SUMS), in a process of its own.
const REG_PORT = await freePort(1);
const CFG = path.join(ROOT, 'portal.json');
fs.writeFileSync(CFG, JSON.stringify({ version: '0.4.0', digest: `sha256:${'ab'.repeat(32)}`, files: {} }));
const portal = spawn(process.execPath, [path.join(REPO, 'test/fixtures/fake-registry.mjs'), String(REG_PORT), CFG], { stdio: 'ignore' });
for (let i = 0; i < 100; i++) {
  if (spawnSync('curl', ['-s', '-o', '/dev/null', `http://127.0.0.1:${REG_PORT}/token`]).status === 0) break;
  await new Promise((r) => setTimeout(r, 50));
}
after(() => {
  portal.kill();
  for (const p of (fs.existsSync(PIDS) ? fs.readFileSync(PIDS, 'utf8') : '').split('\n').filter(Boolean)) {
    try {
      process.kill(Number(p));
    } catch {}
  }
});
const IMAGE = 'kriya-one:local';
const ARCH = process.arch === 'x64' ? 'amd64' : 'arm64';

let n = 0;
function box() {
  const home = path.join(ROOT, `home${++n}`);
  fs.mkdirSync(home, { recursive: true });
  const env: Record<string, string> = {
    PATH: `${BIN}:${process.env.PATH}`,
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    TZ: 'UTC',
    FAKE_DOCKER_LOG: path.join(home, 'docker.log'),
    FAKE_DOCKER_STATE: path.join(home, 'docker.json'),
    FAKE_DOCKER_PIDS: PIDS,
    FAKE_DOCKER_STATUS: path.join(home, 'status.json'),
    KRIYA_ONE_WAIT: '20',
    KRIYA_ONE_DOWNLOAD: 'http://127.0.0.1:9',
    KRIYA_ONE_PANEL: PANEL,
    KRIYA_TAILSCALE: path.join(home, 'no-tailscale'),
    PROCESSOR_ARCHITECTURE: ARCH.toUpperCase(),
  };
  for (const k of ['XDG_CONFIG_HOME', 'KRIYA_ONE_IMAGE', 'KRIYA_DIR', 'KRIYA_ONE_YES', 'KRIYA_ONE_BIN']) delete env[k];
  const bin = path.join(env.LOCALAPPDATA!, 'Kriya', 'bin');
  const run = (args: string[], o: { cli?: boolean; env?: Record<string, string>; input?: string } = {}) => {
    fs.writeFileSync(CALLS, '');
    fs.writeFileSync(env.FAKE_DOCKER_LOG!, '');
    const r = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', o.cli ? path.join(bin, 'kriya-one.ps1') : PS1, ...args], { env: { ...env, ...o.env }, encoding: 'utf8', timeout: 120_000, stdio: [o.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], input: o.input });
    return { code: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout, stderr: r.stderr, calls: fs.readFileSync(CALLS, 'utf8').split('\n').filter(Boolean) };
  };
  // As the control app runs it: no -NonInteractive, KRIYA_ONE_YES=1 and KRIYA_ONE_PANEL=1, stdin closed, output piped.
  const panel = (args: string[], o: { env?: Record<string, string> } = {}) => {
    fs.writeFileSync(env.FAKE_DOCKER_LOG!, '');
    const r = spawnSync(PWSH, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(bin, 'kriya-one.ps1'), ...args], { env: { ...env, KRIYA_ONE_YES: '1', KRIYA_ONE_PANEL: '1', NO_COLOR: '1', ...o.env }, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout };
  };
  const status = (s: object) => fs.writeFileSync(env.FAKE_DOCKER_STATUS!, JSON.stringify(s));
  const docker = () => fs.readFileSync(env.FAKE_DOCKER_LOG!, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]);
  const containers = () => Object.keys(JSON.parse(fs.readFileSync(env.FAKE_DOCKER_STATE!, 'utf8')).containers).sort();
  return { home, env, bin, run, panel, status, docker, containers };
}
const SET_UP = { mode: 'one', pending: false, setupDone: true, engine: 'agy', appInstalled: false, appName: 'Kriya One · Therapist' };

/** install.ps1's script-level functions (all but its last line, the call), then `script`, in pwsh. */
function ps(script: string) {
  const lib = path.join(ROOT, `lib-${++n}.ps1`);
  const src = fs.readFileSync(PS1, 'utf8').split('\n');
  const last = src.findLastIndex((l) => l.startsWith('if ($true) { try {'));
  fs.writeFileSync(lib, `${src.slice(0, last).join('\n')}\n${script}\n`);
  return spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', lib], { encoding: 'utf8', env: { ...process.env, HOME: ROOT } });
}

test('install.ps1: the images moved: a saved image at the old address (the mirror) moves to the new one, same tag or digest; any other stays', { skip: !PWSH && 'no pwsh' }, () => {
  const OLD = 'ghcr.io/abhishekashokvkumar/kriya-one'; // the mirror: release-identity.json keeps this line as it is
  const d = 'ghcr.io/trueskillacademy/kriya-one:latest';
  const r = ps([`${OLD}:0.4.7`, `${OLD}:latest`, `${OLD}@sha256:ab`, OLD, `${OLD}x:1`, 'registry.example.com/other/kriya-one:0.4.8', 'kriya-one:local', 'ghcr.io/trueskillacademy/kriya-one:0.4.8']
    .map((i) => `"${i} -> [$(Get-KriyaOneMovedImage '${i}' '${d}')]"`).join('\n'));
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split('\n'), [
    `${OLD}:0.4.7 -> [ghcr.io/trueskillacademy/kriya-one:0.4.7]`,
    `${OLD}:latest -> [ghcr.io/trueskillacademy/kriya-one:latest]`,
    `${OLD}@sha256:ab -> [ghcr.io/trueskillacademy/kriya-one@sha256:ab]`,
    `${OLD} -> [ghcr.io/trueskillacademy/kriya-one]`,
    `${OLD}x:1 -> []`,
    'registry.example.com/other/kriya-one:0.4.8 -> []',
    'kriya-one:local -> []',
    'ghcr.io/trueskillacademy/kriya-one:0.4.8 -> []',
  ]);
});

test('install.ps1\'s parts: the "Kriya One Server" label, target and identification; the panel download\'s name', { skip: !PWSH && 'no pwsh' }, () => {
  const r = ps(`
Get-KriyaOneServerLabel 'assistant' ''
Get-KriyaOneServerLabel 'therapist' 'Therapist'
Get-KriyaOneServerLabel 'coach' ''
"asset=$(Get-KriyaOnePanelAsset 'amd64') $(Get-KriyaOnePanelAsset 'x64') $(Get-KriyaOnePanelAsset 'arm64') [$(Get-KriyaOnePanelAsset 'x86')]"
$t = Get-KriyaOneServerTarget 'therapist' 'C:\\A\\Kriya\\bin\\kriya-one-panel.exe' 'C:\\A\\Kriya\\bin\\kriya-one.ps1' 'C:\\W\\powershell.exe' $true
"panel=$($t.Target)|$($t.Arguments)|$($t.Panel)"
$m = Get-KriyaOneServerTarget 'therapist' 'C:\\A\\Kriya\\bin\\kriya-one-panel.exe' 'C:\\A\\Kriya\\bin\\kriya-one.ps1' 'C:\\W\\powershell.exe' $false
"menu=$($m.Target)|$($m.Arguments)|$($m.Panel)"
"is-panel=$(Test-KriyaOneServerLink $t.Target $t.Arguments 'therapist')"
"is-menu=$(Test-KriyaOneServerLink $m.Target $m.Arguments 'therapist')"
"other-name=$(Test-KriyaOneServerLink $t.Target $t.Arguments 'thera') $(Test-KriyaOneServerLink $m.Target $m.Arguments 'therapist2')"
"kriya-one-launcher=$(Test-KriyaOneServerLink 'C:\\W\\powershell.exe' '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "C:\\U\\.config\\kriya-one\\launchers\\therapist.ps1"' 'therapist')"
`);
  assert.equal(r.status, 0, r.stderr);
  const l = r.stdout.split('\n');
  assert.deepEqual(l.slice(0, 3), ['Kriya One Server', 'Kriya One Server (Therapist)', 'Kriya One Server (coach)']);
  assert.match(r.stdout, /^asset=kriya-one-panel-windows-amd64\.exe kriya-one-panel-windows-amd64\.exe kriya-one-panel-windows-arm64\.exe \[\]$/m);
  assert.match(r.stdout, /^panel=C:\\A\\Kriya\\bin\\kriya-one-panel\.exe\|--name therapist\|True$/m);
  assert.match(r.stdout, /^menu=C:\\W\\powershell\.exe\|-NoExit -ExecutionPolicy Bypass -File "C:\\A\\Kriya\\bin\\kriya-one\.ps1" menu --name therapist\|False$/m);
  assert.match(r.stdout, /^is-panel=True$/m);
  assert.match(r.stdout, /^is-menu=True$/m);
  assert.match(r.stdout, /^other-name=False False$/m);
  assert.match(r.stdout, /^kriya-one-launcher=False$/m, 'the "Kriya One" shortcut is never taken for the server one');
});

test('install.ps1\'s parts: the cheat sheet, the status JSON (also Docker down), the reinstall decision and image', { skip: !PWSH && 'no pwsh' }, () => {
  const r = ps(`
Get-KriyaOneCheatSheet 'coach' 'Coach' '' 'C:\\A\\Kriya\\bin'
'---'
Get-KriyaOneCheatSheet 'assistant' '' ' --name assistant' 'C:\\A\\Kriya\\bin'
'---'
ConvertTo-KriyaOneStatusJson @{ name = 'therapist'; display = 'Therapist'; docker = $true; engineCmd = 'docker'; installed = $true; saved = $true; state = 'running'; health = 'healthy'; port = '8810'; url = 'http://localhost:8810/'; pending = $false; setupDone = $true; engine = 'agy'; cliRev = 2; data = 'C:\\K\\therapist' }
ConvertTo-KriyaOneStatusJson @{ name = 'x'; port = ''; pending = 'nope'; cliRev = 2 }
'---'
ConvertTo-KriyaOneStatusJson @{ name = 'x'; pending = $true; setupCode = 'ABCD-EF23'; cliRev = 2 }
ConvertTo-KriyaOneStatusJson @{ name = 'x'; pending = $false; setupCode = 'ABCD-EF23'; cliRev = 2 }
'---'
ConvertTo-KriyaOneDockerDownJson 'therapist' 'Therapist' "Docker isn't running. Start Docker Desktop, wait for it to say it is running, then try again." $true 'C:\\A\\kriya-one.ps1' 2
"re=$(Get-KriyaOneReinstall $true $true) $(Get-KriyaOneReinstall $true $false) $(Get-KriyaOneReinstall $false $true) $(Get-KriyaOneReinstall $false $false)"
"newer=$(@(@('0.4.8', '0.4.8-rc.5'), @('0.4.8-rc.5', '0.4.8'), @('0.4.8-rc.5', '0.4.8-rc.4'), @('0.4.8-rc.10', '0.4.8-rc.9'), @('0.4.8-rc.4', '0.4.8-rc.4'), @('v0.10.0', '0.9.9'), @('0.4.7', '0.4.8-rc.1'), @('0.4.8-rc.1', '0.4.7')) | ForEach-Object { Test-KriyaOneNewer $_[0] $_[1] })"
"img=$(Get-KriyaOneReinstallImage '' 'ghcr.io/trueskillacademy/kriya-one:0.4.7') $(Get-KriyaOneReinstallImage '' 'ghcr.io/trueskillacademy/kriya-one:v0.4.7-rc.1') $(Get-KriyaOneReinstallImage '' 'ghcr.io/trueskillacademy/kriya-one:edge') $(Get-KriyaOneReinstallImage 'mine:1.2' 'ghcr.io/trueskillacademy/kriya-one:0.4.7') $(Get-KriyaOneReinstallImage '' 'localhost:5000/k:0.4.7') $(Get-KriyaOneReinstallImage '' 'localhost:5000/k')"
`);
  assert.equal(r.status, 0, r.stderr);
  const [coach, asst, rest, codes, tail] = r.stdout.split('---\n');
  const c = coach!.trimEnd().split('\n');
  assert.equal(c[0], 'Your Kriya One "Coach": the kriya-one command');
  assert.equal(c.length, 18, 'a header, 16 commands, where it lives');
  assert.equal(c[1], `  ${'kriya-one open'.padEnd(24)} open it in your browser`);
  assert.equal(c[3], `  ${'kriya-one stop / start'.padEnd(24)} stop it, or start it again`);
  // 0.4.10: vocab, brand and join-code after voice, as install.sh's cheat sheet.
  assert.deepEqual(c.slice(10, 13).map((l) => l.trim().split(/ {2,}/)), [['kriya-one vocab', 'words to recognise: list, import FILE'], ['kriya-one brand', "the assistant's name, business and logo"], ['kriya-one join-code', 'a code to join a machine with Kriya Host']]);
  assert.equal(c[16], `  ${'kriya-one help'.padEnd(24)} every command, in detail`);
  assert.equal(c[17], 'The command is in C:\\A\\Kriya\\bin. The control app: "Kriya One Server (Coach)" on your Desktop and in the Start menu (or: kriya-one panel).');
  const a = asst!.trimEnd().split('\n');
  assert.equal(a[0], 'Your Kriya One: the kriya-one command (add --name assistant to each)');
  assert.match(a[17]!, /"Kriya One Server" on your Desktop and in the Start menu \(or: kriya-one panel --name assistant\)\.$/);
  const [j1, j2] = rest!.split('\n');
  const [j3] = tail!.split('\n');
  // 0.4.9 R6: the setup code (the control app's, while setup is pending) is a key of its own at the end, only then.
  const [c1, c2] = codes!.trimEnd().split('\n').map((l) => JSON.parse(l));
  assert.equal(c1.setupCode, 'ABCD-EF23');
  assert.equal(Object.keys(c1).at(-1), 'setupCode');
  assert.equal(c2.setupCode, undefined);
  const o1 = JSON.parse(j1!);
  assert.deepEqual(Object.keys(o1), ['name', 'display', 'docker', 'engineCmd', 'installed', 'saved', 'state', 'health', 'since', 'version', 'image', 'port', 'url', 'otherUrl', 'engine', 'pending', 'setupDone', 'kept', 'data', 'memory', 'cpus', 'bind', 'cli', 'cliRev'], 'install.sh\'s keys, in its order');
  assert.equal(o1.port, 8810);
  assert.equal(o1.pending, false);
  assert.equal(o1.setupDone, true);
  assert.equal(o1.docker, true);
  assert.equal(o1.kept, '');
  assert.equal(o1.cliRev, 2);
  const o2 = JSON.parse(j2!);
  assert.equal(o2.port, null);
  assert.equal(o2.pending, null);
  assert.equal(o2.setupDone, null);
  assert.equal(o2.installed, false);
  assert.deepEqual(JSON.parse(j3!), { name: 'therapist', display: 'Therapist', docker: false, dockerHint: "Docker isn't running. Start Docker Desktop, wait for it to say it is running, then try again.", saved: true, cli: 'C:\\A\\kriya-one.ps1', cliRev: 2 });
  assert.match(r.stdout, /^re=update update start new$/m);
  assert.match(r.stdout, /^newer=True False True True False True False True$/m, 'release candidates in order, as install.sh\'s ver_gt');
  assert.match(r.stdout, /^img=ghcr\.io\/trueskillacademy\/kriya-one:latest ghcr\.io\/trueskillacademy\/kriya-one:latest ghcr\.io\/trueskillacademy\/kriya-one:edge mine:1\.2 localhost:5000\/k:latest localhost:5000\/k$/m);
});

test('pwsh: the same install command again over a stopped Kriya One updates it in place: options, data and the old container kept', { skip }, async () => {
  const b = box();
  const port = await installerPort();
  b.status(SET_UP);
  const cmd = ['-Yes', '-NoOpen', '-Name', 'therapist', '-Port', String(port)];
  const first = b.run(cmd, { env: { FAKE_DOCKER_VERSION: '0.4.7' } });
  assert.equal(first.code, 0, first.out);
  const data = path.join(b.home, 'Kriya/therapist/data');
  fs.writeFileSync(path.join(data, 'chat.txt'), 'her chats');
  const envf = path.join(b.home, 'Kriya/therapist/kriya-one.env');
  fs.writeFileSync(envf, fs.readFileSync(envf, 'utf8').replace(/^KRIYA_ONE_IMAGE=.*$/m, 'KRIYA_ONE_IMAGE=ghcr.io/trueskillacademy/kriya-one:0.4.7'));
  assert.equal(b.run(['stop'], { cli: true }).code, 0);

  const again = b.run(cmd, { env: { FAKE_DOCKER_VERSION: '0.4.8-rc.5' } });
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /Found your existing Kriya One "therapist" \(0\.4\.7\): updating it and keeping its settings, sign-in and data/);
  assert.match(again.out, /Found your existing Kriya One "therapist": updated to 0\.4\.8-rc\.5 and kept your settings\./);
  assert.match(again.out, /Sign in with the password you chose before\./);
  assert.doesNotMatch(again.out, /Finish the setup/);
  const calls = b.docker();
  const runs = calls.filter((a) => a[0] === 'run' && !a.includes('--rm'));
  assert.equal(runs.length, 1);
  assert.equal(runs[0]!.at(-1), 'ghcr.io/trueskillacademy/kriya-one:latest', 'a saved version tag follows latest');
  assert.ok(calls.some((a) => a[0] === 'pull' && a[1] === 'ghcr.io/trueskillacademy/kriya-one:latest'), 'pulled');
  assert.ok(runs[0]!.includes(`127.0.0.1:${port}:7800`), 'the same port');
  assert.ok(runs[0]!.includes(`${data}:/agent`), 'the same data folder');
  assert.match(b.containers().join(' '), /kriya-one-therapist-old-\d{8}-\d{6}/, 'the old one kept for rollback');
  assert.equal(fs.readFileSync(path.join(data, 'chat.txt'), 'utf8'), 'her chats');
  assert.match(fs.readFileSync(envf, 'utf8'), /^KRIYA_ONE_IMAGE=ghcr\.io\/trueskillacademy\/kriya-one:latest$/m);
  assert.match(again.out, /kriya-one rollback +go back to the version before the last update/, 'the cheat sheet');

  // The default command (no -Name), no questions, one Kriya One here: that one again, not a new "assistant".
  const plain = b.run(['-Yes', '-NoOpen'], { env: { FAKE_DOCKER_VERSION: '0.4.8-rc.5' } });
  assert.equal(plain.code, 0, plain.out);
  assert.match(plain.out, /Found your existing Kriya One "therapist": it is up to date \(0\.4\.8-rc\.5\), started again with your settings kept\./);
  assert.ok(!fs.existsSync(path.join(b.home, 'Kriya/assistant')), 'no second instance');
  // A container made by hand (no saved options): started as it is, with a note.
  const h = box();
  const hp = await installerPort();
  assert.equal(spawnSync('docker', ['run', '-d', '--name', 'kriya-one-hand', '-p', `127.0.0.1:${hp}:7800`, IMAGE], { env: h.env }).status, 0);
  spawnSync('docker', ['stop', 'kriya-one-hand'], { env: h.env });
  const hr = h.run(['-Yes', '-NoOpen', '-Name', 'hand', '-Port', String(hp)]);
  assert.equal(hr.code, 0, hr.out);
  assert.match(hr.out, /kriya-one-hand is here, made by hand \(no saved options in .*\): it is started as it is/);
  assert.equal(h.docker().filter((a) => a[0] === 'run').length, 0, 'not recreated');
});

test('pwsh: the cheat sheet after install, not after config; help --short without Docker; the control app next to the command', { skip }, async () => {
  const b = box();
  const port = await installerPort();
  b.status(SET_UP);
  const inst = b.run(['-Yes', '-NoOpen', '-Name', 'coach', '-Port', String(port), '-Image', IMAGE]);
  assert.equal(inst.code, 0, inst.out);
  const from = inst.out.indexOf('Your Kriya One');
  const sheet = inst.out.slice(from, inst.out.indexOf('\n', inst.out.indexOf('The command is in', from)));
  assert.match(sheet, /^Your Kriya One "Coach": the kriya-one command(\x1b\[0m)?$/m);
  for (const c of ['open', 'status', 'stop / start', 'restart', 'update', 'logs', 'config', 'services', 'voice', 'vocab', 'brand', 'join-code', 'rollback', 'uninstall', 'menu', 'help']) assert.match(sheet, new RegExp(`^  kriya-one ${c.replace('/', '\\/')} +\\S`, 'm'), c);
  assert.ok(sheet.includes(`The command is in ${b.bin}. The control app: "Kriya One Server (Coach)" on your Desktop and in the Start menu`), sheet);
  assert.equal(fs.readFileSync(path.join(b.bin, 'kriya-one-panel.exe'), 'utf8'), fs.readFileSync(PANEL, 'utf8'), 'the control app next to the kriya-one command');
  const cf = b.run(['config', '--memory', '3g', '--yes'], { cli: true });
  assert.equal(cf.code, 0, cf.out);
  assert.doesNotMatch(cf.out, /Your Kriya One/);
  const up = b.run(['update', '--yes'], { cli: true });
  assert.equal(up.code, 0, up.out);
  const h = b.run(['help', '--short'], { cli: true, env: { PATH: '/usr/bin:/bin' } });
  assert.equal(h.code, 0, h.out);
  assert.match(h.stdout, /kriya-one uninstall +remove it \(your data stays\)/);
  assert.match(b.run(['help'], { cli: true }).stdout, /status \[--json\][\s\S]*menu[\s\S]*panel[\s\S]*services add ADDRESS/);
  assert.notEqual(b.run(['logs', '--json'], { cli: true }).code, 0, '--json is for status only');
  // kriya-one panel runs it (next to the command) with the name; menu needs a console.
  const pn = b.run(['panel'], { cli: true });
  assert.equal(pn.code, 0, pn.out);
  assert.deepEqual(pn.calls, ['panel --name coach']);
  const mn = b.run(['menu'], { cli: true });
  assert.notEqual(mn.code, 0);
  assert.match(mn.out, /kriya-one menu needs a terminal/);
  // The last purge removes the control app with the command.
  const gone = b.run(['uninstall', '--purge', '--yes'], { cli: true });
  assert.equal(gone.code, 0, gone.out);
  assert.match(gone.out, /kriya-one command is removed/);
  assert.ok(!fs.existsSync(path.join(b.bin, 'kriya-one-panel.exe')) && !fs.existsSync(path.join(b.bin, 'kriya-one.ps1')));
});

test('pwsh: the control app from the portal, checked against SHA256SUMS; a wrong checksum: not used, the install goes on', { skip }, async () => {
  const asset = `kriya-one-panel-windows-${ARCH}.exe`;
  const body = '#!/bin/sh\necho portal panel\n';
  const sum = crypto.createHash('sha256').update(body).digest('hex');
  const portalEnv = { KRIYA_ONE_DOWNLOAD: `http://127.0.0.1:${REG_PORT}`, KRIYA_ONE_PANEL: '1' }; // "1": the control app's own marker, not a file
  fs.writeFileSync(CFG, JSON.stringify({ version: '0.4.0', digest: `sha256:${'ab'.repeat(32)}`, files: { [`/${asset}`]: body, '/SHA256SUMS': `${'0'.repeat(64)}  ${asset}\n` } }));
  const b = box();
  const bad = b.run(['-Yes', '-NoOpen', '-Name', 'p', '-Port', String(await installerPort()), '-Image', IMAGE], { env: portalEnv });
  assert.equal(bad.code, 0, bad.out);
  assert.match(bad.out, new RegExp(`${asset.replace(/\./g, '\\.')} doesn't match its checksum in SHA256SUMS: not used`));
  assert.match(bad.out, /the control app isn't available for this machine yet: the "Kriya One Server \(P\)" shortcut opens kriya-one menu/);
  assert.ok(!fs.existsSync(path.join(b.bin, 'kriya-one-panel.exe')));
  fs.writeFileSync(CFG, JSON.stringify({ version: '0.4.0', digest: `sha256:${'ab'.repeat(32)}`, files: { [`/${asset}`]: body, '/SHA256SUMS': `${sum}  install.ps1\n${sum}  ${asset}\n` } }));
  const ok = b.run(['-Yes', '-NoOpen', '-Name', 'p'], { env: portalEnv });
  assert.equal(ok.code, 0, ok.out);
  assert.equal(fs.readFileSync(path.join(b.bin, 'kriya-one-panel.exe'), 'utf8'), body);
});

test('pwsh: status --json (running, stopped, Docker down) and every command the control app runs, without a console', { skip }, async () => {
  const b = box();
  const port = await installerPort();
  b.status(SET_UP);
  assert.equal(b.run(['-Yes', '-NoOpen', '-Name', 'therapist', '-Port', String(port), '-Image', IMAGE], { env: { FAKE_DOCKER_VERSION: '0.4.8-rc.5' } }).code, 0);
  let r = b.panel(['status', '--json', '--name', 'therapist']);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.stdout.trim().split('\n').length, 1, `one line: ${r.stdout}`);
  let j = JSON.parse(r.stdout);
  assert.equal(j.name, 'therapist');
  assert.equal(j.display, 'Therapist');
  assert.equal(j.docker, true);
  assert.equal(j.engineCmd, 'docker');
  assert.equal(j.installed, true);
  assert.equal(j.saved, true);
  assert.equal(j.state, 'running');
  assert.equal(j.health, 'healthy');
  assert.equal(j.version, '0.4.8-rc.5');
  assert.equal(j.url, `http://localhost:${port}/`);
  assert.equal(j.engine, 'agy');
  assert.equal(j.setupDone, true);
  assert.equal(j.pending, false);
  assert.equal(j.port, port);
  assert.equal(j.image, IMAGE);
  assert.equal(j.cpus, 'all');
  assert.equal(j.bind, '127.0.0.1');
  assert.equal(j.cli, path.join(b.bin, 'kriya-one.ps1'));
  // Without --name (the only one) too: the control app asks that way when it wasn't given one.
  assert.equal(JSON.parse(b.panel(['status', '--json']).stdout).name, 'therapist');
  assert.equal(j.setupCode, undefined, 'set up: no setup code');
  // 0.4.9 R6: while setup is pending, the control app (KRIYA_ONE_PANEL=1) gets the setup code from the log; nothing else.
  b.status({ mode: 'one', pending: true });
  assert.equal(JSON.parse(b.panel(['status', '--json', '--name', 'therapist']).stdout).setupCode, 'ABCD-EF23');
  assert.equal(JSON.parse(b.run(['status', '--json', '--name', 'therapist'], { cli: true }).stdout).setupCode, undefined);
  b.status(SET_UP);

  // The control app's actions, each as it runs them (KRIYA_ONE_YES=1, no stdin), with output on stdout/stderr.
  const ok = (args: string[], re: RegExp, env: Record<string, string> = {}) => {
    const x = b.panel([...args, '--name', 'therapist'], { env });
    assert.equal(x.code, 0, `${args.join(' ')}: ${x.out}`);
    assert.match(x.out, re, args.join(' '));
    return x;
  };
  ok(['stop'], /Kriya One "therapist" is stopped/);
  j = JSON.parse(b.panel(['status', '--json', '--name', 'therapist']).stdout);
  assert.equal(j.state, 'exited');
  assert.equal(j.health, 'stopped');
  assert.equal(j.engine, '');
  assert.equal(j.pending, null);
  ok(['start', '--no-open'], /Kriya One "therapist" is running: http:\/\/localhost:\d+\//);
  ok(['restart'], /is running again/);
  ok(['logs', '--tail', '200'], /first-run setup code/);
  ok(['config'], /memory:/);
  ok(['services', 'list'], /the table/, { FAKE_DOCKER_CLI_OUT: 'the table' });
  ok(['voice'], /Voice: browser/, { FAKE_DOCKER_CLI_OUT: 'Voice: browser' });
  ok(['update', '--check'], /local image .*nothing to check/);
  ok(['update', '--yes'], /local image/);
  ok(['open'], new RegExp(`http://localhost:${port}/`));
  const np = await installerPort();
  ok(['config', '--port', String(np)], /Recreating kriya-one-therapist/);
  assert.equal(JSON.parse(b.panel(['status', '--json', '--name', 'therapist']).stdout).port, np);
  ok(['config', '--image', 'kriya-one:other'], /Recreating/);
  j = JSON.parse(b.panel(['status', '--json', '--name', 'therapist']).stdout);
  assert.equal(j.image, 'kriya-one:other');
  assert.match(j.kept, /^kriya-one-therapist-old-/);
  ok(['rollback'], /Rolled back/);
  // Docker down: one line of JSON, exit 0, and what starts it (the Windows wording with KRIYA_ONE_TEST_WINDOWS=1).
  r = b.panel(['status', '--json', '--name', 'therapist'], { env: { FAKE_DOCKER_DOWN: '1' } });
  assert.equal(r.code, 0, r.out);
  j = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(j), ['name', 'display', 'docker', 'dockerHint', 'saved', 'cli', 'cliRev']);
  assert.equal(j.docker, false);
  assert.equal(j.saved, true);
  assert.equal(j.display, 'Therapist');
  r = b.panel(['status', '--json', '--name', 'therapist'], { env: { FAKE_DOCKER_DOWN: '1', KRIYA_ONE_TEST_WINDOWS: '1' } });
  assert.equal(JSON.parse(r.stdout).dockerHint, "Docker isn't running. Start Docker Desktop, wait for it to say it is running, then try again.");
  // Uninstall --yes (the page asked already): the containers go, the data stays.
  ok(['uninstall', '--yes'], /is uninstalled\. Its data is still in/);
  j = JSON.parse(b.panel(['status', '--json', '--name', 'therapist']).stdout);
  assert.equal(j.installed, false);
  assert.equal(j.state, 'missing');
  assert.equal(j.saved, true);
});

// 0.4.10: install.sh's 0.4.9 R8 verbs on Windows (test/oneinstall-r8.test.ts is the same for install.sh): vocab list /
// import FILE|- [--replace], brand (a --logo FILE's bytes on stdin; --accent/--display-name recreate for the badge),
// join-code and config --host-ports (the restart its firewall needs, or the recreate when other options change too).
test('pwsh: vocab, brand, join-code and config --host-ports from the host, as install.sh (R8)', { skip }, async () => {
  const b = box();
  const CLI = '/opt/upa/server/onecli-run.ts';
  const STDIN = path.join(b.home, 'stdin');
  const env = { FAKE_DOCKER_CLI_STDIN: STDIN };
  const inst = b.run(['-Yes', '-NoOpen', '-Name', 'r8', '-Port', String(await installerPort()), '-Image', IMAGE]);
  assert.equal(inst.code, 0, inst.out);
  type R = ReturnType<typeof b.run> & { calls2: string[][] };
  const cli = (args: string[], o: { env?: Record<string, string>; input?: string } = {}): R => {
    fs.rmSync(STDIN, { force: true });
    const r = b.run(args, { cli: true, env: { ...env, ...o.env }, input: o.input });
    return { ...r, calls2: b.docker() };
  };
  const execs = (r: R) => r.calls2.filter((c) => c[0] === 'exec' && c.includes('node'));
  const envOf = (a: string[]) => Object.fromEntries(a.flatMap((x, i) => (a[i - 1] === '-e' ? [[x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]] : [])));

  const ls = cli(['vocab', 'list'], { env: { FAKE_DOCKER_CLI_OUT: 'Kriya: kria' } });
  assert.equal(ls.code, 0, ls.out);
  assert.deepEqual(execs(ls), [['exec', '-u', 'upa', 'kriya-one-r8', 'node', CLI, 'vocab', 'list']]);
  assert.match(ls.out, /Kriya: kria/);
  const words = path.join(b.home, 'words.txt');
  fs.writeFileSync(words, 'Kubernetes: cuber netties\nGranite\n');
  const imp = cli(['vocab', 'import', '--replace', words]);
  assert.equal(imp.code, 0, imp.out);
  assert.deepEqual(execs(imp), [['exec', '-i', '-u', 'upa', 'kriya-one-r8', 'node', CLI, 'vocab', 'import', '--replace', '-']]);
  assert.equal(fs.readFileSync(STDIN, 'utf8'), 'Kubernetes: cuber netties\nGranite\n');
  const pipe = cli(['vocab', 'import', '-'], { input: 'Magpie: mag pie\n' });
  assert.equal(pipe.code, 0, pipe.out);
  assert.deepEqual(execs(pipe), [['exec', '-i', '-u', 'upa', 'kriya-one-r8', 'node', CLI, 'vocab', 'import', '-']]);
  assert.equal(fs.readFileSync(STDIN, 'utf8'), 'Magpie: mag pie\n');
  const missing = cli(['vocab', 'import', path.join(b.home, 'nope.txt')]);
  assert.notEqual(missing.code, 0);
  assert.match(missing.out, /nope\.txt: no such file here/);
  assert.deepEqual(execs(missing), []);

  // brand: the logo's bytes as they are (binary), not re-encoded.
  const logo = path.join(b.home, 'logo.png');
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from([0, 255, 128, 13, 10, 26, 0xfe, 0xff]), Buffer.alloc(32, 7)]);
  fs.writeFileSync(logo, png);
  const br = cli(['brand', '--assistant-name', 'Aria', '--org', 'Example Studio', '--logo', logo]);
  assert.equal(br.code, 0, br.out);
  assert.deepEqual(execs(br), [['exec', '-i', '-u', 'upa', 'kriya-one-r8', 'node', CLI, 'brand', '--assistant-name', 'Aria', '--org', 'Example Studio', '--logo', '-']]);
  assert.deepEqual(fs.readFileSync(STDIN), png);
  const nologo = cli(['brand', '--logo', path.join(b.home, 'nope.png')]);
  assert.notEqual(nologo.code, 0);
  assert.match(nologo.out, /--logo .*nope\.png: no such file here/);
  const show = cli(['brand']);
  assert.deepEqual(execs(show), [['exec', '-u', 'upa', 'kriya-one-r8', 'node', CLI, 'brand']]);
  const badge = cli(['brand', '--accent', '2F9E44', '--display-name', 'Studio One', '--yes']);
  assert.equal(badge.code, 0, badge.out);
  assert.deepEqual(execs(badge), [], 'nothing for the server: only the badge');
  const rec = badge.calls2.filter((c) => c[0] === 'run').at(-1)!;
  assert.ok(rec, badge.out);
  assert.equal(envOf(rec).KRIYA_ONE_ACCENT, '#2f9e44');
  assert.equal(envOf(rec).KRIYA_ONE_DISPLAY_NAME, 'Studio One');
  assert.match(fs.readFileSync(path.join(b.home, 'Kriya', 'r8', 'kriya-one.env'), 'utf8'), /KRIYA_ONE_ACCENT=#2f9e44/);
  // The name and the badge together: the server first, then the recreate.
  const both0 = cli(['brand', '--org', 'Studio', '--accent', '#1971c2', '--yes']);
  assert.equal(both0.code, 0, both0.out);
  assert.deepEqual(execs(both0).map((c) => c.slice(6)), [['brand', '--org', 'Studio']]);
  assert.equal(envOf(both0.calls2.filter((c) => c[0] === 'run').at(-1)!).KRIYA_ONE_ACCENT, '#1971c2');
  const badAccent = cli(['brand', '--accent', 'teal', '--yes']);
  assert.notEqual(badAccent.code, 0);
  assert.match(badAccent.out, /--accent: a colour like #2f9e44/);
  // config --display-name / --accent: the same recreate.
  const cfgBadge = cli(['config', '--display-name', 'Front Desk']);
  assert.equal(cfgBadge.code, 0, cfgBadge.out);
  assert.equal(envOf(cfgBadge.calls2.filter((c) => c[0] === 'run').at(-1)!).KRIYA_ONE_DISPLAY_NAME, 'Front Desk');

  const j = cli(['join-code', '--label', 'build box'], { env: { FAKE_DOCKER_CLI_OUT: 'Join code: ABCD-EFGH-JKMN' } });
  assert.equal(j.code, 0, j.out);
  assert.deepEqual(execs(j), [['exec', '-u', 'upa', 'kriya-one-r8', 'node', CLI, 'join-code', '--label', 'build box']]);
  assert.match(j.out, /Join code: ABCD-EFGH-JKMN/);

  const hp = cli(['config', '--host-ports', '22,11434', '--yes'], { env: { FAKE_DOCKER_CLI_RC: '3' } });
  assert.equal(hp.code, 0, hp.out);
  assert.deepEqual(execs(hp).map((c) => c.slice(6)), [['network', '--host-ports', '22,11434']]);
  assert.ok(!hp.calls2.some((c) => c[0] === 'run'), 'not recreated');
  assert.ok(hp.calls2.some((c) => c[0] === 'restart' && c[1] === 'kriya-one-r8'), 'restarted');
  const both = cli(['config', '--host-ports=all', '--memory', '2g'], { env: { FAKE_DOCKER_CLI_RC: '3' } });
  assert.equal(both.code, 0, both.out);
  assert.deepEqual(execs(both).map((c) => c.slice(6)), [['network', '--host-ports', 'all']]);
  assert.ok(!both.calls2.some((c) => c[0] === 'restart'), 'the recreate restarts it');
  assert.ok(both.calls2.some((c) => c[0] === 'run' && c.includes('--memory')), 'recreated');
  const bad = cli(['config', '--host-ports', 'x'], { env: { FAKE_DOCKER_CLI_RC: '1', FAKE_DOCKER_CLI_OUT: 'kriya-one: "x" is not a port' } });
  assert.equal(bad.code, 1, bad.out);
  assert.match(bad.out, /"x" is not a port/);
  const notCfg = cli(['status', '--host-ports', 'all']);
  assert.notEqual(notCfg.code, 0);
  assert.match(notCfg.out, /--host-ports is an option of kriya-one config/);

  const old = cli(['vocab', 'list'], { env: { FAKE_DOCKER_OLD_CLI: '1' } });
  assert.notEqual(old.code, 0);
  assert.match(old.out, /is older than 0\.4\.9, which has kriya-one vocab: kriya-one update first, or use Settings/);
  assert.deepEqual(execs(old), []);
  const oldHp = cli(['config', '--host-ports', 'all'], { env: { FAKE_DOCKER_OLD_CLI: '1' } });
  assert.match(oldHp.out, /older than 0\.4\.9, which has kriya-one config --host-ports/);

  const help = cli(['help']);
  assert.match(help.out, /config --host-ports none\|all\|LIST[\s\S]*vocab list[\s\S]*vocab import FILE\|-[\s\S]*brand \[--assistant-name NAME\][\s\S]*join-code \[--label TEXT\]/);
  const short = cli(['help', '--short']);
  assert.match(short.out, /kriya-one vocab[\s\S]*kriya-one brand[\s\S]*kriya-one join-code/);
  assert.match(cli(['version']).out, /kriya-one command: revision 3 /);
});
