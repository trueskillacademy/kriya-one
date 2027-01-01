import { AsyncLocalStorage } from 'node:async_hooks';
import { EventEmitter } from 'node:events';
import { hhmm, newId, now, store, type InboxItem } from './store.ts';
import { focusHoldOn, isAway, isFocused } from './voicefocus.ts';

// Everything that should reach the master goes through here. The master drains the inbox into one prompt when
// it's idle; the inbox is in state.json, so nothing is lost across restarts.

export const inboxEvents = new EventEmitter();
inboxEvents.setMaxListeners(100);

/**
 * The master's turns, for listeners that wait for the reply to something they queued (the voice session):
 * 'start' (items) when a drained inbox is sent, 'end' (TurnEnd) when that turn is over. A message that goes into the
 * running turn (sendnow.ts) is added to that turn's `items`, the same array: 'join' (items that joined). One the turn
 * never read is taken out again before its end: 'back' (items), and it comes with a later turn.
 */
export const turnEvents = new EventEmitter();
turnEvents.setMaxListeners(100);

export interface TurnEnd {
  items: InboxItem[];
  // false: the prompt never reached Claude; the items were put back and come again in a later turn.
  sent: boolean;
  ok: boolean;
  text: string;
  reason?: string;
  // A watchdog check that found nothing (WATCHDOG_OK): no reply anywhere, so `text` is empty.
  silent?: boolean;
}

/**
 * Which client queued an item: a panel tab ("panel:<id>", its x-upa-origin header) or a voice session ("voice:<id>").
 * Run the code that queues inside origin.run(id, …). What a turn says (its reply, progress notes, approvals, errors)
 * carries the origins of its items (turnOrigin()), so only the client that asked reads it aloud.
 */
export const origin = new AsyncLocalStorage<string>();

let running: InboxItem[] | null = null;
turnEvents.on('start', (items: InboxItem[]) => ((running = items), (awaited = null)));
turnEvents.on('end', () => ((running = null), (awaited = null)));

// ---- the conversation window (docs/voice-session.md, "Background updates") ----

/** How long after the user last spoke or typed the agent's own messages are still spoken right away. */
export const DEFAULT_WINDOW_MS = Math.max(0, Number(process.env.UPA_VOICE_REPLY_WINDOW_S ?? 60)) * 1000;
/** Items the user queued themselves (typed, spoken, an approval decision, a canvas note or review). */
export const USER_FROM = /^(you\b|approval\b|canvas )/;

export interface Activity {
  at: number;
  origin: string | null;
  windowMs: number;
}

/**
 * What a turn says, for the clients: `origin` (who speaks it), `background` (nobody speaks it: it's a background update
 * with the id `update`), or neither (unclassified: the old behaviour, a panel in a voice conversation reads it).
 */
export interface TurnClass {
  origin?: string[];
  background?: true;
  update?: string;
  // An awaited result the user asked for by voice: the client in `origin` reads it aloud even when it isn't in a voice
  // conversation itself (a tab that took over from the one they asked in, web/speakrule.js).
  awaited?: 'spoken';
  // Item 78: a reply for clients none of which has this agent in focus: nobody speaks it now; it waits in the unheard
  // list (unheard.ts) with this id and is spoken on the device that switches to this agent first.
  held?: string;
}

let activity: Activity | null = null;
const windows = new Map<string, number>();
let isLive: (origin: string) => boolean = () => true;
// Panel tabs (their /api/events stream, ?tab=<id>): a tab whose stream closed and didn't come back is gone. A tab
// never seen (an old client) counts as live.
const tabStreams = new Map<string, number>();
const goneTabs = new Set<string>();
// Where the user was last, for an awaited result whose client is gone: each connected panel tab and each voice session
// that queued something, with when it was last active (its stream opened, it came into focus, it queued something),
// whether it is in view (what the tab last said, POST /api/panel/active), and who uses it (staff accounts: the SSO
// user; null with the password login). users outlives the tab, so a closed tab's successor is the same person's.
const seen = new Map<string, { at: number; visible: boolean; user: string | null }>();
const users = new Map<string, string | null>();
// Which machine each panel tab is on, for a Kriya Host clicker (R20): the address its stream came from (the client's,
// x-forwarded-for behind Tailscale serve: the machine's tailnet address, the same as its Kriya Host's), and the
// machines whose clicker this browser chose to get (Settings → Clicker, POST /api/panel/active `clickers`).
const panelWhere = new Map<string, { ip: string; pins: string[] }>();
const MAX_USERS = 500;

