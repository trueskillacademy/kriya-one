import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { renderLaunchdPlist, xmlEscape } = await import(path.join(REPO, 'scripts', 'native-start.mjs'));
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
    const tmpDir = path.join(fakeAgent, 'state', 'native-tmp', 'w1');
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

    // Write-allowlist: worker cwd, /tmp, /private/tmp, tmpDir, approved rw share
    const rwWork = fs.realpathSync(workDir);
    const rwShare = fs.realpathSync(approvedRw);
    const roShare = fs.realpathSync(approvedRo);
    const realTmp = fs.realpathSync(tmpDir);
    assert.ok(profile.includes(`(allow file-read* file-write* (subpath ${sbplQuote(rwWork)}))`));
    assert.ok(profile.includes('(allow file-read* file-write* (subpath "/tmp"))'));
    assert.ok(profile.includes('(allow file-read* file-write* (subpath "/private/tmp"))'));
    assert.ok(profile.includes(`(allow file-read* file-write* (subpath ${sbplQuote(rwShare)}))`));
    assert.ok(profile.includes(`(allow file-read* file-write* (subpath ${sbplQuote(realTmp)}))`));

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
    assert.ok(plist.includes('<key>KRIYA_RUNTIME</key>\n    <string>native</string>'));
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
      PATH: `${mockBin}:${process.env.PATH || '/usr/bin:/bin'}`,
    };
    const script = path.join(REPO, 'deploy', 'one', 'kriya-native.sh');
    const common = ['--name', 'mactest', '--port', String(port), '--bind', '127.0.0.1', '--data', dataDir];

    try {
      // plist subcommand
      const pl = spawnSync('sh', [script, 'plist', ...common], { encoding: 'utf8', env, timeout: 10_000 });
      assert.equal(pl.status, 0, `plist failed: ${pl.stderr}`);
      assert.ok(pl.stdout.includes('in.getkriya.one.mactest'));

      // install -> writes ~/Library/LaunchAgents/in.getkriya.one.mactest.plist & calls launchctl bootstrap
      const inst = spawnSync('sh', [script, 'install', ...common, '--no-agents'], { encoding: 'utf8', env, timeout: 15_000 });
      assert.equal(inst.status, 0, `install failed:\n${inst.stdout}\n${inst.stderr}`);
      const plistPath = path.join(fakeHome, 'Library', 'LaunchAgents', 'in.getkriya.one.mactest.plist');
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

  test('install.sh --runtime native on Darwin skips Colima, Docker, and Homebrew completely (0 calls)', () => {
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

    const r = spawnSync('sh', [path.join(REPO, 'deploy', 'one', 'install.sh'), '--runtime', 'native', '--check'], {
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
    assert.equal(fs.existsSync(hitFile), false, 'install.sh --runtime native on Darwin must NEVER invoke colima/docker/brew');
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
      [path.join(REPO, 'scripts', 'package-macos-native.sh'), '--out', outDir, '--arch', 'arm64', '--no-node-modules'],
      { encoding: 'utf8', timeout: 30_000 },
    );
    assert.equal(r.status, 0, `packager failed:\n${r.stdout}\n${r.stderr}`);

    const appDir = path.join(outDir, 'Kriya One.app');
    const plistPath = path.join(appDir, 'Contents', 'Info.plist');
    const launcherPath = path.join(appDir, 'Contents', 'MacOS', 'KriyaOne');
    const icnsPath = path.join(appDir, 'Contents', 'Resources', 'AppIcon.icns');
    const appRoot = path.join(appDir, 'Contents', 'Resources', 'app');

    // Bundle structure
    assert.ok(fs.existsSync(plistPath));
    assert.equal(fs.readFileSync(path.join(appDir, 'Contents', 'PkgInfo'), 'utf8'), 'APPL????');
    assert.ok((fs.statSync(launcherPath).mode & 0o111) !== 0, 'KriyaOne launcher must be executable');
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
    assert.ok(plist.includes('<key>CFBundleIconFile</key>\n  <string>AppIcon</string>'));
    assert.ok(plist.includes('<string>arm64</string>'));

    // ICNS container header ('icns' + total length + 'ic09' 512x512 PNG chunk)
    const icns = fs.readFileSync(icnsPath);
    assert.equal(icns.subarray(0, 4).toString('ascii'), 'icns');
    assert.equal(icns.readUInt32BE(4), icns.length);
    assert.equal(icns.subarray(8, 12).toString('ascii'), 'ic09');

    // Launcher script syntax check via sh -n
    const shSyntax = spawnSync('sh', ['-n', launcherPath], { encoding: 'utf8' });
    assert.equal(shSyntax.status, 0, `launcher sh -n failed: ${shSyntax.stderr}`);

    // Archive created and 1-line hdiutil hint printed on Linux
    const tarPath = path.join(outDir, `Kriya-One-${ver}-arm64-unsigned.app.tar.gz`);
    assert.ok(fs.existsSync(tarPath), 'expected .app.tar.gz archive on Linux');
    assert.ok(r.stdout.includes('hdiutil create'), 'expected 1-line hdiutil create hint on Linux');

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
    const dmgRun = spawnSync(
      'bash',
      [path.join(REPO, 'scripts', 'package-macos-native.sh'), '--out', dmgOut, '--arch', 'arm64', '--no-node-modules'],
      {
        encoding: 'utf8',
        env: { ...process.env, KRIYA_PACKAGE_OS: 'Darwin', PATH: `${mockBin}:${process.env.PATH || '/usr/bin:/bin'}` },
        timeout: 30_000,
      },
    );
    assert.equal(dmgRun.status, 0, `mock Darwin DMG failed:\n${dmgRun.stdout}\n${dmgRun.stderr}`);
    const dmgPath = path.join(dmgOut, `Kriya-One-${ver}-arm64-unsigned.dmg`);
    assert.ok(fs.existsSync(dmgPath), 'unsigned DMG created on Darwin');
    assert.ok(fs.readFileSync(hdiLog, 'utf8').includes('-format UDZO'));
  });
});
