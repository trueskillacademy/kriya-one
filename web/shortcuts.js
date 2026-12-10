// The panel's keyboard shortcuts (0.4.11 KB1, KB3): the keys of web/shortcuts-map.js, run here, and the shortcut nudge.
//   - One listener on the window (capture), added before the clicker's (web/app/controls.js wires it first): a key
//     bound here runs its action and goes no further, so the clicker never runs the same key twice. The clicker's own
//     keyboard key (F8, a `global` binding of clicker-map.js) belongs to this table: rebound elsewhere, F8 does nothing.
//   - Never while typing: in a text box only F-keys act (they type nothing; F8 talks from the composer, item U6), and
//     Esc for Cancel. Esc acts only while a take is recorded or finishing; otherwise it keeps its meaning.
//   - Tab (the default talk key since KB5, F8 the second) is focus navigation too: it talks only with no modifier and
//     the focus on the page, the panel's own buttons or the chat composer (tabHere; its typed text stays). In another
//     text box, a dialog, a form, a menu, a canvas page or VS Code it moves the focus as always; Shift + Tab always does.
//     A presenter's presentation button sends Tab too: when this browser gets that presenter's keys itself (seen here,
//     no Kriya Host or bridge holding it), or a Kriya Host that can't hold it sends its copy (Windows), the clicker's
//     own handling has Tab (web/clicker.js clickerTakesKey), so one press never runs twice.
//   - Not behind a modal dialog or an open menu (but F-keys and Esc-cancel, as before).
//   - From a canvas page with the focus: its bridge hands the keys over (web/bridge.js: plain keys as `keys`, the
//     ones with Ctrl / Alt / Meta as `combos`; never from a text box in the page); web/clicker.js checks the message
//     and asks keyboardHook.handle() first. Esc goes to the page's list only while a take runs.
//   - Kept per browser (localStorage upa.shortcuts.map, only what differs from the defaults); "Same shortcuts in every
//     browser" keeps them on the server too (GET / PUT / DELETE /api/shortcuts, server/shortcuts.ts): every browser
//     then starts from that copy.
//   - The nudge (KB3): a desktop (a fine pointer that hovers) where voice messages are started or sent with the mouse
//     (Talk, the mic, Send: 0.4.12) three times in a day gets a small tip naming the talk keys as set, once a day at
//     most, with "Don't show again"; never on a phone or a touch screen. One take counts once.
import * as SM from './shortcuts-map.js';
import { setKeyboardHook, clickerKeysAnnounce, clickerTakesKey, isClickerKeyboardKey } from './clicker.js';
import { activeTarget, exitKeyCapture, isKeyCaptureExit, keyCaptured } from './keycapture.js';
import { panelShown } from './onscreen.js';
import { panelFetch, trusted } from './panelauth.js';
import { onVoice, voice } from './voice.js';

let map = SM.load(storage());
let handlers = null;
let sync = false;
let recorder = null; // the dialog's key recorder: gets every key while set
const listeners = new Set();

function storage() {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

export const isMac = () => /Mac|iPhone|iPad/.test(navigator.userAgentData?.platform ?? navigator.platform ?? '');
export const getShortcuts = () => structuredClone(map);
export const onShortcuts = (f) => (listeners.add(f), () => listeners.delete(f));
export const syncOn = () => sync;
/** Talk / send's keys as people read them: "Tab or F8" ('' when none); the Talk button's and the mic's hints. */
export const talkKeysText = () => [map.talk, map.talk2].filter(Boolean).map((c) => SM.comboLabel(c, { mac: isMac() })).join(' or ');
const changed = () => {
  clickerKeysAnnounce();
  listeners.forEach((f) => f(getShortcuts()));
};

/** Save a new map (and on the server when synced). */
export function setShortcuts(next) {
  map = SM.save(storage(), next);
  changed();
  if (sync) void push();
  return getShortcuts();
}
export const resetShortcuts = () => setShortcuts(SM.resolve(null));

async function push() {
  try {
    await panelFetch('/api/shortcuts', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ overrides: SM.overridesOf(map) }) });
  } catch {}
}
/** "Same shortcuts in every browser": on keeps this browser's map on the server; off removes the server's copy. */
export async function setSync(on) {
  sync = !!on;
  try {
    const r = on ? await panelFetch('/api/shortcuts', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ overrides: SM.overridesOf(map) }) }) : await panelFetch('/api/shortcuts', { method: 'DELETE' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return null;
  } catch (e) {
    return e.message;
  } finally {
    listeners.forEach((f) => f(getShortcuts()));
  }
}
/** The server's copy, when there is one: it wins (every browser starts from it). */
async function pull() {
  try {
    const r = await fetch('/api/shortcuts');
    if (!r.ok) return;
    const j = await r.json();
    const saved = j?.overrides ? SM.cleanSaved({ overrides: j.overrides }) : null;
    sync = !!saved;
    if (saved) {
      map = SM.save(storage(), SM.resolve(saved.overrides));
      changed();
    }
  } catch {}
}

