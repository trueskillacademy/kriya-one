// The clicker's scroll in the live browser view (item 102). With the web-browser tool's live view ("Browser · <session>",
// its canvas app) on the canvas, the clicker's scroll actions (by default in review mode: a double or long press of ▼ / ▲
// is half a page, a single press a page; any button the map binds to scroll-down / scroll-up / page-down / page-up)
// land in app.js reviewScroll, which asks here first, as it asks web/phonekeys.js for the phone. The view is on its own
// origin, so the panel tells it by postMessage and the view wheels the REMOTE page at the user's pointer (the air
// mouse), or at its topmost scroll container, through its backend (tools/web-browser/app/app.js → api/scroll →
// lib/scroll.mjs, the same primitive as browser_act's scroll): an open cart drawer scrolls, not the page behind it.
//   panel → view  {upa:'browser-scroll', id, dir: 1 | -1, frac, watch}   frac: of the container's visible height;
//                                                                         watch: may scroll without control (item 104)
//   view → panel  {upa:'browser-scroll:result', id, moved, end, line, watch} | {…, reason: 'control' | 'busy' | 'error'}
// Item 104: it also acts while the user only WATCHES (no "Take control"): the clicker's scroll is the only input passed
// through then; clicks, keys, the mouse wheel and drags still need control, and the assistant keeps every other control.
// Settings → Clicker → "Scroll the live browser without Take control" (on by default, per browser) rides on each message
// as `watch`; off brings back b26: only with control, otherwise the view says so and the panel shows a hint. A scroll
// while the assistant is mid-step waits for the step to end (tools/web-browser/lib/watchscroll.mjs); too long: 'busy'.
// The clicker's map decides which press scrolls; nothing here changes it.
// Review mode's controls sit over the view's top right, where its "Take control" button is, so the panel also tells the
// view how much room to keep free there (as for the phone, web/phonekeys.js):
//   panel → view  {upa:'browser-view', reserve}     px at the top right; the view pads its header
//   view → panel  {upa:'browser-view:hello'}        the view loaded: tell it again

import { fraction } from './pagescroll.js';

/** The item is a web-browser live view. */
export const isBrowserView = (item) => item?.kind === 'tool' && item.tool === 'web-browser';

/** The message for the view: d pages (-1 up, 1 down) of frac (a page when not given). */
export const scrollMessage = (id, d, frac, watch = false) => ({ upa: 'browser-scroll', id, dir: d < 0 ? -1 : 1, frac: fraction(frac), watch: watch === true });

/** What the view's answer means for the panel: 'moved' | 'end' (nothing left to scroll: the bump) | 'control' (the
 *  user is not in control: the hint) | 'busy' (the assistant stayed mid-step too long) | 'error' | 'none' (no answer). */
export function outcome(r) {
  if (!r) return 'none';
  if (r.reason === 'control') return 'control';
  if (r.reason === 'busy') return 'busy';
  if (r.reason || r.error) return 'error';
  return r.moved ? 'moved' : 'end';
}

export const CONTROL_HINT = 'Take control of the browser view to scroll it with the clicker';
export const BUSY_HINT = 'The assistant is in the middle of a step: scroll again in a moment';
const HINT_MS = 8000;

// ---------------------------------------------------------------- the setting (item 104)
export const WATCH_KEY = 'upa.browserScrollWatch';
/** "Scroll the live browser without Take control": on unless turned off in this browser. */
export function watchPref(storage) {
  try {
    return storage?.getItem(WATCH_KEY) !== 'off';
  } catch {
    return true;
  }
}
export function saveWatchPref(storage, on) {
  try {
    if (on) storage?.removeItem(WATCH_KEY);
    else storage?.setItem(WATCH_KEY, 'off');
  } catch {}
}
let memory = null; // no localStorage (a private window that refuses it): this page's choice only
function storage() {
  try {
    if (globalThis.localStorage) return globalThis.localStorage;
  } catch {}
  memory ??= (() => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, String(v)), removeItem: (k) => void m.delete(k) }; })();
  return memory;
}
export const browserWatchOn = () => watchPref(storage());
export const setBrowserWatch = (on) => saveWatchPref(storage(), on);

let deps = null;
let seq = 0;
let hinted = 0;
let busyHinted = 0;
const sent = new WeakMap(); // frame element → the reserve last told to it

/** How far review mode's controls (top right, over the view's header) reach into the view, plus a gap; 0 when none.
 *  ctl, frame: DOMRect-like {left, top, right, width}. */
export function reserveFor(ctl, frame) {
  if (!ctl || !ctl.width || !frame) return 0;
  const px = ctl.top < frame.top + 64 && ctl.left < frame.right ? frame.right - ctl.left + 8 : 0;
  return Math.min(480, Math.max(0, Math.round(px)));
}

/** Tell the browser view on screen how much of its header review mode's controls cover (after a render or resize). */
export function syncBrowserView(force = false) {
  const el = deps?.frame()?.el;
  if (!el || !isBrowserView(deps.item())) return;
  const c = deps.reviewing() ? document.querySelector('.review-ctl')?.getBoundingClientRect() : null;
  const reserve = reserveFor(c, el.getBoundingClientRect());
  if (!force && sent.get(el) === reserve) return;
  sent.set(el, reserve);
  el.contentWindow?.postMessage({ upa: 'browser-view', reserve }, '*');
}

/** deps = { frame() → {itemId, el} | null, item() → the frame's canvas item, reviewing(), end(d) (the bump at the
 *  end), toast(text) }. */
export function initBrowserScroll(d) {
  deps = d;
  window.addEventListener('message', (e) => {
    if (e.data?.upa !== 'browser-view:hello') return;
    const el = deps.frame()?.el;
    if (el && e.source === el.contentWindow) syncBrowserView(true);
  });
  window.addEventListener('resize', () => syncBrowserView());
}

/** app.js reviewScroll's step: the item on screen is a browser live view → the scroll goes to its page, true. */
export function browserScroll(d, frac) {
  const el = deps?.frame()?.el;
  if (!el || !isBrowserView(deps.item())) return false;
  const win = el.contentWindow;
  if (!win) return false;
  const id = `bs${++seq}`;
  const onReply = (e) => {
    if (e.source !== win || e.data?.upa !== 'browser-scroll:result' || e.data.id !== id) return;
    removeEventListener('message', onReply);
    const o = outcome(e.data);
    if (o === 'end') deps.end?.(d);
    else if (o === 'control' && Date.now() - hinted > HINT_MS) {
      hinted = Date.now();
      deps.toast?.(CONTROL_HINT);
    } else if (o === 'busy' && Date.now() - busyHinted > HINT_MS) {
      busyHinted = Date.now();
      deps.toast?.(BUSY_HINT);
    }
  };
  addEventListener('message', onReply);
  setTimeout(() => removeEventListener('message', onReply), 20000); // a scroll may wait for the assistant's step
  win.postMessage(scrollMessage(id, d, frac, browserWatchOn()), '*');
  return true;
}
