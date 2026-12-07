// FG1: the Fleet map (⋯ → Workers → Fleet map): where every live worker runs, as the founder froze it on 7 Dec 2026
// (the design and its notes: the FG1 job's mockup/NOTES.md). Kriya One in the centre, the joined machines above and
// below it (one card each up to 8; past 8 the idle and offline ones fold into a group each), curved wires with moving
// dots in the engine's colour on the busy ones, engine badges (icon × count), and a popover per card with each live
// worker, its task line and Open worker. A canvas view of its own ('fleet') with Back to the Workers list.
// Data: fleetmodel.js (no DOM) over GET /api/one/fleet (Kriya One only; read when the map or the Workers view opens,
// then every 30 s while the map shows) and the panel's live worker lists (the 'workers' painter: the cards are patched
// in place, one per machine id). Styles: web/fleetmap.css.
import { icon } from '/ui/icons.js';
import { panelFetch } from '/ui/panelauth.js';
import { registerView, setView, setViewTimer } from '/ui/app/canvas.js';
import { $body, h, time } from '/ui/app/dom.js';
import { buildFleet, dur, ENGINES, engineCounts, fleetSummary, MASTER_ID, needsUpdate, nodesFor } from '/ui/app/fleetmodel.js';
import { registerPainter } from '/ui/app/render.js';
import { S } from '/ui/app/state.js';

document.head.append(h('link', { rel: 'stylesheet', href: '/ui/fleetmap.css' }));

const SVGNS = 'http://www.w3.org/2000/svg';
const REFETCH_MS = 30_000;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

// ---------------- the data ----------------

let fleetData = null; // GET /api/one/fleet, null until read (or where there is none: the launchpad)
let fetchedAt = 0;
let fetching = null;
function loadFleet(force = false) {
  if (fetching) return fetching;
  if (!force && Date.now() - fetchedAt < REFETCH_MS) return Promise.resolve(fleetData);
  // Not api(): where there is no Kriya One (a launchpad's agent) the answer is no map data, not a sign-in.
  return (fetching = panelFetch('/api/one/fleet', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : fleetData))
    .then((j) => (fleetData = j), () => fleetData)
    .finally(() => {
      fetching = null;
      fetchedAt = Date.now();
      repaint();
    }));
}
const fleet = () => buildFleet({ fleet: fleetData, workers: S.workers, hostWorkers: S.hostWorkers.workers });

// ---------------- the entry in the Workers view ----------------

let openWorkerFn = null; // workers.js's openWorker (handed in: workers.js is the layer above this one)
let entry = null; // { btn, sum }

/** The Workers view's "Fleet map" button with its one-line summary ("10 workers live · 4/5 machines online"). */
export function fleetEntry({ openWorker }) {
  openWorkerFn = openWorker;
  const sum = h('span', { class: 'fm-entry-sum' });
  const btn = h('button', { type: 'button', class: 'fm-entry', title: 'The Fleet map: where every live worker runs, on Kriya One and the machines joined with Kriya Host', onclick: openFleet },
    icon('network'), h('span', { class: 'fm-entry-lbl' }, 'Fleet map'), sum);
  entry = { btn, sum };
  paintEntry();
  void loadFleet();
  return btn;
}
function paintEntry() {
  if (!entry?.btn.isConnected) return;
  const t = fleetSummary(fleet()).text;
  if (entry.sum.textContent !== t) entry.sum.textContent = t;
}

/** Open the map (the Workers view's button). */
export function openFleet() {
  setView('fleet');
  void loadFleet(true);
}

// ---------------- the view ----------------

let ui = null; // { root, sum, graph, wires, top, hub, bottom, pop }
let lastF = null; // the fleet the cards were drawn from (the wires and the popover use it)
let popFor = null; // { id, engine, source }: what the open popover shows
let drawn = ''; // the node ids on screen, for a view transition when they change
const cards = new Map(); // node id → its card

function back() {
  setView('workers');
}

