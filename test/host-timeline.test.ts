import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { HW_TOKEN, MASTER, SECRET_VALUE, startServer, WORKER, type Server } from './fixtures/host-timeline-server.ts';

// 0.4.15 (JAIL3e): "How it was done" and the Transcript for host workers. A real Kriya One server and fake machines
// over the real /host/connect WebSocket (test/fixtures/host-timeline-server.ts): the session comes from the machine
// through worker.transcript, is redacted and summarised as an own worker's, is kept so a finished worker's still shows
// with the machine offline; a task job gets its short timeline; an older Kriya Host says "Update Kriya Host on …".
// Red team: only the master and the owner's panel read it (not a worker, not a host worker, not another agent), and
// secrets never leave.

let s: Server;
before(async () => {
  s = await startServer();
});
after(async () => {
  await s?.stop();
});

const txCalls = (job: string) => s.box.calls.filter((c) => c.op === 'worker.transcript' && c.args.job === job).length;

describe('a Claude Code host worker', () => {
  test('the Transcript: its steps, fetched from the machine in pages, redacted', async () => {
    const r = await s.api('/api/workers/hwdone01/transcript?full=1&limit=200');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const t = r.body;
    assert.equal(t.worker, 'vllm-setup');
    assert.equal(t.host.machine, 'box');
    assert.equal(t.total, 15, JSON.stringify(t.entries.map((e: any) => e.kind)));
    assert.deepEqual(t.counts, { tools: 7, results: 6, denied: 1, errors: 0 });
    assert.ok(txCalls('hwdone01') >= 2, 'paged (2 KiB pages from the fake)');
    const text = JSON.stringify(t);
    assert.match(text, /nvidia-smi/);
    for (const leak of [SECRET_VALUE, HW_TOKEN, MASTER, 'sk-ant-api03-ZZZZ', 'Bearer abcdefghijklmnop']) assert.ok(!text.includes(leak), `leaked ${leak}`);
    // The problems filter.
    const p = await s.api('/api/workers/hwdone01/transcript?only=problems');
    assert.equal(p.body.total, 1);
    assert.equal(p.body.entries[0].kind, 'denied');
  });

  test('"How it was done": the same summariser, the machine named, secrets redacted', async () => {
    const r = await s.api('/api/workers/hwdone01/timeline');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const t = r.body;
    assert.equal(t.title, 'vllm-setup');
    assert.match(t.engine, /on box$/);
    assert.equal(t.status, 'done');
    assert.ok(t.steps.length >= 4, JSON.stringify(t.steps.map((x: any) => x.label)));
    assert.equal(t.counts.denied, 1);
    assert.ok(t.counts.commands >= 2);
    assert.ok(t.counts.filesWritten >= 1);
    assert.equal(t.result.status, 'done');
    assert.equal(t.durationS, 62);
    assert.ok(!JSON.stringify(t).includes(SECRET_VALUE), 'the result summary is redacted');
    // The master's verbs.
    const v = await s.verb('worker_timeline', { worker_id: 'hwdone01' });
    assert.equal(v.status, 200, JSON.stringify(v.body));
    assert.match(v.body.timeline, /How it was done: vllm-setup \(done\)/);
    assert.match(v.body.timeline, /DENIED/);
    const x = await s.verb('worker_transcript', { worker_id: 'hwdone01', only: 'problems' });
    assert.equal(x.status, 200, JSON.stringify(x.body));
    assert.equal(x.body.total, 1);
  });

  test('a finished worker is kept: read again without the machine, and with it offline', async () => {
    const before = txCalls('hwdone01');
    const kept = path.join(s.hostsState, 'host-workers', 'hwdone01', 'transcript.jsonl');
    assert.ok(fs.existsSync(kept));
    assert.equal((fs.statSync(kept).mode & 0o777).toString(8), '600');
    await s.api('/api/workers/hwdone01/timeline');
    assert.equal(txCalls('hwdone01'), before, 'not fetched again');
    await s.box.close();
    try {
      const r = await s.api('/api/workers/hwdone01/timeline');
      assert.equal(r.status, 200);
      assert.equal(r.body.counts.denied, 1);
      assert.equal(r.body.host.source, 'cache');
      const live = await s.api('/api/workers/hwlive01/timeline');
      assert.equal(live.status, 200);
      assert.match(live.body.note, /box is offline/);
    } finally {
      await s.box.connect();
    }
  });

  test('a working one: new lines are fetched from where the copy ends', async () => {
    const a = await s.api('/api/workers/hwlive01/transcript?full=1');
    assert.equal(a.status, 200, JSON.stringify(a.body));
    const n0 = a.body.total;
    const sess = s.box.sessions.get('hwlive01')!;
    const size = sess.data.length;
    sess.data += JSON.stringify({ type: 'assistant', timestamp: '2026-12-07T10:05:00Z', message: { content: [{ type: 'text', text: 'Still on it' }] } }) + '\n';
    const b = await s.api('/api/workers/hwlive01/transcript?full=1');
    assert.equal(b.body.total, n0 + 1);
    const last = s.box.calls.filter((c) => c.op === 'worker.transcript' && c.args.job === 'hwlive01').at(-1)!;
    assert.equal(last.args.offset, size, 'from the end of the copy, not from 0');
  });
});

