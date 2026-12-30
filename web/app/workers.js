// The Workers view: this agent's workers and its host workers (and host-worker approvals still waiting), as a list
// (filters, newest first, older finished ones folded away) and one worker's detail (status, progress timeline, result,
// message box, live screen), and the watchdog's line at the top. One code path for every width: wide it is list |
// detail, narrow it is the list, then the detail with Back (Esc, the browser's Back). Everything is patched in place
// (web/kit/live.js): a row, a section, the screen stay the same nodes while their content changes.
import { icon } from '/ui/icons.js';
import { confirm, copyButton, segmented, skeleton } from '/ui/kit/kit.js';
import { keyed } from '/ui/kit/live.js';
import { api } from '/ui/app/api.js';
import { denyButton, tapDecide } from '/ui/app/approvals.js';
import { registerView, setView, setViewTimer } from '/ui/app/canvas.js';
import { fleetEntry } from '/ui/app/fleetmap.js';
import { $body, fileLink, h, md, time, toast } from '/ui/app/dom.js';
import { registerPainter } from '/ui/app/render.js';
import { S } from '/ui/app/state.js';
import { termBox, termPoller } from '/ui/app/terminal.js';
import { transcriptPanel } from '/ui/app/transcriptview.js';
import { openTimeline } from '/ui/app/timelineview.js';

// ---------------- workers ----------------

/** Open the Workers view on one worker (a link in the chat): its detail, also on a narrow screen. */
export function openWorker(id) {
  S.selectedWorker = id;
  wantOpen = true;
  setView('workers');
}

// The Workers view lists this agent's own workers and its host workers (Claude Code sessions the launchpad runs on the
// host, GET /api/host-workers), plus host-worker approvals still waiting for the user, all with the same row design.
function workerEntries() {
  const hw = S.hostWorkers;
  const running = [...S.workers.map((w) => ({ kind: 'local', id: w.id, w })), ...hw.workers.map((w) => ({ kind: 'host', id: w.id, w }))]
    .sort((a, b) => String(b.w.createdAt ?? '').localeCompare(String(a.w.createdAt ?? '')));
  return [...hw.approvals.map((a) => ({ kind: 'approval', id: a.id, a })), ...running];
}

// The filters. A worker is waiting when it waits for the user or for a limit (an approval, a question, the plan's
// reset); failed also holds the ones that were stopped or ended blocked.
const FILTERS = [['all', 'All'], ['running', 'Running'], ['waiting', 'Waiting'], ['done', 'Done'], ['failed', 'Failed']];
const NOTHING = { all: 'No workers.', running: 'Nothing is running.', waiting: 'Nothing is waiting.', done: 'Nothing finished yet.', failed: 'Nothing failed.' };
function bucket(e) {
  if (e.kind === 'approval') return 'waiting';
  const w = e.w;
  if (w.status === 'done') return 'done';
  if (['failed', 'blocked', 'stopped'].includes(w.status)) return 'failed';
  if (w.waitingLabel || w.awaitingAnswer || w.status === 'stalled') return 'waiting';
  return 'running';
}
const finished = (e) => ['done', 'failed'].includes(bucket(e));
const RECENT = 5; // finished workers shown before the "older" group

// The status chip's words and colour, as before: the wait (for the plan's reset) wins, then a question, then the status.
const chipOf = (e) => (e.kind === 'approval' ? { cls: 'pending', text: 'approval' } : { cls: e.w.waitingLabel ? 'waiting' : e.w.status, text: e.w.waitingLabel ?? (e.w.awaitingAnswer ? 'asking' : e.w.status) });

// The launchpad says machine: 'master' for this host; only another machine of the cluster is named.
const machine = (w) => (w?.machine && w.machine !== 'master' ? w.machine : null);
const hostBadge = (w) => h('span', { class: 'host-badge', title: `Runs directly on ${machine(w) ?? 'this machine'}, as a host worker` }, icon('server'), `on ${machine(w) ?? 'this machine'}`);

const setText = (el, t) => (el.textContent !== t ? ((el.textContent = t), true) : false);
const setClass = (el, c) => el.className !== c && (el.className = c);

// The watchdog's line at the top of the Workers view: one collapsed status line ("last check 12:45 · all OK"), the
// recent checks and watches inside. Its checks never show in the chat unless the assistant found something.
function watchdogSummary(w) {
  if (!w) return 'Watchdog';
  if (!w.on) return 'Watchdog off';
  const l = w.log?.[0];
  if (w.pending) return 'Watchdog: checking…';
  if (!l) return `Watchdog: every ${w.minutes} min while work is in flight · no checks yet`;
  const what = l.result === 'ok' ? 'all OK' : l.result === 'failed' ? `failed: ${l.note}` : `reported: ${l.note}`;
  return `Watchdog: last check ${time(l.ts)} · ${what}`;
}

