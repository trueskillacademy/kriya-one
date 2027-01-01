// NAT-HOST2: oldwindows 13 Dec 11:19 (0.5.0 RC3 run, host worker "oldwin-rc3"): right after Kriya Host reconnected,
// the task job stalled with "no trace of it (its state folder is gone)". What the evidence shows: the job's run.log
// stops at 11:14:01, just after a `kriya-native.ps1 stop` (05:43:30 UTC) that never logged its own end; Kriya One was
// not running then (NAT-HANG1), so its pid files were stale. Three faults, all fixed:
//   1. kriya-native.ps1 stop killed whatever a pid file named if it merely was a powershell / node, with taskkill /T,
//      which follows parent ids: a reused id takes a Kriya Host task job (or Kriya Host itself) down with it;
//   2. Kriya Host's jobstate said exists:false for a supervisor that was killed without an exit (or merely slow), so
//      the job was reported as never having been (host/jobs_host2_test.go);
//   3. the server ended the job on the first such read, even right after a reconnect (taskJobRead).
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { tmpDir } from './harness.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-nat-host2-');
process.env.UPA_HOME = path.join(ROOT, 'home');
const kids: ChildProcess[] = [];
after(() => {
  for (const k of kids) k.kill('SIGKILL');
});

describe('NAT-HOST2 the server: a task job is lost only when the machine keeps saying so', async () => {
  const { taskJobRead, TASK_LOST_MS } = await import('../server/hosts/hostworkers.ts');
  test('one "no such job" right after a reconnect waits; a minute of them while it answers is lost', () => {
    assert.equal(TASK_LOST_MS, 60_000);
    let r = taskJobRead({ exists: false, running: false }, 0, 1000);
    assert.deepEqual(r, { verdict: 'wait', missSince: 1000 }, 'the first miss only starts the clock');
    r = taskJobRead(null, r.missSince, 20_000);
    assert.deepEqual(r, { verdict: 'wait', missSince: 1000 }, 'offline / reconnecting says nothing');
    r = taskJobRead({ exists: true, running: true }, r.missSince, 30_000);
    assert.deepEqual(r, { verdict: 'wait', missSince: 0 }, 'seen again: the clock resets');
    r = taskJobRead({ exists: false }, r.missSince, 40_000);
    r = taskJobRead({ exists: false }, r.missSince, 99_000);
    assert.equal(r.verdict, 'wait');
    assert.equal(taskJobRead({ exists: false }, r.missSince, 100_000).verdict, 'lost');
  });
  test('an exit ends it (Kriya Host 0.5.1 reports a killed supervisor as exit -1 with the output)', () => {
    assert.equal(taskJobRead({ exists: true, running: false, exit: { code: -1, error: 'its supervisor … ended without an exit code' } }, 0, 5).verdict, 'ended');
    assert.equal(taskJobRead({ exists: true, running: false, exit: { code: 0 } }, 12345, 5).verdict, 'ended');
  });
  test('runTask uses it, and no longer claims a state folder is gone', () => {
    const src = fs.readFileSync(path.join(REPO, 'server', 'hosts', 'hostworkers.ts'), 'utf8');
    const run = src.slice(src.indexOf('async function runTask('), src.indexOf('async function runTask(') + 3000);
    assert.match(run, /const r = taskJobRead\(st, missSince, Date\.now\(\)\);/);
    assert.doesNotMatch(src, /fail\(`[^`]*its state folder is gone/);
  });
});

/**
 * The pid another program writes to a file, once it is there: a whole number above 1, on a line of its own. Read while it
 * is being written the file is empty, and kill(0) or kill(1) is not the process: 0 is this test's own process group.
 */
async function pidIn(file: string, ms: number): Promise<number> {
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 100))) {
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const pid = /^\d+\r?\n$/.test(text) ? Number(text) : 0;
    if (Number.isSafeInteger(pid) && pid > 1) return pid;
    if (Date.now() > end) throw new Error(`no process id in ${path.basename(file)}: ${JSON.stringify(text)}`);
  }
}

test('a pid is read only when it is whole: not from an empty file, and never 0 or 1', async () => {
  const file = path.join(ROOT, 'some.pid');
  for (const bad of ['', '\n', '0\n', '1\n', '-5\n', '12', '12.5\n', 'x\n']) {
    fs.writeFileSync(file, bad);
    await assert.rejects(pidIn(file, 0), /no process id/, JSON.stringify(bad));
  }
  fs.writeFileSync(file, '');
  setTimeout(() => fs.writeFileSync(file, '4321\r\n'), 150);
  assert.equal(await pidIn(file, 5000), 4321);
});

