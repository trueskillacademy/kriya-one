// The model chip's menu (item 76): switch the assistant to another model and effort, choosing what happens to the
// chat (compact, keep, or a fresh one), or the phone mode preset. The server queues it until the turn ends (and while
// an approval, a canvas review or an awaited watch's reply is pending): POST /api/master/model, the same switch as the
// assistant's switch_model verb.
import { icon } from '/ui/icons.js';

// The panel's element helper and calls, from app.js (initModelMenu).
let h = null;
let deps = { choices: () => [], load: null, api: null, toast: () => {} };
export function initModelMenu(d) {
  h = d.h;
  deps = d;
}

const EFFORTS = ['low', 'medium', 'high'];
// "$8 / $40 per MTok" from a model choice's price (server/modelswitch.ts PRICES; a model without one shows none).
const usd = (n) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
const priceLine = (p) => (p && typeof p.input === 'number' ? `${usd(p.input)} / ${usd(p.output)} per MTok` : '');

/** The menu's rows: the models Claude Code offers and the one in use; its other earlier ones are folded under them. */
export function modelRows(choices, currentId) {
  const folded = (c) => c.older && c.id !== currentId;
  return { main: (choices ?? []).filter((c) => !folded(c)), older: (choices ?? []).filter(folded) };
}
/** What phone mode runs on: the newest Sonnet. */
export const phoneModel = (choices) => (choices ?? []).find((c) => c.alias === 'sonnet')?.label ?? 'Sonnet';
/** An open menu asks for the list again (Claude Code's own, a minute old at most), and shows it when it changed. */
export async function refreshModels({ choices, load }, open, box, fill) {
  const was = JSON.stringify(choices());
  try {
    await load?.();
  } catch {
    return; // the list it had stays
  }
  if (!open() || JSON.stringify(choices()) === was) return;
  const at = box.contains(document.activeElement) ? document.activeElement.dataset.model : null;
  fill();
  if (at) [...box.querySelectorAll('.mm-model')].find((b) => b.dataset.model === at)?.focus();
}
const MODES = [
  ['compact', 'Compact', 'memory saved, summary kept (default)'],
  ['keep', 'Keep the chat', 'the conversation as it is'],
  ['clear', 'Fresh chat', 'memory saved, chat cleared'],
];
const WAITS = { approval: 'an approval', review: 'the review', awaited: 'a result you wait for' };

let menu = null;
let anchor = null;
export const modelMenuOpen = () => !!menu;

export function closeModelMenu() {
  menu?.remove();
  menu = null;
  anchor?.classList.remove('active');
  anchor?.setAttribute('aria-expanded', 'false');
  anchor = null;
}

/** The chip as a button that opens the menu (`m`: the master view). */
export function modelChip(m, cls, content, title) {
  const b = h('button', { type: 'button', class: `chip ${cls} model-switch`, title: `${title} · click to switch models`, 'aria-haspopup': 'menu', 'aria-expanded': String(!!menu), 'aria-label': `Model ${m.model}. Switch models` }, ...content);
  if (m.switchPending) b.classList.add('pending');
  b.onclick = (e) => {
    e.stopPropagation();
    if (menu) return closeModelMenu();
    openModelMenu(e.currentTarget, m); // the chip on the page: the top bar may keep its old node and take this handler
  };
  return b;
}

