import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { bus } from './bus.ts';
import { config, paths } from './config.ts';
import { env } from './apiutil.ts';
import { turnClass, turnEvents, type TurnEnd } from './inbox.ts';
import { atomicWrite, now, type InboxItem } from './store.ts';
import { gistLine } from './updates.ts';
import { splitSay } from './voice.ts';
import { setFocus } from './voicefocus.ts';

// Held replies (item 78; docs/voice-focus.md). A turn the inbox held (TurnClass.held: none of the clients it was for
// had this agent in focus) is kept here as "unheard" until a device switches to this agent: the panel that is put on
// screen (web/voicefocus.js) or the phone's voice session that connects here takes them (oldest first) and speaks them.
// A take marks them heard by that device, so the next device to switch here doesn't say them again. Every change of
// the count goes to the panels (SSE `unheard`), which badge
// this agent's tab, launcher icon and switcher entry on every device.

export interface Unheard {
  id: string; // the TurnClass.held id (also the reply's chat meta.held)
  ts: string;
  agent: string; // this agent's name, for the cue
  text: string; // what is spoken: the SAY line, else the reply's first sentence
  detail: string; // the rest of the reply, ≤ 2000 characters
  spoken: boolean; // asked by voice (a panel speaks only these on a switch; the phone speaks them all)
  origin: string[]; // the clients it was for
  heard?: { client: string; device: string; at: string };
}

/** 'added' (Unheard), 'count' (number) on every change. */
export const unheardEvents = new EventEmitter();
unheardEvents.setMaxListeners(100);

export const MAX_KEPT = 50;
export const KEEP_MS = 24 * 3600_000;

const file = () => path.join(paths.state, 'unheard.json');
let all: Unheard[] | null = null;

function list(): Unheard[] {
  if (!all) {
    try {
      all = JSON.parse(fs.readFileSync(file(), 'utf8')).unheard ?? [];
    } catch {
      all = [];
    }
  }
  const cut = Date.now() - KEEP_MS;
  all = all!.filter((u) => Date.parse(u.ts) >= cut).slice(-MAX_KEPT);
  return all;
}

function save() {
  try {
    fs.mkdirSync(paths.state, { recursive: true });
    atomicWrite(file(), JSON.stringify({ unheard: all ?? [] }, null, 1));
  } catch (e) {
    console.error('unheard:', (e as Error).message);
  }
}

/** Not heard on any device yet, oldest first. */
export const pendingUnheard = (): Unheard[] => list().filter((u) => !u.heard);
export const unheardCount = () => pendingUnheard().length;
/** What `device` has heard (newest last). */
export const heardOn = (device: string): Unheard[] => list().filter((u) => u.heard?.device === device);

function changed() {
  const count = unheardCount();
  unheardEvents.emit('count', count);
  bus.publish({ type: 'unheard', count, agent: config.agentName || null });
}

export function addUnheard(u: Unheard) {
  if (list().some((x) => x.id === u.id)) return;
  list().push(u);
  save();
  unheardEvents.emit('added', u);
  changed();
}

/**
 * A device switched to this agent: what is unheard, oldest first, now heard by it (`client` the panel tab or voice
 * session, `device` what the user would call the device). Exactly one device gets each reply.
 */
export function takeUnheard(client: string, device: string, at = now()): Unheard[] {
  const mine = pendingUnheard();
  if (!mine.length) return [];
  for (const u of mine) u.heard = { client, device: device || client, at };
  save();
  changed();
  return mine;
}

/** For the tests. */
export function resetUnheard() {
  all = [];
  save();
}

const spokenItem = (i: InboxItem) => /\(spoken\)/.test(i.from) || !!i.origin?.startsWith('voice:');

/** The unheard entry for a held turn's end. */
export function makeUnheard(id: string, e: TurnEnd, origin: string[], spoken: boolean, at = now()): Unheard {
  const { say, body } = splitSay(e.text);
  return { id, ts: at, agent: config.agentName || 'Assistant', text: say || gistLine(body), detail: body.trim().slice(0, 2000), spoken, origin };
}

turnEvents.on('end', (e: TurnEnd) => {
  if (!e.sent || !e.ok || e.silent || !e.text.trim()) return;
  const cls = turnClass(e.items);
  if (!cls.held) return;
  const spoken = cls.awaited === 'spoken' || (cls.origin ?? []).some((o) => o.startsWith('voice:')) || e.items.some(spokenItem);
  addUnheard(makeUnheard(cls.held, e, cls.origin ?? [], spoken));
});

type Json = (res: http.ServerResponse, status: number, body: unknown) => void;
type ReadJson = (req: http.IncomingMessage) => Promise<any>;

const clean = (v: unknown, n = 64) => String(v ?? '').replace(/[^\w:. -]/g, '').slice(0, n);

/**
 * The panel's routes (cookie):
 *   GET  /api/voice/unheard[?device=]        {unheard: [...], count, heard?: [...]}: what waits, and what that device heard
 *   POST /api/voice/unheard/take {device}    {items}: this tab was put on screen; it speaks these (now heard here)
 *   POST /api/voice/focus {shown}            this tab has this agent in focus (the launchpad's word) or not
 */
export async function panelRoute(req: http.IncomingMessage, res: http.ServerResponse, url: URL, method: string, json: Json, readJson: ReadJson): Promise<boolean> {
  const p = url.pathname;
  const tab = clean(req.headers['x-upa-origin']).replace(/[^\w-]/g, '');
  if (p === '/api/voice/unheard' && method === 'GET') {
    const device = clean(url.searchParams.get('device'));
    return json(res, 200, { unheard: pendingUnheard(), count: unheardCount(), ...(device ? { heard: heardOn(device) } : {}) }), true;
  }
  if (p === '/api/voice/unheard/take' && method === 'POST') {
    const b = (await readJson(req)) ?? {};
    if (!tab) return json(res, 400, { error: 'x-upa-origin is required' }), true;
    return json(res, 200, { items: takeUnheard(`panel:${tab}`, clean(b.device) || `panel:${tab}`) }), true;
  }
  if (p === '/api/voice/focus' && method === 'POST') {
    const b = (await readJson(req)) ?? {};
    if (!tab) return json(res, 400, { error: 'x-upa-origin is required' }), true;
    setFocus(`panel:${tab}`, b.shown !== false);
    return json(res, 200, { ok: true, count: unheardCount() }), true;
  }
  return false;
}
