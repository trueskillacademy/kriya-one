import fs from 'node:fs';
import path from 'node:path';
import type http from 'node:http';
import { z } from 'zod';
import { bus } from './bus.ts';
import * as canvas from './canvas.ts';
import { WorkError } from './localwork.ts';
import { config, paths } from './config.ts';
import { enqueue } from './inbox.ts';
import { atomicWrite, newId, now, store } from './store.ts';
import { addUpdate, clearUpdates } from './updates.ts';
import { page } from './vault.ts';
import * as workers from './workers.ts';

// Browser hand-offs (docs/BROWSER-HANDOFF.md): a CAPTCHA, a one-time code, an "is this you?" check, anything only the
// user can do in the agent's browser. The web-browser tool's browser_handoff({session, reason}) calls the
// browser_handoff verb here; the user is told everywhere they may be:
//
//   - the phone (the Kriya app's voice session): a background update of kind "handoff" with `handoff` {id, session,
//     reason, link}, which the app shows as a notification that opens the link (updates.ts, voicesession.ts);
//   - every open panel (and so the UPA Desk shell and the launchpad PWA): a `browser-handoff` event, and the live view's
//     canvas item state {handoff}: the live view's banner is the one place to act; the panel shows a system
//     notification only while it is out of sight (web/browserhandoff.js; 0.4.10 W3);
//   - the launchpad (when there is one): POST /agent-api/browser-handoff, an event for the people who may open this
//     agent (launchpad/server/browserhandoff.ts), so its PWA notifies even with this agent's panel not mounted;
//   - the chat: ONE event line for the hand-off's whole life, updated in place by reminders and by its end.
//
// The link (`?handoff=<id>`, on the panel or through the launchpad) opens the session's live view on that device in
// take-control mode. "Done, hand back" (the live view, the banner, POST /api/browser-handoffs/<id>/done) puts
// "[browser handoff done · <session>]" in the inbox of the session that asked (the master's, or the worker's), and
// clears the notifications everywhere. Unanswered, it reminds every `remind_min` minutes and gives up after
// `timeout_min` ("[browser handoff timed out · <session>]").

export class BrowserHandoffError extends WorkError {}

export type Status = 'waiting' | 'done' | 'timeout' | 'cancelled';
export interface BrowserHandoff {
  id: string;
  session: string; // the browser session (its tab)
  reason: string;
  status: Status;
  by: { session: string; role: 'master' | 'worker'; workerId: string | null };
  item: string | null; // the live view's canvas item
  target: string | null; // the tab (CDP target id), for the page it ended on
  at: string;
  remindMs: number;
  timeoutMs: number;
  reminders: number;
  update: string | null; // the pending update (phone notification) for it
  chat?: string | null; // its one chat line
  endedAt?: string;
  endedBy?: string;
  note?: string;
}

const MAX_KEPT = 50;
const file = () => path.join(paths.state, 'browser-handoffs.json');
let list: BrowserHandoff[] | null = null;
const timers = new Map<string, NodeJS.Timeout>();

function all(): BrowserHandoff[] {
  if (!list) {
    try {
      list = JSON.parse(fs.readFileSync(file(), 'utf8')).handoffs ?? [];
    } catch {
      list = [];
    }
  }
  return list!;
}

function save() {
  list = all().slice(-MAX_KEPT);
  try {
    fs.mkdirSync(paths.state, { recursive: true });
    atomicWrite(file(), JSON.stringify({ handoffs: list }, null, 1));
  } catch (e) {
    console.error('browser handoff:', (e as Error).message);
  }
}

/** The link that opens it: on this panel (`?handoff=`), or through the launchpad (`?handoff=…#<agent>`). */
export const linkFor = (h: BrowserHandoff) => `/?handoff=${h.id}`;

export const view = (h: BrowserHandoff) => ({
  id: h.id,
  session: h.session,
  reason: h.reason,
  status: h.status,
  item: h.item,
  at: h.at,
  reminders: h.reminders,
  remind_min: h.remindMs / 60_000,
  timeout_min: h.timeoutMs / 60_000,
  ends_at: new Date(Date.parse(h.at) + h.timeoutMs).toISOString(),
  link: linkFor(h),
  agent: config.agentId || null,
  ...(h.endedAt ? { ended_at: h.endedAt, ended_by: h.endedBy ?? null } : {}),
});

export const handoffs = (status?: Status) => all().filter((h) => !status || h.status === status).map(view);

function get(id: string) {
  const h = all().find((x) => x.id === id);
  if (!h) throw new BrowserHandoffError(`no browser handoff ${id}`, 404);
  return h;
}

// ---------------------------------------------------------------- telling the user

function publish(h: BrowserHandoff) {
  bus.publish({ type: 'browser-handoff', handoff: view(h) });
  if (h.item) {
    try {
      canvas.setState(h.item, { handoff: { id: h.id, reason: h.reason, status: h.status, reminders: h.reminders } }, 'agent');
    } catch {} // the user closed the live view
  }
}

