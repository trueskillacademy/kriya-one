// CV2: Automatic Canvas Lifecycle Tagging UI (temporary | permanent | undecided).
// Renders the compact lifecycle pill & one-click segmented popover in .item-bar, plus the Canvas switcher/list drawer
// (#btn-canvases) with filter chips (All / Temporary / Permanent / Undecided) and non-destructive "Close all temporary".
// CV3: below the open ones that list has "Recently closed": the last 20, each opened again with one click.
import { icon } from '/ui/icons.js';
import { api } from '/ui/app/api.js';
import { focusItem, hasVersions, registerItemLifecycle, registerTabsUpdate } from '/ui/app/canvas.js';
import { place } from '/ui/app/canvasplace.js';
import { h, toast } from '/ui/app/dom.js';
import { S } from '/ui/app/state.js';

const OPTIONS = [
  { id: 'temporary', label: 'Temporary', short: 'Temp', icon: 'clock', hint: 'One-off view — easy to close in bulk later (files stay).' },
  { id: 'permanent', label: 'Permanent', short: 'Perm', icon: 'pin', hint: 'Keep open — app, living tracker, or reference.' },
  { id: 'undecided', label: 'Undecided', short: 'Unsure', icon: 'circle-help', hint: 'Not decided yet — pick whenever you’re ready.' },
];

const metaOf = (lc) => OPTIONS.find((o) => o.id === lc) ?? OPTIONS[2];
const lifecycleOf = (item) => (item?.lifecycle === 'temporary' || item?.lifecycle === 'permanent' || item?.lifecycle === 'undecided' ? item.lifecycle : 'undecided');
const sourceOf = (item) => (item?.lifecycleSource === 'user' || item?.lifecycleSource === 'assistant' ? item.lifecycleSource : 'auto');

function tooltipOf(item) {
  const lc = lifecycleOf(item);
  const src = sourceOf(item);
  const label = metaOf(lc).label;
  if (src === 'user') return `Set to ${label} by you · stays across updates · click to change`;
  if (src === 'assistant') return `Marked ${label} by Kriya · click to change`;
  const reason = item.lifecycleReason && item.lifecycleReason !== 'Needs your choice' ? ` (${item.lifecycleReason})` : '';
  return `Auto-marked ${label} by Kriya${reason} · click to change`;
}

function sourceNoteOf(item) {
  const src = sourceOf(item);
  if (src === 'user') return 'Set by you · sticky across updates';
  if (src === 'assistant') return 'Marked by Kriya · click to confirm or change';
  return item.lifecycleReason ? `Auto-marked by Kriya · ${item.lifecycleReason}` : 'Auto-marked by Kriya · click to change';
}

// ---------------- lifecycle popover (one-click 3-option selector) ----------------

let pop = null; // { el, anchor, itemId, close }

function closePopover(refocus = false) {
  if (!pop) return;
  const { el, anchor, cleanup } = pop;
  pop = null;
  cleanup();
  el.remove();
  if (anchor?.isConnected) {
    anchor.setAttribute('aria-expanded', 'false');
    if (refocus) anchor.focus({ preventScroll: true });
  }
}

async function applyLifecycle(itemId, value) {
  const item = S.canvas.items.find((i) => i.id === itemId);
  if (!item) return;
  closePopover(false);
  try {
    const r = await api(`/api/canvas/${itemId}/lifecycle`, { lifecycle: value }, 'PATCH');
    // Update local state immediately so UI feels instant even before the SSE event arrives.
    if (r?.item) {
      const idx = S.canvas.items.findIndex((i) => i.id === itemId);
      if (idx >= 0) S.canvas.items[idx] = { ...S.canvas.items[idx], lifecycle: r.item.lifecycle, lifecycleSource: r.item.lifecycleSource, lifecycleReason: r.item.lifecycleReason };
    }
    toast(`Marked ${metaOf(value).label}`, 1800);
  } catch (e) {
    toast(e.message || 'Could not update canvas lifecycle', 4000);
  }
}

