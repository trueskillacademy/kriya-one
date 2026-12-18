// NAT-DICTATE1: dictation in any app (desktop/dictation.mjs, web/dictatepill.js, web/dictationkeys.js,
// web/one/cards/dictation.js). Electron is not a dependency of this repo: the controller and its Electron wiring are
// driven with fakes (globalShortcut, clipboard, ipcMain, BrowserWindow), the preload runs in a vm.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

const REPO = path.resolve(import.meta.dirname, '..');
const dict = await import(pathToFileURL(path.join(REPO, 'desktop', 'dictation.mjs')).href);
const keys = await import(pathToFileURL(path.join(REPO, 'web', 'dictationkeys.js')).href);
const read = (...p: string[]) => fs.readFileSync(path.join(REPO, ...p), 'utf8');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-dictate1-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function fakeShortcuts({ taken = [] as string[] } = {}) {
  const held = new Map<string, () => void>();
  const log: string[] = [];
  return {
    held,
    log,
    register(a: string, f: () => void) {
      log.push(`+${a}`);
      if (taken.includes(a) || held.has(a)) return false;
      held.set(a, f);
      return true;
    },
    unregister(a: string) {
      log.push(`-${a}`);
      held.delete(a);
    },
    press(a: string) {
      held.get(a)?.();
    },
  };
}

function fakeImage(empty = false) {
  return { isEmpty: () => empty, tag: 'png-bytes' };
}

function fakeClipboard(init: { text?: string; html?: string; rtf?: string; image?: any } = {}) {
  let c: any = { ...init };
  return {
    get state() {
      return c;
    },
    availableFormats: () => [...(c.text ? ['text/plain'] : []), ...(c.html ? ['text/html'] : []), ...(c.rtf ? ['text/rtf'] : []), ...(c.image ? ['image/png'] : [])],
    readText: () => c.text ?? '',
    readHTML: () => c.html ?? '',
    readRTF: () => c.rtf ?? '',
    readImage: () => c.image ?? fakeImage(true),
    writeText: (t: string) => void (c = { text: t }),
    write: (d: any) => void (c = { ...d }),
    clear: () => void (c = {}),
  };
}

function fakePill() {
  const sent: any[] = [];
  let shown = 0;
  let hidden = 0;
  return { sent, show: () => void shown++, hide: () => void hidden++, send: (m: any) => void sent.push(m), get shown() { return shown; }, get hidden() { return hidden; } };
}

function controller(over: Record<string, any> = {}) {
  const gs = over.globalShortcut ?? fakeShortcuts();
  const clipboard = over.clipboard ?? fakeClipboard();
  const pill = over.pill ?? fakePill();
  const ran: string[][] = [];
  const notes: string[] = [];
  const ctl = dict.createDictation({
    globalShortcut: gs,
    clipboard,
    pill,
    platform: 'linux',
    env: { DISPLAY: ':99', XDG_SESSION_TYPE: 'x11' },
    has: (c: string) => c === 'xdotool',
    run: async (cmd: string, args: string[]) => void ran.push([cmd, ...args]),
    notify: (t: string) => void notes.push(t),
    setTimeout: (f: () => void) => (f(), 0),
    ...over,
  });
  return { ctl, gs, clipboard, pill, ran, notes };
}

