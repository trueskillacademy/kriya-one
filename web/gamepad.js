// Kriya with a game controller (item 98): an Xbox-layout pad (a GP400 or any pad in the browser's standard mapping,
// Bluetooth or USB) drives the panel with no keyboard or mouse. The map and the engine (dead zones, analog scrolling,
// repeats, hold-to-approve, push to talk, the remap capture) are pure, in web/gamepad-map.js; this file polls
// navigator.getGamepads() and calls the same functions the buttons and the clicker do (app.js hands them over).
//   left stick ↕   scroll the chat                      right stick ↕   scroll the canvas / the reviewed item
//   LT / RT        fast scroll the canvas (analog)      LB / RB         previous / next canvas tab (held: repeats)
//   A              start / stop dictation (held: push to talk; with a D-pad focus: press that button)
//   X              submit the dictation (or the typed message)        B   cancel dictation · close · back
//   Y              review mode on / off                 D-pad           move a focus ring (approval cards, tabs, pins)
//   hold Menu 1 s  approve (a ring fills; a tap only says so)   hold View 1 s   request changes (then say what)
//   Guide or L3    the legend of all this (with "Remap buttons": Settings → Gamepad, saved per browser)
// The pad is read only while the panel is really in use (item 99, web/padgate.js): Gamepad control on, the panel on
// screen, the page visible, the window focused and, in Kriya Desktop, its window not minimised, in the dot / the top
// bar or in game mode. Otherwise the polling stops altogether (no animation frames, no timer reads the pad); when it
// starts again, buttons already held (in the game) wait for their release.

import { actionLabel, ACTIONS, assign, buttonLabel, buttonShort, buttonsFor, createPadEngine, DEFAULT_MAP, HOLD_MS, loadPadConfig, nextFocus, pttSends, savePadConfig, SPEEDS } from './gamepad-map.js';
import { onShownChange, panelShown } from './onscreen.js';
import { cleanDeskWindow, deskOwnsGuide, GUIDE, padActive } from './padgate.js';
import { pageScroller } from './pagescroll.js';
import { isPhoneView, phoneScroll } from './phonekeys.js';
import { isSpeaking, stopListening, stopSpeaking, voice } from './voice.js';
import { icon } from './icons.js';

const FOCUS_MS = 20_000; // a D-pad focus older than this no longer takes A
const POLL_MS = 50; // the fallback poll when animation frames stall (a background-throttled window)
const RECHECK_MS = 1000; // while stopped: re-check the gate (cheap; the pad itself is not read)

let h = null; // the handlers from app.js
let cfg = loadPadConfig(storage());
const engine = createPadEngine(cfg);
let pad = null; // { index, id, standard }
let blocked = false; // the browser refused getGamepads (a frame without the "gamepad" permission)
let running = false;
let lastPoll = 0;
let fallbackT = null;
let seen = false; // a pad was seen (connected) on this page: only then is there anything to poll
let deskWin = null; // Kriya Desktop's window state (UPADesk.onWindow / 'upa-desk-window'); null elsewhere
let gateWhy = '';
let ptt = null; // { button } talk started by A, still held
let runningSince = 0; // when the polling last started (performance.now())
let gestureAt = -Infinity; // 'gamepadconnected' while the gate was on: the browser just handed the pad over on a press
let focus = null; // { el, at }
let legend = null; // the legend overlay
let ring = null; // the hold-to-approve ring
let captureCb = null;
const carry = { chat: 0, canvas: 0 };
let phoneCarry = 0;
const listeners = new Set();

function storage() {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return e;
}

const changed = () => listeners.forEach((f) => f());
/** Kriya Desktop's window state changed (focused, minimised, dot, game…): the gate decides again at once. */
function setDeskWindow(w) {
  const c = cleanDeskWindow(w);
  if (!c) return;
  deskWin = c;
  reconsider();
}
const toast = (t, ms) => h?.toast?.(t, ms);

// ---- reading the pad ----

