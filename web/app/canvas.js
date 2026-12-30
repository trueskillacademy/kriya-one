// The canvas pane: the item tabs and the open view's chip, the item on screen (its frame, bar and approval bar), the
// page that stays while the next one loads, and a canvas page's UPA.decide confirmed in the panel's own sheet.
// The views and review mode draw into it through registerView / registerReviewUi. Also the splitter on its left edge.
import { syncBrowserView } from '/ui/browserscroll.js';
import { greet, loadFrame, onCanvasOrigin, putBack, refocus, tellData } from '/ui/canvasframe.js';
import { icon } from '/ui/icons.js';
import { keyed, sync } from '/ui/kit/live.js';
import { openTour } from '/ui/kit/tour.js';
import { trusted } from '/ui/panelauth.js';
import { decidedView, denyBody } from '/ui/pendingapprovals.js';
import { syncPhoneKeys } from '/ui/phonekeys.js';
import { attachReview, detachReview, pointButton } from '/ui/review.js';
import { api } from '/ui/app/api.js';
import { denyButton, tapDecide } from '/ui/app/approvals.js';
import { place } from '/ui/app/canvasplace.js';
import { h, toast } from '/ui/app/dom.js';
import { micFrame } from '/ui/app/appmic.js';
import { FRAME_ALLOW, viewable } from '/ui/app/framed.js';
import { invalidate, registerPainter } from '/ui/app/render.js';
import { activeHostWorkers, activeWorkers, reviewOn, S, workersTitle } from '/ui/app/state.js';

// ---------------- canvas ----------------

const $tabs = document.getElementById('item-tabs');
const $body = document.getElementById('canvas-body');
export let frame = null; // { itemId, el, url }: the page on screen (others read it; only this module sets it)
let viewTimer = null;
/** A view's poll (the workers' screen, the terminal): stopped at the next canvas render. */
export const setViewTimer = (t) => (viewTimer = t);

// The views (workers.js, tools.js, memory.js, terminal.js, devterm.js) register their painter here, and review mode
// (review-mode.js) its controls: they import this module, not the other way round.
const viewPainters = {};
const viewLeaves = {};
let viewShown = null; // the view the last render drew (null: an item or the empty canvas)
/** `leave`: run once when the canvas stops showing this view (another view, an item, review mode). */
export function registerView(id, paint, { leave } = {}) {
  viewPainters[id] = paint;
  if (leave) viewLeaves[id] = leave;
}
let reviewUi = null; // { setMode(on), ctl(item), approvalBar(item), empty() }
export function registerReviewUi(ui) {
  reviewUi = ui;
}
// CV1: the ⋯ menu at the end of an item bar (web/app/deletes.js registers it: Close, Delete…, Recently deleted).
let itemMenu = null;
export function registerItemMenu(fn) {
  itemMenu = fn;
}
// PUB1: per-app item bar action, docked panel, and extra ⋯ menu entries (web/app/publish.js registers them).
let itemActions = null;
export function registerItemActions(fn) {
  itemActions = fn;
}
// CV2: lifecycle pill in .item-bar and canvas switcher drawer updates (web/app/lifecycle.js registers them).
let itemLifecycle = null;
export function registerItemLifecycle(fn) {
  itemLifecycle = fn;
}
let tabsUpdate = null;
export function registerTabsUpdate(fn) {
  tabsUpdate = fn;
}
let itemPanel = null;
export function registerItemPanel(fn) {
  itemPanel = fn;
}
const extraMenuFns = [];
export function registerItemMenuExtra(fn) {
  extraMenuFns.push(fn);
}
export function itemMenuExtras(item) {
  return extraMenuFns.flatMap((fn) => fn(item) ?? []);
}

export function focusItem(id) {
  S.view = null;
  S.canvas.focus = id;
  api(`/api/canvas/${id}/focus`, {}).catch(() => {});
  renderCanvas();
  invalidate('workerStrip');
}

