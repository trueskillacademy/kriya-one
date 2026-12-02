// The usage timers in the top bar ("Today 1h 42m · Now 18m") and the break nudge: the server's activity ledger, and
// the heartbeat every input in this panel gives it. (The timers' click opens Settings: settings-menu.js.)
import { createBeat, nudgeFor, nudgeSpoken, nudgeText, timersView } from '/ui/activity.js';
import { onScreen } from '/ui/onscreen.js';
import { speak } from '/ui/voice.js';
import { api } from '/ui/app/api.js';
import { h, toast } from '/ui/app/dom.js';
import { S } from '/ui/app/state.js';

// ---------------- usage timers (break reminders, item 71) ----------------
// "Today 1h 42m · Now 18m" at the right end of the top bar (instead of the clock in the compact bar, next to it
// otherwise): the user's active time in Kriya today and in the current session, from the server's ledger
// (server/activity.ts; every panel, device and the agent's own events add to it). Any input in this panel is a
// heartbeat (at most one every 15 s); the session goes amber, then red ("time for a break") with an optional nudge.

export const $timers = document.getElementById('timers');
export let activity = null; // the server's view: GET / POST /api/activity
let nudgedFor = null; // the session (its start) already nudged, so a reload doesn't nudge it again
try {
  nudgedFor = Number(localStorage.getItem('upa.nudgedFor')) || null;
} catch {}

function renderTimers() {
  const t = timersView(activity);
  $timers.hidden = !t;
  if (!t) return;
  $timers.title = `${t.title} · click for the break reminder settings`;
  $timers.setAttribute('aria-label', `${t.aria}. Break reminder settings`);
  const part = (cls, k, v) => h('span', { class: `tm ${cls}${v.level ? ` ${v.level}` : ''}${v.onBreak ? ' break' : ''}` }, h('span', { class: 'k' }, k), h('b', {}, v.text));
  $timers.replaceChildren(part('today', 'Today', t.today), h('span', { class: 'sep', 'aria-hidden': 'true' }, '·'), part('now', 'Now', t.now));
}

export function gotActivity(v) {
  if (!v || typeof v.todayMs !== 'number') return;
  activity = v;
  renderTimers();
  const n = nudgeFor(v, nudgedFor);
  if (n === null || !onScreen()) return;
  nudgedFor = n;
  try {
    localStorage.setItem('upa.nudgedFor', String(n));
  } catch {}
  toast(nudgeText(v), 9000);
  // A sound only when spoken replies are on, and only if the user asked for it (Settings → Break reminders).
  if (v.settings?.nudgeVoice && S.speakOn && !S.deskPaused) void speak(nudgeSpoken(v));
}
// Until the first answer, a failed look is tried again soon (not only at the next 30 s poll).
const fetchActivity = () => api('/api/activity').then(gotActivity, () => !activity && setTimeout(fetchActivity, 3000));
export const activityBeat = createBeat(() => api('/api/activity', {}).then(gotActivity, () => {}));

/** Boot (app.js): the first look, and again now and then. */
export function startTimers() {
  // Others (the phone, the TV, the agent's own events) add to the same day: look again now and then while in view.
  setInterval(() => document.visibilityState === 'visible' && fetchActivity(), 30_000);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && fetchActivity());
  void fetchActivity();
}
