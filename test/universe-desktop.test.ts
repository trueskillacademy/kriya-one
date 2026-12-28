import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';

// The OS view in the desktop shell (desktop/universewin.mjs), with a fake Electron: one window with two pages in it,
// full screen and Classic's own size, one listener, the tray, lock and sleep, who may call; the tray entry; and main.mjs, the preload and the packagers.

const REPO = path.resolve(import.meta.dirname, '..');
const read = (...p: string[]) => fs.readFileSync(path.join(REPO, ...p), 'utf8');
const uw = await import(pathToFileURL(path.join(REPO, 'desktop', 'universewin.mjs')).href);
const lib = await import(pathToFileURL(path.join(REPO, 'desktop', 'lib.mjs')).href);
const LOCAL = { mode: 'local', base: 'http://127.0.0.1:19700/' };
const REMOTE = { mode: 'remote', base: 'https://kriya.example.com/' };

/** One window with its own page, as Electron has it; full screen in and out ends when `s.settle()` says so. */
function rig({ platform = 'linux' } = {}) {
  const s: any = { log: [], told: [], timers: [], made: [], keys: {}, children: [] };
  const contents = (who: string): any => Object.assign(new EventEmitter(), {
    dead: false, loads: [] as string[], isDestroyed() { return this.dead; }, close() { this.dead = true; }, focus: () => s.log.push(`focus:${who}`),
    send: (c: string, m: any) => (s.told.push(m), s.log.push(`${who}:${m?.type ?? c}:${m?.on ?? m?.who ?? m?.why ?? m?.view ?? ''}`)),
    async loadURL(u: string) { this.loads.push(u); },
  });
  const win: any = new EventEmitter();
  let bounds = { x: 100, y: 50, width: 900, height: 600 };
  Object.assign(win, {
    visible: true, min: false, full: false, max: false, focused: true, webContents: contents('first'),
    contentView: Object.assign(new EventEmitter(), { addChildView: (v: any) => s.children.push(v), removeChildView: (v: any) => (s.children = s.children.filter((x: any) => x !== v)), getBounds: () => ({ x: 0, y: 0, width: 1600, height: 1000 }) }),
    isDestroyed: () => false, isVisible: () => win.visible, isMinimized: () => win.min, isFocused: () => win.focused, isFullScreen: () => win.full, isMaximized: () => win.max,
    getNormalBounds: () => ({ ...bounds }), getBounds: () => ({ ...bounds }), setBounds: (x: any) => (bounds = { ...x }), maximize: () => (win.max = true), unmaximize: () => (win.max = false),
    setFullScreen: (on: boolean) => ((s.going = on), s.log.push(`full:${on}`)),
    show: () => ((win.visible = true), win.emit('show')), hide: () => ((win.visible = false), s.log.push('hide'), win.emit('hide')), minimize: () => ((win.min = true), s.log.push('minimize'), win.emit('minimize')),
  });
  s.settle = () => {
    while (s.going !== undefined) {
      win.full = s.going;
      s.going = undefined;
      win.emit(win.full ? 'enter-full-screen' : 'leave-full-screen');
    }
  };
  const power: any = new EventEmitter();
  const ctl = uw.createUniverse({
    make: () => {
      const v: any = { webContents: contents('os'), visible: true, setVisible: (on: boolean) => ((v.visible = on), s.log.push(`os-visible:${on}`)), setBounds: (x: any) => (v.at = x) };
      s.made.push(v);
      return v;
    },
    main: () => win, platform, power, workArea: () => s.area ?? null, others: () => !!s.others, showMain: () => (s.log.push('showMain'), (win.focused = true), win.show(), win.emit('focus'), ctl.front()), closeCompanion: () => s.log.push('companion closed'),
    shortcuts: { register: (k: string, f: () => void) => ((s.keys[k] = f), true), unregister: (k: string) => delete s.keys[k] },
    onAppHeld: (p: string, why: string | null) => ((s.held ??= {})[p] = why), onCover: (on: boolean) => s.log.push(`quiet:${on}`), later: (f: () => void) => s.timers.push(f), watchLock: (f: any) => ((s.lock = f), () => (s.lock = null)),
  });
  const call = (name: string, from = 'http://127.0.0.1:19700/universe', sender = s.made.at(-1).webContents) => ctl.call(sender, from, name);
  return { s, ctl, win, power, call, size: () => bounds };
}

