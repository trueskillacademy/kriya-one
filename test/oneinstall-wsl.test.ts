import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { installerPort, tmpDir } from './harness.ts';

// install.ps1 on Windows with no Docker Desktop / Podman: it sets up WSL2 + Ubuntu + Docker Engine and runs Kriya One
// through `wsl.exe -d Ubuntu -u root -e docker ...`. Run under pwsh on Linux with KRIYA_ONE_TEST_WINDOWS=1 and a fake
// `wsl.exe` first on PATH (written below: logs its argv as JSON lines, keeps the WSL state in a file, and hands
// `-e docker ...` to test/fixtures/fake-docker.mjs, which listens like Kriya One). PATH holds no real docker.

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

const PIDS = path.join(ROOT, 'pids');
after(() => {
  for (const p of (fs.existsSync(PIDS) ? fs.readFileSync(PIDS, 'utf8') : '').split('\n').filter(Boolean)) {
    try {
      process.kill(Number(p));
    } catch {}
  }
});

type Run = { code: number | null; out: string; wsl: string[][]; inWsl: string[][]; desktop: string[][]; home: string };
let n = 0;
const lines = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]);
/** One install.ps1 run "on Windows" in its own fake home and WSL. `desktop`: Docker Desktop's docker on PATH too. */
function install(args: string[], o: { env?: Record<string, string>; home?: string; desktop?: boolean } = {}): Run {
  const home = o.home ?? path.join(ROOT, `home${++n}`);
  fs.mkdirSync(home, { recursive: true });
  const logs = { wsl: path.join(home, 'wsl.log'), inWsl: path.join(home, 'wsl-docker.log'), desktop: path.join(home, 'desktop-docker.log') };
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
    ...o.env,
  };
  const r = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', PS1, ...args], { env, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] });
  return { code: r.status, out: `${r.stdout}${r.stderr}`, wsl: lines(logs.wsl), inWsl: lines(logs.inWsl), desktop: lines(logs.desktop), home };
}
const ROOTE = ['-d', 'Ubuntu', '-u', 'root', '-e'];
const isRoot = (c: string[]) => ROOTE.every((x, i) => c[i] === x);
const dockerRuns = (r: Run) => r.wsl.filter((c) => isRoot(c) && c[5] === 'docker' && c[6] === 'run');
const shIdx = (r: Run, re: RegExp) => r.wsl.findIndex((c) => isRoot(c) && c[5] === 'sh' && c[6] === '-c' && re.test(c[7]!));
const hasPair = (a: string[], flag: string, value: string) => a.some((x, i) => x === flag && a[i + 1] === value);
const BASE = ['-Yes', '-NoOpen'];

test('wsl: WSL not turned on: wsl --install -d Ubuntu --no-launch, then the restart message, exit 0, no docker run', { skip }, async () => {
  const r = install([...BASE, '-Name', 'a', '-Port', String(await installerPort())]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.wsl.some((c) => c.join(' ') === '--install -d Ubuntu --no-launch'), JSON.stringify(r.wsl));
  assert.match(r.out, /needs a container engine\. It will turn on WSL2 with Ubuntu, then install Docker Engine inside it \(not Docker Desktop\)/);
  assert.match(r.out, /Restart Windows, then run the same command again: irm https:\/\/kriya-ai\.web\.app\/install\.ps1 \| iex/);
  assert.equal(dockerRuns(r).length, 0);
  assert.equal(shIdx(r, /get\.docker\.com/), -1, 'no Docker install before the restart');
  assert.equal(r.inWsl.length + r.desktop.length, 0);
});

