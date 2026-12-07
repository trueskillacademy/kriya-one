// WT1 (founder, 7 Dec): "How it was done". A worker's session as a high-level timeline on a whole canvas page, opened
// from ⋯ → Workers → a worker → How it was done: worker started, read this file, wrote this file, ran the server, took
// a screenshot… top to bottom. The server summarises the session (server/workertimeline.ts, GET
// /api/workers/<id>/timeline, redacted); this page draws it: a summary header, the start, phases from the worker's
// progress notes, one compact row per step with an icon per kind (denied red, failed amber, with the reason), the
// pauses, each row expandable to its items and details, a "Show only" filter, the end. While the worker runs it
// refreshes every 5 s. "Copy as text" (next to Refresh) copies the route's `text` — the compact form the master's
// verbs read (timelineText) — with the kit's copyButton: the clipboard, a select-all textarea when that fails.
import { icon } from '/ui/icons.js';
import { copyButton, segmented } from '/ui/kit/kit.js';
import { keyed } from '/ui/kit/live.js';
import { panelFetch } from '/ui/panelauth.js';
import { api } from '/ui/app/api.js';
import { registerView, setView, setViewTimer } from '/ui/app/canvas.js';
import { $body, h } from '/ui/app/dom.js';
import { S } from '/ui/app/state.js';

// Lucide icons (lucide.dev, ISC; THIRD_PARTY_LICENSES.md) that web/icons.js doesn't have, for this page's kinds.
const MORE = {
  'file-text': '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  pencil: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  camera: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
  ban: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
  flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" x2="4" y1="22" y2="15"/>',
  package: '<path d="M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z"/><path d="M12 22V12"/><path d="m3.3 7 7.703 4.734a2 2 0 0 0 1.994 0L20.7 7"/>',
  'git-commit': '<circle cx="12" cy="12" r="3"/><line x1="3" x2="9" y1="12" y2="12"/><line x1="15" x2="21" y1="12" y2="12"/>',
  'list-checks': '<path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/>',
  'flask-conical': '<path d="M14 2v6a2 2 0 0 0 .245.96l5.51 10.08A2 2 0 0 1 18 22H6a2 2 0 0 1-1.755-2.96l5.51-10.08A2 2 0 0 0 10 8V2"/><path d="M6.453 15h11.094"/><path d="M8.5 2h7"/>',
  'circle-help': '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
};
const ico = (name) => {
  if (!MORE[name]) return icon(name);
  const t = document.createElement('template');
  t.innerHTML = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${MORE[name]}</svg>`;
  return t.content.firstChild;
};

// The icon and the word (for screen readers and the high-contrast themes) of each kind of step.
const KINDS = {
  look: ['file-text', 'read'], write: ['pencil', 'wrote'], edit: ['pencil', 'edited'], run: ['terminal', 'ran'], install: ['package', 'installed'],
  server: ['server', 'server'], test: ['flask-conical', 'tests'], check: ['check', 'checked'], git: ['git-commit', 'git'], stop: ['circle-stop', 'stopped'],
  wait: ['clock', 'waited'], network: ['globe', 'network'], browser: ['panel-top', 'browser'], screenshot: ['camera', 'screenshot'], plan: ['list-checks', 'plan'],
  agent: ['bot', 'helper'], tool: ['wrench', 'tool'], message: ['message-square', 'message'], ask: ['circle-help', 'asked'], approval: ['shield-check', 'approval'], finish: ['flag', 'reported'],
};
const FILTERS = [['all', 'All'], ['files', 'Files'], ['commands', 'Commands'], ['browser', 'Browser'], ['problems', 'Problems']];
const LIVE = new Set(['running', 'starting', 'idle', 'queued', 'waiting']);
const ENDED = new Set(['done', 'failed', 'blocked', 'stopped', 'stalled']);

const clock = (ts) => (ts ? new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '');
const pause = (s) => (s < 3600 ? `${Math.max(1, Math.round(s / 60))} min` : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`);
const took = (s) => {
  if (s == null) return 'unknown';
  const t = Math.round(s);
  if (t < 60) return `${t} s`;
  const m = Math.floor(t / 60);
  return m < 60 ? `${m} min${t % 60 ? ` ${t % 60} s` : ''}` : `${Math.floor(m / 60)} h ${m % 60} min`;
};
const num = (n) => Number(n ?? 0).toLocaleString();

