import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, describe, test } from 'node:test';
import { tmpDir } from './harness.ts';

// NAT-UPG1: an in-place upgrade of the native app broke the assistant. The tmux server `-L kriya-one-assistant` had
// been started by a backend running in the app bundle (Contents/Resources/kriya), so the server's own cwd was the
// bundle. The upgrade deleted it, the server lived on, and tmux on macOS started the new master pane in the deleted
// folder whatever `new-session -c` said: bash "shell-init: getcwd" errors, Claude Code "The current directory no
// longer exists", chat "session not ready (exited)".
// Linux tmux honours -c for such a server, so the Mac behaviour is reproduced with a tmux shim on PATH that swaps
// `-c DIR` for the server's deleted cwd when the target server's cwd is deleted, which is what the founder's Mac did.

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('upa-upg1-');
const HOME = path.join(ROOT, 'home');
fs.mkdirSync(HOME, { recursive: true });
const SOCKET = `upa-upg1-${process.pid}`;
process.env.UPA_HOME = HOME;
process.env.UPA_TMUX_SOCKET = SOCKET;
process.env.KRIYA_SESSION_HOST = 'tmux';

const REAL_TMUX = spawnSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).stdout.trim();
const linuxTmux = process.platform === 'linux' && !!REAL_TMUX;

// The macOS tmux behaviour: `new-session -c DIR` is ignored when the server's own cwd no longer exists, and the pane
// starts in that deleted folder (entered through /proc/<server pid>/cwd, the only way into it).
const SHIM_DIR = path.join(ROOT, 'shim');
fs.mkdirSync(SHIM_DIR, { recursive: true });
fs.writeFileSync(
  path.join(SHIM_DIR, 'tmux'),
  `#!/bin/bash
sock=default; prev=; for a in "$@"; do [ "$prev" = -L ] && sock="$a"; prev="$a"; done
pid=$(${JSON.stringify(REAL_TMUX)} -L "$sock" display-message -p '#{pid}' 2>/dev/null)
case "$(readlink "/proc/$pid/cwd" 2>/dev/null)" in
  *" (deleted)")
    args=(); skip=0
    for a in "$@"; do
      if [ $skip = 1 ]; then skip=0; args+=("/proc/$pid/cwd"); continue; fi
      [ "$a" = -c ] && skip=1
      args+=("$a")
    done
    set -- "\${args[@]}" ;;
esac
exec ${JSON.stringify(REAL_TMUX)} "$@"
`,
  { mode: 0o755 },
);
process.env.PATH = `${SHIM_DIR}:${process.env.PATH}`;

const runtime = await import('../server/runtime.ts');
const tmux = await import('../server/tmux.ts');

const sh = (args: string[], opts: { cwd?: string } = {}) => spawnSync('tmux', ['-L', SOCKET, ...args], { encoding: 'utf8', ...opts });
const serverPid = () => Number(sh(['display-message', '-p', '#{pid}']).stdout.trim()) || 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFile(f: string, ms = 8000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (fs.existsSync(f) && fs.readFileSync(f, 'utf8').trim()) return fs.readFileSync(f, 'utf8').trim();
    await sleep(100);
  }
  return '';
}

/** A tmux server on SOCKET started in a folder that is then removed: the upgraded app bundle. */
function staleServer(tag: string) {
  const bundle = path.join(ROOT, `Kriya One.app-${tag}`, 'Contents', 'Resources', 'kriya');
  fs.mkdirSync(bundle, { recursive: true });
  const r = sh(['new-session', '-d', '-s', `old-${tag}`, 'sleep 600'], { cwd: bundle });
  assert.equal(r.status, 0, r.stderr);
  fs.rmSync(path.join(ROOT, `Kriya One.app-${tag}`), { recursive: true, force: true });
  return bundle;
}

after(() => {
  spawnSync(REAL_TMUX || 'tmux', ['-L', SOCKET, 'kill-server']);
});

