// Where an app's window stands on the OS view's desktop: the one place that decides its rectangle. Rules only, no page
// (test/winrect.test.ts); universe.js puts the window there. The size is the app's own (`window` in its app.json or
// manifest.json, checked by server/oswindow.ts); whether it fills the area is the person's choice, kept by the server.

/** An app that names no size. */
export const MEDIUM = { width: 900, height: 620 };
/** The window's own title bar, on top of the app's height (universe.css .win-top). */
export const TITLE = 44;
const SIDE = 10;
const TOP = 8;
const GAP = 12;
/** Beside Kriya's small window an app gets narrower, but not by more than this. */
const LEAST = 0.8;

/** Does it fill the area? chosen: what the person pressed last, undefined when they never did. */
export const fillsArea = (app, chosen) => chosen ?? app?.window?.fill === true;

/**
 * app: { window?: { width?, height?, fill? } } · chosen: as above · area: { w, h } of the desktop between Kriya's window at a side
 * and the bar of apps · her: { x, y, w, h } of Kriya's small window in the same px, null when it is elsewhere → { x, y, w, h, fills, whole: nothing of the desktop is left around it, can: the other form differs }
 */
export function winRect(app, chosen, area, her = null) {
  const full = { x: SIDE, y: TOP, w: Math.max(0, area.w - 2 * SIDE), h: Math.max(0, area.h - TOP) };
  const w = Math.min(app?.window?.width ?? MEDIUM.width, full.w);
  const h = Math.min((app?.window?.height ?? MEDIUM.height) + TITLE, full.h);
  const can = w < full.w || h < full.h;
  const fills = fillsArea(app, chosen);
  if (fills || !can) return { ...full, fills, whole: true, can };
  const mid = (from, room, size) => from + Math.round((room - size) / 2);
  const own = { x: mid(full.x, full.w, w), y: mid(full.y, full.h, h), w, h, fills, whole: false, can };
  if (!her || own.x >= her.x + her.w + GAP || own.x + w + GAP <= her.x || own.y >= her.y + her.h || own.y + h <= her.y) return own;
  // Her window would lie on it, on its title bar too: it goes to the wider side beside her. Where that is too narrow it keeps
  // to the top, where an app that fills has its title bar: her window's own place is below that.
  const [left, right] = [her.x - GAP - full.x, full.x + full.w - her.x - her.w - GAP];
  const room = Math.max(left, right);
  if (room < w * LEAST) return { ...own, y: full.y };
  const width = Math.min(w, room);
  return { ...own, x: mid(left >= right ? full.x : full.x + full.w - right, room, width), w: width };
}
