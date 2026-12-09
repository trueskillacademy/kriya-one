// The phone's keys (item 85). With the phone's live view (the android-device tool app, "Your phone · …") the item in
// review mode or browser full screen, ↑ ↓ and PageUp / PageDown (a presenter clicker sends these) scroll INSIDE the
// phone instead of the panel: a short swipe per arrow, about a screen per page key. The canvas frame is on its own
// origin, so the panel tells the live view by postMessage and the view swipes through its backend
// (tools/android-device/app/keyscroll.js → api/input):
//   panel → view  {upa:'phone-keys', on, keys, hint}   routing on/off (the view shows the hint; `keys`: the ones it may
//                                                       take itself while the focus is inside it, not in take control)
//   panel → view  {upa:'phone-scroll', dir: 1 | -1, amount: 'line' | 'page' | 0..1}   one swipe (dir 1: further down)
//   view → panel  {upa:'phone-keys:hello'}             the view loaded: tell it the state
// The clicker comes first: a key it acted on (or one its map binds, e.g. a presenter button learned as "approve" for
// hands-free approvals) is never taken here. Its ▲ ▼ in review mode land in app.js reviewScroll, which asks
// phoneScroll() first, so the double / long press (half a page) and the clicker bridge reach the phone too.
// ← → are not touched. Settings → Clicker → "Phone scroll keys" turns it off (per browser, localStorage).
// The decisions are pure (test/phonekeys.test.ts); initPhoneKeys wires them to the page.

import { layered, matchKey } from './clicker-map.js';
import { keyCaptured } from './keycapture.js';

export const PREF_KEY = 'upa.phoneKeys';
export const HINT = '↑↓ PgUp/PgDn scroll the phone';
/** key → [direction, amount]: down = the content moves up (further down the page), the finger swipes upward. */
export const KEY_SCROLL = { ArrowUp: [-1, 'line'], ArrowDown: [1, 'line'], PageUp: [-1, 'page'], PageDown: [1, 'page'] };
/** Clicker actions that, in review mode, end in the reviewed item's scroll (so the phone's) anyway. */
const SCROLLS = new Set(['prev', 'next', 'page-up', 'page-down', 'scroll-up', 'scroll-down']);

/** The setting: on unless turned off in this browser. */
export function phoneKeysPref(storage) {
  try {
    return storage?.getItem(PREF_KEY) !== 'off';
  } catch {
    return true;
  }
}
export function savePhoneKeysPref(storage, on) {
  try {
    if (on) storage?.removeItem(PREF_KEY);
    else storage?.setItem(PREF_KEY, 'off');
  } catch {}
}

/** The item is the phone's live view (the user's phone with ?device / its state, or the emulator). */
export const isPhoneView = (item) => item?.kind === 'tool' && item.tool === 'android-device';

/** ctx = { pref, item, reviewing, fullscreen, view }: the keys go to the phone now. */
export const routingActive = (ctx) => !!ctx.pref && !ctx.view && isPhoneView(ctx.item) && !!(ctx.reviewing || ctx.fullscreen);

/** What the clicker map binds this key to (in the layer that applies), or null. */
export function boundAction(bindings, reviewing, ev) {
  const m = matchKey(layered(bindings ?? [], !!reviewing), { key: ev.key, code: ev.code ?? '', shiftKey: !!ev.shiftKey, ctrlKey: !!ev.ctrlKey, altKey: !!ev.altKey, metaKey: !!ev.metaKey });
  return m ? (m.set.press ?? m.set.double ?? m.set.long ?? null) : null;
}

/**
 * A key in the panel: {dir, amount} to swipe the phone, or null to leave it alone. ctx: routingActive's plus typing
 * (a text box has the focus), dialog, menu (a ⋯ menu, which ↑ ↓ move through) and bound (the clicker map's action for
 * the key: the clicker decides, approve / changes with an approval pending included).
 */
