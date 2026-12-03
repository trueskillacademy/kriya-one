// The mic in the message box (Kriya One, 0.4.4 U7): left of Send, inside the box, as in a messaging app. A tap does
// what Talk did (start talking to the assistant; tap again to send), and the icon itself shows the voice's state.
//
// setMicState(state, progress?, why?) is the hook for the voice code (why: for 'loading', added to the tooltip):
//   'ready'        the mic, idle (the default)
//   'loading'      the voice is getting ready (e.g. the speech model downloading); progress 0..1 draws a ring, else
//                  a spinner. Taps still go through (the voice code decides what a tap does while it loads).
//   'listening'    a take is being recorded (red, pulsing; the icon is Send: a tap sends it)
//   'transcribing' the take is being turned into text (a spinner)
// app.js reports the recorder's own states (listening / transcribing / back to ready) through micVoiceState(); a state
// set with setMicState() other than 'ready' wins over those until setMicState('ready') clears it. Both are also on
// window.kriyaMic for code that doesn't import this module.
import { icon } from './icons.js';

export const MIC_STATES = ['ready', 'loading', 'listening', 'transcribing'];
const LABEL = { ready: 'Talk to the assistant (Tab or F8)', loading: 'Voice is loading', listening: 'Listening: tap to send', transcribing: 'Transcribing…' };

let btn = null;
let pub = { state: 'ready', progress: null, why: '' }; // setMicState's
let own = 'ready'; // the recorder's (app.js)

function draw() {
  if (!btn) return;
  const s = pub.state !== 'ready' ? pub.state : own;
  const p = s === 'loading' && typeof pub.progress === 'number' && Number.isFinite(pub.progress) ? Math.min(1, Math.max(0, pub.progress)) : null;
  const why = s === 'loading' ? pub.why || '' : '';
  if (btn.dataset.state === s && btn.dataset.progress === String(p ?? '') && (btn.dataset.why ?? '') === why) return;
  btn.dataset.state = s;
  btn.dataset.progress = String(p ?? '');
  btn.dataset.why = why;
  btn.style.setProperty('--p', String(p ?? 0));
  btn.classList.toggle('has-progress', p !== null);
  const ring = document.createElement('span');
  ring.className = 'cmic-ring';
  ring.setAttribute('aria-hidden', 'true');
  btn.replaceChildren(icon(s === 'listening' ? 'send' : 'mic'), ring);
  // The bar's small voice dot (#voice-status, web/onechrome.css) shows it too: the message box may be out of sight.
  document.getElementById('voice-status')?.setAttribute('data-mic', s);
  const base = s === 'loading' && p !== null ? `${LABEL.loading}: ${Math.round(p * 100)}%` : LABEL[s];
  const label = why ? `${base}: ${why}` : base;
  btn.title = label;
  btn.setAttribute('aria-label', label);
  btn.setAttribute('aria-pressed', String(s === 'listening'));
}

/** The voice code's hook: what the mic shows (see the top of this file). Unknown states are ignored. `why` (for
 *  'loading'): why the voice isn't ready yet, added to the mic's tooltip. */
export function setMicState(state, progress, why) {
  if (!MIC_STATES.includes(state)) return;
  pub = { state, progress: progress ?? null, why: typeof why === 'string' ? why : '' };
  draw();
}
/** app.js: the recorder's state (voice.state 'idle' | 'rec' | 'busy'). */
export function micVoiceState(voiceState) {
  own = voiceState === 'rec' ? 'listening' : voiceState === 'busy' ? 'transcribing' : 'ready';
  draw();
}
/** The keyboard's talk keys for the tooltip ("Tab or F8"; web/shortcuts.js talkKeysText), '' for none. */
export function setTalkKeys(text) {
  LABEL.ready = text ? `Talk to the assistant (${text})` : 'Talk to the assistant';
  if (btn) btn.dataset.state = '';
  draw();
}
/** What the mic shows now (for tests and the voice code). */
export const micState = () => ({ state: btn?.dataset.state ?? (pub.state !== 'ready' ? pub.state : own), progress: pub.state === 'loading' ? pub.progress : null });

/** Put the mic into the message box, before its end (the box keeps its width: the text area gives way). onTap(click). */
export function mountComposerMic(box, onTap) {
  if (btn) return btn;
  btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'btn-mic';
  btn.className = 'cmic';
  btn.addEventListener('click', (e) => (e.preventDefault(), onTap(e)));
  box.append(btn);
  draw();
  return btn;
}

if (typeof window !== 'undefined') window.kriyaMic = { setMicState, micState, states: MIC_STATES };