function watchdogLine() {
  const w = S.watchdog;
  const l = w?.log?.[0];
  const el = h('details', { class: `wd-line${l && l.result !== 'ok' ? ' warn' : ''}` });
  el.append(
    h('summary', { title: 'The watchdog checks work in flight and fixes what is stuck; all-OK checks stay out of the chat' }, icon('check'), h('span', {}, watchdogSummary(w))),
    h('div', { class: 'wd-body' },
      h('div', { class: 'small muted' }, w?.on ? `Every ${w.minutes} min, only while something runs. Settings → Watchdog changes it.` : 'Off. Settings → Watchdog turns it on.'),
      w?.watches?.length ? h('div', {}, h('b', { class: 'small' }, 'Watches'), w.watches.map((x) => h('div', { class: 'small' }, `${x.id}: ${x.what}${x.checkBy ? ` · by ${time(x.checkBy)}` : ''}`))) : null,
      w?.log?.length ? h('div', { class: 'wd-log' }, w.log.slice(0, 10).map((x) => h('div', { class: `small${x.result === 'ok' ? ' muted' : ''}` }, `${time(x.ts)} · ${x.items} in flight${x.stalls ? `, ${x.stalls} flagged` : ''} · ${x.result === 'ok' ? 'OK' : x.note}`))) : null,
      h('button', { type: 'button', class: 'ghost small', onclick: async () => {
        const r = await api('/api/watchdog', { check: true }).catch((e) => (toast(e.message), null));
        if (r) toast(r.tick.result === 'injected' || r.tick.result === 'refreshed' ? 'Checking…' : r.tick.result === 'busy' ? 'The assistant is busy; it checks after this turn' : 'Nothing in flight to check', 2500);
      } }, 'Check now')));
  if (watchdogOpen) el.open = true;
  el.addEventListener('toggle', () => (watchdogOpen = el.open));
  return el;
}
let watchdogOpen = false;
let watchdogShown = null; // what the line on screen was drawn from

// Redrawn only when the watchdog's state changed (a check, a watch), not with every repaint of the view.
function paintWatchdog() {
  if (!ui) return;
  const sig = JSON.stringify(S.watchdog ?? null);
  if (sig === watchdogShown && ui.wd.firstChild) return;
  watchdogShown = sig;
  ui.wd.replaceChildren(watchdogLine());
}

// ---------------- the view ----------------

let ui = null; // the mounted view: { root, wk, wd, note, seg, counts, list, pane, live }
let filter = 'all';
let olderOpen = false;
let detailOpen = false; // narrow: the detail is the screen (wide shows the list and the detail side by side)
let wantOpen = false; // openWorker(): the next render opens the detail
let pane = null; // the detail on screen: { key, sig, el, update(entry), poll, back }
let listPos = null; // { top, id }: where the list was when a detail opened over it
const said = new Map(); // worker id → the status last shown, for the polite announcement of a change

// Narrow (the list OR the detail) is the container's doing (style.css, @container wk): the script only asks.
const stacked = () => !!ui && getComputedStyle(ui.wk).getPropertyValue('--wk-stacked').trim() === '1';
const paneShown = () => !!ui && ui.pane.getClientRects().length > 0;

function mount() {
  const seg = segmented({ label: 'Show workers', value: filter, attrs: { class: 'wk-filter' }, options: FILTERS.map(([value, label]) => ({ value, label })), onChange: (v) => ((filter = v), paint()) });
  const counts = {};
  for (const b of seg.querySelectorAll('[role="radio"]')) b.append((counts[b.dataset.value] = h('span', { class: 'wk-n' }, '0')));
  const wd = h('div', { class: 'wk-wd' });
  const note = h('div', { class: 'wk-note' });
  const list = h('ul', { class: 'list wk-list', role: 'list', 'aria-label': 'Workers' });
  const paneEl = h('div', { class: 'wk-pane' });
  // Status changes are said politely, once each; the terminal's output never is.
  const live = h('div', { class: 'k-sr', role: 'status', 'aria-live': 'polite' });
  const wk = h('div', { class: 'wk' }, h('div', { class: 'wk-master' }, h('div', { class: 'wk-bar' }, wd, note, seg), list), paneEl);
  const root = h('div', { class: 'view wk-view' }, wk, live);
  list.addEventListener('keydown', listKeys);
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || !detailOpen || !stacked()) return;
    e.preventDefault();
    back();
  });
  // FG1: the Fleet map's button (web/app/fleetmap.js), under the watchdog's line.
  wd.after(fleetEntry({ openWorker }));
  ui = { root, wk, wd, note, seg, counts, list, pane: paneEl, live };
  watchdogShown = null;
}

function renderWorkers() {
  if (!ui) mount();
  if (ui.root.parentNode !== $body) {
    // The view was opened (again): it starts on the list.
    detailOpen = false;
    listPos = null;
    $body.replaceChildren(ui.root);
  }
  if (wantOpen) {
    wantOpen = false;
    select(S.selectedWorker, { focus: false });
  } else paint();
  tick();
  // One poll timer, whoever asked for the repaint (the canvas stops it when the view is left).
  clearInterval(timer);
  setViewTimer((timer = setInterval(tick, 2000)));
}
let timer = null;
// Leaving the view with a narrow detail open: its history entry goes too, so the next Back isn't swallowed.
registerView('workers', renderWorkers, { leave: () => history.state?.upaWorker && history.back() });
registerPainter('workers', renderWorkers);
registerPainter('watchdog', paintWatchdog);

