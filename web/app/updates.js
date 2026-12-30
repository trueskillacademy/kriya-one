// Background updates: what the assistant said on its own (a worker finished, a handoff came in). The pill that counts
// them, playing and dismissing them, auto-play (in focus, or always), and telling the server whether this tab is in view.
import { chime } from '/ui/cue.js';
import { isDesk } from '/ui/desk.js';
import { clickerPins, onClickerPins, refreshHostClicker } from '/ui/clicker.js';
import { onScreen, onShownChange } from '/ui/onscreen.js';
import { icon } from '/ui/icons.js';
import { keyed, sync } from '/ui/kit/live.js';
import { pointApi } from '/ui/review.js';
import { updatesText } from '/ui/speakrule.js';
import { isSpeaking, onSpeaking, onVoice, speak, speakBlocked, voice, whenQuiet } from '/ui/voice.js';
import { focusSpeaks } from '/ui/voicefocus.js';
import { api, ORIGIN } from '/ui/app/api.js';
import { lastSent, sendPending } from '/ui/app/cues.js';
import { h, toast } from '/ui/app/dom.js';
import { invalidate, registerPainter, toastLater } from '/ui/app/render.js';
import { S } from '/ui/app/state.js';

// ---------------- background updates ----------------

// What the assistant said on its own after the conversation window (a worker finished, a handoff came in): not read
// aloud by itself. The pill in the chat bar counts them; ▶ plays them in order, ✕ dismisses them (on every device).
export const $updates = document.getElementById('updates-pill');
function renderUpdates() {
  const n = S.updates.length;
  $updates.hidden = !n;
  if (!n) return;
  const last = S.updates.at(-1);
  $updates.title = S.updates.map((u) => `${u.source}: ${u.text}`).join('\n');
  // Patched, not rebuilt (web/kit/live.js): the two buttons stay the same nodes while the count changes, so a focus
  // or a press on one of them isn't lost to an update arriving.
  keyed($updates, [
    { key: 'play', make: () => h('button', { class: 'ghost small play', title: `${last.source}. Play: ${updatesText(S.updates)}`, onclick: playUpdates }, icon('play'), h('span', { class: 'n' }, n === 1 ? '1 update' : `${n} updates`)) },
    { key: 'dismiss', make: () => h('button', { class: 'ghost small icon-btn', title: 'Dismiss', 'aria-label': 'Dismiss the updates', onclick: () => ackUpdates(false) }, icon('x')) },
  ], { key: (p) => p.key, create: (p) => p.make(), update: (el, p) => sync(el, p.make()) });
}
registerPainter('updates', renderUpdates);

// A burst of update events is one fetch in flight and at most one more after it, not one each.
let updatesLoading = null;
let updatesAgain = null; // null, or whether the next fetch announces
export function loadUpdates(announce) {
  if (updatesLoading) {
    updatesAgain = (updatesAgain ?? false) || announce;
    return updatesLoading;
  }
  return (updatesLoading = (async () => {
    try {
      const before = new Set(S.updates.map((u) => u.id));
      // A browser hand-off's update is the phone's notification: here the live view's banner and the chat line show it
      // (web/browserhandoff.js, 0.4.10 W3), so no toast, pill or reading aloud for it. It ends by itself on hand-back.
      S.updates = (await api('/api/voice/updates').catch(() => ({ updates: S.updates }))).updates.filter((u) => u.kind !== 'handoff');
      invalidate('updates');
      const fresh = S.updates.filter((u) => !before.has(u.id) && !u.stale);
      if (announce && fresh.length) {
        toastLater(`${fresh.at(-1).title}: ${fresh.at(-1).text}`, 6000);
        scheduleAuto();
      }
    } finally {
      updatesLoading = null;
    }
    if (updatesAgain !== null) {
      const a = updatesAgain;
      updatesAgain = null;
      await loadUpdates(a);
    }
  })());
}

function ackUpdates(played, ids = S.updates.map((u) => u.id)) {
  S.updates = S.updates.filter((u) => !ids.includes(u.id));
  renderUpdates();
  return api('/api/voice/updates/ack', { ids, played }).catch(() => {});
}

// Auto-play: while this window is visible, in focus and online, a new update is read aloud right away, and the ones
// waiting when it comes back into focus are read in order (a chime before each), each acked as played (gone on every
// device, the phone's notifications too). Hidden, unfocused or offline: they wait in the pill. Embedded in the launchpad,
// the selected agent's iframe holds the focus (the launchpad keeps giving it back), so hasFocus() is true there too and
// false in the other agents' hidden panels. A server claim keeps two focused panels from both reading the same one.
// Stale ones (older than 6 hours when listed) only wait in the pill, as in the Android app.
const ALOUD_KEY = 'upa.updatesAloud';
export let aloudOn = true;
try {
  aloudOn = localStorage.getItem(ALOUD_KEY) !== '0';
} catch {}
// "Auto-play spoken updates": the same, in focus or not, for as long as the panel is open and not paused (desk.pause),
// and after a take the ones it interrupted go on. On by default on the UPA Desk (its Electron shell allows autoplay),
// off elsewhere; remembered per browser.
const AUTO_KEY = 'upa.autoPlayUpdates';
export let autoOn = isDesk();
try {
  const v = localStorage.getItem(AUTO_KEY);
  if (v !== null) autoOn = v === '1';
} catch {}
const AUTO_IDLE_MS = 1500; // quiet this long (no recording, typing or audio) before auto-play starts
const AUTO_RETRY_MS = 5000; // another device was reading updates: try again this often
const CLAIM_RENEW_MS = 10_000; // renew the claim on the updates being read this often (it lapses after 30 s)
let autoT = null;
let autoRunning = false;
let autoBusyAt = 0; // when something last kept auto-play waiting
let autoBlocked = false; // the browser wouldn't play audio before a gesture: waiting for one

