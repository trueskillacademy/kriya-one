// NAT-PROG1: shared client-side download progress store, SSE subscriber, progress cards, and top-bar status chip.
// Works on both the main control panel (fed by /api/events 'downloads' messages) and Setup/Settings
// (fed by /api/one/downloads/events once signed in). Zero top-level network calls (lint-pending-calls clean).
import { icon } from '/ui/icons.js';
import { chipSummary, formatProgressStats } from '/ui/downloads-model.js';

let currentItems = [];
const subscribers = new Set();

export function getDownloads() {
  return currentItems;
}

export function getDownload(id) {
  return currentItems.find((x) => x.id === id) ?? null;
}

export function applyDownloads(items) {
  currentItems = Array.isArray(items) ? items : [];
  for (const fn of subscribers) {
    try {
      fn(currentItems);
    } catch {}
  }
}

export function onDownloads(fn) {
  subscribers.add(fn);
  try {
    fn(currentItems);
  } catch {}
  return () => subscribers.delete(fn);
}

let stream = null;
let reconnectTimer = null;

/** Open the SSE stream on Setup/Settings pages (call only once signed in, never while pending). */
export function connectDownloadsStream({ fetchImpl = fetch } = {}) {
  if (stream && stream.readyState !== EventSource.CLOSED) return;
  if (typeof EventSource === 'undefined') return;
  clearTimeout(reconnectTimer);
  const src = (stream = new EventSource('/api/one/downloads/events'));
  src.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg?.type === 'downloads' && Array.isArray(msg.items)) applyDownloads(msg.items);
    } catch {}
  };
  src.onerror = () => {
    if (src !== stream) return;
    if (src.readyState === EventSource.CLOSED) {
      stream = null;
      reconnectTimer = setTimeout(() => {
        if (document.visibilityState !== 'hidden') connectDownloadsStream({ fetchImpl });
      }, 3000);
    }
  };
  // Initial snapshot fallback in case SSE takes a beat.
  void fetchImpl('/api/one/downloads', { credentials: 'same-origin' })
    .then((r) => (r && r.ok ? r.json() : null))
    .then((j) => {
      if (j && Array.isArray(j.items)) applyDownloads(j.items);
    })
    .catch(() => {});
}

async function defaultPost(call, url, body = {}) {
  const r = await call(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (r && typeof r.ok === 'boolean' && !r.ok) {
    let msg = `HTTP ${r.status}`;
    try {
      const j = await r.json();
      if (j?.error) msg = j.error;
    } catch {}
    throw new Error(msg);
  }
  return r;
}

function el(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k in node && k !== 'role' && !k.includes('-')) node[k] = v;
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
  return node;
}

