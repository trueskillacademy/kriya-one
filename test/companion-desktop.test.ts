import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';

// COMPANION1 in the desktop shell (desktop/companionwin.mjs), with a fake Electron: where the window goes on one and two
// screens, that it never takes the focus by itself, minimising and bringing back the main window, stepping aside, lock
// and sleep, who holds the microphone, and closing. main.mjs, the preload and the packagers are read for the wiring.

const REPO = path.resolve(import.meta.dirname, '..');
const read = (...p: string[]) => fs.readFileSync(path.join(REPO, ...p), 'utf8');
const cw = await import(pathToFileURL(path.join(REPO, 'desktop', 'companionwin.mjs')).href);
const lib = await import(pathToFileURL(path.join(REPO, 'desktop', 'lib.mjs')).href);

const LEFT = { x: 0, y: 25, width: 1440, height: 875 };
const RIGHT = { x: 1440, y: 0, width: 1920, height: 1040 };
const TARGET = { mode: 'local', base: 'http://127.0.0.1:19700/' };
const inside = (b: any, a: any) => b.x >= a.x && b.y >= a.y && b.x + b.width <= a.x + a.width && b.y + b.height <= a.y + a.height;
const over = (a: any, b: any) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

function rig({ areas = [LEFT], saved = null as any, platform = 'darwin', kind = cw.windowKind({ platform: 'darwin' }), mainOn = LEFT, shortcut = true } = {}) {
  const s: any = { areas, saved, log: [], told: [], openings: [], timers: [], shown: 0, made: [], keys: {} };
  const screen: any = new EventEmitter();
  screen.getAllDisplays = () => s.areas.map((workArea: any) => ({ workArea }));
  screen.getDisplayMatching = (b: any) => ({ workArea: s.areas.find((a: any) => over(a, b)) ?? s.areas[0] });
  screen.getPrimaryDisplay = () => ({ workArea: s.areas[0] });
  const main: any = { min: false, visible: true, isDestroyed: () => false, isVisible: () => main.visible, isMinimized: () => main.min, minimize: () => ((main.min = true), s.log.push('main minimised')), getNormalBounds: () => ({ x: mainOn.x + 100, y: mainOn.y + 50, width: 900, height: 600 }) };
  const power: any = new EventEmitter();
  const make = (o: any) => {
    const w: any = new EventEmitter();
    Object.assign(w, {
      o, focused: false, gone: false, bounds: { x: o.x, y: o.y, width: o.width, height: o.height }, focusable: o.focusable,
      webContents: Object.assign(new EventEmitter(), { send: (_c: string, m: any) => s.told.push(m) }),
      isDestroyed: () => w.gone, isFocused: () => w.focused,
      setFocusable: (f: boolean) => (w.focusable = f), setSkipTaskbar() {}, setAlwaysOnTop: (on: boolean, l: string) => (w.top = [on, l]), setVisibleOnAllWorkspaces() {},
      focus: () => ((w.focused = true), s.log.push('focus')), blur: () => ((w.focused = false), s.log.push('blur')),
      show: () => s.log.push('show'), showInactive: () => s.log.push('showInactive'), hide: () => s.log.push('hide'),
      getBounds: () => ({ ...w.bounds }), setBounds: (b: any) => (w.bounds = { ...b }), loadURL: async (u: string) => (w.url = u),
      close: () => { let stop = false; w.emit('close', { preventDefault: () => (stop = true) }); if (!stop) w.destroy(); },
      destroy: () => { if (!w.gone) (w.gone = true), w.emit('closed'); },
    });
    s.made.push(w);
    return w;
  };
  const ctl = cw.createCompanion({
    make, screen, main: () => main, showMain: () => ((s.shown++), (main.min = false)), kind, platform, power,
    shortcuts: { register: (k: string, f: () => void) => ((s.keys[k] = f), shortcut), unregister: (k: string) => delete s.keys[k] },
    watchLock: (f: any) => ((s.lock = f), () => (s.lock = null)),
    load: () => s.saved, save: (p: any) => (s.saved = p), onOpen: (o: boolean) => s.openings.push(o), later: (f: () => void) => (s.timers.push(f), s.timers.length),
  });
  return { s, ctl, main, power, screen, open: () => ctl.open(TARGET) };
}

