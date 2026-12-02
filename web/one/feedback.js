// Settings: an action's result shows where the action was started. Every card reports through say(msgEl, text, kind)
// (web/one/ui.js), usually inside busy(button, fn). The card's message line can be far below the button (a long card,
// a list row at the top), so the same words also go
//   - into an inline status right after the button that started it (web/kit status()): "Checking…", then ✓ / ✕;
//   - into a toast, when the action ended (ok, warning or error) and the button was drawn again or is out of sight;
// and the page's save state (the pill in the header, web/one/shell.js) hears about every action through onAction().
// A card that redraws itself (most do: reload, then draw) replaces the button; the new one is found again by what it
// is: the nearest ancestors that carry an id of the thing (data-service, data-setting, a list row's data-*), and the
// button's own data-act / name / text.
import { status as kitStatus, toast } from '../kit/kit.js';

let active = null; // { btn, key }: the button whose action is running (busy), or ran last
let idle = null;
let used = null; // { btn, key, at }: the control the user used last (a click, a change, a form's submit)

const ID_ATTRS = ['data-service', 'data-llm', 'data-setting', 'data-machine', 'data-phone', 'data-peer', 'data-skill', 'data-entry', 'data-automation', 'data-engine-row', 'data-id', 'data-key', 'id'];
const own = (b) => b.getAttribute('name') || b.getAttribute('data-act') || b.getAttribute('aria-label') || b.textContent.trim().slice(0, 40);
function keyOf(btn) {
  const parts = [];
  for (let el = btn.parentElement; el && el.id !== 'app'; el = el.parentElement) {
    for (const a of ID_ATTRS) if (el.hasAttribute(a)) parts.push(`${a}=${el.getAttribute(a)}`);
  }
  return `${parts.join('|')}>${btn.tagName}:${own(btn)}`;
}
const CONTROLS = 'button, input[type=checkbox], input[type=radio], input[type=range], select';
/** The button as it is on the page now: itself, or the one drawn in its place. */
function find(a) {
  if (!a) return null;
  if (a.btn.isConnected) return a.btn;
  for (const b of document.querySelectorAll(`#app :is(${CONTROLS})`)) if (keyOf(b) === a.key) return b;
  return null;
}

// What the user used last: a result said without busy() (a switch's onchange, a select) still finds its control.
const note = (el) => el instanceof Element && el.closest('#app') && (used = { btn: el, key: keyOf(el), at: Date.now() });
addEventListener('click', (e) => note(e.target.closest?.(CONTROLS)), true);
addEventListener('change', (e) => note(e.target.closest?.(CONTROLS)), true);
addEventListener('submit', (e) => note(e.submitter ?? e.target.querySelector?.('button[type=submit], button:not([type])')), true);

const listeners = new Set();
/**
 * The page's save state listens: fn({ type: 'start' | 'end', el }) around every busy() action, and
 * fn({ type: 'result', kind: 'ok' | 'warn' | 'err', text, el }) for every result an action reported.
 */
export const onAction = (fn) => (listeners.add(fn), () => listeners.delete(fn));
const emit = (ev) => {
  for (const fn of listeners) fn(ev);
};

/** busy() calls this around an action: results said meanwhile (and just after a redraw) belong to `btn`. */
export function track(btn) {
  if (!(btn instanceof Element)) return () => {};
  clearTimeout(idle);
  const mine = (active = { btn, key: keyOf(btn), at: Date.now() });
  btn.setAttribute('aria-busy', 'true');
  emit({ type: 'start', el: btn });
  return () => {
    btn.removeAttribute('aria-busy');
    emit({ type: 'end', el: find(mine) ?? btn });
    // A result said right after the action ends (after the redraw) still belongs to it.
    idle = setTimeout(() => active === mine && (active = null), 400);
  };
}
/** Is an action running whose button is inside `el`? (The shell: that card shows what the server has, not what was typed.) */
export const actingIn = (el) => !!active && (el.contains(active.btn) || el.contains(find(active)));

const KIND = { ok: 'ok', err: 'down', warn: 'warn', '': 'neutral' };
const inView = (el) => {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.bottom > 56 && r.top < innerHeight - 8;
};
let lastToast = { text: '', at: 0 };

/** The inline status that belongs to a control: right after it (after its label, for a checkbox or a switch). */
function slotFor(btn, make = true) {
  const anchor = btn.closest('label.switch, label.k-switch, label.inline, label.choice') ?? btn;
  let s = anchor.nextElementSibling;
  if (!s?.matches?.('.k-status[data-for-action]')) {
    if (!make) return null;
    s = kitStatus('', 'neutral');
    s.dataset.forAction = '';
    // Seen next to the button; heard once, from the card's own status line (msg(): role=status).
    s.removeAttribute('role');
    s.removeAttribute('aria-live');
    s.setAttribute('aria-hidden', 'true');
    anchor.after(s);
  }
  return s;
}

/**
 * say() calls this after it set the card's own message. kind: '' (still going, or a plain note) | ok | warn | err.
 * msgEl: the card's message line (it keeps the words for the tests and for screen readers: role=status).
 */
export function announce(msgEl, text, kind = '') {
  // The control the words are about: the running action's, else what the user used last inside the same card.
  let btn = find(active);
  if (!btn && used && Date.now() - used.at < 60_000) {
    const u = find(used);
    const card = msgEl?.closest?.('[data-setting], .card');
    if (u && (!card || card.contains(u))) btn = u;
  }
  const mine = btn ? slotFor(btn, !!text) : null;
  // One inline result at a time; an empty message (a card clearing its line) takes away only its own card's.
  const card = !text && msgEl?.closest?.('[data-setting], .card');
  for (const old of document.querySelectorAll('.k-status[data-for-action]')) if (old !== mine && (text || !card || card.contains(old))) old.remove();
  msgEl?.removeAttribute?.('data-inline');
  if (!text) return void mine?.remove();
  const done = kind === 'ok' || kind === 'err' || kind === 'warn';
  if (btn) {
    const short = text.length > 90 ? `${text.slice(0, 88).trimEnd()}…` : text;
    mine.set(short, done ? KIND[kind] : 'busy', { busy: !done && !!active });
    mine.title = text;
    mine.dataset.result = done ? kind : 'busy';
    // The whole text is at the button: the card's own line below would only repeat it (it stays for screen readers).
    if (short === text && msgEl?.isConnected && msgEl.closest('.card')?.contains(mine)) msgEl.setAttribute('data-inline', '');
    if (kind === 'ok') setTimeout(() => mine.isConnected && mine.dataset.result === 'ok' && mine.title === text && (mine.remove(), msgEl?.removeAttribute?.('data-inline')), 8000);
  }
  if (done) emit({ type: 'result', kind, text, el: btn ?? msgEl ?? null });
  // A toast too when an action ended (a button's: Test, Save, Remove…), for any error, and when the words would
  // otherwise be out of sight. Never the same words twice in a row.
  const seen = btn ? inView(btn) : msgEl?.isConnected && inView(msgEl);
  if (done && (active || kind === 'err' || !seen)) {
    if (lastToast.text === text && Date.now() - lastToast.at < 1500) return;
    lastToast = { text, at: Date.now() };
    toast(text, { status: KIND[kind], ms: kind === 'err' ? 8000 : 4000, announce: !msgEl?.isConnected });
  }
}