export function setView(v) {
  // A view (workers, tools …) replaces the item, so it ends review mode.
  if (v && reviewOn()) void reviewUi.setMode(false);
  S.view = v;
  renderCanvas();
  invalidate('workerStrip');
}

// The views live in the ⋯ menu at the end of the tab row (web/launchpad.js); the open one shows as a chip in the row.
const VIEWS = [
  { id: 'workers', icon: 'bot', label: 'Workers' },
  { id: 'tools', icon: 'wrench', label: 'Tools' },
  { id: 'memory', icon: 'database', label: 'Memory' },
  // The assistant's own session, read only (web/app/terminal.js). Called "Terminal" before 0.4.17.
  { id: 'console', icon: 'eye', label: 'Agent console' },
  // DEVTERM (0.4.17): a real shell in Kriya One without the command jail, the owner's (web/app/devterm.js,
  // server/devterm.ts); in the menu only when the server says this viewer may open it (Settings switch on).
  { id: 'devterm', icon: 'terminal', label: 'Terminal', only: () => !!S.devterm?.available },
  // CV1: deleted canvas items and files, kept 7 days with Restore (web/app/deletes.js).
  { id: 'trash', icon: 'trash-2', label: 'Recently deleted' },
];
// A colleague the owner shared this assistant with (staff accounts) gets chat and canvas only: no views.
export const viewItems = () => (S.viewer?.role === 'shared' ? [] : VIEWS).filter((v) => !v.only || v.only()).map(({ only: _o, ...v }) => ({
  ...v,
  active: S.view === v.id,
  ...(v.id === 'workers' ? { badge: activeWorkers(), badgeTitle: workersTitle(), tag: activeHostWorkers() ? `${activeHostWorkers()} host` : null } : { badge: 0 }),
  run: () => (setView(v.id), place.reveal('canvas')),
})).concat(S.mode === 'one' ? [{ id: 'one-settings', icon: 'settings', label: 'Kriya One settings', active: false, badge: 0, run: () => (location.href = '/setup') }] : []);
const $viewChip = document.getElementById('view-chip');

// A tool item has one live version (its state changes in place): no version picker or number for it.
export const hasVersions = (it) => it.kind !== 'tool' && it.versions.length > 1;

// A tab is one node for as long as its item is on the canvas: the row is patched (web/kit/live.js), not rebuilt, so
// it doesn't flicker when an item's title, version or approval changes, it keeps its sideways scroll, and a tab that
// has the focus keeps it. (A tab's handlers only need the item's id, which is its key.)
const lcTitle = (it) => {
  const lc = it.lifecycle === 'temporary' ? 'Temporary' : it.lifecycle === 'permanent' ? 'Permanent' : 'Undecided';
  return `${it.title} (${lc})`;
};

const tabNode = (it) =>
  h('button', { class: !S.view && S.canvas.focus === it.id ? 'active' : '', onclick: () => focusItem(it.id), title: lcTitle(it) },
    it.approval?.status === 'pending' ? h('span', { class: 'pending', title: 'waiting for your approval' }) : null,
    h('span', { class: 'lc-dot', 'data-lifecycle': it.lifecycle || 'undecided', 'aria-hidden': 'true' }),
    h('span', { class: 't' }, it.title),
    hasVersions(it) ? h('span', { class: 'v' }, `v${it.current}`) : null,
    h('span', { class: 'x', title: `Close ${it.title}`, onclick: (e) => (e.stopPropagation(), api(`/api/canvas/${it.id}/close`, {})) }, '×'),
  );

