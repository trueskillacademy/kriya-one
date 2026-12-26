import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';

// Kriya Universe in the desktop shell (desktop/universewin.mjs), with a fake Electron: full screen, Back, one window in front,
// one listener, switching off, lock and sleep, who may call; the tray entry; and main.mjs, the preload and the packagers.

const REPO = path.resolve(import.meta.dirname, '..');
const read = (...p: string[]) => fs.readFileSync(path.join(REPO, ...p), 'utf8');
const uw = await import(pathToFileURL(path.join(REPO, 'desktop', 'universewin.mjs')).href);
const lib = await import(pathToFileURL(path.join(REPO, 'desktop', 'lib.mjs')).href);
const LOCAL = { mode: 'local', base: 'http://127.0.0.1:19700/' };
const REMOTE = { mode: 'remote', base: 'https://kriya.example.com/' };

function rig({ platform = 'linux' } = {}) {
  const s: any = { log: [], told: [], timers: [], made: [], keys: {} };
  const main: any = { isDestroyed: () => false, getNormalBounds: () => ({ x: 1500, y: 50, width: 900, height: 600 }) };
  const power: any = new EventEmitter();
  const make = (o: any) => {
    const w: any = new EventEmitter();
    Object.assign(w, {
      o, gone: false, visible: false, min: false, full: false,
      webContents: Object.assign(new EventEmitter(), { send: (_c: string, m: any) => (s.told.push(m), s.log.push(`desk:${m.type}:${m.on ?? m.who ?? m.why ?? ''}`)) }),
      isDestroyed: () => w.gone, isMinimized: () => w.min, isFocused: () => w.focused === true, restore: () => (w.min = false), isFullScreen: () => w.full,
      setFullScreen: (on: boolean) => ((w.full = on), on || queueMicrotask(() => w.emit('leave-full-screen'))),
      show: () => (w.visible = true), hide: () => (w.visible = false), focus: () => s.log.push('focus'),
      loadURL: async (u: string) => ((w.url = u), (w.loads = (w.loads ?? 0) + 1)),
      close: () => { let stop = false; w.emit('close', { preventDefault: () => (stop = true) }); if (!stop) w.destroy(); },
      destroy: () => { if (!w.gone) (w.gone = true), w.emit('closed'); },
    });
    s.made.push(w);
    return w;
  };
  const RIGHT = { x: 1440, y: 0, width: 1920, height: 1040 };
  const ctl = uw.createUniverse({
    make, main: () => main, platform, power, showMain: () => s.log.push('main'), closeCompanion: () => s.log.push('companion closed'),
    screen: { getDisplayMatching: () => ({ workArea: RIGHT }), getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }) },
    shortcuts: { register: (k: string, f: () => void) => ((s.keys[k] = f), true), unregister: (k: string) => delete s.keys[k] },
    onOpen: (on: boolean) => s.log.push(`quiet:${on}`), later: (f: () => void) => s.timers.push(f), watchLock: (f: any) => ((s.lock = f), () => (s.lock = null)),
  });
  const call = (w: any, name: string, from = w.url) => ctl.call(w.webContents, from, name);
  return { s, ctl, power, call };
}