function mount() {
  const backBtn = h('button', { type: 'button', class: 'ghost fm-back', title: 'Back to the Workers list (Esc)', onclick: back }, h('span', { 'aria-hidden': 'true' }, '‹'), ' Workers');
  const sum = h('span', { class: 'fm-sum' });
  const wires = document.createElementNS(SVGNS, 'svg');
  wires.setAttribute('class', 'fm-wires');
  wires.setAttribute('aria-hidden', 'true');
  const top = h('div', { class: 'fm-row fm-top', role: 'list', 'aria-label': 'Machines' });
  const bottom = h('div', { class: 'fm-row fm-bottom', role: 'list', 'aria-label': 'Machines' });
  const hub = hubNode();
  const graph = h('div', { class: 'fm-graph' }, wires, top, hub, bottom);
  const pop = h('div', { class: 'fm-pop', popover: 'auto', role: 'dialog', 'aria-labelledby': 'fm-pop-title' });
  pop.addEventListener('toggle', (e) => e.newState === 'closed' && (popFor = null));
  const root = h('div', { class: 'view fm-view' },
    h('div', { class: 'fm-bar' }, backBtn, h('h2', {}, icon('network'), 'Fleet map'), sum),
    h('section', { class: 'fm-card', 'aria-label': 'Fleet map' }, graph),
    pop);
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || pop.matches(':popover-open')) return;
    e.preventDefault();
    back();
  });
  ui = { root, sum, graph, wires, top, hub, bottom, pop };
  // The wires follow the layout: after each paint, and when the graph's size changes (a narrower panel, wrapped rows).
  new ResizeObserver(() => wiresSoon()).observe(graph);
}

function renderFleet() {
  if (!ui) mount();
  if (ui.root.parentNode !== $body) $body.replaceChildren(ui.root);
  paint();
  void loadFleet();
  // One timer while the map shows (the canvas stops it when the view is left): the machines again, the running times.
  setViewTimer(setInterval(() => void loadFleet(true), REFETCH_MS));
}
registerView('fleet', renderFleet, { leave: () => ui?.pop.matches(':popover-open') && ui.pop.hidePopover() });

// A live change (a worker started or ended, the machines read again): patch what shows.
function repaint() {
  paintEntry();
  if (S.view === 'fleet' && ui?.root.parentNode === $body) paint();
}
registerPainter('fleet', repaint);

function paint() {
  const f = (lastF = fleet());
  const nodes = nodesFor(f);
  const ids = nodes.map((n) => n.id).join('\n');
  // Cards that come or go slide into place (a view transition), unless motion is reduced; changes inside a card don't.
  const run = () => paintNodes(f, nodes);
  if (drawn && ids !== drawn && document.startViewTransition && !reduced()) document.startViewTransition(run);
  else run();
  drawn = ids;
}

function paintNodes(f, nodes) {
  // The first ceil(n/2) above Kriya One, the rest below; a single machine sits below.
  const half = Math.ceil(nodes.length / 2);
  const top = nodes.length <= 1 ? [] : nodes.slice(0, half);
  const bottom = nodes.length <= 1 ? nodes : nodes.slice(half);
  // One card per node id for as long as it shows, also when it moves to the other row (a machine got busy): patched in
  // place, never rebuilt, so the focus and a view transition stay with it.
  const ids = new Set(nodes.map((n) => n.id));
  for (const id of cards.keys()) if (!ids.has(id)) cards.delete(id);
  const had = document.activeElement;
  for (const [box, list] of [[ui.top, top], [ui.bottom, bottom]]) {
    const els = list.map((n) => {
      const el = cards.get(n.id);
      if (el) return (patchCard(el, n, f), el);
      const made = cardNode(n);
      cards.set(n.id, made);
      return made;
    });
    if (els.length !== box.children.length || els.some((el, i) => box.children[i] !== el)) box.replaceChildren(...els);
    box.hidden = !list.length;
  }
  if (had && had !== document.activeElement && had.isConnected) had.focus({ preventScroll: true });
  patchHub(f);
  const s = fleetSummary(f).text;
  if (ui.sum.textContent !== s) ui.sum.textContent = s;
  wiresSoon();
  // The open popover follows (its machine gone: it closes).
  if (popFor && ui.pop.matches(':popover-open')) {
    if (!fillPop(f)) ui.pop.hidePopover();
  }
}