describe('NAT-UPG1: stable cwd helpers', () => {
  test('stableCwd prefers the agent home, then the user home, never a missing folder', () => {
    assert.equal(runtime.stableCwd([HOME]), HOME);
    assert.equal(runtime.stableCwd([path.join(ROOT, 'missing'), HOME]), HOME);
    assert.equal(runtime.stableCwd([path.join(ROOT, 'missing')], { HOME: ROOT }), ROOT);
    assert.equal(runtime.stableCwd(['relative/dir'], { HOME: ROOT }), ROOT);
  });

  test('appReplacedDirs covers the app root, its .prev backup and the whole macOS bundle', () => {
    const appRoot = '/Applications/Kriya One.app/Contents/Resources/kriya';
    assert.deepEqual(runtime.appReplacedDirs(appRoot), [appRoot, `${appRoot}.prev`, '/Applications/Kriya One.app']);
    assert.ok(runtime.insideAppDirs('/Applications/Kriya One.app/Contents/Resources', appRoot));
    assert.ok(runtime.insideAppDirs(`${appRoot}.prev/server`, appRoot));
    assert.ok(!runtime.insideAppDirs('/Applications/Kriya One.apple', appRoot));
    assert.ok(!runtime.insideAppDirs('/Users/me/Kriya/assistant', appRoot));
    assert.deepEqual(runtime.appReplacedDirs('/opt/kriya/app'), ['/opt/kriya/app', '/opt/kriya/app.prev']);
  });

  test('staleReason: a deleted cwd always; a cwd in the installed app only natively', () => {
    const appRoot = '/Applications/Kriya One.app/Contents/Resources/kriya';
    assert.match(tmux.staleReason({ pid: 1, cwd: '/x', deleted: true }, appRoot, false), /deleted/);
    assert.match(tmux.staleReason({ pid: 1, cwd: appRoot, deleted: false }, appRoot, true), /next upgrade/);
    assert.equal(tmux.staleReason({ pid: 1, cwd: appRoot, deleted: false }, appRoot, false), '');
    assert.equal(tmux.staleReason({ pid: 1, cwd: '/Users/me/Kriya/assistant/agent', deleted: false }, appRoot, true), '');
  });

  test('parseLsofCwd (macOS): gone when the path is missing or holds another folder (an upgrade put a new one there)', () => {
    const dir = fs.mkdtempSync(path.join(ROOT, 'lsof-'));
    const ino = fs.statSync(dir, { bigint: true }).ino;
    const same = (p: string, i: bigint) => {
      try {
        return fs.statSync(p, { bigint: true }).ino === i;
      } catch {
        return false;
      }
    };
    const out = (n: string, i: bigint | string) => `p4242\nfcwd\ni${i}\nn${n}\n`;
    assert.deepEqual(tmux.parseLsofCwd(4242, out(dir, ino), same), { pid: 4242, cwd: dir, deleted: false });
    assert.equal(tmux.parseLsofCwd(4242, out(dir, ino + 1n), same)?.deleted, true);
    assert.equal(tmux.parseLsofCwd(4242, out(path.join(dir, 'gone'), ino), same)?.deleted, true);
    assert.equal(tmux.parseLsofCwd(4242, out(dir, ''), same)?.deleted, true);
    assert.equal(tmux.parseLsofCwd(4242, 'p4242\n', same), null);
  });

  test('STALE_CWD_RE knows what bash and Claude Code print in a deleted folder', () => {
    assert.match('shell-init: error retrieving current directory: getcwd: cannot access parent directories: No such file or directory', tmux.STALE_CWD_RE);
    assert.match('The current directory no longer exists. Please restart Claude Code from a valid directory.', tmux.STALE_CWD_RE);
    assert.doesNotMatch('Welcome to Claude Code', tmux.STALE_CWD_RE);
  });

  test('the pane command enters its folder before the harness, or ends', () => {
    const c = tmux.paneCommand("'/s/env'", "/Users/me/Kriya/assistant/agent/master's", 'claude --x');
    assert.equal(c, `. '/s/env'; rm -f '/s/env'; cd -- '/Users/me/Kriya/assistant/agent/master'\\''s' || exit 1; claude --x`);
    assert.ok(c.indexOf('cd -- ') < c.indexOf('claude'));
  });
});

