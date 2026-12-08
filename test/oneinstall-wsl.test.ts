import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { installerPort, tmpDir } from './harness.ts';

// install.ps1 on Windows with no Docker Desktop / Podman. 0.4.14 (WIN4): as install.cmd, it runs install.sh inside your
// WSL Linux distro as your own Linux user (install.sh sets up rootless Docker there, in ~/Kriya/engine): never
// `-u root`, never get.docker.com. An install made before 0.4.14 with Docker Engine as root in WSL Ubuntu
// (KRIYA_ONE_ENGINE=wsl, `wsl.exe -d Ubuntu -u root -e docker ...`) keeps that engine for -Upgrade, -Rollback,
// -Uninstall and the same install command again. Run under pwsh on Linux with KRIYA_ONE_TEST_WINDOWS=1 and a fake
// `wsl.exe` first on PATH (written below: logs its argv as JSON lines, keeps the WSL state in a file, and hands
// `-e docker ...` to test/fixtures/fake-docker.mjs, which listens like Kriya One). PATH holds no real docker. A small
// portal (a child process: the installer runs under spawnSync) serves install.sh and SHA256SUMS.

const REPO = path.resolve(import.meta.dirname, '..');
const PS1 = path.join(REPO, 'deploy/one/install.ps1');
const FAKE_DOCKER = path.join(REPO, 'test/fixtures/fake-docker.mjs');
const ROOT = tmpDir('kriya-oneinstall-wsl-');
const which = (cmd: string) => (process.env.PATH ?? '').split(':').map((d) => path.join(d, cmd)).find((p) => fs.existsSync(p)) ?? '';
const PWSH = process.env.PWSH || which('pwsh');
const skip = !PWSH && 'no pwsh (PWSH or pwsh on PATH): install.ps1 not executed';

// PATH: the fake wsl.exe, the few host tools the script needs (no docker, no podman), and the fake Docker Desktop.
const SYS = path.join(ROOT, 'sys');
const WSLBIN = path.join(ROOT, 'wslbin');
const DDBIN = path.join(ROOT, 'ddbin');
for (const d of [SYS, WSLBIN, DDBIN]) fs.mkdirSync(d, { recursive: true });
for (const t of ['node', 'chmod', 'hostname']) {
  const p = t === 'node' ? process.execPath : which(t);
  if (p) fs.symlinkSync(p, path.join(SYS, t));
}
fs.copyFileSync(FAKE_DOCKER, path.join(DDBIN, 'docker'));
fs.chmodSync(path.join(DDBIN, 'docker'), 0o755);

