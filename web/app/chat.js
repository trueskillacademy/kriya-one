// The chat: a message as its node (you, the assistant, activity, events) and the cards (approval, audio file,
// handoff), Play again, and the message list patched in place as messages arrive.
import { capChat } from '/ui/chatcap.js';
import { icon } from '/ui/icons.js';
import { followScroll, keyed } from '/ui/kit/live.js';
import { speak, stopLine } from '/ui/voice.js';
import { failedNodes } from '/ui/voicefailed.js';
import { api } from '/ui/app/api.js';
import { tapDecide } from '/ui/app/approvals.js';
import { openHandoff } from '/ui/browserhandoff.js';
import { focusItem } from '/ui/app/canvas.js';
import { $messages, fileLink, fileUrl, gist, h, isImage, md, time, toast } from '/ui/app/dom.js';
import { renderTvLine, reveal } from '/ui/app/layout.js';
import { speakNew } from '/ui/app/read-aloud.js';
import { catchingUp, invalidate, registerPainter } from '/ui/app/render.js';
import { S } from '/ui/app/state.js';
import { openWorker } from '/ui/app/workers.js';

// ---------------- chat ----------------

// The source line above a message: an icon, who it came from and when.
/** NAT-UX7: Settings → Sign-ins → AI accounts (server/master.ts NO_ENGINE_HREF). */
const NO_ENGINE_HREF = '/setup#settings/signins/accounts';
/** NAT-PLAN1: Settings → AI engines (server/claudeplan.ts PLAN_HREF). */
const PLAN_HREF = '/setup#settings/assistant/engines';
const from = (ic, label, ts, extra) => h('div', { class: 'from' }, icon(ic), h('span', { class: 'who' }, label), extra ? h('span', { class: 'what' }, extra) : null, ts ? h('time', {}, time(ts)) : null);

