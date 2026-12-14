// The composer: the message box (fitInput, Enter sends), Send, and the attachments (picked, pasted, dropped or
// handed over by the desk's shell: uploaded at once, each with its progress, cancel and retry).
import { playPhoto } from '/ui/cue.js';
import { icon } from '/ui/icons.js';
import { onVoice, stopListening, voice } from '/ui/voice.js';
import { sendSendsRecording } from '/ui/voiceprefs.js';
import { api } from '/ui/app/api.js';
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

// Attachments upload as soon as they're picked, pasted or dropped, two at a time, each with its own progress, cancel and
// retry. S.attachments: { id, key, file, name, size, status: 'waiting' | 'uploading' | 'done' | 'error', loaded, path, error, xhr }.
const UPLOADS_AT_ONCE = 2;
let attSeq = 0;
let noteT = null;

/** A one-line note under the chips (duplicates, send errors); empty clears it. */
function note(text, kind = '', ms = 0) {
  S.note = text ? { text, kind } : null;
  clearTimeout(noteT);
  if (text && ms) noteT = setTimeout(() => note(''), ms);
  renderAttachments();
}

function addFiles(files) {
  const skipped = [];
  for (const file of files) {
    if (!file) continue;
    const name = file.name || 'pasted.png';
    // The server may rename the file (odd characters), so compare by the name it was picked with.
    const key = `${name}\n${file.size}`;
    if (S.attachments.some((a) => a.key === key)) {
      skipped.push(name);
      continue;
    }
    S.attachments.push({ id: ++attSeq, key, file, name, size: file.size, status: 'waiting', loaded: 0 });
  }
  if (skipped.length) note(`Already attached, skipped: ${skipped.join(', ')}`, 'info', 6000);
  pumpUploads();
}

function pumpUploads() {
  let running = S.attachments.filter((a) => a.status === 'uploading').length;
  for (const a of S.attachments) {
    if (running >= UPLOADS_AT_ONCE) break;
    if (a.status === 'waiting') (upload(a), running++);
  }
  if (S.queued) {
    if (S.attachments.some((a) => a.status === 'error')) {
      S.queued = false;
      note('A file failed to upload, so the message wasn\'t sent: retry it or remove it, then send.', 'warn');
    } else if (S.attachments.every((a) => a.status === 'done')) return void sendMessage();
  }
  renderAttachments();
}

// XHR rather than fetch: fetch can't report upload progress.
function upload(a) {
  const xhr = new XMLHttpRequest();
  Object.assign(a, { status: 'uploading', loaded: 0, error: null, xhr });
  xhr.open('POST', '/api/upload');
  xhr.setRequestHeader('x-filename', encodeURIComponent(a.name));
  xhr.upload.onprogress = (e) => {
    a.loaded = e.loaded;
    renderChip(a);
  };
  const fail = (msg) => {
    if (a.xhr !== xhr) return;
    Object.assign(a, { status: 'error', error: msg, xhr: null });
    pumpUploads();
  };
  xhr.onload = () => {
    if (a.xhr !== xhr) return;
    let j = {};
    try { j = JSON.parse(xhr.responseText); } catch {}
    if (xhr.status === 401) location.href = '/login?expired=1'; // item 88: web/login.html asks the launchpad to sign in again
    if (xhr.status < 200 || xhr.status >= 300 || !j.path) return fail(j.error ?? `upload failed (HTTP ${xhr.status})`);
    Object.assign(a, { status: 'done', path: j.path, name: j.name ?? a.name, loaded: a.size, xhr: null, file: null });
    pumpUploads();
  };
  xhr.onerror = () => fail('network error');
  xhr.send(a.file);
}

function removeAttachment(a) {
  if (a.xhr) {
    const x = a.xhr;
    a.xhr = null;
    x.abort();
  }
  S.attachments = S.attachments.filter((x) => x !== a);
  pumpUploads();
}

/**
 * The files staged for a voice take: once their uploads are done (at most 30 s), taken out of the composer. Failed
 * ones stay there.
 */
export async function takeAttachments() {
  const end = Date.now() + 30_000;
  while (S.attachments.some((a) => a.status === 'uploading' || a.status === 'waiting') && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
  const done = S.attachments.filter((a) => a.status === 'done');
  if (done.length) {
    S.attachments = S.attachments.filter((a) => !done.includes(a));
    renderAttachments();
  }
  return done;
}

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

function retryAttachment(a) {
  Object.assign(a, { status: 'waiting', loaded: 0, error: null });
  if (!S.attachments.some((x) => x.status === 'error')) note('');
  pumpUploads();
}

const mb = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function chipFor(a) {
  const pct = a.size ? Math.min(100, Math.round((a.loaded / a.size) * 100)) : 100;
  const state = a.status === 'uploading' ? (pct >= 100 ? 'saving…' : `${pct}% · ${mb(a.loaded)} of ${mb(a.size)}`)
    : a.status === 'waiting' ? `waiting · ${mb(a.size)}`
    : a.status === 'error' ? a.error
    : mb(a.size);
  return h('span', { class: `chip att-${a.status}`, 'data-att': a.id, title: a.name, style: `--p:${a.status === 'done' ? 100 : pct}%` },
    icon(a.status === 'error' ? 'triangle-alert' : 'paperclip'),
    h('span', { class: 'att-name' }, a.name),
    h('span', { class: 'att-state' }, state),
    a.status === 'error' ? h('button', { type: 'button', class: 'att-retry', title: `Retry ${a.name}`, onclick: () => retryAttachment(a) }, icon('rotate-ccw'), 'Retry') : null,
    h('button', { type: 'button', class: 'att-x', title: a.status === 'uploading' || a.status === 'waiting' ? `Cancel ${a.name}` : `Remove ${a.name}`, 'aria-label': `${a.status === 'done' || a.status === 'error' ? 'Remove' : 'Cancel'} ${a.name}`, onclick: () => removeAttachment(a) }, '×'),
    a.status === 'uploading' || a.status === 'waiting' ? h('span', { class: 'att-bar', role: 'progressbar', 'aria-label': `Uploading ${a.name}`, 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct) }) : null,
  );
}

/** Only the one chip: progress events come many times a second. */
function renderChip(a) {
  const el = $atts.querySelector(`[data-att="${a.id}"]`);
  if (el) el.replaceWith(chipFor(a));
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
