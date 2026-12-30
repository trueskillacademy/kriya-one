// SET1: what a card with a growing list shows of it (summaryRow: how many, and a button), and the list's own page
// (listPage: search, filters, order, 50 rows at a time). web/one/lists.js has the logic, web/one/routes.js (LISTS) the
// addresses, web/one/shell.js the page round it. A list says what its rows are; everything else is the same for all.
import { icon } from '../icons.js';
import { emptyState } from '../kit/kit.js';
import { patch } from '../kit/live.js';
import { PAGE, listHash, pick, plural, readList } from './lists.js';
import { place } from './place.js';
import { listHref } from './routes.js';
import { modeOf } from './state.js';
import { h, live } from './ui.js';

/**
 * In a card, in place of its list: "112 skills · 98 on · 2 need fixing" and the button to the list's page.
 * `count`: the words; `facts` [{ text, f? }]: at most two more (f: a link to the list with that filter).
 */
export function summaryRow({ key, count, facts = [], label }) {
  const href = listHref(key, modeOf());
  return h('div', { class: 'sumrow', 'data-summary': key },
    h('p', {}, h('b', {}, count), facts.filter(Boolean).map((x) => [' · ', x.f ? h('a', { href: `${href}?f=${x.f}` }, x.text) : x.text])),
    h('a', { class: 'go', href, 'data-manage': key }, label, icon('chevron-right')));
}

/**
 * A list's page. `def`:
 *   key, one, many        the card's key; "skill", "skills"
 *   items()               the items as they are now, null while they load
 *   text(item)            the texts the search looks in
 *   row(item)             its <li>, with a key of its own (web/kit/live.js KEYS). A row is kept while its item is in
 *                         the list, so its handlers look the item up again when they need more than its key.
 *   filters, sorts        [{ id, label, test }], [{ id, label, cmp }]; the first order is the usual one
 *   search                the search box's placeholder
 *   empty                 { title, text } when there is nothing at all
 *   tools, top            nodes made once: at the end of the head ("+ New entry"), and above the search (a form)
 *   back                  the words of the link to the card ("Skill settings")
 *   $m                    the message line of its actions
 *   refresh()             read the items again; true when they changed
 *   views                 more than one list on the page: [{ id: '' | …, label, …what differs from the above }]
 * → the page, with .draw() to show the items again after an action.
 */
