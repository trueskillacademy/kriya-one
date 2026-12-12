// The Agent console view (⋯ → Agent console; "Terminal" before 0.4.17, which is now the developer terminal,
// web/app/devterm.js): a read-only mirror of the assistant's session (its engine by name: Claude Code, Antigravity,
// Codex, …, web/app/engine-name.js), and the screen box and its poller
// that the workers' detail uses too (termBox, termPoller).
import { followScroll } from '/ui/kit/live.js';
import { api } from '/ui/app/api.js';
import { registerView, setViewTimer } from '/ui/app/canvas.js';
import { $body, h } from '/ui/app/dom.js';
import { consoleBanner } from '/ui/app/engine-name.js';
import { S } from '/ui/app/state.js';

/**
 * A terminal screen in its own scroll box: { el, term, follow, set(text) }. It follows new output only while the
 * reader is at the bottom; scrolled up it stays put and a "Jump to latest" pill shows (web/kit/live.js). set(text)
 * appends when the new screen continues the old one, leaves the DOM alone when nothing changed, and replaces the text
 * only when the screen was redrawn.
 */
export function termBox(label = 'Terminal output') {
  // Focusable, so the keyboard can scroll it; a region, not a live one: its output is not read out as it streams.
  const term = h('pre', { class: 'term', tabindex: '0', role: 'region', 'aria-label': label, 'data-kriya-keys': 'capture' }, '…');
  const el = h('div', { class: 'k-follow term-box' }, term);
  const follow = followScroll(term, { pill: true });
  let shown = null;
  const set = (text) => {
    if (text === shown) return;
    follow.update(() => {
      if (shown && text.startsWith(shown)) term.append(text.slice(shown.length));
      else term.textContent = text;
    });
    shown = text;
  };
  return { el, term, follow, set };
}

/** A poll that mirrors a tmux screen into a termBox (the assistant's here, a worker's in workers.js). */
export function termPoller(box, fetchScreen, empty = '(no session)') {
  return async () => {
    const screen = await fetchScreen();
    if (screen === null) return;
    box.set(screen.trimEnd() || empty);
  };
}

// The view stays mounted while it is open: a repaint of the canvas (new state, a reconnect) keeps the box, its text
// and where the reader is.
let view = null; // { el, box, poll, tmux, lead }
function renderTerminal() {
  const tmux = S.config.tmux ?? '';
  if (!view || view.tmux !== tmux) {
    view?.box.follow.destroy();
    const box = termBox('The assistant’s terminal (read-only)');
    let exitedOnDown = false;
    const keysBtn = h('button', {
      type: 'button',
      class: 'ghost small keys-exit',
      'data-kriya-keys-exit': 'console',
      'aria-pressed': 'false',
      onclick: () => {
        if (exitedOnDown) return void (exitedOnDown = false);
        if (box.term === document.activeElement || box.term.contains(document.activeElement)) {
          keysBtn.focus({ preventScroll: true });
          syncKeys();
        } else {
          box.term.focus();
        }
      },
    });
    const syncKeys = () => {
      const inside = box.term === document.activeElement || box.term.contains(document.activeElement);
      keysBtn.classList.toggle('on', inside);
      keysBtn.setAttribute('aria-pressed', String(inside));
      keysBtn.title = inside
        ? 'All keys go to the Agent console. Click here, click outside, or press Ctrl+Shift+Esc to use Kriya shortcuts again.'
        : 'Kriya shortcuts are active. Click inside the console to scroll it with the keyboard.';
      keysBtn.replaceChildren(...[
        inside ? 'Exit console keys' : 'Kriya shortcuts on',
        inside ? h('kbd', { class: 'k-kbd' }, 'Ctrl+Shift+Esc') : null,
      ].filter(Boolean));
    };
    box.term.addEventListener('focus', syncKeys);
    box.term.addEventListener('blur', () => queueMicrotask(syncKeys));
    keysBtn.addEventListener('pointerdown', (e) => {
      exitedOnDown = box.term === document.activeElement || box.term.contains(document.activeElement);
      if (exitedOnDown) {
        e.preventDefault();
        keysBtn.focus({ preventScroll: true });
        syncKeys();
      }
    });
    syncKeys();
    const lead = h('span', { 'data-console-lead': '' });
    view = {
      tmux,
      box,
      lead,
      el: h('div', { class: 'view term-wrap' },
        h('div', { class: 'term-bar' },
          h('div', { class: 'small muted', 'data-console-banner': '' }, lead, h('code', {}, tmux)),
          keysBtn),
        box.el),
      poll: termPoller(box, async () => (await api('/api/master/screen').catch(() => null))?.screen ?? null, '(not running)'),
    };
  }
  // The engine can change while the view is open (Settings → Assistant): the banner follows it on every repaint.
  const banner = consoleBanner(S.master?.harness);
  if (view.lead.textContent !== banner) view.lead.textContent = banner;
  view.lead.dataset.harness = S.master?.harness ?? '';
  if (view.el.parentNode !== $body) {
    $body.replaceChildren(view.el);
    view.box.follow.toBottom(); // back in the page: at the newest output again
  }
  view.poll();
  setViewTimer(setInterval(view.poll, 1500));
}
registerView('console', renderTerminal);
