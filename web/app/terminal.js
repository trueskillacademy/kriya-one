// The Agent console view (⋯ → Agent console; "Terminal" before 0.4.17, which is now the developer terminal,
// web/app/devterm.js): a read-only mirror of the assistant's session (its engine by name: Claude Code, Antigravity,
// Codex, …, web/app/engine-name.js), and the screen box and its poller
// that the workers' detail uses too (termbox.js).
import { api } from '/ui/app/api.js';
import { registerView, setViewTimer } from '/ui/app/canvas.js';
import { $body, h } from '/ui/app/dom.js';
import { consoleBanner } from '/ui/app/engine-name.js';
import { S } from '/ui/app/state.js';
import { termBox, termPoller } from '/ui/app/termbox.js';

export { consoleClasses, termBox, termPoller } from '/ui/app/termbox.js';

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
    // NAT-AGY4: verbose by default; the choice is kept (this browser).
    const modeBtn = h('button', {
      type: 'button',
      class: 'ghost small console-mode',
      'data-console-mode': '',
      onclick: () => {
        try {
          localStorage.setItem('upa.consoleCompact', box.term.classList.contains('compact') ? '0' : '1');
        } catch {}
        syncMode();
      },
    });
    const syncMode = () => {
      let compact = false;
      try {
        compact = localStorage.getItem('upa.consoleCompact') === '1';
      } catch {}
      box.term.classList.toggle('compact', compact);
      modeBtn.setAttribute('aria-pressed', String(!compact));
      modeBtn.textContent = compact ? 'Compact' : 'Verbose';
      modeBtn.title = compact
        ? 'Compact: tool calls, text and errors. Click for every detail (tool output, usage per call, thinking).'
        : 'Verbose: tool output, usage per call, context and thinking. Click for the compact view.';
    };
    syncMode();
    const lead = h('span', { 'data-console-lead': '' });
    view = {
      tmux,
      box,
      lead,
      modeBtn,
      el: h('div', { class: 'view term-wrap' },
        h('div', { class: 'term-bar' },
          h('div', { class: 'small muted', 'data-console-banner': '' }, lead, h('code', {}, tmux)),
          h('div', { class: 'term-tools' }, modeBtn, keysBtn)),
        box.el),
      poll: termPoller(box, async () => (await api('/api/master/screen').catch(() => null))?.screen ?? null, '(not running)'),
    };
  }
  // The engine can change while the view is open (Settings → Assistant): the banner follows it on every repaint.
  const banner = consoleBanner(S.master?.harness);
  if (view.lead.textContent !== banner) view.lead.textContent = banner;
  view.lead.dataset.harness = S.master?.harness ?? '';
  // An engine without a TUI (Antigravity, Codex) sends styled lines and has the compact/verbose toggle; Claude Code's
  // own TUI is mirrored as it is.
  const rich = !!S.master?.harness && S.master.harness !== 'claude';
  view.box.setRich(rich);
  view.modeBtn.hidden = !rich;
  view.modeBtn.style.display = rich ? '' : 'none'; // .ghost sets its own display
  if (view.el.parentNode !== $body) {
    $body.replaceChildren(view.el);
    view.box.follow.toBottom(); // back in the page: at the newest output again
  }
  view.poll();
  setViewTimer(setInterval(view.poll, 1500));
}
registerView('console', renderTerminal);
