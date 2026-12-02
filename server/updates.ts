import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { bus, type UpaEvent } from './bus.ts';
import { config, paths } from './config.ts';
import { turnClass, turnEvents, type TurnEnd } from './inbox.ts';
import { atomicWrite, now, type Approval, type InboxItem } from './store.ts';
import { speakable, splitSay } from './voice.ts';

// Background updates (docs/voice-session.md): a turn nobody is talking to (a worker finished, a handoff came in, …
// after the conversation window) isn't spoken anywhere. It becomes an update: a short line to speak and a title, sent
// to every voice session as a notification, and kept here until a client acks or plays it, so a phone that was
// offline gets it when it reconnects.

export interface Update {
  id: string;
  ts: string;
  title: string; // the agent's name
  text: string; // what's spoken: the SAY line, else the reply's first sentence
  detail: string; // the reply without the SAY line, cut to 2000 characters
  kind: 'worker' | 'approval' | 'info' | 'handoff';
  source: string; // what started the turn, e.g. 'Worker "seo" finished'
  approvals: { id: string; title: string }[];
  /** kind "handoff": the browser needs the user (browserhandoff.ts); `link` opens its live view. */
  handoff?: { id: string; session: string; reason: string; link: string; agent: string | null };
}

/** 'update' (Update) when one is made, 'cleared' (ids) when acked or played anywhere. */
export const updateEvents = new EventEmitter();
updateEvents.setMaxListeners(100);

export const MAX_UPDATES = 30;
export const KEEP_MS = 24 * 3600_000;
/** Older than this on reconnect: listed (stale), not notified. */
export const STALE_MS = 6 * 3600_000;

const file = () => path.join(paths.state, 'updates.json');
let pending: Update[] | null = null;

function list(): Update[] {
  if (!pending) {
    try {
      pending = JSON.parse(fs.readFileSync(file(), 'utf8')).updates ?? [];
    } catch {
      pending = [];
    }
  }
  const cut = Date.now() - KEEP_MS;
  pending = pending!.filter((u) => Date.parse(u.ts) >= cut).slice(-MAX_UPDATES);
  return pending;
}

function save() {
  try {
    fs.mkdirSync(paths.state, { recursive: true });
    atomicWrite(file(), JSON.stringify({ updates: pending ?? [] }, null, 1));
  } catch (e) {
    console.error('updates:', (e as Error).message);
  }
}

/** The updates nobody has acked yet, oldest first, each with `stale` (older than STALE_MS). */
export function pendingUpdates(at = Date.now()): (Update & { stale: boolean })[] {
  return list().map((u) => ({ ...u, stale: at - Date.parse(u.ts) > STALE_MS }));
}

export function addUpdate(u: Update) {
  list().push(u);
  pending = list();
  save();
  updateEvents.emit('update', u);
  bus.publish({ type: 'updates', count: pending.length });
}

/** Ack (or played): gone everywhere. Returns the ids that were pending. */
export function clearUpdates(ids: string[] | 'all'): string[] {
  const all = list();
  const gone = all.filter((u) => ids === 'all' || ids.includes(u.id)).map((u) => u.id);
  if (!gone.length) return [];
  pending = all.filter((u) => !gone.includes(u.id));
  for (const id of gone) claims.delete(id);
  save();
  updateEvents.emit('cleared', gone);
  bus.publish({ type: 'updates', count: pending.length, cleared: gone });
  return gone;
}

// Auto-play claims: a panel in focus reads new updates aloud by itself. Before it plays, it claims them, so two
// focused panels never both read the same one. A claim lasts CLAIM_MS (or until the update is acked, or released after
// a barge-in); the phone's voice session claims what it plays too. Auto-play claims are exclusive: one device reads
// updates at a time, so the desk doesn't read update B while the phone still reads A. A panel renews its claim every
// few seconds while it reads (claiming the same ids again), so a tab that died mid-read (closed, reloaded, crashed)
// holds the others up for CLAIM_MS at most; its claims go at once when its event stream closes (releaseClient).
export const CLAIM_MS = 30_000;
const claims = new Map<string, { client: string; until: number }>();