const FAKE_WSL = `#!/usr/bin/env node
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_WSL_LOG, JSON.stringify(args) + '\\n');
const E = process.env;
let st;
try { st = JSON.parse(fs.readFileSync(E.FAKE_WSL_STATE, 'utf8')); } catch {
  st = { enabled: E.FAKE_WSL_ENABLED === '1', distros: E.FAKE_WSL_UBUNTU === '1' ? ['Ubuntu'] : [], docker: E.FAKE_WSL_DOCKER === '1', running: E.FAKE_WSL_DOCKER === '1', systemd: false };
}
const done = (code, out = '') => { if (out) process.stdout.write(out + '\\n'); fs.writeFileSync(E.FAKE_WSL_STATE, JSON.stringify(st)); process.exit(code); };
if (args[0] === '--status') done(st.enabled ? 0 : 1, st.enabled ? 'Default Version: 2' : 'The Windows Subsystem for Linux is not installed.');
if (args[0] === '-l') done(st.enabled ? 0 : 1, st.distros.join('\\n'));
if (args[0] === '--install') {
  if (!st.enabled) { st.pending = true; done(0, 'The requested operation is successful. Changes will not be effective until the system is rebooted.'); }
  if (!st.distros.includes('Ubuntu')) st.distros.push('Ubuntu');
  done(0, 'Ubuntu has been installed.');
}
if (args[0] === '--terminate') { st.running = false; done(0); }
// WIN4: the default distro (install.cmd's :find_distro), a distro answering, wslpath, and install.sh run in it.
if (args[0] === '-e' && args[1] === 'sh' && args[3] === 'echo $WSL_DISTRO_NAME') done(st.enabled && st.distros.length ? 0 : 1, st.enabled ? st.distros[0] ?? '' : '');
if (args[0] === '-d' && args[2] === '-e' && args[3] === 'true') done(st.enabled && st.distros.includes(args[1]) ? 0 : 1);
if (args[0] === '-d' && args[2] === '-e' && args[3] === 'wslpath' && args[4] === '-a') done(st.distros.includes(args[1]) ? 0 : 1, '/mnt/c' + args[5]);
// (-e env K=V ... sh SCRIPT: install.sh with KRIYA_JAIL_* in its environment, which wsl.exe doesn't carry across.)
const envAt = args[0] === '-d' && args[2] === '-e' && args[3] === 'env' ? args.indexOf('sh', 4) : -1;
const shArgs = envAt > 0 ? [...args.slice(0, 3), ...args.slice(envAt)] : args;
if (shArgs[0] === '-d' && shArgs[2] === '-e' && shArgs[3] === 'sh' && shArgs[4] !== '-c') {
  const f = shArgs[4].startsWith('/mnt/c') ? shArgs[4].slice(6) : shArgs[4];
  fs.appendFileSync(E.FAKE_WSL_SH_LOG, JSON.stringify({ distro: shArgs[1], script: fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null, args: shArgs.slice(5), env: envAt > 0 ? args.slice(4, envAt) : [] }) + '\\n');
  console.log('fake install.sh in ' + shArgs[1] + ': ' + shArgs.slice(5).join(' '));
  done(Number(E.FAKE_INSTALL_SH_EXIT || 0));
}
const e = args.indexOf('-e');
if (args[0] !== '-d' || args[1] !== 'Ubuntu' || e < 0 || !st.enabled || !st.distros.includes('Ubuntu')) done(1, 'There is no distribution with the supplied name.');
const cmd = args.slice(e + 1);
if (cmd[0] === 'docker') {
  if (!st.docker) done(127, 'sh: 1: docker: not found');
  if (!st.running) done(1, 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock');
  fs.writeFileSync(E.FAKE_WSL_STATE, JSON.stringify(st));
  const r = spawnSync(process.execPath, [E.FAKE_DOCKER, ...cmd.slice(1)], { stdio: 'inherit', env: { ...E, FAKE_DOCKER_LOG: E.FAKE_WSL_DOCKER_LOG, FAKE_DOCKER_STATE: E.FAKE_WSL_DOCKER_STATE } });
  process.exit(r.status ?? 1);
}
if (cmd[0] === 'sh' && cmd[1] === '-c') {
  const s = cmd[2];
  if (s.includes('get.docker.com')) { if (!st.docker) { st.docker = true; console.log('# Executing docker install script'); } done(0); }
  if (s.startsWith('command -v docker')) done(st.docker ? 0 : 1);
  if (s.includes('/etc/wsl.conf')) { if (st.systemd) done(0); st.systemd = true; done(10); }
  if (s.includes('systemctl enable --now docker')) { if (st.docker) st.running = true; done(st.docker ? 0 : 1); }
  if (s.startsWith('mkdir -p')) done(0);
}
done(1, 'fake wsl: ' + JSON.stringify(args) + '?');
`;
// node won't load a module named .exe: wsl.exe is a sh wrapper around fake-wsl.mjs.
fs.writeFileSync(path.join(ROOT, 'fake-wsl.mjs'), FAKE_WSL);
fs.writeFileSync(path.join(WSLBIN, 'wsl.exe'), `#!/bin/sh\nexec '${process.execPath}' '${path.join(ROOT, 'fake-wsl.mjs')}' "$@"\n`);
fs.chmodSync(path.join(WSLBIN, 'wsl.exe'), 0o755);

// The portal: install.sh (a stand-in: the fake wsl.exe only records it) and SHA256SUMS, from a folder.
const PORTAL_DIR = path.join(ROOT, 'portal');
fs.mkdirSync(PORTAL_DIR, { recursive: true });
const INSTALL_SH = '#!/bin/sh\n# Kriya One install.sh (test stand-in)\n';
const sum = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const writePortal = (sums = `${sum(INSTALL_SH)}  install.sh\n`) => (fs.writeFileSync(path.join(PORTAL_DIR, 'install.sh'), INSTALL_SH), fs.writeFileSync(path.join(PORTAL_DIR, 'SHA256SUMS'), sums));
writePortal();
let portal: ChildProcess | undefined;
const PORTAL = await new Promise<string>((resolve, reject) => {
  portal = spawn(process.execPath, ['-e', `const fs=require('fs'),p=require('path');require('http').createServer((q,r)=>{const f=p.join(${JSON.stringify(PORTAL_DIR)},p.basename(q.url));fs.existsSync(f)?r.end(fs.readFileSync(f)):r.writeHead(404).end()}).listen(0,'127.0.0.1',function(){console.log(this.address().port)})`], { stdio: ['ignore', 'pipe', 'inherit'] });
  portal.stdout!.once('data', (d) => resolve(`http://127.0.0.1:${String(d).trim()}`));
  portal.on('error', reject);
});

const PIDS = path.join(ROOT, 'pids');
after(() => {
  portal?.kill();
  for (const p of (fs.existsSync(PIDS) ? fs.readFileSync(PIDS, 'utf8') : '').split('\n').filter(Boolean)) {
    try {
      process.kill(Number(p));
    } catch {}
  }
});

