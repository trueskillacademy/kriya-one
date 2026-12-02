// The Clicker playground (⚙ menu → Clicker playground, or Settings → Clicker): the clicker drawn with each button
// labelled with what it does, and every mapped button and press in two columns, Normal and Review mode, from the live
// map (clicker-map.js). While it is open the clicker's presses don't act: a press (a key, a mouse button, or the TV's
// clicker bridge) lights its button and row up and shows the gesture and the command it would trigger in each layer,
// marking the one that applies now. A short log keeps the last presses. Try runs one action on purpose (the
// playground closes first, so its effect is seen). Closing it gives the clicker back. Esc is a clicker key here (hold ▲
// on the USB clicker sends it), so only the close button closes.

import { ACTIONS, actionLabel, createGestures, describe, gesturesOf, inputId, inputLabel } from './clicker-map.js';
import { clickerReviewing, getBindings, inputOf, noteClickerSeen, setCapture, tryClickerAction } from './clicker.js';
import { icon } from './icons.js';

const GESTURE_LABEL = { press: 'press', double: 'double press', long: 'long press' };
const LOG_MAX = 8;

/**
 * The drawn buttons of a presenter like the Norwii N9S, and the keys each sends (the USB clicker's hold ▲ / ▼ send
 * F5 / Esc and . / b, its double press Tab Tab or Tab Enter). Other mapped inputs are listed under it.
 */
export const DEVICE = [
  { btn: 'volup', label: 'Volume +', keys: ['AudioVolumeUp'] },
  { btn: 'up', label: '▲', keys: ['PageUp', 'F5', 'Escape'] },
  { btn: 'mid', label: '●', keys: ['Tab', 'Enter'] },
  { btn: 'down', label: '▼', keys: ['PageDown', '.', 'b'] },
  { btn: 'voldown', label: 'Volume −', keys: ['AudioVolumeDown'] },
];
const deviceIds = (d) => d.keys.map((k) => inputId({ type: 'key', key: k }));

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

const nothing = () => h('span', { class: 'pg-none' }, '— nothing');
const act = (a) => (a ? actionLabel(a) : null);

let dlg = null;

