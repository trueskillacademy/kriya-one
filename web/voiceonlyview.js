// The screen of voice-only mode: Classic's (web/app/voice-only.js) and the OS view's (web/universe/kriya/voiceonly.js). One large
// button over everything: tap to talk, tap again to send; the state under it, the last exchange small below, a × (or a swipe
// down or sideways) to cancel, Repeat, and the way back. The state machine is web/voiceonlylib.js, the look web/voiceonly.css.
import { h } from './app/dom.js';
import { icon } from './icons.js';
import { handsFreeState, isSpeaking, onHandsFree, onSpeaking, onVoice, repeatSpoken, stopSpeaking, voice } from './voice.js';
import { buttonLabel, cancellable, lastExchange, phaseHint, phaseLine, phaseOf, swipeCancels, tapAction } from './voiceonlylib.js';
import { setVoiceOnlyMode, voiceOnlyMode } from './voiceprefs.js';

const FAILED = /^(Not sent|Heard nothing|Too short)/;
const ICON = { ready: 'mic', listening: 'send', sending: 'loader-circle', thinking: 'loader-circle', speaking: 'volume-2', error: 'mic' };

let o = null; // what the page around it gives (initVoiceOnlyView)
let $root = null;
let els = null;
let tick = null;
let on = false;
let opener = null; // the control that opened it: the focus goes back there
let shown = { phase: '', line: '', hint: '', said: '', heard: '', label: '', mode: '', cal: false };
let vomMode = voiceOnlyMode(); // 'tap' | 'hands-free'

function applyVomMode(next, { startSession = true } = {}) {
  vomMode = setVoiceOnlyMode(next);
  syncModeTabs();
  if (!on) return;
  if (vomMode === 'hands-free') {
    // Independent of any other setting: choosing Hands-free shows the calibration pop-up then starts listening.
    if (startSession) o.hands(true);
  } else {
    // Tap to talk: stop hands-free unless the user turned on global hands-free outside voice-only mode.
    o.hands(false);
  }
  render();
}

function syncModeTabs() {
  if (!els?.modes) return;
  for (const b of els.modes.querySelectorAll('[data-vom-mode]')) {
    const on = b.dataset.vomMode === vomMode;
    b.setAttribute('aria-selected', String(on));
    b.classList.toggle('on', on);
    b.tabIndex = on ? 0 : -1;
  }
  if (els.recal) els.recal.hidden = vomMode !== 'hands-free';
}

