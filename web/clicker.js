// Hands-free with a wireless presenter. A presenter is a keyboard (and sometimes an air mouse) with a few buttons.
// What each button does comes from the mapping (web/clicker-map.js), learned per browser in Settings → Clicker. The
// default mapping is a common USB presentation clicker:
//   presentation button   one press (Tab): talk to the assistant; press again to send
//                         double press (Tab+Tab, Tab+Enter or a lone Enter): answer the item on screen; press again
//                         to send. With an approval pending, "approve …" approves (the rest is the comment) and
//                         anything else requests those changes. Otherwise it's a note about the item.
//   ▲ PageUp / ▼ PageDown previous / next canvas tab · while listening, ▼ cancels · in review mode they scroll the
//                         reviewed page instead (handlers.scroll; app.js reviewScroll), never switching items
//   hold ▲ (F5 / Esc)     say the last spoken reply again (or stop speaking)
//   hold ▼ (. / b)        cancel: the recording, the speech, then the assistant's current turn
//                         A presenter that sends ▼ / ▲ (or a learned → / ←) itself while held gets the same holds
//                         (clicker-map.js IMPLIED_HOLDS): any next / prev button without a long press of its own.
//   F8                    talk to the assistant, from anywhere
//   volume + / −          the open music player's volume, 10% a press (handlers.volume; clickervolume.js) · in
//                         review mode a page of scrolling instead
// Non-text clicker keys (PageUp, PageDown, F5, learned F-keys) act even while a text box has the focus; letters, Tab and
// Enter only when no box with text in it has the focus. Tab, Enter and Esc keep their keyboard meaning
// until this browser has seen a clicker-only key (▲ ▼, hold ▲/▼). Settings → Clicker → Playground (or the ⚙ menu) shows
// what each button does without running it.
// In point mode (Point & say, web/review.js) talk speaks a note for the active pin, and answer sends the review.
// Review mode (the item full screen) has its own layer on top of the global one (clicker-map.js layered): by default a
// double or long press of ▲ / ▼ scrolls half a page there (handlers.scroll(d, 0.5)); a single press is as above.
// Every scroll action goes through handlers.scroll (app.js reviewScroll): a canvas page, the phone's live view
// (web/phonekeys.js) or the live browser view's remote page (web/browserscroll.js) scrolls by the same map.
// The map is kept in this browser.

import { ACTION_IDS, boundKeys, cancelHintText, createGestures, layered, loadBindings, matchKey, matchMouse, resetBindings, saveBindings, SHARED_KEYS } from './clicker-map.js';
import { exitKeyCapture, keyCaptured } from './keycapture.js';
import { onScreen, panelShown } from './onscreen.js';
import { chatClickerScrollDir } from './panefs.js';
import { isSpeaking, notePress, stopListening, stopSpeaking, voice } from './voice.js';
import { panelFetch, trusted } from './panelauth.js';
import { CANVAS_ACTIONS, canvasFrameOf, canvasKeys, cleanKeyMsg, createRate, focusedCanvasFrame } from './canvaskeys.js';

const SEEN_KEY = 'upa.clicker.seen';
const PTT_MS = 700; // talk held this long after the recording started: letting go sends (push to talk)

let seen = false;
let swallowEnter = 0;
let handlers = null;
let bindings = loadBindings(storage());
const where = 'browser';
let capture = null; // the learn screen: gets every key and mouse press instead
let lastSeen = 0; // when a clicker button last did something (the learn screen's "seen" status)
let ptt = null; // { id, at } talk started by a button that is still held
// A key a canvas page handed over (web/canvaskeys.js) taints what fires until then (its double / long press too): only
// CANVAS_ACTIONS run.
let canvasUntil = 0;
const CANVAS_TAINT_MS = 1200;
const statusListeners = new Set();

function storage() {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

function typingField() {
  const a = document.activeElement;
  if (!a) return false;
  return a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable || (a.tagName === 'INPUT' && !['button', 'checkbox', 'radio', 'submit'].includes(a.type));
}

function markSeen(note = true) {
  lastSeen = Date.now();
  statusListeners.forEach((f) => f());
  if (seen) return;
  seen = true;
  try {
    localStorage.setItem(SEEN_KEY, '1');
  } catch {}
  announceCanvasKeys(); // Tab / Enter / Esc are the clicker's in canvas pages now too
  if (note) handlers.toast('Clicker: press to talk · double-press to answer what\'s on screen · ▲▼ switch tabs · hold ▼ to cancel');
}

function press(double) {
  if (voice.state === 'rec') return void stopListening(true);
  if (voice.state !== 'idle') return;
  if (double) handlers.talkToItem();
  else handlers.talkToAssistant();
}

/** One clicker action: 'press' | 'double' | 'prev' | 'next' | 'hold-up' | 'hold-down'. Also used by the on-screen pad. */
export function clickerAction(a) {
  if (a === 'press' || a === 'double') return press(a === 'double');
  if (a === 'hold-down' || (a === 'next' && voice.state !== 'idle')) {
    if (voice.state !== 'idle') return void stopListening(false);
    return handlers.cancel();
  }
  if (voice.state !== 'idle' && a === 'prev') return; // ▲ must not switch tabs mid-sentence
  if (a === 'prev' || a === 'next') {
    const d = a === 'prev' ? -1 : 1;
    return handlers.reviewing?.() && handlers.scroll ? handlers.scroll(d) : handlers.step(d);
  }
  if (a === 'hold-up') return handlers.repeat();
}

const LEGACY = { prev: 'prev', next: 'next', repeat: 'hold-up', cancel: 'hold-down' };
const HALF = { 'scroll-down': 1, 'scroll-up': -1 };
const PAGE = { 'page-down': 1, 'page-up': -1 };
const VOLUME = { 'volume-up': 1, 'volume-down': -1 };
const AUTOMATION = { 'automation-a': 'a', 'automation-b': 'b', 'automation-c': 'c' };

/** "Run automation A/B/C": the automation set to that button runs (server/automations.ts runButton). */
async function runAutomation(slot) {
  try {
    const r = await fetch('/api/automations/button', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slot }) });
    const j = await r.json().catch(() => ({}));
    handlers?.toast(r.ok ? `${j.name}: ${j.status === 'busy' ? 'still running' : 'started'}` : (j.error ?? `automation ${slot.toUpperCase()}: HTTP ${r.status}`));
  } catch (e) {
    handlers?.toast(`automation ${slot.toUpperCase()}: ${e.message}`);
  }
}

