import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// NAT-STALLRPT1:
// (a) configureStallDiagnostics sets process.report.directory AND writeStallReport passed the full path,
//     causing Node to open <dir>/<dir>/file (errno 2) while reporting ok: true.
// (b) lag.ts and jobsworker.ts used Date.now(), firing false 900-3600 s stall alarms after system sleep.

const HOME = tmpDir('kriya-stallrpt1-');
process.env.UPA_HOME = HOME;

test('NAT-STALLRPT1(a): writeStallReport writes the report file where rep.file says even after configureStallDiagnostics', async () => {
  const health = await import('../server/health.ts');
  health._resetStallState();
  const logsDir = path.join(HOME, 'logs');
  const prevDir = process.report.directory;
  try {
    health.configureStallDiagnostics({ dir: logsDir });
    const rep = health.writeStallReport({
      dir: logsDir,
      reason: 'test stall',
      stallMs: 6500,
      force: true,
      maxReports: 3,
    });
    assert.equal(rep.ok, true, `expected ok:true, got error: ${rep.error}`);
    assert.ok(rep.file, 'rep.file must be set');
    assert.equal(path.dirname(rep.file!), logsDir, 'rep.file must be inside logsDir');
    assert.ok(fs.existsSync(rep.file!), `report file must exist at ${rep.file}`);
    const parsed = JSON.parse(fs.readFileSync(rep.file!, 'utf8'));
    assert.ok(parsed.header && parsed.javascriptStack, 'valid Node diagnostic report JSON');
  } finally {
    process.report.directory = prevDir;
  }
});

test('NAT-STALLRPT1(b): lag monitor ignores a simulated 1-hour sleep and still reports a real block', async () => {
  const lag = await import('../server/lag.ts');
  assert.equal(typeof (lag as any).sampleLag, 'function', 'sampleLag must be exported');
  const sampleLag = (lag as any).sampleLag as (
    nowMono: number,
    nowWall: number,
    prevMono: number,
    prevWall: number,
    intervalMs?: number,
  ) => { late: number; slept: boolean };

  // Simulated 1-hour sleep on macOS/Linux: wall jumps +3,600,000 ms, monotonic advances ~1000 ms.
  const sleepRes = sampleLag(2000, 1_000_000 + 3_600_000, 1000, 1_000_000, 1000);
  assert.equal(sleepRes.slept, true, '1-hour wall jump must be detected as sleep');
  assert.equal(sleepRes.late, 0, 'sleep must not be counted as event-loop lag');

  // Real blocked event loop for 2500 ms: both monotonic and wall advance together.
  const blockRes = sampleLag(3500, 1_002_500, 1000, 1_000_000, 1000);
  assert.equal(blockRes.slept, false, 'real block must not be mistaken for sleep');
  assert.equal(blockRes.late, 1500, 'real block must report 1500 ms late');
});

test('NAT-STALLRPT1(b): the server’s own lag monitor ignores sleep where Node’s clock counts it too (macOS, Windows)', async () => {
  const { sampleLag } = await import('../server/lag.ts');
  // Both clocks jump an hour; the event loop was idle (waiting for its timer), not busy.
  assert.deepEqual(sampleLag(3_601_000, 1_000_000 + 3_600_000, 1000, 1_000_000, 1000, 3), { late: 0, slept: true });
  // A real block: the loop was busy all the time it was late.
  assert.deepEqual(sampleLag(9000, 1_008_000, 1000, 1_000_000, 1000, 7990), { late: 7000, slept: false });
  // Woke up, and then really blocked for 4 s: the block is kept, the hour is not.
  assert.deepEqual(sampleLag(3_605_000, 1_000_000 + 3_604_000, 1000, 1_000_000, 1000, 4000), { late: 3000, slept: true });
  // The same with a clock that stops in sleep (Linux).
  assert.deepEqual(sampleLag(5000, 1_000_000 + 3_604_000, 1000, 1_000_000, 1000, 4000), { late: 3000, slept: true });
});

