import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';

// The OS view's rules without a page: web/universe/universelib.js (where the screen goes; Kriya's window: kriyawindow.test.ts) and
// the test app's lines, web/universe/apps/test/model.js (every step whole or not at all; undo leaves the person's own).

const WEB = path.resolve(import.meta.dirname, '..', 'web', 'universe');
const load = (f: string) => import(pathToFileURL(path.join(WEB, f)).href) as Promise<any>;
const { asideFor, follows, nextApp, undoView } = await load('universelib.js');
const { model } = await load('apps/test/model.js');

describe('where the screen goes', () => {
  test('an app comes forward only when nothing is before the person: never pulled away', () => {
    assert.equal(follows({ front: null, kAt: null }, 'a'), true);
    assert.equal(follows({ front: 'a', kAt: 'a' }, 'b'), false, 'they watched, and stay');
    assert.equal(follows({ front: 'c', kAt: 'a' }, 'b'), false);
    assert.equal(follows({ front: 'a', kAt: 'a' }, 'a'), true);
    assert.equal(follows({ front: null, kAt: 'a' }, 'b'), false, 'they went to the desktop');
  });
  test('the next app goes round, in the order of the bar, over the open ones', () => {
    const o = ['a', 'b', 'c', 'd'];
    assert.equal(nextApp(o, ['d', 'a', 'c'], 'a', 1), 'c');
    assert.equal(nextApp(o, ['d', 'a', 'c'], 'd', 1), 'a');
    assert.equal(nextApp(o, ['d', 'a', 'c'], 'a', -1), 'd');
    assert.equal(nextApp(o, ['b'], null, 1), 'b');
    assert.equal(nextApp(o, [], null, 1), null);
  });
  test('what pages and lists leave to the small window: only when it stands at the right, and never half of the app', () => {
    const over = { x: 1090, y: 60, w: 314, h: 200 };
    assert.equal(asideFor('float', over, 1420), 332);
    assert.equal(asideFor('right', over, 1420), 0, 'fixed: the app is already narrower');
    assert.equal(asideFor('mini', over, 1420), 0);
    assert.equal(asideFor('float', { ...over, x: 20 }, 1420), 0, 'at the left it lies over the app');
    assert.equal(asideFor('float', null, 1420), 0, 'a phone');
    assert.equal(asideFor('float', { ...over, x: 300 }, 620), 0, 'a narrow window');
  });
  test('the Undo button', () => {
    const state = (o: object) => ({ phase: 'idle', undo: null, ...o });
    assert.deepEqual(undoView(state({ phase: 'working' })), { label: 'Stop and undo', on: true });
    assert.deepEqual(undoView(state({ undo: 'Sales' })), { label: 'Undo: Sales', on: true });
    assert.equal(undoView(state({})).on, false);
  });
});

describe('the test app’s lines', () => {
  const add = (text: string, value = 0) => ({ op: 'add', text, value });
  test('a step is one change, whole or not at all', async () => {
    const m = model({ numbers: true });
    const a = await m.do({ rev: 1, commands: [add('North', 120), add('South', 90)] });
    assert.deepEqual([a.ids, a.check, a.rev], [['L1', 'L2'], '2 lines, total 210', 2]);
    await assert.rejects(m.do({ rev: 2, commands: [add('East', 1), { op: 'set', id: 'L9', text: 'x' }] }), /no line L9/);
    assert.equal(m.items().length, 2);
    await assert.rejects(m.do({ rev: 2, commands: [{ op: 'fly' }] }), /There are add/);
  });
  test('undo and redo; what the person changed since stays, and is counted', async () => {
    const m = model();
    const a = await m.do({ rev: 1, commands: [add('one'), add('two')] });
    m.person({ op: 'set', id: 'L2', text: 'mine' });
    const u = m.undo(a.stepId);
    assert.deepEqual([u.undone, u.left, m.items().map((x: any) => x.text)], [true, 1, ['mine']]);
    assert.equal(m.redo(a.stepId).left, 1);
    assert.deepEqual(m.items().map((x: any) => x.text).sort(), ['mine', 'one']);
    assert.equal(m.undo('s99').undone, false);
  });
  test('a line the person changed after it was planned: a conflict, nothing is written over', async () => {
    const m = model();
    await m.do({ rev: 1, commands: [add('one')] });
    const planned = m.rev();
    m.person({ op: 'set', id: 'L1', text: 'mine' });
    const r = await m.do({ rev: planned, commands: [{ op: 'set', id: 'L1', text: 'theirs' }] });
    assert.match(r.conflict[0], /L1: the person made it “mine”/);
    assert.equal(m.items()[0].text, 'mine');
  });
  test('stopped in the middle: nothing of the step is there', async () => {
    const m = model();
    const p = m.do({ rev: 1, commands: [add('one'), { op: 'wait', ms: 15_000 }, add('two')] });
    await new Promise((r) => setTimeout(r, 60));
    assert.deepEqual(m.stop(), { rolledBack: true });
    assert.deepEqual([await p, m.items(), m.rev(), m.stop()], [{ stopped: true }, [], 1, { rolledBack: false }]);
  });
  test('sending asks first, and only the very same thing is sent after a yes', async () => {
    const m = model();
    const commands = [{ op: 'send', to: 'priya@example.com' }];
    const q = await m.do({ rev: 1, commands });
    assert.deepEqual([q.ask.target, m.items().length], ['priya@example.com', 0]);
    assert.ok((await m.do({ rev: 1, commands, approved: { action: 'mail.send', target: 'other@example.com' } })).ask);
    assert.equal((await m.do({ rev: 1, commands, approved: { action: 'mail.send', target: 'priya@example.com' } })).check, '1 lines');
    await assert.rejects(m.do({ rev: 1, commands: [...commands, add('x')] }), /alone/);
  });
});
