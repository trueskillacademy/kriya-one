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
/** A window with a thin edge instead of a title bar (`"frame": "thin"`, server/oswindow.ts: only Kriya's own tools): the edge on
    each side, and the shortest side its page may have. */
export const EDGE = 5;
const SHORT = 180;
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

// ---- a thin edge: the page keeps its proportions. They are the app's own size until the page says others (`shape`: the phone
// turned sideways), and a kept size counts by its long side, so turning it changes no record.
export const isThin = (app) => app?.window?.frame === 'thin';
const longOf = (s) => Math.max(s.width, s.height);
/** The window round a page with this long side, as large as `room` lets it be. */
function thinBox(app, long, room) {
  const s = app.shape ?? app.window;
  const [a, b] = [s.width / longOf(s), s.height / longOf(s)];
  const l = Math.max(0, Math.floor(Math.min(long, (room.w - 2 * EDGE) / a, (room.h - 2 * EDGE) / b)));
  return { w: Math.round(l * a) + 2 * EDGE, h: Math.round(l * b) + 2 * EDGE };
}
function thinRect(app, fills, full, her, kept) {
  const long = longOf(sizeOf(app, kept));
  const most = thinBox(app, Infinity, full);
  const room = { w: Math.min(full.w, kept?.capW ?? Infinity), h: Math.min(full.h, kept?.capH ?? Infinity) };
  const at = ({ w, h }, x0 = full.x, width = full.w) => ({
    x: between(x0 + Math.round((kept?.cx ?? 0.5) * width - w / 2), x0, x0 + width - w),
    y: between(full.y + Math.round((kept?.cy ?? 0.5) * full.h - h / 2), full.y, full.y + full.h - h),
    w, h, fills, whole: false, can: thinBox(app, long, full).w < most.w, thin: true,
  });
  const box = fills ? most : thinBox(app, long, room);
  const own = at(box);
  if (!her || kept?.cx !== undefined || !hits({ ...own, w: own.w + GAP, x: own.x - GAP / 2 }, her)) return own;
  const [left, right] = [her.x - GAP - full.x, full.x + full.w - her.x - her.w - GAP];
  const beside = thinBox(app, longOf({ width: box.w, height: box.h }) - 2 * EDGE, { w: Math.max(left, right), h: full.h });
  return beside.w < box.w * LEAST ? own : left >= right ? at(beside, full.x, left) : at(beside, full.x + full.w - right, right);
}
/** Larger or smaller by n px on the long side, round the same middle. */
export function grown(from, n, app) {
  const s = app.shape ?? app.window;
  const least = (SHORT * longOf(s)) / Math.min(s.width, s.height);
  const now = Math.max(from.w, from.h) - 2 * EDGE;
  const { w, h } = thinBox(app, Math.max(Math.min(least, now), now + n), { w: Infinity, h: Infinity });
  return { ...from, x: from.x - (w - from.w) / 2, y: from.y - (h - from.h) / 2, w, h };
}
/** Pulled at a corner: the opposite one stays, and the pointer's way along the diagonal counts. */
function thinPulled(from, how, dx, dy, full, her, app) {
  const s = app.shape ?? app.window;
  const now = Math.max(from.w, from.h) - 2 * EDGE;
  const least = Math.min(now, Math.ceil((SHORT * longOf(s)) / Math.min(s.width, s.height)));
  const [gx, gy] = [how.includes('w') ? -dx : how.includes('e') ? dx : 0, how.includes('n') ? -dy : how.includes('s') ? dy : 0];
  const by = (gx * from.w + gy * from.h) / (from.w ** 2 + from.h ** 2);
  const [r, b] = [from.x + from.w, from.y + from.h];
  const room = { w: how.includes('w') ? r - full.x : full.x + full.w - from.x, h: how.includes('n') ? b - full.y : full.y + full.h - from.y };
  const box = (long) => {
    const { w, h } = thinBox(app, long, room);
    return { x: how.includes('w') ? r - w : from.x, y: how.includes('n') ? b - h : from.y, w, h };
  };
  let long = Math.round(Math.max(least, Math.min(now * (1 + by), Math.max(room.w, room.h))));
  if (her && !hits(from, her)) while (long > now && hits(box(long), her)) long--;
  return box(long);
}
/**
 * Where the strip with the buttons of such a window stands: beside it, along its long side if there is room; not under what is
 * in `avoid` (Kriya's small window, the bar of the comments). r: the window · size: { long, thick } → { x, y, w, h, side }
 * flat: it lies, wherever it stands (the line that says who has the phone): over the window, else under it, else beside it.
 */
