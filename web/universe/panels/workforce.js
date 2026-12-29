// AI Workforce in the OS view: at the left Kriya itself, always first (its last steps and its screen, from where Classic's
// Agent console has it: GET /api/master/screen; only to look at), then every worker and host worker with its state, at the right what the chosen one
// is working on: its task, its last steps, and its live screen or its steps (Kriya's own mirror, web/app/termbox.js,
// and Transcript, web/app/transcriptview.js), as ⋯ → Workers has them. Kriya directs the workers; here one only
// watches, and, as on today's Workers page, may stop one (it asks first). On the phone: the list first, then the worker.
import { api } from '../../app/api.js';
import { engineName } from '../../app/engine-name.js';
import { opLabel } from '../../app/housekeeping.js';
import { termBox } from '../../app/termbox.js';
import { transcriptPanel } from '../../app/transcriptview.js';
import { watch } from './live.js';
import { meant } from './tabs.js';
import { borrow, button, make, styles, twoPane, whenText } from './ui.js';

const EVERY = 1500;
const OVER = new Set(['done', 'failed', 'blocked', 'stopped']);
const WORD = { starting: 'starting', working: 'working', idle: 'ready', stalled: 'waiting', done: 'done', failed: 'failed', blocked: 'blocked', stopped: 'ended' };

const KRIYA = 'kriya';
const MASTER = { idle: 'ready', working: 'working', starting: 'starting', attention: 'needs you', exited: 'not running', stopped: 'not running' };
/** Kriya as a row: what it does now or did last, or in `none` why there is nothing to see. */
function itself(s) {
  const m = s.master ?? {};
  const last = s.chat.findLast((x) => x.role === 'activity' && x.meta?.steps?.length);
  const said = s.chat.findLast((x) => x.role === 'user');
  const on = ['working', 'starting'].includes(m.status) || !!m.op;
  const steps = (last?.meta.steps ?? []).slice(-6);
  const act = typeof m.activity === 'string' && m.activity.trim() !== 'null' ? m.activity.trim() : '';
  const none = m.problemHref ? 'No AI is signed in, so Kriya can’t work yet. You can sign in to one in Settings.'
    : m.problem ? `${m.problem}${/[.!?]$/.test(m.problem) ? '' : '.'}`
      : !on && (!m.status || ['stopped', 'exited'].includes(m.status)) ? 'Nothing is running right now. When you ask Kriya for something, you can watch it here.' : '';
  return {
    id: KRIYA, kriya: true, name: 'Kriya', host: false, over: false, on, none, steps,
    status: m.op ? opLabel(m.op).replace('…', '').toLowerCase() : m.problem ? 'needs you' : MASTER[m.status] ?? 'not running',
    line: on ? act || steps.at(-1)?.text || '' : '',
    job: none || (!on ? `Nothing to do right now.${steps.length ? ' Below is what it did last.' : ''}` : said?.text ? `Your last request: “${said.text.slice(0, 600)}”` : 'It is working.'),
    engine: m.harnessLabel || engineName(m.harness), model: m.harness === 'claude' && m.model ? m.model : '', rich: !!m.harness && m.harness !== 'claude', machine: 'This computer',
  };
}

/** The list, running ones first, then the newest finished ones. */
function entries(s) {
  const one = (w, host) => {
    const over = OVER.has(w.status);
    return {
      id: w.id, host, over, name: w.name,
      engine: w.harnessLabel ?? '', model: w.model ?? '', machine: host ? (w.machineLabel && w.machine !== 'master' ? w.machineLabel : 'This computer') : 'This computer',
      status: w.waitingLabel || (w.awaitingAnswer ? 'asking' : WORD[w.status] ?? w.status), on: w.status === 'working' || w.status === 'starting',
      at: w.finishedAt ?? w.createdAt ?? '',
    };
  };
  const all = [...s.workers.map((w) => one(w, false)), ...s.hostWorkers.workers.map((w) => one(w, true))];
  const running = all.filter((x) => !x.over);
  return [...running, ...all.filter((x) => x.over).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 30)];
}

const RANK = (x) => (x.status === 'asking' || x.status === 'waiting' ? 0 : x.on ? 1 : x.over ? 3 : 2);

