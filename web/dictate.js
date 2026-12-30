// Secure dictation in the panel (server/dictate.ts, docs/SECURE-DICTATION.md): say a password or code letter by
// letter; it is typed into the focused field of the browser session, never through the assistant.
//
// - A big "Dictate secret" button floats over the live view while its page has a password or code field focused
//   (GET /api/dictate/status, every few seconds while a browser live view is on screen and this panel is visible).
//   The hand-off banner, a clicker button (action "dictate-secret") and saying "secure dictation" open it too. While
//   that live view's hand-off waits, its banner's "Dictate secret" is the one button for it (0.4.10 W3): no float.
// - The takes are recorded here (own recorder: never the voice route, no live previews) and posted as WAV to
//   /api/dictate/<id>/take with the panel token. Nothing is kept in this page but the masked preview; the value is
//   fetched only while "Hold to reveal" is held, shown in one element and cleared when it is let go.
// - Clicker while it is open: talk = speak / stop, answer = enter, ▲ (prev) = again, cancel = cancel.

import { handoffWaiting } from '/ui/browserhandoff.js';
import { panelFetch } from '/ui/panelauth.js';
import { encodeWav } from '/ui/voice.js';

const S = { ctx: null, d: null, el: null, fab: null, rec: null, busy: false, status: null, session: 'main', opening: null, poll: null, revealT: 0 };

function esc(t) {
  return String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

async function call(path, body, audio) {
  const init = audio
    ? { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: audio }
    : body === undefined
      ? { method: 'GET' }
      : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
  const r = await panelFetch(path, init);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { status: r.status });
  return j;
}

// ---------------------------------------------------------------- the floating button over the live view

/** The browser session of the live view on screen, or null. */
function liveSession() {
  const it = S.ctx?.focusedItem?.();
  return it && it.kind === 'tool' && it.tool === 'web-browser' ? String(it.state?.session || 'main') : null;
}

/** Is a hand-off waiting in the live view on screen (its banner has "Dictate secret")? */
const handoffBanner = () => { const s = liveSession(); return !!s && handoffWaiting(s); };

function renderFab() {
  const s = S.status;
  const show = !S.d && !handoffBanner() && s?.focus && (s.focus.kind === 'password' || s.focus.kind === 'code') && !s.never;
  if (!show) {
    S.fab?.remove();
    S.fab = null;
    return;
  }
  if (!S.fab) {
    S.fab = document.createElement('button');
    S.fab.type = 'button';
    S.fab.className = 'dx-fab';
    S.fab.name = 'dx-open';
    S.fab.onclick = () => openDictation(S.session);
    document.body.append(S.fab);
  }
  S.fab.innerHTML = `<span aria-hidden="true">🎙</span> Dictate ${s.focus.kind === 'code' ? 'code' : 'password'}`;
}

async function pollOnce() {
  const session = liveSession();
  if (!session || document.hidden || S.d) {
    if (!session) ((S.status = null), renderFab());
    return;
  }
  S.session = session;
  try {
    S.status = await call(`/api/dictate/status?session=${encodeURIComponent(session)}`);
  } catch {
    S.status = null;
  }
  renderFab();
}

// ---------------------------------------------------------------- recording (own, minimal: WAV from the worklet)

async function startRec() {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new Error('the microphone needs HTTPS');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
  const ctx = new AudioContext();
  await ctx.audioWorklet.addModule('/ui/rec-worklet.js');
  const src = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, 'rec');
  const chunks = [];
  node.port.onmessage = (e) => chunks.push(e.data);
  src.connect(node);
  S.rec = { stream, ctx, src, node, chunks, at: performance.now() };
}

/** Stop; the WAV (or null when it was too short). The PCM is dropped either way. */
async function stopRec(keep) {
  const r = S.rec;
  S.rec = null;
  if (!r) return null;
  try {
    r.src.disconnect();
    r.node.disconnect();
  } catch {}
  r.stream.getTracks().forEach((t) => t.stop());
  await r.ctx.close().catch(() => {});
  const long = performance.now() - r.at > 400;
  const wav = keep && long ? encodeWav(r.chunks, r.ctx.sampleRate) : null;
  for (const c of r.chunks) c.fill(0);
  r.chunks.length = 0;
  return wav;
}