export function stripPlace(r, size, area, avoid = [], flat = false) {
  const gap = flat ? 8 : 12;
  const order = flat ? ['top', 'bottom', 'right', 'left'] : r.h >= r.w ? ['right', 'left', 'bottom', 'top'] : ['bottom', 'top', 'right', 'left'];
  const bad = avoid.filter(Boolean);
  const on = (side, out, along) => {
    const up = side === 'right' || side === 'left';
    const [w, h] = up && !flat ? [size.thick, size.long] : [size.long, size.thick];
    const x = up ? (side === 'right' ? r.x + r.w + (out ? gap : -gap - w) : out ? r.x - gap - w : r.x + gap) : r.x + (r.w - w) * along;
    const y = up ? r.y + (r.h - h) * along : side === 'bottom' ? r.y + r.h + (out ? gap : -gap - h) : out ? r.y - gap - h : r.y + gap;
    return { x: Math.round(up ? x : between(x, 0, Math.max(0, area.w - w))), y: Math.round(up ? between(y, 0, Math.max(0, area.h - h)) : y), w, h, side };
  };
  const fits = (s) => s.x >= 0 && s.y >= 0 && s.x + s.w <= area.w && s.y + s.h <= area.h;
  for (const out of [true, false]) for (const side of order) for (const along of [0.5, 0, 1]) {
    const s = on(side, out, along);
    if (fits(s) && !bad.some((o) => hits(s, o))) return s;
  }
  const s = on(order[0], false, 0.5);
  return { ...s, x: between(s.x, 0, Math.max(0, area.w - s.w)), y: between(s.y, 0, Math.max(0, area.h - s.h)) };
}

/**
 * app: { window?: { width?, height?, fill? } } · chosen: as above · area: { w, h } of the desktop between Kriya's window at a side
 * and the bar of apps · her: { x, y, w, h } of Kriya's small window in the same px, null when it is elsewhere · kept: the
 * record above → { x, y, w, h, fills, whole: nothing of the desktop is left around it, can: the other form differs }
 */
export function winRect(app, chosen, area, her = null, kept = null) {
  const full = fullOf(area);
  if (isThin(app)) return thinRect(app, fillsArea(app, chosen), full, her, kept);
  const want = sizeOf(app, kept);
  const w = Math.min(want.width, full.w, kept?.capW ?? Infinity);
  const h = Math.min(want.height + TITLE, full.h, kept?.capH ?? Infinity);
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
  const to = [[her.x - GAP - r.w, r.y], [her.x + her.w + GAP - r.w + wide, r.y], [r.x, her.y + her.h + GAP], [r.x, her.y - TITLE - GAP], [r.x, full.y], [full.x, full.y], [full.x, r.y]]
    .filter(([x, y]) => x >= full.x && x + r.w <= full.x + full.w && y >= full.y && y + r.h <= full.y + full.h && free(x, y))
    .sort((a, b) => Math.hypot(a[0] - r.x, a[1] - r.y) - Math.hypot(b[0] - r.x, b[1] - r.y))[0];
  if (to) return { ...r, x: to[0], y: to[1] };
  // Nowhere as large as it is: smaller, in the largest place beside, under or over her.
  const [right, bottom] = [full.x + full.w, full.y + full.h];
  const [under, after] = [her.y + her.h + GAP, her.x + her.w + GAP];
  const q = [[full.x, full.y, her.x - GAP - full.x, full.h], [after, full.y, right - after, full.h], [full.x, under, full.w, bottom - under], [full.x, full.y, full.w, her.y - GAP - full.y]]
    .map(([x, y, w, h]) => ({ x, y, w: Math.min(w, r.w), h: Math.min(h, r.h) }))
    .filter((o) => o.w >= SMALLEST.width && o.h >= SMALLEST.height + TITLE)
    .sort((a, b) => b.w * b.h - a.w * a.h)[0];
  return q ? { ...r, ...q } : r;
}

/**
 * A window pulled at an edge or corner (how: letters of n, s, e, w): the opposite one stays. Not smaller than the smallest,
 * inside the area, and up to Kriya's small window, not under it. from: its rectangle when the pull began, dx, dy: how far since.
 */