export function mount(el, desk, opts = {}) {
  styles();
  void borrow(['term', 'term-box', 'k-follow', 'k-sr', 'wk-tx', 'wk-tx-pane', 'wk-tx-bar', 'wk-tx-counts', 'wk-tx-body', 'wk-tx-step', 'wk-tx-kind', 'wk-tx-name', 'wk-tx-text', 'wk-tx-when', 'wk-tx-note', 'wk-tx-earlier', 'wk-tx-latest', 'follow-pill', 'term-rich']); // the screen and Transcript as in Classic
  const two = twoPane(desk, { narrow: 600, cls: 'osp-force', listLabel: 'Workers', backLabel: 'All workers' });
  el.replaceChildren(two.el);
  let live = null;
  let at = null;
  let shown = true;
  let pane = null; // { id, host, steps, box, tx }
  let title = 'AI Workforce';
  const list = () => (live ? entries(live.state).map((x) => ({ ...x, raw: raw(x) })) : []);
  const all = () => (live ? [itself(live.state), ...list()] : []);
  const raw = (x) => (x.host ? live.state.hostWorkers.workers : live.state.workers).find((w) => w.id === x.id) ?? {};
  const setTitle = (t) => {
    title = t;
    desk.title?.(t);
    el.dispatchEvent(new CustomEvent('os-title', { detail: t, bubbles: true }));
  };

  const head = make('header', { className: 'w-head' });
  const job = make('p', { className: 'w-job' });
  const stepsEl = make('ol', { className: 'w-steps', attrs: { 'aria-label': 'Its last steps' } });
  const screen = make('div', { className: 'w-screen' });
  const stepsHead = make('h3', { textContent: 'Its last steps' });
  const what = make('h3', { className: 'w-what' });
  const about = make('div', { className: 'w-main' }, head, job, stepsHead, stepsEl, what, screen);
  two.detail.replaceChildren(about);

  let listKey = '';
  function drawList(me, l) {
    const key = JSON.stringify(l.map((x) => [x.id, x.status, x.on, x.name, x.raw.progress?.at(-1)?.text]).concat([at, me.status, me.on, me.line]));
    if (key === listKey) return;
    listKey = key;
    const had = two.list.contains(document.activeElement) ? document.activeElement.dataset.id : null;
    const busy = l.filter((x) => x.on).length;
    const row = (x, line) => {
      const b = make('button', { type: 'button', className: 'w-row', onclick: () => pick(x.id), attrs: { 'data-id': x.id, 'aria-current': x.id === at ? 'true' : null } },
        make('span', { className: `dot ${x.on ? 'working' : x.over ? 'over' : /ask|wait/.test(x.status) ? 'waiting' : 'ready'}`, attrs: { 'aria-hidden': 'true' } }),
        make('span', { className: 'tx' }, make('b', { textContent: x.name }), make('small', { textContent: line })));
      b.setAttribute('aria-label', `${x.name}, ${x.status}${x.machine === 'This computer' ? '' : `, on ${x.machine}`}`);
      return b;
    };
    const rows = [...l].sort((a, b) => RANK(a) - RANK(b)).map((x) => row(x, x.raw.progress?.at(-1)?.text ?? (x.over ? `${x.status}${x.at ? `, ${whenText(Date.parse(x.at))}` : ''}` : x.status)));
    two.list.replaceChildren(row(me, me.line || me.status), make('hr', { className: 'w-line' }), make('h3', { textContent: busy ? `${busy} ${busy === 1 ? 'worker' : 'workers'} working now` : 'No worker is working now' }), ...rows, rows.length ? null : make('p', { className: 'osp-quiet', textContent: 'No worker yet. When Kriya starts one for a longer job, it shows here.' }));
    if (had) two.list.querySelector(`[data-id="${CSS.escape(had)}"]`)?.focus();
  }

  function draw() {
    const [me, ...l] = all();
    if (at !== KRIYA && !l.some((x) => x.id === at)) at = l[0]?.id ?? KRIYA;
    drawList(me, l);
    const w = at === KRIYA ? me : l.find((x) => x.id === at);
    setTitle(w.name);
    if (pane?.id !== w.id) open(w);
    if (w.kriya) return itsOwn(w);
    stepsHead.hidden = stepsEl.hidden = what.hidden = screen.hidden = false;
    detail(w);
  }
  /** Kriya's own part: nothing to press. */
  function itsOwn(w) {
    pane.box.setRich(w.rich);
    pane.none = !!w.none;
    const key = JSON.stringify([w.status, w.on, w.none, w.job, w.steps, w.engine, w.model]);
    if (key === detailKey) return;
    detailKey = key;
    head.replaceChildren(make('h2', { textContent: w.name }), make('span', { className: `chip${w.on ? ' on' : ''}`, textContent: w.status }));
    job.replaceChildren(make('span', { textContent: w.job }), make('small', { textContent: `${w.none ? '' : `${[w.engine, w.model].filter(Boolean).join(', ')} · ${w.machine} · `}Only to look at. You talk to Kriya in its own window.` }));
    stepsHead.hidden = stepsEl.hidden = !w.steps.length;
    what.hidden = screen.hidden = !!w.none;
    what.textContent = 'Its screen now';
    drawSteps(w.steps, w.on);
  }
  function drawSteps(steps, on) {
    stepsEl.replaceChildren(...steps.map((s, i) => {
      const now = on && i === steps.length - 1;
      return make('li', { className: now ? 'now' : s.ok === false ? 'bad' : 'ok' }, make('i', { attrs: { 'aria-hidden': 'true' } }), make('span', { textContent: s.text }), make('small', { textContent: s.ts ? whenText(Date.parse(s.ts)) : now ? 'now' : '' }));
    }));
  }
  function open(w) {
    if (w.kriya) {
      pane = { id: KRIYA, kriya: true, steps: false, box: termBox('Kriya: its screen, only to look at', { rich: w.rich }) };
      pane.box.set('');
      screen.replaceChildren(pane.box.el);
      detailKey = '';
      return void poll();
    }
    pane = { id: w.id, host: w.host, steps: w.over, box: termBox(`${w.name}: its screen`), tx: transcriptPanel(w.id, w.name), asking: false };
    screen.replaceChildren(pane.box.el, pane.tx.el);
    view();
  }
  function view() {
    pane.box.el.hidden = pane.steps;
    pane.tx.el.hidden = !pane.steps;
    detailKey = '';
    void poll();
  }

  let detailKey = '';
  function detail(w) {
    const key = JSON.stringify([w.id, w.status, w.on, w.over, pane.steps, pane.asking, w.raw.task, w.raw.progress?.length]);
    if (key === detailKey) return;
    detailKey = key;
    const had = about.contains(document.activeElement) ? document.activeElement.dataset.act : null;
    const kids = [make('h2', { textContent: w.name }), make('span', { className: `chip${w.on ? ' on' : ''}`, textContent: w.status }), make('span', { className: 'sp' })];
    const sw = button(pane.steps ? 'Show its screen' : 'Show its steps', () => ((pane.steps = !pane.steps), view(), draw()), { cls: 'btn sm', attrs: { 'data-act': 'view' } });
    kids.push(sw);
    // Stop, as on today's Workers page: only while it works, and only after a yes.
    if (!w.over) {
      if (pane.asking) {
        kids.push(make('span', { className: 'ask', textContent: `Stop ${w.name}?` }),
          button('Stop', () => void stop(w), { cls: 'btn danger sm', attrs: { 'data-act': 'stop-yes' } }),
          button('Keep it working', () => ((pane.asking = false), draw()), { cls: 'btn sm', attrs: { 'data-act': 'stop-no' } }));
      } else kids.push(button('Stop', () => ((pane.asking = true), draw(), about.querySelector('[data-act="stop-no"]')?.focus()), { cls: 'btn sm', attrs: { 'data-act': 'stop' } }));
    }
    head.replaceChildren(...kids);
    const facts = [[w.engine, w.model].filter(Boolean).join(', '), w.machine].filter(Boolean).join(' · ');
    job.replaceChildren(make('span', { textContent: (w.raw.task ?? '').slice(0, 600) || 'No task written down.' }), make('small', { textContent: facts }));
    const steps = (w.raw.progress ?? []).slice(-6);
    drawSteps(steps, w.on);
    if (!steps.length) stepsEl.append(make('li', { className: 'none', textContent: w.on ? 'It has not said anything yet.' : 'No steps were written down.' }));
    what.textContent = pane.steps ? 'What it did' : 'Its screen now';
    if (had) about.querySelector(`[data-act="${had}"]`)?.focus();
  }
  async function stop(w) {
    try {
      await api(w.host ? `/api/host-workers/${encodeURIComponent(w.id)}/stop` : `/api/workers/${encodeURIComponent(w.id)}/stop`, {});
      desk.toast?.(`Stopped ${w.name}.`);
    } catch (e) {
      desk.toast?.(e.message || `${w.name} could not be stopped.`);
    }
    pane.asking = false;
    draw();
  }
  function pick(id) {
    at = id;
    draw();
    two.show('detail');
  }

  let busy = false;
  let stepsAt = 0;
  async function poll() {
    const p = pane;
    if (!p || busy || !shown || document.hidden) return;
    busy = true;
    try {
      if (p.kriya) {
        const r = p.none ? null : await api('/api/master/screen').catch(() => null);
        if (r) p.box.set((r.screen ?? '').trimEnd() || '(nothing on its screen)');
      } else if (p.steps) {
        if (Date.now() - stepsAt > 5000 || p.first !== false) (stepsAt = Date.now()), (p.first = false), await p.tx.refresh();
      } else {
        const r = await api(p.host ? `/api/host-workers/${encodeURIComponent(p.id)}?screen=1` : `/api/workers/${encodeURIComponent(p.id)}/screen`).catch(() => null);
        p.box.set((r ? r.screen ?? '' : p.host ? '(its computer can’t be reached right now)' : '').trimEnd() || '(nothing on its screen)');
      }
    } finally {
      busy = false;
      if (p !== pane || p.steps !== pane?.steps) void poll();
    }
  }
  const timer = setInterval(() => void poll(), EVERY);
  const ready = watch((what) => live && (what === 'all' || /workers|master|chat/.test(what)) && draw(), { kriya: true }).then((l) => {
    live = l;
    at = opts.tab ? meant(all(), opts.tab) : null;
    draw();
    if (!desk.phone || opts.tab) two.show('detail', false);
  });

  return {
    ready,
    shown(on) {
      shown = on;
      two.el.hidden = !on;
      if (on) void poll();
    },
    go({ tab } = {}) {
      if (!tab) return;
      const id = meant(all(), tab);
      if (id) pick(id);
    },
    title: () => title,
    focus: () => (two.list.querySelector('[aria-current]') ?? two.list.querySelector('button'))?.focus(),
    close() {
      clearInterval(timer);
      live?.stop();
      two.off();
    },
  };
}
