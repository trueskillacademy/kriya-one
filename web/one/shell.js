// Kriya One's Settings shell (web/one.html, web/one/settings.css): the header (brand, chips, the save state, light /
// dark, full screen), the left nav of sections (a strip on a phone) with its search, the routes in the hash, the home
// page of categories with its search, and a category's page of cards in groups (web/one/sections.js).
import { icon } from '../icons.js';
import { armOpenFullscreen, fullscreenButton, headerChips } from '../onechrome.js';
import { voiceWarnChip } from '../voicechip.js';
import { api, panelCall } from './core.js';
import { M, S, setM } from './state.js';
import { actingIn, onAction } from './feedback.js';
import { carried, same, seed, swap } from '../kit/live.js';
import { $app, appWindow, h } from './ui.js';
import { cardAt, MOVED, OLD_IDS, SECTIONS } from './sections.js';
import { keepTheme } from '../themeprefs.js';

// The theme: web/kit/theme.js applies the user's pick (else the OS) before first paint; a pick is kept for the user
// (server/one.ts appearance). The header's ◐ is a quick light / dark flip; every theme is in Settings → Appearance.
document.getElementById('theme').addEventListener('click', () => flipTheme());
keepTheme((theme) => api('/api/one/appearance', { theme }));
/**
 * The ◐ flip (0.4.14): the opposite of what shows. When that is what the OS shows anyway, the pick is cleared and the
 * page follows the OS again (never a pinned copy of the OS's choice); high contrast flips to its other high contrast.
 */
export function flipTheme() {
  const k = window.TSKit;
  if (!k) return;
  const m = k.mode();
  const dark = k.isDark();
  if (m.startsWith('hc-')) return k.setMode(dark ? 'hc-light' : 'hc-dark');
  const osDark = matchMedia('(prefers-color-scheme: dark)').matches;
  k.setMode(!dark === osDark ? 'system' : dark ? 'light' : 'dark');
}

// The header's full-screen button, and "Open full screen" (web/onechrome.js); the engine and quota chips once set up.
document.getElementById('fs-slot')?.replaceWith(fullscreenButton('icon-btn'));
armOpenFullscreen();
let chips = null;

export function header(v) {
  if (v?.setupDone && !chips) document.getElementById('one-chips')?.replaceChildren(...(chips = [...headerChips({ call: panelCall }), voiceWarnChip({ call: panelCall, open: () => (location.hash = '#settings/models/services') })]));
  const brand = document.getElementById('brand');
  brand.replaceChildren(v?.logo ? h('img', { class: 'mark tile', src: v.logo, alt: '' }) : '');
  document.getElementById('name').textContent = v?.name ? `${v.name}${v.org ? ' · ' + v.org : ''}` : 'Kriya One';
  document.getElementById('back').hidden = !v?.setupDone;
  document.getElementById('help-link').hidden = !v?.setupDone;
}

// ---------------------------------------------------------------- the settings: routes, home, a category

