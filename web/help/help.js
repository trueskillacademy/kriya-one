// Kriya One's in-app Help: "Getting started" (10 steps, a screenshot and a prompt to try each) and "All features"
// (web/help/guide.md, with a table of contents), searchable. Everything is bundled with the app (no internet).
//   helpButton(opts)   the top bar's Help button (web/app.js): highlighted until this user has opened Help once
//                      (GET /api/help, POST /api/help/seen; server/help.ts keeps it per user)
//   openHelp(link)     the Help panel over the chat page; link: "/help", "/help#memory" (a step or a guide section)
//   mountHelpPage(el)  /help, the same help as a page of its own (web/help/index.html)
// A "Try" prompt goes to the message box (opts.onPrompt); on /help it opens the chat with it (/#try=…).
import { marked } from '/vendor/marked.js';
import { STEPS } from '/ui/help/steps.js';
import { HEADLINE, SUBLINE } from '/ui/help/tagline.js';
import { excerpt, helpEntries, parseGuide, parseHelpHref, searchHelp, tocOf } from '/ui/help/helplib.js';

const IMG = '/ui/help/img/';
const GUIDE = '/ui/help/guide.md';

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) e.append(k instanceof Node ? k : String(k));
  return e;
}
const svg = (paths) => {
  const t = document.createElement('template');
  t.innerHTML = `<svg class="help-ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${paths}</svg>`;
  return t.content.firstChild;
};
// Lucide (ISC), inlined like web/icons.js.
const IC = {
  help: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  search: '<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>',
  book: '<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>',
  ext: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  play: '<path d="M6 4v16a1 1 0 0 0 1.52.85l12.96-8a1 1 0 0 0 0-1.7L7.52 3.15A1 1 0 0 0 6 4z"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
};
export const helpIcon = () => svg(IC.help);

// ---------------------------------------------------------------- the guide (fetched once, from the app itself)

let guideP = null;
export function loadGuide() {
  guideP ??= fetch(GUIDE, { credentials: 'same-origin' }).then((r) => (r.ok ? r.text() : Promise.reject(new Error(`the guide: ${r.status}`)))).then((md) => {
    const sections = parseGuide(md);
    return { sections, toc: tocOf(sections), entries: helpEntries(STEPS, sections) };
  });
  guideP.catch(() => (guideP = null));
  return guideP;
}

const md = (s) => marked.parse(String(s ?? ''), { async: false });

// ---------------------------------------------------------------- the help itself (panel and page)

/**
 * Draw the help into `root`. opts: { link (where to open), onPrompt(text), onClose, page (true on /help) }.
 * Returns { go(link) } to move it.
 */