/** The phone's notification: a background update of kind "handoff" (replaced on a reminder, cleared at the end). */
function notifyPhone(h: BrowserHandoff) {
  if (h.update) clearUpdates([h.update]);
  const id = newId('u');
  const again = h.reminders ? 'Still waiting: ' : '';
  addUpdate({
    id,
    ts: now(),
    title: config.agentName || 'Assistant',
    text: `${again}I need you in the browser: ${h.reason}`,
    detail: `Open the live view of browser session "${h.session}", do what's needed, then tap "Done, hand back".`,
    kind: 'handoff',
    source: `Browser · ${h.session}`,
    approvals: [],
    handoff: { id: h.id, session: h.session, reason: h.reason, link: linkFor(h), agent: config.agentId || null },
  });
  h.update = id;
}

function schedule(h: BrowserHandoff) {
  clearTimeout(timers.get(h.id));
  timers.delete(h.id);
  if (h.status !== 'waiting') return;
  const started = Date.parse(h.at);
  const end = started + h.timeoutMs;
  const nextRemind = h.remindMs > 0 ? started + h.remindMs * (h.reminders + 1) : Infinity;
  const at = Math.min(end, nextRemind);
  const t = setTimeout(() => tick(h.id), Math.max(0, at - Date.now()));
  t.unref?.();
  timers.set(h.id, t);
}

/**
 * Its one chat line: posted at the start, then changed in place (a reminder, a new reason, the end) so the chat never
 * stacks hand-off lines (0.4.10 W3). An older hand-off without one gets a new line.
 */
function chatLine(h: BrowserHandoff, text: string) {
  const meta = { kind: 'browser-handoff', handoff: h.id, session: h.session, link: linkFor(h), status: h.status, reminders: h.reminders };
  if (h.chat && store.chatMessages(4000).some((m) => m.id === h.chat)) return store.updateChat(h.chat, { text, meta });
  h.chat = store.postChat('event', text, meta).id;
}
const waitingText = (h: BrowserHandoff) => `The browser needs you: ${h.reason}${h.reminders ? ` · reminded ${h.reminders}×` : ''}`;

function tick(id: string) {
  const h = all().find((x) => x.id === id);
  if (!h || h.status !== 'waiting') return;
  if (Date.now() >= Date.parse(h.at) + h.timeoutMs) return void finish(h, 'timeout', 'timer');
  h.reminders++;
  notifyPhone(h);
  chatLine(h, waitingText(h));
  save();
  publish(h);
  schedule(h);
}

// ---------------------------------------------------------------- the inbox of the session that asked

function tell(h: BrowserHandoff, from: string, text: string) {
  if (h.by.role === 'worker' && h.by.workerId) {
    try {
      workers.messageWorker(h.by.workerId, text, from);
      return;
    } catch {} // the worker is gone: the master hears it
  }
  enqueue(from, text);
}

/**
 * A note for whoever drives a browser session (secure dictation, server/dictate.ts): the session that asked for a
 * hand-off still waiting there, else the master.
 */
export function tellDriver(session: string, from: string, text: string) {
  const h = all().find((x) => x.status === 'waiting' && x.session === session);
  if (h) return tell(h, from, text);
  enqueue(from, text);
}

async function pageNow(h: BrowserHandoff) {
  if (!h.target) return '';
  try {
    const pg = await page(h.target);
    return pg.url && pg.url !== 'about:blank' ? ` The page is now ${pg.host || pg.url}.` : '';
  } catch {
    return '';
  }
}

async function finish(h: BrowserHandoff, status: Exclude<Status, 'waiting'>, by: string, note?: string) {
  h.status = status;
  h.endedAt = now();
  h.endedBy = by;
  if (note) h.note = note.slice(0, 500);
  clearTimeout(timers.get(h.id));
  timers.delete(h.id);
  if (h.update) clearUpdates([h.update]);
  h.update = null;
  save();
  publish(h);
  const where = await pageNow(h);
  const said = note?.trim() ? ` They said: “${note.trim().slice(0, 500)}”.` : '';
  if (status === 'done') {
    chatLine(h, `Browser handed back (${h.session}): ${h.reason}`);
    save();
    tell(h, `browser handoff done · ${h.session}`, `The user handed the browser back after: ${h.reason}.${said}${where} Carry on with the task.`);
  } else if (status === 'timeout') {
    chatLine(h, `Browser hand-off timed out (${h.session}): ${h.reason}`);
    save();
    tell(h, `browser handoff timed out · ${h.session}`, `The user didn't hand the browser back within ${Math.round(h.timeoutMs / 60_000)} min (${h.reason}).${where} Ask them again later, or tell them what is blocked.`);
  } else {
    chatLine(h, `Browser hand-off withdrawn (${h.session}): ${h.reason}`);
    save();
  }
}

// ---------------------------------------------------------------- the verbs and routes

const MIN = (v: number | undefined, dflt: number) => Math.round((v ?? dflt) * 60_000);

