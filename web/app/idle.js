// Input anywhere in the app (canvas pages included): it is screen time for the break reminders, and after two minutes
// without any the panel takes the focus back, so the clicker's keys reach it again.
import { isKeyCaptured } from '/ui/keycapture.js';
import { voice } from '/ui/voice.js';
import { h } from '/ui/app/dom.js';
import { activityBeat } from '/ui/app/timers.js';

// Hands-free: a canvas page (or a text box) that holds the focus swallows the clicker's keys. After two minutes
// without input anywhere in the app, take the focus back to the panel itself so the clicker works again.
const IDLE_MS = 2 * 60_000;
const ACTIVITY = ['pointerdown', 'keydown', 'wheel', 'touchstart'];
let lastInput = Date.now();
// It is also screen time for the break reminders (the usage timers' heartbeat).
export const markActive = () => ((lastInput = Date.now()), activityBeat.poke());
// Input inside a canvas page counts too; cross-origin pages (url items) can't be watched and only count clicks into them.
export function watchFrame(el) {
  el.addEventListener('load', () => {
    try {
      for (const ev of ACTIVITY) el.contentWindow.addEventListener(ev, markActive, { capture: true, passive: true });
    } catch {}
  });
}
// (A canvas page in its own origin tells the panel about its input itself: canvas.js.)
export const focusSink = h('div', { tabindex: '-1', 'aria-hidden': 'true', style: 'position:fixed;width:0;height:0;outline:none' });

/** Boot (app.js): watch the window's input, and take the focus back when idle. */
export function watchIdle() {
  for (const ev of ACTIVITY) window.addEventListener(ev, markActive, { capture: true, passive: true });
  window.addEventListener('blur', () => document.activeElement?.tagName === 'IFRAME' && markActive());
  document.body.append(focusSink);
  setInterval(() => {
    // hasFocus() is also true while a canvas page has the focus; false means another app does, so leave it alone.
    if (Date.now() - lastInput < IDLE_MS || voice.state === 'rec' || !document.hasFocus()) return;
    const el = document.activeElement;
    if (el === focusSink || isKeyCaptured(el)) return;
    if (el && el !== document.body) el.blur();
    focusSink.focus({ preventScroll: true });
  }, 5000);
}
