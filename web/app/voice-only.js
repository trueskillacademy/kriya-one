// Voice-only mode (0.4.11 MV2, backlog B2): the whole screen is one large button. Tap to talk, tap again to send; the
// state under it (listening · sending · thinking · speaking), the reply spoken back (the panel's own voice: the server's
// TTS or this browser's) with the last exchange small below, a × (or a swipe down or sideways) to cancel, Repeat, and
// "Full panel" to go back. Taken from the Android app's voice screen (kriya-android VoiceActivity, MicView, MicStates);
// the state machine is web/voiceonlylib.js. Open from the ⋯ menu, the bar's button on a phone, or Settings → Voice;
// it opens again when the panel was left in it (web/voiceprefs.js). The screen stays awake while it is open and for 5
// minutes after the last thing that happened (web/app/wake.js).
import { icon } from '/ui/icons.js';
import { handsFree, handsFreeState, isSpeaking, onHandsFree, onSpeaking, onVoice, recalibrateHandsFree, repeatSpoken, setHandsFree, stopSpeaking, voice } from '/ui/voice.js';
import { buttonLabel, cancellable, lastExchange, phaseHint, phaseLine, phaseOf, swipeCancels, tapAction } from '/ui/voiceonlylib.js';
import { handsFreeAutoSend, saveVoiceOnly, setVoiceOnlyMode, voiceOnlyMode, voiceOnlySaved } from '/ui/voiceprefs.js';
import { h, toast } from '/ui/app/dom.js';
import { S } from '/ui/app/state.js';
import { talkToAssistant, voiceActions } from '/ui/app/talk.js';
import { VOICE_ONLY_LINGER_MS, wake } from '/ui/app/wake.js';

const FAILED = /^(Not sent|Heard nothing|Too short)/;
const ICON = { ready: 'mic', listening: 'send', sending: 'loader-circle', thinking: 'loader-circle', speaking: 'volume-2', error: 'mic' };

let $root = null;
let els = null;
let tick = null;
let opener = null; // the control that opened it: the focus goes back there
let shown = { phase: '', line: '', hint: '', said: '', heard: '', label: '', mode: '', cal: false };
let vomMode = voiceOnlyMode(); // 'tap' | 'hands-free'

function applyVomMode(next, { startSession = true } = {}) {
  vomMode = setVoiceOnlyMode(next);
  syncModeTabs();
  if (!S.voiceOnly) return;
  if (vomMode === 'hands-free') {
    // Independent of any other setting: choosing Hands-free shows the calibration pop-up then starts listening.
    if (startSession) void setHandsFree(true, talkToAssistant, { calibrate: true });
  } else {
    // Tap to talk: stop hands-free unless the user turned on global hands-free outside voice-only mode.
    if (!handsFreeAutoSend() && handsFree()) void setHandsFree(false);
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
  const repeat = h('button', { type: 'button', class: 'vom-repeat ghost', onclick: () => (wake.poke(VOICE_ONLY_LINGER_MS), isSpeaking() ? stopSpeaking() : repeatSpoken() || toast('Nothing to repeat yet', 1800)) }, icon('rotate-ccw'), h('span', {}, 'Repeat'));
  const recal = h('button', { type: 'button', class: 'vom-recal ghost', 'data-vom-recalibrate': '', hidden: vomMode !== 'hands-free', onclick: () => (wake.poke(VOICE_ONLY_LINGER_MS), recalibrateHandsFree() || void setHandsFree(true, talkToAssistant, { calibrate: true })) }, icon('refresh-cw'), h('span', {}, 'Re-calibrate'));
  const exit = h('button', { type: 'button', class: 'vom-exit', 'aria-label': 'Back to the full panel', onclick: () => setVoiceOnly(false) }, icon('panel-top'), h('span', {}, 'Full panel'));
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
  return phaseOf({ voiceState: voice.state, speaking: isSpeaking(), thinking: S.master?.status === 'working', failed: voice.state === 'idle' && FAILED.test(voice.status ?? '') });
}

function render() {
  if (!$root || $root.hidden) return;
  const phase = phaseNow();
  const calibrating = vomMode === 'hands-free' && handsFreeState().phase === 'calibrating';
  const secs = phase === 'listening' ? (performance.now() - voice.startedAt) / 1000 : 0;
  // The recorder's own words while it has them ("Sent to the assistant", "Cancelled, nothing sent"), else the phase's.
  const hint = phase !== 'listening' && !calibrating && voice.status && !/^Sending|^Finishing|^Transcribing|^Finalizing/.test(voice.status)
    ? voice.status
    : phaseHint(phase, { mode: vomMode, calibrating });
  const { said, heard } = lastExchange(S.chat);
  const now = { phase, line: phaseLine(phase, secs, { calibrating }), hint, said, heard, label: buttonLabel(phase), name: S.brand?.name || 'Assistant', mode: vomMode, cal: calibrating };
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
    wake.poke(VOICE_ONLY_LINGER_MS);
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
}

function tapped() {
  const act = tapAction(phaseNow());
  wake.poke(VOICE_ONLY_LINGER_MS);
  if (act === 'send') voiceActions.send();
  else if (act === 'start') {
    if (isSpeaking()) stopSpeaking();
    voiceActions.start();
  }
  render();
}

function cancelled() {
  const phase = phaseNow();
  if (phase === 'speaking') stopSpeaking();
  else voiceActions.cancel();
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
    toast('Cancelled', 1200);
  });
  area.addEventListener('click', (e) => swallow && (e.stopPropagation(), e.preventDefault(), (swallow = false)), true);
}

