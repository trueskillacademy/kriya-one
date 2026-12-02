import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { installerPort, tmpDir } from './harness.ts';

// 0.4.9 R8, the host side (deploy/one/install.sh as the kriya-one command): vocab, brand, join-code and
// config --host-ports run server/onecli-run.ts in the container as services/voice do (the same checks and --name);
// a file on this machine (vocab import FILE, brand --logo FILE) goes in on stdin; brand --accent/--display-name
// (the badge the installer sets) recreate the container like kriya-one config; config --host-ports offers the restart
// its firewall needs, or rides on the recreate when other options change too. The engine is
// test/fixtures/fake-docker.mjs (FAKE_DOCKER_CLI_STDIN: what `exec -i` got). The server side: onecli-r8.test.ts.

const REPO = path.resolve(import.meta.dirname, '..');
const SH = path.join(REPO, 'deploy/one/install.sh');
const ROOT = tmpDir('kriya-oner8sh-');
const BIN = path.join(ROOT, 'bin');
fs.mkdirSync(BIN, { recursive: true });
fs.copyFileSync(path.join(REPO, 'test/fixtures/fake-docker.mjs'), path.join(BIN, 'docker'));
fs.chmodSync(path.join(BIN, 'docker'), 0o755);
const TS = path.join(BIN, 'fake-tailscale');
fs.copyFileSync(path.join(REPO, 'test/fixtures/fake-tailscale.mjs'), TS);
fs.chmodSync(TS, 0o755);
const PIDS = path.join(ROOT, 'pids');
after(() => {
  for (const p of (fs.existsSync(PIDS) ? fs.readFileSync(PIDS, 'utf8') : '').split('\n').filter(Boolean)) {
    try {
      process.kill(Number(p));
    } catch {}
  }
});

const HOME = path.join(ROOT, 'home');
fs.mkdirSync(HOME, { recursive: true });
const LOG = path.join(HOME, 'docker.log');
const STDIN = path.join(HOME, 'stdin');
const ENV = {
  PATH: `${BIN}:${process.env.PATH}`,
  HOME,
  TZ: 'UTC',
  FAKE_DOCKER_LOG: LOG,
  FAKE_DOCKER_STATE: path.join(HOME, 'docker.json'),
  FAKE_DOCKER_PIDS: PIDS,
  FAKE_DOCKER_CLI_STDIN: STDIN,
  KRIYA_ONE_WAIT: '20',
  KRIYA_TAILSCALE: TS,
  FAKE_TS_STATE: path.join(HOME, 'ts.json'),
  FAKE_TS_LOG: path.join(HOME, 'ts.log'),
};
const CLI = '/opt/upa/server/onecli-run.ts';
type Run = { code: number | null; out: string; calls: string[][] };
function run(args: string[], o: { cli?: boolean; env?: Record<string, string>; input?: string } = {}): Run {
  fs.writeFileSync(LOG, '');
  fs.rmSync(STDIN, { force: true });
  const r = spawnSync('sh', [o.cli === false ? SH : path.join(HOME, '.local/bin/kriya-one'), ...args], { env: { ...ENV, ...o.env }, input: o.input ?? '', encoding: 'utf8', timeout: 90_000 });
  return { code: r.status, out: `${r.stdout}${r.stderr}`.replace(/\x1b\[[0-9;]*m/g, ''), calls: fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]) };
}
const execs = (r: Run) => r.calls.filter((c) => c[0] === 'exec' && c.includes('node'));
const envOf = (a: string[]) => Object.fromEntries(a.flatMap((x, i) => (a[i - 1] === '-e' ? [[x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]] : [])));