/** The bindings that apply now: the review layer on top of the global one while an item is reviewed. */
const active = () => layered(bindings, !!handlers?.reviewing?.());

/** Run a mapped action. held: the button is still down (talk then sends when it's let go, after PTT_MS). */
function run(action, info = {}) {
  // A key from a canvas page (its script could have sent it): nothing that decides or sends without the user.
  if (info.canvas && (handlers.dictating?.() || !CANVAS_ACTIONS.has(action))) return void handlers.toast?.('That clicker button works only with the focus on the panel: click outside the canvas page first');
  if (info.canvas && action === 'answer' && voice.state === 'idle' && handlers.point?.active() && handlers.point.hasPins()) return void handlers.toast?.('Send the review with the focus on the panel: click outside the canvas page first');
  // Secure dictation's dialog has the clicker while it is open (web/dictate.js): its own talk / enter / again / cancel.
  if (handlers.dictating?.() && handlers.dictateAction?.(action)) return;
  if (action === 'dictate-secret') return handlers.dictate?.();
  if (action === 'talk' || action === 'answer') {
    const before = voice.state;
    const pointing = handlers.point?.active();
    if (action === 'answer' && pointing && before === 'idle' && handlers.point.hasPins()) return handlers.point.send();
    if (action === 'talk' && pointing && before === 'idle') handlers.point.talk();
    else press(action === 'answer');
    if (info.held && before === 'idle') ptt = { id: info.id, at: Date.now() };
    return;
  }
  if (LEGACY[action]) return clickerAction(LEGACY[action]);
  if (action === 'point') return handlers.point?.toggle(info);
  if (action === 'pin') return handlers.point?.pin();
  if (action === 'review') return handlers.point?.send();
  if (action === 'undo') return handlers.point?.undo();
  if (action === 'reviewmode') return handlers.reviewMode?.();
  if (action === 'chat-fullscreen') return handlers.chatFs?.();
  if (action === 'canvas-fullscreen') return handlers.canvasFs?.();
  if (HALF[action]) return handlers.scroll?.(HALF[action], 0.5);
  if (PAGE[action]) return handlers.scroll?.(PAGE[action]);
  if (VOLUME[action]) return handlers.volume?.(VOLUME[action]);
  if (AUTOMATION[action]) return void runAutomation(AUTOMATION[action]);
  if (voice.state !== 'idle') return; // these don't cut into a take
  if (action === 'approve') return handlers.approve?.();
  if (action === 'changes') return handlers.changes?.();
  if (action === 'play-updates') return handlers.playUpdates?.();
}

const gestures = createGestures({
  fire: (action, info) => {
    if (info.gesture === 'double') swallowEnter = Date.now() + 450;
    run(action, Date.now() < canvasUntil ? { ...info, canvas: true } : info);
  },
});

/** The main action of a matched input (what a single press does, else its double or long press). */
const primary = (m) => m.set.press ?? m.set.double ?? m.set.long;

function released(id) {
  gestures.up(id);
  if (ptt && ptt.id === id) {
    const p = ptt;
    ptt = null;
    if (voice.state === 'rec' && Date.now() - p.at >= PTT_MS) void stopListening(true);
  }
  handlers.point?.released(id);
}

/** A key of this page's own keyboard that the page wants itself while a take is on (OSVOICE1, the OS view: Enter in its message box, Esc). */
const kept = (e) => !e.fromBridge && !e.fromCanvas && voice.state !== 'idle' && !!handlers?.keeps?.(e);

/**
 * Esc (no Ctrl / Alt / Meta) while a take is recorded or finishing: stop it and drop it, nothing sent (N1). Whatever
 * started it (F8, the composer's mic, the clicker) and whatever has the focus. True when it did.
 */
function escCancel(e) {
  if (e.type !== 'keydown' || e.key !== 'Escape' || e.altKey || e.ctrlKey || e.metaKey || voice.state === 'idle' || capture || !panelShown() || keyCaptured(e.target) || kept(e)) return false;
  e.preventDefault();
  e.stopPropagation();
  if (!e.repeat) void stopListening(false);
  return true;
}

/** The overlay's cancel line for the current map (clicker-map.js cancelHintText). */
export const cancelHint = () => cancelHintText(bindings);

