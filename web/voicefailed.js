// Voice takes that weren't sent (item 65): kept on this device (web/voicekeep.js), shown at the end of the chat as a
// "not sent" spoken message with a Resend button. Resend uploads the same audio again (or, when it was transcribed and
// only the send failed, sends the same text), with the take's id, so the server never makes a second message of it
// (server/takes.ts). One automatic resend per take once the server answers again (the network came back). When a
// resend fails too, Save recording downloads the audio, and the take stays in Failed recordings (the voice menu) to send
// later. Sent takes are deleted; kept ones after 7 days.
//
// The panel (app.js) gives: api (its fetch), toast, rerender (re-render the chat), and calls failedNodes() at the end of
// the chat and openFailedRecordings() from the voice menu.

import { icon } from '/ui/icons.js';
import { confirm, disclosure } from '/ui/kit/kit.js';
import { onTake, transcribe, voiceServers } from '/ui/voice.js';
import { engineWords, VOICE_SETTINGS_HREF, VOICE_SETTINGS_LABEL, voiceProblem } from '/ui/voiceerror.js';
import { KEEP_DAYS, keepDrop, keepSweep, keptAudio, keptFileName, keptTake, keptTakes, keepUpdate, onKept } from '/ui/voicekeep.js';

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

// own(take): what sends a kept take of this page's own kind, also after a reload (Kriya's window in the OS view); or null.
const deps = { own: () => null, api: null, toast: () => {}, rerender: () => {} };
/** The failed takes (status 'failed'), and the ones a resend from here is sending. */
let items = [];
const sending = new Map(); // id → status line ("Sending… 40%", "Transcribing…")
const targets = new Map(); // id → the take's target (this page only: its deliver goes where the take was said to)
const nodes = new Map(); // id → { key, el }
let dlg = null;

/** How often the server is asked whether it is back, after a failure; and for how long. */
export const PROBE_MS = 10_000;
const PROBE_FOR_MS = 30 * 60_000;
let probeT = null;
let probeUntil = 0;

