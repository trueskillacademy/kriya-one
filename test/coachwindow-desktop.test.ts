import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';

// MEET-CARDS1 (0.5.9) in the desktop shell: the Meeting Coach window's two shapes (desktop/coachwin.mjs). Landscape: a
// wide strip at the top of the screen; portrait: the narrow window at the right edge. Each shape remembers where the
// user put it, always inside a screen that is there now; the pin is not touched. Electron is not a dependency here: a
// fake window stands in for it, and main.mjs is read for the wiring.

const REPO = path.resolve(import.meta.dirname, '..');
const cw = await import(pathToFileURL(path.join(REPO, 'desktop', 'coachwin.mjs')).href);
const lib = await import(pathToFileURL(path.join(REPO, 'desktop', 'lib.mjs')).href);
const inside = (b: any, a: any) => b.x >= a.x && b.y >= a.y && b.x + b.width <= a.x + a.width && b.y + b.height <= a.y + a.height;

function setup(area = { x: 0, y: 0, width: 1920, height: 1040 }, saved: any = null, platform = 'linux') {
  const s = { area, saved, made: [] as any[] };
  const make = (b: any) => {
    const w: any = { bounds: { x: b.x, y: b.y, width: b.width, height: b.height }, min: [b.minWidth, b.minHeight], onTop: null, big: false, on_: {} as Record<string, () => void>, gone: false, own: b.fullscreenable, spaces: null };
    Object.assign(w, {
      webContents: { getURL: () => 'http://127.0.0.1:8810/coach' },
      isDestroyed: () => w.gone, isMinimized: () => false, restore() {}, show() {}, focus() {},
      isMaximized: () => w.big, unmaximize: () => (w.big = false), isFullScreen: () => false, setFullScreen() {},
      setContentProtection() {}, setVisibleOnAllWorkspaces: (...a: unknown[]) => (w.spaces = a),
      setAlwaysOnTop: (on: boolean) => (w.onTop = on),
      setMinimumSize: (...m: number[]) => (w.min = m),
      getNormalBounds: () => w.bounds,
      setBounds: (x: any) => (w.bounds = { ...x }),
      on: (e: string, f: () => void) => (w.on_[e] = f),
      loadURL: async () => {},
      close: () => (w.on_.close?.(), (w.gone = true), w.on_.closed?.()),
    });
    s.made.push(w);
    return w;
  };
  const wins = cw.createCoachWindows({ make, workArea: () => s.area, load: () => s.saved, save: (x: any) => (s.saved = structuredClone(x)), platform });
  return { s, wins, open: () => wins.open({ mode: 'local', base: 'http://127.0.0.1:8810/' }) };
}

describe('MEET-CARDS1 the coach window’s shapes', () => {
  test('landscape is a wide strip, inside every screen; portrait stays as it was', () => {
    for (const a of [{ x: 0, y: 25, width: 1280, height: 655 }, { x: 0, y: 0, width: 1024, height: 560 }, { x: -1920, y: 0, width: 1920, height: 1080 }, { x: 0, y: 0, width: 3840, height: 2100 }]) {
      const b = cw.coachBounds(a, 'landscape');
      assert.ok(inside(b, a), JSON.stringify([a, b]));
      assert.ok(b.width >= b.height * 2, JSON.stringify(b));
    }
    assert.deepEqual(cw.coachBounds({ x: 0, y: 0, width: 1440, height: 900 }), cw.coachBounds({ x: 0, y: 0, width: 1440, height: 900 }, 'portrait'));
  });

  test('macOS: it may lie over Kriya in full screen; elsewhere it is as it was', () => {
    const mac = setup(undefined, null, 'darwin').open();
    assert.deepEqual([mac.own, mac.spaces], [false, [true, { visibleOnFullScreen: true, skipTransformProcessType: true }]]);
    const linux = setup().open();
    assert.deepEqual([linux.own, linux.spaces], [undefined, null]);
  });

  test('switching resizes the window, keeps the pin, lets the strip be low, and goes back to where each was left', () => {
    const { s, wins, open } = setup();
    const w = open();
    assert.ok(w.bounds.width <= 420);
    wins.onTop(w.webContents, false);
    w.bounds = { x: 100, y: 60, width: 400, height: 700 };
    assert.equal(wins.orient({}, 'landscape'), false, 'another page cannot');
    assert.equal(wins.orient(w.webContents, 'sideways'), false);
    assert.equal(wins.orient(w.webContents, 'landscape'), true);
    assert.ok(w.bounds.width > 900 && w.bounds.height < 450, JSON.stringify(w.bounds));
    assert.ok(w.min[1] <= 260);
    assert.equal(w.onTop, false, 'the pin stays as the user set it');
    w.bounds = { ...w.bounds, y: 300 };
    wins.orient(w.webContents, 'portrait');
    assert.deepEqual(w.bounds, { x: 100, y: 60, width: 400, height: 700 });
    wins.orient(w.webContents, 'landscape');
    assert.equal(w.bounds.y, 300);
    const before = w.bounds;
    wins.orient(w.webContents, 'landscape');
    assert.equal(w.bounds, before, 'the same shape again: nothing moves');
    assert.equal(s.saved.orientation, 'landscape');
  });

  test('remembered after a restart; brought back on screen when the screen is smaller or gone', () => {
    const one = setup();
    const w = one.open();
    one.wins.orient(w.webContents, 'landscape');
    w.bounds = { x: 300, y: 600, width: 1500, height: 380 };
    w.close();
    const again = setup(undefined, one.s.saved).open();
    assert.deepEqual(again.bounds, { x: 300, y: 600, width: 1500, height: 380 });
    const small = { x: 0, y: 0, width: 1280, height: 680 };
    assert.ok(inside(setup(small, one.s.saved).open().bounds, small));
  });

  test('a maximized window is made normal first; a damaged state file is as none', () => {
    const { wins, open } = setup();
    const w = open();
    w.big = true;
    wins.orient(w.webContents, 'landscape');
    assert.equal(w.big, false);
    for (const bad of [null, 'x', { orientation: 'up', portrait: { x: 'a' } }, { orientation: 'landscape', landscape: { x: 0, y: 0, width: 5, height: NaN } }]) {
      const b = setup(undefined, bad).open().bounds;
      assert.ok(inside(b, { x: 0, y: 0, width: 1920, height: 1040 }) && b.height >= 240, JSON.stringify([bad, b]));
    }
  });

  test('wired in main.mjs and the preload: only a Kriya page may ask, only for the coach window', () => {
    const main = fs.readFileSync(path.join(REPO, 'desktop', 'main.mjs'), 'utf8');
    assert.match(main, /ipcMain\.handle\('kriya:coach-orientation', \(ev, o\) => \(\{ ok: fromActivePanel\(ev\) && coach\.orient\(ev\.sender, o\)/);
    assert.match(main, /load: \(\) => readCoachState\(coachStateFile\)/);
    for (const name of main.match(/import \{([^}]*)\} from '\.\/coachwin\.mjs'/)![1]!.split(',')) assert.equal(typeof cw[name.trim()], 'function', name);
    for (const m of main.matchAll(/(?<!\/)\blib\.(?!mjs)(\w+)/g)) assert.ok(m[1]! in lib, `lib.${m[1]} exists`);
    const pre = fs.readFileSync(path.join(REPO, 'desktop', 'preload.cjs'), 'utf8');
    assert.equal(pre.match(/coachOrientation: /g)?.length, 2, 'local and remote mode');
  });
});