export function pulled(from, how, dx, dy, area, her = null, app = null) {
  const full = fullOf(area);
  if (isThin(app)) return thinPulled(from, how, dx, dy, full, her, app);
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

/** A window moved: all of it stays inside the area, so its title bar can always be reached. */
export function shifted(from, dx, dy, area) {
  const full = fullOf(area);
  return { ...from, x: Math.round(between(from.x + dx, full.x, full.x + full.w - from.w)), y: Math.round(between(from.y + dy, full.y, full.y + full.h - from.h)) };
}

const NEAR = 24; // two title bars closer than this look like one
const NUDGE = 32;
const near = (a, b) => Math.abs(a.x - b.x) < NEAR && Math.abs(a.y - b.y) < NEAR;
/**
 * Where a window that opens goes when others are there: r: where it would stand by itself, others: their rectangles, those
 * that fill the area left out; placed: the person has put it there. → null: there; or { cx, cy, capW?, capH? } for winRect.
 * The place where it covers least of them and of their title bars, near the middle, up to a fifth smaller for it; if Kriya's
 * window leaves none, a step down and right.
 */
export function freePlace(r, others, area, her = null, placed = false) {
  if (r.whole || !others.length || (placed && !others.some((o) => near(r, o)))) return null;
  const full = fullOf(area);
  const at = (q) => ({ cx: part((q.x + q.w / 2 - full.x) / (full.w || 1)), cy: part((q.y + q.h / 2 - full.y) / (full.h || 1)), ...(q.w < r.w ? { capW: q.w } : {}), ...(q.h < r.h ? { capH: q.h } : {}) });
  const over = (q, o) => Math.max(0, Math.min(q.x + q.w, o.x + o.w) - Math.max(q.x, o.x)) * Math.max(0, Math.min(q.y + q.h, o.y + o.h) - Math.max(q.y, o.y));
  if (!placed) {
    const steps = (from, to, own) => [...(own <= to ? [own] : []), to, ...Array.from({ length: Math.floor((to - from) / 20) + 1 }, (_, i) => from + i * 20)];
    let best = null;
    // Up to a fifth smaller, where that leaves more of the others to be seen.
    for (const sw of [1, 0.9, LEAST]) for (const sh of [1, 0.9, LEAST]) {
      if (r.thin && sw !== sh) continue; // it keeps its proportions
      const [w, h] = [Math.round(r.w * sw), Math.round(r.h * sh)];
      for (const x of steps(full.x, full.x + full.w - w, r.x)) for (const y of steps(full.y, full.y + full.h - h, r.y)) {
        const q = { x, y, w, h };
        if (others.some((o) => near(q, o)) || (her && over(q, her))) continue;
        let bad = (2 - sw - sh) * 600 + Math.hypot(x + w / 2 - r.x - r.w / 2, y + h / 2 - r.y - r.h / 2);
        for (const o of others) {
          const title = over(q, { ...o, h: TITLE }) / (o.w * TITLE);
          bad += (over(q, o) / (o.w * o.h)) * 1000 + title * 500 + (title > 0.6 ? 2000 : 0); // its title bar gone: the worst
        }
        if (!best || bad < best.bad) best = { ...q, bad };
      }
    }
    if (best) return at(best);
  }
  const edge = her && her.x > r.x + r.w / 2 && r.x + r.w <= her.x ? her.x - GAP : full.x + full.w;
  for (const [sx, sy] of [[1, 1], [-1, 1], [1, 0], [0, 1], [-1, 0]]) for (let n = 1; n <= 8; n++) {
    const [x, y] = [Math.max(full.x, r.x + sx * n * NUDGE), Math.max(full.y, r.y + sy * n * NUDGE)];
    const q = { x, y, w: Math.min(r.w, edge - x), h: Math.min(r.h, full.y + full.h - y) };
    const its = her ? clearButtons(q, full, her) : q; // where it will really stand
    if (q.w >= r.w * LEAST && q.h >= r.h * LEAST && !others.some((o) => near(its, o))) return at(q);
  }
  return null;
}

const part = (v) => Math.round(between(v, 0, 1) * 1e6) / 1e6;
/**
 * The record of a window that was put at `r` by hand. shown: how it stood before; a side that was not touched and only had
 * no room on this screen keeps the size it had.
 */
export function keepRect(r, area, app, was, shown) {
  const full = fullOf(area);
  const place = { cx: part((r.x + r.w / 2 - full.x) / (full.w || 1)), cy: part((r.y + r.h / 2 - full.y) / (full.h || 1)) };
  if (isThin(app)) {
    const same = r.w === shown.w && r.h === shown.h;
    const size = same ? sizeOf(app, was) : { width: r.w - 2 * EDGE, height: r.h - 2 * EDGE };
    return { ...(longOf(size) === longOf(ownSize(app)) ? {} : { ...size, of: saysSize(app) }), ...place };
  }
  const want = sizeOf(app, was);
  const width = r.w === shown.w && shown.w === Math.min(want.width, full.w) ? want.width : Math.max(SMALLEST.width, r.w);
  const height = r.h === shown.h && shown.h === Math.min(want.height + TITLE, full.h) ? want.height : Math.max(SMALLEST.height, r.h - TITLE);
  const own = ownSize(app);
  return {
    ...(width === own.width && height === own.height ? {} : { width, height, of: saysSize(app) }),
    ...place,
  };
}
