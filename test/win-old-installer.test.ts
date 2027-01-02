// An update while the window of an older installer is still open (2 Jan 2027, Windows 11). Up to 0.5.15 the installer used
// Start-Process -Wait, which waits for Kriya itself: when the next Setup stopped Kriya, the old installer woke, opened
// Kriya again in the middle of the update and removed the safety copy. And a version put back after a failed update was
// started on a wrong data folder; what then ran kept node.exe in use, so the next run failed too.
// Real PowerShell 7 with real processes here; Setup, Kriya and its window are stand-ins.
import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { tmpDir } from './harness.ts';

const ONE = path.resolve(import.meta.dirname, '..', 'deploy', 'one');
const SCRIPT = path.join(ONE, 'install-app.ps1');
const PWSH = [process.env.PWSH, path.join(os.homedir(), '.cache', 'kriya-formal', 'pwsh', 'pwsh'), '/usr/bin/pwsh'].find((p) => p && fs.existsSync(p));
const src = fs.readFileSync(SCRIPT, 'utf8').replaceAll('\r\n', '\n');
const iss = fs.readFileSync(path.join(ONE, 'windows', 'kriya-one-native.iss'), 'utf8').replaceAll('\r\n', '\n');
const fn = (name: string) => src.match(new RegExp(`^function ${name}\\b[\\s\\S]*?^\\}`, 'm'))?.[0] ?? `function ${name} { throw 'there is no ${name}' }`;
const kids = new Set<ChildProcess>();
after(() => kids.forEach((k) => k.kill('SIGKILL')));
const wait = async (ok: () => boolean, what: string, ms = 15_000) => {
  for (const t0 = Date.now(); !ok(); await new Promise((r) => setTimeout(r, 50))) assert.ok(Date.now() - t0 < ms, what);
};
const alive = (c: ChildProcess) => c.exitCode === null && c.signalCode === null;

function pc(name: string) {
  const dir = tmpDir(`win-old-${name}-`);
  const [app, cache, inst] = [path.join(dir, 'One'), path.join(dir, 'updates'), path.join(dir, 'Kriya', 'assistant')];
  for (const d of ['app/server', 'shell', 'runtime/node', 'bin']) fs.mkdirSync(path.join(app, d), { recursive: true });
  fs.mkdirSync(cache);
  fs.mkdirSync(inst, { recursive: true });
  fs.writeFileSync(path.join(app, 'app', 'BUILD_ID'), '0.5.14+old');
  const env = { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, LOCALAPPDATA: dir, KRIYA_NATIVE_OS: 'Windows', KRIYA_UPDATE_CACHE: cache, KRIYA_APP_DIR: app };
  const step = (what: string, setup = '') =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => // (not spawnSync: an ended child would stay a zombie)
      execFile(PWSH!, ['-NoProfile', '-NonInteractive', '-File', SCRIPT, '-SetupStep', what, '-App', app, '-SetupExe', setup], { env, timeout: 60_000 }, (e, stdout, stderr) => resolve({ status: e ? (typeof e.code === 'number' ? e.code : null) : 0, stdout, stderr })));
  /** An installer's PowerShell with its folder .run-<pid>, as install-app.ps1 makes it; `then` runs once Kriya has ended. */
  const installer = async (kriya: ChildProcess | null, { now = false, setup = true, then = '' } = {}) => {
    const ps1 = path.join(dir, `old-${Math.random()}.ps1`);
    fs.writeFileSync(ps1, `$t = Join-Path '${cache}' ".run-$PID"; $null = New-Item -ItemType Directory $t
${setup ? "Set-Content (Join-Path $t 'KriyaOne-Setup-0.5.14-x64-unsigned.exe') x" : ''}
${now ? "Set-Content (Join-Path $t 'waits-for-setup-only') ''" : ''}
Set-Content (Join-Path $t 'ready') 1
while (${kriya ? `Get-Process -Id ${kriya.pid} -ErrorAction SilentlyContinue | Where-Object { -not $_.HasExited }` : '$true'}) { Start-Sleep -Milliseconds 100 }
${then}`);
    const c = spawn(PWSH!, ['-NoProfile', '-NonInteractive', '-File', ps1], { stdio: 'ignore' });
    kids.add(c);
    const run = path.join(cache, `.run-${c.pid}`);
    await wait(() => fs.existsSync(path.join(run, 'ready')), 'the old installer waits');
    return { c, run };
  };
  const program = (file: string) => {
    fs.copyFileSync('/bin/sleep', path.join(app, file));
    fs.chmodSync(path.join(app, file), 0o755);
    const c = spawn(path.join(app, file), ['300'], { stdio: 'ignore' });
    kids.add(c);
    return c;
  };
  return { dir, app, cache, inst, env, step, installer, program };
}

