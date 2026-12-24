// MEET-CARDS1 · the card editor of the Meeting Coach window, before or during a meeting: which cards there are, their
// order, title and icon, what each shows in the user's own words, where it may look and how often. It works on a copy
// (a draft): nothing that arrives from the meeting touches it, and leaving with changes asks first.
import { button, confirm, field, segmented, toast } from '../kit/kit.js';
import { h } from '../kit/dom.js';
import { icon } from '../icons.js';
import { baseName, checkLayout, cleanLayout, defaultLayout, EVERY, EXAMPLES, iconFor, ICONS, INSTRUCTION_MAX, moveCard, setCount, SOURCES_MAX, TITLE_MAX } from './cardslib.js';
import { pickPath } from './filepick.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * api(path, body, method); onUse(layout, id | null): use these cards (id: of the saved layout, null: this time only);
 * filesWhy(): why files can't be used on the engine in use, or ''; onClose(); onLayouts(list): the saved layouts changed. `.open({ layouts, id, layout })`; `.dirty`.
 */
export function createEditor({ api, filesWhy = () => '', onUse, onClose, onLayouts }) {
  const S = { layouts: [], id: 'default', name: '', base: null, baseName: '', draft: null, at: 0, errors: [], busy: false };
  const el = h('section', { class: 'coach-editor', 'data-coach-editor': '', 'aria-label': 'Edit the cards', hidden: true });
  const builtInLayout = () => S.layouts.find((l) => l.id === 'default')?.layout ?? defaultLayout();
  const card = () => S.draft.cards[S.at];
  const builtIn = () => S.id === 'default' || S.id === 'new';
  const dirty = () => !!S.draft && (!same(S.draft, S.base) || (!builtIn() && S.name !== S.baseName));
  Object.defineProperty(el, 'dirty', { get: dirty });

  // Drawn once per open; what changes with the draft is redrawn part by part, so the focus and the caret stay.
  const $layouts = h('select', { class: 'k-input', name: 'coach-layout' });
  const $name = h('input', { class: 'k-input', type: 'text', maxlength: '60', name: 'layout-name', oninput: () => ((S.name = $name.value), nameField.setError(null)) });
  const nameField = field({ label: 'Name of this layout', control: $name });
  const $remove = button({ label: 'Delete this layout', variant: 'danger-quiet', size: 'sm', icon: 'trash-2', attrs: { 'data-act': 'delete-layout' }, onClick: remove });
  const $reset = button({ label: 'Reset to default', size: 'sm', icon: 'rotate-ccw', attrs: { 'data-act': 'reset' }, onClick: reset });
  const $count = segmented({ label: 'How many cards', name: 'count', value: 3, options: [{ value: 3, label: '3 cards' }, { value: 4, label: '4 cards' }], onChange: recount });
  const $tabs = h('div', { class: 'coach-editor-tabs', role: 'tablist', 'aria-label': 'Cards, first to last', onkeydown: tabKeys });
  const $card = h('div', { class: 'coach-editor-card', role: 'tabpanel', id: 'coach-editor-card' });
  const $save = button({ label: 'Save and use', variant: 'primary', attrs: { 'data-act': 'save' }, onClick: save });
  const $once = button({ label: 'Use without saving', attrs: { 'data-act': 'use-once' }, onClick: () => ready() && (onUse(cleanLayout(S.draft), null), leave()) });
  const $err = h('p', { class: 'coach-err', role: 'alert', hidden: true });
  const $title = h('h2', { tabindex: '-1' }, 'Edit the cards');
  el.append(
    h('div', { class: 'coach-detail-top' }, button({ label: 'Back', icon: 'arrow-left', attrs: { 'data-act': 'editor-back' }, onClick: back }), $title),
    h('div', { class: 'coach-editor-grid' }, field({ label: 'Layout', control: $layouts }), nameField),
    h('div', { class: 'coach-row' }, $count, $reset, $remove),
    $tabs, $card,
    h('div', { class: 'coach-editor-foot' }, $err, h('div', { class: 'coach-row' }, $save, $once)));

  // ------------------------------------------------------------ the layout

  function load(id, layout, name) {
    Object.assign(S, { id, base: cleanLayout(layout), name, baseName: name, at: 0, errors: [] });
    S.draft = cleanLayout(layout);
    draw();
  }
  $layouts.addEventListener('change', async () => {
    const id = $layouts.value;
    if (id === 'new') { // a copy of what is on screen, under a name of its own
      Object.assign(S, { id, name: '', baseName: '' });
      draw();
      return $name.focus();
    }
    if (dirty() && !(await confirm({ title: 'Leave your changes?', message: 'The changes to these cards are not saved.', ok: 'Leave them', cancel: 'Keep editing' }))) return void ($layouts.value = S.id);
    const l = S.layouts.find((x) => x.id === id);
    load(id, l.layout, id === 'default' ? 'My cards' : l.name);
  });
  function reset() {
    const was = S.draft;
    S.draft = cleanLayout(builtInLayout());
    S.at = 0;
    S.errors = [];
    draw();
    toast('These are the default cards again.', { action: { label: 'Undo', run: () => ((S.draft = was), draw()) } });
  }
  async function remove() {
    if (!(await confirm({ title: `Delete “${S.baseName}”?`, message: 'The cards on screen stay until you pick another layout.', ok: 'Delete', danger: true }))) return;
    try {
      await api(`/api/coach/layouts/${encodeURIComponent(S.id)}`, undefined, 'DELETE');
      S.layouts = S.layouts.filter((l) => l.id !== S.id);
      onLayouts(S.layouts);
      load('default', builtInLayout(), 'My cards');
      $layouts.focus();
    } catch (e) {
      fail(`Not deleted: ${e.message}`);
    }
  }
  function recount(n) {
    S.draft = setCount(S.draft, n);
    S.at = Math.min(S.at, n - 1);
    drawTabs();
    drawCard();
  }

  // ------------------------------------------------------------ save, use, leave

  const fail = (text) => (($err.textContent = text ?? ''), ($err.hidden = !text));
  /** Every card says what it shows; else the first gap opens, with the focus on it. */
  function ready() {
    fail('');
    S.errors = checkLayout(S.draft);
    if (!S.errors.length) return true;
    S.at = S.draft.cards.findIndex((c) => c.id === S.errors[0].id);
    drawTabs();
    drawCard();
    $card.querySelector(`[name="${S.errors[0].field}"]`)?.focus();
    return false;
  }
  async function save() {
    if (S.busy || !ready()) return;
    const layout = cleanLayout(S.draft);
    if (S.id === 'default' && same(layout, S.base)) return onUse(layout, 'default'), leave();
    const name = S.name.trim();
    if (!name) return nameField.setError('Give this layout a name.'), $name.focus();
    S.busy = true;
    $save.setAttribute('aria-busy', 'true');
    try {
      const r = await api(`/api/coach/layouts/${builtIn() ? 'new' : encodeURIComponent(S.id)}`, { name, layout }, 'PUT');
      const l = await api('/api/coach/layouts');
      S.layouts = l.layouts;
      const id = builtIn() ? r.id ?? l.layouts.findLast((x) => x.name === name)?.id : S.id;
      onLayouts(S.layouts);
      onUse(cleanLayout(r.layout ?? layout), id ?? null);
      if (r.warnings?.length) toast(`Saved. ${r.warnings.map((w) => w.why).join(' ')}`, { status: 'warn', ms: 9000 });
      leave();
    } catch (e) {
      fail(`Not saved: ${e.message}`);
    } finally {
      S.busy = false;
      $save.removeAttribute('aria-busy');
    }
  }
  const leave = () => ((S.draft = null), onClose());
  async function back() {
    if (dirty() && !(await confirm({ title: 'Leave your changes?', message: 'The changes to these cards are not saved.', ok: 'Leave them', cancel: 'Keep editing' }))) return;
    leave();
  }

  // ------------------------------------------------------------ the cards

  function tabKeys(e) {
    const n = S.draft.cards.length;
    const to = { ArrowRight: S.at + 1, ArrowDown: S.at + 1, ArrowLeft: S.at - 1, ArrowUp: S.at - 1, Home: 0, End: n - 1 }[e.key];
    if (to === undefined || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    choose((to + n) % n, true);
  }
  function choose(i, focus) {
    S.at = i;
    drawTabs();
    drawCard();
    if (focus) $tabs.children[i].focus();
  }
  function drawTabs() {
    const focused = $tabs.contains(document.activeElement);
    $tabs.replaceChildren(...S.draft.cards.map((c, i) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(i === S.at), 'aria-controls': 'coach-editor-card', tabindex: i === S.at ? '0' : '-1', 'data-coach-tab': c.id, 'data-bad': S.errors.some((e) => e.id === c.id) || null, onclick: () => choose(i, true) },
      icon(iconFor(c.icon)), h('span', {}, c.title || 'No title'))));
    if (focused) $tabs.children[S.at].focus();
  }
  const set = (patch) => (S.draft = { ...S.draft, cards: S.draft.cards.map((c, i) => (i === S.at ? { ...c, ...patch } : c)) });

  function drawCard() {
    const c = card();
    $card.setAttribute('aria-label', c.title || 'Card');
    const bad = (f) => S.errors.find((e) => e.id === c.id && e.field === f)?.text;
    const $t = h('input', { class: 'k-input', type: 'text', name: 'title', maxlength: String(TITLE_MAX), value: c.title, oninput: () => (set({ title: $t.value }), clear(title, 'title'), drawTabs()) });
    const title = field({ label: 'Title', control: $t, error: bad('title') });
    const $i = h('textarea', { class: 'k-input', name: 'instruction', rows: '4', maxlength: String(INSTRUCTION_MAX), value: c.instruction, oninput: () => (set({ instruction: $i.value }), clear(what, 'instruction')) });
    const what = field({ label: 'What should this card show?', hint: 'Say it as you would to a colleague.', control: $i, error: bad('instruction') });
    const clear = (f, name) => (f.setError(null), (S.errors = S.errors.filter((e) => !(e.id === c.id && e.field === name))));
    const example = (x) => h('button', { type: 'button', class: 'coach-example', 'data-act': 'example', onclick: () => {
      const was = $i.value;
      $i.value = x.text;
      $i.dispatchEvent(new Event('input'));
      if (x.needs === 'pack' && !card().sources.some((s) => s.type === 'pack')) toggleSource('pack', true), drawSources();
      if (was && was !== x.text) toast('Example filled in.', { action: { label: 'Undo', run: () => $i.isConnected && (($i.value = was), $i.dispatchEvent(new Event('input'))) } });
      if (x.needs === 'file' && !card().sources.some((s) => s.path)) return void $sources.querySelector('[data-act=add-source]')?.focus();
      $i.focus();
    } }, x.label);

    const $sources = h('div', { class: 'coach-sources' });
    const toggleSource = (type, on) => set({ sources: on ? [...card().sources, { type }] : card().sources.filter((s) => s.type !== type) });
    const drawSources = () => {
      const list = card().sources;
      const full = list.length >= SOURCES_MAX;
      const check = (type, label) => {
        const on = list.some((s) => s.type === type);
        return h('label', { class: 'coach-check' }, h('input', { type: 'checkbox', name: `source-${type}`, checked: on, disabled: full && !on, onchange: (e) => (toggleSource(type, e.target.checked), drawSources(), $sources.querySelector(`[name="source-${type}"]`).focus()) }), label);
      };
      $sources.replaceChildren(...[
        check('pack', 'My context pack'),
        check('master', 'Ask Kriya'),
        ...list.filter((s) => s.path).map((s) => h('div', { class: 'coach-source', 'data-coach-source': s.type }, icon(s.type === 'file' ? 'file-text' : 'folder'), h('span', { title: s.path }, baseName(s.path)),
          button({ label: `Remove ${baseName(s.path)}`, variant: 'icon', size: 'sm', icon: 'x', onClick: () => (set({ sources: card().sources.filter((o) => o !== s && !same(o, s)) }), drawSources(), $sources.querySelector('[data-act=add-source]').focus()) }))),
        button({ label: 'Add a file or folder', size: 'sm', icon: 'plus', disabled: full, attrs: { 'data-act': 'add-source' }, onClick: async () => {
          const id = c.id;
          const p = await pickPath({ api });
          if (!p || !S.draft || card().id !== id) return;
          if (!card().sources.some((s) => same(s, p))) set({ sources: [...card().sources, p] });
          drawSources();
          $sources.querySelector('[data-act=add-source]')?.focus();
        } }),
        filesWhy() ? h('p', { class: 'coach-hint', 'data-coach-files-why': '' }, filesWhy()) : null,
        full ? h('p', { class: 'coach-hint' }, `At most ${SOURCES_MAX} places for one card.`) : null,
      ].filter(Boolean));
    };
    drawSources();

    const move = (by) => {
      S.draft = moveCard(S.draft, S.at, by);
      S.at += by;
      drawTabs();
      drawCard();
      const act = by < 0 ? 'earlier' : 'later';
      const b = $card.querySelector(`[data-act="${act}"]`);
      (b.disabled ? $card.querySelector(`[data-act="${by < 0 ? 'later' : 'earlier'}"]`) : b).focus();
    };
    const icons = h('div', { class: 'coach-icons' }, segmented({ label: 'Icon', name: 'icon', value: c.icon, options: ICONS.map((i) => ({ value: i.name, title: i.label, icon: i.icon })), onChange: (v) => (set({ icon: v }), drawTabs()) }));
    $card.replaceChildren(
      h('div', { class: 'coach-editor-col' }, title, what, h('div', { class: 'coach-examples', role: 'group', 'aria-label': 'Examples to start from' }, h('span', { class: 'coach-hint' }, 'Examples:'), EXAMPLES.map(example))),
      h('div', { class: 'coach-editor-col' },
        field({ label: 'Where may it look?', hint: 'It always follows the conversation. Files are on the computer Kriya runs on.', control: $sources }),
        field({ label: 'How often', hint: 'With minutes: at most that often.', control: segmented({ label: 'How often', name: 'every', value: c.every, options: EVERY, onChange: (v) => set({ every: v }) }) }),
        field({ label: 'Icon', control: icons }),
        h('div', { class: 'coach-row' },
          button({ label: 'Move earlier', size: 'sm', icon: 'chevron-left', disabled: S.at === 0, attrs: { 'data-act': 'earlier' }, onClick: () => move(-1) }),
          button({ label: 'Move later', size: 'sm', icon: 'chevron-right', disabled: S.at === S.draft.cards.length - 1, attrs: { 'data-act': 'later' }, onClick: () => move(1) }))));
  }

  function draw() {
    fail('');
    nameField.setError(null);
    $layouts.replaceChildren(...S.layouts.map((l) => h('option', { value: l.id }, l.id === 'default' ? 'Default' : l.name)), h('option', { value: 'new' }, 'New layout…'));
    $layouts.value = S.id;
    $name.value = S.name;
    $remove.hidden = builtIn();
    $count.value = S.draft.count;
    drawTabs();
    drawCard();
  }

  el.open = ({ layouts, id, layout }) => {
    S.layouts = layouts;
    const saved = layouts.find((l) => l.id === id);
    load(saved?.id ?? 'default', saved?.layout ?? defaultLayout(), !saved || saved.id === 'default' ? 'My cards' : saved.name);
    if (!same(S.draft, cleanLayout(layout))) (S.draft = cleanLayout(layout)), draw(); // used without saving
    $title.focus();
  };
  return el;
}
