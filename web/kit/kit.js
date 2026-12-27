// The panel's shared building blocks (web/kit/README.md): plain ES module, no framework, no build step.
//   button({ label, variant, icon, onClick })      a <button class="k-btn">: primary | secondary | danger | danger-quiet | icon
//   chip(text, status)                             a status chip: ok | warn | down | info | off | neutral
//   toggle({ label, checked, onChange })           a switch (button[role=switch]) with its label
//   openMenu(anchor, items, opts) / menuKeys(...)  a popup menu with arrow keys, Home/End, type-ahead, Esc
//   dialog({ title, body, actions }) / confirm()   a modal <dialog>: focus kept inside, Esc cancels, focus goes back
//   toast(text, { status, ms, action })            a short note at the bottom, announced politely
//   tabs({ label, tabs, selected, onChange })      a tablist with its panels (lazy), ← → Home End
//   segmented({ label, options, value, onChange }) a radiogroup drawn as one control
//   card({ title, kicker, icon, actions }, ...b)   a titled <section class="k-card">
//   field({ label, hint, error, control })         a labelled form control with its hint and error
//   formRow({ label, hint, control, status })      a settings row; rows(...formRows) stacks them with hairlines
//   status(text, kind) / statusDot(kind)           an inline status message (next to its button); a status dot
//   emptyState({ icon, title, text, action })      "nothing here yet"
//   skeleton() / skeletonCard() / loading(p, …)    placeholders; a container that swaps them for the content
//   copyButton({ text })                           copies, then shows a tick
//   disclosure({ summary }, ...body)               a <details> with a chevron
//   kicker(text) / kbd(text)                       the small mono label above a title; a key
// Styles: web/kit/kit.css (brand tokens only, so light and dark follow web/kit/theme.js); linked on first import.
import { icon as iconOf } from '../icons.js';
import { h } from './dom.js';

const CSS_ID = 'k-kit-css';
if (typeof document !== 'undefined' && !document.getElementById(CSS_ID)) {
  const l = document.createElement('link');
  l.id = CSS_ID;
  l.rel = 'stylesheet';
  l.href = new URL('./kit.css', import.meta.url).href;
  document.head.append(l);
}

const ico = (x) => (!x ? null : typeof x === 'string' ? iconOf(x) : x);
const cx = (...a) => a.filter(Boolean).join(' ') || null;
const uid = (p) => `k-${p}-${Math.random().toString(36).slice(2, 8)}`;
const slug = (v) => String(v).replace(/[^\w-]+/g, '-');
const svg = (cls, inner) => {
  const t = document.createElement('template');
  t.innerHTML = `<svg class="icon ${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${inner}</svg>`;
  return t.content.firstChild;
};
/** The tick that draws itself in (kit.css: k-draw): status('…', 'ok'), copyButton. */
const tick = () => svg('k-tick', '<path pathLength="1" d="M4 12l5 5L20 6"/>');
const spinner = () => h('span', { class: 'k-spin', 'aria-hidden': 'true' });

// ---------------------------------------------------------------- button

/**
 * A button. variant: 'primary' | 'secondary' (default) | 'danger' | 'danger-quiet' | 'icon'; size: 'sm' for rows.
 * An icon-only button needs `label` all the same: it becomes its aria-label and title.
 * busy (or aria-busy="true" set later): a spinner in the button, and clicks do nothing until it is taken off.
 */
export function button({ label = '', variant = 'secondary', size, icon, onClick, type = 'button', title, disabled, busy, attrs = {} } = {}) {
  const only = variant === 'icon';
  const cls = ['k-btn', variant !== 'secondary' ? `k-btn--${variant}` : null, size === 'sm' ? 'k-btn--sm' : null].filter(Boolean).join(' ');
  return h('button', { type, class: cls, title: title ?? (only ? label : null), 'aria-label': only ? label : null, disabled, 'aria-busy': busy ? 'true' : null, onclick: onClick, ...attrs }, ico(icon), only ? null : label);
}

// ---------------------------------------------------------------- chip

const STATUSES = ['ok', 'warn', 'down', 'info', 'off', 'neutral'];
/**
 * A status chip (a badge). status: ok (green) | warn (amber) | down (red) | info (blue) | off (dashed) | neutral.
 * With onClick it is a <button class="k-chip"> (a chip that opens something, e.g. the title bar's voice warning);
 * icon: an icons.js name or a Node before the text.
 */
export function chip(text, status = 'neutral', { dot = false, title, onClick, icon } = {}) {
  const attrs = { class: 'k-chip', 'data-status': STATUSES.includes(status) ? status : 'neutral', 'data-dot': dot || null, title };
  if (onClick) return h('button', { type: 'button', ...attrs, onclick: onClick }, ico(icon), text);
  return h('span', attrs, ico(icon), text);
}

// ---------------------------------------------------------------- toggle (switch)

