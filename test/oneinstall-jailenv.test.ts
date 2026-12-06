import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { installerPort, tmpDir } from './harness.ts';

// JAIL-NET (0.4.14): the command jail's container settings survive an update. Up to 0.4.13 kriya-one.env held a fixed
// key set and create_container passed no other -e, so KRIYA_JAIL_NET / KRIYA_JAIL_HOSTS / KRIYA_JAIL_PASS_ENV given by
// hand were lost on the next update or config. Now install.sh and install.ps1 take them from the run's environment,
// save them in kriya-one.env and pass them on every create; set to empty in a run, one is removed. Never taken from
// the old container (docker inspect): only what is saved. Values with a line break or odd characters are refused.
// KRIYA_JAIL=off is not one of them (turning the jail off stays a one-off, never saved). Against fake-docker.

const REPO = path.resolve(import.meta.dirname, '..');
const SH = path.join(REPO, 'deploy/one/install.sh');
const PS1 = path.join(REPO, 'deploy/one/install.ps1');
const ROOT = tmpDir('kriya-jailenv-');
const BIN = path.join(ROOT, 'bin');
fs.mkdirSync(BIN, { recursive: true });
fs.copyFileSync(path.join(REPO, 'test/fixtures/fake-docker.mjs'), path.join(BIN, 'docker'));
fs.chmodSync(path.join(BIN, 'docker'), 0o755);
const PANEL = path.join(BIN, 'fake-kriya-one-panel');
fs.writeFileSync(PANEL, '#!/bin/sh\necho fake kriya-one-panel\n', { mode: 0o755 });
const PIDS = path.join(ROOT, 'pids');
after(() => {
  for (const p of (fs.existsSync(PIDS) ? fs.readFileSync(PIDS, 'utf8') : '').split('\n').filter(Boolean)) {
    try {
      process.kill(Number(p));
    } catch {}
  }
});
const which = (cmd: string) => (process.env.PATH ?? '').split(':').map((d) => path.join(d, cmd)).find((p) => fs.existsSync(p)) ?? '';
const PWSH = process.env.PWSH || which('pwsh');

