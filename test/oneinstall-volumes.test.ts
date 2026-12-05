import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { installerPort, tmpDir } from './harness.ts';

// SEC1 on Docker Desktop (Mac, Windows), 0.4.12: its bind mounts ("fakeowner") show file owners and modes but don't
// enforce them for a non-root user, so the agent user could read state.json (approvals, session tokens), .one (the
// password hash, secrets) and the browser profile. The installers (deploy/one/install.sh, install.ps1) probe that
// for real (root writes a 0600 file in the data folder, the agent's uid tries to read it) and, where it isn't
// enforced, put those three folders on per-instance Docker volumes (kriya-one-NAME-state, -one, -browser), which do
// enforce. Moving there: the data folder's copy is the newest when it isn't empty (a first move, or after a rollback
// to a container without volumes): copied in, checked, then emptied; going back to a container without them, the
// volumes are copied into the empty folders. Uninstall keeps them (and says so), --purge removes them; kriya-one
// backup saves them; config, status and list show them. Against test/fixtures/fake-docker.mjs; the copies
// themselves run in the real image in the release's e2e (trial) and the Mac kit.

const REPO = path.resolve(import.meta.dirname, '..');
const SH = path.join(REPO, 'deploy/one/install.sh');
const PS1 = path.join(REPO, 'deploy/one/install.ps1');
const ROOT = tmpDir('kriya-onevol-');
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
const gitShow = (f: string) => {
  const r = spawnSync('git', ['-C', REPO, 'show', `v0.4.11:${f}`], { encoding: 'utf8', maxBuffer: 1 << 24 });
  return r.status === 0 ? r.stdout : null;
};
const OLD_0411 = { sh: gitShow('deploy/one/install.sh'), pwsh: gitShow('deploy/one/install.ps1') };