function positionPopup(el, anchor, align = 'start') {
  const r = anchor.getBoundingClientRect();
  const w = el.offsetWidth;
  const hgt = el.offsetHeight;
  const below = innerHeight - r.bottom - 10;
  const above = r.top - 10;
  const up = hgt > below && above > below;
  const left = align === 'end' ? r.right - w : r.left;
  el.style.left = `${Math.round(Math.max(8, Math.min(left, innerWidth - w - 8)))}px`;
  if (up) el.style.bottom = `${Math.round(innerHeight - r.top + 6)}px`;
  else el.style.top = `${Math.round(r.bottom + 6)}px`;
}

function openLifecyclePopover(anchor, itemId) {
  if (pop && pop.anchor === anchor) return closePopover(true);
  closePopover(false);
  const item = S.canvas.items.find((i) => i.id === itemId);
  if (!item) return;
  const cur = lifecycleOf(item);
  const hintEl = h('div', { class: 'lc-pop-hint' }, metaOf(cur).hint);
  const buttons = OPTIONS.map((opt) =>
    h('button', {
      type: 'button',
      role: 'radio',
      class: `lc-seg-opt${cur === opt.id ? ' on' : ''}`,
      'data-value': opt.id,
      'aria-checked': String(cur === opt.id),
      onmouseenter: () => (hintEl.textContent = opt.hint),
      onfocus: () => (hintEl.textContent = opt.hint),
      onclick: () => void applyLifecycle(itemId, opt.id),
    }, icon(opt.icon), h('span', {}, opt.label)),
  );
  const group = h('div', { class: 'lc-seg', role: 'radiogroup', 'aria-label': `Lifecycle for ${item.title}` }, buttons);
  const el = h('div', { class: 'lc-pop', role: 'dialog', 'aria-label': 'Canvas lifecycle', 'data-item': itemId },
    h('div', { class: 'lc-pop-head' },
      h('span', { class: 'lc-pop-title' }, 'Canvas lifecycle'),
      h('span', { class: 'lc-pop-src', 'data-source': sourceOf(item) }, sourceOf(item) === 'user' ? 'Saved' : 'Auto')),
    h('div', { class: 'lc-pop-note' }, sourceNoteOf(item)),
    group,
    hintEl,
  );
  place.popups.append(el);
  positionPopup(el, anchor, 'start');
  anchor.setAttribute('aria-expanded', 'true');

  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      return closePopover(true);
    }
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      const idx = buttons.indexOf(document.activeElement);
      if (idx < 0) return;
      e.preventDefault();
      const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
      buttons[(idx + d + buttons.length) % buttons.length].focus();
    }
  };
  const onDown = (e) => {
    if (el.contains(e.target) || anchor.contains(e.target)) return;
    closePopover(false);
  };
  const onResize = () => closePopover(false);
  addEventListener('keydown', onKey, true);
  document.addEventListener('pointerdown', onDown, true);
  addEventListener('resize', onResize);

  pop = {
    el,
    anchor,
    itemId,
    cleanup() {
      removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onDown, true);
      removeEventListener('resize', onResize);
    },
  };
  (buttons.find((b) => b.getAttribute('aria-checked') === 'true') ?? buttons[0]).focus();
}

/**
 * Deterministic lifecycle pill for .item-bar.
 * Kept pure (no random ids or dynamic expanded state) so canvas.js's isEqualNode check avoids repaint jitter.
 */