// ---------------------------------------------------------------- the dialog

function set(p) {
  S.d = { ...S.d, ...p };
  render();
}

function render() {
  const d = S.d;
  if (!d) {
    S.el?.remove();
    S.el = null;
    renderFab();
    return;
  }
  S.fab?.remove();
  S.fab = null;
  if (!S.el) {
    S.el = document.createElement('div');
    S.el.className = 'dx-back';
    S.el.innerHTML = '<div class="dx-card" role="dialog" aria-modal="true" aria-labelledby="dx-title"></div>';
    document.body.append(S.el);
  }
  const st = d.status ?? {};
  const has = d.length > 0;
  const rec = !!S.rec;
  const what = d.kind === 'code' ? 'code' : d.kind === 'password' ? 'password' : 'secret';
  const saved = (st.saved ?? []).map((s, i) => `<button type="button" class="dx-btn" name="dx-saved" data-i="${i}">Type saved “${esc(s.entry)}” ${esc(s.field.toLowerCase())}</button>`).join('');
  const phones = st.phones ?? [];
  S.el.firstElementChild.innerHTML = `
    <h2 id="dx-title">Dictate ${what} <span class="dx-host">${esc(d.host)}</span></h2>
    <p class="dx-note" role="note"><span aria-hidden="true">⚠</span> Anyone in the room can hear what you say.</p>
    <div class="dx-preview" aria-live="polite">
      <div class="dx-dots" aria-hidden="true">${has ? '●'.repeat(Math.min(d.length, 32)) : '&nbsp;'}</div>
      <div class="dx-count" name="dx-count">${esc(d.message || (has ? d.preview : rec ? 'Listening… say it letter by letter' : 'Press Speak and say it letter by letter'))}</div>
      <div class="dx-reveal" name="dx-reveal" hidden></div>
    </div>
    <p class="dx-hint">“capital A”, “small b”, “digit five”, “double seven”, “at the rate”, “underscore”, “alpha bravo”, ek do teen, ondu eradu… Then say “enter”, or “again”.</p>
    <div class="dx-row">
      <button type="button" class="dx-btn dx-speak ${rec ? 'on' : ''}" name="dx-speak" ${S.busy ? 'disabled' : ''}>${rec ? '■ Stop' : has ? '🎙 Say it again' : '🎙 Speak'}</button>
      ${has ? `<button type="button" class="dx-btn" name="dx-more" ${S.busy || rec ? 'disabled' : ''}>＋ Add more</button>` : ''}
      <button type="button" class="dx-btn dx-enter" name="dx-enter" ${!has || S.busy || rec ? 'disabled' : ''}>⏎ Enter</button>
    </div>
    <div class="dx-row">
      <button type="button" class="dx-btn" name="dx-hold" ${!has ? 'disabled' : ''}>Hold to reveal</button>
      ${st.readback ? `<button type="button" class="dx-btn" name="dx-readback" ${!has ? 'disabled' : ''}>Read back on my phone</button>` : ''}
      <button type="button" class="dx-btn ghost" name="dx-cancel">Cancel</button>
    </div>
    ${d.kind !== 'code' ? `<label class="dx-check"><input type="checkbox" name="dx-save" ${d.save ? 'checked' : ''}> Save to the vault for ${esc(d.host)}</label>` : `<p class="dx-hint">For codes from SMS or email, the assistant can fill them itself where you allowed it (one-time codes).</p>`}
    ${phones.length ? `<label class="dx-check">Type into <select name="dx-target"><option value="">this browser</option>${phones.map((p) => `<option value="${esc(p.id)}" ${d.phone === p.id ? 'selected' : ''}>phone: ${esc(p.name)}</option>`).join('')}</select></label>` : ''}
    ${saved ? `<div class="dx-row dx-saved">${saved}</div>` : ''}`;
  const q = (n) => S.el.querySelector(`[name=${n}]`);
  q('dx-speak').onclick = () => void speak(false);
  q('dx-more') && (q('dx-more').onclick = () => void speak(true));
  q('dx-enter').onclick = () => void enter();
  q('dx-cancel').onclick = () => void cancel();
  q('dx-readback') && (q('dx-readback').onclick = () => void readback());
  q('dx-save') && (q('dx-save').onchange = (e) => (S.d.save = e.target.checked));
  q('dx-target') && (q('dx-target').onchange = (e) => (S.d.phone = e.target.value || null));
  for (const b of S.el.querySelectorAll('[name=dx-saved]')) b.onclick = () => void typeSaved(st.saved[Number(b.dataset.i)]);
  const hold = q('dx-hold');
  const down = (e) => (e.preventDefault(), void revealStart());
  // Held: the pointer is captured, so only letting go (or the browser taking it away) hides it again.
  hold.onpointerdown = (e) => {
    try {
      hold.setPointerCapture(e.pointerId);
    } catch {}
    down(e);
  };
  hold.onkeydown = (e) => (e.key === ' ' || e.key === 'Enter') && !e.repeat && down(e);
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture', 'keyup', 'blur']) hold.addEventListener(ev, revealEnd);
}

