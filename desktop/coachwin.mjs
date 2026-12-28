// NAT-MEETPACK1 · the Meeting Coach's window in the desktop shell: the tray's "Meeting Coach" (also when the main
// window is hidden or minimized) and Settings → Meeting Coach → Open. It is a page of the Kriya the shell shows
// (<base>/coach, web/coach/), in the same session as the main window, so it is signed in already: no pairing, no
// address to type. A narrow window at the right edge of the screen, kept above the meeting app unless the user unpins
// it; MEET-CARDS1: or, when the page asks for landscape, a wide strip at the top of the screen (near the camera). Each
// shape comes back where the user left it, inside a screen that is there. Pure helpers (coachUrl, coachBounds) have no
// `electron` import, so node --test runs them; open() takes Electron's classes as arguments.
// The window is kept out of screen sharing (setContentProtection: macOS and Windows; Linux has no such function), on
// unless switched off in the window. Set before it is first shown (the window is made hidden) and again whenever it is
// shown. On macOS, apps that capture with ScreenCaptureKit can show it anyway: web/coach/sharelib.js says so.

import fs from 'node:fs';

/** The coach page of the active Kriya (local or remote), or null in the mode picker. */
export function coachUrl(target) {
  if (!target || target.mode === 'picker' || !target.base) return null;
  try {
    return new URL('/coach', target.base).toString();
  } catch {
    return null;
  }
}

const SHAPES = ['portrait', 'landscape'];
const MIN = { portrait: { minWidth: 320, minHeight: 420 }, landscape: { minWidth: 480, minHeight: 240 } };

/**
 * Where the window goes the first time. Portrait: the right edge of the work area, 420 px wide (less on a small
 * screen), most of its height. Landscape: a wide, low strip at the top, in the middle.
 */
export function coachBounds(workArea, orientation = 'portrait') {
  const a = workArea ?? { x: 0, y: 0, width: 1280, height: 800 };
  if (orientation === 'landscape') {
    const width = Math.min(1400, a.width - 32);
    return { width, height: Math.min(380, Math.round(width * 0.38), a.height - 24), x: a.x + Math.round((a.width - width) / 2), y: a.y + 12 };
  }
  const width = Math.max(340, Math.min(420, Math.round(a.width * 0.34)));
  const height = Math.max(480, Math.min(860, a.height - 40));
  return { width, height, x: a.x + a.width - width - 16, y: a.y + Math.max(0, Math.round((a.height - height) / 2)) };
}

/** Saved bounds of a shape as they may be used, or null (a damaged file: Electron throws on a NaN). */
function usable(b, orientation) {
  const ok = [b?.x, b?.y, b?.width, b?.height].every((v) => Number.isInteger(v) && Math.abs(v) < 100_000);
  return ok && b.width >= MIN[orientation].minWidth && b.height >= MIN[orientation].minHeight ? { x: b.x, y: b.y, width: b.width, height: b.height } : null;
}

