// This browser's voice preferences (0.4.11 MV1–MV3; 0.5.7 NAT-HANDSFREE1), in Settings → Voice (web/settings.js) and
// kept in localStorage:
//   keepAwake            'off' | 'voice' | 'always'   keep the screen awake (web/wakelock.js); default 'voice'
//   sendSendsRecording   boolean                      the composer's Send also sends a take being recorded; default on
//   voiceOnly            boolean                      the panel was last in voice-only mode (it opens in it again)
//   handsFreeAutoSend    boolean                      Hands-free: send automatically when I stop talking (all voice modes)
//   handsFreePauseSec    number (0.5–3.0)             silence before sending, in seconds (default 1.0 s)
//   voiceOnlyMode        'tap' | 'hands-free'         voice-only mode's two choices (Hands-free / Tap to talk)
// onVoicePrefs(f) is told of every change (f(key, value)).

import { clampPauseSec, migrateHandsFreeSetting } from './handsfree.js';

const KEYS = {
  keepAwake: 'upa.keepAwake',
  sendSendsRecording: 'upa.sendSendsRec',
  voiceOnly: 'upa.voiceOnly',
  handsFreeAutoSend: 'upa.handsFreeAutoSend',
  handsFreeLegacy: 'upa.handsFree',
  handsFreePauseSec: 'upa.handsFreePauseSec',
  voiceOnlyMode: 'upa.voiceOnlyMode',
};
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

/** NAT-HANDSFREE1: "Hands-free: send automatically when I stop talking" (migrates legacy VAD / upa.handsFree). */
export function handsFreeAutoSend(serverStatus = null) {
  return migrateHandsFreeSetting({
    savedNew: read('handsFreeAutoSend'),
    savedLegacy: read('handsFreeLegacy'),
    serverStatus,
  });
}
export function setHandsFreeAutoSend(on) {
  const v = !!on;
  write('handsFreeAutoSend', v ? '1' : '0');
  write('handsFreeLegacy', v ? '1' : '0');
  for (const f of listeners) f('handsFreeAutoSend', v);
}

/** NAT-HANDSFREE1: silence before sending in seconds (0.5–3.0 s, default 1.0 s). */
export function handsFreePauseSec() {
  return clampPauseSec(read('handsFreePauseSec'));
}
export function setHandsFreePauseSec(sec) {
  const v = clampPauseSec(sec);
  write('handsFreePauseSec', String(v));
  for (const f of listeners) f('handsFreePauseSec', v);
  return v;
}

/** NAT-HANDSFREE1: Voice-only mode's two choices: 'hands-free' or 'tap' (default 'tap'). */
export function voiceOnlyMode() {
  return read('voiceOnlyMode') === 'hands-free' ? 'hands-free' : 'tap';
}
export function setVoiceOnlyMode(mode) {
  const m = mode === 'hands-free' ? 'hands-free' : 'tap';
  write('voiceOnlyMode', m);
  for (const f of listeners) f('voiceOnlyMode', m);
  return m;
}

// Changed in another tab of this browser, or in Settings on its own page: it counts here at once too.
globalThis.addEventListener?.('storage', (e) => {
  if (e.key === KEYS.keepAwake || e.key === null) for (const f of listeners) f('keepAwake', keepAwake());
});

export const onVoicePrefs = (f) => (listeners.add(f), () => listeners.delete(f));