/** A client's own window (a voice session's `reply_window`); null for the default. */
export function setOriginWindow(o: string, ms: number | null) {
  if (ms === null) windows.delete(o);
  else windows.set(o, ms);
}

/** Voice sessions say which `voice:<id>` origins are still connected; panel tabs count as live. */
export function setLiveCheck(fn: (origin: string) => boolean) {
  isLive = fn;
}

// Other channels with origins of their own ("telegram:<chat>", telegram.ts): whether such an origin is there now.
const kinds = new Map<string, (o: string) => boolean>();
/** A channel's origins (`prefix…`) are connected while `live(origin)` says so (an awaited result can go to them). */
export function registerOriginKind(prefix: string, live: (o: string) => boolean) {
  kinds.set(prefix, live);
}
const kindOf = (o: string) => {
  for (const [p, fn] of kinds) if (o.startsWith(p)) return fn;
  return null;
};

/**
 * A panel tab's event stream opened (user: who opened it, if the panel knows); returns the function to call when it
 * closes, which says whether that was the tab's last stream (the tab is gone).
 */
export function panelConnected(tab: string, user: string | null = null, at = Date.now(), ip = ''): () => boolean {
  const o = `panel:${tab}`;
  tabStreams.set(o, (tabStreams.get(o) ?? 0) + 1);
  panelWhere.set(o, { ip: ip || panelWhere.get(o)?.ip || '', pins: panelWhere.get(o)?.pins ?? [] });
  goneTabs.delete(o);
  seen.set(o, { at, visible: seen.get(o)?.visible ?? true, user });
  users.delete(o);
  users.set(o, user);
  if (users.size > MAX_USERS) users.delete(users.keys().next().value!);
  return () => {
    const n = (tabStreams.get(o) ?? 1) - 1;
    if (n > 0) return (tabStreams.set(o, n), false);
    tabStreams.delete(o);
    goneTabs.add(o);
    seen.delete(o);
    panelWhere.delete(o);
    return true;
  };
}

/**
 * A panel tab came into view or went out of it, or got the focus (it is where the user is now). clickers: the machines
 * whose Kriya Host clicker this browser chose to get (Settings → Clicker); undefined leaves them as they were.
 */
export function panelActive(tab: string, visible: boolean, focused: boolean, at = Date.now(), clickers?: string[]) {
  const s = seen.get(`panel:${tab}`);
  if (!s) return;
  s.visible = visible;
  if (focused) s.at = at;
  const w = panelWhere.get(`panel:${tab}`);
  if (w && clickers) w.pins = clickers.filter((m) => typeof m === 'string' && m).map((m) => m.slice(0, 64)).slice(0, 16);
}

export type ClickerRoute = { tab: string; why: 'pinned' | 'machine' | 'foremost' };

/**
 * Where a machine's Kriya Host clicker presses go (R20, oneclicker.ts): to a panel on that machine, whichever panel
 * elsewhere (a phone, a laptop) was used last. Of the open tabs, those that chose this machine's clicker here
 * (Settings → Clicker) first, else those whose stream came from the machine's own address (machineIp: its Kriya Host's
 * connection); among them the one in view, focused last. No such tab: the panel the user is at (foremostPanel).
 */
export function clickerRoute(machine: string, machineIp: string): ClickerRoute | null {
  let best: { o: string; rank: number; visible: boolean; at: number } | null = null;
  for (const [o, w] of panelWhere) {
    const s = seen.get(o);
    if (!s || !tabStreams.has(o)) continue;
    const rank = w.pins.includes(machine) ? 2 : machineIp && w.ip === machineIp ? 1 : 0;
    if (!rank) continue;
    const visible = s.visible !== false;
    const better = !best || rank > best.rank || (rank === best.rank && ((visible && !best.visible) || (visible === best.visible && s.at > best.at)));
    if (better) best = { o, rank, visible, at: s.at };
  }
  if (best) return { tab: best.o.slice('panel:'.length), why: best.rank === 2 ? 'pinned' : 'machine' };
  const f = foremostPanel();
  return f ? { tab: f, why: 'foremost' } : null;
}

/**
 * The panel tab the user is at now (its id, without "panel:"): of the tabs whose stream is open, the most recently
 * focused one in view, else the most recently focused one; null when no panel is connected. A Kriya Host clicker's
 * presses go to it alone (oneclicker.ts).
 */