/** Render a single download progress card (name, MB done/total, %, speed, ETA, clear failure reason + Try again). */
export function renderDownloadCard(item, { call = fetch, onRetry = null, onDismiss = null, compact = false } = {}) {
  const stats = formatProgressStats(item);
  const stateLabel =
    item.state === 'downloading'
      ? 'Downloading'
      : item.state === 'installing'
        ? 'Installing'
        : item.state === 'done'
          ? 'Ready'
          : 'Failed';
  const icName = item.state === 'failed' ? 'triangle-alert' : item.state === 'done' ? 'check' : 'download';
  const indeterminate = item.state === 'installing' || (item.state === 'downloading' && item.pct == null);
  const pctVal = item.state === 'done' ? 100 : typeof item.pct === 'number' ? Math.max(0, Math.min(100, Math.round(item.pct))) : 0;

  const $track = el(
    'div',
    {
      class: `dl-track${indeterminate ? ' indeterminate' : ''}`,
      role: 'progressbar',
      'aria-label': `${item.name} download progress`,
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      ...(indeterminate ? {} : { 'aria-valuenow': String(pctVal) }),
    },
    el('span', { class: 'dl-fill', style: `--dl-p:${pctVal}%` }),
  );

  const $err =
    item.state === 'failed' && item.error
      ? el(
          'div',
          { class: 'dl-err', role: 'alert', 'data-dl-reason': item.error.reason || 'unknown' },
          el('div', { class: 'dl-err-title' }, item.error.title || 'Download failed'),
          item.error.hint ? el('div', { class: 'dl-err-hint' }, item.error.hint) : null,
          item.error.detail && item.error.detail !== item.error.title
            ? el('div', { class: 'dl-err-detail' }, item.error.detail)
            : null,
        )
      : null;

  const canRetry = item.state === 'failed' && (typeof onRetry === 'function' || !!item.retryTarget);
  const $retryBtn = canRetry
    ? el(
        'button',
        {
          type: 'button',
          class: 'primary dl-retry',
          'data-act': 'dl-retry',
          'data-dl-id': item.id,
          onclick: async (ev) => {
            const btn = ev.currentTarget;
            btn.disabled = true;
            const prev = btn.textContent;
            btn.textContent = 'Trying again…';
            try {
              if (typeof onRetry === 'function') await onRetry(item);
              else if (item.retryTarget) await defaultPost(call, item.retryTarget, {});
            } catch {
              // Server emits the updated failed state over SSE.
            } finally {
              if (btn.isConnected) {
                btn.disabled = false;
                btn.textContent = prev;
              }
            }
          },
        },
        'Try again',
      )
    : null;

  const $dismissBtn =
    (item.state === 'failed' || item.state === 'done') && onDismiss
      ? el(
          'button',
          {
            type: 'button',
            class: 'dl-dismiss',
            'data-act': 'dl-dismiss',
            onclick: () => onDismiss(item),
          },
          'Dismiss',
        )
      : null;

  const $metaParts = [];
  if (stats.summary) $metaParts.push(el('span', { class: 'dl-stats', 'data-dl-stats': '' }, stats.summary));
  if (item.step && item.state !== 'failed') $metaParts.push(el('span', { class: 'dl-step' }, item.step));

  return el(
    'div',
    {
      class: `dl-card${compact ? ' dl-compact' : ''}`,
      'data-dl-id': item.id,
      'data-state': item.state,
      role: item.state === 'failed' ? 'region' : 'status',
      'aria-label': `${item.name} ${stateLabel.toLowerCase()}`,
    },
    el(
      'div',
      { class: 'dl-head' },
      el('div', { class: 'dl-title-wrap' }, icon(icName), el('span', { class: 'dl-name' }, item.name)),
      el('span', { class: 'dl-state' }, stateLabel),
    ),
    item.state !== 'failed' ? $track : null,
    $metaParts.length ? el('div', { class: 'dl-meta' }, ...$metaParts) : null,
    $err,
    $retryBtn || $dismissBtn ? el('div', { class: 'dl-actions' }, $retryBtn, $dismissBtn) : null,
  );
}

/**
 * Self-updating slot that renders matching active or failed downloads in Setup / Settings cards.
 * Hides automatically when no matching downloads are active/failed (unless `showDone: true`).
 */
export function liveDownloadSlot({
  id = null,
  match = null,
  call = fetch,
  onRetry = null,
  onDone = null,
  compact = false,
  showDone = false,
  dataKey = null,
} = {}) {
  const $slot = el('div', { class: 'dl-slot', hidden: true, ...(dataKey ? { 'data-key': dataKey } : {}) });
  let prevStates = new Map();
  let lastSig = '';

  const filterFn = (it) => {
    if (id && it.id !== id) return false;
    if (match && !match(it)) return false;
    if (!showDone && it.state === 'done') return false;
    return true;
  };

  const paint = (items) => {
    // Detect transition into 'done' so host cards can refresh their installed state cleanly.
    for (const it of items) {
      if ((id && it.id !== id) || (match && !match(it))) continue;
      const prev = prevStates.get(it.id);
      if (prev && prev !== 'done' && it.state === 'done') onDone?.(it);
      prevStates.set(it.id, it.state);
    }
    const list = items.filter(filterFn);
    const sig = JSON.stringify(list);
    if (sig === lastSig) return;
    lastSig = sig;
    $slot.hidden = list.length === 0;
    if (!list.length) {
      if ($slot.firstChild) $slot.replaceChildren();
      return;
    }
    $slot.replaceChildren(
      ...list.map((it) =>
        renderDownloadCard(it, {
          call,
          onRetry,
          compact,
        }),
      ),
    );
  };

  const off = onDownloads(paint);
  $slot.destroy = off;
  return $slot;
}

function safeShow(elNode) {
  try {
    if (!elNode.matches(':popover-open')) elNode.showPopover();
  } catch {
    elNode.setAttribute('open', '');
  }
}

function safeHide(elNode) {
  try {
    if (elNode.matches(':popover-open')) elNode.hidePopover();
  } catch {
    elNode.removeAttribute('open');
  }
}

function isOpen(elNode) {
  try {
    return elNode.matches(':popover-open');
  } catch {
    return elNode.hasAttribute('open');
  }
}

