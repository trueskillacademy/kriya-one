// Keep the screen awake (0.4.11 MV1): the panel's wiring of web/wakelock.js. A take being recorded or sent, a reply
// being spoken and the assistant working on something asked here (said, or typed: WAKELOCK2) each hold the lock; a tap or
// a key keeps it for a minute after (5 minutes in voice-only mode, web/app/voice-only.js). Keep screen awake (Settings →
// Voice, web/voiceprefs.js) turns it off or on for as long as the panel is open; a change applies at once.
import { onSpeaking, onVoice } from '/ui/voice.js';
import { keepAwake, onVoicePrefs } from '/ui/voiceprefs.js';
import { createWakeLock } from '/ui/wakelock.js';
import { S } from '/ui/app/state.js';

// The times can be shortened in this browser (localStorage upa.wakeLingerMs, upa.wakeWorkMs: the tests do, to see it released).
const short = (key) => {
  try {
    return Math.max(0, Number(localStorage.getItem(key)) || 0);
  } catch {
    return 0;
  }
};
const shortLinger = short('upa.wakeLingerMs');

/** How long the screen stays awake after the last interaction in voice-only mode. */
export const VOICE_ONLY_LINGER_MS = shortLinger || 5 * 60_000;
/** How long one request keeps the screen awake at most: a turn that is stuck must not empty the battery. */
export const WORK_MAX_MS = short('upa.wakeWorkMs') || 10 * 60_000;

export const wake = createWakeLock({ mode: keepAwake, ...(shortLinger ? { lingerMs: shortLinger } : {}) });
// For tests and the Settings row: what the lock is doing now.
window.kriyaWake = wake;

const held = (reason, on) => (on ? wake.hold(reason) : wake.drop(reason));

/**
 * Classic: what the assistant works on that was asked in this tab (S.askedAt: web/app/cues.js sent()), or null. A typed
 * request is over when the assistant has been idle for a moment: its turn may begin a little after the one before it.
 */
const IDLE_MS = 5000;
let idleSince = 0;
let last = null;
function askedHere() {
  // The connection is lost (boot.js away): not known, which is not idle. As before, until it is back or WORK_MAX_MS are over.
  if (!S.master) return last;
  if (S.master.status === 'working') {
    idleSince = 0;
    return (last = S.voiceTurn || S.askedAt ? `asked ${S.askedAt}` : null);
  }
  last = null;
  idleSince ||= Date.now();
  if (S.askedAt && Date.now() - Math.max(idleSince, S.askedAt) > IDLE_MS) S.askedAt = 0;
  return null;
}

/**
 * Boot (app.js; the OS view: web/universe/universe.js): follow the recorder, the speech, the assistant's turn and the
 * user's taps and keys. working(): what the assistant works on that was asked here, any text that names it, or null.
 */
export function wireWake({ working = askedHere } = {}) {
  onVoice((v) => {
    held('rec', v.state === 'rec');
    held('sending', v.state === 'busy');
  });
  onSpeaking((on) => held('speaking', on));
  // Working on what was asked here: until the turn ends and its reply is read, or WORK_MAX_MS are over.
  let on = null;
  let from = 0;
  setInterval(() => {
    const what = working() || null;
    if (what !== on) (on = what), (from = Date.now());
    held('thinking', !!on && Date.now() - from < WORK_MAX_MS);
  }, 1000);
  const poke = () => wake.poke(S.voiceOnly ? VOICE_ONLY_LINGER_MS : undefined);
  addEventListener('pointerdown', poke, { capture: true, passive: true });
  addEventListener('keydown', poke, { capture: true, passive: true });
  // A tap or a key inside a frame (an app of the OS view, a canvas page, VS Code) is never heard here, but the browser counts
  // it as the user's activity on this page too, for a few seconds (OSWAKE1).
  setInterval(() => document.activeElement?.tagName === 'IFRAME' && navigator.userActivation?.isActive && poke(), 1000);
  onVoicePrefs((k) => k === 'keepAwake' && wake.sync());
  wake.sync(); // 'always': from the start
}
