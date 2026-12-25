import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';

// Kriya Universe's rules without a page: web/universe/universelib.js (where the screen goes, what Kriya's window shows) and
// the test app's lines, web/universe/apps/test/model.js (every step whole or not at all; undo leaves the person's own).

const WEB = path.resolve(import.meta.dirname, '..', 'web', 'universe');
const load = (f: string) => import(pathToFileURL(path.join(WEB, f)).href) as Promise<any>;
const { follows, needs, nextApp, resultKey, small, standAt, view, elsewhere, undoView } = await load('universelib.js');
const { model } = await load('apps/test/model.js');

describe('where the screen goes', () => {
  test('the person comes along when they watch; not from another app, not while typing', () => {
    assert.equal(follows({ front: null, kAt: null, hands: false }, 'a'), true);
    assert.equal(follows({ front: 'a', kAt: 'a', hands: false }, 'b'), true);
    assert.equal(follows({ front: 'c', kAt: 'a', hands: false }, 'b'), false);
    assert.equal(follows({ front: 'a', kAt: 'a', hands: true }, 'b'), false);
    assert.equal(follows({ front: 'a', kAt: 'a', hands: true }, 'a'), true);
  });
  test('the next app goes round, in the order of the bar, over the open ones', () => {
    const o = ['a', 'b', 'c', 'd'];
    assert.equal(nextApp(o, ['d', 'a', 'c'], 'a', 1), 'c');
    assert.equal(nextApp(o, ['d', 'a', 'c'], 'd', 1), 'a');
    assert.equal(nextApp(o, ['d', 'a', 'c'], 'a', -1), 'd');
    assert.equal(nextApp(o, ['b'], null, 1), 'b');
    assert.equal(nextApp(o, [], null, 1), null);
  });
  test('Kriya’s window stands where the person put it, inside the desk, and steps aside for the cell they are in', () => {
    const desk = { w: 1280, h: 756 };
    const size = { w: 324, h: 300 };
    const at = { right: 12, top: 92 };
    assert.deepEqual(standAt({ at, size, desk, cell: null }), { x: 944, y: 92 });
    assert.deepEqual(standAt({ at, size, desk, cell: { x: 100, y: 100, w: 64, h: 20 } }), { x: 944, y: 92 }, 'a cell elsewhere');
    const cell = { x: 1000, y: 200, w: 64, h: 20 };
    assert.deepEqual(standAt({ at, size, desk, cell }), { x: 664, y: 92 }, 'beside the cell');
    assert.deepEqual(standAt({ at: { right: 5000, top: 5000 }, size, desk, cell: null }), { x: 0, y: 382 }, 'inside, above the bar');
    assert.deepEqual(standAt({ at, size, desk: { w: 700, h: 400 }, cell: null }), { x: 364, y: 26 }, 'a smaller desk');
    assert.equal(standAt({ at, size, desk: { w: 330, h: 380 }, cell: { x: 0, y: 0, w: 330, h: 300 } }).hides, true);
  });
  test('small: only a question opens it; work, results and the microphone are marked on the button', () => {
    assert.equal(needs({ phase: 'working' }, { step: 'session' }), null);
    assert.equal(needs({ phase: 'done' }, { step: 'session' }), null);
    assert.equal(needs({ phase: 'asking', ask: { id: 'q1' } }, { step: 'session' }), 'ask:q1');
    assert.equal(needs(null, { step: 'start', start: { mode: 'soon' } }), null, 'it starts by itself');
    assert.equal(needs(null, { step: 'start', start: { mode: 'first' } }), 'start:first');
    const busy = small({ title: 'Listening', work: { title: 'Working in Sheet', stop: true, icon: 'spin' } }, null, '');
    assert.deepEqual([busy.look, busy.stop, busy.label], ['busy', true, 'Kriya. works: Working in Sheet. Listening']);
    const done = { title: 'Muted', work: { title: 'The totals are in', icon: 'check' } };
    assert.equal(small(done, null, '').look, 'new');
    assert.equal(small(done, null, resultKey(done)).look, '', 'seen');
    assert.deepEqual(small(done, null, resultKey(done), 'Say it again.').label, 'Kriya. Say it again. Muted');
    assert.equal(small({ title: 'Muted', work: { title: 'Send it?', stop: true } }, 'ask:q1', '').look, 'ask');
  });
});

