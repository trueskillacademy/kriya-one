// Where an app's window stands on the OS view's desktop: the one place that decides its rectangle. Rules only, no page
// (test/winrect.test.ts); universe.js puts the window there. The size is the app's own (`window` in its app.json or
// manifest.json, checked by server/oswindow.ts) until somebody gives it another one: the person by dragging, or Kriya. Both
// are one record per app, kept by the server (osdesk.ts Kept): { width, height: of the app's page; cx, cy: where the
// window's middle is, as parts of the area; of: the app's own size it was given instead of }. Whether it fills the area is
// kept beside it.

/** An app that names no size. */
export const MEDIUM = { width: 900, height: 620 };
/** The window's own title bar, on top of the app's height (universe.css .win-top). */
export const TITLE = 44;
/** The smallest page (server/oswindow.ts WINDOW_LIMITS). */
export const SMALLEST = { width: 280, height: 200 };
const SIDE = 10;
const TOP = 8;
const GAP = 12;
/** Beside Kriya's small window an app gets narrower, but not by more than this. */
const LEAST = 0.8;
/** The end of the title bar with the buttons: Kriya's window never lies on it. */
export const BUTTONS = 190;

/** Does it fill the area? chosen: what the person pressed last, undefined when they never did. */
export const fillsArea = (app, chosen) => chosen ?? app?.window?.fill === true;
const between = (v, min, max) => Math.max(min, Math.min(max, v));
const fullOf = (area) => ({ x: SIDE, y: TOP, w: Math.max(0, area.w - 2 * SIDE), h: Math.max(0, area.h - TOP) });
const hits = (r, o) => r.x < o.x + o.w && r.x + r.w > o.x && r.y < o.y + o.h && r.y + r.h > o.y;

/** The app's own size, in one word: a kept size counts only as long as the app still says the same, so the newest wins. */
export const saysSize = (app) => (app?.window?.width ? `${app.window.width}x${app.window.height}` : '');
const ownSize = (app) => (app?.window?.width ? { width: app.window.width, height: app.window.height } : MEDIUM);
/** Has it a size that is not the app's own? */
export const isSized = (app, kept) => !!kept?.width && kept.of === saysSize(app);
export const sizeOf = (app, kept) => (isSized(app, kept) ? { width: kept.width, height: kept.height } : ownSize(app));

/**
 * app: { window?: { width?, height?, fill? } } · chosen: as above · area: { w, h } of the desktop between Kriya's window at a side
 * and the bar of apps · her: { x, y, w, h } of Kriya's small window in the same px, null when it is elsewhere · kept: the
 * record above → { x, y, w, h, fills, whole: nothing of the desktop is left around it, can: the other form differs }
 */
export function winRect(app, chosen, area, her = null, kept = null) {
  const full = fullOf(area);
  const want = sizeOf(app, kept);
  const w = Math.min(want.width, full.w);
  const h = Math.min(want.height + TITLE, full.h);
  const can = w < full.w || h < full.h;
  const fills = fillsArea(app, chosen);
  if (fills || !can) return { ...full, fills, whole: true, can };
  const mid = (from, room, size, at = 0.5) => between(from + Math.round(at * room - size / 2), from, from + room - size);
  const own = { x: mid(full.x, full.w, w, kept?.cx), y: mid(full.y, full.h, h, kept?.cy), w, h, fills, whole: false, can };
  if (!her) return own;
  if (kept?.cx !== undefined) return clearButtons(own, full, her); // it stands where the person put it
  if (own.x >= her.x + her.w + GAP || own.x + w + GAP <= her.x || own.y >= her.y + her.h || own.y + h <= her.y) return own;
  // Her window would lie on it, on its title bar too: it goes to the wider side beside her. Where that is too narrow it keeps
  // to the top, where an app that fills has its title bar: her window's own place is below that.
  const [left, right] = [her.x - GAP - full.x, full.x + full.w - her.x - her.w - GAP];
  const room = Math.max(left, right);
  if (room < w * LEAST) return clearButtons({ ...own, y: full.y }, full, her);
  const width = Math.min(w, room);
  return { ...own, x: mid(left >= right ? full.x : full.x + full.w - right, room, width), w: width };
}
/** Put by hand, a window may reach under Kriya's small one, but not with its buttons: then it gives way, as little as it can. */
function clearButtons(r, full, her) {
  const wide = Math.min(BUTTONS, r.w);
  const free = (x, y) => !hits({ x: x + r.w - wide, y, w: wide, h: TITLE }, her);
  if (free(r.x, r.y)) return r;
  const to = [[her.x - GAP - r.w, r.y], [her.x + her.w + GAP - r.w + wide, r.y], [r.x, her.y + her.h + GAP], [r.x, her.y - TITLE - GAP]]
    .filter(([x, y]) => x >= full.x && x + r.w <= full.x + full.w && y >= full.y && y + r.h <= full.y + full.h && free(x, y))
    .sort((a, b) => Math.hypot(a[0] - r.x, a[1] - r.y) - Math.hypot(b[0] - r.x, b[1] - r.y))[0];
  return to ? { ...r, x: to[0], y: to[1] } : r;
}

/**
 * A window pulled at an edge or corner (how: letters of n, s, e, w): the opposite one stays. Not smaller than the smallest,
 * inside the area, and up to Kriya's small window, not under it. from: its rectangle when the pull began, dx, dy: how far since.
 */
export function pulled(from, how, dx, dy, area, her = null) {
  const full = fullOf(area);
  const least = { w: Math.min(SMALLEST.width, from.w), h: Math.min(SMALLEST.height + TITLE, from.h) };
  let [l, t, r, b] = [from.x, from.y, from.x + from.w, from.y + from.h];
  if (how.includes('e')) r = between(r + dx, l + least.w, full.x + full.w);
  if (how.includes('w')) l = between(l + dx, full.x, r - least.w);
  if (how.includes('s')) b = between(b + dy, t + least.h, full.y + full.h);
  if (how.includes('n')) t = between(t + dy, full.y, b - least.h);
  if (her && !hits(from, her) && hits({ x: l, y: t, w: r - l, h: b - t }, her)) {
    if (from.x >= her.x + her.w) l = Math.max(l, Math.min(from.x, her.x + her.w + GAP));
    else if (from.x + from.w <= her.x) r = Math.min(r, Math.max(from.x + from.w, her.x - GAP));
    else if (from.y >= her.y + her.h) t = Math.max(t, Math.min(from.y, her.y + her.h + GAP));
    else b = Math.min(b, Math.max(from.y + from.h, her.y - GAP));
  }
  return { x: Math.round(l), y: Math.round(t), w: Math.round(r - l), h: Math.round(b - t) };
}

const part = (v) => Math.round(between(v, 0, 1) * 1e6) / 1e6;
/**
 * The record of a window that was put at `r` by hand. shown: how it stood before; a side that was not touched and only had
 * no room on this screen keeps the size it had.
 */
export function keepRect(r, area, app, was, shown) {
  const full = fullOf(area);
  const want = sizeOf(app, was);
  const width = r.w === shown.w && shown.w === Math.min(want.width, full.w) ? want.width : Math.max(SMALLEST.width, r.w);
  const height = r.h === shown.h && shown.h === Math.min(want.height + TITLE, full.h) ? want.height : Math.max(SMALLEST.height, r.h - TITLE);
  const own = ownSize(app);
  return {
    ...(width === own.width && height === own.height ? {} : { width, height, of: saysSize(app) }),
    cx: part((r.x + r.w / 2 - full.x) / (full.w || 1)), cy: part((r.y + r.h / 2 - full.y) / (full.h || 1)),
  };
}