describe('Kriya Universe’s window', () => {
  test('opens full screen on the screen Kriya is on; the main window is quiet before Companion closes, so it never listens in between', () => {
    const { s, ctl } = rig();
    const w = ctl.open(LOCAL);
    assert.equal(w.url, 'http://127.0.0.1:19700/universe');
    assert.deepEqual([w.full, w.visible, w.o.x], [true, true, 1440]);
    assert.deepEqual(s.log.filter((x: string) => x !== 'focus').slice(0, 3), ['quiet:true', 'companion closed', 'desk:shown:true']);
  });
  test('the Kriya on another computer; nothing while a server is being chosen', () => {
    assert.equal(rig().ctl.open(REMOTE).url, 'https://kriya.example.com/universe');
    assert.equal(rig().ctl.open({ mode: 'picker' }), null);
  });
  test('Back, and the system’s own close: hidden, not gone; the desk stops listening before Kriya starts; opened again it is the same page', () => {
    for (const how of ['back', 'close']) {
      const { s, ctl, call } = rig();
      const w = ctl.open(LOCAL);
      s.log.length = 0;
      if (how === 'back') call(w, 'back');
      else w.close();
      assert.deepEqual(s.log, ['desk:shown:false', 'quiet:false', 'main']);
      assert.deepEqual([w.gone, w.visible, ctl.shown], [false, false, false]);
      ctl.open(LOCAL);
      assert.deepEqual([s.made.length, w.loads, w.visible, ctl.shown], [1, 1, true, true]);
    }
  });
  test('macOS: it leaves full screen before it hides', async () => {
    const { ctl, call } = rig({ platform: 'darwin' });
    const w = ctl.open(LOCAL);
    call(w, 'back');
    assert.deepEqual([w.full, w.visible], [false, true]);
    await new Promise((r) => setImmediate(r));
    assert.equal(w.visible, false);
  });
  test('Open Kriya from the tray, or Companion: the desk makes way', () => {
    const { ctl } = rig();
    const w = ctl.open(LOCAL);
    ctl.hide();
    assert.deepEqual([w.visible, w.gone], [false, false]);
  });
  test('switched off: the page may save first; it goes in the end anyway', () => {
    const { s, ctl, call } = rig();
    const w = ctl.open(LOCAL);
    ctl.close();
    assert.equal(s.told.some((m: any) => m.type === 'leave'), true);
    assert.deepEqual([w.gone, w.visible], [false, false]);
    assert.equal(ctl.open(LOCAL), null, 'not while it goes');
    call(w, 'left');
    assert.equal(w.gone, true);
    const b = rig();
    const v = b.ctl.open(LOCAL);
    b.ctl.close();
    b.s.timers.at(-1)();
    assert.equal(v.gone, true);
    assert.equal(b.power.listenerCount('suspend'), 0);
    assert.equal(b.s.lock, null);
  });
  test('its page stopped: the window goes and Kriya is back', () => {
    const { s, ctl } = rig();
    const w = ctl.open(LOCAL);
    w.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    assert.deepEqual([w.gone, s.log.at(-1)], [true, 'main']);
  });
  test('a meeting waits until the desk has let go of the microphone; lock and sleep are told', async () => {
    const { s, ctl, call, power } = rig();
    const w = ctl.open(LOCAL);
    let free = false;
    const p = ctl.hold('meeting', true).then(() => (free = true));
    await new Promise((r) => setImmediate(r));
    assert.equal(free, false);
    call(w, 'mic-closed');
    await p;
    assert.equal(call(w, 'info').hold, 'meeting');
    power.emit('suspend');
    assert.deepEqual(s.told.at(-1), { type: 'away', why: 'sleep' });
    power.emit('resume');
    s.lock(true);
    assert.deepEqual(s.told.at(-1), { type: 'away', why: 'locked' });
  });
  test('Ctrl+Alt+K from every other program: the page is told; hidden, the main window is quiet for that sentence', () => {
    const { s, ctl, call } = rig();
    const key = () => s.keys['Control+Alt+K'];
    assert.equal(key(), undefined, 'not taken while there is no desk');
    const w = ctl.open(LOCAL);
    w.emit('focus');
    assert.equal(key(), undefined, 'the page has the key itself: holding works there');
    w.emit('blur');
    key()();
    assert.deepEqual(s.told.at(-1), { type: 'talk', hidden: false });
    call(w, 'back');
    s.log.length = 0;
    key()();
    assert.deepEqual(s.log, ['quiet:true', 'desk:talk:'], 'the main window lets go first');
    assert.deepEqual(s.told.at(-1), { type: 'talk', hidden: true });
    call(w, 'talk-done');
    assert.equal(s.log.at(-1), 'quiet:false');
    call(w, 'talk-done');
    assert.equal(s.log.length, 3, 'once');
    ctl.lend(true);
    assert.equal(key(), undefined, 'Companion is open: it is Companion’s');
    ctl.lend(false);
    assert.ok(key());
    ctl.close();
    s.timers.splice(0).forEach((f: () => void) => f());
    assert.equal(key(), undefined, 'given back');
  });
  test('only its own page, on the Kriya it was opened from, may call it, and only by the listed names', () => {
    const { ctl, call } = rig();
    const w = ctl.open(LOCAL);
    assert.equal(ctl.call({}, w.url, 'info'), undefined);
    assert.equal(call(w, 'back', 'https://elsewhere.example/universe'), undefined);
    assert.equal(call(w, 'constructor'), undefined);
    assert.equal(ctl.shown, true);
  });
});

describe('Kriya Universe: wiring', () => {
  const f = () => {};
  test('the tray entry: under the name the panel gives, local and remote, only while it is on', () => {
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
    assert.match(main, /universe\?\.hide\(\)/);
    assert.equal(main.split('universe?.off()').length, main.split('companion?.off()').length);
    const pre = read('desktop', 'preload.cjs');
    assert.match(pre, /location\.pathname === '\/universe'/);
    for (const n of pre.match(/UNIVERSE_CALLS = \[([^\]]*)\]/)![1]!.matchAll(/'([\w-]+)'/g)) assert.match(read('desktop', 'universewin.mjs'), new RegExp(`\\b${n[1]}\\b`));
    for (const p of ['package-linux-native.sh', 'package-macos-native.sh', 'package-windows-native.ps1']) assert.ok(read('scripts', p).split('universewin.mjs').length >= 3, p);
    for (const p of ['main.mjs', 'lib.mjs', 'preload.cjs', 'universewin.mjs']) assert.doesNotMatch(read('desktop', p), /['"`](?:Kriya Universe|OS view)['"`]/, p);
  });
});
