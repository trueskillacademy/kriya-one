// The OS view in the desktop shell: a second page inside the main window, over the first. The first page (the splash, the
// mode picker, sign-in, setup, Classic) is the window's own; the OS view (<base>/universe, web/universe/) is laid over it
// in the same session, so it is signed in. There is one window, and one of the two is on it. What this file looks after:
//   - a switch loses nothing: both pages stay as they are, the one that is covered is only not seen;
//   - full screen goes with the view: the OS view has it, Classic has the size and place it had. The other view is put in
//     place first and the window changes after that, so what was there before never shows again. On a Mac going in and out
//     of full screen takes about a second, and a full-screen window has a Space of its own: a switch in that time waits for
//     its end, and the window leaves full screen before it hides. Somebody who leaves full screen by hand is left alone.
//     It only starts while Kriya is in front (on a Mac it would pull the person out of another app), else when Kriya is next
//     in front; a system that refuses it is asked LIMITS.fullTries times;
//   - macOS says 'hide' and 'show' also when the window is only covered or its Space is left, and isVisible() stays true then:
//     that is not away. Both views go on listening there, as Classic always did behind another app;
//   - one listener in the whole app: the first page is quiet while the OS view covers it, the OS view while it is not seen
//     (covered, minimised, in the tray, or Companion is open); it lets go of the microphone for a meeting or dictation;
//   - Ctrl+Alt+K from every other program: press to talk to Kriya, press again to send. A system-wide shortcut says when it
//     goes down, never when it is let go, so there is no holding here. The OS view's own page has the key itself (hold works
//     there), so the shortcut is given back while that page has the keyboard;
//   - sleep and lock: the page is told at once;
//   - an installed app that may use the microphone (web/app/appmic.js) gets it from the page it is open in: both pages are
//     told when no app in them may listen, and why (appHeld);
//   - only /universe is shown there: a page that goes elsewhere (signed out, an error, a link into Classic) is the first page's;
//   - another Kriya chosen: the page may save and say goodbye (LIMITS.leaveMs), then it goes.
// Which view Kriya opens in is kept by the server (server/osdesk.ts); the pages set it. The visible name comes from the
// panel, so it is written in one place only. No `electron` import: main.mjs hands its modules in, and
// test/universe-desktop.test.ts drives it with fakes.

import { restored } from './coachwin.mjs';
import { LIMITS as MIC, watchLinuxLock } from './companionwin.mjs';

export const TALK = 'Control+Alt+K';
/** fullMs: how long the system may take to go in or out of full screen; backMs: what it does to a window that comes back. */
export const LIMITS = { leaveMs: 3500, micMs: MIC.micMs, fullMs: 3000, fullTries: 3, backMs: 300 };

/** The OS view's page of the active Kriya (local or remote), or null in the mode picker. */
export function universeUrl(target) {
  if (!target || target.mode === 'picker' || !target.base) return null;
  try {
    return new URL('/universe', target.base).toString();
  } catch {
    return null;
  }
}
const pathOf = (url) => {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.pathname : '';
  } catch {
    return '';
  }
};

/**
 * The controller. d: { main() → the window or null, make() → WebContentsView, platform, shortcuts (globalShortcut),
 * power (powerMonitor), watchLock(cb) → stop (Linux), closeCompanion(), onCover(on): the first page is covered, or not;
 * workArea(bounds) → of the screen those are on when they can't be reached any more, else null; showMain(); others() → another
 * window of Kriya is on the screen; onAppHeld(page, why): 'first' | 'os', and why no app in it may listen now, or null; changed(): for the menu, later(f, ms), log }.
 */