function renderItemLifecycle(item) {
  const lc = lifecycleOf(item);
  const src = sourceOf(item);
  const meta = metaOf(lc);
  const isAuto = src !== 'user';
  return h('button', {
    type: 'button',
    class: 'lc-pill',
    'data-lifecycle': lc,
    'data-source': src,
    'data-item': item.id,
    title: tooltipOf(item),
    'aria-label': `Lifecycle: ${meta.label}${isAuto ? ' (auto-marked by Kriya)' : ''}. Click to change.`,
    'aria-haspopup': 'dialog',
    'aria-expanded': 'false',
    onclick: (e) => {
      e.stopPropagation();
      openLifecyclePopover(e.currentTarget, item.id);
    },
  },
    h('span', { class: 'lc-dot', 'data-lifecycle': lc, 'aria-hidden': 'true' }),
    h('span', { class: 'lc-lbl' }, meta.label),
    isAuto ? h('span', { class: 'lc-auto', 'aria-hidden': 'true' }, icon('sparkles')) : null,
    h('span', { class: 'lc-chev', 'aria-hidden': 'true' }, icon('chevron-down')),
  );
}
registerItemLifecycle(renderItemLifecycle);

// ---------------- canvas switcher / list drawer ----------------

const $btn = document.getElementById('btn-canvases');
let drawer = null; // DOM node when open
let activeFilter = 'all'; // 'all' | 'temporary' | 'permanent' | 'undecided'
let closingTemp = false;
const CLOSED_MAX = 20;
let closed = []; // CV3: the last closed ones, as the server has them (GET /api/canvas/closed)
let closedAsked = 0;

function countsOf(items) {
  const c = { all: items.length, temporary: 0, permanent: 0, undecided: 0 };
  for (const it of items) c[lifecycleOf(it)]++;
  return c;
}

function closeDrawer(refocus = false) {
  if (!drawer) return;
  closePopover(false);
  drawer.remove();
  drawer = null;
  $btn?.setAttribute('aria-expanded', 'false');
  $btn?.classList.remove('active');
  if (refocus) $btn?.focus({ preventScroll: true });
}

async function closeAllTemporary() {
  if (closingTemp) return;
  const tempCount = countsOf(S.canvas.items).temporary;
  if (!tempCount) return;
  closingTemp = true;
  renderDrawerBody();
  try {
    const r = await api('/api/canvas/close-temporary', place.part ? { ids: S.canvas.items.map((i) => i.id) } : {});
    const n = r?.count ?? tempCount;
    toast(n ? `Closed ${n} temporary tab${n === 1 ? '' : 's'} · files kept` : 'No temporary tabs to close', 2600);
    if (activeFilter === 'temporary') activeFilter = 'all';
  } catch (e) {
    toast(e.message || 'Could not close temporary tabs', 4000);
  } finally {
    closingTemp = false;
    renderDrawerBody();
  }
}

const ago = (iso) => {
  const m = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
  return !(m >= 1) ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};

/** CV3: asked for when the list opens and with each change of the canvas while it is open; drawn anew only when it changed. */
async function loadClosed() {
  if (!drawer || S.viewer?.role === 'shared') return;
  const n = ++closedAsked;
  const r = await api('/api/canvas/closed').catch(() => null);
  if (!r || !drawer || n !== closedAsked) return;
  const list = r.items.filter((i) => place.shows(i)).slice(0, CLOSED_MAX);
  if (JSON.stringify(list) === JSON.stringify(closed)) return;
  closed = list;
  keepingPlace(() => drawer.querySelector('.cd-closed').replaceWith(closedSection()));
  place.listed(drawer);
}

/** Draws in the open list, and leaves the focus and the scroll position where they were. */
function keepingPlace(draw) {
  const had = drawer.contains(document.activeElement) ? document.activeElement : null;
  const id = had?.closest('[data-id]')?.dataset.id;
  const at = had && (id ? `[data-id="${CSS.escape(id)}"]${had.dataset.id ? '' : ` .${had.classList[0]}`}` : had.dataset.filter ? `[data-filter="${had.dataset.filter}"]` : null);
  const top = drawer.querySelector('.cd-list')?.scrollTop ?? 0;
  draw();
  const list = drawer.querySelector('.cd-list');
  if (list.scrollTop !== top) list.scrollTop = top;
  if (at && !drawer.contains(document.activeElement)) drawer.querySelector(at)?.focus({ preventScroll: true });
}

