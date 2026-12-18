// NAT-WIN2: a fresh (silent) Windows install never started its backend. Evidence from oldwindows (Windows 10 19045,
// Celeron J1900, 3.6 GB RAM, ~1.1 GB free), KriyaOne-Setup-0.4.19 run silently through a kriya-host task:
//   - the Inno post-install step was `install` with runhidden + nowait: Setup exited at once, and the kriya-host task
//     ended with it (its job object is terminated on Close, host/proc_windows.go), taking the hidden install with it;
//   - KriyaOne.exe then gave Kriya one fixed 30 s window (lib.HEALTH_TIMEOUT_MS) and showed "Kriya did not start ·
//     Nothing answered on http://127.0.0.1:8810/. Logs: C:\Users\Admin\Kriya\assistant\logs\server.log" while the
//     PC needed far longer (by hand: healthz ok, but event-loop lag p99 12.1 s); the logs folder stayed empty because
//     neither the shell nor kriya-native.ps1 wrote anything before Node itself ran;
//   - the window was created hidden (show: false) until its first paint, so on that PC nothing showed for a while.
// The shell's start logic (desktop/lib.mjs) runs here for real, against a real HTTP server and real child processes,
// with the oldwindows timings; kriya-native.ps1 and the .iss are checked statically (no PowerShell / Inno on Linux).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lib = await import(pathToFileURL(path.join(REPO, 'desktop', 'lib.mjs')).href);
const read = (...p: string[]) => fs.readFileSync(path.join(REPO, ...p), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-nat-win2-'));
after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

// Real text captured on oldwindows (/shared/host-jobs/oldwindows-kriya-probe/start-out.txt and screen-1135.png).
const OLDWIN_START_OUT = 'Kriya One Native "assistant" is running: http://127.0.0.1:8810 (canvas http://127.0.0.1:8910)';
const OLDWIN_DIALOG = 'Nothing answered on http://127.0.0.1:8810/. Logs: C:\\Users\\Admin\\Kriya\\assistant\\logs\\server.log';

/** A fake clock: sleep() advances it, and `at(ms)` reports the world at that time. */
function clock() {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => void (t += ms), get t() { return t; } };
}

/** The oldwindows start, second by second: powershell, supervisor, Node, and healthz only at 150 s. */
function oldwindowsWorld(c: { now: () => number }, { healthyAt = 150_000 } = {}) {
  const s = () => c.now();
  return {
    startState: () => (s() < 40_000 ? { running: true } : { running: false, code: 0, out: 'Kriya One Native "assistant" is starting (supervisor pid 4120): http://127.0.0.1:8810' }),
    signs: () => ({ supervisor: s() >= 20_000, server: s() >= 45_000, logBytes: s() >= 45_000 ? Math.floor((s() - 45_000) / 7000) * 120 : 0 }),
    healthyImpl: async () => s() >= healthyAt,
  };
}

