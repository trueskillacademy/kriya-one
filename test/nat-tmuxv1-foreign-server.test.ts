import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { tmpDir } from './harness.ts';

// NAT-TMUXV1 (0.5.3): an instance that ran on the system's tmux (the one-liner's source app, the 0.5.1 app: Homebrew
// tmux 3.8 on the founder's Mac) keeps that tmux server alive across the upgrade to the app with the bundled tmux 3.5a
// (NAT-NOTMUX1), on the same socket -L kriya-one-<name>. The two versions can't talk ("server exited unexpectedly"),
// so the master never started after the upgrade, and neither restart, the NAT-UPG1 reaper nor stop could end the old
// server. Kriya now ends it with the tmux that started it (else SIGTERM), on its own sockets only.
// The live tests need two different tmux versions: the system's (OLD) and a bundled build (NEW), each found below or
// given by KRIYA_TEST_OLD_TMUX / KRIYA_TEST_BUNDLED_TMUX. Every socket lives in a temp TMUX_TMPDIR: never a real one.

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('upa-tv1-');
// Short: a unix socket path has at most 104 bytes on macOS (os.tmpdir() there is long).
// parallel-safe: mkdtemp, a unique folder each run.
const TMUXDIR = fs.mkdtempSync(fs.existsSync('/tmp') ? '/tmp/tv1-' : path.join(ROOT, 't'));
const HOME = path.join(ROOT, 'home');
fs.mkdirSync(HOME, { recursive: true });
const LABEL = `kriya-one-tv1${process.pid % 100000}`;
process.env.TMUX_TMPDIR = TMUXDIR;
process.env.UPA_HOME = HOME;
process.env.UPA_TMUX_SOCKET = LABEL;
process.env.KRIYA_SESSION_HOST = 'tmux';

const which = (b: string) => spawnSync('sh', ['-c', `command -v ${b}`], { encoding: 'utf8' }).stdout.trim();
const version = (b: string) => (b ? spawnSync(b, ['-V'], { encoding: 'utf8' }).stdout.trim() : '');
const findBundled = () => {
  for (const base of ['dist/macos-native/.cache/tmux', 'dist/linux-native/.cache/tmux', 'dist/.cache/tmux']) {
    const d = path.join(REPO, base);
    if (!fs.existsSync(d)) continue;
    for (const e of fs.readdirSync(d)) {
      const f = path.join(d, e, 'bin', 'tmux');
      if (e.startsWith('built-') && fs.existsSync(f)) return f;
    }
  }
  return '';
};
const OLD = process.env.KRIYA_TEST_OLD_TMUX || which('tmux');
const NEW = process.env.KRIYA_TEST_BUNDLED_TMUX || findBundled();
// Two versions are not enough: some talk to each other (Ubuntu 24.04's tmux 3.4 and the bundled 3.5a do), and then
// there is nothing to end. The live tests need a pair that really can't: a NEW client on an OLD server says so.
const cantTalk = () => {
  const probe = `kriya-one-tv1probe${process.pid % 100000}`;
  if (spawnSync(OLD, ['-L', probe, 'new-session', '-d', '-s', 'p', 'sleep 30'], { cwd: ROOT }).status !== 0) return false;
  try {
    return /server exited unexpectedly|protocol version mismatch/i.test(spawnSync(NEW, ['-L', probe, 'list-sessions'], { encoding: 'utf8' }).stderr);
  } finally {
    spawnSync(OLD, ['-L', probe, 'kill-server']);
  }
};
const twoTmux = !!OLD && !!NEW && version(OLD) !== '' && version(NEW) !== '' && version(OLD) !== version(NEW) && cantTalk();

// An app root whose bundled tmux is NEW (sessionhost.ts resolveTmux: <app>/vendor/tmux/bin/tmux first).
const APP = path.join(ROOT, 'app');
if (NEW) {
  fs.mkdirSync(path.join(APP, 'vendor', 'tmux', 'bin'), { recursive: true });
  fs.symlinkSync(NEW, path.join(APP, 'vendor', 'tmux', 'bin', 'tmux'));
  fs.symlinkSync(path.join(REPO, 'server'), path.join(APP, 'server'));
  process.env.KRIYA_APP_ROOT = APP;
}

const foreign = await import('../server/tmuxforeign.ts');

const started: string[] = [];
const startOld = (label: string) => {
  const r = spawnSync(OLD, ['-L', label, 'new-session', '-d', '-s', 'old-master', 'sleep 600'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env } });
  assert.equal(r.status, 0, r.stderr);
  started.push(label);
  return Number(spawnSync(OLD, ['-L', label, 'display-message', '-p', '#{pid}'], { encoding: 'utf8' }).stdout.trim());
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
after(() => {
  for (const l of started) for (const b of [OLD, NEW]) if (b) spawnSync(b, ['-L', l, 'kill-server']);
  fs.rmSync(TMUXDIR, { recursive: true, force: true });
});