function onKey(e) {
  // A panel the launchpad keeps mounted but hidden (another agent is on screen) ignores every key: item 54.
  if (!panelShown()) return;
  if (capture) return capture(e);
  // NAT-CHATFS1: while chat full-screen is ON, remap clicker LEFT/RIGHT to scroll chat UP/DOWN
  // (leaving UP/DOWN mapped to their usual action).
  const chatDir = chatClickerScrollDir(e, {
    chatFullscreen: !!handlers?.chatFullscreen?.(),
    voiceIdle: voice.state === 'idle',
    typing: typingField(),
    capturing: false,
    dictating: !!handlers?.dictating?.(),
  });
  if (chatDir !== 0 && !(!e.fromBridge && !e.fromCanvas && keyCaptured(e.target))) {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'keydown') {
      if (e.fromBridge) markSeen(false);
      handlers.chatScroll?.(chatDir, { instant: !!e.repeat });
    }
    return;
  }
  if (e.type === 'keyup') {
    const m = matchKey(active(), e);
    if (m) released(m.id);
    return;
  }
  // Key-capturing surfaces (Terminal, Agent console, VS Code, [data-kriya-keys="capture"]) own every key: never blur
  // xterm's empty helper textarea, intercept Tab / Enter / PageUp / PageDown / F8, or mark a clicker seen from them.
  if (!e.fromBridge && !e.fromCanvas && keyCaptured(e.target)) return;
  if (kept(e)) return;
  const k = e.key;
  if (escCancel(e)) return;
  const m = matchKey(active(), e);
  if (!m) return;
  const a = primary(m);
  if (e.fromCanvas) canvasUntil = Date.now() + CANVAS_TAINT_MS;
  // Bound to work from anywhere (F8 by default): talk / send, ignoring focus and the seen state.
  if (m.global) {
    e.preventDefault();
    if (e.repeat) return;
    if (a === 'talk' && !handlers.dictating?.()) {
      if (voice.state === 'rec') void stopListening(true);
      else if (voice.state === 'idle') handlers.talkToAssistant();
      return;
    }
    return void run(a, { id: m.id, canvas: Date.now() < canvasUntil });
  }
  const talky = a === 'talk' || a === 'answer';
  // While listening, talk / answer send and ▼ cancels wherever focus is.
  if (voice.state === 'rec' && (talky || a === 'next')) {
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    swallowEnter = Date.now() + 450;
    return void stopListening(a !== 'next');
  }
  const shared = SHARED_KEYS.has(k);
  const clickerOnly = !shared;
  // Keys from the TV's clicker bridge come only from the presenter (it holds the device exclusively): no keyboard
  // meaning to keep, whatever has the focus.
  if (!e.fromBridge) {
    // NAT-CHATFS1: Esc exits chat/canvas full screen first whenever pane full screen is active, even after a clicker key (PageUp/PageDown) was seen.
    if (k === 'Escape' && !e.altKey && !e.ctrlKey && !e.metaKey && (handlers?.paneFullscreen?.() || handlers?.chatFullscreen?.())) return;
    // Esc silences a spoken reply for anyone; otherwise shared keys keep their usual meaning (Esc closes things, Tab
    // moves the focus) for keyboard users who never touched a clicker.
    if (k === 'Escape' && !seen && isSpeaking()) return void stopSpeaking();
    if (shared && !seen) return;
    if (typingField()) {
      // A clicker press is never swallowed by a text box: non-text clicker keys (PageUp / PageDown / F5, a learned
      // F9 …) act even while a box has the focus and text in it, and the box keeps its text and focus. Letters and
      // "." (hold ▼ sends "b" / ".") type in the box. Tab / Enter act from an empty box (which lets go of the focus,
      // so a stray click into a box doesn't leave the clicker dead) and keep their meaning in a box with text.
      const el = document.activeElement;
      const empty = 'value' in el && !el.value;
      const nonText = clickerOnly && k.length > 1;
      if (!nonText) {
        if (!empty || !(seen && (k === 'Tab' || k === 'Enter'))) return;
        el.blur();
      }
    }
  }
  if (k === 'Enter' && !e.fromBridge) {
    // Enter on a focused button keeps its meaning unless it's the second half of a double press.
    const tag = document.activeElement?.tagName;
    if (Date.now() < swallowEnter) return void e.preventDefault();
    if (!gestures.waiting && (tag === 'BUTTON' || tag === 'A')) return;
  }
  e.preventDefault();
  e.stopPropagation();
  if (e.repeat) return;
  if (clickerOnly || e.fromBridge) markSeen();
  else lastSeen = Date.now();
  gestures.down(m, e.canUp !== false);
}

function onMouse(e) {
  if (!panelShown()) return;
  if (capture) return capture(e);
  if (e.button === 0) return;
  const m = matchMouse(active(), e.button);
  if (!m) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.type === 'mouseup') return released(m.id);
  markSeen(false);
  gestures.down(m, true);
}

/**
 * Wire the clicker. h = { talkToAssistant, talkToItem, step, repeat, cancel, toast, point?, reviewMode?, reviewing?,
 * scroll?, approve?, changes?, playUpdates?, volume?, dictate?, dictating?, dictateAction? } (while reviewing() is true, ▲ ▼ call scroll(-1 | 1) instead of
 * step; approve / changes decide the approval on screen, changes with a spoken comment; volume(1 | -1) moves the music
 * player's volume; keeps(e): a key the page handles itself while a take is on).
 */