describe('The OS view in Kriya’s one window', () => {
  test('it lies over the first page, full screen; the first page is quiet before Companion closes and before the OS view listens', () => {
    const { s, ctl, win } = rig();
    ctl.open(LOCAL);
    s.settle();
    const v = s.made[0];
    assert.deepEqual(v.webContents.loads, ['http://127.0.0.1:19700/universe']);
    assert.deepEqual([s.made.length, s.children.length, v.visible, win.full, v.at], [1, 1, true, true, { x: 0, y: 0, width: 1600, height: 1000 }]);
    const order = s.log.filter((x: string) => /^(quiet|companion|os:shown)/.test(x));
    assert.deepEqual(order, ['quiet:true', 'companion closed', 'os:shown:true']);
  });
  test('the Kriya on another computer; nothing while a server is being chosen', () => {
    const r = rig();
    r.ctl.open(REMOTE);
    assert.equal(r.s.made[0].webContents.loads[0], 'https://kriya.example.com/universe');
    assert.equal(rig().ctl.open({ mode: 'picker' }), null);
  });
  test('Classic: the same window at the size and place it had, the OS view’s page kept; and back, the same page', () => {
    for (const max of [false, true]) {
      const { s, ctl, win, call, size } = rig();
      win.max = max;
      const was = size();
      ctl.open(LOCAL);
      s.settle();
      win.setBounds({ x: 0, y: 0, width: 1600, height: 1000 });
      s.log.length = 0;
      call('back');
      assert.ok(s.log.indexOf('os-visible:false') < s.log.indexOf('full:false'), 'Classic is there before the window changes');
      assert.ok(s.log.indexOf('os:shown:false') < s.log.indexOf('quiet:false'), 'one stops listening before the other starts');
      s.settle();
      assert.deepEqual([win.full, win.max, ctl.up, s.made[0].webContents.dead], [false, max, false, false]);
      if (!max) assert.deepEqual(size(), was);
      ctl.open(LOCAL);
      s.settle();
      assert.deepEqual([s.made.length, s.made[0].webContents.loads.length, win.full, s.made[0].visible], [1, 1, true, true]);
    }
  });
  test('switched back before the system is done with full screen: it ends as the last switch wants it', () => {
    const { s, ctl, win, call } = rig({ platform: 'darwin' });
    ctl.open(LOCAL);
    call('back');
    assert.deepEqual(s.log.filter((x: string) => x.startsWith('full')), ['full:true'], 'one change at a time');
    s.settle();
    assert.equal(win.full, false);
  });
  test('closed: macOS leaves full screen before it hides, elsewhere at once; it comes back in the OS view, full screen', () => {
    for (const platform of ['darwin', 'linux']) {
      const { s, ctl, win } = rig({ platform });
      ctl.open(LOCAL);
      s.settle();
      ctl.leaveScreen('hide');
      assert.equal(win.visible, platform === 'darwin');
      s.settle();
      assert.equal(win.visible, false);
      assert.equal(ctl.shown, false, 'nobody listens for it in the tray');
      win.show();
      ctl.front();
      s.timers.splice(0).forEach((f: () => void) => f());
      s.settle();
      assert.deepEqual([win.full, ctl.up, ctl.shown], [true, true, true]);
    }
  });
  test('full screen left by hand is left alone', () => {
    const { s, ctl, win } = rig();
    ctl.open(LOCAL);
    s.settle();
    win.full = false;
    win.emit('leave-full-screen');
    s.settle();
    assert.deepEqual([win.full, ctl.up], [false, true]);
  });
  test('started in the tray: nothing is shown, focused or full screen until the window is', () => {
    const { s, ctl, win } = rig();
    win.visible = win.focused = false;
    ctl.open(LOCAL);
    assert.deepEqual([win.visible, ctl.shown, s.log.some((x: string) => /^(full|focus|companion)/.test(x))], [false, false, false]);
    win.show();
    s.timers.splice(0).forEach((f: () => void) => f());
    assert.equal(s.log.includes('full:true'), false, 'shown behind another app: not yet');
    win.focused = true;
    win.emit('focus');
    assert.equal(s.log.includes('full:true'), true);
  });
  const run = (s: any) => s.timers.splice(0).forEach((f: () => void) => f());
  const fulls = (s: any) => s.log.filter((x: string) => x.startsWith('full'));
  test('macOS: only covered, or in another Space: it stays the listener as Classic does, and full screen left by hand stays left', () => {
    const { s, ctl, win } = rig({ platform: 'darwin' });
    ctl.open(LOCAL);
    s.settle();
    win.focused = false;
    win.emit('blur');
    win.emit('hide'); // isVisible() stays true
    assert.deepEqual([ctl.shown, s.held.os], [true, null]);
    win.focused = true;
    win.emit('show');
    win.emit('focus');
    win.emit('hide'); // the Space is left on the way out of full screen
    win.full = false;
    win.emit('leave-full-screen');
    win.emit('show');
    run(s);
    win.emit('focus');
    s.settle();
    assert.deepEqual([win.full, fulls(s)], [false, ['full:true']]);
    ctl.rest(); // Kriya starts again: its page opens the OS view again
    ctl.open(LOCAL);
    assert.deepEqual(fulls(s), ['full:true'], 'still in a window');
    ctl.back();
    ctl.open(LOCAL);
    s.settle();
    assert.equal(win.full, true, 'chosen again: full screen again');
  });
  test('loaded while another app is in front: no full screen and no focus until Kriya is in front', () => {
    const { s, ctl, win } = rig({ platform: 'darwin' });
    win.focused = false;
    ctl.open(LOCAL);
    run(s);
    assert.deepEqual([ctl.up, fulls(s), s.log.filter((x: string) => x.startsWith('focus'))], [true, [], []]);
    win.focused = true;
    win.emit('focus');
    s.settle();
    assert.equal(win.full, true);
  });
  test('macOS: red button, then the Dock while it still leaves full screen: it stays, and is full screen again', () => {
    const { s, ctl, win } = rig({ platform: 'darwin' });
    ctl.open(LOCAL);
    s.settle();
    ctl.leaveScreen('hide');
    ctl.front();
    s.settle();
    assert.deepEqual([win.visible, win.full, s.log.includes('hide')], [true, true, false]);
  });
  test('macOS: on its way to the tray nothing makes it full screen or brings it back; it goes even if the system never says it is done', () => {
    for (const says of [true, false]) {
      const { s, ctl, win } = rig({ platform: 'darwin' });
      ctl.open(LOCAL);
      s.settle();
      s.timers.length = 0;
      ctl.leaveScreen('hide');
      s.log.length = 0;
      ctl.open(LOCAL);
      win.emit('focus');
      assert.deepEqual(fulls(s), []);
      if (says) s.settle();
      else run(s);
      win.focused = false;
      run(s);
      assert.deepEqual([win.visible, fulls(s)], [false, []]);
    }
  });
  test('macOS: Cmd+W closes the app in front inside the OS view, once for a key held down; elsewhere the key is the page’s', () => {
    for (const platform of ['darwin', 'linux']) {
      const { s, ctl, win } = rig({ platform });
      ctl.open(LOCAL);
      s.settle();
      let stopped = 0;
      const key = (x: object) => s.made[0].webContents.emit('before-input-event', { preventDefault: () => stopped++ }, { type: 'keyDown', key: 'w', meta: true, control: false, alt: false, shift: false, isAutoRepeat: false, ...x });
      key({});
      key({ isAutoRepeat: true });
      key({ type: 'keyUp' });
      key({ key: 'e' });
      key({ shift: true });
      const mac = platform === 'darwin';
      assert.deepEqual([stopped, s.told.filter((m: any) => m?.type === 'close-app').length, win.visible], [mac ? 3 : 0, mac ? 1 : 0, true]);
    }
  });
  test('full screen refused by the system: a few tries, then it stays in a window', () => {
    const { s, ctl, win } = rig({ platform: 'darwin' });
    ctl.open(LOCAL);
    for (let i = 0; i < 9; i++) run(s);
    win.emit('focus');
    ctl.front();
    assert.deepEqual([fulls(s).length, win.full, ctl.up], [uw.LIMITS.fullTries, false, true]);
  });
  test('Classic’s old place is on a screen that is gone: it comes back on one that is there', () => {
    const { s, ctl, win, size } = rig();
    win.setBounds({ x: 3000, y: 200, width: 900, height: 600 });
    ctl.open(LOCAL);
    s.settle();
    win.setBounds({ x: 0, y: 0, width: 1600, height: 1000 });
    s.area = { x: 0, y: 25, width: 1440, height: 875 };
    ctl.back();
    s.settle();
    assert.deepEqual(size(), { x: 540, y: 200, width: 900, height: 600 });
    const one = [{ x: 0, y: 25, width: 1440, height: 875 }];
    assert.deepEqual([lib.reachable({ x: 3000, y: 200, width: 900, height: 600 }, one), lib.reachable({ x: 1000, y: 200, width: 900, height: 600 }, one)], [false, true]);
  });
  test('macOS: closed by the red button, then Cmd+Tab: the window comes back; not over another window of Kriya, not when it started in the tray', () => {
    const { s, ctl, win } = rig({ platform: 'darwin' });
    ctl.open(LOCAL);
    s.settle();
    ctl.activated();
    assert.equal(s.log.includes('showMain'), false, 'it is there already');
    ctl.leaveScreen('hide');
    s.settle();
    s.others = true;
    ctl.activated();
    assert.equal(win.visible, false);
    s.others = false;
    ctl.activated();
    run(s);
    s.settle();
    assert.deepEqual([win.visible, win.full], [true, true]);
    const r = rig({ platform: 'darwin' });
    r.win.visible = r.win.focused = false;
    r.ctl.attach(r.win);
    r.ctl.activated();
    assert.equal(r.win.visible, false);
  });
  test('an address of Classic opened in the OS view goes to the first page, the OS view stays as it was; signed out: it goes', () => {
    const { s, ctl, win } = rig();
    ctl.open(LOCAL);
    let stopped = 0;
    const ev = { preventDefault: () => stopped++ };
    s.made[0].webContents.emit('will-navigate', ev, 'http://127.0.0.1:19700/#workers');
    assert.deepEqual([stopped, win.webContents.loads.at(-1), ctl.up, s.made[0].webContents.dead], [1, 'http://127.0.0.1:19700/#workers', false, false]);
    ctl.open(LOCAL);
    s.made[0].webContents.emit('did-navigate', {}, 'http://127.0.0.1:19700/login', 200);
    assert.deepEqual([win.webContents.loads.at(-1), ctl.up, s.made[0].webContents.dead, s.children.length], ['http://127.0.0.1:19700/login', false, true, 0]);
  });
  test('its page stopped: it goes and Classic is there', () => {
    const { s, ctl, win } = rig();
    ctl.open(LOCAL);
    s.settle();
    s.made[0].webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    s.settle();
    assert.deepEqual([s.children.length, ctl.up, win.full, s.log.includes('quiet:false')], [0, false, false, true]);
  });
  test('another Kriya: the page may save first, not seen any more; it goes in the end anyway', () => {
    const { s, ctl, call, power, win } = rig();
    ctl.open(LOCAL);
    ctl.close();
    assert.equal(s.told.some((m: any) => m?.type === 'leave'), true);
    assert.deepEqual([s.made[0].webContents.dead, ctl.up], [false, false]);
    call('left');
    assert.equal(s.made[0].webContents.dead, true);
    ctl.open(REMOTE);
    ctl.close();
    s.timers.splice(0).forEach((f: () => void) => f());
    assert.equal(s.made[1].webContents.dead, true);
    assert.equal(power.listenerCount('suspend'), 1, 'lock and sleep are heard for as long as there is the window: an app can listen in Classic too');
    win.emit('closed');
    assert.equal(power.listenerCount('suspend'), 0);
    assert.equal(s.lock, null);
  });
  test('an installed app may listen only in the view that is seen, and not in a meeting, while dictating, locked, asleep or beside Companion', () => {
    const { s, ctl, win, power } = rig();
    ctl.attach(win);
    ctl.open(LOCAL);
    assert.deepEqual(s.held, { first: 'hidden', os: null });
    ctl.back();
    assert.deepEqual(s.held, { first: null, os: 'hidden' }, 'Classic: the OS view’s apps stop');
    for (const [on, off, why] of [
      [() => void ctl.hold('meeting', true), () => void ctl.hold('meeting', false), 'meeting'],
      [() => void ctl.hold('dictation', true), () => void ctl.hold('dictation', false), 'dictation'],
      [() => s.lock(true), () => s.lock(false), 'locked'],
      [() => power.emit('suspend'), () => power.emit('resume'), 'sleep'],
      [() => ctl.lend(true), () => ctl.lend(false), 'companion'],
      [() => s.keys['Control+Alt+K'](), () => ctl.calls['talk-done'](), 'talk'],
    ] as const) {
      on();
      assert.equal(s.held.first, why);
      off();
      assert.equal(s.held.first, null, `after ${why}`);
    }
    assert.equal(ctl.appHeld(s.made[0].webContents), 'hidden');
    win.hide();
    assert.deepEqual(s.held, { first: 'hidden', os: 'hidden' }, 'in the tray');
  });
  test('a meeting waits until the OS view has let go of the microphone; lock and sleep are told; Companion: it doesn’t listen', async () => {
    const { s, ctl, call, power } = rig();
    ctl.open(LOCAL);
    let free = false;
    const p = ctl.hold('meeting', true).then(() => (free = true));
    await new Promise((r) => setImmediate(r));
    assert.equal(free, false);
    call('mic-closed');
    await p;
    assert.equal(call('info').hold, 'meeting');
    power.emit('suspend');
    assert.deepEqual(s.told.at(-1), { type: 'away', why: 'sleep' });
    power.emit('resume');
    s.lock(true);
    assert.deepEqual(s.told.at(-1), { type: 'away', why: 'locked' });
    ctl.lend(true);
    assert.deepEqual([ctl.shown, s.keys['Control+Alt+K'], s.log.at(-1)], [false, undefined, 'os:shown:false']);
    ctl.lend(false);
    assert.equal(ctl.shown, true);
  });
  test('Ctrl+Alt+K from every other program; with the OS view not seen, the first page is quiet for that sentence', () => {
    const { s, ctl, win, call } = rig();
    const key = () => s.keys['Control+Alt+K'];
    assert.equal(key(), undefined);
    ctl.open(LOCAL);
    assert.equal(key(), undefined, 'the page has the key itself: holding works there');
    win.focused = false;
    win.emit('blur');
    key()();
    assert.deepEqual(s.told.at(-1), { type: 'talk', hidden: false });
    call('back');
    s.log.length = 0;
    key()();
    assert.deepEqual(s.log, ['quiet:true', 'os:talk:'], 'the first page lets go first');
    assert.deepEqual(s.told.at(-1), { type: 'talk', hidden: true });
    call('talk-done');
    assert.equal(s.log.at(-1), 'quiet:false');
  });
  test('only its own page, on the Kriya it was opened from, may call it, and only by the listed names', () => {
    const { ctl, call } = rig();
    ctl.open(LOCAL);
    assert.equal(call('info', undefined, {}), undefined);
    assert.equal(call('back', 'https://elsewhere.example/universe'), undefined);
    assert.equal(call('constructor'), undefined);
    assert.equal(ctl.up, true);
  });
});