/** The shell's coach-window.json, or null. */
export function readCoachState(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** Bounds the window had before, inside the work area (a smaller or another screen since). */
export function restored(b, a) {
  const width = Math.min(b.width, a.width);
  const height = Math.min(b.height, a.height);
  return { width, height, x: Math.max(a.x, Math.min(b.x, a.x + a.width - width)), y: Math.max(a.y, Math.min(b.y, a.y + a.height - height)) };
}

/**
 * Shows the coach window (one only: a second open focuses it, on the right page). `make` builds a BrowserWindow with
 * the shell's hardened webPreferences; `workArea(bounds?)`: of the screen those bounds are on, else the main one;
 * `load` / `save`: { orientation, portrait, landscape, hideFromShare } (portrait / landscape: the bounds of that shape);
 * `log` is the shell log.
 */
export function createCoachWindows({ make, workArea, load = () => null, save = () => {}, log = () => {}, platform = process.platform }) {
  let win = null;
  const was = load();
  const st = { orientation: SHAPES.includes(was?.orientation) ? was.orientation : 'portrait', portrait: usable(was?.portrait, 'portrait'), landscape: usable(was?.landscape, 'landscape'), hideFromShare: was?.hideFromShare !== false };
  const canHide = platform === 'darwin' || platform === 'win32';
  const protect = () => {
    if (canHide && win && !win.isDestroyed()) win.setContentProtection(st.hideFromShare);
  };
  const boundsNow = () => {
    const b = st[st.orientation];
    return b ? restored(b, workArea(b)) : coachBounds(workArea(), st.orientation);
  };
  const remember = () => {
    st[st.orientation] = win.getNormalBounds();
    save(st);
  };
  const open = (target) => {
    const url = coachUrl(target);
    if (!url) return null;
    if (win && !win.isDestroyed()) {
      if (!win.webContents.getURL().startsWith(url)) win.loadURL(url).catch(() => {});
      if (win.isMinimized()) win.restore();
      protect();
      win.show();
      win.focus();
      return win;
    }
    // macOS: the OS view is full screen in a Space of its own; only a window that can't be full screen itself may lie over it.
    const mac = platform === 'darwin';
    win = make({ ...boundsNow(), ...MIN[st.orientation], show: false, ...(mac ? { fullscreenable: false } : {}) });
    if (mac) win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    protect();
    win.on('show', protect);
    win.on('restore', protect);
    win.setAlwaysOnTop(true, 'floating');
    win.on('close', remember);
    win.on('closed', () => (win = null));
    win.loadURL(url).catch((e) => log(`coach window: ${url} did not load: ${e?.message || e}`));
    win.show();
    log(`coach window: ${url}`);
    return win;
  };
  return {
    open,
    get window() {
      return win && !win.isDestroyed() ? win : null;
    },
    /** The coach page's pin (it asks through the preload): only for the coach window itself. */
    onTop(sender, on) {
      if (!win || win.isDestroyed() || sender !== win.webContents) return false;
      win.setAlwaysOnTop(!!on, 'floating');
      return true;
    },
    /** "Hide from screen sharing": `on` true / false sets it, anything else only asks. Only for the coach window itself. */
    hide(sender, on) {
      if (!win || win.isDestroyed() || sender !== win.webContents) return { ok: false };
      if (canHide && typeof on === 'boolean') {
        st.hideFromShare = on;
        protect();
        save(st);
      }
      return { ok: true, supported: canHide, on: canHide && st.hideFromShare };
    },
    /** The page's landscape / portrait switch: only for the coach window itself. The pin stays as it is. */
    orient(sender, orientation) {
      if (!win || win.isDestroyed() || sender !== win.webContents || !SHAPES.includes(orientation)) return false;
      if (orientation === st.orientation) return true;
      if (win.isFullScreen()) win.setFullScreen(false);
      if (win.isMaximized()) win.unmaximize();
      st[st.orientation] = win.getNormalBounds();
      const here = workArea(st[st.orientation]);
      st.orientation = orientation;
      const { minWidth, minHeight } = MIN[orientation];
      win.setMinimumSize(minWidth, minHeight);
      const b = st[orientation];
      win.setBounds(b ? restored(b, workArea(b)) : coachBounds(here, orientation));
      save(st);
      return true;
    },
    /** The main window went to another Kriya (switch mode / server): the coach of the old one closes. */
    close() {
      if (win && !win.isDestroyed()) win.close();
      win = null;
    },
  };
}

/**
 * "Mic + call sound" (getDisplayMedia with audio) from the coach page: the whole screen's sound as loopback audio, the
 * video track dropped by the page. Only for the coach window; anything else is refused. Loopback sound is what
 * Chromium offers on Windows and macOS; elsewhere the request gives no sound and the page says so.
 * "Check it" (video only, web/coach/sharecheck.js): the screen the coach window is on (`display()`: its id). Another
 * screen would not have the window in it and so would look hidden: then nothing is given.
 */
export function displayMediaHandler({ desktopCapturer, isCoach, display = () => null, log = () => {} }) {
  return (request, callback) => {
    if (!isCoach(request.frame)) return callback({});
    desktopCapturer
      .getSources({ types: ['screen'] })
      .then((s) => {
        if (request.audioRequested !== false) return callback(s[0] ? { video: s[0], audio: 'loopback' } : {});
        const here = s.length === 1 ? s[0] : s.find((x) => x.display_id === String(display()));
        callback(here ? { video: here } : {});
      })
      .catch((e) => (log(`coach: the call sound could not be captured: ${e?.message || e}`), callback({})));
  };
}
