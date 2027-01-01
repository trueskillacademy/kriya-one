import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keptOf, windowOf } from '../server/oswindow.ts';

// A window without the usual frame (PHONEFRAME1): a thin edge, the app's page fills it and keeps its proportions, and a strip
// beside it has the buttons. Who may have one (server/oswindow.ts), where it stands (web/universe/winrect.js) and what its page
// may tell it (web/universe/thinwin.js).

const { EDGE, freePlace, grown, keepRect, pulled, shifted, stripPlace, winRect } = await import('../web/universe/winrect.js' as any);
const { cleanInfo } = await import('../web/universe/thinwin.js' as any);
const win = { width: 360, height: 780, frame: 'thin' };
const phone = { window: win };
const turned = { window: win, shape: { width: 780, height: 360 } };
const AREA = { w: 1440, h: 778 };
const ratio = (r: any) => (r.w - 2 * EDGE) / (r.h - 2 * EDGE);
const inside = (r: any, a: any) => r.x >= 10 && r.y >= 8 && r.x + r.w <= a.w - 10 && r.y + r.h <= a.h;
const like = (r: any, app: any) => {
  const s = app.shape ?? app.window;
  assert.ok(Math.abs((r.w - 2 * EDGE) - (r.h - 2 * EDGE) * (s.width / s.height)) <= 1, `${JSON.stringify(r)} is not ${s.width}:${s.height}`);
};

test('only a built-in tool may leave its title bar out', () => {
  assert.deepEqual(windowOf(win), { width: 360, height: 780 }, 'as any manifest is read');
  assert.deepEqual(windowOf(win, true), win);
  assert.deepEqual(windowOf({ frame: 'thin' }, true), null, 'nothing without proportions');
  const narrow = { width: 190, height: 400, of: '300x650' };
  assert.equal(keptOf(narrow), null, 'no other window is that narrow');
  assert.equal(keptOf(narrow, () => true)?.width, 190);
  for (const frame of ['none', true, 'THIN', {}, ['thin']]) assert.deepEqual(windowOf({ ...win, frame }, true), { width: 360, height: 780 });
});

test('the page keeps its proportions in every area, upright and turned; filling is as large as fits', () => {
  for (const app of [phone, turned]) for (const area of [AREA, { w: 900, h: 500 }, { w: 420, h: 700 }, { w: 2500, h: 1400 }]) for (const fills of [undefined, true]) {
    const r = winRect(app, fills, area);
    like(r, app);
    assert.ok(inside(r, area), JSON.stringify([r, area]));
    assert.equal(r.whole, false, 'the desktop is always left around it');
  }
  const big = winRect(phone, true, AREA);
  assert.ok(big.h >= AREA.h - 10, 'as large as fits');
  assert.ok(winRect(phone, undefined, { w: 0, h: 0 }).w >= 0, 'before the page has a size');
});

test('turned: the same long side round the same middle, and back exactly', () => {
  const kept = { width: 276, height: 600, of: '360x780', cx: 0.3, cy: 0.5 };
  const up = winRect(phone, undefined, AREA, null, kept);
  const side = winRect(turned, undefined, AREA, null, kept);
  assert.equal(up.h, side.w);
  assert.ok(Math.abs(up.x + up.w / 2 - side.x - side.w / 2) <= 1 && Math.abs(up.y + up.h / 2 - side.y - side.h / 2) <= 1);
  assert.deepEqual(winRect(phone, undefined, AREA, null, kept), up);
});

test('pulled at a corner: proportions stay, the opposite corner stays, inside the area, not too small', () => {
  for (const app of [phone, turned]) {
    const from = winRect(app, undefined, AREA, null, { width: 230, height: 500, of: '360x780' });
    for (const how of ['ne', 'nw', 'se', 'sw']) for (const [dx, dy] of [[60, 20], [-50, -90], [0, 40], [3000, 3000], [-3000, -3000], [3000, -3000]]) {
      const r = pulled(from, how, dx, dy, AREA, null, app);
      like(r, app);
      assert.ok(inside(r, AREA), JSON.stringify([how, dx, dy, r]));
      if (how.includes('e')) assert.equal(r.x, from.x);
      else assert.equal(r.x + r.w, from.x + from.w);
      if (how.includes('s')) assert.equal(r.y, from.y);
      else assert.equal(r.y + r.h, from.y + from.h);
      assert.ok(Math.min(r.w, r.h) >= 180, JSON.stringify(r));
      const rec = keepRect(r, AREA, app, null, from);
      const on = keptOf(rec, () => true);
      assert.ok(on?.cx !== undefined && (!rec.width || on.width === rec.width), 'the server keeps it');
      const again = winRect(app, false, AREA, null, rec);
      assert.ok(['x', 'y', 'w', 'h'].every((k) => Math.abs(again[k] - r[k]) <= 1), JSON.stringify([again, r]));
    }
  }
});

