import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  alwaysBlockedPaths,
  buildSeatbeltProfile,
  escapeSbplString,
  getNativeGuardBackend,
  probeDarwinSandbox,
  removeSeatbeltProfileFile,
  resolveNativeGuardPlan,
  sbplQuote,
  seatbeltArgs,
  writeSeatbeltProfileFile,
} from '../server/nativeguard.ts';
import { hasClaudeDescendant } from '../server/session.ts';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// On a Mac the packager also builds tmux from source (about two minutes): once for this whole file, in a cache it shares.
const PACK_MS = process.platform === 'darwin' ? 400_000 : 30_000;
if (process.platform === 'darwin' && !process.env.KRIYA_TMUX_CACHE) {
  const cache = (process.env.KRIYA_TMUX_CACHE = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-test-tmux-')));
  after(() => fs.rmSync(cache, { recursive: true, force: true }));
}
const { buildNativeEnv, checkNodeVersion, mergeStripTypesNodeOptions, renderLaunchdPlist, renderSystemdUnit, xmlEscape } = await import(
  path.join(REPO, 'scripts', 'native-start.mjs')
);
const { chromePath } = await import(path.join(REPO, 'tools', 'web-browser', 'lib', 'browser.mjs'));
const { gpuWanted, identity, launchArgs } = await import(path.join(REPO, 'tools', 'web-browser', 'lib', 'engine.mjs'));
const { findChromium } = await import(path.join(REPO, 'tools', 'web-devtools', 'lib', 'devtoolsd.mjs'));

function canBind(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

async function freePortPair(): Promise<number> {
  for (let i = 0; i < 60; i++) {
    // parallel-safe: a random pair, checked with canBind before use
    const port = 22000 + Math.floor(Math.random() * 18000);
    if ((await canBind(port)) && (await canBind(port + 100))) return port;
  }
  throw new Error('could not find a free port pair');
}

function writeExecutable(filePath: string, content: string): void {
  fs.writeFileSync(filePath, content, { mode: 0o755 });
  fs.chmodSync(filePath, 0o755);
}

// ---------------------------------------------------------------- 1. Seatbelt SBPL profile & injection defense

describe('D13 Phase 2 macOS Seatbelt (sandbox-exec) guard', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-d13-macos-sb-'));
  after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  test('SBPL string escaping defends against spaces, quotes, backslashes, newlines, and control bytes', () => {
    assert.equal(sbplQuote('/Users/alice/My Projects/worker 1'), '"/Users/alice/My Projects/worker 1"');
    assert.equal(sbplQuote('/tmp/a"b\\c'), '"/tmp/a\\"b\\\\c"');
    assert.equal(escapeSbplString('line1\n(allow default)\r\t'), 'line1\\n(allow default)\\r\\t');
    assert.throws(() => sbplQuote('/tmp/evil\0path'), /NUL/);
    assert.throws(() => sbplQuote('/tmp/ctrl\x07path'), /control character/);

    // Verify hostile injection path never creates a standalone SBPL directive
    const fakeHome = path.join(tmp, 'inj-home');
    const workDir = path.join(tmp, 'inj-work');
    const evilShare = path.join(tmp, 'evil")\n(allow default)\n("');
    fs.mkdirSync(fakeHome, { recursive: true });
    fs.mkdirSync(workDir, { recursive: true });
    const profile = buildSeatbeltProfile({
      cwd: workDir,
      home: fakeHome,
      rw: [evilShare],
      agentHome: path.join(fakeHome, 'Kriya', 'assistant', 'agent'),
      env: { HOME: fakeHome },
    });
    const lines = profile.split('\n');
    assert.equal(lines[0], '(version 1)');
    assert.equal(lines[1], '(deny default)');
    assert.equal(lines.filter((l) => l.trim() === '(allow default)').length, 0, 'no injected (allow default) directive');
    assert.ok(lines.some((l) => l.includes('evil\\")\\n(allow default)\\n(\\"')), 'hostile path safely escaped on a single line');
  });

  test('SBPL profile enforces strict write-allowlist and denies all macOS & Kriya key files', () => {
    const fakeHome = path.join(tmp, 'sec-home');
    const fakeAgent = path.join(fakeHome, 'Kriya', 'assistant', 'agent');
    const workDir = path.join(fakeHome, 'Projects', 'my app');
    const approvedRw = path.join(fakeHome, 'Shared Docs');
    const approvedRo = path.join(fakeHome, 'Reference Library');
    // NAT-WIN3: a worker's tmp is beside state/, never inside it (the default, and refused there).
    const tmpDir = path.join(fakeAgent, 'native-tmp', 'w1');
    for (const d of [workDir, approvedRw, approvedRo, tmpDir, path.join(fakeAgent, 'state', 'vault')]) {
      fs.mkdirSync(d, { recursive: true });
    }
    fs.writeFileSync(path.join(fakeHome, 'Kriya', 'assistant', 'kriya-one.env'), 'KRIYA_RUNTIME=native\n');
    fs.writeFileSync(path.join(fakeAgent, 'state', 'secrets.env'), 'SECRET=1\n');
    fs.writeFileSync(path.join(fakeAgent, 'state', 'auth.json'), '{}\n');

    const plan = resolveNativeGuardPlan(
      { id: 'worker-mac', cwd: workDir, tmpDir },
      { rw: [approvedRw], ro: [approvedRo] },
      { HOME: fakeHome, PATH: process.env.PATH, SSH_AUTH_SOCK: '/private/tmp/com.apple.launchd.abc/Listeners' },
      'darwin',
      fakeAgent,
      REPO,
    );
    assert.equal(plan.platform, 'darwin');
    assert.equal(plan.backend, 'seatbelt');

    const profile = buildSeatbeltProfile(plan);

    // Core structure
    assert.ok(profile.startsWith('(version 1)\n(deny default)\n(deny file-write*)\n'));

    // Write-allowlist: worker cwd, worker private tmpDir, approved rw share (NEVER blanket /tmp or /private/tmp!)
    const rwWork = fs.realpathSync(workDir);
    const rwShare = fs.realpathSync(approvedRw);
    const roShare = fs.realpathSync(approvedRo);
    const realTmp = fs.realpathSync(tmpDir);
    assert.ok(profile.includes(`(allow file-read* file-write* (subpath ${sbplQuote(rwWork)}))`));
    assert.ok(!profile.includes('(allow file-read* file-write* (subpath "/tmp"))'), 'must NOT blanket write-allow /tmp');
    assert.ok(!profile.includes('(allow file-read* file-write* (subpath "/private/tmp"))'), 'must NOT blanket write-allow /private/tmp');
    assert.ok(!profile.includes('(allow file-write* (subpath "/tmp"))'), 'must NOT blanket file-write* /tmp');
    assert.ok(!profile.includes('(allow file-write* (subpath "/private/tmp"))'), 'must NOT blanket file-write* /private/tmp');
    assert.ok(profile.includes(`(allow file-read* file-write* (subpath ${sbplQuote(rwShare)}))`));
    assert.ok(profile.includes(`(allow file-read* file-write* (subpath ${sbplQuote(realTmp)}))`));

    // Verify /tmp/<worker-tmp> normalizes to both /tmp/... and /private/tmp/... without granting blanket /tmp
    const scopedTmpProfile = buildSeatbeltProfile({
      cwd: workDir,
      home: fakeHome,
      tmpDir: '/tmp/kriya-worker-private-tmp/wt',
      agentHome: fakeAgent,
      env: { HOME: fakeHome },
    });
    assert.ok(!scopedTmpProfile.includes('(allow file-read* file-write* (subpath "/tmp"))'));
    assert.ok(!scopedTmpProfile.includes('(allow file-read* file-write* (subpath "/private/tmp"))'));
    assert.ok(scopedTmpProfile.includes('(allow file-read* file-write* (subpath "/private/tmp/kriya-worker-private-tmp/wt"))'));
    assert.ok(scopedTmpProfile.includes('(allow file-read* file-write* (subpath "/tmp/kriya-worker-private-tmp/wt"))'));
    assert.ok(!scopedTmpProfile.includes('/tmp/outside'), 'sibling /tmp paths must not be write-allowed');

    // Approved RO share and system dirs are read-only, NEVER file-write*
    assert.ok(profile.includes(`(allow file-read* (subpath ${sbplQuote(roShare)}))`));
    assert.ok(!profile.includes(`(allow file-read* file-write* (subpath ${sbplQuote(roShare)}))`));
    assert.ok(profile.includes('(allow file-read* (subpath "/System"))'));
    assert.ok(!profile.includes('(allow file-read* file-write* (subpath "/System"))'));
    assert.ok(!profile.includes(`(allow file-read* file-write* (subpath ${sbplQuote(fakeHome)}))`));

    // Explicit deny rules on every required macOS & Kriya key file
    const mustDeny = [
      path.join(fakeHome, '.ssh'),
      path.join(fakeHome, '.gnupg'),
      path.join(fakeHome, '.aws'),
      path.join(fakeHome, '.config/gcloud'),
      path.join(fakeHome, '.kube'),
      path.join(fakeHome, '.netrc'),
      path.join(fakeHome, '.git-credentials'),
      path.join(fakeHome, 'Library/Keychains'),
      '/Library/Keychains',
      path.join(fakeHome, 'Library/Application Support/Google/Chrome'),
      path.join(fakeHome, 'Library/Application Support/BraveSoftware'),
      path.join(fakeHome, 'Library/Application Support/Firefox'),
      path.join(fakeHome, 'Library/Safari'),
      path.join(fakeHome, 'Library/Cookies'),
      path.join(fakeAgent, 'state/vault'),
      path.join(fakeAgent, 'state/secrets.env'),
      path.join(fakeAgent, 'state/auth.json'),
      path.join(fakeHome, 'Kriya/assistant/kriya-one.env'),
    ];
    for (const p of mustDeny) {
      assert.ok(
        profile.includes(`(deny file-read* file-write* (subpath ${sbplQuote(p)}))`),
        `expected SBPL deny rule for ${p}`,
      );
      assert.ok(
        profile.includes(`(deny network-outbound (subpath ${sbplQuote(p)}))`),
        `expected SBPL network-outbound deny for ${p}`,
      );
    }

    // Granting a blocked macOS key path directly or via symlink must throw
    const keychainDir = path.join(fakeHome, 'Library', 'Keychains');
    fs.mkdirSync(keychainDir, { recursive: true });
    const symlinkToKeychain = path.join(tmp, 'kc-link');
    fs.symlinkSync(keychainDir, symlinkToKeychain);
    assert.throws(
      () => resolveNativeGuardPlan({ id: 'bad1', cwd: workDir }, { ro: [keychainDir] }, { HOME: fakeHome }, 'darwin', fakeAgent),
      /blocked secret path/,
    );
    assert.throws(
      () => resolveNativeGuardPlan({ id: 'bad2', cwd: workDir }, { rw: [symlinkToKeychain] }, { HOME: fakeHome }, 'darwin', fakeAgent),
      /blocked secret path/,
    );
    assert.throws(
      () => resolveNativeGuardPlan({ id: 'bad3', cwd: path.join(fakeAgent, 'state', 'vault') }, {}, { HOME: fakeHome }, 'darwin', fakeAgent),
      /blocked secret path/,
    );

    // alwaysBlockedPaths includes state/vault, state/secrets.env, state/auth.json
    const blk = alwaysBlockedPaths({ HOME: fakeHome }, 'darwin', fakeAgent);
    assert.ok(blk.includes(path.join(fakeAgent, 'state', 'vault')));
    assert.ok(blk.includes(path.join(fakeAgent, 'state', 'secrets.env')));
    assert.ok(blk.includes(path.join(fakeAgent, 'state', 'auth.json')));
  });

  test('probeDarwinSandbox, mode-0600 profile file, inline -p mode, and kriya-native-shell.mjs on darwin', () => {
    const mockDir = path.join(tmp, 'mock-sb');
    fs.mkdirSync(mockDir, { recursive: true });
    const logFile = path.join(mockDir, 'calls.log');

    const okMock = path.join(mockDir, 'sandbox-exec-ok');
    writeExecutable(
      okMock,
      `#!/bin/sh
echo "ARGS:$*" >> "${logFile}"
if [ "$1" = "-p" ]; then
  shift 2
  [ "$1" != "--" ] || shift
  exec "$@"
fi
if [ "$1" = "-f" ]; then
  PROF="$2"
  MODE=$(stat -c '%a' "$PROF" 2>/dev/null || stat -f '%Lp' "$PROF")
  echo "PROFILE_FILE:$PROF MODE:$MODE" >> "${logFile}"
  grep -q '(version 1)' "$PROF" || exit 91
  grep -q '(deny default)' "$PROF" || exit 92
  shift 2
  [ "$1" != "--" ] || shift
  exec "$@"
fi
exit 99
`,
    );

    const failMock = path.join(mockDir, 'sandbox-exec-fail');
    writeExecutable(
      failMock,
      `#!/bin/sh
echo "sandbox-exec: Operation not permitted" >&2
exit 71
`,
    );

    // 1) Probe usable, blocked, missing
    const usable = probeDarwinSandbox({ ...process.env, KRIYA_NATIVE_SANDBOX_EXEC: okMock }, 'darwin');
    assert.equal(usable.state, 'usable');
    const blocked = probeDarwinSandbox({ ...process.env, KRIYA_NATIVE_SANDBOX_EXEC: failMock }, 'darwin');
    assert.equal(blocked.state, 'blocked');
    assert.match(blocked.detail, /Operation not permitted/);
    const missing = probeDarwinSandbox({ ...process.env, KRIYA_NATIVE_SANDBOX_EXEC: path.join(mockDir, 'nope') }, 'darwin');
    assert.equal(missing.state, 'missing');

    // 2) Backend probe + buildCommand (file mode 0600 & inline -p mode)
    const mac = getNativeGuardBackend('darwin')!;
    const caps = mac.probe({ ...process.env, KRIYA_NATIVE_SANDBOX_EXEC: okMock });
    assert.equal(caps.available, true);
    assert.equal(caps.backend, 'seatbelt');
    assert.equal(caps.seatbelt, 'usable');

    const workDir = path.join(tmp, 'shell-work');
    const tmpDir = path.join(tmp, 'shell-tmp');
    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(tmpDir, { recursive: true });
    const plan = resolveNativeGuardPlan(
      { id: 'mac-shell', cwd: workDir, tmpDir },
      {},
      { HOME: tmp, PATH: process.env.PATH },
      'darwin',
      path.join(tmp, 'ag'),
      REPO,
    );

    const fileCmd = mac.buildCommand(plan, ['/bin/bash', '-c', 'echo hi'], {
      PATH: process.env.PATH || '/usr/bin:/bin',
      KRIYA_NATIVE_SANDBOX_EXEC: okMock,
    });
    assert.equal(fileCmd.file, okMock);
    assert.equal(fileCmd.args[0], '-f');
    assert.ok(fileCmd.profilePath && fs.existsSync(fileCmd.profilePath));
    assert.equal(fs.statSync(fileCmd.profilePath).mode & 0o777, 0o600, 'Seatbelt profile file must be mode 0600');
    removeSeatbeltProfileFile(fileCmd.profilePath);
    assert.equal(fs.existsSync(fileCmd.profilePath), false);

    // Inline -p mode
    const inlineArgs = seatbeltArgs(plan, ['/usr/bin/true'], { inline: true });
    assert.equal(inlineArgs[0], '-p');
    assert.ok(inlineArgs[1]!.startsWith('(version 1)\n'));
    assert.equal(inlineArgs[2], '--');
    assert.equal(inlineArgs[3], '/usr/bin/true');

    // Direct writeSeatbeltProfileFile permissions
    const directFile = writeSeatbeltProfileFile('(version 1)\n(deny default)\n', tmp);
    assert.equal(fs.statSync(directFile).mode & 0o777, 0o600);
    removeSeatbeltProfileFile(directFile);

    // 3) bin/kriya-native-shell.mjs end-to-end on darwin plan with mock sandbox-exec (and temp file cleanup!)
    const planFile = path.join(tmp, 'darwin-plan.json');
    fs.writeFileSync(planFile, JSON.stringify(plan, null, 2));
    const shRes = spawnSync(
      process.execPath,
      [path.join(REPO, 'bin', 'kriya-native-shell.mjs'), '-c', 'echo "HELLO_SEATBELT:$KRIYA_NATIVE_GUARD"'],
      {
        encoding: 'utf8',
        env: { ...process.env, KRIYA_NATIVE_PLAN: planFile, KRIYA_NATIVE_SANDBOX_EXEC: okMock },
        timeout: 10_000,
      },
    );
    assert.equal(shRes.status, 0, `stderr: ${shRes.stderr}`);
    assert.match(shRes.stdout, /HELLO_SEATBELT:seatbelt/);
    const callLog = fs.readFileSync(logFile, 'utf8');
    const profMatch = callLog.match(/PROFILE_FILE:(\S+) MODE:(\d+)/);
    assert.ok(profMatch, `expected mock sandbox-exec to log profile file & mode:\n${callLog}`);
    assert.equal(profMatch[2], '600', 'kriya-native-shell must write mode-0600 profile');
    assert.equal(fs.existsSync(profMatch[1]!), false, 'kriya-native-shell must delete temp .sb profile on exit');

    // Fail closed when sandbox-exec is missing (never silently downgrade!)
    const failClosed = spawnSync(
      process.execPath,
      [path.join(REPO, 'bin', 'kriya-native-shell.mjs'), '-c', 'echo SHOULD_NOT_RUN'],
      {
        encoding: 'utf8',
        env: { ...process.env, KRIYA_NATIVE_PLAN: planFile, KRIYA_NATIVE_SANDBOX_EXEC: path.join(mockDir, 'missing') },
        timeout: 10_000,
      },
    );
    assert.equal(failClosed.status, 126);
    assert.ok(!failClosed.stdout.includes('SHOULD_NOT_RUN'));
  });
});

// ---------------------------------------------------------------- 2. launchd plist & XML escaping

describe('D13 Phase 2 launchd LaunchAgent plist & XML safety', () => {
  test('renderLaunchdPlist generates valid macOS LaunchAgent XML with Homebrew PATH & escaped special chars', () => {
    assert.equal(xmlEscape(`a&b<c>d"e'f`), 'a&amp;b&lt;c&gt;d&quot;e&apos;f');

    const plist = renderLaunchdPlist({
      name: 'assistant',
      appRoot: '/Applications/Kriya One.app/Contents/Resources/app',
      instanceDir: `/Users/alice/Kriya & <Test>/assistant`,
      nodeBin: '/opt/homebrew/bin/node',
      port: 8810,
      bind: '127.0.0.1',
      shares: [`/Users/alice/Docs & "Notes":docs:ro`],
      unguarded: false,
      noAgents: false,
      home: '/Users/alice',
    });

    assert.ok(plist.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.ok(plist.includes('<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"'));
    assert.ok(plist.includes('<key>Label</key>\n  <string>in.getkriya.one.assistant</string>'));
    assert.ok(plist.includes('<key>RunAtLoad</key>\n  <true/>'));
    assert.ok(plist.includes('<key>KeepAlive</key>'));
    assert.ok(plist.includes('/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'));
    assert.ok(plist.includes('/Users/alice/.local/bin'), 'launchd plist PATH must include $HOME/.local/bin');
    assert.ok(plist.includes('/Users/alice/.npm-global/bin'), 'launchd plist PATH must include $HOME/.npm-global/bin');
    assert.ok(plist.includes('/Users/alice/.claude/local'), 'launchd plist PATH must include $HOME/.claude/local');
    assert.ok(plist.includes('<key>KRIYA_RUNTIME</key>\n    <string>native</string>'));
    assert.ok(plist.includes('<key>LANG</key>\n    <string>en_US.UTF-8</string>'), 'launchd plist must set UTF-8 LANG');
    assert.ok(plist.includes('<key>LC_ALL</key>\n    <string>en_US.UTF-8</string>'), 'launchd plist must set UTF-8 LC_ALL');
    assert.ok(plist.includes('<key>UPA_PORT</key>\n    <string>8810</string>'));
    assert.ok(plist.includes('<key>UPA_CANVAS_PORT</key>\n    <string>8910</string>'));
    assert.ok(plist.includes('<key>StandardOutPath</key>'));
    assert.ok(plist.includes('logs/server.log</string>'));
    assert.ok(plist.includes('<key>StandardErrorPath</key>'));
    assert.ok(plist.includes('logs/server.err.log</string>'));
    // XML escaping verified
    assert.ok(plist.includes('Kriya &amp; &lt;Test&gt;/assistant'));
    assert.ok(plist.includes('Docs &amp; &quot;Notes&quot;:docs:ro'));
    // Zero container root leaks
    assert.ok(!plist.includes('>/opt/upa<'));
    assert.ok(!plist.includes('>/agent<'));
    assert.ok(!plist.includes('>/shared<'));
  });

  test('scripts/native-start.mjs --print-plist outputs valid plist for the instance', () => {
    const r = spawnSync(
      process.execPath,
      [path.join(REPO, 'scripts', 'native-start.mjs'), '--name', 'macdemo', '--port', '19820', '--data', '/tmp/mac-kriya', '--print-plist'],
      { encoding: 'utf8', timeout: 10_000 },
    );
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    assert.ok(r.stdout.includes('<string>in.getkriya.one.macdemo</string>'));
    assert.ok(r.stdout.includes('<string>19820</string>'));
    assert.ok(r.stdout.includes('<string>19920</string>'));
    assert.ok(r.stdout.includes('/tmp/mac-kriya/macdemo/logs/server.log'));
  });
});

// ---------------------------------------------------------------- 3. Darwin kriya-native.sh & install.sh (0 Colima calls!)

describe('D13 Phase 2 Darwin CLI lifecycle & zero-Colima install.sh', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-d13-mac-cli-'));
  after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  test('kriya-native.sh Darwin lifecycle uses launchctl bootstrap/kickstart/bootout and manages LaunchAgent plist', async () => {
    const fakeHome = path.join(tmp, 'home');
    const mockBin = path.join(tmp, 'mock-bin');
    const dataDir = path.join(fakeHome, 'Kriya');
    const launchLog = path.join(tmp, 'launchctl.log');
    const stateFile = path.join(tmp, 'launchctl.loaded');
    const serverPidFile = path.join(tmp, 'mock-healthz.pid');
    const port = await freePortPair();
    fs.mkdirSync(fakeHome, { recursive: true });
    fs.mkdirSync(mockBin, { recursive: true });

    // Tiny mock HTTP server helper launched by our mock launchctl on bootstrap so wait_healthz passes authentically.
    const healthResponder = path.join(tmp, 'healthz-server.mjs');
    fs.writeFileSync(
      healthResponder,
      `import http from 'node:http';
const port = Number(process.argv[2]);
const s = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true, runtime: 'native' }));
});
s.listen(port, '127.0.0.1');
process.on('SIGTERM', () => s.close(() => process.exit(0)));
`,
    );

    const mockLaunchctl = path.join(mockBin, 'launchctl');
    writeExecutable(
      mockLaunchctl,
      `#!/bin/sh
echo "LAUNCHCTL:$*" >> "${launchLog}"
case "$1" in
  print)
    case "$2" in
      gui/*/*)
        [ -f "${stateFile}" ] && exit 0 || exit 113
        ;;
      gui/*)
        exit 0
        ;;
    esac
    ;;
  bootstrap)
    touch "${stateFile}"
    nohup "${process.execPath}" "${healthResponder}" "${port}" >/dev/null 2>&1 &
    echo "$!" > "${serverPidFile}"
    exit 0
    ;;
  kickstart)
    touch "${stateFile}"
    if [ ! -f "${serverPidFile}" ] || ! kill -0 "$(cat "${serverPidFile}" 2>/dev/null)" 2>/dev/null; then
      nohup "${process.execPath}" "${healthResponder}" "${port}" >/dev/null 2>&1 &
      echo "$!" > "${serverPidFile}"
    fi
    exit 0
    ;;
  bootout)
    rm -f "${stateFile}"
    if [ -f "${serverPidFile}" ]; then
      kill "$(cat "${serverPidFile}")" 2>/dev/null || true
      rm -f "${serverPidFile}"
    fi
    exit 0
    ;;
esac
exit 0
`,
    );

    const env = {
      ...process.env,
      HOME: fakeHome,
      KRIYA_NATIVE_OS: 'Darwin',
      KRIYA_NODE_BIN: process.execPath, // the test's own Node: no Node download mid-test (a Node 22 lane would fetch 24)
      // NAT-TESTSAFE1: under node:test kriya-native.sh wants a LaunchAgents folder of the test's own (never ~/Library/LaunchAgents).
      KRIYA_LAUNCH_AGENTS_DIR: path.join(fakeHome, 'LaunchAgents-test'),
      PATH: `${mockBin}:${process.env.PATH || '/usr/bin:/bin'}`,
    };
    const script = path.join(REPO, 'deploy', 'one', 'kriya-native.sh');
    const common = ['--name', 'mactest', '--port', String(port), '--bind', '127.0.0.1', '--data', dataDir];

    try {
      // plist subcommand
      const pl = spawnSync('sh', [script, 'plist', ...common], { encoding: 'utf8', env, timeout: 10_000 });
      assert.equal(pl.status, 0, `plist failed: ${pl.stderr}`);
      assert.ok(pl.stdout.includes('in.getkriya.one.mactest'));

      // install -> writes $KRIYA_LAUNCH_AGENTS_DIR/in.getkriya.one.mactest.plist & calls launchctl bootstrap
      const inst = spawnSync('sh', [script, 'install', ...common, '--no-agents'], { encoding: 'utf8', env, timeout: 15_000 });
      assert.equal(inst.status, 0, `install failed:\n${inst.stdout}\n${inst.stderr}`);
      const plistPath = path.join(fakeHome, 'LaunchAgents-test', 'in.getkriya.one.mactest.plist');
      assert.ok(fs.existsSync(plistPath), 'LaunchAgent plist created');
      assert.ok(fs.readFileSync(plistPath, 'utf8').includes('<string>in.getkriya.one.mactest</string>'));

      // status reports Launchd loaded + /healthz native
      const st = spawnSync('sh', [script, 'status', ...common], { encoding: 'utf8', env, timeout: 10_000 });
      assert.equal(st.status, 0);
      assert.ok(st.stdout.includes('Launchd:  in.getkriya.one.mactest (loaded)'));
      assert.ok(st.stdout.includes('"runtime":"native"'));

      // start while already loaded uses launchctl kickstart -k
      const re = spawnSync('sh', [script, 'start', ...common], { encoding: 'utf8', env, timeout: 10_000 });
      assert.equal(re.status, 0, `start failed:\n${re.stdout}\n${re.stderr}`);

      // stop uses launchctl bootout
      const sp = spawnSync('sh', [script, 'stop', ...common], { encoding: 'utf8', env, timeout: 10_000 });
      assert.equal(sp.status, 0);

      // uninstall --purge removes plist + instance dir
      const un = spawnSync('sh', [script, 'uninstall', ...common, '--purge'], { encoding: 'utf8', env, timeout: 10_000 });
      assert.equal(un.status, 0);
      assert.equal(fs.existsSync(plistPath), false, 'plist removed on uninstall');
      assert.equal(fs.existsSync(path.join(dataDir, 'mactest')), false, 'instance dir purged');

      const calls = fs.readFileSync(launchLog, 'utf8');
      const uid = process.getuid!();
      assert.ok(calls.includes(`LAUNCHCTL:bootstrap gui/${uid} ${plistPath}`), `expected bootstrap call in:\n${calls}`);
      assert.ok(calls.includes(`LAUNCHCTL:kickstart -k gui/${uid}/in.getkriya.one.mactest`), `expected kickstart call in:\n${calls}`);
      assert.ok(calls.includes(`LAUNCHCTL:bootout gui/${uid}/in.getkriya.one.mactest`), `expected bootout call in:\n${calls}`);
    } finally {
      if (fs.existsSync(serverPidFile)) {
        try {
          process.kill(Number(fs.readFileSync(serverPidFile, 'utf8').trim()), 'SIGTERM');
        } catch {}
      }
    }
  });

  test('install.sh --check on Darwin never calls a VM, a container engine or Homebrew (0 calls)', () => {
    const poisonDir = path.join(tmp, 'poison-bin');
    const hitFile = path.join(tmp, 'forbidden-called.log');
    fs.mkdirSync(poisonDir, { recursive: true });
    for (const forbidden of ['colima', 'limactl', 'docker', 'brew']) {
      writeExecutable(
        path.join(poisonDir, forbidden),
        `#!/bin/sh
echo "FORBIDDEN:${forbidden}:$*" >> "${hitFile}"
exit 99
`,
      );
    }

    const r = spawnSync('sh', [path.join(REPO, 'deploy', 'one', 'install.sh'), '--check'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        KRIYA_NATIVE_OS: 'Darwin',
        PATH: `${poisonDir}:${process.env.PATH || '/usr/bin:/bin'}`,
      },
      timeout: 15_000,
    });
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    const parsed = JSON.parse(r.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.runtime, 'native');
    assert.equal(fs.existsSync(hitFile), false, 'install.sh on Darwin must NEVER invoke colima/docker/brew');
  });
});

