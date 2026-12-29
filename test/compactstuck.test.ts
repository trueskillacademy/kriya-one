import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { deliveryRig, sleep } from './deliveryrig.ts';

// COMPACT-STUCK1: a worker ended its turn at 86 % context with messages queued and was compacted; the new session showed
// an empty prompt, the queue was gone, its report was held back and nothing flagged it. The real worker loop
// (server/workers.ts) on a fake Claude Code in real tmux.

const rig = deliveryRig('compactstuck');
before(() => rig.start());
after(() => rig.end());

test('after a compaction the first prompt is brief + summary + queue, also when the new session loses it; the report goes out at once', { timeout: 90_000 }, async () => {
  // The brief's turn ends at 86 %; then the summary; then the fresh session loses the first prompt pasted into it.
  const id = await rig.worker('lost', 'hold:86', 'reply:86', 'drop', 'hold:3');
  await rig.until('the brief turn runs', () => rig.prompts(id).length === 1);
  await rig.call('finish', id, 'first report');
  assert.equal((await rig.call('message', id, 'Also add a chart.')).delivery, 'next-turn');
  await rig.call('message', id, 'And a table.');
  rig.release(id);

  await rig.until('its finish report, though messages wait', async () => (await rig.finished(id)).length === 1, 10_000);
  await rig.until('the prompt in the fresh session', () => rig.prompts(id).length === 3);
  assert.equal(rig.prompts(id, 'dropped.jsonl').length, 1, 'the first paste was lost');
  const [brief, summary, first] = rig.prompts(id);
  assert.match(summary!.text, /\[upa · housekeeping\]/);
  assert.notEqual(first!.sid, brief!.sid, 'a fresh session');
  assert.match(first!.text, /Write the lost report\.[\s\S]*SUMMARY: half of the report is written\.[\s\S]*Also add a chart\.[\s\S]*And a table\./);
  assert.match((await rig.finished(id))[0]!.text, /first report[\s\S]*2 messages/);

  // It reports again, once, and nothing is sent twice.
  await rig.call('finish', id, 'second report');
  rig.release(id);
  await rig.until('the second report', async () => (await rig.finished(id)).length === 2);
  await sleep(2500);
  assert.equal((await rig.finished(id)).length, 2);
  assert.equal(rig.prompts(id).length, 3);
});

test('stopped while it is compacted: the queue is kept, and a message resumes the worker with it', { timeout: 90_000 }, async () => {
  const id = await rig.worker('stopped', 'hold:86', 'hold:86');
  await rig.until('the brief turn runs', () => rig.prompts(id).length === 1);
  await rig.call('message', id, 'Use the new data.');
  rig.release(id);
  await rig.until('the summary turn runs', () => rig.prompts(id).length === 2);
  await rig.call('stop', id);
  const v = await rig.call('view', id);
  assert.equal(v.status, 'stopped');
  assert.equal(v.queued, 1, 'the message it never got is kept');
  await sleep(1000);
  assert.equal(rig.prompts(id).length, 2, 'stopped means stopped');

  assert.equal((await rig.call('message', id, 'Go on, please.')).delivery, 'resumed');
  await rig.until('the queue in one prompt', () => rig.prompts(id).length === 3);
  assert.match(rig.prompts(id)[2]!.text, /Use the new data\.[\s\S]*Go on, please\./);
});

test('a stopped worker with nothing waiting stays stopped', { timeout: 60_000 }, async () => {
  const id = await rig.worker('ended');
  await rig.until('the brief turn runs', () => rig.prompts(id).length === 1);
  await rig.call('stop', id);
  await assert.rejects(rig.call('message', id, 'Hello?'), /was stopped; spawn a new one/);
});

test('the server ends while a worker is compacted: the queue and the summary are not lost', { timeout: 90_000 }, async () => {
  const id = await rig.worker('crash', 'hold:86', 'hold:86', 'hold:3');
  await rig.until('the brief turn runs', () => rig.prompts(id).length === 1);
  await rig.call('message', id, 'Mind the deadline.');
  rig.release(id);
  await rig.until('the summary turn runs', () => rig.prompts(id).length === 2);
  await rig.call('flush');
  await rig.crash();
  await rig.start();
  rig.release(id);
  await rig.until('the first prompt of the fresh session', () => rig.prompts(id).length === 3);
  assert.match(rig.prompts(id)[2]!.text, /Write the crash report\.[\s\S]*SUMMARY: half of the report is written\.[\s\S]*Mind the deadline\./);
  assert.notEqual(rig.prompts(id)[2]!.sid, rig.prompts(id)[1]!.sid);
});

test('the watchdog flags a worker that is "working" on an empty prompt after 2 minutes, not before', { timeout: 60_000 }, async () => {
  const slow = deliveryRig('compactstuck-dog', { UPA_PROMPT_LOST_MS: '600000' });
  try {
    await slow.start();
    const id = await slow.worker('idle', 'drop');
    await slow.until('the prompt is lost', () => slow.prompts(id, 'dropped.jsonl').length === 1);
    await sleep(6000); // the session is looked at every 5 s
    const flags = async (inMs: number) => ((await slow.call('snapshot', inMs)).active as { label: string; flags: string[] }[]).find((a) => a.label.includes(id))!.flags;
    assert.deepEqual(await flags(0), []);
    const f = await flags(3 * 60_000);
    assert.ok(f.some((x) => /empty prompt/.test(x)), JSON.stringify(f));
    // Told at the next minute's look, not at the next 15-minute check, and once.
    const dog = async () => ((await slow.call('inbox')) as { from: string; text: string }[]).filter((i) => i.from === 'watchdog');
    assert.equal(await slow.call('urgent', 60_000), null);
    assert.equal((await dog()).length, 0);
    assert.equal((await slow.call('urgent', 3 * 60_000)).result, 'injected');
    assert.match((await dog())[0]!.text, /empty prompt for 3 min/);
    assert.equal(await slow.call('urgent', 4 * 60_000), null, 'not told again');
  } finally {
    await slow.end();
  }
});