export function initClicker(h) {
  handlers = h;
  thisTab = typeof h.tab === 'string' ? h.tab : '';
  try {
    seen = localStorage.getItem(SEEN_KEY) === '1';
  } catch {}
  // Real keys and buttons only: a canvas page's script dispatching events into this page presses nothing (panelauth.js).
  // localDup: a key a non-seizing Kriya Host clicker sends too (Windows) acts from the bridge only.
  // Esc while listening stops and discards the take first (0.4.5 N1), even where a non-seizing host clicker's localDup
  // would hand Esc to the bridge: the keyboard's Esc is always the user's.
  window.addEventListener('keydown', (e) => trusted(e) && (escCancel(e) || (!localDup(e) && onKey(e))), true);
  window.addEventListener('keyup', (e) => trusted(e) && !localDup(e) && onKey(e), true);
  window.addEventListener('mousedown', (e) => trusted(e) && onMouse(e), true);
  window.addEventListener('mouseup', (e) => trusted(e) && onMouse(e), true);
  // A bound right button mustn't open the context menu.
  window.addEventListener('contextmenu', (e) => (capture || matchMouse(active(), 2)) && e.preventDefault(), true);
  window.addEventListener('auxclick', (e) => e.button !== 0 && matchMouse(active(), e.button) && e.preventDefault(), true);
  // Inside the launchpad a presenter key can land in the launchpad's page; it hands the key over as a message
  // (newer launchpads also hand over the release, so long presses work there too).
  window.addEventListener('message', (e) => {
    if (e.source !== window.parent || window.parent === window || e.data?.type !== 'upa:key' || typeof e.data.key !== 'string') return;
    const d = e.data;
    const canUp = d.canUp === true;
    onKey({ type: d.up ? 'keyup' : 'keydown', key: d.key, code: typeof d.code === 'string' ? d.code : '', repeat: !!d.repeat, shiftKey: !!d.shiftKey, altKey: false, ctrlKey: false, metaKey: false, canUp, preventDefault() {}, stopPropagation() {} });
  });
  // A canvas page with the focus hands over the clicker's keys (web/canvaskeys.js, web/bridge.js): only from the panel's
  // own canvas frame that has the focus, rate-limited, and run as a canvas key (run(): CANVAS_ACTIONS only).
  const rate = createRate();
  window.addEventListener('message', (e) => {
    const t = e.data?.upa;
    if (t === 'keys-exit') return void (focusedCanvasFrame(e) && exitKeyCapture());
    if (t === 'clicker-hello') return void (canvasFrameOf(e) && e.source.postMessage({ upa: 'clicker-keys', ...currentCanvasKeys() }, '*'));
    if (t !== 'clicker-key') return;
    const d = cleanKeyMsg(e.data);
    const srcFrame = d ? focusedCanvasFrame(e) : null;
    if (!d || !srcFrame || keyCaptured(srcFrame) || (!d.up && !rate())) return;
    // The keyboard shortcuts first (web/shortcuts.js: Ctrl + ← / →, Alt + R, F8 …); keys with Ctrl / Alt / Meta are only theirs.
    const ev = { type: d.up ? 'keyup' : 'keydown', key: d.key, code: d.code, repeat: false, shiftKey: d.shiftKey, altKey: d.altKey, ctrlKey: d.ctrlKey, metaKey: d.metaKey, canUp: true, fromCanvas: true, preventDefault() {}, stopPropagation() {} };
    if (keyboardHook?.handle(ev) || d.ctrlKey || d.altKey || d.metaKey) return;
    // A bridge or Kriya Host has the presenter: its own copy of a presenter key runs; only the keyboard's global keys
    // (F8) come from the page, and not one a non-seizing host clicker sends too.
    if (canvasKeysOff() && (!matchKey(active(), d)?.global || localDup({ type: d.up ? 'keyup' : 'keydown', key: d.key }))) return;
    onKey(ev);
  });
  // A clicker bridge or Kriya Host clicker coming or going: the canvas pages stop or start handing keys over.
  let off = canvasKeysOff();
  statusListeners.add(() => off !== canvasKeysOff() && ((off = !off), announceCanvasKeys()));
  announceKeys();
  void loadHostClicker();
  // The clicker bridge's token: from this page's address, or from the launchpad (its kiosk address carries it).
  const t = new URLSearchParams(location.search).get('clickerToken');
  if (t) setBridgeToken(t);
  window.addEventListener('upa:clicker-token', (e) => typeof e.detail === 'string' && e.detail !== bridgeSetting().token && setBridgeToken(e.detail));
  // UPA Desk (its Electron shell, ?desk=1, or the launchpad's hello says so): 'auto' connects to the bridge there too.
  if (window.UPADesk || new URLSearchParams(location.search).get('desk') === '1') bridgeDesk(true);
  window.addEventListener('upa:desk', () => bridgeDesk(true));
}

