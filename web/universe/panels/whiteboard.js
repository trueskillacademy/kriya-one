// Whiteboard in the OS view: the items open on Kriya's canvas, one tab each, and under each its versions, through
// Kriya's own frame, origin and sandbox: the Canvas panel (canvas.js) with Kriya's own Point & say over the page
// (web/review.js: pin what should change, type or say it, send it to Kriya). On the phone: the list of boards first,
// then the board, with a way back.
import { meant } from './tabs.js';
import { watch } from './live.js';
import { borrow, button, make, styles, twoPane } from './ui.js';

export function mount(el, desk, opts = {}) {
  styles();
  void borrow(['ps-bar', 'ps-box', 'ps-chip', 'ps-chips', 'ps-el', 'ps-flag', 'ps-host', 'ps-input', 'ps-last', 'ps-layer', 'ps-marks', 'ps-note', 'ps-pin', 'ps-rubber', 'ps-spot', 'ps-where', 'ps-x']); // Point & say's own look, from Classic
  const two = twoPane(desk, { cls: 'osp-board', listLabel: 'Boards', backLabel: 'All boards' });
  el.replaceChildren(two.el);
  const box = make('div', { className: 'b-box' });
  two.detail.replaceChildren(box);
  let title = 'Whiteboard';
  let inst = null;
  let live = null;
  let items = [];
  let wanted = opts.tab ?? null;
  const setTitle = (t) => {
    title = t || 'Whiteboard';
    desk.title?.(title);
    el.dispatchEvent(new CustomEvent('os-title', { detail: title, bubbles: true }));
    drawList();
  };

  function drawList() {
    const at = inst?.at?.();
    two.list.replaceChildren(make('h3', { textContent: items.length ? `${items.length} on the board` : 'Nothing on the board' }),
      ...items.map((i) => make('button', { type: 'button', className: 'osp-row', onclick: () => pick(i.id), attrs: { 'aria-current': i.id === at ? 'true' : null } }, make('span', { className: 'tx', textContent: i.title }))),
      items.length ? null : make('p', { className: 'osp-quiet', textContent: 'What Kriya puts on the canvas shows here.' }));
  }
  function pick(id) {
    inst?.tab(id);
    two.show('detail');
    drawList();
  }

  const ready = (async () => {
    live = await watch((what) => {
      if (what !== 'all' && what !== 'canvas') return;
      items = live?.state.canvas.items ?? [];
      drawList();
    });
    items = live.state.canvas.items;
    inst = await (await import('./canvas.js')).mount(box, {
      title: setTitle,
      point: true,
      toast: (t) => desk.toast?.(t),
      empty: 'Nothing is on the whiteboard yet. What Kriya makes for you, pages, plans, pictures, shows here.',
    });
    if (wanted) go({ tab: wanted });
    drawList();
    if (!desk.phone || wanted) two.show('detail', false);
  })().catch((e) => box.replaceChildren(make('p', { className: 'pv-none', textContent: e?.message || 'The whiteboard did not start.' }), button('Try again', () => location.reload())));

  function go({ tab } = {}) {
    if (!tab) return;
    if (!inst) return void (wanted = tab);
    const id = meant(items.map((i) => ({ id: i.id, name: i.title })), tab);
    if (id) pick(id);
  }
  return {
    ready,
    shown(on) {
      two.el.hidden = !on;
      inst?.shown(on);
    },
    go,
    title: () => title,
    focus: () => (desk.phone && two.at() === 'list' ? two.list.querySelector('button') : null)?.focus() ?? inst?.focus(),
    close() {
      inst?.close();
      live?.stop();
      two.off();
    },
  };
}
