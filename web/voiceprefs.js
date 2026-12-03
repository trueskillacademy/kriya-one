// This browser's voice preferences (0.4.11 MV1–MV3), in Settings → Voice (web/settings.js) and kept in localStorage:
//   keepAwake            'off' | 'voice' | 'always'   keep the screen awake (web/wakelock.js); default 'voice'
//   sendSendsRecording   boolean                      the composer's Send also sends a take being recorded; default on
//   voiceOnly            boolean                      the panel was last in voice-only mode (it opens in it again)
// onVoicePrefs(f) is told of every change (f(key, value)).

const KEYS = { keepAwake: 'upa.keepAwake', sendSendsRecording: 'upa.sendSendsRec', voiceOnly: 'upa.voiceOnly' };
const listeners = new Set();

function read(k) {
  try {
    return localStorage.getItem(KEYS[k]);
  } catch {
    return null;
  }
}
function write(k, v) {
  try {
    localStorage.setItem(KEYS[k], v);
  } catch {}
}

/** @returns {'off' | 'voice' | 'always'} */
export function keepAwake() {
  const v = read('keepAwake');
  return v === 'off' || v === 'always' ? v : 'voice';
}
export function setKeepAwake(v) {
  if (!['off', 'voice', 'always'].includes(v)) throw new Error(`unknown keep-awake mode: ${v}`);
  write('keepAwake', v);
  for (const f of listeners) f('keepAwake', v);
}

export const sendSendsRecording = () => read('sendSendsRecording') !== '0';
export function setSendSendsRecording(on) {
  write('sendSendsRecording', on ? '1' : '0');
  for (const f of listeners) f('sendSendsRecording', !!on);
}

export const voiceOnlySaved = () => read('voiceOnly') === '1';
export function saveVoiceOnly(on) {
  write('voiceOnly', on ? '1' : '0');
  for (const f of listeners) f('voiceOnly', !!on);
}

export const onVoicePrefs = (f) => (listeners.add(f), () => listeners.delete(f));
