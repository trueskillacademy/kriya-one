import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// NOTIF1 for host workers: a finish report whose folder was still being copied back when the server ended, and a report
// that arrives twice because its sender didn't hear the first answer.

const ROOT = tmpDir('kriya-hostreport-');
process.env.UPA_HOME = path.join(ROOT, 'home');
process.env.HOSTS_ROOT = path.join(ROOT, 'hosts');
const { paths } = await import('../server/hosts/config.ts');
const hw = await import('../server/hosts/hostworkers.ts');
const { store } = await import('../server/store.ts');
store.load();
const relayIn = await import('../server/hostworkers.ts');
after(() => hw.shutdown());

const at = new Date(Date.now() - 5 * 60_000).toISOString();
const worker = (id: string, more: object) => ({
  id, agent: 'one', approvalId: '', name: id, task: 't', approach: '', verification: '', folder: path.join(ROOT, 'job'), extraDirs: [], model: 'sonnet', effort: 'low', allow: [],
  status: 'done', progress: [], result: { status: 'done', summary: 'built', verification: 'ran it', outputs: [] }, pending: [], briefSent: true, nudges: 0, awaitingAnswer: false, finishedThisTurn: true,
  turn: null, sessionId: 's', token: `t-${id}`, createdAt: at, finishedAt: at, ...more,
});

test('a report that was due when the server ended is on its way after the start, once; one that was sent is not', () => {
  fs.mkdirSync(path.dirname(paths.hostWorkers), { recursive: true });
  fs.writeFileSync(paths.hostWorkers, JSON.stringify({ workers: [worker('hwdue001', { reportDue: { status: 'done', text: 'Summary: built', at } }), worker('hwsent01', {})], relays: [], usedApprovals: [] }));
  // The agent is there, but takes nothing yet (not linked): the reports wait.
  fs.mkdirSync(paths.agent('one'), { recursive: true });
  fs.writeFileSync(path.join(paths.agent('one'), 'agent.json'), JSON.stringify({ id: 'one', name: 'one' }));
  hw.init();
  hw._reset(); // read from disk again: saved in one piece
  assert.deepEqual(hw.pendingRelays().map((r) => r.from), ['host worker "hwdue001" (hwdue001) finished: done']);
  assert.ok(!hw.find('hwdue001')!.reportDue);
  hw.init();
  assert.equal(hw.pendingRelays().length, 1, 'not again at the next start');
  // Until the agent has it, its view says since when (the watchdog flags it after 2 minutes).
  assert.ok(hw.view(hw.find('hwdue001')!).reportSince);
  assert.equal(hw.view(hw.find('hwsent01')!).reportSince, undefined);
});

test('the inbox has a report on disk before the sender may forget it, and one time only', () => {
  const r = { id: 'e_1', worker_id: 'hwdue001', status: 'done', from: 'host worker "x" (hwdue001) finished: done', text: 'Summary: built' };
  relayIn.receiveRelay(r);
  const disk = () => JSON.parse(fs.readFileSync(path.join(process.env.UPA_HOME!, 'state', 'state.json'), 'utf8')).inbox.length;
  assert.equal(disk(), 1);
  assert.equal(relayIn.receiveRelay(r).duplicate, true);
  // The server ended after the inbox was saved and before the report was noted as seen: found there.
  relayIn.receiveRelay({ ...r, id: 'e_2' });
  assert.equal(store.state.inbox.length, 1);
});
