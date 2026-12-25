// The ⋯ button at the end of the canvas tab row: the panel's views (workers, tools, memory, agent console, terminal) and, inside the
// upa Launchpad, the launchpad's controls too. The launchpad shows a selected agent in the whole window, so its controls
// (all agents, switch agent, restart, stop, settings, logs, open in a new tab) live here. Protocol:
// launchpad/web/lp-bridge.js. They show only after the parent window sends a hello; that origin is then the only one
// we talk to.
import { icon } from './icons.js';
import { keyCaptured } from './keycapture.js';
import { setShown } from './onscreen.js';
import { menuKeys } from './kit/kit.js';

const LP = { origin: null, agents: [], self: null };
let btn = null;
let menu = null;
let views = () => []; // app.js: [{ id, icon, label, active, badge, badgeTitle?, tag?, run }]
let toggles = () => []; // app.js: [{ id, icon, label, on, kbd?, run }], e.g. Review mode
let appItems = () => []; // Kriya One (app.js): the bar's controls moved here: [{ id, icon, label, on?, sub?, run }]

/** Accept a hello only from the parent window, and only from the origin of the first one. Exported for the tests. */
export function helloFrom(e, parent = window.parent, me = window, pinned = LP.origin) {
  if (parent === me || e.source !== parent) return null;
  const d = e.data;
  if (d?.type !== 'upa:lp-hello' || !Array.isArray(d.agents) || typeof d.self?.id !== 'string') return null;
  if (pinned && e.origin !== pinned) return null;
  // unheard (item 78): replies that agent holds for the user, a badge in "Switch to".
  const agents = d.agents.filter((a) => a && typeof a.id === 'string' && typeof a.name === 'string').map((a) => ({ id: a.id, name: a.name, status: String(a.status ?? ''), ...(Number.isInteger(a.unheard) && a.unheard > 0 ? { unheard: Math.min(a.unheard, 999) } : {}) }));
  const pending = Array.isArray(d.self.pendingRestart) ? d.self.pendingRestart.filter((x) => typeof x === 'string') : [];
  const out = { origin: e.origin, agents, self: { id: d.self.id, pendingRestart: pending } };
  // The launchpad's TV layout setting (newer launchpads): the panel follows it.
  if (typeof d.tv === 'boolean') out.tv = d.tv;
  // The TV kiosk's clicker bridge token (the launchpad got it in its own address from setup.sh).
  if (typeof d.clickerToken === 'string' && /^[\w-]{8,200}$/.test(d.clickerToken)) out.clickerToken = d.clickerToken;
  // UPA Desk (its Electron shell): the panel connects to the clicker bridge as in the TV layout.
  if (d.desk === true) out.desk = true;
  // Whether this panel is the one on screen (newer launchpads; web/onscreen.js).
  if (typeof d.self.shown === 'boolean') out.shown = d.self.shown;
  return out;
}

const send = (msg) => LP.origin && window.parent.postMessage(msg, LP.origin);
const action = (name, agent) => (closeMenu(), send({ type: 'upa:lp-action', action: name, ...(agent ? { agent } : {}) }));

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

function drawButton() {
  const pending = LP.origin ? LP.self.pendingRestart.length > 0 : false;
  if (!btn) {
    btn = h('button', { id: 'btn-more', class: 'lp-more', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: () => (menu ? closeMenu() : openMenu()) }, icon('ellipsis'), h('span', { class: 'lp-dot', hidden: true }));
    phone = matchMedia('(max-width: 800px)');
    phone.addEventListener('change', placeButton);
    placeButton();
  }
  btn.title = pending ? `Launchpad · restart to apply: ${LP.self.pendingRestart.join(', ')}` : LP.origin ? 'More: workers, tools, memory, agent console · launchpad: all agents, restart, stop, settings' : 'More: workers, tools, memory, agent console';
  btn.setAttribute('aria-label', btn.title);
  btn.querySelector('.lp-dot').hidden = !pending;
}

// On a phone the canvas tab row is hidden while the chat is shown, so the button sits in the app bar, next to the
// Chat / Canvas tabs, where it is always in reach (a view picked there shows the canvas).
let phone = null; // matchMedia, set when the button is first drawn (the tests load this module outside a browser)
function placeButton() {
  closeMenu();
  const where = phone.matches ? document.querySelector('.top') : document.querySelector('.canvas > .tabs');
  if (btn && where && btn.parentElement !== where) where.append(btn);
}