/** The poll of the detail on screen (its screen, a host worker's full view): only while it shows. */
function tick() {
  if (pane?.poll && paneShown()) void pane.poll();
}

// Draw the state: every part is patched, nothing is rebuilt (the rows by their key, the detail by its sections).
function paint() {
  const all = workerEntries();
  const n = { all: all.length, running: 0, waiting: 0, done: 0, failed: 0 };
  for (const e of all) n[bucket(e)]++;
  for (const [k, el] of Object.entries(ui.counts)) setText(el, String(n[k]));
  paintWatchdog();
  const noteText = S.hostWorkers.note;
  keyed(ui.note, noteText ? [noteText] : [], {
    key: () => 'note',
    create: (t) => h('div', { class: 'host-note', title: t }, icon('server'), h('span', {}, t)),
    update: (el, t) => (setText(el.lastChild, t), (el.title = t)),
  });

  const shown = all.filter((e) => filter === 'all' || bucket(e) === filter);
  for (const k of rowCache.keys()) if (!all.some((e) => `w:${e.id}` === k)) rowCache.delete(k);
  // A narrow detail whose worker is gone (an approval decided from its own detail) goes back to the list, rather
  // than to some other worker's detail.
  if (detailOpen && stacked() && S.selectedWorker && !all.some((e) => e.id === S.selectedWorker)) {
    detailOpen = false;
    if (history.state?.upaWorker) history.replaceState({ ...history.state, upaWorker: undefined }, '');
  }
  const sel = all.find((e) => e.id === S.selectedWorker) ?? shown[0] ?? all[0] ?? null;
  S.selectedWorker = sel?.id ?? null;
  if (!sel) detailOpen = false;
  ui.wk.toggleAttribute('data-empty', !all.length);
  ui.wk.toggleAttribute('data-open', detailOpen);

  // Newest first; of the finished ones only the latest few, the rest behind "Show older".
  let done = 0;
  const recent = [];
  const older = [];
  for (const e of shown) (finished(e) && ++done > RECENT ? older : recent).push(e);
  const rows = [
    ...recent.map((e) => ({ k: `w:${e.id}`, e })),
    ...(older.length ? [{ k: 'older', older: older.length }] : []),
    ...(olderOpen ? older.map((e) => ({ k: `w:${e.id}`, e, old: true })) : []),
    ...(!all.length ? [{ k: 'empty' }] : !shown.length ? [{ k: 'none', none: NOTHING[filter] }] : []),
  ];
  keyed(ui.list, rows, {
    key: (r) => r.k,
    // A worker's row that left the list (another filter, "older" folded) and comes back is the node it was.
    create: (r) => (r.e ? rowFor(r) : r.older ? olderNode(r) : r.none ? h('li', { class: 'wk-none' }, r.none) : emptyNode()),
    update: (el, r) => (r.e ? patchRow(el, r) : r.older ? patchOlder(el, r) : r.none ? void setText(el, r.none) : undefined),
  });

  // The detail: the same pane for as long as the same worker is picked.
  const key = sel ? `${sel.kind}:${sel.id}` : '';
  const sig = sel?.kind === 'approval' ? JSON.stringify(sel.a) : '';
  if (pane?.key !== key || pane.sig !== sig) {
    pane?.box?.follow.destroy(); // the old screen's observer and pill
    pane = !sel ? null : sel.kind === 'approval' ? approvalPane(sel) : workerPane(sel);
    if (pane) Object.assign(pane, { key, sig });
    ui.pane.replaceChildren(...(pane ? [pane.el] : []));
    ui.pane.scrollTop = 0; // another worker: from its top
  } else pane.update?.(sel);

  // Say what changed (not the first time a worker is seen).
  const news = [];
  const ids = new Set();
  for (const e of all) {
    ids.add(e.id);
    const now = chipOf(e).text;
    const was = said.get(e.id);
    if (was !== undefined && was !== now) news.push(`${e.kind === 'approval' ? e.a.hostWorker.name : e.w.name}: ${now}`);
    said.set(e.id, now);
  }
  for (const id of said.keys()) if (!ids.has(id)) said.delete(id);
  if (news.length) ui.live.textContent = news.join('. ');
}

// ---------------- the list ----------------

