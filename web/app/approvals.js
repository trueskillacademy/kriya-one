// Approvals: a decision tapped on the panel's own card or bar, and the list of the ones still waiting.
import { trusted } from '/ui/panelauth.js';
import { collectPending, denyBody } from '/ui/pendingapprovals.js';
import { api } from '/ui/app/api.js';
import { place } from '/ui/app/canvasplace.js';
import { h } from '/ui/app/dom.js';
import { S } from '/ui/app/state.js';

/**
 * An approval decided on the panel's own card or bar: only for a real tap or key (trusted(e), panelauth.js), never a
 * canvas page's script clicking the button. Its result, or a rejection the callers show.
 */
export function tapDecide(e, id, body) {
  if (!trusted(e)) {
    console.warn('approval: ignored a click that did not come from the user');
    return Promise.resolve(null);
  }
  return place.sent(api(`/api/approvals/${id}`, body));
}

/** AP1: Deny, for a card with Approve (style.css .deny keeps it away from that one). reason(): the card's comment, if it has a line. */
export const denyButton = (id, reason = () => '', then = (r) => r) =>
  h('button', { type: 'button', class: 'deny', title: 'Say no. A reason is optional.', onclick: (e) => tapDecide(e, id, denyBody(reason())).then(then, (err) => alert(err.message)) }, 'Deny');

/**
 * Approvals still waiting: the canvas items' (the current request of each), then those without an item (in the chat,
 * host workers). An item's older request may still say pending in its chat card, so only the item's own one counts.
 */
export function pendingApprovals() {
  return collectPending({ items: S.canvas.items, chat: S.chat, host: S.hostWorkers.approvals, server: S.approvals });
}
export const pendingMap = (list) => (Array.isArray(list) ? new Map(list.map((a) => [a.id, a])) : null);
