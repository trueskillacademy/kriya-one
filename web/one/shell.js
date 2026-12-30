// Kriya One's Settings shell (web/one.html, web/one/settings.css): the header (brand, chips, the save state, light /
// dark, full screen), the left nav of sections (a strip on a phone) with its search, the routes in the hash, the home
// page (At a glance, the sections), and a section's page: SET2's two levels, one subsection at a time, full width,
// with its subsection pills on top; the Express | Advanced switch (web/one/routes.js has both modes' sections).
import { icon } from '../icons.js';
import { armOpenFullscreen, fullscreenButton, headerChips } from '../onechrome.js';
import { connectDownloadsStream, downloadStatusChip } from '../downloads.js';
import { voiceWarnChip } from '../voicechip.js';
import { api, panelCall } from './core.js';
import { M, modeOf, S, setM, setMode } from './state.js';
import { actingIn, onAction } from './feedback.js';
import { carried, same, seed, swap } from '../kit/live.js';
import { $app, advancedBanner, appWindow, h, modeSwitch } from './ui.js';
import { cardAt, hintOf, MAKERS, PAGES, resolve, search, sections, switchTarget, titleOf } from './sections.js';
import { LISTS } from './routes.js';
import { keepTheme } from '../themeprefs.js';
import { byId, place } from './place.js';

// The theme: web/kit/theme.js applies the user's pick (else the OS) before first paint; a pick is kept for the user
// (server/one.ts appearance). The header's ◐ is a quick light / dark flip; every theme is in Settings → Appearance.
byId('theme').addEventListener('click', () => flipTheme());
keepTheme((theme) => (S ? api('/api/one/appearance', { theme }) : Promise.resolve()));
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
byId('fs-slot')?.replaceWith(fullscreenButton('icon-btn'));
armOpenFullscreen();
let chips = null;

export function header(v) {
  if (v) connectDownloadsStream({ fetchImpl: panelCall });
  if (v?.setupDone && !chips)
    document
      .getElementById('one-chips')
      ?.replaceChildren(
        ...(chips = [
          ...headerChips({ call: panelCall }),
          voiceWarnChip({ call: panelCall, open: () => (place.hash = '#settings/models/services') }),
          downloadStatusChip({ call: panelCall }),
        ]),
      );
  else if (v && !v.setupDone && !chips && !byId('one-downloads'))
    byId('one-chips')?.append(downloadStatusChip({ call: panelCall }));
  const brand = byId('brand');
  brand.replaceChildren(v?.logo ? h('img', { class: 'mark tile', src: v.logo, alt: '' }) : '');
  byId('name').textContent = v?.name ? `${v.name}${v.org ? ' · ' + v.org : ''}` : 'Kriya One';
  byId('back').hidden = !v?.setupDone;
  byId('help-link').hidden = !v?.setupDone;
}


// ---------------------------------------------------------------- the settings: routes

let current = { home: true }; // the route on the page
/** The route in the hash, for the mode in force (web/one/routes.js resolve); an older address is rewritten. */
function route() {
  const [at, ...query] = place.hash.split('?'); // (a list's query keeps its own encoding)
  const r = resolve([decodeURIComponent(at), ...query].join('?'));
  if (r.replace) place.rewrite(r.replace);
  return r;
}

/**
 * Switch the mode (the header's switch, the Advanced banner, a "More in Advanced" result): only the view changes. The
 * page stays on the same subsection when the other mode has it, else the nearest (`to`: a place to go instead).
 */
export function pickMode(m, to = null) {
  if (m === modeOf() && !to) return;
  const from = current;
  void setMode(m);
  const target = to ?? switchTarget(from, m);
  if (target && target !== place.hash) place.hash = target;
  else renderSettings();
}

// A card asks for a switch (At a glance's "Open in Advanced"): cards never import the shell.
addEventListener('one:mode', (e) => pickMode(e.detail?.mode, e.detail?.to ?? null));