const clock = (s) => (s < 60 ? `${Math.max(1, Math.round(s))} s` : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`);
const kb = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const when = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const hhmm = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function initVoiceFailed(o) {
  Object.assign(deps, o);
  onKept(() => void refresh());
  // A failed take from this page: its target is remembered, so a resend delivers where it was said to.
  onTake((what, info) => {
    if (what !== 'failed' || !info?.id || info.target?.kind === 'box') return;
    if (info.target) targets.set(info.id, info.target);
    void refresh().then(probe);
  });
  addEventListener('online', () => void autoRetry());
  void keepSweep().catch(() => 0).then(refresh).then(probe);
}

async function refresh() {
  try {
    items = (await keptTakes()).filter((r) => r.kind !== 'box' && (r.status === 'failed' || sending.has(r.id))); // 'box': said into a text box of Kriya's (universe/newapp/speak.js), never for the chat
  } catch {
    items = []; // no IndexedDB here (a private window): nothing kept, nothing to show
  }
  deps.rerender();
  if (dlg) paintList();
}

/** How many takes wait to be sent (for the voice menu). */
export const failedCount = () => items.length;

// ---- the automatic resend ----

/** Ask the server whether it is back (every PROBE_MS while takes wait); the first answer resends each take once. */
function probe() {
  clearTimeout(probeT);
  if (!items.some((r) => !r.auto)) return;
  probeUntil ||= Date.now() + PROBE_FOR_MS;
  if (Date.now() > probeUntil) return void (probeUntil = 0);
  probeT = setTimeout(async () => {
    const up = await fetch('/api/voice/status', { cache: 'no-store' }).then((r) => r.ok, () => false);
    if (up) await autoRetry();
    else probe();
  }, PROBE_MS);
}

async function autoRetry() {
  probeUntil = 0;
  for (const r of items.filter((x) => !x.auto && !sending.has(x.id))) await resend(r.id, true);
}

// ---- resend ----

function setStatus(id, s) {
  sending.set(id, s);
  deps.rerender();
  if (dlg) paintList();
}

/** Where a resent take goes: its own target when this page has it, else the assistant (a spoken message). */
function deliverFor(r) {
  const own = deps.own(r);
  if (own) return (text) => own(text, r.id);
  const t = targets.get(r.id);
  if (t?.deliver) return (text) => t.deliver(text, r.id);
  return async (text) => {
    const said = ['assistant', 'universe'].includes(r.kind) || !r.label ? text : `(said about “${r.label}”) ${text}`;
    try {
      await deps.api('/api/chat', { text: said, voice: true, take: r.id });
    } catch (e) {
      // The first attempt did get through: the server knows the take's id. One message, not two.
      if (e.status === 409 && e.body?.take) return 'Already sent';
      throw e;
    }
    return 'Sent to the assistant';
  };
}

/** Send a kept take again: the same audio (or its transcript), the same take id. auto: the one automatic try. */
export async function resend(id, auto = false) {
  if (sending.has(id)) return;
  const r = await keptTake(id).catch(() => null);
  if (!r) return void refresh();
  setStatus(id, 'Sending…');
  await keepUpdate(id, { status: 'sending', ...(auto ? { auto: true } : {}) }).catch(() => {});
  let text = r.text;
  try {
    if (!text) {
      const audio = await keptAudio(id);
      if (!audio?.size) throw new Error('The recording is empty');
      text = await transcribe(audio, {
        detached: true,
        onProgress: (n, total) => setStatus(id, `Sending ${kb(audio.size)}… ${Math.floor((100 * n) / (total || 1))}%`),
        onSent: () => setStatus(id, 'Transcribing…'),
      });
      if (!text) throw new Error('Nothing was heard in it');
      await keepUpdate(id, { text });
    }
    setStatus(id, 'Sending…');
    const said = await deliverFor(r)(text);
    sending.delete(id);
    targets.delete(id);
    await keepDrop(id);
    deps.toast(said || 'Sent', 2500);
  } catch (e) {
    sending.delete(id);
    const tries = (r.tries || 1) + 1;
    // In plain words (0.4.9 R10b); the engine's or server's own behind "details".
    const p = voiceProblem(e, { servers: voiceServers() });
    await keepUpdate(id, { status: 'failed', error: p.text, detail: p.detail, problem: p.kind, tries, ...(text ? { text } : {}) }).catch(() => {});
    deps.toast(`${auto ? 'Tried again, not sent' : 'Not sent'}: ${p.short}. Save the recording, or resend it later from Failed recordings.`, 6000);
    await refresh();
  }
}

/** Download a kept take's audio. */
export async function saveRecording(id) {
  const r = await keptTake(id);
  const audio = r && (await keptAudio(id));
  if (!audio) return deps.toast('That recording is gone', 2500);
  const url = URL.createObjectURL(audio);
  const a = h('a', { href: url, download: keptFileName(r) });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function remove(id) {
  if (!(await confirm({ title: 'Delete this recording?', message: 'It was never sent. This can’t be undone.', ok: 'Delete', danger: true }))) return;
  targets.delete(id);
  await keepDrop(id);
}

// ---- the chat: a "not sent" message per failed take ----

function actions(r) {
  const busy = sending.get(r.id);
  if (busy) return h('div', { class: 'vf-row' }, h('span', { class: 'vf-busy', role: 'status' }, icon('loader-circle', 'vf-spin'), busy));
  const again = (r.tries ?? 1) >= 2;
  return h('div', { class: 'vf-row' },
    h('button', { type: 'button', class: 'vf-resend', onclick: () => void resend(r.id) }, icon('rotate-ccw'), 'Resend'),
    again ? h('button', { type: 'button', class: 'vf-save', onclick: () => void saveRecording(r.id) }, icon('download'), 'Save recording') : null,
    again ? h('button', { type: 'button', class: 'linkish vf-open', onclick: () => openFailedRecordings() }, 'Failed recordings') : null,
  );
}

/**
 * Why a take wasn't sent, in plain words (0.4.9 R10b): {text, detail, settings}. A take kept by an older version has
 * the engine's words as its error ("memory access out of bounds"): said plainly here too.
 */
function why(r) {
  if (!r.error) return null;
  if (!r.detail && engineWords(r.error)) {
    const p = voiceProblem(new Error(r.error));
    return { text: p.text, detail: p.detail, settings: p.settings };
  }
  return { text: r.error, detail: r.detail || '', settings: r.problem === 'browser' };
}

/** The reason line: its "Settings → Voice & speech" a link there, and the technical words behind a small "details". */
function reason(w) {
  const at = w.settings ? w.text.indexOf(VOICE_SETTINGS_LABEL) : -1;
  const words = at < 0 ? [w.text] : [w.text.slice(0, at), h('a', { class: 'vf-settings', href: VOICE_SETTINGS_HREF }, VOICE_SETTINGS_LABEL), w.text.slice(at + VOICE_SETTINGS_LABEL.length)];
  return [
    h('div', { class: 'vf-err' }, ...words),
    w.detail ? disclosure({ summary: 'details', attrs: { class: 'k-disclosure--plain vf-details' } }, h('code', { class: 'vf-detail-text' }, w.detail)) : null,
  ];
}

function bubble(r) {
  const what = r.text ? 'transcribed, not sent' : 'not sent';
  return h('div', { class: 'msg user src-spoken vf-failed', 'data-take': r.id },
    h('div', { class: 'from' }, icon('mic-off'), h('span', { class: 'who' }, `spoken · ${what}`), r.kind !== 'assistant' && r.label ? h('span', { class: 'what' }, r.label) : null, h('time', {}, hhmm(r.createdAt))),
    h('div', { class: 'body' }, r.text || `Voice message · ${clock(r.secs || 0)} · ${kb(r.size || 0)}`),
    r.error && !sending.has(r.id) ? reason(why(r)) : null,
    actions(r),
  );
}

/** The "not sent" messages, for the end of the chat (kept by id while unchanged, so the chat's patching leaves them). */
export function failedNodes() {
  const out = [];
  const ids = new Set(items.map((r) => r.id));
  for (const id of nodes.keys()) if (!ids.has(id)) nodes.delete(id);
  for (const r of items) {
    const key = JSON.stringify([r.status, r.error, r.detail, r.tries, r.text, r.size, sending.get(r.id) ?? '']);
    const had = nodes.get(r.id);
    if (had?.key === key) out.push(had.el);
    else {
      const el = bubble(r);
      nodes.set(r.id, { key, el });
      out.push(el);
    }
  }
  return out;
}

// ---- the Failed recordings list ----

function paintList() {
  const body = dlg?.querySelector('.vf-list-body');
  if (!body) return;
  body.replaceChildren(
    items.length
      ? h('ul', { class: 'vf-items' }, items.map((r) => h('li', { class: 'vf-item', 'data-take': r.id },
          h('div', { class: 'vf-meta' },
            h('b', {}, when(r.createdAt)),
            h('span', { class: 'muted' }, `${clock(r.secs || 0)} · ${kb(r.size || 0)} · to ${r.label || 'Assistant'}`),
            r.text ? h('span', { class: 'vf-text' }, `“${r.text}”`) : null,
            sending.has(r.id) ? h('span', { class: 'vf-busy', role: 'status' }, sending.get(r.id)) : r.error ? h('span', { class: 'vf-err' }, why(r).text) : null),
          h('div', { class: 'vf-acts' },
            h('button', { type: 'button', class: 'vf-resend', disabled: sending.has(r.id), onclick: () => void resend(r.id) }, icon('rotate-ccw'), 'Resend'),
            h('button', { type: 'button', class: 'vf-save', onclick: () => void saveRecording(r.id) }, icon('download'), 'Save'),
            h('button', { type: 'button', class: 'ghost icon-btn vf-del danger', title: 'Delete', 'aria-label': 'Delete this recording', onclick: () => void remove(r.id) }, icon('trash-2'))))))
      : h('p', { class: 'muted vf-empty' }, 'No failed recordings. Everything you said was sent.'),
  );
}

/** The list of takes not sent yet: resend, save or delete each. */
export function openFailedRecordings() {
  dlg?.close();
  dlg = h('dialog', { class: 'settings vf-list', 'aria-label': 'Failed recordings' },
    h('div', { class: 'set-head' }, h('span', { class: 'kicker' }, h('span', { class: 'slashes' }, '//'), ' Failed recordings'), h('button', { type: 'button', class: 'ghost icon-btn', 'aria-label': 'Close', title: 'Close', onclick: () => dlg?.close() }, icon('x'))),
    h('div', { class: 'set-body' },
      h('p', { class: 'small muted' }, `Voice messages that weren't sent. They stay on this device until they are sent, for ${KEEP_DAYS} days at most.`),
      h('div', { class: 'vf-list-body' })));
  document.body.append(dlg);
  const me = dlg;
  me.addEventListener('close', () => (me.remove(), dlg === me && (dlg = null)));
  paintList();
  dlg.showModal();
  return dlg;
}
