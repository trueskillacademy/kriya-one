// ⋯ → Terminal (0.4.17 DEVTERM): a real shell in this Kriya One, without the command jail, for the owner
// (server/devterm.ts; docs/kriya-one/developer-terminal.md). The first time, one screen says what that means, with
// Open terminal / Cancel. The screen is xterm.js (the copy VS Code's terminal uses, served at /vendor/xterm/), over a
// WebSocket that only this page can open (its panel token, web/panelauth.js). The session stays open while you look
// at other views; it ends when you press End, close the tab, or after the idle time the server sets.
import { api } from '/ui/app/api.js';
import { registerView, setView } from '/ui/app/canvas.js';
import { $body, h } from '/ui/app/dom.js';
import { S } from '/ui/app/state.js';
import { icon } from '/ui/icons.js';
import { panelQuery } from '/ui/panelauth.js';

let view = null; // { el, term, ws, status, ended }
let xterm = null; // the module, loaded once

const WARNING = 'This shell is not limited: anything you run can change or break this Kriya One; your vault and sign-ins are still yours to protect.';

/** The terminal's colours: one dark palette in both themes (like the Agent console), the panel's own accent. */
const THEME = { background: '#0d1017', foreground: '#d7dae0', cursor: '#d7dae0', cursorAccent: '#0d1017', selectionBackground: '#3a4560' };

async function loadXterm() {
  if (xterm) return xterm;
  if (!document.querySelector('link[data-xterm]')) document.head.append(h('link', { rel: 'stylesheet', href: '/vendor/xterm/xterm.css', 'data-xterm': '' }));
  xterm = await import('/vendor/xterm/xterm.mjs');
  return xterm;
}

function warningScreen(info) {
  const open = h('button', { type: 'button', class: 'primary', 'data-devterm': 'open', onclick: async () => {
    open.disabled = true;
    try {
      await api('/api/devterm', { acknowledged: true });
      start(info);
    } catch (e) {
      open.disabled = false;
      say.textContent = e.message;
    }
  } }, icon('terminal'), 'Open terminal');
  const say = h('p', { class: 'msg err', role: 'alert' });
  return h('div', { class: 'view devterm-warn', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'devterm-warn-h' },
    h('div', { class: 'devterm-warn-card' },
      h('div', { class: 'devterm-warn-icon' }, icon('triangle-alert')),
      h('h2', { id: 'devterm-warn-h' }, 'Open a terminal without limits?'),
      h('p', { class: 'devterm-warn-main' }, WARNING),
      h('ul', {},
        h('li', {}, 'Commands you type here run directly in your account on this computer, outside the safety fence that checks the assistant’s own commands.'),
        h('li', {}, 'You can install tools, sign in with ', h('code', {}, 'gh auth login'), ', gcloud or aws, and edit files. The assistant’s commands can use the tools you install; your sign-ins stay yours to protect.'),
        h('li', {}, `Only you can open it: not the assistant, its workers, canvas pages or anyone you share a link with. It closes after ${info?.idleMinutes ?? 30} minutes without use, and each open and close is in the audit log.`)),
      h('div', { class: 'devterm-warn-actions' },
        h('button', { type: 'button', class: 'ghost', 'data-devterm': 'cancel', onclick: () => setView(null) }, 'Cancel'),
        open),
      say,
      h('p', { class: 'muted small' }, 'Turn it off in Settings → Code tools → Terminal.')));
}

// Lightweight built-in native ANSI terminal display (NAT-TERM1): renders interactive shell output with full
// ANSI SGR colors and keyboard capture when xterm.js is not installed (zero code-server dependency).
const ANSI_16 = [
  'var(--dt-c0, #1b1f28)', 'var(--dt-c1, #f87171)', 'var(--dt-c2, #4ade80)', 'var(--dt-c3, #facc15)',
  'var(--dt-c4, #60a5fa)', 'var(--dt-c5, #c084fc)', 'var(--dt-c6, #22d3ee)', 'var(--dt-c7, #d7dae0)',
  'var(--dt-c8, #6b7280)', 'var(--dt-c9, #fca5a5)', 'var(--dt-c10, #86efac)', 'var(--dt-c11, #fde047)',
  'var(--dt-c12, #93c5fd)', 'var(--dt-c13, #d8b4fe)', 'var(--dt-c14, #67e8f9)', 'var(--dt-c15, #f9fafb)',
];
function ansi256Color(n) {
  if (n < 16) return ANSI_16[n] || '';
  if (n < 232) {
    const v = n - 16;
    const r = Math.floor(v / 36);
    const g = Math.floor((v % 36) / 6);
    const b = v % 6;
    const c = (x) => (x ? 55 + x * 40 : 0);
    return `rgb(${c(r)},${c(g)},${c(b)})`;
  }
  const gray = 8 + (n - 232) * 10;
  return `rgb(${gray},${gray},${gray})`;
}