let query = ''; // the home page's search, kept while the page lives
let shownRoute = '';
let prevRoute = '';
const baseTitle = document.title;
// An installed app's window puts the app's name before the title itself ("Kriya One - …"): there, the section alone.
const pageTitle = (sec) => (appWindow() ? sec?.name ?? 'Settings' : sec ? `${sec.name} · ${baseTitle}` : `Settings · ${baseTitle}`);

// ---------------------------------------------------------------- the search (the home page's, the nav's, a section's on a phone)

/**
 * A search box and its results: typing filters the settings (every card and what is inside it) to the ones that
 * match; Enter opens the first, Esc clears. In Express the results come in two groups: "In Express", then "More in
 * Advanced" (a technical word still finds its setting; following one switches to Advanced there).
 * `onFilter(on)`: what gives way to the results (the tiles, the nav's list).
 */
function searchBox({ name, value = '', placeholder = 'Search settings, e.g. voice, phone, password', onQuery = () => {}, onFilter = () => {}, key = false }) {
  const $results = h('div', { class: name === 'settings-search' ? 'results' : 's-results', hidden: true });
  const $input = h('input', { type: 'search', name, placeholder, 'aria-label': 'Search settings', autocomplete: 'off', enterkeyhint: 'search', value });
  // How many match, read out as the query changes (the list itself is not a live region: it would be read whole).
  const $count = h('span', { class: 'k-sr', role: 'status' });
  const hit = (e, more) =>
    h('li', {}, h('a', { href: e.href, 'data-hit': e.key, ...(more ? { 'data-more': '' } : {}), onclick: more ? (ev) => (ev.preventDefault(), pickMode('advanced', e.href)) : null },
      h('span', { class: 'tile-ic sm' }, icon(e.sec.icon)),
      h('span', { class: 'tile-text' }, h('b', {}, e.title), h('span', { class: 'muted small' }, [e.sec.name, e.sub.title !== e.title ? e.sub.title : null, e.inside].filter(Boolean).join(' → '))),
      more ? h('span', { class: 'adv-tag' }, 'Advanced') : null,
      h('span', { class: 'tile-go' }, icon('chevron-right'))));
  const show = () => {
    const q = $input.value;
    const on = !!q.trim();
    onFilter(on);
    $results.hidden = !on;
    if (!on) return void ($results.replaceChildren(), ($count.textContent = ''));
    const { here, more } = search(q);
    const n = here.length + more.length;
    $count.textContent = n ? `${n} setting${n === 1 ? '' : 's'} match` : 'No setting matches';
    const express = modeOf() === 'express';
    $results.replaceChildren(
      ...(n
        ? [
            here.length ? h('div', { class: 's-hits-group', 'data-hits': express ? 'express' : 'all' }, express ? h('p', { class: 's-hits-h' }, 'In Express') : null, h('ul', { class: 'list hits', 'aria-label': express ? 'Matching settings in Express' : 'Matching settings' }, here.map((e) => hit(e, false)))) : null,
            more.length ? h('div', { class: 's-hits-group', 'data-hits': 'advanced' }, h('p', { class: 's-hits-h' }, 'More in Advanced'), h('ul', { class: 'list hits', 'aria-label': 'More matching settings in Advanced' }, more.map((e) => hit(e, true)))) : null,
          ].filter(Boolean)
        : [h('p', { class: 'muted small' }, `No setting matches “${q.trim()}”.`)]),
    );
  };
  $input.addEventListener('input', () => (onQuery($input.value), show()));
  $input.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return; // an IME's Enter picks a candidate
    if (e.key === 'Enter') {
      const { here, more } = search($input.value);
      if (here[0]) place.hash = here[0].href;
      else if (more[0]) pickMode('advanced', more[0].href);
    } else if (e.key === 'Escape') ($input.value = ''), onQuery(''), show();
  });
  show();
  const $label = h('label', { class: 'search' }, icon('search'), $input, key ? h('kbd', { 'aria-hidden': 'true', title: 'Press / to search' }, '/') : null, $count);
  return { $label, $results, $input, clear: () => (($input.value = ''), show()), show };
}
// "/" puts the caret in the search that is on the page (not while typing somewhere).
addEventListener('keydown', (e) => {
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
  const boxes = [...place.body.querySelectorAll('.search input[type=search]')].filter((x) => x.getClientRects().length);
  const box = boxes.find((x) => x.matches('[data-list-search]')) ?? boxes[0]; // a list's own search first
  if (box) (e.preventDefault(), box.focus());
});

