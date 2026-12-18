// NAT-HANG1: on Windows a frozen backend was never replaced. Real oldwindows run (0.5.0 RC3, verify-vox1 hangWatchdog /
// hangReopen; excerpts in test/fixtures/oldwindows-hang1/): the test suspends the server (pid 9500, under
// native-start.mjs 3348); the shell's watchdog notices after ~95 s and runs `kriya-native.ps1 restart -NoWait` three
// times (twice from the watchdog, once on reopen), each "exit 0" ~0.3 s after the spawn, and kriya-native.log has NO
// line for any of them (the same script run by hand at 06:39 logged restart → stop → start). The shell's starts at
// 05:46–05:52 ended the same way ("The start ended, but no Kriya process is running").
// Cause: main.mjs spawned the script with detached: true, which is DETACHED_PROCESS on Windows: powershell.exe gets no
// console and quits before it reads the script. Fix: no detached spawn on Windows (CREATE_NO_WINDOW via windowsHide),
// a "ran" line the shell checks, the shell's own kill of the frozen server (the node.exe on Kriya's port) when the script did not run, and
// kriya-native.ps1 stop/restart kill the frozen tree (and an orphan still on the port) before the new start.
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIX = path.join(REPO, 'test', 'fixtures', 'oldwindows-hang1');
const lib = await import(pathToFileURL(path.join(REPO, 'desktop', 'lib.mjs')).href);
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-nat-hang1-'));
const kids: ChildProcess[] = [];
after(() => {
  for (const k of kids) {
    try {
      process.kill(k.pid!, 'SIGKILL');
    } catch {}
  }
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

const WIN_PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

describe('NAT-HANG1 the shell runs kriya-native.ps1 so that it really runs', () => {
  test('the oldwindows evidence: every shell-run restart "exit 0" within a second, and no kriya-native.log line for it', () => {
    const shell = fs.readFileSync(path.join(FIX, 'shell.log'), 'utf8').split(/\r?\n/);
    const runs = shell.filter((l) => /run restart: .*powershell\.exe .*kriya-native\.ps1 restart -NoWait/.test(l));
    const exits = shell.filter((l) => /run restart: exit 0$/.test(l));
    assert.equal(runs.length, 3);
    assert.equal(exits.length, 3);
    const t = (l: string) => Date.parse(l.slice(0, 24));
    runs.forEach((r, i) => assert.ok(t(exits[i]) - t(r) < 1000, `${r} → ${exits[i]}`));
    const native = fs.readFileSync(path.join(FIX, 'kriya-native.log'), 'utf8');
    for (const r of runs) assert.ok(!native.includes(r.slice(0, 16)), `kriya-native.log has a line at ${r.slice(0, 16)}`);
    assert.match(native, /kriya-native\.ps1 restart [^\n]*\n[^\n]*kriya-native\.ps1 stop [^\n]*\n[^\n]*\n[^\n]*stopped native instance/, 'the same restart run by hand did run');
    // What the fixed shell concludes from such a run:
    assert.equal(lib.scriptDidNotRun({ platform: 'win32', code: 0, out: '', file: WIN_PS }), true);
  });

  test('backendSpawnOptions: never DETACHED_PROCESS on Windows (powershell.exe needs a console); detached elsewhere', () => {
    for (const a of ['start', 'restart', 'stop']) assert.deepEqual(lib.backendSpawnOptions(a, 'win32'), { windowsHide: true, detached: false }, a);
    assert.deepEqual(lib.backendSpawnOptions('start', 'linux'), { windowsHide: true, detached: true });
    assert.deepEqual(lib.backendSpawnOptions('restart', 'darwin'), { windowsHide: true, detached: true });
    assert.deepEqual(lib.backendSpawnOptions('stop', 'darwin'), { windowsHide: true, detached: false });
  });

  test('scriptDidNotRun: only a Windows PowerShell "exit 0" without the script\'s "ran" line', () => {
    const ran = 'kriya-native: ran restart (pid 9196)\nkriya-native: ran stop (pid 9196)\n';
    assert.equal(lib.scriptDidNotRun({ platform: 'win32', code: 0, out: ran, file: WIN_PS }), false);
    assert.equal(lib.scriptDidNotRun({ platform: 'win32', code: 1, out: '', file: WIN_PS }), false, 'a failure is reported as such');
    assert.equal(lib.scriptDidNotRun({ platform: 'linux', code: 0, out: '', file: '/bin/sh' }), false);
    assert.equal(lib.scriptDidNotRun({ platform: 'win32', code: 0, out: '', file: 'C:\\K\\node.exe' }), false, 'no-script fallback');
  });

  test('main.mjs: spawns with backendSpawnOptions, and a script that did not run → the shell kills the frozen server and starts again', () => {
    const main = fs.readFileSync(path.join(REPO, 'desktop', 'main.mjs'), 'utf8');
    assert.doesNotMatch(main, /detached: action !== 'stop'/);
    assert.match(main, /spawn\(file, args, \{ cwd, env: \{ \.\.\.process\.env, \.\.\.extraEnv \}, \.\.\.lib\.backendSpawnOptions\(action\), stdio/);
    const run = main.slice(main.indexOf('async function run('), main.indexOf('function runOnce('));
    assert.match(run, /lib\.scriptDidNotRun\(/);
    assert.match(run, /lib\.killFrozenServer\(\{ port: ports\.port \}\)/);
    assert.match(run, /runOnce\(action === 'restart' \? 'start' : action/);
  });

  test('killFrozenServer (Windows): only the node.exe holding Kriya\'s port, no pid file, no taskkill /T', () => {
    const netstat = [
      'Active Connections',
      '  Proto  Local Address          Foreign Address        State           PID',
      '  TCP    127.0.0.1:8810         0.0.0.0:0              LISTENING       9500',
      '  TCP    127.0.0.1:8910         0.0.0.0:0              LISTENING       9500',
      '  TCP    127.0.0.1:18810        0.0.0.0:0              LISTENING       4242',
      '  TCP    127.0.0.1:8810         127.0.0.1:50122        ESTABLISHED     9500',
      '  TCP    127.0.0.1:50122        127.0.0.1:8810         ESTABLISHED     11016',
    ].join('\r\n');
    assert.deepEqual(lib.netstatListeners(netstat, 8810), [9500]);
    const calls: string[] = [];
    const tasklist: Record<string, string> = { '9500': '"node.exe","9500","Console","1","412,000 K"\r\n', '7777': '"Code.exe","7777","Console","1","90,000 K"\r\n' };
    const exec = (f: string, a: string[]) => {
      calls.push(`${f} ${a.join(' ')}`);
      if (f === 'netstat.exe') return netstat + '\r\n  TCP    0.0.0.0:8810           0.0.0.0:0              LISTENING       7777';
      if (f === 'tasklist.exe') return tasklist[a[1]!.replace('PID eq ', '')] ?? 'INFO: No tasks are running which match the specified criteria.';
      return '';
    };
    assert.deepEqual(lib.killFrozenServer({ port: 8810, platform: 'win32', exec }), [9500], 'another program on the port is not Kriya\'s');
    assert.deepEqual(calls.filter((c) => c.startsWith('taskkill')), ['taskkill.exe /PID 9500 /F']);
    assert.ok(!calls.some((c) => / \/T\b/.test(c)), 'never /T');
    assert.deepEqual(lib.killFrozenServer({ port: 8810, platform: 'linux', exec }), [], 'not the shell\'s job elsewhere');
  });
});

const PWSH = [process.env.PWSH, path.join(os.homedir(), '.cache', 'kriya-formal', 'pwsh', 'pwsh'), ...(process.env.PATH ?? '').split(path.delimiter).map((d) => path.join(d, 'pwsh'))].find((p) => p && fs.existsSync(p)) ?? '';

describe('NAT-HANG1 kriya-native.ps1 restart for real (pwsh): the frozen tree goes, a new server starts', { skip: !PWSH ? 'no PowerShell (pwsh) here' : false }, () => {
  const ps1 = path.join(REPO, 'deploy', 'one', 'kriya-native.ps1');
  const freePort = () =>
    new Promise<number>((resolve) => {
      const s = net.createServer().listen(0, '127.0.0.1', () => {
        const p = (s.address() as net.AddressInfo).port;
        s.close(() => resolve(p));
      });
    });
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      const st = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      return !/^\d+ \([^)]*\) Z/.test(st); // a zombie is dead
    } catch {
      return false;
    }
  };
  const waitFor = async (fn: () => boolean, ms: number) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (fn()) return true;
      await new Promise((r) => setTimeout(r, 200));
    }
    return fn();
  };

  // The frozen backend: a launcher (native-start.mjs's place) with the server under it listening on the port, both
  // suspended as the oldwindows test did (NtSuspendProcess there, SIGSTOP here).
  const frozenBackend = async () => {
    const data = fs.mkdtempSync(path.join(tmpRoot, 'data-'));
    const inst = path.join(data, 'assistant');
    fs.mkdirSync(path.join(inst, 'logs'), { recursive: true });
    const port = await freePort();
    const childSrc = `require('net').createServer(() => {}).listen(${port}, '127.0.0.1', () => process.send('up')); setInterval(() => {}, 1e6);`;
    const launcherSrc = `import { spawn } from 'node:child_process'; import fs from 'node:fs'; const c = spawn(process.execPath, ['-e', ${JSON.stringify(childSrc)}], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }); c.on('message', () => fs.writeFileSync(${JSON.stringify(path.join(inst, 'server.pid'))}, String(c.pid))); setInterval(() => {}, 1e6);`;
    // (stop kills only what runs native-start.mjs or server/main.ts: NAT-HOST2)
    const entry = path.join(data, 'app', 'scripts', 'native-start.mjs');
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    fs.writeFileSync(entry, launcherSrc);
    const launcher = spawn(process.execPath, [entry, '--name', 'assistant'], { stdio: 'ignore' });
    kids.push(launcher);
    assert.ok(await waitFor(() => fs.existsSync(path.join(inst, 'server.pid')), 10_000), 'the server listens');
    const server = Number(fs.readFileSync(path.join(inst, 'server.pid'), 'utf8'));
    try {
      process.kill(server, 0);
      kids.push({ pid: server } as ChildProcess);
    } catch {}
    fs.writeFileSync(path.join(inst, 'kriya-native.pid'), `${launcher.pid}\r\n`);
    process.kill(server, 'SIGSTOP');
    process.kill(launcher.pid!, 'SIGSTOP');
    return { data, inst, port, launcher, server };
  };

  test('stop: the suspended server under native-start.mjs goes too (the old stop killed only the pid file\'s process)', { timeout: 60_000 }, async () => {
    const { data, inst, port, launcher, server } = await frozenBackend();
    const r = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', ps1, 'stop', '-Name', 'assistant', '-Data', data, '-AppRoot', REPO, '-Port', String(port)], { encoding: 'utf8', timeout: 45_000 });
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.ok(await waitFor(() => !alive(launcher.pid!), 5000), 'the launcher is gone');
    assert.ok(await waitFor(() => !alive(server), 5000), `the frozen server (pid ${server}) under it is still there`);
    assert.ok(!fs.existsSync(path.join(inst, 'kriya-native.pid')));
  });

  test('restart -NoWait: native-start.mjs and its server, both suspended (SIGSTOP), are killed; the new supervisor runs node', { timeout: 120_000 }, async () => {
    const { data, inst, port, launcher, server } = await frozenBackend();

    // The new run's node: records that it ran, then ends (exit 0), so the supervisor ends too.
    const fakeNode = path.join(tmpRoot, 'fake-node.sh');
    fs.writeFileSync(fakeNode, `#!/bin/sh\nif [ "$1" = "-v" ]; then echo v24.11.0; exit 0; fi\necho "new server $$" > new-server.txt\nexit 0\n`, { mode: 0o755 });
    const r = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', ps1, 'restart', '-NoWait', '-Name', 'assistant', '-Data', data, '-AppRoot', REPO, '-Port', String(port)], {
      encoding: 'utf8',
      env: { ...process.env, KRIYA_NO_NODE_DOWNLOAD: '1', KRIYA_NODE_BIN: fakeNode },
      // The fake node also answers the script's other node calls (run from here): their new-server.txt lands in the
      // test's folder, never the checkout.
      cwd: tmpRoot,
      timeout: 90_000,
    });
    const out = `${r.stdout}${r.stderr}`;
    assert.equal(r.status, 0, out);
    assert.match(out, /^kriya-native: ran restart \(pid \d+\)$/m, 'the line the shell checks');
    assert.match(out, /^kriya-native: ran stop /m);
    assert.match(out, /^kriya-native: ran start /m);
    assert.ok(await waitFor(() => !alive(launcher.pid!) && !alive(server), 10_000), `frozen launcher ${alive(launcher.pid!)} / server ${alive(server)} still alive`);
    assert.ok(await waitFor(() => fs.existsSync(path.join(inst, 'new-server.txt')), 60_000), 'the new supervisor started node');
    const log = fs.readFileSync(path.join(inst, 'logs', 'kriya-native.log'), 'utf8');
    assert.match(log, new RegExp(`stop: killing pid ${launcher.pid} \\((node|MainThread)\\) and everything under it`)); // (Linux: node's thread name)
    assert.match(log, /start: launched supervisor \(pid \d+\)/);
    assert.match(log, /supervisor: started node \(pid \d+\)/);
  });
});
