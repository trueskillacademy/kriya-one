// The clicker without Kriya Host: while a canvas page has the focus, the presenter's keys land in that page, not in
// the panel. The page's bridge (web/bridge.js) hands the panel's clicker keys over as {upa:'clicker-key', key, code,
// up, shiftKey}; web/clicker.js runs them like its own (docs/CLICKER.md "Without Kriya Host").
//
//   panel → page   {upa:'clicker-keys', keys:[key…], combos:[{key, ctrl?, alt?, shift?, meta?}…], anywhere:['Escape']?}
//                                                       the keys the panel takes (anywhere: from a text box too, Esc
//                                                       while a voice message is recorded) (the bridge forwards only these, and
//                                                       only once the panel has said so: a page opened on its own, or
//                                                       framed by anything else, keeps every key)
//   page → panel   {upa:'clicker-hello'}               the bridge is there: which keys?
//   page → panel   {upa:'clicker-key', key, code, up, shiftKey, ctrlKey?, altKey?, metaKey?}   one press or release
//                                                       (no auto-repeats); with Ctrl / Alt / Meta only a keyboard
//                                                       shortcut's combination (web/shortcuts.js), never from a text box
//
// The canvas is untrusted content (docs/PROMPT-INJECTION.md): its own script can post the same message as the bridge.
// So a forwarded key is taken only from the panel's own canvas frame that has the focus right now (the user is in it),
// at most RATE presses a second, and it may only do what a stray press can't hurt with: move between tabs, scroll,
// the volume, start / send / cancel a take the user speaks, repeat a reply, point & pin. Never decide or send anything
// the user didn't say (approve, request changes, send a review, run an automation, play updates, secure dictation).
// Pure but for the DOM checks, which take the document as a parameter (the unit test, test/canvaskeys.test.ts).

/** What a key forwarded from a canvas page may do (clicker-map.js ACTION_IDS). */
export const CANVAS_ACTIONS = new Set(['talk', 'answer', 'cancel', 'repeat', 'prev', 'next', 'point', 'pin', 'undo', 'reviewmode', 'chat-fullscreen', 'canvas-fullscreen', 'scroll-down', 'scroll-up', 'page-down', 'page-up', 'volume-up', 'volume-down']);
/** Keys that keep their keyboard meaning until this browser has seen a clicker (clicker-map.js SHARED_KEYS). */
const SHARED = new Set(['Tab', 'Enter', 'Escape', ' ']);
export const RATE = 10; // presses a second, at most
const MAX_KEYS = 40;

/**
 * The keys a canvas page should hand over: those bound to an action a canvas key may run; Tab / Enter / Esc / Space only
 * once this browser has seen the clicker (until then they keep their meaning in the page, as in the panel). While off
 * (a clicker bridge or Kriya Host holds the presenter: its keys come from there, a forwarded copy would run twice) only
 * the keyboard's own global keys (F8: talk from anywhere), which no presenter sends.
 */
export function canvasKeys(bindings, { seen, off = false } = {}) {
  const keys = new Set();
  for (const b of bindings) {
    if (b.input?.type !== 'key' || !b.input.key || b.input.key === 'Unidentified' || b.input.ctrl || b.input.alt || b.input.meta) continue;
    if (!CANVAS_ACTIONS.has(b.action) || (off && !b.global)) continue;
    if (SHARED.has(b.input.key) && !seen) continue;
    keys.add(b.input.key.length === 1 ? b.input.key.toLowerCase() : b.input.key);
  }
  return [...keys].slice(0, MAX_KEYS);
}

/** A forwarded key message, checked: {key, code, up, shiftKey}, or null. */
export function cleanKeyMsg(d) {
  if (!d || d.upa !== 'clicker-key' || typeof d.key !== 'string' || !d.key || d.key.length > 30) return null;
  return { key: d.key, code: typeof d.code === 'string' ? d.code.slice(0, 40) : '', up: d.up === true, shiftKey: d.shiftKey === true, ctrlKey: d.ctrlKey === true, altKey: d.altKey === true, metaKey: d.metaKey === true };
}

/** At most `limit` presses in any `ms`: call it per press; false means drop it. */
export function createRate(limit = RATE, ms = 1000, now = Date.now) {
  const at = [];
  return () => {
    const t = now();
    while (at.length && t - at[0] >= ms) at.shift();
    if (at.length >= limit) return false;
    at.push(t);
    return true;
  };
}

// A canvas page or tool app (canvasframe.js isolated): on the canvas origin under its token, or on this port, opaque.
const CANVAS_PATH = /^\/(_c\/[\w-]{32}\/)?(canvas\/|tools\/[\w-]+\/app|files\b|public\/)/;

/** The panel's canvas frame (sandboxed, a canvas page) whose window sent this message, else null. */
export function canvasFrameOf(e, doc = document) {
  if (!e?.source) return null;
  for (const f of doc.querySelectorAll('iframe[sandbox]')) {
    if (f.contentWindow !== e.source) continue;
    let src;
    try {
      src = new URL(f.getAttribute('src') ?? '', doc.baseURI);
    } catch {
      return null;
    }
    if (!CANVAS_PATH.test(src.pathname)) return null;
    // The page that posted is still the one the frame loaded: the canvas origin, or opaque ("null").
    return e.origin === 'null' || e.origin === src.origin ? f : null;
  }
  return null;
}

/** The same, and the focus is in it right now (the key really was pressed there), with this window focused. */
export function focusedCanvasFrame(e, doc = document) {
  const f = canvasFrameOf(e, doc);
  return f && doc.activeElement === f && doc.hasFocus() ? f : null;
}
