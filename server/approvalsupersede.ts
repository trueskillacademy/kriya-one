import type { Approval } from './store.ts';

// Item 96: approvals without a canvas item are superseded too. When the agent asks again for the same outward action
// (the same send to the same people), the newer request is the one that counts; the older one, left pending, would
// stay pending for ever (compaction keeps pending cards) and the panel would keep offering it. Pure: canvas.ts applies it.

type A = Pick<Approval, 'id' | 'itemId' | 'status' | 'createdAt' | 'outward'>;

/** One key per outward action: action, target and the recipients (any order, any case). Null without one. */
export function outwardKey(o: Approval['outward'] | undefined | null): string | null {
  if (!o?.action) return null;
  const to = [...(o.recipients ?? [])].map((r) => String(r).trim().toLowerCase()).sort();
  return JSON.stringify([o.action, o.target ?? '', to]);
}

/** Pending item-less approvals that a later approval (any status) for the same outward action supersedes. "Later" is
 * by createdAt, then by list order (requests made within the same millisecond have the same createdAt). */
export function supersededIds(approvals: A[]): string[] {
  const newest = new Map<string, { at: string; i: number }>(); // key → the newest approval with it
  approvals.forEach((a, i) => {
    const k = !a.itemId ? outwardKey(a.outward) : null;
    const n = k ? newest.get(k) : null;
    if (k && (!n || n.at <= a.createdAt)) newest.set(k, { at: a.createdAt, i });
  });
  return approvals.filter((a, i) => {
    const k = !a.itemId && a.status === 'pending' ? outwardKey(a.outward) : null;
    const n = k ? newest.get(k)! : null;
    return !!n && n.i !== i && a.createdAt <= n.at;
  }).map((a) => a.id);
}