function renderTabs() {
  keyed($tabs, S.canvas.items, { key: (it) => it.id, create: tabNode, update: (el, it) => patchTab(el, tabNode(it)) });
  // Keep the open tab in view when the row scrolls.
  const on = $tabs.querySelector('.active');
  if (on && (on.offsetLeft < $tabs.scrollLeft || on.offsetLeft + on.offsetWidth > $tabs.scrollLeft + $tabs.clientWidth)) $tabs.scrollLeft = on.offsetLeft - ($tabs.clientWidth - on.offsetWidth) / 2;
  // FG1: the Fleet map is a screen of the Workers view: its chip is Workers'.
  const v = VIEWS.find((x) => x.id === (S.view === 'fleet' ? 'workers' : S.view));
  $viewChip.hidden = !v;
  const n = v?.id === 'workers' ? activeWorkers() : 0;
  keyed($viewChip, v ? [
    ['name', () => h('span', { class: 'vc-name', title: `${v.label} (from the ⋯ menu)` }, icon(v.icon), h('span', { class: 'lbl' }, v.label), n ? h('span', { class: 'badge' }, n) : null)],
    ['x', () => h('button', { type: 'button', class: 'x', title: 'Back to the canvas', 'aria-label': `Close ${v.label}, back to the canvas`, onclick: () => setView(null) }, '×')],
  ] : [], { key: (p) => p[0], create: (p) => p[1](), update: (el, p) => sync(el, p[1]()) });
  tabsUpdate?.();
}

// The × of a tab is a span with its own click: a tab whose parts came or went (the approval dot, the version) is
// redrawn inside, keeping the button; one whose parts only changed is synced part by part.
function patchTab(el, fresh) {
  if (el.isEqualNode(fresh)) return el;
  if (el.children.length !== fresh.children.length) {
    for (const a of [...el.attributes]) if (!fresh.hasAttribute(a.name)) el.removeAttribute(a.name);
    for (const a of fresh.attributes) if (el.getAttribute(a.name) !== a.value) el.setAttribute(a.name, a.value);
    el.replaceChildren(...fresh.childNodes);
    return el;
  }
  return sync(el, fresh);
}

export function renderCanvas() {
  if (reviewOn()) S.view = null;
  renderTabs();
  place.dot();
  clearInterval(viewTimer);
  viewTimer = null;
  if (viewShown !== S.view) {
    const left = viewShown;
    viewShown = S.view;
    viewLeaves[left]?.();
  }
  if (S.view) detachReview();
  if (S.view && viewPainters[S.view]) return viewPainters[S.view]();
  const item = S.canvas.items.find((i) => i.id === S.canvas.focus) ?? S.canvas.items.at(-1);
  if (!item) {
    frame = null;
    detachReview();
    return $body.replaceChildren(reviewOn() ? reviewUi.empty() : place.empty?.() ?? emptyCanvas());
  }
  renderItem(item);
}
registerPainter('canvas', renderCanvas);
registerPainter('tabs', renderTabs);

// NAT-UX4: the opening canvas is a command desk, not a prompt list: starters that put a team of agents to work, and
// the 6-slide tour of what Kriya does that a plain chat app does not (web/kit/tour.js, in a dialog).
const STARTERS = [
  { id: 'team-app', icon: 'network', label: 'Orchestrate an AI team to build & publish a live micro-app…', prompt: 'Orchestrate an AI team to build and publish a live micro-app for … — plan it, build it, check it, and show it on the canvas before publishing.' },
  { id: 'research-deck', icon: 'layers', label: 'Spin up parallel agents to research a topic and build a visual deck on the canvas…', prompt: 'Spin up parallel agents to research … and build a visual deck of what they find on the canvas.' },
  { id: 'agent-tool', icon: 'wrench', label: 'Build an agent-ready tool Kriya can operate on my behalf…', prompt: 'Build an agent-ready tool for … that I can click and that you can operate on my behalf.' },
  { id: 'coding-plan', icon: 'code-xml', label: 'Review my workspace folders and run a multi-step coding plan…', prompt: 'Review my workspace folders and run a multi-step coding plan for …: propose the plan first, then run it step by step.' },
];
const FLOW = [['mic', 'You ask once', 'by voice or text'], ['bot', 'Agents team up', 'Claude Code · Antigravity · Codex'], ['layers', 'Results land here', 'in tabs, side by side']];