/** Open the playground. o = { toast }. */
export function openPlayground(o = {}) {
  dlg?.close();
  const bindings = getBindings();
  const reviewing = clickerReviewing();
  const now = h('div', { class: 'pg-now', role: 'status', 'aria-live': 'polite' });
  const logEl = h('ol', { class: 'pg-log' });
  const log = [];
  const timers = new Map();

  // Every input the map uses, once, in map order; those on the drawn clicker go with their button.
  const inputs = [];
  for (const b of bindings) if (!inputs.some((i) => inputId(i) === inputId(b.input))) inputs.push(b.input);
  const onDevice = new Set(DEVICE.flatMap(deviceIds));
  const others = inputs.filter((i) => !onDevice.has(inputId(i)));
  const btnOf = (id) => DEVICE.find((d) => deviceIds(d).includes(id))?.btn ?? null;

  // ---- the drawing ----
  const summary = (ids) =>
    ids.flatMap((id) => {
      const input = inputs.find((i) => inputId(i) === id);
      if (!input) return [];
      return gesturesOf(bindings, id).map((g) => {
        const d = describe(bindings, input, g);
        const both = d.global === d.review;
        return h('li', {}, h('span', { class: 'pg-g' }, `${inputLabel(input)} · ${GESTURE_LABEL[g]}`), ' ',
          both ? act(d.global) : [act(d.global) ?? '—', h('small', {}, ` · review: ${act(d.review) ?? '—'}`)]);
      });
    });
  const device = h('div', { class: 'pg-device', 'aria-label': 'The clicker' },
    ...DEVICE.map((d) => {
      const lines = summary(deviceIds(d));
      return h('div', { class: 'pg-btn', 'data-btn': d.btn },
        h('span', { class: `pg-cap${d.btn.startsWith('vol') ? ' vol' : ''}` }, d.label),
        lines.length ? h('ul', {}, lines) : h('div', { class: 'pg-none small' }, 'not mapped'));
    }),
    others.length ? h('div', { class: 'pg-btn pg-other', 'data-btn': 'other' }, h('span', { class: 'pg-cap' }, 'Other'), h('ul', {}, summary(others.map(inputId)))) : null);

  // ---- the map: per button and press, Normal | Review mode ----
  const ordered = [...DEVICE.flatMap((d) => inputs.filter((i) => deviceIds(d).includes(inputId(i)))), ...others];
  const map = h('table', { class: 'pg-map' },
    h('thead', {}, h('tr', {}, h('th', {}, 'Button'), h('th', {}, 'Press'), h('th', { class: reviewing ? '' : 'on' }, 'Normal'), h('th', { class: reviewing ? 'on' : '' }, 'Review mode'))),
    h('tbody', {}, ordered.flatMap((input) =>
      gesturesOf(bindings, inputId(input)).map((g) => {
        const d = describe(bindings, input, g);
        return h('tr', { 'data-input': inputId(input), 'data-gesture': g },
          h('td', {}, h('kbd', {}, inputLabel(input))), h('td', {}, GESTURE_LABEL[g]),
          h('td', { class: 'g' }, act(d.global) ?? nothing()), h('td', { class: 'r' }, act(d.review) ?? nothing()));
      }))));

  // ---- a press: show it, light it up, log it; never run it ----
  const lit = (el) => {
    if (!el) return;
    el.classList.add('hit');
    clearTimeout(timers.get(el));
    timers.set(el, setTimeout(() => el.classList.remove('hit'), 1200));
  };
  function shown(input, gesture) {
    const id = inputId(input);
    const d = describe(bindings, input, gesture);
    const mapped = d.global || d.review;
    const line = (layer, label, a) => h('div', { class: `pg-l${(layer === 'review') === reviewing ? ' on' : ''}`, 'data-layer': layer }, h('span', { class: 'pg-lk' }, label), ' → ', a ? h('b', {}, actionLabel(a)) : nothing());
    now.replaceChildren(
      h('div', { class: 'pg-got' }, h('kbd', {}, inputLabel(input)), h('span', { class: 'pg-gest' }, GESTURE_LABEL[gesture])),
      ...(mapped ? [line('global', 'Normal', d.global), line('review', 'Review mode', d.review)] : [h('div', { class: 'pg-l' }, 'Not mapped: learn it in Settings → Clicker')]),
      h('div', { class: 'small muted' }, 'Not run: the playground only shows it.'));
    lit(device.querySelector(`.pg-btn[data-btn="${btnOf(id) ?? 'other'}"]`));
    lit(map.querySelector(`tr[data-input="${CSS.escape(id)}"][data-gesture="${gesture}"]`));
    const a = reviewing ? d.review : d.global;
    log.unshift(h('li', {}, h('time', {}, new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })), ' ', h('kbd', {}, inputLabel(input)), ` ${GESTURE_LABEL[gesture]} → ${a ? actionLabel(a) : 'nothing'}`));
    log.length = Math.min(log.length, LOG_MAX);
    logEl.replaceChildren(...log);
  }

  // The same press / double / long timing as the real clicker: a double press is only waited for where one is mapped
  // (in either layer here). The press entry carries the Normal action, so Tab then Enter still counts as a double.
  const seen = new Map(); // id → input
  const gestures = createGestures({ fire: (_a, info) => shown(seen.get(info.id), info.gesture) });
  function onRaw(e) {
    const input = inputOf(e);
    if (!input) return;
    const isKey = e.type === 'keydown' || e.type === 'keyup';
    if (!isKey && e.target?.closest?.('dialog.playground')) return;
    e.preventDefault?.();
    e.stopPropagation?.();
    if (e.repeat) return;
    const id = inputId(input);
    if (e.type === 'keyup' || e.type === 'mouseup') return gestures.up(id);
    noteClickerSeen();
    seen.set(id, input);
    const set = Object.fromEntries(gesturesOf(bindings, id).map((g) => [g, g]));
    set.press = describe(bindings, input, 'press').global ?? 'press';
    gestures.down({ id, input, set }, e.canUp !== false);
  }

  // ---- try an action on purpose ----
  const tryList = h('div', { class: 'pg-try' },
    ACTIONS.map(([a, label]) => h('button', { type: 'button', 'data-action': a, title: `Close the playground and run: ${label}`, onclick: () => {
      dlg.close();
      tryClickerAction(a);
      o.toast?.(`Tried: ${label}`, 2000);
    } }, icon('play'), label)));

  now.replaceChildren(h('div', { class: 'pg-wait' }, h('b', {}, 'Press any clicker button'), h('span', {}, 'once, twice quickly, or hold it. It lights up here and nothing runs.')));
  dlg = h('dialog', { class: 'settings playground', 'aria-label': 'Clicker playground' },
    h('div', { class: 'set-head' }, h('span', { class: 'kicker' }, h('span', { class: 'slashes' }, '//'), ' Clicker playground'), h('button', { type: 'button', class: 'ghost icon-btn', 'aria-label': 'Close', title: 'Close', onclick: () => dlg.close() }, icon('x'))),
    h('div', { class: 'set-body' },
      h('p', { class: 'small muted' }, 'Your clicker\'s buttons, from Settings → Clicker. ', h('span', { class: 'pg-mode' }, `Now: ${reviewing ? 'Review mode' : 'Normal'}`)),
      h('div', { class: 'pg-top' }, device, h('div', { class: 'pg-side' }, now, h('h4', {}, 'Last presses'), logEl)),
      h('h4', {}, 'Every button and press'),
      h('div', { class: 'pg-scroll' }, map),
      h('h4', {}, 'Try an action'),
      h('p', { class: 'small muted' }, 'Runs it for real: the playground closes first, so you see what it does.'),
      tryList));
  document.body.append(dlg);
  setCapture(onRaw);
  // Esc is a clicker key here: it shows up as a press instead of closing.
  dlg.addEventListener('cancel', (e) => e.preventDefault());
  const me = dlg;
  me.addEventListener('close', () => {
    gestures.reset();
    for (const t of timers.values()) clearTimeout(t);
    me.remove();
    // (close fires later: a playground opened since keeps the presses)
    if (dlg !== me) return;
    setCapture(null);
    dlg = null;
  });
  dlg.showModal();
  return dlg;
}