// ---- the clicker bridge (a TV mini PC: deploy/tv-kiosk/clicker-bridge) ----
// A helper on the TV's PC holds the presenter exclusively (EVIOCGRAB), so no text box or canvas page can swallow its
// keys, and serves them on http://127.0.0.1:7979/events. Its keys go through the same mapping (and the learn screen);
// "action" events are already mapped; the air mouse comes as real pointer movement, or as "pointer" deltas.
// Setting (per browser): 'auto' (default: connect in the TV layout or on UPA Desk), 'on' or 'off'; the URL; and the token setup.sh
// made (only pages with it may read the presses). The kiosk hands the token over: launchpad URL ?clickerToken=… → the
// launchpad's hello → here (or ?clickerToken=… on the panel itself); it is kept per browser.
export const BRIDGE_URL = 'http://127.0.0.1:7979';
const bridge = { es: null, url: null, state: 'off', info: null, tv: false, desk: false, retryT: null };
export const bridgeSetting = () => {
  try {
    return { mode: localStorage.getItem('upa.clicker.bridge') || 'auto', url: localStorage.getItem('upa.clicker.bridgeUrl') || BRIDGE_URL, token: localStorage.getItem('upa.clicker.bridgeToken') || '' };
  } catch {
    return { mode: 'auto', url: BRIDGE_URL, token: '' };
  }
};
/** The bridge's token (from setup.sh, via the kiosk URL and the launchpad, or typed in Settings). */
export function setBridgeToken(token) {
  if (typeof token !== 'string' || token.length > 200) return;
  try {
    localStorage.setItem('upa.clicker.bridgeToken', token.trim());
  } catch {}
  syncBridge();
}
export function setBridgeSetting(mode, url) {
  try {
    localStorage.setItem('upa.clicker.bridge', mode);
    if (url !== undefined) localStorage.setItem('upa.clicker.bridgeUrl', url || BRIDGE_URL);
  } catch {}
  syncBridge();
}
/** The TV layout turned on or off (app.js): 'auto' connects only then. */
export function bridgeTv(on) {
  bridge.tv = on;
  syncBridge();
}
/** On UPA Desk: 'auto' connects there too. */
export function bridgeDesk(on) {
  bridge.desk = !!on;
  syncBridge();
}
export const bridgeStatus = () => ({ state: bridge.state, info: bridge.info, url: bridge.url });
const bridgeState = (state, info = bridge.info) => {
  bridge.state = state;
  bridge.info = info;
  statusListeners.forEach((f) => f());
};

function syncBridge() {
  const { mode, url, token } = bridgeSetting();
  const want = mode === 'on' || (mode === 'auto' && (bridge.tv || bridge.desk)) ? `${url.replace(/\/$/, '')}/events?token=${encodeURIComponent(token)}` : null;
  if (want === bridge.url) return;
  bridge.es?.close();
  clearTimeout(bridge.retryT);
  bridge.es = null;
  bridge.url = want;
  if (!want) return bridgeState('off', null);
  connectBridge();
}

function connectBridge() {
  if (!bridge.url || typeof EventSource !== 'function') return;
  bridgeState('connecting');
  let es;
  try {
    es = bridge.es = new EventSource(bridge.url);
  } catch {
    return bridgeState('error');
  }
  es.onmessage = (ev) => {
    let d;
    try {
      d = JSON.parse(ev.data);
    } catch {
      return;
    }
    fromBridge(d);
  };
  es.onerror = () => {
    if (es.readyState === EventSource.CLOSED && bridge.es === es) {
      // Refused (wrong token) or not running? EventSource doesn't say; /status does.
      fetch(bridge.url.replace('/events?', '/status?'))
        .then((r) => bridgeState(r.status === 401 ? 'token' : 'missing'))
        .catch(() => bridgeState('missing'));
      bridge.retryT = setTimeout(() => bridge.es === es && connectBridge(), 15_000);
    } else if (bridge.state === 'connected') bridgeState('connecting');
  };
}

const noop = () => {};

// In review mode the presenter's up / down scroll the reviewed page (80% of a screen, smooth: handlers.scroll), whatever
// the bridge maps them to (on the desk ▼ is talk and ▲ cancel; the volume keys come unbound, as keys). By the evdev
// code, so an action, a key or a button message from these inputs scroll alike. Single presses only: a hold of ▼ (the
// bridge's hold binding, with phases) is still push-to-talk, the way to say a comment in review mode (Point & say:
// a note for the active pin). While a take runs they keep their meaning (▼ sends, ▲ cancels).
export const BRIDGE_SCROLL = { KEY_PAGEUP: -1, KEY_UP: -1, KEY_VOLUMEUP: -1, KEY_PAGEDOWN: 1, KEY_DOWN: 1, KEY_VOLUMEDOWN: 1 };
function bridgeReviewScroll(d) {
  const dir = BRIDGE_SCROLL[d.code];
  if (!dir || voice.state !== 'idle' || !handlers.reviewing?.() || !handlers.scroll) return false;
  // A key whose review binding has a double or long press goes through the mapping (gestures) instead.
  if (d.type === 'key' && typeof d.key === 'string') {
    const m = matchKey(active(), { key: d.key, code: d.code ?? '', shiftKey: !!d.shift, ctrlKey: !!d.ctrl, altKey: !!d.alt, metaKey: !!d.meta });
    if (m && (m.set.double || m.set.long)) return false;
  }
  if (d.type === 'action-up' || ((d.type === 'action') && (d.phase || d.gesture === 'hold' || d.gesture === 'long'))) return false;
  markSeen(false);
  // Presses (and a held volume key's repeats) scroll; key and button releases are swallowed.
  if (d.type === 'action' || d.down) handlers.scroll(dir);
  return true;
}

function bridgeChatScroll(d) {
  const dir = chatClickerScrollDir(
    { key: d.key, code: d.code, ctrlKey: !!d.ctrl, altKey: !!d.alt, metaKey: !!d.meta, fromBridge: true },
    { chatFullscreen: !!handlers?.chatFullscreen?.(), voiceIdle: voice.state === 'idle', typing: false, capturing: !!capture, dictating: !!handlers?.dictating?.() },
  );
  if (!dir || !handlers?.chatScroll) return false;
  if (d.type === 'action-up' || (d.type === 'action' && d.phase === 'up')) return true;
  if (d.type === 'action' || d.down) {
    markSeen(false);
    handlers.chatScroll(dir, { instant: !!d.repeat });
  }
  return true;
}