type Run = { code: number | null; out: string; wsl: string[][]; inWsl: string[][]; desktop: string[][]; home: string; sh: { distro: string; script: string | null; args: string[]; env: string[] }[] };
let n = 0;
const lines = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]);
/** One install.ps1 run "on Windows" in its own fake home and WSL. `desktop`: Docker Desktop's docker on PATH too. */
function install(args: string[], o: { env?: Record<string, string>; home?: string; desktop?: boolean; script?: string } = {}): Run {
  const home = o.home ?? path.join(ROOT, `home${++n}`);
  fs.mkdirSync(home, { recursive: true });
  const logs = { wsl: path.join(home, 'wsl.log'), inWsl: path.join(home, 'wsl-docker.log'), desktop: path.join(home, 'desktop-docker.log'), sh: path.join(home, 'wsl-install-sh.log') };
  for (const f of Object.values(logs)) fs.writeFileSync(f, '');
  const env: Record<string, string> = {
    PATH: [WSLBIN, ...(o.desktop ? [DDBIN] : []), SYS].join(':'),
    HOME: home,
    USERPROFILE: home,
    TZ: 'UTC',
    KRIYA_ONE_TEST_WINDOWS: '1',
    KRIYA_ONE_WAIT: '20',
    FAKE_WSL_LOG: logs.wsl,
    FAKE_WSL_STATE: path.join(home, 'wsl.json'),
    FAKE_DOCKER: FAKE_DOCKER,
    FAKE_WSL_DOCKER_LOG: logs.inWsl,
    FAKE_WSL_DOCKER_STATE: path.join(home, 'wsl-docker.json'),
    FAKE_DOCKER_LOG: logs.desktop,
    FAKE_DOCKER_STATE: path.join(home, 'desktop-docker.json'),
    FAKE_DOCKER_PIDS: PIDS,
    FAKE_WSL_SH_LOG: logs.sh,
    KRIYA_ONE_DOWNLOAD: PORTAL,
    ...o.env,
  };
  const r = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', o.script ?? PS1, ...args], { env, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] });
  return { code: r.status, out: `${r.stdout}${r.stderr}`, wsl: lines(logs.wsl), inWsl: lines(logs.inWsl), desktop: lines(logs.desktop), home, sh: lines(logs.sh) as unknown as Run['sh'] };
}
const ROOTE = ['-d', 'Ubuntu', '-u', 'root', '-e'];
const isRoot = (c: string[]) => ROOTE.every((x, i) => c[i] === x);
const dockerRuns = (r: Run) => r.wsl.filter((c) => isRoot(c) && c[5] === 'docker' && c[6] === 'run' && !c.includes('--rm'));
const shIdx = (r: Run, re: RegExp) => r.wsl.findIndex((c) => isRoot(c) && c[5] === 'sh' && c[6] === '-c' && re.test(c[7]!));
const hasPair = (a: string[], flag: string, value: string) => a.some((x, i) => x === flag && a[i + 1] === value);
const BASE = ['-Yes', '-NoOpen'];
/** The 0.4.13 installer, from git (tag v0.4.13), for the upgrade test; null when this checkout doesn't have it. */
const OLD_0413 = (() => {
  const r = spawnSync('git', ['-C', REPO, 'show', 'v0.4.13:deploy/one/install.ps1'], { encoding: 'utf8', maxBuffer: 1 << 24 });
  return r.status === 0 ? r.stdout : null;
})();

// WIN2: WSL not turned on is the one administrator step, as install.cmd does it: the requirements list first, then
// %LOCALAPPDATA%\Kriya\kriya-admin-steps.cmd (the same steps as install.cmd's, word for word) is written and shown;
// (a) the user/IT runs it and this stops with the path (exit 3), or (b) -WithAdmin: one UAC prompt for just that file.
// KRIYA_ONE_TEST_ELEVATE (tests only, with KRIYA_ONE_TEST_WINDOWS=1) stands in for Start-Process -Verb RunAs: the
// fake below "runs" the file as administrator: it turns WSL on (or leaves a restart pending) and writes the .result.
const FAKE_ELEVATE = path.join(ROOT, 'fake-elevate.mjs');
fs.writeFileSync(
  FAKE_ELEVATE,
  `import fs from 'node:fs';
import path from 'node:path';
const file = process.argv[2];
fs.appendFileSync(process.env.FAKE_ELEVATE_LOG, JSON.stringify({ file, exists: fs.existsSync(file) }) + '\\n');
const mode = process.env.FAKE_ELEVATE_MODE || 'on';
if (mode === 'decline') process.exit(1);
const sf = process.env.FAKE_WSL_STATE;
let st; try { st = JSON.parse(fs.readFileSync(sf, 'utf8')); } catch { st = { enabled: false, distros: [], docker: false, running: false, systemd: false }; }
if (mode === 'nofinish') process.exit(0);
if (mode === 'reboot') st.pending = true; else st.enabled = true;
fs.writeFileSync(sf, JSON.stringify(st));
fs.writeFileSync(path.join(path.dirname(file), 'kriya-admin-steps.result'), 'reboot=' + (mode === 'reboot' ? 1 : 0) + '\\r\\n');
`,
);
const ELEVATE = path.join(WSLBIN, 'fake-elevate');
fs.writeFileSync(ELEVATE, `#!/bin/sh\nexec '${process.execPath}' '${FAKE_ELEVATE}' "$@"\n`);
fs.chmodSync(ELEVATE, 0o755);
const kdir = (home: string) => path.join(home, 'AppData', 'Local', 'Kriya');
const adminFile = (home: string) => path.join(kdir(home), 'kriya-admin-steps.cmd');
const elevations = (home: string) => lines(path.join(home, 'elevate.log')) as unknown as { file: string; exists: boolean }[];
const elevEnv = (home: string, mode: string) => ({ KRIYA_ONE_TEST_ELEVATE: ELEVATE, FAKE_ELEVATE_LOG: path.join(home, 'elevate.log'), FAKE_ELEVATE_MODE: mode });
const freshHome = () => {
  const h = path.join(ROOT, `home${++n}`);
  fs.mkdirSync(h, { recursive: true });
  return h;
};
/** install.cmd's administrator steps (its ::ADMIN: lines), as :write_admin copies them out. */
const CMD_ADMIN = fs.readFileSync(path.join(REPO, 'deploy/one/install.cmd'), 'latin1').split('\r\n').filter((l) => l.startsWith('::ADMIN:')).map((l) => l.slice(8));

