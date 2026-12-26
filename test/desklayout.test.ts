import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-expect-error a page's module, plain JavaScript
import { boxOf, cellAt, FIRST, gridOf, placeIcons, placeWidgets } from '../web/universe/desklayout.js';

// The OS view's desktop: where icons and widgets stand (web/universe/desklayout.js), at the sizes it is made for.

const SIZES = [[1280, 720], [1440, 900], [1920, 1080]] as const;
/** The desktop is what the bar (34 px) and the dock's strip (88 px) leave. */
const desk = (w: number, h: number) => [w, h - 34 - 88] as const;
const ids = Array.from({ length: 13 }, (_, i) => `a${i}`);
const over = (a: any, b: any) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

for (const [W, H] of SIZES) {
  test(`${W}x${H}: nothing lies on anything else, nothing outside, Kriya's window has its corner`, () => {
    const [w, h] = desk(W, H);
    const icons = placeIcons(ids, {}, w, h);
    const grid = gridOf(w, h, icons.width);
    const at = placeWidgets(FIRST, grid, true);
    const boxes = [
      ...ids.map((id) => ({ id, x: icons.at[id][0], y: icons.at[id][1], width: 116, height: 88 })),
      ...FIRST.filter((x: any) => at[x.id]).map((x: any) => ({ id: x.id, ...boxOf(x.size, at[x.id], grid) })),
      { id: 'kriya', x: w - 16 - 314, y: 14, width: 314, height: 2 * grid.ch + 14 },
    ];
    for (const [i, a] of boxes.entries()) {
      assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.width <= w && a.y + a.height <= h, `${a.id} is outside: ${JSON.stringify(a)}`);
      for (const b of boxes.slice(i + 1)) assert.ok(!over(a, b), `${a.id} on ${b.id}`);
    }
    assert.ok(FIRST.every((x: any) => at[x.id]), `all seven have a place: ${JSON.stringify(at)}`);
  });
}

test('icons moved by hand keep their place, inside a smaller screen too; the others stay in their columns', () => {
  const free = placeIcons(ids, {}, 1920, 958).at;
  const at = placeIcons(ids, { a3: [900, 400], a4: [1800, 900] }, 1280, 598).at;
  assert.deepEqual(at.a3, [900, 400]);
  assert.deepEqual(at.a4, [1160, 502]);
  assert.deepEqual(placeIcons(ids, { a3: [900, 400] }, 1920, 958).at.a5, free.a5);
});

test('a widget dropped on another takes its place, and the other moves on', () => {
  const grid = gridOf(1920, 958, 252);
  const box = boxOf('M', { c: 2, r: 1 }, grid);
  assert.deepEqual(cellAt('M', box.x + 30, box.y - 20, grid), [2, 1]);
  assert.deepEqual(cellAt('M', -500, 9000, grid), [grid.cols - 2, grid.rows - 1], 'never outside');
  const list = FIRST.map((x: any) => (x.id === 'autos' ? { ...x, at: [2, 1], moved: 1 } : x));
  const at = placeWidgets(list, grid, true);
  assert.deepEqual(at.autos, { c: 2, r: 1 });
  assert.ok(at.workers && !(at.workers.c === 2 && at.workers.r === 1));
});

test('no room: the widget has no place, instead of lying on another', () => {
  const at = placeWidgets(FIRST, { cols: 2, rows: 3 }, true);
  assert.equal(Object.values(at).filter(Boolean).length, 1);
  assert.deepEqual(placeWidgets(FIRST, { cols: 0, rows: 4 }, false).clock, null);
});