// ---------------------------------------------------------------- 4. macOS Chromium & Metal GPU discovery

describe('D13 Phase 2 macOS Chromium & Apple Silicon Metal GPU discovery', () => {
  test('web-browser & web-devtools discover macOS Chrome and Playwright mac-arm64 binaries, and engage Metal GPU', () => {
    const chromeApp = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    const pwChrome = '/Users/alice/Library/Caches/ms-playwright/chromium-1181/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
    const pwShell = '/Users/alice/Library/Caches/ms-playwright/chromium_headless_shell-1181/chrome-headless-shell-mac-arm64/chrome-headless-shell';

    // 1) web-browser chromePath prefers macOS Playwright Chromium when present, else /Applications/Google Chrome.app
    assert.equal(
      chromePath(
        { KRIYA_RUNTIME: 'native', HOME: '/Users/alice' },
        'darwin',
        (p: string) => p === '/Users/alice/Library/Caches/ms-playwright' || p === pwChrome,
        () => ['chromium-1181'],
      ),
      pwChrome,
    );
    assert.equal(
      chromePath({ KRIYA_RUNTIME: 'native', HOME: '/Users/alice' }, 'darwin', (p: string) => p === chromeApp, () => []),
      chromeApp,
    );

    // 2) web-devtools findChromium discovers macOS Playwright headless shell and /Applications/Google Chrome.app
    assert.equal(
      findChromium(
        false,
        { KRIYA_RUNTIME: 'native', HOME: '/Users/alice' },
        'darwin',
        (p: string) => p === '/Users/alice/Library/Caches/ms-playwright' || p === pwShell,
        () => ['chromium_headless_shell-1181'],
      ),
      pwShell,
    );
    assert.equal(
      findChromium(false, { KRIYA_RUNTIME: 'native', HOME: '/Users/alice' }, 'darwin', (p: string) => p === chromeApp, () => []),
      chromeApp,
    );

    // 3) Real Apple Silicon Metal GPU enabled on darwin native without Linux /dev/dri or libEGL.so.1
    const gpu = gpuWanted({ KRIYA_RUNTIME: 'native' }, () => false, 'darwin');
    assert.equal(gpu.gpu, true);
    assert.match(gpu.reason, /Metal/);
    assert.equal(gpuWanted({ KRIYA_RUNTIME: 'native', WEB_BROWSER_GPU: 'off' }, () => false, 'darwin').gpu, false);

    const args = launchArgs({ profile: '/tmp/p', userAgent: 'UA', gpu: true, platform: 'darwin' });
    assert.ok(args.includes('--use-angle=metal'), 'macOS GPU must use Metal ANGLE backend');
    assert.ok(!args.includes('--use-angle=vulkan'), 'macOS GPU must not force Linux Vulkan');

    const macId = identity({ version: '156.0.8078.4', arch: 'arm64', platform: 'darwin' });
    assert.equal(macId.userAgentMetadata.platform, 'macOS');
    assert.equal(macId.userAgentMetadata.architecture, 'arm');
  });
});