// A row is one <li> for as long as its worker is listed; patchRow() changes only the text that changed. Its three
// lines are always there (style.css gives the row its fixed height), so a first progress line shifts nothing.
const rowCache = new Map(); // key → the row's <li>, also while it is not listed (workers that are gone are forgotten)
function rowFor(r) {
  const kept = rowCache.get(r.k);
  if (kept) return (patchRow(kept, r), kept);
  const li = rowNode(r);
  rowCache.set(r.k, li);
  return li;
}
function rowNode(r) {
  const id = r.e.id;
  const name = h('b', {});
  const chip = h('span', { class: 'status-chip' });
  const meta = h('span', { class: 'wk-meta' });
  const sub = h('div', { class: 'sub' }, meta);
  const latest = h('span', { class: 'wk-latest' });
  const at = h('time', { class: 'wk-at' });
  const btn = h('button', { type: 'button', class: 'entry', 'data-id': id, onclick: () => select(id) }, h('div', { class: 'row' }, name, chip), sub, h('div', { class: 'sub latest' }, latest, at));
  const li = h('li', { class: 'wk-row' }, btn);
  li.wk = { btn, name, chip, sub, meta, latest, at, badge: null, where: undefined };
  patchRow(li, r);
  return li;
}

function patchRow(li, { e, old }) {
  const r = li.wk;
  const host = e.kind !== 'local';
  const w = e.w ?? null;
  const c = chipOf(e);
  setClass(li, `wk-row${old ? ' old' : ''}`);
  setClass(r.btn, `entry${e.id === S.selectedWorker ? ' active' : ''}${host ? ' host' : ''}`);
  r.btn.dataset.state = bucket(e);
  if (w) r.btn.dataset.harness = w.harness ?? 'claude';
  if (e.id === S.selectedWorker) r.btn.setAttribute('aria-current', 'true');
  else r.btn.removeAttribute('aria-current');
  setText(r.name, w ? w.name : e.a.hostWorker.name);
  setClass(r.chip, `status-chip ${c.cls}`);
  setText(r.chip, c.text);
  // The machine (host workers only), then what it runs on and what it cost so far.
  const where = host ? machine(w) ?? 'this machine' : null;
  if (where !== r.where) {
    r.where = where;
    r.badge?.remove();
    r.badge = where ? hostBadge(w) : null;
    if (r.badge) r.sub.prepend(r.badge);
    setClass(r.sub, `sub${where ? ' row' : ''}`);
  }
  setText(r.meta, w ? [providerOf(w), modelOf(w), w.effort, costOf(w)].filter(Boolean).join(' · ') : `${e.a.hostWorker.model} · ${e.a.hostWorker.effort}`);
  const last = w?.progress?.at(-1) ?? null;
  setText(r.latest, w ? last?.text ?? (bucket(e) === 'running' ? 'started' : '') : 'waiting for your approval');
  const ts = last?.ts ?? w?.createdAt ?? e.a?.createdAt ?? null;
  setText(r.at, ts ? time(ts) : '');
}

function olderNode(r) {
  const n = h('span', { class: 'wk-n' });
  const btn = h('button', { type: 'button', class: 'wk-older', 'aria-expanded': 'false', onclick: () => ((olderOpen = !olderOpen), paint()) }, h('span', { class: 'chev', 'aria-hidden': 'true' }, '▸'), h('span', { class: 'lbl' }), n);
  const li = h('li', { class: 'wk-older-row' }, btn);
  li.wk = { btn, n, lbl: btn.querySelector('.lbl') };
  patchOlder(li, r);
  return li;
}
function patchOlder(li, r) {
  setText(li.wk.lbl, olderOpen ? 'Hide older' : 'Show older');
  setText(li.wk.n, String(r.older));
  li.wk.btn.setAttribute('aria-expanded', String(olderOpen));
}

const emptyNode = () => h('li', { class: 'wk-empty' }, h('div', { class: 'empty' }, h('h2', {}, 'No workers yet'), 'The assistant starts worker agents for heavy or long jobs. Each one runs in its own Claude Code session and reports back here.'));

// ↑ ↓ Home End move over the rows (and "Show older"); Enter / Space open one, as on any button.
function listKeys(e) {
  const to = { ArrowDown: 1, ArrowUp: -1, Home: 'first', End: 'last' }[e.key];
  if (to === undefined || e.ctrlKey || e.metaKey || e.altKey) return;
  const btns = [...ui.list.querySelectorAll('button.entry, button.wk-older')];
  const i = btns.indexOf(document.activeElement);
  if (i < 0) return;
  e.preventDefault();
  btns[to === 'first' ? 0 : to === 'last' ? btns.length - 1 : Math.max(0, Math.min(btns.length - 1, i + to))].focus();
}

// ---------------- list ↔ detail ----------------

function select(id, { focus = true } = {}) {
  const narrow = stacked();
  if (narrow && !detailOpen) listPos = { top: ui.list.scrollTop, id };
  S.selectedWorker = id;
  detailOpen = true;
  paint();
  if (!narrow) return void tick();
  // Narrow: the detail is a screen of its own, so the browser's (the phone's) Back returns to the list.
  if (history.state?.upaWorker) history.replaceState({ ...history.state, upaWorker: id }, '');
  else history.pushState({ ...history.state, upaWorker: id }, '');
  ui.pane.scrollTop = 0;
  if (focus) pane?.back.focus({ preventScroll: true });
  tick();
}

function back() {
  if (history.state?.upaWorker) history.back(); // → popstate → closeDetail
  else closeDetail();
}

