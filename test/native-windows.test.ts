import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveRuntimePaths, splitPathList } from '../server/config.ts';
import {
  KEY_FILES_WIN32,
  alwaysBlockedPaths,
  getNativeGuardBackend,
  probeWinGuard,
  resolveNativeGuardPlan,
  winGuardArgs,
  winGuardBin,
} from '../server/nativeguard.ts';
import { sockPath } from '../server/onecli.ts';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { buildNativeEnv, parseShareHostPath } = await import(pathToFileURL(path.join(REPO, 'scripts', 'native-start.mjs')).href);
const { chromePath } = await import(pathToFileURL(path.join(REPO, 'tools', 'web-browser', 'lib', 'browser.mjs')).href);
const { gpuWanted, identity, launchArgs } = await import(pathToFileURL(path.join(REPO, 'tools', 'web-browser', 'lib', 'engine.mjs')).href);
const { findChromium } = await import(pathToFileURL(path.join(REPO, 'tools', 'web-devtools', 'lib', 'devtoolsd.mjs')).href);

function readRepoFile(...parts: string[]): string {
  return fs.readFileSync(path.join(REPO, ...parts), 'utf8');
}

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
    const port = 18000 + Math.floor(Math.random() * 20000);
    if ((await canBind(port)) && (await canBind(port + 100))) return port;
  }
  throw new Error('could not find a free port pair');
}

/** Check balanced braces/parens in a PowerShell script (ignoring single/double-quoted strings & # comments). */
function checkPowerShellBalance(src: string): { braces: number; parens: number } {
  let braces = 0;
  let parens = 0;
  let inSingle = false;
  let inDouble = false;
  let inHereSingle = false;
  let inHereDouble = false;
  const lines = src.split(/\r?\n/);
  for (const line of lines) {
    if (inHereSingle) {
      if (line === "'@") inHereSingle = false;
      continue;
    }
    if (inHereDouble) {
      if (line === '"@') inHereDouble = false;
      continue;
    }
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      const next = line[i + 1] ?? '';
      if (!inSingle && !inDouble) {
        if (ch === '#') break;
        if (ch === '@' && next === "'" && i + 2 === line.length) {
          inHereSingle = true;
          break;
        }
        if (ch === '@' && next === '"' && i + 2 === line.length) {
          inHereDouble = true;
          break;
        }
        if (ch === "'") {
          inSingle = true;
          continue;
        }
        if (ch === '"') {
          inDouble = true;
          continue;
        }
        if (ch === '{') braces++;
        else if (ch === '}') braces--;
        else if (ch === '(') parens++;
        else if (ch === ')') parens--;
      } else if (inSingle) {
        if (ch === "'" && next === "'") {
          i++;
          continue;
        }
        if (ch === "'") inSingle = false;
      } else if (inDouble) {
        if (ch === '`') {
          i++;
          continue;
        }
        if (ch === '"') inDouble = false;
      }
    }
  }
  return { braces, parens };
}

// ---------------------------------------------------------------- 1. Windows Native Path Abstraction

describe('D13 Phase 3 Windows native path abstraction', () => {
  test('resolveRuntimePaths uses %USERPROFILE%\\Kriya\\<name> on win32 with zero /agent or /opt/upa leakage', () => {
    const p = resolveRuntimePaths(
      {
        KRIYA_RUNTIME: 'native',
        USERPROFILE: 'C:\\Users\\Alice',
        KRIYA_ONE_NAME: 'work',
      },
      'win32',
    );
    assert.equal(p.runtime, 'native');
    assert.equal(p.agentRoot, 'C:\\Users\\Alice\\Kriya\\work\\agent');
    assert.equal(p.sharedRoot, 'C:\\Users\\Alice\\Kriya\\work\\shared');
    assert.ok(!p.agentRoot.includes('/agent'));
    assert.ok(!p.sharedRoot.includes('/shared'));

    // Explicit env overrides work cleanly on win32
    const custom = resolveRuntimePaths(
      {
        KRIYA_RUNTIME: 'native',
        KRIYA_APP_ROOT: 'C:\\Users\\Alice\\AppData\\Local\\Kriya\\One\\app',
        KRIYA_AGENT_ROOT: 'D:\\KriyaData\\work\\agent',
        KRIYA_SHARED_ROOT: 'D:\\KriyaData\\work\\shared',
      },
      'win32',
    );
    assert.equal(custom.appRoot, 'C:\\Users\\Alice\\AppData\\Local\\Kriya\\One\\app');
    assert.equal(custom.agentRoot, 'D:\\KriyaData\\work\\agent');
    assert.equal(custom.sharedRoot, 'D:\\KriyaData\\work\\shared');
  });

  test('splitPathList, buildNativeEnv, parseShareHostPath & sockPath preserve Windows drive letters', () => {
    assert.deepEqual(
      splitPathList('C:\\Users\\Alice\\Kriya\\a\\shared;D:\\Docs', 'win32'),
      ['C:\\Users\\Alice\\Kriya\\a\\shared', 'D:\\Docs'],
    );
    assert.equal(parseShareHostPath('C:\\Users\\Alice\\Documents:docs:ro', 'win32'), 'C:\\Users\\Alice\\Documents');
    assert.equal(parseShareHostPath('D:\\Projects\\Demo:rw', 'win32'), 'D:\\Projects\\Demo');
    assert.equal(parseShareHostPath('C:\\Data', 'win32'), 'C:\\Data');

    const env = buildNativeEnv(
      {
        name: 'work',
        appRoot: 'C:\\Users\\Alice\\AppData\\Local\\Kriya\\One\\app',
        instanceDir: 'C:\\Users\\Alice\\Kriya\\work',
        port: 8810,
        bind: '127.0.0.1',
        shares: ['C:\\Users\\Alice\\Documents:docs:ro'],
        memoryMax: '4G',
        tasksMax: 2048,
      },
      { USERPROFILE: 'C:\\Users\\Alice' },
      'win32',
    );
    assert.equal(env.KRIYA_RUNTIME, 'native');
    assert.equal(env.KRIYA_AGENT_ROOT, 'C:\\Users\\Alice\\Kriya\\work\\agent');
    assert.equal(env.KRIYA_SHARED_ROOT, 'C:\\Users\\Alice\\Kriya\\work\\shared');
    assert.equal(env.UPA_FILE_ROOTS, 'C:\\Users\\Alice\\Kriya\\work\\shared;C:\\Users\\Alice\\Documents');
    assert.equal(env.UPA_PORT, '8810');
    assert.equal(env.UPA_CANVAS_PORT, '8910');
    assert.ok(env.PATH.includes('C:\\Users\\Alice\\.local\\bin'), 'win32 buildNativeEnv PATH includes %USERPROFILE%\\.local\\bin');
    assert.ok(env.PATH.includes('C:\\Users\\Alice\\.npm-global'), 'win32 buildNativeEnv PATH includes %USERPROFILE%\\.npm-global');
    assert.ok(env.PATH.includes('C:\\Users\\Alice\\.claude\\local'), 'win32 buildNativeEnv PATH includes %USERPROFILE%\\.claude\\local');

    // Named pipe IPC path on win32
    assert.equal(
      sockPath({ KRIYA_RUNTIME: 'native', KRIYA_ONE_NAME: 'work' }, 'win32'),
      '\\\\.\\pipe\\kriya-one-work-cli',
    );
  });
});