describe('NAT-UPG1: a tmux server whose cwd was deleted (Linux, real tmux)', { skip: !linuxTmux && 'needs Linux and tmux' }, () => {
  test('reproduction: on such a server the pane starts in the deleted folder (the shim mimics macOS)', async () => {
    const bundle = staleServer('repro');
    const good = fs.mkdtempSync(path.join(ROOT, 'good-'));
    const out = path.join(ROOT, 'repro.out');
    const r = sh(['new-session', '-d', '-s', 'repro', '-c', good, 'bash', '-lc', `pwd -P > ${out} 2>&1; sleep 30`]);
    assert.equal(r.status, 0, r.stderr);
    const pwd = await waitFile(out);
    assert.notEqual(pwd, good, 'the pane ignored -c');
    assert.ok(pwd.startsWith(bundle) || /getcwd|No such file/.test(pwd), `pane cwd: ${pwd}`);
    const c = await tmux.processCwd(serverPid());
    assert.equal(c?.deleted, true);
    assert.equal(c?.cwd, bundle);
    sh(['kill-server']);
  });

  test('newSession ends the stale server first: the session starts in its folder, the new server in the agent home', async () => {
    staleServer('fix');
    const oldPid = serverPid();
    assert.ok(oldPid > 0);
    const master = fs.mkdtempSync(path.join(ROOT, 'master-'));
    const out = path.join(ROOT, 'fix.out');
    const warn = console.warn;
    const warned: string[] = [];
    console.warn = (...a: unknown[]) => void warned.push(a.join(' '));
    try {
      await tmux.newSession('upa-master', master, { KRIYA_X: '1' }, `pwd -P > ${out}; sleep 30`, path.join(ROOT, 'state', 'master', 'env'));
    } finally {
      console.warn = warn;
    }
    assert.equal(await waitFile(out), fs.realpathSync(master));
    assert.equal(sh(['has-session', '-t', '=old-fix']).status, 1, 'the stale server (and its sessions) ended');
    const pid = serverPid();
    assert.ok(pid > 0 && pid !== oldPid);
    const c = await tmux.processCwd(pid);
    assert.equal(c?.deleted, false);
    assert.equal(c?.cwd, fs.realpathSync(HOME), 'the new server runs in the agent home, not the caller cwd');
    assert.ok(warned.some((w) => w.includes(`tmux server -L ${SOCKET}`) && w.includes('deleted')), warned.join('\n'));
    sh(['kill-server']);
  });

  test('a server that goes stale while the backend runs: the cd guard still puts the pane in its folder', async () => {
    // The boot check ran in the test above; this server goes stale afterwards (the app replaced under a live backend).
    staleServer('late');
    const worker = fs.mkdtempSync(path.join(ROOT, 'worker-'));
    const out = path.join(ROOT, 'late.out');
    await tmux.newSession('upa-w1', worker, {}, `pwd -P > ${out}; sleep 30`, path.join(ROOT, 'state', 'w1', 'env'));
    assert.equal(await waitFile(out), fs.realpathSync(worker));
    assert.equal(sh(['has-session', '-t', '=old-late']).status, 0, 'not reaped: the guard alone did it');
  });

  test('a pane whose folder cannot be entered ends instead of running the harness elsewhere', async () => {
    const gone = path.join(ROOT, 'never-made');
    const out = path.join(ROOT, 'gone.out');
    // tmux itself refuses a missing -c folder on some versions: either way the harness must not run.
    await tmux.newSession('upa-gone', gone, {}, `echo ran > ${out}; sleep 30`, path.join(ROOT, 'state', 'gone', 'env')).catch(() => {});
    await sleep(1500);
    assert.ok(!fs.existsSync(out), 'the harness ran outside its folder');
  });

  test('recoverStaleCwd ends the stale server so the next start is clean', async () => {
    const pid = serverPid();
    assert.ok(pid > 0);
    assert.equal((await tmux.processCwd(pid))?.deleted, true);
    assert.equal(await tmux.recoverStaleCwd(), true);
    assert.equal(serverPid(), 0);
  });

  test('reapStaleServers leaves a healthy server (and any socket not passed) alone', async () => {
    const ok = fs.mkdtempSync(path.join(ROOT, 'ok-'));
    assert.equal(sh(['new-session', '-d', '-s', 'healthy', 'sleep 600'], { cwd: ok }).status, 0);
    const other = `upa-upg1-other-${process.pid}`;
    const dead = path.join(ROOT, 'other-dead');
    fs.mkdirSync(dead);
    spawnSync(REAL_TMUX, ['-L', other, 'new-session', '-d', '-s', 'x', 'sleep 600'], { cwd: dead });
    fs.rmSync(dead, { recursive: true });
    try {
      assert.deepEqual(await tmux.reapStaleServers([SOCKET]), []);
      assert.equal(sh(['has-session', '-t', '=healthy']).status, 0);
      assert.equal(spawnSync(REAL_TMUX, ['-L', other, 'has-session', '-t', '=x']).status, 0, "another socket's server is not Kriya's to end");
    } finally {
      spawnSync(REAL_TMUX, ['-L', other, 'kill-server']);
      sh(['kill-server']);
    }
  });
});