function closedSection() {
  const open = new Set(S.canvas.items.map((i) => i.id));
  const list = closed.filter((i) => !open.has(i.id)).filter((i) => activeFilter === 'all' || lifecycleOf(i) === activeFilter);
  return h('section', { class: 'cd-closed', hidden: !list.length, 'aria-labelledby': 'cd-closed-t' },
    h('h3', { id: 'cd-closed-t' }, 'Recently closed'),
    list.map((it) => h('button', {
      type: 'button',
      class: 'cd-row cd-was',
      'data-id': it.id,
      title: `Open ${it.title} again`,
      onclick: (e) => {
        const keys = e.detail === 0;
        e.currentTarget.disabled = true;
        api(`/api/canvas/${it.id}/reopen`, {}).then(() => closeDrawer(keys), (err) => (toast(err.message, 4000), void loadClosed(), renderDrawerBody()));
      },
    },
      h('span', { class: 'cd-main' },
        h('span', { class: 'cd-title' }, it.title),
        h('span', { class: 'cd-sub' }, `${it.kind === 'tool' ? `tool · ${it.tool || 'app'}` : it.versions > 1 ? `${it.kind} · v${it.current}` : it.kind} · closed ${ago(it.closedAt)}`)),
      h('span', { class: 'cd-again' }, icon('rotate-ccw'), 'Reopen'))));
}

function renderDrawerBody() {
  if (!drawer) return;
  const items = S.canvas.items;
  const counts = countsOf(items);
  const shown = activeFilter === 'all' ? items : items.filter((i) => lifecycleOf(i) === activeFilter);

  const filterDefs = [
    { id: 'all', label: 'All' },
    { id: 'temporary', label: 'Temporary' },
    { id: 'permanent', label: 'Permanent' },
    { id: 'undecided', label: 'Undecided' },
  ];

  const filters = h('div', { class: 'cd-filters', role: 'group', 'aria-label': 'Filter canvases by lifecycle' },
    filterDefs.map((f) =>
      h('button', {
        type: 'button',
        class: `cd-chip${activeFilter === f.id ? ' on' : ''}`,
        'data-filter': f.id,
        'aria-pressed': String(activeFilter === f.id),
        onclick: () => {
          activeFilter = f.id;
          renderDrawerBody();
        },
      },
        f.id !== 'all' ? h('span', { class: 'lc-dot', 'data-lifecycle': f.id, 'aria-hidden': 'true' }) : null,
        h('span', {}, f.label),
        h('span', { class: 'cd-n' }, String(counts[f.id])),
      ),
    ),
  );

  const rows = shown.length
    ? shown.map((it) => {
        const lc = lifecycleOf(it);
        const src = sourceOf(it);
        const meta = metaOf(lc);
        const isActive = !S.view && S.canvas.focus === it.id;
        const sub = it.kind === 'tool' ? `tool · ${it.tool || 'app'}` : hasVersions(it) ? `${it.kind} · v${it.current}` : it.kind;
        return h('div', { class: `cd-row${isActive ? ' active' : ''}`, 'data-id': it.id, 'data-lifecycle': lc },
          h('button', {
            type: 'button',
            class: 'cd-main',
            onclick: () => {
              focusItem(it.id);
              closeDrawer(false);
            },
          },
            h('span', { class: 'cd-title' }, it.title),
            h('span', { class: 'cd-sub' }, sub),
          ),
          h('button', {
            type: 'button',
            class: 'lc-badge',
            'data-lifecycle': lc,
            'data-source': src,
            title: tooltipOf(it),
            'aria-label': `${it.title}: ${meta.label}. Click to change lifecycle.`,
            'aria-haspopup': 'dialog',
            'aria-expanded': 'false',
            onclick: (e) => {
              e.stopPropagation();
              openLifecyclePopover(e.currentTarget, it.id);
            },
          },
            h('span', { class: 'lc-dot', 'data-lifecycle': lc, 'aria-hidden': 'true' }),
            h('span', {}, meta.label),
            src !== 'user' ? h('span', { class: 'lc-auto', 'aria-hidden': 'true' }, icon('sparkles')) : null,
          ),
          h('button', {
            type: 'button',
            class: 'cd-close',
            title: `Close ${it.title} tab (files stay)`,
            'aria-label': `Close ${it.title}`,
            onclick: (e) => {
              e.stopPropagation();
              api(`/api/canvas/${it.id}/close`, {}).catch((err) => toast(err.message));
            },
          }, icon('x')),
        );
      })
    : [h('div', { class: 'cd-empty' }, items.length ? `No ${activeFilter} canvases open.` : 'No canvases open yet.')];

  const foot = counts.temporary > 0
    ? h('div', { class: 'cd-foot' },
        h('span', { class: 'cd-foot-note' }, 'Closes tabs only · files stay'),
        h('button', {
          type: 'button',
          class: 'cd-close-temp',
          disabled: closingTemp,
          title: 'Close all temporary canvas tabs (non-destructive: keeps all files and versions)',
          onclick: () => void closeAllTemporary(),
        }, icon('clock'), `Close all temporary (${counts.temporary})`),
      )
    : null;

  keepingPlace(() => drawer.replaceChildren(
    h('div', { class: 'cd-head' },
      h('div', { class: 'cd-head-title' },
        icon('layers'),
        h('span', {}, 'Canvases'),
        h('span', { class: 'cd-total' }, String(counts.all)),
      ),
      h('button', { type: 'button', class: 'ghost icon-btn cd-x', title: 'Close list', 'aria-label': 'Close canvas list', onclick: () => closeDrawer(true) }, icon('x')),
    ),
    filters,
    h('div', { class: 'cd-list' }, rows, closedSection()),
    ...(foot ? [foot] : []), // (a null here would be written out as a word)
  ));
  place.listed(drawer);
}