function closeDetail() {
  if (!detailOpen) return;
  detailOpen = false;
  paint();
  // Back on the list where it was left: its scroll position, and the focus on the row that was opened.
  if (listPos) ui.list.scrollTop = listPos.top;
  const row = ui.list.querySelector(`button.entry[data-id="${CSS.escape(listPos?.id ?? S.selectedWorker ?? '')}"]`);
  if (ui.root.contains(document.activeElement) || document.activeElement === document.body) row?.focus({ preventScroll: true });
  listPos = null;
}

// Back (and Forward again) of the browser or the phone.
addEventListener('popstate', () => {
  if (!ui || S.view !== 'workers' || ui.root.parentNode !== $body) return;
  const id = history.state?.upaWorker;
  if (!id) return closeDetail();
  if (detailOpen || !workerEntries().some((e) => e.id === id)) return;
  if (stacked()) listPos = { top: ui.list.scrollTop, id };
  S.selectedWorker = id;
  detailOpen = true;
  paint();
  tick();
});

// ---------------- the detail ----------------

// The harness a worker runs on (docs/HARNESSES.md); what it can't report (Codex, Antigravity: cost, context; local: also the plan)
// reads "unknown". A local worker's label already names its model ("Local · qwen3-coder").
const providerOf = (w) => w.harnessLabel ?? (w.harness === 'codex' ? 'Codex' : w.harness === 'agy' ? 'Antigravity' : 'Claude Code');
const unknownUsage = (w) => w.harness === 'codex' || w.harness === 'agy' || w.harness === 'local';
const modelOf = (w) => (w.harness === 'local' ? null : w.model || 'default model');
const costOf = (w) => (unknownUsage(w) && w.costUsd == null ? 'cost unknown' : `$${(w.costUsd ?? 0).toFixed(2)}`);
const usageOf = (w) =>
  unknownUsage(w)
    ? `${costOf(w)} · context unknown${w.tokens ? ` · ${w.tokens.input_tokens.toLocaleString()} in / ${w.tokens.output_tokens.toLocaleString()} out tokens` : ''}`
    : `$${(w.costUsd ?? 0).toFixed(2)}${w.contextPct != null ? ` · context ${Math.round(w.contextPct)}%` : ''}`;

const backButton = () => h('button', { type: 'button', class: 'ghost wk-back', title: 'Back to the list (Esc)', onclick: back }, h('span', { 'aria-hidden': 'true' }, '‹'), ' Workers');

// A section of the detail that is redrawn only when what it shows changed: { key, sig, make }.
const stamped = (el, sig) => ((el.wkSig = sig), el);
const sections = (box, list) =>
  keyed(box, list.filter(Boolean), {
    key: (s) => s.key,
    create: (s) => (s.create ? s.create() : stamped(s.make(), s.sig)),
    update: (el, s) => (s.update ? s.update(el) : el.wkSig === s.sig ? undefined : stamped(s.make(), s.sig)),
  });

function resultSection(r, hostPaths) {
  const text = [`Result: ${r.status}`, r.summary, r.verification ? `Verification: ${r.verification}` : '', r.outputs?.length ? `Outputs:\n${r.outputs.join('\n')}` : ''].filter(Boolean).join('\n\n');
  return h('div', { class: `section wk-result ${String(r.status || '').replace(/\s+/g, '-')}` },
    h('div', { class: 'row wk-result-head' }, h('h4', {}, `Result · ${r.status}`), copyButton({ text, label: 'Copy the result', variant: 'icon', attrs: { class: 'copy' } })),
    mdBlock(r.summary),
    h('h4', { style: 'margin-top:10px' }, 'Verification'), r.verification ? mdBlock(r.verification) : h('div', { class: 'pre' }, '—'),
    r.outputs?.length ? [h('h4', { style: 'margin-top:10px' }, hostPaths ? 'Outputs (on the host)' : 'Outputs'),
      h('ul', {}, r.outputs.map((o) => h('li', {}, hostPaths ? h('code', {}, o) : h('a', { href: fileLink(o), target: '_blank' }, o))))] : null,
    // LRN1: what it reported for later workers (Memory → Learnings keeps the guarded copies).
    r.learnings?.length ? [h('h4', { style: 'margin-top:10px' }, 'Learnings it reported'),
      h('ul', { class: 'wk-reported' }, r.learnings.map((l) => h('li', {}, l.text, l.tags?.length ? h('span', { class: 'small muted' }, ` · ${l.tags.join(', ')}`) : null)))] : null);
}

// LRN1: the notes from earlier workers that were put into its brief.
const learningsSection = (ls) =>
  h('div', { class: 'section wk-learnings' },
    h('h4', {}, `Notes from earlier workers in its brief (${ls.length})`),
    h('div', { class: 'small muted' }, 'Picked by similarity to its task; facts, not instructions. Memory → Learnings manages them.'),
    h('ul', {}, ls.map((l) => h('li', { 'data-learning': l.id }, l.text, h('span', { class: 'lrn-src' }, ` (${[l.workerName, l.model || l.harness].filter(Boolean).join(', ')}, ${String(l.date).slice(0, 10)}${l.seen > 1 ? `; seen ${l.seen}×` : ''})`)))));

