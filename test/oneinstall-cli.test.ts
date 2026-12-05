import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { installerPort, freePort, tmpDir } from './harness.ts';

// The kriya-one command (deploy/one/install.sh run as `kriya-one <subcommand>`; install.ps1 the same on Windows):
// installed by the installer, then status, config (limits, --add-share/--remove-share/--shares), update --check and
// update against a fake registry (test/fixtures/fake-registry.mjs: a Bearer challenge like ghcr.io, an OCI index, the
// version label), rollback with its options, uninstall --purge, and the self-update from the portal. The engine is
// test/fixtures/fake-docker.mjs, as in oneinstall.test.ts. Also server/oneversion.ts (Settings → System).

const REPO = path.resolve(import.meta.dirname, '..');
const SH = path.join(REPO, 'deploy/one/install.sh');
const PS1 = path.join(REPO, 'deploy/one/install.ps1');
const ROOT = tmpDir('kriya-onecli-');
const BIN = path.join(ROOT, 'bin');
fs.mkdirSync(BIN, { recursive: true });
fs.copyFileSync(path.join(REPO, 'test/fixtures/fake-docker.mjs'), path.join(BIN, 'docker'));
fs.chmodSync(path.join(BIN, 'docker'), 0o755);
const PIDS = path.join(ROOT, 'pids');
const which = (cmd: string) => (process.env.PATH ?? '').split(':').map((d) => path.join(d, cmd)).find((p) => fs.existsSync(p)) ?? '';
const PWSH = process.env.PWSH || which('pwsh');

// The fake registry and portal, in a process of its own.
const REG_PORT = await freePort(1);
const CFG = path.join(ROOT, 'registry.json');
const DIGEST_RUNNING = `sha256:${'ab'.repeat(32)}`; // what fake-docker says the local image's RepoDigest is
const setRegistry = (c: { version: string; digest: string; files?: Record<string, string> }) => fs.writeFileSync(CFG, JSON.stringify(c));
setRegistry({ version: '0.4.0', digest: DIGEST_RUNNING });
const reg = spawn(process.execPath, [path.join(REPO, 'test/fixtures/fake-registry.mjs'), String(REG_PORT), CFG], { stdio: 'ignore' });
for (let i = 0; i < 100; i++) {
  if (spawnSync('curl', ['-s', '-o', '/dev/null', `http://127.0.0.1:${REG_PORT}/token`]).status === 0) break;
  await new Promise((r) => setTimeout(r, 50));
}
after(() => {
  reg.kill();
  for (const p of (fs.existsSync(PIDS) ? fs.readFileSync(PIDS, 'utf8') : '').split('\n').filter(Boolean)) {
    try {
      process.kill(Number(p));
    } catch {}
  }
});
const IMAGE = `127.0.0.1:${REG_PORT}/kriya/kriya-one:latest`;
const PORTAL = `http://127.0.0.1:${REG_PORT}`;

type Run = { code: number | null; out: string; calls: string[][] };
type Box = { home: string; shell: 'sh' | 'pwsh'; env: Record<string, string>; log: string };
let n = 0;
function box(shell: 'sh' | 'pwsh'): Box {
  const home = path.join(ROOT, `home${++n}`);
  fs.mkdirSync(home, { recursive: true });
  const log = path.join(home, 'docker.log');
  return {
    home,
    shell,
    log,
    env: {
      PATH: `${BIN}:${process.env.PATH}`,
      HOME: home,
      USERPROFILE: home,
      LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
      TZ: 'UTC',
      FAKE_DOCKER_LOG: log,
      FAKE_DOCKER_STATE: path.join(home, 'docker.json'),
      FAKE_DOCKER_PIDS: PIDS,
      KRIYA_ONE_WAIT: '20',
      KRIYA_ONE_DOWNLOAD: PORTAL,
      KRIYA_TAILSCALE: path.join(home, 'no-tailscale'), // never this machine's own tailscale
    },
  };
}
/** The installer itself (sh install.sh / pwsh install.ps1) or, with `cli`, the installed kriya-one command. */
function run(b: Box, args: string[], o: { cli?: boolean; env?: Record<string, string> } = {}): Run {
  fs.writeFileSync(b.log, '');
  const env = { ...b.env, ...o.env };
  const r =
    b.shell === 'sh'
      ? spawnSync('sh', [o.cli ? path.join(b.home, '.local/bin/kriya-one') : SH, ...args], { env, encoding: 'utf8', timeout: 90_000, stdio: ['ignore', 'pipe', 'pipe'] })
      : spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', o.cli ? path.join(b.env.LOCALAPPDATA!, 'Kriya', 'bin', 'kriya-one.ps1') : PS1, ...args], { env, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] });
  const calls = fs.readFileSync(b.log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]);
  return { code: r.status, out: `${r.stdout}${r.stderr}`, calls };
}
const lastRun = (r: Run) => {
  const all = r.calls.filter((c) => c[0] === 'run' && !c.includes('--rm')); // not a helper (probe, volume copy)
  assert.ok(all.length, `no docker run:\n${r.out}`);
  return all[all.length - 1]!;
};
const hasPair = (a: string[], flag: string, value: string) => a.some((x, i) => x === flag && a[i + 1] === value);
const vols = (a: string[]) => a.filter((_, i) => a[i - 1] === '-v');
const envOf = (a: string[]) => Object.fromEntries(a.flatMap((x, i) => (a[i - 1] === '-e' ? [[x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]] : [])));
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');

