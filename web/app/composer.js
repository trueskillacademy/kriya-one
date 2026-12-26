// The composer: the message box (fitInput, Enter sends), Send, and the attachments (picked, pasted, dropped or
// handed over by the desk's shell: uploaded at once, each with its progress, cancel and retry).
import { playPhoto } from '/ui/cue.js';
import { icon } from '/ui/icons.js';
import { onVoice, stopListening, voice } from '/ui/voice.js';
import { sendSendsRecording } from '/ui/voiceprefs.js';
import { api } from '/ui/app/api.js';
import { attachments } from '/ui/app/attachments.js';
import { sent } from '/ui/app/cues.js';
import { $input, h, toast } from '/ui/app/dom.js';
import { reveal } from '/ui/app/layout.js';
import { S } from '/ui/app/state.js';
import { viaOf } from '/ui/app/via.js';

const $form = document.getElementById('composer');
const $atts = document.getElementById('attachments');

// The box grows with its text: by CSS where the browser can (field-sizing: content, in style.css; up to ~8 lines),
// by this script elsewhere, with .is-scrollable gating overflow-y so no scrollbar ever shows at rest or short text.
const CSS_SIZED = typeof CSS !== 'undefined' && CSS.supports?.('field-sizing', 'content');
export function fitInput() {
  const maxH = parseFloat(getComputedStyle($input).maxHeight) || 180;
  if (!CSS_SIZED) {
    $input.style.height = 'auto';
    if ($input.value.length > 0) $input.style.height = `${Math.min($input.scrollHeight, maxH)}px`;
  }
  const needsScroll = $input.value.length > 0 && $input.scrollHeight > maxH + 2;
  $input.classList.toggle('is-scrollable', needsScroll);
}
$input.addEventListener('input', fitInput);
window.addEventListener('resize', fitInput);
fitInput();
$input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $form.requestSubmit();
  }
});
// The shared send (web/app/talk.js voiceActions, on window.kriyaVoice: talk.js imports this module, so not imported back).
const sendRecording = (via) => (window.kriyaVoice ? window.kriyaVoice.send(via) : stopListening(true));
$form.addEventListener('submit', (e) => {
  e.preventDefault();
  // A take being recorded (0.4.11 MV3): Send sends it, like the mic's own send icon (Settings → Voice → "Send button
  // sends the recording too", on by default). Enter does too when the box is empty; typed text stays in the box.
  if (voice.state === 'rec' && sendSendsRecording() && (e.submitter === $send || !$input.value.trim())) return void sendRecording(viaOf(e)); // the mouse's Send counts for the shortcut tip (KB3)
  if (S.queued) return;
  const text = $input.value.trim();
  if (!text && !S.attachments.length) return;
  if (S.attachments.some((a) => a.status === 'error')) return note('A file failed to upload: retry it or remove it, then send.', 'warn');
  // Uploads still running: queue the message, it goes out by itself once they finish.
  if (S.attachments.some((a) => a.status !== 'done')) {
    S.queued = true;
    return renderAttachments();
  }
  sendMessage();
});

// The message goes to the assistant with the uploaded files as { path, name } (POST /api/chat lists their paths for it).
async function sendMessage() {
  S.queued = false;
  const text = $input.value.trim();
  const attachments = S.attachments;
  if (!text && !attachments.length) return renderAttachments();
  S.voiceTurn = false;
  $input.value = '';
  S.attachments = [];
  note('');
  renderAttachments();
  fitInput();
  try {
    await sent(api('/api/chat', { text, attachments: attachments.map((a) => ({ path: a.path, name: a.name })) }));
  } catch (err) {
    if (!$input.value) $input.value = text;
    S.attachments = [...attachments, ...S.attachments];
    renderAttachments();
    fitInput();
    note(`Not sent: ${err.message}`, 'error');
  }
}

// The files that go with the next message (web/app/attachments.js, shared with the OS view).
const { note, addFiles, removeAttachment, chipFor, takeAttachments } = attachments({ S, h, render: () => renderAttachments(), chips: $atts, send: () => sendMessage() });
export { takeAttachments };