test('wsl: WSL on, no Ubuntu, no Docker: Ubuntu, get.docker.com, systemd, then docker run through wsl -d Ubuntu -u root', { skip }, async () => {
  const port = await installerPort();
  const r = install([...BASE, '-Name', 'b', '-Port', String(port)], { env: { FAKE_WSL_ENABLED: '1' } });
  assert.equal(r.code, 0, r.out);
  const inst = r.wsl.findIndex((c) => c.join(' ') === '--install -d Ubuntu --no-launch');
  const getDocker = shIdx(r, /^command -v docker >\/dev\/null 2>&1 \|\| \(curl -fsSL https:\/\/get\.docker\.com \| sh\)$/);
  const conf = shIdx(r, /\[boot\]\\nsystemd=true/);
  const term = r.wsl.findIndex((c) => c.join(' ') === '--terminate Ubuntu');
  const start = shIdx(r, /systemctl enable --now docker; else service docker start/);
  const run = r.wsl.findIndex((c) => isRoot(c) && c[5] === 'docker' && c[6] === 'run');
  assert.ok(inst >= 0 && getDocker > inst && conf > getDocker && term > conf && start > term && run > start, JSON.stringify(r.wsl));
  assert.doesNotMatch(r.out, /Restart Windows/);
  const a = dockerRuns(r)[0]!.slice(6);
  assert.ok(hasPair(a, '--name', 'kriya-one-b'));
  assert.ok(hasPair(a, '-p', `127.0.0.1:${port}:7800`) && hasPair(a, '-p', `127.0.0.1:${port + 100}:7900`), a.join(' '));
  // The data inside the distro (Linux paths), the options file on the Windows side.
  assert.deepEqual(a.filter((_, i) => a[i - 1] === '-v'), ['/root/Kriya/b/data:/agent', '/root/Kriya/b/home:/home/agent', '/root/Kriya/b/shared:/shared']);
  assert.ok(shIdx(r, /^mkdir -p '\/root\/Kriya\/b\/data' '\/root\/Kriya\/b\/home' '\/root\/Kriya\/b\/shared'$/) >= 0);
  // Its own bridge network (0.4.3), made in the WSL engine like everything else.
  assert.ok(!a.includes('--userns=keep-id:uid=1000,gid=1000') && hasPair(a, '--network', 'kriya-one-b'), a.join(' '));
  assert.ok(r.wsl.some((c) => isRoot(c) && c[5] === 'docker' && c[6] === 'network' && c[7] === 'create' && c.at(-1) === 'kriya-one-b'), JSON.stringify(r.wsl));
  assert.match(r.out, new RegExp(`http://localhost:${port}/setup\\?code=ABCD-EF23`), 'it waited for the panel through the WSL docker');
  assert.match(r.out, /using wsl -d Ubuntu -u root docker/);
  assert.match(r.out, /wsl\$\\Ubuntu\\root\\Kriya\\b/);
  const saved = fs.readFileSync(path.join(r.home, 'Kriya', 'b', 'kriya-one.env'), 'utf8');
  assert.match(saved, /^KRIYA_ONE_ENGINE=wsl$/m);
  assert.equal(r.desktop.length, 0);
});

test('wsl: -Upgrade, -Rollback and -Uninstall use the saved WSL engine, even with Docker Desktop there now', { skip }, async () => {
  const port = await installerPort();
  const first = install([...BASE, '-Name', 'u', '-Port', String(port)], { env: { FAKE_WSL_ENABLED: '1', FAKE_WSL_UBUNTU: '1', FAKE_WSL_DOCKER: '1' } });
  assert.equal(first.code, 0, first.out);
  assert.doesNotMatch(first.out, /needs a container engine/, 'nothing to install: no question');
  assert.equal(shIdx(first, /get\.docker\.com/), -1, 'docker is there: not installed again');
  const before = dockerRuns(first)[0]!;

  const up = install(['-Upgrade', '-Yes', '-NoOpen', '-Name', 'u'], { home: first.home, desktop: true });
  assert.equal(up.code, 0, up.out);
  assert.match(up.out, /as saved in/);
  assert.ok(up.inWsl.some((c) => c[0] === 'rename' && c[1] === 'kriya-one-u' && /^kriya-one-u-old-/.test(c[2]!)), JSON.stringify(up.inWsl));
  assert.deepEqual(dockerRuns(up)[0], before, 'the same docker run as before');
  assert.ok(!up.desktop.some((c) => ['run', 'rename', 'stop', 'pull'].includes(c[0]!)), JSON.stringify(up.desktop));

  const back = install(['-Rollback', '-NoOpen', '-Name', 'u'], { home: first.home, desktop: true });
  assert.equal(back.code, 0, back.out);
  assert.equal(back.inWsl.filter((c) => c[0] === 'rename').length, 2, JSON.stringify(back.inWsl));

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
  const run = r.desktop.find((c) => c[0] === 'run');
  assert.ok(run && hasPair(run, '-p', `127.0.0.1:${port}:7800`));
  assert.match(fs.readFileSync(path.join(r.home, 'Kriya', 'd', 'kriya-one.env'), 'utf8'), /^KRIYA_ONE_ENGINE=docker$/m);
});
