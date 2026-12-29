// What Whiteboard and AI Workforce show: Kriya's own state and its stream of changes (GET /api/state, /api/events), as the main
// window has them. Open only while one of the two is.
import { api } from '../../app/api.js';
import { onAwake } from '../../canvasframe.js';
import { applyApproval } from '../../pendingapprovals.js';

const S = { master: null, chat: [], canvas: { items: [], focus: null }, workers: [], hostWorkers: { workers: [] }, viewer: null, approvals: new Map() };
const KEEP = 40; // messages: enough for Kriya's last request and its steps
const watchers = new Map(); // f → { kriya }: whether it wants to hear of Kriya's own state and chat too
let es = null;
const changed = (what, e) => watchers.forEach((o, f) => (o.kriya || !['master', 'chat'].includes(what)) && f(what, e));

async function load() {
  const s = await api('/api/state');
  Object.assign(S, { master: s.master ?? null, chat: (s.chat ?? []).slice(-KEEP), canvas: s.canvas, workers: s.workers, hostWorkers: s.hostWorkers ?? S.hostWorkers, viewer: s.viewer ?? null, approvals: new Map((s.approvals ?? []).map((a) => [a.id, a])) });
  changed('all');
}
/** After a break or a sleep: what was missed, for whoever watches ('again'). Tried until Kriya answers. */
let missing = null; // the stream it is asked for
function again() {
  const src = es;
  if (!src || missing === src) return;
  missing = src;
  const done = () => missing === src && (missing = null);
  void load().then(() => (done(), es === src && changed('again')), () => setTimeout(() => (done(), es === src && again()), 2000));
}
function connect(first = true) {
  const src = (es = new EventSource('/api/events'));
  es.onopen = () => {
    if (!first) again();
    first = false;
  };
  // The browser gave up on it (Kriya was starting, the page was in the browser's cache): a new one.
  es.onerror = () => src.readyState === EventSource.CLOSED && setTimeout(() => src === es && connect(false), 2000);
  es.onmessage = (m) => {
    const e = JSON.parse(m.data);
    if (e.type === 'canvas') S.canvas = { items: e.items, focus: e.focus, review: e.review ?? null };
    else if (e.type === 'workers') S.workers = e.workers;
    else if (e.type === 'host-workers') S.hostWorkers = { workers: e.workers };
    else if (e.type === 'master') S.master = e.status ?? null;
    else if (e.type === 'chat' || e.type === 'chat.update') {
      const i = S.chat.findIndex((m) => m.id === e.message.id);
      if (i >= 0) S.chat[i] = e.message;
      else if (e.type === 'chat') S.chat = [...S.chat, e.message].slice(-KEEP);
      return changed('chat', e);
    } else if (e.type === 'chat.reset') return (S.chat = e.messages.slice(-KEEP)), changed('chat', e);
    else if (e.type === 'approval') applyApproval(S.approvals, e.approval);
    else if (!['canvas.state', 'publish', 'tools', 'app.data', 'settings', 'livereview'].includes(e.type)) return;
    changed(e.type, e);
  };
}

onAwake(() => {
  if (!es) return;
  if (es.readyState === EventSource.OPEN) return again();
  es.close(); // not waiting for the browser's next try
  connect(false);
});

/** f(what, event) at once and after every change; → { state, stop() }. kriya: also after a change of Kriya's own state (master) or chat. */
export async function watch(f, { kriya = false } = {}) {
  watchers.set(f, { kriya });
  if (!es) {
    connect();
    await load().catch((e) => {
      watchers.delete(f);
      es?.close();
      es = null;
      throw e;
    });
  } else f('all');
  return {
    state: S,
    stop() {
      watchers.delete(f);
      if (watchers.size) return;
      es?.close();
      es = null;
    },
  };
}
