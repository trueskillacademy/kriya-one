// Only the agent in focus speaks (item 78, docs/voice-focus.md), the panel's side.
//
// Inside the launchpad every agent's panel stays mounted; only the one on screen is in focus on this device. This
// module tells the server whether this tab has its agent in focus (POST /api/voice/focus {shown}), so a reply for this
// tab while another agent is on screen is held on the server instead of read aloud here. When the launchpad puts this
// panel on screen (a tap, the clicker, a voice switch, a handoff), the held replies are taken (once, for every device:
// POST /api/voice/unheard/take) and spoken here, oldest first; Skip (or anything that stops the voice: the clicker,
// a talk press) stops them, and they stay in the chat. The launchpad also asks the panel on screen to say the cue
// "<Agent> has a reply for you" when another agent holds one ({type:'upa:lp-cue'}).
//
// Settings come from the launchpad (its Voice settings, per device): {type:'upa:lp-voicefocus', speakNow, chime, cue,
// device}. A panel outside the launchpad never reports anything and is always in focus: nothing changes for it.

import { panelShown } from './onscreen.js';

export const DEFAULTS = Object.freeze({ speakNow: false, chime: true, cue: true });
const S = { ...DEFAULTS, device: '', embedded: false, reported: null, wasShown: false, hello: false, playing: false, deps: null };

/** Settings from the launchpad: only known keys, only booleans (and a short device name). Exported for the tests. */
export function settingsFrom(d) {
  const out = {};
  for (const k of ['speakNow', 'chime', 'cue']) if (typeof d?.[k] === 'boolean') out[k] = d[k];
  if (typeof d?.device === 'string') out.device = d.device.replace(/[^\w:. -]/g, '').slice(0, 64);
  return out;
}

/** May this tab read replies aloud by itself: its agent is on screen, or "speak other agents' replies right away". */
export const focusSpeaks = () => panelShown() || S.speakNow;

/** What a switch here says, oldest first: the panel speaks what was asked by voice (the chat has the rest). */
export const toSpeak = (items) => (Array.isArray(items) ? items.filter((u) => u && u.spoken !== false && typeof u.text === 'string' && u.text.trim()) : []);

function report() {
  if (!S.embedded || !S.hello) return;
  const shown = focusSpeaks();
  if (S.reported === shown) return;
  S.reported = shown;
  S.deps.api('/api/voice/focus', { shown }).catch(() => (S.reported = null));
}

/** Take what this agent held and speak it here (the panel is on screen). */
export async function playHeld() {
  const d = S.deps;
  if (!d || S.playing || !panelShown() || d.busy?.()) return;
  S.playing = true;
  try {
    const r = await d.api('/api/voice/unheard/take', { device: S.device });
    const items = toSpeak(r.items);
    if (!items.length || !d.speakOn()) return;
    const n = items.length;
    d.toast?.(n === 1 ? 'A reply that waited for you' : `${n} replies that waited for you`, { action: 'Skip', run: () => d.stopSpeaking() });
    for (const u of items) {
      const ok = await d.speak(u.text);
      if (!ok) break; // stopped (Skip, the clicker, a talk press): the rest stay in the chat
    }
  } catch {
    /* an older server: nothing held */
  } finally {
    S.playing = false;
  }
}

/** The SSE `unheard` event: something was held; if this panel is on screen it is ours to say now. */
export function onUnheard(e) {
  if (S.embedded && panelShown() && e?.count > 0) void playHeld();
}

/** The launchpad hello arrived (web/launchpad.js setShown ran first). */
function onShownChange() {
  const now = panelShown();
  report();
  // Put on screen (or first loaded on screen in the launchpad): what waited is spoken here.
  if (now && (!S.wasShown || !S.hello)) void playHeld();
  S.wasShown = now;
}

/** The cue the launchpad asks the panel on screen for: the chime, then "<Agent> has a reply for you". */
async function onCue(d) {
  if (!panelShown() || !S.deps?.speakOn()) return;
  if (d.chime === true && S.chime) await S.deps.chime?.();
  if (typeof d.text === 'string' && d.text.trim() && S.cue) await S.deps.speak(d.text.slice(0, 200));
}

/**
 * deps: { api, speak(text) → Promise<bool>, stopSpeaking, chime, toast(text, {action, run}), speakOn() → bool,
 * busy() → bool (a take is under way) }.
 */
export function initVoiceFocus(deps) {
  S.deps = deps;
  if (typeof window === 'undefined' || window.parent === window) return;
  window.addEventListener('message', (e) => {
    if (e.source !== window.parent) return;
    const d = e.data;
    if (d?.type === 'upa:lp-hello') {
      S.embedded = true;
      // web/launchpad.js handles the hello first (it was registered earlier) and sets shown.
      setTimeout(() => {
        onShownChange();
        S.hello = true;
        report();
      }, 0);
    } else if (d?.type === 'upa:lp-voicefocus') {
      Object.assign(S, settingsFrom(d));
      report();
    } else if (d?.type === 'upa:lp-cue') void onCue(d);
  });
}

/** For the tests. */
export const focusState = () => ({ speakNow: S.speakNow, chime: S.chime, cue: S.cue, device: S.device, reported: S.reported });