test('NAT-STALLRPT1(b): heartbeat watchdog ignores simulated 1-hour sleep (macOS/Linux & Windows) and still reports real stalls', async () => {
  const lag = await import('../server/lag.ts');
  assert.equal(typeof (lag as any).createHeartbeatWatchdog, 'function', 'createHeartbeatWatchdog must be exported');
  const createHeartbeatWatchdog = (lag as any).createHeartbeatWatchdog;

  // 1) Simulated 1-hour sleep (monotonic clock pauses, wall clock jumps +1 hour).
  let mono = 10_000;
  let wall = 1_700_000_000_000;
  const wd1 = createHeartbeatWatchdog({
    stallMs: 5000,
    reportMs: 30_000,
    nowMono: () => mono,
    nowWall: () => wall,
  });
  mono += 1000;
  wall += 3_600_000;
  const afterSleep1 = wd1.tick();
  assert.deepEqual(afterSleep1, [{ kind: 'sleep_reset' }]);
  assert.deepEqual(wd1.heartbeat(), { kind: 'none' });

  // 2) Simulated 1-hour sleep where both clocks jump (e.g. Windows QPC across sleep).
  mono = 10_000;
  wall = 1_700_000_000_000;
  const wd2 = createHeartbeatWatchdog({
    stallMs: 5000,
    reportMs: 30_000,
    nowMono: () => mono,
    nowWall: () => wall,
  });
  mono += 3_600_000;
  wall += 3_600_000;
  const afterSleep2 = wd2.tick();
  assert.deepEqual(afterSleep2, [{ kind: 'sleep_reset' }]);
  assert.deepEqual(wd2.heartbeat(), { kind: 'none' });

  // 3) Real blocked event loop: watchdog ticks every 1 s, server sends no heartbeats for 31 s.
  mono = 10_000;
  wall = 1_700_000_000_000;
  const wd3 = createHeartbeatWatchdog({
    stallMs: 5000,
    reportMs: 30_000,
    nowMono: () => mono,
    nowWall: () => wall,
  });
  const seen: any[] = [];
  for (let s = 1; s <= 31; s++) {
    mono += 1000;
    wall += 1000;
    seen.push(...wd3.tick());
  }
  assert.ok(seen.some((a) => a.kind === 'stall_start'), 'must detect real stall');
  assert.ok(seen.some((a) => a.kind === 'request_report'), 'must request report past reportMs');
  mono += 1000;
  wall += 1000;
  const end = wd3.heartbeat();
  assert.equal(end.kind, 'stall_end');
  assert.equal(end.ms, 32_000);
  assert.equal(end.report, true);
});

test('NAT-STALLRPT1: real blocked event loop is reported by jobsworker and report lands at rep.file', async () => {
  const { fork } = await import('node:child_process');
  const { performance } = await import('node:perf_hooks');
  const health = await import('../server/health.ts');
  health._resetStallState();

  const logsDir = path.join(HOME, 'live-logs');
  const prevDir = process.report.directory;
  const prevOnSignal = process.report.reportOnSignal;
  health.configureStallDiagnostics({ dir: logsDir });

  const workerPath = path.resolve('server/jobsworker.ts');
  const child = fork(workerPath, [], {
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: { ...process.env, UPA_JOBS_STALL_MS: '400', UPA_JOBS_REPORT_MS: '1100' },
  });

  let reportFile: string | null = null;
  let stallEv: { ms: number; report: boolean } | null = null;
  const readyP = new Promise<void>((resolve) => {
    child.on('message', (m: any) => {
      if (m?.ev === 'ready') resolve();
      if (m?.ev === 'request_report') {
        const rep = health.writeStallReport({ dir: logsDir, reason: 'real block test', stallMs: Number(m.ms) || 0, force: true });
        if (rep.ok) reportFile = rep.file;
      }
      if (m?.ev === 'stall') {
        stallEv = { ms: Number(m.ms), report: !!m.report };
      }
    });
  });

  try {
    await readyP;
    // Send one heartbeat, then synchronously block this event loop for ~2.2 s so jobsworker sees a real stall.
    child.send({ op: 'hb' });
    const start = performance.now();
    while (performance.now() - start < 2200) {
      // busy-wait to simulate a genuinely blocked event loop
    }
    child.send({ op: 'hb' });
    // Give IPC a moment to deliver request_report and stall messages.
    const deadline = Date.now() + 3000;
    while ((!reportFile || !stallEv) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(reportFile, 'real blocked event loop must trigger request_report and write report');
    assert.ok(fs.existsSync(reportFile!), `report file must exist at ${reportFile}`);
    assert.equal(path.dirname(reportFile!), logsDir);
    const ev = stallEv as { ms: number; report: boolean } | null;
    assert.ok(ev, 'jobsworker must report stall event on resume');
    assert.ok(ev.ms >= 1500, `expected stall >= 1500 ms, got ${ev.ms}`);
    assert.equal(ev.report, true);
  } finally {
    child.kill();
    process.report.directory = prevDir;
    process.report.reportOnSignal = prevOnSignal;
  }
});
