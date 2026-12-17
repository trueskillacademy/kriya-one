// Talk: a voice take for the assistant (the Talk button, F8, the clicker) or about the canvas item on screen (its
// approval, when one waits). What is said goes out like a typed message, with the composer's staged files.
import { isDictatePhrase, openDictation } from '/ui/dictate.js';
import { paneFsFromVoice } from '/ui/panefs.js';
import { parseDecision, speak, startListening, stopListening, voice } from '/ui/voice.js';
import { approvalFromChat } from '/ui/voiceapprove.js';
import { voiceStatusNow } from '/ui/voicestatus.js';
import { api } from '/ui/app/api.js';
import { renderAttachments, takeAttachments } from '/ui/app/composer.js';
import { sent } from '/ui/app/cues.js';
import { toast } from '/ui/app/dom.js';
import { focusedItem, S } from '/ui/app/state.js';
import { viaOf } from '/ui/app/via.js';

export const $talk = document.getElementById('btn-talk');

export function talkToAssistant() {
  const vs = voiceStatusNow();
  if (vs.engine === 'native' && vs.phase === 'loading') {
    const pct = typeof vs.bootstrap?.pct === 'number' ? ` (${Math.round(vs.bootstrap.pct)}%)` : '';
    toast(`Voice is still setting up${pct} — ready in a moment, or type your message below.`, 3500);
    return;
  }
  void startListening(
    {
      label: 'Assistant',
      kind: 'assistant',
      deliver: async (text, take) => {
        // "Secure dictation": the dialog opens; the phrase goes nowhere (web/dictate.js).
        if (isDictatePhrase(text)) return (void openDictation(), 'Secure dictation');
        // NAT-CHATFS1: "full screen chat", "full screen canvas", "exit full screen", etc. (web/panefs.js).
        const fsRes = paneFsFromVoice(text);
        if (fsRes) return fsRes;
        S.voiceTurn = true;
        // "Approve", "yes, go ahead", "request changes: …" with an approval waiting decide it (web/voiceapprove.js).
        const decided = await approvalFromChat(text);
        if (decided) return decided;
        // What is staged in the composer (picked files, a photo from the desk's glasses) goes along.
        const files = await takeAttachments();
        try {
          // take: the server accepts one take once, by one agent (server/takes.ts).
          await sent(api('/api/chat', { text, voice: true, ...(take ? { take } : {}), ...(files.length ? { attachments: files.map((a) => ({ path: a.path, name: a.name })) } : {}) }), true);
        } catch (err) {
          S.attachments = [...files, ...S.attachments];
          renderAttachments();
          // Already delivered (this take reached another panel first): not an error, nothing more to send.
          if (err.status === 409 && err.body?.take) return `Already sent${err.body.agent ? ` to ${err.body.agent}` : ''}`;
          throw err;
        }
        return files.length ? `Sent to the assistant with ${files.length === 1 ? files[0].name : `${files.length} files`}` : 'Sent to the assistant';
      },
    },
    // How to cancel is the overlay's own line (renderOverlay: "Press Esc to cancel"; 0.4.5 N1), not the clicker's ▲ / ▼.
    'press again to send',
  );
}

export function talkToItem() {
  const item = focusedItem();
  if (!item) {
    toast('Nothing on the canvas: talking to the assistant');
    return talkToAssistant();
  }
  const a = item.approval?.status === 'pending' ? item.approval : null;
  void startListening(
    {
      label: a ? `${item.title} · approval` : item.title,
      kind: 'item',
      deliver: async (text) => {
        S.voiceTurn = true;
        if (a) {
          const d = parseDecision(text);
          await sent(api(`/api/approvals/${a.id}`, { ...d, voice: true }), true);
          const said = d.decision === 'approve' ? 'Approved.' : 'Sent your changes.';
          if (S.speakOn) void speak(said);
          return said;
        }
        await sent(api(`/api/canvas/${item.id}/send`, { text, voice: true }), true);
        return `Sent about ${item.title}`;
      },
    },
    a ? 'say "approve" (and any comment) or what to change · press again to send' : 'a note about this item · press again to send',
  );
}

// ---- the shared voice actions (0.4.11 KB1): start / send / cancel, whatever drives them ----
// The Talk button, the keyboard shortcuts (web/shortcuts.js), and the phone's voice-only mode (0411-mobile-voice) call
// these, so a voice message starts, sends and cancels the same way from each. `via` says what started it ('mouse',
// 'touch', 'pen', 'keyboard', 'other'), and what sent it (0.4.12 KB3): the shortcut nudge counts a take the mouse
// started or sent (web/shortcuts.js noteTalkStart, noteTalkSend), once.
const startListeners = new Set();
const sendListeners = new Set();
/** f(via) after a voice message for the assistant started. */
export const onTalkStart = (f) => (startListeners.add(f), () => startListeners.delete(f));
/** f(via) after the voice message being recorded was sent (Talk again, Send, the keyboard's talk key). */
export const onTalkSend = (f) => (sendListeners.add(f), () => sendListeners.delete(f));

/** Start a voice message for the assistant when idle (true when it started); `via` goes to onTalkStart. */
export function startTake(via = 'other') {
  if (voice.state !== 'idle') return false;
  talkToAssistant();
  startListeners.forEach((f) => f(via));
  return true;
}
/** Talk / send: idle starts a voice message for the assistant, recording sends it, finishing waits. */
export function toggleTalk(via = 'other') {
  return voice.state === 'rec' ? sendTake(via) : startTake(via);
}
/** Answer: the same about the item on screen. */
export function toggleAnswer() {
  if (voice.state === 'rec') return void stopListening(true);
  if (voice.state === 'idle') talkToItem();
}
/** Send the voice message being recorded (true when there was one); `via` goes to onTalkSend. */
export function sendTake(via = 'other') {
  if (voice.state !== 'rec') return false;
  void stopListening(true);
  sendListeners.forEach((f) => f(via));
  return true;
}
/** Cancel: drop the voice message being recorded or finishing, nothing sent (true when there was one). */
export function cancelTake() {
  if (voice.state === 'idle') return false;
  void stopListening(false);
  return true;
}

/** A click on Talk (or Kriya One's mic in the message box: composermic.js): talk / send, and say what pressed it (web/app/via.js). */
export function talkClick(e) {
  toggleTalk(viaOf(e));
}
/**
 * The same actions under the names voice-only mode and the composer use (0.4.11 MV1–MV3): aliases of the functions
 * above, so the Talk button, the composer's mic, the blue Send while recording, voice-only mode's big button and its ×,
 * and the keyboard shortcuts all start, send and cancel through one path. Each does nothing (and returns false) when it
 * doesn't apply. Also on window.kriyaVoice, for code that doesn't import this module.
 *   start(via?)   a take for the assistant (it cuts a reply being spoken)
 *   send(via?)    send the take being recorded (to whatever it is for: the assistant, or the item on screen)
 *   cancel()      drop the take being recorded or sent: nothing is sent
 *   toggle(via?)  start, or send the take being recorded (the mic, Talk, F8)
 *   state()       'idle' | 'rec' | 'busy'
 */
export const voiceActions = {
  start: startTake,
  send: sendTake,
  cancel: cancelTake,
  toggle: toggleTalk,
  state: () => voice.state,
};
window.kriyaVoice = voiceActions;

$talk.onclick = talkClick;