export function renderHelp(root, opts = {}) {
  let view = 'steps';
  const $search = el('input', { type: 'search', class: 'help-search-in', placeholder: 'Search the help', 'aria-label': 'Search the help', autocomplete: 'off' });
  const $tabSteps = el('button', { type: 'button', role: 'tab', class: 'help-tab', 'data-view': 'steps', onclick: () => go('/help') }, 'Getting started');
  const $tabGuide = el('button', { type: 'button', role: 'tab', class: 'help-tab', 'data-view': 'guide', onclick: () => go('/help#guide') }, svg(IC.book), 'All features');
  const $body = el('div', { class: 'help-body', tabindex: '-1' });
  const head = el('header', { class: 'help-head' },
    el('div', { class: 'help-title' }, svg(IC.help), el('h2', { id: 'help-h' }, 'Help'),
      opts.page ? el('a', { class: 'help-btn-sm', href: '/' }, 'Open chat') : el('a', { class: 'help-btn-sm help-newtab', href: '/help', target: '_blank', rel: 'noopener', title: 'Open the help in a new tab' }, svg(IC.ext), el('span', {}, 'New tab')),
      opts.onClose ? el('button', { type: 'button', class: 'help-x', 'aria-label': 'Close help', title: 'Close (Esc)', onclick: () => opts.onClose() }, svg(IC.x)) : null),
    el('div', { class: 'help-tools' },
      el('nav', { class: 'help-tabs', role: 'tablist', 'aria-label': 'Help' }, $tabSteps, $tabGuide),
      el('label', { class: 'help-search' }, svg(IC.search), $search)));
  root.replaceChildren(el('div', { class: 'help' }, head, $body));

  const prompt = (text) => {
    if (opts.onPrompt) opts.onPrompt(text);
    else location.href = `/#try=${encodeURIComponent(text)}`;
  };
  const tryBtn = (text) => el('button', { type: 'button', class: 'help-try', title: 'Put this in the message box', onclick: () => prompt(text) }, svg(IC.play), el('span', { class: 'help-try-k' }, 'Try'), el('span', { class: 'help-try-t' }, `“${text}”`));

  /** A screenshot at full size, over the help (a click, Esc or × closes it). */
  function zoom(src, alt) {
    const close = () => (box.remove(), removeEventListener('keydown', key, true));
    const key = (e) => e.key === 'Escape' && (e.preventDefault(), e.stopImmediatePropagation(), close());
    const box = el('div', { class: 'help-zoom', role: 'dialog', 'aria-label': alt, onclick: close },
      el('img', { src, alt }),
      el('button', { type: 'button', class: 'help-x help-zoom-x', 'aria-label': 'Close the screenshot' }, svg(IC.x)));
    root.append(box);
    addEventListener('keydown', key, true);
    box.querySelector('button').focus();
  }

  function tabs() {
    for (const t of [$tabSteps, $tabGuide]) {
      const on = t.dataset.view === view;
      t.setAttribute('aria-selected', String(on));
      t.classList.toggle('on', on);
    }
  }

  function steps(focusId) {
    view = 'steps';
    tabs();
    const list = el('ol', { class: 'help-steps' }, STEPS.map((s, i) =>
      el('li', { class: 'help-step', id: `help-step-${s.id}`, 'data-step': s.id },
        el('h3', {}, el('span', { class: 'hs-n', 'aria-hidden': 'true' }, String(i + 1)), s.title),
        el('p', { class: 'hs-p' }, s.text),
        s.keys ? el('p', { class: 'hs-keys' }, s.keys.flatMap((k, j) => [j ? ' ' : '', el('kbd', {}, k)])) : null,
        el('button', { type: 'button', class: 'hs-shot', title: 'Show the screenshot larger', 'aria-label': `Screenshot: ${s.alt} Show it larger.`, onclick: () => zoom(`${IMG}${s.id}.webp`, s.alt) },
          el('img', { src: `${IMG}${s.id}.webp`, alt: s.alt, loading: i < 2 ? 'eager' : 'lazy', width: '1440', height: '900', decoding: 'async' })),
        el('div', { class: 'hs-acts' },
          tryBtn(s.prompt),
          s.more ? el('a', { class: 'hs-more', href: `/help#${s.more}`, 'data-help': '' }, 'More in the guide', svg(IC.right)) : null))));
    $body.replaceChildren(
      el('p', { class: 'help-lead help-tagline' }, el('b', {}, HEADLINE), ' ', SUBLINE),
      el('p', { class: 'help-lead' }, 'Setup is done: you have a password, an engine and voice. Here is what to know in your first session, in ten steps. Press ', el('b', {}, 'Try'), ' to put a prompt in the message box.'),
      list,
      el('a', { class: 'help-all', href: '/help#guide', 'data-help': '' }, svg(IC.book), el('span', {}, el('b', {}, 'All features (detailed guide)'), el('small', {}, 'Every feature and setting, with a table of contents')), svg(IC.right)));
    scrollTo(focusId ? `help-step-${focusId}` : null);
  }

  async function guide(focusId) {
    view = 'guide';
    tabs();
    $body.replaceChildren(el('p', { class: 'help-muted' }, 'Loading the guide…'));
    let g;
    try {
      g = await loadGuide();
    } catch (e) {
      $body.replaceChildren(el('p', { class: 'help-muted' }, `Could not load the guide (${e.message}). Reload the page and try again.`));
      return;
    }
    if (view !== 'guide') return;
    const toc = el('nav', { class: 'help-toc', 'aria-label': 'Contents' },
      el('h3', {}, 'Contents'),
      el('ol', {}, g.toc.map((t) => el('li', {}, el('a', { href: `/help#${t.id}`, 'data-help': '' }, t.title),
        t.parts.length ? el('ol', {}, t.parts.map((p) => el('li', {}, el('a', { href: `/help#${p.id}`, 'data-help': '' }, p.title)))) : null))));
    const art = el('article', { class: 'help-guide' });
    for (const s of g.sections) {
      const sec = el('section', { id: `help-${s.id}`, class: `hg-sec hg-l${s.level}` });
      if (s.id !== 'intro') sec.append(el(s.level === 2 ? 'h2' : 'h3', {}, s.title));
      const body = el('div', { class: 'hg-body' });
      body.innerHTML = md(s.body);
      for (const a of body.querySelectorAll('a[href]')) {
        const href = a.getAttribute('href');
        if (href.startsWith('#')) a.setAttribute('href', `/help${href}`), a.setAttribute('data-help', '');
        else if (parseHelpHref(href)) a.setAttribute('data-help', '');
        else if (!href.startsWith('/')) a.target = '_blank', a.rel = 'noopener';
      }
      for (const t of body.querySelectorAll('table')) t.replaceWith(el('div', { class: 'hg-table' }, t.cloneNode(true)));
      sec.append(body);
      art.append(sec);
    }
    $body.replaceChildren(el('div', { class: 'help-guide-wrap' }, el('details', { class: 'help-toc-box', open: matchMedia('(min-width: 900px)').matches || !focusId }, el('summary', {}, 'Contents'), toc), art));
    scrollTo(focusId ? `help-${focusId}` : null);
  }

  async function search(q) {
    view = 'search';
    tabs();
    let g;
    try {
      g = await loadGuide();
    } catch {
      g = { entries: helpEntries(STEPS, []), sections: [] };
    }
    if ($search.value.trim() !== q) return;
    const hits = searchHelp(g.entries, q, 12);
    $body.replaceChildren(
      el('p', { class: 'help-muted', role: 'status' }, hits.length ? `${hits.length} ${hits.length === 1 ? 'result' : 'results'} for “${q}”` : `Nothing in the help for “${q}”. Ask the assistant: “how do I ${q}?”`),
      el('ul', { class: 'help-hits' }, hits.map((hit) => el('li', {},
        el('a', { href: `/help#${hit.id}`, 'data-help': '' },
          el('span', { class: 'hh-kind' }, hit.kind === 'step' ? `Step ${hit.n}` : 'Guide'),
          el('b', {}, hit.title),
          el('small', {}, excerpt(hit.kind === 'step' ? hit.text : (g.sections.find((s) => s.id === hit.id)?.body ?? hit.text), q)))))));
    $body.scrollTop = 0;
  }

  function scrollTo(id) {
    requestAnimationFrame(() => {
      const t = id && root.querySelector(`#${CSS.escape(id)}`);
      if (t) {
        t.scrollIntoView({ block: 'start' });
        t.classList.add('help-flash');
        setTimeout(() => t.classList.remove('help-flash'), 1600);
      } else $body.scrollTop = 0;
    });
  }

  /** Go to a help link ("/help", "/help#guide", "/help#memory"). */
  function go(link) {
    const to = parseHelpHref(link) ?? { view: 'steps', id: '' };
    if ($search.value) $search.value = '';
    const hash = to.id ? `#${to.view === 'steps' ? 'step-' : ''}${to.id}` : to.view === 'guide' ? '#guide' : '';
    if (opts.page && location.hash !== hash) history.replaceState(null, '', `/help${hash}`);
    return to.view === 'guide' ? guide(to.id) : steps(to.id);
  }

  let t = 0;
  $search.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(() => {
      const q = $search.value.trim();
      if (q) search(q);
      else go(view === 'guide' ? '/help#guide' : '/help');
    }, 120);
  });
  $search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) root.querySelector('.help-hits a')?.click(); // not the Enter that picks an IME candidate
    if (e.key === 'Escape' && $search.value) (e.stopPropagation(), ($search.value = ''), go('/help'));
  });
  // Links inside the help stay inside it.
  root.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[data-help]');
    if (!a || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    go(a.getAttribute('href'));
  });

  go(opts.link || '/help');
  return { go, search: (q) => (($search.value = q), search(q)) };
}