describe('an older installer that still waits', { skip: (!PWSH && 'no pwsh') || (process.platform === 'win32' && 'its stand-ins are for Linux and macOS') }, () => {
  test('is ended before Kriya is stopped: it neither opens Kriya again nor removes the safety copy', async () => {
    const m = pc('wakes');
    const keep = `${m.app}.rollback`;
    fs.mkdirSync(keep);
    const kriya = m.program('runtime/node/node.exe');
    const old = await m.installer(kriya, { then: `Set-Content '${m.dir}/opened-again' 1; Remove-Item -Recurse -Force '${keep}'` });
    const r = await m.step('windows');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    await wait(() => !alive(old.c), 'the old installer is gone');
    assert.ok(alive(kriya), 'Kriya itself goes on until Setup stops it');
    assert.ok(!fs.existsSync(old.run), 'its download went too');
    kriya.kill('SIGKILL');
    await new Promise((res) => setTimeout(res, 1500));
    assert.ok(!fs.existsSync(path.join(m.dir, 'opened-again')));
    assert.ok(fs.existsSync(keep), 'the safety copy stays');
  });

  test('the installer that started this Setup is left alone (the Update button of an older Kriya)', async () => {
    const m = pc('mine');
    const [mine, other] = [await m.installer(null), await m.installer(null)];
    const r = await m.step('windows', path.join(mine.run, 'KriyaOne-Setup-0.5.14-x64-unsigned.exe'));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    await wait(() => !alive(other.c), 'the other one is gone');
    assert.ok(alive(mine.c));
  });

  test('an installer that is at work is not cut off: this one stops and says so', async () => {
    for (const how of [{ now: true }, { setup: false }]) {
      const m = pc('busy');
      const other = await m.installer(null, how);
      const r = await m.step('windows');
      assert.equal(r.status, 42, r.stdout + r.stderr);
      assert.match(r.stdout + r.stderr, new RegExp(`process ${other.c.pid}`));
      assert.ok(alive(other.c));
    }
  });

  test('a folder left by an installer that is long gone names nobody: a PowerShell with its number is not touched', async () => {
    const m = pc('reused');
    const c = spawn(PWSH!, ['-NoProfile', '-NonInteractive', '-Command', 'Start-Sleep 300'], { stdio: 'ignore' });
    kids.add(c);
    const run = path.join(m.cache, `.run-${c.pid}`);
    fs.mkdirSync(run);
    fs.writeFileSync(path.join(run, 'KriyaOne-Setup-0.5.14-x64-unsigned.exe'), 'x');
    await new Promise((res) => setTimeout(res, 1000));
    // (A folder can't be made older than it is here: the process is asked about as if it had started later.)
    fs.writeFileSync(path.join(m.dir, 'run.ps1'), `$Cache = '${m.cache}'; $RealWindows = $false
function Get-Process { param($Id) $p = Microsoft.PowerShell.Management\\Get-Process @PSBoundParameters -ErrorAction SilentlyContinue; if ($p -and $Id) { [pscustomobject]@{ Id = $p.Id; ProcessName = $p.ProcessName; StartTime = [DateTime]::Now.AddHours(1) } } }
${fn('Close-OldInstallers')}
"RESULT[$(Close-OldInstallers)]"`);
    const r = spawnSync(PWSH!, ['-NoProfile', '-NonInteractive', '-File', path.join(m.dir, 'run.ps1')], { encoding: 'utf8' });
    assert.match(r.stdout, /RESULT\[\]/, r.stderr);
    assert.ok(alive(c));
  });
});

