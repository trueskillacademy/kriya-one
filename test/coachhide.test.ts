import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

// The Meeting Coach window stays out of screen sharing (desktop/coachwin.mjs: setContentProtection), on by default, with
// a switch in the window. Electron is not a dependency here: a fake window stands in for it and records the order of the
// calls; main.mjs is read for the wiring, preload.cjs is run.

const REPO = path.resolve(import.meta.dirname, '..');
const read = (...p: string[]) => fs.readFileSync(path.join(REPO, ...p), 'utf8');
const cw = await import(pathToFileURL(path.join(REPO, 'desktop', 'coachwin.mjs')).href);
const TARGET = { mode: 'local', base: 'http://127.0.0.1:8810/' };

function setup(platform = 'darwin', saved: any = null) {
  const s = { saved, made: [] as any[] };
  const make = (b: any) => {
    const w: any = { options: b, calls: [] as string[], on_: {} as Record<string, (() => void)[]>, gone: false, min: false, url: '' };
    const emit = (e: string) => (w.on_[e] ?? []).forEach((f: () => void) => f());
    if (b.show !== false) w.calls.push('show'); // as Electron: a window not asked to wait is on screen at once
    Object.assign(w, {
      webContents: { getURL: () => w.url },
      isDestroyed: () => w.gone,
      isMinimized: () => w.min,
      restore: () => ((w.min = false), w.calls.push('restore'), emit('restore')),
      show: () => (w.calls.push('show'), emit('show')),
      focus() {},
      setContentProtection: (on: boolean) => w.calls.push(`protect:${on}`),
      setAlwaysOnTop() {},
      getNormalBounds: () => ({ x: 0, y: 0, width: 400, height: 600 }),
      on: (e: string, f: () => void) => (w.on_[e] ??= []).push(f),
      emit,
      loadURL: async (u: string) => void ((w.url = u), w.calls.push('load')),
      close: () => (emit('close'), (w.gone = true), emit('closed')),
    });
    s.made.push(w);
    return w;
  };
  const wins = cw.createCoachWindows({ make, platform, workArea: () => ({ x: 0, y: 0, width: 1600, height: 1000 }), load: () => s.saved, save: (x: any) => (s.saved = structuredClone(x)) });
  return { s, wins, open: () => wins.open(TARGET) };
}
const last = (w: any) => w.calls.filter((c: string) => c.startsWith('protect:')).at(-1);