describe('The OS view: wiring', () => {
  const f = () => {};
  test('the tray entry: as the shell words it, local and remote, only while there is one', () => {
    for (const mode of ['local', 'remote']) {
      const off = lib.buildTrayTemplate({ mode, companion: true, handlers: { universe: f } });
      assert.equal(off.some((i: any) => i.click === f), false);
      const on = lib.buildTrayTemplate({ mode, companion: true, universe: 'Some name', handlers: { universe: f } });
      const at = on.findIndex((i: any) => i.label === 'Some name');
      assert.equal(on[at].click, f);
      assert.deepEqual(on.slice(at - 2, at).map((i: any) => i.label), ['Meeting Coach', 'Companion']);
      assert.equal(on.length, off.length + 1);
    }
    assert.equal(lib.buildTrayTemplate({ mode: 'picker', universe: 'Some name' }).some((i: any) => i.label === 'Some name'), false);
  });
  test('main.mjs, the preload and every packager; the visible name is not in the shell', () => {
    const main = read('desktop', 'main.mjs');
    assert.match(main, /universe = installUniverse\(/);
    assert.match(main, /universe\?\.attach\(mainWindow\)/);
    assert.equal(main.split('universe?.off()').length, main.split('companion?.off()').length);
    assert.doesNotMatch(read('desktop', 'universewin.mjs'), /new e?\.?BrowserWindow/, 'no second window');
    const pre = read('desktop', 'preload.cjs');
    assert.match(pre, /location\.pathname === '\/universe'/);
    for (const n of pre.match(/UNIVERSE_CALLS = \[([^\]]*)\]/)![1]!.matchAll(/'([\w-]+)'/g)) assert.match(read('desktop', 'universewin.mjs'), new RegExp(`\\b${n[1]}\\b`));
    for (const p of ['package-linux-native.sh', 'package-macos-native.sh', 'package-windows-native.ps1']) assert.ok(read('scripts', p).split('universewin.mjs').length >= 3, p);
    for (const p of ['main.mjs', 'lib.mjs', 'preload.cjs', 'universewin.mjs']) assert.doesNotMatch(read('desktop', p), /['"`](?:the OS view|OS view)['"`]/, p);
  });
});