export function foremostPanel(): string | null {
  let best: { o: string; at: number; visible: boolean } | null = null;
  for (const [o, s] of seen) {
    if (!o.startsWith('panel:') || !tabStreams.has(o)) continue;
    const visible = s.visible !== false;
    if (!best || (visible && !best.visible) || (visible === best.visible && s.at > best.at)) best = { o, at: s.at, visible };
  }
  return best ? best.o.slice('panel:'.length) : null;
}

/** Is this client still there: a voice session connected (setLiveCheck), a panel tab whose stream hasn't closed. */
export const originLive = (o: string) => !goneTabs.has(o) && (kindOf(o)?.(o) ?? isLive(o));

/**
 * Is it there for sure: a panel tab whose stream is open now (not merely never seen closing, like every tab of a
 * server that restarted since), a voice session that is connected. A client without a kind (an old one) is not.
 */
function connected(o: string): boolean {
  if (o.startsWith('panel:')) return tabStreams.has(o);
  const kind = kindOf(o);
  if (kind) return kind(o);
  return o.startsWith('voice:') && isLive(o);
}

/**
 * Can it read a result aloud now: connected, in focus (this agent on its device's screen, voicefocus.ts) and, for a
 * panel tab, in view (a hidden tab doesn't speak).
 */
const present = (o: string) => connected(o) && isFocused(o) && seen.get(o)?.visible !== false;

/**
 * Where the user is now, instead of `gone`: the most recently active client that is there and in view, the same
 * person's when we know who used `gone`; null when there is none.
 */
export function successor(gone: string | null): string | null {
  const user = gone ? (users.get(gone) ?? null) : null;
  let best: { o: string; at: number } | null = null;
  for (const [o, s] of seen) {
    if (o === gone || !present(o) || (user && s.user && s.user !== user)) continue;
    if (!best || s.at > best.at) best = { o, at: s.at };
  }
  return best?.o ?? null;
}

/** The user did something (talked, typed, decided): agent messages in the next window are part of the conversation. */
export function noteActivity(o: string | null = origin.getStore() ?? null, at = Date.now()) {
  activity = { at, origin: o, windowMs: (o ? windows.get(o) : undefined) ?? DEFAULT_WINDOW_MS };
  const s = o ? seen.get(o) : undefined;
  if (s) s.at = at;
  else if (o?.startsWith('voice:')) {
    seen.set(o, { at, visible: true, user: null });
    if (seen.size > MAX_USERS) for (const k of seen.keys()) if (k.startsWith('voice:') && !isLive(k)) seen.delete(k);
  }
}

export const lastActivity = () => activity;

/**
 * Conversational or background. A turn carrying something a live client queued is that client's. Otherwise, within the
 * window of the user's last activity, the client that was active speaks it; after the window it's a background update.
 */
export function classify(items: InboxItem[], at: number, act: Activity | null, live: (o: string) => boolean = () => true): TurnClass {
  const origins = [...new Set(items.map((i) => i.origin).filter((x): x is string => !!x))];
  const alive = origins.filter(live);
  if (alive.length) return { origin: alive };
  // Queued by the user from somewhere without a name (a canvas page, an old client): as before.
  if (items.some((i) => !i.origin && USER_FROM.test(i.from))) return {};
  if (act && at - act.at <= act.windowMs) return act.origin && live(act.origin) ? { origin: [act.origin] } : {};
  return { background: true, update: newId('u') };
}

// ---- awaited results (docs/voice-session.md, "Results the user is waiting for") ----

/**
 * The running turn's items, and where its most recent user item came from: what a `watch` registered now is awaited
 * by (`user: false` when the turn has no user item, e.g. a watchdog or worker turn).
 */
export function runningAsker(): { user: boolean; origin: string | null; spoken: boolean } {
  const mine = (running ?? []).filter((i) => USER_FROM.test(i.from));
  const last = mine.at(-1);
  if (!last) return { user: false, origin: activity?.origin ?? null, spoken: false };
  return { user: true, origin: last.origin ?? null, spoken: /\(spoken\)/.test(last.from) || !!last.origin?.startsWith('voice:') };
}

// The running turn reports a result the user waits for (it unwatched an awaited watch): its reply is that client's.
let awaited: { origin: string | null; spoken: boolean } | null = null;

/** The running turn reports what `origin` is waiting for, asked by voice or not (watchdog.ts unwatch). */
export function reportAwaited(o: string | null, spoken = false) {
  if (running) awaited = { origin: o, spoken };
}

