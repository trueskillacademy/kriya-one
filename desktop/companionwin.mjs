// COMPANION1 · Companion's window in the desktop shell: a small, see-through window at the top right of the screen,
// above the apps the user works in. It is a page of the Kriya the shell shows (<base>/companion, web/companion/), in the
// main window's session, so it is signed in already. What this file looks after:
//   - the keyboard stays in the user's app: the window opens without the focus and a click in it doesn't take it. Kriya's
//     desktop control refuses every step while a Kriya window is in front (tools/desktop/lib/ad-guard.mjs), so this
//     window is only ever in front because the user pressed the shortcut (SHORTCUT) or chose Companion again;
//   - its place: the top right of the screen Kriya's window is on, then where the user left it, always on a screen that
//     is there; it steps aside while Kriya must click beneath it, and comes back;
//   - the main window: minimised when Companion opens, brought back by "Open Kriya" (which closes Companion);
//   - one listener in the whole app: the main window is told to be quiet while Companion is open, and Companion is told
//     to let go of the microphone while a meeting (Meeting Coach) or dictation uses it;
//   - sleep and lock: the page is told at once (it lets go of the microphone and tells the server).
// What a system can't do (windowKind): on Wayland an app can neither place its window nor keep it on top, so Companion
// is a normal small window there, and the page says so. No `electron` import: main.mjs hands its modules in, and
// test/companion-desktop.test.ts drives it with fakes.

import { spawn } from 'node:child_process';
import fs from 'node:fs';

export const SHORTCUT = 'CommandOrControl+Alt+K';
export const WIDTH = 382; // the card is 366 wide, with 8 px around it for its shadow
const FIRST_HEIGHT = 330;
const DESKTOP_SETTINGS = '/setup#settings/devices/machines';
const HEIGHT = { min: 90, max: 900 };
const GAP = 6;
/** How long the page may take to let go of the microphone, or to answer a close, before it is done without it. */
export const LIMITS = { micMs: 800, closeMs: 2500 };

/** Companion's page of the active Kriya (local or remote), or null in the mode picker. */
export function companionUrl(target) {
  if (!target || target.mode === 'picker' || !target.base) return null;
  try {
    return new URL('/companion', target.base).toString();
  } catch {
    return null;
  }
}

/**
 * What this desktop allows. floating: see-through, on top, placed by us. keyboard: how the window gets the keyboard only
 * when asked: 'switch' (macOS, Windows: setFocusable), 'dock' (X11: a dock window, which window managers never focus by
 * a click, but do when it asks; one that does so anyway gets it back after the click: calls.pressed), 'normal' (Wayland: the desktop decides).
 */
export function windowKind({ platform, env = {}, ozone = '' }) {
  if (platform !== 'linux') return { floating: true, keyboard: 'switch' };
  const wayland = ozone ? ozone === 'wayland' : !!env.WAYLAND_DISPLAY || env.XDG_SESSION_TYPE === 'wayland';
  return wayland ? { floating: false, keyboard: 'normal' } : { floating: true, keyboard: 'dock' };
}

const overlap = (a, b) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
const clampInto = (b, a) => ({ ...b, x: Math.max(a.x, Math.min(b.x, a.x + a.width - b.width)), y: Math.max(a.y, Math.min(b.y, a.y + a.height - b.height)) });
const topRight = (a, size) => clampInto({ ...size, x: a.x + a.width - size.width - GAP, y: a.y + GAP }, a);

/**
 * Where the window goes. areas: the work area of every screen; home: the work area of the screen Kriya's window is on.
 * saved: the top left corner where the user left it; used while that corner's window still lies on a screen (a screen
 * that was unplugged: back to the top right of home). Always wholly inside one screen.
 */
export function placeWindow({ saved, size, areas, home }) {
  if (Number.isInteger(saved?.x) && Number.isInteger(saved?.y)) {
    const b = { ...size, x: saved.x, y: saved.y };
    const best = areas.map((a) => ({ a, o: overlap(a, b) })).sort((p, q) => q.o - p.o)[0];
    // A quarter of it at least: a corner that only grazes a screen was left on one that is gone.
    if (best && best.o >= (size.width * size.height) / 4) return clampInto(b, best.a);
  }
  return topRight(home ?? areas[0] ?? { x: 0, y: 0, width: 1280, height: 800 }, size);
}