// ---------------------------------------------------------------- 5. Unsigned Kriya One.app & .dmg packager

describe('D13 Phase 2 unsigned Kriya One.app & .dmg packager', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-d13-pkg-'));
  after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  test('scripts/package-macos-native.sh builds valid Kriya One.app bundle, Info.plist, ICNS icon, tar.gz & hdiutil command', () => {
    const outDir = path.join(tmp, 'out-linux');
    const ver = fs.readFileSync(path.join(REPO, 'VERSION'), 'utf8').trim();
    const r = spawnSync(
      'bash',
      [path.join(REPO, 'scripts', 'package-macos-native.sh'), '--out', outDir, '--arch', 'arm64', '--no-electron', '--no-node-bundle', '--no-node-modules'],
      { encoding: 'utf8', timeout: PACK_MS },
    );
    assert.equal(r.status, 0, `packager failed:\n${r.stdout}\n${r.stderr}`);

    const appDir = path.join(outDir, 'Kriya One.app');
    const plistPath = path.join(appDir, 'Contents', 'Info.plist');
    const launcherPath = path.join(appDir, 'Contents', 'Resources', 'kriya-launcher');
    const icnsPath = path.join(appDir, 'Contents', 'Resources', 'kriya.icns');
    const appRoot = path.join(appDir, 'Contents', 'Resources', 'kriya');
    const shellRoot = path.join(appDir, 'Contents', 'Resources', 'app');

    // Bundle structure: Kriya in Resources/kriya, the desktop shell (Electron's app folder) in Resources/app
    assert.ok(fs.existsSync(plistPath));
    assert.equal(fs.readFileSync(path.join(appDir, 'Contents', 'PkgInfo'), 'utf8'), 'APPL????');
    assert.ok((fs.statSync(launcherPath).mode & 0o111) !== 0, 'kriya-launcher must be executable');
    assert.ok((fs.statSync(path.join(appDir, 'Contents', 'MacOS', 'KriyaOne')).mode & 0o111) !== 0, 'KriyaOne must be executable');
    for (const f of ['main.mjs', 'lib.mjs', 'preload.cjs', 'splash.html', 'icons/trayTemplate.png', 'icons/icon.png']) {
      assert.ok(fs.existsSync(path.join(shellRoot, f)), `desktop shell file ${f} must be in Contents/Resources/app`);
    }
    const shellPkg = JSON.parse(fs.readFileSync(path.join(shellRoot, 'package.json'), 'utf8'));
    assert.equal(shellPkg.main, 'main.mjs');
    assert.equal(shellPkg.version, ver, 'desktop shell package.json is stamped with VERSION');
    assert.ok(!fs.existsSync(path.join(shellRoot, 'server')), 'the Kriya server is not inside the shell folder');
    assert.ok(fs.existsSync(path.join(appRoot, 'server', 'main.ts')));
    assert.ok(fs.existsSync(path.join(appRoot, 'server', 'nativeguard.ts')));
    assert.ok(fs.existsSync(path.join(appRoot, 'bin', 'kriya-native-shell.mjs')));
    assert.ok(fs.existsSync(path.join(appRoot, 'scripts', 'native-start.mjs')));
    assert.ok(fs.existsSync(path.join(appRoot, 'deploy', 'one', 'kriya-native.sh')));

    // Info.plist validity
    const plist = fs.readFileSync(plistPath, 'utf8');
    assert.ok(plist.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.ok(plist.includes('<key>CFBundleName</key>\n  <string>Kriya One</string>'));
    assert.ok(plist.includes('<key>CFBundleIdentifier</key>\n  <string>in.getkriya.one</string>'));
    assert.ok(plist.includes('<key>CFBundleExecutable</key>\n  <string>KriyaOne</string>'));
    assert.ok(plist.includes(`<key>CFBundleShortVersionString</key>\n  <string>${ver}</string>`));
    assert.ok(plist.includes('<key>CFBundleIconFile</key>\n  <string>kriya.icns</string>'));
    assert.match(plist, /<key>NSMicrophoneUsageDescription<\/key>\n {2}<string>[^<]*voice[^<]*<\/string>/);
    assert.ok(plist.includes('<key>NSPrincipalClass</key>\n  <string>AtomApplication</string>'), 'Electron needs AtomApplication');
    assert.ok(plist.includes('<string>arm64</string>'));

    // ICNS container header ('icns' + total length) and an 'ic09' 512x512 PNG chunk among its chunks, in any order
    // (macOS 15's iconutil writes ic12 first; the fallback writer ic09 first)
    const icns = fs.readFileSync(icnsPath);
    assert.equal(icns.subarray(0, 4).toString('ascii'), 'icns');
    assert.equal(icns.readUInt32BE(4), icns.length);
    const chunks: string[] = [];
    for (let at = 8; at + 8 <= icns.length; ) {
      const len = icns.readUInt32BE(at + 4);
      chunks.push(icns.subarray(at, at + 4).toString('ascii'));
      if (len < 8) break;
      at += len;
    }
    assert.ok(chunks.includes('ic09'), `an ic09 chunk: ${chunks.join(' ')}`);

    // NAT-SHELL1: the packager pins Electron (darwin arm64 + x64 SHA-256) and verifies it before unpacking
    const pkgSh = fs.readFileSync(path.join(REPO, 'scripts', 'package-macos-native.sh'), 'utf8');
    assert.match(pkgSh, /^DEFAULT_ELECTRON_VERSION="\d+\.\d+\.\d+"$/m);
    assert.match(pkgSh, /^ELECTRON_SHA256_DARWIN_ARM64="[0-9a-f]{64}"$/m);
    assert.match(pkgSh, /^ELECTRON_SHA256_DARWIN_X64="[0-9a-f]{64}"$/m);
    assert.ok(pkgSh.indexOf('Verified Electron SHA-256') < pkgSh.indexOf('unzip -q "$zip_path"'), 'hash is checked before unzip');

    // Launcher script syntax check via sh -n
    const shSyntax = spawnSync('sh', ['-n', launcherPath], { encoding: 'utf8' });
    assert.equal(shSyntax.status, 0, `launcher sh -n failed: ${shSyntax.stderr}`);

    // Archive created and 1-line hdiutil hint printed on Linux (a Mac makes the .dmg and the .zip itself)
    if (process.platform !== 'darwin') {
      const tarPath = path.join(outDir, `Kriya-One-${ver}-arm64-unsigned.app.tar.gz`);
      assert.ok(fs.existsSync(tarPath), 'expected .app.tar.gz archive on Linux');
      assert.ok(r.stdout.includes('hdiutil create'), 'expected 1-line hdiutil create hint on Linux');
    }

    // Also verify Darwin DMG packaging branch via mock hdiutil (checking /Applications symlink in DMG staging!)
    const mockBin = path.join(tmp, 'mock-hdiutil-bin');
    const dmgOut = path.join(tmp, 'out-darwin');
    const hdiLog = path.join(tmp, 'hdiutil.log');
    fs.mkdirSync(mockBin, { recursive: true });
    writeExecutable(
      path.join(mockBin, 'hdiutil'),
      `#!/bin/sh
echo "HDIUTIL:$*" >> "${hdiLog}"
SRC=""
OUT=""
while [ $# -gt 0 ]; do
  case "$1" in
    -srcfolder) SRC="$2"; shift 2 ;;
    *) OUT="$1"; shift ;;
  esac
done
[ -d "$SRC/Kriya One.app" ] || exit 81
[ -L "$SRC/Applications" ] || exit 82
[ "$(readlink "$SRC/Applications")" = "/Applications" ] || exit 83
printf 'FAKE_UDZO_DMG\n' > "$OUT"
`,
    );
    // NAT-INST1: ditto makes the .zip the one-line installer takes (macOS only, like hdiutil).
    writeExecutable(path.join(mockBin, 'ditto'), `#!/bin/sh\necho "DITTO:$*" >> "${hdiLog}"\nfor a; do last="$a"; done\nprintf 'FAKE_ZIP\\n' > "$last"\n`);
    const dmgRun = spawnSync(
      'bash',
      [path.join(REPO, 'scripts', 'package-macos-native.sh'), '--out', dmgOut, '--arch', 'arm64', '--no-electron', '--no-node-bundle', '--no-node-modules'],
      {
        encoding: 'utf8',
        env: { ...process.env, KRIYA_PACKAGE_OS: 'Darwin', PATH: `${mockBin}:${process.env.PATH || '/usr/bin:/bin'}` },
        timeout: PACK_MS,
      },
    );
    assert.equal(dmgRun.status, 0, `mock Darwin DMG failed:\n${dmgRun.stdout}\n${dmgRun.stderr}`);
    const dmgPath = path.join(dmgOut, `Kriya-One-${ver}-arm64-unsigned.dmg`);
    assert.ok(fs.existsSync(dmgPath), 'unsigned DMG created on Darwin');
    const hdiArgs = fs.readFileSync(hdiLog, 'utf8');
    assert.ok(hdiArgs.includes('-format UDZO'));
    assert.ok(hdiArgs.includes('-quiet'), 'hdiutil stays headless (-quiet)');
    assert.match(hdiArgs, /^DITTO:-c -k --sequesterRsrc --keepParent .*\/Kriya One\.app .*\/Kriya-One-[^ ]+-arm64-unsigned\.zip$/m, 'the .zip of the same bundle (NAT-INST1)');
    assert.ok(fs.existsSync(path.join(dmgOut, `Kriya-One-${ver}-arm64-unsigned.zip`)));
  });
});