/**
 * classify(), and a turn that reports an awaited result and would be background: the client that asked speaks it, or
 * nobody in particular when it asked from somewhere without a name. When that client isn't there (its tab was reloaded
 * or closed, a server restart since made every tab id new, the tab is hidden, the voice session hung up), the user's
 * most recently active client that is speaks it instead; with none, it stays a background update (the pill, the phone's
 * notification).
 */
function classifyRunning(items: InboxItem[], at: number, final: boolean): TurnClass {
  const cls = classify(items, at, activity, originLive);
  if (final) {
    const held = holdFor(cls, items);
    if (held) return held;
  }
  if (!cls.background || !awaited) return cls;
  const asked = awaited.origin;
  const o = asked && !present(asked) ? successor(asked) : asked;
  // Item 78: asked on a device that has since switched to another agent, and no device has this one in focus: held.
  if (asked && !o && final && focusHoldOn() && isAway(asked)) return { origin: [asked], held: newId('h'), ...(awaited.spoken ? { awaited: 'spoken' as const } : {}) };
  if (asked && !o) return cls;
  // The conversation goes on from here: follow-ups within the window stay in it.
  if (final && o) noteActivity(o, at);
  return o ? { origin: [o], ...(awaited.spoken ? { awaited: 'spoken' as const } : {}) } : {};
}

/**
 * Item 78 (voicefocus.ts): the turn's reply is for clients none of which has this agent in focus. Held when its
 * clients (`origin`) are all out of focus, or when it has none left but answers something the user said on a device
 * that has since switched to another agent (the phone's session there closed when it moved). Null: as classified.
 */
export function holdFor(cls: TurnClass, items: InboxItem[]): TurnClass | null {
  if (!focusHoldOn()) return null;
  const targets = cls.origin ?? [];
  if (targets.length) return targets.some(isFocused) ? null : { ...cls, held: newId('h') };
  const askers = [...new Set(items.filter((i) => USER_FROM.test(i.from) && i.origin).map((i) => i.origin!))];
  if (askers.length && askers.every(isAway)) {
    const { background: _b, update: _u, ...rest } = cls;
    return { ...rest, origin: askers, held: newId('h') };
  }
  return null;
}

// The class of the running turn's final reply, kept so the 'end' listeners see the same as the chat.
let settled: { items: InboxItem[]; cls: TurnClass } | null = null;

/**
 * Chat meta for something the running turn says: { origin: [...] }, { background, update }, or {}. `final` (the
 * turn's reply or error) fixes the class for turnClass().
 */
export function turnOrigin(final = false): TurnClass {
  if (running && settled?.items === running) return settled.cls;
  const cls = running ? classifyRunning(running, Date.now(), final) : classify([], Date.now(), activity, originLive);
  if (final && running) settled = { items: running, cls };
  else if (cls.background) delete cls.update; // a progress note: the update is made from the reply
  return cls;
}

/** The class of a turn that just ended (what its reply's chat meta says). */
export function turnClass(items: InboxItem[]): TurnClass {
  return settled?.items === items ? settled.cls : classify(items, Date.now(), activity, originLive);
}

/** o.chat: the chat message it is; o.waits: it must not go into a running turn (sendnow.ts). */
export function enqueue(from: string, text: string, more: { chat?: string; waits?: boolean } = {}): InboxItem {
  const o = origin.getStore();
  const item: InboxItem = { id: newId('i'), ts: now(), from, text, ...(o ? { origin: o } : {}), ...(more.chat ? { chat: more.chat } : {}), ...(more.waits ? { waits: true } : {}) };
  if (USER_FROM.test(from)) noteActivity(o ?? null);
  store.update((s) => s.inbox.push(item));
  inboxEvents.emit('item', item);
  return item;
}

/** Take every waiting item (oldest first). */
export function drain(): InboxItem[] {
  return store.update((s) => s.inbox.splice(0, s.inbox.length));
}

/** Put items back at the front (the turn they were sent in failed before reaching Claude). */
export function requeue(items: InboxItem[]) {
  store.update((s) => s.inbox.unshift(...items));
}

/** "[you] …" blocks, one per item. */
export function formatInbox(items: InboxItem[]): string {
  return items.map((i) => `[${i.from} · ${hhmm(i.ts)}]\n${i.text.trim()}`).join('\n\n');
}
