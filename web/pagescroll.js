// Scroll a page by a "page" (80% of what's visible, or a given fraction: half a page for the clicker's double / long
// press), for the clicker's ▲ ▼ in review mode (app.js reviewScroll). The
// page's own document scrolls when it can; a full-height app layout (the document fits, a main element scrolls) scrolls
// its largest scrollable element. web/bridge.js does the same inside cross-origin pages (keep the two in step).

export const PAGE = 0.8;
const SCROLLS = /^(auto|scroll|overlay)$/;

/** The element the page scrolls with: the document's scrolling element, else the largest scrollable element in it. */
export function pageScroller(doc) {
  const win = doc.defaultView;
  const se = doc.scrollingElement ?? doc.documentElement;
  const hidden = (el) => el && win.getComputedStyle(el).overflowY === 'hidden';
  if (se.scrollHeight - se.clientHeight > 2 && !hidden(doc.documentElement) && !hidden(doc.body)) return se;
  let best = null;
  let area = 0;
  for (const el of [...(doc.body?.querySelectorAll('*') ?? [])].slice(0, 5000)) {
    if (el.scrollHeight - el.clientHeight <= 2 || !SCROLLS.test(win.getComputedStyle(el).overflowY)) continue;
    const a = el.clientWidth * el.clientHeight;
    if (a > area) (best = el), (area = a);
  }
  return best ?? se;
}

const going = new WeakMap(); // scroller → { to, at }: where its smooth scroll is headed (quick presses add up)

/** A scroll fraction from untrusted input: (0, 1], else a page (PAGE). */
export const fraction = (f) => (typeof f === 'number' && f > 0 && f <= 1 ? f : PAGE);

/**
 * Scroll a page by d pages (-1 up, 1 down) of `frac` of what's visible, smoothly. Returns 'scrolled', or 'end' when it is
 * already at the bottom (going down) or the top (going up), or doesn't scroll at all.
 */
export function scrollPage(doc, d, frac = PAGE) {
  const el = pageScroller(doc);
  const max = el.scrollHeight - el.clientHeight;
  const g = going.get(el);
  const top = g && Date.now() - g.at < 600 ? g.to : el.scrollTop;
  if (max <= 2 || (d > 0 && top >= max - 2) || (d < 0 && top <= 2)) return 'end';
  const to = Math.max(0, Math.min(max, top + d * Math.round(el.clientHeight * fraction(frac))));
  going.set(el, { to, at: Date.now() });
  el.scrollTo({ top: to, behavior: 'smooth' });
  return 'scrolled';
}