describe('NAT-DICTATE1 the shortcut', () => {
  test('the default does not clash with the clicker (F8, Tab) and is a valid accelerator', () => {
    assert.equal(dict.DEFAULT_HOTKEY, 'CommandOrControl+Shift+Space');
    assert.deepEqual(dict.normalizeHotkey(dict.DEFAULT_HOTKEY), { ok: true, accel: 'CommandOrControl+Shift+Space' });
  });
  test('normalizeHotkey accepts modifier shortcuts and F-keys, refuses the clicker keys and bare keys', () => {
    assert.deepEqual(dict.normalizeHotkey('Shift+Ctrl+d'), { ok: true, accel: 'Control+Shift+D' });
    assert.deepEqual(dict.normalizeHotkey('CmdOrCtrl+Alt+Space'), { ok: true, accel: 'CommandOrControl+Alt+Space' });
    assert.deepEqual(dict.normalizeHotkey('F9'), { ok: true, accel: 'F9' });
    for (const bad of ['F8', 'Tab', 'D', 'Space', '', 'Shift+D', 'Control+Shift', 'Control+A+B', 'Control+Bogus']) {
      const r = dict.normalizeHotkey(bad);
      assert.equal(r.ok, false, bad);
      assert.ok(r.error.length > 5, bad);
    }
    assert.match(dict.normalizeHotkey('F8').error, /clicker/);
  });
  test('web: a keydown becomes the same accelerator (Cmd on a Mac = Ctrl elsewhere); labels per OS', () => {
    assert.equal(keys.hotkeyFromEvent({ key: ' ', code: 'Space', ctrlKey: true, shiftKey: true }, 'linux'), 'CommandOrControl+Shift+Space');
    assert.equal(keys.hotkeyFromEvent({ key: ' ', code: 'Space', metaKey: true, shiftKey: true }, 'darwin'), 'CommandOrControl+Shift+Space');
    assert.equal(keys.hotkeyFromEvent({ key: '∂', code: 'KeyD', altKey: true, metaKey: true }, 'darwin'), 'CommandOrControl+Alt+D');
    assert.equal(keys.hotkeyFromEvent({ key: 'Shift', code: 'ShiftLeft', shiftKey: true }, 'linux'), '');
    assert.equal(keys.hotkeyLabel('CommandOrControl+Shift+Space', 'linux'), 'Ctrl+Shift+Space');
    assert.equal(keys.hotkeyLabel('CommandOrControl+Shift+Space', 'darwin'), '⌘⇧Space');
    // What the card records, the app accepts.
    assert.equal(dict.normalizeHotkey(keys.hotkeyFromEvent({ key: 'k', code: 'KeyK', ctrlKey: true, altKey: true }, 'win32')).accel, 'CommandOrControl+Alt+K');
  });
});

describe('NAT-DICTATE1 registration and unregistration', () => {
  test('off by default: nothing is registered until it is turned on', () => {
    const { ctl, gs } = controller({ file: path.join(tmp, 'none', 'dictation.json') });
    const st = ctl.apply();
    assert.equal(st.enabled, false);
    assert.equal(st.registered, false);
    assert.equal(gs.held.size, 0);
  });
  test('on → registered; a new shortcut swaps it; off → unregistered; dispose lets go', () => {
    const file = path.join(tmp, 'a', 'dictation.json');
    const { ctl, gs } = controller({ file });
    let r = ctl.set({ enabled: true });
    assert.equal(r.ok, true);
    assert.deepEqual([...gs.held.keys()], ['CommandOrControl+Shift+Space']);
    r = ctl.set({ hotkey: 'Control+Alt+D' });
    assert.equal(r.ok, true);
    assert.deepEqual([...gs.held.keys()], ['Control+Alt+D']);
    assert.ok(gs.log.includes('-CommandOrControl+Shift+Space'));
    r = ctl.set({ enabled: false });
    assert.equal(gs.held.size, 0);
    ctl.set({ enabled: true });
    ctl.dispose();
    assert.equal(gs.held.size, 0);
  });
  test('a shortcut another app holds is refused in plain words, and the old one keeps working', () => {
    const gs = fakeShortcuts({ taken: ['Control+Alt+T'] });
    const { ctl } = controller({ globalShortcut: gs, file: path.join(tmp, 'b', 'dictation.json') });
    ctl.set({ enabled: true });
    const r = ctl.set({ hotkey: 'Control+Alt+T' });
    assert.equal(r.ok, false);
    assert.match(r.error, /taken/);
    assert.deepEqual([...gs.held.keys()], ['CommandOrControl+Shift+Space']);
    assert.equal(ctl.status().hotkey, 'CommandOrControl+Shift+Space');
    assert.equal(ctl.set({ hotkey: 'F8' }).ok, false);
  });
  test('press → listening (pill shown, Esc held); press again → stop; Esc → cancel (Esc let go)', () => {
    const { ctl, gs, pill } = controller({ file: path.join(tmp, 'c', 'dictation.json') });
    ctl.set({ enabled: true });
    gs.press('CommandOrControl+Shift+Space');
    assert.equal(ctl.state(), 'listening');
    assert.equal(pill.shown, 1);
    assert.deepEqual(pill.sent.at(-1), { cmd: 'start', hotkey: 'CommandOrControl+Shift+Space', stopOnSilence: false });
    assert.ok(gs.held.has('Escape'), 'Esc is grabbed only while listening');
    gs.press('CommandOrControl+Shift+Space');
    assert.equal(ctl.state(), 'transcribing');
    assert.deepEqual(pill.sent.at(-1), { cmd: 'stop' });
    gs.press('CommandOrControl+Shift+Space'); // ignored while transcribing
    assert.equal(ctl.state(), 'transcribing');
    gs.press('Escape');
    assert.equal(ctl.state(), 'idle');
    assert.ok(!gs.held.has('Escape'));
    assert.deepEqual(pill.sent.at(-1), { cmd: 'cancel' });
  });
  test('the settings are kept in dictation.json and read back; a broken file means off + default', () => {
    const file = path.join(tmp, 'd', 'dictation.json');
    const { ctl } = controller({ file });
    ctl.set({ enabled: true, hotkey: 'Alt+Shift+D' });
    // stopOnSilence: the 0.5.7 "Stop when I stop talking" option (test/nat-dictate2-silence.test.ts), off by default.
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { enabled: true, hotkey: 'Alt+Shift+D', stopOnSilence: false });
    assert.deepEqual(dict.readSettings(file), { enabled: true, hotkey: 'Alt+Shift+D', stopOnSilence: false });
    fs.writeFileSync(file, '{oops');
    assert.deepEqual(dict.readSettings(file), { enabled: false, hotkey: dict.DEFAULT_HOTKEY, stopOnSilence: false });
    fs.writeFileSync(file, JSON.stringify({ enabled: true, hotkey: 'F8' }));
    assert.deepEqual(dict.readSettings(file), { enabled: true, hotkey: dict.DEFAULT_HOTKEY, stopOnSilence: false });
  });
});