function emptyCanvas() {
  const ask = (t) => place.compose(t);
  // The brand's mark (light and dark surfaces) above the desk.
  const b = S.brand ?? {};
  const mark = b.logo?.mark ?? b.logo?.markDark;
  return h('div', { class: 'empty iso desk-empty', 'data-empty-desk': '' },
    mark && h('img', { class: 'empty-mark ts-on-light', src: mark, alt: '' }),
    mark && h('img', { class: `empty-mark ts-on-dark${b.logoChip ? ' on-tile' : ''}`, src: b.logo.markDark ?? mark, alt: '' }),
    h('div', { class: 'kicker desk-kicker' }, h('span', { class: 'slashes' }, '//'), ' YOUR AI COMMAND DESK'),
    h('h2', {}, 'Command your AI team from one desk'),
    h('p', { class: 'desk-sub' }, 'Ask once. Kriya assembles the agents, runs them in parallel, and puts what they build here for you to review and approve.'),
    h('ol', { class: 'desk-flow', 'aria-label': 'How it works' }, FLOW.map(([ic, t, sub], i) =>
      h('li', {}, h('span', { class: 'desk-flow-ic', 'aria-hidden': 'true' }, icon(ic)), h('span', {}, h('b', {}, `${i + 1}. ${t}`), h('small', {}, sub))))),
    h('div', { class: 'ex desk-starters', role: 'group', 'aria-label': 'Start with' }, STARTERS.map((s) =>
      h('button', { type: 'button', 'data-starter': s.id, onclick: () => ask(s.prompt) }, h('span', { class: 'desk-st-ic', 'aria-hidden': 'true' }, icon(s.icon)), h('span', {}, s.label)))),
    h('button', { type: 'button', class: 'desk-tour', 'data-act': 'open-tour', 'aria-haspopup': 'dialog', onclick: () => openTour() },
      h('span', { class: 'desk-tour-ic', 'aria-hidden': 'true' }, icon('sparkles')),
      h('span', { class: 'desk-tour-t' }, h('b', {}, 'What Kriya excels at'), h('small', {}, 'See the 6-slide tour →'))),
  );
}

/** An installed app's page may ask for the microphone (appmic.js); a canvas page never. */
const micOf = (el, item, url) => item?.kind === 'tool' && micFrame(el, { slug: item.tool, name: () => S.tools?.find((t) => t.slug === item.tool)?.name ?? item.title, url: () => url });

