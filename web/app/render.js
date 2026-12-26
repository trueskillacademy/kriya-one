// The render scheduler: invalidate('chat', 'canvas', …) marks parts dirty, one flush before the next frame draws them
// through the painters the features registered. Also the catch-up settle after the page was away, and the toast that
// goes with a render.
import { toast } from '/ui/app/dom.js';
import { S } from '/ui/app/state.js';

// ---------------- rendering ----------------
// Live events and refetches update S right away and mark what needs drawing; the drawing happens once, before the
// next frame. A burst (a busy assistant, or everything that piled up while a phone had the app in the background)
// is then one render instead of one per event: the canvas doesn't step through every queued version and focus
// change, and its iframe loads only the newest one. While the page is hidden nothing is drawn at all; back in view,
// the events still coming in (a frozen page catches up, the stream reconnects) settle first, then show in one go.

const dirty = new Set(); // 'chat' | 'master' | 'canvas' | 'tabs' | 'workers' | 'watchdog' | 'updates' | 'review'
let frameReq = 0;
let settleUntil = 0; // back in view: wait for the catch-up to go quiet, but not past this
let settleT = null;
let lastEventAt = 0;
const SETTLE_QUIET_MS = 120;
const SETTLE_MAX_MS = 700;

// A feature registers the function that draws its part under its key (registerPainter('chat', renderChat)), so this
// module imports no feature.
const painters = {};
export function registerPainter(key, fn) {
  painters[key] = fn;
}

export function invalidate(...parts) {
  for (const p of parts) dirty.add(p);
  lastEventAt = performance.now();
  if (!frameReq && !settleT) frameReq = requestAnimationFrame(flush);
}

function flush() {
  frameReq = 0;
  const now = performance.now();
  if (now < settleUntil && now - lastEventAt < SETTLE_QUIET_MS) {
    // Still catching up: look again once it has been quiet for a moment (or the settle time is up).
    settleT = setTimeout(() => ((settleT = null), (frameReq = requestAnimationFrame(flush))), Math.min(SETTLE_QUIET_MS, settleUntil - now));
    return;
  }
  catchingUp = settleUntil > 0;
  settleUntil = 0;
  const d = new Set(dirty);
  dirty.clear();
  if (d.has('review')) painters.review();
  if (d.has('updates')) painters.updates();
  if (d.has('master')) painters.master();
  if (d.has('canvas')) painters.canvas();
  else {
    if (d.has('tabs')) painters.tabs();
    // The workers list and detail are patched in place (workers.js): a message being typed there, the focus and the
    // scroll positions stay.
    if (d.has('workers') && S.view === 'workers') painters.workers();
    else if (d.has('watchdog') && S.view === 'workers') painters.watchdog();
  }
  // FG1: the Fleet map (its own view) and its line in the Workers view follow the workers too.
  if (d.has('workers')) painters.fleet?.();
  // NAT-WSTRIP1: the worker strip above the composer follows worker updates and selection/view changes.
  if (d.has('workers') || d.has('workerStrip') || d.has('canvas') || d.has('tabs')) painters.workerStrip?.();
  if (d.has('chat')) painters.chat?.();
  if (S.loaded) booted();
  catchingUp = false;
  if (laterToast) toast(...laterToast);
  laterToast = null;
}
export const booted = () => document.body.classList.remove('booting');
setTimeout(booted, 4000); // whatever happens
export let catchingUp = false; // this render shows what came in while the page was away
let laterToast = null; // [text, ms]: a toast about what the render shows (the last of a burst), shown with it
export function toastLater(text, ms) {
  laterToast = [text, ms];
}

/** Back in view (or unfrozen): let what arrives in the next moments settle before drawing. */
export function settle() {
  settleUntil = performance.now() + SETTLE_MAX_MS;
  lastEventAt = performance.now();
}