function build() {
  const big = h('button', { type: 'button', class: 'vom-big', 'data-phase': 'ready', onclick: tapped },
    h('span', { class: 'vom-ring', 'aria-hidden': 'true' }), h('span', { class: 'vom-glyph', 'aria-hidden': 'true' }, icon('mic')));
  const cancel = h('button', { type: 'button', class: 'vom-cancel', 'aria-label': 'Cancel', title: 'Cancel (or swipe down or sideways)', hidden: true, onclick: cancelled }, icon('x'), h('span', {}, 'Cancel'));
  const repeat = h('button', { type: 'button', class: 'vom-repeat ghost', onclick: () => (o.awake(), isSpeaking() ? stopSpeaking() : repeatSpoken() || o.toast('Nothing to repeat yet', 1800)) }, icon('rotate-ccw'), h('span', {}, 'Repeat'));
  const recal = h('button', { type: 'button', class: 'vom-recal ghost', 'data-vom-recalibrate': '', hidden: vomMode !== 'hands-free', onclick: () => (o.awake(), o.recalibrate() || o.hands(true)) }, icon('refresh-cw'), h('span', {}, 'Re-calibrate'));
  const exit = h('button', { type: 'button', class: 'vom-exit', 'aria-label': o.back.label, onclick: () => o.leave() }, icon('panel-top'), h('span', {}, o.back.text));
  const modes = h('div', { class: 'vom-modes', role: 'tablist', 'aria-label': 'Voice mode' },
    h('button', { type: 'button', role: 'tab', class: 'vom-mode', 'data-vom-mode': 'hands-free', 'aria-selected': String(vomMode === 'hands-free'), onclick: () => applyVomMode('hands-free') }, 'Hands-free'),
    h('button', { type: 'button', role: 'tab', class: 'vom-mode', 'data-vom-mode': 'tap', 'aria-selected': String(vomMode === 'tap'), onclick: () => applyVomMode('tap') }, 'Tap to talk'),
  );
  els = {
    big,
    cancel,
    repeat,
    recal,
    modes,
    name: h('span', { class: 'vom-name' }),
    line: h('div', { class: 'vom-line', 'aria-hidden': 'true' }),
    hint: h('div', { class: 'vom-hint', 'aria-hidden': 'true' }),
    live: h('div', { class: 'ts-visually-hidden', role: 'status', 'aria-live': 'polite' }),
    heard: h('p', { class: 'vom-heard' }),
    said: h('p', { class: 'vom-said' }),
  };
  $root = h('section', { id: 'voice-only', class: 'voice-only', role: 'region', 'aria-label': 'Voice-only mode', hidden: true },
    h('div', { class: 'vom-top' }, h('span', { class: 'vom-who' }, icon('audio-lines'), els.name), exit),
    modes,
    h('div', { class: 'vom-centre' }, big, els.line, els.hint, els.live, cancel),
    h('div', { class: 'vom-exchange', tabindex: '0', 'aria-label': 'The last exchange' }, els.heard, els.said),
    h('div', { class: 'vom-actions' }, repeat, recal));
  syncModeTabs();
  swipes($root.querySelector('.vom-centre'));
  document.body.append($root);
}

function phaseNow() {
  return phaseOf({ voiceState: voice.state, speaking: isSpeaking(), thinking: o.thinking(), failed: voice.state === 'idle' && (o.failed?.() || FAILED.test(voice.status ?? '')) });
}

function render() {
  if (!$root || $root.hidden) return;
  const phase = phaseNow();
  const calibrating = vomMode === 'hands-free' && handsFreeState().phase === 'calibrating';
  const secs = phase === 'listening' ? (performance.now() - voice.startedAt) / 1000 : 0;
  // The recorder's own words while it has them ("Sent to the assistant", "Cancelled, nothing sent"), else the phase's.
  const words = o.says?.() || voice.status;
  const hint = o.trouble?.() || (phase !== 'listening' && !calibrating && words && !/^Sending|^Finishing|^Transcribing|^Finalizing/.test(words)
    ? words
    : phaseHint(phase, { mode: vomMode, calibrating }));
  const { said, heard } = lastExchange(o.chat());
  const now = { phase, line: phaseLine(phase, secs, { calibrating }), hint, said, heard, label: buttonLabel(phase), name: o.name(), mode: vomMode, cal: calibrating };
  if (now.phase !== shown.phase) {
    els.big.dataset.phase = phase;
    $root.dataset.phase = phase;
    els.big.querySelector('.vom-glyph').replaceChildren(icon(ICON[phase]));
    els.big.setAttribute('aria-pressed', String(phase === 'listening'));
    els.big.disabled = tapAction(phase) === 'none';
    els.cancel.hidden = !cancellable(phase);
    els.cancel.lastElementChild.textContent = phase === 'speaking' ? 'Stop' : 'Cancel';
    els.cancel.setAttribute('aria-label', phase === 'speaking' ? 'Stop the reply' : 'Cancel the take');
    els.live.textContent = `${phase === 'error' ? 'Not sent' : phase[0].toUpperCase() + phase.slice(1)}. ${hint}`;
    // Something happened: the screen stays awake for a while after it (web/app/wake.js).
    o.awake();
  }
  if (now.label !== shown.label) (els.big.setAttribute('aria-label', now.label), (els.big.title = now.label));
  if (now.line !== shown.line) els.line.textContent = now.line;
  if (now.hint !== shown.hint) els.hint.textContent = now.hint;
  if (now.name !== shown.name) els.name.textContent = now.name;
  if (now.heard !== shown.heard) (els.heard.textContent = heard ? `you › ${heard}` : ''), (els.heard.hidden = !heard);
  if (now.said !== shown.said) {
    els.said.textContent = said ? `‹ ${said}` : '// no exchange yet: tap the button and speak';
    els.said.classList.toggle('empty', !said);
  }
  // The microphone's level as the button's halo while listening (no motion with reduced motion: CSS).
  const lv = phase === 'listening' && voice.level.length ? Math.min(1, voice.level.slice(-6).reduce((a, b) => a + b, 0) / 6 * 2.2) : 0;
  els.big.style.setProperty('--lvl', lv.toFixed(2));
  shown = now;
  clock(phase === 'listening' || calibrating);
}