// ---------------- cards ----------------

const machIcon = (m) => (m.os === 'mac' ? 'laptop' : 'server');
function seen(ts) {
  if (!ts) return 'seen a while ago';
  const d = new Date(ts);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return `seen ${time(ts)}`;
  const y = new Date(today.getTime() - 86400000);
  return d.toDateString() === y.toDateString() ? 'seen yesterday' : `seen ${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}`;
}
const updPill = (text, title) => h('span', { class: 'fm-upd', title }, text);

/** The engine badges of a card: one button per engine (icon × count); it opens the popover with those outlined. */
function badges(ws, where) {
  return engineCounts(ws).map(({ engine, n }) =>
    h('button', { type: 'button', class: 'fm-eb', 'data-eng': engine, 'aria-label': `${plural(n, `${ENGINES[engine].label} worker`)}`, title: `${ENGINES[engine].label} · ${ENGINES[engine].harness}`,
      onclick: (e) => openPop(where, e.currentTarget.closest('.fm-node, .fm-hub'), engine) },
      icon(`engine-${engine}`), h('span', {}, `×${n}`)));
}

function cardNode(n) {
  const hit = h('button', { type: 'button', class: 'fm-n-hit' });
  const body = h('div', { class: 'fm-n-body' });
  const el = h('div', { class: 'fm-node', role: 'listitem', 'data-node': n.id }, hit, body);
  hit.addEventListener('click', () => openPop(el.dataset.node, el));
  el.fm = { hit, body, sig: '' };
  patchCard(el, n, lastF);
  return el;
}

function patchCard(el, n, f) {
  const ws = n.type === 'machine' ? f.on(n.id) : [];
  const m = n.m;
  const cls = n.type === 'group'
    ? `fm-node fm-group${n.offline ? ' fm-offline' : ''}`
    : `fm-node${m.online ? '' : ' fm-offline'}${m.serves.length ? ' fm-server' : ''}`;
  if (el.className !== cls) el.className = cls;
  const label = n.type === 'group' ? `${n.label}: ${n.members.map((x) => x.name).join(', ')}` : `${m.name}: ${plural(ws.length, 'live worker')}${m.online ? '' : ', offline'}`;
  if (el.fm.hit.getAttribute('aria-label') !== label) el.fm.hit.setAttribute('aria-label', label);
  const sig = JSON.stringify([n.type === 'group' ? n.members.map((x) => [x.id, x.name, x.online, x.hostVersion]) : m, n.label, engineCounts(ws), f.latestHost]);
  if (sig === el.fm.sig) return;
  el.fm.sig = sig;
  el.fm.body.replaceChildren(...(n.type === 'group' ? groupBody(n, f) : machineBody(m, ws, f)));
}

function machineBody(m, ws, f) {
  const llm = m.serves.some((s) => s.engine === 'local');
  const sub = m.serves.length
    ? h('span', { class: `fm-serves${llm ? ' fm-llm' : ''}`, title: m.serves.map((s) => `${s.name} (${s.kind})`).join(', ') }, icon(llm ? 'engine-local' : 'plug'), llm ? 'serves LLM' : [...new Set(m.serves.map((s) => s.kind))].join(' · '))
    : h('span', { class: 'fm-idle' }, m.online ? 'idle' : seen(m.lastSeen));
  return [
    h('span', { class: 'fm-n-head' }, icon(machIcon(m)), h('b', { title: m.name }, m.name), h('i', { class: `fm-sdot ${m.online ? 'on' : 'off'}`, title: m.online ? 'Online' : `Offline · ${seen(m.lastSeen)}` })),
    h('span', { class: 'fm-n-ver' }, m.hostVersion ? `Host ${m.hostVersion}` : 'Kriya Host', needsUpdate(m, f.latestHost) ? updPill(`↑ ${f.latestHost}`, `Kriya Host ${f.latestHost} is available (Kriya One settings → Machines)`) : null),
    h('span', { class: 'fm-n-foot' }, h('span', { class: 'fm-cnt' }, h('b', { class: 'ts-num' }, String(ws.length)), ' live'), h('span', { class: 'fm-ebs' }, ws.length ? badges(ws, m.id) : sub)),
  ];
}