export function createUniverse(d) {
  const log = d.log ?? (() => {});
  const later = d.later ?? ((f, ms) => setTimeout(f, ms));
  let win = null; // the window the listeners below are on
  let page = null; // the OS view
  let url = '';
  let up = false; // the OS view is what the window has
  let shown = false; // and it is seen: this is when it may listen
  let quiet = false; // the first page doesn't listen
  let ending = null; // the page that is saving, on its way out
  let full = false; // full screen, as it should be
  let moving = 0; // the system is on its way in or out of it
  let goneBack = false; // the window was away: what the system does to it now is nobody's wish
  let byHand = false; // the person left full screen: the OS view stays in a window until the view is switched
  let waiting = false; // the change waits until Kriya is in front
  let tries = 0;
  let out = false; // the window is not on the screen: in the tray, minimised, hidden
  let closed = false; // by its own button, so it is in the tray
  let small = null; // { bounds, maximized }: the window as Classic had it
  let leaveFor = null; // 'hide' | 'minimize', once full screen has been left
  let stopLock = null;
  let micFree = [];
  let lent = false; // Companion is open: the same shortcut is Companion's
  let talkKey = false; // the shortcut is ours now
  let talking = false; // a sentence is said while the OS view is not seen
  const holds = new Set(); // 'meeting' | 'dictation': who uses the microphone instead
  const away = new Set(); // 'locked' | 'sleep'

  const live = () => (page && !page.webContents.isDestroyed() ? page : null);
  const there = () => (win && !win.isDestroyed() ? win : null);
  const onScreen = () => !!there() && win.isVisible() && !win.isMinimized();
  const tell = (m) => live()?.webContents.send('kriya:universe-event', m);
  const holder = () => (holds.has('meeting') ? 'meeting' : holds.has('dictation') ? 'dictation' : null);

  // ---------------------------------------------------------------- who listens

  /** Why no installed app in that page may have the microphone now, or null. */
  function appHeld(os) {
    if (away.size) return [...away][0];
    if (holder()) return holder();
    if (lent) return 'companion';
    if (!os && talking) return 'talk';
    return up === os && onScreen() ? null : 'hidden';
  }
  const appWas = { first: undefined, os: undefined };
  function tellApps() {
    for (const p of ['first', 'os']) {
      const why = appHeld(p === 'os');
      if (why !== appWas[p]) d.onAppHeld?.(p, (appWas[p] = why));
    }
  }

  function setQuiet(on) {
    if (on !== quiet) d.onCover?.((quiet = on));
  }
  /** Whoever stops listening is told first. */
  function sync() {
    tellApps();
    const now = up && !lent && onScreen();
    if (up) setQuiet(true);
    if (now !== shown) {
      shown = now;
      if (now) talking = false;
      tell({ type: 'shown', on: now });
    }
    if (!up && !talking) setQuiet(false);
    setKey(!!live() && !(up && there()?.isFocused()));
  }
  function setKey(on) {
    if (lent) on = false;
    if (!d.shortcuts || on === talkKey) return;
    if (!on) return d.shortcuts.unregister(TALK), void (talkKey = false);
    talkKey = d.shortcuts.register(TALK, talk) === true;
    if (!talkKey) log(`universe: ${TALK} belongs to another program`);
  }
  function talk() {
    if (!live()) return;
    if (!shown) {
      setQuiet(true); // the first page lets go of the microphone first
      talking = true;
      tellApps();
    }
    tell({ type: 'talk', hidden: !shown });
  }
  function talkDone() {
    if (!talking) return;
    talking = false;
    sync();
  }
  function setAway(why, on) {
    if (on === away.has(why)) return;
    if (on) away.add(why);
    else away.delete(why);
    tellApps();
    tell({ type: 'away', why: [...away][0] ?? null });
  }
  // From the first window on, for as long as there is one: an app can listen in either page.
  let watched = false;
  function watchAway(on) {
    if (on === watched) return;
    watched = on;
    for (const [e, f] of Object.entries(power)) d.power[on ? 'on' : 'off'](e, f);
    if (d.platform !== 'linux') return;
    if (on) stopLock = d.watchLock?.((x) => setAway('locked', x)) ?? null;
    else stopLock?.(), (stopLock = null);
  }
  const power = { 'lock-screen': () => setAway('locked', true), 'unlock-screen': () => setAway('locked', false), suspend: () => setAway('sleep', true), resume: () => setAway('sleep', false) };

  // ---------------------------------------------------------------- the window

  const look = () => ({ bounds: win.getNormalBounds(), maximized: win.isMaximized() });
  function setFull(on) {
    if (on && !small) small = look();
    full = on;
    tries = 0;
    applyFull();
  }
  function turn(on) {
    const mine = (moving = Date.now() + Math.random());
    later(() => moving === mine && ((moving = 0), leaveFor ? go() : applyFull()), LIMITS.fullMs); // a system that never says it is done
    win.setFullScreen(on);
  }
  /** asked: the person has just called Kriya to the front, though the system may not have said so yet. */
  function applyFull(asked = false) {
    if (!there() || moving || leaveFor || !onScreen()) return; // the end of the change, or the window's coming back, brings it here again
    if (win.isFullScreen() !== full) {
      if (!asked && !win.isFocused()) return void (waiting = true);
      waiting = false;
      if (++tries <= LIMITS.fullTries) return turn(full);
      log(`universe: the system refused full screen ${full ? 'on' : 'off'}`);
      full = win.isFullScreen();
    }
    waiting = false;
    tries = 0;
    if (!full && !up && small) {
      const { maximized } = small;
      const area = d.workArea?.(small.bounds); // that screen is gone
      const bounds = area ? restored(small.bounds, area) : small.bounds;
      small = null;
      if (maximized) return void (win.isMaximized() || win.maximize());
      const now = win.getBounds();
      if (win.isMaximized()) win.unmaximize();
      if (['x', 'y', 'width', 'height'].some((k) => now[k] !== bounds[k])) win.setBounds(bounds);
    }
  }
  function fullChanged() {
    const ours = !!moving;
    moving = 0;
    if (leaveFor) {
      if (win.isFullScreen()) return turn(false); // it had only just come in
      return go();
    }
    if (!ours && !goneBack && onScreen()) (full = win.isFullScreen()), (byHand = up && !full);
    applyFull();
  }
  function go() {
    const how = leaveFor;
    leaveFor = null;
    closed = how === 'hide';
    win[how]();
  }
  /** Off the screen, by 'hide' or 'minimize'. macOS: a full-screen window's own Space stays behind, black, unless it leaves that first. */
  function leaveScreen(how) {
    if (!there()) return;
    leaveFor = how;
    if (d.platform !== 'darwin' || !(win.isFullScreen() || moving)) return go();
    if (!moving) turn(false);
  }
  /** The window is wanted on the screen: whatever was taking it away stops. */
  function stay() {
    leaveFor = null;
    closed = false;
  }
  function fit() {
    if (!live() || !there()) return;
    const { width, height } = win.contentView.getBounds();
    page.setBounds({ x: 0, y: 0, width, height });
  }
  function wentAway() {
    if (d.platform !== 'darwin' || !onScreen()) out = goneBack = true; // else only covered
    sync();
  }
  function cameBack() {
    sync();
    if (!out) return;
    out = closed = false;
    later(() => {
      goneBack = false;
      if (there()) applyFull();
    }, LIMITS.backMs);
  }
  /** The page that is seen has the keyboard, also when the window gets it back. */
  const front = () => (up ? live() : there())?.webContents.focus();
  const onWin = { focus: () => (sync(), front(), waiting && applyFull()), blur: sync, show: cameBack, restore: cameBack, hide: wentAway, minimize: wentAway, 'enter-full-screen': fullChanged, 'leave-full-screen': fullChanged, closed: () => (drop(), watchAway(false)) };
  function attach(w) {
    if (win === w) return;
    win = w;
    out = !onScreen();
    for (const [e, f] of Object.entries(onWin)) w.on(e, f);
    w.contentView.on('bounds-changed', fit);
    watchAway(true);
    w.webContents.on('focus', () => up && live()?.webContents.focus()); // the covered page never has the keyboard
    // The first page has gone somewhere: an address that is not Kriya's plain one is not the OS view, so not full screen.
    // The plain one says itself which it is (the switch below, or `settled`).
    w.webContents.on('did-navigate', (_e, to) => {
      const at = pathOf(to);
      if (at === '/universe') return void w.webContents.loadURL(new URL('/', to).toString()).catch(() => {}); // the first page never shows it
      if (at && at !== '/' && !up) setFull(false);
    });
  }

  // ---------------------------------------------------------------- the two views

  function cover(on) {
    if (up === on) return;
    up = on;
    if (on) sync(); // the first page is quiet before the other is seen
    live()?.setVisible(on);
    if (on) fit();
    sync();
    if (there()?.isFocused()) front();
    d.changed?.();
  }
  /** The OS view, in the window as it is: one that is in the tray stays there. */
  function open(target) {
    const next = universeUrl(target);
    const w = d.main();
    if (!next || !w || w.isDestroyed()) return null;
    attach(w);
    setQuiet(true); // before Companion goes, or the first page would listen in between
    if (onScreen()) d.closeCompanion?.();
    if (!live()) make(next);
    cover(true);
    if (!byHand) setFull(true);
    return page;
  }
  function make(next) {
    url = next;
    page = d.make();
    const mine = page;
    const c = page.webContents;
    page.setVisible(false);
    win.contentView.addChildView(page);
    fit();
    // Cmd+W closes the app window in front inside the OS view, never all of Kriya. Elsewhere Ctrl+W belongs to the terminal.
    c.on('before-input-event', (ev, k) => {
      if (d.platform !== 'darwin' || !k.meta || k.control || k.alt || k.shift || k.key?.toLowerCase() !== 'w') return;
      ev.preventDefault();
      if (k.type === 'keyDown' && !k.isAutoRepeat) tell({ type: 'close-app' });
    });
    c.on('render-process-gone', (_e, x) => page === mine && (log(`universe: the page stopped (${x?.reason})`), drop(), back()));
    c.on('did-fail-load', (_e, code, text, at, mainFrame) => mainFrame && code !== -3 && page === mine && (log(`universe: ${at} did not load: ${text}`), drop(), back()));
    // A link into Classic, before it is followed: this page stays as it is.
    c.on('will-navigate', (ev, to) => {
      if (page !== mine || pathOf(to) === '/universe' || !own(to)) return;
      ev.preventDefault();
      elsewhere(to);
    });
    // Sent somewhere by the server (signed out), or told no.
    c.on('did-navigate', (_e, to, status) => {
      if (page !== mine || (pathOf(to) === '/universe' && !(status >= 400))) return;
      log(`universe: the page went to ${pathOf(to)} (${status})`);
      drop();
      if (pathOf(to) === '/universe') back();
      else elsewhere(to);
    });
    c.loadURL(url).catch(() => {}); // did-fail-load has said it
    log(`universe: ${url}`);
  }
  const own = (to) => {
    try {
      return new URL(to).origin === new URL(url).origin;
    } catch {
      return false;
    }
  };
  /** Classic, or whatever else the first page has. */
  function back() {
    byHand = false;
    cover(false);
    setFull(false);
  }
  /** An address of the first page. The view Kriya opens in stays as it was chosen. */
  function elsewhere(to) {
    there()?.webContents.loadURL(to).catch(() => {});
    back();
  }
  /** The page goes, without being asked. */
  function drop(w = page) {
    if (!w) return;
    if (ending === w) ending = null;
    if (page === w) {
      page = null;
      micFree.splice(0).forEach((f) => f());
      talking = false;
      cover(false);
      sync();
    }
    if (there()) win.contentView.removeChildView(w);
    if (!w.webContents.isDestroyed()) w.webContents.close();
    log('universe: closed');
  }
  /** Another Kriya, or none: the page may save and tell the server first; it is not seen any more. */
  function close() {
    const w = live();
    if (w && ending !== w) {
      ending = w;
      tell({ type: 'leave' });
      later(() => ending === w && drop(w), LIMITS.leaveMs);
    }
    back();
  }

  const calls = {
    info: () => ({ platform: d.platform, hold: holder(), away: [...away][0] ?? null, shown }),
    back,
    left: () => {
      const seen = up;
      drop();
      if (seen) back();
    },
    close: () => calls.left(),
    'talk-done': talkDone,
    'mic-closed': () => micFree.splice(0).forEach((f) => f()),
  };

  return {
    open: (target) => (ending ? drop(ending) : undefined, open(target)),
    back,
    calls,
    attach,
    /** Only the OS view's own page, on the Kriya it was opened from, is listened to. */
    call(sender, from, name) {
      if (!live() || sender !== page.webContents || !Object.hasOwn(calls, name) || !own(from)) return undefined;
      return calls[name]();
    },
    get page() {
      return live();
    },
    /** The OS view is what the window has. */
    get up() {
      return up;
    },
    get shown() {
      return shown;
    },
    /** What onAppHeld said last to the page of this webContents. */
    appHeld: (sender) => appHeld(!!live() && sender === page.webContents),
    tell,
    /** The window came to the front by the person's wish. */
    front: () => (stay(), applyFull(true), front()),
    /** macOS: Kriya is the app in front again (Cmd+Tab). Its window was closed into the tray and nothing else of it is seen: it comes back. */
    activated: () => closed && !onScreen() && !d.others?.() && d.showMain?.(),
    /** Kriya itself is ending: nothing brings the window back. */
    ending: () => void (closed = false),
    leaveScreen,
    /** The first page shows Kriya starting again: over the OS view, without leaving full screen. The page then opens it again. */
    rest: () => cover(false),
    /** The first page is Classic, and stays. */
    settled: () => up || setFull(false),
    /** The window's place and size to keep, when they are not what it has now. */
    get classicLook() {
      return small ?? (there()?.isFullScreen() ? look() : null);
    },
    /** Someone else uses the microphone, or no longer. Resolves once the OS view has let go of it (LIMITS.micMs at most). */
    hold(who, on) {
      const before = holder();
      if (on) holds.add(who);
      else holds.delete(who);
      tellApps();
      if (!live() || before === holder()) return Promise.resolve();
      tell({ type: 'hold', who: holder() });
      if (before || !holder()) return Promise.resolve();
      return new Promise((r) => {
        micFree.push(r);
        later(r, LIMITS.micMs);
      });
    },
    /** Companion opens (true) or has closed: it listens, and it has the same shortcut. */
    lend(on) {
      lent = on;
      sync();
    },
    close,
  };
}