function renderMessage(m) {
  const meta = m.meta ?? {};
  if (m.role === 'user') {
    const src = meta.kind === 'canvas' ? 'canvas' : meta.telegram ? 'telegram' : meta.companion || meta.universe ? 'companion' : meta.voice ? 'spoken' : 'you';
    return h('div', { class: `msg user src-${src}${meta.voice ? ' voiced' : ''}`, 'data-id': m.id },
      meta.kind === 'canvas' ? from(meta.voice ? 'mic' : 'panel-top', meta.voice ? 'spoken · canvas' : 'canvas', m.ts, meta.title)
        // From the paired Telegram chat (server/telegram.ts); a forwarded message is someone else's words.
        : meta.telegram ? from('send', 'telegram', m.ts, meta.forwarded ? 'forwarded' : null)
        // Said or typed in Companion's window (server/companion.ts): its own worker's, not the assistant's.
        : meta.companion ? from(meta.companion.via === 'voice' ? 'mic' : 'user', 'you, in Companion', m.ts, meta.companion.notRequest ? 'not a request' : null)
        : meta.universe ? from(meta.universe.via === 'voice' ? 'mic' : 'user', `you, in ${S.config?.universe?.name ?? 'the apps'}`, m.ts, meta.universe.notRequest ? 'not a request' : null)
        : from(meta.voice ? 'mic' : 'user', meta.voice ? 'spoken' : 'you', m.ts),
      h('div', { class: 'body' }, m.text),
      meta.attachments ? h('div', {}, meta.attachments.map((a) => h('a', { class: 'att', href: fileLink(a.path), target: '_blank' }, isImage(a.path) ? h('img', { src: fileUrl(a.path) }) : [icon('paperclip'), a.name]))) : null,
    );
  }
  if (m.role === 'assistant') {
    const head = from(meta.progress ? 'message-square' : 'sparkles', meta.progress ? 'note' : 'assistant', m.ts, meta.background && !meta.progress ? 'background update' : meta.say ? 'spoken reply' : null);
    if (spokenPart(m)) head.append(replayButton(m));
    return h('div', { class: `msg assistant${meta.progress ? ' progress' : ''}`, 'data-id': m.id }, head, h('div', { class: 'md', html: md(m.text) }));
  }
  if (m.role === 'activity') {
    const el = h('div', { class: 'msg activity', 'data-id': m.id }, h('details', {}, h('summary', {}), h('ol', {})));
    patchActivity(el, m);
    return el;
  }
  if (meta.kind === 'approval') return approvalCard(m, meta.approval);
  if (meta.kind === 'audio' && meta.audio) return audioCard(m, meta.audio);
  if (meta.kind === 'handoff-out' || meta.kind === 'handoff-in') return handoffCard(m, meta.kind, meta.handoff ?? {});
  if (meta.kind === 'browser-handoff') return browserHandoffLine(m, meta);
  // NAT-UX7: no AI engine is ready (none signed in): what to do, with the way there.
  if (meta.kind === 'no-engine') {
    return h('div', { class: 'msg event error no-engine', 'data-id': m.id }, icon('user'),
      h('span', { class: 'ev-text' }, m.text, ' · ', h('a', { href: NO_ENGINE_HREF }, 'Open Settings → Sign-ins')));
  }
  // NAT-PLAN1: the Claude plan doesn't include Claude Code / the model: pick another model or engine.
  if (meta.kind === 'engine-plan') {
    return h('div', { class: 'msg event error no-engine engine-plan', 'data-id': m.id }, icon('user'),
      h('span', { class: 'ev-text' }, m.text, ' · ', h('a', { href: PLAN_HREF }, 'Open Settings → AI engines')));
  }
  if (meta.kind === 'compact') {
    return h('div', { class: 'msg compact', 'data-id': m.id },
      h('details', {}, h('summary', {}, `🗜 ${m.text} · ${meta.removed ?? 0} earlier messages folded into a summary · ${time(m.ts)}`),
        h('div', { class: 'sum', html: md(meta.summary ?? '') })));
  }
  if (meta.kind === 'worker') {
    return h('div', { class: `msg event worker ${meta.status ?? 'started'}`, 'data-id': m.id },
      icon('bot'),
      // The link and its model in one run of text: as two flex items a narrow screen wrapped them side by side.
      h('span', { class: 'ev-text' },
        h('a', { href: '#', onclick: (e) => (e.preventDefault(), openWorker(meta.workerId), reveal('canvas')) }, m.text),
        meta.model ? h('span', { class: 'mono' }, ` · ${meta.model}/${meta.effort}`) : ''));
  }
  if (meta.kind === 'host-worker') {
    return h('div', { class: `msg event worker ${meta.status ?? 'started'}`, 'data-id': m.id }, icon('server'),
      meta.hostWorkerId ? h('a', { href: '#', onclick: (e) => (e.preventDefault(), openWorker(meta.hostWorkerId), reveal('canvas')) }, m.text) : m.text);
  }
  if (meta.kind === 'companion') {
    return h('div', { class: `msg event${meta.error ? ' error' : ''}`, 'data-id': m.id }, icon('bot'), h('span', { class: 'ev-text' }, h('b', {}, 'Companion: '), m.text));
  }
  if (meta.kind === 'universe') {
    return h('div', { class: `msg event${meta.universe?.error ? ' error' : ''}`, 'data-id': m.id }, icon('bot'), h('span', { class: 'ev-text' }, S.config?.universe ? h('b', {}, `${S.config.universe.name}: `) : null, m.text));
  }
  return h('div', { class: `msg event${meta.error ? ' error' : ''}`, 'data-id': m.id }, m.text);
}

