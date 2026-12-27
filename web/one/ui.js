// Kriya One's setup and Settings page: the small view helpers the cards share (the element helper, the status
// line, a busy button, the password eye, Copy, the restart notice). A helper only one card uses lives in that card.
import { icon } from '../icons.js';
import { api, nativeFetch } from './core.js';
import { announce, track } from './feedback.js';
import { modeOf, S } from './state.js';
import { byId } from './place.js';

export const $app = byId('app');

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

export const msg = () => h('p', { class: 'msg', role: 'status' });
/**
 * An action's result: into the card's message line `el` (it may be gone after a redraw), and, through
 * web/one/feedback.js, right at the button that started it, as a toast, and to the header's save state.
 * kind: '' (still going, or a plain note) | 'ok' | 'warn' | 'err'.
 */
export const say = (el, text, kind = '') => {
  if (el) (el.textContent = text || ''), (el.className = `msg ${kind}`);
  announce(el, text || '', kind);
};
/** Run an action from a button: disabled and aria-busy meanwhile; what it says (say) shows at this button. */
export async function busy(btn, fn) {
  const done = track(btn);
  const had = document.activeElement === btn; // a disabled control drops the focus: it gets it back
  btn.disabled = true;
  try {
    return await fn();
  } finally {
    btn.disabled = false;
    if (had && btn.isConnected && (!document.activeElement || document.activeElement === document.body)) btn.focus({ preventScroll: true });
    done();
  }
}

/**
 * A card that keeps itself fresh (it loads its own data, or polls): the shell does not make it again when another
 * card asks for a repaint (web/one/shell.js repaintSection), it calls `refresh` instead. Draw such a card with
 * patch() (web/kit/live.js), so an update changes only what differs.
 */
export function live(el, refresh = null) {
  el.setAttribute('data-live', '');
  if (refresh) el.addEventListener('one:refresh', () => void refresh());
  return el;
}
/**
 * Poll: fn() every ms() (a number, or a function for a pace that changes) while `el` is on the page and the tab is
 * shown; it stops for good once `el` has left the page. The first call is after the first wait.
 */
export function every(el, ms, fn) {
  let seen = false;
  const wait = () => setTimeout(tick, typeof ms === 'function' ? ms() : ms);
  const tick = async () => {
    if (el.isConnected) seen = true;
    else if (seen) return;
    if (el.isConnected && !document.hidden) {
      try {
        await fn();
      } catch {
        // the next round tries again
      }
    }
    wait();
  };
  wait();
}

/** A password field with an eye button that shows or hides what is typed (0.4.4 U1). */
export function pwEye($input) {
  const $b = h('button', { type: 'button', class: 'pw-eye', 'aria-label': 'Show password', title: 'Show password', 'aria-pressed': 'false' }, icon('eye'));
  $b.addEventListener('click', () => {
    const show = $input.type === 'password';
    $input.type = show ? 'text' : 'password';
    $b.replaceChildren(icon(show ? 'eye-off' : 'eye'));
    $b.setAttribute('aria-pressed', String(show));
    $b.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    $b.title = $b.getAttribute('aria-label');
  });
  return h('span', { class: 'pw-wrap' }, $input, $b);
}

export function copyBtn(text, label = 'Copy') {
  const b = h('button', { type: 'button', class: 'small-btn' }, label);
  b.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      b.textContent = 'Copied';
    } catch {
      b.textContent = 'Select and copy';
    }
    setTimeout(() => (b.textContent = label), 1500);
  });
  return b;
}

/** "Saved. Kriya One restarts…", the restart itself (unless call is false), then the page again (or `to`) once it is back. */
export function restartNotice($m, text = 'Saved. Kriya One restarts to let the new address through its firewall…', to = null, call = true) {
  say($m, text, 'ok');
  const wait = async () => {
    if (call) {
      try {
        await api('/api/one/restart', {});
      } catch (err) {
        if (!(err instanceof TypeError)) {
          say($m, err.message, 'err');
          return;
        }
      }
    }
    for (let i = 0; i < 120; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      try {
        if ((await nativeFetch('/healthz')).ok && i > 1) return to ? (location.href = to) : location.reload();
      } catch {
        // still restarting
      }
    }
    say(
      $m,
      S?.runtime === 'native'
        ? 'Kriya did not come back: check Settings → System → Backend console or ~/Kriya/assistant/logs/server.log.'
        : 'Kriya One did not come back: see Settings → System → Logs, or start it again from your computer.',
      'err',
    );
  };
  void wait();
}

/** Is this the installed app's window (not a browser tab)? */
export const appWindow = () => ['standalone', 'window-controls-overlay', 'fullscreen', 'minimal-ui'].some((m) => matchMedia(`(display-mode: ${m})`).matches);

const isLoopbackPage = () => ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

/**
 * NAT-WIN5 · Open a sign-in link in the user's own default browser, from Kriya Native on this computer. In the desktop
 * app (window.kriyaDesktop) the server first checks the URL against its allowlist (check: true) and Electron's
 * shell.openExternal opens it (ShellExecute with a normal window on Windows); otherwise, or if that fails, the server
 * opens it (POST /api/one/open-external). false: not here (container, remote, a browser tab): the page opens it itself.
 */