/**
 * Where to stand while Kriya clicks inside `target` (screen coordinates): null when the window isn't over it, else the
 * nearest place of the same screen that leaves it free.
 */
export function asideSpot(win, target, area) {
  const t = { x: target.x - GAP, y: target.y - GAP, width: target.width + 2 * GAP, height: target.height + 2 * GAP };
  if (!overlap(win, t)) return null;
  const right = area.x + area.width - win.width;
  const low = area.y + area.height - win.height;
  const spots = [
    { x: win.x, y: t.y + t.height }, { x: win.x, y: t.y - win.height }, { x: t.x - win.width, y: win.y }, { x: t.x + t.width, y: win.y },
    { x: right, y: low }, { x: right, y: area.y }, { x: area.x, y: low }, { x: area.x, y: area.y },
  ];
  const far = (s) => Math.hypot(s.x - win.x, s.y - win.y);
  const fits = (s) => s.x >= area.x && s.x <= right && s.y >= area.y && s.y <= low && !overlap({ ...win, ...s }, t);
  return spots.filter(fits).sort((a, b) => far(a) - far(b))[0] ?? null;
}

/** The shell's companion-window.json ({ x, y }), or null. */
export function readPlace(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Number.isInteger(s?.x) && Number.isInteger(s?.y) && Math.abs(s.x) < 100_000 && Math.abs(s.y) < 100_000 ? { x: s.x, y: s.y } : null;
  } catch {
    return null;
  }
}

/**
 * Screen lock on Linux, where Electron has no lock event: the desktop's own screen saver service says it on the session
 * bus (GNOME; KDE and others under the freedesktop name). Returns a stop function.
 */
export function watchLinuxLock(onLock, { start = spawn } = {}) {
  let locked = false;
  const kids = [['org.gnome.ScreenSaver', '/org/gnome/ScreenSaver'], ['org.freedesktop.ScreenSaver', '/org/freedesktop/ScreenSaver']].map(([name, at]) => {
    const kid = start('gdbus', ['monitor', '--session', '--dest', name, '--object-path', at], { stdio: ['ignore', 'pipe', 'ignore'] });
    kid.on('error', () => {}); // no gdbus here: no lock events, as before
    kid.stdout?.on('data', (d) => {
      const said = [...String(d).matchAll(/ActiveChanged \((true|false),?\)/g)].at(-1)?.[1];
      if (!said || (said === 'true') === locked) return;
      locked = said === 'true';
      onLock(locked);
    });
    return kid;
  });
  return () => kids.forEach((k) => k.kill());
}

/**
 * The controller. d: { make(options) → BrowserWindow, screen, main() → the main window or null, showMain(), kind,
 * platform, shortcuts (globalShortcut), power (powerMonitor), watchLock(cb) → stop (Linux), load(), save({x,y}), log,
 * onOpen(open), later(f, ms), soon(f) }.
 */