// ---------------------------------------------------------------- the left nav (a strip of sections on a phone)

const $nav = byId('s-nav');
// The header's real height (it wraps onto two lines on a phone) and the strip of sections under it: the strip sticks
// right under the header, and a card a link lands on clears both (settings.css --s-top, --s-strip).
const $top = place.root.querySelector('header.top');
if ($top && $nav && 'ResizeObserver' in window) {
  new ResizeObserver(() => {
    place.sized.style.setProperty('--s-top', `${Math.round($top.getBoundingClientRect().height)}px`);
    place.sized.style.setProperty('--s-strip', `${Math.round($nav.getBoundingClientRect().height)}px`);
  }).observe($top);
  new ResizeObserver(() => place.sized.style.setProperty('--s-strip', `${Math.round($nav.getBoundingClientRect().height)}px`)).observe($nav);
}
let navSearch = null;
let navRoute = null;
let navBuilt = ''; // the mode and sections the list was made for
/** An Advanced-only section or subsection wears a small tag in Advanced, so a technical user learns what Express hides. */
const advOnly = (sec, sub = null) => {
  if (modeOf() !== 'advanced') return false;
  const inExpress = sections('express').some((x) => x.id === sec.id);
  // A section only Advanced has is tagged once (in the nav, on its tile); its own subsections are not.
  return sub ? inExpress && sub.only === 'advanced' : !inExpress;
};
function nav(r) {
  if (!$nav) return;
  const secs = sections();
  const built = `${modeOf()}:${secs.map((s) => `${s.id}=${s.subs.map((x) => x.key).join(',')}`).join(';')}`;
  if (navBuilt !== built) {
    navBuilt = built;
    const $list = h('ol', {},
      h('li', {}, h('a', { class: 's-home', href: '#settings', 'data-nav': 'home' }, icon('layout-grid'), h('span', { class: 's-nav-text' }, h('span', {}, 'All settings')))),
      secs.filter((sec) => sec.id !== 'glance').map((sec) =>
        h('li', {},
          h('a', { href: `#settings/${sec.id}`, 'data-nav': sec.id }, icon(sec.icon), h('span', { class: 's-nav-text' }, h('span', {}, sec.name), h('span', { class: 's-nav-hint', 'data-nav-hint': sec.id })), advOnly(sec) ? h('span', { class: 'adv-tag', title: 'Only in Advanced' }, 'Adv') : null),
          sec.subs.length > 1 ? h('ul', { class: 's-sub', hidden: true, 'aria-label': `In ${sec.name}` }, sec.subs.map((x) => h('li', {}, h('a', { href: `#settings/${sec.id}/${x.key}`, 'data-nav-card': x.key }, x.title)))) : null)));
    navSearch = searchBox({ name: 'settings-nav-search', placeholder: 'Search settings', key: true, onFilter: (on) => ($list.hidden = on) });
    navSearch.$label.classList.add('s-nav-search');
    $nav.replaceChildren(
      h('div', { class: 's-nav-h', 'aria-hidden': 'true' }, `settings · ${modeOf()}`),
      navSearch.$label, navSearch.$results, $list,
      h('div', { class: 's-nav-foot' }, h('span', { 'data-nav-foot': 'version' }), h('span', {}, location.host)));
  }
  $nav.hidden = false;
  // The home page has its own, bigger search.
  navSearch.$label.hidden = !!r.home;
  const $key = navSearch.$label.querySelector('kbd');
  if ($key) $key.hidden = !!r.all; // "/" is the list's there
  // A followed result (or any other move) leaves the list showing again, with the new page highlighted.
  const rt = r.home ? '' : `${r.sec.id}/${r.sub.key}${r.all ? '/all' : ''}`;
  if (r.home || rt !== navRoute) navSearch.clear();
  navRoute = rt;
  const at = r.home || r.sec.id === 'glance' ? 'home' : r.sec.id;
  for (const a of $nav.querySelectorAll('a[data-nav]')) {
    const on = a.dataset.nav === at;
    if (on) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
    const sub = a.nextElementSibling;
    if (sub) sub.hidden = !on;
    if (on && a.getClientRects().length) a.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  for (const a of $nav.querySelectorAll('a[data-nav-card]')) {
    if (!r.home && a.dataset.navCard === r.sub.key && a.closest('li:has(> a[aria-current])')) a.setAttribute('aria-current', 'location');
    else a.removeAttribute('aria-current');
  }
  navHints();
}
function navHints() {
  for (const el of place.body.querySelectorAll('[data-nav-hint], [data-hint]')) {
    const t = hintOf(el.dataset.navHint ?? el.dataset.hint);
    if (el.textContent !== t) el.textContent = t;
  }
  const v = $nav?.querySelector('[data-nav-foot=version]');
  if (v) v.textContent = `v${S?.oneVersion ?? '?'}`;
}

// ---------------------------------------------------------------- the save state (the pill in the header)

// saved | saving… (an action runs) | unsaved (a field was changed and its Save not pressed) | error (the last action failed).
const $save = byId('save-state');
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
  $save.hidden = !place.body.classList.contains('s-on');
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


// ---------------------------------------------------------------- the settings: home, a section's subsection

/** The page's head: where it is, its name and line, the Express | Advanced switch, and (on a phone) the search. */
function sechead({ sec = null, sub = null, all = null, kicker, title, summary }) {
  // A list's page goes back to its card; it has a search of its own.
  const card = all ? `#settings/${sec.id}/${sub.key}` : null;
  const back = () => (card ? (place.hash = card) : prevRoute === 'home' ? place.back() : (place.hash = '#settings'));
  const sep = () => h('span', { 'aria-hidden': 'true' }, ' › ');
  const box = sec && !all ? searchBox({ name: 'settings-sec-search', placeholder: 'Search settings' }) : null;
  return h('div', { class: 'sechead' },
    sec ? h('nav', { class: 'crumbs small', 'aria-label': 'Breadcrumb' }, h('a', { href: '#settings' }, 'Settings'), h('span', { 'aria-hidden': 'true' }, ' › '), sec.subs.length > 1 ? h('a', { href: `#settings/${sec.id}` }, sec.name) : h('span', { 'aria-current': 'page' }, sec.name), sec.subs.length > 1 ? [sep(), all ? h('a', { href: card }, sub.title) : h('span', { 'aria-current': 'page' }, sub.title)] : null, all ? [sep(), h('span', { 'aria-current': 'page' }, title)] : null) : null,
    sec ? h('div', { class: 'row s-back' }, h('button', { type: 'button', class: 'backbtn', name: 'settings-back', onclick: back }, icon('chevron-left'), all ? sub.title : 'All settings')) : null,
    h('div', { class: 's-headrow' },
      h('div', { class: 's-headtext' }, h('p', { class: 's-kicker' }, kicker), h('h1', { tabindex: '-1' }, title), h('p', { class: 'muted' }, summary)),
      modeSwitch((m) => pickMode(m))),
    box ? h('div', { class: 's-sec-search' }, box.$label, box.$results) : null);
}

function settingsHome() {
  const secs = sections();
  const tile = (sec) =>
    h('a', { class: 'tile', href: `#settings/${sec.id}`, 'data-section': sec.id },
      h('span', { class: 'tile-ic' }, icon(sec.icon)),
      h('span', { class: 'tile-text' }, h('b', {}, sec.name), h('span', { class: 'muted small' }, sec.summary), h('span', { class: 'tile-hint small', 'data-hint': sec.id }, hintOf(sec.id))),
      advOnly(sec) ? h('span', { class: 'adv-tag' }, 'Adv') : null,
      h('span', { class: 'tile-go' }, icon('chevron-right')));
  const $tiles = h('nav', { class: 'tiles', 'aria-label': 'Settings sections' }, secs.filter((x) => x.id !== 'glance').map(tile));
  const $glance = dress(MAKERS.glance(), 'glance', secs[0], secs[0].subs[0]);
  const box = searchBox({ name: 'settings-search', value: query, key: true, onQuery: (q) => (query = q), onFilter: (on) => (($tiles.hidden = on), ($glance.hidden = on)) });
  // The computers' count for At a glance and the Your computers tile comes from its own API.
  if (!M) api('/api/one/machines').then((v) => (setM(v), navHints(), $app.querySelector('[data-setting="glance"]')?.dispatchEvent(new CustomEvent('one:refresh'))), () => {});
  const express = modeOf() === 'express';
  return [
    sechead({ kicker: `kriya one · settings · ${modeOf()}`, title: 'Settings', summary: express ? 'How your assistant is doing, and everything you can set, in plain words.' : 'Every setting, with the technical controls. Pick a section, or search.' }),
    box.$label,
    $glance,
    h('h2', { class: 's-group' }, h('span', {}, express ? 'Everything you can set' : 'All sections')),
    $tiles,
    box.$results,
  ];
}

/** A card as the page shows it: its key, its section and subsection; what is drawn in its fields is remembered. */
function dress(el, key, sec, sub) {
  el.dataset.setting = key;
  el.dataset.section = sec.id;
  el.dataset.sub = sub.key;
  seed(el);
  return el;
}
const make = (key, makers = MAKERS) => {
  try {
    return makers[key]();
  } catch (err) {
    console.warn(`settings: the ${key} card could not be drawn`, err);
    return h('section', { class: 'card' }, h('h2', {}, titleOf(key)), h('p', { class: 'msg err' }, `This part could not be shown: ${err.message}`));
  }
};
function settingsSection(r) {
  const { sec, sub } = r;
  const numbered = sections().filter((x) => x.id !== 'glance');
  const i = numbered.findIndex((x) => x.id === sec.id);
  const idx = i < 0 ? 'adv' : String(i + 1).padStart(2, '0');
  const kicker = `${idx} / ${String(numbered.length).padStart(2, '0')} · ${sec.name}`;
  if (r.all) {
    return [
      sechead({ sec, sub, all: r.all, kicker, title: LISTS[r.all].title, summary: LISTS[r.all].summary }),
      r.adv ? advancedBanner(() => pickMode('advanced', `#settings/${sec.id}/${sub.key}/all`)) : null,
      dress(make(r.all, PAGES), r.all, sec, sub),
    ].filter(Boolean);
  }
  const pills = sec.subs.length > 1
    ? h('nav', { class: 's-pills', 'aria-label': `${sec.name}: parts` },
        h('ul', {}, sec.subs.map((x) => h('li', {}, h('a', { href: `#settings/${sec.id}/${x.key}`, 'data-sub': x.key, ...(x.key === sub.key ? { 'aria-current': 'page' } : {}) }, x.title, advOnly(sec, x) ? h('span', { class: 'adv-tag' }, 'Adv') : null)))))
    : null;
  return [
    sechead({ sec, sub, kicker, title: sec.subs.length > 1 ? sub.title : sec.name, summary: sec.subs.length > 1 ? `${sec.name} · ${sec.summary}` : sec.summary }),
    pills,
    r.adv ? advancedBanner(() => pickMode('advanced', `#settings/${sec.id}/${sub.key}`)) : null,
    ...sub.cards.map((k) => dress(make(k), k, sec, sub)),
  ].filter(Boolean);
}

/**
 * The same subsection again (a card saved and asked for a repaint): the cards that changed are drawn again, each in
 * its place; a card that is the same stays the node it was (its focus, what is typed in it, its open <details>). A card
 * that keeps itself fresh (data-live: it loads its own data) is not made again: it hears `one:refresh`.
 */
function repaintSub(r) {
  const olds = new Map([...$app.querySelectorAll(':scope > [data-setting]')].map((el) => [el.dataset.setting, el]));
  const keys = r.home ? ['glance'] : r.all ? [r.all] : r.sub.cards;
  if (olds.size !== keys.length || keys.some((k) => !olds.has(k))) return false;
  const secs = sections();
  for (const k of keys) {
    const old = olds.get(k);
    if (old.hasAttribute('data-live')) {
      old.dispatchEvent(new CustomEvent('one:refresh'));
      continue;
    }
    const el = dress(make(k), k, r.home ? secs[0] : r.sec, r.home ? secs[0].subs[0] : r.sub);
    if (old.classList.contains('flash')) el.classList.add('flash');
    if (same(old, el)) continue;
    el.classList.remove('flash');
    swap(old, el, { typed: !actingIn(old) });
  }
  return true;
}

/**
 * The settings: the home page, or one section's subsection (#settings/<section>[/<subsection or card>]). A card that
 * saves calls render() again: the same route redraws in place, without scrolling (repaintSub).
 */
export function renderSettings() {
  const mode = modeOf();
  document.documentElement.dataset.settingsMode = mode;
  const r = route();
  current = r;
  // An Advanced setting opened in Express (its banner says so) shows whole: its technical parts too.
  $app.dataset.mode = r.adv ? 'advanced' : mode;
  const view = r.home ? 'home' : r.sec.id;
  const page = r.home ? 'home' : `${r.sec.id}/${r.sub.key}${r.all ? '/all' : ''}`;
  const now = r.home ? 'home' : `${page}/${r.key ?? ''}`;
  const moved = now !== shownRoute;
  const first = !shownRoute;
  const samePage = $app.dataset.page === `${mode}:${page}` && !!$app.querySelector(':scope > .adv-banner') === !!r.adv;
  if (moved) (prevRoute = shownRoute), (shownRoute = now);
  place.body.classList.add('s-on');
  $app.dataset.view = view;
  $app.dataset.page = `${mode}:${page}`;
  if (r.home) delete $app.dataset.sub;
  else $app.dataset.sub = r.sub.key;
  place.titled(r.all && !appWindow() ? `${LISTS[r.all].title} · ${pageTitle(r.sec)}` : pageTitle(r.home ? null : r.sec), r.home ? 'Settings' : r.all ? LISTS[r.all].title : r.sec.subs.length > 1 ? r.sub.title : r.sec.name);
  nav(r);
  // The same page: in place. (Another card of the same subsection: the page stays, and scrolls to it.)
  const kept = samePage && repaintSub(r);
  if (!kept) $app.replaceChildren(...(r.home ? settingsHome() : settingsSection(r)));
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
    place.toTop();
    // A list's page: the search is what it is for (not on a phone: its keyboard would cover the list).
    const search = r.all && !matchMedia('(pointer: coarse)').matches && $app.querySelector('[data-list-search]');
    if (search && search.getClientRects().length) search.focus({ preventScroll: true });
    // A page change by the keyboard or a screen reader lands on the new page's heading.
    else if (!first) $app.querySelector('h1')?.focus({ preventScroll: true });
  }
}