describe('NAT-TMUXV1: endForeignServer (no tmux needed)', () => {
  const fake = (over: Partial<import('../server/tmuxforeign.ts').ForeignProbe> & { exe?: Record<number, string | null>; holders?: number[] } = {}) => {
    const calls: string[] = [];
    const dead = new Set<number>();
    const p = {
      calls,
      dead,
      holders: async () => over.holders ?? [4242],
      descendants: async () => [] as number[],
      exeOf: async (pid: number) => (over.exe ?? { 4242: '/opt/homebrew/Cellar/tmux/3.8/bin/tmux' })[pid] ?? null,
      run: async (f: string, a: string[]) => {
        calls.push(`run ${f} ${a.join(' ')}`);
        if (a.at(-1) === 'kill-server' && !/broken/.test(f)) dead.add(4242);
        return 0;
      },
      alive: (pid: number) => !dead.has(pid),
      signal: (pid: number, s: string) => {
        calls.push(`signal ${pid} ${s}`);
        dead.add(pid);
      },
      exists: (f: string) => !/missing/.test(f),
      realpath: (f: string) => f.replace('/opt/homebrew/bin/tmux', '/opt/homebrew/Cellar/tmux/3.8/bin/tmux'),
      sleep: async () => {},
      ...over,
    };
    return p as typeof p & import('../server/tmuxforeign.ts').ForeignProbe;
  };
  const env = { TMUX_TMPDIR: '/tmp' };

  test('the socket path is tmux\'s own: <resolved TMUX_TMPDIR or /tmp>/tmux-<uid>/<label>', () => {
    assert.equal(foreign.socketPath('kriya-one-a', { TMUX_TMPDIR: '/x' }, 501, (p) => p), '/x/tmux-501/kriya-one-a');
    assert.equal(foreign.socketPath('kriya-one-a', {}, 501, (p) => (p === '/tmp' ? '/private/tmp' : p)), '/private/tmp/tmux-501/kriya-one-a');
  });

  test('another tmux runs the server: ended with that tmux (-S <socket> kill-server)', async () => {
    const p = fake();
    const r = await foreign.endForeignServer('kriya-one-x', '/app/vendor/tmux/bin/tmux', { env, probe: p, uid: 501 });
    assert.equal(r.ended, true, r.why);
    assert.equal(r.how, 'kill-server');
    assert.deepEqual(p.calls, ['run /opt/homebrew/Cellar/tmux/3.8/bin/tmux -S /tmp/tmux-501/kriya-one-x kill-server']);
  });

  test('its tmux binary is gone (Homebrew upgraded it) or does not end it: SIGTERM to that server only', async () => {
    const gone = fake({ exe: { 4242: null } });
    const r = await foreign.endForeignServer('kriya-one-x', '/app/vendor/tmux/bin/tmux', { env, probe: gone, uid: 501 });
    assert.equal(r.how, 'SIGTERM');
    assert.deepEqual(gone.calls, ['signal 4242 SIGTERM']);
    const broken = fake({ exe: { 4242: '/opt/broken/tmux' } });
    const r2 = await foreign.endForeignServer('kriya-one-x', '/app/vendor/tmux/bin/tmux', { env, probe: broken, uid: 501 });
    assert.equal(r2.how, 'SIGTERM');
    assert.deepEqual(broken.calls, ['run /opt/broken/tmux -S /tmp/tmux-501/kriya-one-x kill-server', 'signal 4242 SIGTERM']);
  });

  test('its panes (the old master\'s shell and Claude Code) are waited for; one still running after 5 s gets SIGTERM', async () => {
    const p = fake({ descendants: async () => [5001, 5002] });
    // 5001 ends with the server (dead once 4242 is); 5002 hangs on until signalled
    const alive0 = p.alive;
    p.alive = (pid: number) => (pid === 5001 ? !p.dead.has(4242) : alive0(pid));
    const r = await foreign.endForeignServer('kriya-one-x', '/app/vendor/tmux/bin/tmux', { env, probe: p, uid: 501 });
    assert.equal(r.ended, true);
    assert.deepEqual(p.calls, ['run /opt/homebrew/Cellar/tmux/3.8/bin/tmux -S /tmp/tmux-501/kriya-one-x kill-server', 'signal 5002 SIGTERM']);
    assert.equal(p.alive(5002), false);
  });

  test('never: the same tmux (through a symlink too), a process that is not tmux, the default socket, no socket', async () => {
    const same = fake();
    assert.equal((await foreign.endForeignServer('kriya-one-x', '/opt/homebrew/bin/tmux', { env, probe: same, uid: 501 })).ended, false);
    const notTmux = fake({ exe: { 4242: '/usr/bin/python3' } });
    assert.equal((await foreign.endForeignServer('kriya-one-x', '/app/tmux', { env, probe: notTmux, uid: 501 })).ended, false);
    for (const label of ['default', '', '../x', '-L']) assert.equal((await foreign.endForeignServer(label, '/app/tmux', { env, probe: fake(), uid: 501 })).ended, false);
    const none = fake({ exists: () => false });
    assert.equal((await foreign.endForeignServer('kriya-one-x', '/app/tmux', { env, probe: none, uid: 501 })).ended, false);
    for (const p of [same, notTmux, none]) assert.deepEqual(p.calls, []);
  });

  test('Linux: the listening socket\'s inode from /proc/net/unix', () => {
    const t = [
      'Num       RefCount Protocol Flags    Type St Inode Path',
      '0000000000000000: 00000002 00000000 00010000 0001 01 51234 /tmp/tmux-1000/kriya-one-a',
      '0000000000000000: 00000002 00000000 00010000 0001 01 51235 /tmp/tmux-1000/kriya-one-ab',
      '0000000000000000: 00000003 00000000 00000000 0001 03 51299',
    ].join('\n');
    assert.deepEqual(foreign.unixSocketInodes(t, '/tmp/tmux-1000/kriya-one-a'), ['51234']);
  });

  test('the messages of a tmux that meets another version\'s server', () => {
    assert.match('server exited unexpectedly', foreign.FOREIGN_SERVER_RE);
    assert.match('protocol version mismatch (client 8, server 7)', foreign.FOREIGN_SERVER_RE);
    assert.doesNotMatch('no server running on /tmp/tmux-501/kriya-one-a', foreign.FOREIGN_SERVER_RE);
  });
});