function openDrawer() {
  if (!$btn) return;
  if (drawer) return closeDrawer(true);
  closed = [];
  drawer = h('div', { id: 'canvas-drawer', class: 'cd-drawer', role: 'dialog', 'aria-label': 'Open canvases' });
  renderDrawerBody();
  place.popups.append(drawer);
  const r = $btn.getBoundingClientRect();
  drawer.style.top = `${Math.round(r.bottom + 4)}px`;
  drawer.style.right = `${Math.round(Math.max(8, innerWidth - r.right))}px`;
  drawer.style.maxHeight = `${Math.max(200, Math.round(innerHeight - r.bottom - 16))}px`;
  $btn.setAttribute('aria-expanded', 'true');
  $btn.classList.add('active');
  drawer.querySelector('.cd-chip.on')?.focus({ preventScroll: true });
  void loadClosed();
}

function syncDrawer() {
  if ($btn) {
    const n = S.canvas.items.length;
    const $c = $btn.querySelector('.cd-count');
    if ($c) {
      $c.hidden = n === 0;
      $c.textContent = n ? String(n) : '';
    }
    const counts = countsOf(S.canvas.items);
    $btn.title = n
      ? `Open canvases (${n}: ${counts.temporary} temporary, ${counts.permanent} permanent, ${counts.undecided} undecided)`
      : 'Open canvases: filter by Temporary, Permanent or Undecided';
  }
  if (drawer) renderDrawerBody(), void loadClosed();
}
registerTabsUpdate(syncDrawer);
place.shut = () => (closePopover(false), closeDrawer(false));

if ($btn) {
  $btn.addEventListener('click', (e) => {
    e.stopPropagation();
    openDrawer();
  });
  document.addEventListener('pointerdown', (e) => {
    if (!drawer) return;
    if (drawer.contains(e.target) || $btn.contains(e.target) || pop?.el.contains(e.target)) return;
    closeDrawer(false);
  }, true);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && drawer && !pop) {
      e.preventDefault();
      closeDrawer(true);
    }
  }, true);
  addEventListener('resize', () => closeDrawer(false));
}
