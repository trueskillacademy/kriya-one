// The OS view's window in the desktop shell: a full-screen window of its own, on the screen Kriya's window is on. It is a
// page of the Kriya the shell shows (<base>/universe, web/universe/), in the main window's session, so it is signed in.
// What this file looks after:
//   - one of the two is in front: Back (or "Open Kriya") hides the desk and brings the main window; the desk's page and
//     its work stay, and opening it again shows it as it was;
//   - one listener in the whole app: the main window is quiet while the desk is on the screen, the desk while it is not;
//     Companion closes when the desk opens; the desk lets go of the microphone for a meeting (Meeting Coach) or dictation;
//   - Ctrl+Alt+K from every other program: press to talk to Kriya, press again to send. A system-wide shortcut says when it goes
//     down, never when it is let go, so there is no holding here. In the desk's own window the page has the key itself (hold
//     works there), so the shortcut is given back while that window has the focus;
//   - sleep and lock: the page is told at once;
//   - switched off, or another Kriya chosen: the page may save and say goodbye (LIMITS.leaveMs), then the window goes.
// The visible name comes from the panel (server/universe.ts), so it is written in one place only. No `electron` import:
// main.mjs hands its modules in, and test/universe-desktop.test.ts drives it with fakes.

import { LIMITS as MIC, watchLinuxLock } from './companionwin.mjs';

export const TALK = 'Control+Alt+K';
export const LIMITS = { leaveMs: 3500, micMs: MIC.micMs };

/** The desk's page of the active Kriya (local or remote), or null in the mode picker. */
export function universeUrl(target) {
  if (!target || target.mode === 'picker' || !target.base) return null;
  try {
    return new URL('/universe', target.base).toString();
  } catch {
    return null;
  }
}

/**
 * The controller. d: { make(options) → BrowserWindow, screen, main() → the main window or null, showMain(), platform,
 * shortcuts (globalShortcut), power (powerMonitor), watchLock(cb) → stop (Linux), closeCompanion(), onOpen(on the screen), quitting(), later(f, ms), log }.
 */