describe('NAT-DICTATE1 paste: clipboard saved and restored', () => {
  test('X11: the text is pasted with xdotool and the user\'s clipboard (text, HTML, image) comes back', async () => {
    const img = fakeImage();
    const clipboard = fakeClipboard({ text: 'mine', html: '<b>mine</b>', image: img });
    let duringPaste: any = null;
    const { ctl, ran } = controller({ clipboard, run: async (cmd: string, args: string[]) => void ((duringPaste = { ...clipboard.state }), ran.push([cmd, ...args])) });
    const r = await ctl.paste('hello world');
    assert.deepEqual(r, { ok: true, pasted: true });
    assert.deepEqual(duringPaste, { text: 'hello world' });
    assert.deepEqual(ran, [['xdotool', 'key', '--clearmodifiers', 'ctrl+v']]);
    assert.deepEqual(clipboard.state, { text: 'mine', html: '<b>mine</b>', image: img });
  });
  test('Electron 44+ async clipboard (read/write with ClipboardItem, as probed on 44.9.3): HTML + text come back, X11 raw types are not written', async () => {
    class FakeItem {
      data: Record<string, Blob>;
      constructor(data: Record<string, Blob>) {
        this.data = data;
      }
      get types() {
        return Object.keys(this.data);
      }
      async getType(t: string) {
        return this.data[t];
      }
    }
    let items: FakeItem[] = [new FakeItem({ 'text/html': new Blob(['<i>mine</i>'], { type: 'text/html' }), 'text/plain': new Blob(['mine']), 'electron application/osclipboard;format="TARGETS"': new Blob([new Uint8Array([29, 1])]) })];
    const writes: any[] = [];
    const clipboard = {
      read: async () => items,
      readText: async () => ((await items[0]?.getType('text/plain'))?.text() ?? ''),
      writeText: async (t: string) => void (items = [new FakeItem({ 'text/plain': new Blob([t]) })]),
      write: async (list: FakeItem[]) => void (writes.push(list), (items = list)),
      clear: async () => void (items = []),
      has: async (t: string) => !!items[0]?.types.includes(t),
    };
    const { ctl } = controller({ clipboard, ClipboardItem: FakeItem });
    assert.deepEqual(await ctl.paste('dictated'), { ok: true, pasted: true });
    assert.equal(writes.length, 1);
    assert.deepEqual(items[0].types.sort(), ['text/html', 'text/plain']);
    assert.equal(await (await items[0].getType('text/html')).text(), '<i>mine</i>');
    assert.equal(await clipboard.readText(), 'mine');
    // An empty clipboard is cleared again; a write it refuses still puts the text back.
    items = [];
    await ctl.paste('x');
    assert.deepEqual(items, []);
    items = [new FakeItem({ 'text/plain': new Blob(['mine']) })];
    clipboard.write = async () => {
      throw new Error('ClipboardItem type not supported');
    };
    await ctl.paste('y');
    assert.equal(await clipboard.readText(), 'mine');
  });
  test('an empty clipboard stays empty after the paste', async () => {
    const clipboard = fakeClipboard();
    const { ctl } = controller({ clipboard });
    await ctl.paste('x');
    assert.deepEqual(clipboard.state, {});
  });
  test('something copied meanwhile is not overwritten', async () => {
    const clipboard = fakeClipboard({ text: 'mine' });
    const { ctl } = controller({ clipboard, setTimeout: (f: () => void) => (clipboard.writeText('copied meanwhile'), f(), 0) });
    await ctl.paste('dictated');
    assert.deepEqual(clipboard.state, { text: 'copied meanwhile' });
  });
  test('the keystroke failing leaves the text on the clipboard with a notice', async () => {
    const clipboard = fakeClipboard({ text: 'mine' });
    const { ctl, notes } = controller({ clipboard, run: async () => { throw new Error('no display'); } });
    const r = await ctl.paste('dictated');
    assert.equal(r.pasted, false);
    assert.equal(clipboard.readText(), 'dictated');
    assert.match(notes[0], /Copied: press Ctrl\+V/);
  });
  test('Wayland without wtype: copied, "press Ctrl+V", nothing typed or restored', async () => {
    const clipboard = fakeClipboard({ text: 'mine' });
    const { ctl, ran, notes } = controller({ clipboard, env: { WAYLAND_DISPLAY: 'wayland-0', XDG_SESSION_TYPE: 'wayland' }, has: () => true && false });
    const r = await ctl.paste('dictated');
    assert.deepEqual(r, { ok: true, pasted: false, why: 'wayland' });
    assert.equal(ran.length, 0);
    assert.equal(clipboard.readText(), 'dictated');
    assert.match(notes[0], /Copied: press Ctrl\+V.*wtype/);
    assert.equal(ctl.status().paste, 'copy');
  });
  test('GNOME on Wayland (no virtual-keyboard protocol): wtype is never run, the hint does not offer it; wlroots / KDE: it does', async () => {
    const gnome = { WAYLAND_DISPLAY: 'wayland-0', XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' };
    assert.equal(dict.pasteCommand('linux', gnome, () => true), null, 'wtype fails on GNOME: copy instead');
    const clipboard = fakeClipboard({ text: 'mine' });
    const { ctl, ran, notes } = controller({ clipboard, env: gnome, has: () => true });
    const r = await ctl.paste('dictated');
    assert.deepEqual(r, { ok: true, pasted: false, why: 'wayland' });
    assert.equal(ran.length, 0);
    assert.equal(clipboard.readText(), 'dictated');
    assert.match(notes[0], /^Copied: press Ctrl\+V\./);
    assert.doesNotMatch(notes[0], /wtype/);
    const sway = dict.copiedNotice('linux', 'wayland', { XDG_CURRENT_DESKTOP: 'sway' });
    assert.match(sway, /wlroots .*KDE.*installing wtype lets Kriya paste/);
  });
  test('macOS without Accessibility: asks for it, copies, says ⌘V; with it: osascript keystroke', async () => {
    let asked = 0;
    let granted = false;
    const clipboard = fakeClipboard({ text: 'mine' });
    const { ctl, ran, notes } = controller({ clipboard, platform: 'darwin', env: {}, accessibility: () => (granted ? 'granted' : 'needed'), askAccessibility: () => void asked++ });
    assert.equal(ctl.status().paste, 'needs-accessibility');
    let r = await ctl.paste('one');
    assert.equal(r.why, 'accessibility');
    assert.equal(asked, 1);
    assert.match(notes[0], /⌘V.*Accessibility/);
    granted = true;
    r = await ctl.paste('two');
    assert.equal(r.pasted, true);
    assert.equal(ran[0][0], 'osascript');
    assert.match(ran[0].join(' '), /keystroke "v" using command down/);
    assert.equal(clipboard.readText(), 'one'); // the clipboard before the second paste came back
  });
  test('pasteCommand per OS', () => {
    assert.equal(dict.pasteCommand('win32', {}, () => false).cmd, 'powershell.exe');
    assert.match(dict.pasteCommand('win32', {}, () => false).args.join(' '), /SendKeys\('\^v'\)/);
    assert.equal(dict.pasteCommand('linux', { DISPLAY: ':0' }, () => false), null);
    assert.equal(dict.pasteCommand('linux', { WAYLAND_DISPLAY: 'w', XDG_SESSION_TYPE: 'wayland' }, (c: string) => c === 'wtype').cmd, 'wtype');
    assert.equal(dict.pasteCommand('linux', { WAYLAND_DISPLAY: 'w', XDG_SESSION_TYPE: 'wayland' }, (c: string) => c === 'xdotool'), null, 'xdotool only reaches XWayland windows');
  });
  test('the pill\'s text is pasted; nothing heard / an error shows on the pill and nothing is pasted', async () => {
    const { ctl, gs, pill, ran } = controller({ file: path.join(tmp, 'e', 'dictation.json') });
    ctl.set({ enabled: true });
    assert.deepEqual(await ctl.finished({ text: 'late' }), { ok: false }, 'nothing while idle');
    gs.press('CommandOrControl+Shift+Space');
    gs.press('CommandOrControl+Shift+Space');
    assert.equal((await ctl.finished({ text: '  Hello there. ' })).pasted, true);
    assert.equal(ran.length, 1);
    gs.press('CommandOrControl+Shift+Space');
    gs.press('CommandOrControl+Shift+Space');
    await ctl.finished({ error: 'server down' });
    assert.deepEqual(pill.sent.at(-1), { cmd: 'show', kind: 'error', text: 'server down' });
    assert.equal(ran.length, 1);
  });
});

describe('NAT-DICTATE1 Electron wiring (installDictation with fakes)', () => {
  function wire(allowed = true) {
    const handlers = new Map<string, any>();
    const ons = new Map<string, any>();
    const wins: any[] = [];
    class FakeWin {
      opts: any;
      webContents: any;
      destroyed = false;
      shownInactive = 0;
      url = '';
      constructor(opts: any) {
        this.opts = opts;
        const sent: any[] = [];
        this.webContents = { sent, isLoading: () => false, on: () => {}, send: (ch: string, m: any) => sent.push([ch, m]) };
        wins.push(this);
      }
      isDestroyed() { return this.destroyed; }
      destroy() { this.destroyed = true; }
      setAlwaysOnTop() {}
      setVisibleOnAllWorkspaces() {}
      setBounds(b: any) { this.opts.bounds = b; }
      loadURL(u: string) { this.url = u; return Promise.resolve(); }
      showInactive() { this.shownInactive++; }
      hide() {}
    }
    const gs = fakeShortcuts();
    const e = {
      app: { on: () => {} },
      BrowserWindow: FakeWin,
      globalShortcut: gs,
      clipboard: fakeClipboard(),
      ipcMain: { handle: (ch: string, f: any) => handlers.set(ch, f), on: (ch: string, f: any) => ons.set(ch, f) },
      screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 800 } }) },
      shell: { openExternal: async () => {} },
      systemPreferences: { isTrustedAccessibilityClient: () => true },
    };
    const ctl = dict.installDictation(e, { file: path.join(tmp, `w${Math.random()}`, 'dictation.json'), preload: '/app/preload.cjs', pillUrl: () => 'http://127.0.0.1:8810/ui/dictatepill.html', allowed: () => allowed, log: () => {}, run: async () => {}, has: () => true, env: { DISPLAY: ':99', XDG_SESSION_TYPE: 'x11' } });
    return { ctl, handlers, ons, wins, gs };
  }
  test('the settings IPC answers only the active Kriya panel', async () => {
    const ok = wire(true);
    assert.equal((await ok.handlers.get('kriya:dictation-set')({ sender: {} }, { enabled: true })).ok, true);
    assert.equal((await ok.handlers.get('kriya:dictation-get')({ sender: {} })).registered, true);
    const no = wire(false);
    assert.deepEqual(await no.handlers.get('kriya:dictation-set')({ sender: {} }, { enabled: true }), { ok: false });
    assert.deepEqual(await no.handlers.get('kriya:dictation-get')({ sender: {} }), { ok: false });
    assert.equal(no.gs.held.size, 0);
  });
  test('the pill: hardened, not focusable, always on top, shown without focus; only it may hand back text', async () => {
    const { handlers, ons, wins, gs } = wire(true);
    await handlers.get('kriya:dictation-set')({ sender: {} }, { enabled: true });
    gs.press('CommandOrControl+Shift+Space');
    assert.equal(wins.length, 1);
    const w = wins[0];
    assert.equal(w.url, 'http://127.0.0.1:8810/ui/dictatepill.html');
    assert.equal(w.opts.focusable, false);
    assert.equal(w.opts.alwaysOnTop, true);
    assert.equal(w.shownInactive, 1);
    assert.deepEqual(
      { ci: w.opts.webPreferences.contextIsolation, ni: w.opts.webPreferences.nodeIntegration, sb: w.opts.webPreferences.sandbox, ws: w.opts.webPreferences.webSecurity },
      { ci: true, ni: false, sb: true, ws: true },
    );
    assert.deepEqual(w.webContents.sent.at(-1), ['kriya:dictation-cmd', { cmd: 'start', hotkey: 'CommandOrControl+Shift+Space', stopOnSilence: false }]);
    const other = { sender: {} };
    assert.deepEqual(await handlers.get('kriya:dictation-done')(other, { text: 'x' }), { ok: false });
    const rv: any = {};
    ons.get('kriya:dictation-role')({ sender: {}, set returnValue(v: any) { rv.v = v; } });
    assert.equal(rv.v, false);
    ons.get('kriya:dictation-role')({ sender: w.webContents, set returnValue(v: any) { rv.v = v; } });
    assert.equal(rv.v, true);
    gs.press('CommandOrControl+Shift+Space');
    assert.equal((await handlers.get('kriya:dictation-done')({ sender: w.webContents }, { text: 'hi' })).pasted, true);
  });
  test('beforeReady turns on the Wayland global-shortcuts portal only on Wayland', () => {
    const sw: string[][] = [];
    const app = { commandLine: { appendSwitch: (...a: string[]) => sw.push(a) } };
    dict.beforeReady(app, 'linux', { DISPLAY: ':0', XDG_SESSION_TYPE: 'x11' });
    dict.beforeReady(app, 'darwin', { WAYLAND_DISPLAY: 'x' });
    assert.equal(sw.length, 0);
    dict.beforeReady(app, 'linux', { WAYLAND_DISPLAY: 'wayland-0' });
    assert.deepEqual(sw, [['enable-features', 'GlobalShortcutsPortal']]);
  });
});