test('wsl: WSL not turned on, -Yes: requirements first, then kriya-admin-steps.cmd (install.cmd\'s steps) shown, stop with the path, exit 3', { skip }, async () => {
  const r = install([...BASE, '-Name', 'a', '-Port', String(await installerPort())]);
  assert.equal(r.code, 3, r.out);
  const req = r.out.indexOf('What Kriya One needs on this machine, and what is here:');
  const shown = r.out.indexOf('(begin)');
  assert.ok(req >= 0 && shown > req, r.out);
  assert.match(r.out, /WSL \(Windows Subsystem for Linux\):\s+off: turning it on is the one admin step/);
  assert.match(r.out, /Admin steps:\s+1: turn on WSL/);
  assert.match(r.out, /Kriya One needs WSL \(Windows Subsystem for Linux\): free, from Microsoft\. Turning it on is the one step that\nneeds a Windows administrator\. Everything it would run is in this file:/);
  const f = adminFile(r.home);
  assert.ok(r.out.includes(`  ${f}\n`), r.out);
  const raw = fs.readFileSync(f, 'latin1');
  assert.ok(raw.includes('\r\n') && !/[^\r]\n/.test(raw), 'CRLF, as cmd.exe wants');
  const got = raw.split('\r\n').filter((l, i, a) => l || i < a.length - 1);
  assert.equal(got[0], '@echo off');
  assert.match(got[1]!, /^rem Written by the Kriya One installer \(install\.ps1\) on .+\.$/);
  assert.deepEqual(got.slice(2), CMD_ADMIN, 'the same administrator steps as install.cmd');
  for (const l of CMD_ADMIN.slice(0, 3)) assert.ok(r.out.includes(l), `shown: ${l}`);
  assert.match(r.out, /Next: run .*kriya-admin-steps\.cmd as administrator \(right-click, Run as administrator; or give it to your IT\), restart Windows if\nit says so, then run this installer again \(no admin\): it checks again and continues from where it left off\./);
  assert.ok(!r.wsl.some((c) => c[0] === '--install'), 'no wsl --install as the user: that is the admin step');
  assert.equal(elevations(r.home).length, 0, '--yes never elevates');
  assert.equal(dockerRuns(r).length + r.inWsl.length + r.desktop.length, 0);
  assert.match(fs.readFileSync(path.join(kdir(r.home), 'install-state.txt'), 'utf8'), /^admin-steps-written=.+$/m);
});

