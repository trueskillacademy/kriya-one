// NAT-BROWSER1 (0.5.3) · the assistant's web browser in Setup: which one it uses (an installed Chrome, Edge, Brave or
// Chromium, or Kriya's own Chromium), or "Browser: not installed — <why> — Retry" when this computer has none and the
// install could not get Kriya's own (S.browser from /api/one/state: server/browserinstall.ts). Retry →
// POST /api/one/browser/install; while it installs, the card looks again every few seconds.
import { chip, copyButton, disclosure } from '../../kit/kit.js';
import { api } from '../core.js';
import { reload, render } from '../state.js';
import { busy, h, msg, say } from '../ui.js';

const HEAD = {
  failed: 'Browser: not installed',
  missing: 'Browser: not installed yet',
  installing: 'Browser: installing Kriya’s own Chromium…',
};

/** One line: "Web browser: Google Chrome (installed on this computer)". */
export function browserLine(b) {
  return h('p', { class: 'muted small br-line', 'data-browser-state': b.state }, 'The assistant’s web browser: ', h('b', {}, b.label));
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

let poll = null;
/** The step when there is no browser (b.state: failed | missing | installing). */
export function browserStep(b, { where = 'setup' } = {}) {
  const $m = msg();
  const fixCmd = b.fixCmd;
  const cannotStart = b.state === 'failed' && !!(fixCmd || b.detail || b.path);
  const heading = cannotStart ? 'Browser: cannot start' : (HEAD[b.state] ?? HEAD.failed);
  const retry = h('button', { type: 'button', class: 'primary', 'data-act': 'browser-retry', onclick: (ev) => busy(ev.currentTarget, async () => {
    try {
      await api('/api/one/browser/install', {});
      await reload();
      render();
    } catch (err) {
      say($m, err.message, 'err');
    }
  }) }, b.state === 'failed' ? 'Retry' : 'Install now');
  if (b.state === 'installing' && !poll) {
    poll = setTimeout(async () => {
      poll = null;
      if (!document.querySelector(`[data-browser-step][data-browser-where="${where}"]`)) return;
      await reload().catch(() => {});
      render();
    }, 4000);
  }
  return h(
    'section',
    { class: 'card br-step', 'data-browser-step': b.state, 'data-browser-where': where, 'aria-labelledby': `br-title-${where}` },
    h('div', { class: 'sb-head' }, chip(b.state === 'installing' ? 'Downloading' : fixCmd ? 'Missing libraries' : cannotStart ? 'Can’t start' : 'No browser', b.state === 'installing' ? 'info' : 'warn', { dot: true }), h('h2', { id: `br-title-${where}` }, heading)),
    h('p', { 'data-browser-why': '' }, b.state === 'installing'
      ? `No Chrome, Chromium, Edge or Brave was found on this computer, so Kriya is downloading its own Chromium (about 300 MB, once) for the assistant’s web browser.`
      : cap(b.why || 'No browser was found on this computer.')),
    b.state === 'failed' && fixCmd
      ? h(
          'div',
          { class: 'sb-how', 'data-browser-fix': '' },
          h('p', { class: 'small' }, 'Run this in a Terminal, then press Retry:'),
          h('div', { class: 'sb-cmd' }, h('code', { 'data-browser-fix-cmd': '' }, fixCmd), copyButton({ text: fixCmd, attrs: { 'data-act': 'browser-copy-fix' } })),
        )
      : null,
    b.state === 'installing' ? null : h('p', { class: 'muted small' }, 'Everything else works. Install Google Chrome, Microsoft Edge or Brave and Kriya uses it, or let Kriya download its own Chromium (about 300 MB).'),
    b.state === 'installing' ? null : h('div', { class: 'row' }, retry),
    $m,
    b.state === 'failed' && b.detail ? disclosure({ summary: 'What Kriya found', attrs: { 'data-browser-found': '' } }, h('p', { class: 'small' }, h('code', {}, b.detail))) : null,
  );
}
