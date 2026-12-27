// The canvas changed (the server's `canvas` event): what the panel, and the OS view's Whiteboard, do about it.
import { place } from '/ui/app/canvasplace.js';
import { frame } from '/ui/app/canvas.js';
import { refreshPublishApps } from '/ui/app/publish.js';
import { invalidate, toastLater } from '/ui/app/render.js';
import { reviewOn, S } from '/ui/app/state.js';

export function takeCanvas(e) {
  const prevFocus = S.canvas.focus;
  const prev = new Map(S.canvas.items.map((i) => [i.id, i]));
  const known = new Set(prev.keys());
  const pendingId = (i) => (i?.approval?.status === 'pending' ? i.approval.id : null);
  if (S.loaded && e.items.some((i) => !prev.has(i.id) || i.versions.length > prev.get(i.id).versions.length || (pendingId(i) && pendingId(i) !== pendingId(prev.get(i.id))))) place.news();
  const wasReview = reviewOn();
  S.canvas = { items: e.items, focus: e.focus, review: e.review ?? null };
  if (reviewOn() !== wasReview) {
    invalidate('review');
    if (e.review?.by === 'agent') toastLater(reviewOn() ? 'Review mode on · Esc to leave' : 'Review mode off', 2500);
  } else if (reviewOn()) {
    // The item under review got a new version (it shows by itself), or another item is now in focus. A burst
    // shows only the last of these, with the render.
    const it = e.items.find((i) => i.id === e.focus);
    const was = prev.get(e.focus);
    if (it && e.focus !== prevFocus) toastLater(it.title, 1800);
    else if (it && was && it.versions.length > was.versions.length) toastLater(`${it.title} · v${it.versions.at(-1).n}${it.versions.at(-1).note ? ` · ${it.versions.at(-1).note}` : ''}`, 2500);
  }
  // Something new (or newly focused) by the assistant: show it.
  if (e.focus !== prevFocus || e.items.some((i) => !known.has(i.id))) S.view = null;
  // Approval cards in the chat link to items (their key includes the item, so only those redraw).
  invalidate(S.view ? 'tabs' : 'canvas', 'chat');
  void refreshPublishApps();
  for (const f of place.frames?.values() ?? (frame ? [frame] : [])) f.el.contentWindow?.postMessage({ upa: 'item', itemId: f.itemId }, '*');
}