/** One message from the bridge. Exported for the tests. */
export function fromBridge(d, source = 'tv') {
  if (!d || typeof d.type !== 'string') return;
  // Every mounted panel in the launchpad hears the bridge; only the one on screen acts. A display:none iframe keeps its
  // size and says it is 'visible', so the launchpad's word decides (web/onscreen.js; item 54: both agents got the take).
  if (d.type !== 'hello' && (!onScreen() || !innerWidth || !innerHeight)) return;
  // The press's id (newer bridges) becomes the take's: the server takes one id once (server/takes.ts).
  if (d.type !== 'hello') notePress(typeof d.id === 'string' ? d.id : null);
  // source 'host': a Kriya Host clicker (clickerFromHost); its state is its own, not the TV bridge's.
  if (d.type === 'hello') return source === 'host' ? undefined : bridgeState('connected', { devices: Array.isArray(d.devices) ? d.devices : [], pointer: d.pointer, configured: !!d.configured });
  if (source !== 'host' && bridge.state !== 'connected') bridgeState('connected');
  // While focus is inside a key-capturing surface (Terminal, Agent console, VS Code, [data-kriya-keys="capture"]),
  // forwarded clicker presses do not start voice, switch tabs, open review mode or otherwise steal from the surface
  // (releases still pass so a gesture started beforehand finishes cleanly, and an active take can still be stopped).
  const isRelease = (d.type === 'key' && !d.down) || d.type === 'action-up' || (d.type === 'action' && d.phase === 'up') || (d.type === 'button' && !d.down);
  if (!capture && !isRelease && voice.state === 'idle' && keyCaptured()) return;
  if (!capture && ['action', 'action-up', 'key', 'button'].includes(d.type) && bridgeChatScroll(d)) return;
  if (!capture && ['action', 'action-up', 'key', 'button'].includes(d.type) && bridgeReviewScroll(d)) return;
  if (d.type === 'key' && typeof d.key === 'string') {
    const e = { type: d.down ? 'keydown' : 'keyup', key: d.key, code: typeof d.code === 'string' ? d.code : '', repeat: !!d.repeat, shiftKey: !!d.shift, ctrlKey: !!d.ctrl, altKey: !!d.alt, metaKey: !!d.meta, canUp: true, fromBridge: true, preventDefault: noop, stopPropagation: noop };
    return onKey(e);
  }
  // A hold binding (bridge v2) sends phase 'down' on press and, on release, phase 'up': as "action" when the bridge
  // knows this panel understands phases (its panelPhase setting), else as "action-up" (older panels ignore that type,
  // so a release can't toggle talk again). Down then up is push-to-talk, or point while held.
  if ((d.type === 'action' || d.type === 'action-up') && ACTION_IDS.includes(d.action)) {
    if (capture) return;
    const id = `bridge:${d.code ?? d.action}`;
    if (d.type === 'action-up' || d.phase === 'up') return void released(id);
    markSeen(false);
    return void run(d.action, d.phase === 'down' ? { id, held: true } : { id });
  }
  if (d.type === 'pointer') return handlers.point?.move?.(Number(d.dx) || 0, Number(d.dy) || 0);
  if (d.type === 'button' && Number.isInteger(d.button)) {
    if (d.button === 0) return handlers.point?.button?.(!!d.down);
    return onMouse({ type: d.down ? 'mousedown' : 'mouseup', button: d.button, preventDefault: noop, stopPropagation: noop });
  }
}

// ---- the Kriya Host clicker (host/clicker.go, server/oneclicker.ts, docs/CLICKER.md) ----
// Kriya Host on a joined machine reads the presenter itself (held exclusively on Linux and macOS) and Kriya One puts
// each button on the panels' event stream: {type:'clicker', machine, label, ev, to}. ev is what the TV bridge sends
// (fromBridge), so the mapping and the learn screen are the same, and a press acts whatever has the focus here (a
// text box, a cross-origin canvas page). Only the tab `to` (the one the user is at: in view, focused last) acts;
// every tab keeps the hellos for Settings → Clicker.
// Windows can't take the presenter from the system (ev.seize false; also a Linux node that is pointer and keys at
// once): the focused page gets each press as a keyboard key too. While such a clicker is connected to the machine this
// browser runs on (KB7: its route to this tab says so; another machine's presenter types there, not here), this page ignores
// the browser's own events for the presenter's keys entirely (localDup: the keys it has sent, and the usual presenter
// keys in HOST_KEYS) and lets the bridge drive them, so a press acts once, with no time window to guess. The browser
// keeps their native meaning (Tab moves the focus, PageDown scrolls): only the clicker action is skipped. A keyboard
// used beside it loses those keys' clicker actions meanwhile (F8 and other keys stay).
const hostClicker = new Map(); // machine → { label, info: hello, online, lastAt, route }
const HOST_KEYS = ['PageUp', 'PageDown', 'Tab', 'Enter', 'Escape', 'F5', 'b', 'B', '.', 'AudioVolumeUp', 'AudioVolumeDown', 'AudioVolumeMute'];
const hostSent = new Set(); // keys a non-seizing host clicker has sent

let thisTab = ''; // this tab's id (web/app/api.js ORIGIN, the `to` of a press): initClicker's h.tab

/**
 * Where a machine's presses go now (server inbox.ts clickerRoute, R20): {tab, why}, for Settings → Clicker. A route to
 * this very tab as that machine's own (why 'machine': the same address) or chosen here ('pinned') says this browser
 * runs on that machine (KB7): only then can its presenter's keys reach this page as keyboard keys too (localDup).
 * Kept once known: a tab doesn't move to another machine, and the route follows the tab the user was at last.
 */
function setRoute(st, route) {
  st.route = route && typeof route.tab === 'string' ? { tab: route.tab, why: route.why } : null;
  if (st.route && thisTab && st.route.tab === thisTab && (st.route.why === 'machine' || st.route.why === 'pinned')) st.here = true;
}