export function createCompanion(d) {
  const log = d.log ?? (() => {});
  const later = d.later ?? ((f, ms) => setTimeout(f, ms));
  let win = null;
  let url = '';
  let height = FIRST_HEIGHT;
  let want = d.load(); // the place the user chose, or null
  let aside = false;
  let drag = null;
  let closing = null; // the timer of a close the page was asked about
  let stopLock = null;
  let shortcutOk = false;
  let asked = false; // the keyboard is here because the user asked for it
  let micFree = []; // who waits for the page to have let go of the microphone
  const holds = new Set(); // 'meeting' | 'dictation': who uses the microphone instead
  const away = new Set(); // 'locked' | 'sleep'

  const live = () => (win && !win.isDestroyed() ? win : null);
  const tell = (m) => live()?.webContents.send('kriya:companion-event', m);
  const areas = () => d.screen.getAllDisplays().map((x) => x.workArea);
  const areaOf = (b) => d.screen.getDisplayMatching(b).workArea;
  const holder = () => (holds.has('meeting') ? 'meeting' : holds.has('dictation') ? 'dictation' : null);
  const now = () => ({ floating: d.kind.floating, shortcut: shortcutOk, platform: d.platform, hold: holder(), away: [...away][0] ?? null });

  function home() {
    const m = d.main();
    return m && !m.isDestroyed() ? areaOf(m.getNormalBounds()) : d.screen.getPrimaryDisplay().workArea;
  }
  const spot = () => {
    const all = areas();
    const tallest = Math.max(...all.map((a) => a.height));
    return placeWindow({ saved: want, size: { width: WIDTH, height: Math.min(height, tallest) }, areas: all, home: home() });
  };
  function put() {
    if (!live() || !d.kind.floating || aside || drag) return;
    win.setBounds(spot());
  }

  function take() {
    if (!live()) return;
    if (d.kind.keyboard === 'switch') {
      win.setFocusable(true);
      win.setSkipTaskbar(true); // Windows puts a focusable window in the taskbar
    }
    asked = true;
    win.focus();
    tell({ type: 'keyboard', on: true });
  }
  /** The keyboard goes back to the app it came from. */
  function giveBack() {
    asked = false;
    if (!live() || !win.isFocused()) return;
    win.blur();
    if (d.kind.keyboard === 'switch') win.setFocusable(false);
    // X11: a window manager hands the focus to the window before this one when this one goes away.
    if (d.kind.keyboard === 'dock') {
      win.hide();
      win.showInactive();
      put();
    }
  }

  function setAway(why, on) {
    if (on === away.has(why)) return;
    if (on) away.add(why);
    else away.delete(why);
    log(`companion: ${why} ${on ? 'on' : 'off'}`);
    tell({ type: 'away', why: [...away][0] ?? null, was: why });
  }
  const power = { 'lock-screen': () => setAway('locked', true), 'unlock-screen': () => setAway('locked', false), suspend: () => setAway('sleep', true), resume: () => setAway('sleep', false) };
  const screens = { 'display-removed': put, 'display-metrics-changed': put, 'display-added': put };

  function gone() {
    win = null;
    asked = false;
    clearTimeout(closing);
    closing = null;
    aside = false;
    drag = null;
    away.clear();
    micFree.splice(0).forEach((f) => f());
    for (const [e, f] of Object.entries(power)) d.power.off(e, f);
    for (const [e, f] of Object.entries(screens)) d.screen.off(e, f);
    stopLock?.();
    stopLock = null;
    if (shortcutOk) d.shortcuts.unregister(SHORTCUT);
    shortcutOk = false;
    d.onOpen?.(false);
    log('companion: closed');
  }

  function open(target) {
    const next = companionUrl(target);
    if (!next) return null;
    if (live()) {
      take(); // open already, and asked for again: the keyboard goes to it
      return win;
    }
    url = next;
    height = FIRST_HEIGHT;
    const mac = d.platform === 'darwin';
    win = d.make(
      d.kind.floating
        ? {
            ...spot(),
            show: false,
            frame: false,
            transparent: true,
            backgroundColor: '#00000000',
            hasShadow: false,
            resizable: false,
            maximizable: false,
            minimizable: false,
            fullscreenable: false,
            skipTaskbar: true,
            alwaysOnTop: true,
            ...(d.kind.keyboard === 'switch' ? { focusable: false } : { type: 'dock' }),
            ...(mac ? { type: 'panel' } : {}),
          }
        : { width: WIDTH, height: FIRST_HEIGHT, show: false, resizable: true, maximizable: false, fullscreenable: false },
    );
    if (d.kind.floating) {
      win.setAlwaysOnTop(true, 'floating');
      win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    }
    // The system's own way to close it (Alt+F4, the desktop's ×): the page is asked first, since work may be running.
    win.on('close', (ev) => {
      if (d.quitting?.() || closing === 'now') return;
      ev.preventDefault();
      if (closing) return;
      tell({ type: 'close-asked' });
      closing = later(() => shut(), LIMITS.closeMs);
    });
    win.on('blur', () => (asked = false));
    win.on('closed', gone);
    win.webContents.on('render-process-gone', (_e, x) => {
      log(`companion: the page stopped (${x?.reason})`);
      shut();
      d.showMain();
    });
    for (const [e, f] of Object.entries(power)) d.power.on(e, f);
    for (const [e, f] of Object.entries(screens)) d.screen.on(e, f);
    if (d.platform === 'linux') stopLock = d.watchLock?.((on) => setAway('locked', on)) ?? null;
    d.onOpen?.(true); // the main window lets go of the microphone before this page can ask for it, and the OS view of the shortcut
    try {
      shortcutOk = d.shortcuts.register(SHORTCUT, () => (live()?.isFocused() ? giveBack() : take())) === true;
    } catch {
      shortcutOk = false;
    }
    const m = d.main();
    if (m && !m.isDestroyed() && m.isVisible() && !m.isMinimized()) (d.stepAside ?? (() => m.minimize()))();
    win.loadURL(url).catch((e) => log(`companion: ${url} did not load: ${e?.message || e}`));
    win.showInactive();
    log(`companion: ${url} (${d.kind.floating ? 'see-through, on top' : 'a normal window: this desktop allows no more'}; shortcut ${shortcutOk ? 'on' : 'refused'})`);
    return win;
  }

  /** Close without asking the page. */
  function shut() {
    if (!live()) return;
    if (typeof closing !== 'string') clearTimeout(closing);
    closing = 'now';
    win.close();
    if (live()) win.destroy();
  }

  const mine = (sender) => !!live() && sender === win.webContents;
  const num = (v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 100_000;
  /** What the page asks for; only Companion's own page is listened to. */
  const calls = {
    info: () => now(),
    size: (h) => {
      if (!num(h)) return;
      height = Math.round(Math.max(HEIGHT.min, Math.min(HEIGHT.max, h)));
      put();
    },
    /** The title is dragged: from, moved by, let go (screen pixels since the press). */
    drag: (m) => {
      if (!d.kind.floating) return;
      if (m?.at === 'start') drag = win.getBounds();
      if (!drag) return;
      if (m?.at === 'move' && num(m.dx) && num(m.dy)) win.setBounds({ ...drag, x: Math.round(drag.x + m.dx), y: Math.round(drag.y + m.dy) });
      if (m?.at !== 'end') return;
      drag = null;
      aside = false;
      const b = win.getBounds();
      want = { x: b.x, y: b.y };
      const at = spot();
      want = { x: at.x, y: at.y };
      d.save(want);
      put();
    },
    keyboard: (on) => (on ? take() : giveBack()),
    /** A press of the pointer in the window is over: if that alone brought the keyboard here, it goes back. */
    pressed: () => d.kind.keyboard === 'dock' && !asked && giveBack(),
    /** Kriya must click inside `target`: { moved } once the window is out of the way; null: back again. */
    aside: (target) => {
      if (!target) {
        aside = false;
        put();
        return { moved: false };
      }
      if (!d.kind.floating || ![target.x, target.y, target.width, target.height].every(num)) return { moved: false };
      const b = win.getBounds();
      const to = asideSpot(b, target, areaOf(b));
      if (to) {
        aside = true;
        win.setBounds({ ...b, ...to });
      }
      return { moved: !!to };
    },
    'mic-closed': () => micFree.splice(0).forEach((f) => f()),
    /** The page has the question of a close on screen: it decides, however long that takes. */
    closing: () => {
      if (typeof closing !== 'string') clearTimeout(closing);
      closing = null;
    },
    close: () => shut(),
    'open-kriya': () => {
      shut();
      d.showMain();
    },
  };

  return {
    open,
    calls,
    call: (sender, name, arg) => (mine(sender) && Object.hasOwn(calls, name) ? calls[name](arg) : undefined),
    get window() {
      return live();
    },
    /** The main window came back some other way (the taskbar, the tray): Companion closes, its work goes on. */
    mainShown: () => live() && closing !== 'now' && shut(),
    /** Someone else uses the microphone, or no longer. Resolves once Companion has let go of it (LIMITS.micMs at most). */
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
    /** The shell went to another Kriya, or quits. */
    close: shut,
  };
}

/**
 * Electron wiring (main.mjs calls it once the app is ready). e: { BrowserWindow, globalShortcut, ipcMain, powerMonitor,
 * screen, shell }. o: { file, windowOptions(), title, main(), showMain(), coachWindow(), target() → the active Kriya,
 * allowed(ev) → the IPC came from its panel, onOpen(open), alsoHold(who, on) (the OS view), stepAside(): the main window minimises, ozone, quitting(), menuChanged(), save(file, state), log }.
 */
export function installCompanion(e, o) {
  const platform = process.platform;
  const SOUND = { darwin: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone', win32: 'ms-settings:privacy-microphone' }[platform];
  const ACCESS = { darwin: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility' }[platform];
  let on = false; // "Companion (Beta)", as the panel in the main window says
  const ctl = createCompanion({
    make: (b) => {
      const w = o.windowOptions();
      return new e.BrowserWindow({ ...w, title: `Companion · ${o.title}`, ...b, webPreferences: { ...w.webPreferences, backgroundThrottling: false } });
    },
    screen: e.screen,
    main: o.main,
    showMain: o.showMain,
    kind: windowKind({ platform, env: process.env, ozone: o.ozone }),
    platform,
    shortcuts: e.globalShortcut,
    power: e.powerMonitor,
    watchLock: (f) => watchLinuxLock(f),
    load: () => readPlace(o.file),
    save: (p) => o.save(o.file, p),
    log: o.log,
    quitting: o.quitting,
    stepAside: o.stepAside, // the OS view leaves full screen first (desktop/universewin.mjs)
    onOpen: (open) => {
      const m = o.main();
      if (m && !m.isDestroyed()) m.webContents.send('kriya:companion-open', open);
      o.onOpen?.(open); // after that: the OS view stops listening, and Classic must not listen in between
    },
  });
  const { info, 'open-kriya': back } = ctl.calls;
  Object.assign(ctl.calls, {
    info: () => ({ ...info(), soundSettings: !!SOUND, accessSettings: !!ACCESS }),
    'sound-settings': () => SOUND && e.shell.openExternal(SOUND).catch(() => {}),
    'access-settings': () => ACCESS && e.shell.openExternal(ACCESS).catch(() => {}),
    // 'desktop' ("Show me how"): Companion's card in Settings, in the main window.
    'open-kriya': (to) => {
      back();
      if (to === 'desktop') o.main()?.loadURL(new URL(DESKTOP_SETTINGS, o.target().base).toString()).catch(() => {});
    },
  });
  const open = () => (on ? ctl.open(o.target()) : null);
  const off = () => {
    on = false;
    ctl.close();
  };
  // The main window opens it and says whether it is switched on; Meeting Coach says when it uses the microphone
  // (Companion lets go of it first); the rest is only for Companion's own window (ctl.call checks the sender).
  e.ipcMain.handle('kriya:companion-open', (ev) => ({ ok: o.allowed(ev) && !!open() }));
  e.ipcMain.handle('kriya:companion-on', (ev, want) => {
    if (!o.allowed(ev) || ev.sender !== o.main()?.webContents) return { open: false };
    if (on !== (want === true)) {
      if (want === true) on = true;
      else off();
      o.menuChanged();
    }
    return { open: !!ctl.window };
  });
  const ended = () => (void ctl.hold('meeting', false), void o.alsoHold?.('meeting', false));
  e.ipcMain.handle('kriya:coach-mic', async (ev, using) => {
    const w = o.coachWindow();
    if (!o.allowed(ev) || !w || ev.sender !== w.webContents) return { ok: false };
    w.off('closed', ended);
    if (using === true) w.once('closed', ended);
    await Promise.all([ctl.hold('meeting', using === true), o.alsoHold?.('meeting', using === true)]);
    return { ok: true };
  });
  e.ipcMain.handle('kriya:companion-call', (ev, name, arg) => (o.allowed(ev) ? ctl.call(ev.sender, String(name), arg) : undefined));
  e.ipcMain.on('kriya:companion-role', (ev) => (ev.returnValue = !!ctl.window && ev.sender === ctl.window.webContents));
  return { open, off, hold: ctl.hold, mainShown: ctl.mainShown, get on() { return on; }, get window() { return ctl.window; } };
}