type Run = { code: number | null; out: string; calls: string[][]; home: string; data: string };
let n = 0;
function run(shell: 'sh' | 'pwsh', args: string[], o: { env?: Record<string, string>; home?: string; script?: string; cli?: boolean } = {}): Run {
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
  const script = o.cli ? (shell === 'sh' ? path.join(home, '.local/bin/kriya-one') : path.join(env.LOCALAPPDATA!, 'Kriya', 'bin', 'kriya-one.ps1')) : (o.script ?? (shell === 'sh' ? SH : PS1));
  const r = shell === 'pwsh'
    ? spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', script, ...args], { env, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] })
    : spawnSync('sh', [script, ...args], { env, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
  const calls = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]);
  return { code: r.status, out: `${r.stdout}${r.stderr}`.replace(/\x1b\[[0-9;]*m/g, ''), calls, home, data: path.join(home, 'Kriya') };
}
const mainRuns = (r: Run) => r.calls.filter((c) => c[0] === 'run' && !c.includes('--rm'));
const helpers = (r: Run) => r.calls.filter((c) => c[0] === 'run' && c.includes('--rm'));
const probes = (r: Run) => helpers(r).filter((c) => c.join(' ').includes('kriya-perm-probe'));
const copies = (r: Run) => helpers(r).filter((c) => !c.join(' ').includes('kriya-perm-probe'));
const vols = (a: string[]) => a.filter((_, i) => a[i - 1] === '-v');
const idx = (r: Run, pred: (c: string[]) => boolean) => r.calls.findIndex(pred);
const savedEnv = (r: Run, name: string) => fs.readFileSync(path.join(r.data, name, 'kriya-one.env'), 'utf8');
const V = (name: string) => [`kriya-one-${name}-state`, `kriya-one-${name}-one`, `kriya-one-${name}-browser`];
const MOUNTS = (name: string) => [`kriya-one-${name}-state:/agent/state`, `kriya-one-${name}-one:/agent/.one`, `kriya-one-${name}-browser:/agent/tool-data/web-browser/profile`];
const UNENFORCED = { FAKE_DOCKER_PERMS: 'unenforced' };

for (const shell of ['sh', 'pwsh'] as const) {
  const skip = shell === 'pwsh' && !PWSH ? 'no pwsh (PWSH or pwsh on PATH): install.ps1 not executed' : false;
  const A = (sh: string[]) => (shell === 'sh' ? sh : sh.map((a) => (a.startsWith('--') ? `-${a.slice(2).replace(/(^|-)(\w)/g, (_, _d, c: string) => c.toUpperCase())}` : a)));
  const I = (args: string[], o: Parameters<typeof run>[2] = {}) => run(shell, A(args), o);
  const CLI = (args: string[], o: Parameters<typeof run>[2] = {}) => run(shell, shell === 'sh' ? args : A(args), { ...o, cli: true });
  const BASE = ['--yes', '--no-open'];

  test(`${shell}: permissions not enforced (Docker Desktop): a new install puts state, .one and the browser profile on volumes`, { skip }, async () => {
    const port = await installerPort();
    const r = I([...BASE, '--name', 'dd', '--port', String(port)], { env: UNENFORCED });
    assert.equal(r.code, 0, r.out);
    const data = path.join(r.data, 'dd', 'data');
    // The probe: root writes a 0600 file in the data folder, the agent's uid (no groups) tries to read it.
    const p = probes(r);
    assert.equal(p.length, 1, JSON.stringify(helpers(r)));
    assert.ok(vols(p[0]!).includes(`${data}:/agent`), JSON.stringify(p[0]));
    const ps = p[0]!.join(' ');
    assert.match(ps, /-u 0\b/);
    assert.match(ps, /chmod 600|chmod 0600/);
    assert.match(ps, /setpriv --reuid=1000 --regid=1000 --clear-groups/);
    // The volumes, labelled as this instance's.
    for (const v of V('dd')) {
      const c = r.calls.find((x) => x[0] === 'volume' && x[1] === 'create' && x.at(-1) === v);
      assert.ok(c, `${v} created: ${JSON.stringify(r.calls.filter((x) => x[0] === 'volume'))}`);
      assert.ok(c!.includes('one.kriya.instance=dd'), JSON.stringify(c));
    }
    // Their owners set before the first start (a copy helper on the data folder and the three volumes).
    const cp = copies(r);
    assert.equal(cp.length, 1, JSON.stringify(cp));
    assert.deepEqual(vols(cp[0]!).sort(), [`${data}:/src`, `kriya-one-dd-browser:/dst/prof`, `kriya-one-dd-one:/dst/one`, `kriya-one-dd-state:/dst/state`].sort());
    const main = mainRuns(r);
    assert.equal(main.length, 1);
    assert.ok(idx(r, (c) => c === cp[0]) < idx(r, (c) => c === main[0]), 'the helper before the container');
    for (const m of [`${data}:/agent`, ...MOUNTS('dd')]) assert.ok(vols(main[0]!).includes(m), `${m} in ${JSON.stringify(vols(main[0]!))}`);
    assert.match(savedEnv(r, 'dd'), /^KRIYA_ONE_VOLUMES=yes$/m);
    assert.match(r.out, /doesn.t enforce file permissions/);
    assert.match(r.out, /kriya-one-dd-state/);
    // kriya-one config, status and list show them.
    const cfg = CLI(['config', '--name', 'dd'], { home: r.home });
    assert.equal(cfg.code, 0, cfg.out);
    assert.match(cfg.out, /Docker volumes:? +kriya-one-dd-state, kriya-one-dd-one, kriya-one-dd-browser/);
    const st = CLI(['status', '--name', 'dd'], { home: r.home });
    assert.match(st.out, /kriya-one-dd-state/);
    const ls = CLI(['list'], { home: r.home });
    assert.equal(ls.code, 0, ls.out);
    assert.match(ls.out, /FILES/);
    assert.match(ls.out.split('\n').find((l) => / dd /.test(l)) ?? '', /volumes/);
    // A recreate (kriya-one config) keeps them: no new probe, no new volumes.
    const again = CLI(['config', '--name', 'dd', '--memory', '4g', '--yes'], { home: r.home, env: UNENFORCED });
    assert.equal(again.code, 0, again.out);
    assert.equal(probes(again).length, 0, 'saved: not probed again');
    assert.equal(again.calls.filter((c) => c[0] === 'volume' && c[1] === 'create').length, 0);
    for (const m of MOUNTS('dd')) assert.ok(vols(mainRuns(again)[0]!).includes(m), m);
  });

  test(`${shell}: permissions enforced (Linux): no volumes, the data folder as before`, { skip }, async () => {
    const port = await installerPort();
    const r = I([...BASE, '--name', 'lx', '--port', String(port)]);
    assert.equal(r.code, 0, r.out);
    assert.equal(probes(r).length, 1);
    assert.equal(r.calls.filter((c) => c[0] === 'volume' && c[1] === 'create').length, 0);
    assert.equal(copies(r).length, 0);
    assert.ok(!vols(mainRuns(r)[0]!).some((v) => v.startsWith('kriya-one-lx-')), JSON.stringify(vols(mainRuns(r)[0]!)));
    assert.match(savedEnv(r, 'lx'), /^KRIYA_ONE_VOLUMES=auto$/m);
    // --volumes yes: on volumes without asking the probe; --volumes no: never, and the probe isn't run.
    const yes = I([...BASE, '--name', 'lx', '--volumes', 'yes'], { home: r.home });
    assert.equal(yes.code, 0, yes.out);
    assert.equal(probes(yes).length, 0);
    for (const m of MOUNTS('lx')) assert.ok(vols(mainRuns(yes)[0]!).includes(m), m);
    assert.match(savedEnv(r, 'lx'), /^KRIYA_ONE_VOLUMES=yes$/m);
    const port2 = await installerPort();
    const no = I([...BASE, '--name', 'nv', '--port', String(port2), '--volumes', 'no'], { env: UNENFORCED });
    assert.equal(no.code, 0, no.out);
    assert.equal(probes(no).length, 0);
    assert.ok(!vols(mainRuns(no)[0]!).some((v) => v.startsWith('kriya-one-nv-')));
    assert.match(savedEnv(no, 'nv'), /^KRIYA_ONE_VOLUMES=no$/m);
    assert.match(no.out, /(--volumes|-Volumes) no:/);
    const bad = I([...BASE, '--name', 'bv', '--volumes', 'maybe']);
    assert.notEqual(bad.code, 0);
    assert.match(bad.out, /(--volumes|-Volumes)/);
  });

  test(`${shell}: the probe can't run: Docker Desktop is taken as not enforcing, another engine as enforcing (said either way)`, { skip }, async () => {
    const port = await installerPort();
    const dd = I([...BASE, '--name', 'pf', '--port', String(port)], { env: { FAKE_DOCKER_PERMS: 'fail', FAKE_DOCKER_OS: 'Docker Desktop' } });
    assert.equal(dd.code, 0, dd.out);
    assert.match(dd.out, /couldn.t test/);
    for (const m of MOUNTS('pf')) assert.ok(vols(mainRuns(dd)[0]!).includes(m), m);
    const port2 = await installerPort();
    const lx = I([...BASE, '--name', 'pg', '--port', String(port2)], { env: { FAKE_DOCKER_PERMS: 'fail' } });
    assert.equal(lx.code, 0, lx.out);
    assert.match(lx.out, /couldn.t test/);
    assert.ok(!vols(mainRuns(lx)[0]!).some((v) => v.startsWith('kriya-one-pg-')));
  });

  test(`${shell}: upgrade from 0.4.11 on Docker Desktop: moved to volumes (owners set), rollback copies them back, forward again`, { skip: skip || (!OLD_0411[shell] && 'no v0.4.11 in this git checkout') }, async () => {
    const port = await installerPort();
    const old = path.join(ROOT, `install-0411.${shell === 'sh' ? 'sh' : 'ps1'}`);
    fs.writeFileSync(old, OLD_0411[shell]!);
    const first = I([...BASE, '--name', 'mac', '--port', String(port), '--image', 'example.org/kriya-one:0.4.11'], { script: old });
    assert.equal(first.code, 0, first.out);
    const data = path.join(first.data, 'mac', 'data');
    const up = I(['--upgrade', '--yes', '--no-open', '--name', 'mac', '--image', 'example.org/kriya-one:0.4.12'], { home: first.home, env: UNENFORCED });
    assert.equal(up.code, 0, up.out);
    assert.equal(probes(up).length, 1);
    const stop = idx(up, (c) => c[0] === 'stop' && c[1] === 'kriya-one-mac');
    const cp = copies(up);
    assert.equal(cp.length, 1, JSON.stringify(helpers(up)));
    const at = idx(up, (c) => c === cp[0]);
    assert.ok(stop >= 0 && at > stop, 'copied after the old container stopped');
    assert.ok(at < idx(up, (c) => c === mainRuns(up)[0]), 'and before the new one');
    assert.equal(cp[0]!.at(-3), 'example.org/kriya-one:0.4.12', 'in the new image (its users: upa, kriya-browser)');
    const s = cp[0]!.at(-1)!;
    // The data folder's copy is the newest when it isn't empty: the volume emptied, copied, checked, then the folder emptied.
    assert.match(s, /cp -a/);
    assert.match(s, /diff -r/);
    assert.ok(s.indexOf('diff -r') < s.lastIndexOf('-delete'), 'the folder emptied only after the check');
    for (const want of [/-name conf -prune/, /rm -f \/dst\/state\/\.agent\.lock/, /\/src\/state/,/\/src\/\.one/, /\/src\/tool-data\/web-browser\/profile/, /upa:agent/, /kriya-browser:agent/, /chmod 1775/, /chmod 700/, /chmod 600/]) assert.match(s, want);
    for (const m of MOUNTS('mac')) assert.ok(vols(mainRuns(up)[0]!).includes(m), m);
    assert.match(up.out, /moved to Docker volumes|on Docker volumes/);

    // Rollback to the 0.4.11 container (no volumes): the volumes copied back into the empty folders, in its image.
    const back = I(['--rollback', '--no-open', '--name', 'mac'], { home: first.home });
    assert.equal(back.code, 0, back.out);
    const bc = copies(back);
    assert.equal(bc.length, 1, JSON.stringify(helpers(back)));
    const start = idx(back, (c) => c[0] === 'start' && c[1] === 'kriya-one-mac');
    assert.ok(idx(back, (c) => c === bc[0]) < start, 'copied back before it starts');
    assert.ok(vols(bc[0]!).includes(`${data}:/dst`));
    for (const v of ['kriya-one-mac-state:/src/state:ro', 'kriya-one-mac-one:/src/one:ro', 'kriya-one-mac-browser:/src/prof:ro']) assert.ok(vols(bc[0]!).includes(v), v);
    assert.equal(bc[0]!.at(-3), 'example.org/kriya-one:0.4.11', 'in the old image (its users)');
    const bs = bc[0]!.at(-1)!;
    assert.match(bs, /ls -A/, 'only into an empty folder');
    assert.match(bs, /id upa .*\|\| chown -R -h agent:agent/, 'an image without upa (0.4.11): everything the agent\'s again');
    assert.match(back.out, /copied back/);

    // Forward again (rollback swaps): the data folder (what 0.4.11 changed) into the volumes again.
    const fwd = I(['--rollback', '--no-open', '--name', 'mac'], { home: first.home });
    assert.equal(fwd.code, 0, fwd.out);
    const fc = copies(fwd);
    assert.equal(fc.length, 1, JSON.stringify(helpers(fwd)));
    assert.ok(idx(fwd, (c) => c === fc[0]) < idx(fwd, (c) => c[0] === 'start' && c[1] === 'kriya-one-mac'));
    assert.ok(vols(fc[0]!).includes(`${data}:/src`));
    assert.match(fc[0]!.at(-1)!, /diff -r/);
  });

  test(`${shell}: a failed copy to the volumes stops the upgrade and starts the old container as it was`, { skip }, async () => {
    const port = await installerPort();
    const first = I([...BASE, '--name', 'cf', '--port', String(port), '--volumes', 'no']);
    assert.equal(first.code, 0, first.out);
    const up = I(['--upgrade', '--yes', '--no-open', '--name', 'cf', '--volumes', 'yes'], { home: first.home, env: { FAKE_DOCKER_HELPER_FAIL: '1' } });
    assert.notEqual(up.code, 0);
    assert.equal(mainRuns(up).length, 0, 'no new container');
    assert.ok(up.calls.some((c) => c[0] === 'start' && c[1] === 'kriya-one-cf'), 'the old one started again');
    assert.match(up.out, /couldn.t move/);
  });

  test(`${shell}: a failed upgrade after the move: the old container (no volumes) gets the data back first`, { skip }, async () => {
    const port = await installerPort();
    const first = I([...BASE, '--name', 'fu', '--port', String(port), '--volumes', 'no']);
    assert.equal(first.code, 0, first.out);
    const up = I(['--upgrade', '--yes', '--no-open', '--name', 'fu', '--volumes', 'yes'], { home: first.home, env: { FAKE_DOCKER_RUN_FAIL: '1' } });
    assert.notEqual(up.code, 0);
    const cp = copies(up);
    assert.equal(cp.length, 2, JSON.stringify(helpers(up)));
    assert.ok(vols(cp[1]!).includes(`${path.join(first.data, 'fu', 'data')}:/dst`), 'back into the data folder');
    assert.ok(idx(up, (c) => c === cp[1]) < idx(up, (c) => c[0] === 'start' && c[1] === 'kriya-one-fu'));
  });

  test(`${shell}: uninstall keeps the volumes and says so; --purge removes them; kriya-one backup saves them`, { skip }, async () => {
    const port = await installerPort();
    const r = I([...BASE, '--name', 'gv', '--port', String(port)], { env: UNENFORCED });
    assert.equal(r.code, 0, r.out);
    const bk = CLI(['backup', '--name', 'gv'], { home: r.home });
    assert.equal(bk.code, 0, bk.out);
    const h = copies(bk);
    assert.equal(h.length, 1, JSON.stringify(bk.calls));
    for (const v of ['kriya-one-gv-state:/v/state:ro', 'kriya-one-gv-one:/v/one:ro', 'kriya-one-gv-browser:/v/browser:ro']) assert.ok(vols(h[0]!).includes(v), v);
    assert.ok(vols(h[0]!).includes(`${path.join(r.data, 'gv', 'backups')}:/out`), JSON.stringify(vols(h[0]!)));
    assert.match(h[0]!.at(-1)!, /tar /);
    assert.match(bk.out, /backups[\\/]kriya-one-gv-volumes-\d{8}-\d{6}\.tar/);
    assert.ok(!vols(h[0]!).some((v) => v.startsWith(`${path.join(r.data, 'gv', 'data')}:`)), 'never into the folder the container sees');

    const gone = I(['--uninstall', '--name', 'gv'], { home: r.home });
    assert.equal(gone.code, 0, gone.out);
    assert.equal(gone.calls.filter((c) => c[0] === 'volume' && c[1] === 'rm').length, 0);
    assert.match(gone.out, /kriya-one-gv-state, kriya-one-gv-one, kriya-one-gv-browser/);
    assert.match(gone.out, /--purge/);

    const port2 = await installerPort();
    const p = I([...BASE, '--name', 'pv', '--port', String(port2)], { env: UNENFORCED });
    assert.equal(p.code, 0, p.out);
    const purge = CLI(['uninstall', '--name', 'pv', '--purge', '--yes'], { home: p.home });
    assert.equal(purge.code, 0, purge.out);
    const rm = purge.calls.filter((c) => c[0] === 'volume' && c[1] === 'rm').flatMap((c) => c.slice(2).filter((a) => !a.startsWith('-')));
    assert.deepEqual(rm.sort(), V('pv').sort());
    assert.match(purge.out, /removed the Docker volumes/);
  });
}

test('install.sh and install.ps1 name the same volumes and the same probe', () => {
  const sh = fs.readFileSync(SH, 'utf8');
  const ps = fs.readFileSync(PS1, 'utf8');
  for (const s of [sh, ps]) {
    for (const want of ['-state', '-one', '-browser', '/agent/tool-data/web-browser/profile', 'kriya-perm-probe', 'setpriv --reuid=1000 --regid=1000 --clear-groups', 'KRIYA_ONE_VOLUMES']) assert.ok(s.includes(want), want);
  }
  // The probe and the two copies run in the image as they are written: word for word the same in both, and with no
  // quotes (Windows PowerShell 5.1 passes double quotes to docker unescaped; sh keeps them in single quotes).
  for (const [shVar, psVar] of [['PERM_PROBE', 'PermProbe'], ['VOL_TO', 'VolToSh'], ['VOL_BACK', 'VolBackSh']] as const) {
    const a = sh.match(new RegExp(`^${shVar}='([\\s\\S]*?)'$`, 'm'))?.[1];
    const b = ps.match(new RegExp(`^  \\$${psVar} = @'\\n([\\s\\S]*?)\\n'@$`, 'm'))?.[1];
    assert.ok(a && b, `${shVar} / $${psVar} found`);
    assert.equal(b, a, `${shVar}: install.ps1 has install.sh's`);
    assert.doesNotMatch(a, /["']/, `${shVar}: no quotes`);
  }
});