/** A switch with its label. onChange(checked) may return a promise; a rejected one puts the switch back. */
export function toggle({ label, checked = false, onChange, disabled = false, name } = {}) {
  const sw = h('button', { type: 'button', role: 'switch', 'aria-checked': String(!!checked), disabled, name });
  const wrap = h('label', { class: 'k-switch' }, sw, label ? h('span', {}, label) : null);
  if (!label) sw.setAttribute('aria-label', name ?? 'switch');
  sw.addEventListener('click', async () => {
    const on = sw.getAttribute('aria-checked') !== 'true';
    sw.setAttribute('aria-checked', String(on));
    try {
      await onChange?.(on);
    } catch {
      sw.setAttribute('aria-checked', String(!on));
    }
  });
  Object.defineProperty(wrap, 'checked', { get: () => sw.getAttribute('aria-checked') === 'true', set: (v) => sw.setAttribute('aria-checked', String(!!v)) });
  // wrap.control is the switch: a <label>'s own control (its first labelable descendant).
  return wrap;
}

// ---------------------------------------------------------------- menu

const ITEM_SEL = '[role="menuitem"],[role="menuitemradio"],[role="menuitemcheckbox"]';
let typed = '';
let typedAt = 0;

/**
 * The keys of an open menu (any element with role=menu and menuitem* children): ↑ ↓ wrap, Home / End, a letter
 * jumps to the next item starting with it, Esc closes (onClose(true): give the focus back), Tab closes. True: handled.
 */
export function menuKeys(menuEl, e, onClose = () => {}) {
  const items = [...menuEl.querySelectorAll(ITEM_SEL)].filter((b) => b.getAttribute('aria-disabled') !== 'true' && !b.disabled && b.offsetParent !== null);
  const i = items.indexOf(document.activeElement);
  const go = (n) => (e.preventDefault(), items[(n + items.length) % items.length]?.focus(), true);
  if (e.key === 'Escape') return e.preventDefault(), e.stopPropagation(), onClose(true), true;
  if (e.key === 'Tab') return onClose(false), true;
  if (e.key === 'ArrowDown') return go(i + 1);
  if (e.key === 'ArrowUp') return go(i < 0 ? -1 : i - 1);
  if (e.key === 'Home') return go(0);
  if (e.key === 'End') return go(-1);
  if (e.key.length === 1 && /\S/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
    typed = Date.now() - typedAt < 700 ? typed + e.key.toLowerCase() : e.key.toLowerCase();
    typedAt = Date.now();
    const order = [...items.slice(i + 1), ...items.slice(0, i + 1)];
    const hit = order.find((b) => b.textContent.trim().toLowerCase().startsWith(typed)) ?? order.find((b) => b.textContent.trim().toLowerCase().startsWith(typed[0]));
    if (hit) return e.preventDefault(), hit.focus(), true;
  }
  return false;
}

let openOne = null;
/**
 * A popup menu at `anchor`. items: { label, icon?, run, danger?, checked?, disabled?, kbd? } | '-' (a line) |
 * { heading }. opts: { label (aria-label), align: 'end' | 'start' }. Returns { el, close }. Clicking outside, Esc,
 * Tab, a resize or picking an item closes it; the anchor gets aria-expanded and the focus back.
 */
let menuHost = () => null;
/** The same for menus: f(anchor) → the element they stand in, or null. */
export const hostMenus = (f) => (menuHost = f);
export function openMenu(anchor, items, { label = 'Menu', align = 'end' } = {}) {
  openOne?.close(false);
  const el = h('div', { class: 'k-menu', role: 'menu', 'aria-label': label });
  for (const it of items) {
    if (it === '-') el.append(h('hr', { role: 'separator' }));
    else if (it.heading) el.append(h('div', { class: 'k-menu-h', role: 'presentation' }, it.heading));
    else {
      const role = typeof it.checked === 'boolean' ? 'menuitemcheckbox' : 'menuitem';
      const b = h('button', { type: 'button', role, class: it.danger ? 'danger' : null, 'aria-checked': role === 'menuitem' ? null : String(it.checked), 'aria-disabled': it.disabled ? 'true' : null }, ico(it.icon), h('span', { class: 'k-menu-label' }, it.label), it.kbd ? h('kbd', {}, it.kbd) : null, role !== 'menuitem' ? h('span', { class: 'k-menu-check', 'aria-hidden': 'true' }, it.checked ? '✓' : '') : null);
      b.addEventListener('click', () => {
        if (it.disabled) return;
        close(true);
        it.run?.();
      });
      el.append(b);
    }
  }
  (menuHost(anchor) ?? document.body).append(el);
  const r = anchor.getBoundingClientRect();
  const below = innerHeight - r.bottom - 8;
  const up = el.offsetHeight > below && r.top > below;
  el.style.maxHeight = `${Math.max(120, up ? r.top - 8 : below)}px`;
  if (up) el.style.bottom = `${innerHeight - r.top + 4}px`;
  else el.style.top = `${r.bottom + 4}px`;
  const left = align === 'end' ? r.right - el.offsetWidth : r.left;
  el.style.left = `${Math.round(Math.max(8, Math.min(left, innerWidth - el.offsetWidth - 8)))}px`;
  anchor.setAttribute('aria-haspopup', 'menu');
  anchor.setAttribute('aria-expanded', 'true');
  const onKey = (e) => menuKeys(el, e, close);
  const onDown = (e) => !el.contains(e.target) && !anchor.contains(e.target) && close(false);
  const onResize = () => close(false);
  function close(refocus = false) {
    if (!el.isConnected) return;
    el.remove();
    anchor.setAttribute('aria-expanded', 'false');
    removeEventListener('keydown', onKey, true);
    document.removeEventListener('pointerdown', onDown, true);
    removeEventListener('resize', onResize);
    if (openOne?.el === el) openOne = null;
    if (refocus) anchor.focus();
  }
  addEventListener('keydown', onKey, true);
  document.addEventListener('pointerdown', onDown, true);
  addEventListener('resize', onResize);
  (el.querySelector('[aria-checked="true"]') ?? el.querySelector(ITEM_SEL))?.focus();
  openOne = { el, close };
  return openOne;
}

