// NAT-NOTMUX1: Kriya bundles tmux with its Mac and Linux apps. On 0.5.1 a Mac without tmux ran Claude Code on the
// direct host with a pipe for a terminal: it fell into --print, waited for stdin, exited, and the chat said only
// "session not ready (exited)". Here: the tmux resolution order (bundled > system > direct), the direct host's
// pseudo-terminal for Claude, the package check of the bundle, and the packagers' wiring.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  activateBundledTmux,
  DirectSessionHost,
  NO_PTY_MESSAGE,
  ptyCommand,
  resolveSessionHostKind,
  resolveTmux,
  sessionHostLine,
  TermScreen,
} from '../server/sessionhost.ts';
// @ts-expect-error: a plain .mjs script without type declarations
import { checkBundle, loadManifest } from '../scripts/package-check.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const posix = process.platform !== 'win32';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A fake app folder with vendor/tmux/bin/tmux (a script that answers -V like tmux 3.5a). */
function fakeApp(opts: { tmux?: boolean; works?: boolean } = {}): string {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'notmux1-app-'));
  if (opts.tmux !== false) {
    const bin = path.join(app, 'vendor', 'tmux', 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.mkdirSync(path.join(app, 'vendor', 'tmux', 'share', 'terminfo'), { recursive: true });
    fs.writeFileSync(path.join(bin, 'tmux'), opts.works === false ? '#!/bin/sh\necho "GLIBC_2.38 not found" >&2\nexit 1\n' : '#!/bin/sh\necho "tmux 3.5a"\n', { mode: 0o755 });
  }
  return app;
}

async function waitFor(fn: () => Promise<boolean>, ms = 10_000): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await fn()) return true;
    await sleep(100);
  }
  return fn();
}

