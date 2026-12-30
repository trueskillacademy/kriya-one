// Voice-only mode (0.4.11 MV2, backlog B2) in Classic: the whole screen is one large button (web/voiceonlyview.js, which the OS
// view shows too), with the reply spoken back (the panel's own voice: the server's TTS or this browser's) and "Full panel" to
// go back. Taken from the Android app's voice screen (kriya-android VoiceActivity, MicView, MicStates). Open from the ⋯
// menu, the bar's button on a phone, or Settings → Voice; it opens again when the panel was left in it (web/voiceprefs.js).
// The screen stays awake while it is open and for 5 minutes after the last thing that happened (web/app/wake.js).
import { icon } from '/ui/icons.js';
import { handsFree, recalibrateHandsFree, setHandsFree } from '/ui/voice.js';
import { initVoiceOnlyView, showVoiceOnly } from '/ui/voiceonlyview.js';
import { handsFreeAutoSend, saveVoiceOnly, voiceOnlySaved } from '/ui/voiceprefs.js';
import { h, toast } from '/ui/app/dom.js';
import { S } from '/ui/app/state.js';
import { talkToAssistant, voiceActions } from '/ui/app/talk.js';
import { VOICE_ONLY_LINGER_MS, wake } from '/ui/app/wake.js';

initVoiceOnlyView({
  start: () => voiceActions.start(), send: () => voiceActions.send(), cancel: () => voiceActions.cancel(),
  // Independent of any other setting: choosing Hands-free shows the calibration pop-up then starts listening. Off again
  // unless the user turned on hands-free outside voice-only mode.
  hands: (on) => (on ? void setHandsFree(true, talkToAssistant, { calibrate: true }) : !handsFreeAutoSend() && handsFree() && void setHandsFree(false)),
  recalibrate: recalibrateHandsFree,
  chat: () => S.chat, thinking: () => S.master?.status === 'working', name: () => S.brand?.name || 'Assistant', toast,
  awake: () => wake.poke(VOICE_ONLY_LINGER_MS),
  back: { label: 'Back to the full panel', text: 'Full panel' }, leave: () => setVoiceOnly(false),
  behind: () => [document.querySelector('.ts-skip-link'), document.querySelector('header.top'), document.querySelector('main.layout'), document.getElementById('review-dock')].filter(Boolean),
  focusBack: (opener) => (opener ?? (document.getElementById('btn-voice-only')?.checkVisibility?.() ? document.getElementById('btn-voice-only') : document.getElementById('btn-mic')))?.focus({ preventScroll: true }),
  always: true,
});

// Esc: the panel's own meaning (web/clicker.js: it cancels a take, silences a reply); it never leaves voice-only mode,
// which only "Full panel" does (a key pressed to stop a reply shouldn't also throw the user out of the mode).

/** Voice-only mode on or off (saved in this browser: the panel opens in it again). */
export function setVoiceOnly(on, { save = true } = {}) {
  on = !!on;
  if (save) saveVoiceOnly(on);
  if (S.voiceOnly === on) return;
  S.voiceOnly = on;
  syncToggle();
  showVoiceOnly(on);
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

/** Boot (app.js): open voice-only mode again when this browser was left in it. */
export function wireVoiceOnly() {
  if (voiceOnlySaved()) setVoiceOnly(true, { save: false });
  syncToggle();
}