test('R8 (sh): vocab, brand, join-code and config --host-ports from the host', { timeout: 300_000 }, async () => {
  const inst = run(['--yes', '--no-open', '--name', 'r8', '--port', String(await installerPort())], { cli: false });
  assert.equal(inst.code, 0, inst.out);

  // vocab list: as services list (no stdin).
  const ls = run(['vocab', 'list'], { env: { FAKE_DOCKER_CLI_OUT: 'Kriya: kria' } });
  assert.equal(ls.code, 0, ls.out);
  assert.deepEqual(execs(ls), [['exec', '-u', 'upa', 'kriya-one-r8', 'node', CLI, 'vocab', 'list']]);
  assert.match(ls.out, /Kriya: kria/);
  // vocab import FILE: the file on this machine goes in on stdin, as "-".
  const words = path.join(HOME, 'words.txt');
  fs.writeFileSync(words, 'Kubernetes: cuber netties\nGranite\n');
  const imp = run(['vocab', 'import', '--replace', words]);
  assert.equal(imp.code, 0, imp.out);
  assert.deepEqual(execs(imp), [['exec', '-i', '-u', 'upa', 'kriya-one-r8', 'node', CLI, 'vocab', 'import', '--replace', '-']]);
  assert.equal(fs.readFileSync(STDIN, 'utf8'), 'Kubernetes: cuber netties\nGranite\n');
  // vocab import -: this command's own stdin (a pipe).
  const pipe = run(['vocab', 'import', '-'], { input: 'Magpie: mag pie\n' });
  assert.equal(pipe.code, 0, pipe.out);
  assert.deepEqual(execs(pipe), [['exec', '-i', '-u', 'upa', 'kriya-one-r8', 'node', CLI, 'vocab', 'import', '-']]);
  assert.equal(fs.readFileSync(STDIN, 'utf8'), 'Magpie: mag pie\n');
  const missing = run(['vocab', 'import', path.join(HOME, 'nope.txt')]);
  assert.notEqual(missing.code, 0);
  assert.match(missing.out, /nope\.txt: no such file here/);
  assert.deepEqual(execs(missing), []);

  // brand --assistant-name/--org/--logo FILE: the logo's bytes on stdin.
  const logo = path.join(HOME, 'logo.png');
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 7)]);
  fs.writeFileSync(logo, png);
  const br = run(['brand', '--assistant-name', 'Aria', '--org', 'Example Studio', '--logo', logo]);
  assert.equal(br.code, 0, br.out);
  assert.deepEqual(execs(br), [['exec', '-i', '-u', 'upa', 'kriya-one-r8', 'node', CLI, 'brand', '--assistant-name', 'Aria', '--org', 'Example Studio', '--logo', '-']]);
  assert.deepEqual(fs.readFileSync(STDIN), png);
  const show = run(['brand']);
  assert.deepEqual(execs(show), [['exec', '-u', 'upa', 'kriya-one-r8', 'node', CLI, 'brand']]);
  // --accent / --display-name: the badge the installer sets, so the container is recreated with it (as config).
  const badge = run(['brand', '--accent', '2F9E44', '--display-name', 'Studio One', '--yes']);
  assert.equal(badge.code, 0, badge.out);
  assert.deepEqual(execs(badge), [], 'nothing for the server: only the badge');
  const rec = badge.calls.filter((c) => c[0] === 'run').at(-1)!;
  assert.ok(rec, badge.out);
  assert.equal(envOf(rec).KRIYA_ONE_ACCENT, '#2f9e44');
  assert.equal(envOf(rec).KRIYA_ONE_DISPLAY_NAME, 'Studio One');
  assert.match(fs.readFileSync(path.join(HOME, 'Kriya', 'r8', 'kriya-one.env'), 'utf8'), /KRIYA_ONE_ACCENT=#2f9e44/);
  const badAccent = run(['brand', '--accent', 'teal', '--yes']);
  assert.notEqual(badAccent.code, 0);
  assert.match(badAccent.out, /--accent: a colour like #2f9e44/);

  // join-code: as the others; --label passed on.
  const j = run(['join-code', '--label', 'build box'], { env: { FAKE_DOCKER_CLI_OUT: 'Join code: ABCD-EFGH-JKMN' } });
  assert.equal(j.code, 0, j.out);
  assert.deepEqual(execs(j), [['exec', '-u', 'upa', 'kriya-one-r8', 'node', CLI, 'join-code', '--label', 'build box']]);
  assert.match(j.out, /Join code: ABCD-EFGH-JKMN/);

  // config --host-ports: no recreate; the restart its firewall needs (exit 3) with --yes.
  const hp = run(['config', '--host-ports', '22,11434', '--yes'], { env: { FAKE_DOCKER_CLI_RC: '3' } });
  assert.equal(hp.code, 0, hp.out);
  assert.deepEqual(execs(hp).map((c) => c.slice(6)), [['network', '--host-ports', '22,11434']]);
  assert.ok(!hp.calls.some((c) => c[0] === 'run'), 'not recreated');
  assert.ok(hp.calls.some((c) => c[0] === 'restart' && c[1] === 'kriya-one-r8'), 'restarted');
  // With other options: the host ports first, then the recreate applies them (no restart of its own).
  const both = run(['config', '--host-ports=all', '--memory', '2g'], { env: { FAKE_DOCKER_CLI_RC: '3' } });
  assert.equal(both.code, 0, both.out);
  assert.deepEqual(execs(both).map((c) => c.slice(6)), [['network', '--host-ports', 'all']]);
  assert.ok(!both.calls.some((c) => c[0] === 'restart'), 'the recreate restarts it');
  assert.ok(both.calls.some((c) => c[0] === 'run' && c.includes('--memory')), 'recreated');
  const bad = run(['config', '--host-ports', 'x'], { env: { FAKE_DOCKER_CLI_RC: '1', FAKE_DOCKER_CLI_OUT: 'kriya-one: "x" is not a port' } });
  assert.equal(bad.code, 1, bad.out);
  assert.match(bad.out, /"x" is not a port/);

  // An image from before 0.4.9: said plainly, nothing run.
  const old = run(['vocab', 'list'], { env: { FAKE_DOCKER_OLD_CLI: '1' } });
  assert.notEqual(old.code, 0);
  assert.match(old.out, /is older than 0\.4\.9, which has kriya-one vocab: kriya-one update first, or use Settings/);
  assert.deepEqual(execs(old), []);

  // The help and the cheat sheet list them.
  const help = run(['help']);
  assert.match(help.out, /config --host-ports none\|all\|LIST[\s\S]*vocab list[\s\S]*vocab import FILE\|-[\s\S]*brand \[--assistant-name NAME\][\s\S]*join-code \[--label TEXT\]/);
  const short = run(['help', '--short']);
  assert.match(short.out, /kriya-one vocab[\s\S]*kriya-one brand[\s\S]*kriya-one join-code/);
});