const PWSH = [process.env.PWSH, path.join(os.homedir(), '.cache', 'kriya-formal', 'pwsh', 'pwsh'), ...(process.env.PATH ?? '').split(path.delimiter).map((d) => path.join(d, 'pwsh'))].find((p) => p && fs.existsSync(p)) ?? '';

describe('NAT-HOST2 kriya-native.ps1 stop kills only Kriya\'s own processes (pwsh)', { skip: !PWSH ? 'no PowerShell (pwsh) here' : false }, () => {
  const ps1 = path.join(REPO, 'deploy', 'one', 'kriya-native.ps1');
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return !/^\d+ \([^)]*\) Z/.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8'));
    } catch {
      return false;
    }
  };

  test('stale pid files naming a stranger PowerShell (a task job\'s) and a stranger node: both left alone, said so', { timeout: 60_000 }, async () => {
    const data = fs.mkdtempSync(path.join(ROOT, 'data-'));
    const inst = path.join(data, 'assistant');
    fs.mkdirSync(path.join(inst, 'logs'), { recursive: true });
    // A Kriya Host task job's PowerShell (what got the supervisor's old pid), with a child of its own.
    const job = spawn(PWSH, ['-NoProfile', '-Command', `$c = Start-Process -PassThru sleep 120; Set-Content -Path ${JSON.stringify(path.join(ROOT, 'jobchild.pid'))} -Value $c.Id; Start-Sleep 120`], { stdio: 'ignore' });
    const strangerNode = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], { stdio: 'ignore' });
    kids.push(job, strangerNode);
    const jobChild = await pidIn(path.join(ROOT, 'jobchild.pid'), 20_000);
    fs.writeFileSync(path.join(inst, 'kriya-supervisor.pid'), `${job.pid}\r\n`);
    fs.writeFileSync(path.join(inst, 'kriya-native.pid'), `${strangerNode.pid}\r\n`);
    const r = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', ps1, 'stop', '-Name', 'assistant', '-Data', data, '-AppRoot', REPO, '-Port', '18897'], { encoding: 'utf8', timeout: 45_000 });
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    await new Promise((res) => setTimeout(res, 500));
    assert.ok(alive(job.pid!), 'the task job\'s PowerShell lives');
    assert.ok(alive(jobChild), 'and what it runs');
    assert.ok(alive(strangerNode.pid!), 'the other node lives');
    const log = fs.readFileSync(path.join(inst, 'logs', 'kriya-native.log'), 'utf8');
    assert.match(log, new RegExp(`stop: pid ${job.pid} \\(pwsh\\) in a pid file is not Kriya's \\(its id was reused\\): left alone`));
    assert.match(log, new RegExp(`stop: pid ${strangerNode.pid} \\((node|MainThread)\\) in a pid file is not Kriya's`));
    try {
      process.kill(jobChild, 'SIGKILL');
    } catch {}
  });

  test('the tree walk: a "child" older than its parent got a reused parent id and is not killed', () => {
    const script = `. ${JSON.stringify(ps1)}
$t0 = [datetime]'2026-12-13T05:00:00Z'
$table = @(
  [pscustomobject]@{ Id = 3288; Parent = 1; Start = $t0.AddMinutes(10) },   # the supervisor (pid 3288 since 05:10)
  [pscustomobject]@{ Id = 10720; Parent = 3288; Start = $t0.AddMinutes(11) }, # its node
  [pscustomobject]@{ Id = 10721; Parent = 10720; Start = $t0.AddMinutes(12) }, # the server under it
  [pscustomobject]@{ Id = 5000; Parent = 3288; Start = $t0.AddMinutes(1) },    # Kriya Host, started 05:01 by an older pid 3288
  [pscustomobject]@{ Id = 5001; Parent = 5000; Start = $t0.AddMinutes(2) }     # its job supervisor
)
(@(Get-KriyaDescendantPids 3288 $table) | Sort-Object) -join ','`;
    const r = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim().split('\n').pop(), '10720,10721');
  });

  test('stop no longer runs taskkill /T anywhere', () => {
    const ps = fs.readFileSync(ps1, 'utf8');
    assert.doesNotMatch(ps.replace(/^\s*#.*$/gm, ''), /taskkill(\.exe)?[^\n]*\/T\b/);
  });
});