export function start(a: { session: string; reason: string; item_id?: string; target_id?: string; remind_min?: number; timeout_min?: number }, caller: { session: string; role: 'master' | 'worker'; workerId: string | null }) {
  // One open hand-off per browser session: asking again re-notifies it.
  const open = all().find((x) => x.status === 'waiting' && x.session === a.session);
  if (open) {
    open.reason = a.reason;
    if (a.item_id) open.item = a.item_id;
    notifyPhone(open);
    chatLine(open, waitingText(open));
    save();
    publish(open);
    return { ok: true, id: open.id, text: `already waiting for the user (hand-off ${open.id}); notified them again. End your turn: "[browser handoff done · ${open.session}]" arrives in your inbox when they hand back.` };
  }
  const h: BrowserHandoff = {
    id: newId('bh'),
    session: a.session,
    reason: a.reason.trim().slice(0, 300),
    status: 'waiting',
    by: { session: caller.session, role: caller.role, workerId: caller.workerId },
    item: a.item_id ?? null,
    target: a.target_id ?? null,
    at: now(),
    remindMs: MIN(a.remind_min, Number(process.env.UPA_HANDOFF_REMIND_MIN ?? 5)),
    timeoutMs: MIN(a.timeout_min, Number(process.env.UPA_HANDOFF_TIMEOUT_MIN ?? 30)),
    reminders: 0,
    update: null,
  };
  all().push(h);
  notifyPhone(h);
  chatLine(h, waitingText(h));
  save();
  publish(h);
  schedule(h);
  return { ok: true, id: h.id, text: `handed over to the user (hand-off ${h.id}): they were notified on their phone and open panels, with a link to the live view of session "${h.session}". End your turn now; "[browser handoff done · ${h.session}]" arrives in your inbox when they hand back (reminder every ${h.remindMs / 60_000} min, gives up after ${h.timeoutMs / 60_000} min).` };
}

export async function done(id: string, by: string, note?: string) {
  const h = get(id);
  if (h.status !== 'waiting') return { ok: true, handoff: view(h), already: true };
  await finish(h, 'done', by, note);
  return { ok: true, handoff: view(h) };
}

export async function cancel(session: string) {
  const h = all().find((x) => x.status === 'waiting' && x.session === session);
  if (!h) return { ok: true, text: `no hand-off is waiting in session "${session}"` };
  await finish(h, 'cancelled', 'agent');
  return { ok: true, text: `hand-off ${h.id} cancelled; the user's notifications are cleared` };
}

/** After a restart: the waiting ones get their timers back (one that ran out meanwhile times out now). */
export function resume() {
  for (const h of all()) if (h.status === 'waiting') schedule(h);
}

/** Tests. */
export function _reset() {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  list = null;
}

const SESSION = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/);

export const VERBS = {
  browser_handoff: {
    description: 'Hand the browser to the user (a CAPTCHA, a code, an "is this you?" check): they are notified on their phone and panels with a link to the live view in take-control mode; "[browser handoff done · <session>]" arrives in the inbox when they hand back.',
    input: { session: SESSION, reason: z.string().min(1).max(300), item_id: z.string().max(40).optional(), target_id: z.string().regex(/^[A-Za-z0-9]{8,64}$/).optional(), remind_min: z.number().min(0.01).max(240).optional(), timeout_min: z.number().min(0.02).max(1440).optional() },
    roles: [] as ('master' | 'worker')[],
    forTools: true,
    run: (a: any, c: any) => start(a, c),
  },
  browser_handoff_cancel: {
    description: 'Withdraw the waiting browser hand-off of a session (the agent got past it another way): the notifications are cleared.',
    input: { session: SESSION },
    roles: [] as ('master' | 'worker')[],
    forTools: true,
    run: (a: any) => cancel(a.session),
  },
};

type Json = (res: http.ServerResponse, status: number, body: unknown) => void;

/** GET /api/browser-handoffs[?status=waiting], POST /api/browser-handoffs/<id>/done {note?} (the panel, signed in). */
export async function panelRoute(req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, url: URL, json: Json, readJson: (req: http.IncomingMessage) => Promise<any>, who: string): Promise<boolean> {
  if (p === '/api/browser-handoffs' && method === 'GET') {
    const s = url.searchParams.get('status');
    return json(res, 200, { handoffs: handoffs(s === 'waiting' || s === 'done' || s === 'timeout' || s === 'cancelled' ? s : undefined).reverse() }), true;
  }
  const m = p.match(/^\/api\/browser-handoffs\/(bh[a-z0-9]{6})(?:\/(done))?$/);
  if (!m) return false;
  try {
    if (!m[2] && method === 'GET') return json(res, 200, view(get(m[1]!))), true;
    if (m[2] === 'done' && method === 'POST') {
      const b = await readJson(req).catch(() => ({}));
      return json(res, 200, await done(m[1]!, who, typeof b?.note === 'string' ? b.note : undefined)), true;
    }
  } catch (e) {
    if (e instanceof BrowserHandoffError) return json(res, e.status, { error: e.message }), true;
    throw e;
  }
  return json(res, 405, { error: 'method not allowed' }), true;
}