// ---------------------------------------------------------------- the panel on the chat page

let sheet = null;
let api = null;
let lastFocus = null;
let seenHook = null;

function onKey(e) {
  if (!sheet || e.key !== 'Escape') return;
  // Esc closes the help, not the assistant's turn (the chat page's Esc interrupts).
  e.preventDefault();
  e.stopImmediatePropagation();
  closeHelp();
}

/**
 * Kriya One's service worker (web/sw.js) keeps the help it sees for offline reading: once a session, load all of it
 * (the page, the guide, the screenshots) so it all opens when the server can't be reached.
 */
let kept = false;
export function keepOffline() {
  if (kept || !navigator.serviceWorker?.controller) return;
  kept = true;
  // Everything /help loads (its brand stylesheets as this page names them), fresh from the server (a 304 isn't kept).
  const brand = [...document.querySelectorAll('link[rel=stylesheet][href^="/brand/"]')].map((l) => l.getAttribute('href'));
  const all = ['/help', GUIDE, '/ui/help/help.css', '/ui/help/page.js', '/ui/help/help.js', '/ui/help/helplib.js', '/ui/universe/newapp/agents.js', '/ui/help/steps.js', '/ui/help/tagline.js', '/vendor/marked.js', '/ui/kit/theme.js', '/ui/pwa.js', '/ui/onechrome.css', ...brand, ...STEPS.map((s) => `${IMG}${s.id}.webp`)];
  for (const u of all) fetch(u, { credentials: 'same-origin', cache: 'reload' }).catch(() => {});
}

