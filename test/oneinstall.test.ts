import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { installerPort, machineLock, tmpDir } from './harness.ts';

// The one-line installer (deploy/one/install.sh, POSIX sh; deploy/one/install.ps1, PowerShell) against a fake
// `docker` first on PATH (test/fixtures/fake-docker.mjs: logs its argv, keeps containers, listens like Kriya One on
// the panel port), with real curl. The docker run arguments for the defaults, limits and a shared folder, host
// network; the refusals; --upgrade / --rollback / --uninstall; a download cut short runs nothing; no engine yet
// (Linux: Docker Engine with sudo; macOS: Colima, Lima and the docker CLI downloaded, checksum-verified, no Homebrew
// or sudo, with uname/sysctl/sw_vers faked and a file:// mirror of the releases); shellcheck when it is installed; and the same for install.ps1 when pwsh is (PWSH, or pwsh on PATH). Also server/oneinstall.ts, the
// disk soft cap.

const REPO = path.resolve(import.meta.dirname, '..');
const SH = path.join(REPO, 'deploy/one/install.sh');
const PS1 = path.join(REPO, 'deploy/one/install.ps1');
const ROOT = tmpDir('kriya-oneinstall-');
const BIN = path.join(ROOT, 'bin');
fs.mkdirSync(BIN, { recursive: true });
fs.copyFileSync(path.join(REPO, 'test/fixtures/fake-docker.mjs'), path.join(BIN, 'docker'));
fs.chmodSync(path.join(BIN, 'docker'), 0o755);
// Never this machine's own tailscale: a fake one with its serve config in each home (ts.json).
const TS = path.join(BIN, 'fake-tailscale');
fs.copyFileSync(path.join(REPO, 'test/fixtures/fake-tailscale.mjs'), TS);
fs.chmodSync(TS, 0o755);
// Never the internet: every installer run copies "the control app" (kriya-one-panel) next to the kriya-one command,
// and without these it downloaded it (6 MB) from the real portal each time (curl -m 120): with this file run side by
// side, or the network busy (the voice tests download their models), a run passed spawnSync's 60 s and failed as
// `null !== 0`. A local stand-in for the binary, and a portal address where nothing listens (refused at once).
const PANEL = path.join(BIN, 'fake-kriya-one-panel');
fs.writeFileSync(PANEL, '#!/bin/sh\necho fake kriya-one-panel\n', { mode: 0o755 });
const NO_PORTAL = 'http://127.0.0.1:1';
const PIDS = path.join(ROOT, 'pids');
after(() => {
  for (const p of (fs.existsSync(PIDS) ? fs.readFileSync(PIDS, 'utf8') : '').split('\n').filter(Boolean)) {
    try {
      process.kill(Number(p));
    } catch {}
  }
});

const which = (cmd: string) => (process.env.PATH ?? '').split(':').map((d) => path.join(d, cmd)).find((p) => fs.existsSync(p)) ?? '';

let n = 0;
type Run = { code: number | null; out: string; calls: string[][]; home: string; data: string; log: string };
/** One installer run in its own fake home and docker. `home`: reuse one (its docker state too). */
function install(args: string[], o: { env?: Record<string, string>; home?: string; script?: string; shell?: 'sh' | 'pwsh'; tty?: boolean; input?: string } = {}): Run {
  const home = o.home ?? path.join(ROOT, `home${++n}`);
  fs.mkdirSync(home, { recursive: true });
  const log = path.join(home, 'docker.log');
  fs.writeFileSync(log, '');
  const data = path.join(home, 'Kriya');
  const env: Record<string, string> = {
    PATH: `${BIN}:${process.env.PATH}`,
    HOME: home,
    USERPROFILE: home,
    TZ: 'UTC',
    FAKE_DOCKER_LOG: log,
    FAKE_DOCKER_STATE: path.join(home, 'docker.json'),
    FAKE_DOCKER_PIDS: PIDS,
    KRIYA_ONE_WAIT: '20',
    KRIYA_TAILSCALE: TS,
    FAKE_TS_STATE: path.join(home, 'ts.json'),
    FAKE_TS_LOG: path.join(home, 'ts.log'),
    KRIYA_ONE_PANEL: PANEL,
    KRIYA_ONE_DOWNLOAD: NO_PORTAL,
    ...o.env,
  };
  const r = o.shell === 'pwsh'
    ? spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', o.script ?? PS1, ...args], { env, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] })
    : o.tty // in a terminal (script(1)), as wsl.exe runs it; its input (o.input: the answers, a line each) then ends, so a question after that gets its default
      ? spawnSync('script', ['-qec', ['sh', o.script ?? SH, ...args].map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(' '), '/dev/null'], { env, encoding: 'utf8', timeout: 60_000, input: o.input ?? '' })
      : spawnSync('sh', [o.script ?? SH, ...args], { env, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
  const calls = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]);
  return { code: r.status, out: `${r.stdout}${r.stderr}`, calls, home, data, log };
}
// The container's docker run (a `run --rm` is a helper: the file-permission probe, a copy to or from Docker volumes).
const runArgs = (r: Run) => r.calls.filter((c) => c[0] === 'run' && !c.includes('--rm'));
const lastRun = (r: Run) => {
  const all = runArgs(r);
  assert.ok(all.length, `no docker run:\n${r.out}`);
  return all[all.length - 1]!;
};
const hasPair = (a: string[], flag: string, value: string) => a.some((x, i) => x === flag && a[i + 1] === value);
const envOf = (a: string[]) => Object.fromEntries(a.flatMap((x, i) => (a[i - 1] === '-e' ? [[x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]] : [])));
const vols = (a: string[]) => a.filter((_, i) => a[i - 1] === '-v');
const BASE = ['--yes', '--no-open'];

// ---------------------------------------------------------------- the same checks for both installers

