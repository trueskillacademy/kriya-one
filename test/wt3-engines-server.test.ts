import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { HW_TOKEN, MASTER, SECRET_VALUE, startServer, WORKER, type Server } from './fixtures/host-timeline-server.ts';
import { AGY_START, CDX_START, wt3Box, wt3Extra } from './fixtures/wt3-engines.ts';

// WT3 through the real server: ⋯ → Workers → How it was done and the Transcript (the panel's API), and the master's
// worker_timeline / worker_transcript, for workers on Antigravity, Codex and Pi (the agent's own) and on Codex,
// Antigravity and Qwen Code (host workers on a machine joined with Kriya Host). A worker from before 0.4.15 (no
// steps.jsonl) has its last turn read; one with nothing to read says so plainly in both views. Red team: only the
// master and the owner's panel read them; another agent's host worker is never asked for; secrets never leave.

let s: Server;
before(async () => {
  s = await startServer({ extra: wt3Extra() });
  wt3Box(s);
});
after(async () => {
  await s?.stop();
});

const NOTE = /^The step list isn't available for (Pi|Qwen Code) workers yet; the Screen tab shows what it did\.$/;

describe('the agent’s own engine workers', () => {
  test('Antigravity (its last turn, from before 0.4.15): rows, counts, a start; the Transcript too', async () => {
    const r = await s.api('/api/workers/wagy0001/timeline');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const t = r.body;
    assert.equal(t.note, undefined);
    assert.equal(t.counts.filesRead, 2);
    assert.equal(t.counts.filesWritten, 2);
    assert.equal(t.counts.commands, 1);
    assert.equal(t.first, AGY_START);
    assert.match(t.text, /Engine: Antigravity · effort medium · started 2026-12-07 09:18:53 UTC/);
    assert.doesNotMatch(t.text, /not yet|keeps its own session log/);
    // Its real span: created 09:18:53, finished 09:19:24 (never a file's time or "now").
    assert.equal(t.durationS, 31);
    assert.match(t.text, /End: done · 31 s/);
    assert.ok(t.steps.some((x: any) => x.label === 'Wrote 2 files: numbers.txt, stats.py'));
    const x = await s.api('/api/workers/wagy0001/transcript?limit=200');
    assert.equal(x.status, 200);
    assert.ok(x.body.total >= 20, JSON.stringify(x.body.counts));
    assert.equal(x.body.note, undefined);
    assert.ok(x.body.entries.some((e: any) => e.kind === 'tool' && e.name === 'Bash'));
  });

  test('Codex (every turn kept): both turns, the denial and failures, the brief’s secret redacted; the master’s verbs', async () => {
    const t = (await s.api('/api/workers/wcdx0001/timeline')).body;
    assert.equal(t.counts.commands, 5);
    assert.equal(t.counts.denied, 1);
    assert.equal(t.counts.failed, 4, 'two commands, two file writes');
    // No finishedAt: from its first turn's start to the end of its last turn (10 min later, 7 lines, ended at +8 s).
    assert.equal(t.durationS, (600_000 + 8_000) / 1000);
    assert.equal(t.first, new Date(CDX_START).toISOString());
    assert.ok(t.steps.some((x: any) => x.label === 'Message from the master: Again, in the sandbox.'));
    const v = await s.verb('worker_timeline', { worker_id: 'wcdx0001' });
    assert.equal(v.status, 200, JSON.stringify(v.body));
    assert.match(v.body.timeline, /DENIED Wrote kriya-test\.txt: .*Permission denied/);
    const x = await s.verb('worker_transcript', { worker_id: 'wcdx0001', limit: 200, full: true });
    assert.equal(x.status, 200);
    assert.ok(x.body.entries.some((e: any) => e.kind === 'user' && /Brief from the master/.test(e.text)));
    for (const b of [t, v.body, x.body]) assert.ok(!JSON.stringify(b).includes(SECRET_VALUE), 'the secret is redacted');
    // A worker's own token reads none of it.
    assert.notEqual((await s.verb('worker_timeline', { worker_id: 'wcdx0001' }, WORKER)).status, 200);
    assert.notEqual((await s.verb('worker_transcript', { worker_id: 'wcdx0001' }, WORKER)).status, 200);
    assert.equal((await s.api('/api/workers/wcdx0001/timeline', { cookie: false, panel: false })).status >= 400, true);
  });

  test('Claude Code on a local model (WT1’s own path, its own Claude Code home): already works', async () => {
    const t = (await s.api('/api/workers/wlocal01/timeline')).body;
    assert.equal(t.note, undefined);
    assert.ok(t.counts.toolCalls >= 40, JSON.stringify(t.counts));
    assert.match(t.text, /^Engine: Local/m);
    assert.ok((await s.api('/api/workers/wlocal01/transcript')).body.total > 0);
  });

  test('nothing to read: the plain line in both views, never an empty page', async () => {
    const t = (await s.api('/api/workers/wpi00001/timeline')).body;
    assert.match(t.note, NOTE);
    assert.match(t.text, /The step list isn't available for Pi workers yet/);
    const x = (await s.api('/api/workers/wpi00001/transcript')).body;
    assert.match(x.note, NOTE);
  });
});

describe('engine host workers on a joined machine', () => {
  test('Codex: the turns Kriya kept here, its MCP token and the secret out', async () => {
    const t = (await s.api('/api/workers/hwcdx001/timeline')).body;
    assert.equal(t.host.machine, 'box');
    assert.equal(t.counts.commands, 5);
    assert.equal(t.counts.denied, 1);
    assert.match(t.engine, /^Codex.* · on box$/);
    const x = (await s.api('/api/workers/hwcdx001/transcript?full=1&limit=200')).body;
    assert.ok(x.total >= 12);
    for (const b of [t, x]) for (const leak of [HW_TOKEN, SECRET_VALUE]) assert.ok(!JSON.stringify(b).includes(leak), `leaked ${leak}`);
    assert.equal(s.box.calls.filter((c) => c.op === 'enginestate' && c.args.job === 'hwcdx001').length, 0, 'read here, not from the machine');
  });

  test('Antigravity from before 0.4.15: its last turn through enginestate (no new Kriya Host call)', async () => {
    const t = (await s.api('/api/workers/hwagy001/timeline')).body;
    assert.equal(t.counts.filesRead, 2);
    assert.equal(t.counts.filesWritten, 2);
    assert.equal(t.counts.commands, 1);
    assert.equal(t.host.source, 'live');
    assert.equal(t.durationS, 31);
    assert.match(t.text, /started 2026-12-07 09:18:53 UTC/);
    const x = (await s.api('/api/workers/hwagy001/transcript')).body;
    assert.ok(x.total > 0);
    assert.ok(s.box.calls.some((c) => c.op === 'enginestate' && c.args.job === 'hwagy001'));
    assert.ok(!s.box.calls.some((c) => c.op === 'worker.transcript' && c.args.job === 'hwagy001'));
  });

  test('Qwen Code with nothing kept and nothing on the machine: the plain line in both views', async () => {
    assert.match((await s.api('/api/workers/hwqwen01/timeline')).body.note, NOTE);
    assert.match((await s.api('/api/workers/hwqwen01/transcript')).body.note, NOTE);
  });

  test('red team: another agent’s engine host worker is refused and its machine never asked', async () => {
    const before = s.box.calls.length;
    for (const p of ['timeline', 'transcript']) assert.equal((await s.api(`/api/workers/hwagyx01/${p}`)).status, 404);
    assert.equal((await s.verb('worker_timeline', { worker_id: 'hwagyx01' }, MASTER)).status, 404);
    assert.ok(!s.box.calls.slice(before).some((c) => c.args?.job === 'hwagyx01'));
  });
});