export function createUniverse(d) {
  const log = d.log ?? (() => {});
  const later = d.later ?? ((f, ms) => setTimeout(f, ms));
  let win = null;
  let url = '';
  let shown = false;
  let quiet = false; // the main window doesn't listen
  let ending = false;
  let stopLock = null;
  let micFree = [];
  let lent = false; // Companion is open: the same shortcut is Companion's
  let talkKey = false; // the shortcut is ours now
  let talking = false; // a sentence is said while the desk is hidden
  const holds = new Set(); // 'meeting' | 'dictation': who uses the microphone instead
  const away = new Set(); // 'locked' | 'sleep'

  const live = () => (win && !win.isDestroyed() ? win : null);
  const tell = (m) => live()?.webContents.send('kriya:universe-event', m);
  const holder = () => (holds.has('meeting') ? 'meeting' : holds.has('dictation') ? 'dictation' : null);

  function setQuiet(on) {
    if (on !== quiet) d.onOpen?.((quiet = on));
  }
  function setShown(on) {
    if (on === shown) return;
    shown = on;
    // Whoever stops listening is told first.
    if (on) (talking = false), setQuiet(true), tell({ type: 'shown', on });
    else tell({ type: 'shown', on }), setQuiet(false);
  }
  /** Held while the desk's page is there and another program (or Kriya's main window) has the keyboard. */
  function setKey(on) {
    if (lent) on = false;
    if (!d.shortcuts || on === talkKey) return;
    if (!on) return d.shortcuts.unregister(TALK), void (talkKey = false);
    talkKey = d.shortcuts.register(TALK, talk) === true;
    if (!talkKey) log(`universe: ${TALK} belongs to another program`);
  }
  function talk() {
    if (!live() || ending) return;
    if (!shown) {
      setQuiet(true); // the main window lets go of the microphone first
      talking = true;
    }
    tell({ type: 'talk', hidden: !shown });
  }
  function talkDone() {
    if (!talking) return;
    talking = false;
    if (!shown) setQuiet(false);
  }
  function setAway(why, on) {
    if (on === away.has(why)) return;
    if (on) away.add(why);
    else away.delete(why);
    tell({ type: 'away', why: [...away][0] ?? null });
  }
  const power = { 'lock-screen': () => setAway('locked', true), 'unlock-screen': () => setAway('locked', false), suspend: () => setAway('sleep', true), resume: () => setAway('sleep', false) };

  function gone() {
    setKey(false);
    talkDone();
    win = null;
    ending = false;
    away.clear();
    micFree.splice(0).forEach((f) => f());
    for (const [e, f] of Object.entries(power)) d.power.off(e, f);
    stopLock?.();
    stopLock = null;
    setShown(false);
    log('universe: closed');
  }

  function front() {
    if (win.isMinimized()) win.restore();
    win.show();
    if (!win.isFullScreen()) win.setFullScreen(true);
    win.focus();
    setShown(true);
  }

  function open(target) {
    const next = universeUrl(target);
    if (!next || ending) return null;
    setQuiet(true); // before Companion goes, or the main window would listen in between
    d.closeCompanion?.();
    if (live()) {
      front();
      return win;
    }
    url = next;
    const m = d.main();
    const area = (m && !m.isDestroyed() ? d.screen.getDisplayMatching(m.getNormalBounds()) : d.screen.getPrimaryDisplay()).workArea;
    win = d.make({ x: area.x, y: area.y, width: area.width, height: area.height, minWidth: 480, minHeight: 360, show: false });
    // The system's own way to close it (Alt+F4, the title bar): the same as Back.
    win.on('close', (ev) => {
      if (d.quitting?.() || ending) return;
      ev.preventDefault();
      back();
    });
    win.on('closed', gone);
    win.on('focus', () => setKey(false));
    win.on('blur', () => setKey(live() !== null));
    win.on('hide', () => setKey(live() !== null));
    win.on('minimize', () => setShown(false));
    win.on('restore', () => setShown(true));
    win.webContents.on('render-process-gone', (_e, x) => {
      log(`universe: the page stopped (${x?.reason})`);
      end();
      d.showMain();
    });
    for (const [e, f] of Object.entries(power)) d.power.on(e, f);
    if (d.platform === 'linux') stopLock = d.watchLock?.((on) => setAway('locked', on)) ?? null;
    win.loadURL(url).catch((e) => log(`universe: ${url} did not load: ${e?.message || e}`));
    front();
    log(`universe: ${url}`);
    return win;
  }

  /** Off the screen; the page and its work stay. macOS: a full-screen window has a space of its own, which stays behind
   * black when the window hides in it, so it leaves full screen first. */
  function hide() {
    if (!live() || !shown) return;
    setShown(false);
    if (d.platform === 'darwin' && win.isFullScreen()) {
      const w = win;
      w.once('leave-full-screen', () => !w.isDestroyed() && !shown && w.hide());
      w.setFullScreen(false);
    } else win.hide();
  }
  function back() {
    hide();
    d.showMain();
  }
  /** The window goes, without asking the page. */
  function end() {
    if (!live()) return;
    ending = true;
    win.destroy();
  }
  /** The page may save and tell the server first. */
  function close() {
    if (!live() || ending) return;
    ending = true;
    const w = win;
    tell({ type: 'leave' });
    hide();
    later(() => !w.isDestroyed() && w.destroy(), LIMITS.leaveMs);
  }

  const calls = {
    info: () => ({ platform: d.platform, hold: holder(), away: [...away][0] ?? null }),
    back,
    left: () => {
      const seen = shown;
      end();
      if (seen) d.showMain();
    },
    /** Switched off in Settings. */
    close: () => calls.left(),
    'talk-done': talkDone,
    'mic-closed': () => micFree.splice(0).forEach((f) => f()),
  };

  return {
    open,
    calls,
    /** Only the desk's own page, on the Kriya it was opened from, is listened to. */
    call(sender, from, name) {
      if (!live() || sender !== win.webContents || !Object.hasOwn(calls, name)) return undefined;
      try {
        if (new URL(from).origin !== new URL(url).origin) return undefined;
      } catch {
        return undefined;
      }
      return calls[name]();
    },
    get window() {
      return live();
    },
    get shown() {
      return shown;
    },
    /** The main window or Companion comes to the front. */
    hide,
    /** Someone else uses the microphone, or no longer. Resolves once the desk has let go of it (LIMITS.micMs at most). */
    hold(who, on) {
      const before = holder();
      if (on) holds.add(who);
      else holds.delete(who);
      if (!live() || before === holder()) return Promise.resolve();
      tell({ type: 'hold', who: holder() });
      if (before || !holder()) return Promise.resolve();
      return new Promise((r) => {
        micFree.push(r);
        later(r, LIMITS.micMs);
      });
    },
    /** Companion opens (true) or has closed: it has the same shortcut, and it comes first. */
    lend(on) {
      lent = on;
      setKey(!on && !!live() && !win.isFocused());
    },
    close,
  };
}

