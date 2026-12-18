// NAT-MEETPACK1 · the Meeting Coach's window in the desktop shell: the tray's "Meeting Coach" (also when the main
// window is hidden or minimized) and Settings → Meeting Coach → Open. It is a page of the Kriya the shell shows
// (<base>/coach, web/coach/), in the same session as the main window, so it is signed in already: no pairing, no
// address to type. A narrow window at the right edge of the screen, kept above the meeting app unless the user unpins
// it. Pure helpers (coachUrl, coachBounds) have no `electron` import, so node --test runs them; open() takes Electron's
// classes as arguments.

/** The coach page of the active Kriya (local or remote), or null in the mode picker. */
export function coachUrl(target) {
  if (!target || target.mode === 'picker' || !target.base) return null;
  try {
    return new URL('/coach', target.base).toString();
  } catch {
    return null;
  }
}

/** Where the window goes: the right edge of the work area, 420 px wide (less on a small screen), most of its height. */
export function coachBounds(workArea) {
  const a = workArea ?? { x: 0, y: 0, width: 1280, height: 800 };
  const width = Math.max(340, Math.min(420, Math.round(a.width * 0.34)));
  const height = Math.max(480, Math.min(860, a.height - 40));
  return { width, height, x: a.x + a.width - width - 16, y: a.y + Math.max(0, Math.round((a.height - height) / 2)) };
}

/**
 * Shows the coach window (one only: a second open focuses it, on the right page). `make` builds a BrowserWindow with
 * the shell's hardened webPreferences; `log` is the shell log.
 */
export function createCoachWindows({ make, workArea, log = () => {} }) {
  let win = null;
  const open = (target) => {
    const url = coachUrl(target);
    if (!url) return null;
    if (win && !win.isDestroyed()) {
      if (!win.webContents.getURL().startsWith(url)) win.loadURL(url).catch(() => {});
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      return win;
    }
    win = make(coachBounds(workArea()));
    win.setAlwaysOnTop(true, 'floating');
    win.on('closed', () => (win = null));
    win.loadURL(url).catch((e) => log(`coach window: ${url} did not load: ${e?.message || e}`));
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
 */
export function displayMediaHandler({ desktopCapturer, isCoach, log = () => {} }) {
  return (request, callback) => {
    if (!isCoach(request.frame)) return callback({});
    desktopCapturer
      .getSources({ types: ['screen'] })
      .then((s) => callback(s[0] ? { video: s[0], audio: 'loopback' } : {}))
      .catch((e) => (log(`coach: the call sound could not be captured: ${e?.message || e}`), callback({})));
  };
}