function renderItem(item) {
  const review = reviewOn();
  // Review mode shows the newest version, so a new one the assistant publishes swaps in by itself.
  if (review) item = { ...item, current: item.versions.at(-1)?.n ?? item.current };
  const ver = item.versions.find((v) => v.n === item.current);
  const url = viewable(ver?.url ?? item.url);
  // A site that refuses to be framed (server/framecheck.ts): a card instead of a blank frame.
  const blocked = item.kind === 'url' ? ver?.frameBlocked ?? null : null;
  const key = blocked ? `blocked:${url}` : url;
  // Keep the iframe when only the approval or title changed, so the page doesn't reload.
  if (blocked && (!frame || frame.itemId !== item.id || frame.url !== key || !$body.contains(frame.el))) {
    dropLeaving();
    if (frame?.el && $body.contains(frame.el)) frame.el.remove();
    frame = { itemId: item.id, el: frameBlockedCard(item, url, blocked), url: key };
  } else if (place.frames?.get(item.id)?.url === key && $body.contains(place.frames.get(item.id).el)) {
    dropLeaving();
    frame = place.frames.get(item.id); // it stayed loaded behind the others
  } else if (!frame || frame.itemId !== item.id || frame.url !== key || !$body.contains(frame.el)) {
    const el = h('iframe', { class: 'frame', allow: FRAME_ALLOW, ...(item.kind === 'tool' && item.tool === 'vscode' ? { 'data-kriya-keys': 'capture' } : {}) });
    micOf(el, item, url);
    loadFrame(el, url);
    el.addEventListener('load', () => greet(el));
    place.watchFrame(el);
    if (frame && $body.contains(frame.el) && frame.el.offsetHeight && (!place.frames || frame.itemId === item.id)) coverWhileLoading(frame.el, el);
    else {
      // Nothing to cover with: the canvas background until the page is there, not a blank frame first.
      dropLeaving();
      el.classList.add('loading');
      const shown = () => el.classList.remove('loading');
      el.addEventListener('load', shown, { once: true });
      setTimeout(shown, 3000);
    }
    frame = { itemId: item.id, el, url: key };
  }
  if (place.frames) {
    place.frames.set(item.id, frame);
    for (const f of place.frames.values()) f.el.hidden = f !== frame;
  }
  const behind = (el) => !!place.frames && [...place.frames.values()].some((f) => f.el === el || f.next === el);
  // (data-item / data-approval: a kept node's handlers are bound to its item and approval, so a bar is only kept for the same ones.)
  const bar = review ? reviewUi.ctl(item) : h('div', { class: 'item-bar', 'data-item': item.id },
    h('span', { class: 'kind' }, item.kind),
    h('span', { class: 't' }, item.title),
    itemLifecycle ? itemLifecycle(item) : null,
    hasVersions(item)
      ? h('select', { name: 'version', onchange: (e) => api(`/api/canvas/${item.id}/version`, { n: Number(e.target.value) }) },
          item.versions.map((v) => h('option', { value: v.n, selected: v.n === item.current }, `v${v.n}${v.note ? ` · ${v.note}` : ''}`)))
      : null,
    pointButton(),
    item.kind === 'tool' && item.tool === 'vscode'
      ? h('button', { type: 'button', class: 'ghost small keys-exit keys-exit-frame', 'data-kriya-keys-exit': 'vscode', title: 'While focused in VS Code, all keys go to the editor. Click here or anywhere outside VS Code to use Kriya shortcuts again.', onclick: (e) => e.currentTarget.focus({ preventScroll: true }) }, 'Exit editor keys')
      : null,
    itemActions ? itemActions(item) : null,
    blocked ? null : h('button', { class: 'ghost icon-btn', title: 'Reload', 'aria-label': 'Reload', onclick: () => loadFrame(frame.el, url) }, icon('refresh-cw')),
    item.kind === 'url' ? h('button', { class: 'ghost icon-btn', title: 'Show in the live browser (when the page stays blank or breaks here)', 'aria-label': 'Show in the live browser', onclick: () => askLiveView(item, url, blocked) }, icon('monitor')) : null,
    h('a', { href: frame.el.getAttribute('src') || url, target: '_blank', class: 'open small', title: 'Open in a new tab' }, icon('external-link'), 'Open'),
    itemMenu ? itemMenu(item) : null,
  );
  const panel = !review && itemPanel ? itemPanel(item) : null;
  const children = [bar, ...(panel ? [panel] : []), frame.el];
  const a = review ? null : item.approval;
  if (review) {
    const ab = reviewUi.approvalBar(item);
    if (ab) children.push(ab);
  }
  if (a) {
    if (a.status === 'pending') {
      const comment = h('input', { placeholder: 'What should change? (optional when approving)' });
      const decide = (d, e) => tapDecide(e, a.id, { decision: d, comment: comment.value }).catch((err) => alert(err.message));
      children.push(h('div', { class: 'approval-bar', 'data-approval': a.id },
        h('span', { class: 'flag' }, icon('shield-check'), 'Approval needed'),
        h('span', { class: 'q', title: a.title }, a.title),
        a.warnings?.length ? h('span', { class: 'warn-flag', title: a.warnings.join('\n') }, '⚠') : null,
        comment,
        denyButton(a.id, () => comment.value),
        h('button', { onclick: (e) => decide('changes', e) }, 'Request changes'),
        h('button', { class: 'primary', onclick: (e) => decide('approve', e) }, 'Approve')));
    } else {
      const done = decidedView(a);
      children.push(h('div', { class: 'approval-bar decided', 'data-approval': a.id }, h('span', { class: `status-chip ${a.status}` }, done.word), ` ${a.title}`, done.said ? ` · “${done.said}”` : ''));
    }
  }
  // Replace everything but the iframe node itself, so it isn't reloaded (and the page it replaces, while it loads).
  // The item's bar and its approval bar also stay when they would be drawn the same again: an open version picker
  // doesn't close and a comment being typed isn't lost when another event repaints the canvas.
  const same = (el) => {
    if (review) return null;
    if (el.dataset?.appPublishPanel) {
      return [...$body.children].find((c) => c !== frame.el && c !== leaving && c.dataset?.appPublishPanel === el.dataset.appPublishPanel && c.dataset?.pubRev === el.dataset.pubRev) ?? null;
    }
    return [...$body.children].find((c) => c !== frame.el && c !== leaving && c.className === el.className && c.isEqualNode(el)) ?? null;
  };
  const keep = children.map((c) => (c === frame.el ? c : same(c) ?? c));
  if (keep[0] !== bar) {
    // review.js paints the Point & say button it made last: the kept bar takes the new one.
    const [was, now] = [keep[0].querySelector('.ps-toggle'), bar.querySelector('.ps-toggle')];
    const focused = was && document.activeElement === was;
    if (was && now) was.replaceWith(now);
    if (focused) now.focus({ preventScroll: true });
  }
  // Nor is a node that is drawn again as it is (review mode's approval bar) taken out: that would lose a click under way.
  for (const c of [...$body.children]) if (c !== leaving && c !== frame.next && !keep.includes(c) && !behind(c)) c.remove();
  if (!$body.contains(frame.el)) $body.append(frame.el);
  const frameIdx = keep.indexOf(frame.el);
  for (let i = frameIdx - 1; i >= 0; i--) {
    const c = keep[i];
    const next = keep[i + 1];
    if (c.parentNode !== $body || c.nextElementSibling !== next) $body.insertBefore(c, next);
  }
  for (const c of keep.slice(frameIdx + 1)) if (c.parentNode !== $body) $body.append(c);
  attachReview($body, frame, item);
  syncPhoneKeys();
  syncBrowserView();
}

