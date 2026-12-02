// When the gamepad may read the pad at all (item 99). A pad is a shared device: the browser hands its state to every
// page that asks, so a panel that keeps polling while the user plays a game (in Chrome, or anything else) acts on the
// game's buttons. The pad is read ONLY while the panel is really in use:
//   - Gamepad control is on (Settings → Gamepad, or desktop_window {gamepad: "off" | "on"});
//   - the panel is the one on screen (web/onscreen.js) and the page is visible;
//   - the window has the focus (document.hasFocus(): b23 skipped this inside an iframe and in Kriya Desktop);
//   - inside Kriya Desktop, its window is focused, shown and not minimised, tucked into the dot / the top bar, in game
//     mode or paused. The desktop says so (UPADesk.onWindow / 'upa-desk-window'): with backgroundThrottling off, a
//     hidden or minimised Electron window keeps document.visibilityState 'visible', so the page can't tell by itself.
// The home button is GUIDE: in Kriya Desktop with padWake on, web/gamepad.js ignores it.
export const GUIDE = 16;
/** Does Kriya Desktop own the pad's home button (so the panel must not act on it)? */
export const deskOwnsGuide = (w) => !!w?.padWake;
// Pure: web/gamepad.js asks it on every change and every frame; test/padgate.test.ts mocks every input.

// padWake (item 101): Kriya Desktop reads the pad's PS / Guide button itself (to wake and hide Kriya); the panel
// leaves that button alone. It never decides the gate.
const FIELDS = ['focused', 'visible', 'minimized', 'dot', 'game', 'paused', 'padWake'];

/** Kriya Desktop's window state, booleans of the known fields only (null when it isn't one). */
export function cleanDeskWindow(w) {
  if (!w || typeof w !== 'object') return null;
  const out = {};
  for (const k of FIELDS) if (typeof w[k] === 'boolean') out[k] = w[k];
  return out;
}

/** May a page in this Kriya Desktop window take input? A field the desktop doesn't send counts as fine. */
export const deskInputAllowed = (w) => !w || (w.focused !== false && w.visible !== false && !w.minimized && !w.dot && !w.game && !w.paused);

function deskWhy(w) {
  if (w.game) return 'Kriya is in game mode';
  if (w.paused) return 'Kriya is paused';
  if (w.minimized || w.dot) return 'Kriya is minimised';
  if (w.visible === false) return 'Kriya is hidden';
  return 'another window has the focus';
}

/**
 * { enabled, shown, visibility, hasFocus, desk } → { on, why }. desk: Kriya Desktop's window state, or null (another
 * browser, or a desktop too old to say). why: '' when on, else the reason, for Settings → Gamepad.
 */
export function padActive({ enabled = true, shown = true, visibility = 'visible', hasFocus = false, desk = null } = {}) {
  if (!enabled) return { on: false, why: 'Gamepad control is turned off' };
  if (desk && !deskInputAllowed(desk)) return { on: false, why: deskWhy(desk) };
  if (!shown) return { on: false, why: 'another agent is on screen' };
  if (visibility !== 'visible') return { on: false, why: 'the page is hidden' };
  if (!hasFocus) return { on: false, why: 'another window has the focus' };
  return { on: true, why: '' };
}