// The assistant's steps of a turn arrive one by one in the same message: its node is patched (the line of the summary,
// the new steps appended), not redrawn, so an open list stays open where it is and nothing above the reader moves.
const stepsLine = (steps) => `${steps.length} step${steps.length === 1 ? '' : 's'} · ${steps.at(-1)?.text ?? ''}`;
function patchActivity(el, m) {
  const steps = m.meta?.steps ?? [];
  const summary = el.querySelector('summary');
  if (summary.textContent !== stepsLine(steps)) summary.textContent = stepsLine(steps);
  keyed(el.querySelector('ol'), steps, {
    key: (_, i) => i,
    create: (s) => h('li', { class: s.ok === false ? 'fail' : '' }, s.text),
    update: (li, s) => {
      if (li.textContent !== s.text) li.textContent = s.text;
      li.className = s.ok === false ? 'fail' : '';
    },
  });
}

// A browser hand-off (server/browserhandoff.ts): one quiet line for its whole life, updated in place by reminders and
// the end (0.4.10 W3). While it waits, a link shows the live view on this device (its banner is where to act).
function browserHandoffLine(m, meta) {
  const waiting = (meta.status ?? 'waiting') === 'waiting' && /^bh[a-z0-9]{6}$/.test(meta.handoff ?? '');
  return h('div', { class: `msg event browser-handoff${waiting ? ' waiting' : ''}`, 'data-id': m.id },
    icon(waiting ? 'monitor' : 'check'),
    h('span', { class: 'ev-text' }, m.text,
      waiting ? [' · ', h('a', { href: `?handoff=${meta.handoff}`, onclick: (e) => (e.preventDefault(), openHandoff(meta.handoff)) }, 'show the live view')] : null));
}

// A handoff between agents: out = this agent handed the user over, in = another agent handed them to this one.
function handoffCard(m, kind, ho) {
  const out = kind === 'handoff-out';
  const peer = out ? ho.target ?? {} : ho.from ?? {};
  return h('div', { class: `msg card handoff ${kind}`, 'data-id': m.id },
    h('div', { class: 'kind' }, icon('bot'), out ? `Handed over to ${peer.name ?? peer.id}` : `From ${peer.name ?? peer.id}`, ho.spoken ? ' · spoken' : '', out && ho.status ? ` · ${ho.status}` : '', h('time', {}, time(m.ts))),
    ho.request ? h('div', { class: 'title' }, ho.request) : null,
    !out && ho.summary ? h('details', {}, h('summary', { class: 'small muted' }, 'Context'), h('div', { class: 'details' }, ho.summary)) : null,
    ho.files?.length ? h('div', { class: 'small' }, ho.files.map((f) => h('a', { class: 'att', href: fileLink(f), target: '_blank' }, icon('paperclip'), f.split('/').pop()))) : null,
    out && peer.url ? h('div', { class: 'small', style: 'margin-top:6px' }, h('a', { href: peer.url, target: '_blank', rel: 'noopener' }, icon('external-link'), ` Open ${peer.name ?? peer.id}`)) : null,
  );
}

