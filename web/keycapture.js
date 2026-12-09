// Key-capturing surfaces (0.4.17 DEVTERM): elements whose own keyboard handling owns every key — the developer
// Terminal (xterm.js, web/app/devterm.js), the Agent console (web/app/terminal.js), VS Code on the canvas
// (web/app/canvas.js), or any widget marked data-kriya-keys="capture". While focus is inside one, the panel's global
// shortcuts (web/shortcuts.js), the clicker (web/clicker.js), review mode's keys (web/app/review-mode.js), launchpad
// keys (web/launchpad.js) and phone scroll keys (web/phonekeys.js) leave keys alone.

export const KEY_CAPTURE_ATTR = 'data-kriya-keys';
export const KEY_CAPTURE_VALUE = 'capture';
export const KEY_CAPTURE_SELECTOR = `[${KEY_CAPTURE_ATTR}="${KEY_CAPTURE_VALUE}"]`;
const MATCH_SELECTOR = `${KEY_CAPTURE_SELECTOR}, .xterm`;

/** The deepest focused element (piercing open shadow roots), or null. */
export function activeTarget(doc = typeof document === 'undefined' ? null : document) {
  let a = doc?.activeElement ?? null;
  while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
  return a;
}

/** Whether `el` (or an ancestor, across open shadow boundaries) is a key-capturing surface. */
export function isKeyCaptured(el) {
  let cur = el;
  while (cur) {
    if (typeof cur.closest === 'function' && cur.closest(MATCH_SELECTOR)) return true;
    const root = typeof cur.getRootNode === 'function' ? cur.getRootNode() : null;
    cur = root && root.host ? root.host : null;
  }
  return false;
}

/** Whether the event target or the currently focused element is inside a key-capturing surface. */
export function keyCaptured(target = null, doc = typeof document === 'undefined' ? null : document) {
  if (target && isKeyCaptured(target)) return true;
  return isKeyCaptured(activeTarget(doc));
}

/** Keyboard escape out of a key-capturing surface: Ctrl + Shift + Esc (no Alt / Meta). */
export const isKeyCaptureExit = (e) => !!e && e.type === 'keydown' && e.key === 'Escape' && !!e.ctrlKey && !!e.shiftKey && !e.altKey && !e.metaKey;

/**
 * Release keyboard focus from a key-capturing surface back to Kriya so shortcuts (Tab, F8, clicker …) work again.
 * Prefers the surface's own [data-kriya-keys-exit] button (visible focus feedback), else #btn-talk, else blur.
 */
export function exitKeyCapture(target = null, doc = typeof document === 'undefined' ? null : document) {
  const active = activeTarget(doc);
  const el = (target && isKeyCaptured(target) ? target : active) ?? null;
  const view = el?.closest?.('.view, #canvas-body');
  const exitBtn = view?.querySelector?.('[data-kriya-keys-exit]') ?? doc?.querySelector?.('[data-kriya-keys-exit]');
  if (exitBtn && typeof exitBtn.focus === 'function') {
    exitBtn.focus({ preventScroll: true });
    return true;
  }
  if (active && typeof active.blur === 'function') active.blur();
  doc?.getElementById?.('btn-talk')?.focus?.({ preventScroll: true });
  return true;
}
