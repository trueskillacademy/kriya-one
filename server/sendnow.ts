import { turnEvents } from './inbox.ts';
import { hhmm, store, type InboxItem } from './store.ts';

// A message the user sends while Kriya works goes into the running turn at once (SENDNOW1). This is the one place that
// decides "into this turn, or wait", for every way a message comes in: Classic, the OS view, the phone, Telegram.
//
//   - Only the user's own words (`you …`), typed or spoken, with their files. Everything else waits for the next turn: workers,
//     the watchdog, automations, approvals, canvas notes and reviews, and what is not surely the user's (InboxItem.waits).
//   - The master opens the turn once the engine has its prompt for sure, and closes it at the end (master.ts). An engine
//     that takes nothing during a turn (Codex, Antigravity) never opens it, so messages wait in the inbox as ever.
//   - A message that goes in is moved from the inbox to the turn's own items in one saved step. What the turn says in the end is
//     then for the one who sent it too: the same array is what the reply's origin, the voice session and the OS view look at.
//   - The chat message shows where it is (`meta.sent`): see Sent.

/** soon: handed over, read at the turn's next step; in: read; waits: for the next turn; stopped: Stop came before it was read; out: the user took it out. */
export type Sent = 'soon' | 'in' | 'waits' | 'stopped' | 'out';
const LASTS = ['stopped', 'out'];

/** The turn that runs, as the master has it. */
export interface OpenTurn {
  items: InboxItem[];
  /** It takes messages at this moment. False for now: it is asked again with pull(). */
  takes: () => boolean;
  /** Hand it over. Called once for each message, in order. */
  hand: (text: string, id: string) => void;
}
let turn: OpenTurn | null = null;

const OWN = /^you(?: \((?:spoken|telegram)\))?$/;
/** Who is talking, and where: what one of them has waiting stays in front of what they send after it. */
const lane = (i: InboxItem) => i.origin ?? i.from;
function next(): InboxItem | null {
  const held = new Set<string>();
  for (const i of store.state.inbox) {
    if (!OWN.test(i.from)) continue;
    if (!i.waits && !held.has(lane(i))) return i;
    held.add(lane(i));
  }
  return null;
}

/** What the model reads: the usual line of an inbox item, with its id (session.ts finds it in the transcript by that) and how it is meant. */
export const handed = (i: InboxItem) => `[${i.from} · ${hhmm(i.ts)} · #${i.id}, sent while you work: take it into this work; your reply at the end answers it too]\n${i.text.trim()}`;

/** A turn that can take messages starts; they go in from the first pull() at which it `takes`. */
export function openTurn(t: OpenTurn) {
  turn = t;
  pull();
}
export function closeTurn() {
  turn = null;
}

/** Hand over what waits in the inbox and may go in, oldest first. */
export function pull() {
  const t = turn;
  while (t && turn === t && t.takes()) {
    const item = next();
    if (!item) return;
    store.update((s) => {
      s.inbox = s.inbox.filter((i) => i !== item);
      t.items.push(item);
      s.inTurn = t.items;
    });
    t.hand(handed(item), item.id);
    store.flush(); // it is in one place, whenever the server ends
    mark([item], 'soon');
    turnEvents.emit('join', [item]);
  }
}

/** An item has come into the inbox (after the master had the chance to begin with it). busy: it waits for some work to end. */
export function arrived(item: InboxItem, busy = true) {
  pull();
  if (!OWN.test(item.from) || !store.state.inbox.includes(item)) return;
  const soon = turn && next() === item;
  if (soon || busy) mark([item], soon ? 'soon' : 'waits');
}
/** It went into the running turn, or goes in as soon as that has begun. */
export const wentIn = (item: InboxItem) => !!turn && (turn.items.includes(item) || next() === item);

/** Show on the chat messages where they are; null: answered, nothing to show (one that was never read keeps saying so). */
export function mark(items: InboxItem[], sent: Sent | null) {
  for (const i of items) {
    const m = i.chat ? store.chatMessages(200).findLast((x) => x.id === i.chat) : null;
    if (!m || (m.meta?.sent ?? null) === sent || (!sent && LASTS.includes(String(m.meta?.sent)))) continue;
    const { sent: _was, ...meta } = m.meta ?? {};
    store.updateChat(m.id, { meta: sent ? { ...meta, sent } : meta });
  }
}

/** After a start of the server: no message says it waits, or was taken in, when that is over. */
export function settleMarks() {
  const open = new Map([...(store.state.inTurn ?? []).map((i) => [i.chat, 'in'] as const), ...store.state.inbox.filter((i) => OWN.test(i.from)).map((i) => [i.chat, 'waits'] as const)]);
  for (const m of store.chatMessages(200)) if (m.meta?.sent && !open.has(m.id)) mark([{ id: '', ts: '', from: 'you', text: '', chat: m.id }], null);
}