describe('COMPANION1 the window’s place', () => {
  const size = { width: cw.WIDTH, height: 330 };
  test('the first time: the top right of the screen Kriya’s window is on', () => {
    const b = cw.placeWindow({ saved: null, size, areas: [LEFT, RIGHT], home: RIGHT });
    assert.ok(inside(b, RIGHT) && b.x > RIGHT.x + RIGHT.width / 2 && b.y < 30, JSON.stringify(b));
  });
  test('then where it was left, on the second screen too; back on this one when that screen is unplugged', () => {
    const saved = { x: 1500, y: 600 };
    assert.deepEqual(cw.placeWindow({ saved, size, areas: [LEFT, RIGHT], home: LEFT }), { ...size, ...saved });
    const b = cw.placeWindow({ saved, size, areas: [LEFT], home: LEFT });
    assert.ok(inside(b, LEFT) && b.y < 60, JSON.stringify(b));
  });
  test('never half off a screen, however tall it grows', () => {
    const b = cw.placeWindow({ saved: { x: 1300, y: 800 }, size: { ...size, height: 500 }, areas: [LEFT], home: LEFT });
    assert.ok(inside(b, LEFT) || !over(b, { x: 1300, y: 800, width: 1, height: 1 }), JSON.stringify(b));
    for (const y of [0, 300, 700]) assert.ok(inside(cw.placeWindow({ saved: { x: 900, y }, size: { ...size, height: 600 }, areas: [LEFT, RIGHT], home: LEFT }), LEFT));
  });
  test('stepping aside: to the nearest place that leaves the target free, on the same screen', () => {
    const win = { x: 1050, y: 31, ...size };
    assert.equal(cw.asideSpot(win, { x: 100, y: 100, width: 80, height: 30 }, LEFT), null, 'not in the way');
    for (const t of [{ x: 1200, y: 90, width: 90, height: 30 }, { x: 1060, y: 300, width: 40, height: 20 }, { x: 1400, y: 40, width: 30, height: 20 }]) {
      const to = cw.asideSpot(win, t, LEFT);
      assert.ok(to && inside({ ...win, ...to }, LEFT) && !over({ ...win, ...to }, t), JSON.stringify([t, to]));
    }
  });
  test('what each system allows', () => {
    assert.deepEqual(cw.windowKind({ platform: 'win32' }), { floating: true, keyboard: 'switch' });
    assert.deepEqual(cw.windowKind({ platform: 'linux', env: { DISPLAY: ':0', XDG_SESSION_TYPE: 'x11' } }), { floating: true, keyboard: 'dock' });
    assert.deepEqual(cw.windowKind({ platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-0' } }), { floating: false, keyboard: 'normal' });
    assert.equal(cw.windowKind({ platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-0' }, ozone: 'x11' }).floating, true);
  });
});

describe('COMPANION1 opening and closing', () => {
  test('opens without the focus, see-through and on top; the main window is told first, then minimised', () => {
    const { s, open, main } = rig();
    const w = open();
    assert.equal(w.url, 'http://127.0.0.1:19700/companion');
    assert.deepEqual([w.o.transparent, w.o.frame, w.o.focusable, w.o.show, w.o.type], [true, false, false, false, 'panel']);
    assert.deepEqual(w.top, [true, 'floating']);
    assert.deepEqual(s.log, ['main minimised', 'showInactive'], 'never show() or focus()');
    assert.deepEqual(s.openings, [true]);
    assert.equal(main.min, true);
  });
  test('the keyboard comes in by the shortcut or by choosing Companion again, and goes back; one window only', () => {
    const { s, open } = rig();
    const w = open();
    s.keys[cw.SHORTCUT]();
    assert.deepEqual([w.focused, w.focusable], [true, true]);
    s.keys[cw.SHORTCUT]();
    assert.deepEqual([w.focused, w.focusable], [false, false]);
    open();
    assert.equal(w.focused, true);
    assert.equal(s.made.length, 1);
  });
  test('X11: a window manager that focuses it by a click: the keyboard goes back after the click, not when it was asked for', () => {
    const { s, open, ctl } = rig({ platform: 'linux', kind: cw.windowKind({ platform: 'linux', env: {} }) });
    const w = open();
    w.focused = true;
    ctl.call(w.webContents, 'pressed');
    assert.equal(w.focused, false);
    assert.deepEqual(s.log.slice(-3), ['blur', 'hide', 'showInactive']);
    s.keys[cw.SHORTCUT]();
    ctl.call(w.webContents, 'pressed');
    assert.equal(w.focused, true);
  });
  test('X11: a dock window, which a click never focuses; Wayland: a normal window', () => {
    const x = rig({ platform: 'linux', kind: cw.windowKind({ platform: 'linux', env: {} }) }).open();
    assert.deepEqual([x.o.type, x.o.focusable], ['dock', undefined]);
    const w = rig({ platform: 'linux', kind: { floating: false, keyboard: 'normal' } }).open();
    assert.deepEqual([w.o.transparent, w.o.frame, w.o.x], [undefined, undefined, undefined]);
  });
  test('Open Kriya: Companion closes and the main window is back; closing alone leaves it minimised', () => {
    const a = rig();
    const w = a.open();
    a.ctl.call(w.webContents, 'open-kriya');
    assert.deepEqual([w.gone, a.s.shown, a.s.openings.at(-1)], [true, 1, false]);
    const b = rig();
    const v = b.open();
    b.ctl.call(v.webContents, 'close');
    assert.deepEqual([v.gone, b.s.shown, b.main.min], [true, 0, true]);
    assert.deepEqual(b.s.keys, {}, 'the shortcut is given back');
    assert.equal(b.power.listenerCount('suspend'), 0);
  });
  test('the main window restored from the taskbar closes Companion', () => {
    const { ctl, open } = rig();
    const w = open();
    ctl.mainShown();
    assert.equal(w.gone, true);
  });
  test('closed by the system: the page is asked first; it closes anyway when the page doesn’t answer', () => {
    const { s, ctl, open } = rig();
    const w = open();
    w.close();
    assert.equal(w.gone, false);
    assert.deepEqual(s.told.at(-1), { type: 'close-asked' });
    s.timers.at(-1)();
    assert.equal(w.gone, true);
    const w2 = open();
    w2.close();
    ctl.call(w2.webContents, 'closing');
    assert.equal(w2.gone, false, 'the question is on screen: it waits');
    w2.close();
    assert.deepEqual(s.told.at(-1), { type: 'close-asked' });
  });
  test('only its own page may call it, and only by the listed names', () => {
    const { ctl, open } = rig();
    const w = open();
    assert.equal(ctl.call({}, 'close'), undefined);
    assert.equal(w.gone, false);
    assert.equal(ctl.call(w.webContents, 'constructor'), undefined);
    assert.equal(ctl.open({ mode: 'picker' }), null);
  });
  test('dragged: kept on a screen and remembered; its height never moves the remembered corner', () => {
    const { s, ctl, open } = rig({ areas: [LEFT, RIGHT] });
    const w = open();
    ctl.call(w.webContents, 'drag', { at: 'start' });
    ctl.call(w.webContents, 'drag', { at: 'move', dx: 700, dy: 300 });
    ctl.call(w.webContents, 'drag', { at: 'end' });
    assert.ok(inside(w.bounds, RIGHT), JSON.stringify(w.bounds));
    const kept = { ...s.saved };
    ctl.call(w.webContents, 'size', 800);
    assert.ok(inside(w.bounds, RIGHT));
    ctl.call(w.webContents, 'size', 200);
    assert.deepEqual([w.bounds.x, w.bounds.y], [kept.x, kept.y]);
    ctl.call(w.webContents, 'size', NaN);
    assert.equal(w.bounds.height, 200);
  });
  test('a screen unplugged while it is open: it comes back to one that is there', () => {
    const { s, screen, open } = rig({ areas: [LEFT, RIGHT], saved: { x: 2000, y: 200 } });
    const w = open();
    assert.ok(inside(w.bounds, RIGHT));
    s.areas = [LEFT];
    screen.emit('display-removed');
    assert.ok(inside(w.bounds, LEFT));
  });
  test('steps aside for a click under it, and comes back', () => {
    const { ctl, open } = rig();
    const w = open();
    const before = { ...w.bounds };
    const t = { x: before.x + 40, y: before.y + 40, width: 60, height: 20 };
    assert.deepEqual(ctl.call(w.webContents, 'aside', t), { moved: true });
    assert.ok(!over(w.bounds, t));
    ctl.call(w.webContents, 'size', 330);
    assert.ok(!over(w.bounds, t), 'a change of its height doesn’t bring it back early');
    ctl.call(w.webContents, 'aside', null);
    assert.deepEqual(w.bounds, before);
  });
});

describe('COMPANION1 lock, sleep, and who has the microphone', () => {
  test('locked and asleep: told at once, and again when each is over', () => {
    const { s, power, open } = rig();
    open();
    power.emit('lock-screen');
    power.emit('suspend');
    power.emit('resume');
    assert.deepEqual(s.told.map((m: any) => [m.why, m.was]), [['locked', 'locked'], ['locked', 'sleep'], ['locked', 'sleep']]);
    power.emit('unlock-screen');
    assert.equal(s.told.at(-1).why, null);
  });
  test('Linux has no lock event: the desktop’s screen saver service says it', () => {
    const { s, open, ctl } = rig({ platform: 'linux' });
    const w = open();
    s.lock(true);
    assert.equal(s.told.at(-1).why, 'locked');
    ctl.call(w.webContents, 'close');
    assert.equal(s.lock, null);
    const kids: any[] = [];
    const said: boolean[] = [];
    const stop = cw.watchLinuxLock((on: boolean) => said.push(on), { start: () => { const k: any = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill: () => (k.dead = true) }); kids.push(k); return k; } });
    kids[0].stdout.emit('data', '/org/gnome/ScreenSaver: org.gnome.ScreenSaver.ActiveChanged (true,)\n');
    kids[1].stdout.emit('data', '/org/freedesktop/ScreenSaver: org.freedesktop.ScreenSaver.ActiveChanged (true,)\n');
    kids[0].stdout.emit('data', '/org/gnome/ScreenSaver: org.gnome.ScreenSaver.ActiveChanged (false,)\n');
    assert.deepEqual(said, [true, false]);
    kids[0].emit('error', new Error('no gdbus'));
    stop();
    assert.ok(kids.every((k) => k.dead));
  });
  test('a meeting waits until Companion has let go of the microphone; a meeting goes before dictation', async () => {
    const { s, ctl, open } = rig();
    await ctl.hold('dictation', true);
    await ctl.hold('dictation', false);
    const w = open();
    let free = false;
    const p = ctl.hold('meeting', true).then(() => (free = true));
    assert.deepEqual(s.told.at(-1), { type: 'hold', who: 'meeting' });
    await new Promise((r) => setImmediate(r));
    assert.equal(free, false);
    ctl.call(w.webContents, 'mic-closed');
    await p;
    await ctl.hold('dictation', true);
    await ctl.hold('meeting', false);
    assert.deepEqual(s.told.at(-1), { type: 'hold', who: 'dictation' });
    await ctl.hold('dictation', false);
    assert.deepEqual(s.told.at(-1), { type: 'hold', who: null });
    void ctl.hold('meeting', true);
    assert.equal(ctl.call(w.webContents, 'info').hold, 'meeting');
  });
});

describe('COMPANION1 wiring', () => {
  test('the tray entry only while Companion (Beta) is on', () => {
    const f = () => {};
    for (const mode of ['local', 'remote']) {
      assert.equal(lib.buildTrayTemplate({ mode, handlers: { companion: f } }).some((i: any) => i.label === 'Companion'), false);
      assert.equal(lib.buildTrayTemplate({ mode, companion: true, handlers: { companion: f } }).find((i: any) => i.label === 'Companion').click, f);
    }
    assert.equal(lib.buildTrayTemplate({ mode: 'picker', companion: true }).some((i: any) => i.label === 'Companion'), false);
  });
  test('main.mjs, the preload and every packager', () => {
    assert.match(read('desktop', 'main.mjs'), /companion = installCompanion\(/);
    assert.match(read('desktop', 'main.mjs'), /companion\?\.mainShown\(\)/);
    const pre = read('desktop', 'preload.cjs');
    assert.match(pre, /location\.pathname === '\/companion'/);
    for (const name of pre.match(/COMPANION_CALLS = \[([^\]]*)\]/)![1]!.matchAll(/'([\w-]+)'/g)) assert.ok(read('desktop', 'companionwin.mjs').includes(name[1]!), name[1]);
    for (const f of ['package-linux-native.sh', 'package-macos-native.sh', 'package-windows-native.ps1']) assert.ok(read('scripts', f).split('companionwin.mjs').length >= 3, f);
  });
});