// ---------------------------------------------------------------- dialog and confirm

const FOCUSABLE = 'button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

const dialogHosts = [];
const dialogHost = () => dialogHosts.map((f) => f()).find(Boolean) ?? null;
/** A page that stands inside another (Settings, Whiteboard in the OS view) keeps its dialogs in itself: f() → its element, or null. */
export const hostDialogs = (f) => dialogHosts.push(f);

/**
 * A modal dialog. body: a string (paragraphs split on blank lines) or a Node. actions: [{ label, value, variant,
 * autofocus? }], in reading order (the last is the main one). tone: 'danger' colours the title. Resolves with the
 * picked action's value, or null for Esc / the backdrop / Cancel (or d.close()). The focus stays inside and goes back
 * where it was.
 * For a bigger one (UI1, a machine's settings): size 'lg' (a full-screen sheet on a phone, the body scrolls between
 * a fixed head and foot); head: a Node in place of the title (labelledBy: the id of its heading); note: words at the
 * start of the actions row; onOpen(d): the <dialog> once it is open (to close it, or to draw into it later);
 * focus: the element to focus first (or a function of d); back(): where the focus goes when what opened it is gone.
 */
export function dialog({ title, body = '', actions = [{ label: 'OK', value: true, variant: 'primary' }], tone, label, size, head, note, labelledBy, onOpen, focus, back: backTo } = {}) {
  return new Promise((resolve) => {
    const back = document.activeElement;
    const content = typeof body === 'string' ? body.split(/\n\s*\n/).filter(Boolean).map((p) => h('p', {}, p)) : body;
    const titleId = `k-dlg-${Math.random().toString(36).slice(2, 8)}`;
    const btns = actions.map((a) => button({ label: a.label, variant: a.variant ?? 'secondary', attrs: { value: String(a.value ?? ''), 'data-k-autofocus': a.autofocus ? '' : null } }));
    const d = h('dialog', { class: 'k-dialog', 'aria-labelledby': title ? titleId : labelledBy ?? null, 'aria-label': title || labelledBy ? null : label ?? 'Dialog', 'data-tone': tone ?? null, 'data-size': size ?? null },
      h('form', { method: 'dialog' }, title ? h('h2', { id: titleId }, title) : null, head ?? null, h('div', { class: 'k-dialog-body' }, content), h('div', { class: 'k-dialog-acts' }, note ? h('span', { class: 'k-dialog-note' }, note) : null, btns)));
    let result = null;
    btns.forEach((b, i) => b.addEventListener('click', (e) => (e.preventDefault(), (result = actions[i].value ?? null), d.close())));
    d.addEventListener('cancel', () => (result = null));
    // A click on the backdrop (outside the box) cancels.
    // Where the browser has <dialog closedby> it does this by itself (light dismiss; "cancel" fires as for Esc).
    if ('closedBy' in HTMLDialogElement.prototype) d.closedBy = 'any';
    else
      d.addEventListener('click', (e) => {
        if (e.target !== d) return;
        const r = d.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) (result = null), d.close();
      });
    // Keep Tab inside (showModal makes the page inert; this also wraps at the ends).
    d.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return;
      const f = [...d.querySelectorAll(FOCUSABLE)];
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) (e.preventDefault(), last.focus());
      else if (!e.shiftKey && document.activeElement === last) (e.preventDefault(), first.focus());
    });
    d.addEventListener('close', () => {
      d.remove();
      const to = back && back.isConnected ? back : backTo?.();
      if (to && to.isConnected && typeof to.focus === 'function') to.focus();
      resolve(result);
    });
    (dialogHost() ?? document.body).append(d);
    d.showModal();
    onOpen?.(d);
    ((typeof focus === 'function' ? focus(d) : focus) ?? d.querySelector('[data-k-autofocus]') ?? btns[btns.length - 1] ?? d.querySelector(FOCUSABLE))?.focus();
  });
}

