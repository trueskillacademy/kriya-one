// Background updates: what the assistant said on its own (a worker finished, a handoff came in). The pill that counts
// them, playing and dismissing them, auto-play (in focus, or always), and telling the server whether this tab is in view.
import { chime } from '/ui/cue.js';
import { clickerPins, onClickerPins, refreshHostClicker } from '/ui/clicker.js';
import { onScreen, onShownChange } from '/ui/onscreen.js';
import { pointApi } from '/ui/review.js';
import { updatesText } from '/ui/speakrule.js';
import { isSpeaking, onSpeaking, onVoice, speak, speakBlocked, voice, whenQuiet } from '/ui/voice.js';
import { focusSpeaks } from '/ui/voicefocus.js';
import { aloudOn, autoOn, createUpdates, saveAloud, saveAuto } from '/ui/voiceupdates.js';
import { drawPill } from '/ui/voiceupdatespill.js';
import { api, ORIGIN } from '/ui/app/api.js';
import { lastSent, sendPending } from '/ui/app/cues.js';
import { toast } from '/ui/app/dom.js';
import { invalidate, registerPainter, toastLater } from '/ui/app/render.js';
import { S } from '/ui/app/state.js';

// ---------------- background updates ----------------

// What the assistant said on its own after the conversation window (a worker finished, a handoff came in): not read
// aloud by itself. The pill in the chat bar counts them; ▶ plays them in order, ✕ dismisses them (on every device).
export const $updates = document.getElementById('updates-pill');
const renderUpdates = () => drawPill($updates, S.updates, { play: playUpdates, dismiss: () => U.ack(false) });
registerPainter('updates', renderUpdates);

// Auto-play (web/voiceupdates.js): while this window is visible, in focus and online, a new update is read aloud right
// away, and the ones waiting when it comes back into focus are read in order. Hidden, unfocused or offline: they wait in
// the pill. Embedded in the launchpad, the selected agent's iframe holds the focus (the launchpad keeps giving it back), so
// hasFocus() is true there too and false in the other agents' hidden panels.
export { aloudOn, autoOn };

export function setAloud(on) {
  saveAloud(on);
  toast(on ? 'Updates are read aloud while this window is in focus' : 'Updates wait in the pill', 2200);
  if (on) scheduleAuto();
}

export function setAutoOn(on) {
  saveAuto(on);
  toast(on ? 'Spoken updates play as they arrive' : aloudOn ? 'Updates are read aloud only while this window is in focus' : 'Updates wait in the pill', 2200);
  if (on) scheduleAuto();
}

const inFocus = () => document.visibilityState === 'visible' && document.hasFocus() && navigator.onLine !== false;
/** Auto-play may run now (busy or not): spoken replies on, not paused, and the auto-play mode or the focus allow it. */
const autoAllowed = () => S.speakOn && !S.deskPaused && navigator.onLine !== false && focusSpeaks() && (autoOn || (aloudOn && inFocus()));
function composing() {
  const el = document.activeElement;
  return !!el?.matches?.('input, textarea, [contenteditable="true"]') && !!String(el.value ?? el.textContent ?? '').trim();
}
// A hands-free turn from this tab is on its way (sent, or the assistant working on it within the conversation window):
// its reply comes first.
const replyComing = () => sendPending() || (S.voiceTurn && S.master?.status === 'working' && Date.now() - lastSent < (S.config.replyWindow ?? 60) * 1000);
const autoBusy = () => voice.state !== 'idle' || isSpeaking() || composing() || pointApi.active() || replyComing();

const U = createUpdates({
  api, client: ORIGIN,
  get: () => S.updates,
  set: (list) => (S.updates = list),
  changed: (now) => (now ? renderUpdates() : invalidate('updates')),
  fresh: (list) => toastLater(`${list.at(-1).title}: ${list.at(-1).text}`, 6000),
  allowed: autoAllowed,
  busy: autoBusy,
  goOn: () => voice.state === 'idle' && !pointApi.active(),
  whenQuiet, chime, speak: (text) => speak(text), blocked: speakBlocked, toast,
});
export const loadUpdates = U.load;
export const scheduleAuto = U.schedule;
/** desk.pause (voice-ui.js): the run that was about to start doesn't. */
export const cancelAuto = U.cancel;

// Coming back into focus (or online) with updates waiting plays them. Focus moving into a canvas page and back isn't a
// return: hasFocus() stays true. The poll catches changes that fire no event while a canvas iframe (or a framed Kriya
// panel) holds the focus; no poll runs otherwise.
let hadFocus = false;
let focusPollT = null;
function syncFocusPoll() {
  const need = !document.hidden && (window.top !== window || document.activeElement?.tagName === 'IFRAME');
  if (need && !focusPollT) focusPollT = setInterval(focusChanged, 1000);
  else if (!need && focusPollT) {
    clearInterval(focusPollT);
    focusPollT = null;
  }
}
function focusChanged() {
  const now = inFocus();
  if (now && !hadFocus) scheduleAuto();
  hadFocus = now;
  reportActive();
  syncFocusPoll();
}

// Tell the server when this tab comes into view, goes out of it or gets the focus: a result the user waits for whose
// tab is gone (reloaded, closed) is read in the tab they used last, one that is in view (inbox.ts successor), and a
// Kriya Host clicker's press goes to the tab the user is at (inbox.ts foremostPanel). In view means on screen: a panel
// the launchpad keeps mounted but hidden (a display:none iframe) still says visibilityState 'visible', and drops the
// presses sent to it (web/clicker.js fromBridge), so as 'visible' it took them from the tab on screen once its stream
// (re)connected later, as after a server restart (R15, 0.4.9). clickers: the machines whose Kriya Host clicker this
// browser chose to get (web/clicker.js clickerPins, R20).
let reported = '';
export function reportActive(force = false) {
  const visible = onScreen();
  const st = { visible, focused: visible && document.hasFocus(), clickers: clickerPins() };
  const key = JSON.stringify(st);
  if (key === reported && !force) return null;
  reported = key;
  return api('/api/panel/active', st).catch(() => (reported = ''));
}

export function playUpdates() {
  const text = updatesText(S.updates);
  void U.ack(true);
  if (text) void speak(text);
}

/** Boot (app.js): follow the voice (auto-play waits its turn) and the window's focus. */
export function wireUpdates() {
  onVoice((v) => {
    if (v.state !== 'idle') U.busyNow();
    // In the auto-play mode, what a take interrupted goes on after the turn.
    else U.goOn();
  });
  onSpeaking((on) => !on && U.busyNow());
  for (const ev of ['focus', 'blur', 'offline']) window.addEventListener(ev, () => setTimeout(() => (focusChanged(), syncFocusPoll()), 0));
  for (const ev of ['focusin', 'focusout']) document.addEventListener(ev, () => setTimeout(syncFocusPoll, 0));
  // Back online: what came in meanwhile first (the live stream may still be reconnecting).
  window.addEventListener('online', () => loadUpdates(false).finally(focusChanged));
  document.addEventListener('visibilitychange', () => (focusChanged(), syncFocusPoll()));
  onShownChange(() => reportActive()); // the launchpad showed or hid this panel
  // This browser chose (or stopped choosing) a machine's clicker: the server hears it, then Settings → Clicker shows
  // where that machine's presses go now.
  onClickerPins(() => void reportActive(true)?.then(() => refreshHostClicker()));
  syncFocusPoll();
}
