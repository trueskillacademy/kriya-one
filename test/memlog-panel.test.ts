import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// MEM2 (0.4.14): what the panel's memory change log needs from server/memlog.ts, read without blocking the server:
// the log (async), who made each change as a kind (the assistant, a worker, you, outside Kriya), and one change's
// content before and after, for the diff view.

const HOME = tmpDir('kriya-memlog-panel-');
process.env.UPA_HOME = HOME;
const { paths } = await import('../server/config.ts');
fs.mkdirSync(paths.memory, { recursive: true });
const f = (n: string) => path.join(paths.memory, n);
fs.writeFileSync(f('car.md'), '---\nname: car\n---\n\nRed Skoda.\n');
const memlog = await import('../server/memlog.ts');
after(() => memlog._reset());

test('kindOf: the assistant, a worker, you (the panel, its undo), outside Kriya', () => {
  assert.equal(memlog.kindOf('assistant'), 'assistant');
  assert.equal(memlog.kindOf('assistant (undo)'), 'assistant');
  assert.equal(memlog.kindOf('worker 0414-misc'), 'worker');
  assert.equal(memlog.kindOf('worker abc (undo)'), 'worker');
  assert.equal(memlog.kindOf('you (panel)'), 'you');
  assert.equal(memlog.kindOf('you (panel, undo)'), 'you');
  assert.equal(memlog.kindOf('outside Kriya'), 'outside');
  assert.equal(memlog.kindOf('something else'), 'outside');
});

test('logAsync: the same as log, newest first, with kind; an empty log on a fresh install', async () => {
  assert.deepEqual(await memlog.logAsync(), [], 'no log file yet');
  memlog.init({ everyMs: 0 });
  fs.writeFileSync(f('car.md'), '---\nname: car\n---\n\nBlue Skoda.\n');
  memlog.scan('worker w1');
  fs.writeFileSync(f('tea.md'), '# Tea\n\nGreen.\n');
  memlog.scan('assistant', { flagged: true });
  const l = await memlog.logAsync({ limit: 10 });
  assert.deepEqual(l.map((e) => [e.file, e.op, e.kind, !!e.flagged]), [
    ['memory/tea.md', 'created', 'assistant', true],
    ['memory/car.md', 'edited', 'worker', false],
  ]);
  assert.deepEqual(l.map((e) => e.id), memlog.log({ limit: 10 }).map((e) => e.id));
  assert.equal((await memlog.logAsync({ file: 'car.md' })).length, 1);
  assert.equal((await memlog.logAsync({ limit: 1 })).length, 1);
});

test('change: one change\'s text before and after (a created file: before is empty); unknown id: 404', async () => {
  const [tea, car] = await memlog.logAsync();
  const c = await memlog.change(car!.id);
  assert.equal(c.before, '---\nname: car\n---\n\nRed Skoda.\n');
  assert.equal(c.after, '---\nname: car\n---\n\nBlue Skoda.\n');
  assert.equal(c.entry.id, car!.id);
  assert.equal(c.entry.kind, 'worker');
  const t = await memlog.change(tea!.id);
  assert.equal(t.before, null);
  assert.equal(t.after, '# Tea\n\nGreen.\n');
  await assert.rejects(memlog.change('ml-nope'), (e: any) => e instanceof memlog.MemLogError && e.status === 404);
});

test('change: a very large file is cut (the panel shows the start), and says so', async () => {
  fs.writeFileSync(f('big.md'), 'x\n'.repeat(400_000));
  const [e] = memlog.scan('assistant');
  const c = await memlog.change(e!.id);
  assert.ok(c.after!.length <= 256 * 1024);
  assert.equal(c.cut, true);
});