describe('NAT-WIN2 shell: waitForBackend waits as long as the start shows signs of life', () => {
  test('the oldwindows start (healthz at 150 s) succeeds; the old fixed 30 s wait gave up 120 s early', async () => {
    const c = clock();
    const w = oldwindowsWorld(c);
    const shown: string[] = [];
    const logged: string[] = [];
    const res = await lib.waitForBackend({
      base: 'http://127.0.0.1:8810/',
      ...w,
      now: c.now,
      sleep: c.sleep,
      onProgress: (ms: number, info: unknown) => {
        const p = lib.startProgress(ms, info);
        shown.push(`${p.status}|${p.detail}`);
      },
      log: (l: string) => logged.push(l),
    });
    assert.equal(res.ok, true);
    assert.ok(c.t >= 150_000 && c.t > lib.HEALTH_TIMEOUT_MS * 4, `waited ${c.t} ms`);
    // the splash: plain at first, then the slow-PC hint with what is happening and for how long
    assert.equal(shown[0], 'Starting Kriya…|');
    assert.ok(shown.includes(`${lib.SLOW_START_TEXT}|Starting Kriya’s server · 0:30`), shown.slice(25, 35).join('\n'));
    assert.ok(shown.includes(`${lib.SLOW_START_TEXT}|Kriya is loading · 2:00`));
    assert.equal(lib.SLOW_START_TEXT, 'Starting Kriya… (first start can take a minute on this PC)');
    // shell.log gets each change, not one line a second
    assert.ok(logged.length < 40, `${logged.length} lines`);
    assert.match(logged[0], /^waiting 0 s: start command running, supervisor down, server down, logs 0 B$/);
    assert.match(logged.at(-1)!, /^healthz answered after 150 s$/);
  });

  test('a start command that fails, with nothing running, fails at once with its output', async () => {
    const c = clock();
    const out = 'kriya-native: Node.js >= 24 is required (auto-download disabled via KRIYA_NO_NODE_DOWNLOAD=1)\n';
    const res = await lib.waitForBackend({
      base: 'http://127.0.0.1:8810/',
      startState: () => (c.now() < 6000 ? { running: true } : { running: false, code: 1, out }),
      signs: () => ({}),
      healthyImpl: async () => false,
      now: c.now,
      sleep: c.sleep,
    });
    assert.equal(res.reason, 'start-failed');
    assert.equal(res.code, 1);
    assert.ok(c.t <= 7000);
    const detail = lib.startFailureDetail(res, { base: 'http://127.0.0.1:8810/', logsDir: 'C:\\Users\\Admin\\Kriya\\assistant\\logs', sep: '\\' });
    assert.match(detail, /^The start command ended with code 1\.\n\nkriya-native: Node\.js >= 24 is required/);
    assert.ok(detail.endsWith('Nothing answered on http://127.0.0.1:8810/. Logs: C:\\Users\\Admin\\Kriya\\assistant\\logs\\shell.log and C:\\Users\\Admin\\Kriya\\assistant\\logs\\server.log'), detail);
    // the old dialog pointed only at server.log, which nobody had written
    assert.ok(!detail.includes(OLDWIN_DIALOG));
  });

  test('a start that "succeeds" but leaves nothing running (supervisor killed with its job) fails after deadMs, not never', async () => {
    const c = clock();
    const res = await lib.waitForBackend({
      base: 'http://127.0.0.1:8810/',
      startState: () => ({ running: false, code: 0, out: OLDWIN_START_OUT }),
      signs: () => ({ supervisor: c.now() < 5000 }),
      healthyImpl: async () => false,
      now: c.now,
      sleep: c.sleep,
    });
    assert.equal(res.reason, 'nothing-running');
    assert.ok(c.t >= 5000 + lib.START_LIMITS.deadMs - 1000 && c.t <= 5000 + lib.START_LIMITS.deadMs + 1000, `${c.t}`);
    assert.match(lib.startFailureDetail(res, { base: 'http://127.0.0.1:8810/', logsDir: '/l' }), /^The start ended, but no Kriya process is running\./);
  });

  test('a server that is up but changes nothing for stallMs stalls; the cap ends a start that keeps changing', async () => {
    const c = clock();
    const stalled = await lib.waitForBackend({ base: 'x', signs: () => ({ server: true, logBytes: 10 }), healthyImpl: async () => false, now: c.now, sleep: c.sleep });
    assert.equal(stalled.reason, 'stalled');
    assert.ok(Math.abs(c.t - lib.START_LIMITS.stallMs) <= 1000);
    const c2 = clock();
    const capped = await lib.waitForBackend({ base: 'x', signs: () => ({ server: true, logBytes: c2.now() }), healthyImpl: async () => false, now: c2.now, sleep: c2.sleep });
    assert.equal(capped.reason, 'timeout');
    assert.ok(c2.t >= lib.START_LIMITS.capMs);
  });

  test('switching to Remote (or a newer boot) stops the wait', async () => {
    const c = clock();
    const res = await lib.waitForBackend({ base: 'x', startState: () => ({ running: true }), healthyImpl: async () => false, now: c.now, sleep: c.sleep, shouldStop: () => c.now() >= 9000 });
    assert.deepEqual(res, { ok: false, reason: 'stopped' });
  });

  test('for real: a start command that launches a slow server (pid files, a growing log, healthz after it) is waited for', async () => {
    const inst = path.join(tmpRoot, 'assistant');
    fs.mkdirSync(path.join(inst, 'logs'), { recursive: true });
    const probe = http.createServer().listen(0, '127.0.0.1');
    await new Promise((r) => probe.once('listening', r));
    const port = (probe.address() as net.AddressInfo).port;
    await new Promise((r) => probe.close(r));
    // The "supervisor": writes its pid, logs, then (after 1.5 s, the slow part) serves /healthz. The start command
    // launches it detached and exits 0 at once, like `kriya-native.ps1 start -NoWait`.
    const server = `
      const fs = require('fs'), http = require('http'), path = require('path');
      const inst = ${JSON.stringify(inst)};
      fs.writeFileSync(path.join(inst, 'kriya-supervisor.pid'), process.pid + '\\r\\n');
      fs.writeFileSync(path.join(inst, 'kriya-native.pid'), process.pid + '\\r\\n');
      let n = 0; const t = setInterval(() => fs.appendFileSync(path.join(inst, 'logs', 'server.log'), 'boot ' + (++n) + '\\n'), 200);
      setTimeout(() => { clearInterval(t); http.createServer((q, s) => { s.writeHead(q.url === '/healthz' ? 200 : 404); s.end('{"ok":true}'); }).listen(${port}, '127.0.0.1'); }, 1500);
      setTimeout(() => process.exit(0), 8000);`;
    const starter = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(server)}], { detached: true, stdio: 'ignore' }).unref(); console.log('starting');`;
    const state: { running: boolean; code?: number | null; out: string } = { running: true, out: '' };
    const child = spawn(process.execPath, ['-e', starter], { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => (state.out += d));
    child.on('exit', (code) => Object.assign(state, { running: false, code }));
    const log = lib.shellLogger(path.join(inst, 'logs', 'shell.log'));
    const res = await lib.waitForBackend({
      base: `http://127.0.0.1:${port}/`,
      startState: () => state,
      signs: () => lib.backendSigns(inst),
      log,
      limits: { ...lib.START_LIMITS, intervalMs: 100, deadMs: 3000 },
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    const shellLog = fs.readFileSync(path.join(inst, 'logs', 'shell.log'), 'utf8');
    assert.match(shellLog, /^\d{4}-\d\d-\d\dT[\d:.]+Z waiting 0 s: start command /m);
    assert.match(shellLog, /supervisor up, server up, logs \d+ B/);
    assert.match(shellLog, /Z healthz answered after \d+ s\n$/);
  });
});

