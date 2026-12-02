import { enqueue } from './inbox.ts';
import { store } from './store.ts';

// Item 106: a Kriya Desktop incident (a hang and how it recovered, a renderer crash, a memory-guard reload), reported
// by Kriya Desktop to this server (onedesktop.ts). It lands in the inbox as "[kriya-desktop incident · <machine>] …"
// and as an event line in the chat. The text is machine-made by Kriya Desktop (counts, states, an origin): no content
// from a page.

export type Incident = { id: string; machine: string; kind: string; text: string };
const seen = new Map<string, string>();

/** An incident into the chat (an event line) and the inbox; the same id twice is delivered once. */
export function deliverIncident(n: Incident): { inbox_id: string; duplicate?: true } {
  const dup = seen.get(n.id);
  if (dup) return { inbox_id: dup, duplicate: true };
  const machine = n.machine.replace(/[\u0000-\u001f\]]/g, ' ').trim();
  const first = n.text.split('\n')[0]!.replace(/^\[kriya-desktop incident · [^\]]*\]\s*/, '').slice(0, 240);
  store.postChat('event', `Kriya Desktop on ${machine}: ${first}`, { kind: 'desk-incident' });
  const item = enqueue(`kriya-desktop incident · ${machine}`, n.text);
  seen.set(n.id, item.id);
  if (seen.size > 500) seen.delete(seen.keys().next().value!);
  return { inbox_id: item.id };
}