function approvalCard(m, a) {
  const item = a.itemId ? S.canvas.items.find((i) => i.id === a.itemId) : null;
  const comment = h('input', { placeholder: 'Comment (optional)' });
  const ticks = a.list?.length && a.status === 'pending' ? tickList(a) : null;
  const decide = (d, e) => tapDecide(e, a.id, { decision: d, comment: comment.value, ...(d === 'approve' && ticks?.unticked().length ? { unticked: ticks.unticked() } : {}) }).catch((err) => alert(err.message));
  const approve = h('button', { class: 'primary', onclick: (e) => decide('approve', e) }, 'Approve');
  ticks?.onChange((n, of) => {
    approve.textContent = n === of ? `Approve all ${of}` : `Approve ${n} of ${of}`;
    approve.disabled = n === 0;
  });
  return h('div', { class: `msg card approval ${a.status}`, 'data-id': m.id },
    h('div', { class: 'kind' }, icon('shield-check'), a.status === 'pending' ? 'Approval needed' : 'Approval', h('time', {}, time(m.ts))),
    h('div', { class: 'title' }, a.title),
    a.details ? h('div', { class: 'details' }, a.details) : null,
    // The guard's warning lines (server/guard.ts): asked soon after reading untrusted content, a new recipient.
    a.warnings?.length ? h('div', { class: 'warnings' }, a.warnings.map((w) => h('div', { class: 'warn' }, w))) : null,
    ticks ?? (a.list?.length ? decidedList(a) : null),
    item ? h('div', { class: 'small', style: 'margin-bottom:8px' }, h('a', { href: '#', onclick: (e) => (e.preventDefault(), focusItem(item.id), reveal('canvas')) }, `Open "${item.title}" v${a.version}`)) : null,
    a.status === 'pending'
      ? h('div', { class: 'row' }, comment, h('button', { onclick: (e) => decide('changes', e) }, a.list?.length ? 'Reject' : 'Request changes'), approve)
      : h('div', {}, h('span', { class: `status-chip ${a.status}` }, a.status === 'changes' ? (a.list?.length ? 'rejected' : 'changes requested') : a.status), a.unticked?.length ? h('span', { class: 'muted' }, ` ${a.list.length - a.unticked.length} of ${a.list.length}`) : '', a.comment ? h('span', { class: 'muted' }, ` “${a.comment}”`) : '', a.via ? h('span', { class: 'muted' }, a.via === 'voice-chat' ? ' · by voice in chat' : ' · by voice') : ''),
  );
}

// A list approved in one go (vocab_suggest's words, R11): every item with a tick box, all ticked; the user unticks
// the ones to leave out (sent as `unticked`, their indexes). "All" ticks or unticks every one.
function tickList(a) {
  let listener = () => {};
  const boxes = a.list.map((it, i) => h('input', { type: 'checkbox', checked: true, value: String(i), onchange: () => changed() }));
  const all = h('input', { type: 'checkbox', checked: true, onchange: () => (boxes.forEach((b) => (b.checked = all.checked)), changed()) });
  const count = h('span', { class: 'muted small', 'aria-live': 'polite' });
  const changed = () => {
    const n = boxes.filter((b) => b.checked).length;
    all.checked = n === boxes.length;
    all.indeterminate = n > 0 && n < boxes.length;
    count.textContent = `${n} of ${boxes.length} ticked`;
    listener(n, boxes.length);
  };
  const el = h('fieldset', { class: 'ticklist' },
    h('legend', { class: 'small' }, h('label', {}, all, ' All'), count),
    h('ul', {}, a.list.map((it, i) => h('li', {}, h('label', {}, boxes[i], h('b', {}, it.label), it.detail ? h('span', { class: 'muted small' }, ` · ${it.detail}`) : null)))),
  );
  el.unticked = () => boxes.flatMap((b, i) => (b.checked ? [] : [i]));
  el.onChange = (fn) => ((listener = fn), changed());
  return el;
}
function decidedList(a) {
  const left = new Set(a.status === 'approved' ? (a.unticked ?? []) : a.list.map((_, i) => i));
  return h('details', { class: 'ticklist decided' }, h('summary', { class: 'small muted' }, `${a.list.length} items`),
    h('ul', {}, a.list.map((it, i) => h('li', { class: left.has(i) ? 'left' : '' }, left.has(i) ? h('s', {}, it.label) : h('b', {}, it.label), it.detail ? h('span', { class: 'muted small' }, ` · ${it.detail}`) : null))));
}