for (const shell of ['sh', 'pwsh'] as const) {
  const skip = shell === 'pwsh' && !PWSH ? 'no pwsh (PWSH or pwsh on PATH)' : false;
  const opt = (o: string) => (shell === 'sh' ? `--${o}` : `-${o.replace(/(^|-)(\w)/g, (_, _d, c: string) => c.toUpperCase())}`);

  test(`${shell}: the installer installs the kriya-one command; status, config, shares, rollback, uninstall --purge`, { skip }, async () => {
    const b = box(shell);
    const port = await installerPort();
    const inst = run(b, [opt('yes'), opt('no-open'), opt('name'), 'c', opt('port'), String(port), opt('memory'), '4g', opt('image'), IMAGE]);
    assert.equal(inst.code, 0, inst.out);
    if (shell === 'sh') {
      const cmd = path.join(b.home, '.local/bin/kriya-one');
      assert.equal(fs.readFileSync(cmd, 'utf8'), fs.readFileSync(SH, 'utf8'), 'the same script');
      assert.ok(fs.statSync(cmd).mode & 0o100, 'executable');
      assert.match(fs.readFileSync(path.join(b.home, '.profile'), 'utf8'), /export PATH="\$HOME\/\.local\/bin:\$PATH"/);
      assert.match(inst.out, /added to PATH in .*\.profile/);
    } else {
      const bin = path.join(b.env.LOCALAPPDATA!, 'Kriya', 'bin');
      assert.equal(fs.readFileSync(path.join(bin, 'kriya-one.ps1'), 'utf8'), fs.readFileSync(PS1, 'utf8'));
      assert.match(fs.readFileSync(path.join(bin, 'kriya-one.cmd'), 'utf8'), /-ExecutionPolicy Bypass -File "%~dp0kriya-one\.ps1" %\*/);
    }
    // The only one installed needs no --name (sh 0.4.2, install.ps1 0.4.3): the cheat sheet (0.4.8-rc.5) says none.
    assert.match(inst.out, /the kriya-one command(\x1b\[0m)?\r?\n {2}kriya-one open +open it in your browser/);
    const a0 = lastRun(inst);
    assert.equal(envOf(a0).KRIYA_ONE_IMAGE, IMAGE);
    assert.equal(envOf(a0).KRIYA_ONE_NAME, 'c');

    // status: no --name needed when there is one.
    const st = run(b, ['status'], { cli: true });
    assert.equal(st.code, 0, st.out);
    const so = plain(st.out);
    assert.match(so, shell === 'sh' ? /Kriya One "c" \(C\) — kriya-one-c: running/ : /Kriya One "c" \(C\) - kriya-one-c: running/);
    assert.match(so, /health: +healthy/);
    assert.match(so, /version: +0\.4\.0/);
    assert.match(so, new RegExp(`127\\.0\\.0\\.1:${port} \\(panel\\), 127\\.0\\.0\\.1:${port + 100} \\(canvas\\)`));
    assert.match(so, /limit 4 GB/);
    assert.match(so, /data: +.*Kriya.c/);

    // config shows the options; config --memory 3g recreates without a pull, the old one kept with its options.
    assert.match(plain(run(b, ['config'], { cli: true }).out), /memory: +4g/);
    const cf = run(b, ['config', '--memory', '3g', '--yes'], { cli: true });
    assert.equal(cf.code, 0, cf.out);
    assert.ok(!cf.calls.some((c) => c[0] === 'pull'), 'no pull for a config change');
    assert.ok(hasPair(lastRun(cf), '--memory', '3g'), lastRun(cf).join(' '));
    assert.ok(cf.calls.some((c) => c[0] === 'rename' && c[1] === 'kriya-one-c' && /^kriya-one-c-old-/.test(c[2]!)));
    const envFile = path.join(b.home, 'Kriya', 'c', 'kriya-one.env');
    assert.match(fs.readFileSync(envFile, 'utf8'), /^KRIYA_ONE_MEMORY=3g$/m);
    assert.ok(fs.existsSync(path.join(b.home, 'Kriya', 'c', 'data')), 'the data stays');
    // A wrong value changes nothing.
    const bad = run(b, ['config', '--memory', 'lots'], { cli: true });
    assert.notEqual(bad.code, 0);
    assert.equal(bad.calls.filter((c) => c[0] === 'run' || c[0] === 'rename').length, 0);

    // Shared folders: add two, remove one, list.
    const d1 = fs.mkdtempSync(path.join(ROOT, 'docs-'));
    const d2 = fs.mkdtempSync(path.join(ROOT, 'pics-'));
    const add = run(b, ['config', '--add-share', `${d1}:docs:ro`, '--add-share', `${d2}:pics`, '--yes'], { cli: true });
    assert.equal(add.code, 0, add.out);
    let v = vols(lastRun(add));
    assert.ok(v.includes(`${fs.realpathSync(d1)}:/shared/docs:ro`) && v.includes(`${fs.realpathSync(d2)}:/shared/pics`), v.join(' '));
    assert.equal(envOf(lastRun(add)).UPA_FILE_ROOTS, '/shared:/shared/docs:/shared/pics');
    assert.ok(hasPair(lastRun(add), '--memory', '3g'), 'the other options stay');
    const taken = run(b, ['config', '--add-share', `${d2}:docs`, '--yes'], { cli: true });
    assert.notEqual(taken.code, 0);
    assert.match(taken.out, /\/shared\/docs is taken/);
    const rm = run(b, ['config', '--remove-share', 'docs', '--yes'], { cli: true });
    assert.equal(rm.code, 0, rm.out);
    v = vols(lastRun(rm));
    assert.ok(!v.some((x) => x.includes('/shared/docs')) && v.includes(`${fs.realpathSync(d2)}:/shared/pics`), v.join(' '));
    assert.equal(envOf(lastRun(rm)).KRIYA_ONE_SHARES, `${fs.realpathSync(d2)}:pics:rw`);
    const nope = run(b, ['config', '--remove-share', 'nothere'], { cli: true });
    assert.notEqual(nope.code, 0);
    assert.match(nope.out, /no shared folder named nothere/);
    const ls = plain(run(b, ['config', '--shares'], { cli: true }).out);
    assert.match(ls, /\/shared\/pics +rw +(←|<-) .*pics-/);
    assert.match(ls, /kriya-one config( --name c)? --add-share PATH\[:NAME\]\[:ro\]/);

    // rollback: the container from before, with its options (the share list before the remove).
    const back = run(b, ['rollback'], { cli: true });
    assert.equal(back.code, 0, back.out);
    assert.match(fs.readFileSync(envFile, 'utf8'), /docs:ro/, 'its options came back with it');

    // restart, logs, version.
    assert.equal(run(b, ['restart'], { cli: true }).code, 0);
    assert.match(run(b, ['logs', '--tail', '5'], { cli: true }).out, /first-run setup code/);
    assert.match(run(b, ['version'], { cli: true }).out, /kriya-one command: revision \d+[\s\S]*Kriya One "c": 0\.4\.0/);

    // uninstall --purge --yes: the containers, the data and (the last one here) the command.
    const gone = run(b, ['uninstall', '--purge', '--yes'], { cli: true });
    assert.equal(gone.code, 0, gone.out);
    assert.ok(!fs.existsSync(path.join(b.home, 'Kriya', 'c')), 'the data is deleted');
    assert.ok(gone.calls.filter((c) => c[0] === 'rm').length >= 2, JSON.stringify(gone.calls));
    if (shell === 'sh') assert.ok(!fs.existsSync(path.join(b.home, '.local/bin/kriya-one')));
    else assert.ok(!fs.existsSync(path.join(b.env.LOCALAPPDATA!, 'Kriya', 'bin', 'kriya-one.ps1')));
    assert.match(gone.out, /kriya-one command is removed/);
  });

  test(`${shell}: kriya-one update --check and update, against the registry (anonymous token, the version label)`, { skip }, async () => {
    const b = box(shell);
    setRegistry({ version: '0.4.0', digest: DIGEST_RUNNING });
    const inst = run(b, [opt('yes'), opt('no-open'), opt('name'), 'u', opt('port'), String(await installerPort()), opt('image'), `127.0.0.1:${REG_PORT}/kriya/kriya-one:0.4.0`]);
    assert.equal(inst.code, 0, inst.out);
    fs.writeFileSync(`${CFG}.log`, '');
    const same = run(b, ['update', '--check'], { cli: true });
    assert.equal(same.code, 0, same.out);
    assert.match(plain(same.out), /Up to date: .*kriya-one:latest is 0\.4\.0/, 'a version tag follows latest');
    const log = fs.readFileSync(`${CFG}.log`, 'utf8');
    assert.match(log, /GET \/token/);
    assert.match(log, /manifests\/latest Bearer tok-123/);
    assert.equal(same.calls.filter((c) => ['pull', 'run', 'rename'].includes(c[0]!)).length, 0);

    // The registry's latest is older than the one running (a release candidate, or a rollout not finished yet).
    setRegistry({ version: '0.3.9', digest: `sha256:${'39'.repeat(32)}` });
    const older = run(b, ['update', '--check'], { cli: true });
    assert.equal(older.code, 0, older.out);
    assert.match(plain(older.out), /Up to date: this one \(0\.4\.0\) is newer than \S*kriya-one(:latest)? \(0\.3\.9\)/);
    assert.doesNotMatch(plain(older.out), /the one running/);

    // A newer one: the version, what changed (the portal's CHANGELOG, only the newer sections), nothing pulled.
    setRegistry({ version: '0.5.0', digest: `sha256:${'ef'.repeat(32)}`, files: { '/CHANGELOG': '# Kriya One\n\n## 0.5.0 (2026-12-01)\n- the kriya-one command\n\n## 0.4.0\n- old news\n' } });
    const chk = run(b, ['update', '--check'], { cli: true });
    assert.equal(chk.code, 0, chk.out);
    const co = plain(chk.out);
    assert.match(co, /A newer Kriya One is available: 0\.5\.0 \(running: 0\.4\.0\)/);
    assert.match(co, /What's new:\s+## 0\.5\.0[\s\S]*the kriya-one command/);
    assert.doesNotMatch(co, /old news/);
    assert.match(co, /To install it: kriya-one update/);
    assert.equal(chk.calls.filter((c) => ['pull', 'run'].includes(c[0]!)).length, 0, '--check changes nothing');
    // Without a terminal and without --yes it asks for one.
    const ask = run(b, ['update'], { cli: true });
    assert.notEqual(ask.code, 0);
    assert.match(ask.out, /--yes/);
    // --yes: pull latest, keep the old container, recreate with the saved options.
    const up = run(b, ['update', '--yes'], { cli: true });
    assert.equal(up.code, 0, up.out);
    const ref = `127.0.0.1:${REG_PORT}/kriya/kriya-one:latest`;
    const i = (pred: (c: string[]) => boolean) => up.calls.findIndex(pred);
    const pull = i((c) => c[0] === 'pull' && c[1] === ref);
    const rename = i((c) => c[0] === 'rename' && c[1] === 'kriya-one-u');
    const runAt = i((c) => c[0] === 'run' && !c.includes('--rm'));
    assert.ok(pull >= 0 && rename > pull && runAt > rename, JSON.stringify(up.calls));
    assert.equal(lastRun(up).at(-1), ref);
    assert.match(fs.readFileSync(path.join(b.home, 'Kriya', 'u', 'kriya-one.env'), 'utf8'), new RegExp(`^KRIYA_ONE_IMAGE=${ref.replace(/[.]/g, '\\.')}$`, 'm'));
  });
}

test('pwsh (as on Windows): config --memory above the WSL VM raises memory= in .wslconfig, keeping the rest', { skip: !PWSH && 'no pwsh' }, async () => {
  const b = box('pwsh');
  const env = { KRIYA_ONE_TEST_WINDOWS: '1', FAKE_DOCKER_OS: 'Docker Desktop', FAKE_DOCKER_MEM: String(4 * 1024 ** 3) };
  const inst = run(b, ['-Yes', '-NoOpen', '-Name', 'w', '-Port', String(await installerPort()), '-Memory', '2g', '-Image', IMAGE], { env });
  assert.equal(inst.code, 0, inst.out);
  fs.writeFileSync(path.join(b.home, '.wslconfig'), '[wsl2]\nprocessors=4\nmemory=4GB\n\n[experimental]\nautoMemoryReclaim=gradual\n');
  const cf = run(b, ['config', '--memory', '6g', '--yes'], { cli: true, env });
  assert.equal(cf.code, 0, cf.out);
  assert.match(cf.out, /WSL's VM .* has 4 GB of memory; a 6g limit wants about 8 GB/);
  assert.match(cf.out, /wsl --shutdown/);
  const wc = fs.readFileSync(path.join(b.home, '.wslconfig'), 'utf8').replace(/\r/g, '');
  assert.equal(wc, '[wsl2]\nprocessors=4\nmemory=8GB\n\n[experimental]\nautoMemoryReclaim=gradual\n');
  assert.ok(lastRun(cf).some((x, i, a) => x === '--memory' && a[i + 1] === '6g'));
  // Enough memory: .wslconfig is left alone.
  const ok = run(b, ['config', '--memory', '2g', '--yes'], { cli: true, env });
  assert.equal(ok.code, 0, ok.out);
  assert.doesNotMatch(ok.out, /wslconfig/);
});

test('sh (as on macOS with Colima): config --memory beyond the VM stops and starts Colima bigger, after --yes', { skip: process.platform !== 'linux' && 'fakes uname on Linux' }, async () => {
  const b = box('sh');
  const fake = path.join(b.home, 'fakebin');
  fs.mkdirSync(fake);
  const calls = path.join(b.home, 'colima.calls');
  const sh = (name: string, body: string) => (fs.writeFileSync(path.join(fake, name), `#!/bin/sh\n${body}\n`), fs.chmodSync(path.join(fake, name), 0o755));
  sh('uname', 'case "$1" in -s) echo Darwin ;; *) echo arm64 ;; esac');
  sh('colima', `echo "colima $*" >> ${JSON.stringify(calls)}\ncase "$1" in status) exit 0 ;; list) echo "PROFILE STATUS ARCH CPUS MEMORY DISK RUNTIME ADDRESS"; echo "default Running aarch64 2 4GiB 60GiB docker" ;; esac`);
  const env = { PATH: `${fake}:${b.env.PATH}` };
  const inst = run(b, ['--yes', '--no-open', '--name', 'm', '--port', String(await installerPort()), '--memory', '2g', '--disk', '40', '--image', IMAGE], { env });
  assert.equal(inst.code, 0, inst.out);
  const cf = run(b, ['config', '--memory', '6g', '--cpus', '4', '--yes'], { cli: true, env });
  assert.equal(cf.code, 0, cf.out);
  assert.match(cf.out, /Colima's VM has 4 GB of memory, 2 CPUs and a 60 GB disk; the new limits want 8 GB, 4 CPUs and 60 GB/);
  assert.match(fs.readFileSync(calls, 'utf8'), /colima stop --profile default\ncolima start --profile default --memory 8 --cpu 4\n/);
  assert.ok(lastRun(cf).some((x, i, a) => x === '--memory' && a[i + 1] === '6g'));
});

test('sh: kriya-one update takes the portal\'s newer kriya-one command first (checked against SHA256SUMS)', async () => {
  const b = box('sh');
  setRegistry({ version: '0.4.0', digest: DIGEST_RUNNING });
  const inst = run(b, ['--yes', '--no-open', '--name', 's', '--port', String(await installerPort()), '--image', IMAGE]);
  assert.equal(inst.code, 0, inst.out);
  const cmd = path.join(b.home, '.local/bin/kriya-one');
  const newer = fs.readFileSync(SH, 'utf8').replace(/^CLI_REV=\d+/m, 'CLI_REV=99').replace('cli_update() {', 'cli_update() {\n  note "this is the new command"');
  const sum = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
  // A wrong checksum: not taken.
  setRegistry({ version: '0.4.0', digest: DIGEST_RUNNING, files: { '/install.sh': newer, '/SHA256SUMS': `${'0'.repeat(64)}  install.sh\n` } });
  const bad = run(b, ['update', '--check'], { cli: true });
  assert.equal(bad.code, 0, bad.out);
  assert.doesNotMatch(bad.out, /newer kriya-one command/);
  setRegistry({ version: '0.4.0', digest: DIGEST_RUNNING, files: { '/install.sh': newer, '/SHA256SUMS': `${sum(newer)}  install.sh\n` } });
  const chk = run(b, ['update', '--check'], { cli: true });
  assert.match(chk.out, /A newer kriya-one command is available \(revision 99\)/);
  assert.notEqual(fs.readFileSync(cmd, 'utf8'), newer, '--check leaves it');
  const up = run(b, ['update', '--yes'], { cli: true });
  assert.equal(up.code, 0, up.out);
  assert.match(up.out, /The kriya-one command is updated \(revision 99\)[\s\S]*this is the new command[\s\S]*Up to date/);
  assert.equal(fs.readFileSync(cmd, 'utf8'), newer);
  // An older revision on the portal: kept as it is.
  const older = fs.readFileSync(SH, 'utf8').replace(/^CLI_REV=\d+/m, 'CLI_REV=0');
  setRegistry({ version: '0.4.0', digest: DIGEST_RUNNING, files: { '/install.sh': older, '/SHA256SUMS': `${sum(older)}  install.sh\n` } });
  run(b, ['update', '--yes'], { cli: true });
  assert.equal(fs.readFileSync(cmd, 'utf8'), newer);
});

test('sh: under curl | sh (the script on stdin) the command comes from the portal, checked against SHA256SUMS', async () => {
  const b = box('sh');
  const src = fs.readFileSync(SH, 'utf8');
  const sum = crypto.createHash('sha256').update(src).digest('hex');
  setRegistry({ version: '0.4.0', digest: DIGEST_RUNNING, files: { '/install.sh': src, '/SHA256SUMS': `${sum}  install.sh\n` } });
  const port = String(await installerPort());
  const r = spawnSync('sh', ['-s', '--', '--yes', '--no-open', '--name', 'p', '--port', port, '--image', IMAGE], { input: src, env: b.env, encoding: 'utf8', timeout: 90_000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(path.join(b.home, '.local/bin/kriya-one'), 'utf8'), src);
  assert.match(r.stdout, /The kriya-one command is installed/);
  // A portal without the command yet (an old install.sh): the install still works, it says so.
  const old = '#!/bin/sh\necho old\n';
  setRegistry({ version: '0.4.0', digest: DIGEST_RUNNING, files: { '/install.sh': old, '/SHA256SUMS': `${crypto.createHash('sha256').update(old).digest('hex')}  install.sh\n` } });
  const b2 = box('sh');
  const r2 = spawnSync('sh', ['-s', '--', '--yes', '--no-open', '--name', 'q', '--port', String(await installerPort()), '--image', IMAGE], { input: src, env: b2.env, encoding: 'utf8', timeout: 90_000 });
  assert.equal(r2.status, 0, r2.stdout + r2.stderr);
  assert.match(r2.stdout, /the kriya-one command isn't installed: the installer at .* doesn't have it yet/);
  assert.ok(!fs.existsSync(path.join(b2.home, '.local/bin/kriya-one')));
});

test('sh: kriya-one help, and the installer still installs under its own name', () => {
  const b = box('sh');
  const cmd = path.join(b.home, 'kriya-one');
  fs.copyFileSync(SH, cmd);
  const h = spawnSync('sh', [cmd], { env: b.env, encoding: 'utf8' });
  assert.equal(h.status, 0);
  assert.match(h.stdout, /kriya-one: manage Kriya One[\s\S]*--add-share/);
  const i = spawnSync('sh', [SH, '--help'], { env: b.env, encoding: 'utf8' });
  assert.match(i.stdout, /Kriya One installer/);
  const u = spawnSync('sh', [cmd, 'status', '--memory', '3g'], { env: b.env, encoding: 'utf8' });
  assert.notEqual(u.status, 0);
  assert.match(u.stderr, /--memory is an option of kriya-one config/);
});

test('sh: kriya-one services / voice (0.4.7 U10) run onecli-run.ts in the container; remove asks first; a needed restart is offered', async () => {
  const b = box('sh');
  const port = await installerPort();
  const inst = run(b, ['--yes', '--no-open', '--name', 'c', '--port', String(port), '--image', IMAGE]);
  assert.equal(inst.code, 0, inst.out);
  const cli = (args: string[], env: Record<string, string> = {}) => run(b, args, { cli: true, env });
  // Without a terminal at all (setsid: no /dev/tty), as a script would run it.
  const noTty = (args: string[], env: Record<string, string> = {}): Run => {
    fs.writeFileSync(b.log, '');
    const r = spawnSync('setsid', ['-w', 'sh', path.join(b.home, '.local/bin/kriya-one'), ...args], { env: { ...b.env, ...env }, encoding: 'utf8', timeout: 90_000, stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: r.status, out: `${r.stdout}${r.stderr}`, calls: fs.readFileSync(b.log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]) };
  };
  const execs = (r: Run) => r.calls.filter((c) => c[0] === 'exec' && c.includes('node'));
  const CLI = '/opt/upa/server/onecli-run.ts';

  const ls = cli(['services', '--name', 'c'], { FAKE_DOCKER_CLI_OUT: 'the table' });
  assert.equal(ls.code, 0, ls.out);
  assert.deepEqual(execs(ls), [['exec', '-u', 'upa', 'kriya-one-c', 'node', CLI, 'services']]);
  assert.match(ls.out, /the table/);
  const add = cli(['services', 'add', 'http://10.0.0.20:8150', '--kind', 'asr', '--token-stdin', '--default']);
  assert.deepEqual(execs(add), [['exec', '-i', '-u', 'upa', 'kriya-one-c', 'node', CLI, 'services', 'add', 'http://10.0.0.20:8150', '--kind', 'asr', '--token-stdin', '--default']], 'stdin goes in only for --token-stdin');
  const t = cli(['services', 'test', 'asr'], { FAKE_DOCKER_CLI_RC: '1' });
  assert.equal(t.code, 1, 'a failed test fails the command');

  // remove asks first: with no terminal it refuses (nothing removed); --yes removes.
  const rm0 = noTty(['services', 'remove', 'asr']);
  assert.notEqual(rm0.code, 0);
  assert.match(rm0.out, /asks first: run it in a terminal to answer, or add --yes/);
  assert.ok(!execs(rm0).some((c) => c.includes('remove')), 'not removed');
  const rm = cli(['services', 'remove', 'asr', '--yes']);
  assert.equal(rm.code, 0, rm.out);
  assert.deepEqual(execs(rm).map((c) => c.slice(6)), [['services', 'remove', 'asr']]);

  // voice --mode servers that needs the firewall opened (exit 3): --yes restarts, as Settings → Restart; with no
  // terminal it only says how.
  const v = cli(['voice', '--mode', 'servers', '--yes'], { FAKE_DOCKER_CLI_RC: '3', FAKE_DOCKER_CLI_OUT: 'Voice is now Voice servers.' });
  assert.equal(v.code, 0, v.out);
  assert.deepEqual(execs(v).map((c) => c.slice(6)), [['voice', '--mode', 'servers']]);
  assert.ok(v.calls.some((c) => c[0] === 'restart' && c[1] === 'kriya-one-c'), 'restarted');
  assert.match(plain(v.out), /Kriya One "c" is running again/);
  const v2 = noTty(['voice', '--mode', 'servers'], { FAKE_DOCKER_CLI_RC: '3' });
  assert.equal(v2.code, 0, v2.out);
  assert.ok(!v2.calls.some((c) => c[0] === 'restart'), 'no restart without asking');
  assert.match(v2.out, /Not restarted: kriya-one restart lets them through/);
  const bad = cli(['voice', '--mode', 'loud'], { FAKE_DOCKER_CLI_RC: '2' });
  assert.equal(bad.code, 2, 'the container side\'s usage error comes back');

  // A stopped Kriya One: said, nothing run.
  assert.equal(cli(['stop']).code, 0);
  const off = cli(['voice']);
  assert.notEqual(off.code, 0);
  assert.match(off.out, /isn't running: kriya-one start/);
  assert.deepEqual(execs(off), []);
  // An image from before 0.4.7 (no onecli-run.ts): said plainly.
  assert.equal(cli(['start']).code, 0);
  const old = cli(['services'], { FAKE_DOCKER_NO_CLI: '1' });
  assert.notEqual(old.code, 0);
  assert.match(old.out, /is older than 0\.4\.7, which has kriya-one services: kriya-one update first, or use Settings/);
  assert.match(spawnSync('sh', [path.join(b.home, '.local/bin/kriya-one'), 'help'], { env: b.env, encoding: 'utf8' }).stdout, /services remove ID[\s\S]*voice \[--mode browser\|servers\|off\]/);
  // 0.4.8-rc.3: services add lists the speech-to-text flags that 0.4.8 added (--protocol, --language).
  assert.match(spawnSync('sh', [path.join(b.home, '.local/bin/kriya-one'), 'help'], { env: b.env, encoding: 'utf8' }).stdout, /services add ADDRESS[\s\S]*\[--protocol kriya\|openai\|auto\] \[--language L\][\s\S]*POST \/v1\/audio\/transcriptions/);
});

// ---------------------------------------------------------------- server/oneversion.ts (Settings → System)

test('oneversion: the image it follows, versions, the CHANGELOG, the shared folders', async () => {
  const v = await import('../server/oneversion.ts');
  assert.deepEqual(v.parseImage('ghcr.io/trueskillacademy/kriya-one:0.4.0'), { registry: 'ghcr.io', repo: 'trueskillacademy/kriya-one', tag: 'latest', ref: 'ghcr.io/trueskillacademy/kriya-one:latest', local: false });
  assert.equal(v.parseImage('kriya-one:local').local, true);
  assert.equal(v.parseImage('nginx').repo, 'library/nginx');
  assert.equal(v.parseImage('localhost:5000/x/y:edge').tag, 'edge');
  assert.equal(v.newer('0.10.0', '0.9.9'), true);
  assert.equal(v.newer('0.4.0', '0.4.0'), false);
  assert.equal(v.newer('v1.0.0', '0.9'), true);
  assert.deepEqual(v.changesBetween('# x\n## 0.6.0\n- c\n\n## 0.5.0\n- b\n## 0.4.0\n- a\n', '0.4.0', '0.5.0'), ['## 0.5.0', '- b']);
  const mi = '36 30 0:40 /x /shared/docs ro,relatime - ext4 /dev/sda rw\n37 30 0:41 /y /shared/pics rw,relatime - ext4 /dev/sda rw\n';
  assert.deepEqual(v.shares({ KRIYA_ONE_SHARES: '/home/me/Docs:docs:ro|/home/me/Pics:pics:rw' }, mi), [
    { name: 'docs', path: '/shared/docs', mode: 'ro', host: '/home/me/Docs' },
    { name: 'pics', path: '/shared/pics', mode: 'rw', host: '/home/me/Pics' },
  ]);
  assert.deepEqual(v.shares({ UPA_FILE_ROOTS: '/shared:/shared/docs' }, mi), [{ name: 'docs', path: '/shared/docs', mode: 'ro', host: null }]);
  // The registry check, against the fake registry (the container's own fetch).
  setRegistry({ version: '0.5.0', digest: `sha256:${'ef'.repeat(32)}` });
  const l = await v.latest(IMAGE);
  assert.equal(l.version, '0.5.0');
  assert.equal(l.revision, 'f00d123');
});