// ---------------------------------------------------------------- 6. Node 22.6-22.17 --experimental-strip-types auto-support

describe('D13 Node 22.6-22.17 --experimental-strip-types auto-support', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-d13-node22-'));
  after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  test('checkNodeVersion and mergeStripTypesNodeOptions handle Node 22.6-22.17, 22.18+, 24+, and reject <22.6', () => {
    assert.deepEqual(checkNodeVersion('v20.19.0'), { ok: false, major: 20, minor: 19, needsStripTypes: false });
    assert.deepEqual(checkNodeVersion('v22.5.1'), { ok: false, major: 22, minor: 5, needsStripTypes: false });
    assert.deepEqual(checkNodeVersion('v22.6.0'), { ok: true, major: 22, minor: 6, needsStripTypes: true });
    assert.deepEqual(checkNodeVersion('v22.17.0'), { ok: true, major: 22, minor: 17, needsStripTypes: true });
    assert.deepEqual(checkNodeVersion('22.17.1'), { ok: true, major: 22, minor: 17, needsStripTypes: true });
    assert.deepEqual(checkNodeVersion('v22.18.0'), { ok: true, major: 22, minor: 18, needsStripTypes: false });
    assert.deepEqual(checkNodeVersion('v23.5.0'), { ok: true, major: 23, minor: 5, needsStripTypes: true });
    assert.deepEqual(checkNodeVersion('v23.6.0'), { ok: true, major: 23, minor: 6, needsStripTypes: false });
    assert.deepEqual(checkNodeVersion('v24.21.0'), { ok: true, major: 24, minor: 21, needsStripTypes: false });

    assert.equal(mergeStripTypesNodeOptions('', 'v22.17.0'), '--experimental-strip-types --no-warnings');
    assert.equal(mergeStripTypesNodeOptions('--max-old-space-size=2048', 'v22.17.0'), '--max-old-space-size=2048 --experimental-strip-types --no-warnings');
    assert.equal(mergeStripTypesNodeOptions('--experimental-strip-types --no-warnings', 'v22.17.0'), '--experimental-strip-types --no-warnings');
    assert.equal(mergeStripTypesNodeOptions('', 'v22.18.0'), '');
    assert.equal(mergeStripTypesNodeOptions('', 'v24.21.0'), '');

    const env22 = buildNativeEnv(
      { name: 'n22', appRoot: REPO, instanceDir: path.join(tmp, 'n22'), port: 19840, bind: '127.0.0.1', nodeVersion: 'v22.17.0' },
      { HOME: tmp },
      'darwin',
    );
    assert.equal(env22.NODE_OPTIONS, '--experimental-strip-types --no-warnings');

    const env24 = buildNativeEnv(
      { name: 'n24', appRoot: REPO, instanceDir: path.join(tmp, 'n24'), port: 19841, bind: '127.0.0.1', nodeVersion: 'v24.21.0' },
      { HOME: tmp },
      'darwin',
    );
    assert.equal(env24.NODE_OPTIONS, undefined);
    assert.ok(env24.PATH.includes(path.join(tmp, '.local', 'bin')), 'buildNativeEnv PATH includes $HOME/.local/bin');
    assert.ok(env24.PATH.includes(path.join(tmp, '.npm-global', 'bin')), 'buildNativeEnv PATH includes $HOME/.npm-global/bin');
    assert.ok(env24.PATH.includes(path.join(tmp, '.claude', 'local')), 'buildNativeEnv PATH includes $HOME/.claude/local');

    const plist22 = renderLaunchdPlist({
      name: 'n22',
      appRoot: REPO,
      instanceDir: path.join(tmp, 'n22'),
      nodeBin: '/opt/homebrew/bin/node',
      port: 19840,
      bind: '127.0.0.1',
      nodeVersion: 'v22.17.0',
    });
    assert.ok(plist22.includes('<key>NODE_OPTIONS</key>\n    <string>--experimental-strip-types --no-warnings</string>'));

    const unit22 = renderSystemdUnit({
      name: 'n22',
      appRoot: REPO,
      instanceDir: path.join(tmp, 'n22'),
      nodeBin: '/usr/bin/node',
      port: 19840,
      bind: '127.0.0.1',
      nodeVersion: 'v22.17.0',
    });
    assert.ok(unit22.includes('Environment="NODE_OPTIONS=--experimental-strip-types --no-warnings"'));
  });

  test('kriya-native.sh, packaged KriyaOne launcher, and kriya-native.ps1 auto-enable --experimental-strip-types on Node 22.17', () => {
    const makeFakeNode = (dir: string, version: string, logFile: string) => {
      fs.mkdirSync(dir, { recursive: true });
      writeExecutable(
        path.join(dir, 'node'),
        `#!/bin/sh
if [ "$1" = "-v" ]; then
  echo "${version}"
  exit 0
fi
echo "NODE_OPTIONS=${'${NODE_OPTIONS:-}'}" > "${logFile}"
exit 0
`,
      );
    };

    const script = path.join(REPO, 'deploy', 'one', 'kriya-native.sh');

    // 1) kriya-native.sh with Node v22.17.0 adds --experimental-strip-types --no-warnings
    const bin22 = path.join(tmp, 'bin-22-17');
    const log22 = path.join(tmp, 'node22.log');
    makeFakeNode(bin22, 'v22.17.0', log22);
    const r22 = spawnSync('sh', [script, 'check', '--name', 'n22', '--data', tmp], {
      encoding: 'utf8',
      env: { ...process.env, NODE_OPTIONS: '', PATH: `${bin22}:${process.env.PATH || '/usr/bin:/bin'}` },
      timeout: 10_000,
    });
    assert.equal(r22.status, 0, `kriya-native.sh check failed for v22.17.0: ${r22.stderr}`);
    assert.equal(fs.readFileSync(log22, 'utf8').trim(), 'NODE_OPTIONS=--experimental-strip-types --no-warnings');

    // 2) kriya-native.sh with Node v24.21.0 does NOT add --experimental-strip-types
    const bin24 = path.join(tmp, 'bin-24');
    const log24 = path.join(tmp, 'node24.log');
    makeFakeNode(bin24, 'v24.21.0', log24);
    const r24 = spawnSync('sh', [script, 'check', '--name', 'n24', '--data', tmp], {
      encoding: 'utf8',
      env: { ...process.env, NODE_OPTIONS: '', PATH: `${bin24}:${process.env.PATH || '/usr/bin:/bin'}` },
      timeout: 10_000,
    });
    assert.equal(r24.status, 0, `kriya-native.sh check failed for v24.21.0: ${r24.stderr}`);
    assert.equal(fs.readFileSync(log24, 'utf8').trim(), 'NODE_OPTIONS=');

    // 3) kriya-native.sh rejects Node v22.5.0
    const binOld = path.join(tmp, 'bin-22-5');
    const logOld = path.join(tmp, 'nodeold.log');
    makeFakeNode(binOld, 'v22.5.0', logOld);
    const rOld = spawnSync('sh', [script, 'check', '--name', 'nold', '--data', tmp], {
      encoding: 'utf8',
      env: { ...process.env, NODE_OPTIONS: '', PATH: `${binOld}:${process.env.PATH || '/usr/bin:/bin'}` },
      timeout: 10_000,
    });
    assert.notEqual(rOld.status, 0, 'Node v22.5.0 must be rejected');
    assert.match(rOld.stderr, /22\.6/);

    // 4) Packaged Kriya One.app/Contents/MacOS/KriyaOne launcher with mock Node v22.17.0
    const pkgOut = path.join(tmp, 'pkg-22');
    const pkg = spawnSync(
      'bash',
      [path.join(REPO, 'scripts', 'package-macos-native.sh'), '--out', pkgOut, '--arch', 'arm64', '--no-electron', '--no-node-bundle', '--no-node-modules', '--no-tar', '--no-dmg'],
      { encoding: 'utf8', timeout: PACK_MS },
    );
    assert.equal(pkg.status, 0, `packager failed: ${pkg.stderr}`);
    const launcher = path.join(pkgOut, 'Kriya One.app', 'Contents', 'MacOS', 'KriyaOne');
    const bundledNativeSh = path.join(pkgOut, 'Kriya One.app', 'Contents', 'Resources', 'kriya', 'deploy', 'one', 'kriya-native.sh');
    const launcherLog = path.join(tmp, 'launcher22.log');
    writeExecutable(
      bundledNativeSh,
      `#!/bin/sh
echo "LAUNCHER_NODE_OPTIONS=${'${NODE_OPTIONS:-}'}" > "${launcherLog}"
exit 0
`,
    );
    // Stub curl to fail healthz so KriyaOne invokes kriya-native.sh with its exported NODE_OPTIONS
    const binLauncher = path.join(tmp, 'bin-launcher');
    makeFakeNode(binLauncher, 'v22.17.0', path.join(tmp, 'unused.log'));
    writeExecutable(path.join(binLauncher, 'curl'), '#!/bin/sh\nexit 7\n');
    const lr = spawnSync('sh', [launcher], {
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_OPTIONS: '',
        KRIYA_NO_OPEN: '1',
        KRIYA_DIR: path.join(tmp, 'kriya-data'),
        // NAT-TESTSAFE3: never the computer's own "assistant" or its ~/Library/LaunchAgents
        KRIYA_ONE_NAME: 't2-node22',
        KRIYA_LAUNCH_AGENTS_DIR: path.join(tmp, 'LaunchAgents'),
        PATH: `${binLauncher}:${process.env.PATH || '/usr/bin:/bin'}`,
      },
      timeout: 10_000,
    });
    assert.equal(lr.status, 0, `KriyaOne launcher failed on Node 22.17: ${lr.stderr}`);
    assert.equal(fs.readFileSync(launcherLog, 'utf8').trim(), 'LAUNCHER_NODE_OPTIONS=--experimental-strip-types --no-warnings');

    // 5) Windows kriya-native.ps1 includes Get-KriyaNodeVersionInfo + Enable-KriyaNodeStripTypes for 22.6..22.17
    const ps1 = fs.readFileSync(path.join(REPO, 'deploy', 'one', 'kriya-native.ps1'), 'utf8');
    assert.ok(ps1.includes('function Get-KriyaNodeVersionInfo'));
    assert.ok(ps1.includes('function Enable-KriyaNodeStripTypes'));
    assert.ok(ps1.includes('--experimental-strip-types'));
    assert.ok(ps1.includes('--no-warnings'));
  });
});

