import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { suggestWindow, windowOf } from '../server/oswindow.ts';
import { loadApps, parseApp } from '../server/universeapps.ts';

// How large an app's window is in the OS view and where it stands: what a manifest may say (server/oswindow.ts), and the one
// place that makes a rectangle of it (web/universe/winrect.js).

const { freePlace, isSized, keepRect, MEDIUM, pulled, shifted, TITLE, winRect } = await import('../web/universe/winrect.js' as any);
const { asideFor, touches } = await import('../web/universe/universelib.js' as any);
const calc = { window: { width: 360, height: 560 } };
const sheet = { window: { width: 1160, height: 720, fill: true } };
const AREA = { w: 1440, h: 778 };
const inside = (r: any, a: any) => r.x >= 10 && r.y >= 8 && r.x + r.w <= a.w - 10 && r.y + r.h <= a.h;

test('a manifest’s size: whole numbers between the smallest and the largest; anything else is left out', () => {
  assert.deepEqual(windowOf({ width: 360, height: 560 }), { width: 360, height: 560 });
  assert.deepEqual(windowOf({ width: 280, height: 1400, fill: true, x: 3 }), { width: 280, height: 1400, fill: true });
  for (const bad of [undefined, null, 'large', 7, [360, 560], {}, { width: 360 }, { width: '360', height: 560 }, { width: 360.5, height: 560 }, { width: 279, height: 560 }, { width: 2001, height: 560 }, { width: 360, height: 199 }, { width: 360, height: 1401 }, { width: NaN, height: 560 }, { width: -360, height: 560 }, { width: 360, height: Infinity }, { fill: 'yes' }])
    assert.equal(windowOf(bad), null, JSON.stringify(bad));
  assert.deepEqual(windowOf({ width: 5, height: 5, fill: true }), { fill: true }, 'the bad size goes, the rest stays');
});

test('app.json: the size comes along, a bad one doesn’t cost the app; every built-in app says its own', () => {
  const app = (window: unknown) => parseApp('x1', { id: 'x1', name: 'X', status: 'ready', module: 'app.js', window })!;
  assert.deepEqual(app({ width: 400, height: 500 }).window, { width: 400, height: 500 });
  assert.equal(app('huge').window, null);
  const own = Object.fromEntries(loadApps().filter((a) => a.status === 'ready' && !a.hidden).map((a) => [a.id, a.window]));
  for (const [id, w] of Object.entries(own)) assert.ok(w?.width, `${id} has no window size`);
  assert.deepEqual(Object.keys(own).filter((id) => own[id]!.fill).sort(), ['document', 'presentation', 'sheet', 'whiteboard']);
  const tools = path.resolve(import.meta.dirname, '..', 'tools');
  for (const t of fs.readdirSync(tools)) {
    const m = JSON.parse(fs.readFileSync(path.join(tools, t, 'manifest.json'), 'utf8'));
    if (m.app) assert.ok(windowOf(m.window)?.width, `tools/${t} has no proper window size`);
  }
});

test('a small app stands in the middle at its own size; one without a size gets a medium window', () => {
  const r = winRect(calc, undefined, AREA);
  assert.deepEqual([r.w, r.h, r.whole, r.fills, r.can], [360, 560 + TITLE, false, false, true]);
  assert.ok(Math.abs(r.x * 2 + r.w - AREA.w) <= 1 && Math.abs(r.y - 8 - (AREA.h - r.y - r.h)) <= 1, JSON.stringify(r));
  for (const none of [{}, { window: null }, undefined]) assert.deepEqual([winRect(none, undefined, AREA).w, winRect(none, undefined, AREA).h], [MEDIUM.width, MEDIUM.height + TITLE]);
});

test('an app that fills, and the person’s choice over both', () => {
  assert.deepEqual(winRect(sheet, undefined, AREA), { x: 10, y: 8, w: 1420, h: 770, fills: true, whole: true, can: true });
  assert.deepEqual([winRect(sheet, false, AREA).w, winRect(sheet, false, AREA).h], [1160, 764]);
  assert.equal(winRect(calc, true, AREA).w, 1420);
});

test('a small area: the window shrinks to fit and stays inside; with nothing to choose there is no button', () => {
  for (const area of [{ w: 1440, h: 778 }, { w: 900, h: 500 }, { w: 420, h: 380 }, { w: 300, h: 250 }, { w: 1040, h: 700 }])
    for (const app of [calc, sheet, {}]) for (const c of [undefined, true, false]) assert.ok(inside(winRect(app, c, area), area), JSON.stringify([app, c, area]));
  assert.equal(winRect(calc, undefined, { w: 900, h: 400 }).h, 392);
  assert.deepEqual([winRect(calc, undefined, { w: 340, h: 400 }).can, winRect(calc, undefined, { w: 340, h: 400 }).whole], [false, true]);
  assert.ok(winRect(calc, undefined, { w: 0, h: 0 }).w >= 0, 'before the page has a size');
});