test('a task job: started, its script, its exit, the end of its output, finished', async () => {
  const r = await s.api('/api/workers/hwtask01/timeline');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const t = r.body;
  assert.equal(t.steps.length, 2);
  assert.equal(t.steps[0].kind, 'run');
  assert.match(t.steps[0].label, /Ran its script on box/);
  assert.match(t.steps[0].detail.command, /nvidia-smi --query-gpu/);
  assert.match(t.steps[0].detail.excerpt, /driver mismatch/);
  assert.equal(t.steps[0].status, 'failed');
  assert.equal(t.steps[1].label, 'Ended: exit code 3');
  assert.equal(t.counts.failed, 1);
  assert.equal(t.result.status, 'failed');
  assert.equal(txCalls('hwtask01'), 0, 'no session to fetch');
  const x = await s.api('/api/workers/hwtask01/transcript');
  assert.match(x.body.note, /task job/i);
});

test('an older Kriya Host: "Update Kriya Host on oldbox to see this"', async () => {
  for (const what of ['timeline', 'transcript']) {
    const r = await s.api(`/api/workers/hwold001/${what}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.note, /^Update Kriya Host on oldbox to see this/);
    assert.equal(r.body.host.outdated, true);
  }
  assert.equal(s.oldbox.calls.filter((c) => c.op === 'worker.transcript').length, 0, 'no proto 2: not even asked');
});

describe('red team', () => {
  test('a worker (its session token) can call neither verb', async () => {
    for (const v of ['worker_timeline', 'worker_transcript']) {
      const r = await s.verb(v, { worker_id: 'hwdone01' }, WORKER);
      assert.notEqual(r.status, 200, `${v}: ${JSON.stringify(r.body)}`);
    }
  });

  test('a host worker (its MCP token) has no such tool', async () => {
    const r = await fetch(`${s.base}/hw/mcp`, { method: 'POST', headers: { authorization: `Bearer ${HW_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    const tools = ((await r.json()) as any).result.tools.map((t: any) => t.name);
    assert.ok(!tools.some((n: string) => /transcript|timeline/.test(n)), tools.join());
    const c = await fetch(`${s.base}/hw/mcp`, { method: 'POST', headers: { authorization: `Bearer ${HW_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'worker_transcript', arguments: { worker_id: 'hwlive01' } } }) });
    assert.doesNotMatch(JSON.stringify(await c.json()), /nvidia-smi/);
  });

  test('without the panel (no cookie, no panel token): refused', async () => {
    assert.notEqual((await s.api('/api/workers/hwdone01/transcript', { cookie: false })).status, 200);
    assert.notEqual((await s.api('/api/workers/hwdone01/timeline', { cookie: false, panel: false })).status, 200);
  });

  test("another agent's host worker on the same machine: refused, and never asked of the machine", async () => {
    const before = txCalls('hwother1');
    for (const what of ['timeline', 'transcript']) {
      const r = await s.api(`/api/workers/hwother1/${what}`);
      assert.equal(r.status, 404, JSON.stringify(r.body));
    }
    const v = await s.verb('worker_transcript', { worker_id: 'hwother1' });
    assert.notEqual(v.status, 200);
    assert.equal(txCalls('hwother1'), before);
  });

  test('a session the machine refuses (not recorded for that job): the refusal is said, nothing else shown', async () => {
    const sess = s.box.sessions.get('hwlive01')!;
    s.box.sessions.delete('hwlive01');
    try {
      fs.rmSync(path.join(s.hostsState, 'host-workers', 'hwlive01'), { recursive: true, force: true });
      const r = await s.api('/api/workers/hwlive01/transcript');
      assert.equal(r.status, 200);
      assert.equal(r.body.total, 0);
      assert.match(r.body.note, /no session recorded/);
    } finally {
      s.box.sessions.set('hwlive01', sess);
    }
  });

  test('a machine that answers with another session is not believed', async () => {
    const sess = s.box.sessions.get('hwlive01')!;
    s.box.sessions.set('hwlive01', { sid: '99999999-2222-4333-8444-555555555555', data: '{"type":"user","message":{"content":"someone else"}}\n' });
    try {
      fs.rmSync(path.join(s.hostsState, 'host-workers', 'hwlive01'), { recursive: true, force: true });
      const r = await s.api('/api/workers/hwlive01/transcript?full=1');
      assert.ok(!JSON.stringify(r.body).includes('someone else'));
      assert.match(r.body.note, /another session/);
    } finally {
      s.box.sessions.set('hwlive01', sess);
    }
  });
});