async function revealStart() {
  if (!S.d?.length) return;
  const t = ++S.revealT;
  try {
    const { value } = await call(`/api/dictate/${S.d.id}/reveal`, {});
    const el = S.el?.querySelector('[name=dx-reveal]');
    if (t !== S.revealT || !el) return; // let go already
    el.textContent = value;
    el.hidden = false;
  } catch (e) {
    say(e.message);
  }
}

function revealEnd() {
  S.revealT++;
  const el = S.el?.querySelector('[name=dx-reveal]');
  if (el) ((el.textContent = ''), (el.hidden = true));
}

const say = (message) => S.d && set({ message });

async function speak(append) {
  if (!S.d || S.busy) return;
  if (S.rec) return void finishTake();
  try {
    S.d.append = append;
    await startRec();
    set({ message: '' });
  } catch (e) {
    say(`Microphone unavailable: ${e.message}`);
  }
}

async function finishTake() {
  const wav = await stopRec(true);
  if (!wav) return say('Too short: press Speak and say it again');
  S.busy = true;
  set({ message: 'Working it out…' });
  try {
    const r = await call(`/api/dictate/${S.d.id}/take${S.d.append ? '?append=1' : ''}`, undefined, wav);
    S.busy = false;
    if (r.command === 'enter') return void enter();
    if (r.command === 'cancel') return close();
    if (r.command === 'readback') return void readback();
    if (r.command === 'again') return set({ length: 0, preview: r.preview, message: 'Cleared: press Speak and say it again' });
    const msg = r.heard === false ? `Didn't catch that${r.unclear ? ` (${r.unclear} word${r.unclear === 1 ? '' : 's'})` : ''}: say it letter by letter` : r.unclear ? `${r.unclear} word${r.unclear === 1 ? '' : 's'} not understood and left out: check, or say it again` : '';
    set({ length: r.length, preview: r.preview, message: msg });
  } catch (e) {
    S.busy = false;
    say(e.message);
  }
}

async function enter() {
  if (!S.d?.length || S.busy) return;
  S.busy = true;
  set({ message: 'Typing…' });
  try {
    const r = await call(`/api/dictate/${S.d.id}/enter`, { save: !!S.d.save, ...(S.d.phone ? { phone: S.d.phone } : {}) });
    S.busy = false;
    if (!r.ok) return say(`${r.text}: tap the field in the live view, then Enter again`);
    S.ctx?.toast?.(r.text[0].toUpperCase() + r.text.slice(1));
    close(false);
  } catch (e) {
    S.busy = false;
    if (e.status === 404) return close(false);
    say(e.message);
  }
}

async function readback() {
  try {
    const r = await call(`/api/dictate/${S.d.id}/readback`, {});
    say(`Read back on ${r.phones === 1 ? 'your phone' : `${r.phones} phones`}`);
  } catch (e) {
    say(e.message);
  }
}

async function typeSaved(s) {
  if (!s) return;
  try {
    const r = await call('/api/dictate/vault-fill', { session: S.d.session, entry: s.entry, field: s.field });
    if (!r.ok) return say(r.text);
    S.ctx?.toast?.(r.text[0].toUpperCase() + r.text.slice(1));
    close();
  } catch (e) {
    say(e.message);
  }
}

