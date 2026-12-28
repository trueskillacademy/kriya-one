// Settings in the OS view: Classic's own Settings page as it is (web/one.html with web/one.js and web/one/), standing in
// this window. Its markup is read from that page's file, its styles are the page's own, moved under this window and
// measured by its width (scopedSheet), and its code runs unchanged: web/one/place.js tells it where it stands. So what
// changes in Classic's Settings changes here too. Its calls go out with this page's panel token, which stays inside
// web/panelauth.js (web/one/core.js): a framed page would have none.
//
// Two things differ: the page's header (name, Open chat…) is not shown, the window has a title bar; and there is one
// more section, "OS view", with this view's own choices. They come through `desk.osPrefs` (prefs.js).
import { hostDialogs } from '../../kit/kit.js';
import { place } from '../../one/place.js';
import { watch } from './live.js';
import { make, scopedSheet, styles } from './ui.js';

const SCOPE = '.oset .set-root';
const OS = 'os-view';
const SHEETS = ['/ui/one/page.css', '/ui/one/settings.css', '/ui/downloads.css', '/ui/kit/kit.css']; // in the order they count on /setup
const routeOf = (tab) => (tab ? `#settings/${String(tab).replace(/^#?(settings\/?)?/, '')}` : '#settings');

let page = null; // the page, once in this document's life: its modules hold on to its elements
let desk = null;
let said = () => {};
let route = '#settings';
const moved = () => dispatchEvent(new HashChangeEvent('hashchange')); // what the page and its cards listen to

/** Classic's page, put into `el` (its modules look for its elements as they load), then its code. */
async function load(el) {
  const [html] = await Promise.all([fetch('/ui/one.html').then((r) => r.text()), ...SHEETS.map((u) => scopedSheet(u, SCOPE))]);
  const doc = new DOMParser().parseFromString(html, 'text/html');
  // The engine chips and full screen are the desktop's here: without their places the page does not make them.
  for (const x of doc.querySelectorAll('#one-chips, #fs-slot')) x.remove();
  const root = make('div', { className: 'set-root' }, ...[doc.querySelector('header.top'), doc.querySelector('.s-layout')].map((x) => document.adoptNode(x)));
  const scroll = make('div', { className: 'set-page' }, root);
  const box = make('div', { className: 'oset' }, scroll);
  new ResizeObserver(() => {
    scroll.style.setProperty('--w', `${scroll.clientWidth}px`);
    scroll.style.setProperty('--h', `${scroll.clientHeight}px`);
  }).observe(scroll);
  Object.defineProperties(place, Object.getOwnPropertyDescriptors({
    root,
    body: root,
    sized: root,
    get hash() {
      return route;
    },
    set hash(to) {
      if (to === route) return;
      route = to;
      moved();
    },
    rewrite: (to) => (route = to),
    back: () => (place.hash = '#settings'),
    titled: (_title, name) => said(name),
    toTop: () => scroll.scrollTo(0, 0),
    toClassic: () => desk.osPrefs?.switchTo('classic'),
  }));
  root.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href^="#"]');
    if (!a || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    place.hash = a.getAttribute('href');
  });
  // A dialog the page opens stands in the page, so it wears its styles; one that something else on the desktop opens does not.
  let mine = false;
  for (const t of ['pointerdown', 'keydown']) addEventListener(t, (e) => (mine = box.contains(e.target)), true);
  hostDialogs(() => (mine && box.isConnected ? root : null));
  el.replaceChildren(box);
  page = { box, scroll, root };
  await import('../../one/core.js');
  await import('../../panelauth.js'); // core.js has the token's keeper from here on: the page knows it may save
  const [routes, sections, state] = await Promise.all([import('../../one/routes.js'), import('../../one/sections.js'), import('../../one/state.js')]);
  routes.addSection({ id: OS, icon: 'layout-grid', name: 'OS view', summary: 'How the OS view looks and how you talk to Kriya in it. You can also just ask Kriya.', words: 'os view kriya window left right small icon hands-free hold tap talk wallpaper background classic switch downloaded parts' });
  sections.MAKERS[OS] = osCard;
  const css = document.getElementById('one-services-css');
  if (css) await scopedSheet('one-services-css', SCOPE, css.textContent);
  page.state = state;
  await import('../../one.js');
}
/** The page has drawn, or said why it can't. */
const drawn = () => new Promise((done) => {
  const app = page.root.querySelector('#app');
  const is = () => app.dataset.page || app.querySelector(':scope > .msg.err');
  if (is()) return done();
  const o = new MutationObserver(() => is() && (o.disconnect(), done()));
  o.observe(app, { attributes: true, childList: true });
});

// ------------------------------------------------------------ the OS view's own section