/** Ask the assistant to show a URL item in its live browser (the web-browser tool) instead of the frame. */
function askLiveView(item, url, why) {
  const text = `Show ${url} ("${item.title}") in the live browser on the canvas (browser_open, then browser_show): ${why ? `it can't be framed here (${why})` : 'it stays blank or breaks in the canvas frame'}.`;
  return api(`/api/canvas/${item.id}/send`, { text }).then(() => toast('Asked the assistant to open it in the live browser'), (e) => toast(e.message));
}

/** In place of the frame for a site that refuses to be framed: what happened and the ways to open it. */
function frameBlockedCard(item, url, why) {
  return h('div', { class: 'frame frame-blocked', role: 'status' },
    h('div', { class: 'fb-card' },
      h('h3', {}, 'This site can’t show inside the canvas'),
      h('p', { class: 'muted' }, `${why}.`),
      h('p', { class: 'mono small' }, url),
      h('div', { class: 'fb-actions' },
        h('button', { class: 'primary', onclick: () => askLiveView(item, url, why) }, icon('monitor'), 'Show in the live browser'),
        h('a', { href: url, target: '_blank', rel: 'noopener', class: 'open' }, icon('external-link'), 'Open in a new tab'))));
}

// Another page (a new version, another item) loads behind the one on screen, which stays until it has: no blank frame
// in between.
let leaving = null;
let leavingT = null;
function coverWhileLoading(old, next) {
  dropLeaving();
  if (!old.offsetHeight) return;
  Object.assign(old.style, { border: '0', background: '#fff', position: 'absolute', left: `${old.offsetLeft}px`, top: `${old.offsetTop}px`, width: `${old.offsetWidth}px`, height: `${old.offsetHeight}px`, zIndex: '2', pointerEvents: 'none' });
  old.removeAttribute('class');
  old.setAttribute('aria-hidden', 'true');
  old.tabIndex = -1;
  leaving = old;
  const done = () => leaving === old && dropLeaving();
  next.addEventListener('load', () => setTimeout(done, 60), { once: true });
  leavingT = setTimeout(done, 4000);
}
function dropLeaving() {
  clearTimeout(leavingT);
  leaving?.remove();
  leaving = null;
}

