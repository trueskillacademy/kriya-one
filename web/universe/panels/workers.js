// Workers on the desk: a tab for every worker, on this computer and on joined machines, with its live screen. Only for
// watching: Kriya starts, messages and stops them. The screen is Kriya's own mirror (web/app/termbox.js), the steps are
// its Transcript (web/app/transcriptview.js): the same calls, sign-in and hiding of secrets as ⋯ → Workers. Only the tab
// on the screen is fetched. An app's own worker (server/universe.ts) says which app it works in.
import { api } from '../../app/api.js';
import { termBox } from '../../app/termbox.js';
import { transcriptPanel } from '../../app/transcriptview.js';
import { watch } from './live.js';
import { meant, tabRow } from './tabs.js';

const EVERY = 1500;
const OVER = new Set(['done', 'failed', 'blocked', 'stopped']);
const WORD = { starting: 'starting', working: 'working', idle: 'ready', stalled: 'waiting', done: 'done', failed: 'failed', blocked: 'blocked', stopped: 'ended' };

/** The list, running ones first, then the newest finished ones. */
export function entries(s, nameOf) {
  const one = (w, host) => {
    const app = w.universe && w.universe !== 'kriya' ? nameOf(w.universe) : null;
    const over = OVER.has(w.status);
    return {
      id: w.id, host, over, key: w.universe || w.id,
      name: app ? `${app} (app)` : w.name,
      role: app ? `Works in the app ${app}` : w.universe ? 'Divides the work among the apps' : '',
      engine: w.harnessLabel ?? '', model: w.model ?? '', machine: host ? (w.machineLabel && w.machine !== 'master' ? w.machineLabel : 'This computer') : 'This computer',
      status: w.waitingLabel || (w.awaitingAnswer ? 'asking' : WORD[w.status] ?? w.status), on: w.status === 'working' || w.status === 'starting',
      at: w.finishedAt ?? w.createdAt ?? '',
    };
  };
  const all = [...s.workers.map((w) => one(w, false)), ...s.hostWorkers.workers.map((w) => one(w, true))];
  const running = all.filter((x) => !x.over);
  return [...running, ...all.filter((x) => x.over).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 30)];
}

export async function mount(el, ctx) {
  let at = null;
  let live = null;
  let shown = false;
  let pane = null; // { id, host, over, box, tx, steps }
  const tabs = tabRow({ label: 'Workers', find: 'Find a worker', many: 'workers', pick: (id) => ((at = id), draw()) });
  const line = document.createElement('div');
  line.className = 'item-line';
  const body = document.createElement('div');
  body.className = 'tab-body';
  const root = document.createElement('div');
  root.className = 'tabbed with-line';
  root.append(tabs.el, line, body);
  el.replaceChildren(root);
  const list = () => (live ? entries(live.state, ctx.nameOf) : []);

  function draw() {
    const l = list();
    if (!l.some((x) => x.id === at)) at = l[0]?.id ?? null;
    tabs.draw(l.map((x) => ({ id: x.id, name: x.name, on: x.on, title: `${x.name}, ${x.status}${x.machine === 'This computer' ? '' : `, on ${x.machine}`}` })), at);
    const w = l.find((x) => x.id === at);
    ctx.title(w?.name ?? '');
    root.classList.toggle('empty-tabs', !w);
    if (!w) {
      pane = null;
      const p = document.createElement('p');
      p.className = 'none';
      p.textContent = 'No worker is running. When Kriya starts one, its screen shows here.';
      return body.replaceChildren(p);
    }
    if (pane?.id !== w.id) open(w);
    head(w);
  }
  function open(w) {
    pane = { id: w.id, host: w.host, box: termBox(`${w.name}: its screen`), tx: transcriptPanel(w.id, w.name), steps: w.over };
    body.replaceChildren(pane.box.el, pane.tx.el);
    show();
  }
  /** Its screen, or its steps: those stay readable when the worker is gone. */
  function show() {
    pane.box.el.hidden = pane.steps;
    pane.tx.el.hidden = !pane.steps;
    lineKey = '';
    void poll();
  }
  let lineKey = '';
  function head(w) {
    const key = JSON.stringify([w, pane.steps]);
    if (key === lineKey) return;
    lineKey = key;
    const had = line.contains(document.activeElement);
    const b = document.createElement('b');
    b.textContent = w.name;
    const st = document.createElement('span');
    st.className = `w-st${w.on ? ' on' : ''}`;
    st.textContent = w.status;
    const about = document.createElement('span');
    about.className = 'w-about';
    about.textContent = [w.role, [w.engine, w.model].filter(Boolean).join(', '), w.machine].filter(Boolean).join(' · ');
    const sw = document.createElement('button');
    sw.type = 'button';
    sw.className = 'btn small';
    sw.textContent = pane.steps ? 'Show its screen' : 'Show its steps';
    sw.onclick = () => ((pane.steps = !pane.steps), show(), draw());
    line.replaceChildren(b, st, about, sw);
    if (had) sw.focus();
  }

  // One at a time, and only what is on the screen.
  let busy = false;
  let stepsAt = 0;
  async function poll() {
    const p = pane;
    if (!p || busy || !shown || document.hidden) return;
    busy = true;
    try {
      if (p.steps) {
        if (Date.now() - stepsAt > 5000 || p.first !== false) (stepsAt = Date.now()), (p.first = false), await p.tx.refresh();
      } else {
        const r = await api(p.host ? `/api/host-workers/${encodeURIComponent(p.id)}?screen=1` : `/api/workers/${encodeURIComponent(p.id)}/screen`).catch(() => null);
        p.box.set((r ? r.screen ?? '' : p.host ? '(its machine can’t be reached right now)' : '').trimEnd() || '(nothing on its screen)');
      }
    } finally {
      busy = false;
      if (p !== pane || p.steps !== pane?.steps) void poll();
    }
  }
  const timer = setInterval(() => void poll(), EVERY);
  live = await watch((what) => live && (what === 'all' || /workers/.test(what)) && draw());
  draw();
  return {
    shown(on) {
      shown = on;
      root.hidden = !on;
      if (on) void poll();
    },
    focus: () => tabs.focus(),
    tab(said) {
      const id = meant(list(), said);
      if (id) (at = id), draw();
      return !!id;
    },
    close() {
      clearInterval(timer);
      live.stop();
    },
  };
}