describe('NAT-NOTMUX1: tmux resolution order (bundled > system > direct)', () => {
  test('the bundled tmux comes first, then one on the PATH, then none', () => {
    const exec = (f: string) => f === '/app/vendor/tmux/bin/tmux';
    const sys = (bin: string) => (bin === 'tmux' ? '/usr/bin/tmux' : null);
    const none = () => null;
    assert.deepEqual(resolveTmux({ PATH: '/usr/bin' }, 'darwin', '/app', exec, sys), {
      bin: '/app/vendor/tmux/bin/tmux',
      source: 'bundled',
      terminfo: '/app/vendor/tmux/share/terminfo',
    });
    assert.deepEqual(resolveTmux({ PATH: '/usr/bin' }, 'linux', '/elsewhere', exec, sys), { bin: '/usr/bin/tmux', source: 'system' });
    assert.equal(resolveTmux({ PATH: '/usr/bin' }, 'darwin', '/elsewhere', exec, none), null);
    assert.equal(resolveTmux({}, 'win32', '/app', exec, sys), null, 'Windows: never tmux');
  });

  test('a bundled tmux that does not run here (too new a glibc) is skipped', { skip: !posix }, () => {
    const app = fakeApp({ works: false });
    try {
      assert.equal(resolveTmux({ PATH: '/nonexistent' }, process.platform, app), null);
      const good = fakeApp();
      try {
        assert.equal(resolveTmux({ PATH: '/nonexistent' }, process.platform, good)?.source, 'bundled');
      } finally {
        fs.rmSync(good, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(app, { recursive: true, force: true });
    }
  });

  test('resolveSessionHostKind: tmux with only the bundled one, direct with none at all', { skip: !posix }, () => {
    const app = fakeApp();
    const empty = fakeApp({ tmux: false });
    try {
      assert.equal(resolveSessionHostKind({ KRIYA_APP_ROOT: app, PATH: '/nonexistent' }, process.platform), 'tmux');
      assert.equal(resolveSessionHostKind({ KRIYA_APP_ROOT: empty, PATH: '/nonexistent' }, process.platform), 'direct');
      assert.equal(resolveSessionHostKind({ KRIYA_APP_ROOT: app, PATH: '/nonexistent', KRIYA_SESSION_HOST: 'direct' }, process.platform), 'direct');
      assert.equal(resolveSessionHostKind({ KRIYA_APP_ROOT: app }, 'win32'), 'direct');
    } finally {
      fs.rmSync(app, { recursive: true, force: true });
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });

  test('the start-up log names the session host actually used (KRIYA_SESSION_HOST=direct wins over a tmux on the PATH)', () => {
    assert.equal(sessionHostLine('direct', { bin: '/usr/bin/tmux', source: 'system' }), 'kriya-native: session host direct (KRIYA_SESSION_HOST=direct or no tmux: Claude Code runs on a pseudo-terminal)');
    assert.equal(sessionHostLine('direct', null), 'kriya-native: session host direct (KRIYA_SESSION_HOST=direct or no tmux: Claude Code runs on a pseudo-terminal)');
    assert.equal(sessionHostLine('tmux', { bin: '/usr/bin/tmux', source: 'system' }), 'kriya-native: session host tmux (system: /usr/bin/tmux)');
    assert.match(fs.readFileSync(path.join(REPO, 'server', 'main.ts'), 'utf8'), /sessionHostLine\(resolveSessionHostKind\(\), tmuxFound\)/);
  });

  test('activateBundledTmux puts the bundled tmux first on PATH and its terminfo first (system folders after)', { skip: !posix }, () => {
    const app = fakeApp();
    try {
      const env: NodeJS.ProcessEnv = { KRIYA_APP_ROOT: app, PATH: `/usr/bin:${app}/vendor/tmux/bin:/bin`, TERMINFO_DIRS: '/opt/ti' };
      const r = activateBundledTmux(env, process.platform);
      assert.equal(r?.source, 'bundled');
      assert.equal(env.PATH, `${app}/vendor/tmux/bin:/usr/bin:/bin`);
      assert.equal(env.TERMINFO_DIRS, `${app}/vendor/tmux/share/terminfo:/opt/ti:`, 'a trailing empty entry = ncurses\' own default folders');
      const again = { ...env };
      activateBundledTmux(again, process.platform);
      assert.deepEqual(again, env, 'idempotent');
      const sysEnv: NodeJS.ProcessEnv = { KRIYA_APP_ROOT: path.join(app, 'none'), PATH: '/nonexistent' };
      assert.equal(activateBundledTmux(sysEnv, process.platform), null);
      assert.equal(sysEnv.PATH, '/nonexistent', 'no bundled tmux: PATH unchanged');
    } finally {
      fs.rmSync(app, { recursive: true, force: true });
    }
  });

  test('TERMINFO_DIRS reaches the sessions (safeenv allow-list)', async () => {
    const { inheritable } = await import('../server/safeenv.ts');
    assert.ok(inheritable('TERMINFO_DIRS'));
  });

  test('every tmux command of the session host runs the resolved binary', () => {
    const src = fs.readFileSync(path.join(REPO, 'server', 'tmux.ts'), 'utf8');
    assert.match(src, /file: tmuxBin\(\)/);
    assert.match(src, /`--unit=upa-tmux-\$\{Date\.now\(\)\}`, tmuxBin\(\)/);
    assert.doesNotMatch(src, /file: 'tmux'/);
    assert.match(fs.readFileSync(path.join(REPO, 'server', 'main.ts'), 'utf8'), /activateBundledTmux\(\)/);
  });
});

describe('NAT-NOTMUX1: the direct host gives Claude Code a terminal', () => {
  test('ptyCommand: util-linux script on Linux, BSD script on macOS, none on Windows or without script', () => {
    const find = (bin: string) => (bin === 'script' ? '/usr/bin/script' : null);
    const lin = ptyCommand(['/x/claude', '--model', "it's"], { SHELL: '/bin/zsh' }, 'linux', find)!;
    assert.equal(lin.file, '/usr/bin/script');
    assert.deepEqual(lin.args.slice(0, 3), ['-q', '-e', '-c']);
    assert.equal(lin.args[4], '/dev/null');
    assert.match(lin.args[3]!, /^stty cols 200 rows 50 2>\/dev\/null; SHELL='\/bin\/zsh' exec '\/x\/claude' '--model' 'it'\\''s'$/);
    assert.equal(lin.env.SHELL, '/bin/sh', 'script runs its -c command with $SHELL');
    const mac = ptyCommand(['/x/claude'], {}, 'darwin', find)!;
    assert.deepEqual(mac.args.slice(0, 4), ['-q', '/dev/null', '/bin/sh', '-c']);
    assert.equal(ptyCommand(['/x/claude'], {}, 'win32', find), null);
    assert.equal(ptyCommand(['/x/claude'], {}, 'linux', () => null), null);
  });

  test('TermScreen keeps what an inline renderer redraws (CR, cursor up, erase line/below, CUP)', () => {
    const t = new TermScreen(20, 5);
    t.write('hello\r\nworld\r\n');
    assert.equal(t.text(10), 'hello\nworld');
    // Redraw the last two lines (Ink: cursor up, erase line, write).
    t.write('\x1b[2A\x1b[2K\x1b[Gfirst\r\n\x1b[2Ksecond\r\n');
    assert.equal(t.text(10), 'first\nsecond');
    t.write('\x1b[1A\x1b[Jgone? no: \x1b[1mbold\x1b[0m');
    assert.equal(t.text(10), 'first\ngone? no: bold');
    t.write('\x1b]0;title\x07\x1b[?25l\x1b[3G!');
    assert.equal(t.text(1), 'go!e? no: bold');
    // A sequence split over two chunks.
    t.write('\r\n\x1b[');
    t.write('31mred\x1b[0m');
    assert.equal(t.text(1), 'red');
    // Wraps at the width.
    const w = new TermScreen(4, 5);
    w.write('abcdef');
    assert.equal(w.text(5), 'abcd\nef');
  });

  // A stand-in for Claude Code: interactive on a terminal; on a pipe it does what Claude Code 2.x does.
  const fakeClaude = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notmux1-claude-'));
    const bin = path.join(dir, 'claude');
    fs.writeFileSync(
      bin,
      '#!/bin/sh\nif [ -t 0 ] && [ -t 1 ]; then\n  echo "TTY ok $(stty size)"\n  IFS= read -r line\n  echo "got:[$line]"\n  sleep 30\nelse\n  echo "Error: Input must be provided either through stdin or as a prompt argument when using --print"\n  exit 1\nfi\n',
      { mode: 0o755 },
    );
    return { dir, bin };
  };

  test('startDirect with tty: Claude gets a 200x50 terminal, a paste reaches it and Enter submits', { skip: !posix || !spawnSync('sh', ['-c', 'command -v script']).stdout.length }, async () => {
    const { dir, bin } = fakeClaude();
    const host = new DirectSessionHost();
    try {
      await host.startDirect('notmux1-tty', { file: bin, args: [], cwd: dir, env: { PATH: '/usr/bin:/bin', HOME: dir }, tty: true });
      assert.ok(await waitFor(async () => /TTY ok 50 200/.test(await host.capturePane('notmux1-tty'))), await host.capturePane('notmux1-tty'));
      assert.ok(await host.hasSession('notmux1-tty'));
      await host.pasteAndSubmit('notmux1-tty', 'hello from the chat');
      assert.ok(await waitFor(async () => /got:\[.*hello from the chat/.test(await host.capturePane('notmux1-tty'))), await host.capturePane('notmux1-tty'));
      assert.doesNotMatch(await host.capturePane('notmux1-tty'), /--print/);
    } finally {
      await host.killAll();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // macOS (0.5.2 real-device gate): BSD script(1) calls tcgetattr on its stdin; a Node 'pipe' stdin is a socketpair,
  // so it dies "tcgetattr/ioctl: Operation not supported on socket" and Claude never starts. A FIFO gives ENOTTY,
  // which BSD script tolerates. This stand-in behaves like BSD script and runs the real one (util-linux) otherwise.
  const hasScript = posix && spawnSync('sh', ['-c', 'command -v script && command -v mkfifo']).stdout.toString().trim().split('\n').length === 2;
  const fakeBsdScript = (dir: string) => {
    const real = spawnSync('sh', ['-c', 'command -v script']).stdout.toString().trim();
    const bin = path.join(dir, 'bsd-script');
    fs.writeFileSync(
      bin,
      `#!/bin/sh\nif [ -S /dev/stdin ]; then echo "script: tcgetattr/ioctl: Operation not supported on socket" >&2; exit 1; fi\n` +
        `[ "$1" = -q ] && [ "$2" = /dev/null ] && [ "$3" = /bin/sh ] && [ "$4" = -c ] || { echo "bsd-script: unexpected args: $*" >&2; exit 2; }\n` +
        `SHELL=/bin/sh exec ${real} -q -e -c "$5" /dev/null\n`,
      { mode: 0o755 },
    );
    return bin;
  };

  test('ptyCommand: on macOS the terminal reads from a FIFO, never a socket; on Linux a pipe is fine', () => {
    const find = (bin: string) => (bin === 'script' ? '/usr/bin/script' : null);
    assert.equal(ptyCommand(['/x/claude'], {}, 'darwin', find)!.stdin, 'fifo');
    assert.equal(ptyCommand(['/x/claude'], {}, 'linux', find)!.stdin, 'pipe');
  });

  test('macOS direct host (BSD script): Claude starts, a paste reaches it and Enter submits', { skip: !hasScript }, async () => {
    const { dir, bin } = fakeClaude();
    const script = fakeBsdScript(dir);
    const host = new DirectSessionHost({ platform: 'darwin', findBin: (b) => (b === 'script' ? script : null) });
    try {
      await host.startDirect('notmux1-mac', { file: bin, args: [], cwd: dir, env: { PATH: '/usr/bin:/bin', HOME: dir }, tty: true });
      assert.ok(await waitFor(async () => /TTY ok 50 200/.test(await host.capturePane('notmux1-mac'))), await host.capturePane('notmux1-mac'));
      assert.ok(await host.hasSession('notmux1-mac'));
      await host.pasteAndSubmit('notmux1-mac', 'hello from the Mac');
      assert.ok(await waitFor(async () => /got:\[.*hello from the Mac/.test(await host.capturePane('notmux1-mac'))), await host.capturePane('notmux1-mac'));
      assert.doesNotMatch(await host.capturePane('notmux1-mac'), /Operation not supported/);
      await host.killSession('notmux1-mac');
      assert.equal(await host.hasSession('notmux1-mac'), false);
    } finally {
      await host.killAll();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('macOS direct host: C-c reaches the program as ^C on its terminal, and the FIFO folder is removed', { skip: !hasScript }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notmux1-mac-int-'));
    const bin = path.join(dir, 'claude');
    fs.writeFileSync(bin, '#!/bin/sh\ntrap \'echo "got SIGINT"; exit 0\' INT\necho ready\nwhile :; do sleep 0.1; done\n', { mode: 0o755 });
    const script = fakeBsdScript(dir);
    const before = new Set(fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('kriya-pty-')));
    const host = new DirectSessionHost({ platform: 'darwin', findBin: (b) => (b === 'script' ? script : null) });
    try {
      await host.startDirect('notmux1-mac-int', { file: bin, args: [], cwd: dir, env: { PATH: '/usr/bin:/bin', HOME: dir }, tty: true });
      assert.ok(await waitFor(async () => /ready/.test(await host.capturePane('notmux1-mac-int'))), await host.capturePane('notmux1-mac-int'));
      await host.sendKeys('notmux1-mac-int', 'C-c');
      assert.ok(await waitFor(async () => /got SIGINT/.test(await host.capturePane('notmux1-mac-int'))), await host.capturePane('notmux1-mac-int'));
      await host.killSession('notmux1-mac-int');
      const left = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('kriya-pty-') && !before.has(f));
      assert.deepEqual(left, [], 'no FIFO folder left behind');
    } finally {
      await host.killAll();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the same program on a pipe (0.5.1) exits with the --print error: what tty: true avoids', { skip: !posix }, async () => {
    const { dir, bin } = fakeClaude();
    const host = new DirectSessionHost();
    try {
      await host.startDirect('notmux1-pipe', { file: bin, args: [], cwd: dir, env: { PATH: '/usr/bin:/bin' } });
      assert.ok(await waitFor(async () => !(await host.hasSession('notmux1-pipe'))));
      assert.match(await host.capturePane('notmux1-pipe'), /when using --print/);
    } finally {
      await host.killAll();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('no way to give it a terminal: it does not start, and its pane says why', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notmux1-nopty-'));
    const host = new DirectSessionHost({ findBin: () => null });
    try {
      await host.startDirect('notmux1-nopty', { file: '/bin/true', args: [], cwd: dir, env: {}, tty: true, exitFile: path.join(dir, 'exit') });
      assert.equal(await host.hasSession('notmux1-nopty'), false);
      assert.equal(await host.capturePane('notmux1-nopty'), NO_PTY_MESSAGE);
      assert.equal(fs.readFileSync(path.join(dir, 'exit'), 'utf8').trim(), '127');
      await host.killSession('notmux1-nopty');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('Claude sessions start the direct host with tty: true, and an exit at start says why in the chat', async () => {
    const src = fs.readFileSync(path.join(REPO, 'server', 'session.ts'), 'utf8');
    assert.match(src, /startDirect\(this\.tmuxName, \{[^}]*tty: true,/s);
    const { exitedWhy } = await import('../server/session.ts');
    assert.equal(
      exitedWhy('\nError: Input must be provided either through stdin or as a prompt argument when using --print\n\n[claude exited; upa restarts it before the next turn]\n'),
      ': Claude Code said: Error: Input must be provided either through stdin or as a prompt argument when using --print',
    );
    assert.equal(exitedWhy('\n\n'), '');
    assert.match(exitedWhy(`x\n${'y'.repeat(400)}`), /^: Claude Code said: …y{300}$/);
  });
});

describe('NAT-NOTMUX1: packaging', () => {
  test('the manifest requires the bundled tmux on Mac and Linux, run with -V', () => {
    const m = loadManifest();
    assert.deepEqual(m.bundle.platforms, ['darwin', 'linux']);
    assert.ok(m.bundle.files.includes('vendor/tmux/bin/tmux'));
    assert.ok(m.bundle.files.includes('vendor/tmux/licenses/tmux-COPYING'));
    const run = m.bundle.run.find((r: { id: string }) => r.id === 'tmux');
    assert.deepEqual(run.args, ['-V']);
    assert.match('tmux 3.5a', new RegExp(run.expect));
    assert.doesNotMatch('tmux 3.4', new RegExp(run.expect));
  });

  test('checkBundle: passes a bundle whose tmux runs, fails a missing or broken one, skips Windows', { skip: !posix }, () => {
    const manifest = loadManifest();
    const app = fakeApp();
    const lic = path.join(app, 'vendor', 'tmux', 'licenses');
    fs.mkdirSync(lic, { recursive: true });
    for (const f of ['tmux-COPYING', 'libevent-LICENSE', 'ncurses-COPYING']) fs.writeFileSync(path.join(lic, f), 'x');
    fs.writeFileSync(path.join(app, 'vendor', 'tmux', 'VERSION'), 'tmux 3.5a\n');
    const broken = fakeApp({ works: false });
    const empty = fakeApp({ tmux: false });
    try {
      const ok = checkBundle(app, { manifest, platform: 'linux' });
      assert.ok(ok.every((r: { status: string }) => r.status === 'pass'), JSON.stringify(ok));
      assert.ok(ok.some((r: { id: string }) => r.id === 'bundle:run:tmux'));
      const bad = checkBundle(broken, { manifest, platform: 'darwin' });
      assert.equal(bad.find((r: { id: string }) => r.id === 'bundle:run:tmux').status, 'fail');
      const none = checkBundle(empty, { manifest, platform: 'linux' });
      assert.equal(none.find((r: { id: string }) => r.id === 'bundle:vendor/tmux/bin/tmux').status, 'fail');
      assert.deepEqual(checkBundle(app, { manifest, platform: 'win32' }).map((r: { status: string }) => r.status), ['skip']);
    } finally {
      for (const d of [app, broken, empty]) fs.rmSync(d, { recursive: true, force: true });
    }
  });

  test('both packagers build tmux with build-tmux.sh into the app and check it with --bundle', () => {
    const lin = fs.readFileSync(path.join(REPO, 'scripts', 'package-linux-native.sh'), 'utf8');
    const mac = fs.readFileSync(path.join(REPO, 'scripts', 'package-macos-native.sh'), 'utf8');
    for (const [name, src] of [['linux', lin], ['macos', mac]] as const) {
      assert.match(src, /scripts\/build-tmux\.sh" "\$app_root\/vendor\/tmux"/, name);
      assert.match(src, /PC_BUNDLE=--bundle; \[ "\$BUNDLE_TMUX" != 0 \] \|\| PC_BUNDLE=[^\n]*\n[^\n]*package-check\.mjs" --boot [^\n]*\$\{PC_BUNDLE:\+"\$PC_BUNDLE"\}/, name);
      assert.match(src, /--no-tmux\) BUNDLE_TMUX=0/, name);
    }
    assert.match(mac, /arm64\) export MACOSX_DEPLOYMENT_TARGET="\$\{MACOSX_DEPLOYMENT_TARGET:-13\.0\}"/);
    assert.match(mac, /x64\) export MACOSX_DEPLOYMENT_TARGET="\$\{MACOSX_DEPLOYMENT_TARGET:-12\.0\}"/);
    assert.doesNotMatch(lin, /Recommends:[^\n]*tmux/, 'the .deb no longer needs a system tmux');
  });

  test('build-tmux.sh pins every source by SHA-256 and links the libraries statically', () => {
    const src = fs.readFileSync(path.join(REPO, 'scripts', 'build-tmux.sh'), 'utf8');
    for (const k of ['TMUX', 'LIBEVENT', 'NCURSES', 'UTF8PROC']) assert.match(src, new RegExp(`^${k}_SHA256="[0-9a-f]{64}"$`, 'm'), k);
    assert.match(src, /^TMUX_VERSION="3\.5a"$/m);
    assert.match(src, /--disable-shared/);
    assert.match(src, /--without-shared/);
    assert.match(src, /PKG_CONFIG_LIBDIR="\$DEPS\/lib\/pkgconfig"/);
    assert.equal(spawnSync('bash', ['-n', path.join(REPO, 'scripts', 'build-tmux.sh')]).status, 0);
  });

  test('the service PATH (systemd, launchd, the launcher) has the bundled tmux first', { skip: !posix }, async (t) => {
    // @ts-expect-error: a plain .mjs script without type declarations
    const ns = await import('../scripts/native-start.mjs');
    const appRoot = fakeApp();
    const bare = fakeApp({ tmux: false });
    t.after(() => {
      fs.rmSync(appRoot, { recursive: true, force: true });
      fs.rmSync(bare, { recursive: true, force: true });
    });
    // Only an app that has one (a dev checkout or the one-line install has none: PATH as before).
    assert.equal(ns.bundledTmuxBin(bare), '');
    const unit = ns.renderSystemdUnit({ name: 'n', appRoot, instanceDir: '/home/u/Kriya/n', nodeBin: '/opt/kriya-one/resources/node/bin/node', port: 19700, bind: '127.0.0.1', home: '/home/u' });
    assert.match(unit, new RegExp(`^Environment="?PATH=${appRoot}/vendor/tmux/bin:`, 'm'));
    const plist = ns.renderLaunchdPlist({ name: 'n', appRoot, instanceDir: '/Users/u/Kriya/n', nodeBin: '/x/node/bin/node', port: 19700, bind: '127.0.0.1', home: '/Users/u' });
    assert.match(plist, new RegExp(`<string>${appRoot}/vendor/tmux/bin:`));
    const env = ns.buildNativeEnv({ name: 'n', appRoot, instanceDir: '/home/u/Kriya/n', port: 19700, bind: '127.0.0.1' }, { PATH: '/usr/bin', HOME: '/home/u' }, 'linux');
    assert.equal(env.PATH.split(':')[0], `${appRoot}/vendor/tmux/bin`);
    assert.match(fs.readFileSync(path.join(REPO, 'deploy', 'one', 'kriya-native.sh'), 'utf8'), /prepend_path_dir "\$APP_ROOT\/vendor\/tmux\/bin"/);
  });

  // A real bundle (KRIYA_TEST_TMUX_BUNDLE=<…/vendor/tmux>, e.g. from scripts/build-tmux.sh): it runs and is 3.5a.
  test('a built bundle runs: tmux -V', { skip: !process.env.KRIYA_TEST_TMUX_BUNDLE && 'set KRIYA_TEST_TMUX_BUNDLE to a built vendor/tmux' }, () => {
    const dir = process.env.KRIYA_TEST_TMUX_BUNDLE!;
    const r = spawnSync(path.join(dir, 'bin', 'tmux'), ['-V'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'tmux 3.5a');
    assert.ok(fs.readdirSync(path.join(dir, 'share', 'terminfo')).length > 0);
  });
});
