// Where things stand on the OS view's desktop: icons in columns from the left, widgets on a grid from the right. Rules
// only, no page (test/desklayout.test.ts); what was moved by hand is kept by the server (server/osdesk.ts).

export const GAP = 14;
const ICON = { w: 118, min: 92, max: 108 };
const CELL = { w: 150, min: 124, max: 152 };
const EDGE = 16;

/** As it comes. at: [column from the right, row]; Kriya's small window has the two columns at the top right. */
export const FIRST = [
  { id: 'clock', size: 'S', at: [3, 0] }, { id: 'heat', size: 'S', at: [2, 0] }, { id: 'workers', size: 'M', at: [2, 1] }, { id: 'approvals', size: 'M', at: [2, 2] },
  { id: 'usage', size: 'S', at: [1, 2] }, { id: 'playing', size: 'S', at: [0, 2] }, { id: 'autos', size: 'M', at: [0, 3] },
];

/** ids in order, kept: id → [x, y] moved by hand, w and h of the desktop → { at: id → [x, y], width: of the columns }. */
export function placeIcons(ids, kept, w, h) {
  const room = h - EDGE;
  const rows = Math.max(1, Math.floor(room / ICON.min));
  const step = Math.max(ICON.min, Math.min(ICON.max, Math.floor(room / rows)));
  const at = {};
  ids.forEach((id, i) => {
    const own = Object.hasOwn(kept, id) ? kept[id] : null; // moved on a larger screen: still inside this one
    at[id] = own ? [Math.max(4, Math.min(own[0], w - 120)), Math.max(4, Math.min(own[1], h - 96))] : [8 + Math.floor(i / rows) * ICON.w, 12 + (i % rows) * step];
  });
  return { at, width: 12 + Math.ceil(ids.length / rows) * ICON.w + 4 };
}

export function gridOf(w, h, iconsWidth) {
  const ch = Math.max(CELL.min, Math.min(CELL.max, (h - GAP * 4 - 8) / 4));
  return { w, h, cw: CELL.w, ch, cols: Math.max(0, Math.floor((w - iconsWidth - EDGE + GAP) / (CELL.w + GAP))), rows: Math.max(0, Math.floor(h / (ch + GAP))) };
}
const span = (size) => (size === 'M' ? 2 : 1);

/**
 * widgets: { id, size, at?, moved? }; kriya: her small window stands at the top right → id → { c, r } (from the right), or
 * null where there is no room for it. The one moved last gets its place first; what doesn't fit goes to the next free place.
 */
export function placeWidgets(widgets, grid, kriya) {
  const taken = new Set();
  const cells = (w, c, r) => Array.from({ length: span(w.size) }, (_, i) => `${c + i},${r}`);
  const fits = (w, c, r) => c >= 0 && r >= 0 && c + span(w.size) <= grid.cols && r < grid.rows && cells(w, c, r).every((k) => !taken.has(k));
  if (kriya) for (const k of ['0,0', '1,0', '0,1', '1,1']) taken.add(k);
  const out = {};
  const put = (w, c, r) => (cells(w, c, r).forEach((k) => taken.add(k)), (out[w.id] = { c, r }));
  const later = [];
  for (const w of [...widgets].sort((a, b) => (b.moved ?? 0) - (a.moved ?? 0))) {
    // On a narrow desktop the places as they come mean nothing: only what the person moved keeps its own.
    if (w.at && (grid.cols >= 4 || w.moved) && fits(w, w.at[0], w.at[1])) put(w, w.at[0], w.at[1]);
    else later.push(w);
  }
  for (const w of later.sort((a, b) => span(b.size) - span(a.size))) {
    out[w.id] = null;
    for (let r = 0; r < grid.rows && !out[w.id]; r++) for (let c = 0; c < grid.cols && !out[w.id]; c++) if (fits(w, c, r)) put(w, c, r);
  }
  return out;
}

/** A widget's box in px from the desktop's top left. */
export function boxOf(size, { c, r }, grid) {
  const width = span(size) * grid.cw + (span(size) - 1) * GAP;
  return { x: grid.w - EDGE - c * (grid.cw + GAP) - width, y: GAP + r * (grid.ch + GAP), width, height: grid.ch };
}
/** The place nearest to where it was dropped. */
export function cellAt(size, x, y, grid) {
  const width = boxOf(size, { c: 0, r: 0 }, grid).width;
  const near = (v, max) => Math.max(0, Math.min(Math.max(0, max), Math.round(v)));
  return [near((grid.w - EDGE - x - width) / (grid.cw + GAP), grid.cols - span(size)), near((y - GAP) / (grid.ch + GAP), grid.rows - 1)];
}