export function setAloud(on) {
  aloudOn = on;
  try {
    localStorage.setItem(ALOUD_KEY, on ? '1' : '0');
  } catch {}
  toast(on ? 'Updates are read aloud while this window is in focus' : 'Updates wait in the pill', 2200);
  if (on) scheduleAuto();
}

export function setAutoOn(on) {
  autoOn = on;
  try {
    localStorage.setItem(AUTO_KEY, on ? '1' : '0');
  } catch {}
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

export function scheduleAuto(ms = 0) {
  clearTimeout(autoT);
  autoT = setTimeout(autoPlay, ms);
}
/** desk.pause (voice-ui.js): the run that was about to start doesn't. */
export const cancelAuto = () => clearTimeout(autoT);

async function autoPlay() {
  autoT = null;
  if (autoRunning || autoBlocked || !autoAllowed() || !S.updates.some((u) => !u.stale)) return;
  // Don't interrupt: wait until the user has stopped talking or typing and nothing has played for a moment.
  if (autoBusy()) {
    autoBusyAt = Date.now();
    return scheduleAuto(500);
  }
  const wait = autoBusyAt + AUTO_IDLE_MS - Date.now();
  if (wait > 0) return scheduleAuto(wait);
  autoRunning = true;
  let mine = [];
  let stopped = false;
  let renew = null;
  const played = [];
  // Barge-in: talking (or anything else that stops the audio, or a pause) ends the run; the rest stay pending.
  const goOn = () => voice.state === 'idle' && !pointApi.active() && autoAllowed();
  try {
    // One device at a time: while another panel or the phone reads updates, this one waits (busy) and tries again.
    const claim = await api('/api/voice/updates/claim', { ids: S.updates.filter((u) => !u.stale).map((u) => u.id), client: ORIGIN, exclusive: true });
    mine = claim.ids ?? [];
    if (claim.busy) scheduleAuto(AUTO_RETRY_MS);
    if (!mine.length) return;
    // The claim lapses after 30 s unless renewed (a tab that dies mid-read lets the others go on): renew it while
    // these play.
    renew = setInterval(() => {
      const left = mine.filter((id) => !played.includes(id));
      if (left.length) api('/api/voice/updates/claim', { ids: left, client: ORIGIN }).catch(() => {});
    }, CLAIM_RENEW_MS);
    for (const id of mine) {
      const u = S.updates.find((x) => x.id === id);
      if (!u) continue; // dismissed or played elsewhere meanwhile
      if (!goOn()) {
        stopped = true;
        break;
      }
      await whenQuiet(); // a line that came in meanwhile (a reply, "Approval needed") ends before the chime
      if (!goOn()) {
        stopped = true;
        break;
      }
      await chime();
      if (!goOn() || !(await speak(u.text))) {
        stopped = true;
        if (speakBlocked()) waitForGesture();
        break;
      }
      played.push(id);
      void ackUpdates(true, [id]);
    }
  } catch {
    stopped = true;
  } finally {
    clearInterval(renew);
    autoRunning = false;
    const left = mine.filter((id) => !played.includes(id));
    if (left.length) api('/api/voice/updates/claim', { ids: left, client: ORIGIN, release: true }).catch(() => {});
    // Updates that came in while these played are next.
    if (!stopped && mine.length) scheduleAuto();
  }
}

// A browser that blocks audio until the user has interacted with the page (not the desk's shell): say so once, and
// play the waiting updates on the first tap or key.
function waitForGesture() {
  if (autoBlocked) return;
  autoBlocked = true;
  toast('This browser plays audio only after a tap: tap or press a key to hear the updates', 6000);
  const go = () => {
    for (const ev of ['pointerdown', 'keydown']) window.removeEventListener(ev, go, true);
    autoBlocked = false;
    scheduleAuto(AUTO_IDLE_MS);
  };
  for (const ev of ['pointerdown', 'keydown']) window.addEventListener(ev, go, true);
}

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
  void ackUpdates(true);
  if (text) void speak(text);
}

/** Boot (app.js): follow the voice (auto-play waits its turn) and the window's focus. */
export function wireUpdates() {
  onVoice((v) => {
    if (v.state !== 'idle') autoBusyAt = Date.now();
    // In the auto-play mode, what a take interrupted goes on after the turn.
    else if (autoOn && S.updates.length && !autoT && !autoRunning) scheduleAuto();
  });
  onSpeaking((on) => !on && (autoBusyAt = Date.now()));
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