// Esc: the panel's own meaning (web/clicker.js: it cancels a take, silences a reply); it never leaves voice-only mode,
// which only "Full panel" does (a key pressed to stop a reply shouldn't also throw the user out of the mode).

/** The page behind it is inert while it is open (no focus, no taps reach it). */
const behind = () => [document.querySelector('.ts-skip-link'), document.querySelector('header.top'), document.querySelector('main.layout'), document.getElementById('review-dock')].filter(Boolean);

/** Voice-only mode on or off (saved in this browser: the panel opens in it again). */
export function setVoiceOnly(on, { save = true } = {}) {
  on = !!on;
  if (!$root) build();
  if (save) saveVoiceOnly(on);
  if (S.voiceOnly === on) return;
  S.voiceOnly = on;
  document.documentElement.classList.toggle('voice-only-on', on);
  for (const el of behind()) el.inert = on;
  $root.hidden = !on;
  syncToggle();
  if (on) {
    opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    shown = { phase: '', line: '', hint: '', said: '', heard: '', label: '', mode: '', cal: false };
    vomMode = voiceOnlyMode();
    syncModeTabs();
    if (vomMode === 'hands-free') void setHandsFree(true, talkToAssistant, { calibrate: true });
    render();
    tick = setInterval(render, 250);
    wake.poke(VOICE_ONLY_LINGER_MS);
    els.big.focus({ preventScroll: true });
  } else {
    clearInterval(tick);
    tick = null;
    if (!handsFreeAutoSend() && handsFree()) void setHandsFree(false);
    const back = opener && opener.isConnected && !opener.closest('[inert]') ? opener : document.getElementById('btn-voice-only')?.checkVisibility?.() ? document.getElementById('btn-voice-only') : document.getElementById('btn-mic');
    back?.focus({ preventScroll: true });
  }
}
export const voiceOnlyOn = () => S.voiceOnly;

// The bar's button (shown on phones: web/style.css): pressed while voice-only mode is on.
const $btn = document.getElementById('btn-voice-only');
function syncToggle() {
  $btn?.setAttribute('aria-pressed', String(S.voiceOnly));
}
if ($btn) {
  $btn.replaceChildren(icon('audio-lines'), h('span', { class: 'lbl' }, 'Voice'));
  $btn.onclick = () => setVoiceOnly(!S.voiceOnly);
}

/** Boot (app.js): follow the voice; open voice-only mode again when this browser was left in it. */
export function wireVoiceOnly() {
  onVoice(() => S.voiceOnly && render());
  onSpeaking(() => S.voiceOnly && render());
  onHandsFree(() => S.voiceOnly && render());
  if (voiceOnlySaved()) setVoiceOnly(true, { save: false });
  syncToggle();
}