function item(ic, label, run, opts = {}) {
  const waiting = opts.unheard ? `${opts.unheard} ${opts.unheard === 1 ? 'reply' : 'replies'} waiting` : null;
  return h('button', { type: 'button', role: 'menuitem', class: opts.cls ?? null, onclick: run }, opts.dot ? h('span', { class: 'lp-status', 'data-s': opts.dot }) : icon(ic), h('span', { class: 'lp-label' }, label), waiting ? h('span', { class: 'badge lp-unheard', title: waiting, 'aria-label': waiting }, String(opts.unheard)) : null, opts.kbd ? h('kbd', {}, opts.kbd) : null);
}

function viewItem(v) {
  const run = () => (closeMenu(), v.run());
  return h('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(!!v.active), class: v.active ? 'on' : null, 'data-view': v.id, onclick: run },
    icon(v.icon), h('span', { class: 'lp-label' }, v.label), v.badge ? h('span', { class: 'badge', title: v.badgeTitle ?? `${v.badge} active` }, v.badge) : null, v.tag ? h('span', { class: 'lp-tag' }, v.tag) : null, v.active ? h('span', { class: 'lp-on' }, icon('check')) : null);
}

function toggleItem(t) {
  // An action among the modes (Companion): not a switch, with a line on what it is.
  if (t.action) return h('button', { type: 'button', role: 'menuitem', 'data-toggle': t.id, onclick: () => (closeMenu(), t.run()) }, icon(t.icon), h('span', { class: 'lp-label' }, t.label, t.sub ? h('small', {}, t.sub) : null));
  const run = () => (closeMenu(), t.run());
  return h('button', { type: 'button', role: 'menuitemcheckbox', 'aria-checked': String(!!t.on), class: t.on ? 'on' : null, 'data-toggle': t.id, onclick: run },
    icon(t.icon), h('span', { class: 'lp-label' }, t.label), t.kbd ? h('kbd', {}, t.kbd) : null, t.on ? h('span', { class: 'lp-on' }, icon('check')) : null);
}

/** A control of the app (Kriya One): a switch when it has `on`, else an action. The menu stays open for a switch and `keep`. */
function appItem(a) {
  const sw = typeof a.on === 'boolean';
  return h('button', { type: 'button', role: sw ? 'menuitemcheckbox' : 'menuitem', ...(sw ? { 'aria-checked': String(a.on) } : {}), title: a.sub ?? null, 'data-app': a.id, onclick: () => (sw || a.keep ? (a.run(), openMenu(a.id)) : (closeMenu(), a.run())) },
    icon(a.icon), h('span', { class: 'lp-label' }, a.label), a.on ? h('span', { class: 'lp-on' }, icon('check')) : null);
}

function launchpadItems() {
  const me = LP.agents.find((a) => a.id === LP.self.id);
  const others = LP.agents.filter((a) => a.id !== LP.self.id);
  const n = (a) => LP.agents.indexOf(a);
  return [
    h('hr'),
    item('layout-grid', 'All agents', () => action('home'), { kbd: 'Alt 0' }),
    others.length ? h('div', { class: 'lp-h' }, 'Switch to') : null,
    others.map((a) => item(null, a.name, () => action('switch', a.id), { dot: a.status || 'stopped', kbd: n(a) < 9 ? `Alt ${n(a) + 1}` : null, unheard: a.unheard })),
    h('hr'),
    h('div', { class: 'lp-h' }, me?.name ?? LP.self.id),
    item('refresh-cw', 'Restart', () => action('restart')),
    item('power', 'Stop', () => action('stop'), { cls: 'danger' }),
    item('settings', 'Settings', () => action('settings')),
    item('logs', 'Logs', () => action('logs')),
    item('external-link', 'Open in new tab', () => action('open')),
  ];
}

const pendingItem = (pending) => h('button', { type: 'button', role: 'menuitem', class: 'lp-pending', title: `Changed: ${pending.join(', ')}`, onclick: () => action('restart') }, h('span', { class: 'lp-label' }, h('b', {}, 'Restart to apply'), h('small', {}, pending.join(', '))));