function osCard() {
  const P = desk.osPrefs;
  const marks = [];
  const seg = (key, label, options) => {
    const g = make('div', { className: 'set-seg', attrs: { role: 'group', 'aria-label': label } }, ...options.map(([v, t]) => make('button', { type: 'button', className: 'small-btn', textContent: t, attrs: { 'data-v': v }, onclick: async () => {
      await P.set(key, v);
      mark();
    } })));
    marks.push((now) => [...g.children].forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === now[key]))));
    return g;
  };
  const btn = (textContent, onclick) => make('button', { type: 'button', className: 'small-btn', textContent, onclick });
  const row = (name, about, ctl) => make('div', { className: 'set-row', attrs: { 'data-row': name } }, make('div', {}, make('b', { textContent: name }), make('p', { textContent: about })), ctl);
  const walls = P?.wallpapers?.() ?? [];
  const wall = P && row('Wallpaper', '', seg('wallpaper', 'Wallpaper', walls.map((w) => [w.id, w.name])));
  const mark = () => {
    const now = P.get();
    marks.forEach((f) => f(now));
    wall.querySelector('p').textContent = walls.find((w) => w.id === now.wallpaper)?.name ?? '';
  };
  const card = make('section', { className: 'card os-page', attrs: { 'data-live': '' } }, ...[
    P && !desk.phone ? row('Kriya’s window', 'Where it stands. Also at the top of the window.', seg('form', 'Kriya’s window', [['left', 'Left'], ['right', 'Right'], ['float', 'Small window'], ['mini', 'Icon']])) : null,
    P ? row('Way to talk', desk.phone ? 'With the round button at the bottom.' : 'Space or the clicker, as you choose.', seg('talk', 'Way to talk', [['hands', 'Hands-free'], ['hold', desk.phone ? 'Hold the button' : 'Hold to talk'], ['press', desk.phone ? 'Tap to start and end' : 'Press to start and end']])) : null,
    wall,
    row('Light or dark', 'In Look, with the rest of Kriya.', btn('Open Look', () => (place.hash = '#settings/look'))),
    row('Linked folders', 'You link and unlink folders in Files, right next to them. They are the same as Shared folders here.', make('div', { className: 'row' }, btn('Open Files', () => desk.openApp('files')), btn('Shared folders', () => (place.hash = '#settings/files/shares')))),
    partsRow(P, row, btn),
    row('OS view or Classic', desk.phone ? 'Classic has chat in one tab and results in the other. Your work is the same in both.' : 'Classic has chat on the left and results on the right. Your work is the same in both.', btn('Switch to Classic', () => (P?.switchTo ? P.switchTo('classic') : (location.href = '/')))),
  ].filter(Boolean));
  if (P) {
    mark();
    const off = P.on?.(() => (card.isConnected ? mark() : off?.())); // changed at its own place: marked here too
  }
  return card;
}

function partsRow(P, row, btn) {
  const list = make('div', { className: 'set-parts' });
  const el = row('Downloaded parts', 'Parts that some kinds of new apps need are downloaded only when you make one. They show here.', list);
  const about = el.querySelector('p');
  const fill = async () => {
    const parts = (await P?.parts?.()) ?? null;
    if (!parts) return;
    about.textContent = parts.length ? 'You can remove them; the next app that needs them asks again.' : 'Nothing is downloaded. Some kinds of new apps need parts; Kriya asks before it gets them.';
    list.replaceChildren(...parts.map((x) => make('div', { className: 'row' }, make('span', { textContent: [x.name, x.size, x.text].filter(Boolean).join(', ') }), btn(x.state === 'loading' ? 'Stop' : 'Remove', async () => {
      await P.removePart(x.id).catch((e) => desk.toast?.(e.message));
      await fill();
    }))));
    if (parts.some((x) => x.state === 'loading') && el.isConnected) setTimeout(fill, 1500);
  };
  void fill();
  return el;
}

// ------------------------------------------------------------ the window

export function mount(el, theDesk, opts = {}) {
  styles();
  desk = theDesk;
  let title = 'Settings';
  said = (name) => {
    title = name;
    desk.title?.(name);
    el.dispatchEvent(new CustomEvent('os-title', { detail: name, bubbles: true }));
  };
  route = routeOf(opts.tab);
  // A card that still sets the address itself: it goes there here, and the desktop's address is put back.
  let before = location.href;
  const onHash = () => {
    if (!/^#settings\b/.test(location.hash)) return void (before = location.href);
    const to = location.hash;
    history.replaceState(history.state, '', before);
    place.hash = to;
  };
  addEventListener('hashchange', onHash, true);
  // Something was saved elsewhere (Kriya, another window or device): the cards that differ are drawn again in their place,
  // as after a save here; what is typed in one stays (web/one/shell.js repaintSub). Not while a dialog is open or a
  // field is being typed in: then when that is over.
  let live = null;
  let due = false;
  const busy = () => page.root.querySelector('dialog[open]') || (page.root.contains(document.activeElement) && document.activeElement.matches('textarea, [contenteditable], input:not([type=checkbox], [type=radio], [type=range], [type=button])') && document.activeElement.value);
  async function news() {
    if (due || !page?.state) return;
    due = true;
    while (page.box.isConnected && busy()) await new Promise((r) => setTimeout(r, 400));
    due = false;
    if (!page.box.isConnected) return;
    await page.state.reload().then(() => page.box.isConnected && page.state.render(), () => {});
  }
  void watch((what) => (what === 'settings' || what === 'again') && void news()).then((w) => (live === false ? w.stop() : (live = w)), () => {});
  const ready = (async () => {
    if (!page?.state) await load(el);
    else {
      // Opened again: the page as it is now, also what was changed in Classic meanwhile.
      el.replaceChildren(page.box);
      await page.state.load();
      page.state.render();
    }
    await drawn();
  })().catch((e) => el.replaceChildren(make('p', { className: 'pv-none', textContent: e?.message || 'Settings did not open.' })));

  return {
    ready,
    shown(on) {
      if (page) page.box.hidden = !on;
    },
    go({ tab } = {}) {
      if (tab) place.hash = routeOf(tab);
    },
    title: () => title,
    focus: () => page?.root.querySelector('#app h1')?.focus({ preventScroll: true }),
    close() {
      removeEventListener('hashchange', onHash, true);
      said = () => {};
      live?.stop();
      live = false;
      if (!page) return;
      for (const d of page.root.querySelectorAll('dialog[open]')) d.close();
      page.box.remove(); // its cards stop asking the server
      const app = page.root.querySelector('#app');
      app.replaceChildren();
      delete app.dataset.page;
    },
  };
}