describe('NAT-TMUXV1: a server of another tmux version on Kriya\'s socket (real tmux)', { skip: !twoTmux && `needs two tmux versions that can't talk to each other (KRIYA_TEST_OLD_TMUX or the system's: ${version(OLD) || 'none'}, bundled build: ${version(NEW) || 'none'})` }, () => {
  test(`the backend starts the master on the bundled tmux: the old server is ended (${version(OLD)} → ${version(NEW)})`, async () => {
    const oldPid = startOld(LABEL);
    const oldPanes = spawnSync(OLD, ['-L', LABEL, 'list-panes', '-a', '-F', '#{pane_pid}'], { encoding: 'utf8' }).stdout.trim().split('\n').map(Number).filter(Boolean);
    assert.ok(oldPanes.length > 0);
    assert.match(spawnSync(NEW, ['-L', LABEL, 'list-sessions'], { encoding: 'utf8' }).stderr, foreign.FOREIGN_SERVER_RE, 'the two versions really can\'t talk');
    const tmux = await import('../server/tmux.ts');
    assert.equal(fs.realpathSync(tmux.tmuxBin()), fs.realpathSync(NEW));
    const cwd = path.join(HOME, 'master');
    fs.mkdirSync(cwd, { recursive: true });
    await tmux.newSession('upa-master', cwd, { A: '1' }, 'sleep 60', path.join(HOME, 'sess', 'env'));
    assert.equal(alive(oldPid), false, 'the old server is gone');
    assert.deepEqual(oldPanes.filter(alive), [], 'and its panes (the old master) with it');
    assert.equal(spawnSync(NEW, ['-L', LABEL, 'has-session', '-t', '=upa-master']).status, 0, 'the master runs on the bundled tmux');
    spawnSync(NEW, ['-L', LABEL, 'kill-server']);
  });

  test('the sign-in socket (Claude, Codex, Antigravity sign-in): an old-version server there is ended too', async () => {
    const oldPid = startOld(`kriya-signin-${LABEL}`);
    process.env.PATH = `${path.join(APP, 'vendor', 'tmux', 'bin')}:${process.env.PATH}`;
    const claudeLogin = await import('../server/claudelogin.ts');
    const r = spawnSync('tmux', ['-L', `kriya-signin-${LABEL}`, 'new-session', '-d', '-s', 'x', 'sleep 5'], { encoding: 'utf8' });
    assert.match(r.stderr, foreign.FOREIGN_SERVER_RE);
    assert.equal(await claudeLogin.endForeignSigninTmux(r.stderr), true);
    assert.equal(alive(oldPid), false);
    assert.equal(await claudeLogin.endForeignSigninTmux('no server running on /tmp/x'), false, 'any other failure: nothing done');
  });

  test('kriya-native.sh stop ends an old-version server on kriya-one-<name> and its sign-in socket, and no other', () => {
    const name = `tv1s${process.pid % 100000}`;
    const kdir = path.join(ROOT, 'kdata');
    fs.mkdirSync(path.join(kdir, name), { recursive: true });
    const socks = [`kriya-one-${name}`, `kriya-signin-kriya-one-${name}`, `kriya-one-${name}x`];
    const pids = socks.map(startOld);
    const r = spawnSync('sh', [path.join(REPO, 'deploy', 'one', 'kriya-native.sh'), 'stop', '--name', name, '--data', kdir, '--app-root', APP], {
      encoding: 'utf8',
      env: { ...process.env, XDG_CONFIG_HOME: path.join(ROOT, 'xdg'), KRIYA_LAUNCH_AGENTS_DIR: path.join(ROOT, 'la') },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`tmux server -L kriya-one-${name}\\b`));
    assert.equal(alive(pids[0]!), false, `kriya-one-${name} ended`);
    assert.equal(alive(pids[1]!), false, 'its sign-in server ended');
    assert.equal(alive(pids[2]!), true, 'another socket survives');
  });
});