/** The dialog's recorder takes every key while set (null gives them back). */
export function setRecorder(f) {
  recorder = f;
}

function typing() {
  const a = activeTarget();
  if (!a) return false;
  return a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable || (a.tagName === 'INPUT' && !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file', 'image'].includes(a.type));
}
const covered = () => !!document.querySelector('dialog[open], .lp-menu');

/** What has the focus, for a focus-navigation key (shortcuts-map.js focusKeyOk): 'page', 'chrome', 'composer', …. */
export function focusPlace() {
  const a = activeTarget();
  if (document.querySelector('dialog[open]')) return 'dialog';
  if (document.querySelector('.lp-menu')) return 'menu';
  if (keyCaptured()) return 'capture';
  if (!a || a === document.body || a === document.documentElement) return 'page';
  if (a.tagName === 'IFRAME' || a.tagName === 'OBJECT' || a.tagName === 'EMBED') return 'frame';
  if (a.closest?.('#composer')) return typing() && a.id !== 'input' ? 'text' : 'composer';
  if (typing()) return 'text';
  if (a.closest?.('dialog, [role="dialog"], [role="alertdialog"]')) return 'dialog';
  if (a.closest?.('[role="menu"], [role="menubar"], [role="listbox"], [role="tablist"], .lp-menu')) return 'menu';
  if (a.closest?.('form')) return 'form';
  return 'chrome';
}

/** A key event (real, or handed over by a canvas page: fromCanvas): true when it was this table's. */
function handle(e, fromCanvas = false) {
  if (e.type !== 'keydown' || !panelShown()) return false;
  if (recorder && !fromCanvas) {
    e.preventDefault();
    e.stopImmediatePropagation?.();
    if (!e.repeat) recorder(e);
    return true;
  }
  // Key-capturing surfaces (Terminal, Agent console, VS Code, [data-kriya-keys="capture"]) own every key, except
  // Ctrl + Shift + Esc which hands focus and shortcuts back to Kriya.
  if (!fromCanvas && keyCaptured(e.target)) {
    if (isKeyCaptureExit(e)) {
      e.preventDefault();
      e.stopImmediatePropagation?.();
      if (!e.repeat) exitKeyCapture(e.target);
      return true;
    }
    return false;
  }
  const action = SM.actionFor(map, e);
  if (!action) {
    // The clicker's keyboard key (F8) when this table gave it to nothing: it does nothing.
    if (isClickerKeyboardKey(e) && !Object.values(map).some((c) => c && SM.matches(c, e))) {
      e.preventDefault();
      e.stopImmediatePropagation?.();
      return true;
    }
    return false;
  }
  const c = map[action];
  if (action === 'cancel' && voice.state === 'idle') return false; // Esc keeps its meaning
  if (handlers?.dictating?.()) return false; // secure dictation has the keys (web/dictate.js)
  if (SM.isFocusKey(c)) {
    // Tab (KB5): never from a canvas page (its own focus), only where focus navigation isn't what is wanted, and not
    // when it may be a presenter's Tab that the clicker runs (once).
    if (fromCanvas || !SM.focusKeyOk(focusPlace()) || clickerTakesKey(e)) return false;
  } else {
    // From the composer, any bound key that neither types nor edits (KB5): it must not swallow or pass it through.
    const ok = SM.worksInText(c, action) || (!fromCanvas && focusPlace() === 'composer' && SM.worksInComposer(c, action));
    if (!fromCanvas && !ok && (typing() || covered())) return false;
  }
  e.preventDefault();
  e.stopImmediatePropagation?.();
  if (!e.repeat) run(SM.runsAs(action));
  return true;
}

function run(action) {
  const h = handlers;
  if (!h) return;
  h.poke?.();
  if (action === 'talk') {
    noteKey();
    return h.toggleTalk('keyboard');
  }
  if (action === 'answer') return h.answer();
  if (action === 'cancel') return h.cancelTake();
  if (action === 'prev' || action === 'next') return h.step(action === 'prev' ? -1 : 1);
  if (action === 'reviewmode') return h.reviewMode();
  if (action === 'repeat') return h.repeat();
  if (action === 'point') return h.point?.();
}

/** What canvas pages hand over: plain keys, and the ones with Ctrl / Alt / Meta (web/bridge.js). */
function canvasList() {
  const keys = [];
  const combos = [];
  for (const [a, c] of Object.entries(map)) {
    // Tab stays a canvas page's own (its focus navigation; the clicker's list hands it over once a presenter is seen).
    if (!c || (a === 'cancel' && voice.state === 'idle') || SM.isFocusKey(c)) continue;
    if (c.ctrl || c.alt || c.meta) combos.push({ key: c.key, ...(c.ctrl ? { ctrl: true } : {}), ...(c.alt ? { alt: true } : {}), ...(c.meta ? { meta: true } : {}), ...(c.shift ? { shift: true } : {}) });
    else if (!c.shift || c.key.length > 1) keys.push(c.key);
  }
  // Esc cancels from a text box in the page too, while a take runs (it is in the list only then).
  const anywhere = map.cancel?.key === 'Escape' && !map.cancel.ctrl && !map.cancel.alt && !map.cancel.meta && voice.state !== 'idle' ? ['Escape'] : [];
  return { keys, combos, anywhere };
}

/**
 * Wire it (web/app/controls.js, before the clicker). h = { toggleTalk(via), answer(), cancelTake(), step(d),
 * reviewMode(), repeat(), point?(), dictating?(), poke?(), openShortcuts() }.
 */
export function initShortcuts(h) {
  handlers = h;
  window.addEventListener('keydown', (e) => trusted(e) && handle(e), true);
  setKeyboardHook({ handle: (e) => handle(e, true), list: canvasList });
  // Esc goes to the canvas pages' list while a take runs, and leaves it after.
  let idle = voice.state === 'idle';
  onVoice(() => {
    const now = voice.state === 'idle';
    if (now === idle) return;
    idle = now;
    clickerKeysAnnounce();
    if (now) showPendingNudge();
  });
  void pull();
}

// ---- the nudge (KB3) ----

const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, the user's own day
function nudgeState() {
  try {
    return JSON.parse(localStorage.getItem(SM.NUDGE_KEY) ?? 'null');
  } catch {
    return null;
  }
}
function saveNudge(s) {
  try {
    localStorage.setItem(SM.NUDGE_KEY, JSON.stringify(s));
  } catch {}
}
/** A desktop: a fine pointer that hovers, not a phone or a touch-only screen. */
export const isDesktop = () => matchMedia('(hover: hover) and (pointer: fine)').matches && !matchMedia('(any-pointer: coarse) and (not (any-pointer: fine))').matches;

let pendingNudge = false;
let takeCounted = false; // this take already counted for the nudge (started with the mouse, then sent with it)
/** Voice-only mode is on (web/app/voice-only.js marks the page; not imported: it imports talk.js, which the panel wires to this). */
const voiceOnlyOn = () => document.documentElement.classList.contains('voice-only-on');
/** A voice message started by Talk (web/app/talk.js onTalkStart): via 'mouse', 'touch', 'pen', 'keyboard', …. */
export function noteTalkStart(via) {
  takeCounted = false;
  if (via === 'keyboard') return noteKey();
  noteMouse(via);
}
/** The voice message being recorded was sent (web/app/talk.js onTalkSend): with the mouse, it counts (once a take). */
export function noteTalkSend(via) {
  if (via !== 'keyboard') noteMouse(via);
}
function noteMouse(via) {
  if (via !== 'mouse' || voiceOnlyOn() || takeCounted) return;
  takeCounted = true;
  const r = SM.nudgeAfterMouse(nudgeState(), { day: today(), desktop: isDesktop(), hasKey: !!(map.talk || map.talk2) });
  saveNudge(r.state);
  if (r.show) pendingNudge = true;
}
function noteKey() {
  saveNudge(SM.nudgeAfterKey(nudgeState(), today()));
  hideNudge();
}

let nudgeEl = null;
let nudgeTries = 0;
function showPendingNudge() {
  if (!pendingNudge) return;
  // Never over voice-only mode (web/app/voice-only.js): it is a phone's one-button screen, not the desktop's.
  if (voiceOnlyOn()) return void (pendingNudge = false);
  // Not over a modal dialog (it would be missed): later, once it is closed.
  if (document.querySelector('dialog[open]')) {
    if (nudgeTries++ < 30) setTimeout(showPendingNudge, 2000);
    return;
  }
  pendingNudge = false;
  nudgeTries = 0;
  showNudge();
}

const kbds = (c) => SM.comboKeys(c, { mac: isMac() }).flatMap((k, i) => [i ? ' + ' : '', Object.assign(document.createElement('kbd'), { className: 'k-kbd', textContent: k })]).filter((x) => x !== '');

/** The tip itself: a manual popover (no light dismiss), bottom right, it takes no focus. Exported for the dialog's preview. */
export function showNudge() {
  hideNudge();
  const el = (nudgeEl = document.createElement('div'));
  el.className = 'ks-nudge';
  el.setAttribute('popover', 'manual');
  el.setAttribute('role', 'region');
  el.setAttribute('aria-label', 'Keyboard tip');
  const text = document.createElement('p');
  const [k1, k2] = [map.talk, map.talk2].filter(Boolean);
  text.append('Tip: press ', ...kbds(k1), ' to talk and ', ...kbds(k1), ' again to send');
  if (k2) text.append(' (', ...kbds(k2), ' too)');
  if (map.cancel) text.append(' · ', ...kbds(map.cancel), ' cancels');
  text.append('.');
  const btn = (label, cls, f) => Object.assign(document.createElement('button'), { type: 'button', className: `k-btn k-btn--sm ${cls}`, textContent: label, onclick: f });
  const close = btn('×', 'k-btn--ghost ks-nudge-x', () => hideNudge(true));
  close.setAttribute('aria-label', 'Close the tip');
  const acts = document.createElement('div');
  acts.className = 'ks-nudge-acts';
  acts.append(
    btn('Shortcuts…', 'k-btn--secondary', () => (hideNudge(true), handlers?.openShortcuts?.())),
    btn('Don\'t show again', 'k-btn--ghost', () => (saveNudge({ ...(nudgeState() ?? {}), never: true }), hideNudge(true))),
  );
  el.append(close, text, acts);
  document.body.append(el);
  try {
    el.showPopover();
  } catch {
    el.classList.add('ks-nudge--open');
  }
  // Heard as well as seen: the text only (and that there are actions), never stealing the focus.
  const said = `${text.textContent} Actions available.`;
  if (typeof document.ariaNotify === 'function') document.ariaNotify(said);
  else {
    let live = document.getElementById('ks-live');
    if (!live) {
      live = Object.assign(document.createElement('div'), { id: 'ks-live', className: 'k-sr' });
      live.setAttribute('aria-live', 'polite');
      document.body.append(live);
    }
    live.textContent = said;
  }
}

function hideNudge(byUser = false) {
  if (!nudgeEl) return;
  const had = nudgeEl.contains(document.activeElement);
  try {
    nudgeEl.hidePopover();
  } catch {}
  nudgeEl.remove();
  nudgeEl = null;
  // A closed tip that had the focus gives it back to where talking happens.
  if (byUser && had) document.getElementById('btn-talk')?.focus({ preventScroll: true });
}
