import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import * as A from './activity.ts';
import { DEFAULT_TZ, validTimeZone } from './cron.ts';
import { paths } from './config.ts';
import { body, ApiError, send } from './apiutil.ts';
import { atomicWrite } from './store.ts';

// The break reminders' screen time (item 71), agent side: the panels' heartbeats and the agent's own events (a message
// typed or spoken, also from the phone's voice session, an approval, a canvas review, a clicker automation), kept in
// state/activity.json. server/activity.ts does the sums.

/** The user's time zone (the agent's TZ, as automations.ts userTz). */
const userTz = () => (process.env.TZ && validTimeZone(process.env.TZ) ? process.env.TZ : DEFAULT_TZ);

/** The ledger's key: the staff member, or 'owner' (password login, the phone, the agent's own events). */
export const keyOf = (uid: string | null | undefined) => (uid && /^u_[a-f0-9]{4,40}$/.test(uid) ? uid : 'owner');

// ---- the ledger ----

const file = () => path.join(paths.state, 'activity.json');
// Read on every use (a few small reads a minute): the file is the truth, across restarts and for the tests.
let book: A.Book = A.emptyBook();
function local(): A.Book {
  try {
    book = A.bookOf(JSON.parse(fs.readFileSync(file(), 'utf8')));
  } catch {
    book = A.emptyBook();
  }
  return book;
}
function saveLocal() {
  fs.mkdirSync(paths.state, { recursive: true });
  atomicWrite(file(), JSON.stringify(book), 0o600);
}
/** Tests: nothing is cached. */
export const _reload = () => {};

type View = A.ActivityView & { where: 'agent' };

function localNote(key: string, now: number): View {
  const v = A.beat(local(), key, now, userTz());
  saveLocal();
  return { ...v, where: 'agent' };
}

/** The user did something. Resolves to what the panels show. */
export async function note(uid?: string | null, now = Date.now()): Promise<View> {
  return localNote(keyOf(uid), now);
}

export async function get(uid?: string | null, now = Date.now()): Promise<View> {
  const key = keyOf(uid);
  return { ...A.viewFor(structuredClone(local()), key, now, userTz()), where: 'agent' };
}

export async function setSettings(uid: string | null | undefined, patch: unknown, now = Date.now()): Promise<View> {
  const key = keyOf(uid);
  const v = A.setSettings(local(), key, patch, now, userTz());
  saveLocal();
  return { ...v, where: 'agent' };
}

/** The panel's user actions that count as activity on their own (the panels' heartbeats cover clicks and keys). */
const ACTIONS = /^\/api\/(chat|upload|approvals\/[\w-]+|canvas\/[\w-]+\/(send|review)|automations\/button|voice\/(transcribe|upload)|master\/(interrupt|restart|compact|clear|model)|workers\/[\w-]+\/(message|stop)|host-workers\/[\w.-]+\/(message|stop)|browser-handoffs\/[\w-]+\/done)$/;
export const isUserAction = (p: string, method: string) => method === 'POST' && ACTIONS.test(p);

/** GET (the view), POST (a heartbeat), PUT (the break reminder settings) /api/activity for the panel's viewer. */
export async function panelRoute(req: http.IncomingMessage, res: http.ServerResponse, p: string, uid: string | undefined): Promise<boolean> {
  if (p !== '/api/activity') return false;
  const method = req.method ?? 'GET';
  try {
    if (method === 'GET') send(res, 200, await get(uid));
    else if (method === 'POST') send(res, 200, await note(uid));
    else if (method === 'PUT') send(res, 200, await setSettings(uid, await body(req)));
    else send(res, 405, { error: 'GET, POST or PUT' });
  } catch (e) {
    send(res, e instanceof ApiError ? e.status : 500, { error: (e as Error).message });
  }
  return true;
}
