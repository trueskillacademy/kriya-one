// The model chip's menu (item 76): switch the assistant to another model and effort, choosing what happens to the
// chat (compact, keep, or a fresh one), or the phone mode preset. The server queues it until the turn ends (and while
// an approval, a canvas review or an awaited watch's reply is pending): POST /api/master/model, the same switch as the
// assistant's switch_model verb.
import { icon } from '/ui/icons.js';

// The panel's element helper and calls, from app.js (initModelMenu).
let h = null;
let deps = { choices: () => [], api: null, toast: () => {} };
export function initModelMenu(d) {
  h = d.h;
  deps = d;
}

const EFFORTS = ['low', 'medium', 'high'];
// "$8 / $40 per MTok" from a model choice's price (server/modelswitch.ts FAMILIES, Anthropic's prices).
const usd = (n) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
const priceLine = (p) => (p && typeof p.input === 'number' ? `${usd(p.input)} / ${usd(p.output)} per MTok` : '');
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
  const choices = deps.choices();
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
  const models = (choices ?? []).map((c) =>
    h('button', { type: 'button', role: 'menuitem', class: `vo-opt mm-model${c.id === m.modelId ? ' current' : ''}`, 'data-model': c.alias, onclick: () => go({ model: c.alias, effort, mode }, `${c.label} (${effort})`) },
      icon(c.id === m.modelId ? 'check' : 'sparkles', 'mm-ic'), h('span', { class: 'lp-label' }, c.label, h('small', {}, [c.id === m.modelId ? `now · effort ${m.effort ?? '—'}` : { opus: 'the most capable', fable: 'the newest Fable', sonnet: 'faster and cheaper', haiku: 'fastest, for simple errands' }[c.alias] ?? c.id, priceLine(c.price)].filter(Boolean).join(' · ')))));
  function sync() {
    for (const b of efforts.children) b.setAttribute('aria-pressed', String(b.dataset.effort === effort));
    for (const b of modes) b.setAttribute('aria-checked', String(b.dataset.value === mode));
  }
  menu = h('div', { class: 'lp-menu vo-menu model-menu', role: 'menu', 'aria-label': 'Switch model' },
    h('div', { class: 'lp-h' }, `Model · now ${m.model ?? '—'}${m.effort ? ` (${m.effort})` : ''}`),
    m.switchPending ? h('div', { class: 'mm-note' }, `Switching to ${m.switchPending.label} (${m.switchPending.effort})${m.switchPending.waitsFor ? `, after ${WAITS[m.switchPending.waitsFor] ?? m.switchPending.waitsFor}` : m.status === 'working' ? ' after this turn' : ''}`) : null,
    ...models,
    h('div', { class: 'lp-h' }, 'Effort'),
    efforts,
    h('div', { class: 'lp-h' }, 'The chat'),
    ...modes,
    h('hr'),
    h('button', { type: 'button', role: 'menuitem', class: 'vo-opt mm-phone', onclick: () => go({ preset: 'phone', mode }, 'phone mode (Sonnet 5.5, low)') },
      icon('smartphone', 'mm-ic'), h('span', { class: 'lp-label' }, 'Phone mode', h('small', {}, 'Sonnet 5.5, low effort, and the phone\'s live view'))));
  document.body.append(menu);
  const r = btn.getBoundingClientRect();
  menu.style.top = `${r.bottom + 4}px`;
  menu.style.left = `${Math.max(8, Math.min(r.left, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.maxHeight = `${innerHeight - r.bottom - 12}px`;
  btn.classList.add('active');
  btn.setAttribute('aria-expanded', 'true');
  menu.querySelector('.mm-model:not(.current)')?.focus();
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
