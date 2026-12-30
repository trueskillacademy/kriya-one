// Voice-only mode in the OS view: Classic's screen (web/voiceonlyview.js), over everything. Tap to talk and Hands-free are two of
// Kriya's ways to talk, taken for as long as it is open; the way that is chosen in the voice settings stays the chosen one.
// Which of the two, and that it was left open, is the same stored choice as Classic's (web/voiceprefs.js).
import { VOICE_ONLY_LINGER_MS, wake } from '/ui/app/wake.js';
import { initVoiceOnlyView, renderVoiceOnly, showVoiceOnly } from '/ui/voiceonlyview.js';
import { saveVoiceOnly, voiceOnlyMode, voiceOnlySaved } from '/ui/voiceprefs.js';
import { isSpeaking, stopSpeaking } from '/ui/voice.js';

const link = document.createElement('link');
Object.assign(link, { rel: 'stylesheet', href: '/ui/voiceonly.css' });

export function wireVoiceOnly(talk) {
  const { L, feed } = talk;
  const troubled = () => ['refused', 'missing', 'failed', 'silent'].includes(L.mic) || !!L.hold || !!L.app || L.other || !!L.away || L.paused || feed.lost;
  document.head.append(link);
  initVoiceOnlyView({
    start: () => talk.toggle(), send: () => void talk.sendNow(), cancel: () => talk.cancel(),
    hands: (on) => L.voiceOnly && talk.borrow(on ? 'hands' : 'press'),
    recalibrate: () => talk.recalibrate(),
    chat: () => feed.chat, thinking: () => talk.busy(), name: () => 'Kriya', toast: talk.note, awake: () => wake.poke(VOICE_ONLY_LINGER_MS),
    says: () => L.note, trouble: () => (troubled() ? [talk.view().title, talk.view().sub].filter(Boolean).join('. ') : ''),
    back: { label: 'Back to the OS view', text: 'OS view' }, leave: () => set(false),
    behind: () => [...document.body.children].filter((el) => !el.matches('.voice-only, script, dialog')),
    focusBack: (opener) => (opener ?? [...document.querySelectorAll('#kriya .k-orb, #talk .k-orb')].find((b) => b.checkVisibility()))?.focus({ preventScroll: true }),
  });
  talk.on(() => L.voiceOnly && renderVoiceOnly());
  function set(on, save = true) {
    if (save) saveVoiceOnly(on);
    if (!!L.voiceOnly === on) return;
    if (on) (L.voiceOnly = true), talk.borrow(voiceOnlyMode() === 'hands-free' ? 'hands' : 'press');
    showVoiceOnly(on);
    if (!on) isSpeaking() && stopSpeaking(), talk.cancel(), (L.voiceOnly = false), talk.borrow(null);
    talk.paint();
  }
  if (voiceOnlySaved()) void link.addEventListener('load', () => set(true, false), { once: true });
  return { set };
}
