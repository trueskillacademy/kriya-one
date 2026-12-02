// Browser hand-offs in the panel (docs/BROWSER-HANDOFF.md). The assistant's browser needs the user (a CAPTCHA, a
// code): server/browserhandoff.ts sends `browser-handoff` events. 0.4.10 W3: ONE settled place for it. The session's
// live view on the canvas carries the only banner (what to do, Take control, Dictate secret, Done / hand back; a
// reminder updates it), and the chat has one quiet line (web/app/chat.js, with a link to the live view). The panel
// itself adds nothing on screen: no card, no toast, no updates pill (web/app/updates.js leaves kind "handoff" to the
// phone). A system notification (the UPA Desk shell's notify, else the browser's Notification where allowed and not
// embedded: inside the launchpad, the launchpad notifies) only while this panel is NOT visible, one per hand-off,
// replaced by its reminders (the same tag). Its link (?handoff=<id>, or the launchpad's upa:browser-handoff message)
// opens the session's live view on this device and puts it in take-control mode.

const S = { list: new Map(), ctx: null };
const embedded = window.parent !== window;

/** A system notification for a new hand-off or a reminder: only when the panel is out of sight. */
function notify(h) {
  if (document.visibilityState === 'visible') return;
  const title = h.reminders ? 'Still waiting for you in the browser' : 'The browser needs you';
  const body = `${h.reason} (session ${h.session})`;
  try {
    if (typeof window.UPADesk?.run === 'function' && !embedded) return void window.UPADesk.run('notify', { title, text: body });
    if (embedded || !('Notification' in window) || Notification.permission !== 'granted') return;
    const n = new Notification(title, { body, tag: `handoff-${h.id}`, requireInteraction: true });
    n.onclick = () => (window.focus(), n.close(), openHandoff(h.id));
  } catch {}
}

/** The web-browser live view frames of this panel (any hand-off's item). */
const liveViews = () => [...document.querySelectorAll('iframe')].filter((f) => (f.getAttribute('src') ?? '').includes('/tools/web-browser/app/'));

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
    for (const f of liveViews()) {
      if ((f.getAttribute('src') ?? '').includes(`item=${h.item}`)) f.contentWindow?.postMessage({ upa: 'browser-handoff-take', id: h.id }, '*');
    }
    setTimeout(ask, 400);
  };
  ask();
}

/** Show the hand-off's live view on this device (the canvas, its item focused) in take-control mode. */
export async function openHandoff(id) {
  const { api, focusItem, toast, reveal } = S.ctx;
  let h;
  try {
    h = await api(`/api/browser-handoffs/${id}`);
  } catch (e) {
    return toast(`Hand-off: ${e.message}`);
  }
  S.list.set(h.id, h);
  if (h.status !== 'waiting') return toast(h.status === 'done' ? 'Already handed back' : `That hand-off ${h.status === 'timeout' ? 'timed out' : 'was withdrawn'}`);
  if (!h.item) return toast('The live view was closed: ask the assistant to show the browser');
  reveal('canvas');
  focusItem(h.item);
  takeControl(h);
}

/** Is a hand-off waiting in this browser session (its live view's banner is then where to act)? */
export const handoffWaiting = (session) => [...S.list.values()].some((h) => h.status === 'waiting' && h.session === session);
const changed = () => dispatchEvent(new Event('kriya:browser-handoff'));

/** The `browser-handoff` event (app.js): a new one or a reminder notifies, when the panel is out of sight. */
export function onBrowserHandoff(e) {
  const h = e.handoff;
  if (!h?.id) return;
  const prev = S.list.get(h.id);
  S.list.set(h.id, h);
  if (h.status === 'waiting' && (!prev || h.reminders > prev.reminders)) notify(h);
  if (prev?.status !== h.status) changed();
}

/** Boot: the hand-offs waiting now, a link that names one (?handoff=), and the messages of the launchpad and the live view. */
export function initBrowserHandoffs(ctx) {
  S.ctx = ctx;
  ctx.api('/api/browser-handoffs?status=waiting').then((r) => {
    for (const h of r.handoffs ?? []) S.list.set(h.id, h);
    changed();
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
    const d = e.data;
    if (e.source === window.parent && d?.type === 'upa:browser-handoff' && /^bh[a-z0-9]{6}$/.test(d.id ?? '')) return void openHandoff(d.id);
    // The live view's "Dictate secret": the panel's secure dictation for that browser session (web/dictate.js).
    if (d?.upa === 'browser-handoff-dictate' && typeof d.session === 'string' && /^[a-z0-9][a-z0-9_-]{0,39}$/.test(d.session) && liveViews().some((f) => f.contentWindow === e.source)) S.ctx.dictate?.(d.session);
  });
}
