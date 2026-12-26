// A terminal's screen as text in a box, and the poll that keeps it like the real one: the Agent console and a worker's
// screen (web/app/terminal.js, workers.js) and the OS view's AI Workforce (web/universe/panels/workforce.js). Read-only.
import { followScroll } from '/ui/kit/live.js';
import { h } from '/ui/app/dom.js';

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
