import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { suggestWindow, windowOf } from '../server/oswindow.ts';
import { loadApps, parseApp } from '../server/universeapps.ts';

// How large an app's window is in the OS view and where it stands: what a manifest may say (server/oswindow.ts), and the one
// place that makes a rectangle of it (web/universe/winrect.js).

const { MEDIUM, TITLE, winRect } = await import('../web/universe/winrect.js' as any);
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