/** Top-bar status chip + popover showing active & failed downloads with MB, %, speed, ETA, and Try again. */
export function downloadStatusChip({ call = fetch, cls = 'chip' } = {}) {
  const $chip = el('button', {
    type: 'button',
    id: 'one-downloads',
    class: `${cls} one-dl`,
    hidden: true,
    'aria-haspopup': 'dialog',
    'aria-expanded': 'false',
    'aria-controls': 'downloads-popover',
  });
  const $dot = el('span', { class: 'dl-chip-dot', 'aria-hidden': 'true' });
  const $ic = el('span', { class: 'dl-chip-ic', 'aria-hidden': 'true' }, icon('download'));
  const $lbl = el('b', { class: 'dl-chip-lbl' });
  $chip.append($dot, $ic, $lbl);

  let $pop = document.getElementById('downloads-popover');
  let $body = $pop?.querySelector('.dl-pop-body');
  if (!$pop) {
    $body = el('div', { class: 'dl-pop-body' });
    const $close = el(
      'button',
      {
        type: 'button',
        class: 'dl-pop-close',
        'aria-label': 'Close downloads',
        onclick: () => hidePop(),
      },
      icon('x'),
    );
    $pop = el(
      'div',
      { id: 'downloads-popover', class: 'dl-pop', popover: 'manual', role: 'dialog', 'aria-label': 'Downloads' },
      el('div', { class: 'dl-pop-head' }, el('span', {}, 'Downloads'), $close),
      $body,
    );
    document.body.append($pop);
  }

  const positionPop = () => {
    if (!$pop || !isOpen($pop)) return;
    const r = $chip.getBoundingClientRect();
    const pr = $pop.getBoundingClientRect();
    const left = Math.max(10, Math.min(window.innerWidth - pr.width - 10, r.right - pr.width));
    const top = Math.min(window.innerHeight - pr.height - 10, r.bottom + 8);
    $pop.style.left = `${Math.round(left)}px`;
    $pop.style.top = `${Math.round(top)}px`;
  };

  const hidePop = () => {
    if (!$pop) return;
    safeHide($pop);
    $chip.setAttribute('aria-expanded', 'false');
  };

  const dismissItem = async (item) => {
    try {
      const r = await defaultPost(call, '/api/one/downloads/dismiss', { id: item.id });
      const j = await r?.json?.().catch(() => null);
      if (j?.items) applyDownloads(j.items);
      else applyDownloads(getDownloads().filter((x) => x.id !== item.id));
    } catch {
      applyDownloads(getDownloads().filter((x) => x.id !== item.id));
    }
  };

  const paintPop = (items) => {
    if (!$body) return;
    const shown = items.filter((x) => x.state !== 'done' || Date.now() - (x.finishedAt ?? 0) < 60_000);
    if (!shown.length) {
      $body.replaceChildren(el('p', { class: 'dl-pop-empty' }, 'No active downloads.'));
      return;
    }
    $body.replaceChildren(
      ...shown.map((it) =>
        renderDownloadCard(it, {
          call,
          onDismiss: dismissItem,
          compact: true,
        }),
      ),
    );
  };

  const paintChip = (items) => {
    const sum = chipSummary(items);
    if (!sum) {
      $chip.hidden = true;
      $chip.dataset.dlState = '';
      if (isOpen($pop)) hidePop();
      return;
    }
    $chip.hidden = false;
    $chip.dataset.dlState = sum.state;
    $ic.replaceChildren(icon(sum.state === 'failed' ? 'triangle-alert' : 'download'));
    $lbl.textContent = sum.label;
    const first = items.find((x) => x.state === 'downloading' || x.state === 'installing') ?? items.find((x) => x.state === 'failed');
    const tipStats = first ? formatProgressStats(first).summary : '';
    $chip.title = first
      ? `${first.name}${tipStats ? ` · ${tipStats}` : ''}${first.error ? ` — ${first.error.title}` : ''}`
      : sum.label;
    $chip.setAttribute('aria-label', `Downloads: ${sum.label}`);
    if (isOpen($pop)) {
      paintPop(items);
      positionPop();
    }
  };

  $chip.addEventListener('click', () => {
    if (isOpen($pop)) {
      hidePop();
    } else {
      paintPop(getDownloads());
      $chip.setAttribute('aria-expanded', 'true');
      safeShow($pop);
      positionPop();
    }
  });

  document.addEventListener('pointerdown', (e) => {
    if (isOpen($pop) && !$pop.contains(e.target) && !$chip.contains(e.target)) hidePop();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen($pop)) {
      hidePop();
      $chip.focus({ preventScroll: true });
    }
  });
  window.addEventListener('resize', positionPop);

  onDownloads(paintChip);
  return $chip;
}