describe('NAT-WIN2 shell: shell.log, signs of life, the command it runs', () => {
  test('shellLogger: timestamped lines (CR stripped, multi-line output prefixed), one rotated copy, never throws', () => {
    const f = path.join(tmpRoot, 'log', 'logs', 'shell.log');
    const log = lib.shellLogger(f, { maxBytes: 100, now: () => new Date('2026-12-12T06:06:00.000Z') });
    log(`[start] ${OLDWIN_START_OUT}\r\nsecond line\r\n`);
    assert.equal(fs.readFileSync(f, 'utf8'), `2026-12-12T06:06:00.000Z [start] ${OLDWIN_START_OUT}\n2026-12-12T06:06:00.000Z second line\n`);
    log('x'.repeat(50));
    assert.ok(fs.existsSync(`${f}.1`), 'rotated past maxBytes');
    assert.equal(fs.readFileSync(f, 'utf8'), `2026-12-12T06:06:00.000Z ${'x'.repeat(50)}\n`);
    lib.shellLogger(path.join(f, 'not-a-dir', 'x.log'))('no throw');
  });

  test('backendSigns: live pids from kriya-supervisor.pid / kriya-native.pid (CRLF, as the .ps1 writes them), log sizes', () => {
    const inst = path.join(tmpRoot, 'signs');
    fs.mkdirSync(path.join(inst, 'logs'), { recursive: true });
    assert.deepEqual(lib.backendSigns(inst), { supervisor: false, server: false, serverAgeMs: 0, logBytes: 0 });
    fs.writeFileSync(path.join(inst, 'kriya-supervisor.pid'), `${process.pid}\r\n`);
    fs.writeFileSync(path.join(inst, 'kriya-native.pid'), '2147483646\r\n');
    fs.writeFileSync(path.join(inst, 'logs', 'server.log'), 'abc');
    fs.writeFileSync(path.join(inst, 'logs', 'server.err.log'), 'kriya: optional tmux not found\n');
    assert.deepEqual(lib.backendSigns(inst), { supervisor: true, server: false, serverAgeMs: 0, logBytes: 3 + 31 });
    assert.equal(lib.pidAlive(0), false);
    assert.equal(lib.pidAlive(process.pid), true);
  });

  test('Windows: start -NoWait (the shell waits itself), install -NoAutoStart -NoWait on a first start, the full powershell.exe path', () => {
    const inst = { name: 'assistant', dataDir: 'C:\\Users\\Admin\\Kriya' };
    const node = { bin: 'n', env: {} };
    const root = 'C:\\Users\\Admin\\AppData\\Local\\Kriya\\One\\app';
    const env = { SystemRoot: 'C:\\WINDOWS' };
    const [file, args] = lib.backendCommand('start', { platform: 'win32', appRoot: root, inst, port: null, node, hasEnvFile: true, env });
    assert.equal(file, 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    const f = args.indexOf('-File');
    assert.deepEqual(args.slice(f + 1, f + 4), [`${root}\\deploy\\one\\kriya-native.ps1`, 'start', '-NoWait']);
    assert.deepEqual(args.slice(0, f), ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass']);
    const [, first] = lib.backendCommand('start', { platform: 'win32', appRoot: root, inst, port: null, node, hasEnvFile: false, env });
    assert.deepEqual(first.slice(f + 2, f + 5), ['install', '-NoAutoStart', '-NoWait']);
    const [, restart] = lib.backendCommand('restart', { platform: 'win32', appRoot: root, inst, port: null, node, env });
    assert.deepEqual(restart.slice(f + 2, f + 4), ['restart', '-NoWait']);
    const [, stop] = lib.backendCommand('stop', { platform: 'win32', appRoot: root, inst, port: null, node, env });
    assert.equal(stop[f + 3], '-Name', 'stop waits for itself');
    assert.equal(lib.backendCommand('start', { platform: 'win32', appRoot: root, inst, port: null, node, env: {} })[0], 'powershell.exe');
  });
});

describe('NAT-WIN2 desktop/main.mjs: the window shows at once, every start is logged, the dialog names shell.log', () => {
  const main = read('desktop', 'main.mjs');
  test('window: show: true at creation (no ready-to-show gate), the splash first; the dialog brings it forward', () => {
    // NAT-UPG3: shown at once, except a relaunch after an update of a shell that was in the tray only.
    assert.match(main, /new BrowserWindow\(\{[\s\S]*?\n\s+show: !\(lib\.startHidden\(\) && tray\),/);
    assert.doesNotMatch(main, /show: false/);
    assert.doesNotMatch(main, /ready-to-show/);
    const boot = main.slice(main.indexOf('async function bootLocal'), main.indexOf('async function bootRemote'));
    assert.ok(boot.indexOf('loadFile(SPLASH_FILE') < boot.indexOf('ensureBackend(seq)'));
    assert.ok(boot.indexOf('showMain();') < boot.indexOf('dialog.showMessageBox'));
  });

  test('ensureBackend: no fixed health timeout after the start; waitForBackend with the instance\'s signs and splash progress', () => {
    const fn = main.slice(main.indexOf('async function ensureBackend('), main.indexOf('\nfunction setSplash'));
    assert.doesNotMatch(fn, /HEALTH_TIMEOUT_MS/);
    assert.match(fn, /lib\.waitForBackend\(\{/);
    assert.match(fn, /signs: \(\) => lib\.backendSigns\(inst\.instDir\)/);
    assert.match(fn, /lib\.startProgress\(ms, info\)/);
    assert.match(fn, /runTracked\(action, \{ timeoutMs: 10 \* 60_000 \}\)/);
    assert.match(main, /window\.setStatus && window\.setStatus\(\$\{JSON\.stringify\(String\(text\)\)\}, \$\{JSON\.stringify\(String\(detail\)\)\}\)/);
    const restart = main.slice(main.indexOf('async function restartBackend'), main.indexOf('async function quitCompletely'));
    assert.match(restart, /ensureBackend\(seq, \{ action: 'restart' \}\)/);
    assert.doesNotMatch(restart, /HEALTH_TIMEOUT_MS/);
  });

  test('shell.log: the command line, cwd, output, exit and the dialog text are written; the dialog points at shell.log and server.log', () => {
    assert.match(main, /lib\.shellLogger\(path\.join\(logsDir, 'shell\.log'\)\)/);
    const run = main.slice(main.indexOf('function run('), main.indexOf('function runTracked'));
    assert.match(run, /slog\(`run \$\{action\}: \$\{file\} \$\{args\.join\(' '\)\} \(cwd \$\{cwd\}\)`\)/);
    assert.match(run, /slog\(`\[\$\{action\}\] \$\{String\(d\)\}`\)/);
    assert.match(run, /spawn failed/);
    assert.match(run, /cwd, env:/, 'NAT-UPG1: the start still runs from stableDir(), never the app folder');
    const boot = main.slice(main.indexOf('async function bootLocal'), main.indexOf('async function bootRemote'));
    assert.match(boot, /detail = lib\.startFailureDetail\(lastFailure, \{ base: ports\.base, logsDir \}\)/);
    assert.match(boot, /slog\(`dialog: Kriya did not start/);
    assert.ok(!boot.includes("'server.log')}`"), 'no dialog naming only server.log');
  });

  test('splash.html: setStatus(text, detail) fills a second line', () => {
    const html = read('desktop', 'splash.html');
    assert.match(html, /<p id="detail"><\/p>/);
    assert.match(html, /window\.setStatus = \(t, d = ''\) => \{/);
  });
});

describe('NAT-WIN2 kriya-native.ps1: logged, -NoWait / -NoStart, no stale pid, no second supervisor', () => {
  const ps = read('deploy', 'one', 'kriya-native.ps1');
  const block = (name: string, next: string) => ps.slice(ps.indexOf(`    '${name}' {`), ps.indexOf(`    '${next}' {`));
  test('every lifecycle command is logged to logs\\kriya-native.log, failures included', () => {
    assert.match(ps, /\[switch\]\$NoStart,\n\s+\[switch\]\$NoWait,/);
    assert.match(ps, /function Write-KriyaNativeLog\(\[string\]\$t\)/);
    assert.match(ps, /\$script:KriyaNativeLog = Join-Path \$instDir 'logs\\kriya-native\.log'/);
    assert.match(ps, /if \(\$Command -in @\('install', 'start', 'supervise', 'stop', 'restart', 'recover', 'uninstall'\)\)/);
    for (const fn of ['Say', 'Note', 'Warn']) assert.match(ps, new RegExp(`function ${fn}\\(\\[string\\]\\$t\\) \\{[^\\n]*Write-KriyaNativeLog`));
    assert.match(ps, /\[Console\]::Error\.WriteLine\(\$_\.Exception\.Message\)\n\s+Write-KriyaNativeLog "failed: /);
    const sup = block('supervise', 'start');
    assert.match(sup, /Write-KriyaNativeLog "supervisor: started node/);
    assert.match(sup, /Write-KriyaNativeLog "supervisor: node \(pid \$\(\$proc\.Id\)\) exited with code \$code/);
    // NAT-UPG1 kept: Node runs from the instance folder
    assert.match(sup, /Start-Process -FilePath \$nodeBin -ArgumentList \$nodeArgs -WorkingDirectory \$instDir/);
    assert.match(block('uninstall', 'zzz') || ps.slice(ps.indexOf("'uninstall' {")), /\$script:KriyaNativeLog = '' # the log lives in the folder about to go/);
  });

  test('start: a stale pid (reused by another program) is not "already running"; a live supervisor is "already starting"; -NoWait returns', () => {
    assert.match(ps, /\$kinds = @\('node', 'powershell', 'pwsh', 'kriya-win-guard'\)\n\s*if \(\$proc\.ProcessName -in \$kinds\) \{ return \$proc \}/);
    assert.match(ps, /function Test-KriyaSupervisorProcess\(\$proc\)/);
    // 0.5.7 NAT-SHALT1: the supervisor also runs as an extensionless kriya-native (a .ps1 blocked by policy).
    assert.match(ps, /\(\$cl -like '\*kriya-native\*' -or \(\$selfLeaf -and \$cl -like "\*\$selfLeaf\*"\)\) -and \$cl -like '\* supervise \*'/);
    const start = block('start', 'stop');
    const already = start.indexOf('is already running');
    const starting = start.indexOf('Test-KriyaSupervisorProcess $startingSup');
    const launch = start.indexOf('Start-Process -FilePath $psBin');
    const noWait = start.indexOf('if ($NoWait) {\n');
    const wait = start.indexOf('$hz = Wait-KriyaHealthz');
    assert.ok(already > 0 && starting > already && launch > starting && noWait > launch && wait > noWait, 'order: running? starting? launch, -NoWait return, else wait');
    assert.match(start, /Start-Process -FilePath \$psBin -ArgumentList \$supArgs -WorkingDirectory \$instDir/);
  });

  test('install -NoStart writes the instance and auto-start, then returns before any start', () => {
    const inst = block('install', 'uninstall');
    assert.ok(inst.indexOf('Save-NativeEnvFile') < inst.indexOf('if ($NoStart) {'));
    assert.ok(inst.indexOf('Install-KriyaNativeAutoStart') < inst.indexOf('if ($NoStart) {'));
    assert.ok(inst.indexOf('if ($NoStart) {') < inst.indexOf("$Command = 'start'"));
    assert.match(inst, /Write-KriyaNativeLog "install: auto-start \$mode"/);
  });

  test('the file keeps its BOM and CRLF line ends (Windows PowerShell 5.1 reads a BOM-less file as ANSI)', () => {
    const raw = fs.readFileSync(path.join(REPO, 'deploy', 'one', 'kriya-native.ps1'));
    assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    const text = raw.toString('utf8');
    assert.equal(text.split('\r\n').length, text.split('\n').length);
  });
});

describe('NAT-WIN2 kriya-one-native.iss: the install step is waited for; the start never depends on it', () => {
  const iss = read('deploy', 'one', 'windows', 'kriya-one-native.iss');
  const runSec = iss.slice(iss.indexOf('[Run]'), iss.indexOf('[UninstallRun]'));
  const lines = runSec.split('\n').filter((l) => l.startsWith('Filename:'));
  test('[Run]: install -NoStart (waituntilterminated, both auto-start choices), then start -NoWait (nowait), then the app', () => {
    assert.equal(lines.length, 5);
    assert.match(lines[0], /kriya-native\.ps1"" install -NoStart -AppRoot ""\{app\}\\app"""; WorkingDir: "\{%USERPROFILE\}";.*Flags: runhidden waituntilterminated; Tasks: autostart$/);
    assert.match(lines[1], /kriya-native\.ps1"" install -NoAutoStart -NoStart -AppRoot .*Flags: runhidden waituntilterminated; Tasks: not autostart$/);
    assert.match(lines[2], /kriya-native\.ps1"" start -NoWait -AppRoot .*Flags: runhidden nowait\r?$/);
    assert.match(lines[3], /KriyaOne\.exe"; WorkingDir: "\{app\}\\shell"; Description: "Open Kriya One"; Flags: postinstall skipifsilent nowait$/);
    // NAT-INST1: a silent Setup over an open Kriya One (closed in PrepareToInstall) opens the new one again.
    assert.match(lines[4], /KriyaOne\.exe"; WorkingDir: "\{app\}\\shell"; Flags: nowait; Check: ReopenShell$/);
    for (const l of lines.slice(0, 3)) assert.match(l, /-NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File/);
    assert.ok(!lines.slice(0, 2).some((l) => /nowait/.test(l)), 'the install step is never fire-and-forget');
  });

  test('[Code] PrepareToInstall: an upgrade stops the old Kriya (waited) before its files are replaced', () => {
    const code = iss.slice(iss.indexOf('[Code]'));
    assert.match(code, /function PrepareToInstall\(var NeedsRestart: Boolean\): String;/);
    assert.match(code, /Result := '';/, 'never blocks Setup');
    assert.match(code, /if FileExists\(Ps1\) then\n\s+Exec\(ExpandConstant\('\{sys\}\\WindowsPowerShell\\v1\.0\\powershell\.exe'\),/);
    assert.match(code, /'" stop -AppRoot "'/);
    assert.match(code, /ExpandConstant\('\{tmp\}'\), SW_HIDE, ewWaitUntilTerminated, ResultCode\);/);
    // NAT-INST1: this user's Kriya One window (it hides in the tray) is closed first, and remembered for ReopenShell.
    assert.match(code, /ShellWasOpen := Exec\(ExpandConstant\('\{cmd\}'\), '\/C tasklist \/NH \/FI "IMAGENAME eq KriyaOne\.exe" \/FI "USERNAME eq '/);
    assert.match(code, /if ShellWasOpen then\n\s+Exec\(ExpandConstant\('\{sys\}\\taskkill\.exe'\), '\/F \/T \/IM KriyaOne\.exe/);
    assert.match(code, /Result := ShellWasOpen and WizardSilent\(\);/);
  });
});

// ---------------------------------------------------------------- kriya-native.ps1 for real, under PowerShell 7 (pwsh)
const PWSH = [process.env.PWSH, path.join(os.homedir(), '.cache', 'kriya-formal', 'pwsh', 'pwsh'), ...(process.env.PATH ?? '').split(path.delimiter).map((d) => path.join(d, 'pwsh'))].find((p) => p && fs.existsSync(p)) ?? '';

describe('NAT-WIN2 kriya-native.ps1 run for real (pwsh)', { skip: !PWSH ? 'no PowerShell (pwsh) here' : false }, () => {
  const ps1 = path.join(REPO, 'deploy', 'one', 'kriya-native.ps1');
  const runPs = (args: string[], env: NodeJS.ProcessEnv = {}) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      let out = '';
      const p = spawn(PWSH, ['-NoProfile', '-NonInteractive', '-File', ps1, ...args], { env: { ...process.env, KRIYA_NO_NODE_DOWNLOAD: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (out += d));
      p.on('close', (code) => resolve({ code, out }));
    });

  test('install -NoAutoStart -NoStart writes kriya-one.env, logs to kriya-native.log, starts nothing', { timeout: 120_000 }, async () => {
    const data = path.join(tmpRoot, 'ps-install');
    const r = await runPs(['install', '-NoAutoStart', '-NoStart', '-Name', 'assistant', '-Data', data, '-AppRoot', REPO, '-Port', '18810']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /is installed in .* \(not started: Kriya One starts it when it opens\)/);
    const inst = path.join(data, 'assistant');
    assert.match(fs.readFileSync(path.join(inst, 'kriya-one.env'), 'utf8'), /^KRIYA_ONE_PORT=18810\r$/m);
    assert.ok(!fs.existsSync(path.join(inst, 'kriya-supervisor.pid')), 'no supervisor launched');
    const log = fs.readFileSync(path.join(inst, 'logs', 'kriya-native.log'), 'utf8');
    assert.match(log, /^\d{4}-\d\d-\d\dT[\d:.]+Z \[\d+\] kriya-native\.ps1 install -Name assistant -Data .* -NoAutoStart -NoStart \(user /m);
    // the 0.4.19 install died here: $null.Count under StrictMode, after logs\ was made, before kriya-one.env
    assert.doesNotMatch(log, /failed: The property 'Count' cannot be found/);
    assert.match(log, /\] Kriya One Native "assistant" is installed in /);
    assert.ok(log.split('\r\n').length >= 3 && !/\n(?<!\r\n)/.test(log.replace(/\r\n/g, '')), 'CRLF lines');
  });

  test('regression: the 0.4.19 (803b0a7) install dies on $null.Count before kriya-one.env, leaving only an empty logs folder', { timeout: 120_000 }, async (t) => {
    const old = spawnSync('git', ['-C', REPO, 'show', '803b0a7:deploy/one/kriya-native.ps1'], { encoding: 'utf8' });
    if (old.status !== 0) return t.skip('base commit not in this checkout');
    const oldPs1 = path.join(tmpRoot, 'kriya-native-0.4.19.ps1');
    fs.writeFileSync(oldPs1, old.stdout);
    const data = path.join(tmpRoot, 'ps-old');
    const r = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', oldPs1, 'install', '-NoAutoStart', '-Name', 'assistant', '-Data', data, '-AppRoot', REPO], { encoding: 'utf8', env: { ...process.env, KRIYA_NO_NODE_DOWNLOAD: '1' }, timeout: 90_000 });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /The property 'Count' cannot be found on this object/);
    const inst = path.join(data, 'assistant');
    assert.deepEqual(fs.readdirSync(path.join(inst, 'logs')), [], 'the oldwindows picture: logs\\ exists and is empty');
    assert.ok(!fs.existsSync(path.join(inst, 'kriya-one.env')), 'no kriya-one.env, so the app runs install again, and it dies the same way');
  });

  test('a start that fails before Node runs is logged (the oldwindows logs folder stayed empty)', { timeout: 120_000 }, async () => {
    const data = path.join(tmpRoot, 'ps-fail');
    // No Node anywhere and downloads off: the start dies before any supervisor or server.log exists.
    const r = await runPs(['start', '-NoWait', '-Name', 'assistant', '-Data', data, '-AppRoot', REPO], { PATH: path.dirname(PWSH) });
    assert.equal(r.code, 1, r.out);
    assert.ok(!fs.existsSync(path.join(data, 'assistant', 'logs', 'server.log')));
    const log = fs.readFileSync(path.join(data, 'assistant', 'logs', 'kriya-native.log'), 'utf8');
    assert.match(log, /kriya-native\.ps1 start -Name assistant .* -NoWait \(user /);
    assert.match(log, /\] failed: kriya-native: Node\.js >= 24 is required \(auto-download disabled via KRIYA_NO_NODE_DOWNLOAD=1\) /);
  });

  test('a stale pid file naming another program is not "already running"; one naming Kriya\'s Node is', { timeout: 120_000 }, async () => {
    const data = path.join(tmpRoot, 'ps-stale');
    const inst = path.join(data, 'assistant');
    fs.mkdirSync(inst, { recursive: true });
    const stranger = spawn('sleep', ['60'], { stdio: 'ignore' }); // the pid Windows gave to something else
    // Kriya's own kinds: node.exe on Windows (Node 24 calls itself "MainThread" on Linux), powershell / pwsh
    const kriyaNode = spawn(PWSH, ['-NoProfile', '-Command', 'Start-Sleep 60'], { stdio: 'ignore' });
    // NAT-HANG1: pwsh launches the supervisor here too now: its "node" only says it ran (never a real server on 8810).
    const fakeNode = path.join(tmpRoot, 'fake-node-stale.sh');
    fs.writeFileSync(fakeNode, '#!/bin/sh\nif [ "$1" = "-v" ]; then echo v24.11.0; fi\nexit 0\n', { mode: 0o755 });
    try {
      fs.writeFileSync(path.join(inst, 'kriya-native.pid'), `${stranger.pid}\r\n`);
      const r = await runPs(['start', '-NoWait', '-Name', 'assistant', '-Data', data, '-AppRoot', REPO, '-Port', '18899'], { KRIYA_NODE_BIN: fakeNode });
      assert.doesNotMatch(r.out, /already running/, 'went on to launch a supervisor');
      fs.writeFileSync(path.join(inst, 'kriya-native.pid'), `${kriyaNode.pid}\r\n`);
      const r2 = await runPs(['start', '-NoWait', '-Name', 'assistant', '-Data', data, '-AppRoot', REPO, '-Port', '18899'], { KRIYA_NODE_BIN: fakeNode });
      assert.equal(r2.code, 0, r2.out);
      assert.match(r2.out, new RegExp(`kriya-one \\(assistant\\) is already running \\(pid ${kriyaNode.pid}\\)`));
    } finally {
      stranger.kill();
      kriyaNode.kill();
    }
  });
});