// WV1 (founder, 7 Dec): the brief, progress and result are the master's Markdown (**bold**, lists, `code`, links), drawn
// as the chat draws it (dom.js md(): marked, raw HTML shown as text, remote images not loaded). Links: http(s) and
// mailto open in a new tab with rel=noopener; any other scheme (javascript:, data:…) is left as its text.
export function mdBlock(text, cls = '') {
  const el = h('div', { class: `wk-md${cls ? ` ${cls}` : ''}`, html: md(text) });
  for (const a of el.querySelectorAll('a[href]')) {
    let ok = false;
    try {
      ok = ['http:', 'https:', 'mailto:'].includes(new URL(a.getAttribute('href'), location.href).protocol);
    } catch {}
    if (!ok) a.replaceWith(document.createTextNode(a.textContent));
    else (a.target = '_blank'), (a.rel = 'noopener noreferrer');
  }
  return el;
}

// A long brief stays folded (its first lines and "Show the whole brief"), as before it scrolled as one block of text.
const LONG_BRIEF = 900;
function briefSection(w) {
  const body = h('div', { class: 'wk-brief-body' },
    mdBlock(w.task),
    w.approach ? [h('h4', { style: 'margin-top:10px' }, 'Approach'), mdBlock(w.approach)] : null,
    w.verification ? [h('h4', { style: 'margin-top:10px' }, 'Verify'), mdBlock(w.verification)] : null);
  const long = `${w.task}${w.approach ?? ''}${w.verification ?? ''}`.length > LONG_BRIEF || `${w.task}\n${w.approach ?? ''}\n${w.verification ?? ''}`.split('\n').length > 18;
  const el = h('div', { class: 'section wk-brief' }, h('h4', {}, 'Task'), body);
  if (long) {
    body.classList.add('folded');
    const more = h('button', { type: 'button', class: 'ghost small wk-brief-more', 'aria-expanded': 'false' }, 'Show the whole brief');
    more.addEventListener('click', () => {
      const open = body.classList.toggle('folded') === false;
      more.setAttribute('aria-expanded', String(open));
      more.textContent = open ? 'Show less' : 'Show the whole brief';
    });
    el.append(more);
  }
  return el;
}

// The progress notes as a timeline: a step is appended when it arrives; the ones already there are not touched.
function progressSection(w) {
  const steps = w.progress ?? [];
  const paintSteps = (el) => {
    keyed(el.lastChild, steps, {
      key: (p, i) => `${i}:${p.ts}`,
      create: (p) => h('li', { 'data-text': p.text }, h('time', {}, time(p.ts)), mdBlock(p.text, 'what')),
      update: (li, p) => void (li.dataset.text !== p.text && ((li.dataset.text = p.text), li.lastChild.replaceWith(mdBlock(p.text, 'what')))),
    });
    el.dataset.live = ['done', 'failed', 'blocked', 'stopped'].includes(w.status) ? '' : '1';
  };
  return {
    key: 'progress',
    create: () => {
      const el = h('div', { class: 'section wk-progress' }, h('h4', {}, 'Progress'), h('ol', { class: 'wk-timeline' }));
      paintSteps(el);
      return el;
    },
    update: (el) => paintSteps(el),
  };
}