describe('what Kriya’s window shows', () => {
  const state = (o: object) => ({ phase: 'idle', job: null, waiting: [], ask: null, note: null, undo: null, redo: null, ...o });
  const page = (o: object = {}) => ({ step: 'session', mic: 'listening', muted: false, front: 'a', nameOf: (x: string) => x.toUpperCase(), ...o });
  const job = (o: object = {}) => ({ id: 'j', title: 'Sales and notes', state: 'running', steps: 2, sent: [], parts: [{ app: 'a', s: 'working', t: 'adds rows' }, { app: 'b', s: 'waiting', t: 'waits' }], ...o });
  test('working: a line per app, Stop, and Show for an app that is not on the screen', () => {
    const w = view(state({ phase: 'working', job: job({ parts: [{ app: 'a', s: 'working', t: 'x' }, { app: 'b', s: 'done', t: 'y' }, { app: 'c', s: 'waiting', t: 'z' }] }) }), page()).work;
    assert.equal(w.stop, true);
    assert.deepEqual(w.rows.map((r: any) => [r.name, r.show]), [['A', false], ['B', true], ['C', false]]);
  });
  test('a question that needs a click says so; sending may be said, only while it listens', () => {
    const ask = { id: 'q', question: 'Send it?', detail: '', recipients: ['priya@example.com'], warnings: [], voiceAllowed: true };
    const sent = view(state({ phase: 'asking', job: job(), ask }), page()).work;
    assert.match(sent.sub, /To priya@example\.com/);
    assert.match(sent.fine, /Or say/);
    assert.equal(view(state({ phase: 'asking', job: job(), ask }), page({ muted: true })).work.fine, '');
    assert.match(view(state({ phase: 'asking', job: job(), ask: { ...ask, voiceAllowed: false } }), page()).work.fine, /needs a click/);
  });
  test('stopped: what is left is said; Undo only when there is something', () => {
    const s = view(state({ phase: 'stopped', job: job({ state: 'stopped' }), undo: 'Sales' }), page()).work;
    assert.match(s.sub, /still there/);
    assert.deepEqual(s.acts.map((a: any) => a[0]), ['go-on', 'undo']);
    assert.deepEqual(view(state({ phase: 'stopped', job: job({ state: 'stopped', steps: 0 }) }), page()).work.acts.map((a: any) => a[0]), ['go-on']);
  });
  test('the Undo button, and where the last change is', () => {
    assert.deepEqual(undoView(state({ phase: 'working' })), { label: 'Stop and undo', on: true });
    assert.deepEqual(undoView(state({ undo: 'Sales' })), { label: 'Undo: Sales', on: true });
    assert.equal(undoView(state({})).on, false);
    const done = state({ phase: 'done', job: job({ state: 'done', sent: [{ app: 'b', label: 'x' }] }) });
    assert.deepEqual([elsewhere(done, 'a', false), elsewhere(done, 'b', false), elsewhere(done, 'a', true)], ['b', null, null]);
  });
  test('it never talks back: what Kriya has to say is text only', () => {
    for (const f of ['universe.js', 'universelib.js', 'panels/canvas.js', 'panels/workers.js', 'frame.js']) assert.doesNotMatch(fs.readFileSync(path.join(WEB, f), 'utf8'), /\bspeak\b|\bsay\(S\.|speechSynthesis|voice\/tts|, say,/, f);
    assert.doesNotMatch(fs.readFileSync(path.join(WEB, 'universe.js'), 'utf8'), /\{ ear[^}]*\bsay\b[^}]*\} = wireListening/);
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