const PWSH = process.env.PWSH || which('pwsh');
/** The 0.4.11 installers, from git (tag v0.4.11), for the upgrade test; null when this checkout doesn't have it. */
const gitShow = (f: string) => {
  const r = spawnSync('git', ['-C', REPO, 'show', `v0.4.11:${f}`], { encoding: 'utf8', maxBuffer: 1 << 24 });
  return r.status === 0 ? r.stdout : null;
};
const OLD_0411 = { sh: gitShow('deploy/one/install.sh'), pwsh: gitShow('deploy/one/install.ps1') };
for (const shell of ['sh', 'pwsh'] as const) {
  const skip = shell === 'pwsh' && !PWSH ? 'no pwsh (PWSH or pwsh on PATH): install.ps1 not executed' : false;
  // install.ps1 takes the same options as -Name style parameters; the test passes the sh form to sh, this to pwsh.
  const A = (sh: string[]) => (shell === 'sh' ? sh : sh.map((a) => (a.startsWith('--') ? `-${a.slice(2).replace(/(^|-)(\w)/g, (_, _d, c: string) => c.toUpperCase())}` : a)));
  const I = (args: string[], o: Parameters<typeof install>[1] = {}) => install(A(args), { ...o, shell });

  test(`${shell}: the defaults`, { skip }, async () => {
    const port = await installerPort();
    const r = I([...BASE, '--name', 'one', '--port', String(port)]);
    assert.equal(r.code, 0, r.out);
    const a = lastRun(r);
    assert.ok(hasPair(a, '--name', 'kriya-one-one'));
    assert.ok(hasPair(a, '-p', `127.0.0.1:${port}:7800`) && hasPair(a, '-p', `127.0.0.1:${port + 100}:7900`), a.join(' '));
    assert.ok(hasPair(a, '--cap-add', 'NET_ADMIN') && hasPair(a, '--cap-add', 'DAC_READ_SEARCH'));
    assert.ok(hasPair(a, '--memory', '8g') && hasPair(a, '--memory-swap', '8g'), 'half of 16 GiB, capped at 8g');
    assert.ok(!a.includes('--cpus'));
    // Its own bridge network (sh 0.4.2, install.ps1 0.4.3), so two Kriya Ones can't reach each other's containers.
    assert.ok(hasPair(a, '--network', 'kriya-one-one'), a.join(' '));
    assert.ok(hasPair(a, '--label', 'one.kriya.instance=one'));
    assert.equal(envOf(a).KRIYA_ONE_DISPLAY_NAME, 'One', 'the default display name: the name, capitalised');
    const e = envOf(a);
    assert.equal(e.KRIYA_ONE_NETWORK, 'bridge');
    assert.equal(e.KRIYA_ONE_DISK_GB, '50');
    assert.equal(e.KRIYA_ONE_URL, `http://localhost:${port}`);
    assert.equal(e.UPA_FILE_ROOTS, undefined);
    const d = path.join(r.data, 'one');
    // /shared is the instance's own folder, never a folder another instance on this machine sees.
    const sharedDir = `${d}/shared`;
    assert.deepEqual(vols(a).map((v) => v.replace(/\\/g, '/')), [`${d}/data:/agent`, `${d}/home:/home/agent`, `${sharedDir}:/shared`].map((v) => v.replace(/\\/g, '/')));
    assert.equal(envOf(a).KRIYA_ONE_PORT, String(port));
    assert.equal(a[a.length - 1], 'ghcr.io/trueskillacademy/kriya-one:latest');
    assert.ok(r.calls.some((c) => c[0] === 'pull'), 'a registry image is pulled');
    assert.match(r.out, new RegExp(`http://localhost:${port}/setup\\?code=ABCD-EF23`));
    assert.match(r.out, /sha256:abab/, 'the digest is printed');
    // The answers, remembered (0600).
    const envFile = path.join(d, 'kriya-one.env');
    const saved = fs.readFileSync(envFile, 'utf8');
    assert.match(saved, new RegExp(`^KRIYA_ONE_PORT=${port}$`, 'm'));
    assert.match(saved, /^KRIYA_ONE_MEMORY=8g$/m);
    assert.match(saved, /^KRIYA_ONE_NETWORK=bridge$/m);
    if (process.platform !== 'win32') assert.equal(fs.statSync(envFile).mode & 0o777, 0o600);
    // Less memory: half of 6 GiB is 3g; of 4 GiB still 3g (the floor).
    const port2 = await installerPort();
    const small = I([...BASE, '--name', 'small', '--port', String(port2)], { env: { FAKE_DOCKER_MEM: String(4 * 1024 ** 3) } });
    assert.equal(small.code, 0, small.out);
    assert.ok(hasPair(lastRun(small), '--memory', '3g'), lastRun(small).join(' '));
  });

  test(`${shell}: --memory 4g --cpus 2 --disk 20 --share <dir>:docs:ro`, { skip }, async () => {
    const port = await installerPort();
    const share = fs.mkdtempSync(path.join(ROOT, 'docs-'));
    const r = I([...BASE, '--name', 'lim', '--port', String(port), '--memory', '4g', '--cpus', '2', '--disk', '20', '--share', `${share}:docs:ro`, '--image', 'kriya-one:local']);
    assert.equal(r.code, 0, r.out);
    const a = lastRun(r);
    assert.ok(hasPair(a, '--memory', '4g') && hasPair(a, '--memory-swap', '4g'));
    assert.ok(hasPair(a, '--cpus', '2'));
    assert.ok(vols(a).includes(`${fs.realpathSync(share)}:/shared/docs:ro`), vols(a).join(' '));
    const e = envOf(a);
    assert.equal(e.UPA_FILE_ROOTS, '/shared:/shared/docs');
    assert.equal(e.UPA_ADD_DIRS, '/shared:/shared/docs');
    assert.equal(e.KRIYA_ONE_DISK_GB, '20');
    assert.equal(a[a.length - 1], 'kriya-one:local');
    assert.ok(!r.calls.some((c) => c[0] === 'pull'), 'a local image is not pulled');
    assert.ok(fs.statSync(path.join(r.data, 'lim', 'shared', 'docs')).isDirectory(), 'the mount point is made by the user');
  });

  test(`${shell}: --model-url URL --model NAME: a local model for the engine, no cloud account`, { skip }, async () => {
    const port = await installerPort();
    const r = I([...BASE, '--name', 'lm', '--port', String(port), '--model-url', '10.0.0.20:11434/', '--model', 'qwen3-coder:30b']);
    assert.equal(r.code, 0, r.out);
    const e = envOf(lastRun(r));
    assert.equal(e.KRIYA_ONE_MODEL_URL, 'http://10.0.0.20:11434');
    assert.equal(e.KRIYA_ONE_MODEL, 'qwen3-coder:30b');
    assert.equal(e.UPA_HOST_PORTS, undefined, 'another machine: the LAN is open already');
    assert.match(r.out, /Engine: Local model qwen3-coder:30b at http:\/\/10\.0\.0\.20:11434, no sign-in needed/);
    // A model on this machine: its port, and only it, is opened in the firewall.
    const port2 = await installerPort();
    const here = I([...BASE, '--name', 'lm2', '--port', String(port2), '--model-url', 'http://localhost:11434']);
    assert.equal(here.code, 0, here.out);
    const e2 = envOf(lastRun(here));
    assert.equal(e2.KRIYA_ONE_MODEL_URL, 'http://localhost:11434');
    assert.equal(e2.KRIYA_ONE_MODEL, '');
    assert.equal(e2.UPA_HOST_PORTS, '11434');
    // Checked: an address, a model name, and no --model without --model-url.
    for (const bad of [['--model-url', 'ftp://x'], ['--model-url', 'http://a b'], ['--model-url', 'http://h:1', '--model', 'a b'], ['--model', 'm']]) {
      const x = I([...BASE, '--name', 'lmbad', '--port', String(port2), ...bad]);
      assert.notEqual(x.code, 0, `${bad.join(' ')}: refused`);
      assert.equal(runArgs(x).length, 0);
    }
  });

  test(`${shell}: --network host`, { skip }, async () => {
    const port = await installerPort();
    const r = I([...BASE, '--name', 'hostnet', '--port', String(port), '--network', 'host']);
    if (shell === 'pwsh' && process.platform !== 'linux') return; // install.ps1 offers host mode on Linux pwsh only
    assert.equal(r.code, 0, r.out);
    const a = lastRun(r);
    assert.ok(hasPair(a, '--network', 'host'));
    assert.ok(!a.includes('-p'), 'no port mapping');
    assert.ok(!hasPair(a, '--cap-add', 'NET_ADMIN'), 'no NET_ADMIN: the firewall would be the host’s');
    assert.ok(hasPair(a, '--cap-add', 'DAC_READ_SEARCH'));
    assert.ok(!a.some((x) => x.startsWith('host.docker.internal')));
    const e = envOf(a);
    assert.equal(e.KRIYA_ONE_NETWORK, 'host');
    assert.equal(e.UPA_PORT, String(port));
    assert.equal(e.UPA_CANVAS_PORT, String(port + 100));
    assert.equal(e.UPA_HOST, '127.0.0.1');
    assert.match(r.out, /host network: the assistant can reach everything/);
    // Docker Desktop: never host mode (the LAN works in the bridge already).
    const dd = I([...BASE, '--name', 'dd', '--port', String(await installerPort()), '--network', 'host'], { env: { FAKE_DOCKER_OS: 'Docker Desktop' } });
    assert.notEqual(dd.code, 0);
    assert.match(dd.out, /Docker Desktop.*LAN already/);
    assert.equal(runArgs(dd).length, 0);
  });

  test(`${shell}: refusals run nothing`, { skip }, async () => {
    const port = String(await installerPort());
    const home = path.join(ROOT, `refuse-${shell}`);
    fs.mkdirSync(path.join(home, 'Kriya', 'x'), { recursive: true });
    const cases: [string[], RegExp][] = [
      [['--share', '/'], /not the whole machine/],
      [['--share', home], /not your whole home folder/],
      [['--share', path.join(home, 'Kriya', 'x')], /Kriya's own data folder/],
      [['--share', path.join(ROOT, 'nope')], /no folder/],
      [['--memory', 'lots'], /-memory: a size/i],
      [['--network', 'macvlan'], /bridge or host/],
      [['--name', 'Bad Name'], /-name: a-z/i],
      [['--port', '80'], /-port: 1024/i],
    ];
    for (const [extra, re] of cases) {
      const own = ['--name', 'ref', '--port', port].filter((x, i, l) => !extra.includes(i % 2 ? l[i - 1]! : x)); // PowerShell takes each once
      const r = I([...BASE, ...own, ...extra], { home });
      assert.notEqual(r.code, 0, `${extra.join(' ')}: ${r.out}`);
      assert.match(r.out, re, extra.join(' '));
      assert.equal(runArgs(r).length, 0, `${extra.join(' ')}: no docker run`);
    }
  });

  test(`${shell}: --upgrade keeps the options and the old container, --rollback swaps back, --uninstall keeps the data`, { skip }, async () => {
    const port = await installerPort();
    const share = fs.mkdtempSync(path.join(ROOT, 'up-'));
    const first = I([...BASE, '--name', 'up', '--port', String(port), '--memory', '4g', '--share', `${share}:docs:ro`]);
    assert.equal(first.code, 0, first.out);
    const before = lastRun(first);
    // Again without --upgrade (0.4.8-rc.5): the same install command updates the one there in place, never sets up anew.
    const again = I([...BASE, '--name', 'up'], { home: first.home });
    assert.equal(again.code, 0, again.out);
    assert.match(again.out, /Found your existing Kriya One "up"/);
    assert.equal(runArgs(again).length, 1, 'recreated');
    assert.ok(again.calls.some((c) => c[0] === 'rename' && c[1] === 'kriya-one-up' && /^kriya-one-up-old-/.test(c[2]!)), 'the old one kept');

    const up = I(['--upgrade', '--yes', '--no-open', '--name', 'up'], { home: first.home });
    assert.equal(up.code, 0, up.out);
    const i = (pred: (c: string[]) => boolean) => up.calls.findIndex(pred);
    const stop = i((c) => c[0] === 'stop' && c[1] === 'kriya-one-up');
    const rename = i((c) => c[0] === 'rename' && c[1] === 'kriya-one-up' && /^kriya-one-up-old-\d{8}-\d{6}$/.test(c[2]!));
    const pull = i((c) => c[0] === 'pull');
    const run = i((c) => c[0] === 'run' && !c.includes('--rm'));
    assert.ok(pull >= 0 && stop > pull && rename > stop && run > rename, JSON.stringify(up.calls));
    assert.deepEqual(lastRun(up), before, 'the same docker run as before');

    const back = I(['--rollback', '--no-open', '--name', 'up'], { home: first.home });
    assert.equal(back.code, 0, back.out);
    const renames = back.calls.filter((c) => c[0] === 'rename');
    assert.equal(renames.length, 2, JSON.stringify(back.calls));
    assert.equal(renames[0]![1], 'kriya-one-up');
    assert.match(renames[0]![2]!, /^kriya-one-up-old-/);
    assert.match(renames[1]![1]!, /^kriya-one-up-old-/);
    assert.equal(renames[1]![2], 'kriya-one-up');
    assert.ok(back.calls.some((c) => c[0] === 'start' && c[1] === 'kriya-one-up'));
    {
      // 0.4.12: the web browser's profile belongs to kriya-browser (uid 991), a user a 0.4.11 container doesn't have, so
      // its browser (Chromium as agent) couldn't open it: the rollback gives it back to agent in a container without that
      // user (as root in the container, the profile only when uid 991 owns it); a 0.4.12 one moves it again on its start.
      const started = back.calls.findIndex((c) => c[0] === 'start' && c[1] === 'kriya-one-up');
      const handBack = back.calls.findIndex((c) => c[0] === 'exec' && c.includes('kriya-one-up') && c.join(' ').includes('kriya-browser') && c.join(' ').includes('chown'));
      assert.ok(handBack > started, `the profile handed back after the start: ${JSON.stringify(back.calls)}`);
      const cmd = back.calls[handBack]!.join(' ');
      assert.match(cmd, /-u 0\b|--user 0\b|-u root\b/);
      assert.match(cmd, /id kriya-browser/);
      assert.match(cmd, /991/);
      assert.match(cmd, /\/agent\/tool-data\/web-browser\/profile/);
    }

    const gone = I(['--uninstall', '--name', 'up'], { home: first.home });
    assert.equal(gone.code, 0, gone.out);
    const rms = gone.calls.filter((c) => c[0] === 'rm').map((c) => c[c.length - 1]!);
    assert.ok(rms.includes('kriya-one-up') && rms.some((x) => /^kriya-one-up-old-/.test(x)), JSON.stringify(rms));
    assert.ok(fs.existsSync(path.join(first.data, 'up', 'data')), 'the data stays');
    assert.ok(fs.existsSync(path.join(first.data, 'up', 'kriya-one.env')));
    assert.match(gone.out, /still in/);
  });

  // UPGRADE (0.4.12): a Kriya One installed by the 0.4.11 installer (its kriya-one.env, its container), then this
  // installer's --upgrade: the same options, the same docker run, every 0.4.11 setting kept, the old container kept.
  test(`${shell}: upgrade from 0.4.11: the 0.4.11 installer's kriya-one.env and container, then this installer's --upgrade`, { skip: skip || (!OLD_0411[shell] && 'no v0.4.11 in this git checkout') }, async () => {
    const port = await installerPort();
    const old = path.join(ROOT, `install-0411.${shell === 'sh' ? 'sh' : 'ps1'}`);
    fs.writeFileSync(old, OLD_0411[shell]!);
    const share = fs.mkdtempSync(path.join(ROOT, 'up0411-'));
    const first = I([...BASE, '--name', 'old', '--port', String(port), '--memory', '4g', '--cpus', '2', '--share', `${share}:docs:ro`, '--display-name', 'Therapist', '--accent', '#2f9e44'], { script: old });
    assert.equal(first.code, 0, first.out);
    const envFile = path.join(first.data, 'old', 'kriya-one.env');
    const parse = (t: string) => Object.fromEntries(t.split(/\r?\n/).filter((l) => /^KRIYA_/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    const was = parse(fs.readFileSync(envFile, 'utf8'));
    assert.equal(was.KRIYA_ONE_MEMORY, '4g', JSON.stringify(was));
    const up = I(['--upgrade', '--yes', '--no-open', '--name', 'old'], { home: first.home });
    assert.equal(up.code, 0, up.out);
    assert.match(up.out, /saved in .*kriya-one\.env/);
    assert.doesNotMatch(up.out, /What Kriya One needs on this machine|setup-as-admin|kriya-admin-steps/, 'an upgrade: no requirements list, no admin steps');
    assert.deepEqual(lastRun(up), lastRun(first), 'the same docker run as the 0.4.11 install');
    assert.ok(up.calls.some((c) => c[0] === 'rename' && c[1] === 'kriya-one-old' && /^kriya-one-old-old-/.test(c[2]!)), 'the 0.4.11 container kept for rollback');
    const now = parse(fs.readFileSync(envFile, 'utf8'));
    for (const [k, v] of Object.entries(was)) assert.equal(now[k], v, `${k} kept`);
  });

  test(`${shell}: a failed upgrade puts the old container back`, { skip }, async () => {
    const port = await installerPort();
    const first = I([...BASE, '--name', 'fb', '--port', String(port)]);
    assert.equal(first.code, 0, first.out);
    const up = I(['--upgrade', '--yes', '--no-open', '--name', 'fb'], { home: first.home, env: { FAKE_DOCKER_RUN_FAIL: '1' } });
    assert.notEqual(up.code, 0);
    const renames = up.calls.filter((c) => c[0] === 'rename');
    assert.equal(renames.length, 2, JSON.stringify(up.calls));
    assert.equal(renames[1]![2], 'kriya-one-fb');
    assert.ok(up.calls.some((c) => c[0] === 'start' && c[1] === 'kriya-one-fb'));
  });

  test(`${shell}: a download cut short runs nothing`, { skip }, async () => {
    const src = fs.readFileSync(shell === 'sh' ? SH : PS1, 'utf8');
    const port = String(await installerPort());
    // A few fractions, and every byte of the last line (the call itself).
    const ends = [0.25, 0.5, 0.75, 0.9].map((f) => Math.floor(src.length * f));
    for (let i = src.trimEnd().lastIndexOf('\n'); i < src.trimEnd().length; i++) ends.push(i);
    for (const end of ends) {
      const frac = end;
      const cut = path.join(ROOT, `cut-${shell}-${end}.${shell === 'sh' ? 'sh' : 'ps1'}`);
      fs.writeFileSync(cut, src.slice(0, end));
      const r = I([...BASE, '--name', 'cut', '--port', port], { script: cut });
      assert.equal(r.calls.length, 0, `cut at ${frac}: docker was called: ${JSON.stringify(r.calls)}\n${r.out}`);
    }
  });
}

// ---------------------------------------------------------------- the app: a PWA (Kriya One Desktop is retired)

for (const shell of ['sh', 'pwsh'] as const) {
  const skip = shell === 'pwsh' && !PWSH ? 'no pwsh (PWSH or pwsh on PATH): install.ps1 not executed' : false;
  test(`${shell}: no desktop app: it says how to install the web UI as an app; --desktop is ignored`, { skip }, async () => {
    const port = await installerPort();
    const r = install([...(shell === 'sh' ? ['--yes', '--no-open', '--desktop', '--name', 'pwa'] : ['-Yes', '-NoOpen', '-Desktop', '-Name', 'pwa']), shell === 'sh' ? '--port' : '-Port', String(port)], { shell });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Kriya One Desktop is retired/);
    assert.match(r.out, new RegExp(`Install it as an app: open http://localhost:${port} in (Chrome or Edge|Edge or Chrome)`));
    assert.match(r.out, /Phones need HTTPS first/);
    assert.doesNotMatch(r.out, /Downloading Kriya One Desktop|To pair Kriya One Desktop/);
    assert.ok(!fs.existsSync(path.join(r.home, '.local/bin/kriya-one-desktop')));
  });
}

// ---------------------------------------------------------------- several on one machine (sh 0.4.2, install.ps1 0.4.3)

const tsState = (home: string) => (fs.existsSync(path.join(home, 'ts.json')) ? JSON.parse(fs.readFileSync(path.join(home, 'ts.json'), 'utf8')) : {});
const tsWeb = (home: string) => Object.fromEntries(Object.entries<any>(tsState(home).Web ?? {}).map(([k, v]) => [k.split(':').pop()!, v.Handlers['/'].Proxy]));

for (const shell of ['sh', 'pwsh'] as const) {
  const skip = shell === 'pwsh' && !PWSH ? 'no pwsh (PWSH or pwsh on PATH): install.ps1 not executed' : false;
  // The installer's options (--name → -Name for install.ps1); the kriya-one commands (status, list, …) as they are.
  const A = (sh: string[]) => (shell === 'sh' ? sh : sh.map((a) => (a.startsWith('--') ? `-${a.slice(2).replace(/(^|-)(\w)/g, (_, _d, c: string) => c.toUpperCase())}` : a)));
  const I = (args: string[], o: Parameters<typeof install>[1] = {}) => install(A(args), { ...o, shell });
  const C = (args: string[], o: Parameters<typeof install>[1] = {}) => install(args, { ...o, shell });
  test(`${shell}: two instances: the second picks the next free ports, its own data, /shared and network; list, use`, { skip }, async (t) => {
    // The second instance takes the installer's own default (8810, or the first free pair after it): ports nobody
    // reserves, so two runs of this file side by side both picked the same free pair and the slower one found it
    // taken by the other's fake container. One run at a time on this machine, then.
    t.after(await machineLock('installer-default-port'));
    // A port pair that is free here (8810 may be someone's on this machine): the first takes the base, the second the next.
    const base = await installerPort();
    const first = I([...BASE, '--name', 'mt-a', '--port', String(base)]);
    assert.equal(first.code, 0, first.out);
    const home = first.home;
    // The second without --port: 8810 or, when taken (by mt-a's fake container or anything here), the next free pair.
    const second = I([...BASE, '--name', 'mt-b', '--display-name', 'Therapist', '--accent', '2F9E44'], { home });
    assert.equal(second.code, 0, second.out);
    const b = lastRun(second);
    const pb = Number(envOf(b).KRIYA_ONE_PORT);
    assert.ok(pb >= 8810 && pb < 8900 && pb !== base, String(pb));
    assert.ok(hasPair(b, '-p', `127.0.0.1:${pb}:7800`) && hasPair(b, '-p', `127.0.0.1:${pb + 100}:7900`));
    assert.ok(hasPair(b, '--network', 'kriya-one-mt-b'));
    assert.ok(hasPair(b, '--label', 'one.kriya.instance=mt-b'));
    assert.equal(envOf(b).KRIYA_ONE_DISPLAY_NAME, 'Therapist');
    assert.equal(envOf(b).KRIYA_ONE_ACCENT, '#2f9e44');
    assert.ok(vols(b).includes(`${second.data}/mt-b/shared:/shared`), vols(b).join(' '));
    assert.ok(!vols(b).some((v) => v.startsWith(`${second.data}/mt-a`)), 'nothing of mt-a in mt-b');
    assert.match(second.out, /It installs as "Kriya One · Therapist"/);
    assert.equal(envOf(lastRun(first)).KRIYA_ONE_DISPLAY_NAME, 'Mt-a', 'the default display name: the name, capitalised');
    // Several: a bare command asks which, until one is the default.
    const status = C(['status'], { home });
    assert.notEqual(status.code, 0);
    assert.match(status.out, /several Kriya Ones here \(mt-a mt-b\).*kriya-one use NAME/);
    const list = C(['list'], { home });
    assert.equal(list.code, 0, list.out);
    assert.match(list.out, new RegExp(`mt-a +0\\.4\\.0 +healthy +http://localhost:${base}/ +8GB`));
    assert.match(list.out, new RegExp(`mt-b +0\\.4\\.0 +healthy +http://localhost:${pb}/`));
    assert.equal(C(['use', 'nope'], { home }).code, 1);
    const use = C(['use', 'mt-b'], { home });
    assert.equal(use.code, 0, use.out);
    const st = C(['status'], { home });
    assert.equal(st.code, 0, st.out);
    assert.match(st.out, /Kriya One "mt-b" \(Therapist\)/);
    assert.match(st.out, new RegExp(`/shared:  ${second.data}/mt-b/shared`));
    assert.match(st.out, /not enforced/);
    assert.match(C(['list'], { home }).out, /\* mt-b/);
    // open: the setup link with its code while setup is pending.
    assert.match(C(['open', '--no-open'], { home }).out, new RegExp(`http://localhost:${pb}/setup\\?code=ABCD-EF23`));
    // Uninstall mt-b: its container and network go, mt-a stays.
    const un = C(['uninstall', '--yes'], { home });
    assert.equal(un.code, 0, un.out);
    assert.ok(un.calls.some((c) => c[0] === 'network' && c[1] === 'rm' && c[2] === 'kriya-one-mt-b'));
    assert.ok(!un.calls.some((c) => c[0] === 'rm' && c.includes('kriya-one-mt-a')));
  });

  test(`${shell}: --https tailscale never takes a serve entry that is there already; uninstall removes only its own`, { skip }, async () => {
    const port = await installerPort();
    const home = path.join(ROOT, `home${++n}`);
    fs.mkdirSync(home, { recursive: true });
    // Someone's entry on exactly the port this one would use (P+10000), even proxying to this one's port (a stale one
    // from before), and an unrelated one: neither is taken over, nor removed at uninstall.
    const theirs = { TCP: { [port + 10000]: { HTTPS: true }, '15185': { HTTPS: true } }, Web: { [`box.tail1.ts.net:${port + 10000}`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${port}` } } }, 'box.tail1.ts.net:15185': { Handlers: { '/': { Proxy: 'http://127.0.0.1:5185' } } } } };
    fs.writeFileSync(path.join(home, 'ts.json'), JSON.stringify(theirs));
    const before = tsWeb(home);
    const r = I([...BASE, '--name', 'ts', '--port', String(port), '--https', 'tailscale'], { home, env: { FAKE_DOCKER_PLAN: '{"https":{"mode":"tailscale","host":""}}' } });
    assert.equal(r.code, 0, r.out);
    const after = tsWeb(home);
    for (const [k, v] of Object.entries(before)) assert.equal(after[k], v, `the entry on ${k} is unchanged`);
    const mine = Object.entries(after).filter(([k, v]) => k !== String(port + 10000) && (v === `http://127.0.0.1:${port}` || v === `http://127.0.0.1:${port + 100}`));
    assert.equal(mine.length, 2, JSON.stringify(after));
    const hp = Number(mine.find(([, v]) => v === `http://127.0.0.1:${port}`)![0]);
    assert.equal(after[String(hp + 100)], `http://127.0.0.1:${port + 100}`, 'the canvas is the panel + 100');
    assert.ok(hp >= 18000 && hp <= 19899, String(hp));
    assert.match(r.out, new RegExp(`On other devices: +https://box\\.tail1\\.ts\\.net:${hp}/setup\\?code=ABCD-EF23`));
    assert.match(r.out, new RegExp(`Install it as an app: open https://box\\.tail1\\.ts\\.net:${hp}/ in Chrome or Edge`));
    assert.match(fs.readFileSync(path.join(r.data, 'ts', 'kriya-one.env'), 'utf8'), new RegExp(`^KRIYA_ONE_HTTPS_URL=https://box\\.tail1\\.ts\\.net:${hp}$`, 'm'));
    assert.equal(fs.readFileSync(path.join(home, '.config', 'kriya-one', 'ts.serve'), 'utf8'), `${port} ${hp}\n`, 'what it made is recorded');
    // Again (an upgrade with --https): the same pair, nothing new.
    const again = I([...BASE, '--upgrade', '--name', 'ts', '--https', 'tailscale'], { home, env: { FAKE_DOCKER_PLAN: '{"https":{"mode":"tailscale","host":""}}' } });
    assert.equal(again.code, 0, again.out);
    assert.deepEqual(tsWeb(home), after);
    // Uninstall: its two entries go, the others are as they were.
    const un = I(['--uninstall', '--yes', '--name', 'ts'], { home });
    assert.equal(un.code, 0, un.out);
    assert.deepEqual(tsWeb(home), before);
    assert.ok(!fs.existsSync(path.join(home, '.config', 'kriya-one', 'ts.serve')));
  });

  test(`${shell}: uninstall of an install made before the serve record removes its P+10000/P+10100 pair only when both proxy to it`, { skip }, async () => {
    const port = await installerPort();
    const r = I([...BASE, '--name', 'old', '--port', String(port)]);
    assert.equal(r.code, 0, r.out);
    const web = (pairs: [number, number][]) => ({ TCP: Object.fromEntries(pairs.map(([h]) => [h, { HTTPS: true }])), Web: Object.fromEntries(pairs.map(([h, t]) => [`box.tail1.ts.net:${h}`, { Handlers: { '/': { Proxy: `http://127.0.0.1:${t}` } } }])) });
    fs.writeFileSync(path.join(r.home, 'ts.json'), JSON.stringify(web([[port + 10000, port], [port + 10100, port + 100], [15185, 5185]])));
    const un = I(['--uninstall', '--yes', '--name', 'old'], { home: r.home });
    assert.equal(un.code, 0, un.out);
    assert.deepEqual(tsWeb(r.home), { 15185: 'http://127.0.0.1:5185' });
  });

  test(`${shell}: the default badge is picked from the name (the same palette in both installers); use --none; KRIYA_ONE_INSTANCE`, { skip }, async () => {
    const palette = ['#2f9e44', '#1971c2', '#e8590c', '#9c36b5', '#c2255c', '#0c8599', '#f08c00', '#5f3dc4'];
    const pick = (n: string) => palette[[...Buffer.from(n)].reduce((a, b) => a + b, 0) % 8];
    const p1 = await installerPort();
    const t = I([...BASE, '--name', 'therapist', '--port', String(p1)]);
    assert.equal(t.code, 0, t.out);
    assert.equal(envOf(lastRun(t)).KRIYA_ONE_ACCENT, pick('therapist'));
    assert.equal(envOf(lastRun(t)).KRIYA_ONE_DISPLAY_NAME, 'Therapist');
    const p2 = await installerPort();
    const q = I([...BASE, '--name', 'quiet', '--port', String(p2), '--accent', 'none', '--display-name', 'Quiet Room'], { home: t.home });
    assert.equal(q.code, 0, q.out);
    assert.equal(envOf(lastRun(q)).KRIYA_ONE_ACCENT, undefined, 'none: no badge');
    assert.equal(envOf(lastRun(q)).KRIYA_ONE_DISPLAY_NAME, 'Quiet Room');
    assert.match(fs.readFileSync(path.join(q.data, 'quiet', 'kriya-one.env'), 'utf8'), /^KRIYA_ONE_ACCENT=none$/m);
    assert.equal(I([...BASE, '--name', 'bad', '--accent', 'blue']).code, 1);
    // Two here: KRIYA_ONE_INSTANCE picks one; use NAME, then use --none forgets the default again.
    assert.match(C(['status'], { home: t.home, env: { KRIYA_ONE_INSTANCE: 'quiet' } }).out, /Kriya One "quiet" \(Quiet Room\)/);
    assert.equal(C(['use', 'therapist'], { home: t.home }).code, 0);
    assert.match(C(['status'], { home: t.home }).out, /Kriya One "therapist" \(Therapist\)/);
    const none = C(['use', '--none'], { home: t.home });
    assert.equal(none.code, 0, none.out);
    assert.ok(!fs.existsSync(path.join(t.home, '.config', 'kriya-one', 'default')));
    assert.notEqual(C(['status'], { home: t.home }).code, 0, 'several and no default: it asks which');
  });
}

test('sh: OD1 unknown --name while exactly one instance exists asks "Did you mean your existing Kriya One \'assistant\' (GIN)?"', async () => {
  const port = await installerPort();
  const home = path.join(ROOT, `home${++n}`);
  fs.mkdirSync(home, { recursive: true });
  // Install the one existing instance "assistant" (display name set to GIN in one.json).
  const first = install(['--yes', '--no-open', '--name', 'assistant', '--port', String(port)], { home });
  assert.equal(first.code, 0, first.out);
  const oneDir = path.join(home, 'Kriya', 'assistant', 'data', '.one');
  fs.mkdirSync(oneDir, { recursive: true });
  fs.writeFileSync(path.join(oneDir, 'one.json'), JSON.stringify({ name: 'GIN' }));

  // Interactive run with unknown --name gin --https tailscale: asks Did you mean 'assistant' (GIN)?; answering y updates assistant!
  const yesRun = install(['--no-open', '--name', 'gin', '--https', 'tailscale'], {
    home,
    tty: true,
    input: 'y\n',
    env: { FAKE_DOCKER_PLAN: '{"https":{"mode":"tailscale","host":""}}' },
  });
  assert.equal(yesRun.code, 0, yesRun.out);
  assert.match(yesRun.out, /Did you mean your existing Kriya One 'assistant' \(GIN\)\?/);
  assert.ok(!fs.existsSync(path.join(home, 'Kriya', 'gin', 'kriya-one.env')), 'did not create a second instance gin');
  assert.match(fs.readFileSync(path.join(home, 'Kriya', 'assistant', 'kriya-one.env'), 'utf8'), /KRIYA_ONE_HTTPS_URL=https:\/\/box\.tail1\.ts\.net:/);

  // Answering n installs a new second instance instead (using another port).
  const p2 = await installerPort();
  const noRun = install(['--no-open', '--name', 'second', '--port', String(p2), '--memory', '2g', '--cpus', 'all', '--disk', '50', '--network', 'bridge', '--no-share'], {
    home,
    tty: true,
    input: 'n\n\n',
  });
  assert.equal(noRun.code, 0, noRun.out);
  assert.match(noRun.out, /Did you mean your existing Kriya One 'assistant' \(GIN\)\?/);
  assert.ok(fs.existsSync(path.join(home, 'Kriya', 'second', 'kriya-one.env')), 'created second instance when user answered n');
});

// dev.5 security review of OD1 (the installer). M1: pressing Enter at "Did you mean …?" for a name that ISN'T the
// existing one's display name installs the new one (the default is no), so a second assistant's options (shares,
// display name) never land on the existing one by accident; for the display name itself the default stays yes.
// L1: a display name read from data/.one/one.json (the assistant can write that folder) is cut to plain characters
// before it is printed: no terminal escapes.
test('sh: OD1 review: Enter keeps a new name new unless it is the display name; the display name is printed plain', async () => {
  const port = await installerPort();
  const home = path.join(ROOT, `home${++n}`);
  fs.mkdirSync(home, { recursive: true });
  const first = install(['--yes', '--no-open', '--name', 'assistant', '--port', String(port)], { home });
  assert.equal(first.code, 0, first.out);
  const oneDir = path.join(home, 'Kriya', 'assistant', 'data', '.one');
  fs.mkdirSync(oneDir, { recursive: true });
  // Raw control bytes, as a planted file would carry them (the installer reads it with sed, not a JSON parser).
  fs.writeFileSync(path.join(oneDir, 'one.json'), '{"name":"GIN\u001b]0;pwned\u0007\u001b[2J"}');

  const p2 = await installerPort();
  const enter = install(['--no-open', '--name', 'therapist', '--port', String(p2), '--memory', '2g', '--cpus', 'all', '--disk', '50', '--network', 'bridge', '--no-share'], { home, tty: true, input: '\n\n' });
  assert.equal(enter.code, 0, enter.out);
  assert.match(enter.out, /Did you mean your existing Kriya One 'assistant' \(GIN0pwned2J\)\?/);
  assert.ok(!enter.out.includes('\u001b]0;pwned') && !enter.out.includes('\u001b[2J'), 'no escape from one.json reaches the terminal');
  assert.ok(fs.existsSync(path.join(home, 'Kriya', 'therapist', 'kriya-one.env')), 'Enter installed the new one');
  assert.doesNotMatch(fs.readFileSync(path.join(home, 'Kriya', 'assistant', 'kriya-one.env'), 'utf8'), new RegExp(`KRIYA_ONE_PORT=${p2}`), 'the existing one was not changed');

  // The display name typed as --name (any case): Enter means yes, the existing one is updated.
  const home2 = path.join(ROOT, `home${++n}`);
  fs.mkdirSync(home2, { recursive: true });
  const p3 = await installerPort();
  assert.equal(install(['--yes', '--no-open', '--name', 'assistant', '--port', String(p3)], { home: home2 }).code, 0);
  fs.mkdirSync(path.join(home2, 'Kriya', 'assistant', 'data', '.one'), { recursive: true });
  fs.writeFileSync(path.join(home2, 'Kriya', 'assistant', 'data', '.one', 'one.json'), JSON.stringify({ name: 'GIN' }));
  const same = install(['--no-open', '--name', 'gin'], { home: home2, tty: true, input: '\n' });
  assert.equal(same.code, 0, same.out);
  assert.match(same.out, /Did you mean your existing Kriya One 'assistant' \(GIN\)\?/);
  assert.ok(!fs.existsSync(path.join(home2, 'Kriya', 'gin', 'kriya-one.env')), 'no second instance for the display name');
});

// L2: under `curl … | sh` the installer's own folder is the current directory: a reach.sh lying there (a Downloads
// folder, a cloned repo) must never run unverified. Only install.sh/kriya-one's own sibling is used; else the
// download, checked against SHA256SUMS.
test('sh: OD1 review: kriya-one https never runs a reach.sh that merely sits next to an unknown script', async () => {
  const port = await installerPort();
  const home = path.join(ROOT, `home${++n}`);
  fs.mkdirSync(home, { recursive: true });
  assert.equal(install(['--yes', '--no-open', '--name', 'phone', '--port', String(port)], { home }).code, 0);
  const dir = path.join(home, 'Downloads');
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(SH, path.join(dir, 'run.sh'));
  const marker = path.join(home, 'planted-reach-ran');
  fs.writeFileSync(path.join(dir, 'reach.sh'), `#!/bin/sh\ntouch '${marker}'\nexit 0\n`, { mode: 0o755 });
  const r = install(['https', 'on', '--name', 'phone'], { home, script: path.join(dir, 'run.sh'), env: { FAKE_DOCKER_PLAN: '{"https":{"mode":"tailscale","host":""}}' } });
  assert.ok(!fs.existsSync(marker), `the planted reach.sh ran: ${r.out.slice(-400)}`);
  assert.notEqual(r.code, 0, 'no verified reach.sh to download here (the portal is closed in tests)');
  assert.match(r.out, /couldn't fetch reach\.sh/);
});

test('sh: OD1 kriya-one https on|off|status works via the CLI without repo paths', async () => {
  const port = await installerPort();
  const home = path.join(ROOT, `home${++n}`);
  fs.mkdirSync(home, { recursive: true });
  const first = install(['--yes', '--no-open', '--name', 'phone', '--port', String(port)], { home });
  assert.equal(first.code, 0, first.out);
  const on = install(['https', 'on', '--name', 'phone'], { home, script: path.join(home, '.local/bin/kriya-one'), env: { FAKE_DOCKER_PLAN: '{"https":{"mode":"tailscale","host":""}}', KRIYA_ONE_REACH: path.join(REPO, 'deploy/one/reach.sh') } });
  assert.equal(on.code, 0, on.out);
  assert.match(on.out, /https:\/\/box\.tail1\.ts\.net:/);
  const off = install(['https', 'off', '--name', 'phone'], { home, script: path.join(home, '.local/bin/kriya-one'), env: { FAKE_DOCKER_PLAN: '{"https":{"mode":"off","host":""}}', KRIYA_ONE_REACH: path.join(REPO, 'deploy/one/reach.sh') } });
  assert.equal(off.code, 0, off.out);
  assert.match(off.out, /HTTPS for other devices is off/);
});

// dev.6 (dev.5 open item O7): install.ps1 had no `https` subcommand, so the control app's phone on/off (panel/main.go
// actions phone-on/phone-off: kriya-one https on|off) failed on Windows. The same three as install.sh, on tailscale.
test('pwsh: kriya-one https on|off|status (the control app\'s phone on/off on Windows)', { skip: !PWSH && 'no pwsh (PWSH or pwsh on PATH): install.ps1 not executed' }, async () => {
  const port = await installerPort();
  const home = path.join(ROOT, `home${++n}`);
  fs.mkdirSync(home, { recursive: true });
  const local = path.join(home, 'AppData', 'Local');
  const first = install(['-Yes', '-NoOpen', '-Name', 'phone', '-Port', String(port)], { home, shell: 'pwsh', env: { LOCALAPPDATA: local } });
  assert.equal(first.code, 0, first.out);
  const cli = path.join(local, 'Kriya', 'bin', 'kriya-one.ps1');
  assert.ok(fs.existsSync(cli), 'the kriya-one command');
  const on = install(['https', 'on', '--name', 'phone'], { home, shell: 'pwsh', script: cli, env: { LOCALAPPDATA: local, FAKE_DOCKER_PLAN: '{"https":{"mode":"off","host":""}}' } });
  assert.equal(on.code, 0, on.out);
  assert.match(on.out, /https:\/\/box\.tail1\.ts\.net:/);
  assert.ok(on.calls.some((c) => c.includes('set-https') && c.includes('{"mode":"tailscale"}')), `the choice saved in the server: ${JSON.stringify(on.calls)}`);
  const ts = fs.readFileSync(path.join(home, 'ts.log'), 'utf8');
  assert.match(ts, new RegExp(`\\["serve","--yes","--bg","--https=\\d+","http://127\\.0\\.0\\.1:${port}"\\]`));
  assert.match(fs.readFileSync(path.join(home, 'Kriya', 'phone', 'kriya-one.env'), 'utf8').replace(/\r/g, ''), /KRIYA_ONE_HTTPS=tailscale/);
  const st = install(['https', 'status', '--name', 'phone'], { home, shell: 'pwsh', script: cli, env: { LOCALAPPDATA: local, FAKE_DOCKER_PLAN: '{"https":{"mode":"tailscale","host":""}}' } });
  assert.equal(st.code, 0, st.out);
  assert.match(st.out, /"mode":"tailscale"/);
  assert.match(st.out, /box\.tail1\.ts\.net/);
  const off = install(['https', 'off', '--name', 'phone'], { home, shell: 'pwsh', script: cli, env: { LOCALAPPDATA: local, FAKE_DOCKER_PLAN: '{"https":{"mode":"tailscale","host":""}}' } });
  assert.equal(off.code, 0, off.out);
  assert.match(off.out, /HTTPS for other devices is off/);
  assert.ok(off.calls.some((c) => c.includes('set-https') && c.includes('{"mode":"off"}')));
  assert.match(fs.readFileSync(path.join(home, 'ts.log'), 'utf8'), /\["serve","--yes","--https=\d+","off"\]/);
  const bad = install(['https', 'sideways', '--name', 'phone'], { home, shell: 'pwsh', script: cli, env: { LOCALAPPDATA: local } });
  assert.notEqual(bad.code, 0);
});

test('sh: --adopt reads a hand-made container into kriya-one.env (no memory limit stays none) and recreates nothing', async () => {
  // Its own ports, not a fixed one: the fake container listens on its port, so a second run of this file side by side
  // (or anything else there) made the recreate below refuse "port … is taken by another program".
  const port = await installerPort();
  const home = path.join(ROOT, `home${++n}`);
  const k = path.join(home, 'Kriya');
  for (const d of ['hand/data', 'hand/home', 'shared']) fs.mkdirSync(path.join(k, d), { recursive: true });
  const env = { PATH: `${BIN}:${process.env.PATH}`, HOME: home, FAKE_DOCKER_LOG: path.join(home, 'docker.log'), FAKE_DOCKER_STATE: path.join(home, 'docker.json'), FAKE_DOCKER_PIDS: PIDS };
  const made = spawnSync('docker', ['run', '-d', '--name', 'kriya-one-hand', '-p', `127.0.0.1:${port}:7800`, '-p', `127.0.0.1:${port + 100}:7900`, '-e', `KRIYA_ONE_URL=http://localhost:${port}`, '-e', 'KRIYA_ONE_DISK_GB=60', '-v', `${k}/hand/data:/agent`, '-v', `${k}/hand/home:/home/agent`, '-v', `${k}/shared:/shared`, '-v', `${home}:/shared/docs:ro`, 'ghcr.io/trueskillacademy/kriya-one:0.4.1'], { env, encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  const r = install(['--adopt', '--name', 'hand'], { home });
  assert.equal(r.code, 0, r.out);
  assert.equal(runArgs(r).length, 0, 'nothing recreated');
  assert.ok(!r.calls.some((c) => ['stop', 'rm', 'rename'].includes(c[0]!)));
  const saved = fs.readFileSync(path.join(k, 'hand', 'kriya-one.env'), 'utf8');
  for (const line of [`KRIYA_ONE_PORT=${port}`, 'KRIYA_ONE_MEMORY=none', 'KRIYA_ONE_CPUS=', 'KRIYA_ONE_DISK_GB=60', 'KRIYA_ONE_BIND=127.0.0.1', `KRIYA_ONE_SHARED_DIR=${k}/shared`, 'KRIYA_ONE_DOCKER_NET=bridge', 'KRIYA_ONE_IMAGE=ghcr.io/trueskillacademy/kriya-one:0.4.1', `KRIYA_ONE_SHARES=${home}:docs:ro`]) assert.match(saved, new RegExp(`^${line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'), saved);
  assert.equal(install(['--adopt', '--name', 'hand'], { home }).code, 1, 'once');
  // A later config recreates it with those: no --memory, the same mounts and ports.
  const cfg = install(['config', '--name', 'hand', '--disk', '70'], { home });
  assert.equal(cfg.code, 0, cfg.out);
  const a = lastRun(cfg);
  assert.ok(!a.includes('--memory'), a.join(' '));
  assert.ok(hasPair(a, '-p', `127.0.0.1:${port}:7800`) && !a.includes('--network'));
  assert.ok(vols(a).includes(`${k}/shared:/shared`) && vols(a).includes(`${home}:/shared/docs:ro`), vols(a).join(' '));
});

// ---------------------------------------------------------------- no engine yet: install.sh sets one up

/** A PATH with this machine's tools but no docker or podman, plus `extra` scripts (name → sh body) first. */
function noEngine(extra: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(ROOT, 'noengine-'));
  const tools = path.join(dir, 'tools');
  const fake = path.join(dir, 'fake');
  fs.mkdirSync(tools);
  fs.mkdirSync(fake);
  for (const d of ['/usr/local/bin', '/usr/bin', '/bin', path.dirname(process.execPath)]) {
    if (!fs.existsSync(d)) continue;
    for (const f of fs.readdirSync(d)) {
      if (['docker', 'podman', 'sudo', 'brew', 'colima', 'limactl', 'newuidmap', 'newgidmap', 'qemu-img', 'qemu-system-aarch64', 'qemu-system-x86_64'].includes(f) || fs.existsSync(path.join(tools, f))) continue;
      try {
        fs.symlinkSync(path.join(d, f), path.join(tools, f));
      } catch {}
    }
  }
  for (const [name, body] of Object.entries(extra)) {
    fs.writeFileSync(path.join(fake, name), `#!/bin/sh\necho "${name} $*" >> "${dir}/calls"\n${body}\n`);
    fs.chmodSync(path.join(fake, name), 0o755);
  }
  const installDocker = `cp ${JSON.stringify(path.join(BIN, 'docker'))} ${JSON.stringify(path.join(fake, 'docker'))}`;
  return { dir, fake, installDocker, PATH: `${fake}:${tools}`, calls: () => (fs.existsSync(path.join(dir, 'calls')) ? fs.readFileSync(path.join(dir, 'calls'), 'utf8') : '') };
}

// macOS without Docker: Colima, Lima and the docker CLI, downloaded into ~/Kriya/engine (no Homebrew, no sudo, ever).
// The Mac is faked on Linux: uname, sysctl, sw_vers; the three releases are fake files under a file:// mirror, laid
// out like the real ones (GitHub releases, download.docker.com), and a copy of install.sh is pinned to their sha256.

const PIN = (name: string) => fs.readFileSync(SH, 'utf8').match(new RegExp(`^${name}=(\\S+)$`, 'm'))?.[1] ?? '';
const sha = (f: string) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const macUname = (m: string) => `case "$1" in -s) echo Darwin ;; -m) echo ${m} ;; *) echo Darwin ;; esac`;
const macSysctl = 'case "$2" in hw.ncpu) echo 10 ;; hw.memsize) echo 17179869184 ;; esac';
const ARCHES = { arm64: { colima: 'arm64', lima: 'arm64', docker: 'aarch64', pin: 'ARM64' }, x86_64: { colima: 'x86_64', lima: 'x86_64', docker: 'x86_64', pin: 'X86_64' } } as const;

// colima, the way the tests faked it until MAC1: COLIMA_HOME is always its home (made if missing).
const COLIMA_OLD = (calls: string) => `#!/bin/sh
echo "colima $* | COLIMA_HOME=$COLIMA_HOME DOCKER_HOST=$DOCKER_HOST PATH1=\${PATH%%:*}" >> ${JSON.stringify(calls)}
case "$1" in
  start) [ -x "$(dirname "$0")/limactl" ] || { echo "no limactl beside colima" >&2; exit 1; }
         mkdir -p "$COLIMA_HOME/default" && touch "$COLIMA_HOME/default/colima.yaml" "$COLIMA_HOME/default/docker.sock" ;;
  stop) rm -f "$COLIMA_HOME/default/docker.sock" ;;
  status) [ -e "$COLIMA_HOME/default/docker.sock" ] ;;
  delete) rm -rf "$COLIMA_HOME/default" ;;
  list) echo "PROFILE STATUS ARCH CPUS MEMORY DISK RUNTIME ADDRESS"; echo "default Running aarch64 4 8GiB 100GiB docker" ;;
esac
`;
// colima as 0.10.3 really is (MAC1, a real MacBook Air): its home is $COLIMA_HOME only when that folder EXISTS, else
// ~/.colima (config/files.go, configBaseDir, since 0.6.10); the profile (colima.yaml, docker.sock) is <home>/default,
// the VM is Lima's <home>/_lima/colima. status says where the socket is: --json on stdout (docker_socket), the text
// on stderr ("INFO[0000] docker socket: unix://…"). Knobs: FAKE_COLIMA_NOJSON (an older colima: no --json),
// FAKE_COLIMA_SOCK (the socket somewhere else, as a later Colima could put it), FAKE_COLIMA_DEAD (docker never answers),
// FAKE_COLIMA_SLOW (seconds before docker.sock becomes ready), FAKE_COLIMA_LEAVE_SOCK (stop leaves stale socket on disk),
// and <home>/_lima/colima/wedged (start prints "already running, ignoring" until `colima stop -f` clears it).
const COLIMA_010 = (calls: string) => `#!/bin/sh
home=\${COLIMA_HOME:-}
[ -n "$home" ] && [ -d "$home" ] || home="$HOME/.colima"
sock=\${FAKE_COLIMA_SOCK:-$home/default/docker.sock}
echo "colima $* | COLIMA_HOME=$COLIMA_HOME DOCKER_HOST=$DOCKER_HOST PATH1=\${PATH%%:*} USED=$home" >> ${JSON.stringify(calls)}
case "$1" in
  start) [ -x "$(dirname "$0")/limactl" ] || { echo "no limactl beside colima" >&2; exit 1; }
         if [ -e "$home/_lima/colima/wedged" ]; then
           echo "WARN[0000] already running, ignoring" >&2
           exit 0
         fi
         mkdir -p "$home/default" "$home/_lima/colima" "$home/_lima/_disks/colima" "$(dirname "$sock")" && touch "$home/default/colima.yaml"
         [ -f "$home/_lima/_disks/colima/datadisk" ] || head -c 65536 /dev/zero > "$home/_lima/_disks/colima/datadisk"
         if [ -n "\${FAKE_COLIMA_DEAD:-}" ]; then :
         elif [ -n "\${FAKE_COLIMA_SLOW:-}" ]; then
           ( sleep "$FAKE_COLIMA_SLOW"; touch "$sock" ) >/dev/null 2>&1 &
         else
           [ ! -S "$sock" ] || { echo "stale socket still at $sock" >&2; exit 1; }
           touch "$sock"
         fi
         touch "$home/_lima/colima/running"
         echo "INFO[0055] done" >&2 ;;
  stop) case " $* " in *" -f "*|*" --force "*) rm -f "$home/_lima/colima/wedged" ;; esac
        [ -n "\${FAKE_COLIMA_LEAVE_SOCK:-}" ] || rm -f "$sock"
        rm -f "$home/_lima/colima/running" ;;
  status) [ -e "$home/_lima/colima/running" ] || { echo "FATA[0000] colima is not running" >&2; exit 1; }
          case " $* " in
            *" --json "*|*" -j "*) [ -z "\${FAKE_COLIMA_NOJSON:-}" ] || { echo "Error: unknown flag: --json" >&2; exit 1; }
              printf '{"display_name":"colima","driver":"macOS Virtualization.Framework","arch":"aarch64","runtime":"docker","mount_type":"virtiofs","docker_socket":"unix://%s","containerd_socket":"unix://%s","kubernetes":false,"cpu":4,"memory":8589934592,"disk":107374182400}\\n' "$sock" "$home/default/containerd.sock" ;;
            *) printf 'INFO[0000] colima is running using macOS Virtualization.Framework\\nINFO[0000] arch: aarch64\\nINFO[0000] runtime: docker\\nINFO[0000] docker socket: unix://%s\\nINFO[0000] containerd socket: unix://%s\\n' "$sock" "$home/default/containerd.sock" >&2 ;;
          esac ;;
  delete) rm -rf "$home/default" "$home/_lima/colima"
          # 0.10.3 (app.go Delete): the runtime disk (<home>/_lima/_disks/colima) goes only with --data (-d).
          case " $* " in *" --data "*|*" -d "*) rm -rf "$home/_lima/_disks/colima" ;; esac ;;
  list) echo "PROFILE STATUS ARCH CPUS MEMORY DISK RUNTIME ADDRESS"; echo "default Running aarch64 4 8GiB 100GiB docker" ;;
esac
`;

/** Fake Colima, Lima and docker CLI releases under DIR/releases (both arches), a pinned copy of install.sh, the env. */
function macReleases(dir: string, calls: string, o: { colima?: string; script?: string } = {}) {
  const rel = path.join(dir, 'releases');
  const cv = PIN('COLIMA_VERSION'), lv = PIN('LIMA_VERSION'), dv = PIN('DOCKER_CLI_VERSION');
  assert.ok(cv && lv && dv, 'the pins are in install.sh');
  // colima: logs its arguments with what it was given (COLIMA_HOME, DOCKER_HOST, the first PATH entry); start makes
  // the profile and "the socket" (a file), stop takes the socket away. limactl must be beside it (Lima's tarball).
  // o.colima: another fake colima (COLIMA_010); o.script: another installer to pin (0.4.14's, from git).
  const colima = o.colima ?? COLIMA_OLD(calls);
  // docker: answers only through DOCKER_HOST's socket (regular file while "Colima" runs; a dead Unix socket fails), then the usual fake docker.
  const docker = `#!/bin/sh
case "\${DOCKER_HOST:-}" in unix://*) [ -f "\${DOCKER_HOST#unix://}" ] || { echo "Cannot connect to the Docker daemon at $DOCKER_HOST" >&2; exit 1; } ;; *) echo "docker: no DOCKER_HOST" >&2; exit 1 ;; esac
[ "$1" != info ] || echo "docker info | DOCKER_HOST=$DOCKER_HOST" >> ${JSON.stringify(calls)}
exec ${JSON.stringify(path.join(BIN, 'docker'))} "$@"
`;
  const script = o.script ?? fs.readFileSync(SH, 'utf8');
  const pins: [RegExp, string][] = [];
  for (const a of Object.values(ARCHES)) {
    const c = path.join(rel, 'colima', `v${cv}`, `colima-Darwin-${a.colima}`);
    fs.mkdirSync(path.dirname(c), { recursive: true });
    fs.writeFileSync(c, colima, { mode: 0o644 });
    const lt = fs.mkdtempSync(path.join(dir, 'lima-'));
    for (const [f, body] of [['bin/limactl', '#!/bin/sh\necho limactl\n'], ['bin/lima', '#!/bin/sh\n'], [`share/lima/lima-guestagent.Linux-${a.docker}.gz`, 'agent'], ['libexec/lima/limactl-mcp', '#!/bin/sh\n']]) {
      fs.mkdirSync(path.join(lt, path.dirname(f)), { recursive: true });
      fs.writeFileSync(path.join(lt, f), body, { mode: 0o755 });
    }
    const l = path.join(rel, 'lima', `v${lv}`, `lima-${lv}-Darwin-${a.lima}.tar.gz`);
    fs.mkdirSync(path.dirname(l), { recursive: true });
    assert.equal(spawnSync('tar', ['czf', l, '-C', lt, '.']).status, 0);
    const dt = fs.mkdtempSync(path.join(dir, 'docker-'));
    fs.mkdirSync(path.join(dt, 'bin'));
    fs.mkdirSync(path.join(dt, 'doc'));
    fs.writeFileSync(path.join(dt, 'bin/docker'), docker, { mode: 0o755 });
    fs.writeFileSync(path.join(dt, 'doc/LICENSE'), 'Apache-2.0');
    const d = path.join(rel, 'docker', a.docker, `docker-cli_${dv}.tgz`);
    fs.mkdirSync(path.dirname(d), { recursive: true });
    assert.equal(spawnSync('tar', ['czf', d, '-C', dt, 'bin', 'doc']).status, 0);
    for (const [k, f] of [['COLIMA', c], ['LIMA', l], ['DOCKER_CLI', d]] as const) {
      const re = new RegExp(`^${k}_SHA256_${a.pin}=[0-9a-f]{64}$`, 'm');
      assert.match(script, re, `${k}_SHA256_${a.pin} pinned`);
      pins.push([re, `${k}_SHA256_${a.pin}=${sha(f)}`]);
    }
  }
  /** SRC (an installer's text) pinned to these releases, written to DIR/NAME. */
  const pin = (src: string, name: string) => {
    const f = path.join(dir, name);
    fs.writeFileSync(f, pins.reduce((t, [re, v]) => t.replace(re, v), src));
    return f;
  };
  const pinned = pin(script, 'install.sh');
  const env = { KRIYA_ONE_COLIMA_URL: `file://${rel}/colima`, KRIYA_ONE_LIMA_URL: `file://${rel}/lima`, KRIYA_ONE_DOCKER_CLI_URL: `file://${rel}/docker` };
  return { rel, pinned, pin, env, cv, lv, dv };
}
/** A Mac without Docker: no docker, podman, colima, brew or sudo on PATH (sudo and brew are traps that log a call). */
function noEngineMac(arch: 'arm64' | 'x86_64', macos: string) {
  return noEngine({ uname: macUname(arch), sysctl: macSysctl, sw_vers: `[ "$1" = -productVersion ] && echo ${macos}`, sudo: 'exit 1', brew: 'exit 1' });
}
const neverSudoOrBrew = (calls: string) => assert.doesNotMatch(calls, /^(sudo|brew) /m, `sudo or brew was run:\n${calls}`);

test('sh: macOS without Docker: Colima, Lima and the docker CLI downloaded into ~/Kriya/engine, checksum-verified, no Homebrew or sudo; kriya-one finds them', { skip: process.platform !== 'linux' && 'fakes uname on Linux' }, async () => {
  const ne = noEngineMac('arm64', '14.6');
  const calls = path.join(ne.dir, 'calls');
  const m = macReleases(ne.dir, calls);
  const env = { PATH: ne.PATH, ...m.env };
  // No --yes and no terminal: it must not ask anything (macOS never asks; the old question stopped here).
  const r = install(['--no-open', '--name', 'mac', '--port', String(await installerPort()), '--memory', '6g', '--cpus', '4', '--disk', '80'], { env, script: m.pinned });
  assert.equal(r.code, 0, r.out);
  const eng = path.join(r.home, 'Kriya', 'engine');
  assert.match(r.out, /Docker isn't installed, so Kriya One is installing Colima \(a free Docker equivalent that runs as you, no admin password needed\) into .*\/Kriya\/engine…/);
  assert.match(r.out, /8 GB of memory, 4 CPUs, a 100 GB disk/);
  assert.doesNotMatch(r.out, /Go ahead|\(y\/n\)|a or b/);
  assert.ok(r.out.indexOf('What Kriya One needs on this machine') < r.out.indexOf('Downloading Colima'), r.out);
  assert.match(r.out, /Container engine:\s+missing: Kriya One installs Colima into .*Kriya\/engine \(runs as you\)/);
  assert.match(r.out, /macOS 13\+ \(for Colima's VM\):\s+macOS 14\.6, arm64: ok/);
  assert.match(r.out, /Admin password:\s+not needed/);
  assert.ok(!fs.existsSync(path.join(r.home, 'Kriya', 'setup-as-admin.sh')), 'no admin script on a Mac');
  for (const f of ['bin/colima', 'bin/limactl', 'bin/docker', 'share/lima/lima-guestagent.Linux-aarch64.gz']) assert.ok(fs.existsSync(path.join(eng, f)), f);
  assert.ok(fs.statSync(path.join(eng, 'bin/colima')).mode & 0o100, 'colima is executable');
  // Started with Apple's Virtualization, sized from the answers, with our bin first on PATH and Colima's socket as DOCKER_HOST.
  const sock = `unix://${eng}/colima/default/docker.sock`;
  assert.ok(ne.calls().includes(`colima start --vm-type vz --runtime docker --cpu 4 --memory 8 --disk 100 | COLIMA_HOME=${eng}/colima DOCKER_HOST=${sock} PATH1=${eng}/bin`), ne.calls());
  assert.ok(ne.calls().includes(`docker info | DOCKER_HOST=${sock}`), ne.calls());
  assert.ok(hasPair(lastRun(r), '--memory', '6g'));
  neverSudoOrBrew(ne.calls());
  // The pins, written down; the env file for your own Terminal, only offered (no shell startup file mentions the engine).
  assert.match(fs.readFileSync(path.join(eng, 'VERSIONS'), 'utf8'), new RegExp(`colima ${m.cv}\\nlima ${m.lv}\\ndocker-cli ${m.dv}`));
  assert.match(fs.readFileSync(path.join(eng, 'env.sh'), 'utf8'), /COLIMA_HOME=/);
  assert.match(r.out, /To use docker and colima in your own Terminal: \. ".*\/Kriya\/engine\/env\.sh"/);
  for (const rc of ['.zshrc', '.bash_profile', '.bashrc', '.profile']) {
    const f = path.join(r.home, rc);
    if (fs.existsSync(f)) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /Kriya\/engine/, rc);
  }
  // The shortcut's launcher has the engine on its PATH.
  assert.match(fs.readFileSync(path.join(r.home, '.config/kriya-one/launchers/mac.sh'), 'utf8'), /Kriya\/engine\/bin/);

  // The Mac restarted: Colima is stopped and nothing but the kriya-one command is on PATH. status --json says what
  // starts it; kriya-one start starts Colima (as it was set up) and then Kriya One.
  fs.rmSync(path.join(eng, 'colima/default/docker.sock'));
  const cli = path.join(r.home, '.local/bin/kriya-one');
  const st = install(['status', '--json', '--name', 'mac'], { env, home: r.home, script: cli });
  assert.equal(st.code, 0, st.out);
  assert.match(st.out, /"docker":false,"dockerHint":"Kriya One's engine \(Colima, in [^"]*Kriya\/engine\) isn't running/);
  const before = ne.calls().length;
  const start = install(['start', '--name', 'mac'], { env, home: r.home, script: cli });
  assert.equal(start.code, 0, start.out);
  assert.ok(ne.calls().slice(before).includes(`colima start | COLIMA_HOME=${eng}/colima DOCKER_HOST=${sock} PATH1=${eng}/bin`), ne.calls().slice(before));
  assert.match(start.out, /Kriya One "mac" is running/);

  // --upgrade and kriya-one logs use the same engine; nothing is downloaded or set up again.
  const relBak = `${m.rel}.gone`;
  fs.renameSync(m.rel, relBak);
  const up = install(['--upgrade', '--yes', '--no-open', '--name', 'mac'], { env, home: r.home, script: m.pinned });
  assert.equal(up.code, 0, up.out);
  assert.doesNotMatch(up.out, /needs a container engine/);
  const logs = install(['logs', '--name', 'mac'], { env, home: r.home, script: cli });
  assert.equal(logs.code, 0, logs.out);

  // Uninstall (no terminal, --yes): the engine stays, with how to remove it.
  const un = install(['uninstall', '--name', 'mac', '--yes'], { env, home: r.home, script: cli });
  assert.equal(un.code, 0, un.out);
  assert.match(un.out, /Kriya One's container engine stays in .*Kriya\/engine/);
  assert.ok(fs.existsSync(path.join(eng, 'bin/colima')));
  neverSudoOrBrew(ne.calls());
});

// ---------------------------------------------------------------- MAC1: Colima's Docker wherever Colima puts it
// A real MacBook Air (macOS 15.3.2, the public 0.4.14 installer): `colima start` was "done", then "Colima is running
// but docker can't reach it at unix://~/Kriya/engine/colima/default/docker.sock": Colima 0.10.3 uses COLIMA_HOME only
// when that folder exists (config/files.go), 0.4.14 never made it, so the VM and its socket went to ~/.colima.
// COLIMA_010 is that Colima. 0.4.14's own installer (from git, v0.4.14) reproduces the report; 0.4.15 must work for a
// fresh Mac, for those half-done 0.4.14 Macs (with or without the reporter's symlink), and never take or delete a
// Colima VM the user had in ~/.colima before Kriya One.
const MAC = { skip: process.platform !== 'linux' && 'fakes uname on Linux' };
const OLD_SH = (() => {
  const r = spawnSync('git', ['show', 'v0.4.14:deploy/one/install.sh'], { cwd: REPO, encoding: 'utf8' });
  return r.status === 0 ? r.stdout : '';
})();
const MAC_OLD = { skip: (process.platform !== 'linux' && 'fakes uname on Linux') || (!OLD_SH && 'needs git and the v0.4.14 tag') };
const rx = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A Mac without Docker whose colima is COLIMA_010; its own home folder. */
function mac010(macos = '15.3.2') {
  const ne = noEngineMac('arm64', macos);
  const calls = path.join(ne.dir, 'calls');
  const m = macReleases(ne.dir, calls, { colima: COLIMA_010(calls) });
  const home = path.join(ROOT, `mac1-${++n}`);
  fs.mkdirSync(home, { recursive: true });
  const eng = path.join(home, 'Kriya', 'engine');
  return { ne, m, home, eng, env: { PATH: ne.PATH, ...m.env } as Record<string, string>, cli: path.join(home, '.local/bin/kriya-one') };
}
/** The Mac restarted: Colima's VM is stopped wherever it is. */
const macRestart = (home: string) => {
  for (const h of [path.join(home, '.colima'), path.join(home, 'Kriya/engine/colima')]) {
    fs.rmSync(path.join(h, '_lima/colima/running'), { force: true });
    if (fs.existsSync(path.join(h, 'default/docker.sock')) && !fs.lstatSync(path.join(h, 'default/docker.sock')).isSymbolicLink()) fs.rmSync(path.join(h, 'default/docker.sock'));
  }
};
const envSh = (eng: string) => fs.readFileSync(path.join(eng, 'env.sh'), 'utf8');
const ARGS = async () => ['--no-open', '--name', 'mac', '--port', String(await installerPort()), '--memory', '6g', '--cpus', '4', '--disk', '80'];

test('sh: MAC1: Colima 0.10.3 on a fresh Mac: its VM and socket stay in ~/Kriya/engine/colima (made before Colima starts), DOCKER_HOST and env.sh are the socket Colima reports, ~/.colima is never made; restart → kriya-one start; uninstall says how to delete only that', MAC, async () => {
  const t = mac010();
  const r = install(await ARGS(), { env: t.env, home: t.home, script: t.m.pinned });
  assert.equal(r.code, 0, `${r.out}\n${t.ne.calls()}`);
  const ch = path.join(t.eng, 'colima');
  const sock = path.join(ch, 'default/docker.sock');
  assert.ok(t.ne.calls().includes(`colima start --vm-type vz --runtime docker --cpu 4 --memory 8 --disk 100 | COLIMA_HOME=${ch} DOCKER_HOST=unix://${sock} PATH1=${t.eng}/bin USED=${ch}`), t.ne.calls());
  assert.ok(fs.existsSync(path.join(ch, '_lima/colima')), "the VM is in Kriya One's engine folder");
  assert.ok(!fs.existsSync(path.join(t.home, '.colima')), '~/.colima is never made');
  assert.match(t.ne.calls(), /^colima status --json /m, 'it asks Colima where its socket is');
  assert.ok(t.ne.calls().includes(`docker info | DOCKER_HOST=unix://${sock}`), t.ne.calls());
  assert.ok(envSh(t.eng).includes(`COLIMA_HOME='${ch}'`) && envSh(t.eng).includes(`DOCKER_HOST='unix://${sock}'`), envSh(t.eng));
  assert.match(r.out, /Waiting for Docker in Colima's VM at .*Kriya\/engine\/colima\/default\/docker\.sock \(up to 120 s\)/);
  // The Mac restarted: kriya-one start (what the shortcuts run) starts that same VM.
  macRestart(t.home);
  const before = t.ne.calls().length;
  const st = install(['start', '--name', 'mac'], { env: t.env, home: t.home, script: t.cli });
  assert.equal(st.code, 0, st.out);
  assert.match(t.ne.calls().slice(before), new RegExp(`^colima start \\| COLIMA_HOME=${rx(ch)} .* USED=${rx(ch)}$`, 'm'));
  assert.doesNotMatch(t.ne.calls(), /USED=.*\/\.colima$/m);
  const un = install(['uninstall', '--name', 'mac', '--yes'], { env: t.env, home: t.home, script: t.cli });
  assert.equal(un.code, 0, un.out);
  assert.match(un.out, /To remove it: \. ".*\/Kriya\/engine\/env\.sh" && colima delete --force --data && rm -rf ".*\/Kriya\/engine"/);
});

test('sh: MAC1: an older Colima (no status --json) with its socket somewhere else: found from `colima status` text; Docker that never answers: a progress line, then the real socket and the fix', MAC, async () => {
  const t = mac010();
  const elsewhere = path.join(t.home, '.colima-run', 'default', 'docker.sock');
  const r = install(await ARGS(), { env: { ...t.env, FAKE_COLIMA_NOJSON: '1', FAKE_COLIMA_SOCK: elsewhere }, home: t.home, script: t.m.pinned });
  assert.equal(r.code, 0, `${r.out}\n${t.ne.calls()}`);
  assert.ok(t.ne.calls().includes(`docker info | DOCKER_HOST=unix://${elsewhere}`), t.ne.calls());
  assert.ok(envSh(t.eng).includes(`DOCKER_HOST='unix://${elsewhere}'`), envSh(t.eng));
  // kriya-one start after a restart: the socket written down, Colima asked again.
  macRestart(t.home);
  fs.rmSync(elsewhere, { force: true });
  const st = install(['start', '--name', 'mac'], { env: { ...t.env, FAKE_COLIMA_NOJSON: '1', FAKE_COLIMA_SOCK: elsewhere }, home: t.home, script: t.cli });
  assert.equal(st.code, 0, st.out);

  const d = mac010();
  const bad = install(await ARGS(), { env: { ...d.env, FAKE_COLIMA_DEAD: '1', KRIYA_ONE_COLIMA_WAIT: '3' }, home: d.home, script: d.m.pinned });
  assert.notEqual(bad.code, 0, bad.out);
  assert.match(bad.out, /Waiting for Docker in Colima's VM at .*\(up to 3 s\)/);
  assert.match(bad.out, /Colima started, but Docker didn't answer at .*Kriya\/engine\/colima\/default\/docker\.sock within 3 s \(Colima says its docker socket is unix:\/\/.*Kriya\/engine\/colima\/default\/docker\.sock\)/);
  assert.match(bad.out, /\. ".*\/Kriya\/engine\/env\.sh" && colima stop -f && colima start && docker info/);
});

test('sh: MAC1: a Mac where 0.4.14 failed (its VM went to ~/.colima): 0.4.15 uses that VM, makes no second one, writes the real socket into env.sh; restart → kriya-one start starts it; uninstall may delete it (Kriya One made it)', MAC_OLD, async () => {
  const t = mac010();
  const args = await ARGS();
  const old = install(args, { env: t.env, home: t.home, script: t.m.pin(OLD_SH, 'install-0.4.14.sh') });
  assert.notEqual(old.code, 0, 'MAC1 as reported');
  assert.match(old.out, /Colima is running but docker can't reach it at unix:\/\/.*\/Kriya\/engine\/colima\/default\/docker\.sock/);
  const dot = path.join(t.home, '.colima');
  assert.ok(fs.existsSync(path.join(dot, 'default/docker.sock')) && !fs.existsSync(path.join(t.eng, 'colima')), 'its VM and socket are in ~/.colima');
  const r = install(args, { env: t.env, home: t.home, script: t.m.pinned });
  assert.equal(r.code, 0, `${r.out}\n${t.ne.calls()}`);
  assert.ok(!fs.existsSync(path.join(t.eng, 'colima/_lima')), 'no second VM');
  assert.ok(envSh(t.eng).includes(`COLIMA_HOME='${dot}'`) && envSh(t.eng).includes(`DOCKER_HOST='unix://${dot}/default/docker.sock'`), envSh(t.eng));
  macRestart(t.home);
  const before = t.ne.calls().length;
  const st = install(['start', '--name', 'mac'], { env: t.env, home: t.home, script: t.cli });
  assert.equal(st.code, 0, st.out);
  assert.match(t.ne.calls().slice(before), new RegExp(`^colima start \\| COLIMA_HOME=${rx(dot)} .* USED=${rx(dot)}$`, 'm'));
  assert.ok(!fs.existsSync(path.join(t.eng, 'colima/_lima')), 'still one VM');
  const un = install(['uninstall', '--name', 'mac', '--yes'], { env: t.env, home: t.home, script: t.cli });
  assert.equal(un.code, 0, un.out);
  assert.match(un.out, /To remove it: \. ".*\/Kriya\/engine\/env\.sh" && colima delete --force --data && rm -rf ".*\/\.colima" ".*\/Kriya\/engine"/);
});

test('sh: MAC1: the reporter\'s symlink workaround (0.4.14 then "used as it is"): --upgrade, then a restart: kriya-one start starts the VM in ~/.colima, never a new empty one in ~/Kriya/engine/colima', MAC_OLD, async () => {
  const t = mac010();
  const args = await ARGS();
  const old = t.m.pin(OLD_SH, 'install-0.4.14.sh');
  assert.notEqual(install(args, { env: t.env, home: t.home, script: old }).code, 0);
  const dot = path.join(t.home, '.colima');
  fs.mkdirSync(path.join(t.eng, 'colima/default'), { recursive: true });
  fs.symlinkSync(path.join(dot, 'default/docker.sock'), path.join(t.eng, 'colima/default/docker.sock'));
  const again = install(args, { env: t.env, home: t.home, script: old });
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /running: used as it is/);
  const up = install(['--upgrade', '--yes', '--no-open', '--name', 'mac'], { env: t.env, home: t.home, script: t.m.pinned });
  assert.equal(up.code, 0, up.out);
  macRestart(t.home);
  const before = t.ne.calls().length;
  const st = install(['start', '--name', 'mac'], { env: t.env, home: t.home, script: t.cli });
  assert.equal(st.code, 0, `${st.out}\n${t.ne.calls().slice(before)}`);
  assert.match(t.ne.calls().slice(before), new RegExp(`^colima start \\| COLIMA_HOME=${rx(dot)} .* USED=${rx(dot)}$`, 'm'));
  assert.ok(!fs.existsSync(path.join(t.eng, 'colima/_lima')), 'no new empty VM');
  assert.ok(envSh(t.eng).includes(`DOCKER_HOST='unix://${dot}/default/docker.sock'`), envSh(t.eng));
});

test('sh: MAC1: the user\'s own Colima in ~/.colima from before: a fresh install never touches it (its own VM in ~/Kriya/engine/colima); after a 0.4.14 that used it, uninstall never deletes it', MAC_OLD, async () => {
  const own = (home: string) => {
    const dot = path.join(home, '.colima');
    fs.mkdirSync(path.join(dot, '_lima/colima'), { recursive: true });
    fs.mkdirSync(path.join(dot, 'default'), { recursive: true });
    fs.writeFileSync(path.join(dot, 'default/colima.yaml'), 'cpu: 2 # mine\n');
    return dot;
  };
  const t = mac010();
  const dot = own(t.home);
  await new Promise((res) => setTimeout(res, 1100));
  const r = install(await ARGS(), { env: t.env, home: t.home, script: t.m.pinned });
  assert.equal(r.code, 0, `${r.out}\n${t.ne.calls()}`);
  assert.doesNotMatch(t.ne.calls(), /USED=.*\/\.colima$/m, 'the user\'s Colima is not used');
  assert.equal(fs.readFileSync(path.join(dot, 'default/colima.yaml'), 'utf8'), 'cpu: 2 # mine\n');
  assert.ok(fs.existsSync(path.join(t.eng, 'colima/_lima/colima')));

  const o = mac010();
  const odot = own(o.home);
  await new Promise((res) => setTimeout(res, 1100));
  const args = await ARGS();
  assert.notEqual(install(args, { env: o.env, home: o.home, script: o.m.pin(OLD_SH, 'install-0.4.14.sh') }).code, 0);
  const r2 = install(args, { env: o.env, home: o.home, script: o.m.pinned });
  assert.equal(r2.code, 0, r2.out);
  const un = install(['uninstall', '--name', 'mac', '--yes'], { env: o.env, home: o.home, script: o.cli });
  assert.equal(un.code, 0, un.out);
  assert.doesNotMatch(un.out, /colima delete --force/, "Kriya One never offers to delete it");
  assert.match(un.out, /Colima's VM in .*\/\.colima was there before Kriya One: it stays/);
  assert.ok(fs.existsSync(path.join(odot, 'default/colima.yaml')));
});

// ---------------------------------------------------------------- MACF1, MACF2: the real-Mac test of ec7fdfc (8 Dec)
// macOS 15.6.1, arm64, cell 2 of INSTALL-MATRIX. MACF1 (2d): after 0.4.14 had put the VM in ~/.colima, `kriya-one
// uninstall --purge` answered y removed ~/Kriya/engine (the colima binary), and ~/.colima stayed: 7.8 GB in
// _lima/_disks, which Colima 0.10.3 keeps on `colima delete --force` unless --data is given (app.go Delete), and
// nothing left that could delete it. MACF2 (2b): `kriya-one status` with Colima stopped STARTED it.
const vmGone = (h: string) => !fs.existsSync(path.join(h, '_lima/colima')) && !fs.existsSync(path.join(h, '_lima/_disks/colima'));
/** The 0.4.14 Mac of 2c: 0.4.14 failed (its VM, with its data disk, in ~/.colima), then 0.4.15 used that VM. */
async function macUpgraded() {
  const t = mac010();
  const args = await ARGS();
  // 0.4.14 as it is, but its wait for docker (engine_wait, 30 s) cut to 2 s: the same failure, the same ~/.colima.
  const old = OLD_SH.replace('[ "$_w" -lt "${1:-30}" ]', '[ "$_w" -lt "${1:-2}" ]');
  assert.notEqual(old, OLD_SH, "0.4.14's engine_wait");
  const o = install(args, { env: t.env, home: t.home, script: t.m.pin(old, 'install-0.4.14.sh') });
  assert.notEqual(o.code, 0, 'MAC1 as reported');
  assert.match(o.out, /Colima is running but docker can't reach it at unix:\/\/.*\/Kriya\/engine\/colima\/default\/docker\.sock/);
  const r = install(args, { env: t.env, home: t.home, script: t.m.pinned });
  assert.equal(r.code, 0, `${r.out}\n${t.ne.calls()}`);
  const dot = path.join(t.home, '.colima');
  assert.match(fs.readFileSync(path.join(t.eng, 'colima.where'), 'utf8'), new RegExp(`^home=${rx(dot)}\\nowner=kriya-one\\n`));
  assert.ok(fs.existsSync(path.join(dot, '_lima/_disks/colima/datadisk')), "the VM's data disk is in ~/.colima");
  return { ...t, dot };
}

test('sh (MACF1): uninstall --purge in a terminal, engine removal answered y, VM in ~/.colima made by 0.4.14: the engine\'s own colima deletes the VM and its data (--data) BEFORE ~/Kriya/engine goes, then ~/.colima goes, and it says how much was freed', { skip: MAC_OLD.skip || (!which('script') && 'no script(1)') }, async () => {
  const t = await macUpgraded();
  const before = t.ne.calls().length;
  const un = install(['uninstall', '--name', 'mac', '--purge'], { env: t.env, home: t.home, script: t.cli, tty: true, input: 'y\ny\n' });
  assert.equal(un.code, 0, un.out);
  assert.match(un.out, /Also remove Kriya One's container engine/);
  const calls = t.ne.calls().slice(before);
  assert.match(calls, new RegExp(`^colima delete --force --data \\| COLIMA_HOME=${rx(t.dot)} .* USED=${rx(t.dot)}$`, 'm'), `the VM in ~/.colima, with its data, by the engine's colima:\n${calls}`);
  assert.ok(vmGone(t.dot), 'the VM and its data disk are deleted');
  assert.ok(!fs.existsSync(t.dot), '~/.colima (made by Kriya One) is removed');
  assert.ok(!fs.existsSync(t.eng), '~/Kriya/engine is removed');
  assert.match(un.out, new RegExp(`removed Colima's VM in ${rx(t.dot)} \\(Kriya One made it\\), freeing [0-9.]+ [KMG]B`));
  assert.match(un.out, new RegExp(`removed ${rx(t.eng)}, freeing [0-9.]+ [KMG]B`));
  assert.ok(un.out.indexOf("removed Colima's VM") < un.out.indexOf(`removed ${t.eng}`), 'the VM first, then the engine');
  assert.match(un.out, /Deleted .*Kriya\/mac\./);
});

test('sh (MACF1): uninstall --purge --yes with no terminal (the documented non-interactive way): data deleted, the engine stays, and the printed line deletes the VM in ~/.colima, its data and that folder', MAC_OLD, async () => {
  const t = await macUpgraded();
  const un = install(['uninstall', '--name', 'mac', '--purge', '--yes'], { env: t.env, home: t.home, script: t.cli });
  assert.equal(un.code, 0, un.out);
  assert.doesNotMatch(un.out, /run it in a terminal/);
  assert.match(un.out, /Deleted .*Kriya\/mac\./);
  assert.ok(fs.existsSync(path.join(t.eng, 'bin/colima')), '--yes: the engine stays');
  const line = un.out.match(/To remove it: (.*)$/m)?.[1] ?? '';
  assert.equal(line, `. "${t.eng}/env.sh" && colima delete --force --data && rm -rf "${t.dot}" "${t.eng}"`, un.out);
  // The printed line, run as a person would in Terminal (a new shell, nothing of Kriya One's on PATH).
  const run = spawnSync('sh', ['-c', line], { env: { HOME: t.home, PATH: t.env.PATH }, encoding: 'utf8' });
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
  assert.ok(!fs.existsSync(t.dot) && !fs.existsSync(t.eng), 'both gone');
});

test('sh (MACF1): a fresh 0.4.15 Mac (VM in ~/Kriya/engine/colima): engine removal answered y deletes the VM with its data; the --yes line has --data; a ~/.colima of the user\'s own is never touched, also when answered y', { skip: MAC_OLD.skip || (!which('script') && 'no script(1)') }, async () => {
  const t = mac010();
  const dot = path.join(t.home, '.colima');
  fs.mkdirSync(path.join(dot, '_lima/_disks/colima'), { recursive: true });
  fs.mkdirSync(path.join(dot, 'default'), { recursive: true });
  fs.writeFileSync(path.join(dot, 'default/colima.yaml'), 'cpu: 2 # mine\n');
  fs.writeFileSync(path.join(dot, '_lima/_disks/colima/datadisk'), 'mine');
  await new Promise((res) => setTimeout(res, 1100));
  assert.equal(install(await ARGS(), { env: t.env, home: t.home, script: t.m.pinned }).code, 0);
  const ch = path.join(t.eng, 'colima');
  const y = install(['uninstall', '--name', 'mac', '--yes'], { env: t.env, home: t.home, script: t.cli });
  assert.match(y.out, /To remove it: \. ".*\/Kriya\/engine\/env\.sh" && colima delete --force --data && rm -rf ".*\/Kriya\/engine"$/m);
  assert.doesNotMatch(y.out, /rm -rf "[^"]*\/\.colima"/);
  // Installed again, then removed in a terminal, answered y.
  assert.equal(install(await ARGS(), { env: t.env, home: t.home, script: t.m.pinned }).code, 0);
  const before = t.ne.calls().length;
  const un = install(['uninstall', '--name', 'mac', '--purge'], { env: t.env, home: t.home, script: t.cli, tty: true, input: 'y\ny\n' });
  assert.equal(un.code, 0, un.out);
  assert.match(t.ne.calls().slice(before), new RegExp(`^colima delete --force --data \\| COLIMA_HOME=${rx(ch)} .* USED=${rx(ch)}$`, 'm'));
  assert.ok(!fs.existsSync(t.eng));
  assert.doesNotMatch(t.ne.calls(), /USED=.*\/\.colima$/m, "the user's Colima is never used");
  assert.equal(fs.readFileSync(path.join(dot, 'default/colima.yaml'), 'utf8'), 'cpu: 2 # mine\n');
  assert.equal(fs.readFileSync(path.join(dot, '_lima/_disks/colima/datadisk'), 'utf8'), 'mine');
});

test('sh (MACF2): with Kriya One\'s Colima stopped, status, logs, version, config and update --check only report (the engine isn\'t running, kriya-one start starts it; exit 3) and never start it; status --json still exits 0; start starts it', MAC, async () => {
  const t = mac010();
  assert.equal(install(await ARGS(), { env: t.env, home: t.home, script: t.m.pinned }).code, 0);
  const ch = path.join(t.eng, 'colima');
  macRestart(t.home);
  const before = t.ne.calls().length;
  for (const cmd of [['status'], ['logs'], ['version'], ['config'], ['update', '--check']]) {
    const r = install([...cmd, '--name', 'mac'], { env: t.env, home: t.home, script: t.cli });
    const what = `kriya-one ${cmd.join(' ')}:\n${r.out}`;
    assert.equal(r.code, 3, what);
    assert.match(r.out, /Kriya One's engine \(Colima, in .*\/Kriya\/engine\) isn't running\. kriya-one start starts it/, what);
    assert.doesNotMatch(r.out, /Starting Kriya One's container engine|Starting the instance|Waiting for Docker/, what);
    assert.doesNotMatch(t.ne.calls().slice(before), /^colima start/m, what);
    assert.ok(!fs.existsSync(path.join(ch, '_lima/colima/running')), `${what}\nthe VM is still stopped`);
  }
  const js = install(['status', '--json', '--name', 'mac'], { env: t.env, home: t.home, script: t.cli });
  assert.equal(js.code, 0, js.out);
  assert.match(js.out, /"docker":false/);
  const st = install(['start', '--name', 'mac'], { env: t.env, home: t.home, script: t.cli });
  assert.equal(st.code, 0, st.out);
  assert.match(st.out, /Starting Kriya One's container engine/);
  assert.match(st.out, /Kriya One "mac" is running/);
  const after = install(['status', '--name', 'mac'], { env: t.env, home: t.home, script: t.cli });
  assert.equal(after.code, 0, after.out);
});

/** Create a real dead Unix domain socket (S_IFSOCK) on disk, as a hard-killed Colima/Lima VM leaves behind. */
function makeDeadUnixSocket(sockPath: string) {
  fs.rmSync(sockPath, { force: true });
  fs.mkdirSync(path.dirname(sockPath), { recursive: true });
  const r = spawnSync(
    process.execPath,
    ['-e', `const net = require('node:net'); const s = net.createServer(); s.listen(process.argv[1], () => process.kill(process.pid, 'SIGKILL'));`, sockPath],
    { encoding: 'utf8', timeout: 5000 },
  );
  assert.equal(r.signal, 'SIGKILL', `expected SIGKILL to leave dead socket: ${r.stderr}`);
  assert.ok(fs.lstatSync(sockPath).isSocket(), `expected Unix socket at ${sockPath}`);
}

test('sh (macOS Colima recovery): stale "already running, ignoring" + dead docker.sock auto-recovers via colima stop -f, removes dead socket, and starts cleanly', MAC, async () => {
  const t = mac010();
  assert.equal(install(await ARGS(), { env: t.env, home: t.home, script: t.m.pinned }).code, 0);
  const ch = path.join(t.eng, 'colima');
  const sock = path.join(ch, 'default/docker.sock');
  // Simulate a hard-killed VM: Colima thinks it is still running (wedged) and docker.sock is a dead Unix socket.
  fs.writeFileSync(path.join(ch, '_lima/colima/wedged'), '1');
  makeDeadUnixSocket(sock);
  const before = t.ne.calls().length;
  // FAKE_COLIMA_LEAVE_SOCK=1: even if `colima stop -f` leaves the dead socket behind, install.sh unlinks it before restart.
  const st = install(['start', '--name', 'mac'], { env: { ...t.env, KRIYA_ONE_COLIMA_WAIT: '2', FAKE_COLIMA_LEAVE_SOCK: '1' }, home: t.home, script: t.cli });
  assert.equal(st.code, 0, `${st.out}\n${t.ne.calls().slice(before)}`);
  assert.match(st.out, /WARN\[0000\] already running, ignoring/);
  assert.match(st.out, /Colima reported already running, but Docker isn't answering — forcing a clean Colima restart…/);
  assert.match(st.out, /Kriya One "mac" is running/);
  const calls = t.ne.calls().slice(before);
  const iStart1 = calls.indexOf('colima start |');
  const iStopF = calls.indexOf('colima stop -f |');
  const iStart2 = calls.indexOf('colima start |', iStopF + 1);
  assert.ok(iStart1 >= 0 && iStopF > iStart1 && iStart2 > iStopF, `expected start -> stop -f -> start:\n${calls}`);
  assert.ok(fs.lstatSync(sock).isFile(), 'dead Unix socket was replaced by a fresh Colima start');
});

test('sh (macOS Colima recovery): genuine slow-starting Colima (Docker answers at 2 s) starts normally without force-stopping', MAC, async () => {
  const t = mac010();
  assert.equal(install(await ARGS(), { env: t.env, home: t.home, script: t.m.pinned }).code, 0);
  macRestart(t.home);
  const before = t.ne.calls().length;
  const st = install(['start', '--name', 'mac'], { env: { ...t.env, FAKE_COLIMA_SLOW: '2' }, home: t.home, script: t.cli });
  assert.equal(st.code, 0, `${st.out}\n${t.ne.calls().slice(before)}`);
  assert.match(st.out, /Waiting for Docker in Colima's VM at .*\(up to 60 s\)/);
  assert.doesNotMatch(st.out, /forcing a clean Colima restart/);
  assert.match(st.out, /Kriya One "mac" is running/);
  const calls = t.ne.calls().slice(before);
  assert.doesNotMatch(calls, /^colima stop/m, `must not force-stop a slow-starting Colima:\n${calls}`);
  assert.equal((calls.match(/^colima start \|/gm) ?? []).length, 1, `single colima start:\n${calls}`);
});

test('sh (macOS Colima recovery): still dead after recovery fails cleanly once with colima stop -f && colima start && docker info hint', MAC, async () => {
  const t = mac010();
  assert.equal(install(await ARGS(), { env: t.env, home: t.home, script: t.m.pinned }).code, 0);
  const ch = path.join(t.eng, 'colima');
  const sock = path.join(ch, 'default/docker.sock');
  fs.writeFileSync(path.join(ch, '_lima/colima/wedged'), '1');
  makeDeadUnixSocket(sock);
  const before = t.ne.calls().length;
  const st = install(['start', '--name', 'mac'], { env: { ...t.env, FAKE_COLIMA_DEAD: '1', KRIYA_ONE_COLIMA_WAIT: '2' }, home: t.home, script: t.cli });
  assert.notEqual(st.code, 0, st.out);
  assert.match(st.out, /WARN\[0000\] already running, ignoring/);
  assert.match(st.out, /Colima reported already running, but Docker isn't answering — forcing a clean Colima restart…/);
  assert.match(st.out, /\. ".*\/Kriya\/engine\/env\.sh" && colima stop -f && colima start && docker info/);
  const calls = t.ne.calls().slice(before);
  assert.equal((calls.match(/^colima stop -f \|/gm) ?? []).length, 1, `recovers once:\n${calls}`);
  assert.equal((calls.match(/^colima start \|/gm) ?? []).length, 2, `initial start + one recovery start:\n${calls}`);
});

test('sh (macOS Colima RAM sizing): default install keeps Colima VM within half of host RAM on 16 GB Mac (6g container / 8 GB VM, not 10 GB) and scales cleanly for 8 GB and 24 GB Macs', MAC, async () => {
  for (const [hostGb, wantMem, wantVm] of [[16, '6g', 8], [8, '3g', 5], [24, '8g', 10]] as const) {
    const ne = noEngine({
      uname: macUname('arm64'),
      sysctl: `case "$2" in hw.ncpu) echo 10 ;; hw.memsize) echo ${hostGb * 1024 * 1024 * 1024} ;; esac`,
      sw_vers: '[ "$1" = -productVersion ] && echo 15.6.1',
      sudo: 'exit 1',
      brew: 'exit 1',
    });
    const calls = path.join(ne.dir, 'calls');
    const m = macReleases(ne.dir, calls, { colima: COLIMA_010(calls) });
    const home = path.join(ROOT, `macram-${hostGb}-${++n}`);
    fs.mkdirSync(home, { recursive: true });
    const r = install(['--yes', '--no-open', '--name', 'mac', '--port', String(await installerPort())], { env: { PATH: ne.PATH, ...m.env }, home, script: m.pinned });
    assert.equal(r.code, 0, `${hostGb} GB Mac:\n${r.out}\n${ne.calls()}`);
    assert.match(r.out, new RegExp(`\\(its VM: ${wantVm} GB of memory, 10 CPUs, a 70 GB disk\\)`), `${hostGb} GB Mac:\n${r.out}`);
    assert.match(ne.calls(), new RegExp(`^colima start --vm-type vz --runtime docker --cpu 10 --memory ${wantVm} --disk 70 \\|`, 'm'), `${hostGb} GB Mac:\n${ne.calls()}`);
    assert.ok(hasPair(lastRun(r), '--memory', wantMem), `${hostGb} GB Mac container memory: ${lastRun(r).join(' ')}`);
  }
});

test('sh: macOS engine download: a checksum mismatch is refused and nothing is installed (Intel)', { skip: process.platform !== 'linux' && 'fakes uname on Linux' }, async () => {
  const ne = noEngineMac('x86_64', '13.7');
  const calls = path.join(ne.dir, 'calls');
  const m = macReleases(ne.dir, calls);
  // Lima's Intel tarball changed after it was pinned.
  fs.appendFileSync(path.join(m.rel, 'lima', `v${m.lv}`, `lima-${m.lv}-Darwin-x86_64.tar.gz`), 'tampered');
  const r = install(['--yes', '--no-open', '--name', 'bad', '--port', String(await installerPort())], { env: { PATH: ne.PATH, ...m.env }, script: m.pinned });
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, new RegExp(`lima-${m.lv.replace(/\./g, '\\.')}-Darwin-x86_64\\.tar\\.gz doesn't match its pinned checksum`));
  assert.ok(!fs.existsSync(path.join(r.home, 'Kriya/engine/bin')), 'nothing installed');
  assert.doesNotMatch(ne.calls(), /^colima /m);
  neverSudoOrBrew(ne.calls());
  assert.equal(runArgs(r).length, 0);
});

test('sh: macOS 12 without QEMU: says why (macOS 13 for Apple Virtualization) and downloads nothing; --engine apple: not yet', { skip: process.platform !== 'linux' && 'fakes uname on Linux' }, async () => {
  const ne = noEngineMac('arm64', '12.7.6');
  const m = macReleases(ne.dir, path.join(ne.dir, 'calls'));
  const r = install(['--yes', '--no-open', '--name', 'old', '--port', String(await installerPort())], { env: { PATH: ne.PATH, ...m.env }, script: m.pinned });
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, /needs macOS 13 or newer for Apple.s Virtualization \(this Mac has 12\.7\.6\)/);
  assert.ok(!fs.existsSync(path.join(r.home, 'Kriya/engine')), 'nothing downloaded');
  neverSudoOrBrew(ne.calls());
  // --no-engine-setup: the message names no Homebrew.
  const off = install(['--yes', '--no-open', '--no-engine-setup', '--name', 'old2', '--port', String(await installerPort())], { env: { PATH: ne.PATH, ...m.env }, script: m.pinned });
  assert.notEqual(off.code, 0);
  assert.match(off.out, /needs Docker or Podman/);
  assert.doesNotMatch(off.out, /brew install|install Homebrew/i);
  const apple = install(['--yes', '--no-open', '--engine', 'apple', '--name', 'mac2', '--port', String(await installerPort())], { env: { PATH: ne.PATH } });
  assert.notEqual(apple.code, 0);
  assert.match(apple.out, /--engine apple .* isn't supported yet/);
});

// Linux without Docker: the requirements list, Kriya One's own rootless Docker in ~/Kriya/engine (no sudo), and,
// when the machine lacks what only root can add, ~/Kriya/setup-as-admin.sh: (a) the user runs it (the default; --yes
// stops with its path), (b) --with-sudo: the installer shows it, then runs it with sudo. The machine's /proc, /sys and
// /etc are a fake tree (KRIYA_ONE_SYSROOT); Docker's static releases a file:// mirror; sudo a trap or a logged stand-in.

const ME = spawnSync('id', ['-un'], { encoding: 'utf8' }).stdout.trim();
/** Fake Docker static + rootless-extras releases (both arches) under DIR/releases, and a copy of install.sh pinned to them. */
function linuxReleases(dir: string, calls: string, base = SH) {
  const rel = path.join(dir, 'lreleases');
  const v = PIN('DOCKER_LINUX_VERSION');
  assert.ok(v, 'DOCKER_LINUX_VERSION is pinned');
  const rootless = `#!/bin/sh
echo "dockerd-rootless.sh $* | XDG_RUNTIME_DIR=$XDG_RUNTIME_DIR PATH1=\${PATH%%:*}" >> ${JSON.stringify(calls)}
while [ $# -gt 0 ]; do [ "$1" != --data-root ] || mkdir -p "$2"; shift; done
touch "$XDG_RUNTIME_DIR/docker.sock"
`;
  const rootlesskit = `#!/bin/sh\necho "rootlesskit $*" >> ${JSON.stringify(calls)}\n[ "$1" != rm ] || exec "$@"\n`;
  const docker = `#!/bin/sh
case "\${DOCKER_HOST:-}" in unix://*) [ -e "\${DOCKER_HOST#unix://}" ] || { echo "Cannot connect to the Docker daemon at $DOCKER_HOST" >&2; exit 1; } ;; *) echo "docker: no DOCKER_HOST" >&2; exit 1 ;; esac
[ "$1" != info ] || echo "docker info | DOCKER_HOST=$DOCKER_HOST" >> ${JSON.stringify(calls)}
exec ${JSON.stringify(path.join(BIN, 'docker'))} "$@"
`;
  let script = fs.readFileSync(base, 'utf8');
  for (const a of ['x86_64', 'aarch64']) {
    const t = fs.mkdtempSync(path.join(dir, 'ld-'));
    for (const [f, body] of [['docker/docker', docker], ['docker/dockerd', '#!/bin/sh\n'], ['docker/containerd', '#!/bin/sh\n'], ['docker-rootless-extras/dockerd-rootless.sh', rootless], ['docker-rootless-extras/rootlesskit', rootlesskit]]) {
      fs.mkdirSync(path.join(t, path.dirname(f)), { recursive: true });
      fs.writeFileSync(path.join(t, f), body, { mode: 0o755 });
    }
    const d = path.join(rel, a, `docker-${v}.tgz`);
    const x = path.join(rel, a, `docker-rootless-extras-${v}.tgz`);
    fs.mkdirSync(path.dirname(d), { recursive: true });
    assert.equal(spawnSync('tar', ['czf', d, '-C', t, 'docker']).status, 0);
    assert.equal(spawnSync('tar', ['czf', x, '-C', t, 'docker-rootless-extras']).status, 0);
    const k = a.toUpperCase();
    for (const [name, f] of [[`DOCKER_LINUX_SHA256_${k}`, d], [`DOCKER_EXTRAS_SHA256_${k}`, x]] as const) {
      const re = new RegExp(`^${name}=[0-9a-f]{64}$`, 'm');
      assert.match(script, re, `${name} pinned`);
      script = script.replace(re, `${name}=${sha(f)}`);
    }
  }
  const pinned = path.join(dir, 'install-linux.sh');
  fs.writeFileSync(pinned, script);
  return { rel, pinned, env: { KRIYA_ONE_DOCKER_LINUX_URL: `file://${rel}` }, v };
}
/** A fake machine root: subordinate IDs for this user (or none), AppArmor's userns restriction on or off. */
function sysroot(dir: string, o: { subids: boolean; apparmor: boolean }) {
  const sys = path.join(dir, 'sys');
  for (const d of ['etc/apparmor.d', 'etc/sysctl.d', 'proc/sys/kernel', 'proc/sys/user']) fs.mkdirSync(path.join(sys, d), { recursive: true });
  fs.writeFileSync(path.join(sys, 'etc/subuid'), o.subids ? `someone:100000:65536\n${ME}:165536:65536\n` : 'someone:100000:65536\n');
  fs.writeFileSync(path.join(sys, 'etc/subgid'), o.subids ? `someone:100000:65536\n${ME}:165536:65536\n` : 'someone:100000:65536\n');
  fs.writeFileSync(path.join(sys, 'proc/sys/kernel/apparmor_restrict_unprivileged_userns'), o.apparmor ? '1\n' : '0\n');
  fs.writeFileSync(path.join(sys, 'proc/sys/user/max_user_namespaces'), '15000\n');
  return sys;
}
/** Linux without a usable Docker: a docker CLI that is refused (not in the docker group), no systemd user session. */
function noEngineLinux(extra: Record<string, string> = {}) {
  return noEngine({
    docker: 'echo "permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock" >&2; exit 1',
    systemctl: 'exit 1',
    sudo: 'exit 1',
    ...extra,
  });
}
const uidmap = (fake: string) => {
  for (const f of ['newuidmap', 'newgidmap']) fs.writeFileSync(path.join(fake, f), '#!/bin/sh\n', { mode: 0o755 });
};
/** iptables (WIN6): Docker's bridge network needs it; the tests before WIN6 have it, as a machine with Docker would. */
const iptables = (fake: string) => fs.writeFileSync(path.join(fake, 'iptables'), '#!/bin/sh\n', { mode: 0o755 });

test('sh: Linux without a usable Docker: the requirements, then rootless Docker in ~/Kriya/engine with no sudo; kriya-one finds it', { skip: process.platform !== 'linux' && 'Linux' }, async () => {
  const ne = noEngineLinux();
  uidmap(ne.fake);
  iptables(ne.fake);
  const calls = path.join(ne.dir, 'calls');
  const l = linuxReleases(ne.dir, calls);
  const env = { PATH: ne.PATH, ...l.env, KRIYA_ONE_SYSROOT: sysroot(ne.dir, { subids: true, apparmor: false }) };
  const r = install(['--yes', '--no-open', '--name', 'lin', '--port', String(await installerPort())], { env, script: l.pinned });
  assert.equal(r.code, 0, r.out);
  const eng = path.join(r.home, 'Kriya', 'engine');
  // The list comes first, before anything is downloaded.
  assert.ok(r.out.indexOf('What Kriya One needs on this machine') < r.out.indexOf('Downloading Docker'), r.out);
  assert.match(r.out, /Container engine:\s+Docker is installed, but you can't use it \(you're not in the docker group\): Kriya One sets up rootless Docker in .*Kriya\/engine \(runs as you\)/);
  assert.match(r.out, /newuidmap, newgidmap \(uidmap\):\s+here/);
  assert.match(r.out, new RegExp(`subordinate IDs \\(/etc/subuid\\):\\s+here for ${ME}`));
  assert.match(r.out, /user namespaces:\s+allowed/);
  assert.match(r.out, /Docker group:\s+you're not in it \(not needed/);
  assert.match(r.out, /memory\/CPU limits:\s+not enforced by a rootless engine here/);
  assert.match(r.out, /Admin steps:\s+none: everything runs as you/);
  assert.match(r.out, new RegExp(`rootless Docker ${l.v.replace(/\./g, '\\.')} in .*Kriya/engine \\(runs as you, no sudo\\)`));
  const sock = `unix://${eng}/run/docker.sock`;
  assert.ok(ne.calls().includes(`dockerd-rootless.sh --data-root ${eng}/docker | XDG_RUNTIME_DIR=${eng}/run PATH1=${eng}/bin`), ne.calls());
  assert.ok(ne.calls().includes(`docker info | DOCKER_HOST=${sock}`), ne.calls());
  assert.ok(runArgs(r).length > 0, 'Kriya One runs on it');
  for (const f of ['bin/dockerd', 'bin/rootlesskit', 'bin/dockerd-rootless.sh', 'env.sh', 'VERSIONS']) assert.ok(fs.existsSync(path.join(eng, f)), f);
  assert.ok(!fs.existsSync(path.join(r.home, 'Kriya', 'setup-as-admin.sh')), 'no admin script');
  neverSudoOrBrew(ne.calls());

  // After a restart: the engine is down; kriya-one says what starts it, and start starts it (no sudo).
  fs.rmSync(path.join(eng, 'run/docker.sock'));
  const cli = path.join(r.home, '.local/bin/kriya-one');
  const st = install(['status', '--json', '--name', 'lin'], { env, home: r.home, script: cli });
  assert.match(st.out, /"docker":false,"dockerHint":"Kriya One's engine \(rootless Docker, in [^"]*\) isn't running/);
  const before = ne.calls().length;
  const start = install(['start', '--name', 'lin'], { env, home: r.home, script: cli });
  assert.equal(start.code, 0, start.out);
  assert.match(ne.calls().slice(before), /dockerd-rootless\.sh --data-root /);
  const un = install(['uninstall', '--name', 'lin', '--yes'], { env, home: r.home, script: cli });
  assert.equal(un.code, 0, un.out);
  assert.match(un.out, /Kriya One's container engine stays in .*Kriya\/engine\. To remove it: systemctl --user disable --now kriya-one-docker; .*rootlesskit" rm -rf/);
  neverSudoOrBrew(ne.calls());
});

test('sh: Linux needing admin steps, (a) the default: it writes ~/Kriya/setup-as-admin.sh, shows where, never runs sudo, installs nothing', { skip: process.platform !== 'linux' && 'Linux' }, async () => {
  const ne = noEngineLinux();
  iptables(ne.fake);
  const l = linuxReleases(ne.dir, path.join(ne.dir, 'calls'));
  const env = { PATH: ne.PATH, ...l.env, KRIYA_ONE_SYSROOT: sysroot(ne.dir, { subids: false, apparmor: true }) };
  const r = install(['--yes', '--no-open', '--name', 'adm', '--port', String(await installerPort())], { env, script: l.pinned });
  assert.equal(r.code, 3, r.out);
  assert.match(r.out, /newuidmap, newgidmap \(uidmap\):\s+missing \(admin step: install uidmap\)/);
  assert.match(r.out, new RegExp(`subordinate IDs \\(/etc/subuid\\):\\s+missing for ${ME}`));
  assert.match(r.out, /user namespaces:\s+blocked by AppArmor/);
  assert.match(r.out, /Admin steps:\s+3 \(written to a script you see first/);
  const as = path.join(r.home, 'Kriya', 'setup-as-admin.sh');
  assert.match(r.out, new RegExp(`sudo sh ${as.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}`));
  assert.match(r.out, /--with-sudo/);
  neverSudoOrBrew(ne.calls());
  assert.ok(!fs.existsSync(path.join(r.home, 'Kriya/engine/bin')), 'nothing downloaded');
  assert.equal(runArgs(r).length, 0);
  // The script: commented, one guarded step per line, for this user, nothing secret.
  const text = fs.readFileSync(as, 'utf8');
  assert.match(text, /^#!\/bin\/sh\n/);
  assert.match(text, /^set -eu$/m);
  assert.match(text, /^\[ "\$\(id -u\)" = 0 \] \|\| \{ echo "run it as root/m);
  for (const n of [1, 2, 3]) assert.match(text, new RegExp(`^# ${n}\\. `, 'm'), `step ${n} says what and why`);
  for (const line of text.split('\n').filter((x) => x && !x.startsWith('#') && x !== 'set -eu')) {
    assert.ok(/\|\|/.test(line) || /^apparmor_parser -r /.test(line) || /^echo "Kriya One: the admin steps are done/.test(line), `an unguarded step: ${line}`);
  }
  assert.match(text, new RegExp(`^grep -q '\\^${ME}:' .*/etc/subuid 2>/dev/null \\|\\| echo '${ME}:165536:65536' >> `, 'm'));
  assert.ok(text.includes(`"${path.join(r.home, 'Kriya/engine/bin/rootlesskit')}" flags=(unconfined)`), text);
  assert.doesNotMatch(text, /(token|secret|api[_-]?key|private key|passwd)\s*[=:]/i);
  for (const line of text.split('\n').filter((x) => !x.startsWith('#'))) assert.doesNotMatch(line.replace(/"[^"]*"/g, '""'), /\bsudo\b/, 'the script itself never calls sudo');
});

test('sh: Linux needing admin steps, (b) --with-sudo: the commands are shown, then run once with sudo; the rest without; the script is idempotent', { skip: process.platform !== 'linux' && 'Linux' }, async () => {
  const realId = which('id');
  const ne = noEngineLinux({
    sudo: 'FAKE_ROOT=1 exec "$@"',
    id: `if [ "$1" = -u ] && [ -n "\${FAKE_ROOT:-}" ]; then echo 0; else exec ${realId} "$@"; fi`,
    'apt-get': `for f in newuidmap newgidmap; do printf '#!/bin/sh\\n' > "$(dirname "$0")/$f"; chmod 755 "$(dirname "$0")/$f"; done`,
    apparmor_parser: 'exit 0',
  });
  const calls = path.join(ne.dir, 'calls');
  iptables(ne.fake);
  const l = linuxReleases(ne.dir, calls);
  const sys = sysroot(ne.dir, { subids: false, apparmor: true });
  const env = { PATH: ne.PATH, ...l.env, KRIYA_ONE_SYSROOT: sys };
  const r = install(['--yes', '--no-open', '--with-sudo', '--name', 'adm2', '--port', String(await installerPort())], { env, script: l.pinned });
  assert.equal(r.code, 0, r.out);
  const as = path.join(r.home, 'Kriya', 'setup-as-admin.sh');
  // Shown before it ran: the listing, then the script's own last line.
  const shown = r.out.indexOf(`These are the commands it runs with sudo (${as})`);
  assert.ok(shown >= 0 && shown < r.out.indexOf('    apparmor_parser -r'), r.out);
  assert.equal(r.out.split('Kriya One: the admin steps are done').length - 1, 2, 'shown (in the listing), then run');
  assert.ok(r.out.lastIndexOf('Kriya One: the admin steps are done') > r.out.indexOf('    apparmor_parser -r'));
  const sudos = ne.calls().split('\n').filter((x) => x.startsWith('sudo '));
  assert.deepEqual(sudos, [`sudo sh ${as}`], 'sudo ran once, for that script only');
  assert.match(fs.readFileSync(path.join(sys, 'etc/subuid'), 'utf8'), new RegExp(`^${ME}:165536:65536$`, 'm'));
  assert.ok(fs.readFileSync(path.join(sys, 'etc/apparmor.d/kriya-one-rootlesskit'), 'utf8').includes('/Kriya/engine/bin/rootlesskit" flags=(unconfined)'));
  assert.match(r.out, /The admin steps are done: the rest runs as you, without sudo/);
  assert.ok(runArgs(r).length > 0, 'Kriya One runs on its rootless engine');
  // Run twice: nothing changes the second time (no install, no duplicate IDs, the same profile).
  const snap = () => ['etc/subuid', 'etc/subgid', 'etc/apparmor.d/kriya-one-rootlesskit'].map((f) => fs.readFileSync(path.join(sys, f), 'utf8')).join('|');
  const s1 = snap();
  const n1 = ne.calls().split('\n').filter((x) => x.startsWith('apt-get ')).length;
  const again = spawnSync('sh', [as], { env: { ...process.env, PATH: ne.PATH, FAKE_ROOT: '1' }, encoding: 'utf8' });
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.equal(snap(), s1);
  assert.equal(ne.calls().split('\n').filter((x) => x.startsWith('apt-get ')).length, n1, 'apt-get not run again');
  // Not as root: it refuses, changing nothing.
  const user = spawnSync('sh', [as], { env: { ...process.env, PATH: ne.PATH }, encoding: 'utf8' });
  assert.notEqual(user.status, 0);
  assert.match(user.stderr, /run it as root/);
});

// WIN6 (0.4.15): in WSL's default Ubuntu (26.04) there is no iptables, and Docker's bridge network needs it: rootless
// dockerd stopped with "failed to start daemon: Error initializing network controller: … failed to create NAT chain
// DOCKER: iptables not found" (seen on a GitHub windows-2025 runner). Docker's own rootless setup tool
// (dockerd-rootless-setuptool.sh) treats a missing iptables as a missing requirement ("apt-get install -y iptables"),
// so the requirements list names it and setup-as-admin.sh installs it. When the engine doesn't start anyway, the
// message quotes the daemon's own reason, names a log file that exists, and says how to remove ~/Kriya/engine.
const NAT_FATAL = 'failed to start daemon: Error initializing network controller: error obtaining controller instance: failed to register "bridge" driver: failed to create NAT chain DOCKER: iptables not found';

test('sh (WIN6): Linux without iptables: the requirements list says so, setup-as-admin.sh installs it (shown first), then the engine starts', { skip: process.platform !== 'linux' && 'Linux' }, async () => {
  const realId = which('id');
  const ne = noEngineLinux({
    sudo: 'FAKE_ROOT=1 exec "$@"',
    id: `if [ "$1" = -u ] && [ -n "\${FAKE_ROOT:-}" ]; then echo 0; else exec ${realId} "$@"; fi`,
    'apt-get': `for p in "$@"; do [ "$p" != iptables ] || { printf '#!/bin/sh\\n' > "$(dirname "$0")/iptables"; chmod 755 "$(dirname "$0")/iptables"; }; done`,
  });
  uidmap(ne.fake);
  const l = linuxReleases(ne.dir, path.join(ne.dir, 'calls'));
  const env = { PATH: ne.PATH, ...l.env, KRIYA_ONE_SYSROOT: sysroot(ne.dir, { subids: true, apparmor: false }) };
  const chk = install(['--check'], { env, script: l.pinned });
  assert.equal(chk.code, 0, chk.out);
  assert.match(chk.out, /iptables \(container networking\):\s+missing \(admin step: install iptables\)/);
  assert.match(chk.out, /Admin steps:\s+1 /);
  // (a) --yes: it stops with the script, which installs iptables, guarded, with what and why.
  const a = install(['--yes', '--no-open', '--name', 'ipt', '--port', String(await installerPort())], { env, script: l.pinned });
  assert.equal(a.code, 3, a.out);
  assert.ok(!fs.existsSync(path.join(a.home, 'Kriya/engine/bin')), 'nothing downloaded before the admin step');
  const text = fs.readFileSync(path.join(a.home, 'Kriya', 'setup-as-admin.sh'), 'utf8');
  assert.match(text, /^# 1\. iptables: .*Docker's network/m);
  assert.match(text, /^command -v iptables >\/dev\/null 2>&1 \|\| apt-get install -y iptables \|\| \{ apt-get update && apt-get install -y iptables; \}$/m);
  neverSudoOrBrew(ne.calls());
  // (b) --with-sudo: shown, run once with sudo, then the engine is set up and Kriya One runs on it.
  const b = install(['--yes', '--no-open', '--with-sudo', '--name', 'ipt2', '--port', String(await installerPort())], { env, script: l.pinned });
  assert.equal(b.code, 0, b.out);
  assert.ok(b.out.indexOf('    command -v iptables') >= 0 && b.out.indexOf('    command -v iptables') < b.out.indexOf('Downloading Docker'), b.out);
  assert.deepEqual(ne.calls().split('\n').filter((x) => x.startsWith('sudo ')), [`sudo sh ${path.join(b.home, 'Kriya', 'setup-as-admin.sh')}`]);
  assert.ok(fs.existsSync(path.join(ne.fake, 'iptables')), 'iptables installed by the admin step');
  assert.ok(runArgs(b).length > 0, 'Kriya One runs on its rootless engine');
  // With iptables here: no admin step for it.
  const c = install(['--check'], { env, script: l.pinned });
  assert.match(c.out, /iptables \(container networking\):\s+here/);
  assert.match(c.out, /Admin steps:\s+none: everything runs as you/);
});

test('sh (WIN6): the engine doesn\'t start (a systemd user service): the daemon\'s own reason, a log file that exists, and how to remove ~/Kriya/engine', { skip: process.platform !== 'linux' && 'Linux' }, async () => {
  const ne = noEngineLinux({
    systemctl: `case "$*" in *show-environment*|*daemon-reload*|*enable*|*disable*|*stop*) exit 0 ;; *restart*) echo 'Job for kriya-one-docker.service failed because the control process exited with error code.' >&2; exit 1 ;; esac; exit 0`,
    journalctl: `echo 'Dec 08 08:46:50 box dockerd-rootless.sh[707]: time="2026-12-08T08:46:50Z" level=warning msg="failed to find iptables" error="exec: iptables: executable file not found in $PATH"'
echo 'Dec 08 08:46:51 box dockerd-rootless.sh[707]: ${NAT_FATAL.replace(/"/g, '\\"')}'
echo 'Dec 08 08:46:51 box systemd[347]: Failed to start kriya-one-docker.service.'`,
  });
  uidmap(ne.fake);
  iptables(ne.fake);
  const l = linuxReleases(ne.dir, path.join(ne.dir, 'calls'));
  const env = { PATH: ne.PATH, ...l.env, KRIYA_ONE_SYSROOT: sysroot(ne.dir, { subids: true, apparmor: false }), XDG_CONFIG_HOME: path.join(ne.dir, 'xdg') };
  const r = install(['--yes', '--no-open', '--name', 'nostart', '--port', String(await installerPort())], { env, script: l.pinned });
  assert.equal(r.code, 1, r.out);
  const eng = path.join(r.home, 'Kriya', 'engine');
  const log = path.join(eng, 'dockerd.log');
  assert.ok(r.out.includes(`Kriya One's engine didn't start: ${NAT_FATAL}`), r.out);
  assert.ok(r.out.includes(`Its log: ${log}`), r.out);
  assert.ok(fs.existsSync(log), 'the log it names exists');
  assert.ok(fs.readFileSync(log, 'utf8').includes('failed to create NAT chain DOCKER'));
  assert.match(r.out, /iptables is missing: the admin step installs it \(sudo apt-get install iptables/);
  const rm = r.out.match(/To remove what it set up: (.*)$/m)?.[1];
  assert.ok(rm && rm.includes('systemctl --user disable --now kriya-one-docker') && rm.includes(`rm -rf "${eng}"`), r.out);
  assert.equal(spawnSync('sh', ['-c', rm], { env: { ...process.env, PATH: ne.PATH, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME } }).status, 0);
  assert.ok(!fs.existsSync(eng), 'the removal line removes ~/Kriya/engine');
  assert.ok(!fs.existsSync(path.join(env.XDG_CONFIG_HOME, 'systemd/user/kriya-one-docker.service')), 'and its user service');
  neverSudoOrBrew(ne.calls());
});

// WIN6 (0.4.15), seen in WSL on a GitHub runner: `kriya-one uninstall --purge --yes` ran the uninstall without --yes,
// so where a terminal is there (wsl.exe gives one) it asked "Also remove Kriya One's container engine?" and waited.
// --yes is no questions: the engine stays and it says how to remove it.
test('sh (WIN6): kriya-one uninstall --yes in a terminal asks nothing about the engine: it stays, with the line that removes it', { skip: (process.platform !== 'linux' && 'Linux') || (!which('script') && 'no script(1)') }, async () => {
  const ne = noEngineLinux();
  uidmap(ne.fake);
  iptables(ne.fake);
  const l = linuxReleases(ne.dir, path.join(ne.dir, 'calls'));
  const env = { PATH: ne.PATH, ...l.env, KRIYA_ONE_SYSROOT: sysroot(ne.dir, { subids: true, apparmor: false }) };
  const r = install(['--yes', '--no-open', '--name', 'tty', '--port', String(await installerPort())], { env, script: l.pinned });
  assert.equal(r.code, 0, r.out);
  const cli = path.join(r.home, '.local/bin/kriya-one');
  const u = install(['uninstall', '--name', 'tty', '--purge', '--yes'], { env, home: r.home, script: cli, tty: true });
  const out = u.out;
  assert.equal(u.code, 0, out);
  assert.doesNotMatch(out, /Also remove Kriya One's container engine/, 'asked despite --yes');
  assert.match(out, /Kriya One's container engine stays in .*Kriya\/engine\. To remove it: systemctl --user disable --now kriya-one-docker/);
  assert.match(out, /Deleted .*Kriya\/tty\./);
});

// ---------------------------------------------------------------- 0.4.11 smoke-test fixes (a real Mac, the desk)

// macOS's /bin/sh is bash 3.2: with a UTF-8 locale it reads a multibyte character right after $NAME as part of the
// name, so `"$KENG…"` under set -u died with "KENG…: unbound variable" (a real Mac). Every shipped shell script braces
// such a variable: ${KENG}…. Shipped: every tracked *.sh, and every tracked file with a sh/bash shebang.
test('shell scripts: no $VAR directly followed by a non-ASCII character (bash 3.2 reads it as part of the name)', () => {
  const files = spawnSync('git', ['ls-files'], { cwd: REPO, encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  const bad: string[] = [];
  for (const f of files) {
    const full = path.join(REPO, f);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
    const text = fs.readFileSync(full, 'utf8');
    if (!f.endsWith('.sh') && !/^#!\s*\S*\b(env\s+)?(ba|da)?sh\b/.test(text)) continue;
    text.split('\n').forEach((line, i) => {
      if (/\$[A-Za-z_][A-Za-z0-9_]*[^\x00-\x7F]/.test(line)) bad.push(`${f}:${i + 1}: ${line.trim().slice(0, 120)}`);
    });
  }
  assert.deepEqual(bad, [], `brace these (\${NAME}…):\n${bad.join('\n')}`);
});

/** A Mac with Docker Desktop installed (~/Applications/Docker.app) but stopped. `open -a` "starts" it: after `upAfter`
 *  seconds its docker answers (never, when upAfter is null). */
function macDockerDesktop(home: string, upAfter: number | null, arch: 'arm64' | 'x86_64' = 'arm64') {
  fs.mkdirSync(path.join(home, 'Applications', 'Docker.app'), { recursive: true });
  const flag = path.join(home, '.docker-desktop-up');
  const ne = noEngine({
    uname: macUname(arch),
    sysctl: macSysctl,
    sw_vers: '[ "$1" = -productVersion ] && echo 15.6.1',
    sudo: 'exit 1',
    brew: 'exit 1',
    open: upAfter === null ? 'exit 0' : `( sleep ${upAfter}; touch ${JSON.stringify(flag)} ) >/dev/null 2>&1 &\nexit 0`,
    docker: `[ -e ${JSON.stringify(flag)} ] || { echo "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?" >&2; exit 1; }\nexec ${JSON.stringify(path.join(BIN, 'docker'))} "$@"`,
  });
  return ne;
}

test('sh: macOS, Docker Desktop installed but stopped: the list says it WILL start it; it is started and waited for, and used (no Colima)', { skip: process.platform !== 'linux' && 'fakes uname on Linux' }, async () => {
  const home = path.join(ROOT, `home${++n}`);
  const ne = macDockerDesktop(home, 3);
  const r = install(['--yes', '--no-open', '--name', 'dd', '--port', String(await installerPort())], { env: { PATH: ne.PATH, KRIYA_ONE_DESKTOP_WAIT: '30' }, home });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Container engine:\s+Docker is installed but not running: will start it/);
  assert.doesNotMatch(r.out, /not running: started/);
  assert.match(r.out, /Docker is installed but not running: starting it and waiting for it \(up to 30 s\)/);
  assert.match(r.out, /Docker is running/);
  assert.match(ne.calls(), /^open -a .*Docker\.app$/m);
  assert.doesNotMatch(r.out, /installing Colima|Starting Colima/);
  assert.match(ne.calls(), /^docker info/m);
  assert.doesNotMatch(ne.calls(), /^colima /m);
  assert.match(r.out, /Kriya One: using docker/);
  assert.ok(runArgs(r).length === 1, r.out);
  neverSudoOrBrew(ne.calls());
});

test('sh: macOS, Docker Desktop installed but it does not start: waits (bounded), says so plainly, then installs Colima, saying why', { skip: process.platform !== 'linux' && 'fakes uname on Linux' }, async () => {
  const home = path.join(ROOT, `home${++n}`);
  const ne = macDockerDesktop(home, null);
  const m = macReleases(ne.dir, path.join(ne.dir, 'calls'));
  const t0 = Date.now();
  const r = install(['--yes', '--no-open', '--name', 'dd2', '--port', String(await installerPort())], { env: { PATH: ne.PATH, ...m.env, KRIYA_ONE_DESKTOP_WAIT: '3' }, home, script: m.pinned });
  assert.equal(r.code, 0, r.out);
  assert.ok(Date.now() - t0 >= 3000, 'it waited for Docker Desktop');
  const gave = r.out.indexOf("Docker didn't start within 3 s");
  const colima = r.out.indexOf("so Kriya One is installing Colima");
  assert.ok(gave > 0 && colima > gave, r.out);
  assert.match(r.out, /Docker didn't start within 3 s.*\n?.*Kriya One sets up its own engine \(Colima\) instead/);
  assert.match(ne.calls(), /^colima start /m);
  neverSudoOrBrew(ne.calls());
});

test('sh: macOS, uninstall while Docker Desktop is stopped and does not start: waits, then says plainly it did not start', { skip: process.platform !== 'linux' && 'fakes uname on Linux' }, async () => {
  const home = path.join(ROOT, `home${++n}`);
  const ne = macDockerDesktop(home, null);
  const t0 = Date.now();
  const r = install(['--uninstall', '--yes', '--name', 'dd3'], { env: { PATH: ne.PATH, KRIYA_ONE_DESKTOP_WAIT: '2' }, home });
  assert.notEqual(r.code, 0, r.out);
  assert.ok(Date.now() - t0 >= 2000, 'it waited for Docker Desktop');
  assert.match(r.out, /Docker didn't start within 2 s/);
  assert.doesNotMatch(r.out, /doesn't answer you/);
  neverSudoOrBrew(ne.calls());
});

test('sh: --check prints only the requirements list and exits 0, changing nothing', { skip: process.platform !== 'linux' && 'Linux' }, () => {
  const r = install(['--check']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /What Kriya One needs on this machine, and what is here:/);
  assert.match(r.out, /Container engine:\s+Docker .*running: used as it is/);
  assert.equal(r.calls.filter((c) => !['info', 'version'].includes(c[0]!)).length, 0, JSON.stringify(r.calls));
  assert.ok(!fs.existsSync(path.join(r.home, 'Kriya')), 'nothing written');
});

test('sh: --no-shortcut: the cheat sheet names no shortcut', async () => {
  const r = install([...BASE, '--no-shortcut', '--name', 'nosc', '--port', String(await installerPort())]);
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /on your Desktop and in your apps/);
  assert.match(r.out, /The control app: kriya-one panel/);
});

test('sh: the kriya-one folder already on PATH in the startup file: says so, writes nothing, never "added"', async () => {
  const home = path.join(ROOT, `home${++n}`);
  fs.mkdirSync(home, { recursive: true });
  const rc = path.join(home, '.bashrc');
  fs.writeFileSync(rc, 'export PATH="$HOME/.local/bin:$PATH"\n');
  const r = install([...BASE, '--no-shortcut', '--name', 'pa', '--port', String(await installerPort())], { home, env: { SHELL: '/bin/bash' } });
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /added to PATH in/);
  assert.match(r.out, /on PATH in .*\.bashrc already/);
  assert.equal(fs.readFileSync(rc, 'utf8'), 'export PATH="$HOME/.local/bin:$PATH"\n');
});

test('sh: the same install command again with a saved LOCAL image (no registry) keeps that image, never :latest', async () => {
  const port = await installerPort();
  const img = 'kriya-one:0.4.11-abcdef12-amd64';
  const first = install([...BASE, '--name', 'loc', '--port', String(port), '--image', img]);
  assert.equal(first.code, 0, first.out);
  assert.equal(lastRun(first).at(-1), img);
  const again = install([...BASE, '--name', 'loc'], { home: first.home });
  assert.equal(again.code, 0, again.out);
  assert.equal(lastRun(again).at(-1), img, again.out);
  assert.doesNotMatch(again.out, /kriya-one:latest/);
  assert.ok(!again.calls.some((c) => c[0] === 'pull' && c[1] === 'kriya-one:latest'), JSON.stringify(again.calls));
});

test('sh: Linux needing admin steps with --no-engine-setup: the list says they are not written (and nothing is)', { skip: process.platform !== 'linux' && 'Linux' }, async () => {
  const ne = noEngineLinux();
  iptables(ne.fake);
  const l = linuxReleases(ne.dir, path.join(ne.dir, 'calls'));
  const env = { PATH: ne.PATH, ...l.env, KRIYA_ONE_SYSROOT: sysroot(ne.dir, { subids: false, apparmor: true }) };
  const r = install(['--yes', '--no-open', '--no-engine-setup', '--name', 'adm0', '--port', String(await installerPort())], { env, script: l.pinned });
  assert.notEqual(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /written to a script/);
  assert.match(r.out, /Admin steps:\s+3 for Kriya One's own engine \(not written: --no-engine-setup\)/);
  assert.ok(!fs.existsSync(path.join(r.home, 'Kriya', 'setup-as-admin.sh')));
  neverSudoOrBrew(ne.calls());
});

test('install.sh: no engine code runs brew; sudo only in admin_steps_sudo, after showing the script; the pins are versions and sha256s', () => {
  const s = fs.readFileSync(SH, 'utf8');
  const fns = [...s.matchAll(/^((?:setup_mac_engine|setup_linux_engine|mac_[a-z_]+|linux_[a-z_]+|own_engine_[a-z_]+|engine_[a-z_]+|req_[a-z_]+|admin_script_write|find_engine)\(\) \{[\s\S]*?^\})/gm)].map((x) => x[1]!);
  assert.ok(fns.length >= 15, `found ${fns.length} engine functions`);
  for (const f of fns) {
    const code = f.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n').replace(/"[^"\n]*"/g, '""');
    assert.doesNotMatch(code, /\b(sudo|brew)\b/, f.slice(0, 80));
  }
  assert.doesNotMatch(s, /BREW_INSTALL|brew install|get\.docker\.com \| sudo|sudo docker/);
  // The one line of the script that runs sudo: in admin_steps_sudo, after the script is printed (sed) and agreed to.
  const runs = s.split('\n').filter((l) => !/^\s*#/.test(l) && /(^|[;&|{(]|\bthen|\bdo|\belse)\s*sudo\s/.test(l.replace(/"[^"\n]*"/g, '""').replace(/'[^'\n]*'/g, "''").trim()));
  assert.deepEqual(runs.map((l) => l.trim()), ['sudo sh "$1" || die "the admin steps failed (above): fix that, run sudo sh $1 again, then this installer"']);
  const fn = s.match(/^admin_steps_sudo\(\) \{[\s\S]*?^\}/m)![0];
  assert.ok(fn.indexOf("sed 's/^/    /' \"$1\"") < fn.indexOf('sudo sh "$1"'), 'shown before it runs');
  for (const k of ['DOCKER_LINUX_SHA256_X86_64', 'DOCKER_LINUX_SHA256_AARCH64', 'DOCKER_EXTRAS_SHA256_X86_64', 'DOCKER_EXTRAS_SHA256_AARCH64']) assert.match(PIN(k), /^[0-9a-f]{64}$/, k);
  for (const k of ['COLIMA', 'LIMA', 'DOCKER_CLI']) {
    assert.match(PIN(`${k}_VERSION`), /^\d+\.\d+\.\d+$/);
    for (const a of ['ARM64', 'X86_64']) assert.match(PIN(`${k}_SHA256_${a}`), /^[0-9a-f]{64}$/, `${k}_SHA256_${a}`);
  }
});

test('shellcheck deploy/one/install.sh (when shellcheck is installed)', { skip: !(process.env.SHELLCHECK || which('shellcheck')) && 'no shellcheck' }, () => {
  const r = spawnSync(process.env.SHELLCHECK || 'shellcheck', ['-s', 'sh', SH], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('install.ps1 is ASCII (Windows PowerShell 5.1 reads a file without a BOM as ANSI)', () => {
  assert.equal(/[^\x00-\x7f]/.test(fs.readFileSync(PS1, 'utf8')), false);
});

test('install.ps1 parses (pwsh)', { skip: !PWSH && 'no pwsh: install.ps1 not parsed here' }, () => {
  const r = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-Command', `$e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${PS1}', [ref]$null, [ref]$e); if ($e.Count) { $e | % { $_.ToString() }; exit 1 }`], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

// ---------------------------------------------------------------- server/oneinstall.ts: the disk soft cap

test('oneinstall: usage adds up the folders, the warning above 90 % of the cap', async () => {
  const { usage, warning } = await import('../server/oneinstall.ts');
  const d = fs.mkdtempSync(path.join(ROOT, 'disk-'));
  fs.mkdirSync(path.join(d, 'a/b'), { recursive: true });
  fs.writeFileSync(path.join(d, 'a/b/f'), Buffer.alloc(1024 * 1024, 1));
  fs.linkSync(path.join(d, 'a/b/f'), path.join(d, 'a/hard'));
  const u = await usage([d]);
  assert.ok(u.bytes >= 1024 * 1024 && u.bytes < 2 * 1024 * 1024, `hard links once: ${u.bytes}`);
  assert.equal(u.partial, false);
  assert.equal((await usage([d], Date.now() - 1)).partial, true, 'stops at the deadline');
  assert.equal(warning({ capGb: 50, usedGb: 44, freeGb: 100 }), null);
  assert.match(warning({ capGb: 50, usedGb: 45, freeGb: 100 })!, /45 GB of the 50 GB/);
  assert.match(warning({ capGb: null, usedGb: 45, freeGb: 1.5 })!, /1.5 GB free/);
});