// ---------------------------------------------------------------- 7. Zero-dependency standalone Node.js 24 bundling (all 3 OSes)

describe('D13 zero-dependency standalone Node.js 24 bundling (macOS, Linux & Windows)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-d13-zeronode-'));
  after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  /** Build a real .tar.gz matching official nodejs.org layout (bin/node, bin/npm, bin/npx, lib/node_modules/npm, LICENSE) and SHASUMS256.txt. */
  function createMockNodeDist(ver: string, targets: Array<{ osTag: string; archTag: string; script: string }>) {
    const distRoot = path.join(tmp, `dist-${ver}-${Math.random().toString(36).slice(2, 7)}`);
    const verDir = path.join(distRoot, `v${ver}`);
    fs.mkdirSync(verDir, { recursive: true });
    const sumLines: string[] = [];

    for (const t of targets) {
      const inner = `node-v${ver}-${t.osTag}-${t.archTag}`;
      const stage = path.join(tmp, `stage-${inner}-${Math.random().toString(36).slice(2, 7)}`);
      fs.mkdirSync(path.join(stage, inner, 'bin'), { recursive: true });
      fs.mkdirSync(path.join(stage, inner, 'lib', 'node_modules', 'npm', 'bin'), { recursive: true });
      writeExecutable(path.join(stage, inner, 'bin', 'node'), t.script);
      writeExecutable(path.join(stage, inner, 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), '#!/bin/sh\necho "11.0.0-bundled"\n');
      writeExecutable(path.join(stage, inner, 'lib', 'node_modules', 'npm', 'bin', 'npx-cli.js'), '#!/bin/sh\necho "11.0.0-bundled"\n');
      fs.writeFileSync(path.join(stage, inner, 'lib', 'node_modules', 'npm', 'package.json'), '{"name":"npm","version":"11.0.0"}\n');
      fs.symlinkSync('../lib/node_modules/npm/bin/npm-cli.js', path.join(stage, inner, 'bin', 'npm'));
      fs.symlinkSync('../lib/node_modules/npm/bin/npx-cli.js', path.join(stage, inner, 'bin', 'npx'));
      fs.writeFileSync(path.join(stage, inner, 'LICENSE'), 'MIT License (mock Node.js)\n');
      const tgzName = `${inner}.tar.gz`;
      const tgzPath = path.join(verDir, tgzName);
      const tar = spawnSync('tar', ['-C', stage, '-czf', tgzPath, inner], { encoding: 'utf8' });
      assert.equal(tar.status, 0, `tar failed: ${tar.stderr}`);
      const hash = crypto.createHash('sha256').update(fs.readFileSync(tgzPath)).digest('hex');
      sumLines.push(`${hash}  ${tgzName}`);
    }
    fs.writeFileSync(path.join(verDir, 'SHASUMS256.txt'), `${sumLines.join('\n')}\n`);
    return { distRoot, verDir, distUrl: `file://${distRoot}` };
  }

  /** Build a minimal PATH directory with basic POSIX tools (and NO `node` binary) to simulate a zero-Node host. */
  function createZeroNodePath(): string {
    const dir = path.join(tmp, `zero-node-bin-${Math.random().toString(36).slice(2, 7)}`);
    fs.mkdirSync(dir, { recursive: true });
    const needed = ['sh', 'bash', 'awk', 'sed', 'grep', 'cp', 'mv', 'rm', 'mkdir', 'chmod', 'mktemp', 'tar', 'gzip', 'cat', 'dirname', 'basename', 'tr', 'id', 'uname', 'sha256sum', 'shasum', 'openssl', 'env', 'printf'];
    for (const cmd of needed) {
      const found = ['/usr/bin', '/bin', '/usr/local/bin'].map((d) => path.join(d, cmd)).find((p) => fs.existsSync(p));
      if (found) fs.symlinkSync(found, path.join(dir, cmd));
    }
    return dir;
  }

  test('macOS package-macos-native.sh bundles SHA-256-verified Node 24 in Contents/Resources/node/bin/node and KriyaOne runs with ZERO system Node', () => {
    const ver = '24.24.0';
    const mockNodeScript = `#!/bin/sh
if [ "$1" = "-v" ]; then echo "v${ver}"; exit 0; fi
exec "${process.execPath}" "$@"
`;
    const { distUrl, verDir } = createMockNodeDist(ver, [{ osTag: 'darwin', archTag: 'arm64', script: mockNodeScript }]);

    // 1) Bundling succeeds with matching SHA-256
    const outDir = path.join(tmp, 'mac-bundled');
    const pkg = spawnSync(
      'bash',
      [path.join(REPO, 'scripts', 'package-macos-native.sh'), '--out', outDir, '--arch', 'arm64', '--no-electron', '--node-version', ver, '--no-node-modules', '--no-tar', '--no-dmg'],
      {
        encoding: 'utf8',
        env: { ...process.env, KRIYA_NODE_DIST_URL: distUrl },
        timeout: PACK_MS,
      },
    );
    assert.equal(pkg.status, 0, `bundled macOS packager failed:\n${pkg.stdout}\n${pkg.stderr}`);
    assert.match(pkg.stdout, /Verified Node\.js SHA-256:/);

    const appDir = path.join(outDir, 'Kriya One.app');
    const bundledNode = path.join(appDir, 'Contents', 'Resources', 'node', 'bin', 'node');
    const bundledNpm = path.join(appDir, 'Contents', 'Resources', 'node', 'bin', 'npm');
    const bundledNpx = path.join(appDir, 'Contents', 'Resources', 'node', 'bin', 'npx');
    const bundledNpmLib = path.join(appDir, 'Contents', 'Resources', 'node', 'lib', 'node_modules', 'npm');
    assert.ok(fs.existsSync(bundledNode), 'Contents/Resources/node/bin/node must exist');
    assert.ok((fs.statSync(bundledNode).mode & 0o111) !== 0, 'bundled node must be executable');
    assert.ok(fs.existsSync(bundledNpm), 'Contents/Resources/node/bin/npm must be bundled');
    assert.ok(fs.existsSync(bundledNpx), 'Contents/Resources/node/bin/npx must be bundled');
    assert.ok(fs.existsSync(path.join(bundledNpmLib, 'bin', 'npm-cli.js')), 'Contents/Resources/node/lib/node_modules/npm must be bundled');
    assert.ok(fs.existsSync(path.join(appDir, 'Contents', 'Resources', 'node', 'LICENSE')));

    // 2) KriyaOne launcher prepends Contents/Resources/node/bin FIRST, includes ~/.local/bin & ~/.npm-global/bin, and runs with ZERO system Node
    const zeroPath = createZeroNodePath();
    const launcher = path.join(appDir, 'Contents', 'MacOS', 'KriyaOne');
    const bundledSh = path.join(appDir, 'Contents', 'Resources', 'kriya', 'deploy', 'one', 'kriya-native.sh');
    const probeLog = path.join(tmp, 'mac-launcher-zero-node.log');
    writeExecutable(
      bundledSh,
      `#!/bin/sh
echo "WHICH_NODE=$(command -v node)" > "${probeLog}"
echo "WHICH_NPM=$(command -v npm)" >> "${probeLog}"
echo "NODE_VER=$(node -v)" >> "${probeLog}"
echo "NPM_VER=$(npm -v)" >> "${probeLog}"
echo "LAUNCHER_PATH=$PATH" >> "${probeLog}"
exit 0
`,
    );
    writeExecutable(path.join(zeroPath, 'curl'), '#!/bin/sh\nexit 7\n');

    const zeroHome = path.join(tmp, 'zero-home');
    const runZero = spawnSync('sh', [launcher], {
      encoding: 'utf8',
      env: {
        HOME: zeroHome,
        KRIYA_DIR: path.join(tmp, 'zero-kriya'),
        KRIYA_NO_OPEN: '1',
        PATH: zeroPath,
      },
      timeout: 15_000,
    });
    assert.equal(runZero.status, 0, `KriyaOne launcher failed with zero system Node:\n${runZero.stdout}\n${runZero.stderr}`);
    const logOut = fs.readFileSync(probeLog, 'utf8');
    assert.ok(logOut.includes(`WHICH_NODE=${fs.realpathSync(bundledNode)}`), `expected bundled node first on PATH, got:\n${logOut}`);
    assert.ok(logOut.includes('NPM_VER=11.0.0-bundled'), `expected bundled npm runnable with zero system Node, got:\n${logOut}`);
    assert.ok(logOut.includes(`NODE_VER=v${ver}`), `expected v${ver}, got:\n${logOut}`);
    assert.ok(logOut.includes(`${zeroHome}/.local/bin`), `KriyaOne launcher PATH must include $HOME/.local/bin:\n${logOut}`);
    assert.ok(logOut.includes(`${zeroHome}/.npm-global/bin`), `KriyaOne launcher PATH must include $HOME/.npm-global/bin:\n${logOut}`);
    assert.ok(logOut.includes(`${zeroHome}/.claude/local`), `KriyaOne launcher PATH must include $HOME/.claude/local:\n${logOut}`);

    // 3) SHA-256 mismatch is strictly rejected and never embeds an unverified binary
    fs.writeFileSync(path.join(verDir, 'SHASUMS256.txt'), `${'0'.repeat(64)}  node-v${ver}-darwin-arm64.tar.gz\n`);
    const badOut = path.join(tmp, 'mac-bad-sha');
    const badPkg = spawnSync(
      'bash',
      [path.join(REPO, 'scripts', 'package-macos-native.sh'), '--out', badOut, '--arch', 'arm64', '--no-electron', '--node-version', ver, '--no-node-modules', '--no-tar', '--no-dmg'],
      {
        encoding: 'utf8',
        env: { ...process.env, KRIYA_NODE_DIST_URL: distUrl },
        timeout: PACK_MS,
      },
    );
    assert.notEqual(badPkg.status, 0, 'SHA-256 mismatch must fail');
    assert.match(badPkg.stderr, /SHA-256 mismatch/);
    assert.equal(fs.existsSync(path.join(badOut, 'Kriya One.app', 'Contents', 'Resources', 'node', 'bin', 'node')), false);
  });

  test('kriya-native.sh ensure_node() auto-downloads & SHA-256-verifies Node 24 into $KDIR/engine/node/ with zero system Node (Linux + macOS)', () => {
    const ver = '24.24.0';
    const realNode = process.execPath;
    // Wrapper binary behaves like standalone node v24.24.0 while delegating execution to real host Node.
    const wrapper = `#!/bin/sh
if [ "$1" = "-v" ]; then echo "v${ver}"; exit 0; fi
exec "${realNode}" "$@"
`;
    const { distUrl, verDir } = createMockNodeDist(ver, [
      { osTag: 'linux', archTag: 'arm64', script: wrapper },
      { osTag: 'darwin', archTag: 'arm64', script: wrapper },
    ]);
    const zeroPath = createZeroNodePath();
    const script = path.join(REPO, 'deploy', 'one', 'kriya-native.sh');

    // 1) Linux zero-Node auto-download -> installs $KDIR/engine/node/bin/node and embeds it in systemd unit
    const linuxData = path.join(tmp, 'linux-kdir');
    const uRes = spawnSync('sh', [script, 'unit', '--name', 'zerolinux', '--port', '19860', '--data', linuxData], {
      encoding: 'utf8',
      env: {
        HOME: tmp,
        PATH: zeroPath,
        KRIYA_NATIVE_OS: 'Linux',
        KRIYA_NATIVE_ARCH: 'aarch64',
        KRIYA_NODE_VERSION: ver,
        KRIYA_NODE_DIST_URL: distUrl,
      },
      timeout: 15_000,
    });
    assert.equal(uRes.status, 0, `kriya-native.sh unit failed with zero system Node:\n${uRes.stdout}\n${uRes.stderr}`);
    const linuxEngineNode = path.join(linuxData, 'engine', 'node', 'bin', 'node');
    assert.ok(fs.existsSync(linuxEngineNode), 'expected standalone Node installed in $KDIR/engine/node/bin/node');
    assert.ok(fs.existsSync(path.join(linuxData, 'engine', 'node', 'bin', 'npm')), 'expected bundled npm in $KDIR/engine/node/bin/npm');
    assert.ok(fs.existsSync(path.join(linuxData, 'engine', 'node', 'bin', 'npx')), 'expected bundled npx in $KDIR/engine/node/bin/npx');
    assert.ok(fs.existsSync(path.join(linuxData, 'engine', 'node', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')), 'expected lib/node_modules/npm in $KDIR/engine/node');
    assert.ok(uRes.stderr.includes('verified Node.js SHA-256:'), `expected SHA-256 log on stderr, got: ${uRes.stderr}`);
    assert.ok(uRes.stdout.startsWith('[Unit]\n'), 'stdout must be pure systemd unit without download logs');
    assert.ok(uRes.stdout.includes('ExecStart='), 'expected systemd ExecStart');
    assert.ok(uRes.stdout.includes(`Environment=PATH=${path.dirname(realNode)}`) || uRes.stdout.includes(`Environment=PATH=${path.dirname(linuxEngineNode)}`));

    // 2) Subsequent call reuses $KDIR/engine/node/bin/node directly (no re-download even with broken URL!)
    const uRes2 = spawnSync('sh', [script, 'unit', '--name', 'zerolinux', '--port', '19860', '--data', linuxData], {
      encoding: 'utf8',
      env: {
        HOME: tmp,
        PATH: zeroPath,
        KRIYA_NATIVE_OS: 'Linux',
        KRIYA_NATIVE_ARCH: 'aarch64',
        KRIYA_NODE_VERSION: ver,
        KRIYA_NODE_DIST_URL: 'file:///nonexistent-should-not-download',
      },
      timeout: 15_000,
    });
    assert.equal(uRes2.status, 0, `expected cached engine node reuse without download:\n${uRes2.stderr}`);
    assert.ok(!uRes2.stderr.includes('downloading standalone Node.js'));

    // 3) macOS zero-Node auto-download -> installs $KDIR/engine/node/bin/node and generates pure launchd plist XML
    const macData = path.join(tmp, 'mac-kdir');
    const pRes = spawnSync('sh', [script, 'plist', '--name', 'zeromac', '--port', '19861', '--data', macData], {
      encoding: 'utf8',
      env: {
        HOME: tmp,
        PATH: zeroPath,
        KRIYA_NATIVE_OS: 'Darwin',
        KRIYA_NATIVE_ARCH: 'arm64',
        KRIYA_NODE_VERSION: ver,
        KRIYA_NODE_DIST_URL: distUrl,
      },
      timeout: 15_000,
    });
    assert.equal(pRes.status, 0, `kriya-native.sh plist failed with zero system Node:\n${pRes.stdout}\n${pRes.stderr}`);
    assert.ok(fs.existsSync(path.join(macData, 'engine', 'node', 'bin', 'node')));
    assert.ok(fs.existsSync(path.join(macData, 'engine', 'node', 'bin', 'npm')), 'expected macOS bundled npm in $KDIR/engine/node/bin/npm');
    assert.ok(fs.existsSync(path.join(macData, 'engine', 'node', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')));
    assert.ok(pRes.stdout.startsWith('<?xml version="1.0"'), 'stdout must be pure plist XML without download logs');
    assert.ok(pRes.stdout.includes('<string>in.getkriya.one.zeromac</string>'));

    // 4) SHA-256 mismatch aborts cleanly and leaves NO corrupted engine/node binary
    fs.writeFileSync(path.join(verDir, 'SHASUMS256.txt'), `${'f'.repeat(64)}  node-v${ver}-linux-arm64.tar.gz\n`);
    const badData = path.join(tmp, 'bad-sha-kdir');
    const badRes = spawnSync('sh', [script, 'unit', '--name', 'badsha', '--port', '19862', '--data', badData], {
      encoding: 'utf8',
      env: {
        HOME: tmp,
        PATH: zeroPath,
        KRIYA_NATIVE_OS: 'Linux',
        KRIYA_NATIVE_ARCH: 'aarch64',
        KRIYA_NODE_VERSION: ver,
        KRIYA_NODE_DIST_URL: distUrl,
      },
      timeout: 15_000,
    });
    assert.notEqual(badRes.status, 0, 'SHA-256 mismatch in ensure_node must fail');
    assert.match(badRes.stderr, /SHA-256 mismatch/);
    assert.equal(fs.existsSync(path.join(badData, 'engine', 'node', 'bin', 'node')), false);
  });

  test('Windows package-windows-native.ps1 and kriya-native.ps1 pin Node 24.24.0 with SHA-256 verification and engine\\node auto-download', () => {
    const pkgPs1 = fs.readFileSync(path.join(REPO, 'scripts', 'package-windows-native.ps1'), 'utf8');
    assert.ok(pkgPs1.includes("'24.24.0'"), 'package-windows-native.ps1 must pin Node 24.24.0');
    assert.ok(pkgPs1.includes('SHASUMS256.txt'), 'package-windows-native.ps1 must verify against SHASUMS256.txt');
    assert.ok(pkgPs1.includes('Get-FileHash') && pkgPs1.includes('-Algorithm SHA256'));
    assert.ok(pkgPs1.includes('runtime\\node'));
    assert.ok(pkgPs1.includes('kriya-win-guard.exe'));

    const nativePs1 = fs.readFileSync(path.join(REPO, 'deploy', 'one', 'kriya-native.ps1'), 'utf8');
    assert.ok(nativePs1.includes('function Ensure-KriyaNodeBin'), 'kriya-native.ps1 must define Ensure-KriyaNodeBin');
    assert.ok(nativePs1.includes('engine\\node\\node.exe'), 'Resolve-KriyaNodeBin must prefer private engine\\node\\node.exe');
    assert.ok(nativePs1.includes('runtime\\node\\node.exe'), 'Resolve-KriyaNodeBin must prefer bundled runtime\\node\\node.exe');
    assert.ok(nativePs1.includes("'24.24.0'"), 'kriya-native.ps1 must pin Node 24.24.0');
    assert.ok(nativePs1.includes('SHASUMS256.txt') && nativePs1.includes('$actualHash = Get-Sum $zipPath'));
    assert.ok(nativePs1.includes('SHA-256 mismatch'));
  });
});

// ---------------------------------------------------------------- 8. WIN-APP1 macOS standalone --app= window launcher

describe('WIN-APP1: macOS KriyaOne standalone --app= window discovery & fallback', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-winapp1-mac-'));
  after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  test('packaged KriyaOne launcher waits for /healthz, launches Chrome --app= with isolated ui-profile, and falls back to open', async () => {
    const outDir = path.join(tmp, 'pkg');
    const pkgRun = spawnSync(
      'bash',
      [path.join(REPO, 'scripts', 'package-macos-native.sh'), '--out', outDir, '--arch', 'arm64', '--no-electron', '--no-node-bundle', '--no-node-modules', '--no-tar', '--no-dmg'],
      { encoding: 'utf8', timeout: PACK_MS },
    );
    assert.equal(pkgRun.status, 0, `packager failed:\n${pkgRun.stderr}`);
    const launcher = path.join(outDir, 'Kriya One.app', 'Contents', 'MacOS', 'KriyaOne');

    // Start a tiny local HTTP server answering /healthz 200
    const http = await import('node:http');
    const port = await freePortPair();
    const srv = http.createServer((req, res) => {
      if (req.url === '/healthz') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((resolve) => srv.listen(port, '127.0.0.1', () => resolve()));

    try {
      const kdir = path.join(tmp, 'Kriya');
      const appsDir = path.join(tmp, 'FakeApps');
      const emptyAppsDir = path.join(tmp, 'EmptyApps');
      const chromeLog = path.join(tmp, 'chrome.log');
      const openLog = path.join(tmp, 'open.log');
      const chromeBin = path.join(appsDir, 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome');
      const fakeOpen = path.join(tmp, 'fake-open');
      fs.mkdirSync(path.dirname(chromeBin), { recursive: true });
      fs.mkdirSync(emptyAppsDir, { recursive: true });
      writeExecutable(chromeBin, `#!/bin/sh\nprintf '%s\\n' "$@" > "${chromeLog}"\n`);
      writeExecutable(fakeOpen, `#!/bin/sh\nprintf '%s\\n' "$@" > "${openLog}"\n`);

      const baseEnv = {
        ...process.env,
        KRIYA_DIR: kdir,
        // NAT-TESTSAFE3: a t2-* name and a LaunchAgents folder of its own (with "assistant" and none, this test rewrote
        // the founder's real ~/Library/LaunchAgents/in.getkriya.one.assistant.plist; the launcher now refuses that)
        KRIYA_ONE_NAME: 't2-winapp1',
        KRIYA_LAUNCH_AGENTS_DIR: path.join(tmp, 'LaunchAgents'),
        KRIYA_ONE_PORT: String(port),
        KRIYA_ONE_BIND: '127.0.0.1',
        KRIYA_MACOS_APP_DIR: appsDir,
        KRIYA_MACOS_USER_APP_DIR: emptyAppsDir,
        KRIYA_OPEN_BIN: fakeOpen,
      };

      const runAsync = async (args: string[], env: NodeJS.ProcessEnv) => {
        const { spawn } = await import('node:child_process');
        return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
          const p = spawn('sh', args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
          let stdout = '';
          let stderr = '';
          p.stdout!.on('data', (d) => (stdout += d.toString()));
          p.stderr!.on('data', (d) => (stderr += d.toString()));
          p.on('close', (status) => resolve({ status, stdout, stderr }));
        });
      };

      // 1) Discovers Google Chrome.app and launches --app= + --user-data-dir=<instDir>/ui-profile
      const r1 = await runAsync([launcher], baseEnv);
      assert.equal(r1.status, 0, `launcher failed: ${r1.stderr}`);
      for (let i = 0; i < 100 && !(fs.existsSync(chromeLog) && fs.statSync(chromeLog).size); i++) await new Promise((r) => setTimeout(r, 100));
      assert.ok(fs.existsSync(chromeLog), 'Chrome must be launched in --app= mode');
      const args1 = fs.readFileSync(chromeLog, 'utf8').trim().split('\n');
      assert.ok(args1.includes(`--app=http://127.0.0.1:${port}/`), `missing --app arg: ${args1}`);
      assert.ok(args1.includes(`--user-data-dir=${path.join(kdir, 't2-winapp1', 'ui-profile')}`), `missing ui-profile arg: ${args1}`);
      assert.ok(args1.includes('--no-first-run'));
      assert.ok(args1.includes('--no-default-browser-check'));
      assert.equal(fs.existsSync(openLog), false, 'open fallback must not run when Chrome --app= launched');

      // 2) KRIYA_OPEN_BROWSER=default bypasses --app= and uses fallback open
      fs.rmSync(chromeLog, { force: true });
      const r2 = await runAsync([launcher], { ...baseEnv, KRIYA_OPEN_BROWSER: 'default' });
      assert.equal(r2.status, 0, `default fallback failed: ${r2.stderr}`);
      assert.equal(fs.existsSync(chromeLog), false, 'Chrome --app= skipped when KRIYA_OPEN_BROWSER=default');
      assert.equal(fs.readFileSync(openLog, 'utf8').trim(), `http://127.0.0.1:${port}/`);

      // 3) No Chromium browser installed -> falls back cleanly to open
      fs.rmSync(openLog, { force: true });
      const r3 = await runAsync([launcher], {
        ...baseEnv,
        KRIYA_MACOS_APP_DIR: emptyAppsDir,
        KRIYA_MACOS_USER_APP_DIR: emptyAppsDir,
      });
      assert.equal(r3.status, 0, `no-browser fallback failed: ${r3.stderr}`);
      assert.equal(fs.readFileSync(openLog, 'utf8').trim(), `http://127.0.0.1:${port}/`);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});

// ---------------------------------------------------------------- macOS Claude process tree & UTF-8 locale

describe('macOS Claude Code process detection (hasClaudeDescendant) & UTF-8 locale', () => {
  test('hasClaudeDescendant detects macOS Claude Code native binary 2.1.345 through bash + guard + sandbox-exec', () => {
    const macPs = [
      '  100     1 /opt/homebrew/bin/tmux tmux -L kriya-one-assistant new-session -d -s upa-master',
      ' 2000   100 /bin/bash bash -lc . /Users/ana/Kriya/assistant/agent/state/sessions/master/run/env; rm -f /Users/ana/Kriya/assistant/agent/state/sessions/master/run/env; /opt/homebrew/bin/node /Applications/Kriya One.app/Contents/Resources/app/bin/kriya-native-shell.mjs -- claude --model opus; exec bash -l',
      ' 2001  2000 /opt/homebrew/bin/node /opt/homebrew/bin/node /Applications/Kriya One.app/Contents/Resources/app/bin/kriya-native-shell.mjs -- claude --model opus',
      ' 2002  2001 /usr/bin/sandbox-exec /usr/bin/sandbox-exec -f /var/folders/xx/kriya-sb.sb -- /Users/ana/.local/bin/claude --model opus',
      ' 2003  2002 /Users/ana/.local/share/claude/versions/2.1.345 /Users/ana/.local/share/claude/versions/2.1.345 --model opus --effort high',
      ' 3000   100 /bin/bash -bash',
      ' 3001  3000 /bin/sleep sleep 60',
    ].join('\n');

    assert.equal(hasClaudeDescendant(macPs, 2000), true, 'finds 2.1.345 descendant under tmux pane bash');
    assert.equal(hasClaudeDescendant(macPs, 2002), true, 'finds direct 2.1.345 child under sandbox-exec');
    assert.equal(hasClaudeDescendant(macPs, 3000), false, 'unrelated pane with only sleep returns false');
    assert.equal(hasClaudeDescendant(macPs, 9999), false, 'missing pid returns false');
  });

  test('hasClaudeDescendant handles direct native binary, npm node claude, Linux semver comm, exited panes, and cycles', () => {
    // Direct unguarded macOS child
    const directMac = [
      ' 4000   100 /bin/bash bash -lc ...',
      ' 4001  4000 /Users/ana/.local/share/claude/versions/2.1.345 /Users/ana/.local/share/claude/versions/2.1.345 --resume abc',
    ].join('\n');
    assert.equal(hasClaudeDescendant(directMac, 4000), true);

    // npm-installed node running claude vs unrelated node script
    const nodePs = [
      ' 5000   100 /bin/bash bash -lc ...',
      ' 5001  5000 /opt/homebrew/bin/node node /opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/cli.js --model opus',
      ' 6000   100 /bin/bash bash -lc ...',
      ' 6001  6000 /opt/homebrew/bin/node node /tmp/unrelated-script.mjs',
    ].join('\n');
    assert.equal(hasClaudeDescendant(nodePs, 5000), true, 'node running claude matches');
    assert.equal(hasClaudeDescendant(nodePs, 6000), false, 'unrelated node child does not match');

    // Linux procps format where comm is bare semver "2.1.345"
    const linuxSemver = [
      ' 7000   100 bash            bash -lc ...',
      ' 7001  7000 2.1.345         2.1.345 --model opus',
    ].join('\n');
    assert.equal(hasClaudeDescendant(linuxSemver, 7000), true);

    // Root bash still carries "claude" in its own args, but Claude already exited (no claude descendant!)
    const exitedPane = [
      ' 8000   100 /bin/bash bash -lc claude --model opus; exec bash -l',
      ' 8001  8000 /bin/sleep sleep 5',
      ' 9000     1 /Users/ana/.local/share/claude/versions/2.1.345 /Users/ana/.local/share/claude/versions/2.1.345 --other',
    ].join('\n');
    assert.equal(hasClaudeDescendant(exitedPane, 8000), false, 'root pid args and unrelated claude must not count');

    // Malformed / cyclic ps output and invalid rootPid never hang
    const cyclic = ' 10 11 /bin/sh sh\n 11 10 /bin/sh sh\n';
    assert.equal(hasClaudeDescendant(cyclic, 10), false);
    assert.equal(hasClaudeDescendant(cyclic, 0), false);
    assert.equal(hasClaudeDescendant(cyclic, -5), false);
    assert.equal(hasClaudeDescendant(cyclic, Number.NaN), false);
  });

  test('buildNativeEnv sets UTF-8 LANG and LC_ALL on POSIX when unset or C/POSIX, preserving custom UTF-8 locales', () => {
    const baseOpts = {
      name: 'assistant',
      appRoot: '/Applications/Kriya One.app/Contents/Resources/app',
      instanceDir: '/Users/alice/Kriya/assistant',
      port: 8810,
      bind: '127.0.0.1',
    };
    const unsetEnv = buildNativeEnv(baseOpts, { HOME: '/Users/alice', PATH: '/usr/bin:/bin' }, 'darwin');
    assert.equal(unsetEnv.LANG, 'en_US.UTF-8');
    assert.equal(unsetEnv.LC_ALL, 'en_US.UTF-8');

    const cLocaleEnv = buildNativeEnv(baseOpts, { HOME: '/Users/alice', PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'POSIX' }, 'darwin');
    assert.equal(cLocaleEnv.LANG, 'en_US.UTF-8');
    assert.equal(cLocaleEnv.LC_ALL, 'en_US.UTF-8');

    const customEnv = buildNativeEnv(baseOpts, { HOME: '/Users/alice', PATH: '/usr/bin:/bin', LANG: 'en_GB.UTF-8' }, 'darwin');
    assert.equal(customEnv.LANG, 'en_GB.UTF-8');
    assert.equal(customEnv.LC_ALL, 'en_GB.UTF-8');
  });
});