function createNativeTerminal() {
  const MAX_LINES = 5000;
  const dec = new TextDecoder('utf-8', { fatal: false });
  const dataListeners = new Set();
  const resizeListeners = new Set();
  let host = null;
  let root = null;
  let pre = null;
  let cursor = null;
  let disposed = false;
  let cols = 80;
  let rows = 24;
  let lines = [[]]; // array of { ch, style } arrays
  let curLine = 0;
  let curCol = 0;
  let state = { fg: '', bg: '', bold: false, dim: false, italic: false, underline: false, inv: false };
  let escBuf = '';
  let renderQueued = false;

  const styleKey = () => {
    const fg = state.inv ? state.bg || 'var(--dt-bg, #0d1017)' : state.fg;
    const bg = state.inv ? state.fg || 'var(--dt-fg, #d7dae0)' : state.bg;
    const parts = [];
    if (fg) parts.push(`color:${fg}`);
    if (bg) parts.push(`background:${bg}`);
    if (state.bold) parts.push('font-weight:700');
    if (state.dim) parts.push('opacity:0.65');
    if (state.italic) parts.push('font-style:italic');
    if (state.underline) parts.push('text-decoration:underline');
    return parts.join(';');
  };

  const applySgr = (params) => {
    const nums = params ? params.split(';').map((x) => (x === '' ? 0 : Number(x))) : [0];
    for (let i = 0; i < nums.length; i++) {
      const n = nums[i];
      if (n === 0) state = { fg: '', bg: '', bold: false, dim: false, italic: false, underline: false, inv: false };
      else if (n === 1) state.bold = true;
      else if (n === 2) state.dim = true;
      else if (n === 3) state.italic = true;
      else if (n === 4) state.underline = true;
      else if (n === 7) state.inv = true;
      else if (n === 22) (state.bold = false), (state.dim = false);
      else if (n === 23) state.italic = false;
      else if (n === 24) state.underline = false;
      else if (n === 27) state.inv = false;
      else if (n >= 30 && n <= 37) state.fg = ANSI_16[n - 30];
      else if (n === 39) state.fg = '';
      else if (n >= 40 && n <= 47) state.bg = ANSI_16[n - 40];
      else if (n === 49) state.bg = '';
      else if (n >= 90 && n <= 97) state.fg = ANSI_16[n - 90 + 8];
      else if (n >= 100 && n <= 107) state.bg = ANSI_16[n - 100 + 8];
      else if (n === 38 && nums[i + 1] === 5 && nums[i + 2] !== undefined) {
        state.fg = ansi256Color(nums[i + 2]);
        i += 2;
      } else if (n === 48 && nums[i + 1] === 5 && nums[i + 2] !== undefined) {
        state.bg = ansi256Color(nums[i + 2]);
        i += 2;
      } else if (n === 38 && nums[i + 1] === 2 && nums[i + 4] !== undefined) {
        state.fg = `rgb(${nums[i + 2]},${nums[i + 3]},${nums[i + 4]})`;
        i += 4;
      } else if (n === 48 && nums[i + 1] === 2 && nums[i + 4] !== undefined) {
        state.bg = `rgb(${nums[i + 2]},${nums[i + 3]},${nums[i + 4]})`;
        i += 4;
      }
    }
  };

  const ensureLine = (idx) => {
    while (lines.length <= idx) lines.push([]);
    if (lines.length > MAX_LINES) {
      const drop = lines.length - MAX_LINES;
      lines.splice(0, drop);
      curLine = Math.max(0, curLine - drop);
    }
  };

  const putChar = (ch) => {
    ensureLine(curLine);
    const row = lines[curLine];
    while (row.length < curCol) row.push({ ch: ' ', style: '' });
    row[curCol] = { ch, style: styleKey() };
    curCol++;
  };

  const processText = (raw) => {
    const s = escBuf + raw;
    escBuf = '';
    let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (c === '\x1b') {
        if (i + 1 >= s.length) {
          escBuf = s.slice(i);
          break;
        }
        const next = s[i + 1];
        if (next === '[') {
          let j = i + 2;
          while (j < s.length && !/[A-Za-z~@]/.test(s[j])) j++;
          if (j >= s.length) {
            escBuf = s.slice(i);
            break;
          }
          const cmd = s[j];
          const params = s.slice(i + 2, j);
          if (cmd === 'm') applySgr(params);
          else if (cmd === 'K') {
            ensureLine(curLine);
            const p = Number(params || '0');
            if (p === 2) lines[curLine] = [];
            else if (p === 1) for (let k = 0; k < Math.min(curCol, lines[curLine].length); k++) lines[curLine][k] = { ch: ' ', style: '' };
            else lines[curLine].length = Math.min(lines[curLine].length, curCol);
          } else if (cmd === 'J') {
            const p = Number(params || '0');
            if (p === 2 || p === 3) {
              lines = [[]];
              curLine = 0;
              curCol = 0;
            }
          } else if (cmd === 'H' || cmd === 'f') {
            if (!params || params === '1;1') {
              curLine = Math.max(0, lines.length - 1);
              curCol = 0;
            }
          } else if (cmd === 'G') {
            curCol = Math.max(0, (Number(params) || 1) - 1);
          } else if (cmd === 'D') {
            curCol = Math.max(0, curCol - (Number(params) || 1));
          } else if (cmd === 'C') {
            curCol += Number(params) || 1;
          } else if (cmd === 'P') {
            ensureLine(curLine);
            lines[curLine].splice(curCol, Number(params) || 1);
          }
          i = j + 1;
          continue;
        }
        if (next === ']') {
          const bel = s.indexOf('\x07', i + 2);
          const st = s.indexOf('\x1b\\', i + 2);
          const end = bel >= 0 && (st < 0 || bel < st) ? bel + 1 : st >= 0 ? st + 2 : -1;
          if (end < 0) {
            escBuf = s.slice(i);
            break;
          }
          i = end;
          continue;
        }
        i += 2;
        continue;
      }
      if (c === '\r') curCol = 0;
      else if (c === '\n') {
        curLine++;
        curCol = 0;
        ensureLine(curLine);
      } else if (c === '\b') curCol = Math.max(0, curCol - 1);
      else if (c === '\t') {
        const n = 8 - (curCol % 8);
        for (let k = 0; k < n; k++) putChar(' ');
      } else if (c >= ' ' || c > '\x7f') {
        putChar(c);
      }
      i++;
    }
  };

  const renderNow = () => {
    renderQueued = false;
    if (disposed || !pre) return;
    const frag = document.createDocumentFragment();
    for (let li = 0; li < lines.length; li++) {
      const row = lines[li];
      let runText = '';
      let runStyle = '';
      const flush = () => {
        if (!runText) return;
        if (runStyle) {
          const sp = document.createElement('span');
          sp.setAttribute('style', runStyle);
          sp.textContent = runText;
          frag.append(sp);
        } else {
          frag.append(document.createTextNode(runText));
        }
        runText = '';
      };
      for (let ci = 0; ci < row.length; ci++) {
        const cell = row[ci];
        if (cell.style !== runStyle) {
          flush();
          runStyle = cell.style;
        }
        runText += cell.ch;
      }
      flush();
      if (li === curLine) frag.append(cursor);
      if (li < lines.length - 1) frag.append(document.createTextNode('\n'));
    }
    pre.replaceChildren(frag);
    root.scrollTop = root.scrollHeight;
  };

  const scheduleRender = () => {
    if (renderQueued || disposed) return;
    renderQueued = true;
    requestAnimationFrame(renderNow);
  };

  const emitData = (d) => {
    for (const fn of dataListeners) fn(d);
  };

  const onKeyDown = (e) => {
    if (e.ctrlKey && e.shiftKey && e.key === 'Escape') return; // let Kriya exit terminal keys
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') return; // allow native paste event
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && String(window.getSelection?.() || '').length > 0) return; // copy selection
    let seq = '';
    if (e.ctrlKey && !e.altKey && !e.metaKey && e.key.length === 1) {
      const code = e.key.toUpperCase().charCodeAt(0);
      if (code >= 64 && code <= 95) seq = String.fromCharCode(code - 64);
    } else if (e.key === 'Enter') seq = '\r';
    else if (e.key === 'Backspace') seq = '\x7f';
    else if (e.key === 'Tab') seq = '\t';
    else if (e.key === 'Escape') seq = '\x1b';
    else if (e.key === 'ArrowUp') seq = '\x1b[A';
    else if (e.key === 'ArrowDown') seq = '\x1b[B';
    else if (e.key === 'ArrowRight') seq = '\x1b[C';
    else if (e.key === 'ArrowLeft') seq = '\x1b[D';
    else if (e.key === 'Home') seq = '\x1b[H';
    else if (e.key === 'End') seq = '\x1b[F';
    else if (e.key === 'Delete') seq = '\x1b[3~';
    else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1) seq = e.key;
    if (seq) {
      e.preventDefault();
      e.stopPropagation();
      emitData(seq);
    }
  };

  const onPaste = (e) => {
    const txt = e.clipboardData?.getData('text');
    if (txt) {
      e.preventDefault();
      emitData(txt);
    }
  };

  return {
    get cols() {
      return cols;
    },
    get rows() {
      return rows;
    },
    open(box) {
      host = box;
      cursor = h('span', { class: 'devterm-cursor', 'aria-hidden': 'true' }, ' ');
      pre = h('pre', { class: 'devterm-output' });
      root = h('div', { class: 'devterm-native', tabindex: '0', role: 'textbox', 'aria-label': 'Interactive terminal', 'aria-multiline': 'true' }, pre);
      root.addEventListener('keydown', onKeyDown);
      root.addEventListener('paste', onPaste);
      box.replaceChildren(root);
      renderNow();
    },
    focus() {
      root?.focus();
    },
    write(data) {
      if (disposed) return;
      const text = typeof data === 'string' ? data : dec.decode(data, { stream: true });
      processText(text);
      scheduleRender();
    },
    resize(c, r) {
      cols = c;
      rows = r;
      for (const fn of resizeListeners) fn({ cols: c, rows: r });
    },
    onData(fn) {
      dataListeners.add(fn);
    },
    onResize(fn) {
      resizeListeners.add(fn);
    },
    dispose() {
      disposed = true;
      root?.removeEventListener('keydown', onKeyDown);
      root?.removeEventListener('paste', onPaste);
      dataListeners.clear();
      resizeListeners.clear();
      if (host && root && root.parentNode === host) root.remove();
    },
  };
}

