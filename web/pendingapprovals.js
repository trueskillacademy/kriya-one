// Approvals still waiting, as the panel shows them (item 96): the review-mode bar, the voice approvals, the status dot.
// The server's pending list (/api/state approvals, then each approval event, refetched on resume) is the truth. Chat
// cards and canvas items only add to it before it is known; a card that still says pending (an older copy, a request
// the agent asked again) never brings back one the server has decided or cancelled. Pure: app.js holds the state.

/** The approval event: a pending one joins the server list, anything else (decided, cancelled) leaves it at once. */
export function applyApproval(server, a) {
  if (!server || !a?.id) return;
  if (a.status === 'pending') server.set(a.id, a);
  else server.delete(a.id);
}

/**
 * Newest first. items: the canvas items (each with its current request); chat: the chat messages (approval cards);
 * host: host-worker approvals from the launchpad (pending by definition); server: Map id → approval, or null while
 * not loaded. An item's older request may still say pending in its chat card, so only the item's own one counts.
 */
export function collectPending({ items, chat, host, server }) {
  const ok = (a) => a?.status === 'pending' && (!server || server.has(a.id));
  const out = new Map();
  for (const i of items) if (ok(i.approval)) out.set(i.approval.id, i.approval);
  for (const m of chat) {
    const a = m.meta?.kind === 'approval' ? m.meta.approval : null;
    if (ok(a) && !a.itemId && !out.has(a.id)) out.set(a.id, a);
  }
  // Known to the server but not on screen yet (its card compacted away, or the canvas not redrawn): it waits too.
  for (const a of server?.values() ?? []) if (a.status === 'pending' && !out.has(a.id) && (!a.itemId || items.some((i) => i.id === a.itemId))) out.set(a.id, a);
  for (const a of host) if (!out.has(a.id)) out.set(a.id, { ...a, status: 'pending' });
  return [...out.values()].sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
}

/** The one the review-mode bar offers: the reviewed item's, else the newest other one (the bar links to its item). */
export function pickForReview(pending, itemId) {
  return pending.find((a) => a.itemId === itemId) ?? pending[0] ?? null;
}

/**
 * AP1: the Deny button of every approval card. For the server it is a decline like any other ('changes'); the comment says
 * that it was a plain no, for the assistant and for the card. reason: what the person wrote, if anything.
 */
export const denyBody = (reason = '') => ({ decision: 'changes', comment: ['Denied', String(reason ?? '').trim()].filter(Boolean).join(': ') });
/** A decided one in words: { word: its chip, said: what the person wrote with it, or '' }. */
export function decidedView(a) {
  if (a.status !== 'changes') return { word: a.status, said: a.comment ?? '' };
  const no = /^Denied(?:: ([\s\S]*))?$/.exec(a.comment ?? '');
  return no || a.list?.length ? { word: 'denied', said: no ? no[1] ?? '' : a.comment ?? '' } : { word: 'changes requested', said: a.comment ?? '' };
}