describe('what an earlier try left running', { skip: (!PWSH && 'no pwsh') || (process.platform === 'win32' && 'its stand-ins are for Linux and macOS') }, () => {
  test('everything that runs from Kriya’s folder ends, its supervisor first; other programs stay', async () => {
    const m = pc('left');
    fs.mkdirSync(path.join(m.app, 'app', 'deploy', 'one'), { recursive: true });
    // The supervisor starts the server again when it ends, and no pid file names it.
    const server = path.join(m.app, 'runtime', 'node', 'node.exe');
    fs.copyFileSync('/bin/sleep', server);
    fs.chmodSync(server, 0o755);
    const sup = path.join(m.app, 'app', 'deploy', 'one', 'kriya-native.ps1');
    fs.writeFileSync(sup, `while ($true) { Add-Content '${m.dir}/starts' 1; & '${server}' 300; Start-Sleep -Milliseconds 200 }`);
    const c = spawn(PWSH!, ['-NoProfile', '-NonInteractive', '-File', sup, 'supervise', '-AppRoot', path.join(m.app, 'app')], { stdio: 'ignore' });
    const other = spawn('/bin/sleep', ['300'], { stdio: 'ignore' });
    // Another Kriya, in a folder whose name only begins like this one's.
    const sup2 = path.join(`${m.app}2`, 'app', 'deploy', 'one', 'kriya-native.ps1');
    fs.mkdirSync(path.dirname(sup2), { recursive: true });
    fs.writeFileSync(sup2, 'Start-Sleep 300');
    const second = spawn(PWSH!, ['-NoProfile', '-NonInteractive', '-File', sup2, 'supervise', '-AppRoot', path.join(`${m.app}2`, 'app')], { stdio: 'ignore' });
    for (const k of [c, other, second]) kids.add(k);
    await wait(() => fs.existsSync(`${m.dir}/starts`), 'the server runs');
    await new Promise((r) => setTimeout(r, 300));
    const r = await m.step('leftovers');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    await wait(() => !alive(c), 'the supervisor is gone');
    const n = fs.readFileSync(`${m.dir}/starts`, 'utf8').length;
    await new Promise((res) => setTimeout(res, 800));
    assert.equal(spawnSync('pgrep', ['-f', server], { encoding: 'utf8' }).stdout, '', 'no server');
    assert.equal(fs.readFileSync(`${m.dir}/starts`, 'utf8').length, n);
    assert.ok(alive(other));
    assert.ok(alive(second), 'the Kriya in the other folder goes on');
  });
});

describe('Setup itself (read, not run: Inno Setup is Windows only)', () => {
  const code = iss.slice(iss.indexOf('function PrepareToInstall'));
  test('ends the old installer before it stops Kriya, and the leftovers after that', () => {
    const [win, kill, stop, left] = ['-SetupStep windows', 'taskkill.exe', '" stop -AppRoot', '-SetupStep leftovers'].map((t) => code.indexOf(t));
    assert.ok(win! > 0 && kill! > win! && stop! > kill! && left! > stop!, String([win, kill, stop, left]));
    assert.match(code, /ResultCode = 42/);
    const files = iss.slice(iss.indexOf('[Files]'), iss.indexOf('[Icons]'));
    assert.match(files.split('\n').find((l) => l.startsWith('Source:'))!, /install-app\.ps1"; Flags: dontcopy/, 'the first file: taken out without unpacking the rest');
  });
  test('marks an installation that is not finished, and takes the mark away when it is', () => {
    assert.match(iss, /ssInstall[\s\S]*?SaveStringToFile\(ExpandConstant\('\{app\}\\unfinished'\)[\s\S]*?ssPostInstall[\s\S]*?DeleteFile\(ExpandConstant\('\{app\}\\unfinished'\)\)/);
  });
});