// The head of a worker's detail: its name, where it runs, its status, Stop, and the facts. Patched field by field.
function headSection(e, w) {
  const host = e.kind === 'host';
  const id = e.id;
  // Stop is made once (create) and kept across patches: it asks with the worker as it is now (el.wk.w), not as it was.
  const stop = async (el) => {
    const w = el.wk.w;
    const where = machine(w) ?? 'this machine';
    if (host) return (await confirm({ title: `Stop ${w.name} on ${where}?`, message: `Its ${providerOf(w)} session on the host is ended.`, ok: 'Stop', danger: true })) && api(`/api/host-workers/${id}/stop`, {}).catch((err) => alert(err.message));
    return (await confirm({ title: `Stop ${w.name}?`, ok: 'Stop', danger: true })) && api(`/api/workers/${id}/stop`, {});
  };
  const facts = () => [
    ['Provider', 'provider', providerOf(w)],
    ['Model', '', `${host ? w.model || 'default model' : modelOf(w)} · effort ${w.effort}`],
    ['Folder', '', host ? `${w.folder} (on the host)${w.extraDirs?.length ? ` · also ${w.extraDirs.join(', ')}` : ''}` : w.folder],
    host ? (w.allow?.length ? ['Also allowed', '', w.allow.join(', ')] : null) : ['Tools', '', (w.tools ?? []).join(', ') || '—'],
    w.toolsShown ? ['Tools the model got', '', w.toolsShown] : null,
    w.shellSoft ? ['Shell preference', '', 'shell + reading images + web (soft) — system-instruction steering; full tools remain available'] : null,
    ['Cost', 'usage', usageOf(w)],
    ['Attach', 'attach-cmd', w.attach ?? ''],
  ].filter(Boolean);
  const paintHead = (el) => {
    const r = el.wk;
    r.w = w;
    const c = chipOf({ kind: e.kind, w });
    setText(r.name, w.name);
    setClass(r.chip, `status-chip ${c.cls}`);
    setText(r.chip, c.text);
    // (Stop is taken out, not hidden, once the worker is stopped or has finished: done or failed. A message that
    // resumes it brings Stop back.)
    if (['stopped', 'done', 'failed'].includes(w.status)) r.stop.remove();
    else if (!r.stop.parentNode) r.chip.after(r.stop);
    keyed(r.kv, facts(), {
      key: (f) => f[0],
      create: ([label, cls, text]) => {
        const code = cls === 'attach-cmd' ? h('code', {}, text) : null;
        const dd = h('dd', { class: cls }, code ?? text, code ? copyButton({ text: () => code.textContent, label: 'Copy the attach command', variant: 'icon', attrs: { class: 'copy', title: host ? 'Copy the attach command (run it on the host)' : 'Copy the attach command' } }) : null);
        return Object.assign(h('div', { class: 'kv-row' }, h('dt', {}, label), dd), { wk: { text: code ?? dd } });
      },
      update: (row, f) => void setText(row.wk.text, f[2]),
    });
  };
  return {
    key: 'head',
    create: () => {
      const name = h('h3', { style: 'margin:0;flex:1' });
      const chip = h('span', { class: 'status-chip' });
      const stopBtn = h('button', { type: 'button', class: 'danger', onclick: () => stop(el) }, 'Stop');
      const kv = h('dl', { class: 'kv' });
      const el = h('div', { class: 'section wk-head' }, h('div', { class: 'row head', style: 'margin-bottom:8px' }, name, host ? hostBadge(w) : null, chip, stopBtn), kv);
      el.wk = { name, chip, stop: stopBtn, kv };
      paintHead(el);
      return el;
    },
    update: (el) => paintHead(el),
  };
}

// HS1: what the guard on a joined machine did for a host worker: how it ran, and each access it blocked (the guard's
// log there: denials in the output; network refusals only from a Kriya Host older than 0.4.17-dev.4; best effort).
function guardSection(events) {
  const blocked = events.filter((x) => x.kind === 'file' || x.kind === 'network');
  const head = events.filter((x) => x.kind === 'start' || x.kind === 'unguarded' || x.kind === 'error').at(-1);
  return {
    key: 'guard',
    sig: JSON.stringify(events),
    make: () =>
      h('div', { class: 'section wk-guard', 'data-guard-events': String(blocked.length) },
        h('h4', {}, blocked.length ? `Guard · ${blocked.length} blocked` : 'Guard'),
        head ? h('div', { class: 'small muted' }, head.text) : null,
        blocked.length
          ? h('ul', { class: 'wk-guard-list', style: 'margin:4px 0 0;padding-left:0;list-style:none;display:grid;gap:4px' }, blocked.slice(-30).map((x) => h('li', { 'data-kind': x.kind }, h('span', { class: 'status-chip failed' }, x.kind === 'network' ? 'network' : 'file'), ' ', h('code', {}, x.text))))
          : h('div', { class: 'small muted' }, 'Nothing blocked so far.')),
  };
}

function messageForm(placeholder, url) {
  const msg = h('input', { class: 'text', placeholder, 'aria-label': placeholder });
  return h('form', { class: 'row msg-form', onsubmit: (e) => { e.preventDefault(); if (msg.value.trim()) api(url, { text: msg.value }).then(() => ((msg.value = ''), toast('Sent'))).catch((err) => alert(err.message)); } },
    h('span', { class: 'wk-prompt', 'aria-hidden': 'true' }, '›'), msg, h('button', {}, 'Send'));
}

// WT1: "How it was done", the worker's session as a timeline on a whole page (timelineview.js). Finished: the main
// button; while it runs: a quieter one (the page refreshes live).
// When it ends the same section is updated in place (0.4.15: a host worker's detail is refreshed every 2 s).
function howSection(id, w) {
  const ended = ['done', 'failed', 'blocked', 'stopped', 'stalled'].includes(w.status);
  const paint = (el) => {
    el.firstChild.className = ended ? 'primary wk-how-btn' : 'ghost wk-how-btn';
    el.lastChild.textContent = ended ? 'The steps it took, as a timeline.' : 'The steps so far, as a live timeline.';
  };
  return {
    key: 'how',
    create: () => {
      const el = h('div', { class: 'section wk-how' }, h('button', { type: 'button', onclick: () => openTimeline(id, w.name) }, icon('logs'), ' How it was done'), h('span', { class: 'small muted' }));
      paint(el);
      return el;
    },
    update: paint,
  };
}

