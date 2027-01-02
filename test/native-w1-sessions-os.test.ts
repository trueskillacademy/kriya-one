import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmpDir = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

// ---------------------------------------------------------------- X1: DirectSessionHost (zero tmux, zero bash)
describe('X1: Cross-OS SessionHost & DirectSessionHost', () => {
  test('resolveSessionHostKind picks direct on Windows and zero-tmux POSIX, tmux when available on POSIX', async () => {
    const { resolveSessionHostKind } = await import('../server/sessionhost.ts');
    assert.equal(resolveSessionHostKind({}, 'win32', () => true), 'direct');
    assert.equal(resolveSessionHostKind({}, 'darwin', () => false), 'direct');
    assert.equal(resolveSessionHostKind({}, 'linux', () => false), 'direct');
    assert.equal(resolveSessionHostKind({}, 'darwin', () => true), 'tmux');
    assert.equal(resolveSessionHostKind({ KRIYA_SESSION_HOST: 'direct' }, 'linux', () => true), 'direct');
    assert.equal(resolveSessionHostKind({ KRIYA_SESSION_HOST: 'tmux' }, 'linux', () => false), 'tmux');
  });

  test('DirectSessionHost runs interactive process with line ring, stdin, ANSI stripping, and clean killSession', async () => {
    const { DirectSessionHost } = await import('../server/sessionhost.ts');
    const dir = tmpDir('kriya-direct-int-');
    const host = new DirectSessionHost({ maxLines: 50 });
    try {
      const script = path.join(dir, 'echo.mjs');
      fs.writeFileSync(
        script,
        [
          'process.stdout.write("\\x1b[32mREADY\\x1b[0m\\n");',
          'process.stdin.setEncoding("utf8");',
          'process.stdin.on("data", (d) => {',
          '  for (const line of d.split(/\\r?\\n/)) {',
          '    if (line) process.stdout.write("GOT:" + line + "\\n");',
          '  }',
          '});',
          'setInterval(() => {}, 10000);',
        ].join('\n'),
      );
      await host.startDirect('test-int', {
        file: process.execPath,
        args: [script],
        cwd: dir,
        env: { TEST_FLAG: '1' },
      });
      assert.equal(await host.hasSession('test-int'), true);
      const info = await host.paneInfo('test-int');
      assert.ok(info && info.pid > 0);
      await new Promise((r) => setTimeout(r, 200));
      const plain = await host.capturePane('test-int', 20, false);
      assert.match(plain, /READY/);
      assert.doesNotMatch(plain, /\x1b\[32m/);
      const ansi = await host.capturePane('test-int', 20, true);
      assert.match(ansi, /\x1b\[32mREADY/);

      await host.pasteAndSubmit('test-int', 'hello world');
      await new Promise((r) => setTimeout(r, 200));
      assert.match(await host.capturePane('test-int', 20, false), /GOT:hello world/);

      await host.killSession('test-int');
      assert.equal(await host.hasSession('test-int'), false);
      assert.equal(await host.paneInfo('test-int'), null);
    } finally {
      await host.killAll();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('DirectSessionHost runs headless turns with stdin/stdout/stderr/exitFile and ENOENT handling', async () => {
    const { DirectSessionHost } = await import('../server/sessionhost.ts');
    const dir = tmpDir('kriya-direct-hl-');
    const host = new DirectSessionHost();
    try {
      const script = path.join(dir, 'turn.mjs');
      fs.writeFileSync(
        script,
        [
          'import fs from "node:fs";',
          'const input = fs.readFileSync(0, "utf8").trim();',
          'process.stdout.write(JSON.stringify({ type: "result", text: "echo:" + input }) + "\\n");',
          'process.stderr.write("minor notice\\n");',
        ].join('\n'),
      );
      const stdinFile = path.join(dir, 'prompt.txt');
      const stdoutFile = path.join(dir, 'turn.jsonl');
      const stderrFile = path.join(dir, 'turn.err');
      const exitFile = path.join(dir, 'turn.exit');
      fs.writeFileSync(stdinFile, 'build native parity\n');

      await host.startDirect('test-hl', {
        file: process.execPath,
        args: [script],
        cwd: dir,
        env: {},
        stdinFile,
        stdoutFile,
        stderrFile,
        exitFile,
      });

      for (let i = 0; i < 40 && !fs.existsSync(exitFile); i++) {
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(fs.readFileSync(exitFile, 'utf8').trim(), '0');
      assert.match(fs.readFileSync(stdoutFile, 'utf8'), /echo:build native parity/);
      assert.match(fs.readFileSync(stderrFile, 'utf8'), /minor notice/);

      // Missing binary writes missingExitCode + missingMessage cleanly without throwing
      const missErr = path.join(dir, 'miss.err');
      const missExit = path.join(dir, 'miss.exit');
      await host.startDirect('test-miss', {
        file: path.join(dir, 'definitely-does-not-exist-bin'),
        args: [],
        cwd: dir,
        env: {},
        stderrFile: missErr,
        exitFile: missExit,
        missingExitCode: 87,
        missingMessage: 'CLI missing in test',
      });
      for (let i = 0; i < 40 && !fs.existsSync(missExit); i++) {
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(fs.readFileSync(missExit, 'utf8').trim(), '87');
      assert.match(fs.readFileSync(missErr, 'utf8'), /CLI missing in test/);
    } finally {
      await host.killAll();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------- X10 & X12: Quoted Node hooks & Windows CLAUDE_CODE_SHELL
describe('X10 & X12: Quoted pure-Node hooks with spaces & Windows Git Bash detection', () => {
  test('formatHookCommand quotes paths with spaces (Kriya One.app) on POSIX and Windows and executes cleanly via sh -c', async () => {
    const { formatHookCommand } = await import('../server/session.ts');

    const macCmd = formatHookCommand(
      '/Applications/Kriya One.app/Contents/Resources/node/bin/node',
      '/Applications/Kriya One.app/Contents/Resources/app/bin/upa-hook.mjs',
      ['statusline'],
      'darwin',
    );
    assert.equal(
      macCmd,
      '"/Applications/Kriya One.app/Contents/Resources/node/bin/node" "/Applications/Kriya One.app/Contents/Resources/app/bin/upa-hook.mjs" statusline',
    );

    const winCmd = formatHookCommand(
      'C:\\Program Files\\Kriya One\\runtime\\node\\node.exe',
      'C:\\Program Files\\Kriya One\\app\\bin\\upa-hook.mjs',
      ['stop'],
      'win32',
    );
    assert.equal(
      winCmd,
      "C:/Program' 'Files/Kriya' 'One/runtime/node/node.exe C:/Program' 'Files/Kriya' 'One/app/bin/upa-hook.mjs stop",
    );

    // Real end-to-end execution of bin/upa-hook.mjs from a path with spaces via /bin/sh -c (zero jq, zero bash)
    const dir = tmpDir('kriya-hook-space-');
    try {
      const appDir = path.join(dir, 'Kriya One.app', 'Contents', 'Resources', 'app', 'bin');
      const stateDir = path.join(dir, 'state dir');
      fs.mkdirSync(appDir, { recursive: true });
      fs.mkdirSync(stateDir, { recursive: true });
      const copiedHook = path.join(appDir, 'upa-hook.mjs');
      fs.copyFileSync(path.join(REPO, 'bin', 'upa-hook.mjs'), copiedHook);

      const statusCmd = formatHookCommand(process.execPath, copiedHook, ['statusline']);
      const payload = JSON.stringify({
        model: { display_name: 'Opus' },
        cost: { total_cost_usd: 0.126 },
        context_window: { used_percentage: 42 },
      });
      const out = execFileSync('/bin/sh', ['-c', statusCmd], {
        input: payload,
        encoding: 'utf8',
        env: { PATH: '/usr/bin:/bin', UPA_STATE: stateDir, UPA_LABEL: 'assistant' },
      });
      assert.equal(out.trim(), 'assistant · Opus · $0.13 · context 42%');
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(stateDir, 'status.json'), 'utf8')), JSON.parse(payload));

      const stopCmd = formatHookCommand(process.execPath, copiedHook, ['stop']);
      const stopPayload = JSON.stringify({ session_id: 's1', last_assistant_message: 'All done.' });
      execFileSync('/bin/sh', ['-c', stopCmd], {
        input: stopPayload,
        encoding: 'utf8',
        env: { PATH: '/usr/bin:/bin', UPA_STATE: stateDir },
      });
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(stateDir, 'stop.json'), 'utf8')), JSON.parse(stopPayload));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('detectWindowsBash discovers Git Bash via CLAUDE_CODE_GIT_BASH_PATH or standard Program Files install', async () => {
    const { detectWindowsBash } = await import('../server/session.ts');
    const existing = new Set(['C:\\Program Files\\Git\\bin\\bash.exe']);
    assert.equal(
      detectWindowsBash({ ProgramFiles: 'C:\\Program Files' }, (p) => existing.has(p)),
      'C:\\Program Files\\Git\\bin\\bash.exe',
    );
    assert.equal(
      detectWindowsBash(
        { CLAUDE_CODE_GIT_BASH_PATH: 'D:\\CustomGit\\bin\\bash.exe' },
        (p) => p === 'D:\\CustomGit\\bin\\bash.exe',
      ),
      'D:\\CustomGit\\bin\\bash.exe',
    );
    assert.equal(detectWindowsBash({}, () => false), null);
  });
});

// ---------------------------------------------------------------- X2: Cross-OS app launcher (start.mjs)
describe('X2: Cross-OS apps.ts start.mjs preference and built-in tool entrypoints', () => {
  test('resolveAppEntry prefers sibling start.mjs over start.sh and errors clearly on Windows without start.mjs', async () => {
    const { resolveAppEntry, AppError } = await import('../server/apps.ts');
    const withMjs = resolveAppEntry('/tmp/mytool/start.sh', 'win32', (p) => p === '/tmp/mytool/start.mjs');
    assert.deepEqual(withMjs, { script: '/tmp/mytool/start.mjs', runner: 'node' });

    const posixFallback = resolveAppEntry('/tmp/mytool/start.sh', 'linux', () => false);
    assert.deepEqual(posixFallback, { script: '/tmp/mytool/start.sh', runner: 'bash' });

    assert.throws(() => resolveAppEntry('C:\\app\\start.sh', 'win32', () => false), AppError);
  });

  test('ensureApp launches a Node start.mjs app cleanly when passed start.sh path and stops it cleanly', async () => {
    const { ensureApp, stopApp } = await import('../server/apps.ts');
    const dir = tmpDir('kriya-app-mjs-');
    const key = `test-mjs-${Date.now()}`;
    try {
      fs.writeFileSync(path.join(dir, 'start.sh'), '#!/bin/sh\nexit 99\n');
      fs.writeFileSync(
        path.join(dir, 'start.mjs'),
        [
          'import http from "node:http";',
          'const s = http.createServer((_req, res) => { res.writeHead(200); res.end("hello-mjs"); });',
          's.listen(Number(process.env.PORT), "127.0.0.1");',
        ].join('\n'),
      );
      // Pass start.sh; apps.ts must prefer sibling start.mjs (if it ran start.sh it would exit 99!)
      const port = await ensureApp(key, path.join(dir, 'start.sh'));
      const res = await fetch(`http://127.0.0.1:${port}/`);
      assert.equal(res.status, 200);
      assert.equal(await res.text(), 'hello-mjs');
    } finally {
      stopApp(key);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('built-in tool apps ship cross-OS start.mjs entrypoints', () => {
    for (const tool of ['web-browser', 'android-device', 'vscode']) {
      const f = path.join(REPO, 'tools', tool, 'start.mjs');
      assert.ok(fs.existsSync(f), `missing ${f}`);
      const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
      assert.equal(r.status, 0, `syntax check failed for ${f}: ${r.stderr}`);
    }
  });
});

// ---------------------------------------------------------------- X11 & X8: No hard tmux/jq dependency
describe('X11 & X8: kriya-native.sh and native-start.mjs succeed without tmux or jq on PATH', () => {
  test('scripts/native-start.mjs --check passes with zero tmux and zero jq on PATH', () => {
    const dir = tmpDir('kriya-no-tmux-');
    try {
      const binDir = path.join(dir, 'bin');
      fs.mkdirSync(binDir, { recursive: true });
      fs.symlinkSync(process.execPath, path.join(binDir, 'node'));
      const r = spawnSync(
        process.execPath,
        [path.join(REPO, 'scripts', 'native-start.mjs'), '--name', 'cleanmac', '--data', path.join(dir, 'Kriya'), '--check'],
        { encoding: 'utf8', env: { PATH: binDir, HOME: dir } },
      );
      assert.equal(r.status, 0, `native-start --check failed without tmux/jq:\n${r.stdout}\n${r.stderr}`);
      const json = JSON.parse(r.stdout);
      assert.equal(json.ok, true);
      assert.equal(json.tmux, null);
      assert.equal(json.jq, null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('deploy/one/kriya-native.sh does not fatally require tmux or jq on install and quotes paths with spaces in .env', () => {
    const shSrc = fs.readFileSync(path.join(REPO, 'deploy', 'one', 'kriya-native.sh'), 'utf8');
    assert.doesNotMatch(shSrc, /die "tmux is required/);
    assert.doesNotMatch(shSrc, /die "jq is required/);
    assert.match(shSrc, /env_quote\(\)/);
    assert.match(shSrc, /env_unquote\(\)/);
  });
});

// ---------------------------------------------------------------- L3, L4, L12, L16, L17, L18: Supervisors, quoting & shares
describe('L3, L4, L12, L16, L17, L18: Launchers, Windows supervisor, graceful shutdown, quoting, shares & Kriya bin dir', () => {
  test('renderSystemdUnit quotes paths with spaces & $, prevents exit-78 restart loop, includes ~/Kriya/bin, and preserves shares', async () => {
    const { renderSystemdUnit, readSavedShares } = await import(pathToFileURL(path.join(REPO, 'scripts', 'native-start.mjs')).href);
    const unit = renderSystemdUnit({
      name: 'demo',
      appRoot: '/opt/Kriya One/$app',
      instanceDir: '/home/user/Kriya Data/demo',
      nodeBin: '/opt/Kriya One/node/bin/node',
      port: 8810,
      bind: '127.0.0.1',
      shares: ['/home/user/My Docs:docs:ro'],
      home: '/home/user',
    });
    // NAT-UPG1: the instance folder, never the app an upgrade replaces.
    assert.match(unit, /WorkingDirectory="\/home\/user\/Kriya Data\/demo"/);
    assert.doesNotMatch(unit, /WorkingDirectory=.*\$app/);
    assert.match(unit, /ExecStart="\/opt\/Kriya One\/node\/bin\/node" "\/opt\/Kriya One\/\$app\/server\/main\.ts"/);
    assert.match(unit, /RestartPreventExitStatus=78/);
    assert.match(unit, /KRIYA_ONE_SHARES=.*My Docs:docs:ro/);
    assert.match(unit, /\/home\/user\/Kriya Data\/bin/);

    const dir = tmpDir('kriya-shares-');
    try {
      fs.writeFileSync(
        path.join(dir, 'kriya-one.env'),
        "KRIYA_ONE_SHARES='/home/user/My Docs:docs:ro|/home/user/Work:work:rw'\n",
      );
      assert.deepEqual(readSavedShares(dir, {}), ['/home/user/My Docs:docs:ro', '/home/user/Work:work:rw']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('kriya-native.ps1 implements supervisor loop (exit 75/0/78), graceful /api/one/shutdown, pidfile on auto-start, and saved shares', () => {
    const ps = fs.readFileSync(path.join(REPO, 'deploy', 'one', 'kriya-native.ps1'), 'utf8');
    assert.match(ps, /'supervise'\s*\{/);
    assert.match(ps, /\$code -eq 0 -or \$code -eq 78/);
    assert.match(ps, /\$code -eq 75/);
    assert.match(ps, /Invoke-GracefulShutdown/);
    assert.match(ps, /\/api\/one\/shutdown/);
    assert.match(ps, /X-Kriya-Shutdown/);
    assert.match(ps, /Resolve-EffectiveShares/);
    assert.match(ps, /KRIYA_WIN_SUPERVISED/);
    // Auto-start routes through supervise so pidfile is always written
    assert.match(ps, /supervise -Name \$instName/);
  });

  test('detectRestartMode recognizes Windows PowerShell supervisor (exit 75)', async () => {
    const { detectRestartMode } = await import('../server/one.ts');
    assert.equal(detectRestartMode({ KRIYA_RUNTIME: 'native', KRIYA_WIN_SUPERVISED: '1' }, 'win32', 100), 'supervisor');
  });

  test('engineinstall uses Kriya-owned ~/Kriya/cli & ~/Kriya/bin in native mode without clobbering ~/.npm-global (L18)', async () => {
    const { npmPrefix, agyBinDir, searchPath } = await import('../server/engineinstall.ts');
    const env = { KRIYA_RUNTIME: 'native', HOME: '/home/alice', KRIYA_DIR: '/home/alice/Kriya', PATH: '/usr/bin:/bin' };
    assert.equal(npmPrefix('linux', env), '/home/alice/Kriya/cli');
    assert.equal(agyBinDir('linux', env), '/home/alice/Kriya/bin');
    const sp = searchPath('linux', env, '/usr/bin/node');
    assert.equal(sp[0], '/home/alice/Kriya/bin');
    assert.equal(sp[1], '/home/alice/Kriya/cli/bin');
  });
});

// ---------------------------------------------------------------- L5, L10, L11, L13, L15, X3, X7, X9, X13, X14, X15, X20
describe('L5/L10/L11/L13/L15 & X3/X7/X9/X13/X14/X15/X20: Cross-OS lifecycle and runtime helpers', () => {
  test('runtime.ts centralizes isNative and cross-OS Chromium discovery (L5, X20); no container mode is left', async () => {
    const rt = await import('../server/runtime.ts');
    assert.equal(rt.isNative({ KRIYA_RUNTIME: 'native', KRIYA_ONE_CONTAINER: '1' }), true);
    assert.ok(!('isContainer' in rt));
    assert.equal(rt.isNative({ KRIYA_ONE_CONTAINER: '1' }), false);

    // X20: macOS Chrome, Windows Edge, Linux Chromium
    assert.equal(
      rt.findChromiumPath({}, 'darwin', (p) => p === '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    );
    assert.equal(
      rt.findChromiumPath(
        { 'ProgramFiles(x86)': 'C:\\Program Files (x86)' },
        'win32',
        (p) => p === 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      ),
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    );
    assert.equal(
      rt.hasChromium({ LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' }, 'win32', (p) => p === 'C:\\Users\\a\\AppData\\Local\\ms-playwright'),
      true,
    );
  });

  test('instancelock.ts enforces atomic O_EXCL single-instance PID lock and reclaims stale PIDs (L10, L11)', async () => {
    const { acquireInstanceLock, EXIT_ADDR_IN_USE, EXIT_ALREADY_RUNNING, EXIT_RESTART } = await import('../server/instancelock.ts');
    assert.equal(EXIT_RESTART, 75);
    assert.equal(EXIT_ALREADY_RUNNING, 78);
    assert.equal(EXIT_ADDR_IN_USE, 78);

    const dir = tmpDir('kriya-lock-');
    const lockFile = path.join(dir, 'kriya-one.lock');
    try {
      const first = acquireInstanceLock(lockFile, { pid: 1001, isAlive: (p) => p === 1001 });
      assert.equal(first.ok, true);

      // Second acquisition while PID 1001 is alive must fail cleanly with holderPid
      const second = acquireInstanceLock(lockFile, { pid: 2002, isAlive: (p) => p === 1001 });
      assert.equal(second.ok, false);
      if (!second.ok) assert.equal(second.holderPid, 1001);

      // Third acquisition after PID 1001 dies must reclaim stale lock automatically
      const third = acquireInstanceLock(lockFile, { pid: 3003, isAlive: () => false });
      assert.equal(third.ok, true);

      // First owner's release() must NOT delete third owner's lock!
      if (first.ok) first.release();
      assert.equal(fs.existsSync(lockFile), true);

      if (third.ok) third.release();
      assert.equal(fs.existsSync(lockFile), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('seedClaudeOnboarding pre-seeds ~/.claude.json non-destructively and preserves user fields (L13)', async () => {
    const { claudeFolderName, seedClaudeOnboarding } = await import('../server/claudeseed.ts');
    const dir = tmpDir('kriya-seed-');
    try {
      const file = path.join(dir, '.claude.json');
      fs.writeFileSync(file, JSON.stringify({ userTokenHint: 'keep-me', projects: { '/existing': { custom: 1 } } }));
      const r1 = seedClaudeOnboarding(['/work/master'], { configDir: dir });
      assert.equal(r1.changed, true);
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.equal(data.hasCompletedOnboarding, true);
      assert.equal(data.userTokenHint, 'keep-me');
      assert.equal(data.projects['/existing'].custom, 1);
      assert.equal(data.projects[claudeFolderName(path.resolve('/work/master'))].hasTrustDialogAccepted, true);

      // Idempotent second call
      const r2 = seedClaudeOnboarding(['/work/master'], { configDir: dir });
      assert.equal(r2.changed, false);

      // Corrupt JSON is left untouched
      fs.writeFileSync(file, '{broken json');
      const r3 = seedClaudeOnboarding(['/work/master'], { configDir: dir });
      assert.equal(r3.changed, false);
      assert.equal(fs.readFileSync(file, 'utf8'), '{broken json');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('diskCapRoots scopes to instance dirs in native mode and never walks $HOME (L15)', async () => {
    const { diskCapRoots } = await import('../server/oneinstall.ts');
    const dir = tmpDir('kriya-disk-');
    try {
      const agent = path.join(dir, 'agent');
      const shared = path.join(dir, 'shared');
      fs.mkdirSync(agent, { recursive: true });
      fs.mkdirSync(shared, { recursive: true });
      const roots = diskCapRoots({ KRIYA_RUNTIME: 'native', UPA_HOME: agent, UPA_SHARED_DIR: shared, HOME: os.homedir() });
      assert.deepEqual(roots, [agent, shared]);
      assert.ok(!roots.includes(path.resolve(os.homedir())));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('killTree invokes taskkill /PID /T /F on Windows and process.kill(-pid) with fallback on POSIX (X3)', async () => {
    const { killTree } = await import('../server/killtree.ts');
    const calls: any[] = [];
    assert.equal(
      killTree(4321, 'SIGTERM', {
        platform: 'win32',
        exec: (file, args, opts) => calls.push({ file, args, opts }),
      }),
      true,
    );
    assert.deepEqual(calls, [{ file: 'taskkill', args: ['/PID', '4321', '/T', '/F'], opts: { windowsHide: true } }]);

    const posixCalls: Array<[number, unknown]> = [];
    assert.equal(
      killTree(555, 'SIGTERM', {
        platform: 'linux',
        kill: (pid, sig) => {
          posixCalls.push([pid, sig]);
          if (pid < 0) throw new Error('ESRCH');
        },
      }),
      true,
    );
    assert.deepEqual(posixCalls, [[-555, 'SIGTERM'], [555, 'SIGTERM']]);
  });

  test('createTarSymlink uses NTFS junction for directory links on Windows (X7)', async () => {
    const { createTarSymlink } = await import('../server/voiceengineinstall.ts');
    const calls: any[] = [];
    const kind = createTarSymlink(
      'lib/',
      'C:\\engine\\current',
      'C:\\engine\\lib',
      'win32',
      {
        statSync: (() => ({ isDirectory: () => true, isFile: () => false })) as any,
        symlinkSync: ((target: any, dest: any, type: any) => calls.push({ target, dest, type })) as any,
        copyFileSync: (() => {}) as any,
      },
    );
    assert.equal(kind, 'junction');
    assert.deepEqual(calls, [{ target: 'C:\\engine\\lib', dest: 'C:\\engine\\current', type: 'junction' }]);
  });

  test('WallClockScheduler detects laptop sleep/wake clock jumps, fires overdue timers, and re-arms future ones (X9)', async () => {
    const { WallClockScheduler } = await import('../server/wallclock.ts');
    let now = 1_000_000;
    const sched = new WallClockScheduler({ checkMs: 1000, driftMs: 500, now: () => now });
    try {
      let overdueFired = 0;
      let futureFired = 0;
      let wakeJumps: number[] = [];
      sched.onWake((j) => wakeJumps.push(j));

      sched.armAt(now + 60_000, () => overdueFired++);
      sched.armAt(now + 300_000, () => futureFired++);

      // Simulate laptop sleeping for 2 minutes (wall clock jumps +120s)
      now += 120_000;
      const res = sched.checkNow(now);
      assert.equal(res.jumped, true);
      assert.equal(res.fired, 1);
      assert.equal(res.rearmed, 1);
      assert.equal(overdueFired, 1);
      assert.equal(futureFired, 0);
      assert.equal(wakeJumps.length, 1);
      assert.ok(wakeJumps[0]! > 100_000);
    } finally {
      sched.stop();
    }
  });

  test('UPA_FILE_ROOTS preserves Windows drive letters in oneversion.ts and onefilesearch.ts (X13)', async () => {
    const { shares } = await import('../server/oneversion.ts');
    const { roots } = await import('../server/onefilesearch.ts');

    const env = {
      KRIYA_RUNTIME: 'native',
      UPA_SHARED_DIR: 'C:\\Users\\alice\\Kriya\\assistant\\shared',
      UPA_FILE_ROOTS: 'C:\\Users\\alice\\Kriya\\assistant\\shared;D:\\Work\\Docs',
    };
    const r = roots(env, 'win32');
    assert.deepEqual(r, ['C:\\Users\\alice\\Kriya\\assistant\\shared', 'D:\\Work\\Docs']);

    const sh = shares(env, '', 'win32');
    assert.equal(sh.length, 1);
    assert.equal(sh[0]!.path, 'D:\\Work\\Docs');
    assert.equal(sh[0]!.host, 'D:\\Work\\Docs');
  });

  test('Cross-OS ghBin/ghEnv (X14) and loginFirebaseBin (X15) discover Windows binaries cleanly', async () => {
    const { ghBin, ghEnv } = await import('../server/githubaccount.ts');
    const { loginFirebaseBin } = await import('../server/publishfirebase.ts');

    const winGh = ghBin(
      'win32',
      { ProgramFiles: 'C:\\Program Files' },
      (p) => p === 'C:\\Program Files\\GitHub CLI\\gh.exe',
    );
    assert.equal(winGh, 'C:\\Program Files\\GitHub CLI\\gh.exe');

    const env = ghEnv('C:\\Users\\alice', 'C:\\Users\\alice\\.gh', 'win32', { PATH: 'C:\\Windows\\System32' });
    assert.equal(env.USERPROFILE, 'C:\\Users\\alice');
    assert.equal(env.GH_PAGER, '');

    const winFb = loginFirebaseBin(
      undefined,
      'win32',
      { APPDATA: 'C:\\Users\\alice\\AppData\\Roaming', USERPROFILE: 'C:\\Users\\alice' },
      (p) => p === 'C:\\Users\\alice\\AppData\\Roaming\\npm\\firebase.cmd',
    );
    assert.equal(winFb, 'C:\\Users\\alice\\AppData\\Roaming\\npm\\firebase.cmd');
  });

  test('.gitattributes enforces LF for shell/JS/TS and CRLF for PowerShell/cmd (X19)', () => {
    const attr = fs.readFileSync(path.join(REPO, '.gitattributes'), 'utf8');
    assert.match(attr, /\*\.sh text eol=lf/);
    assert.match(attr, /\*\.mjs text eol=lf/);
    assert.match(attr, /\*\.ts text eol=lf/);
    assert.match(attr, /\*\.ps1 text eol=crlf/);
  });
});