function sizeOf(term, box) {
  // xterm.js measures its cell; before the first paint, a 8 × 17 px guess.
  const cell = term._core?._renderService?.dimensions?.css?.cell ?? { width: 8, height: 17 };
  const r = box.getBoundingClientRect();
  return [Math.max(20, Math.floor((r.width - 16) / cell.width)), Math.max(5, Math.floor((r.height - 16) / cell.height))];
}

async function start(info = null) {
  const status = h('span', { class: 'small muted devterm-status', role: 'status' }, 'Connecting…');
  const box = h('div', { class: 'devterm-screen', 'data-kriya-keys': 'capture' });
  box.addEventListener('pointerdown', (e) => e.target === box && view?.term?.focus());
  let exitedOnDown = false;
  const keysBtn = h('button', {
    type: 'button',
    class: 'ghost small keys-exit',
    'data-kriya-keys-exit': 'devterm',
    'aria-pressed': 'false',
    onclick: () => {
      if (exitedOnDown) return void (exitedOnDown = false);
      if (box.contains(document.activeElement)) {
        keysBtn.focus({ preventScroll: true });
        syncKeys();
      } else {
        view?.term?.focus();
      }
    },
  });
  const syncKeys = () => {
    const inside = box.contains(document.activeElement);
    keysBtn.classList.toggle('on', inside);
    keysBtn.setAttribute('aria-pressed', String(inside));
    keysBtn.title = inside
      ? 'All keys (Tab, Enter, Esc…) go to the terminal. Click here, click outside, or press Ctrl+Shift+Esc to use Kriya shortcuts again.'
      : 'Kriya shortcuts are active. Click here or inside the terminal to type in the shell.';
    keysBtn.replaceChildren(...[
      inside ? 'Exit terminal keys' : 'Kriya shortcuts on',
      inside ? h('kbd', { class: 'k-kbd' }, 'Ctrl+Shift+Esc') : null,
    ].filter(Boolean));
  };
  box.addEventListener('focusin', () => queueMicrotask(syncKeys));
  box.addEventListener('focusout', () => queueMicrotask(syncKeys));
  // Clicking the button while xterm is focused fires pointerdown/blur before click: exit on pointerdown and swallow the follow-up click.
  keysBtn.addEventListener('pointerdown', (e) => {
    exitedOnDown = box.contains(document.activeElement);
    if (exitedOnDown) {
      e.preventDefault();
      keysBtn.focus({ preventScroll: true });
      syncKeys();
    }
  });
  syncKeys();
  const end = h('button', { type: 'button', class: 'ghost small', 'data-devterm': 'end', onclick: () => view?.ws?.close() }, 'End session');
  const el = h('div', { class: 'view devterm-wrap' },
    h('div', { class: 'devterm-bar' }, h('b', {}, icon('terminal'), ' Terminal'), h('span', { class: 'small muted', 'data-devterm-badge': '' }, 'Runs commands in your account'), keysBtn, status, end),
    box);
  view = { el, term: null, ws: null, status, ended: false };
  $body.replaceChildren(el);
  let term;
  if (info?.xterm) {
    try {
      const mod = await loadXterm();
      term = new mod.Terminal({ fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--mono').trim() || 'monospace', fontSize: 13, cursorBlink: true, theme: THEME, scrollback: 5000, allowProposedApi: false });
    } catch {
      term = createNativeTerminal();
    }
  } else {
    term = createNativeTerminal();
  }
  view.term = term;
  term.open(box);
  const [cols, rows] = sizeOf(term, box);
  term.resize(cols, rows);
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/devterm/ws?${panelQuery()}&cols=${cols}&rows=${rows}`);
  ws.binaryType = 'arraybuffer';
  view.ws = ws;
  const me = view;
  ws.onopen = () => ((status.textContent = 'Connected'), term.focus());
  ws.onmessage = (e) => {
    if (typeof e.data !== 'string') return term.write(new Uint8Array(e.data));
    const m = JSON.parse(e.data);
    if (m.closed === 'idle') term.write(`\r\n\x1b[33m[Closed after ${m.minutes} minutes without use]\x1b[0m\r\n`);
    else if (m.closed) term.write(`\r\n\x1b[33m[${m.closed}]\x1b[0m\r\n`);
    if (m.exit !== undefined) term.write(`\r\n\x1b[2m[The shell ended]\x1b[0m\r\n`);
  };
  ws.onclose = (e) => {
    me.ended = true;
    status.textContent = e.code === 1000 || e.code === 1005 ? 'Session ended' : 'Disconnected';
    end.replaceWith(h('button', { type: 'button', class: 'primary small', 'data-devterm': 'new', onclick: () => (term.dispose(), start(info)) }, 'New session'));
  };
  term.onData((d) => ws.readyState === 1 && ws.send(JSON.stringify({ i: d })));
  term.onResize(({ cols: c, rows: r }) => ws.readyState === 1 && ws.send(JSON.stringify({ r: [c, r] })));
  new ResizeObserver(() => {
    if (!box.isConnected) return;
    const [c, r] = sizeOf(term, box);
    if (c !== term.cols || r !== term.rows) term.resize(c, r);
  }).observe(box);
}

async function renderDevTerm() {
  // A session in progress stays (the view was left and opened again): put it back.
  if (view && !view.ended) {
    if (view.el.parentNode !== $body) $body.replaceChildren(view.el);
    view.term?.focus();
    return;
  }
  let info = null;
  try {
    info = await api('/api/devterm');
  } catch (e) {
    $body.replaceChildren(h('div', { class: 'view' }, h('p', { class: 'msg err' }, e.message)));
    return;
  }
  if (S.view !== 'devterm') return; // left while asking
  if (!info.available) return void $body.replaceChildren(h('div', { class: 'view' }, h('p', { class: 'muted' }, 'The developer terminal is turned off (Settings → Code tools → Terminal).')));
  if (!info.acknowledged) return void $body.replaceChildren(warningScreen(info));
  start(info);
}
registerView('devterm', renderDevTerm);
