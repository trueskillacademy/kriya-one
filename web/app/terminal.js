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

// NAT-AGY4 · An engine without a TUI (Antigravity, Codex) sends its console as lines that open with a glyph
// (server/codexproto.ts says which): each line is styled by it, and the compact mode hides the detail lines (tool
// output, usage, session facts, thinking text, the long part of a prompt). Continuation lines (indented, no glyph)
// belong to the line above.
const GLYPHS = [
  ['╭─', 'turn'], ['╰─', 'turn'], ['❯', 'prompt'], ['●', 'text'], ['✻', 'think'], ['┆', 'think-body v'], ['⏺', 'tool'],
  ['⎿', 'result'], ['│', 'out v'], ['∑', 'usage v'], ['◇', 'meta v'], ['✗', 'err'], ['⚠', 'warn'], ['↻', 'retry'],
  ['⇄', 'mark'], ['⟲', 'mark'], ['⏹', 'mark'], ['⋯', 'live'],
];
const BLOCKS = new Set(['prompt', 'text', 'think', 'err', 'warn', 'mark', 'retry']);
/** The classes of each console line (acl-<kind>; acl-v: a detail the compact mode hides). */
export function consoleClasses(lines) {
  const out = [];
  let block = 'plain';
  let n = 0;
  for (const l of lines) {
    const t = l.trimStart();
    const g = t ? GLYPHS.find(([p]) => t.startsWith(p)) : null;
    let kind;
    if (g) {
      kind = g[1];
      if (kind === 'result' && /^⎿ ✗/.test(t)) kind = 'result err';
      if (kind === 'out v' && /^│ \+ /.test(t)) kind = 'add v';
      if (kind === 'out v' && /^│ - /.test(t)) kind = 'del v';
      block = BLOCKS.has(kind) ? kind : 'plain';
      n = 0;
    } else {
      n++;
      // A long prompt (a carried-over conversation) shows its first lines in the compact mode.
      kind = block === 'prompt' && n > 3 ? 'prompt v' : block;
    }
    out.push(kind.split(' ').map((k) => (k === 'v' ? 'acl-v' : `acl-${k}`)).join(' '));
  }
  return out;
}

/**
 * A terminal screen in its own scroll box: { el, term, follow, set(text), setRich(on) }. It follows new output only
 * while the reader is at the bottom; scrolled up it stays put and a "Jump to latest" pill shows (web/kit/live.js).
 * set(text) appends when the new screen continues the old one, leaves the DOM alone when nothing changed, and
 * replaces the text only when the screen was redrawn. Rich (NAT-AGY4): one styled line per row, the rows from the
 * first changed one redrawn.
 */
export function termBox(label = 'Terminal output', { rich = false } = {}) {
  // Focusable, so the keyboard can scroll it; a region, not a live one: its output is not read out as it streams.
  const term = h('pre', { class: 'term', tabindex: '0', role: 'region', 'aria-label': label, 'data-kriya-keys': 'capture' }, '…');
  const el = h('div', { class: 'k-follow term-box' }, term);
  const follow = followScroll(term, { pill: true });
  let shown = null;
  let rows = []; // rich: the lines shown, one span each
  const paint = (text) => {
    if (!rich) {
      if (shown && text.startsWith(shown) && !term.querySelector('.acl')) term.append(text.slice(shown.length));
      else term.textContent = text;
      rows = [];
      return;
    }
    const lines = text.split('\n');
    const cls = consoleClasses(lines);
    if (!term.querySelector('.acl')) (term.textContent = ''), (rows = []);
    let i = 0;
    while (i < rows.length && i < lines.length && rows[i].text === lines[i] && rows[i].cls === cls[i]) i++;
    for (const r of rows.splice(i)) r.el.remove();
    for (let k = i; k < lines.length; k++) {
      const span = h('span', { class: `acl ${cls[k]}` }, lines[k] + (k < lines.length - 1 ? '\n' : ''));
      // The newline of the line before a new one (the last line has none).
      if (k > 0 && rows[k - 1] && !rows[k - 1].el.textContent.endsWith('\n')) rows[k - 1].el.append('\n');
      term.append(span);
      rows.push({ text: lines[k], cls: cls[k], el: span });
    }
  };
  const set = (text) => {
    if (text === shown) return;
    follow.update(() => paint(text));
    shown = text;
  };
  const setRich = (on) => {
    if (on === rich) return;
    rich = on;
    term.classList.toggle('term-rich', on);
    term.textContent = '';
    rows = [];
    const text = shown;
    shown = null;
    if (text !== null) set(text);
  };
  term.classList.toggle('term-rich', rich);
  return { el, term, follow, set, setRich };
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