/**
 * Ask before doing something: resolves true for the action, false for Cancel / Esc. Use it instead of
 * window.confirm (scripts/lint-kit.mjs checks). confirm('Text') or confirm({ title, message, ok, cancel, danger }).
 * danger: a red action, and the focus starts on Cancel so Enter alone never deletes.
 */
export async function confirm(opts) {
  const o = typeof opts === 'string' ? { message: opts } : opts ?? {};
  const danger = !!o.danger;
  const v = await dialog({
    title: o.title ?? null,
    label: o.title ? undefined : 'Confirm',
    body: o.message ?? '',
    tone: danger ? 'danger' : undefined,
    actions: [
      { label: o.cancel ?? 'Cancel', value: false, autofocus: danger },
      { label: o.ok ?? 'OK', value: true, variant: danger ? 'danger' : 'primary' },
    ],
  });
  return v === true;
}

// ---------------------------------------------------------------- toast

let region = null;
/** A short note at the bottom. status: ok | warn | down | info; ms (0: stays until closed); action: { label, run }. */
export function toast(text, { status, ms = 4000, action, announce = true } = {}) {
  if (!region?.isConnected) {
    region = h('div', { class: 'k-toasts', role: 'status', 'aria-live': 'polite' });
    document.body.append(region);
  }
  // announce: false when the same words are read out elsewhere already (a card's own status line): seen, not heard twice.
  const t = h('div', { class: 'k-toast', 'data-status': status ?? null }, h('span', announce ? {} : { 'aria-hidden': 'true' }, text));
  const close = () => t.remove();
  if (action) t.append(button({ label: action.label, size: 'sm', onClick: () => (close(), action.run()) }));
  t.append(button({ label: 'Dismiss', variant: 'icon', size: 'sm', icon: 'x', onClick: close }));
  region.append(t);
  if (ms) setTimeout(close, ms);
  return { close };
}

// ---------------------------------------------------------------- tabs

/**
 * Tabs with their panels. tabs: [{ id, label, icon?, badge?, panel, disabled? }]; panel is a Node or a function
 * returning one (called the first time its tab is shown). Keys on the tablist: ← → (wrap), Home, End move and
 * select. The element has .select(id, { focus, silent }), .selected, .panel(id), .setBadge(id, value); onChange(id)
 * fires when the selection changes. name: the prefix of the ids (default: a random one); fit: tabs share the width.
 */