/** Another client holds a live claim on a pending update: it is reading updates now. */
export function otherClaim(client: string, at = Date.now()): boolean {
  for (const [id, c] of claims) if (c.client !== client && c.until > at && list().some((u) => u.id === id)) return true;
  return false;
}

/**
 * Claim pending updates for `client` to play; returns the ids it may play (not held by another client), oldest first.
 * exclusive: none at all while another client is reading (otherClaim).
 */
export function claimUpdates(ids: string[], client: string, at = Date.now(), ms = CLAIM_MS, exclusive = false): string[] {
  const mine: string[] = [];
  if (exclusive && otherClaim(client, at)) return mine;
  for (const u of list()) {
    if (!ids.includes(u.id)) continue;
    const c = claims.get(u.id);
    if (c && c.client !== client && c.until > at) continue;
    claims.set(u.id, { client, until: at + ms });
    mine.push(u.id);
  }
  for (const [id, c] of claims) if (c.until <= at || !list().some((u) => u.id === id)) claims.delete(id);
  return mine;
}

/** Give back every claim `client` holds (a panel tab that is gone). */
export function releaseClient(client: string) {
  for (const [id, c] of claims) if (c.client === client) claims.delete(id);
}

/** Give back `client`'s claims on these ids (what it didn't get to play). */
export function releaseUpdates(ids: string[], client: string) {
  for (const id of ids) if (claims.get(id)?.client === client) claims.delete(id);
}

/** One sentence (≤ 160 characters) from a reply that has no SAY line. */
export function gistLine(text: string): string {
  // The first paragraph that isn't a heading or a code block.
  const para = text.split(/\n\s*\n/).find((p) => p.trim() && !/^\s*(#|```)/.test(p)) ?? text;
  const plain = speakable(para).replace(/\s+/g, ' ').trim();
  const first = plain.match(/^.+?[.!?…](?=\s|$)/)?.[0] ?? plain;
  return first.length <= 160 ? first : `${first.slice(0, 157).replace(/\s+\S*$/, '')}…`;
}

/** 'worker "seo" (wab12) finished: done' → 'Worker "seo" finished: done'. */
export function sourceLine(items: InboxItem[]): string {
  const from = items[0]?.from ?? '';
  const s = from.replace(/\s*\((?:w|h)[a-z0-9]+\)/i, '').replace(/\s*\(spoken\)/, '').trim();
  const more = items.length > 1 ? ` (+${items.length - 1})` : '';
  return s ? `${s[0]!.toUpperCase()}${s.slice(1)}${more}` : 'Update';
}

export function makeUpdate(id: string, e: TurnEnd, approvals: Approval[], at = now()): Update {
  const { say, body } = splitSay(e.text);
  return {
    id,
    ts: at,
    title: config.agentName || 'Assistant',
    text: say || gistLine(body),
    detail: body.trim().slice(0, 2000),
    kind: approvals.length ? 'approval' : e.items.some((i) => /\bworker\b/.test(i.from)) ? 'worker' : 'info',
    source: sourceLine(e.items),
    approvals: approvals.map((a) => ({ id: a.id, title: a.title })),
  };
}

// Approvals asked for while a turn runs make its update an approval (high importance on the phone).
let asked: Approval[] = [];
turnEvents.on('start', () => (asked = []));
bus.on('event', (e: UpaEvent) => {
  if (e.type !== 'approval') return;
  const a = e.approval as Approval;
  if (a.status === 'pending' && !asked.some((x) => x.id === a.id)) asked.push(a);
});
turnEvents.on('end', (e: TurnEnd) => {
  if (!e.sent || !e.ok || e.silent || !e.text.trim()) return;
  const cls = turnClass(e.items);
  if (!cls.background || !cls.update) return;
  addUpdate(makeUpdate(cls.update, e, asked.filter((a) => a.status === 'pending')));
});