describe('the coach window is kept out of screen sharing', () => {
  for (const platform of ['darwin', 'win32']) {
    test(`${platform}, fresh install: protected before it is first shown and before the page loads`, () => {
      const { open } = setup(platform);
      const w = open();
      assert.equal(w.options.show, false);
      assert.equal(w.calls[0], 'protect:true', w.calls.join(' '));
      assert.ok(w.calls.includes('show'), 'it is shown');
    });
  }

  test('upgraded install (a state file without the setting, or a damaged value): on', () => {
    for (const saved of [{ orientation: 'portrait', portrait: { x: 1, y: 1, width: 400, height: 600 } }, {}, { hideFromShare: 'no' }, 'x']) {
      assert.equal(setup('darwin', saved).open().calls[0], 'protect:true', JSON.stringify(saved));
    }
  });

  test('set again after it is shown again, restored, and made anew', () => {
    const { s, wins, open } = setup();
    const w = open();
    for (const act of [() => open(), () => ((w.min = true), open()), () => w.emit('show'), () => w.emit('restore')]) {
      w.calls.length = 0;
      act();
      assert.equal(last(w), 'protect:true', w.calls.join(' '));
      assert.ok(w.calls.lastIndexOf('protect:true') > w.calls.lastIndexOf('show'), w.calls.join(' '));
    }
    wins.close();
    const again = open();
    assert.notEqual(again, w);
    assert.equal(again.calls[0], 'protect:true');
    assert.equal(s.made.length, 2);
  });

  test('the switch: only for the coach window, at once, remembered across a restart', () => {
    const one = setup();
    const w = one.open();
    assert.deepEqual(one.wins.hide({}, false), { ok: false });
    assert.equal(last(w), 'protect:true', 'another page changes nothing');
    assert.deepEqual(one.wins.hide(w.webContents), { ok: true, supported: true, on: true }, 'asking changes nothing');
    assert.deepEqual(one.wins.hide(w.webContents, 'off'), { ok: true, supported: true, on: true });
    assert.deepEqual(one.wins.hide(w.webContents, false), { ok: true, supported: true, on: false });
    assert.equal(last(w), 'protect:false');
    assert.equal(one.s.saved.hideFromShare, false);
    w.calls.length = 0;
    w.emit('show');
    assert.equal(last(w), 'protect:false', 'showing again does not switch it back on');
    w.close();
    assert.equal(one.s.saved.hideFromShare, false, 'saving the place on close keeps it');
    const two = setup('darwin', one.s.saved);
    const w2 = two.open();
    assert.equal(w2.calls[0], 'protect:false');
    two.wins.hide(w2.webContents, true);
    assert.equal(last(w2), 'protect:true');
    assert.equal(two.s.saved.hideFromShare, true);
  });

  test('Linux: not possible, so nothing is set and the page is told; the saved choice is left alone', () => {
    const { s, wins, open } = setup('linux', { hideFromShare: true });
    const w = open();
    assert.ok(!w.calls.some((c: string) => c.startsWith('protect:')));
    assert.ok(w.calls.includes('show'));
    assert.deepEqual(wins.hide(w.webContents, false), { ok: true, supported: false, on: false });
    assert.equal(s.saved.hideFromShare, true);
  });

  test('no other Kriya window is touched: only coachwin.mjs protects a window', () => {
    for (const f of fs.readdirSync(path.join(REPO, 'desktop')).filter((f) => /\.(mjs|cjs)$/.test(f) && f !== 'coachwin.mjs')) assert.doesNotMatch(read('desktop', f), /setContentProtection/, f);
  });

  test('wired: main.mjs answers only Kriya pages; the preload offers it to local and remote pages only', async () => {
    const main = read('desktop', 'main.mjs');
    assert.match(main, /ipcMain\.handle\('kriya:coach-hide', \(ev, on\) => \(fromActivePanel\(ev\) \? coach\.hide\(ev\.sender, on\) : \{ ok: false \}\)\)/);
    assert.match(main, /display: \(\) => coach\.window && screen\.getDisplayMatching\(coach\.window\.getBounds\(\)\)\.id/);
    for (const [href, role, has] of [['http://127.0.0.1:8810/coach', 'local', true], ['https://kriya.example/coach', 'remote', true], ['file:///app/welcome.html', 'welcome', false]] as const) {
      const exposed: Record<string, any> = {};
      const invoked: unknown[][] = [];
      const electron = { contextBridge: { exposeInMainWorld: (k: string, v: unknown) => (exposed[k] = v) }, ipcRenderer: { sendSync: () => ({ role }), invoke: async (...a: unknown[]) => void invoked.push(a), on() {} } };
      vm.runInNewContext(read('desktop', 'preload.cjs'), { require: () => electron, location: new URL(href), process: { platform: 'darwin' } });
      assert.equal(typeof exposed.kriyaDesktop.coachHide === 'function', has, role);
      if (!has) continue;
      await exposed.kriyaDesktop.coachHide();
      await exposed.kriyaDesktop.coachHide(false);
      await exposed.kriyaDesktop.coachHide('yes');
      assert.deepEqual(invoked, [['kriya:coach-hide', null], ['kriya:coach-hide', false], ['kriya:coach-hide', null]]);
    }
  });

  test('"Check it" (video only): the screen the coach window is on, no sound; never another screen', async () => {
    const sources = [{ id: 'screen:1', display_id: '1' }, { id: 'screen:2', display_id: '2' }];
    const ask = (display: unknown, request: object, list: unknown[] = sources) => {
      const handler = cw.displayMediaHandler({ desktopCapturer: { getSources: async () => list }, isCoach: () => true, display: () => display });
      return new Promise((r) => handler({ frame: 'coach', ...request }, r));
    };
    const check = { videoRequested: true, audioRequested: false };
    assert.deepEqual(await ask(2, check), { video: sources[1] });
    assert.deepEqual(await ask(9, check), {}, 'not found: better nothing than another screen, which would look hidden');
    assert.deepEqual(await ask(null, check, [sources[0]]), { video: sources[0] }, 'one screen: that one');
    assert.deepEqual(await ask(2, { videoRequested: true, audioRequested: true }), { video: sources[0], audio: 'loopback' }, 'the call sound is as before');
  });
});

describe('the words in the window (web/coach/sharelib.js)', () => {
  test('a Mac is not promised; Windows says what older versions do; Linux says it is not possible', async () => {
    const { shareText } = await import(pathToFileURL(path.join(REPO, 'web', 'coach', 'sharelib.js')).href);
    const mac = shareText('darwin', true);
    assert.match(mac, /some meeting apps on newer macOS \(15 and later\) may still show it/);
    assert.match(mac, /test call/);
    assert.match(mac, /only one other window or a browser tab/);
    assert.doesNotMatch(mac, /don’t see|never|always hidden/i);
    assert.match(shareText('win32', true), /older Windows.*black box/);
    for (const p of ['darwin', 'win32']) assert.match(shareText(p, false), /^Off:/);
    assert.match(shareText('linux', false), /isn’t possible on Linux/);
  });
});