export function tabs({ label, tabs: list = [], selected, onChange, name, fit = false, attrs = {} } = {}) {
  const pre = name ? slug(name) : uid('tabs');
  const tablist = h('div', { class: 'k-tablist', role: 'tablist', 'aria-label': label });
  const el = h('div', { ...attrs, class: cx('k-tabs', attrs.class), 'data-fit': !!fit, 'data-name': name }, tablist);
  const badge = (v) => (v === null || v === undefined || v === false || v === '' ? null : h('span', { class: 'k-tab-badge' }, v));
  const entries = list.map((t) => {
    const tab = h('button', { type: 'button', role: 'tab', class: 'k-tab', id: `${pre}-tab-${slug(t.id)}`, 'aria-selected': 'false', 'aria-controls': `${pre}-panel-${slug(t.id)}`, tabindex: '-1', 'data-tab': t.id, disabled: !!t.disabled },
      ico(t.icon), h('span', { class: 'k-tab-label' }, t.label), badge(t.badge));
    const panel = h('div', { class: 'k-tabpanel', role: 'tabpanel', id: `${pre}-panel-${slug(t.id)}`, 'aria-labelledby': tab.id, tabindex: '0', 'data-panel': t.id, hidden: true });
    tablist.append(tab);
    el.append(panel);
    return { id: t.id, tab, panel, make: t.panel, made: false };
  });
  let current = null;
  const find = (id) => entries.find((e) => e.id === id) ?? entries.find((e) => String(e.id) === String(id));
  // Keep the picked tab inside a scrolled tablist (a phone), without scrolling the page.
  const reveal = (tab) => {
    const a = tablist.getBoundingClientRect();
    const b = tab.getBoundingClientRect();
    if (b.left < a.left) tablist.scrollLeft -= a.left - b.left + 12;
    else if (b.right > a.right) tablist.scrollLeft += b.right - a.right + 12;
  };
  el.select = (id, { focus = false, silent = false } = {}) => {
    const e = find(id);
    if (!e) return false;
    const changed = current !== e.id;
    for (const x of entries) {
      x.tab.setAttribute('aria-selected', String(x === e));
      x.tab.tabIndex = x === e ? 0 : -1;
      x.panel.hidden = x !== e;
    }
    if (!e.made) {
      e.made = true;
      const content = typeof e.make === 'function' ? e.make(e.id) : e.make;
      if (content !== null && content !== undefined && content !== false) e.panel.append(...[content].flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
    }
    current = e.id;
    if (focus) e.tab.focus();
    reveal(e.tab);
    if (changed && !silent) onChange?.(e.id);
    return true;
  };
  el.panel = (id) => find(id)?.panel ?? null;
  el.setBadge = (id, v) => {
    const e = find(id);
    if (!e) return;
    e.tab.querySelector('.k-tab-badge')?.remove();
    const b = badge(v);
    if (b) e.tab.append(b);
  };
  Object.defineProperty(el, 'selected', { get: () => current, set: (id) => void el.select(id, { silent: true }) });
  tablist.addEventListener('click', (ev) => {
    const tab = ev.target.closest('[role="tab"]');
    if (tab && !tab.disabled) el.select(entries.find((e) => e.tab === tab).id);
  });
  tablist.addEventListener('keydown', (ev) => {
    const live = entries.filter((e) => !e.tab.disabled);
    const i = live.findIndex((e) => e.tab === document.activeElement);
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: live.length - 1 }[ev.key];
    if (to === undefined || i < 0 || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    ev.preventDefault();
    el.select(live[(to + live.length) % live.length].id, { focus: true });
  });
  const first = (selected !== undefined && selected !== null && find(selected)) || entries.find((e) => !e.tab.disabled);
  if (first) el.select(first.id, { silent: true });
  return el;
}

// ---------------------------------------------------------------- segmented

/**
 * A segmented control: a radiogroup drawn as one control. options: [{ value, label, icon?, title?, disabled? }]
 * (icon-only: give title, it becomes the name). Arrow keys move and select, Home / End too. The element has .value
 * (read / set; setting doesn't call onChange). onChange(value) may return a promise; a rejected one puts the
 * selection back (the same contract as toggle). size: 'sm'.
 */
export function segmented({ label, options = [], value, onChange, name, size, disabled = false, attrs = {} } = {}) {
  const el = h('div', { ...attrs, class: cx('k-seg', size === 'sm' ? 'k-seg--sm' : null, attrs.class), role: 'radiogroup', 'aria-label': label, 'data-name': name });
  const btns = options.map((o) => h('button', { type: 'button', role: 'radio', 'aria-checked': 'false', tabindex: '-1', 'data-value': String(o.value), title: o.title, 'aria-label': o.label ? null : o.title, disabled: disabled || !!o.disabled },
    ico(o.icon), o.label ? h('span', {}, o.label) : null));
  el.append(...btns);
  let cur = -1;
  const live = () => btns.filter((b) => !b.disabled);
  const paint = (i) => {
    cur = i;
    btns.forEach((b, j) => (b.setAttribute('aria-checked', String(j === i)), (b.tabIndex = j === i ? 0 : -1)));
    if (i < 0 && live()[0]) live()[0].tabIndex = 0; // nothing picked: Tab still gets in
  };
  const indexOf = (v) => options.findIndex((o) => o.value === v || String(o.value) === String(v));
  const pick = async (i, focus) => {
    if (focus) btns[i].focus();
    if (i === cur) return;
    const prev = cur;
    paint(i);
    try {
      await onChange?.(options[i].value);
    } catch {
      if (cur === i) paint(prev); // not when something newer was picked meanwhile
    }
  };
  el.addEventListener('click', (ev) => {
    const b = ev.target.closest('[role="radio"]');
    if (b && !b.disabled) pick(btns.indexOf(b), false);
  });
  el.addEventListener('keydown', (ev) => {
    const l = live();
    const i = l.indexOf(document.activeElement);
    const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: l.length - 1 }[ev.key];
    if (to === undefined || i < 0 || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    ev.preventDefault();
    pick(btns.indexOf(l[(to + l.length) % l.length]), true);
  });
  Object.defineProperty(el, 'value', { get: () => (cur < 0 ? undefined : options[cur].value), set: (v) => paint(indexOf(v)) });
  paint(value === undefined ? -1 : indexOf(value));
  return el;
}

// ---------------------------------------------------------------- kicker, kbd

/** The small mono, uppercase label above a title. prompt: an amber '#' or '$' before it. */
export function kicker(text, { prompt } = {}) {
  return h('span', { class: 'k-kicker', 'data-prompt': prompt || null }, text);
}

/** A key: kbd('Ctrl'), kbd('K'). */
export function kbd(text) {
  return h('kbd', { class: 'k-kbd' }, text);
}

// ---------------------------------------------------------------- card

/**
 * A titled card: <section class="k-card"> with a header (.k-card-head, a <div>: a page's own `header` rules don't
 * reach it; icon, kicker, title as <h{level}>, description, actions on the right) and .k-card-body with the body nodes (also el.body). attrs.class 'k-card--flush': the body runs
 * edge to edge (a list, rows()).
 */
export function card({ title, kicker: kick, icon, description, actions, level = 2, attrs = {} } = {}, ...body) {
  const id = uid('card');
  const head = title || kick || icon || description || actions
    ? h('div', { class: 'k-card-head' },
      icon ? h('span', { class: 'k-card-icon', 'aria-hidden': 'true' }, ico(icon)) : null,
      h('div', { class: 'k-card-titles' }, kick ? (kick instanceof Node ? kick : kicker(kick)) : null, title ? h(`h${Math.min(6, Math.max(1, Number(level) || 2))}`, { class: 'k-card-title', id }, title) : null, description ? h('p', { class: 'k-card-desc' }, description) : null),
      actions ? h('div', { class: 'k-card-actions' }, actions) : null)
    : null;
  const bodyEl = h('div', { class: 'k-card-body' }, body);
  const el = h('section', { 'aria-labelledby': title ? id : null, ...attrs, class: cx('k-card', attrs.class) }, head, bodyEl);
  el.body = bodyEl;
  return el;
}

// ---------------------------------------------------------------- field, formRow, rows

const CONTROL = 'input,select,textarea,button,[role="switch"],[role="radiogroup"],[role="combobox"],[contenteditable="true"]';
const NATIVE = 'input,select,textarea';
const target = (control) => (control instanceof Element ? (control.matches(CONTROL) ? control : control.querySelector(CONTROL) ?? control) : null);
const describe = (el, ...ids) => {
  const all = [...(el.getAttribute('aria-describedby') ?? '').split(/\s+/), ...ids].filter(Boolean);
  if (all.length) el.setAttribute('aria-describedby', [...new Set(all)].join(' '));
};

/**
 * A labelled form control: <label class="k-field"> with the label text, the control, a hint and an error
 * (role=alert). The control gets aria-labelledby / aria-describedby, and aria-invalid while there is an error.
 * .setError(text | null); .control. A control that isn't an input, select or textarea (a segmented, a switch) gets a
 * <div role="group"> instead of the <label>, so a click on the text doesn't press its first button.
 */
export function field({ label, hint, error, control, optional = false, attrs = {} } = {}) {
  const id = uid('field');
  const ctl = target(control);
  const native = !!ctl?.matches(NATIVE);
  const lab = h('span', { class: 'k-field-label', id: `${id}-l` }, label, optional ? h('span', { class: 'k-field-opt' }, typeof optional === 'string' ? optional : 'optional') : null);
  const hintEl = hint ? h('span', { class: 'k-field-hint', id: `${id}-h` }, hint) : null;
  const err = h('span', { class: 'k-field-error', id: `${id}-e`, role: 'alert', hidden: true });
  const el = h(native ? 'label' : 'div', { role: native ? null : 'group', 'aria-labelledby': native ? null : `${id}-l`, ...attrs, class: cx('k-field', attrs.class) }, lab, control, hintEl, err);
  if (ctl) {
    if (!ctl.hasAttribute('aria-labelledby') && !ctl.hasAttribute('aria-label')) ctl.setAttribute('aria-labelledby', `${id}-l`);
    describe(ctl, hintEl?.id, err.id);
  }
  el.setError = (text) => {
    const bad = text !== null && text !== undefined && text !== false && text !== '';
    err.textContent = bad ? String(text) : '';
    err.hidden = !bad;
    el.toggleAttribute('data-invalid', bad);
    if (bad) ctl?.setAttribute('aria-invalid', 'true');
    else ctl?.removeAttribute('aria-invalid');
    return el;
  };
  if (!native) Object.defineProperty(el, 'control', { value: ctl }); // a <label> has .control by itself
  if (error) el.setError(error);
  return el;
}

/**
 * A settings row: the label and its hint on the left, the control (a toggle, select, segmented, button…) on the
 * right, an optional status next to it (a status() element, a string, or true for an empty one). Inside rows() it
 * stacks when the container is narrow. .control, .status (the status element or null).
 */
export function formRow({ label, hint, control, status: st, attrs = {} } = {}) {
  const id = uid('row');
  const ctl = target(control);
  const statusEl = st === null || st === undefined || st === false ? null : st instanceof Node ? st : status(st === true ? '' : st);
  statusEl?.classList.add('k-row-status');
  const hintEl = hint ? h('span', { class: 'k-row-hint', id: `${id}-h` }, hint) : null;
  const el = h('div', { ...attrs, class: cx('k-row', attrs.class) },
    h('div', { class: 'k-row-text' }, h('span', { class: 'k-row-label', id: `${id}-l` }, label), hintEl),
    h('div', { class: 'k-row-control' }, control, statusEl));
  if (ctl) {
    // A switch, a segmented or a field is named by the row's label; a button keeps its own words.
    if (!ctl.matches('button:not([role="switch"])') && !ctl.hasAttribute('aria-labelledby')) (ctl.removeAttribute('aria-label'), ctl.setAttribute('aria-labelledby', `${id}-l`));
    describe(ctl, hintEl?.id);
  }
  el.control = ctl;
  el.status = statusEl;
  return el;
}

/** The rows of a settings card: <div class="k-rows">, hairlines between them, a container for their stacking. */
export function rows(...formRows) {
  return h('div', { class: 'k-rows' }, formRows);
}

// ---------------------------------------------------------------- status, statusDot

const KINDS = ['ok', 'warn', 'down', 'info', 'neutral', 'busy'];
const INFO = '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>';

/**
 * An inline status message, for NEXT TO the button that started the action (not a toast far away):
 * kind ok (a tick that draws in) | warn | down (✕) | info | neutral | busy (a spinner). Empty: takes no space.
 * .set(text, kind, { ms, busy, icon }) (ms: clear after that long; 0 / undefined stays), .clear().
 * icon: an icons.js name or a Node instead of the kind's own; false for none.
 */
export function status(text = '', kind = 'neutral', opts = {}) {
  const el = h('span', { class: 'k-status', role: 'status', 'aria-live': 'polite', 'data-status': 'neutral' });
  let timer = 0;
  el.clear = () => {
    clearTimeout(timer);
    el.dataset.status = 'neutral';
    el.replaceChildren();
    return el;
  };
  el.set = (t = '', k = 'neutral', { ms, busy, icon } = {}) => {
    const kd = busy ? 'busy' : KINDS.includes(k) ? k : 'neutral';
    if (t === null || t === undefined || t === '' || t === false) {
      if (kd !== 'busy') return el.clear();
      t = '';
    }
    clearTimeout(timer);
    el.dataset.status = kd;
    const mark = icon === false ? null : icon ? ico(icon)
      : kd === 'busy' ? spinner() : kd === 'ok' ? tick() : kd === 'down' ? iconOf('x') : kd === 'warn' ? iconOf('triangle-alert') : kd === 'info' ? svg('', INFO) : null;
    el.replaceChildren(...[mark ? h('span', { class: 'k-status-ico', 'aria-hidden': 'true' }, mark) : null, t === '' ? null : h('span', { class: 'k-status-text' }, t)].filter(Boolean));
    if (ms) timer = setTimeout(el.clear, ms);
    return el;
  };
  return el.set(text, kind, opts);
}

/**
 * A status dot: ok (green) | warn | down | info | neutral. pulse: a soft ring (off under reduced motion). With a
 * label it is an image with that name; without one it is decoration (aria-hidden): say the status in words beside it.
 * .set(kind, { pulse, label }).
 */
export function statusDot(kind = 'neutral', opts = {}) {
  const el = h('span', { class: 'k-dot' });
  el.set = (k = 'neutral', { pulse = false, label } = {}) => {
    el.dataset.status = KINDS.includes(k) && k !== 'busy' ? k : 'neutral';
    el.toggleAttribute('data-pulse', !!pulse);
    if (label) (el.setAttribute('role', 'img'), el.setAttribute('aria-label', label), el.removeAttribute('aria-hidden'));
    else (el.removeAttribute('role'), el.removeAttribute('aria-label'), el.setAttribute('aria-hidden', 'true'));
    return el;
  };
  return el.set(kind, opts);
}

// ---------------------------------------------------------------- emptyState

/** "Nothing here yet": an icon in a soft tile, a title, a muted line, an action (a Node or { label, onClick, variant }). */
export function emptyState({ icon, title, text, action, attrs = {} } = {}) {
  const act = !action ? null : action instanceof Node ? action : button({ label: action.label, variant: action.variant ?? 'secondary', icon: action.icon, onClick: action.onClick });
  return h('div', { ...attrs, class: cx('k-empty', attrs.class) },
    icon ? h('span', { class: 'k-empty-icon', 'aria-hidden': 'true' }, ico(icon)) : null,
    h('p', { class: 'k-empty-title' }, title), text ? h('p', { class: 'k-empty-text' }, text) : null, act ? h('div', { class: 'k-empty-action' }, act) : null);
}

// ---------------------------------------------------------------- skeleton, loading

const len = (v) => (typeof v === 'number' ? `${v}px` : v);

/**
 * A placeholder while something loads: shimmering lines (the last one shorter), or with block one rectangle.
 * width / height: a number (px) or a CSS length; height is a line's height, or the block's.
 */
export function skeleton({ lines = 3, width, height, block = false, attrs = {} } = {}) {
  const n = block ? 1 : Math.max(1, lines);
  return h('div', { ...attrs, class: cx('k-skel', block ? 'k-skel--block' : null, attrs.class), 'aria-hidden': 'true', style: { width: len(width) } },
    Array.from({ length: n }, () => h('span', { class: 'k-skel-line', style: { height: len(height ?? (block ? 96 : null)) } })));
}

/** The placeholder of a card(): a title line, a shorter one, and lines of body. */
export function skeletonCard({ lines = 3 } = {}) {
  return h('div', { class: 'k-card k-skel-card', 'aria-hidden': 'true' },
    h('div', { class: 'k-card-head' }, skeleton({ lines: 2, width: 'min(240px, 60%)' })), h('div', { class: 'k-card-body' }, skeleton({ lines })));
}

/**
 * A container that shows a skeleton (aria-busy="true") until the promise settles, then render(value) in its place,
 * or error(err) (default: a status(…, 'down')). promise: a promise or a function returning one. skeleton: a Node or
 * a function returning one. .ready: a promise that resolves (with the container) once the content is in.
 */
export function loading(promise, { skeleton: sk, render, error, label = 'Loading…', attrs = {} } = {}) {
  const el = h('div', { ...attrs, class: cx('k-loading', attrs.class), 'aria-busy': 'true' }, h('span', { class: 'k-sr' }, label), (typeof sk === 'function' ? sk() : sk) ?? skeleton());
  const put = (state, content) => {
    el.setAttribute('aria-busy', 'false');
    el.dataset.state = state;
    el.replaceChildren(...[content].flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
    return el;
  };
  el.ready = new Promise((resolve) => resolve(typeof promise === 'function' ? promise() : promise))
    .then((v) => put('done', render ? render(v) : v))
    .catch((err) => put('error', error ? error(err) : status(err?.message || 'Couldn’t load this.', 'down')));
  return el;
}

// ---------------------------------------------------------------- copyButton

async function copyText(s, near) {
  try {
    if (navigator.clipboard?.writeText) return await navigator.clipboard.writeText(s), true;
  } catch {
    /* not allowed, or not a secure context: the old way below */
  }
  // A hidden textarea and execCommand: plain http on the LAN has no navigator.clipboard. Inside a modal dialog the
  // rest of the page is inert, so the textarea goes into the dialog.
  const ta = h('textarea', { class: 'k-sr', readonly: true, 'aria-hidden': 'true', tabindex: '-1' });
  ta.value = s;
  (near?.closest('dialog') ?? document.body).append(ta);
  const back = document.activeElement;
  let ok = false;
  try {
    ta.select();
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  if (back instanceof HTMLElement) back.focus({ preventScroll: true });
  return ok;
}

/**
 * A button that copies `text` (a string, or a function returning one or a promise of one), then shows a tick and
 * the `copied` label for ms (1.4 s; data-copied while shown), then goes back. A failure says "Couldn’t copy"
 * (data-copy-failed). variant 'icon': icon-only, the label is its name. onCopy(text) after a copy.
 */
export function copyButton({ text, label = 'Copy', copied = 'Copied', failed = 'Couldn’t copy', size = 'sm', variant = 'secondary', icon = true, ms = 1400, onCopy, attrs = {} } = {}) {
  const only = variant === 'icon';
  const lab = only ? null : h('span', { class: 'k-copy-label' }, label);
  const slot = icon || only ? h('span', { class: 'k-copy-ico', 'aria-hidden': 'true' }, iconOf('copy')) : null;
  const b = button({ label, variant, size, attrs: { 'aria-live': 'polite', ...attrs } });
  b.classList.add('k-copy');
  // An icon-only button's name is its aria-label, and a change of an attribute is not read out: the result goes to a
  // hidden live text inside it as well.
  const heard = only ? h('span', { class: 'k-sr', 'aria-live': 'polite' }) : null;
  b.replaceChildren(...[slot, lab, heard].filter(Boolean));
  let timer = 0;
  const say = (t, live = false) => (only ? (b.setAttribute('aria-label', t), (b.title = t), (heard.textContent = live ? t : '')) : (lab.textContent = t));
  const reset = () => {
    b.removeAttribute('data-copied');
    b.removeAttribute('data-copy-failed');
    b.style.minWidth = '';
    slot?.replaceChildren(iconOf('copy'));
    say(label);
  };
  b.addEventListener('click', async () => {
    let ok = false;
    let s = '';
    try {
      s = String((await (typeof text === 'function' ? text() : text)) ?? '');
      ok = await copyText(s, b);
    } catch {
      ok = false;
    }
    clearTimeout(timer);
    if (!b.style.minWidth) b.style.minWidth = `${Math.ceil(b.getBoundingClientRect().width)}px`; // the label changes, the button doesn't jump
    b.toggleAttribute('data-copied', ok);
    b.toggleAttribute('data-copy-failed', !ok);
    slot?.replaceChildren(ok ? tick() : iconOf('x'));
    say(ok ? copied : failed, true);
    timer = setTimeout(reset, ms);
    if (ok) onCopy?.(s);
  });
  return b;
}

// ---------------------------------------------------------------- disclosure

/**
 * A <details class="k-disclosure">: a summary with a chevron that turns, the body under it. It opens smoothly where
 * the browser can animate to height: auto (kit.css, @supports), instantly elsewhere: no script measures heights.
 * name: the native exclusive accordion (one open per name). hint: muted text at the end of the summary.
 * onToggle(open).
 */
export function disclosure({ summary, open = false, name, hint, onToggle, attrs = {} } = {}, ...body) {
  const el = h('details', { ...attrs, class: cx('k-disclosure', attrs.class), open: !!open, name },
    h('summary', {}, svg('k-disclosure-chev', '<path d="m9 18 6-6-6-6"/>'), h('span', { class: 'k-disclosure-summary' }, summary), hint ? h('span', { class: 'k-disclosure-hint' }, hint) : null),
    h('div', { class: 'k-disclosure-body' }, body));
  if (onToggle) el.addEventListener('toggle', () => onToggle(el.open));
  return el;
}