test('Kriya’s small window: an app it would lie on stands beside it; where that is too narrow its title bar stays free', () => {
  const her = { x: 1104, y: 62, w: 314, h: 460 };
  assert.deepEqual(winRect(calc, undefined, AREA, her), winRect(calc, undefined, AREA), 'it does not reach the calculator');
  const m = winRect({}, undefined, AREA, her);
  assert.ok(m.w === MEDIUM.width && m.x >= 10 && m.x + m.w <= her.x - 12, JSON.stringify(m));
  const wide = winRect({ window: { width: 1200, height: 600 } }, undefined, AREA, her);
  assert.deepEqual([wide.x, wide.w], [10, 1082], 'a little narrower rather than under it');
  const left = winRect({}, undefined, AREA, { ...her, x: 20 });
  assert.ok(left.x >= 20 + 314 + 12 && left.x + left.w <= 1430, JSON.stringify(left));
  const small = winRect({}, undefined, { w: 1000, h: 560 }, { ...her, x: 664 });
  assert.deepEqual([small.x, small.y, small.w], [50, 8, 900], 'no room beside it: at the top, her window starts below the title bar');
  assert.equal(winRect(sheet, undefined, AREA, her).w, 1420, 'an app that fills does not step aside');
});

test('Kriya’s small window: room is kept only where it reaches the app’s window', () => {
  const body = { width: 360, height: 560 };
  assert.equal(touches({ x: 700, y: 20, w: 360, h: 500 }, body), false);
  assert.equal(touches({ x: 100, y: 600, w: 360, h: 100 }, body), false);
  assert.equal(touches({ x: 300, y: 20, w: 360, h: 500 }, body), true);
  assert.equal(asideFor('float', null, 360), 0);
  assert.equal(asideFor('float', { x: 300, y: 20, w: 360, h: 500 }, 360), 62);
});

test('a first guess for a new app, from its description', () => {
  assert.deepEqual(suggestWindow('A calculator with large keys'), { width: 360, height: 560 });
  assert.deepEqual(suggestWindow('A packing list that checks itself'), { width: 480, height: 680 });
  assert.equal(suggestWindow('A dashboard of all my orders').width, 1080);
  for (const w of ['', 'Something else', 'timer', 'notes']) assert.ok(windowOf(suggestWindow(w)), w);
});

const HER = { x: 1104, y: 62, w: 314, h: 460 };
test('a pull at any edge: the opposite one stays, not under the smallest, not out of the area, up to Kriya’s small window', () => {
  const from = winRect(calc, undefined, AREA);
  const all = (r: any) => [r.x, r.y, r.x + r.w, r.y + r.h];
  const [l, t, R, b] = all(from);
  assert.deepEqual(all(pulled(from, 'e', 40, 99, AREA)), [l, t, R + 40, b]);
  assert.deepEqual(all(pulled(from, 'w', -40, 99, AREA)), [l - 40, t, R, b]);
  assert.deepEqual(all(pulled(from, 's', 99, 40, AREA)), [l, t, R, b + 40]);
  assert.deepEqual(all(pulled(from, 'n', 99, -40, AREA)), [l, t - 40, R, b]);
  assert.deepEqual(all(pulled(from, 'se', 30, 40, AREA)), [l, t, R + 30, b + 40]);
  assert.deepEqual(all(pulled(from, 'nw', -30, -40, AREA)), [l - 30, t - 40, R, b]);
  for (const how of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) for (const d of [-5000, 5000]) for (const e of [-5000, 5000]) for (const her of [null, HER]) {
    const r = pulled(from, how, d, e, AREA, her);
    assert.ok(inside(r, AREA) && r.w >= 280 && r.h >= 200 + TITLE, JSON.stringify([how, d, e, r]));
    if (her) assert.ok(r.x + r.w <= her.x - 12 || r.x >= her.x + her.w || r.y >= her.y + her.h, JSON.stringify([how, d, e, r]));
  }
});

test('what is kept puts the window back exactly there, also after the screen was smaller; the app’s own size says when it is old', () => {
  for (const area of [AREA, { w: 1920, h: 958 }, { w: 901, h: 577 }]) for (const how of ['n', 's', 'e', 'w', 'se', 'nw']) for (const d of [-60, -7, 33]) {
    const was = winRect(calc, undefined, area);
    const r = pulled(was, how, d, d, area);
    const kept = keepRect(r, area, calc, null, was);
    const now = winRect(calc, undefined, area, null, kept);
    assert.deepEqual([now.x, now.y, now.w, now.h], [r.x, r.y, r.w, r.h], JSON.stringify([area, how, d, kept]));
  }
  const kept = { width: 1100, height: 700, of: '360x560', cx: 0.5, cy: 0.5 };
  const small = { w: 700, h: 500 };
  assert.ok(inside(winRect(calc, undefined, small, null, kept), small));
  const shown = winRect(calc, undefined, { w: 900, h: 760 }, null, kept);
  assert.equal(shown.w, 880);
  assert.deepEqual([keepRect({ ...shown, h: 600 }, { w: 900, h: 760 }, calc, kept, shown).width], [1100], 'only its height was pulled: the width it had no room for is kept');
  assert.equal(isSized(calc, kept), true);
  const newer = { window: { width: 420, height: 500 } };
  assert.equal(isSized(newer, kept), false, 'the app got another size since');
  assert.equal(winRect(newer, undefined, AREA, null, kept).w, 420);
});