/** A Kriya Host clicker's hello or button (web/app.js, the 'clicker' event). meta = { machine, label, mine, route }. */
export function clickerFromHost(ev, meta = {}) {
  if (!ev || typeof ev.type !== 'string') return;
  const machine = typeof meta.machine === 'string' ? meta.machine : '?';
  const st = hostClicker.get(machine) ?? { label: meta.label || machine, info: null, online: true, lastAt: 0 };
  st.label = meta.label || st.label;
  hostClicker.set(machine, st);
  if (meta.route !== undefined) setRoute(st, meta.route);
  if (ev.type === 'hello') {
    // The hello says whether it holds its presenter now: an earlier press's seize:false no longer counts (KB7).
    delete st.noSeize;
    st.info = { devices: Array.isArray(ev.devices) ? ev.devices : [], configured: !!ev.configured, seize: ev.seize !== false, enabled: ev.enabled !== false, ...(ev.airClick === 'talk' || ev.airClick === 'mouse' ? { airClick: ev.airClick } : {}), ...(typeof ev.airClickWhy === 'string' ? { airClickWhy: ev.airClickWhy } : {}) };
    st.online = ev.online !== false;
    return void statusListeners.forEach((f) => f());
  }
  st.online = true;
  st.lastAt = Date.now();
  if (ev.seize === false) {
    st.noSeize = true;
    if (ev.type === 'key' && typeof ev.key === 'string') hostSent.add(ev.key);
  }
  if (meta.mine === false) return; // another tab is where the user is: it acts
  fromBridge(ev, 'host');
}

/**
 * Settings → Clicker's "Air-mouse click = Talk" for a machine's presenter (0.4.5 N6; host/clicker.go AirClick): its
 * Kriya Host keeps it and says so in its next hello. Resolves with an error message, or null.
 */
export async function setHostAirClick(machine, on) {
  try {
    const r = await panelFetch('/api/one/clicker/air-click', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ machine, airClick: on ? 'talk' : 'mouse' }) });
    const j = await r.json().catch(() => null);
    if (!r.ok) return j?.error ?? `HTTP ${r.status}`;
    const st = hostClicker.get(machine);
    if (st?.info) (st.info.airClick = j?.airClick === 'mouse' ? 'mouse' : 'talk'), delete st.info.airClickWhy;
    statusListeners.forEach((f) => f());
    return null;
  } catch (e) {
    return e.message;
  }
}