export function openModelMenu(btn, m) {
  const { api, toast } = deps;
  closeModelMenu();
  anchor = btn;
  let effort = EFFORTS.includes(m.effort) ? m.effort : 'medium';
  let mode = 'compact';
  const go = async (body, label) => {
    closeModelMenu();
    try {
      const r = await api('/api/master/model', body);
      if (r.already) return toast(r.line, 2200);
      const wait = r.waitsFor ? ` after ${WAITS[r.waitsFor] ?? r.waitsFor}` : r.afterTurn ? ' after this turn' : '';
      toast(`Switching to ${label}${wait}…`, 2600);
    } catch (e) {
      toast(`Couldn't switch: ${e.message}`, 4000);
    }
  };
  const radio = (group, value, label, sub, on, set) =>
    h('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(on), class: 'vo-opt mm-opt', 'data-group': group, 'data-value': value, onclick: (e) => (e.stopPropagation(), set(value), sync()) },
      icon('check', 'tick'), h('span', { class: 'lp-label' }, label, sub ? h('small', {}, sub) : null));
  const efforts = h('div', { class: 'mm-seg', role: 'group', 'aria-label': 'Effort' },
    ...EFFORTS.map((x) => h('button', { type: 'button', class: 'mm-seg-b', 'data-effort': x, 'aria-pressed': String(x === effort), onclick: (e) => (e.stopPropagation(), (effort = x), sync()) }, x)));
  const modes = MODES.map(([v, l, s]) => radio('mode', v, l, s, v === mode, (x) => (mode = x)));
  const isNow = (c) => c.id === m.modelId || c.alias === m.modelId;
  const row = (c) =>
    h('button', { type: 'button', role: 'menuitem', class: `vo-opt mm-model${isNow(c) ? ' current' : ''}`, 'data-model': c.alias, onclick: () => go({ model: c.alias, effort, mode }, `${c.label} (${effort})`) },
      icon(isNow(c) ? 'check' : 'sparkles', 'mm-ic'), h('span', { class: 'lp-label' }, c.label, h('small', {}, [isNow(c) ? `now · effort ${m.effort ?? '—'}` : c.note ?? c.id, priceLine(c.price)].filter(Boolean).join(' · '))));
  const models = h('div', { class: 'mm-models' });
  const phoneOn = h('span', {});
  const fill = () => {
    const l = modelRows(deps.choices(), m.modelId);
    models.replaceChildren(...l.main.map(row), ...(l.older.length ? [h('details', { class: 'mm-older', open: !!models.querySelector('details[open]') }, h('summary', {}, `Older models (${l.older.length})`), ...l.older.map(row))] : []));
    phoneOn.textContent = phoneModel(deps.choices());
  };
  fill();
  function sync() {
    for (const b of efforts.children) b.setAttribute('aria-pressed', String(b.dataset.effort === effort));
    for (const b of modes) b.setAttribute('aria-checked', String(b.dataset.value === mode));
  }
  menu = h('div', { class: 'lp-menu vo-menu model-menu', role: 'menu', 'aria-label': 'Switch model' },
    h('div', { class: 'lp-h' }, `Model · now ${m.model ?? '—'}${m.effort ? ` (${m.effort})` : ''}`),
    m.switchPending ? h('div', { class: 'mm-note' }, `Switching to ${m.switchPending.label} (${m.switchPending.effort})${m.switchPending.waitsFor ? `, after ${WAITS[m.switchPending.waitsFor] ?? m.switchPending.waitsFor}` : m.status === 'working' ? ' after this turn' : ''}`) : null,
    models,
    h('div', { class: 'lp-h' }, 'Effort'),
    efforts,
    h('div', { class: 'lp-h' }, 'The chat'),
    ...modes,
    h('hr'),
    h('button', { type: 'button', role: 'menuitem', class: 'vo-opt mm-phone', onclick: () => go({ preset: 'phone', mode }, `phone mode (${phoneModel(deps.choices())}, low)`) },
      icon('smartphone', 'mm-ic'), h('span', { class: 'lp-label' }, 'Phone mode', h('small', {}, phoneOn, ', low effort, and the phone\'s live view'))));
  document.body.append(menu);
  const r = btn.getBoundingClientRect();
  menu.style.top = `${r.bottom + 4}px`;
  menu.style.left = `${Math.max(8, Math.min(r.left, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.maxHeight = `${innerHeight - r.bottom - 12}px`;
  btn.classList.add('active');
  btn.setAttribute('aria-expanded', 'true');
  menu.querySelector('.mm-model:not(.current)')?.focus();
  refreshModels(deps, () => menu && anchor === btn && models.isConnected, models, fill);
}

document.addEventListener('pointerdown', (e) => menu && !menu.contains(e.target) && !anchor?.contains(e.target) && closeModelMenu(), true);
document.addEventListener('keydown', (e) => {
  if (!menu || e.key !== 'Escape') return;
  e.preventDefault();
  e.stopPropagation();
  const a = anchor;
  closeModelMenu();
  a?.focus();
}, true);
