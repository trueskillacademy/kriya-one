// Which new messages this tab reads aloud (speakrule.js decides), and a reply's SAY line spoken early, the moment the
// server has it.
import { deskCaption } from '/ui/deskdot.js';
import { autoRead } from '/ui/speakrule.js';
import { setLastSpoken, speak } from '/ui/voice.js';
import { focusSpeaks } from '/ui/voicefocus.js';
import { ORIGIN } from '/ui/app/api.js';
import { lastSent } from '/ui/app/cues.js';
import { gist } from '/ui/app/dom.js';
import { S } from '/ui/app/state.js';

// Low-latency spoken replies (B1): the server sends a reply's SAY line the moment the transcript has it ('say.early'),
// about a second before the turn ends and the chat message comes. The tab that would read the reply (the same rule:
// speakrule.js autoRead) starts speaking it now; when the message comes with that say, it isn't read again.
let early = null; // { say, at }: the SAY line this tab spoke early
const EARLY_MS = 5 * 60_000;
export function speakEarly(e) {
  if (!S.loaded || typeof e.say !== 'string' || !e.say.trim()) return;
  const m = { role: 'assistant', text: e.say, meta: { ...(e.meta ?? {}), say: e.say } };
  const ctx = { origin: ORIGIN, speakOn: S.speakOn || (S.voiceOnly && !S.deskPaused), voiceTurn: S.voiceTurn, hidden: document.visibilityState === 'hidden' || !focusSpeaks(), lastSent, now: Date.now(), windowMs: (S.config.replyWindow ?? 60) * 1000 };
  if (!autoRead(m, ctx)) return;
  early = { say: e.say, at: Date.now() };
  void speak(e.say);
}
/** Was this SAY line spoken early here? (once: a later reply with the same words is read again) */
function takeEarly(say) {
  const hit = early && early.say === say && Date.now() - early.at < EARLY_MS;
  if (hit) early = null;
  return !!hit;
}

/** Read new messages aloud while the conversation is hands-free (this tab sent the last thing by voice). */
export function speakNew(m) {
  deskCaption(m); // Kriya Desktop's dot: a caption of the reply next to it (web/deskdot.js)
  // Item 78: a panel whose agent isn't on screen in the launchpad says nothing by itself (web/voicefocus.js), except
  // an approval that needs the user.
  const approval = m.meta?.kind === 'approval' && m.meta.approval?.status === 'pending';
  const ctx = { origin: ORIGIN, speakOn: S.speakOn || (S.voiceOnly && !S.deskPaused), voiceTurn: S.voiceTurn, hidden: document.visibilityState === 'hidden' || (!approval && !focusSpeaks()), lastSent, now: Date.now(), windowMs: (S.config.replyWindow ?? 60) * 1000 };
  if (!autoRead(m, ctx)) {
    // Said in a turn someone else asked for (another tab, the phone): theirs to speak. Repeat still plays it here
    // (the server has the audio already). A background update waits for the updates pill.
    if (m.meta?.origin && m.role === 'assistant' && m.meta.say) setLastSpoken(m.meta.say);
    return;
  }
  // A spoken result the user waited for, read here (maybe in place of the tab they asked in): the conversation goes on
  // here, by voice, as if they had pressed Talk in this tab.
  if (m.meta?.awaited === 'spoken') S.voiceTurn = true;
  // Its SAY line was spoken already, as soon as the server had it (speakEarly): not again.
  if (m.role === 'assistant' && m.meta?.say && takeEarly(m.meta.say)) return void setLastSpoken(m.meta.say);
  if (m.role === 'assistant') return void speak(m.meta?.say ?? gist(m.text));
  if (m.meta?.kind === 'approval' && m.meta.approval?.status === 'pending') return void speak(`Approval needed: ${m.meta.approval.title}. Double-press to answer.`);
  if (m.role === 'event' && m.meta?.error) return void speak(m.text);
}
