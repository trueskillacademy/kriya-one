// Browser hand-offs in the panel (docs/BROWSER-HANDOFF.md). The assistant's browser needs the user (a CAPTCHA, a
// code): server/browserhandoff.ts sends `browser-handoff` events. While one waits, a banner at the top says what for,
// with "Open live view" and "Done, hand back"; a new one (or a reminder) also shows a system notification where this
// panel can (the UPA Desk shell's notify, else the browser's Notification when allowed and not embedded: inside the
// launchpad, the launchpad notifies). The notification's link (?handoff=<id>, or the launchpad's upa:browser-handoff
// message) opens the session's live view on this device and puts it in take-control mode.

const S = { list: new Map(), dismissed: new Set(), ctx: null, el: null };
const embedded = window.parent !== window;

function esc(t) {
  return String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

function render() {
  const waiting = [...S.list.values()].filter((h) => h.status === 'waiting' && !S.dismissed.has(h.id)).sort((a, b) => b.at.localeCompare(a.at));
  if (!waiting.length) {
    S.el?.remove();
    S.el = null;
    return;
  }
  const h = waiting[0];
  if (!S.el) {
    S.el = document.createElement('div');
    S.el.id = 'bh-banner';
    S.el.className = 'bh-banner';
    S.el.setAttribute('role', 'alert');
    document.body.append(S.el);
  }
  const ask = !embedded && 'Notification' in window && Notification.permission === 'default';
  S.el.dataset.handoff = h.id;
  S.el.innerHTML = `<span class="bh-hand" aria-hidden="true">✋</span>
    <div class="bh-text"><b>The browser needs you${waiting.length > 1 ? ` (${waiting.length})` : ''}</b><span>${esc(h.reason)} · session ${esc(h.session)}</span></div>
    <button type="button" class="bh-btn" name="bh-open">Open live view</button>
    <button type="button" class="bh-btn" name="bh-dictate" title="Say a password or code letter by letter: typed into the page, never seen by the assistant">🎙 Dictate secret</button>
    <button type="button" class="bh-btn primary" name="bh-done">Done, hand back</button>
    ${ask ? '<button type="button" class="bh-btn ghost" name="bh-notify" title="Show a notification on this device when the browser needs you">Notify me</button>' : ''}
    <button type="button" class="bh-x" name="bh-dismiss" aria-label="Hide (it keeps waiting)" title="Hide (it keeps waiting)">✕</button>`;
  S.el.querySelector('[name=bh-open]').onclick = () => openHandoff(h.id);
  S.el.querySelector('[name=bh-done]').onclick = () => handBack(h.id);
  S.el.querySelector('[name=bh-dictate]').onclick = () => S.ctx.dictate?.(h.session);
  S.el.querySelector('[name=bh-dismiss]').onclick = () => (S.dismissed.add(h.id), render());
  const n = S.el.querySelector('[name=bh-notify]');
  if (n) n.onclick = () => Notification.requestPermission().then(render, render);
}

/** A system notification for a new hand-off or a reminder. */
function notify(h) {
  const title = h.reminders ? 'Still waiting for you in the browser' : 'The browser needs you';
  const body = `${h.reason} (session ${h.session})`;
  try {
    if (typeof window.UPADesk?.run === 'function' && !embedded) return void window.UPADesk.run('notify', { title, text: body });
    if (embedded || !('Notification' in window) || Notification.permission !== 'granted') return;
    const n = new Notification(title, { body, tag: `handoff-${h.id}`, requireInteraction: true });
    n.onclick = () => (window.focus(), n.close(), openHandoff(h.id));
  } catch {}
}

/** Put the live view of the hand-off's item in take-control mode: ask its frame until it answers (it may be loading). */
function takeControl(h) {
  const until = Date.now() + 15_000;
  let done = false;
  const ack = (e) => {
    if (e.data?.upa === 'browser-handoff-taken' && e.data.id === h.id) done = true;
  };
  addEventListener('message', ack);
  const ask = () => {
    if (done || Date.now() > until) return removeEventListener('message', ack);
    for (const f of document.querySelectorAll('iframe')) {
      if ((f.getAttribute('src') ?? '').includes(`item=${h.item}`)) f.contentWindow?.postMessage({ upa: 'browser-handoff-take', id: h.id }, '*');
    }
    setTimeout(ask, 400);
  };
  ask();
}

export async function openHandoff(id) {
  const { api, focusItem, toast, reveal } = S.ctx;
  let h;
  try {
    h = await api(`/api/browser-handoffs/${id}`);
  } catch (e) {
    return toast(`Hand-off: ${e.message}`);
  }
  S.list.set(h.id, h);
  render();
  if (h.status !== 'waiting') return toast(h.status === 'done' ? 'Already handed back' : `That hand-off ${h.status === 'timeout' ? 'timed out' : 'was withdrawn'}`);
  if (!h.item) return toast('The live view was closed: ask the assistant to show the browser');
  // The live view has its own hand-off bar: no second one over it on this device.
  S.dismissed.add(h.id);
  render();
  reveal('canvas');
  focusItem(h.item);
  takeControl(h);
}

async function handBack(id) {
  try {
    await S.ctx.api(`/api/browser-handoffs/${id}/done`, {});
    S.ctx.toast('Handed back to the assistant');
  } catch (e) {
    S.ctx.toast(`Could not hand back: ${e.message}`);
  }
}

/** The `browser-handoff` event (app.js). */
export function onBrowserHandoff(e) {
  const h = e.handoff;
  if (!h?.id) return;
  const prev = S.list.get(h.id);
  S.list.set(h.id, h);
  if (h.status === 'waiting' && (!prev || h.reminders > prev.reminders)) {
    S.dismissed.delete(h.id);
    notify(h);
  }
  render();
}

/** Boot: the hand-offs waiting now, then a link that names one (?handoff=), and the launchpad's message. */
export function initBrowserHandoffs(ctx) {
  S.ctx = ctx;
  ctx.api('/api/browser-handoffs?status=waiting').then((r) => {
    for (const h of r.handoffs ?? []) S.list.set(h.id, h);
    render();
  }, () => {});
  const q = new URLSearchParams(location.search);
  const id = q.get('handoff');
  if (id && /^bh[a-z0-9]{6}$/.test(id)) {
    q.delete('handoff');
    try {
      history.replaceState(null, '', `${location.pathname}${q.size ? `?${q}` : ''}${location.hash}`);
    } catch {}
    // After the canvas has loaded (app.js loads the state first).
    const when = (n = 0) => (ctx.ready() || n > 50 ? openHandoff(id) : setTimeout(() => when(n + 1), 200));
    when();
  }
  addEventListener('message', (e) => {
    if (e.source !== window.parent || e.data?.type !== 'upa:browser-handoff' || !/^bh[a-z0-9]{6}$/.test(e.data.id ?? '')) return;
    openHandoff(e.data.id);
  });
}
