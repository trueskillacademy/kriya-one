import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { installerPort, machineLock, tmpDir } from './harness.ts';

// The one-line installer (deploy/one/install.sh, POSIX sh; deploy/one/install.ps1, PowerShell) against a fake
// `docker` first on PATH (test/fixtures/fake-docker.mjs: logs its argv, keeps containers, listens like Kriya One on
// the panel port), with real curl. The docker run arguments for the defaults, limits and a shared folder, host
// network; the refusals; --upgrade / --rollback / --uninstall; a download cut short runs nothing; shellcheck when it
// is installed; and the same for install.ps1 when pwsh is (PWSH, or pwsh on PATH). Also server/oneinstall.ts, the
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
function install(args: string[], o: { env?: Record<string, string>; home?: string; script?: string; shell?: 'sh' | 'pwsh' } = {}): Run {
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
    : spawnSync('sh', [o.script ?? SH, ...args], { env, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
  const calls = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]);
  return { code: r.status, out: `${r.stdout}${r.stderr}`, calls, home, data, log };
}
const runArgs = (r: Run) => r.calls.filter((c) => c[0] === 'run');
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
    const run = i((c) => c[0] === 'run');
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

    const gone = I(['--uninstall', '--name', 'up'], { home: first.home });
    assert.equal(gone.code, 0, gone.out);
    const rms = gone.calls.filter((c) => c[0] === 'rm').map((c) => c[c.length - 1]!);
    assert.ok(rms.includes('kriya-one-up') && rms.some((x) => /^kriya-one-up-old-/.test(x)), JSON.stringify(rms));
    assert.ok(fs.existsSync(path.join(first.data, 'up', 'data')), 'the data stays');
    assert.ok(fs.existsSync(path.join(first.data, 'up', 'kriya-one.env')));
    assert.match(gone.out, /still in/);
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
      if (['docker', 'podman', 'sudo', 'brew', 'colima'].includes(f) || fs.existsSync(path.join(tools, f))) continue;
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

test('sh: Linux without Docker: says so, installs Docker Engine with get.docker.com and sudo, then runs on it', { skip: process.platform !== 'linux' && 'Linux' }, async () => {
  const ne = noEngine({ sudo: 'exec "$@"', usermod: 'exit 0', systemctl: 'exit 0' });
  const getDocker = path.join(ne.dir, 'get-docker.sh');
  fs.writeFileSync(getDocker, `echo "get-docker ran as $(id -un)" >> ${JSON.stringify(path.join(ne.dir, 'calls'))}\n${ne.installDocker}\n`);
  const port = await installerPort();
  const r = install(['--yes', '--no-open', '--name', 'fresh', '--port', String(port)], { env: { PATH: ne.PATH, KRIYA_ONE_GET_DOCKER: `file://${getDocker}` } });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /needs Docker Engine, which isn't installed\. It will install it with Docker's own script .* sudo will ask for your password/);
  assert.match(ne.calls(), /^sudo sh .*\nget-docker ran/m);
  assert.match(ne.calls(), /sudo usermod -aG docker /);
  assert.match(r.out, /Kriya One: using sudo docker/);
  assert.match(r.out, /Log out and in once/);
  assert.ok(hasPair(lastRun(r), '-p', `127.0.0.1:${port}:7800`));
  // --no-engine-setup: the old message, nothing installed.
  const ne2 = noEngine({ sudo: 'exec "$@"' });
  const off = install(['--yes', '--no-open', '--no-engine-setup', '--name', 'fresh2', '--port', String(await installerPort())], { env: { PATH: ne2.PATH, KRIYA_ONE_GET_DOCKER: `file://${getDocker}` } });
  assert.notEqual(off.code, 0);
  assert.match(off.out, /needs Docker or Podman: e\.g\. curl -fsSL https:\/\/get\.docker\.com/);
  assert.equal(ne2.calls(), '');
});

test('sh: macOS without Docker: Colima and docker from Homebrew, the VM sized from the answers', { skip: process.platform !== 'linux' && 'fakes uname on Linux' }, async () => {
  const ne = noEngine({
    uname: 'case "$1" in -s) echo Darwin ;; -m) echo arm64 ;; *) echo Darwin ;; esac',
    sysctl: 'case "$2" in hw.ncpu) echo 10 ;; hw.memsize) echo 17179869184 ;; esac',
    colima: 'exit 0',
  });
  // brew is there; `brew install colima docker` puts docker on PATH.
  fs.writeFileSync(path.join(ne.fake, 'brew'), `#!/bin/sh\necho "brew $*" >> "${ne.dir}/calls"\ncase "$1" in shellenv) echo ':' ;; install) ${ne.installDocker} ;; esac\n`);
  fs.chmodSync(path.join(ne.fake, 'brew'), 0o755);
  const r = install(['--yes', '--no-open', '--name', 'mac', '--port', String(await installerPort()), '--memory', '6g', '--cpus', '4', '--disk', '80'], { env: { PATH: ne.PATH } });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /install Colima and the docker command with Homebrew, and start Colima with 8 GB of memory, 4 CPUs and a 100 GB disk/);
  assert.match(ne.calls(), /brew install colima docker\ncolima start --cpu 4 --memory 8 --disk 100/);
  assert.ok(hasPair(lastRun(r), '--memory', '6g'));
  // --engine apple: not yet.
  const ne2 = noEngine({ uname: 'case "$1" in -s) echo Darwin ;; *) echo arm64 ;; esac' });
  const apple = install(['--yes', '--no-open', '--engine', 'apple', '--name', 'mac2', '--port', String(await installerPort())], { env: { PATH: ne2.PATH } });
  assert.notEqual(apple.code, 0);
  assert.match(apple.out, /--engine apple .* isn't supported yet/);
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
