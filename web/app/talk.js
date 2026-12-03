// Talk: a voice take for the assistant (the Talk button, F8, the clicker) or about the canvas item on screen (its
// approval, when one waits). What is said goes out like a typed message, with the composer's staged files.
import { isDictatePhrase, openDictation } from '/ui/dictate.js';
import { parseDecision, speak, startListening, stopListening, voice } from '/ui/voice.js';
import { approvalFromChat } from '/ui/voiceapprove.js';
import { api } from '/ui/app/api.js';
import { renderAttachments, takeAttachments } from '/ui/app/composer.js';
import { sent } from '/ui/app/cues.js';
import { toast } from '/ui/app/dom.js';
import { focusedItem, S } from '/ui/app/state.js';

export const $talk = document.getElementById('btn-talk');

export function talkToAssistant() {
  void startListening(
    {
      label: 'Assistant',
      kind: 'assistant',
      deliver: async (text, take) => {
        // "Secure dictation": the dialog opens; the phrase goes nowhere (web/dictate.js).
        if (isDictatePhrase(text)) return (void openDictation(), 'Secure dictation');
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

/**
 * The voice's shared actions (0.4.11): what every control that talks calls, so they all behave the same: the Talk
 * button and the composer's mic, the composer's Send while recording (MV3), voice-only mode's big button and its ×
 * (MV2), and the keyboard shortcuts. Each does nothing (and returns false) when it doesn't apply: start while a take
 * runs, send or cancel with none. Also on window.kriyaVoice, for code that doesn't import this module.
 *   start()   a take for the assistant (it cuts a reply being spoken)
 *   send()    send the take being recorded (to whatever it is for: the assistant, or the item on screen)
 *   cancel()  drop the take being recorded or sent: nothing is sent
 *   toggle()  start, or send the take being recorded (the mic, Talk, F8)
 *   state()   'idle' | 'rec' | 'busy'
 */
export const voiceActions = {
  start: () => (voice.state === 'idle' ? (talkToAssistant(), true) : false),
  send: () => (voice.state === 'rec' ? (void stopListening(true), true) : false),
  cancel: () => (voice.state !== 'idle' ? (void stopListening(false), true) : false),
  toggle: () => (voice.state === 'rec' ? voiceActions.send() : voiceActions.start()),
  state: () => voice.state,
};
window.kriyaVoice = voiceActions;

$talk.onclick = () => voiceActions.toggle();
