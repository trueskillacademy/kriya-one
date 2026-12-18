// Voice-only mode's state machine (0.4.11 MV2), pure so test/voiceonly.test.ts checks it. The screen itself is
// web/app/voice-only.js. Taken from the Android app's voice screen (kriya-android VoiceActivity / MicStates): one big
// button whose colour and ring say the phase, a state line under it ("// listening · 0:04"), a hint that says what a
// tap does now, the last exchange small below, and a tap that always does the obvious next thing (talk, send, talk
// over the thinking, interrupt the reply and talk).

/** @typedef {'ready' | 'listening' | 'sending' | 'thinking' | 'speaking' | 'error'} Phase */
export const PHASES = ['ready', 'listening', 'sending', 'thinking', 'speaking', 'error'];

/**
 * The phase from what the panel knows: voiceState (web/voice.js voice.state: 'idle' | 'rec' | 'busy'), speaking (a reply
 * is being spoken), thinking (the assistant is working on what was said), failed (the last take failed, still shown).
 * @returns {Phase}
 */
export function phaseOf({ voiceState = 'idle', speaking = false, thinking = false, failed = false } = {}) {
  if (voiceState === 'rec') return 'listening';
  if (voiceState === 'busy') return 'sending';
  if (speaking) return 'speaking';
  if (thinking) return 'thinking';
  if (failed) return 'error';
  return 'ready';
}

/**
 * What a tap on the big button does in a phase: 'start' a take, 'send' it, or nothing while it is being sent.
 * Thinking: talk over it (a new take, as on Android). Speaking: the take cuts the reply (web/voice.js barge-in).
 * @returns {'start' | 'send' | 'none'}
 */
export function tapAction(phase) {
  if (phase === 'listening') return 'send';
  if (phase === 'sending') return 'none';
  return 'start';
}

/** Can the take be cancelled (the × and a swipe)? While recording or sending; while speaking it stops the reply. */
export const cancellable = (phase) => phase === 'listening' || phase === 'sending' || phase === 'speaking';

const LABEL = { ready: 'ready', listening: 'listening', sending: 'sending', thinking: 'thinking', speaking: 'speaking', error: 'not sent' };
const HINT = { ready: 'Tap to talk', listening: 'Tap to send', sending: 'Sending what you said…', thinking: 'Tap to talk over it', speaking: 'Tap to interrupt and talk', error: 'Tap to try again' };
export const clock = (secs) => `${Math.floor(secs / 60)}:${String(Math.floor(secs % 60)).padStart(2, '0')}`;

/** The state line under the button: "// listening · 0:04" (the time only while recording). */
export const phaseLine = (phase, secs = 0, { calibrating = false } = {}) =>
  calibrating ? '// calibrating' : `// ${LABEL[phase] ?? phase}${phase === 'listening' ? ` · ${clock(secs)}` : ''}`;
/** What a tap does now, in words (adapts for Hands-free mode and calibration). */
export function phaseHint(phase, { mode = 'tap', calibrating = false } = {}) {
  if (calibrating) return 'Calibrating background noise…';
  if (mode === 'hands-free') {
    if (phase === 'ready') return 'Just start talking — sends when you pause';
    if (phase === 'listening') return 'Listening — sends when you pause (or tap to send)';
  }
  return HINT[phase] ?? '';
}
/** The big button's accessible name: the phase and what a tap does. */
export const buttonLabel = (phase) => (phase === 'sending' ? 'Sending…' : `${HINT[phase]}${phase === 'ready' ? '' : ` (${LABEL[phase]})`}`);

/**
 * A swipe on the screen cancels (as the × does) when it is long enough and mostly one way: dx, dy in CSS pixels.
 * Down or sideways, at least 80 px; an upward swipe is left to the page (it may be a scroll of the reply).
 */
export function swipeCancels({ dx = 0, dy = 0 } = {}, phase = 'listening') {
  if (!cancellable(phase)) return false;
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (Math.max(ax, ay) < 80) return false;
  if (ay > ax) return dy > 0 && ay > ax * 1.5;
  return ax > ay * 1.5;
}

/**
 * The last exchange (as the Android app's "you › / agent ‹" card): the user's newest message and the newest reply
 * after it (none yet while it thinks); with no message of the user's, the newest reply alone. chat: S.chat.
 */
export function lastExchange(chat = []) {
  const isReply = (m) => m.role === 'assistant' && !!(m.meta?.say || m.text);
  const u = chat.findLastIndex((m) => m.role === 'user' && !!m.text);
  const said = chat.slice(u + 1).findLast(isReply) ?? null;
  return { said: said ? String(said.meta?.say || said.text) : '', heard: u >= 0 ? String(chat[u].text) : '' };
}