function buildMenu() {
  return h(
    'div',
    { class: 'lp-menu', role: 'menu', 'aria-label': LP.origin ? 'More and launchpad' : 'More' },
    LP.origin && LP.self.pendingRestart.length ? pendingItem(LP.self.pendingRestart) : null,
    h('div', { class: 'lp-h' }, 'Views'),
    views().map(viewItem),
    toggles().length ? [h('hr'), toggles().map(toggleItem)] : null,
    appItems().length ? [h('hr'), h('div', { class: 'lp-h' }, 'App'), appItems().map(appItem)] : null,
    LP.origin ? launchpadItems() : null,
  );
}

function openMenu(focusApp = null) {
  closeMenu();
  menu = buildMenu();
  document.body.append(menu);
  // Below the button, or above it when that has more room.
  const r = btn.getBoundingClientRect();
  const below = innerHeight - r.bottom - 12;
  const above = r.top - 12;
  const up = menu.offsetHeight > below && above > below;
  menu.style.right = `${Math.max(8, innerWidth - r.right)}px`;
  if (up) menu.style.bottom = `${innerHeight - r.top + 4}px`;
  else menu.style.top = `${r.bottom + 4}px`;
  menu.style.maxHeight = `${up ? above : below}px`;
  btn.setAttribute('aria-expanded', 'true');
  btn.classList.add('active');
  ((focusApp && menu.querySelector(`[data-app="${focusApp}"]`)) ?? menu.querySelector('[aria-checked="true"]') ?? menu.querySelector('button'))?.focus();
}

function closeMenu() {
  if (!menu) return;
  menu.remove();
  menu = null;
  btn?.setAttribute('aria-expanded', 'false');
  btn?.classList.remove('active');
}

/** The kit's menu keys (web/kit/kit.js): ↑ ↓ Home End, a letter jumps to an item, Esc closes (focus back on ⋯), Tab closes. */
function onMenuKey(e) {
  if (!menu) return;
  menuKeys(menu, e, (refocus) => (closeMenu(), refocus && btn.focus()));
}

/** Launchpad shortcuts pressed while this panel has the focus: Ctrl/⌘ K, Alt 0…9, Alt N. */
const isLaunchpadKey = (e) => ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') || (e.altKey && !e.ctrlKey && !e.metaKey && (/^Digit\d$/.test(e.code) || e.code === 'KeyN'));

/**
 * Draw the ⋯ button; `viewItems()` lists the panel's views for the menu, `toggleItems()` its on/off modes,
 * `appControls()` (Kriya One) the bar's controls kept here: restart, spoken replies, beeps, theme. Embedded, also
 * speak the launchpad protocol.
 */
export function initLaunchpad(viewItems, toggleItems = () => [], appControls = () => []) {
  views = viewItems;
  toggles = toggleItems;
  appItems = appControls;
  drawButton();
  window.addEventListener('keydown', (e) => menu && onMenuKey(e), true);
  document.addEventListener('pointerdown', (e) => menu && !menu.contains(e.target) && !btn.contains(e.target) && closeMenu(), true);
  addEventListener('resize', closeMenu);
  addEventListener('blur', closeMenu);
  if (window.parent === window) return;
  window.addEventListener('message', (e) => {
    const hello = helloFrom(e);
    if (!hello) return;
    Object.assign(LP, hello);
    if ('tv' in hello) window.dispatchEvent(new CustomEvent('upa:tv', { detail: hello.tv }));
    if (hello.clickerToken) window.dispatchEvent(new CustomEvent('upa:clicker-token', { detail: hello.clickerToken }));
    if (hello.desk) window.dispatchEvent(new CustomEvent('upa:desk'));
    if ('shown' in hello) setShown(hello.shown);
    drawButton();
    if (menu) openMenu(); // redraw with the new state
  });
  window.addEventListener(
    'keydown',
    (e) => {
      if (!LP.origin || !isLaunchpadKey(e) || keyCaptured(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      closeMenu();
      send({ type: 'upa:lp-key', key: e.key, code: e.code, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, shiftKey: e.shiftKey });
    },
    true,
  );
  // Tell the launchpad we speak the protocol (no data in it); it answers with a hello.
  window.parent.postMessage({ type: 'upa:lp-ready' }, '*');
}
