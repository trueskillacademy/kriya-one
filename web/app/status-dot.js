// The status dot (review mode's bottom-left dot, #status-blob): what the assistant is doing right now, in one colour
// and one label.
import { isSpeaking, voice } from '/ui/voice.js';
import { pendingApprovals } from '/ui/app/approvals.js';
import { h } from '/ui/app/dom.js';
import { activeWorkers, S } from '/ui/app/state.js';

const $blob = document.getElementById('status-blob');
const $blobLabel = document.getElementById('blob-label');

// The status dot: listening, speaking, thinking (also while a recording is transcribed), an error, waiting for an
// approval, not running, or ready. Hover shows its label; a tap shows it for a few seconds.
function blobState() {
  const m = S.master;
  if (voice.state === 'rec') return ['listening', 'Listening'];
  if (voice.state === 'busy') return ['thinking', 'Transcribing'];
  if (isSpeaking()) return ['speaking', 'Speaking'];
  if (!m) return ['off', 'Connecting'];
  if (m.status === 'attention' || m.status === 'exited') return ['error', m.status === 'exited' ? 'Exited' : 'Needs attention'];
  if (m.status === 'working' || m.status === 'starting' || m.op) return ['thinking', m.op === 'compacting' ? 'Compacting' : m.op ? 'Clearing' : m.status === 'starting' ? 'Starting' : 'Thinking'];
  if (pendingApprovals().length) return ['approval', 'Waiting for your approval'];
  // The server answers but the assistant can't start (no engine signed in, …): say that, not "Not running".
  if (m.problem && (m.status === 'stopped' || m.status === 'idle' || m.status === 'exited')) return ['error', m.problem];
  if (m.status === 'stopped') return ['off', 'Not running'];
  return ['idle', 'Ready'];
}

export function renderBlob() {
  if (!$blob) return;
  const [s, label] = blobState();
  const m = S.master;
  const act = s === 'thinking' && typeof m?.activity === 'string' && m.activity.trim() !== 'null' ? m.activity.trim() : '';
  const n = activeWorkers();
  const waiting = m?.inbox ?? 0;
  const sub = `${n} worker${n === 1 ? '' : 's'} · ${waiting ? `${waiting} waiting in the inbox` : 'inbox empty'}`;
  $blob.dataset.s = s;
  $blob.setAttribute('aria-label', `${label}. ${sub}`);
  $blobLabel.replaceChildren(...[h('b', {}, label), act ? h('span', { class: 'act' }, act) : null, h('span', { class: 'sub' }, sub)].filter(Boolean));
}

let blobT = null;
export function blobOpen(open) {
  clearTimeout(blobT);
  $blob.setAttribute('aria-expanded', String(open));
  if (open) blobT = setTimeout(() => blobOpen(false), 4000);
}
$blob.onclick = () => blobOpen($blob.getAttribute('aria-expanded') !== 'true');
