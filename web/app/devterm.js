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
      start();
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
        h('li', {}, 'Commands you type here run in this Kriya One as the assistant’s user, without the command jail that checks the assistant’s own commands.'),
        h('li', {}, 'You can install tools (', h('code', {}, 'apt install <name>'), ' adds an Ubuntu package and keeps it after updates), sign in with ', h('code', {}, 'gh auth login'), ', gcloud or aws, and edit files. The assistant’s commands can use the tools you install; your sign-ins there (GitHub, Google Cloud, AWS, Docker) stay hidden from them.'),
        h('li', {}, `Only you can open it: not the assistant, its workers, canvas pages or anyone you share a link with. It closes after ${info?.idleMinutes ?? 30} minutes without use, and each open and close is in the audit log.`)),
      h('div', { class: 'devterm-warn-actions' },
        h('button', { type: 'button', class: 'ghost', 'data-devterm': 'cancel', onclick: () => setView(null) }, 'Cancel'),
        open),
      say,
      h('p', { class: 'muted small' }, 'Turn it off in Settings → Code & files → Developer terminal.')));
}

function sizeOf(term, box) {
  // xterm.js measures its cell; before the first paint, a 8 × 17 px guess.
  const cell = term._core?._renderService?.dimensions?.css?.cell ?? { width: 8, height: 17 };
  const r = box.getBoundingClientRect();
  return [Math.max(20, Math.floor((r.width - 16) / cell.width)), Math.max(5, Math.floor((r.height - 16) / cell.height))];
}

async function start() {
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
    keysBtn.replaceChildren(
      inside ? 'Exit terminal keys' : 'Kriya shortcuts on',
      inside ? h('kbd', { class: 'k-kbd' }, 'Ctrl+Shift+Esc') : null,
    );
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
    h('div', { class: 'devterm-bar' }, h('b', {}, icon('terminal'), ' Terminal'), h('span', { class: 'small muted' }, 'not limited by the command jail'), keysBtn, status, end),
    box);
  view = { el, term: null, ws: null, status, ended: false };
  $body.replaceChildren(el);
  let mod;
  try {
    mod = await loadXterm();
  } catch {
    status.textContent = 'This installation has no terminal display (it comes with VS Code in the Kriya One image).';
    return;
  }
  const term = new mod.Terminal({ fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--mono').trim() || 'monospace', fontSize: 13, cursorBlink: true, theme: THEME, scrollback: 5000, allowProposedApi: false });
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
    end.replaceWith(h('button', { type: 'button', class: 'primary small', 'data-devterm': 'new', onclick: () => (term.dispose(), start()) }, 'New session'));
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
  if (!info.available) return void $body.replaceChildren(h('div', { class: 'view' }, h('p', { class: 'muted' }, 'The developer terminal is turned off (Settings → Code & files → Developer terminal).')));
  if (!info.acknowledged) return void $body.replaceChildren(warningScreen(info));
  start();
}
registerView('devterm', renderDevTerm);
