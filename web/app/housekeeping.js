// Compact and Clear with their questions, and how full the conversation is: one text for Classic and the OS view.
import { confirm } from '/ui/kit/kit.js';

// The context chip's tooltip (0.4.12, CX1): how full the context is, the level the server compacts at, and why a
// compaction over it waits.
const WAITS = { approval: 'an approval it asked for is pending', review: 'a canvas review is open', awaited: 'you are waiting for a result it watches', recent: 'it compacted a few minutes ago' };
export function ctxTitle(m, ctx) {
  const at = m.autoCompactPct;
  const level = at > 0 ? ` It compacts by itself at ${at}% (Settings → Assistant), before its next message.` : at === 0 ? ' Compacting by itself is off (Settings → Assistant).' : '';
  const waits = m.autoCompactWaits && WAITS[m.autoCompactWaits] ? ` Over that now, it waits: ${WAITS[m.autoCompactWaits]}.` : '';
  return `Context used: ${ctx}% of the model's window.${level}${waits}`;
}
// Amber from the compaction level (or 80 % without one), red from 95 %.
export const ctxLevel = (m, ctx) => (ctx >= 95 ? 'bad' : ctx >= (m.autoCompactPct > 0 ? Math.min(80, m.autoCompactPct) : 80) ? 'warn' : '');

export const opLabel = (op) => ({ compacting: 'Compacting…', clearing: 'Clearing…', switching: 'Switching model…' })[op] ?? 'Clearing…';

/** Asks, then compacts. */
export async function compactChat({ api, toast }) {
  if (!(await confirm({ title: 'Compact the conversation?', message: 'The assistant saves what matters to memory and writes a summary. The chat keeps only the last 3 messages; the assistant continues from the summary.', ok: 'Compact' }))) return;
  const r = await api('/api/master/compact', {}).catch((e) => ({ ok: false, error: e.message }));
  if (!r.ok) alert(r.error);
  else if (r.afterTurn) toast('Compacting after the current turn');
}
/** Asks, then clears. */
export async function clearChat({ api }) {
  if (!(await confirm({ title: 'Clear all messages?', message: 'This is a blind clear: nothing is saved to memory, and the assistant starts a fresh conversation. Memory files, canvas items and workers stay.', ok: 'Clear', danger: true }))) return;
  const r = await api('/api/master/clear', {}).catch((e) => ({ ok: false, error: e.message }));
  if (!r.ok) alert(r.error);
}