async function cancel() {
  close();
}

function close(tell = true) {
  const d = S.d;
  void stopRec(false).then(() => S.ctx?.giveBack?.());
  revealEnd();
  S.d = null;
  S.busy = false;
  if (tell && d?.id) void call(`/api/dictate/${d.id}/cancel`, {}).catch(() => {});
  render();
  void pollOnce();
}

/** Open secure dictation for a browser session (the live view on screen, else main). */
export async function openDictation(session = liveSession() || 'main') {
  if (S.d || S.opening) return;
  const turn = (S.opening = { stopped: false });
  // Hidden or locked meanwhile: it must not open for whoever sits there next, also when the page is back before it is ready.
  const stillWanted = () => {
    if (turn.stopped || document.hidden) throw new Error('not opened, because this page was hidden or locked. Open it again when you need it.');
  };
  try {
    await S.ctx?.lend?.();
    stillWanted();
    const status = await call(`/api/dictate/status?session=${encodeURIComponent(session)}`);
    stillWanted();
    const d = await call('/api/dictate/start', { session });
    try {
      stillWanted();
    } catch (e) {
      void call(`/api/dictate/${d.id}/cancel`, {}).catch(() => {});
      throw e;
    }
    S.d = { ...d, session, status, length: 0, message: '', save: false, phone: null };
    render();
    S.el.querySelector('[name=dx-speak]')?.focus();
  } catch (e) {
    S.ctx?.giveBack?.();
    S.ctx?.toast?.(`Secure dictation: ${e.message}`);
  } finally {
    S.opening = null;
  }
}

/** Is the dialog open (the clicker's keys are then its own)? */
export const dictating = () => !!S.d;
/** Open, or about to be. */
export const dictationHas = () => !!S.d || !!S.opening;

/** A clicker action while it is open: talk speaks / stops, answer enters, prev says again, cancel cancels. */
export function dictateAction(action) {
  if (!S.d) return false;
  if (action === 'talk' || action === 'dictate-secret') return (void speak(false), true);
  if (action === 'answer') return (void (S.rec ? finishTake() : enter()), true);
  if (action === 'prev') return (void speak(false), true);
  if (action === 'cancel' || action === 'next') return (S.rec ? void stopRec(false).then(() => render()) : close(), true);
  return true; // nothing else reaches the page behind it
}

/** Saying "secure dictation" (the chat's voice input, app.js). */
export const isDictatePhrase = (text) => /^\s*secure\s+dictation[\s.!]*$/i.test(String(text ?? ''));

/** Asks after the field in focus every few seconds; ctx.onlyLive (the OS view): only while a browser live view is on the screen. */
export function watchLive() {
  const on = !S.ctx.onlyLive || !!liveSession();
  if (on === !!S.poll) return;
  clearInterval(S.poll);
  S.poll = on ? setInterval(() => void pollOnce(), 2500) : null;
  void pollOnce();
}

/** Something else needs the microphone, or the page goes away: what is being said is thrown away; close: the dialog too. */
export function stopDictating({ close: shut = false } = {}) {
  if (shut && S.opening) S.opening.stopped = true; // it is still opening: it doesn't
  if (!S.d) return;
  if (shut) return close();
  if (S.rec) void stopRec(false).then(() => say('Stopped: something else uses the microphone. Press Speak again after that.'));
}

/**
 * ctx: { focusedItem(), toast(text), onlyLive?, lend?(): Promise, giveBack?(): who else listens in this page stops before the dialog
 * opens, and goes on when it is closed; lend throws, with the reason, when it may not open now }
 */
export function initDictate(ctx) {
  addEventListener('kriya:browser-handoff', () => renderFab());
  S.ctx = ctx;
  watchLive();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void pollOnce();
    else if (S.opening) S.opening.stopped = true;
  });
  addEventListener('keydown', (e) => {
    if (!S.d) return;
    if (e.key === 'Escape') (e.preventDefault(), close());
  });
  void pollOnce();
}