// The canvas origin answered only after the frame on screen was made without it: load that page there.
onCanvasOrigin((at) => {
  if (frame && /\/_c\//.test(frame.el.getAttribute('src') ?? '') && !frame.el.src.startsWith(at)) {
    frame = null;
    place.frames?.clear();
    renderCanvas();
  }
});

// Forward state changes to the page showing that item (the bridge listens for these).
export function postToFrame(msg) {
  const f = frame?.itemId === msg.itemId ? frame : place.frames?.get(msg.itemId);
  f?.el.contentWindow?.postMessage(msg, '*');
}

/** An app's data changed: every page of it here is told (web/bridge.js); after a lost connection all of them. */
export function dataChanged(e) {
  for (const f of place.frames?.values() ?? (frame ? [frame] : [])) {
    const item = S.canvas.items.find((i) => i.id === f.itemId);
    if (e.why === 'again' || (e.itemId ? e.itemId === f.itemId : item?.kind === 'tool' && item.tool === e.tool)) tellData(f.el, e);
  }
}
// A page that can't follow them itself is loaded again behind the one that shows, then takes its place, scrolled as it was.
window.addEventListener('message', (e) => {
  if (e.data?.upa !== 'reload' || !e.data.keep) return;
  const f = [...(place.frames?.values() ?? (frame ? [frame] : []))].find((x) => x.el.contentWindow === e.source);
  if (!f || f.next || !$body.contains(f.el)) return;
  const was = f.el;
  const el = h('iframe', { class: 'frame', allow: FRAME_ALLOW });
  f.next = el;
  Object.assign(el.style, { position: 'absolute', visibility: 'hidden', left: `${f.el.offsetLeft}px`, top: `${f.el.offsetTop}px`, width: `${f.el.offsetWidth}px`, height: `${f.el.offsetHeight}px` });
  micOf(el, S.canvas.items.find((i) => i.id === f.itemId), f.url);
  loadFrame(el, f.url);
  void putBack(el, e.data.keep).then(() => {
    f.next = null;
    if (f.el !== was || !$body.contains(was) || (!place.frames && frame !== f)) return el.remove(); // something else is there by now
    const had = document.activeElement === f.el;
    el.removeAttribute('style');
    el.hidden = f.el.hidden;
    el.addEventListener('load', () => greet(el));
    place.watchFrame(el);
    f.el.remove();
    f.el = el;
    renderCanvas(); // the bar and Point & say take the new page
    if (had) el.focus({ preventScroll: true }), refocus(el, e.data.keep);
  });
  f.el.after(el);
});

// UPA.decide from the canvas page on screen (web/bridge.js): the page can't decide by itself (server/panelauth.ts).
// The panel asks in its own sheet, outside the page, and only the user's real tap there decides it; Cancel, or a
// script's click, decides nothing. One question at a time; the Approve button arms after a moment, so a tap meant for
// the page can't land on it.
let confirming = null;
const CONFIRM_ARM_MS = 600;
window.addEventListener('message', (e) => {
  const d = e.data;
  if (!d || d.upa !== 'decide' || typeof d.rid !== 'string' || !frame || e.source !== frame.el.contentWindow) return;
  const reply = (r) => e.source?.postMessage({ upa: 'decide:result', rid: d.rid, ...r }, '*');
  const item = S.canvas.items.find((i) => i.id === frame.itemId);
  const a = item?.approval;
  if (!a || a.status !== 'pending') return reply({ error: 'nothing is waiting for approval here' });
  if (d.decision !== 'approve' && d.decision !== 'changes') return reply({ error: 'decision is approve or changes' });
  if (confirming) return reply({ error: 'the panel is already asking the user' });
  void confirmDecision(item, a, d.decision, typeof d.comment === 'string' ? d.comment.slice(0, 2000) : '').then(reply);
});