export function listPage(all) {
  let st = readList(place.hash);
  let def; // the list that shows: the page's only one, or the view the address names
  const view = () => (def = { ...all, ...(all.views?.find((v) => v.id === st.view) ?? all.views?.[0]) });
  view();
  let seen = place.hash;
  let limit = PAGE;
  let failed = '';
  const href = listHref(def.key, modeOf());
  const $q = h('input', { type: 'search', name: 'list-search', 'data-list-search': '', autocomplete: 'off', enterkeyhint: 'search', value: st.q });
  const $sort = h('select', { name: 'list-sort', 'aria-label': 'Sort by', onchange: () => set({ sort: $sort.value === def.sorts[0].id ? '' : $sort.value }) });
  const $sortBox = h('label', { class: 'lp-sort' }, h('span', {}, 'Sort'), $sort);
  const $views = all.views ? h('div', { class: 'lp-chips', role: 'group', 'aria-label': 'List' }) : null;
  const $count = h('b', { 'data-count': '' });
  const $chips = h('div', { class: 'lp-chips', role: 'group', 'aria-label': 'Show' });
  const $status = h('p', { class: 'small', role: 'status', tabindex: '-1', 'data-list-status': '' });
  const $list = h('div', { class: 'lp-list' });
  const $tools = h('div', { class: 'lp-tools', 'data-transient': '' }, h('label', { class: 'search' }, icon('search'), $q, h('kbd', { 'aria-hidden': 'true', title: 'Press / to search' }, '/')), $sortBox);
  const el = h('section', { class: 'card list-page', 'data-list': def.key },
    h('div', { class: 'lp-head' }, h('p', {}, $count, ' · ', h('a', { href: href.replace(/\/all$/, ''), 'data-list-back': '' }, def.back)), def.tools ?? null),
    def.top ?? null, $views, $tools, $chips, $status, def.$m ?? null, $list);

  /** Something in the address changed (typing, a chip, the order): kept in it, so a reload or a link shows the same. */
  function set(next) {
    st = { ...st, ...next };
    limit = PAGE;
    view();
    try {
      place.rewrite(listHash(place.hash, st));
      seen = place.hash;
    } catch {
      // the browser takes only so many address changes in a while: the list is right all the same
    }
    draw();
  }
  const clear = () => {
    $q.value = '';
    set({ q: '', f: '' });
    $q.focus({ preventScroll: true });
  };
  let used = null; // the row the focus was in last
  $list.addEventListener('focusin', (e) => (used = e.target.closest('li')));

  function draw() {
    const items = def.items();
    const sorts = def.sorts ?? [];
    $sortBox.hidden = sorts.length < 2;
    if ([...$sort.options].map((o) => o.value).join() !== sorts.map((s) => s.id).join()) $sort.replaceChildren(...sorts.map((s) => h('option', { value: s.id }, s.label)));
    $sort.value = (sorts.find((s) => s.id === st.sort) ?? sorts[0])?.id ?? '';
    if ($views) patch($views, all.views.map((v) => h('button', { type: 'button', name: `list-view-${v.id || 'first'}`, 'aria-pressed': String(v.label === def.label), onclick: () => (($q.value = ''), set({ view: v.id, q: '', f: '', sort: '' })) }, v.label)));
    $q.placeholder = def.search ?? `Search ${def.many}`;
    $q.setAttribute('aria-label', `Search ${def.many}`);
    $count.textContent = items ? plural(items.length, def.one, def.many) : '';
    const none = !items?.length;
    $tools.hidden = !!items && none; // (there while they load: the caret is in it already)
    $chips.hidden = none || !def.filters;
    if (!items) return void patch($list, [h('p', { class: failed ? 'msg err' : 'muted small' }, failed || 'Loading…')]);
    const f = def.filters?.find((x) => x.id === st.f) ? st.f : '';
    if (def.filters) patch($chips, [{ id: '', label: 'All', test: () => true }, ...def.filters].map((x) => h('button', { type: 'button', name: `list-filter-${x.id || 'all'}`, 'data-f': x.id, 'aria-pressed': String(x.id === f), onclick: () => set({ f: x.id }) }, x.label, ' ', h('span', { class: 'n' }, items.filter(x.test).length))));
    const found = none ? [] : pick(items, st, def);
    const said = none ? '' : st.q.trim() || f ? `${found.length} of ${plural(items.length, def.one, def.many)} ${found.length === 1 ? 'matches' : 'match'}` : found.length > limit ? `The first ${limit} of ${found.length}` : '';
    if ($status.textContent !== said) $status.textContent = said;
    const left = found.length - limit;
    patch($list, none
      ? [emptyState({ title: def.empty.title, text: def.empty.text })]
      : !found.length
        ? [emptyState({ title: st.q.trim() ? `No ${def.one} matches “${st.q.trim()}”.` : `No ${def.one} here.`, action: { label: 'Clear search', onClick: clear } })]
        : [
            h('ul', { class: 'list', 'aria-label': def.many[0].toUpperCase() + def.many.slice(1) }, found.slice(0, limit).map(def.row)),
            left > 0 ? h('div', { class: 'row lp-more' }, h('button', { type: 'button', name: 'list-more', onclick: more }, `Show ${Math.min(PAGE, left)} more`), h('span', { class: 'small' }, `${left} not shown`)) : null,
          ]);
    // The row the keyboard was in is gone (deleted, or the filter no longer shows it): carry on from the line above.
    if (used && !used.isConnected && (!document.activeElement || document.activeElement === document.body)) $status.focus({ preventScroll: true });
    if (used && !used.isConnected) used = null;
  }
  function more() {
    const at = limit;
    limit += PAGE;
    draw();
    const li = $list.querySelectorAll('ul.list > li')[at];
    li?.setAttribute('tabindex', '-1');
    li?.focus({ preventScroll: true });
  }

  $q.addEventListener('input', () => set({ q: $q.value }));
  $q.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing || !$q.value) return;
    e.preventDefault();
    $q.value = '';
    set({ q: '' });
  });
  const refresh = async () => {
    // Another address for the same page (a link with a filter, the assistant's): the list as that says.
    if (place.hash !== seen) {
      seen = place.hash;
      st = readList(seen);
      $q.value = st.q;
      limit = PAGE;
      view();
      draw();
    }
    try {
      const changed = await def.refresh();
      if (!changed && !failed) return;
      failed = '';
    } catch (err) {
      failed = err.message;
      if (def.items()) return; // what is there stays
    }
    draw();
  };
  draw();
  void refresh();
  live(el, refresh);
  el.draw = draw;
  return el;
}