describe('NAT-UPG1: the backend never runs from the app', () => {
  test('launchd plist, systemd unit: WorkingDirectory is the instance folder', async () => {
    const ns = await import(pathToFileURL(path.join(REPO, 'scripts', 'native-start.mjs')).href);
    const o = { name: 'assistant', appRoot: '/Applications/Kriya One.app/Contents/Resources/kriya', instanceDir: '/Users/me/Kriya/assistant', nodeBin: '/Applications/Kriya One.app/Contents/Resources/node/bin/node', port: 8810, bind: '127.0.0.1', home: '/Users/me' };
    const plist = ns.renderLaunchdPlist(o);
    assert.match(plist, /<key>WorkingDirectory<\/key>\n\s*<string>\/Users\/me\/Kriya\/assistant<\/string>/);
    assert.match(plist, /<string>\/Applications\/Kriya One\.app\/Contents\/Resources\/kriya\/server\/main\.ts<\/string>/);
    assert.match(ns.renderSystemdUnit({ ...o, appRoot: '/opt/kriya/app', instanceDir: '/home/me/Kriya/assistant' }), /^WorkingDirectory=\/home\/me\/Kriya\/assistant$/m);
  });

  test('the launcher, the backend, the desktop shell and the Windows supervisor chdir out of the app', () => {
    const read = (...p: string[]) => fs.readFileSync(path.join(REPO, ...p), 'utf8');
    const start = read('scripts', 'native-start.mjs');
    assert.match(start, /process\.chdir\(instanceDir\);\n\s*const child = spawn\(process\.execPath, \[path\.join\(APP_ROOT, 'server', 'main\.ts'\)\], \{\n\s*cwd: instanceDir,/);
    assert.match(read('server', 'main.ts'), /if \(isNative\(\)\) process\.chdir\(stableCwd\(\[paths\.home\]\)\);/);
    const shell = read('desktop', 'main.mjs');
    assert.match(shell, /process\.chdir\(stableDir\(\)\)/);
    assert.doesNotMatch(shell, /cwd: paths\.appRoot/);
    const ps1 = read('deploy', 'one', 'kriya-native.ps1');
    assert.doesNotMatch(ps1, /-WorkingDirectory \$root/);
    assert.match(ps1, /Start-Process -FilePath \$nodeBin -ArgumentList \$nodeArgs -WorkingDirectory \$instDir/);
    // The bundle launcher rewrites (and reloads) a plist that still runs Kriya from the bundle.
    assert.match(read('scripts', 'package-macos-native.sh'), /grep -Fq "<string>\$INSTDIR<\/string>" "\$_plist"/);
  });

  test('session.ts: a session that died on a deleted folder is started again once on a fresh server', () => {
    const src = fs.readFileSync(path.join(REPO, 'server', 'session.ts'), 'utf8');
    assert.match(src, /if \(screen\.status === 'exited' && \(await this\.startedInDeletedCwd\(\)\)\) \{\n\s*await this\.ensure\(spec\);/);
    assert.match(src, /STALE_CWD_RE\.test\(await capturePane\(this\.tmuxName, 200\)\)/);
  });
});

describe('NAT-UPG1: a full stop ends Kriya\'s own tmux servers', { skip: !REAL_TMUX && 'needs tmux' }, () => {
  test('kriya-native.sh stop: ends -L kriya-one-<name> and its sign-in server, leaves others; restart keeps them', () => {
    const name = `upg1t${process.pid % 100000}`;
    const kdir = path.join(ROOT, 'kdata');
    fs.mkdirSync(path.join(kdir, name), { recursive: true });
    const socks = [`kriya-one-${name}`, `kriya-signin-kriya-one-${name}`, `kriya-one-${name}x`];
    for (const s of socks) assert.equal(spawnSync(REAL_TMUX, ['-L', s, 'new-session', '-d', '-s', 'k', 'sleep 600'], { cwd: ROOT }).status, 0);
    try {
      const r = spawnSync('sh', [path.join(REPO, 'deploy', 'one', 'kriya-native.sh'), 'stop', '--name', name, '--data', kdir, '--app-root', REPO], {
        encoding: 'utf8',
        env: { ...process.env, XDG_CONFIG_HOME: path.join(ROOT, 'xdg'), KRIYA_LAUNCH_AGENTS_DIR: path.join(ROOT, 'la') },
      });
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, new RegExp(`ended tmux server -L kriya-one-${name}\\b`));
      assert.equal(spawnSync(REAL_TMUX, ['-L', socks[0]!, 'has-session']).status, 1);
      assert.equal(spawnSync(REAL_TMUX, ['-L', socks[1]!, 'has-session']).status, 1);
      assert.equal(spawnSync(REAL_TMUX, ['-L', socks[2]!, 'has-session']).status, 0, 'another socket survives');
      const src = fs.readFileSync(path.join(REPO, 'deploy', 'one', 'kriya-native.sh'), 'utf8');
      // restart keeps the sessions (NAT-UPG2 moved it into cmd_restart, which also re-installs from a new app folder)
      assert.match(src, /restart\) cmd_restart ;;/);
      assert.match(src.slice(src.indexOf('cmd_restart() {')), /^cmd_restart\(\) \{[\s\S]*?cmd_stop --keep-sessions\n/);
    } finally {
      for (const s of socks) spawnSync(REAL_TMUX, ['-L', s, 'kill-server']);
    }
  });
});