function confirmDecision(item, a, decision, comment) {
  return new Promise((resolve) => {
    const done = (r) => {
      el.remove();
      confirming = null;
      resolve(r);
    };
    const yes = h('button', { type: 'button', class: 'primary', disabled: true }, decision === 'approve' ? 'Approve' : 'Request changes');
    const deny = decision === 'approve' ? h('button', { type: 'button', class: 'deny', disabled: true }, 'Deny') : null;
    const send = (button, body) => async (e) => {
      if (!trusted(e) || button.disabled) return;
      yes.disabled = true;
      if (deny) deny.disabled = true;
      try {
        const r = await place.sent(api(`/api/approvals/${a.id}`, body));
        done({ approval: { id: r.id, status: r.status, comment: r.comment ?? null } });
      } catch (err) {
        done({ error: err.message });
      }
    };
    yes.addEventListener('click', send(yes, { decision, comment: comment || null }));
    deny?.addEventListener('click', send(deny, denyBody()));
    const no = h('button', { type: 'button', class: 'cancel' }, 'Cancel');
    no.addEventListener('click', (e) => trusted(e) && done({ error: 'the user did not confirm it in the panel' }));
    const el = h('div', { id: 'decide-confirm', class: 'decide-confirm', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'decide-confirm-t' },
      h('div', { class: 'box' },
        h('div', { class: 'kind' }, icon('shield-check'), 'Approval'),
        h('div', { id: 'decide-confirm-t', class: 'title' }, a.title),
        h('div', { class: 'small' }, `The page “${item.title}” asks to ${decision === 'approve' ? 'approve this' : 'request changes'}${comment ? `: “${comment}”` : '.'}`),
        a.warnings?.length ? h('div', { class: 'warnings' }, a.warnings.map((w) => h('div', { class: 'warn' }, w))) : null,
        h('div', { class: 'small muted' }, 'Only you decide it: confirm here, in the panel.'),
        h('div', { class: 'row' }, deny, no, yes)));
    confirming = el;
    place.popups.append(el);
    setTimeout(() => ((yes.disabled = false), deny && (deny.disabled = false)), CONFIRM_ARM_MS);
  });
}

export function step(d) {
  const items = S.canvas.items;
  if (!items.length) return toast('Nothing on the canvas yet');
  const cur = S.view ? -1 : items.findIndex((i) => i.id === S.canvas.focus);
  const next = cur < 0 ? (d > 0 ? 0 : items.length - 1) : (cur + d + items.length) % items.length;
  focusItem(items[next].id);
  toast(items[next].title, 1500);
}

// A canvas page in its own origin tells the panel about input itself (web/bridge.js).
window.addEventListener('message', (e) => e.data?.upa === 'activity' && frame && e.source === frame.el.contentWindow && place.active());

// ---------------- splitter ----------------

const splitter = document.getElementById('splitter');
try {
  const w = localStorage.getItem('upa.chatW');
  if (w) document.documentElement.style.setProperty('--chat-w', w);
} catch {}
splitter?.addEventListener('pointerdown', (e) => {
  splitter.classList.add('drag');
  splitter.setPointerCapture(e.pointerId);
  // The iframe would swallow pointer events while dragging.
  if (frame) frame.el.style.pointerEvents = 'none';
  const move = (ev) => document.documentElement.style.setProperty('--chat-w', `${Math.max(320, Math.min(ev.clientX, innerWidth * 0.7))}px`);
  const up = () => {
    splitter.classList.remove('drag');
    if (frame) frame.el.style.pointerEvents = '';
    splitter.removeEventListener('pointermove', move);
    try { localStorage.setItem('upa.chatW', getComputedStyle(document.documentElement).getPropertyValue('--chat-w')); } catch {}
  };
  splitter.addEventListener('pointermove', move);
  splitter.addEventListener('pointerup', up, { once: true });
});