function groupBody(n, f) {
  const names = n.members.map((m) => m.name);
  const upd = n.members.filter((m) => needsUpdate(m, f.latestHost)).length;
  return [
    h('span', { class: 'fm-n-head' }, icon('layers'), h('b', {}, n.label)),
    h('span', { class: 'fm-n-ver' }, `${names.slice(0, 2).join(', ')}${names.length > 2 ? ` +${names.length - 2}` : ''}`),
    h('span', { class: 'fm-n-foot' }, h('span', { class: 'fm-cnt' }, h('b', { class: 'ts-num' }, '0'), ' live'), upd ? updPill(`${upd} ↑`, `${plural(upd, 'machine')} can update Kriya Host`) : null),
  ];
}

// Kriya One's card: centred, its two numbers, the engines in its container.
function hubNode() {
  const hit = h('button', { type: 'button', class: 'fm-n-hit' });
  const body = h('div', { class: 'fm-n-body' });
  const el = h('div', { class: 'fm-hub', 'data-node': MASTER_ID }, hit, body);
  hit.addEventListener('click', () => openPop(MASTER_ID, el));
  el.fm = { hit, body, sig: '' };
  return el;
}
const where = (master) => `Container${master.runsOnName ? ` on ${master.runsOnName}` : ''}${master.version ? ` · v${master.version}` : ''}`;
function patchHub(f) {
  const el = ui.hub;
  const s = fleetSummary(f);
  const mw = f.on(MASTER_ID);
  const label = `Kriya One ${f.master.instance}: ${plural(s.live, 'worker')} live, ${s.online} of ${plural(s.total, 'machine')} online`;
  if (el.fm.hit.getAttribute('aria-label') !== label) el.fm.hit.setAttribute('aria-label', label);
  const sig = JSON.stringify([f.master, s, engineCounts(mw)]);
  if (sig === el.fm.sig) return;
  el.fm.sig = sig;
  el.fm.body.replaceChildren(
    h('span', { class: 'fm-hub-head' }, h('span', { class: 'fm-logo' }, icon('kriya-k')), h('span', { class: 'fm-hub-name' }, 'Kriya One', h('span', { class: 'fm-muted' }, ` · ${f.master.instance}`))),
    h('span', { class: 'fm-hub-sub' }, icon('box'), where(f.master)),
    h('span', { class: 'fm-hub-stats' },
      h('span', { class: 'fm-stat' }, h('b', { class: 'ts-num' }, String(s.live)), h('span', {}, 'workers live')),
      h('span', { class: 'fm-stat' }, h('b', { class: 'ts-num' }, `${s.online}/${s.total}`), h('span', {}, 'machines online'))),
    h('span', { class: 'fm-hub-in' }, h('span', { class: 'fm-muted' }, 'In this container'), h('span', { class: 'fm-ebs' }, mw.length ? badges(mw, MASTER_ID) : h('span', { class: 'fm-muted' }, 'none'))),
  );
}

// ---------------- the wires ----------------