type Run = { code: number | null; out: string; calls: string[][]; home: string; data: string };
let n = 0;
function run(shell: 'sh' | 'pwsh', args: string[], o: { env?: Record<string, string>; home?: string } = {}): Run {
  const home = o.home ?? path.join(ROOT, `home${++n}`);
  fs.mkdirSync(home, { recursive: true });
  const log = path.join(home, 'docker.log');
  fs.writeFileSync(log, '');
  const env: Record<string, string> = {
    PATH: `${BIN}:${process.env.PATH}`,
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    TZ: 'UTC',
    FAKE_DOCKER_LOG: log,
    FAKE_DOCKER_STATE: path.join(home, 'docker.json'),
    FAKE_DOCKER_PIDS: PIDS,
    KRIYA_ONE_WAIT: '20',
    KRIYA_TAILSCALE: path.join(home, 'no-tailscale'),
    KRIYA_ONE_PANEL: PANEL,
    KRIYA_ONE_DOWNLOAD: 'http://127.0.0.1:1',
    ...o.env,
  };
  for (const k of ['KRIYA_JAIL_NET', 'KRIYA_JAIL_HOSTS', 'KRIYA_JAIL_PASS_ENV', 'KRIYA_JAIL']) if (!(o.env && k in o.env)) delete env[k];
  const r = shell === 'pwsh'
    ? spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', PS1, ...args], { env, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] })
    : spawnSync('sh', [SH, ...args], { env, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
  const calls = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]);
  return { code: r.status, out: `${r.stdout}${r.stderr}`.replace(/\x1b\[[0-9;]*m/g, ''), calls, home, data: path.join(home, 'Kriya') };
}
const mainRun = (r: Run) => r.calls.filter((c) => c[0] === 'run' && !c.includes('--rm')).at(-1) ?? [];
const envs = (a: string[]) => a.filter((_, i) => a[i - 1] === '-e');
const jailEnvs = (a: string[]) => envs(a).filter((e) => e.startsWith('KRIYA_JAIL'));
const saved = (r: Run, name: string) => fs.readFileSync(path.join(r.data, name, 'kriya-one.env'), 'utf8');

const HOSTS = 'host.docker.internal:8150,192.168.1.15:8197,*.example.org';

for (const shell of ['sh', 'pwsh'] as const) {
  const skip = shell === 'pwsh' && !PWSH ? 'no pwsh (PWSH or pwsh on PATH): install.ps1 not executed' : false;
  const A = (sh: string[]) => (shell === 'sh' ? sh : sh.map((a) => (a.startsWith('--') ? `-${a.slice(2).replace(/(^|-)(\w)/g, (_, _d, c: string) => c.toUpperCase())}` : a)));
  const I = (args: string[], o: Parameters<typeof run>[2] = {}) => run(shell, A(args), o);
  const BASE = ['--yes', '--no-open'];

  test(`${shell}: KRIYA_JAIL_* given at install are saved and passed on; an update without them keeps them; empty removes one`, { skip }, async () => {
    const port = await installerPort();
    const r = I([...BASE, '--name', 'jn', '--port', String(port)], { env: { KRIYA_JAIL_HOSTS: HOSTS, KRIYA_JAIL_NET: 'full', KRIYA_JAIL_PASS_ENV: 'GH_TOKEN,NPM_TOKEN' } });
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(jailEnvs(mainRun(r)).sort(), [`KRIYA_JAIL_HOSTS=${HOSTS}`, 'KRIYA_JAIL_NET=full', 'KRIYA_JAIL_PASS_ENV=GH_TOKEN,NPM_TOKEN'].sort(), JSON.stringify(mainRun(r)));
    const env = saved(r, 'jn');
    assert.match(env, new RegExp(`^KRIYA_JAIL_HOSTS=${HOSTS.replace(/[.*]/g, '\\$&')}$`, 'm'));
    assert.match(env, /^KRIYA_JAIL_NET=full$/m);
    assert.match(env, /^KRIYA_JAIL_PASS_ENV=GH_TOKEN,NPM_TOKEN$/m);

    // An update with nothing in the environment: the saved ones again.
    const up = I(['--upgrade', ...BASE, '--name', 'jn'], { home: r.home });
    assert.equal(up.code, 0, up.out);
    assert.deepEqual(jailEnvs(mainRun(up)).sort(), [`KRIYA_JAIL_HOSTS=${HOSTS}`, 'KRIYA_JAIL_NET=full', 'KRIYA_JAIL_PASS_ENV=GH_TOKEN,NPM_TOKEN'].sort());

    // KRIYA_JAIL_NET= (empty) in a run removes it: back to the allow-list; the others stay.
    const clr = I(['--upgrade', ...BASE, '--name', 'jn'], { home: r.home, env: { KRIYA_JAIL_NET: '' } });
    assert.equal(clr.code, 0, clr.out);
    assert.deepEqual(jailEnvs(mainRun(clr)).sort(), [`KRIYA_JAIL_HOSTS=${HOSTS}`, 'KRIYA_JAIL_PASS_ENV=GH_TOKEN,NPM_TOKEN'].sort());
    assert.doesNotMatch(saved(clr, 'jn'), /^KRIYA_JAIL_NET=/m);
    // …and a later update doesn't bring it back.
    const again = I(['--upgrade', ...BASE, '--name', 'jn'], { home: r.home });
    assert.equal(again.code, 0, again.out);
    assert.ok(!jailEnvs(mainRun(again)).some((e) => e.startsWith('KRIYA_JAIL_NET=')), JSON.stringify(mainRun(again)));
  });

  test(`${shell}: a KRIYA_JAIL_* value with a line break or odd characters is refused; KRIYA_JAIL=off is never saved`, { skip }, async () => {
    const port = await installerPort();
    for (const bad of [{ KRIYA_JAIL_HOSTS: 'a.example.org\nKRIYA_ONE_IMAGE=evil' }, { KRIYA_JAIL_HOSTS: 'a.example.org;rm -rf /' }, { KRIYA_JAIL_NET: 'open' }, { KRIYA_JAIL_PASS_ENV: 'GH TOKEN' }] as Record<string, string>[]) {
      const r = I([...BASE, '--name', `bad${port}`, '--port', String(port)], { env: bad });
      assert.notEqual(r.code, 0, `${JSON.stringify(bad)} accepted: ${r.out}`);
      assert.match(r.out, /KRIYA_JAIL_\w+/, r.out);
      assert.equal(mainRun(r).length, 0, 'no container made');
    }
    const ok = I([...BASE, '--name', 'off', '--port', String(port)], { env: { KRIYA_JAIL: 'off' } });
    assert.equal(ok.code, 0, ok.out);
    assert.doesNotMatch(saved(ok, 'off'), /^KRIYA_JAIL/m);
  });

  test(`${shell}: nothing comes from the old container: KRIYA_JAIL_NET set on it by hand (not saved) is dropped by an update`, { skip }, async () => {
    const port = await installerPort();
    const r = I([...BASE, '--name', 'shim', '--port', String(port)]);
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(jailEnvs(mainRun(r)), []);
    assert.doesNotMatch(saved(r, 'shim'), /^KRIYA_JAIL/m);
    // A one-off container made by hand with the env (as the therapist's shim did): fake-docker keeps its Env.
    const st = path.join(r.home, 'docker.json');
    const j = JSON.parse(fs.readFileSync(st, 'utf8'));
    const c = (j.containers ?? {})['kriya-one-shim'];
    assert.ok(c, Object.keys(j.containers ?? {}).join(','));
    c.args.splice(c.args.length - 1, 0, '-e', 'KRIYA_JAIL_NET=full');
    fs.writeFileSync(st, JSON.stringify(j));
    const up = I(['--upgrade', ...BASE, '--name', 'shim'], { home: r.home });
    assert.equal(up.code, 0, up.out);
    assert.deepEqual(jailEnvs(mainRun(up)), [], 'KRIYA_JAIL_NET=full is not carried over from the old container');
  });
}
