// NAT-WSTRIP1: the worker strip itself, wherever it stands: above Classic's message box (worker-strip.js) and in the OS
// view's chat (web/universe/kriya/strip.js). One compact engine icon per active or recent worker / host worker, with state
// badge, host machine badge and "+N" overflow popover. WORKERPEEK1: a click or tap shows a small preview of the worker (native
// Popover API; on a narrow screen a sheet at the bottom), and only its button Open details goes to the full view.
// Its markup is Classic's (web/index.html), its styles are in web/style.css, its data model is worker-strip-model.js.
// Patched in place via keyed() so pulse animations and keyboard focus never reset on live progress updates.
import { keyed } from '/ui/kit/live.js';
import {
  buildStripItems,
  ENGINE_META,
  formatElapsed,
  formatRelative,
  STATE_META,
  stripCapacity,
} from '/ui/app/worker-strip-model.js';

const LOCAL_CHIP_SVG =
  '<svg class="ws-eng-svg" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/></svg>';

const ENGINE_MARK_HTML = {
  claude: '<span class="ws-logo ws-logo-claude" aria-hidden="true"></span>',
  agy: '<span class="ws-logo ws-logo-gemini" aria-hidden="true"></span>',
  codex: '<span class="ws-logo ws-logo-openai" aria-hidden="true"></span>',
  local: LOCAL_CHIP_SVG,
};

const STATE_BADGE_HTML = {
  working: '',
  asks: '?',
  stalled: '!',
  finished: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
  failed: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
};

const HOST_ICONS = {
  laptop:
    '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 5a2 2 0 0 1 2 2v8.5a2 2 0 0 0 .2.9l1.1 2.1a1 1 0 0 1-.9 1.5H3.6a1 1 0 0 1-.9-1.5l1.1-2.1a2 2 0 0 0 .2-.9V7a2 2 0 0 1 2-2z"/><path d="M20 16H4"/></svg>',
  server:
    '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><rect width="20" height="8" x="2" y="2" rx="2"/><rect width="20" height="8" x="2" y="14" rx="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/></svg>',
  box:
    '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>',
};

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * root: what holds the strip and its two popovers. source(): { workers, hostWorkers }. selected(item): is it the one on the
 * screen? open(item), openAll(): where Open details and Workers lead. → { draw(), hide(): its popovers }
 */