test('wsl: WSL not turned on, -WithAdmin: one UAC prompt for just that file; a restart is needed: says so, exit 3; after it, goes on', { skip }, async () => {
  const port = String(await installerPort());
  const home = freshHome();
  const r = install([...BASE, '-WithAdmin', '-Name', 'w', '-Port', port], { home, env: elevEnv(home, 'reboot') });
  assert.equal(r.code, 3, r.out);
  const ev = elevations(home);
  assert.equal(ev.length, 1, 'one elevation');
  assert.deepEqual(ev[0], { file: adminFile(home), exists: true }, 'only the admin steps file, written before');
  assert.ok(r.out.indexOf('(end)') < r.out.indexOf('Asking Windows for administrator rights for'), 'shown before the prompt');
  assert.match(r.out, /Asking Windows for administrator rights for .*kriya-admin-steps\.cmd \(a UAC prompt\)\.\.\./);
  assert.match(r.out, /Kriya One: WSL is turned on\. Windows needs a restart: restart, then run this installer again \(no admin\)\./);
  assert.match(fs.readFileSync(path.join(kdir(home), 'install-state.txt'), 'utf8'), /^reboot-pending=1$/m);
  assert.equal(dockerRuns(r).length, 0);

  // Run again before the restart: it says the restart is still pending, and shows the steps again.
  const again = install([...BASE, '-Name', 'w', '-Port', port], { home });
  assert.equal(again.code, 3, again.out);
  assert.match(again.out, /the administrator steps ran and asked for a restart, and WSL doesn't answer yet/);

  // "Restart": WSL answers now, no Linux distro yet. The same command (no admin), -Yes: as install.cmd, Ubuntu needs
  // you to choose its Linux user, so it says the one line to run and stops (exit 3); with Ubuntu, Kriya One goes on.
  const st = JSON.parse(fs.readFileSync(path.join(home, 'wsl.json'), 'utf8'));
  fs.writeFileSync(path.join(home, 'wsl.json'), JSON.stringify({ ...st, enabled: true, pending: false }));
  const nod = install([...BASE, '-Name', 'w', '-Port', port], { home });
  assert.equal(nod.code, 3, nod.out);
  assert.match(nod.out, /Kriya One: WSL is ready, with no Linux distro yet\. Next: Ubuntu, free, for your Windows user \(no admin\):\n  wsl\.exe --install -d Ubuntu/);
  assert.match(nod.out, /--yes: not done now \(it needs you to choose that Linux user\)\. Run the line above, then this installer again\./);
  assert.ok(!nod.wsl.some((c) => c[0] === '--install'), JSON.stringify(nod.wsl));
  assert.match(fs.readFileSync(path.join(kdir(home), 'install-state.txt'), 'utf8'), /^reboot-pending=0$/m);
  fs.writeFileSync(path.join(home, 'wsl.json'), JSON.stringify({ ...st, enabled: true, pending: false, distros: ['Ubuntu'] }));
  const after = install([...BASE, '-Name', 'w', '-Port', port], { home });
  assert.equal(after.code, 0, after.out);
  assert.equal(after.sh.length, 1, JSON.stringify(after.wsl));
  assert.equal(dockerRuns(after).length, 0, 'no root engine');
  assert.doesNotMatch(after.out, /\(begin\)/, 'no admin steps any more');
});

test('wsl: --with-admin (install.sh spelling) and no restart needed: goes on in the same run; declined or unfinished: (a), exit 3', { skip }, async () => {
  const port = String(await installerPort());
  const home = freshHome();
  // (A WSL that was off with Ubuntu registered: once on, install.sh runs there, with --with-sudo as install.cmd passes it.)
  const r = install(['--yes', '--no-open', '--with-admin', '--name', 'x', '--port', port], { home, env: { ...elevEnv(home, 'on'), FAKE_WSL_UBUNTU: '1' } });
  assert.equal(r.code, 0, r.out);
  assert.equal(elevations(home).length, 1);
  assert.equal(r.sh.length, 1, JSON.stringify(r.wsl));
  assert.ok(r.sh[0]!.args.includes('--with-sudo') && !r.sh[0]!.args.includes('--with-admin'), r.sh[0]!.args.join(' '));
  assert.equal(dockerRuns(r).length, 0);

  const h2 = freshHome();
  const no = install([...BASE, '-WithAdmin', '-Name', 'y', '-Port', port], { home: h2, env: elevEnv(h2, 'decline') });
  assert.equal(no.code, 3, no.out);
  assert.match(no.out, /kriya-one: not elevated \(the prompt was declined\?\)/);
  assert.match(no.out, /Next: run .*kriya-admin-steps\.cmd as administrator/);

  const h3 = freshHome();
  const half = install([...BASE, '-WithAdmin', '-Name', 'z', '-Port', port], { home: h3, env: elevEnv(h3, 'nofinish') });
  assert.equal(half.code, 3, half.out);
  assert.match(half.out, /kriya-one: the administrator steps didn't finish \(no .*kriya-admin-steps\.result\)\. Run .*kriya-admin-steps\.cmd as administrator yourself, then this again\./);
});

test('wsl: -Check / --check prints only the requirements list: nothing written, installed or run', { skip }, async () => {
  const off = install(['-Check']);
  assert.equal(off.code, 0, off.out);
  assert.match(off.out, /^What Kriya One needs on this machine, and what is here:\n  Container engine:\s+missing: Kriya One sets up Docker inside WSL \(free; not Docker Desktop\)$/m, 'install.cmd --check\'s words');
  assert.match(off.out, /Admin steps:\s+1: turn on WSL/);
  assert.ok(!fs.existsSync(kdir(off.home)), 'nothing written');
  assert.ok(!off.wsl.some((c) => c[0] === '--install' || c[0] === '--terminate'), JSON.stringify(off.wsl));
  assert.doesNotMatch(off.out, /\(begin\)|using |Name/);

  const on = install(['--check'], { env: { FAKE_WSL_ENABLED: '1', FAKE_WSL_UBUNTU: '1', FAKE_WSL_DOCKER: '1' } });
  assert.equal(on.code, 0, on.out);
  assert.match(on.out, /Container engine:\s+inside your WSL Ubuntu: the Docker there you can use, else rootless Docker set up as you \(free; not Docker Desktop\)/);
  assert.match(on.out, /WSL \(Windows Subsystem for Linux\):\s+on, with Ubuntu/);
  assert.match(on.out, /Admin steps:\s+none in Windows \(install\.sh in Ubuntu lists what that Linux needs\)/);
  assert.equal(on.inWsl.length, 0, 'no docker command at all');
  assert.equal(on.sh.length, 0, 'install.sh is not run for -Check');
  assert.ok(!on.wsl.some((c) => c.includes('-u')), 'never as root');

  const dd = install(['-Check'], { desktop: true });
  assert.equal(dd.code, 0, dd.out);
  assert.match(dd.out, /Container engine:\s+Docker, running: used as it is\n\s+Admin steps:\s+none/);
  assert.equal(dd.wsl.length, 0, 'Docker Desktop answers: WSL is not even asked');
  assert.ok(!dd.desktop.some((c) => c[0] !== 'info'), JSON.stringify(dd.desktop));
});

test('install.ps1: the administrator-steps wording is install.cmd\'s (static)', () => {
  const ps1 = fs.readFileSync(PS1, 'utf8');
  const cmd = fs.readFileSync(path.join(REPO, 'deploy/one/install.cmd'), 'latin1');
  // cmd's echo lines, without echo and the ^ escapes; each must be in install.ps1 as it is.
  const cmdSays = (re: RegExp) => cmd.split('\r\n').filter((l) => re.test(l)).map((l) => l.replace(/^\s*echo\s?/, '').replace(/\^(.)/g, '$1').replace(/%ADMIN%/g, '$AdminFile').replace(/%RESULT%/g, '$AdminResult').trim());
  for (const l of cmdSays(/echo (Kriya One needs WSL|needs a Windows administrator|  a\. Run it yourself|  b\. Continue here|Next: run|it says so, then run|Kriya One: WSL is turned on|Kriya One: the administrator steps ran|  Restart Windows, then run this again)/)) {
    assert.ok(ps1.includes(l), `install.ps1 says: ${l}`);
  }
  for (const l of CMD_ADMIN) assert.ok(ps1.includes(l), `install.ps1 has the admin step line: ${l}`);
  // Never elevated before the file is written and shown; -Yes alone never picks (b).
  const f = ps1.slice(ps1.indexOf('function AdminSteps'));
  assert.ok(f.indexOf('WriteAdminSteps') < f.indexOf('(begin)') && f.indexOf('(end)') < f.indexOf('Elevate'), 'written, shown, then elevated');
  assert.doesNotMatch(ps1, /Start-Process -FilePath \$WslExe[^\n]*-Verb RunAs/, 'wsl.exe itself is never elevated any more');
});

test('wsl (WIN4): WSL with a Linux distro, no Docker Desktop: install.sh inside it as your own user (rootless Docker there), as install.cmd; never -u root or get.docker.com', { skip }, async () => {
  const port = await installerPort();
  const r = install([...BASE, '-Name', 'b', '-Port', String(port), '-Memory', '6g', '--share', 'C:\\Users\\me\\Docs:docs:ro', '--share', '/srv/media:media', '-DisplayName', 'Bee Two'], { env: { FAKE_WSL_ENABLED: '1', FAKE_WSL_UBUNTU: '1' } });
  assert.equal(r.code, 0, r.out);
  // install.cmd's words for the route, and what it does next.
  assert.match(r.out, /Kriya One: Using Docker inside your WSL Ubuntu: free, no Windows admin needed\./);
  assert.match(r.out, /rootless Docker/);
  // install.sh, downloaded from the portal and checked against SHA256SUMS, run once in the distro with install.sh's spelling.
  assert.equal(r.sh.length, 1, JSON.stringify(r.wsl));
  const [run] = r.sh;
  assert.equal(run!.distro, 'Ubuntu');
  assert.equal(run!.script, INSTALL_SH, 'the portal\'s install.sh, as downloaded');
  const a = run!.args;
  assert.ok(hasPair(a, '--name', 'b') && hasPair(a, '--port', String(port)) && hasPair(a, '--memory', '6g') && hasPair(a, '--display-name', 'Bee Two'), JSON.stringify(a));
  assert.ok(hasPair(a, '--share', '/mnt/c/Users/me/Docs:docs:ro') && hasPair(a, '--share', '/srv/media:media'), 'Windows folders as WSL sees them: ' + a.join(' '));
  assert.ok(a.includes('--yes') && a.includes('--no-open'), a.join(' '));
  assert.ok(!a.some((x) => /^-[A-Z]/.test(x)), 'no PowerShell spelling: ' + a.join(' '));
  // As your own Linux user: no -u at all, no Docker Engine from get.docker.com, no systemd edit, no docker as root.
  assert.ok(!r.wsl.some((c) => c.includes('-u')), JSON.stringify(r.wsl));
  assert.equal(shIdx(r, /get\.docker\.com|wsl\.conf|systemctl/), -1);
  assert.equal(dockerRuns(r).length + r.inWsl.length + r.desktop.length, 0);
  assert.ok(!r.wsl.some((c) => c[0] === '--install'), 'Ubuntu is there: nothing installed');
  // install.sh keeps its options inside the distro: nothing on the Windows side but the route (install.cmd's state file).
  assert.ok(!fs.existsSync(path.join(r.home, 'Kriya', 'b', 'kriya-one.env')));
  assert.match(fs.readFileSync(path.join(kdir(r.home), 'install-state.txt'), 'utf8'), /^route=wsl$/m);
  assert.deepEqual(run!.env, [], 'no KRIYA_JAIL_* given: none passed');
  // JAIL-NET (0.4.14): KRIYA_JAIL_* given on Windows reach install.sh in the distro (it saves them there).
  const j = install([...BASE, '-Name', 'bj', '-Port', String(port)], { env: { FAKE_WSL_ENABLED: '1', FAKE_WSL_UBUNTU: '1', KRIYA_JAIL_HOSTS: '192.168.1.50:8000,*.example.org', KRIYA_JAIL_NET: '' } });
  assert.equal(j.code, 0, j.out);
  assert.deepEqual(j.sh[0]!.env, ['KRIYA_JAIL_NET=', 'KRIYA_JAIL_HOSTS=192.168.1.50:8000,*.example.org'], JSON.stringify(j.wsl));
  assert.equal(j.sh[0]!.script, INSTALL_SH);
  // Its exit code is the installer's (install.sh's exit 3: admin steps first, inside Linux).
  const three = install([...BASE, '-Name', 'b3', '-Port', String(port)], { env: { FAKE_WSL_ENABLED: '1', FAKE_WSL_UBUNTU: '1', FAKE_INSTALL_SH_EXIT: '3' } });
  assert.equal(three.code, 3, three.out);
});

test('wsl (WIN4): install.sh that doesn\'t match SHA256SUMS is not run', { skip }, async () => {
  writePortal(`${'0'.repeat(64)}  install.sh\n`);
  try {
    const r = install([...BASE, '-Name', 'm', '-Port', String(await installerPort())], { env: { FAKE_WSL_ENABLED: '1', FAKE_WSL_UBUNTU: '1' } });
    assert.notEqual(r.code, 0, r.out);
    assert.match(r.out, /install\.sh doesn't match its checksum in SHA256SUMS: not used/);
    assert.equal(r.sh.length, 0);
    assert.ok(!fs.existsSync(path.join(kdir(r.home), 'install.sh')), 'not kept');
  } finally {
    writePortal();
  }
});

test('wsl (WIN4): the distro is the default one (install.cmd\'s pick), never Docker Desktop\'s own', { skip }, async () => {
  const home = freshHome();
  fs.writeFileSync(path.join(home, 'wsl.json'), JSON.stringify({ enabled: true, distros: ['docker-desktop', 'Debian'], docker: false, running: false, systemd: false }));
  const r = install([...BASE, '-Name', 'e', '-Port', String(await installerPort())], { home });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.sh[0]?.distro, 'Debian', JSON.stringify(r.wsl));
  assert.match(r.out, /Using Docker inside your WSL Debian/);
});

test('install.ps1 (WIN4): the WSL route\'s words are install.cmd\'s (static)', () => {
  const ps1 = fs.readFileSync(PS1, 'utf8');
  const cmd = fs.readFileSync(path.join(REPO, 'deploy/one/install.cmd'), 'latin1');
  const cmdSays = (re: RegExp) => cmd.split('\r\n').filter((l) => re.test(l)).map((l) => l.replace(/^\s*echo\s?/, '').replace(/\^(.)/g, '$1').replace(/%DISTRO%/g, '${Distro}').trim());
  const said = cmdSays(/echo (Kriya One: Using Docker inside your WSL|Kriya One: WSL is ready, with no Linux distro|  wsl\.exe --install -d Ubuntu|  It opens Ubuntu once|  Then type exit|--yes: not done now|Ubuntu is installed\. Open Ubuntu)/);
  assert.equal(said.length, 7, said.join('\n'));
  for (const l of said) assert.ok(ps1.includes(l), `install.ps1 says: ${l}`);
  // The WSL route of a new install hands over to install.sh: the root engine is only for an install that has it saved.
  const route = ps1.slice(ps1.indexOf('function WslInstallSh'), ps1.indexOf('function WslInstallSh') + 4000);
  assert.doesNotMatch(route, /-u', 'root'|get\.docker\.com/);
});

test('wsl: upgrade from 0.4.13 (Docker Engine as root in WSL Ubuntu, KRIYA_ONE_ENGINE=wsl): -Upgrade, -Rollback, -Uninstall and the same install command keep that engine, even with Docker Desktop there now', { skip: skip || (!OLD_0413 && 'no v0.4.13 in this git checkout') }, async () => {
  const port = await installerPort();
  const old = path.join(ROOT, 'install-0.4.13.ps1');
  fs.writeFileSync(old, OLD_0413!);
  const first = install([...BASE, '-Name', 'u', '-Port', String(port)], { script: old, env: { FAKE_WSL_ENABLED: '1', FAKE_WSL_UBUNTU: '1', FAKE_WSL_DOCKER: '1' } });
  assert.equal(first.code, 0, first.out);
  assert.match(fs.readFileSync(path.join(first.home, 'Kriya', 'u', 'kriya-one.env'), 'utf8'), /^KRIYA_ONE_ENGINE=wsl$/m);
  const before = dockerRuns(first)[0]!;

  const up = install(['-Upgrade', '-Yes', '-NoOpen', '-Name', 'u'], { home: first.home, desktop: true });
  assert.equal(up.code, 0, up.out);
  assert.match(up.out, /as saved in/);
  assert.ok(up.inWsl.some((c) => c[0] === 'rename' && c[1] === 'kriya-one-u' && /^kriya-one-u-old-/.test(c[2]!)), JSON.stringify(up.inWsl));
  assert.deepEqual(dockerRuns(up)[0], before, 'the same docker run as before');
  assert.ok(!up.desktop.some((c) => ['run', 'rename', 'stop', 'pull'].includes(c[0]!)), JSON.stringify(up.desktop));
  assert.equal(up.sh.length, 0, 'no hand-over to install.sh');

  // The same install command again (no Docker Desktop): an update in place on the saved engine, not install.sh.
  const again = install([...BASE, '-Name', 'u', '-Port', String(port)], { home: first.home });
  assert.equal(again.code, 0, again.out);
  assert.equal(again.sh.length, 0, JSON.stringify(again.wsl));
  assert.equal(dockerRuns(again).length, 1);
  assert.equal(shIdx(again, /get\.docker\.com/), -1);

  const back = install(['-Rollback', '-NoOpen', '-Name', 'u'], { home: first.home, desktop: true });
  assert.equal(back.code, 0, back.out);
  assert.ok(back.inWsl.filter((c) => c[0] === 'rename').length >= 2, JSON.stringify(back.inWsl));

  const gone = install(['-Uninstall', '-Name', 'u'], { home: first.home });
  assert.equal(gone.code, 0, gone.out);
  const rms = gone.inWsl.filter((c) => c[0] === 'rm').map((c) => c[c.length - 1]!);
  assert.ok(rms.includes('kriya-one-u') && rms.some((x) => /^kriya-one-u-old-/.test(x)), JSON.stringify(rms));
  assert.match(gone.out, /still in \\\\wsl\$\\Ubuntu\\root\\Kriya\\u/);
});

test('wsl: -NoEngineSetup (and KRIYA_ONE_NO_ENGINE_SETUP=1) keeps the "needs Docker" refusal', { skip }, async () => {
  const port = String(await installerPort());
  for (const [args, env] of [[['-NoEngineSetup'], {}], [[], { KRIYA_ONE_NO_ENGINE_SETUP: '1' }]] as const) {
    const r = install([...BASE, ...args, '-Name', 'c', '-Port', port], { env: { ...env } });
    assert.notEqual(r.code, 0, r.out);
    assert.match(r.out, /needs Docker: install Docker Desktop for Windows/);
    assert.equal(r.wsl.length, 0, JSON.stringify(r.wsl));
  }
});

test('wsl: Docker Desktop running: no wsl call at all', { skip }, async () => {
  const port = await installerPort();
  const r = install([...BASE, '-Name', 'd', '-Port', String(port)], { desktop: true, env: { FAKE_DOCKER_OS: 'Docker Desktop' } });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.wsl.length, 0, JSON.stringify(r.wsl));
  const run = r.desktop.find((c) => c[0] === 'run' && !c.includes('--rm'));
  assert.ok(run && hasPair(run, '-p', `127.0.0.1:${port}:7800`));
  assert.match(fs.readFileSync(path.join(r.home, 'Kriya', 'd', 'kriya-one.env'), 'utf8'), /^KRIYA_ONE_ENGINE=docker$/m);
});

// WIN7 (0.4.15): Docker Desktop switched to Windows containers (or Windows Server's Docker Engine, as on a GitHub
// windows-2025 runner) answers docker info, and install.ps1 took it ("used as it is"); the pull then failed with "no
// matching manifest for windows/amd64". Now: the requirements list says so, an install stops before any pull with how
// to switch Docker Desktop to Linux containers, or -Wsl (install.cmd --wsl): Kriya One's own Docker inside WSL.
test('wsl (WIN7): a Docker with Windows containers is not used: the list says so; an install stops before any pull, saying how to switch or -Wsl', { skip }, async () => {
  const port = await installerPort();
  const env = { FAKE_DOCKER_OS: 'Docker Desktop', FAKE_DOCKER_OSTYPE: 'windows', FAKE_WSL_ENABLED: '1', FAKE_WSL_UBUNTU: '1' };
  const chk = install(['-Check'], { desktop: true, env });
  assert.equal(chk.code, 0, chk.out);
  assert.match(chk.out, /Container engine:\s+Docker, with Windows containers: Kriya One needs Linux containers/);
  assert.doesNotMatch(chk.out, /used as it is/);
  const r = install([...BASE, '-Name', 'wc', '-Port', String(port)], { desktop: true, env });
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, /the Docker here runs Windows containers, and Kriya One is a Linux container/);
  assert.match(r.out, /Switch to Linux containers/);
  assert.match(r.out, /-Wsl/);
  assert.ok(!r.desktop.some((c) => ['pull', 'run', 'create'].includes(c[0]!)), JSON.stringify(r.desktop));
  assert.equal(r.sh.length, 0, 'not the WSL route unasked');
});

test('wsl (WIN7): -Wsl (install.cmd --wsl): Kriya One\'s own Docker inside the WSL distro, with Docker Desktop (Windows containers) left alone', { skip }, async () => {
  const port = await installerPort();
  const env = { FAKE_DOCKER_OS: 'Docker Desktop', FAKE_DOCKER_OSTYPE: 'windows', FAKE_WSL_ENABLED: '1', FAKE_WSL_UBUNTU: '1' };
  const r = install([...BASE, '-Wsl', '-Name', 'ws', '-Port', String(port)], { desktop: true, env });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.sh.length, 1, r.out);
  assert.equal(r.sh[0]!.distro, 'Ubuntu');
  assert.ok(hasPair(r.sh[0]!.args, '--name', 'ws') && !r.sh[0]!.args.some((a) => /wsl/i.test(a)), JSON.stringify(r.sh[0]!.args));
  assert.ok(!r.desktop.some((c) => ['pull', 'run', 'create'].includes(c[0]!)), JSON.stringify(r.desktop));
  // install.sh's spelling too (install.cmd passes --wsl on to install.ps1 as -wsl).
  const s = install([...BASE, '--wsl', '--name', 'ws2', '--port', String(await installerPort())], { desktop: true, env });
  assert.equal(s.code, 0, s.out);
  assert.equal(s.sh.length, 1, s.out);
});
