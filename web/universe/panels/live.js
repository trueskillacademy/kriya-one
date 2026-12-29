// What Whiteboard and AI Workforce show: Kriya's own state and its stream of changes (GET /api/state, /api/events), as the main
// window has them. Open only while one of the two is.
import { api } from '../../app/api.js';
import { applyApproval } from '../../pendingapprovals.js';

const S = { canvas: { items: [], focus: null }, workers: [], hostWorkers: { workers: [] }, viewer: null, approvals: new Map() };
const watchers = new Set();
let es = null;
const changed = (what, e) => watchers.forEach((f) => f(what, e));

async function load() {
  const s = await api('/api/state');
  Object.assign(S, { canvas: s.canvas, workers: s.workers, hostWorkers: s.hostWorkers ?? S.hostWorkers, viewer: s.viewer ?? null, approvals: new Map((s.approvals ?? []).map((a) => [a.id, a])) });
  changed('all');
}
function connect() {
  let first = true;
  es = new EventSource('/api/events');
  es.onopen = () => {
    if (!first) void load().then(() => changed('again'), () => {}); // a break: what was missed
    first = false;
  };
  es.onmessage = (m) => {
    const e = JSON.parse(m.data);
    if (e.type === 'canvas') S.canvas = { items: e.items, focus: e.focus, review: e.review ?? null };
    else if (e.type === 'workers') S.workers = e.workers;
    else if (e.type === 'host-workers') S.hostWorkers = { workers: e.workers };
    else if (e.type === 'approval') applyApproval(S.approvals, e.approval);
    else if (!['canvas.state', 'publish', 'tools', 'app.data', 'settings', 'livereview'].includes(e.type)) return;
    changed(e.type, e);
  };
}

/** f(what, event) at once and after every change; → { state, stop() }. */
export async function watch(f) {
  watchers.add(f);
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