export function openAuthUrl(href) {
  if (!href || S?.runtime !== 'native' || !isLoopbackPage()) return false;
  const viaServer = () => api('/api/one/open-external', { url: href }).catch(() => window.open(href, '_blank', 'noopener,noreferrer'));
  const desk = window.kriyaDesktop;
  if (desk?.openExternal && desk.mode === 'local') {
    api('/api/one/open-external', { url: href, check: true })
      .then((r) => desk.openExternal(r.url))
      .then((r) => {
        if (!r?.ok) throw new Error('the desktop shell did not open it');
      })
      .catch(viaServer);
  } else viaServer();
  return true;
}

/**
 * OAuth sign-in link: in Kriya Native on this computer, opens it in the user's real OS default browser (openAuthUrl)
 * so the isolated --app= ui-profile does not open an empty unauthenticated tab.
 * Automatically falls back to normal target="_blank" in container/remote mode or if the native call fails.
 */
export function authLink(url, child, attrs = {}) {
  return h(
    'a',
    {
      href: url,
      target: '_blank',
      rel: 'noopener noreferrer',
      ...attrs,
      onclick: (ev) => {
        const href = ev.currentTarget.getAttribute('href') || '';
        if (!href || S?.runtime !== 'native' || !isLoopbackPage()) return;
        if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button !== 0) return;
        ev.preventDefault();
        openAuthUrl(href);
      },
    },
    child,
  );
}

// ---------------------------------------------------------------- SET2: the two modes' shared pieces

export const MODE_WHY = {
  express: 'What a business needs, in plain words. Nothing is lost when you switch.',
  advanced: 'Every technical control, explained. Switch back any time.',
};
/**
 * The Express | Advanced switch: a fieldset of two radios (arrow keys move between them), with one plain line under
 * it that says what the mode is. onPick(mode) runs on a change; the switch itself only shows the view.
 */
export function modeSwitch(onPick) {
  const cur = modeOf();
  const $why = h('p', { class: 'why small', 'data-mode-why': '' }, MODE_WHY[cur]);
  const opt = (m, label) =>
    h('label', {}, h('input', { type: 'radio', name: 'settings-mode', value: m, checked: cur === m, onchange: (e) => e.target.checked && ($why.textContent = MODE_WHY[m], onPick(m)) }), h('span', {}, label));
  return h('div', { class: 'mode-box', 'data-mode-switch': '' },
    h('fieldset', { class: 'mode-seg', 'aria-label': 'Settings mode' }, h('legend', { class: 'k-sr' }, 'Settings mode'), opt('express', 'Express'), opt('advanced', 'Advanced')),
    $why);
}
/** The slim banner over an Advanced setting opened in Express: stay, or switch (the mode never changes by itself). */
export function advancedBanner(onSwitch) {
  const $b = h('div', { class: 'adv-banner', role: 'note', 'data-adv-banner': '' },
    h('span', {}, h('b', {}, 'Advanced setting'), ' — this is a technical setting. Switch to Advanced to see everything around it.'),
    h('span', { class: 'row' },
      h('button', { type: 'button', class: 'small-btn', 'data-act': 'stay-express', onclick: () => $b.remove() }, 'Stay in Express'),
      h('button', { type: 'button', class: 'small-btn primary', 'data-act': 'switch-advanced', onclick: onSwitch }, 'Switch to Advanced')));
  return $b;
}
/** A status pill: ok (green), warn (amber), off (grey), down (red). */
export const pill = (kind, text) => h('span', { class: `s2-pill ${kind}`, 'data-pill': kind }, text);
/** A picture card: a title, a plain line, the drawing (an <svg> made with svg()), then what goes under it. */
export function visualCard({ key, title, sub, svg, label }, ...rest) {
  return h('section', { class: 'card visual', 'data-visual': key },
    h('h2', {}, title),
    sub ? h('p', { class: 'muted small' }, sub) : null,
    h('figure', { class: 'dg-wrap', 'aria-label': label ?? title }, svg),
    ...rest);
}
const SVGNS = 'http://www.w3.org/2000/svg';
/** An SVG element (colours by class, never inline: settings.css .dg). */
export function svg(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs ?? {})) if (v !== null && v !== undefined && v !== false) el.setAttribute(k, String(v));
  for (const c of kids.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
/**
 * "Automatic care": settings Kriya decides by itself, folded away (closed) in Advanced and never shown in Express.
 * Their controls, defaults and APIs are as before; only where they show changed.
 */
export function autoCare(...kids) {
  return h('details', { class: 'auto-care', 'data-auto-care': '', 'data-adv': '' },
    h('summary', {}, h('b', {}, 'Automatic care'), h('span', { class: 'muted small' }, ' · Kriya decides these by itself; change them only if something needs it')),
    h('div', { class: 'auto-care-body' }, ...kids));
}