/**
 * Electron wiring (main.mjs calls it once the app is ready). e: { WebContentsView, globalShortcut, ipcMain, powerMonitor, shell }.
 * o: { windowOptions(), main(), showMain(), workArea(bounds), others(), closeCompanion(), target() → the active Kriya, allowed(ev) → the IPC came
 * from its panel, menuChanged(), log }.
 */
export function installUniverse(e, o) {
  const platform = process.platform;
  const SOUND = { darwin: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone', win32: 'ms-settings:privacy-microphone' }[platform];
  let name = ''; // its visible name, as the panel in the first page says; '' until then
  const first = (channel, m) => {
    const w = o.main();
    if (w && !w.isDestroyed()) w.webContents.send(channel, m);
  };
  const ctl = createUniverse({
    make: () => {
      const { webPreferences, backgroundColor } = o.windowOptions();
      // The OS view's page runs the steps: one that is not seen must not be slowed down.
      const v = new e.WebContentsView({ webPreferences: { ...webPreferences, backgroundThrottling: false } });
      v.setBackgroundColor(backgroundColor);
      return v;
    },
    main: o.main,
    closeCompanion: o.closeCompanion,
    workArea: o.workArea,
    showMain: o.showMain,
    others: o.others,
    platform,
    shortcuts: e.globalShortcut,
    power: e.powerMonitor,
    watchLock: (f) => watchLinuxLock(f),
    changed: o.menuChanged,
    log: o.log,
    onCover: (on) => first('kriya:universe-open', on),
    onAppHeld: (page, why) => (page === 'first' ? first('kriya:app-mic', why) : ctl.page?.webContents.send('kriya:app-mic', why)),
  });
  const { info } = ctl.calls;
  Object.assign(ctl.calls, {
    info: () => ({ ...info(), soundSettings: !!SOUND }),
    'sound-settings': () => void (SOUND && e.shell.openExternal(SOUND).catch(() => {})),
  });
  const mine = (ev) => o.allowed(ev) && ev.sender === o.main()?.webContents;
  const off = () => {
    name = '';
    ctl.close();
  };
  e.ipcMain.handle('kriya:universe-open', (ev) => ({ ok: mine(ev) && !!ctl.open(o.target()) }));
  e.ipcMain.handle('kriya:universe-on', (ev, want, called) => {
    if (!mine(ev)) return { open: false };
    const next = want === true ? String(called || '').slice(0, 60) : '';
    if (next !== name) {
      if (next) name = next;
      else off();
      o.menuChanged();
    }
    ctl.settled();
    return { open: ctl.up };
  });
  e.ipcMain.handle('kriya:universe-call', (ev, what) => (ev.senderFrame === ev.sender.mainFrame ? ctl.call(ev.sender, ev.senderFrame?.url, String(what)) : undefined));
  e.ipcMain.handle('kriya:app-mic', (ev) => (o.allowed(ev) && (mine(ev) || ev.sender === ctl.page?.webContents) ? ctl.appHeld(ev.sender) : 'hidden'));
  e.ipcMain.on('kriya:universe-role', (ev) => (ev.returnValue = !!ctl.page && ev.sender === ctl.page.webContents));
  /** The menu's "Switch to …": at once; the page that was there keeps the choice. */
  const swap = () => {
    if (!name) return;
    o.showMain();
    if (ctl.up) ctl.tell({ type: 'keep', view: 'classic' }), ctl.back();
    else first('kriya:universe-keep', 'os'), ctl.open(o.target());
  };
  return {
    off, swap, attach: ctl.attach, hold: ctl.hold, lend: ctl.lend, front: ctl.front, activated: ctl.activated, ending: ctl.ending, rest: ctl.rest, leaveScreen: ctl.leaveScreen,
    settings: () => ctl.tell({ type: 'settings' }),
    /** The menu's item: '' while there is none. */
    get item() { return name && `Switch to ${ctl.up ? 'Classic' : name}`; },
    get up() { return ctl.up; }, get page() { return ctl.page; }, get classicLook() { return ctl.classicLook; },
  };
}