test('put by hand it stays where it is; only its buttons are never under Kriya’s small window', () => {
  const at = (cx: number, cy: number, width = 500, height = 400) => winRect(calc, undefined, AREA, HER, { width, height, of: '360x560', cx, cy });
  assert.deepEqual([at(0.3, 0.5).x, at(0.3, 0.5).w], [186, 500]);
  const r = at(0.8, 0.3);
  assert.ok(r.x + r.w <= HER.x || r.y >= HER.y + HER.h || r.y + TITLE <= HER.y || r.x + r.w - 190 >= HER.x + HER.w, JSON.stringify(r));
  assert.ok(inside(r, AREA));
});

test('a window that opens beside others: inside the area, off Kriya’s window, never over one of them entirely; a place of the person’s own stays', () => {
  const files = { window: { width: 1040, height: 660 } };
  for (const [area, her] of [[{ w: 1920, h: 958 }, { x: 1584, y: 62, w: 314, h: 149 }], [AREA, { x: 1104, y: 62, w: 314, h: 149 }], [{ w: 1200, h: 640 }, null]] as const) {
    const there: any[] = [winRect(calc, undefined, area, her)];
    for (const app of [files, calc, files, calc, files]) {
      const own = winRect(app, false, area, her);
      const at = freePlace(own, there, area, her);
      const r = winRect(app, false, area, her, at);
      assert.ok(inside(r, area), JSON.stringify([area, r]));
      if (her) assert.ok(!touches({ x: her.x - r.x, y: her.y - r.y, w: her.w, h: her.h }, { width: r.w, height: r.h }), JSON.stringify([her, r]));
      for (const o of there) assert.ok(Math.abs(o.x - r.x) >= 20 || Math.abs(o.y - r.y) >= 20, JSON.stringify([o, r]));
      if (there.length === 1) {
        const [o] = there;
        const wide = Math.max(0, Math.min(r.x + r.w, o.x + o.w) - Math.max(r.x, o.x));
        assert.ok(wide < o.w * 0.6 || r.y >= o.y + TITLE || r.y + r.h <= o.y, `the first is still seen, its title bar at least: ${JSON.stringify([o, r])}`);
      }
      there.push(r);
    }
  }
  const mine = { x: 40, y: 50, w: 360, h: 604 };
  assert.equal(freePlace(mine, [{ x: 200, y: 60, w: 1040, h: 700 }], AREA, null, true), null);
  assert.ok(freePlace(mine, [{ ...mine, x: 45 }], AREA, null, true), 'only when it would lie exactly on another');
  assert.equal(freePlace(mine, [], AREA), null);
});

test('moved: as far as the area goes, its size stays', () => {
  const r = { x: 540, y: 100, w: 360, h: 604 };
  assert.deepEqual(shifted(r, 30, -20, AREA), { ...r, x: 570, y: 80 });
  for (const [dx, dy] of [[-9999, -9999], [9999, 9999]]) assert.ok(inside(shifted(r, dx, dy, AREA), AREA));
});

test('wherever Kriya’s small window is, the buttons of a window are not under it, at every size of the page', () => {
  const BTN = 190;
  for (const area of [{ w: 1920, h: 958 }, AREA, { w: 1024, h: 646 }, { w: 860, h: 440 }]) for (const app of [calc, { window: { width: 1040, height: 660 } }, { window: { width: 860, height: 620 } }])
    for (let x = 8; x + 314 <= area.w; x += 97) for (let y = 8; y + 149 <= area.h; y += 61) for (const kept of [null, { cx: 0.5, cy: 0.5 }, { cx: 1, cy: 0 }, { cx: 0, cy: 1 }]) {
      const her = { x, y, w: 314, h: 149 };
      const r = winRect(app, false, area, her, kept);
      assert.ok(r.whole || inside(r, area), JSON.stringify([area, her, r]));
      if (!r.whole) assert.ok(!touches({ x: her.x - (r.x + r.w - Math.min(BTN, r.w)), y: her.y - r.y, w: her.w, h: her.h }, { width: Math.min(BTN, r.w), height: TITLE }), JSON.stringify([area, her, kept, r]));
    }
});