/** The route in the hash: home, or a category and maybe a card in it. An old #<card> anchor gives that card's place. */
function route() {
  const hsh = decodeURIComponent(location.hash.replace(/^#/, ''));
  const m = hsh.match(/^settings(?:\/([\w-]+))?(?:\/([\w-]+))?$/);
  if (m) {
    const sec = SECTIONS.find((x) => x.id === m[1]);
    // A card merged into another (an older link): the card it is in now, and the address says so.
    if (sec && m[2] && MOVED[m[2]]) {
      history.replaceState(history.state, '', `#settings/${sec.id}/${MOVED[m[2]]}`);
      return { sec, key: MOVED[m[2]] };
    }
    return sec ? { sec, key: m[2] ?? null } : { sec: null, key: null };
  }
  const at = hsh ? cardAt(OLD_IDS[hsh] ?? hsh) : null;
  if (at) {
    const key = OLD_IDS[hsh] ?? hsh;
    history.replaceState(history.state, '', `#settings/${at.sec.id}/${key}`);
    return { sec: at.sec, key };
  }
  return { sec: null, key: null };
}

let query = ''; // the home page's search, kept while the page lives
let shownRoute = '';
let prevRoute = '';
const baseTitle = document.title;
// An installed app's window puts the app's name before the title itself ("Kriya One - …"): there, the section alone.
const pageTitle = (sec) => (appWindow() ? sec?.name ?? 'Settings' : sec ? `${sec.name} · ${baseTitle}` : `Settings · ${baseTitle}`);

// ---------------------------------------------------------------- the search (the home page's, the nav's, a section's on a phone)

const entries = () => SECTIONS.flatMap((sec) => sec.cards.flatMap((c) => [{ sec, key: c.key, title: c.title, words: c.words }, ...(c.also ?? []).map((a) => ({ sec, key: a.key, title: a.title, words: a.words, inside: c.title }))]));
function matches(q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const whole = q.toLowerCase().trim();
  return entries().filter((e) => {
    const hay = `${e.title} ${e.words} ${e.sec.name} ${e.inside ?? ''}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  }).sort((a, b) => Number(!a.title.toLowerCase().includes(whole)) - Number(!b.title.toLowerCase().includes(whole)));
}
/**
 * A search box and its results: typing filters the settings (every card and what is inside it) to the ones that
 * match; Enter opens the first, Esc clears. `onFilter(on)`: what gives way to the results (the tiles, the nav's list).
 */
function searchBox({ name, value = '', placeholder = 'Search settings, e.g. vault, voice, phone', onQuery = () => {}, onFilter = () => {}, key = false }) {
  const $results = h('div', { class: name === 'settings-search' ? 'results' : 's-results', hidden: true });
  const $input = h('input', { type: 'search', name, placeholder, 'aria-label': 'Search settings', autocomplete: 'off', enterkeyhint: 'search', value });
  // How many match, read out as the query changes (the list itself is not a live region: it would be read whole).
  const $count = h('span', { class: 'k-sr', role: 'status' });
  const show = () => {
    const q = $input.value;
    const on = !!q.trim();
    onFilter(on);
    $results.hidden = !on;
    if (!on) return void ($results.replaceChildren(), ($count.textContent = ''));
    const found = matches(q);
    $count.textContent = found.length ? `${found.length} setting${found.length === 1 ? '' : 's'} match` : 'No setting matches';
    $results.replaceChildren(
      found.length
        ? h('ul', { class: 'list hits', 'aria-label': 'Matching settings' }, found.map((e) => h('li', {}, h('a', { href: `#settings/${e.sec.id}/${e.key}`, 'data-hit': e.key }, h('span', { class: 'tile-ic sm' }, icon(e.sec.icon)), h('span', { class: 'tile-text' }, h('b', {}, e.title), h('span', { class: 'muted small' }, e.inside ? `${e.sec.name} → ${e.inside}` : e.sec.name)), h('span', { class: 'tile-go' }, icon('chevron-right'))))))
        : h('p', { class: 'muted small' }, `No setting matches “${q.trim()}”.`),
    );
  };
  $input.addEventListener('input', () => (onQuery($input.value), show()));
  $input.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return; // an IME's Enter picks a candidate
    if (e.key === 'Enter') {
      const first = matches($input.value)[0];
      if (first) location.hash = `#settings/${first.sec.id}/${first.key}`;
    } else if (e.key === 'Escape') ($input.value = ''), onQuery(''), show();
  });
  show();
  const $label = h('label', { class: 'search' }, icon('search'), $input, key ? h('kbd', { 'aria-hidden': 'true', title: 'Press / to search' }, '/') : null, $count);
  return { $label, $results, $input, clear: () => (($input.value = ''), show()) };
}
// "/" puts the caret in the search that is on the page (not while typing somewhere).
addEventListener('keydown', (e) => {
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
  const box = [...document.querySelectorAll('.search input[type=search]')].find((x) => x.getClientRects().length);
  if (box) (e.preventDefault(), box.focus());
});