function readPads() {
  try {
    const list = navigator.getGamepads?.() ?? [];
    blocked = false;
    return [...list].filter((p) => p && p.connected !== false);
  } catch {
    // A frame without the permission policy's "gamepad" (an older launchpad): say so in Settings → Gamepad.
    if (!blocked) (blocked = true), changed();
    return [];
  }
}
const pick = (list) => list.find((p) => p.mapping === 'standard') ?? list[0] ?? null;
const padName = (id) => String(id ?? '').replace(/\s*\((?:STANDARD GAMEPAD\s*)?Vendor:.*$/i, '').trim() || 'Gamepad';

/** Is the panel really in use (web/padgate.js)? */
export function padGate() {
  let hasFocus = false;
  try {
    hasFocus = document.hasFocus();
  } catch {}
  return padActive({ enabled: cfg.enabled, shown: panelShown(), visibility: document.visibilityState, hasFocus, desk: deskWin });
}

/** Start or stop the polling as the gate says (on every focus, visibility, desktop window or setting change). */
function reconsider() {
  const g = padGate();
  if (g.on && !seen && readPads().length) seen = true;
  if (g.on && seen) start();
  else if (!g.on) stop();
  if (g.why !== gateWhy) (gateWhy = g.why), changed();
  return g.on;
}

function poll() {
  if (!running) return;
  const now = performance.now();
  if (now - lastPoll < 8) return;
  lastPoll = now;
  // Asked on every frame too: a missed blur or window event never leaves the pad read in the background.
  if (!reconsider()) return;
  const p = pick(readPads());
  if (!p) {
    if (pad) disconnected();
    return;
  }
  if (!pad || pad.index !== p.index || pad.id !== p.id) connected(p);
  for (const ev of engine.step(p, now)) handle(ev);
}

function loop() {
  if (!running) return;
  poll();
  if (running) requestAnimationFrame(loop);
}
function start() {
  if (running) return;
  running = true;
  runningSince = performance.now();
  // Whatever is held right now (in the game the user just left) waits for its release: no stray presses.
  for (const ev of engine.reset()) handle(ev);
  lastPoll = 0;
  // Animation frames stop in a background-throttled window: a slow poll keeps holds honest (they end on a gap).
  fallbackT = setInterval(() => running && performance.now() - lastPoll > POLL_MS && poll(), POLL_MS);
  requestAnimationFrame(loop);
}
/** Stop reading the pad altogether: no frame loop, no timer; a running hold or push to talk is called off. */
function stop() {
  if (!running) return;
  running = false;
  clearInterval(fallbackT);
  fallbackT = null;
  ptt = null;
  for (const ev of engine.reset()) handle(ev);
}

/** Polling for a while already: a pad that shows up now came with a press in this (focused) page. */
const SETTLE_MS = 300;
function connected(p) {
  const fresh = !pad;
  pad = { index: p.index, id: p.id, standard: p.mapping === 'standard' };
  // Item 101: after a reconnect the browser shows the pad only once a button is pressed in the focused page, so the
  // first snapshot already has that button down. Count it as a press (b24 dropped it as held), but only when the pad
  // appeared on its own while Kriya was in use: buttons held when the gate opens (back from a game) still wait.
  const now = performance.now();
  const gesture = now - gestureAt < 1000 || (running && now - runningSince > SETTLE_MS);
  for (const ev of engine.reset({ fresh: gesture })) handle(ev);
  if (fresh) toast(`Gamepad connected: ${padName(p.id)} · ${buttonShort(buttonsFor(cfg.buttons, 'legend')[0] ?? 16)} shows the buttons${pad.standard ? '' : ' · not in the standard layout: remap in Settings → Gamepad'}`, 5000);
  changed();
}
function disconnected() {
  pad = null;
  for (const ev of engine.reset()) handle(ev);
  // Gone while the pad wasn't read (it slept while Kriya was away): no toast as Kriya comes back; it says
  // "Controller connected" when the pad is back.
  if (performance.now() - runningSince > SETTLE_MS) toast('Gamepad disconnected', 2500);
  changed();
}

// ---- what the events do ----

const dialogOpen = () => document.querySelector('dialog[open]');
const idle = () => voice.state === 'idle';

function handle(ev) {
  // Kriya Desktop reads the home button itself (wake / hide Kriya, item 101): here it does nothing.
  if (ev.button === GUIDE && deskOwnsGuide(deskWin) && ev.type !== 'captured' && ev.type !== 'hold-end') return;
  if (ev.type === 'captured') {
    const f = captureCb;
    captureCb = null;
    return f?.(ev.button);
  }
  if (ev.type === 'scroll') return scroll(ev.target, ev.px);
  if (ev.type === 'hold') return showRing(ev.action, ev.progress);
  if (ev.type === 'hold-end') {
    hideRing(ev.done);
    if (!ev.done && ev.reason === 'released') toast(`Hold ${buttonLabel(ev.button)} for ${HOLD_MS / 1000} s to ${ev.action === 'approve' ? 'approve' : 'request changes'}`, 2500);
    return;
  }
  if (ev.type === 'release') {
    if (ev.action === 'talk' && ptt && ptt.button === ev.button) {
      ptt = null;
      if (pttSends(ev.heldMs) && voice.state === 'rec') void stopListening(true);
    }
    return;
  }
  if (ev.type === 'press') {
    h?.poke?.();
    act(ev.action, ev);
  }
}

const SECURE = { talk: 'talk', send: 'answer', cancel: 'cancel' };

function act(action, ev) {
  // Secure dictation's dialog has the controls while it is open (web/dictate.js), as it has the clicker's.
  if (h.dictating?.()) {
    if (SECURE[action]) h.dictateAction?.(SECURE[action]);
    return;
  }
  const dir = action.startsWith('focus-') ? action.slice(6) : null;
  if (legend && (action === 'legend' || (action === 'cancel' && idle()))) return closeLegend();
  if (legend && dir) return moveFocus(dir);
  if (legend && action === 'talk' && focusOk()) return activate(focus.el);
  // A dialog (Settings) is modal: the D-pad and A move through it, B closes it, the sticks scroll it; nothing else.
  const dlg = dialogOpen();
  if (dlg) {
    if (dir) return moveFocus(dir);
    if (action === 'talk') return focusOk() ? activate(focus.el) : moveFocus('down');
    if (action === 'cancel') return dlg.close();
    return;
  }
  if (dir) return moveFocus(dir);
  switch (action) {
    case 'legend':
      return openLegend();
    case 'talk':
      if (voice.state === 'rec') return void stopListening(true);
      if (!idle()) return;
      if (focusOk()) return activate(focus.el);
      if (h.reviewing?.()) {
        if (h.point?.active?.()) h.point.talk();
        else h.talkToItem();
      } else h.talkToAssistant();
      ptt = { button: ev.button };
      return;
    case 'send': {
      if (voice.state === 'rec') return void stopListening(true);
      if (!idle()) return;
      const input = document.getElementById('input');
      if (input?.value.trim()) return document.getElementById('composer')?.requestSubmit();
      return toast(`Nothing to send · ${buttonShort(buttonsFor(cfg.buttons, 'talk')[0] ?? 0)} starts dictation`, 2000);
    }
    case 'cancel':
      if (!idle()) return void stopListening(false);
      if (focus) return clearFocus();
      if (h.point?.active?.()) return h.point.set(false);
      if (h.reviewing?.()) return h.reviewMode();
      if (isSpeaking()) return stopSpeaking();
      return;
    case 'review':
      if (!idle()) return;
      clearFocus();
      return h.reviewMode();
    case 'prev-tab':
    case 'next-tab':
      if (!idle()) return; // never switch items mid-sentence
      clearFocus();
      return h.step(action === 'prev-tab' ? -1 : 1);
    case 'approve':
    case 'changes':
      if (!idle()) return toast('Send or cancel the dictation first', 2000);
      return action === 'approve' ? h.approve() : h.changes();
  }
}

// ---- scrolling ----

const SCROLLS = /^(auto|scroll|overlay)$/;
/** root itself when it scrolls, else its largest scrolling descendant. */
function scrollerIn(root) {
  if (!root) return null;
  const can = (x) => x.scrollHeight - x.clientHeight > 2 && SCROLLS.test(getComputedStyle(x).overflowY);
  if (can(root)) return root;
  let best = null;
  let area = 0;
  for (const x of [...root.querySelectorAll('*')].slice(0, 3000)) {
    if (!can(x)) continue;
    const a = x.clientWidth * x.clientHeight;
    if (a > area) (best = x), (area = a);
  }
  return best;
}

let pokedAt = 0;
function scroll(target, px) {
  // Scrolling is activity too (the break reminders' beat), at most once a second.
  if (performance.now() - pokedAt > 1000) (pokedAt = performance.now()), h?.poke?.();
  carry[target] += px;
  const whole = Math.trunc(carry[target]);
  if (!whole) return;
  carry[target] -= whole;
  const dlg = dialogOpen();
  if (dlg) return scrollerIn(dlg)?.scrollBy({ top: whole, behavior: 'instant' });
  if (legend && target === 'canvas') return scrollerIn(legend)?.scrollBy({ top: whole, behavior: 'instant' });
  if (target === 'chat') return document.getElementById('messages')?.scrollBy({ top: whole, behavior: 'instant' });
  canvasScroll(whole);
}

function canvasScroll(px) {
  const f = h.frame?.();
  if (!f?.el) return scrollerIn(document.getElementById('canvas-body'))?.scrollBy({ top: px, behavior: 'instant' });
  // The phone's live view swipes in steps (web/phonekeys.js); a quarter page per 160 px of stick.
  if (isPhoneView(h.item?.())) {
    phoneCarry += px;
    if (Math.abs(phoneCarry) < 160) return;
    const d = Math.sign(phoneCarry);
    phoneCarry = 0;
    if (phoneScroll(d, 0.25)) return;
  }
  let doc = null;
  try {
    doc = f.el.contentDocument;
  } catch {}
  if (doc?.documentElement) return pageScroller(doc).scrollBy({ top: px, behavior: 'instant' });
  // Cross-origin (canvas pages always are): the page's bridge scrolls its own scroller (web/bridge.js).
  f.el.contentWindow?.postMessage({ upa: 'scroll', px }, '*');
}

// ---- the D-pad's focus ring ----

const PANEL_TARGETS = ['#item-tabs > button', '.review-ctl button', '.review-approval button', '.approval-bar button', '.msg.card.approval.pending button', '.msg.card.approval.pending a', '.ps-bar button', '.ps-pin', '.toast-act', '#btn-talk', '#btn-mic', '#send'].join(',');
const DIALOG_TARGETS = 'button, a[href], select, input:not([type=hidden]), textarea, [tabindex]:not([tabindex="-1"])';

function visible(e) {
  if (e.disabled || !e.getClientRects().length || e.closest('[hidden], [inert]')) return false;
  const r = e.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden';
}

function targets() {
  const dlg = dialogOpen();
  const root = legend ?? dlg ?? document;
  const sel = legend ? 'button' : dlg ? DIALOG_TARGETS : PANEL_TARGETS;
  return [...root.querySelectorAll(sel)].filter(visible);
}

const focusOk = () => !!focus && focus.el.isConnected && visible(focus.el) && performance.now() - focus.at < FOCUS_MS && (!legend || legend.contains(focus.el)) && (!dialogOpen() || dialogOpen().contains(focus.el));

function setFocus(e) {
  clearFocus();
  focus = { el: e, at: performance.now() };
  e.classList.add('gp-focus');
  try {
    e.focus({ preventScroll: true, focusVisible: false });
  } catch {}
  e.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
}
function clearFocus() {
  focus?.el.classList.remove('gp-focus');
  focus = null;
}

function moveFocus(dir) {
  const list = targets();
  if (!list.length) return toast('Nothing to move to here', 1500);
  const rects = list.map((e) => {
    const r = e.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  });
  const from = focusOk() ? list.indexOf(focus.el) : -1;
  const i = nextFocus(rects, from, dir);
  if (i >= 0) setFocus(list[i]);
}

const DECIDE = /^(approve|request changes)$/i;
/** A: press the focused control. A decision on an approval is never one press: Menu / View held, as everywhere. */
function activate(e) {
  if (e.matches('button') && DECIDE.test(e.textContent.trim()) && e.closest('.approval, .approval-bar')) {
    const approve = /^approve$/i.test(e.textContent.trim());
    const b = buttonsFor(cfg.buttons, approve ? 'approve' : 'changes')[0];
    return toast(b === undefined ? 'Set a button for it in Settings → Gamepad' : `Hold ${buttonLabel(b)} for ${HOLD_MS / 1000} s to ${approve ? 'approve' : 'request changes'}`, 2500);
  }
  if (e.matches('input, textarea, select')) return e.focus();
  focus.at = performance.now();
  e.click();
  if (!e.isConnected) clearFocus();
}

// ---- the hold ring ----

function showRing(action, progress) {
  if (!ring) {
    ring = el('div', { class: 'gp-hold', role: 'status', 'aria-live': 'polite' },
      el('span', { class: 'gp-ring', 'aria-hidden': 'true' }),
      el('span', { class: 'gp-hold-text' }));
    document.body.append(ring);
  }
  ring.dataset.action = action;
  ring.classList.remove('done');
  ring.style.setProperty('--p', String(Math.round(progress * 100)));
  ring.querySelector('.gp-hold-text').textContent = `${action === 'approve' ? 'Approve' : 'Request changes'} · keep holding`;
}
function hideRing(done) {
  if (!ring) return;
  const r = ring;
  ring = null;
  if (!done) return r.remove();
  r.classList.add('done');
  r.style.setProperty('--p', '100');
  r.querySelector('.gp-hold-text').textContent = r.dataset.action === 'approve' ? 'Approve' : 'Request changes';
  setTimeout(() => r.remove(), 700);
}

// ---- the legend ----

const STICKS = [
  ['L', 'Left stick ↕', 'Scroll the chat'],
  ['R', 'Right stick ↕', 'Scroll the canvas / the reviewed item'],
];

function chips(buttons) {
  return buttons.length ? buttons.map((b) => el('span', { class: 'gp-btn', 'data-b': String(b), title: buttonLabel(b) }, buttonShort(b))) : [el('span', { class: 'gp-none' }, 'not set')];
}

export function legendNode() {
  const rows = ACTIONS.filter(([a]) => !a.startsWith('focus-')).map(([a, label]) => el('div', { class: `gp-row${a === 'approve' || a === 'changes' ? ' hold' : ''}`, 'data-action': a }, el('span', { class: 'gp-chips' }, chips(buttonsFor(cfg.buttons, a))), el('span', {}, label)));
  const dpad = ['focus-up', 'focus-down', 'focus-left', 'focus-right'].flatMap((a) => buttonsFor(cfg.buttons, a));
  return el('div', { class: 'gp-legend-body' },
    el('div', { class: 'gp-col' },
      el('h4', {}, 'Sticks'),
      STICKS.map(([s, name, what]) => el('div', { class: 'gp-row' }, el('span', { class: 'gp-chips' }, el('span', { class: 'gp-btn stick', title: name }, `${s} ↕`)), el('span', {}, what))),
      el('div', { class: 'gp-row' }, el('span', { class: 'gp-chips' }, dpad.length === 4 && dpad.join() === '12,13,14,15' ? el('span', { class: 'gp-btn dpad', title: 'D-pad' }, '✚') : chips(dpad)), el('span', {}, `D-pad: move the focus (cards, tabs, pins) · ${buttonShort(buttonsFor(cfg.buttons, 'talk')[0] ?? 0)} presses it`)),
      el('p', { class: 'gp-note' }, 'Approve and request changes need a full 1 s hold: a ring fills while you hold. B cancels a dictation that went wrong.')),
    el('div', { class: 'gp-col' }, el('h4', {}, 'Buttons'), rows));
}

function openLegend() {
  if (legend) return;
  const close = el('button', { type: 'button', class: 'ghost icon-btn gp-close', 'aria-label': 'Close the legend', title: 'Close (B)', onclick: () => closeLegend() }, icon('x'));
  legend = el('div', { class: 'gp-legend', role: 'dialog', 'aria-label': 'Gamepad buttons' },
    el('div', { class: 'gp-legend-card' },
      el('div', { class: 'gp-head' }, icon('gamepad-2'), el('b', {}, 'Gamepad'), el('span', { class: 'gp-pad' }, pad ? padName(pad.id) : 'no pad seen yet'), close),
      legendNode(),
      el('div', { class: 'gp-foot' },
        el('button', { type: 'button', class: 'gp-remap', onclick: () => (closeLegend(), h?.settings?.('gamepad')) }, icon('sliders-horizontal'), 'Remap buttons'),
        el('button', { type: 'button', onclick: () => closeLegend() }, 'Close'))));
  legend.addEventListener('click', (e) => e.target === legend && closeLegend());
  document.body.append(legend);
}
function closeLegend() {
  legend?.remove();
  legend = null;
  if (focus && !focus.el.isConnected) clearFocus();
}

// ---- Settings → Gamepad (the remap screen) ----

/** The remap section for Settings (web/settings.js). Repaints itself; stops listening once it leaves the page. */
export function padSettings() {
  let waiting = null; // the action whose button is being captured
  let waitT = null;
  const status = el('div', { class: 'cl-status gp-status', role: 'status', 'aria-live': 'polite' });
  const list = el('div', { class: 'gp-map' });
  const opts = el('div', { class: 'gp-opts' });
  // Gamepad control on / off (item 99): off, the pad is never read (for playing games with Kriya open).
  const onoff = el('div', { class: 'gp-onoff' });
  const root = el('div', { class: 'gp-settings' },
    onoff,
    el('p', { class: 'small muted' }, 'Kriya reads the pad only while its window is in front: never while it is minimised, in game mode or another app has the focus. Off: never at all.'),
    status,
    el('p', { class: 'small muted' }, 'Choose what each button does: press Change (A on the focused row), then the button on the pad. Approve and request changes always need a 1 s hold. The sticks stay fixed: left scrolls the chat, right the canvas. Saved in this browser.'),
    list, opts);

  const stopWaiting = () => {
    clearTimeout(waitT);
    waiting = null;
    captureCb = null;
    engine.capture(false);
  };
  const paint = () => {
    status.dataset.state = !cfg.enabled ? 'idle' : pad ? 'seen' : blocked ? 'idle' : 'never';
    const why = cfg.enabled && gateWhy && gateWhy !== 'another window has the focus' ? ` · paused: ${gateWhy}` : '';
    status.replaceChildren(el('span', { class: 'dot' }), !cfg.enabled ? 'Gamepad control is off: Kriya ignores the pad' : pad ? `Connected: ${padName(pad.id)}${pad.standard ? '' : ' (not the standard layout)'}${why}` : blocked ? 'This page may not read gamepads here: update the launchpad (its frame must allow "gamepad")' : 'No gamepad seen yet: connect it and press any button');
    list.hidden = opts.hidden = !cfg.enabled;
    list.replaceChildren(...ACTIONS.map(([a, label]) => {
      const mine = waiting === a;
      return el('div', { class: `gp-maprow${mine ? ' waiting' : ''}`, 'data-action': a },
        el('span', { class: 'gp-label' }, label),
        el('span', { class: 'gp-chips' }, mine ? el('span', { class: 'gp-wait' }, 'Press a button on the pad…') : chips(buttonsFor(cfg.buttons, a))),
        el('button', { type: 'button', class: 'ghost small gp-change', 'aria-label': mine ? `Stop choosing a button for ${label}` : `Change the button for ${label}`, onclick: () => (mine ? (stopWaiting(), paint()) : capture(a)) }, mine ? 'Cancel' : 'Change'));
    }));
    const seg = (label, cur, values, set) => el('div', { class: 'set-row' }, el('b', {}, label),
      el('div', { class: 'seg', role: 'radiogroup', 'aria-label': label }, values.map(([v, l]) => el('button', { type: 'button', role: 'radio', 'aria-checked': String(v === cur), class: v === cur ? 'on' : '', onclick: () => set(v) }, l))));
    onoff.replaceChildren(seg('Gamepad control', cfg.enabled ? 'on' : 'off', [['on', 'On'], ['off', 'Off']], (v) => setPadEnabled(v === 'on')));
    opts.replaceChildren(
      seg('Stick speed', cfg.speed, Object.keys(SPEEDS).map((s) => [s, s[0].toUpperCase() + s.slice(1)]), (v) => save({ ...cfg, speed: v })),
      seg('Stick direction', cfg.invert ? 'inv' : 'nat', [['nat', 'Down scrolls down'], ['inv', 'Inverted']], (v) => save({ ...cfg, invert: v === 'inv' })),
      el('div', { class: 'gp-actions' },
        el('button', { type: 'button', class: 'ghost', onclick: () => (dialogOpen()?.close(), openLegend()) }, icon('gamepad-2'), 'Show the legend'),
        el('button', { type: 'button', class: 'ghost', onclick: () => save({ ...cfg, buttons: { ...DEFAULT_MAP } }) }, icon('rotate-ccw'), 'Reset to defaults')));
  };
  const capture = (a) => {
    stopWaiting();
    waiting = a;
    engine.capture(true);
    captureCb = (b) => {
      const label = actionLabel(a);
      stopWaiting();
      save({ ...cfg, buttons: assign(cfg.buttons, a, b) });
      toast(`${buttonLabel(b)}: ${label}`, 2500);
    };
    // Nothing pressed within 10 s: give up (a pad-only user has no other way out).
    waitT = setTimeout(() => (stopWaiting(), paint()), 10_000);
    paint();
  };
  const save = (next) => {
    setPadConfig(next);
    paint();
  };
  const off = onPadChange(paint);
  paint();
  /** Settings closed: stop capturing and listening. */
  root.cleanup = () => (stopWaiting(), off());
  return root;
}

export const padConfig = () => structuredClone(cfg);
export function setPadConfig(next) {
  cfg = savePadConfig(storage(), next);
  engine.setConfig(cfg);
  changed();
  reconsider();
  return padConfig();
}
/** Gamepad control on / off (Settings → Gamepad; desktop_window {gamepad} through web/desk.js). Saved. */
export function setPadEnabled(on) {
  const was = cfg.enabled;
  setPadConfig({ ...cfg, enabled: on !== false });
  if (was !== cfg.enabled) toast(cfg.enabled ? 'Gamepad control on' : 'Gamepad control off: Kriya ignores the pad', 2500);
  // Kriya Desktop's PS / Guide wake button follows it (item 101). Only on an explicit change, never on load: another
  // agent's panel with its own (per-origin) setting must not turn it back on.
  try {
    window.UPADesk?.gamepad?.(cfg.enabled)?.catch?.(() => {});
  } catch {}
  return cfg.enabled;
}
export const onPadChange = (f) => (listeners.add(f), () => listeners.delete(f));
export const padStatus = () => ({ pad: pad ? { ...pad, name: padName(pad.id) } : null, blocked, enabled: cfg.enabled, polling: running, why: gateWhy });

/**
 * Wire the gamepad. handlers = { toast, talkToAssistant, talkToItem, step, reviewMode, reviewing, approve, changes,
 * frame() → {el} | null, item() → the frame's canvas item, point?, dictating?, dictateAction?, settings?(tab), poke? }.
 */
export function initGamepad(handlers) {
  h = handlers;
  if (typeof navigator.getGamepads !== 'function') return;
  addEventListener('gamepadconnected', () => {
    seen = true;
    if (padGate().on) gestureAt = performance.now();
    if (reconsider()) poll();
  });
  addEventListener('gamepaddisconnected', () => running && poll());
  // What decides whether the panel is in use: the window's focus, the page's visibility, the launchpad showing or
  // hiding this panel, and Kriya Desktop's window (minimised, dot, game, focus).
  addEventListener('focus', reconsider);
  addEventListener('blur', reconsider);
  document.addEventListener('visibilitychange', reconsider);
  onShownChange(reconsider);
  addEventListener('upa-desk-window', (e) => setDeskWindow(e.detail));
  try {
    window.UPADesk?.onWindow?.(setDeskWindow);
    window.UPADesk?.windowState?.()?.then?.(setDeskWindow, () => {});
  } catch {}
  // While stopped, a cheap re-check (the pad itself isn't read) catches a focus that came back without an event.
  setInterval(() => !running && reconsider(), RECHECK_MS);
  // A pad connected before this page loaded shows up on its first button press (the browser's rule) or right away.
  if (padGate().on && readPads().length) seen = true;
  reconsider();
}
