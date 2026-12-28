import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { canvasFront, typingWatch, TYPING_MS } from '../web/universe/canvasfront.js';

// When a page that Kriya shows brings the OS view's Whiteboard to the front (web/universe/canvasfront.js), without a browser.

const items = [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }];
const ev = (id: string | null, front = true, n = 1, list = items) => ({ type: 'canvas', items: list, ...(id ? { shown: { id, n, front } } : {}) });

describe('a page on the canvas comes to the front', () => {
  const make = () => {
    const s = { busy: false, ready: true, seen: true, got: [] as string[] };
    const c = canvasFront({ busy: () => s.busy, ready: () => s.ready, seen: () => s.seen, front: (i: any) => s.got.push(`front ${i.id}`), notice: (i: any, n: number) => s.got.push(`notice ${i.id} ${n}`) });
    return { s, c };
  };
  test('at once; other news of the canvas does nothing', () => {
    const { s, c } = make();
    c.heard(ev(null));
    c.heard(ev('a'));
    c.heard(ev(null));
    assert.deepEqual(s.got, ['front a']);
  });
  test('waits while the person is busy; of several only the last one comes', () => {
    const { s, c } = make();
    s.busy = true;
    c.heard(ev('a'));
    c.heard(ev('b'));
    assert.deepEqual([s.got, c.waits], [[], 'b']);
    s.busy = false;
    c.look();
    assert.deepEqual([s.got, c.waits], [['front b'], null]);
  });
  test('by itself once they have finished', async () => {
    const { s, c } = make();
    s.busy = true;
    c.heard(ev('a'));
    await new Promise((r) => setTimeout(r, 350));
    assert.deepEqual(s.got, []);
    s.busy = false;
    await new Promise((r) => setTimeout(r, 350));
    assert.deepEqual(s.got, ['front a']);
  });
  test('background work gives only a notice, also while the person types; one nobody can see waits', () => {
    const { s, c } = make();
    s.busy = true;
    c.heard(ev('a', false, 3));
    assert.deepEqual(s.got, ['notice a 3']);
    s.seen = false;
    c.heard(ev('b', false));
    assert.equal(s.got.length, 1);
    s.seen = true;
    c.look();
    assert.deepEqual(s.got, ['notice a 3', 'notice b 1']);
  });
  test('closed while it waited: it does not come', () => {
    const { s, c } = make();
    s.busy = true;
    c.heard(ev('a'));
    c.heard(ev(null, true, 1, [items[1]!]));
    s.busy = false;
    c.look();
    assert.deepEqual([s.got, c.waits], [[], null]);
  });
});

test('typing: until it is sent, the person goes elsewhere, or no key came for a while', () => {
  let now = 0;
  const line = { value: 'hello' };
  let active: unknown = line;
  const w = typingWatch({ now: () => now, active: () => active as any });
  assert.equal(w.on(), false);
  w.typed(line as any);
  assert.equal(w.on(), true);
  line.value = '';
  assert.equal(w.on(), false, 'sent');
  line.value = 'more';
  active = null;
  assert.equal(w.on(), false, 'elsewhere');
  active = line;
  now = TYPING_MS - 1;
  assert.equal(w.on(), true);
  now = TYPING_MS;
  assert.equal(w.on(), false, 'a while ago');
  w.typed(line as any);
  w.done();
  assert.equal(w.on(), false);
});
