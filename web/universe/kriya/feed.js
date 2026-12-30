// The one conversation with Kriya, as the server has it: the same messages Classic shows, live. Also who is working and the
// questions that wait. Read only here; what the person says goes through talk.js.
import { ORIGIN } from '/ui/app/api.js';
import { isDesk } from '/ui/desk.js';
import { applyApproval, collectPending } from '/ui/pendingapprovals.js';

const KEEP = 120; // messages held here; Classic has them all

export function createFeed(desk) {
  const listeners = new Set();
  const tell = (what, x) => listeners.forEach((f) => f(what, x));
  const feed = {
    chat: [], workers: [], hostWorkers: { workers: [], approvals: [] }, approvals: new Map(), master: null, config: null, updates: [], canvas: { items: [], focus: null }, busy: false, lost: false, loaded: false,
    on: (f) => (listeners.add(f), () => listeners.delete(f)),
    /** The approvals that wait, newest first, as Classic lists them; not a question of an app (the window shows that) or Companion's. */
    pending: () => collectPending({ items: feed.canvas.items, chat: feed.chat, host: feed.hostWorkers.approvals ?? [], server: feed.approvals }).filter((a) => !a.universe && !a.companion),
    close() {
      closed = true;
      es?.close();
      listeners.clear();
    },
  };
  let es = null;
  let closed = false;
  let asked = 0;
  const alive = (l) => (l ?? []).filter((w) => !w.universe && !w.companion);

  /** All of it: at the start, and after a break in the stream (messages may have been missed). */
  async function load() {
    const n = ++asked;
    try {
      const s = await desk.api('/api/state');
      if (closed || n !== asked) return;
      feed.chat = s.chat.slice(-KEEP);
      feed.workers = alive(s.workers);
      feed.hostWorkers = s.hostWorkers ?? feed.hostWorkers;
      feed.approvals = new Map((s.approvals ?? []).map((a) => [a.id, a]));
      feed.master = s.master ?? null;
      feed.busy = s.master?.status === 'working';
      feed.loaded = true;
      feed.config = s.config;
      feed.updates = s.updates ?? [];
      feed.canvas = s.canvas ?? feed.canvas;
      tell('all');
    } catch {
      if (!closed) setTimeout(load, 3000);
    }
  }
  function take(e) {
    if (e.type === 'chat' || e.type === 'chat.update') {
      const i = feed.chat.findIndex((m) => m.id === e.message.id);
      if (i >= 0) feed.chat[i] = e.message;
      else if (e.type === 'chat') feed.chat = [...feed.chat, e.message].slice(-KEEP);
      tell(i < 0 && e.type === 'chat' ? 'new' : 'chat', e.message);
    } else if (e.type === 'chat.reset') (feed.chat = e.messages.slice(-KEEP)), tell('all');
    else if (e.type === 'say.early') tell('early', e);
    else if (e.type === 'master') {
      if (e.status?.status === 'working' && !feed.busy && !e.first) tell('turn');
      (feed.master = e.status ?? null), (feed.busy = e.status?.status === 'working'), tell('busy');
    } else if (e.type === 'workers') (feed.workers = alive(e.workers)), tell('workers');
    else if (e.type === 'host-workers') (feed.hostWorkers = { workers: e.workers ?? [], approvals: e.approvals ?? [] }), tell('workers');
    else if (e.type === 'approval') applyApproval(feed.approvals, e.approval), tell('chat');
    else if (e.type === 'updates') tell('updates', e);
    else if (e.type === 'clicker') tell('clicker', e);
    else if (e.type === 'desk-action') tell('desk', e);
    else if (e.type === 'newapp' || e.type === 'publish') desk.newAppNews?.();
    else if (e.type === 'canvas') {
      feed.canvas = { ...feed.canvas, items: e.items, focus: e.focus };
      if (e.opened) desk.putInFront?.(e.items.find((i) => i.id === e.opened));
      desk.canvasNews?.(e);
    }
  }
  // The same stream and the same name for this tab as Classic's panel: a clicker's presses find the page in front.
  // In the desktop app of the UPA Desk it takes that desk's actions, as Classic does (web/desk.js).
  es = new EventSource(`/api/events?tab=${ORIGIN}${isDesk() ? '&desk=1' : ''}`);
  es.onmessage = (e) => take(JSON.parse(e.data));
  es.onopen = () => {
    feed.lost = false;
    tell('open');
    void load();
  };
  es.onerror = () => {
    if (!feed.lost) (feed.lost = true), tell('busy');
  };
  return feed;
}