// An audio file being made (server/audiorender.ts, web/audiorender.js): its progress, then a player and a download
// link; a failed one has Retry (it goes on from the parts the server has), one still being made has Cancel.
function audioCard(m, a) {
  const url = a.file ? fileUrl(a.file) : null;
  const act = (what) => api(`/api/audio/jobs/${a.id}/${what}`, {}).catch((e) => toast(e.message));
  const pct = a.parts ? Math.round((100 * a.done) / a.parts) : 0;
  const state = a.status === 'done' ? `ready · ${fmtSecs(a.seconds ?? 0)}` : a.status === 'encoding' ? 'encoding…' : a.status === 'failed' ? 'failed' : a.status === 'cancelled' ? 'cancelled' : a.status === 'rendering' ? `rendering · ${a.done} of ${a.parts} parts` : `waiting for ${a.engine === 'browser' ? 'a Kriya tab to render it' : 'the speech server'} · ${a.done} of ${a.parts} parts`;
  return h('div', { class: `msg card audio ${a.status}`, 'data-id': m.id, 'data-audio': a.id },
    h('div', { class: 'kind' }, icon('volume-2'), `Audio file · ${String(a.format).toUpperCase()}`, h('time', {}, time(m.ts))),
    h('div', { class: 'title' }, a.title),
    h('div', { class: 'small muted', 'data-audio-state': a.status }, state, a.engine === 'browser' ? ' · voice in this browser' : ' · speech server'),
    a.status === 'rendering' || a.status === 'waiting' || a.status === 'encoding' ? h('progress', { max: 100, value: a.status === 'encoding' ? 100 : pct }) : null,
    a.note ? h('div', { class: 'small muted' }, a.note) : null,
    a.error ? h('div', { class: 'details' }, a.error) : null,
    url ? h('audio', { controls: true, preload: 'metadata', src: url }) : null,
    h('div', { class: 'row' },
      url ? h('a', { class: 'btn', href: `${url}&download`, download: a.name ?? '' }, icon('download'), ` Download ${a.name ?? ''}`) : null,
      a.status === 'failed' || a.status === 'cancelled' ? h('button', { onclick: () => act('retry') }, icon('rotate-ccw'), ' Retry') : null,
      a.status === 'waiting' || a.status === 'rendering' ? h('button', { onclick: () => act('cancel') }, 'Cancel') : null),
  );
}
const fmtSecs = (s) => (s >= 60 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${Math.round(s)} s`);

// Play again: a message with a spoken part (its SAY line, or a progress note, which is read as its gist) has a
// speaker button that says it again in the same voice. It goes through the speech queue like any line (after the one
// playing, never over it; after a take); while it waits or plays the button is pressed and a second press takes back
// just that line (stopLine), not what is queued behind it.
const spokenPart = (m) => (m.role !== 'assistant' ? '' : (m.meta?.say ?? (m.meta?.progress ? gist(m.text) : '')).trim());
let replaying = null; // the message id whose spoken part is queued or playing
const replayTag = (id) => `replay:${id}`;

function replayButton(m) {
  const b = h('button', { type: 'button', class: 'replay', 'data-for': m.id, 'aria-label': 'Play again', onclick: (e) => (e.stopPropagation(), void toggleReplay(m)) });
  paintReplayButton(b);
  return b;
}
function paintReplayButton(b) {
  const on = b.dataset.for === replaying;
  if (b.getAttribute('aria-pressed') === String(on)) return;
  b.setAttribute('aria-pressed', String(on));
  b.title = on ? 'Stop' : 'Play again';
  b.replaceChildren(icon(on ? 'circle-stop' : 'volume-2'));
}
const paintReplay = () => $messages.querySelectorAll('button.replay').forEach(paintReplayButton);

async function toggleReplay(m) {
  if (replaying === m.id) return void stopLine(replayTag(m.id)); // the line's promise resets the button
  if (replaying) stopLine(replayTag(replaying));
  const id = (replaying = m.id);
  paintReplay();
  try {
    await speak(spokenPart(m), undefined, replayTag(id));
  } finally {
    if (replaying === id) replaying = null;
    paintReplay();
  }
}

// The chat is patched, not rebuilt: each message keeps its node until it changes (keyed by id and content), so a
// refetch of the whole state (a reconnect) leaves what is already shown alone. Only messages that arrive while the
// page is in view play the arrive animation.
const chatNodes = new Map(); // message id → { key, el }
const $hello = h('div', { class: 'msg event' }, 'Say hello, or ask for anything.');
let chatToBottom = false; // the next render scrolls to the latest message (the user sent something, the chat was reset)
export const chatToBottomNext = () => (chatToBottom = true);
let chatShown = false; // the first render (the history) doesn't animate
let chatAnimate = false; // this render's new messages animate: one or two arriving live, not a catch-up

// An approval card shows its item's title and version: it changes with the canvas too.
function chatKey(m) {
  const k = JSON.stringify(m);
  if (m.meta?.kind !== 'approval') return k;
  const it = S.canvas.items.find((i) => i.id === m.meta.approval?.itemId);
  return it ? `${k}|${it.title}|${it.current}` : k;
}

function chatNode(m) {
  const key = chatKey(m);
  const had = chatNodes.get(m.id);
  if (had?.key === key) return had.el;
  if (had && m.role === 'activity' && had.el.classList.contains('activity')) {
    patchActivity(had.el, m);
    had.key = key;
    return had.el;
  }
  const el = renderMessage(m);
  if (had) {
    if (had.el.querySelector('details')?.open) el.querySelector('details')?.setAttribute('open', '');
  } else if (chatAnimate) {
    el.classList.add('arrive');
    el.addEventListener('animationend', () => el.classList.remove('arrive'), { once: true });
  }
  chatNodes.set(m.id, { key, el });
  return el;
}

/** Make parent's children exactly `want`, in order, touching only the nodes that differ. */
function patchChildren(parent, want) {
  const keep = new Set(want);
  for (const c of [...parent.children]) if (!keep.has(c)) c.remove();
  let at = parent.firstElementChild;
  for (const el of want) {
    if (el === at) at = at.nextElementSibling;
    else parent.insertBefore(el, at);
  }
}

// The list follows the newest message only while the reader is at the bottom (web/kit/live.js). Scrolled up, what is
// on screen stays exactly where it is while messages arrive or change, and the "Jump to latest" pill shows.
const follow = followScroll($messages, { pill: true, threshold: 80 });

function renderChat() {
  const ids = new Set(S.chat.map((m) => m.id));
  for (const id of chatNodes.keys()) if (!ids.has(id)) chatNodes.delete(id);
  if ($messages.childNodes.length !== $messages.children.length) $messages.replaceChildren(); // a "Could not load" line
  chatAnimate = chatShown && !catchingUp && document.visibilityState === 'visible' && S.chat.filter((m) => !chatNodes.has(m.id)).length <= 2;
  // Voice takes not sent yet, with Resend, after the messages (web/voicefailed.js).
  follow.update(() => patchChildren($messages, [...(S.chat.length ? S.chat.map(chatNode) : [$hello]), ...failedNodes()]));
  if (chatToBottom) follow.toBottom();
  chatToBottom = false;
  chatShown = true;
  renderCount();
  renderTvLine();
}
registerPainter('chat', renderChat);

// When the message list shrinks (a phone's keyboard opens, the composer grows), keep the latest message in view.
let listH = 0;
const toBottom = () => ($messages.scrollTop = $messages.scrollHeight);
new ResizeObserver(() => {
  // At the bottom with the old height? (Again on the next frame: the keyboard resizes the page in more than one step.)
  if ($messages.scrollHeight - $messages.scrollTop - listH < 80) (toBottom(), requestAnimationFrame(toBottom));
  listH = $messages.clientHeight;
}).observe($messages);

const renderCount = () => (document.getElementById('chat-count').textContent = S.chat.length ? String(S.chat.length).padStart(3, '0') : '');

export function upsertMessage(m) {
  const i = S.chat.findIndex((x) => x.id === m.id);
  if (i >= 0) S.chat[i] = m;
  else {
    S.chat.push(m);
    if (S.loaded) speakNew(m);
    // Bounded (web/chatcap.js): a panel open for days kept every message and its nodes.
    capChat(S.chat, { reading: document.visibilityState === 'visible' && $messages.scrollHeight - $messages.scrollTop - $messages.clientHeight > 200 });
  }
  if (m.role === 'user') chatToBottom = true;
  invalidate('chat');
}