// ---------------------------------------------------------------- the left nav (a strip of sections on a phone)

const $nav = document.getElementById('s-nav');
// The header's real height (it wraps onto two lines on a phone) and the strip of sections under it: the strip sticks
// right under the header, and a card a link lands on clears both (settings.css --s-top, --s-strip).
const $top = document.querySelector('header.top');
if ($top && $nav && 'ResizeObserver' in window) {
  new ResizeObserver(() => {
    document.documentElement.style.setProperty('--s-top', `${Math.round($top.getBoundingClientRect().height)}px`);
    document.documentElement.style.setProperty('--s-strip', `${Math.round($nav.getBoundingClientRect().height)}px`);
  }).observe($top);
  new ResizeObserver(() => document.documentElement.style.setProperty('--s-strip', `${Math.round($nav.getBoundingClientRect().height)}px`)).observe($nav);
}
let navSearch = null;
let navRoute = null;
function nav(r) {
  if (!$nav) return;
  if (!$nav.firstChild) {
    const $list = h('ol', {},
      h('li', {}, h('a', { class: 's-home', href: '#settings', 'data-nav': 'home' }, icon('layout-grid'), h('span', { class: 's-nav-text' }, h('span', {}, 'All settings')))),
      SECTIONS.map((sec) =>
        h('li', {},
          h('a', { href: `#settings/${sec.id}`, 'data-nav': sec.id }, icon(sec.icon), h('span', { class: 's-nav-text' }, h('span', {}, sec.name), h('span', { class: 's-nav-hint', 'data-nav-hint': sec.id }))),
          sec.cards.length > 1 ? h('ul', { class: 's-sub', hidden: true, 'aria-label': `In ${sec.name}` }, sec.cards.map((c) => h('li', {}, h('a', { href: `#settings/${sec.id}/${c.key}`, 'data-nav-card': c.key }, c.title)))) : null)));
    navSearch = searchBox({ name: 'settings-nav-search', placeholder: 'Search settings', key: true, onFilter: (on) => ($list.hidden = on) });
    navSearch.$label.classList.add('s-nav-search');
    $nav.replaceChildren(
      h('div', { class: 's-nav-h', 'aria-hidden': 'true' }, 'settings'),
      navSearch.$label, navSearch.$results, $list,
      h('div', { class: 's-nav-foot' }, h('span', { 'data-nav-foot': 'version' }), h('span', {}, location.host)));
  }
  $nav.hidden = false;
  // The home page has its own, bigger search.
  navSearch.$label.hidden = !r.sec;
  // A followed result (or any other move) leaves the list showing again, with the new page highlighted.
  const route = r.sec ? `${r.sec.id}/${r.key ?? ''}` : '';
  if (!r.sec || route !== navRoute) navSearch.clear();
  navRoute = route;
  for (const a of $nav.querySelectorAll('a[data-nav]')) {
    const on = a.dataset.nav === (r.sec ? r.sec.id : 'home');
    if (on) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
    const sub = a.nextElementSibling;
    if (sub) sub.hidden = !on;
    if (on && a.getClientRects().length) a.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  for (const a of $nav.querySelectorAll('a[data-nav-card]')) {
    if (r.sec && r.key && a.dataset.navCard === (cardAt(r.key)?.card.key ?? r.key) && a.closest('li:has(> a[aria-current])')) a.setAttribute('aria-current', 'location');
    else a.removeAttribute('aria-current');
  }
  navHints();
}
function navHints() {
  for (const el of $nav?.querySelectorAll('[data-nav-hint]') ?? []) {
    let t = '';
    try {
      t = SECTIONS.find((x) => x.id === el.dataset.navHint).hint();
    } catch {
      // the state has not got this part yet
    }
    if (el.textContent !== t) el.textContent = t;
  }
  const v = $nav?.querySelector('[data-nav-foot=version]');
  if (v) v.textContent = `v${S?.oneVersion ?? '?'}`;
}

// ---------------------------------------------------------------- the save state (the pill in the header)

// saved | saving… (an action runs) | unsaved (a field was changed and its Save not pressed) | error (the last action failed).
const $save = document.getElementById('save-state');
const edits = new Map(); // a field → its value before the user changed it
const before = new WeakMap();
let running = 0;
let failed = '';
let failTimer = 0;
const FIELD = 'input:not([type=search], [type=range], [type=file], [type=checkbox], [type=radio], [type=button], [type=submit]), textarea';
// A field's value as the pill compares it: a checkbox's is whether it is ticked.
const valueOf = (f) => (f.type === 'checkbox' ? String(f.checked) : f.value);
// Actions that send nothing typed (a Test, a Check, a Copy…): their end doesn't make what is typed beside them saved.
const READS = /^(test|check|copy|calibrate|fetch|reindex|show|download|refresh|reload|cancel|new link|get a join code)/i;
function saveState() {
  if (!$save) return;
  $save.hidden = !document.body.classList.contains('s-on');
  for (const [f, v] of edits) if (!f.isConnected || (v !== null && valueOf(f) === v)) edits.delete(f);
  const state = running ? 'saving' : failed ? 'error' : edits.size ? 'dirty' : 'saved';
  const [short, long] = { saved: ['saved', 'all changes saved'], saving: ['saving…', 'saving…'], dirty: ['unsaved', `unsaved · ${edits.size} field${edits.size === 1 ? '' : 's'}`], error: ['error', 'last action failed'] }[state];
  if ($save.dataset.state === state && $save.dataset.n === String(edits.size)) return;
  $save.dataset.state = state;
  $save.dataset.n = String(edits.size);
  $save.title = state === 'error' ? failed : state === 'dirty' ? 'Typed and not saved yet: press the Save button next to it.' : state === 'saved' ? 'Everything on this page is saved.' : 'Saving…';
  $save.replaceChildren(h('span', { class: 's-short' }, short), h('span', { class: 's-long' }, long));
}
const scopeOf = (el) => el?.closest?.('form, [data-unit], li') ?? el?.closest?.('[data-setting], .card') ?? null;
if ($save) {
  $app.addEventListener('focusin', (e) => e.target.matches?.(`${FIELD}, select`) && !before.has(e.target) && before.set(e.target, e.target.value));
  // A live redraw that moves typed text into a new field (web/kit/live.js swap) moves its unsaved mark along.
  carried.to = (from, to) => {
    if (edits.has(from)) edits.set(to, edits.get(from));
    if (before.has(from)) before.set(to, before.get(from));
  };
  $app.addEventListener('input', (e) => {
    const f = e.target;
    if (!f.matches?.(FIELD) || f.closest('[data-transient]')) return;
    if (!edits.has(f)) edits.set(f, before.get(f) ?? '');
    saveState();
  });
  $app.addEventListener('change', (e) => {
    const f = e.target;
    if (!f.matches?.('select, input[type=checkbox], input[type=radio]') || !f.closest('form, [data-unit]') || f.closest('[data-transient]')) return;
    // What it was before this change (a radio's group has no one value: it stays unsaved until its Save).
    if (!edits.has(f)) edits.set(f, f.type === 'checkbox' ? String(!f.checked) : f.type === 'radio' ? null : before.get(f) ?? null);
    saveState();
  });
  onAction((ev) => {
    if (ev.type === 'start') (running++, (failed = ''));
    else if (ev.type === 'end') running = Math.max(0, running - 1);
    else if (ev.kind === 'err') {
      failed = ev.text;
      clearTimeout(failTimer);
      failTimer = setTimeout(() => ((failed = ''), saveState()), 12_000);
    }
    if ((ev.type === 'end' || (ev.type === 'result' && ev.kind === 'ok')) && !READS.test(ev.el?.textContent?.trim() ?? '')) {
      // What that action's form or row held is saved (or was only its input: a join code's name).
      const scope = scopeOf(ev.el);
      if (!failed) for (const f of edits.keys()) if (!scope || scope.contains(f)) (edits.delete(f), before.delete(f));
      if (ev.type === 'result') failed = '';
    }
    saveState();
  });
}

// ---------------------------------------------------------------- the settings: home, a category

function settingsHome() {
  const tile = (sec) =>
    h('a', { class: 'tile', href: `#settings/${sec.id}`, 'data-section': sec.id },
      h('span', { class: 'tile-ic' }, icon(sec.icon)),
      h('span', { class: 'tile-text' }, h('b', {}, sec.name), h('span', { class: 'muted small' }, sec.summary), h('span', { class: 'tile-hint small', 'data-hint': sec.id }, sec.hint())),
      h('span', { class: 'tile-go' }, icon('chevron-right')));
  const $tiles = h('nav', { class: 'tiles', 'aria-label': 'Settings categories' }, SECTIONS.map(tile));
  const box = searchBox({ name: 'settings-search', value: query, key: true, onQuery: (q) => (query = q), onFilter: (on) => ($tiles.hidden = on) });
  // The machines' count for the Devices tile comes from its own API.
  if (!M) api('/api/one/machines').then((v) => (setM(v), document.querySelector('[data-hint=devices]')?.replaceChildren(SECTIONS.find((x) => x.id === 'devices').hint()), navHints()), () => {});
  return [
    h('div', { class: 'sechead' }, h('p', { class: 's-kicker' }, 'kriya one · settings'), h('h1', { tabindex: '-1' }, 'Kriya One settings'), h('p', { class: 'muted' }, 'This assistant, its look, its engine, its voice and the devices it works with. Choose a category.')),
    box.$label,
    $tiles,
    box.$results,
  ];
}

// Long cards: two columns of the category's grid on a wide window (web/one/settings.css).
const WIDE = new Set(['engines', 'voice', 'services', 'local-models', 'network', 'machines', 'vault', 'skills', 'codetools', 'filesearch', 'automations', 'board', 'phone']);
// The whole row, whatever the columns: the Voice card's model tiles sit three across.
const FULL = new Set(['voice']);
/** A card as the page shows it: its key, its category, its width; what is drawn in its fields is remembered. */
function dress(el, c, sec) {
  el.dataset.setting = c.key;
  el.dataset.section = sec.id;
  if (FULL.has(c.key)) el.dataset.wide = 'full';
  else if (WIDE.has(c.key)) el.dataset.wide = '';
  seed(el);
  return el;
}
function settingsSection(sec) {
  const back = () => (prevRoute === 'home' ? history.back() : (location.hash = '#settings'));
  const idx = String(SECTIONS.indexOf(sec) + 1).padStart(2, '0');
  // On a phone the nav is a strip of sections: the search is here.
  const box = searchBox({ name: 'settings-sec-search', placeholder: 'Search settings' });
  let group = null;
  return [
    h('div', { class: 'sechead' },
      h('nav', { class: 'crumbs small', 'aria-label': 'Breadcrumb' }, h('a', { href: '#settings' }, 'Settings'), h('span', { 'aria-hidden': 'true' }, ' › '), h('span', { 'aria-current': 'page' }, sec.name)),
      h('div', { class: 'row s-back' }, h('button', { type: 'button', class: 'backbtn', name: 'settings-back', onclick: back }, icon('chevron-left'), 'All settings')),
      h('p', { class: 's-kicker' }, `${idx} / ${String(SECTIONS.length).padStart(2, '0')} · ${sec.cards.length} ${sec.cards.length === 1 ? 'card' : 'cards'}`),
      h('h1', { tabindex: '-1' }, sec.name),
      h('p', { class: 'muted' }, sec.summary),
      h('div', { class: 's-sec-search' }, box.$label, box.$results)),
    ...sec.cards.flatMap((c) => {
      const head = c.group && c.group !== group ? h('h2', { class: 's-group', 'data-group': c.group }, h('span', {}, c.group)) : null;
      group = c.group ?? group;
      return [head, dress(c.make(), c, sec)].filter(Boolean);
    }),
  ];
}

/**
 * The same category again (a card saved and asked for a repaint): the cards that changed are drawn again, each in
 * its place; a card that is the same stays the node it was (its focus, what is typed in it, its open <details>). A card
 * that keeps itself fresh (data-live: it loads its own data) is not made again: it hears `one:refresh`.
 */
function repaintSection(sec) {
  const olds = new Map([...$app.querySelectorAll(':scope > [data-setting]')].map((el) => [el.dataset.setting, el]));
  if (olds.size !== sec.cards.length || sec.cards.some((c) => !olds.has(c.key))) return false;
  for (const c of sec.cards) {
    const old = olds.get(c.key);
    if (old.hasAttribute('data-live')) {
      old.dispatchEvent(new CustomEvent('one:refresh'));
      continue;
    }
    const el = dress(c.make(), c, sec);
    if (old.classList.contains('flash')) el.classList.add('flash');
    if (same(old, el)) continue;
    el.classList.remove('flash');
    swap(old, el, { typed: !actingIn(old) });
  }
  return true;
}

/**
 * The settings: the home page of categories, or one category's cards (#settings/<category>[/<card>]). A card that
 * saves calls render() again: the same route redraws in place, without scrolling (repaintSection).
 */
export function renderSettings() {
  const r = route();
  const now = r.sec ? `${r.sec.id}/${r.key ?? ''}` : 'home';
  const moved = now !== shownRoute;
  const first = !shownRoute;
  const sameView = $app.dataset.view === (r.sec ? r.sec.id : 'home');
  if (moved) (prevRoute = shownRoute), (shownRoute = now);
  document.body.classList.add('s-on');
  $app.dataset.view = r.sec ? r.sec.id : 'home';
  document.title = pageTitle(r.sec);
  nav(r);
  // The same page: in place. (Another card of the same category: the page stays, and scrolls to it.)
  const kept = sameView && (r.sec ? repaintSection(r.sec) : !moved);
  if (!kept) $app.replaceChildren(...(r.sec ? settingsSection(r.sec) : settingsHome()));
  saveState();
  if (!moved) return;
  if (r.key) {
    // A sub-setting that isn't shown (the mic level with voice on servers): its card.
    const sub = $app.querySelector(`[data-setting="${CSS.escape(r.key)}"]`);
    const el = sub && sub.getClientRects().length ? sub : $app.querySelector(`[data-setting="${CSS.escape(cardAt(r.key)?.card.key ?? '')}"]`);
    el?.scrollIntoView({ block: 'start' });
    el?.classList.remove('flash');
    void el?.offsetWidth; // the flash again for the same card
    el?.classList.add('flash');
    // Followed from a search result (the link is gone with the old page) or a deep link: the focus goes to the card's
    // title, so the keyboard and a screen reader carry on there. A focus still on the page (the nav) stays.
    const lost = !document.activeElement || document.activeElement === document.body || !document.activeElement.isConnected;
    const title = el?.matches('h2, h3') ? el : el?.querySelector('h2, h3');
    if (!first && lost && title) {
      if (!title.hasAttribute('tabindex')) title.setAttribute('tabindex', '-1');
      title.focus({ preventScroll: true });
    }
  } else {
    scrollTo(0, 0);
    // A page change by the keyboard or a screen reader lands on the new page's heading.
    if (!first) $app.querySelector('h1')?.focus({ preventScroll: true });
  }
}