export function workerStrip({ root, source, selected, open, openAll }) {
  const find = (id) => root.querySelector(`#${id}`);
  const $strip = find('worker-strip');
  const $wsList = find('ws-list');
  const $wsMore = find('ws-more');
  const $wsAll = find('ws-all');
  const $pop = find('worker-popover');
  const $popIc = find('ws-pop-ic');
  const $popName = find('ws-pop-name');
  const $popState = find('ws-pop-state');
  const $popEngine = find('ws-pop-engine');
  const $popMachine = find('ws-pop-machine');
  const $popTask = find('ws-pop-task');
  const $popNote = find('ws-pop-note');
  const $popQuestion = find('ws-pop-question');
  const $popTiming = find('ws-pop-timing');
  const $popOpenBtn = find('ws-pop-open');
  const $popClose = find('ws-pop-close');
  const $ovPop = find('worker-overflow-popover');
  const $ovTitle = find('ws-ov-title');
  const $ovList = find('ws-ov-list');
  const $ovClose = find('ws-ov-close');

  let allItems = [];
  let overflowItems = [];
  const itemsById = new Map();
  let activePopId = null;
  let activeTrigger = null;
  let popPinned = false;
  let openTimer = null;
  let closeTimer = null;
  let timingTicker = null;
  let lastStripWidth = 0;
  let suppressFocusOpen = false;
  const sheet = matchMedia('(max-width: 800px)');

  function focusWithoutReopen(el) {
    if (!el) return;
    suppressFocusOpen = true;
    el.focus({ preventScroll: true });
    suppressFocusOpen = false;
  }

  function isOpen(el) {
    if (!el) return false;
    try {
      return el.matches(':popover-open');
    } catch {
      return el.hasAttribute('open');
    }
  }

  function safeShow(el) {
    if (!el) return;
    try {
      if (!el.matches(':popover-open')) el.showPopover();
    } catch {
      el.setAttribute('open', '');
    }
  }

  function safeHide(el) {
    if (!el) return;
    try {
      if (el.matches(':popover-open')) el.hidePopover();
    } catch {
      el.removeAttribute('open');
    }
  }

  function positionPopover(popEl, triggerEl) {
    if (!popEl || !triggerEl) return;
    // A narrow screen: the preview is a sheet at the bottom (style.css), wherever the worker's icon is.
    if (popEl === $pop && sheet.matches) {
      popEl.dataset.place = 'sheet';
      popEl.style.left = popEl.style.top = '';
      return;
    }
    const tr = triggerEl.getBoundingClientRect();
    const pr = popEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 10;
    const pad = 10;

    let left = tr.left + tr.width / 2 - pr.width / 2;
    left = Math.max(pad, Math.min(vw - pr.width - pad, left));

    let place = 'above';
    let top = tr.top - pr.height - gap;
    if (top < pad) {
      place = 'below';
      top = Math.min(vh - pr.height - pad, tr.bottom + gap);
    }

    popEl.dataset.place = place;
    popEl.style.left = `${Math.round(left)}px`;
    popEl.style.top = `${Math.round(top)}px`;

    const arrowX = Math.max(16, Math.min(pr.width - 16, tr.left + tr.width / 2 - left));
    popEl.style.setProperty('--arrow-x', `${Math.round(arrowX)}px`);
  }

  function updatePopoverTiming(item) {
    if (!$popTiming || !item) return;
    const now = Date.now();
    const end = item.state === 'finished' || item.state === 'failed';
    say($popTiming, item.kind === 'approval' ? `Asked ${formatRelative(item.createdAt, now)}`
      : end ? `Ran ${formatElapsed(item.createdAt, Date.parse(item.endedAt ?? item.lastProgressAt))} · Ended ${formatRelative(item.endedAt ?? item.lastProgressAt, now)}`
      : `Running ${formatElapsed(item.createdAt, now)} · Last progress ${formatRelative(item.lastProgressAt, now)}`);
  }

  /** Only what changed is written: a screen reader says it once, and marked text stays marked. */
  function say(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }

  function populateWorkerPopover(item) {
    if (!$pop || !item) return;
    const eng = ENGINE_META[item.engine] ?? ENGINE_META.claude;
    const st = STATE_META[item.state] ?? STATE_META.working;
    $pop.dataset.engine = item.engine;
    $pop.dataset.state = item.state;
    if ($popIc.dataset.engine !== item.engine) ($popIc.dataset.engine = item.engine), ($popIc.innerHTML = ENGINE_MARK_HTML[item.engine] ?? ENGINE_MARK_HTML.claude);
    $popIc.title = `${eng.label} (${eng.vendor})`;
    say($popName, item.name);
    $popState.className = `status-chip ${item.state}`;
    say($popState, st.label);
    say($popEngine, item.engineLine);
    $popMachine.className = `host-badge${item.isHost ? '' : ' local-here'}`;
    $popMachine.innerHTML = `${HOST_ICONS[item.hostIcon] ?? HOST_ICONS.box}<span>${item.isHost ? `on ${esc(item.machine)}` : esc(item.machine)}</span>`;
    for (const [el, text] of [[$popTask, item.task], [$popNote, item.note]]) say(el.lastElementChild, text), (el.hidden = !text);
    say($popQuestion, item.question);
    $popQuestion.hidden = !item.question;
    updatePopoverTiming(item);
  }

  function startTimingTicker() {
    clearInterval(timingTicker);
    timingTicker = setInterval(() => {
      if (!activePopId || !isOpen($pop)) return stopTimingTicker();
      const item = itemsById.get(activePopId);
      if (item) updatePopoverTiming(item);
    }, 1000);
  }

  function stopTimingTicker() {
    clearInterval(timingTicker);
    timingTicker = null;
  }

  /** pin: asked for with a click: it stays until it is closed. enter: with the keyboard, which goes into it. */
  function showWorkerPopover(item, triggerEl, { pin = false, enter = false } = {}) {
    if (!$pop || !item || !triggerEl) return;
    clearTimeout(closeTimer);
    clearTimeout(openTimer);
    hideOverflowPopover();

    if (activeTrigger && activeTrigger !== triggerEl) {
      activeTrigger.setAttribute('aria-expanded', 'false');
    }
    activePopId = item.id;
    activeTrigger = triggerEl;
    popPinned = pin;
    triggerEl.setAttribute('aria-expanded', 'true');

    populateWorkerPopover(item);
    if (sheet.matches) $pop.dataset.place = 'sheet'; // before it shows: it slides in from where it will be
    safeShow($pop);
    positionPopover($pop, triggerEl);
    startTimingTicker();
    if (enter) $popOpenBtn.focus({ preventScroll: true });
  }

  function hideWorkerPopover() {
    clearTimeout(openTimer);
    clearTimeout(closeTimer);
    stopTimingTicker();
    safeHide($pop);
    if (activeTrigger) activeTrigger.setAttribute('aria-expanded', 'false');
    activePopId = null;
    activeTrigger = null;
    popPinned = false;
  }

  function scheduleClosePopover(ms = 140) {
    if (popPinned) return;
    clearTimeout(closeTimer);
    closeTimer = setTimeout(hideWorkerPopover, ms);
  }

  function renderOverflowList() {
    if (!$ovList || !$ovTitle) return;
    $ovTitle.textContent = `More workers (+${overflowItems.length})`;
    keyed($ovList, overflowItems, {
      key: (item) => item.id,
      create: (item) => {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'ws-ov-row';
        row.dataset.workerId = item.id;
        const ic = document.createElement('span');
        ic.className = 'ws-pop-ic';
        ic.setAttribute('aria-hidden', 'true');
        const main = document.createElement('span');
        main.className = 'ws-ov-main';
        const title = document.createElement('span');
        title.className = 'ws-ov-title';
        const sub1 = document.createElement('span');
        sub1.className = 'ws-ov-sub';
        const sub2 = document.createElement('span');
        sub2.className = 'ws-ov-sub';
        main.append(title, sub1, sub2);
        const chip = document.createElement('span');
        chip.className = 'status-chip';
        row.append(ic, main, chip);
        row.addEventListener('click', (e) => {
          const id = row.dataset.workerId;
          const cur = itemsById.get(id);
          if (cur) showWorkerPopover(cur, $wsMore, { pin: true, enter: e.detail === 0 });
        });
        return patchOverflowRow(row, item);
      },
      update: patchOverflowRow,
    });
  }

  function patchOverflowRow(row, item) {
    const st = STATE_META[item.state] ?? STATE_META.working;
    row.dataset.workerId = item.id;
    if (row.dataset.engine !== item.engine) {
      row.dataset.engine = item.engine;
      row.children[0].innerHTML = ENGINE_MARK_HTML[item.engine] ?? ENGINE_MARK_HTML.claude;
    }
    const main = row.children[1];
    if (main.children[0].textContent !== item.name) main.children[0].textContent = item.name;
    const meta = `${item.engineLine} · ${item.isHost ? `on ${item.machine}` : item.machine}`;
    if (main.children[1].textContent !== meta) main.children[1].textContent = meta;
    if (main.children[2].textContent !== item.summary) main.children[2].textContent = item.summary;
    const chip = row.children[2];
    const cls = `status-chip ${item.state}`;
    if (chip.className !== cls) chip.className = cls;
    if (chip.textContent !== st.label) chip.textContent = st.label;
    return row;
  }

  function showOverflowPopover() {
    if (!$ovPop || !$wsMore || !overflowItems.length) return;
    hideWorkerPopover();
    renderOverflowList();
    $wsMore.setAttribute('aria-expanded', 'true');
    safeShow($ovPop);
    positionPopover($ovPop, $wsMore);
  }

  function hideOverflowPopover() {
    if (!$ovPop) return;
    safeHide($ovPop);
    $wsMore?.setAttribute('aria-expanded', 'false');
  }

  function openInWorkers(id) {
    hideWorkerPopover();
    hideOverflowPopover();
    open(itemsById.get(id) ?? { id });
    draw();
  }

  function createTile(item) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ws-item';
    btn.dataset.workerId = item.id;
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-controls', 'worker-popover');

    const hostDot = document.createElement('span');
    hostDot.className = 'ws-host-dot';
    hostDot.setAttribute('aria-hidden', 'true');
    hostDot.hidden = true;

    const markSlot = document.createElement('span');
    markSlot.className = 'ws-mark-slot';
    markSlot.setAttribute('aria-hidden', 'true');

    const badge = document.createElement('span');
    badge.className = 'ws-state-badge';
    badge.setAttribute('aria-hidden', 'true');

    btn.append(hostDot, markSlot, badge);

    btn.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'touch' || popPinned) return;
      const cur = itemsById.get(btn.dataset.workerId);
      if (!cur) return;
      clearTimeout(closeTimer);
      clearTimeout(openTimer);
      const delay = activePopId ? 0 : 60;
      openTimer = setTimeout(() => showWorkerPopover(cur, btn, { pin: false }), delay);
    });
    btn.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'touch') return;
      clearTimeout(openTimer);
      scheduleClosePopover(150);
    });
    btn.addEventListener('focus', () => {
      if (suppressFocusOpen || !btn.matches(':focus-visible')) return;
      const cur = itemsById.get(btn.dataset.workerId);
      if (cur) showWorkerPopover(cur, btn, { pin: false });
    });
    btn.addEventListener('blur', (e) => {
      if ($pop?.contains(e.relatedTarget)) return;
      scheduleClosePopover(80);
    });
    btn.addEventListener('click', (e) => {
      const cur = itemsById.get(btn.dataset.workerId);
      if (!cur) return;
      if (popPinned && activePopId === cur.id) return hideWorkerPopover();
      showWorkerPopover(cur, btn, { pin: true, enter: e.detail === 0 });
    });

    return patchTile(btn, item);
  }

  function patchTile(btn, item) {
    const st = STATE_META[item.state] ?? STATE_META.working;
    btn.dataset.workerId = item.id;
    if (btn.dataset.engine !== item.engine) {
      btn.dataset.engine = item.engine;
      btn.children[1].innerHTML = ENGINE_MARK_HTML[item.engine] ?? ENGINE_MARK_HTML.claude;
    }
    if (btn.dataset.state !== item.state) {
      btn.dataset.state = item.state;
      const badge = btn.children[2];
      badge.className = `ws-state-badge ${item.state}`;
      badge.innerHTML = STATE_BADGE_HTML[item.state] ?? '';
    }
    const hostDot = btn.children[0];
    if (item.isHost) {
      if (hostDot.hidden || hostDot.dataset.icon !== item.hostIcon) {
        hostDot.hidden = false;
        hostDot.dataset.icon = item.hostIcon;
        hostDot.innerHTML = HOST_ICONS[item.hostIcon] ?? HOST_ICONS.server;
      }
    } else if (!hostDot.hidden) {
      hostDot.hidden = true;
    }

    const chosen = selected(item);
    btn.classList.toggle('is-selected', chosen);

    const aria = `${item.name}: ${item.engineLine}, ${item.isHost ? `on ${item.machine}` : item.machine}, ${st.label}. ${item.summary}`;
    if (btn.getAttribute('aria-label') !== aria) btn.setAttribute('aria-label', aria);

    return btn;
  }

  function computeCapacity() {
    const coarse = matchMedia('(pointer: coarse)').matches;
    const narrow = window.innerWidth <= 800;
    const width = lastStripWidth || $strip?.getBoundingClientRect().width || 0;
    return stripCapacity(width, coarse, narrow);
  }

  function draw() {
    if (!$strip || !$wsList) return;
    allItems = buildStripItems(source());
    itemsById.clear();
    for (const item of allItems) itemsById.set(item.id, item);

    if (!allItems.length) {
      $strip.hidden = true;
      if (activePopId) hideWorkerPopover();
      if (isOpen($ovPop)) hideOverflowPopover();
      keyed($wsList, [], { key: (x) => x.id, create: createTile, update: patchTile });
      return;
    }

    $strip.hidden = false;
    const cap = computeCapacity();
    const visible = allItems.length > cap ? allItems.slice(0, cap) : allItems;
    overflowItems = allItems.length > cap ? allItems.slice(cap) : [];

    keyed($wsList, visible, {
      key: (item) => item.id,
      create: createTile,
      update: patchTile,
    });

    if ($wsMore) {
      const hasMore = overflowItems.length > 0;
      $wsMore.hidden = !hasMore;
      if (hasMore) {
        const label = `+${overflowItems.length}`;
        if ($wsMore.textContent !== label) $wsMore.textContent = label;
        $wsMore.title = `${overflowItems.length} more worker${overflowItems.length === 1 ? '' : 's'}`;
        $wsMore.setAttribute('aria-label', `${overflowItems.length} more worker${overflowItems.length === 1 ? '' : 's'}`);
      } else if (isOpen($ovPop)) {
        hideOverflowPopover();
      }
    }

    if (isOpen($ovPop)) {
      renderOverflowList();
      if ($wsMore && !$wsMore.hidden) positionPopover($ovPop, $wsMore);
    }

    if (activePopId && isOpen($pop)) {
      const cur = itemsById.get(activePopId);
      const trigger = $wsList.querySelector(`.ws-item[data-worker-id="${CSS.escape(activePopId)}"]`) ?? ($wsMore?.hidden === false ? $wsMore : null);
      if (cur && trigger) {
        if (activeTrigger !== trigger) activeTrigger?.setAttribute('aria-expanded', 'false'), trigger.setAttribute('aria-expanded', 'true');
        activeTrigger = trigger;
        populateWorkerPopover(cur);
        positionPopover($pop, trigger);
      } else {
        hideWorkerPopover();
      }
    }
  }

  // ---------------- events ----------------

  if ($pop) {
    $pop.addEventListener('pointerenter', () => clearTimeout(closeTimer));
    $pop.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'touch') return;
      scheduleClosePopover(140);
    });
    $pop.addEventListener('focusout', (e) => {
      if (popPinned) return;
      if ($pop.contains(e.relatedTarget) || activeTrigger?.contains(e.relatedTarget)) return;
      scheduleClosePopover(80);
    });
  }

  $popClose?.addEventListener('click', () => {
    const t = activeTrigger;
    hideWorkerPopover();
    focusWithoutReopen(t);
  });

  $popOpenBtn?.addEventListener('click', () => {
    const id = activePopId;
    if (id) openInWorkers(id);
  });

  $wsMore?.addEventListener('click', () => {
    if (isOpen($ovPop)) hideOverflowPopover();
    else showOverflowPopover();
  });

  $ovClose?.addEventListener('click', () => {
    hideOverflowPopover();
    $wsMore?.focus({ preventScroll: true });
  });

  $wsAll?.addEventListener('click', () => {
    hideWorkerPopover();
    hideOverflowPopover();
    openAll();
  });

  $wsList?.addEventListener('keydown', (e) => {
    const items = [...$wsList.querySelectorAll('.ws-item')];
    const i = items.indexOf(document.activeElement);
    if (i < 0) return;
    let next = null;
    if (e.key === 'ArrowRight') next = items[Math.min(items.length - 1, i + 1)];
    else if (e.key === 'ArrowLeft') next = items[Math.max(0, i - 1)];
    else if (e.key === 'Home') next = items[0];
    else if (e.key === 'End') next = items[items.length - 1];
    if (next) {
      e.preventDefault();
      next.focus();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (isOpen($pop)) {
      // Asked for with a click: this press is for it alone, not also for a recording or the full screen.
      if (popPinned) e.preventDefault(), e.stopPropagation();
      const t = activeTrigger;
      hideWorkerPopover();
      focusWithoutReopen(t);
    } else if (isOpen($ovPop)) {
      hideOverflowPopover();
      $wsMore?.focus({ preventScroll: true });
    }
  }, true);

  // A click into a page on the canvas is outside too, but only the focus says so.
  window.addEventListener('blur', () => isOpen($pop) && setTimeout(() => document.activeElement?.tagName === 'IFRAME' && hideWorkerPopover()));

  // Beside the sheet the page is dimmed: a tap there closes it and does nothing else. (A popover's backdrop lets taps through.)
  window.addEventListener('pointerdown', (e) => {
    if (!isOpen($pop) || $pop.dataset.place !== 'sheet' || $pop.contains(e.target)) return;
    e.stopPropagation();
    hideWorkerPopover();
    const drop = (c) => (c.preventDefault(), c.stopPropagation());
    window.addEventListener('click', drop, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', drop, true), 700);
  }, true);

  document.addEventListener('pointerdown', (e) => {
    if (isOpen($pop) && !$pop.contains(e.target) && !activeTrigger?.contains(e.target)) {
      hideWorkerPopover();
    }
    if (isOpen($ovPop) && !$ovPop.contains(e.target) && !$wsMore?.contains(e.target)) {
      hideOverflowPopover();
    }
  });

  window.addEventListener('resize', () => {
    if ($strip && !$strip.hidden) {
      const w = Math.round($strip.getBoundingClientRect().width);
      if (w && w !== lastStripWidth) {
        lastStripWidth = w;
        draw();
      }
    }
    if (isOpen($pop) && activeTrigger) positionPopover($pop, activeTrigger);
    if (isOpen($ovPop) && $wsMore) positionPopover($ovPop, $wsMore);
  });

  $wsList?.addEventListener(
    'scroll',
    () => {
      if (isOpen($pop) && activeTrigger) positionPopover($pop, activeTrigger);
    },
    { passive: true },
  );

  if ($strip && 'ResizeObserver' in window) {
    new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect?.width ?? 0);
      if (w > 0 && Math.abs(w - lastStripWidth) >= 8) {
        lastStripWidth = w;
        if (allItems.length) draw();
      }
      if (isOpen($pop) && activeTrigger) positionPopover($pop, activeTrigger);
      if (isOpen($ovPop) && $wsMore) positionPopover($ovPop, $wsMore);
    }).observe($strip);
  }

  return { draw, hide: () => (hideWorkerPopover(), hideOverflowPopover()) };
}