export function routeKey(ev, ctx) {
  const k = KEY_SCROLL[ev.key];
  if (!k || !routingActive(ctx)) return null;
  if (ev.defaultPrevented || ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return null;
  if (ctx.typing || ctx.dialog || ctx.menu || ctx.bound) return null;
  return { dir: k[0], amount: k[1] };
}

/** The keys the live view may take itself: those the clicker doesn't bind, or binds to a scroll. */
export const frameKeys = (bindings, reviewing) =>
  Object.keys(KEY_SCROLL).filter((k) => {
    const a = boundAction(bindings, reviewing, { key: k });
    return !a || SCROLLS.has(a);
  });

/** The clicker's scroll (d pages, or frac of the screen) as a swipe for the phone. */
export const scrollMessage = (d, frac) => ({ upa: 'phone-scroll', dir: d < 0 ? -1 : 1, amount: typeof frac === 'number' && frac > 0 && frac <= 1 ? frac : 'page' });
// reserve: the width (px) review mode's controls take at the view's top right, so its header keeps it free.
const px = (n) => (Number.isFinite(n) ? Math.min(480, Math.max(0, Math.round(n))) : 0);
export const stateMessage = (on, keys, reserve = 0) => ({ upa: 'phone-keys', on: !!on, keys: on ? [...keys] : [], hint: HINT, reserve: px(reserve) });

// ---------------------------------------------------------------- the page
let deps = null;
const sent = new WeakMap(); // frame element → the state last told to it (JSON)

function storage() {
  try {
    return localStorage;
  } catch {
    return null;
  }
}
export const phoneKeysOn = () => phoneKeysPref(storage());
export function setPhoneKeys(on) {
  savePhoneKeysPref(storage(), on);
  syncPhoneKeys();
}

function context() {
  const f = deps?.frame();
  return { pref: phoneKeysOn(), item: f ? deps.item() : null, reviewing: !!deps?.reviewing(), fullscreen: !!document.fullscreenElement, view: deps?.view() ?? null };
}
const active = () => !!deps && deps.shown() && routingActive(context());

function post(msg) {
  deps?.frame()?.el.contentWindow?.postMessage(msg, '*');
}

/** How far review mode's controls (top right, over the view's header) reach into the view, plus a gap; 0 when none. */
function reserve(el) {
  const c = deps.reviewing() ? document.querySelector('.review-ctl')?.getBoundingClientRect() : null;
  if (!c || !c.width) return 0;
  const f = el.getBoundingClientRect();
  return c.top < f.top + 64 && c.left < f.right ? f.right - c.left + 8 : 0;
}

/** Tell the live view on screen whether its keys are routed (after a render, a setting or full screen change). */
export function syncPhoneKeys(force = false) {
  const el = deps?.frame()?.el;
  if (!el || !isPhoneView(deps.item())) return;
  const msg = stateMessage(active(), frameKeys(deps.bindings(), deps.reviewing()), reserve(el));
  const s = JSON.stringify(msg);
  if (!force && sent.get(el) === s) return;
  sent.set(el, s);
  el.contentWindow?.postMessage(msg, '*');
}

/** app.js reviewScroll's first step: the reviewed item is the phone and routing is on → a swipe there, true. */
export function phoneScroll(d, frac) {
  if (!active()) return false;
  post(scrollMessage(d, frac));
  return true;
}

const typing = () => {
  const a = document.activeElement;
  return !!a && (a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable || (a.tagName === 'INPUT' && !['button', 'checkbox', 'radio', 'submit'].includes(a.type)));
};

/**
 * Wire it: deps = { frame() → {itemId, el} | null, item() → the frame's canvas item, reviewing(), view(), bindings() →
 * the clicker map, shown() → this panel is the one on screen }. Call after initClicker, so the clicker sees keys first.
 */
export function initPhoneKeys(d) {
  deps = d;
  window.addEventListener('keydown', (e) => {
    if (!e.isTrusted || !active() || keyCaptured(e.target)) return;
    const r = routeKey(e, {
      ...context(),
      typing: typing(),
      dialog: !!document.querySelector('dialog[open]'),
      menu: !!(e.target?.closest?.('[role="menu"]') || document.activeElement?.closest?.('[role="menu"]')),
      bound: boundAction(deps.bindings(), deps.reviewing(), e),
    });
    if (!r) return;
    e.preventDefault();
    e.stopPropagation();
    post({ upa: 'phone-scroll', ...r });
  }, true);
  window.addEventListener('message', (e) => {
    if (e.data?.upa !== 'phone-keys:hello') return;
    const el = deps.frame()?.el;
    if (el && e.source === el.contentWindow) syncPhoneKeys(true);
  });
  document.addEventListener('fullscreenchange', () => syncPhoneKeys());
  window.addEventListener('resize', () => syncPhoneKeys());
}