function tapped() {
  const act = tapAction(phaseNow());
  o.awake();
  if (act === 'send') o.send();
  else if (act === 'start') {
    if (isSpeaking()) stopSpeaking();
    o.start();
  }
  render();
}

function cancelled() {
  const phase = phaseNow();
  if (phase === 'speaking') stopSpeaking();
  else o.cancel();
  render();
  els.big.focus({ preventScroll: true });
}

// A swipe down or sideways on the centre cancels (web/voiceonlylib.js swipeCancels); the click it would end in doesn't count.
function swipes(area) {
  let start = null;
  let swallow = false;
  area.addEventListener('pointerdown', (e) => (start = e.isPrimary ? { x: e.clientX, y: e.clientY, id: e.pointerId } : start));
  area.addEventListener('pointercancel', () => (start = null));
  area.addEventListener('pointerup', (e) => {
    if (!start || e.pointerId !== start.id) return;
    const d = { dx: e.clientX - start.x, dy: e.clientY - start.y };
    start = null;
    if (!swipeCancels(d, phaseNow())) return;
    swallow = true;
    setTimeout(() => (swallow = false), 400);
    cancelled();
    o.toast('Cancelled', 1200);
  });
  area.addEventListener('click', (e) => swallow && (e.stopPropagation(), e.preventDefault(), (swallow = false)), true);
}

/** The clock and the level while something is recorded; always: Classic, whose chat and assistant's state it reads with it. */
function clock(run) {
  run = on && (run || !!o.always);
  if (run === !!tick) return;
  if (run) tick = setInterval(render, 250);
  else clearInterval(tick), (tick = null);
}
export { render as renderVoiceOnly };

/**
 * Once in a page. of: { start(), send(), cancel(), hands(on): hands-free, recalibrate(), chat(), thinking(), name(), toast(text, ms),
 * awake(): something happened, back: { label, text }, leave(), behind(): the elements it covers, focusBack(opener), always,
 * says(): the page's own words, or '', trouble(): why the microphone is off, or '', failed() }
 */
export function initVoiceOnlyView(of) {
  o = of;
  for (const f of [onVoice, onSpeaking, onHandsFree]) f(() => on && render());
}
let covered = [];
export function showVoiceOnly(yes) {
  if (!$root) build();
  if (on === yes) return;
  on = yes;
  document.documentElement.classList.toggle('voice-only-on', on);
  if (on) {
    opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    covered = o.behind().filter((el) => !el.inert); // the page behind it: no focus, no taps reach it
  }
  for (const el of covered) el.inert = on;
  $root.hidden = !on;
  if (on) {
    shown = { phase: '', line: '', hint: '', said: '', heard: '', label: '', mode: '', cal: false };
    vomMode = voiceOnlyMode();
    syncModeTabs();
    if (vomMode === 'hands-free') o.hands(true);
    render();
    clock(false);
    o.awake();
    els.big.focus({ preventScroll: true });
  } else {
    clock(false);
    o.hands(false);
    o.focusBack(opener && opener.isConnected && !opener.closest('[inert]') ? opener : null);
  }
}
/** The mode it is in: 'tap' | 'hands-free'. */
export const voiceOnlyNow = () => vomMode;