// UPA Desk: its Electron shell (window.UPADesk) hands the panel on screen what the glasses took, as
// {type: 'attachment', name, mime, bytes (base64), thumb? | full?}. It is staged like a picked file (a chip, uploaded
// at once) and goes with the next message, typed or said. The full-resolution photo replaces its thumbnail if that
// hasn't gone yet.
function deskAttachment(d) {
  if (d?.type !== 'attachment' || typeof d.bytes !== 'string') return;
  let bytes;
  try {
    bytes = Uint8Array.from(atob(d.bytes), (c) => c.charCodeAt(0));
  } catch {
    return;
  }
  const name = String(d.name || 'photo.jpg').replace(/[/\\]/g, '_').slice(0, 120);
  if (d.full) for (const a of S.attachments.filter((x) => x.desk === name)) removeAttachment(a);
  const file = new File([bytes], name, { type: typeof d.mime === 'string' ? d.mime : 'application/octet-stream' });
  addFiles([file]);
  const a = S.attachments.find((x) => x.key === `${name}\n${file.size}`);
  if (a) a.desk = name;
  playPhoto();
  toast(d.source === 'glasses' ? 'Photo from the glasses: it goes with your next message' : `${name}: it goes with your next message`, 2500);
}
window.UPADesk?.onAction?.(deskAction);
function deskAction(d) {
  if (d?.type === 'attachment') deskAttachment(d);
}

const $send = document.getElementById('send');
const $note = document.getElementById('compose-note');
export function renderAttachments() {
  $atts.replaceChildren(...S.attachments.map(chipFor));
  const busy = S.attachments.filter((a) => a.status === 'uploading' || a.status === 'waiting').length;
  // The note says what Send does right now: queue while files upload, wait while queued.
  let line = S.note;
  if (S.queued) line = { kind: 'queued', text: `Queued: sends by itself when ${busy === 1 ? 'the upload finishes' : `${busy} uploads finish`}.`, undo: true };
  else if (busy && !line) line = { kind: 'busy', text: `Uploading ${busy} file${busy === 1 ? '' : 's'}… Send now to queue the message.` };
  $note.hidden = !line;
  $note.className = `compose-note${line?.kind ? ` ${line.kind}` : ''}`;
  $note.replaceChildren(...(line ? [h('span', {}, line.text), line.undo ? h('button', { type: 'button', class: 'linkish', onclick: () => ((S.queued = false), renderAttachments()) }, 'Don\'t send yet') : null].filter(Boolean) : []));
  $send.classList.toggle('queued', !!S.queued);
  $send.disabled = !!S.queued;
  $send.title = S.queued ? 'Queued: sends when the uploads finish' : busy ? 'Queue the message: it is sent when the uploads finish' : 'Send';
  $send.querySelector('.lbl').textContent = S.queued ? 'Queued' : busy ? 'Queue' : 'Send';
}
// While a take is recorded, Send says it sends the recording (MV3), when it does.
let sendSaysRec = false;
onVoice((v) => {
  const now = v.state === 'rec' && sendSendsRecording();
  if (now === sendSaysRec) return;
  sendSaysRec = now;
  $send.classList.toggle('sends-rec', now);
  if (now) $send.title = 'Send the recording';
  else renderAttachments();
});
document.getElementById('file').addEventListener('change', (e) => {
  const files = [...e.target.files];
  // Reset right away, so picking the same file again (after removing it) fires change again.
  e.target.value = '';
  addFiles(files);
});
$input.addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.items ?? [])].filter((it) => it.kind === 'file').map((it) => it.getAsFile());
  if (files.length) addFiles(files);
});
$form.addEventListener('dragover', (e) => (e.preventDefault(), $form.classList.add('drop')));
$form.addEventListener('dragleave', () => $form.classList.remove('drop'));
$form.addEventListener('drop', (e) => {
  e.preventDefault();
  $form.classList.remove('drop');
  addFiles([...e.dataTransfer.files]);
});

/** A help "Try" prompt: into the message box, ready to send (Enter), on the chat tab on a phone. */
export function tryPrompt(text) {
  reveal('chat');
  $input.value = text;
  fitInput();
  $input.focus();
  $input.setSelectionRange(text.length, text.length);
}