describe('NAT-DICTATE1 preload, settings card, packaging', () => {
  const src = read('desktop', 'preload.cjs');
  const runPreload = (href: string, role: string, pill: boolean) => {
    const exposed: Record<string, any> = {};
    const invoked: any[] = [];
    const electron = {
      contextBridge: { exposeInMainWorld: (k: string, v: any) => void (exposed[k] = v) },
      ipcRenderer: { invoke: (...a: any[]) => (invoked.push(a), Promise.resolve()), on: () => {}, sendSync: (ch: string) => (ch === 'kriya:preload-info' ? { role } : ch === 'kriya:dictation-role' ? pill : null) },
    };
    vm.runInNewContext(src, { require: (m: string) => (m === 'electron' ? electron : assert.fail(m)), location: new URL(href), process: { platform: 'linux' } });
    return { exposed, invoked };
  };
  test('the pill gets only its own four calls (silence: 0.5.7 stop when I stop talking); the panels get dictation get/set/openAccessibility', async () => {
    const p = runPreload('http://127.0.0.1:8810/ui/dictatepill.html', 'local', true);
    assert.deepEqual(Object.keys(p.exposed), ['kriyaPill']);
    assert.deepEqual(Object.keys(p.exposed.kriyaPill).sort(), ['cancel', 'done', 'onCommand', 'silence']);
    // Same page, but the app does not know it as its pill: the ordinary local panel bridge (no kriyaPill).
    assert.ok(!runPreload('http://127.0.0.1:8810/ui/dictatepill.html', 'local', false).exposed.kriyaPill);
    // Another page claiming to be the pill gets nothing pill-like.
    assert.ok(!runPreload('http://127.0.0.1:8810/', 'local', true).exposed.kriyaPill);
    const l = runPreload('http://127.0.0.1:8810/', 'local', false);
    assert.deepEqual(Object.keys(l.exposed.kriyaDesktop.dictation).sort(), ['get', 'openAccessibility', 'set']);
    await l.exposed.kriyaDesktop.dictation.set({ enabled: true, hotkey: 'F9', extra: 'x' });
    assert.equal(JSON.stringify(l.invoked.at(-1)), JSON.stringify(['kriya:dictation-set', { enabled: true, hotkey: 'F9' }]));
    const r = runPreload('https://kriya.example/', 'remote', false);
    assert.ok(r.exposed.kriyaDesktop.dictation);
    assert.ok(!runPreload('file:///app/welcome.html', 'welcome', false).exposed.kriyaDesktop.dictation, 'not on the mode picker');
  });
  test('Settings → Voice has "Dictation in any app" in both modes, with its card', async () => {
    const routes = read('web', 'one', 'routes.js');
    assert.match(routes, /\{ key: 'dictation', title: 'Dictation in any app', cards: \['dictation'\] \}/);
    assert.match(routes, /dictation: \{ title: 'Dictation in any app', words: '[^']*hotkey/);
    assert.match(read('web', 'one', 'sections.js'), /dictation: \(\) => dictationCard\(\)/);
    const card = read('web', 'one', 'cards', 'dictation.js');
    assert.match(card, /window\.kriyaDesktop\?\.dictation/);
    assert.match(card, /Not F8 or Tab/);
  });
  test('main.mjs installs it after ready; the packagers ship dictation.mjs; the Mac app says why it sends Apple Events', () => {
    const main = read('desktop', 'main.mjs');
    assert.match(main, /installDictation\(\{ app, BrowserWindow, globalShortcut, clipboard/);
    assert.match(main, /allowed: fromActivePanel/);
    assert.match(read('scripts', 'package-linux-native.sh'), /for _f in [^;]*dictation\.mjs/);
    assert.match(read('scripts', 'package-macos-native.sh'), /for _f in [^;]*dictation\.mjs/);
    assert.match(read('scripts', 'package-macos-native.sh'), /NSAppleEventsUsageDescription/);
    assert.match(read('scripts', 'package-windows-native.ps1'), /'updater\.mjs', 'dictation\.mjs'/);
  });
  test('the pill page: own CSS and module, light and dark, the panel\'s voice pipeline (transcribe)', () => {
    const html = read('web', 'dictatepill.html');
    assert.match(html, /<script type="module" src="\/ui\/dictatepill\.js">/);
    assert.ok(!/<script>(?!<)/.test(html), 'no inline script (the panel CSP is script-src self)');
    assert.match(read('web', 'dictatepill.css'), /prefers-color-scheme: dark/);
    assert.match(read('web', 'dictatepill.js'), /import \{ encodeWav, transcribe \} from '\.\/voice\.js'/);
  });
});
