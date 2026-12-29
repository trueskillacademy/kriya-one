import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { deliveryRig, sleep } from './deliveryrig.ts';

// NOTIF1: what workers finish reaches the inbox, each once: several at the same time, and when the server ends between
// a worker's finish and the end of its turn. The real worker loop on a fake Claude Code in real tmux.

const rig = deliveryRig('notif');
before(() => rig.start());
after(() => rig.end());

const start = async (names: string[]) => {
  const ids = await Promise.all(names.map((n) => rig.worker(n)));
  await rig.until('all brief turns run', () => ids.every((id) => rig.prompts(id).length === 1));
  return ids;
};

test('four workers finish together: four reports, each once', { timeout: 60_000 }, async () => {
  const ids = await start(['a1', 'a2', 'a3', 'a4']);
  await Promise.all(ids.map((id) => rig.call('finish', id, `report of ${id}`)));
  ids.forEach(rig.release);
  await rig.until('all reports', async () => (await Promise.all(ids.map(rig.finished))).every((f) => f.length === 1));
  await sleep(1000);
  for (const id of ids) {
    const f = await rig.finished(id);
    assert.equal(f.length, 1);
    assert.match(f[0]!.text, new RegExp(`report of ${id}`));
  }
});

test('the server ends after they called finish and before their turns ended: every report still arrives, once', { timeout: 60_000 }, async () => {
  const ids = await start(['b1', 'b2', 'b3']);
  await Promise.all(ids.map((id) => rig.call('finish', id, `report of ${id}`)));
  await rig.crash();
  ids.forEach(rig.release); // their turns end while no server runs
  await rig.start();
  await rig.until('all reports', async () => (await Promise.all(ids.map(rig.finished))).every((f) => f.length === 1), 15_000);
  // Another restart: not again.
  await rig.call('flush');
  await rig.crash();
  await rig.start();
  await sleep(1500);
  for (const id of ids) assert.equal((await rig.finished(id)).length, 1);
});

test('a finished worker whose report has not arrived is flagged by the watchdog', { timeout: 60_000 }, async () => {
  const [id] = await start(['c1']);
  await rig.call('finish', id, 'report');
  // Its turn goes on (a command still runs), so the report waits for its end.
  const item = async (inMs: number) => ((await rig.call('snapshot', inMs)).active as { label: string; flags: string[] }[]).find((a) => a.label.includes(id!));
  assert.deepEqual((await item(0))?.flags ?? [], []);
  const late = await item(3 * 60_000);
  assert.ok(late?.flags.some((f) => /finished \(done\).*report has not reached you/.test(f)), JSON.stringify(late));
  rig.release(id!);
  await rig.until('the report', async () => (await rig.finished(id!)).length === 1);
  assert.equal(await item(3 * 60_000), undefined, 'reported: nothing in flight');
});