let wiresReq = 0;
function wiresSoon() {
  if (!wiresReq) wiresReq = requestAnimationFrame(() => ((wiresReq = 0), drawWires()));
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// A curve from Kriya One's top or bottom edge (offset 30 % toward the card) to the card's facing edge. Behind the
// opaque cards. A busy machine's wire carries one stream of dots per engine there; a server feeding the local engine
// has a dashed green wire, its dots flowing toward Kriya One while a local worker is live; an offline one is dotted.
function drawWires() {
  if (!ui?.root.isConnected || !lastF) return;
  const f = lastF;
  const box = ui.graph.getBoundingClientRect();
  if (!box.width) return;
  ui.wires.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
  const hr = ui.hub.getBoundingClientRect();
  const hcx = hr.left + hr.width / 2 - box.left;
  const localLive = f.workers.some((w) => w.engine === 'local');
  let out = '';
  for (const el of ui.graph.querySelectorAll('.fm-node')) {
    const r = el.getBoundingClientRect();
    const above = r.bottom <= hr.top;
    const nx = r.left + r.width / 2 - box.left;
    const ny = (above ? r.bottom : r.top) - box.top;
    const hx = hcx + (nx - hcx) * 0.3;
    const hy = (above ? hr.top : hr.bottom) - box.top;
    const k = (ny - hy) * 0.55;
    const d = `M${hx.toFixed(1)},${hy.toFixed(1)} C${hx.toFixed(1)},${(hy + k).toFixed(1)} ${nx.toFixed(1)},${(ny - k).toFixed(1)} ${nx.toFixed(1)},${ny.toFixed(1)}`;
    const m = f.machines.find((x) => x.id === el.dataset.node);
    const ws = m ? f.on(m.id) : [];
    const serving = !!m?.serves.some((s) => s.engine === 'local');
    const off = el.classList.contains('fm-offline');
    const cls = ['fm-wire', ws.length && 'fm-live', off && 'fm-off', serving && 'fm-serving', serving && localLive && 'fm-live'].filter(Boolean).join(' ');
    out += `<path class="${cls}" data-node="${esc(el.dataset.node)}" d="${d}"/>`;
    const engs = serving && localLive ? ['local'] : [...new Set(ws.map((w) => w.engine))];
    engs.forEach((e, i) => (out += `<path class="fm-flow${serving ? ' fm-rev' : ''}" data-eng="${esc(e)}" d="${d}" style="animation-delay:${(-i * 0.55).toFixed(2)}s"/>`));
  }
  ui.wires.innerHTML = out;
}

// ---------------- the popover ----------------

function openPop(id, source, engine = null) {
  popFor = { id, engine, source };
  if (ui.pop.matches(':popover-open')) ui.pop.hidePopover();
  popFor = { id, engine, source }; // (the close above cleared it)
  if (!fillPop(lastF ?? fleet())) return;
  try {
    ui.pop.showPopover({ source });
  } catch {
    ui.pop.showPopover();
  }
  (ui.pop.querySelector('.fm-w.fm-hl .fm-open') ?? ui.pop.querySelector('.fm-close'))?.focus();
}

/** The popover's content for what it shows now; false when that is gone. */
function fillPop(f) {
  const { id, engine } = popFor;
  let kids;
  if (id === MASTER_ID) kids = popMachine({ id, name: `Kriya One · ${f.master.instance}`, master: true }, f.on(MASTER_ID), engine, f);
  else if (id.startsWith('g-')) {
    const n = nodesFor(f).find((x) => x.id === id);
    if (!n) return false;
    kids = popGroup(n, f);
  } else {
    const m = f.machines.find((x) => x.id === id);
    if (!m) return false;
    kids = popMachine(m, f.on(id), engine, f);
  }
  const keepScroll = ui.pop.scrollTop;
  const had = ui.pop.contains(document.activeElement) ? document.activeElement.dataset.fmFocus : null;
  ui.pop.replaceChildren(...kids);
  ui.pop.scrollTop = keepScroll;
  if (had) ui.pop.querySelector(`[data-fm-focus="${CSS.escape(had)}"]`)?.focus();
  return true;
}

const closeBtn = () => h('button', { type: 'button', class: 'fm-close', 'aria-label': 'Close', 'data-fm-focus': 'close', onclick: () => ui.pop.hidePopover() }, icon('x'));
const osName = (m) => (m.os === 'mac' ? 'macOS' : m.os === 'windows' ? 'Windows' : 'Linux');

function popMachine(m, ws, engine, f) {
  const facts = m.master ? `Container on ${f.master.runsOnName ?? 'its host'}${f.master.version ? ` · Kriya One v${f.master.version}` : ''}` : [`${osName(m)}${m.arch ? ` ${m.arch}` : ''}`, m.hw].filter(Boolean).join(' · ');
  const online = m.master || m.online;
  return [
    h('div', { class: 'fm-p-head' }, m.master ? h('span', { class: 'fm-logo' }, icon('kriya-k')) : icon(machIcon(m), 'fm-lg'),
      h('div', { class: 'fm-p-title' }, h('h2', { id: 'fm-pop-title' }, m.name),
        h('span', { class: 'fm-p-line' },
          h('span', { class: `fm-status ${online ? 'on' : 'off'}` }, h('i'), online ? 'Online' : `Offline · ${seen(m.lastSeen).replace(/^seen/, 'last seen')}`),
          m.master ? null : h('span', { class: 'fm-ver' }, m.hostVersion ? `Host ${m.hostVersion}` : 'Kriya Host'),
          !m.master && needsUpdate(m, f.latestHost) ? updPill(`↑ ${f.latestHost} available`, 'Kriya One settings → Machines updates it') : null)),
      closeBtn()),
    facts ? h('p', { class: 'fm-p-facts' }, facts) : null,
    m.serves?.length ? [h('h3', {}, 'Serves'), h('ul', { class: 'fm-p-serves' }, m.serves.map((s) => h('li', {}, icon(s.engine ? 'engine-local' : 'plug'), h('b', {}, s.name), h('span', { class: 'fm-muted' }, ` · ${[s.kind, s.endpoint].filter(Boolean).join(' ')}${s.for ? ` · for ${s.for}` : ''}`))))] : null,
    h('h3', {}, ws.length ? plural(ws.length, 'live worker') : 'No live workers'),
    ws.length
      ? h('ul', { class: 'fm-wl' }, ws.map((w) => h('li', { class: `fm-w${engine && w.engine === engine ? ' fm-hl' : ''}`, 'data-eng': w.engine },
          h('span', { class: 'fm-w-ic', title: ENGINES[w.engine].label }, icon(`engine-${w.engine}`)),
          h('span', { class: 'fm-w-main' }, h('span', { class: 'fm-w-name' }, w.name), w.task ? h('span', { class: 'fm-w-task' }, w.task) : null,
            h('span', { class: 'fm-w-meta' }, [ENGINES[w.engine].harness, w.model, w.effort && w.effort !== '—' ? w.effort : '', w.started ? `running ${dur(w.started)}` : ''].filter(Boolean).join(' · '))),
          h('button', { type: 'button', class: 'fm-open', 'data-fm-focus': `open:${w.id}`, onclick: () => (ui.pop.hidePopover(), openWorkerFn?.(w.id)) }, 'Open worker', icon('external-link')))))
      : h('p', { class: 'fm-muted' }, online ? 'Nothing running here right now.' : 'Offline: workers can’t start here until it reconnects.'),
  ].flat().filter(Boolean);
}

function popGroup(n, f) {
  return [
    h('div', { class: 'fm-p-head' }, icon('layers', 'fm-lg'),
      h('div', { class: 'fm-p-title' }, h('h2', { id: 'fm-pop-title' }, n.offline ? 'Offline machines' : 'Idle machines'), h('span', { class: 'fm-muted' }, `${plural(n.members.length, 'machine')}, no live workers`)),
      closeBtn()),
    h('ul', { class: 'fm-gl' }, n.members.map((m) => h('li', {},
      h('button', { type: 'button', class: 'fm-gm', 'data-fm-focus': `gm:${m.id}`, onclick: () => openPop(m.id, popFor?.source) },
        icon(machIcon(m)), h('b', {}, m.name), h('span', { class: 'fm-muted' }, `${m.online ? 'online' : seen(m.lastSeen)} · ${m.hostVersion ? `Host ${m.hostVersion}` : 'Kriya Host'}`),
        needsUpdate(m, f.latestHost) ? updPill(`↑ ${f.latestHost}`, `Kriya Host ${f.latestHost} is available`) : null)))),
  ];
}
