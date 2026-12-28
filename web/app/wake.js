// Keep the screen awake (0.4.11 MV1): the panel's wiring of web/wakelock.js. A take being recorded or sent, a reply
// being spoken and the assistant thinking about something said here each hold the lock; a tap or a key keeps it for a
// minute after (5 minutes in voice-only mode, web/app/voice-only.js). Settings → Voice → Keep screen awake
// (web/voiceprefs.js) turns it off or on for as long as the panel is open; a change applies at once.
import { onSpeaking, onVoice } from '/ui/voice.js';
import { keepAwake, onVoicePrefs } from '/ui/voiceprefs.js';
import { createWakeLock } from '/ui/wakelock.js';
import { S } from '/ui/app/state.js';

// The linger can be shortened in this browser (localStorage upa.wakeLingerMs: the tests do, to see it released).
let shortLinger = 0;
try {
  shortLinger = Math.max(0, Number(localStorage.getItem('upa.wakeLingerMs')) || 0);
} catch {}

/** How long the screen stays awake after the last interaction in voice-only mode. */
export const VOICE_ONLY_LINGER_MS = shortLinger || 5 * 60_000;

export const wake = createWakeLock({ mode: keepAwake, ...(shortLinger ? { lingerMs: shortLinger } : {}) });
// For tests and the Settings row: what the lock is doing now.
window.kriyaWake = wake;

const held = (reason, on) => (on ? wake.hold(reason) : wake.drop(reason));

/**
 * Boot (app.js; the OS view: web/universe/universe.js): follow the recorder, the speech, the assistant's turn and the
 * user's taps and keys. thinking(): is the assistant busy with something said here?
 */
export function wireWake({ thinking = () => S.voiceTurn && S.master?.status === 'working' } = {}) {
  onVoice((v) => {
    held('rec', v.state === 'rec');
    held('sending', v.state === 'busy');
  });
  onSpeaking((on) => held('speaking', on));
  // Thinking about what was said here (a voice turn): until the turn ends and its reply is read.
  setInterval(() => held('thinking', thinking()), 1000);
  const poke = () => wake.poke(S.voiceOnly ? VOICE_ONLY_LINGER_MS : undefined);
  addEventListener('pointerdown', poke, { capture: true, passive: true });
  addEventListener('keydown', poke, { capture: true, passive: true });
  // A tap or a key inside a frame (an app of the OS view, a canvas page, VS Code) is never heard here, but the browser counts
  // it as the user's activity on this page too, for a few seconds (OSWAKE1).
  setInterval(() => document.activeElement?.tagName === 'IFRAME' && navigator.userActivation?.isActive && poke(), 1000);
  onVoicePrefs((k) => k === 'keepAwake' && wake.sync());
  wake.sync(); // 'always': from the start
}