/** Open the Help panel (over the chat page). link: "/help" (the steps), "/help#guide", "/help#<id>". */
export function openHelp(link = '/help', opts = {}) {
  seenHook?.();
  if (sheet) {
    api.go(link);
    return;
  }
  lastFocus = document.activeElement;
  const box = el('div', { class: 'help-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'help-h' });
  const back = el('div', { class: 'help-backdrop', onclick: () => closeHelp() });
  sheet = el('div', { class: 'help-layer', id: 'help-layer' }, back, box);
  document.body.append(sheet);
  document.body.classList.add('help-open');
  api = renderHelp(box, {
    link,
    onClose: closeHelp,
    onPrompt: (text) => {
      closeHelp();
      opts.onPrompt?.(text);
    },
  });
  addEventListener('keydown', onKey, true);
  box.querySelector('.help-x')?.focus();
  keepOffline();
}

export function closeHelp() {
  if (!sheet) return;
  sheet.remove();
  sheet = null;
  api = null;
  document.body.classList.remove('help-open');
  removeEventListener('keydown', onKey, true);
  lastFocus?.focus?.();
}
export const helpOpen = () => !!sheet;

/**
 * The top bar's Help button. opts: { call(path, init) (the page's fetch with its panel token), cls, onPrompt }.
 * Highlighted (a pulsing dot) until this user opens Help once; the server keeps that per user.
 */
export function helpButton({ call = fetch, cls = 'ghost icon-btn', onPrompt } = {}) {
  const b = el('button', { type: 'button', id: 'btn-help', class: `${cls} help-btn`, title: 'Help', 'aria-label': 'Help' }, svg(IC.help));
  let fresh = false;
  const setFresh = (on) => {
    fresh = on;
    b.classList.toggle('fresh', on);
    b.dataset.fresh = on ? '1' : '0';
    b.title = on ? 'New here? Start with Help' : 'Help';
    b.setAttribute('aria-label', on ? 'Help (new: start here)' : 'Help');
  };
  setFresh(false);
  seenHook = () => {
    if (!fresh) return;
    setFresh(false);
    call('/api/help/seen', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => {});
  };
  call('/api/help', { credentials: 'same-origin', cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => j && setFresh(!!j.highlight), () => {});
  b.addEventListener('click', () => (helpOpen() ? closeHelp() : openHelp('/help', { onPrompt })));
  return b;
}

// ---------------------------------------------------------------- /help

export function mountHelpPage(root) {
  const h = renderHelp(root, { page: true, link: `/help${location.hash}` });
  addEventListener('hashchange', () => h.go(`/help${location.hash}`));
  keepOffline();
  // Opening the page counts as opening Help.
  fetch('/api/help/seen', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => {});
  return h;
}