test('by the keys, moved, and beside others', () => {
  const from = winRect(phone, undefined, AREA, null, { width: 230, height: 500, of: '360x780' });
  const r = grown(from, 20, phone);
  like(r, phone);
  assert.equal(r.h, from.h + 20);
  assert.deepEqual([shifted(from, 9000, 9000, AREA).w, inside(shifted(from, 9000, 9000, AREA), AREA)], [from.w, true]);
  const moved = keepRect(shifted(winRect(phone, undefined, AREA), 200, 0, AREA), AREA, phone, null, winRect(phone, undefined, AREA));
  assert.equal(moved.width, undefined, 'moving keeps no size, also where the screen is too small for its own');
  const at = freePlace(winRect(phone, undefined, AREA), [{ x: 300, y: 50, w: 700, h: 600 }], AREA);
  like(winRect(phone, undefined, AREA, null, at), phone);
});

test('the strip: beside the phone, never off the area, not under Kriya’s window; the long way round when it is turned', () => {
  const hit = (a: any, b: any) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  const size = { long: 420, thick: 44 };
  for (const app of [phone, turned]) for (const cx of [0, 0.3, 0.5, 1]) for (const her of [null, { x: 1060, y: 300, w: 360, h: 460 }, { x: 10, y: 8, w: 360, h: 460 }]) {
    const r = winRect(app, undefined, AREA, null, { width: 230, height: 500, of: '360x780', cx, cy: 0.5 });
    const s = stripPlace(r, size, AREA, [her]);
    assert.ok(s.x >= 0 && s.y >= 0 && s.x + s.w <= AREA.w && s.y + s.h <= AREA.h, JSON.stringify([r, s]));
    assert.ok(!hit(s, r), 'not over the picture where there is room');
    if (her) assert.ok(!hit(s, her), JSON.stringify([s, her]));
  }
  assert.equal(stripPlace(winRect(phone, undefined, AREA), size, AREA).side, 'right');
  assert.equal(stripPlace(winRect(turned, undefined, AREA), size, AREA).side, 'bottom');
  const tight = stripPlace({ x: 10, y: 8, w: 200, h: 420 }, size, { w: 220, h: 430 });
  assert.ok(tight.x >= 0 && tight.x + tight.w <= 220 && tight.y + tight.h <= 430, 'no room at all: over the phone, but there');
});

test('what the page tells its window is checked', () => {
  assert.deepEqual(cleanInfo({ shape: { width: 1080, height: 2400 } }).shape, { width: 1080, height: 2400 });
  for (const shape of [null, {}, { width: 0, height: 5 }, { width: 1, height: 9000 }, { width: '5', height: 5 }, { width: NaN, height: 1 }, { width: 5000, height: 100 }, { width: Infinity, height: Infinity }]) assert.equal(cleanInfo({ shape }).shape, undefined, JSON.stringify(shape));
  const c = cleanInfo({ controls: [
    { id: 'back', label: 'Back', icon: 'nav-back', off: true }, { id: 'x y', label: 'no' }, { id: 'n' }, null, 7,
    { id: 'vol', label: 'Volume', kind: 'range', value: 400 }, { id: 'big', label: 'x'.repeat(500), icon: '<svg onload=1>', on: true },
  ] }).controls;
  assert.deepEqual(c.map((x: any) => x.id), ['back', 'vol', 'big']);
  assert.equal(c[0].off, true);
  assert.equal(c[1].value, 100);
  assert.ok(c[2].label.length <= 80 && !c[2].icon && c[2].on === true);
  assert.equal(cleanInfo({ controls: Array.from({ length: 99 }, (_, i) => ({ id: `i${i}`, label: 'x' })) }).controls.length, 10);
  assert.deepEqual(cleanInfo({ items: [{ id: 'a', label: 'A', on: true }, { label: 'just words' }, { id: 'b' }] }).items, [{ id: 'a', label: 'A', on: true }, { label: 'just words', on: false }]);
  const who = { tone: 'kriya', text: 'Kriya is using it', id: 'ctl', action: 'Take over' };
  assert.deepEqual(cleanInfo({ who }).who, who);
  for (const bad of [null, { ...who, tone: 'root' }, { ...who, id: '' }, { ...who, text: 7 }, 'kriya']) assert.equal(cleanInfo({ who: bad }).who, null);
  assert.deepEqual(cleanInfo('x'), {});
  assert.deepEqual(cleanInfo({ near: 'keys', html: '<b>' }), { near: 'keys' });
});
