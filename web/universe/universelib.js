// The OS view's rules, without a page (test/universelib.test.ts runs them in node): where the screen goes, which app is next,
// and the Undo button. The page is universe.js, the server's side server/universe.ts; Kriya's window has its own (kriya/rules.js).

/**
 * Kriya's work goes on in an app: does that app come to the screen? Only when the person has none before them: they are never
 * pulled away from the app they are in, nor from the desktop they went to while Kriya works. Else the dock shows where the
 * work is, and "Show me" goes there.
 * at: { front, kAt: where Kriya was last seen working in this request (null: not yet) }
 */
export const follows = (at, id) => at.front === id || (at.front === null && (at.kAt === null || at.kAt === id));

/** The next open app, in the order of the bar. */
export function nextApp(order, open, front, by) {
  const on = order.filter((x) => open.includes(x));
  if (!on.length) return null;
  const i = on.indexOf(front);
  return on[(i < 0 ? 0 : i + by + on.length) % on.length];
}

/** Words to compare names by (as server/universeapps.ts plain). */
export const plain = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[’'`]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** The Undo button in the top line: { label, on }. */
export const undoView = (s) => (s?.phase === 'working' || s?.phase === 'asking' ? { label: 'Stop and undo', on: true } : s?.undo ? { label: `Undo: ${s.undo}`, on: true } : { label: 'Undo Kriya’s work', on: false });