let ui = null; // { root, … } of the worker shown
const shots = new Map(); // `${id}/${name}` → object URL (fetched once)
// Its styles (and the Workers view's button), once, when the panel loads this module.
document.head.append(h('link', { rel: 'stylesheet', href: '/ui/timeline.css' }));

/** Open "How it was done" for one of this agent's workers (the Workers view's button). */
export function openTimeline(id, name = '') {
  S.timelineWorker = { id, name };
  setView('timeline');
}

function mount(id, name) {
  let only = 'all';
  let text = ''; // the last fetch's compact text (the master's timelineText in the route's JSON): what "Copy as text" copies
  const open = new Set(); // rows the reader expanded (kept across refreshes)
  const back = h('button', { type: 'button', class: 'ghost tl-back', title: 'Back to the worker', onclick: () => import('/ui/app/workers.js').then((m) => m.openWorker(id)) }, h('span', { 'aria-hidden': 'true' }, '‹'), ' Workers');
  const title = h('h2', { class: 'tl-title' }, 'How it was done');
  const who = h('span', { class: 'tl-who' }, name);
  const chip = h('span', { class: 'status-chip' });
  const live = h('span', { class: 'tl-live small muted', hidden: true }, 'Live · refreshes every 5 s');
  // The kit's copy button: the clipboard API, a select-all textarea when that fails, "Copied" for 2 s.
  const copyBtn = copyButton({ text: () => text, label: 'Copy as text', ms: 2000, attrs: { title: 'Copy the timeline as plain text, as the master reads it' } });
  copyBtn.disabled = true; // until the first fetch brings the text
  const refreshBtn = h('button', { type: 'button', class: 'ghost small', onclick: () => refresh() }, 'Refresh');
  const start = h('section', { class: 'tl-card tl-start', 'aria-label': 'Start' });
  const sum = h('ul', { class: 'tl-sum', 'aria-label': 'Summary', role: 'list' });
  const seg = segmented({ label: 'Show only', value: only, size: 'sm', attrs: { class: 'tl-filter' }, options: FILTERS.map(([value, label]) => ({ value, label })), onChange: (v) => ((only = v), applyFilter()) });
  const list = h('ol', { class: 'tl', 'aria-label': `${name}: how it was done` });
  const note = h('p', { class: 'small muted tl-note', hidden: true });
  const end = h('section', { class: 'tl-card tl-end', 'aria-label': 'End' });
  const status = h('div', { class: 'k-sr', role: 'status', 'aria-live': 'polite' });
  const root = h('div', { class: 'view tl-view', 'data-worker': id },
    h('header', { class: 'tl-top' }, back, h('div', { class: 'tl-head' }, title, h('div', { class: 'tl-sub' }, who, chip, live)), copyBtn, refreshBtn),
    start, sum,
    h('div', { class: 'tl-bar' }, h('span', { class: 'small muted' }, 'Show only'), seg),
    note, list, end, status);

  function applyFilter() {
    root.dataset.only = only;
    for (const li of list.children) {
      if (li.classList.contains('tl-phase')) continue;
      const show = only === 'all' ? true : only === 'problems' ? li.dataset.status === 'denied' || li.dataset.status === 'failed' || li.dataset.retried === '1' : li.dataset.cat === only;
      li.hidden = !show || (li.classList.contains('tl-gap') && only !== 'all');
    }
    // A phase with nothing shown under it folds away too.
    let ph = null;
    let any = false;
    const close = () => ph && (ph.hidden = !any);
    for (const li of list.children) {
      if (li.classList.contains('tl-phase')) (close(), (ph = li), (any = false));
      else if (!li.hidden && !li.classList.contains('tl-gap')) any = true;
    }
    close();
  }

  const shotImg = (shot) => {
    const img = h('img', { class: 'tl-shot', alt: 'The screenshot it took', loading: 'lazy', width: '240', height: '150' });
    const k = `${id}/${shot}`;
    const set = (u) => ((img.src = u), img.addEventListener('click', () => window.open(u, '_blank', 'noopener')));
    if (shots.has(k)) set(shots.get(k));
    else
      panelFetch(`/api/workers/${encodeURIComponent(id)}/shot/${encodeURIComponent(shot)}`)
        .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
        .then((b) => (shots.set(k, URL.createObjectURL(b)), set(shots.get(k))))
        .catch(() => img.remove());
    return img;
  };

  const detailOf = (d) => !d ? [] : [
    d.description ? h('div', { class: 'tl-d' }, h('span', { class: 'tl-dk' }, 'Why'), h('span', {}, d.description)) : null,
    d.command ? h('div', { class: 'tl-d' }, h('span', { class: 'tl-dk' }, 'Command'), h('pre', { class: 'tl-pre' }, d.command)) : null,
    d.path ? h('div', { class: 'tl-d' }, h('span', { class: 'tl-dk' }, 'File'), h('code', { class: 'tl-path' }, d.path)) : null,
    d.url ? h('div', { class: 'tl-d' }, h('span', { class: 'tl-dk' }, 'Address'), h('code', { class: 'tl-path' }, d.url)) : null,
    d.excerpt ? h('div', { class: 'tl-d' }, h('span', { class: 'tl-dk' }, 'Result'), h('pre', { class: 'tl-pre tl-excerpt' }, d.excerpt)) : null,
  ];
  const badge = (st) => (st === 'denied' ? h('span', { class: 'tl-badge', 'data-status': 'denied' }, ico('ban'), 'denied') : st === 'failed' ? h('span', { class: 'tl-badge', 'data-status': 'failed' }, icon('triangle-alert'), 'failed') : st === 'running' ? h('span', { class: 'tl-badge', 'data-status': 'running' }, icon('loader-circle'), 'running') : null);

  function row(s) {
    const [ic, word] = KINDS[s.kind] ?? ['wrench', s.kind];
    const items = s.items?.length ? h('ol', { class: 'tl-items' }, s.items.map((it) =>
      h('li', { 'data-status': it.status }, h('span', { class: 'tl-time' }, clock(it.ts)), h('div', {}, h('span', { class: 'tl-ilabel' }, it.label, ' ', badge(it.status)), it.reason ? h('div', { class: 'tl-why' }, it.reason) : null, ...detailOf(it.detail))))) : null;
    const more = [items, ...detailOf(s.detail)].filter(Boolean);
    const head = h('span', { class: 'tl-label' }, s.label);
    const extra = [
      badge(s.status),
      s.retried ? h('span', { class: 'tl-badge', 'data-status': 'retried' }, `${s.retried.count} failed ${s.retried.count === 1 ? 'try' : 'tries'} first`) : null,
    ];
    const body = more.length
      ? h('details', { ontoggle: (e) => (e.currentTarget.open ? open.add(s.n) : open.delete(s.n)) }, h('summary', {}, head, ...extra), h('div', { class: 'tl-more' }, s.retried ? h('div', { class: 'tl-why' }, `First try: ${s.retried.reason}`) : null, ...more))
      : h('div', { class: 'tl-plain' }, head, ...extra);
    if (more.length && open.has(s.n)) body.open = true;
    return h('li', { class: 'tl-row', 'data-kind': s.kind, 'data-cat': s.cat, 'data-status': s.status, 'data-retried': s.retried ? '1' : null, 'data-n': String(s.n) },
      h('time', { class: 'tl-time', datetime: s.ts ?? '' }, clock(s.ts)),
      h('span', { class: 'tl-dot', title: word }, ico(s.status === 'denied' ? 'ban' : s.status === 'failed' ? 'triangle-alert' : ic), h('span', { class: 'k-sr' }, `${word}${s.status === 'ok' ? '' : `, ${s.status}`}: `)),
      h('div', { class: 'tl-main' }, body, s.reason ? h('div', { class: 'tl-why' }, s.reason) : null, s.shot ? shotImg(s.shot) : null));
  }

  async function refresh() {
    let t;
    try {
      t = await api(`/api/workers/${encodeURIComponent(id)}/timeline`);
    } catch (err) {
      note.hidden = false;
      note.textContent = `Couldn’t read its session: ${err.message}`;
      return;
    }
    if (S.view !== 'timeline' || ui?.root !== root) return;
    text = t.text ?? '';
    copyBtn.disabled = !text;
    who.textContent = t.title;
    chip.className = `status-chip ${t.status}`;
    chip.textContent = t.status;
    const running = !ENDED.has(t.status) && (LIVE.has(t.status) || !t.result);
    live.hidden = !running;
    root.dataset.status = t.status;
    start.replaceChildren(
      h('div', { class: 'tl-card-head' }, ico('flag'), h('strong', {}, 'Worker started'), h('time', { class: 'tl-when', datetime: t.first ?? '' }, t.first ? new Date(t.first).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '')),
      h('div', { class: 'tl-task' }, t.task.split('\n')[0]),
      h('div', { class: 'small muted' }, t.engine));
    const c = t.counts;
    const chips = [
      ['files', `${num(c.filesRead)} files read`], ['files', `${num(c.filesWritten)} written`], ['commands', `${num(c.commands)} commands`], ['browser', `${num(c.pages)} ${c.pages === 1 ? 'page' : 'pages'}`],
      ['browser', `${num(c.screenshots)} ${c.screenshots === 1 ? 'screenshot' : 'screenshots'}`], ['denied', `${num(c.denied)} denied`], ['failed', `${num(c.failed)} failed`], ['time', `took ${took(t.durationS)}${running ? ' so far' : ''}`],
    ];
    sum.replaceChildren(...chips.map(([k, text]) => h('li', { 'data-k': k, 'data-zero': /^0 /.test(text) ? '1' : null }, text)));
    note.hidden = !t.note;
    note.textContent = t.note ?? '';
    // Rows, phases and the pauses between them, patched by key (a row whose content changed is redrawn).
    const entries = [];
    for (const s of t.steps) {
      if (s.kind === 'milestone') {
        entries.push({ key: `p${s.n}:${s.label}`, make: () => h('li', { class: 'tl-phase', 'data-n': String(s.n) }, h('h3', {}, s.label), h('time', { class: 'tl-time', datetime: s.ts ?? '' }, clock(s.ts))) });
        continue;
      }
      if (s.gapS >= 60) entries.push({ key: `g${s.n}:${s.gapS}`, make: () => h('li', { class: 'tl-gap', 'aria-label': `a pause of ${pause(s.gapS)}` }, `${pause(s.gapS)} later`) });
      entries.push({ key: `s${s.n}:${s.status}:${s.label}:${s.items?.length ?? 0}:${s.shot ?? ''}`, make: () => row(s) });
    }
    keyed(list, entries, { key: (e) => e.key, create: (e) => e.make() });
    applyFilter();
    const r = t.result;
    end.dataset.status = r?.status ?? 'running';
    const tokens = t.tokens ? `${num(t.tokens.input)} in / ${num(t.tokens.output)} out tokens` : null;
    const cost = t.costUsd == null ? 'cost unknown' : `$${Number(t.costUsd).toFixed(2)}`;
    end.replaceChildren(r
      ? h('div', {}, h('div', { class: 'tl-card-head' }, ico('flag'), h('strong', {}, `Finished: ${r.status}`), h('span', { class: 'status-chip ' + r.status }, r.status)),
        r.summary ? h('div', { class: 'tl-task' }, r.summary.split('\n')[0]) : null,
        h('div', { class: 'small muted' }, [`took ${took(t.durationS)}`, cost, tokens].filter(Boolean).join(' · ')))
      : h('div', {}, h('div', { class: 'tl-card-head' }, icon('loader-circle'), h('strong', {}, `Still ${t.status}`)), h('div', { class: 'small muted' }, [`${took(t.durationS)} so far`, cost, tokens].filter(Boolean).join(' · '))));
    status.textContent = `${t.steps.filter((s) => s.kind !== 'milestone').length} steps`;
    // While it runs: again every 5 s (the canvas stops the timer when the page is left).
    if (running && !ui.timer) setViewTimer((ui.timer = setInterval(() => void refresh(), 5000)));
    if (!running && ui.timer) clearInterval(ui.timer), (ui.timer = null);
  }
  return { root, id, refresh, timer: null };
}

function renderTimeline() {
  const want = S.timelineWorker;
  if (!want) return setView('workers');
  const fresh = !ui || ui.id !== want.id || ui.root.parentNode !== $body;
  if (!ui || ui.id !== want.id) ui = mount(want.id, want.name);
  if (ui.root.parentNode !== $body) $body.replaceChildren(ui.root);
  ui.timer = null; // the canvas cleared the previous view's timer
  void ui.refresh();
  if (fresh) ui.root.querySelector('.tl-back')?.focus({ preventScroll: true });
}
registerView('timeline', renderTimeline, { leave: () => ui?.timer && (clearInterval(ui.timer), (ui.timer = null)) });