// R20: a machine's Kriya Host clicker drives the Kriya One window on that same machine (the server knows it by the
// address both come from), whichever panel elsewhere was used last. A browser can also choose to get a machine's
// clicker (Settings → Clicker, "Send <machine>'s clicker to this window": a TV's browser for a mini PC's presenter);
// the choice stays in this browser and goes to the server with this tab's view state (web/app/updates.js reportActive).
const PINS_KEY = 'upa.clicker.here';
const pinListeners = new Set();
/** The machines whose clicker this browser chose to get. */
export function clickerPins() {
  try {
    const v = JSON.parse(storage()?.getItem(PINS_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((m) => typeof m === 'string' && m).slice(0, 16) : [];
  } catch {
    return [];
  }
}
/** Choose (or stop choosing) this browser for a machine's clicker. */
export function setClickerPin(machine, on) {
  const s = new Set(clickerPins());
  if (on) s.add(machine);
  else s.delete(machine);
  try {
    storage()?.setItem(PINS_KEY, JSON.stringify([...s]));
  } catch {}
  pinListeners.forEach((f) => f());
  statusListeners.forEach((f) => f());
}
export const onClickerPins = (f) => (pinListeners.add(f), () => pinListeners.delete(f));

/**
 * A clicker that doesn't hold its device is connected (its hello says so, or its last key did) on the machine this
 * browser runs on (KB7: another machine's presenter types into that machine, never into this page; before, any such
 * clicker anywhere took this keyboard's Tab, Enter, Esc, PageUp / PageDown away from every browser).
 */
const onThisMachine = (machine, s) => !!s.here || clickerPins().includes(machine);
const noSeizeLive = () => [...hostClicker].some(([m, s]) => s.online && onThisMachine(m, s) && (s.noSeize || (s.info && !s.info.seize && s.info.devices.some((d) => !d.error))));

/** A real key on this page that a non-seizing host clicker also sends: the bridge's copy is the one that acts. */
function localDup(e) {
  if (typeof e.key !== 'string' || (e.type !== 'keydown' && e.type !== 'keyup')) return false;
  return (HOST_KEYS.includes(e.key) || hostSent.has(e.key)) && noSeizeLive();
}

/** Each machine's clicker, for Settings → Clicker: [{ machine, label, online, info, lastAt }]. */
export const hostClickerStatus = () => [...hostClicker].map(([machine, s]) => ({ machine, ...s }));
/** A Kriya Host clicker holds a presenter now (canvas pages needn't hand its keys over). */
export const hostClickerLive = () => [...hostClicker.values()].some((s) => s.online && s.info?.devices?.some((d) => !d.error));

/**
 * Kriya One: the machines' clickers as the server last heard them (a tab opened after their hello), and where each
 * one's presses go now (route: Settings → Clicker, again after this browser's choice changed).
 */
async function loadHostClicker() {
  try {
    const r = await fetch('/api/one/clicker');
    if (!r.ok) return;
    const j = await r.json();
    for (const m of Array.isArray(j?.machines) ? j.machines : []) {
      if (typeof m?.machine !== 'string') continue;
      const known = hostClicker.get(m.machine);
      if (known) {
        setRoute(known, m.route);
        continue;
      }
      clickerFromHost({ type: 'hello', devices: m.devices ?? [], configured: m.configured, seize: m.seize, enabled: m.enabled, online: m.online, airClick: m.airClick, airClickWhy: m.airClickWhy }, { machine: m.machine, label: m.label, route: m.route ?? null });
    }
    statusListeners.forEach((f) => f());
  } catch {}
}
export const refreshHostClicker = loadHostClicker;

// ---- the mapping, for the learn screen ----

export const getBindings = () => bindings.map((b) => structuredClone(b));
/** Where the map is kept: this browser ('browser'). */
export const clickerWhere = () => where;
/** Save a new mapping; null goes back to the defaults (the USB clicker). */
export function setBindings(list) {
  bindings = list === null ? resetBindings(storage()) : saveBindings(storage(), list);
  gestures.reset();
  announceKeys();
  return getBindings();
}

/** Every key the launchpad should hand over to this panel (it only knows the USB clicker's keys by itself). */
function announceKeys() {
  if (window.parent !== window) window.parent.postMessage({ type: 'upa:lp-keys', keys: boundKeys(bindings) }, '*');
  announceCanvasKeys();
}
/** Which keys the canvas pages hand over (web/canvaskeys.js): to every canvas frame of this panel. */
/** A TV bridge or a Kriya Host clicker has the presenter: its keys come from there whatever the focus, not from pages. */
const canvasKeysOff = () => bridge.state === 'connected' || hostClickerLive();
/**
 * The clicker's keys and the keyboard shortcuts' (web/shortcuts.js): with the shortcuts wired, the clicker's own
 * keyboard key (F8, `global`) is theirs, so it comes from their list. combos: keys with Ctrl / Alt / Meta (bridge.js).
 */
function currentCanvasKeys() {
  const kb = keyboardHook?.list() ?? { keys: [], combos: [] };
  const own = canvasKeys(keyboardHook ? bindings.filter((b) => !b.global) : bindings, { seen, off: canvasKeysOff() });
  const keys = [...new Set([...own, ...kb.keys.map((k) => (k.length === 1 ? k.toLowerCase() : k))])].slice(0, 40);
  return { keys, combos: kb.combos.slice(0, 20), anywhere: kb.anywhere ?? [] };
}
function announceCanvasKeys() {
  if (typeof document === 'undefined') return;
  const list = currentCanvasKeys();
  for (const f of document.querySelectorAll('iframe[sandbox]')) {
    try {
      f.contentWindow?.postMessage({ upa: 'clicker-keys', ...list }, '*');
    } catch {}
  }
}

// ---- the keyboard shortcuts (web/shortcuts.js) ----
let keyboardHook = null; // { handle(ev) → true when it was theirs, list() → { keys, combos } }
/** The keyboard shortcuts take canvas pages' keys first, and add theirs to what the pages hand over. */
export function setKeyboardHook(hook) {
  keyboardHook = hook;
  announceCanvasKeys();
}
/**
 * A keyboard shortcut's key the clicker should run instead (web/shortcuts.js, KB5: Tab, the presenter's presentation
 * button and now the keyboard's talk key): a key the clicker map binds (not a `global` one) that may come from a
 * presenter this browser gets itself, a seen one with no Kriya Host or bridge holding it (the clicker's press / double
 * press then decides, once), or one a non-seizing Kriya Host clicker sends too (its copy acts; the browser's keeps its
 * meaning). With a Kriya Host or a bridge holding the presenter, the browser's Tab is the keyboard's: false.
 */
export function clickerTakesKey(e) {
  const m = matchKey(active(), e);
  if (!m || m.global) return false;
  if (localDup(e)) return true;
  return seen && !canvasKeysOff();
}
/** A key event the clicker map binds as the keyboard's own key (F8: a `global` binding), outside review layers. */
export const isClickerKeyboardKey = (e) => !!matchKey(active(), e)?.global;
export { announceKeys as clickerKeysAnnounce };

/** The learn screen takes every key and mouse press while it captures (f gets the raw events); null gives them back. */
export function setCapture(f) {
  capture = f;
  gestures.reset();
}
export const clickerStatus = () => ({ seen, lastSeen });
/** Whether the review layer applies now (an item reviewed full screen). */
export const clickerReviewing = () => !!handlers?.reviewing?.();
/** Run one mapped action on purpose (the playground's Try). */
export const tryClickerAction = (a) => ACTION_IDS.includes(a) && run(a, {});
export const onClickerStatus = (f) => (statusListeners.add(f), () => statusListeners.delete(f));
export const noteClickerSeen = () => markSeen(false);
/** The raw input of a key or mouse event, as the mapping stores it (null for modifier keys and the left button). */
export function inputOf(e) {
  if (e.type === 'mousedown' || e.type === 'mouseup') return e.button >= 1 && e.button <= 4 ? { type: 'mouse', button: e.button } : null;
  if (!e.key || ['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'Fn'].includes(e.key)) return null;
  const i = { type: 'key', key: e.key };
  if (e.code) i.code = e.code;
  // Shift is part of the input only for keys it doesn't already change ("B" is just b; Shift + F5 is its own button).
  if (e.shiftKey && e.key.length > 1) i.shift = true;
  for (const [m, k] of [['ctrl', 'ctrlKey'], ['alt', 'altKey'], ['meta', 'metaKey']]) if (e[k]) i[m] = true;
  return i;
}