// ---------------------------------------------------------------- 2. Windows Native Guard (Job Object + Restricted Token + Key-File Deny)

describe('D13 Phase 3 Windows native guard backend & key-file deny list', () => {
  test('alwaysBlockedPaths covers all mandatory Windows key-file, browser & Kriya secret paths', () => {
    const winEnv = {
      USERPROFILE: 'C:\\Users\\Alice',
      LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local',
      APPDATA: 'C:\\Users\\Alice\\AppData\\Roaming',
    };
    const agentHome = 'C:\\Users\\Alice\\Kriya\\assistant\\agent';
    const blocked = alwaysBlockedPaths(winEnv, 'win32', agentHome);

    assert.ok(KEY_FILES_WIN32.some((p) => p.includes('Google/Chrome')));
    assert.ok(KEY_FILES_WIN32.some((p) => p.includes('Microsoft/Edge')));
    assert.ok(KEY_FILES_WIN32.some((p) => p.includes('Mozilla/Firefox')));

    const lowerBlocked = new Set(blocked.map((p) => p.toLowerCase()));
    for (const mustHide of [
      'C:\\Users\\Alice\\.ssh',
      'C:\\Users\\Alice\\.gnupg',
      'C:\\Users\\Alice\\.aws',
      'C:\\Users\\Alice\\.kube',
      'C:\\Users\\Alice\\.netrc',
      'C:\\Users\\Alice\\.git-credentials',
      'C:\\Users\\Alice\\AppData\\Local\\Google\\Chrome',
      'C:\\Users\\Alice\\AppData\\Local\\Microsoft\\Edge',
      'C:\\Users\\Alice\\AppData\\Roaming\\Mozilla\\Firefox',
      'C:\\Users\\Alice\\Kriya\\assistant\\agent\\state\\vault',
      'C:\\Users\\Alice\\Kriya\\assistant\\agent\\state\\secrets.env',
      'C:\\Users\\Alice\\Kriya\\assistant\\agent\\state\\auth.json',
      'C:\\Users\\Alice\\Kriya\\assistant\\agent\\.one',
      'C:\\Users\\Alice\\Kriya\\assistant\\kriya-one.env',
    ]) {
      assert.ok(lowerBlocked.has(mustHide.toLowerCase()), `expected ${mustHide} in win32 alwaysBlockedPaths`);
    }
  });

  test('resolveNativeGuardPlan rejects Windows blocked paths (case-insensitive & mixed slashes) and builds Job Object args', () => {
    const winEnv = {
      USERPROFILE: 'C:\\Users\\Alice',
      LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local',
      APPDATA: 'C:\\Users\\Alice\\AppData\\Roaming',
    };
    const agentHome = 'C:\\Users\\Alice\\Kriya\\assistant\\agent';
    const workDir = 'C:\\Users\\Alice\\Kriya\\assistant\\shared\\proj';

    // Rejects blocked key-file grants regardless of case or slash style
    assert.throws(
      () => resolveNativeGuardPlan({ id: 'w1', cwd: workDir }, { ro: ['c:/users/alice/.ssh'] }, winEnv, 'win32', agentHome, ''),
      /blocked secret path/,
    );
    assert.throws(
      () => resolveNativeGuardPlan({ id: 'w2', cwd: workDir }, { rw: ['C:\\Users\\Alice\\AppData\\Local\\Google\\Chrome\\User Data'] }, winEnv, 'win32', agentHome, ''),
      /blocked secret path/,
    );
    assert.throws(
      () => resolveNativeGuardPlan({ id: 'w3', cwd: 'C:\\Users\\Alice\\Kriya\\assistant\\agent\\state\\vault' }, {}, winEnv, 'win32', agentHome, ''),
      /blocked secret path/,
    );

    // Valid plan produces deterministic Job Object args for kriya-win-guard.exe
    const plan = resolveNativeGuardPlan(
      { id: 'worker-win', cwd: workDir, tmpDir: 'C:\\Users\\Alice\\Kriya\\assistant\\tmp\\worker-win' },
      { limits: { memoryMax: '2G', tasksMax: 512 } },
      winEnv,
      'win32',
      agentHome,
      '',
    );
    assert.equal(plan.platform, 'win32');
    assert.equal(plan.backend, 'appcontainer');

    const args = winGuardArgs(plan, ['cmd.exe', '/c', 'echo', 'ok']);
    assert.ok(args.includes('--cwd'));
    assert.ok(args.includes(plan.cwd));
    assert.ok(args.includes('--tmp'));
    assert.ok(args.includes(plan.tmpDir));
    assert.ok(args.includes('--memory'));
    assert.ok(args.includes('2G'));
    assert.ok(args.includes('--max-procs'));
    assert.ok(args.includes('512'));
    assert.ok(args.includes('--block'));
    const sepIdx = args.indexOf('--');
    assert.ok(sepIdx > 0);
    assert.deepEqual(args.slice(sepIdx + 1), ['cmd.exe', '/c', 'echo', 'ok']);

    const planFileArgs = winGuardArgs(plan, ['cmd.exe', '/c', 'dir'], 'C:\\Users\\Alice\\conf\\native-guard.json');
    assert.ok(planFileArgs.includes('--plan'));
    assert.ok(planFileArgs.includes('C:\\Users\\Alice\\conf\\native-guard.json'));
  });

  test('win32 backend reports honest missing/degraded state when kriya-win-guard.exe is absent (never silently claims isolation)', () => {
    const backend = getNativeGuardBackend('win32');
    assert.ok(backend);
    assert.equal(backend.id, 'appcontainer');

    // Missing helper binary on Windows reports state='missing' (never usable)
    const missing = probeWinGuard(
      { USERPROFILE: 'C:\\Users\\Alice', LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local', PATH: '' },
      'C:\\NonExistent\\App',
      'win32',
      () => false,
    );
    assert.equal(missing.state, 'missing');
    assert.equal(missing.jobObject, false);
    assert.equal(missing.killOnJobClose, false);

    // Explicit env override is discovered by winGuardBin
    assert.equal(
      winGuardBin({ KRIYA_WIN_GUARD_BIN: 'C:\\Custom\\kriya-win-guard.exe' }, 'C:\\App', () => false),
      'C:\\Custom\\kriya-win-guard.exe',
    );
    // Bundled %LOCALAPPDATA%\Kriya\One\bin\kriya-win-guard.exe is discovered
    const bundledPath = path.join('C:\\Users\\Alice\\AppData\\Local', 'Kriya', 'One', 'bin', 'kriya-win-guard.exe');
    assert.equal(
      winGuardBin(
        { LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local', PATH: '' },
        'C:\\Other',
        (p) => p === bundledPath,
      ),
      bundledPath,
    );

    // buildCommand throws honestly when helper binary is absent
    const plan = resolveNativeGuardPlan(
      { id: 'w-miss', cwd: 'C:\\Users\\Alice\\Work', tmpDir: 'C:\\Users\\Alice\\Tmp' },
      {},
      { USERPROFILE: 'C:\\Users\\Alice' },
      'win32',
      'C:\\Users\\Alice\\Kriya\\a\\agent',
      '',
    );
    assert.throws(
      () => backend.buildCommand(plan, ['cmd.exe', '/c', 'echo'], { PATH: '', KRIYA_APP_ROOT: 'C:\\NonExistent\\App' }),
      /kriya-win-guard\.exe/,
    );
  });

  test('Windows Chrome/Edge/Playwright Chromium discovery & DirectX/ANGLE GPU flags work natively', () => {
    const winEnv = {
      KRIYA_RUNTIME: 'native',
      USERPROFILE: 'C:\\Users\\Alice',
      LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local',
      ProgramFiles: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
    };
    const chromeExe = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
    const edgeExe = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

    assert.equal(chromePath(winEnv, 'win32', (p: string) => p === chromeExe), chromeExe);
    assert.equal(chromePath(winEnv, 'win32', (p: string) => p === edgeExe), edgeExe);
    assert.equal(findChromium(false, winEnv, 'win32', (p: string) => p === edgeExe), edgeExe);

    // Real DirectX/ANGLE GPU enabled natively on win32 without Linux /dev/dri checks
    const gpu = gpuWanted(winEnv, () => false, 'win32');
    assert.equal(gpu.gpu, true);
    assert.match(gpu.reason, /DirectX\/ANGLE/i);
    assert.equal(gpuWanted({ ...winEnv, WEB_BROWSER_GPU: 'off' }, () => false, 'win32').gpu, false);

    const id = identity({ version: '140.0.0.0', arch: 'x64', platform: 'win32' });
    assert.match(id.userAgent, /Windows NT 10\.0/);
    assert.equal(id.platform, 'Win32');
    assert.equal(id.userAgentMetadata.platform, 'Windows');

    const args = launchArgs({ profile: 'C:\\Users\\Alice\\profile', userAgent: id.userAgent, gpu: true, platform: 'win32' });
    assert.ok(args.includes('--use-angle=d3d11'));
    assert.ok(!args.includes('--use-angle=vulkan'));

    // bin/kriya-native-shell.mjs wires winGuardBin & winGuardArgs for win32
    const shellSrc = readRepoFile('bin', 'kriya-native-shell.mjs');
    assert.ok(shellSrc.includes('winGuardBin'));
    assert.ok(shellSrc.includes('winGuardArgs'));
    assert.ok(shellSrc.includes('kriya-win-guard.exe'));
  });
});

// ---------------------------------------------------------------- 3. PowerShell Native CLI & install.ps1 -Runtime native

describe('D13 Phase 3 Windows PowerShell launcher & install.ps1', () => {
  test('deploy/one/kriya-native.ps1 has balanced syntax, all lifecycle commands, WIN8 auto-start & zero Docker/WSL2', () => {
    const ps = readRepoFile('deploy', 'one', 'kriya-native.ps1');
    const bal = checkPowerShellBalance(ps);
    assert.equal(bal.braces, 0, `unbalanced braces in kriya-native.ps1: ${bal.braces}`);
    assert.equal(bal.parens, 0, `unbalanced parens in kriya-native.ps1: ${bal.parens}`);

    for (const cmd of ['install', 'start', 'stop', 'restart', 'status', 'logs', 'check', 'uninstall']) {
      assert.ok(ps.includes(`'${cmd}'`), `kriya-native.ps1 missing command ${cmd}`);
    }
    // WIN8 non-admin auto-start pattern: schtasks /RL LIMITED + Startup folder VBScript fallback with quote escaping
    assert.ok(ps.includes('schtasks.exe /Create /F /SC ONLOGON /RL LIMITED'), 'missing non-admin Scheduled Task registration');
    assert.ok(ps.includes('CreateObject(`"WScript.Shell`").Run'), 'missing WIN8 Startup VBScript fallback');
    assert.ok(ps.includes(".Replace('\"', '\"\"')"), 'missing VBScript quote escaping');
    assert.ok(ps.includes('kriya-win-guard.exe'), 'missing kriya-win-guard.exe discovery');
    assert.ok(ps.includes('native-start.mjs'), 'missing scripts/native-start.mjs invocation');

    // Zero Docker Desktop / Podman / WSL2 execution commands in kriya-native.ps1
    const nonComments = ps
      .split(/\r?\n/)
      .filter((l) => !l.trim().startsWith('#'))
      .join('\n');
    assert.ok(!/\bdocker(\.exe)?\s+(run|info|pull|start|stop|exec)\b/i.test(nonComments), 'kriya-native.ps1 must not invoke docker');
    assert.ok(!/\bwsl(\.exe)?\s+(-d|--install|--status)\b/i.test(nonComments), 'kriya-native.ps1 must not invoke wsl.exe');
    assert.ok(!/\bpodman(\.exe)?\s+/i.test(nonComments), 'kriya-native.ps1 must not invoke podman');

    // WIN-APP1: standalone --app= window discovery (Chrome -> Edge -> Brave), isolated ui-profile, /healthz wait, & default fallback
    assert.ok(ps.includes('function Resolve-KriyaAppBrowser'), 'missing Resolve-KriyaAppBrowser helper');
    assert.ok(ps.includes('function Open-KriyaAppWindow'), 'missing Open-KriyaAppWindow helper');
    const chromeIdx = ps.indexOf('Google\\Chrome\\Application\\chrome.exe');
    const edgeIdx = ps.indexOf('Microsoft\\Edge\\Application\\msedge.exe');
    const braveIdx = ps.indexOf('BraveSoftware\\Brave-Browser\\Application\\brave.exe');
    assert.ok(chromeIdx > 0 && edgeIdx > chromeIdx && braveIdx > edgeIdx, 'browser priority must be Chrome -> Edge -> Brave');
    assert.ok(ps.includes("'--app=$url'") || ps.includes('"--app=$url"'), 'missing --app= flag');
    assert.ok(ps.includes('"--user-data-dir=$uiProfile"'), 'missing isolated ui-profile --user-data-dir flag');
    assert.ok(ps.includes("'--no-first-run'") && ps.includes("'--no-default-browser-check'") && ps.includes("'--new-window'"));
    assert.ok(ps.includes("$env:KRIYA_OPEN_BROWSER -ne 'default'"), 'missing KRIYA_OPEN_BROWSER=default escape hatch');
    assert.ok(ps.includes('Start-Process $url'), 'missing default browser fallback Start-Process $url');
    const openBlock = ps.slice(ps.indexOf("'open' {"), ps.indexOf("'install' {"));
    assert.ok(
      openBlock.indexOf('Wait-KriyaHealthz') < openBlock.indexOf('Open-KriyaAppWindow'),
      'Windows open command must wait for /healthz BEFORE opening standalone app window',
    );
  });

  test('deploy/one/install.ps1 is native only: it delegates to kriya-native.ps1, with no container engine or WSL', () => {
    const ps = readRepoFile('deploy', 'one', 'install.ps1');
    assert.ok(!ps.includes('$Runtime'), 'no -Runtime: there is only one');
    assert.ok(ps.includes('kriya-native.ps1'), 'install.ps1 must delegate to kriya-native.ps1');
    assert.ok(ps.includes('& $native install @p'));
    assert.ok(!/docker|\bwsl\b|podman|ghcr\.io/i.test(ps), 'no container engine, WSL or image registry');
  });

});

// ---------------------------------------------------------------- 4. Unsigned Inno Setup Packager & workflow_dispatch-only Actions YAML

describe('D13 Phase 3 Inno Setup packager & workflow_dispatch-only GitHub Actions', () => {
  test('kriya-one-native.iss and package-windows-native.ps1 build unsigned per-user KriyaOne-Setup-<ver>-x64-unsigned.exe + SHA256SUMS', () => {
    const iss = readRepoFile('deploy', 'one', 'windows', 'kriya-one-native.iss');
    assert.ok(iss.includes('PrivilegesRequired=lowest'), 'installer must be per-user non-admin (PrivilegesRequired=lowest)');
    assert.ok(iss.includes('DefaultDirName={localappdata}\\Kriya\\One'), 'installer must target %LOCALAPPDATA%\\Kriya\\One');
    assert.ok(iss.includes('OutputBaseFilename=KriyaOne-Setup-{#MyAppVersion}-x64-unsigned'), 'installer filename must be unsigned x64 convention');
    assert.ok(!/^\s*SignTool\s*=/im.test(iss), 'installer must be explicitly unsigned (no SignTool directive)');
    assert.ok(iss.includes('kriya-win-guard.exe'), 'installer must bundle kriya-win-guard.exe');
    assert.ok(iss.includes('runtime\\node'), 'installer must bundle Node.js runtime');
    assert.ok(iss.includes('[Icons]') && iss.includes('{autodesktop}') && iss.includes('{group}'), 'installer must create Start Menu & Desktop shortcuts');
    // NAT-WIN2: the quick install step is waited for; only the start is nowait (silent installs never block on the node daemon)
    assert.ok(iss.includes('Flags: runhidden waituntilterminated; Tasks: autostart'), 'installer [Run] waits for install -NoStart');
    assert.match(iss, /start -NoWait -AppRoot .*Flags: runhidden nowait\r?\n/, 'installer [Run] start must use nowait');
    assert.ok(iss.includes('[UninstallRun]') && iss.includes('kriya-native.ps1'), 'uninstaller must clean up native instance');

    const skillsTs = readRepoFile('server', 'skills.ts');
    assert.ok(skillsTs.includes("'junction'"), 'server/skills.ts must use NTFS junctions on Windows (no admin/Developer Mode required)');
    const psNative = readRepoFile('deploy', 'one', 'kriya-native.ps1');
    assert.ok(psNative.includes('Invoke-RestMethod -UseBasicParsing'), 'kriya-native.ps1 must pass -UseBasicParsing to Invoke-RestMethod');

    const pkg = readRepoFile('scripts', 'package-windows-native.ps1');
    const bal = checkPowerShellBalance(pkg);
    assert.equal(bal.braces, 0, `unbalanced braces in package-windows-native.ps1: ${bal.braces}`);
    assert.equal(bal.parens, 0, `unbalanced parens in package-windows-native.ps1: ${bal.parens}`);
    assert.ok(pkg.includes('kriya-win-guard'), 'packager must build/bundle kriya-win-guard.exe');
    assert.ok(pkg.includes('SHASUMS256.txt'), 'packager must verify official Node.js SHA-256 checksum');
    assert.ok(pkg.includes('ISCC.exe'), 'packager must invoke Inno Setup ISCC.exe');
    assert.ok(pkg.includes('KriyaOne-Setup-$Version-x64-unsigned.exe'), 'packager must produce KriyaOne-Setup-<ver>-x64-unsigned.exe');
    assert.ok(pkg.includes('SHA256SUMS'), 'packager must emit SHA256SUMS');
    // Zero-Node Windows bundle keeps npm.cmd, npx.cmd, and node_modules\npm for CLI auto-install
    assert.ok(pkg.includes("'npm.cmd'") && pkg.includes("'npx.cmd'") && pkg.includes('node_modules\\npm'), 'package-windows-native.ps1 must bundle npm.cmd, npx.cmd, and node_modules\\npm');
    assert.ok(psNative.includes("'npm.cmd'") && psNative.includes("'npx.cmd'") && psNative.includes('node_modules\\npm'), 'kriya-native.ps1 must keep npm.cmd, npx.cmd, and node_modules\\npm in engine\\node');
  });

  test('NAT-SHELL1: Windows installer ships the Kriya One desktop shell (pinned Electron as shell\\KriyaOne.exe)', () => {
    const pkg = readRepoFile('scripts', 'package-windows-native.ps1');
    // SHA-256-pinned official Electron win32-x64 zip, checked against the pin AND the release's SHASUMS256.txt
    const ver = pkg.match(/^\$DefaultElectronVersion = '(\d+\.\d+\.\d+)'/m)?.[1];
    assert.ok(ver, 'packager pins an Electron version');
    assert.match(pkg, /^\$ElectronSha256Win32X64 = '[0-9a-f]{64}'/m);
    assert.ok(pkg.includes('electron-v$ElectronVersion-win32-x64.zip'));
    assert.ok(pkg.includes("'https://github.com/electron/electron/releases/download'"));
    assert.ok(pkg.includes('KRIYA_ELECTRON_DIST_URL'));
    const pinCheck = pkg.indexOf('-ne $ElectronSha256Win32X64');
    const hashCheck = pkg.indexOf('Get-FileHash -LiteralPath $ezipPath');
    const expand = pkg.indexOf('Expand-Archive -LiteralPath $ezipPath');
    assert.ok(pinCheck > 0 && hashCheck > pinCheck && expand > hashCheck, 'verify the pin and the zip hash before unpacking');
    assert.ok(pkg.includes("'KriyaOne.exe'") && pkg.includes("'resources\\app'"), 'electron.exe -> shell\\KriyaOne.exe, desktop\\ -> shell\\resources\\app');
    assert.ok(pkg.includes('-SkipElectronDownload') || pkg.includes('[switch]$SkipElectronDownload'));
    assert.ok(pkg.includes("Join-Path $StageDir 'runtime\\node'") && pkg.includes("Join-Path $StageDir 'app'") && pkg.includes("Join-Path $StageDir 'bin'"), 'layout keeps app\\, runtime\\node\\, bin\\');

    const iss = readRepoFile('deploy', 'one', 'windows', 'kriya-one-native.iss');
    assert.ok(iss.includes('Source: "{#StageDir}\\shell\\*"; DestDir: "{app}\\shell"'), 'installer bundles shell\\');
    const icons = iss.slice(iss.indexOf('[Icons]'), iss.indexOf('[Run]'));
    assert.ok(icons.includes('Name: "{group}\\{#MyAppName}"; Filename: "{app}\\shell\\KriyaOne.exe"'), 'Start Menu shortcut opens KriyaOne.exe');
    assert.ok(icons.includes('Name: "{autodesktop}\\{#MyAppName}"; Filename: "{app}\\shell\\KriyaOne.exe"'), 'Desktop shortcut opens KriyaOne.exe');
    assert.ok(!/chrome\.exe|msedge\.exe/i.test(iss), 'no Chrome/Edge dependency in the installer');
    const run = iss.slice(iss.indexOf('[Run]'), iss.indexOf('[UninstallRun]'));
    assert.ok(/Filename: "\{app\}\\shell\\KriyaOne\.exe";[^\n]*Flags: postinstall skipifsilent nowait/.test(run), 'Finish page launches KriyaOne.exe');
    assert.ok(iss.includes('/IM KriyaOne.exe'), 'uninstall closes the tray app first');

    const wf = readRepoFile('.github', 'workflows', 'build-windows-native.yml');
    assert.ok(wf.includes('electron_version') && wf.includes("'-ElectronVersion'"));
    assert.ok(wf.includes('test/native-electron-shell.test.ts'));
  });

  test('Windows native sign-in uses direct child_process (no tmux) and includes %APPDATA%\\npm in sessionPath', async () => {
    const { useDirectSpawn } = await import('../server/claudelogin.ts');
    const { sessionPath } = await import('../server/safeenv.ts');
    assert.equal(useDirectSpawn('win32', { KRIYA_RUNTIME: 'native' }), true, 'Windows sign-in must spawn directly without tmux');
    const sp = sessionPath(
      {
        KRIYA_RUNTIME: 'native',
        USERPROFILE: 'C:\\Users\\Alice',
        APPDATA: 'C:\\Users\\Alice\\AppData\\Roaming',
        PATH: 'C:\\Windows\\System32',
      },
      'win32',
    );
    assert.ok(sp.includes('C:\\Users\\Alice\\AppData\\Roaming\\npm'));
    assert.ok(sp.includes('C:\\Users\\Alice\\.local\\bin'));
    assert.ok(sp.includes('C:\\Users\\Alice\\.claude\\local'));
  });

  test('.github/workflows/build-windows-native.yml is STRICTLY workflow_dispatch-only with zero automatic triggers', () => {
    const wf = readRepoFile('.github', 'workflows', 'build-windows-native.yml');
    // Extract the `on:` block (lines between `on:` and the next top-level key)
    const lines = wf.split(/\r?\n/);
    const onIdx = lines.findIndex((l) => /^on\s*:/.test(l));
    assert.ok(onIdx >= 0, 'workflow must define an on: section');
    const onBlock: string[] = [];
    for (let i = onIdx + 1; i < lines.length; i++) {
      const l = lines[i]!;
      if (/^[A-Za-z0-9_-]+\s*:/.test(l)) break;
      if (l.trim() && !l.trim().startsWith('#')) onBlock.push(l);
    }
    const onText = onBlock.join('\n');
    assert.match(onText, /^\s+workflow_dispatch:/m, 'workflow must be triggered by workflow_dispatch');
    for (const forbidden of ['push:', 'pull_request:', 'pull_request_target:', 'schedule:', 'release:', 'workflow_call:', 'workflow_run:']) {
      assert.ok(!onText.includes(forbidden), `workflow MUST NOT contain automatic trigger "${forbidden}"`);
    }

    assert.match(wf, /runs-on:\s*windows-latest/);
    assert.match(wf, /timeout-minutes:\s*25/);
    assert.ok(wf.includes('cmd/kriya-win-guard'), 'workflow must build & test kriya-win-guard.exe');
    assert.ok(wf.includes('test/native-windows.test.ts'), 'workflow must run test/native-windows.test.ts');
    assert.ok(wf.includes('package-windows-native.ps1'), 'workflow must run package-windows-native.ps1');
    assert.ok(wf.includes('KriyaOne-Setup-*-x64-unsigned.exe'), 'workflow must upload unsigned .exe artifact');
    assert.ok(wf.includes('SHA256SUMS'), 'workflow must upload SHA256SUMS artifact');
  });
});

// ---------------------------------------------------------------- 5. Live Windows Zero-Docker E2E & Job Object Verification (runs on win32)

describe('D13 Phase 3 live Windows E2E (runs on win32 runners)', () => {
  test('live kriya-win-guard.exe probe, key-file block, and zero-Docker native server boot', async () => {
    if (process.platform !== 'win32') return;

    const guardBin = winGuardBin(process.env, REPO);
    assert.ok(guardBin && fs.existsSync(guardBin), 'kriya-win-guard.exe must exist on Windows runner');

    // 1. Live probe
    const probe = probeWinGuard(process.env, REPO, 'win32');
    assert.equal(probe.state, 'usable', `expected usable WinGuard probe, got: ${JSON.stringify(probe)}`);
    assert.equal(probe.jobObject, true);
    assert.equal(probe.killOnJobClose, true);

    // 2. Live blocked key-file refusal
    const sshTarget = path.join(process.env.USERPROFILE || os.homedir(), '.ssh', 'id_rsa');
    const deny = spawnSync(guardBin, ['--cwd', os.tmpdir(), '--', 'cmd.exe', '/c', `type ${sshTarget}`], { encoding: 'utf8', timeout: 10_000 });
    assert.equal(deny.status, 126, `expected exit 126 on blocked path, got ${deny.status}: ${deny.stderr}`);
    assert.match(deny.stderr, /blocked secret path/i);

    // 3. Live zero-Docker Windows native boot (/healthz 200, runtime: "native", canvas 200, idle RSS logged)
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-d13-win-e2e-'));
    const port = await freePortPair();
    const canvasPort = port + 100;
    const base = `http://127.0.0.1:${port}`;
    const canvasBase = `http://127.0.0.1:${canvasPort}`;

    let logs = '';
    const proc = spawn(
      process.execPath,
      [
        path.join(REPO, 'scripts', 'native-start.mjs'),
        '--name',
        'wine2e',
        '--port',
        String(port),
        '--bind',
        '127.0.0.1',
        '--data',
        tmpRoot,
        '--no-agents',
      ],
      { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    proc.stdout!.on('data', (d) => (logs += d.toString()));
    proc.stderr!.on('data', (d) => (logs += d.toString()));

    try {
      let hz: any = null;
      const deadline = Date.now() + 25_000;
      while (Date.now() < deadline) {
        if (proc.exitCode !== null) throw new Error(`native Windows server exited early (${proc.exitCode}):\n${logs}`);
        try {
          const r = await fetch(`${base}/healthz`);
          if (r.status === 200) {
            hz = await r.json();
            break;
          }
        } catch {}
        await new Promise((r) => setTimeout(r, 250));
      }
      assert.ok(hz, `Windows native server did not become healthy:\n${logs}`);
      assert.equal(hz.ok, true);
      assert.equal(hz.runtime, 'native');

      const setupRes = await fetch(`${base}/setup`);
      assert.equal(setupRes.status, 200);

      const canvasRes = await fetch(`${canvasBase}/_upa/hello`);
      assert.equal(canvasRes.status, 200);

      // Log idle WorkingSet RSS on Windows
      const psRss = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -eq ${proc.pid} -or $_.ParentProcessId -eq ${proc.pid} } | Measure-Object -Property WorkingSetSize -Sum).Sum`,
        ],
        { encoding: 'utf8', timeout: 10_000 },
      );
      const rssBytes = Number((psRss.stdout || '').trim());
      if (Number.isFinite(rssBytes) && rssBytes > 0) {
        const rssMb = Math.round((rssBytes / (1024 * 1024)) * 10) / 10;
        console.log(`D13 Phase 3 Windows native idle WorkingSet RSS: ${rssMb} MB`);
        assert.ok(rssMb < 500, `expected Windows native idle RSS < 500 MB, got ${rssMb} MB`);
      }
    } finally {
      spawnSync('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
});

// ---------------------------------------------------------------- 6. 0.5.6 Windows Spaces-in-Username & PowerShell 5.1 StrictMode Regression Tests

describe('0.5.6 Windows spaces-in-username quoting & PowerShell 5.1 StrictMode guards', () => {
  const PS_BIN =
    process.platform === 'win32'
      ? path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      : [process.env.PWSH, path.join(os.homedir(), '.cache', 'kriya-formal', 'pwsh', 'pwsh'), ...(process.env.PATH ?? '').split(path.delimiter).map((d) => path.join(d, 'pwsh'))].find(
          (p) => p && fs.existsSync(p),
        ) ?? '';

  test('static: kriya-native.ps1, kriya-tray.ps1, install-app.ps1, install.ps1 & cmd.exe .cmd launchers guard spaces and StrictMode nulls', () => {
    const nativePs = readRepoFile('deploy', 'one', 'kriya-native.ps1');
    assert.ok(nativePs.includes('function Quote-WinArg('), 'kriya-native.ps1 must define Quote-WinArg');
    assert.ok(nativePs.includes('function Quote-WinArgs('), 'kriya-native.ps1 must define Quote-WinArgs');
    assert.ok(nativePs.includes('function Format-WinNativeArg('), 'kriya-native.ps1 must define Format-WinNativeArg');
    assert.ok(nativePs.includes('$nodeArgs = Quote-WinArgs $nodeArgs'), 'supervise must quote $nodeArgs before Start-Process');
    assert.ok(nativePs.includes('$supArgs = Quote-WinArgs $supArgs'), 'start must quote $supArgs before Start-Process');
    assert.ok(nativePs.includes('Start-Process -FilePath $browser -ArgumentList (Quote-WinArgs $argsList)'), 'Open-KriyaAppWindow must quote $argsList');
    assert.ok(nativePs.includes('Quote-WinArgs @($eb, \'--home\', $agentHome)'), 'Install-KriyaBrowser -Background must quote args');
    assert.ok(nativePs.includes('$trArg = Format-WinNativeArg $taskCmd'), 'schtasks.exe /TR must escape embedded quotes for PS 5.1');

    const trayPs = readRepoFile('deploy', 'one', 'kriya-tray.ps1');
    assert.ok(trayPs.includes('function Quote-WinArg('), 'kriya-tray.ps1 must define Quote-WinArg');
    assert.ok(trayPs.includes('Start-Process -FilePath $psBin -ArgumentList (Quote-WinArgs $argsList)'), 'kriya-tray.ps1 must quote manager args');
    assert.ok(trayPs.includes("Start-Process -FilePath 'notepad.exe' -ArgumentList (Quote-WinArg $cfg.logFile)"), 'kriya-tray.ps1 must quote notepad log path');

    const installAppPs = readRepoFile('deploy', 'one', 'install-app.ps1');
    assert.ok(installAppPs.includes("$reg.PSObject.Properties['InstallLocation']"), 'install-app.ps1 must guard InstallLocation null property');
    assert.ok(installAppPs.includes('("$(Get-Content -LiteralPath $f -Raw)").Trim()'), 'install-app.ps1 BuildOf must guard empty BUILD_ID');
    assert.ok(installAppPs.includes("(Prop (Get-Content -LiteralPath (Join-Path $Tmp 'latest.json') -Raw | ConvertFrom-Json) 'version')"), 'install-app.ps1 must read latest.json version via Prop');

    const installPs = readRepoFile('deploy', 'one', 'install.ps1');
    assert.ok(installPs.includes("PSObject.Properties['win32-x64']"), 'install.ps1 must guard missing win32-x64 manifest asset under StrictMode');
    assert.ok(installPs.includes('("$(Get-Content -LiteralPath $cur -Raw)").Trim()'), 'install.ps1 must guard empty current.txt under StrictMode');

    // cmd.exe /d /s /c with windowsVerbatimArguments requires outer quotes around quoteWinCmd(...) so /s strips only the outer pair.
    for (const rel of [['server', 'claudelogin.ts'], ['server', 'enginelogin.ts'], ['server', 'engineinstall.ts'], ['server', 'publishfirebase.ts']]) {
      const src = readRepoFile(...rel);
      assert.match(src, /'\/d',\s*'\/s',\s*'\/c',\s*`"\$\{[^}]*quoteWinCmd\(/, `${rel.join('/')} must wrap cmd.exe /d /s /c payload in outer quotes`);
    }
  });

  test('Quote-WinArg, Quote-WinArgs & Start-Process preserve paths with spaces (Ann Example PC), trailing backslashes & quotes', { skip: !PS_BIN && 'no PowerShell here', timeout: 60_000 }, () => {
    const ps1 = path.join(REPO, 'deploy', 'one', 'kriya-native.ps1');
    const script = [
      `. '${ps1.replace(/'/g, "''")}'`,
      `$node = '${process.execPath.replace(/'/g, "''")}'`,
      `$raw = @(`,
      `  '-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))',`,
      `  'C:\\Users\\Ann Example PC\\AppData\\Local\\Kriya\\One\\app\\scripts\\native-start.mjs',`,
      `  'C:\\Users\\Ann Example PC\\Kriya\\',`,
      `  '--user-data-dir=C:\\Users\\Ann Example PC\\Kriya\\assistant\\ui-profile',`,
      `  'C:\\Users\\Ann Example PC\\My Docs:docs:ro',`,
      `  'plain',`,
      `  'has "quote" inside'`,
      `)`,
      `$quoted = Quote-WinArgs $raw`,
      `$tmpOut = [IO.Path]::GetTempFileName()`,
      `try {`,
      `  $p = Start-Process -FilePath $node -ArgumentList $quoted -Wait -PassThru -RedirectStandardOutput $tmpOut`,
      `  if ($p.ExitCode -ne 0) { throw "node exited $($p.ExitCode)" }`,
      `  $got = Get-Content -LiteralPath $tmpOut -Raw`,
      `  Write-Output "ARGV=$got"`,
      `  $tr = Get-KriyaTaskCommand 'C:\\Users\\Ann Example PC\\Kriya\\assistant\\kriya-autostart.vbs'`,
      `  Write-Output "TR=$tr"`,
      `  $legacy = [regex]::Replace($tr, '(\\\\*)\\"', '$1$1\\"')`,
      `  Write-Output "TR_LEGACY=$legacy"`,
      `} finally { Remove-Item -LiteralPath $tmpOut -Force -ErrorAction SilentlyContinue }`,
    ].join('\n');
    const r = spawnSync(PS_BIN, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf8', timeout: 45_000 });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const argvLine = r.stdout.split(/\r?\n/).find((l) => l.startsWith('ARGV='));
    assert.ok(argvLine, r.stdout);
    const parsed = JSON.parse(argvLine.slice('ARGV='.length));
    assert.deepEqual(parsed, [
      'C:\\Users\\Ann Example PC\\AppData\\Local\\Kriya\\One\\app\\scripts\\native-start.mjs',
      'C:\\Users\\Ann Example PC\\Kriya\\',
      '--user-data-dir=C:\\Users\\Ann Example PC\\Kriya\\assistant\\ui-profile',
      'C:\\Users\\Ann Example PC\\My Docs:docs:ro',
      'plain',
      'has "quote" inside',
    ]);
    const trLine = r.stdout.split(/\r?\n/).find((l) => l.startsWith('TR='))!;
    assert.ok(trLine.includes('"C:\\Users\\Ann Example PC\\Kriya\\assistant\\kriya-autostart.vbs"'), trLine);
  });

  test('kriya-native.ps1 install + start + supervise + stop succeed when -Data, -AppRoot, and -Share contain spaces (Ann Example PC)', { skip: !PS_BIN && 'no PowerShell here', timeout: 120_000 }, async () => {
    const tmpRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-056-spaces-')));
    const userRoot = path.join(tmpRoot, 'Ann Example PC');
    const dataDir = path.join(userRoot, 'Kriya');
    const appRoot = path.join(userRoot, 'AppData', 'Local', 'Kriya', 'One', 'app');
    const shareDir = path.join(userRoot, 'My Documents');
    const fakeBin = path.join(tmpRoot, 'fake-bin');
    const markerFile = path.join(userRoot, 'started-argv.json');
    const schtasksArgsFile = path.join(userRoot, 'schtasks-args.txt');
    const port = await freePortPair();

    try {
      fs.mkdirSync(path.join(appRoot, 'deploy', 'one'), { recursive: true });
      fs.mkdirSync(path.join(appRoot, 'server'), { recursive: true });
      fs.mkdirSync(path.join(appRoot, 'scripts'), { recursive: true });
      fs.mkdirSync(shareDir, { recursive: true });
      fs.mkdirSync(fakeBin, { recursive: true });

      const ps1Copy = path.join(appRoot, 'deploy', 'one', 'kriya-native.ps1');
      fs.copyFileSync(path.join(REPO, 'deploy', 'one', 'kriya-native.ps1'), ps1Copy);
      fs.writeFileSync(path.join(appRoot, 'server', 'main.ts'), '// stub\n');
      // Minimal native-start.mjs stand-in: records exact process.argv & serves /healthz and /api/one/shutdown
      fs.writeFileSync(
        path.join(appRoot, 'scripts', 'native-start.mjs'),
        `import fs from 'node:fs';
import http from 'node:http';
const args = process.argv.slice(2);
const portIdx = args.indexOf('--port');
const port = portIdx >= 0 ? Number(args[portIdx + 1]) : ${port};
fs.writeFileSync(${JSON.stringify(markerFile)}, JSON.stringify(process.argv));
const srv = http.createServer((req, res) => {
  if (req.url === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, runtime: 'native' }));
    return;
  }
  if (req.url === '/api/one/shutdown' && req.method === 'POST') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    srv.close(() => process.exit(0));
    return;
  }
  res.writeHead(404);
  res.end();
});
srv.listen(port, '127.0.0.1');
setTimeout(() => process.exit(0), 60000).unref();
`,
      );

      if (process.platform !== 'win32') {
        // Fake schtasks.exe that records each argv element on its own line and rejects unexpected tokens (like stray 'Example')
        fs.writeFileSync(
          path.join(fakeBin, 'schtasks.exe'),
          `#!/bin/sh
case "$1" in /Query) exit 1;; /End|/Delete) exit 0;; esac
: > ${JSON.stringify(schtasksArgsFile)}
for a in "$@"; do
  printf '%s\\n' "$a" >> ${JSON.stringify(schtasksArgsFile)}
  if [ "$a" = "Example" ] || [ "$a" = "PC" ]; then
    echo "ERROR: Invalid argument/option - '$a'." >&2
    exit 1
  fi
done
exit 0
`,
          { mode: 0o755 },
        );
      }

      const env: NodeJS.ProcessEnv = {
        ...process.env,
        HTTP_PROXY: '',
        HTTPS_PROXY: '',
        http_proxy: '',
        https_proxy: '',
        ALL_PROXY: '',
        all_proxy: '',
        NO_PROXY: '127.0.0.1,localhost',
        USERPROFILE: userRoot,
        LOCALAPPDATA: path.join(userRoot, 'AppData', 'Local'),
        APPDATA: path.join(userRoot, 'AppData', 'Roaming'),
        KRIYA_NODE_BIN: process.execPath,
        KRIYA_NO_NODE_DOWNLOAD: '1',
        KRIYA_NO_BROWSER_INSTALL: '1',
        ...(process.platform !== 'win32' ? { PATH: `${fakeBin}${path.delimiter}${process.env.PATH}` } : {}),
      };

      const runPs = (args: string[]) => {
        const outFile = path.join(tmpRoot, `ps-out-${Math.random().toString(36).slice(2)}.log`);
        const fd = fs.openSync(outFile, 'w');
        try {
          const r = spawnSync(PS_BIN, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps1Copy, ...args], {
            env,
            stdio: ['ignore', fd, fd],
            timeout: 45_000,
          });
          fs.closeSync(fd);
          const out = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8') : '';
          return { status: r.status, stdout: out, stderr: '' };
        } catch (e) {
          try { fs.closeSync(fd); } catch {}
          throw e;
        }
      };

      const shareSpec = `${shareDir}:My Docs:ro`;
      const instArgs = ['install', '-NoStart', '-Name', 'assistant', '-Data', dataDir, '-AppRoot', appRoot, '-Port', String(port), '-Share', shareSpec];
      if (process.platform === 'win32') instArgs.push('-NoAutoStart');
      const instRes = runPs(instArgs);
      assert.equal(instRes.status, 0, `install failed:\n${instRes.stdout}\n${instRes.stderr}`);

      if (process.platform !== 'win32') {
        const schArgs = fs.readFileSync(schtasksArgsFile, 'utf8').trim().split('\n');
        const trIdx = schArgs.indexOf('/TR');
        assert.ok(trIdx >= 0 && trIdx + 1 < schArgs.length, `expected /TR in schtasks args: ${JSON.stringify(schArgs)}`);
        assert.ok(schArgs[trIdx + 1]!.includes('Ann Example PC'), `/TR must preserve spaces intact: ${schArgs[trIdx + 1]}`);
        const wrapper = path.join(dataDir, 'assistant', 'kriya-autostart.vbs');
        const vbs = fs.readFileSync(wrapper).subarray(2).toString('utf16le');
        assert.ok(vbs.includes(`-Data ""${dataDir}""`), vbs);
        assert.ok(vbs.includes(`-AppRoot ""${appRoot}""`), vbs);
        assert.ok(vbs.includes(`-Share ""${shareSpec}""`), vbs);
      }

      // Now run `start` -> spawns supervisor (`Start-Process powershell/pwsh`) -> spawns `node` (`Start-Process node`)
      const startRes = runPs(['start', '-Name', 'assistant', '-Data', dataDir, '-AppRoot', appRoot, '-Port', String(port)]);
      assert.equal(startRes.status, 0, `start failed:\n${startRes.stdout}\n${startRes.stderr}`);
      assert.ok(fs.existsSync(markerFile), 'supervised native-start.mjs must have run and written marker');
      const startedArgv = JSON.parse(fs.readFileSync(markerFile, 'utf8')) as string[];
      const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
      assert.equal(norm(startedArgv[1]!), norm(path.join(appRoot, 'scripts', 'native-start.mjs')), 'node must receive intact space-containing script path');
      const dataIdx = startedArgv.indexOf('--data');
      assert.equal(norm(startedArgv[dataIdx + 1]!), norm(dataDir), 'node must receive intact space-containing --data path');
      const shareIdx = startedArgv.indexOf('--share');
      assert.equal(norm(startedArgv[shareIdx + 1]!), norm(shareSpec), 'node must receive intact space-containing --share spec');

      const stopRes = runPs(['stop', '-Name', 'assistant', '-Data', dataDir, '-AppRoot', appRoot, '-Port', String(port)]);
      assert.equal(stopRes.status, 0, `stop failed:\n${stopRes.stdout}\n${stopRes.stderr}`);
    } finally {
      try {
        spawnSync(PS_BIN, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(appRoot, 'deploy', 'one', 'kriya-native.ps1'), 'stop', '-Name', 'assistant', '-Data', dataDir, '-AppRoot', appRoot, '-Port', String(port)], {
          stdio: 'ignore',
          timeout: 15_000,
        });
      } catch {}
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });

  test('install-app.ps1 StrictMode: missing uninstall registry key, empty BUILD_ID & missing latest.json version fail cleanly without null-property crashes', { skip: !PS_BIN && 'no PowerShell here', timeout: 60_000 }, async () => {
    const tmpRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-056-strict-')));
    const userRoot = path.join(tmpRoot, 'Ann Example PC');
    const localAppData = path.join(userRoot, 'AppData', 'Local');
    const defaultAppDir = path.join(localAppData, 'Kriya', 'One');
    fs.mkdirSync(path.join(defaultAppDir, 'app'), { recursive: true });
    // 0-byte BUILD_ID triggers ($null).Trim() crash without the BuildOf empty-file guard
    fs.writeFileSync(path.join(defaultAppDir, 'app', 'BUILD_ID'), '');

    const srv = http.createServer((req, res) => {
      if (req.url === '/ch/latest.json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}'); // missing `version` triggers StrictMode property crash without Prop guard
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const port = (srv.address() as net.AddressInfo).port;

    try {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        HTTP_PROXY: '',
        HTTPS_PROXY: '',
        http_proxy: '',
        https_proxy: '',
        ALL_PROXY: '',
        all_proxy: '',
        NO_PROXY: '127.0.0.1,localhost',
        USERPROFILE: userRoot,
        HOME: userRoot,
        LOCALAPPDATA: localAppData,
        KRIYA_NATIVE_OS: 'Windows',
        KRIYA_CHANNEL: `http://127.0.0.1:${port}/ch`,
        KRIYA_UPDATE_CACHE: path.join(localAppData, 'Kriya', 'updates'),
      };
      // Leave KRIYA_APP_DIR unset so Windows PowerShell 5.1 exercises the HKCU uninstall registry key lookup!
      delete env.KRIYA_APP_DIR;

      const r = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
        let stdout = '';
        let stderr = '';
        const child = spawn(
          PS_BIN,
          ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(REPO, 'deploy', 'one', 'install-app.ps1'), '-NoOpen'],
          { env, stdio: ['ignore', 'pipe', 'pipe'] },
        );
        child.stdout!.on('data', (d) => (stdout += d));
        child.stderr!.on('data', (d) => (stderr += d));
        child.on('close', (status) => resolve({ status, stdout, stderr }));
      });
      const combined = `${r.stdout}\n${r.stderr}`;
      assert.notEqual(r.status, 0);
      assert.match(combined, /the release channel has no valid version/, `expected clean manifest error, got:\n${combined}`);
      assert.doesNotMatch(combined, /InstallLocation|cannot be found on this object|null-valued expression/i, `StrictMode null-property crash leaked:\n${combined}`);
    } finally {
      srv.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
});