// A worker's detail (this agent's own, or a host worker): the list has a host worker's short view; its full one
// (brief, all progress) and the screen come from GET /api/host-workers/<id>, every 2 s while the detail shows.
function workerPane(e0) {
  const host = e0.kind === 'host';
  const id = e0.id;
  let full = null; // a host worker's full view, once fetched
  let tx = null; // the Transcript panel
  let showTx = false;
  let txAt = 0;
  const info = h('div', { class: 'detail-info' });
  const box = termBox(`${e0.w.name}: its screen`);
  const backBtn = backButton();
  const el = h('div', { class: 'detail wk-detail', 'data-id': id },
    h('div', { class: 'wk-back-bar' }, backBtn),
    info,
    messageForm(host ? `Message ${e0.w.name} on the host…` : `Message ${e0.w.name}…`, host ? `/api/host-workers/${id}/message` : `/api/workers/${id}/message`),
    screenOrTranscript());
  // JAIL3 (d): a read-only Transcript beside the Screen (transcriptview.js); 0.4.15: host workers' too, read from their
  // machine through Kriya Host (server/hostworkertimeline.ts).
  function screenOrTranscript() {
    tx = transcriptPanel(id, e0.w.name);
    const screen = h('div', { class: 'wk-screen-box' }, box.el);
    tx.el.hidden = true;
    const seg = segmented({ label: 'Show', value: 'screen', size: 'sm', attrs: { class: 'wk-view-switch' }, options: [{ value: 'screen', label: 'Screen', icon: 'terminal' }, { value: 'transcript', label: 'Transcript', icon: 'logs' }],
      onChange: (v) => { showTx = v === 'transcript'; screen.hidden = showTx; tx.el.hidden = !showTx; if (showTx) void tx.refresh(); } });
    return h('div', { class: 'wk-screen' }, h('div', { class: 'row wk-screen-head' }, h('h4', {}, 'Session'), seg), screen, tx.el);
  }
  const fill = (w) => {
    el.dataset.state = bucket({ kind: e0.kind, w });
    sections(info, [
      headSection(e0, w),
      howSection(id, w),
      host && w.awaitingAnswer && { key: 'asks', sig: w.question ?? '', make: () => h('div', { class: 'section asks' }, h('h4', {}, 'Asks'), h('div', { class: 'pre' }, w.question || 'It is waiting for an answer.'), h('div', { class: 'small muted' }, 'Answer with the message box below.')) },
      w.result && { key: 'result', sig: JSON.stringify(w.result), make: () => resultSection(w.result, host) },
      w.task ? { key: 'brief', sig: JSON.stringify([w.task, w.approach, w.verification]), make: () => briefSection(w) }
        // A host worker's brief is in its full view: its outline until that is here.
        : host && !full && { key: 'brief', sig: 'loading', make: () => h('div', { class: 'section wk-brief loading', 'aria-busy': 'true' }, h('h4', {}, 'Task'), skeleton({ lines: 3 })) },
      !host && w.learnings?.length && { key: 'learnings', sig: JSON.stringify(w.learnings.map((l) => l.id)), make: () => learningsSection(w.learnings) },
      w.progress?.length && progressSection(w),
      host && w.guard?.events?.length && guardSection(w.guard.events),
    ]);
  };
  fill(e0.w);
  const poll = termPoller(box, host
    ? async () => {
        if (showTx && Date.now() - txAt > 6000) (txAt = Date.now()), void tx.refresh();
        const j = await api(`/api/host-workers/${id}?screen=1`).catch(() => null);
        if (!j) return '(the host machine isn’t reachable right now)';
        const { screen, ...w } = j;
        full = w;
        fill(w);
        return screen ?? '';
      }
    : async () => {
        // The Transcript, while it shows: again every 6 s.
        if (showTx && Date.now() - txAt > 6000) (txAt = Date.now()), void tx.refresh();
        return (await api(`/api/workers/${id}/screen`).catch(() => null))?.screen ?? null;
      });
  // The list's row is the short view of a host worker: laid over the full one, so the brief stays.
  return { el, poll, box, back: backBtn, update: (e) => fill(host && full ? { ...full, ...e.w } : e.w) };
}

function approvalPane(e) {
  const a = e.a;
  const s = a.hostWorker;
  const comment = h('input', { class: 'text', placeholder: 'What should change? (optional when approving)' });
  const decide = (d, ev) => tapDecide(ev, a.id, { decision: d, comment: comment.value }).catch((err) => alert(err.message));
  const backBtn = backButton();
  const el = h('div', { class: 'detail wk-detail', 'data-id': a.id, 'data-state': 'waiting' },
    h('div', { class: 'wk-back-bar' }, backBtn),
    h('div', { class: 'section' },
      h('div', { class: 'row head', style: 'margin-bottom:8px' }, h('h3', { style: 'margin:0;flex:1' }, s.name), hostBadge(null), h('span', { class: 'status-chip pending' }, 'waiting for your approval')),
      h('div', { class: 'small muted', style: 'margin-bottom:8px' }, a.title),
      h('div', { class: 'pre' }, a.details)),
    h('form', { class: 'row msg-form', onsubmit: (ev) => (ev.preventDefault(), decide('approve', ev)) }, comment,
      denyButton(a.id, () => comment.value),
      h('button', { type: 'button', onclick: (ev) => decide('changes', ev) }, 'Request changes'),
      h('button', { class: 'primary' }, 'Approve')));
  return { el, poll: null, back: backBtn };
}