/**
 * Electron wiring (main.mjs calls it once the app is ready). e: { BrowserWindow, globalShortcut, ipcMain, powerMonitor, screen, shell }.
 * o: { windowOptions(), title, main(), showMain(), closeCompanion(), target() → the active Kriya, allowed(ev) → the IPC
 * came from its panel, quitting(), menuChanged(), log }.
 */
export function installUniverse(e, o) {
  const platform = process.platform;
  const SOUND = { darwin: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone', win32: 'ms-settings:privacy-microphone' }[platform];
  let name = ''; // its visible name while it is switched on, as the panel in the main window says; '' while off
  const ctl = createUniverse({
    make: (b) => {
      const w = o.windowOptions();
      // The desk's page runs the steps: a hidden window must not slow it down.
      const win = new e.BrowserWindow({ ...w, title: `${name} · ${o.title}`, ...b, webPreferences: { ...w.webPreferences, backgroundThrottling: false } });
      win.on('page-title-updated', (ev) => ev.preventDefault());
      return win;
    },
    screen: e.screen,
    main: o.main,
    showMain: o.showMain,
    closeCompanion: o.closeCompanion,
    platform,
    shortcuts: e.globalShortcut,
    power: e.powerMonitor,
    watchLock: (f) => watchLinuxLock(f),
    quitting: o.quitting,
    log: o.log,
    onOpen: (open) => {
      const m = o.main();
      if (m && !m.isDestroyed()) m.webContents.send('kriya:universe-open', open);
    },
  });
  const { info } = ctl.calls;
  Object.assign(ctl.calls, {
    info: () => ({ ...info(), soundSettings: !!SOUND }),
    'sound-settings': () => void (SOUND && e.shell.openExternal(SOUND).catch(() => {})),
  });
  const open = () => (name ? ctl.open(o.target()) : null);
  const off = () => {
    name = '';
    ctl.close();
  };
  e.ipcMain.handle('kriya:universe-open', (ev) => ({ ok: o.allowed(ev) && !!open() }));
  e.ipcMain.handle('kriya:universe-on', (ev, want, called) => {
    if (!o.allowed(ev) || ev.sender !== o.main()?.webContents) return { open: false };
    const next = want === true ? String(called || '').slice(0, 60) : '';
    if (next !== name) {
      if (next) name = next;
      else off();
      o.menuChanged();
    }
    return { open: ctl.shown };
  });
  e.ipcMain.handle('kriya:universe-call', (ev, what) => (ev.senderFrame === ev.sender.mainFrame ? ctl.call(ev.sender, ev.senderFrame?.url, String(what)) : undefined));
  e.ipcMain.on('kriya:universe-role', (ev) => (ev.returnValue = !!ctl.window && ev.sender === ctl.window.webContents));
  return { open, off, hold: ctl.hold, hide: ctl.hide, lend: ctl.lend, get name() { return name; }, get shown() { return ctl.shown; }, get window() { return ctl.window; } };
}
