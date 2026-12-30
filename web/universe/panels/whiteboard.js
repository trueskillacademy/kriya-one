// Whiteboard in the OS view: Classic's own canvas as it is, everything of it below the panel's two rows: the tabs, the
// list of canvases, the item bar (lifecycle, version, Point & say, Reload, Open, the ⋯ menu), the approval bar, review
// mode. Its markup is read from Classic's page, its styles are Classic's, moved under this window and measured by its
// width (scopedSheet), and its modules run unchanged: web/app/canvasplace.js tells them where they stand. So what changes
// in Classic's canvas changes here too, and both show one state: what is open, in front, its version and its lifecycle.
//
// What differs: an item with a window of its own here (a tool's app) is not shown, and never touched; the canvas's
// full screen button is not there, the window's own fills the desktop; a page stays loaded behind the others; the
// arrow keys and Delete work on the tabs, and with many of them the list has a field to find one.
import { place } from '../../app/canvasplace.js';
import { api } from '../../app/api.js';
import { toastVia } from '../../app/dom.js';
import { S } from '../../app/state.js';
import { onCanvasOrigin, setCanvasConfig } from '../../canvasframe.js';
import { hydrateIcons } from '../../icons.js';
import { hostDialogs, hostMenus } from '../../kit/kit.js';
import { talkFor } from '../kriya/talk.js';
import { watch } from './live.js';
import { meant } from './tabs.js';
import { button, make, scopedSheet, styles } from './ui.js';

const SCOPE = '.wbx';
const SHEETS = ['/ui/style.css', '/ui/kit/kit.css'];
const MANY = 8;

/** One rule: does this item have a window of its own in the OS view? Then that shows it. */
export const hasWindow = (item, apps) => item.kind === 'tool' && apps.some((a) => a.id === `tool:${item.tool}`);
/**
 * What of the shared canvas the Whiteboard shows, and which of it is in front: the shared one, or, while that is an app
 * with a window of its own, the page that was here last.
 */
export function ownPart(canvas, apps, last) {
  const items = canvas.items.filter((i) => !hasWindow(i, apps));
  const has = (id) => items.some((i) => i.id === id);
  const shared = has(canvas.focus);
  return { shared, canvas: { items, focus: shared ? canvas.focus : has(last) ? last : items.at(-1)?.id ?? null, review: shared || !canvas.review ? canvas.review ?? null : { ...canvas.review, on: false } } };
}

let page = null; // Classic's canvas, once in this document's life: its modules hold on to its elements
let desk = null;
let talk = null;

/** holder: in the page already, for the modules look for their elements as they load. */
async function load(holder) {
  const [html] = await Promise.all([fetch('/ui/index.html').then((r) => r.text()), ...SHEETS.map((u) => scopedSheet(u, SCOPE))]);
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const pane = document.adoptNode(doc.querySelector('#canvas-pane'));
  pane.querySelector('#btn-canvas-fs')?.remove(); // the window's own button fills the desktop
  hydrateIcons(pane);
  const root = make('div', { className: 'wbx' }, pane);
  const box = make('div', { className: 'wb' }, root);
  const over = make('div', { className: 'wbx' });
  const popups = make('div', { className: 'wb-pops' }, over);
  document.body.append(popups);
  const sized = new ResizeObserver(() => {
    root.style.setProperty('--w', `${box.clientWidth}px`);
    root.style.setProperty('--h', `${box.clientHeight}px`);
  });
  sized.observe(box);
  page = { root, box, popups, over, frames: new Map(), on: false };
  holder.replaceChildren(box);

  const say = (text, a) => desk.toast(text, a?.action ? { action: { label: a.action, run: a.run } } : undefined);
  toastVia(say);
  Object.assign(place, {
    root,
    popups: over,
    talk: () => talk?.toggle(),
    empty: () => make('p', { className: 'wb-none', textContent: 'Nothing is on the whiteboard yet. What Kriya makes for you, pages, plans, pictures, shows here.' }),
    keys: () => page.on && box.closest('.win')?.classList.contains('front') === true,
    frames: page.frames,
    part: true,
    shows: (item) => !hasWindow(item, desk.apps()),
    listed,
  });
  const mine = (el) => root.contains(el) || over.contains(el);
  hostMenus((anchor) => (mine(anchor) ? over : null));
  let last = false; // where the person was last: a dialog that comes from here wears Classic's look
  for (const t of ['pointerdown', 'keydown']) addEventListener(t, (e) => (last = mine(e.target)), true);
  hostDialogs(() => (last ? over : null));
  // Classic's links into its Settings: here that is a window.
  for (const el of [root, over]) el.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href^="/setup#settings/"]');
    if (a) e.preventDefault(), void desk.openApp('settings', undefined, a.getAttribute('href').slice('/setup#settings/'.length));
  });
  S.mode = 'one';

  const [canvas, , , publish, mode, render, news, review] = await Promise.all(['canvas', 'deletes', 'lifecycle', 'publish', 'review-mode', 'render', 'canvasnews'].map((m) => import(`../../app/${m}.js`)).concat(import('../../review.js')));
  Object.assign(page, { canvas, review, publish, render, news, tabs: root.querySelector('#item-tabs') });
  desk.showPublish = publish.showPublish; // newapp/desktop.js
  review.initReview({ api, toast: (t) => say(t), onSent: () => {}, focusPanel: () => page.tabs.querySelector('.active')?.focus({ preventScroll: true }) });
  mode.startReviewMode();
  page.tabs.addEventListener('keydown', tabKeys);
  new MutationObserver(full).observe(root, { attributeFilter: ['class'] });
}

/** Between the tabs with the arrow keys, Home and End; Delete closes one. */
function tabKeys(e) {
  const on = [...page.tabs.children];
  const i = on.indexOf(e.target.closest('#item-tabs > button'));
  const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: on.length - 1 }[e.key];
  if (i < 0 || e.altKey || e.ctrlKey || e.metaKey || (to === undefined && e.key !== 'Delete')) return;
  e.preventDefault();
  if (to === undefined) {
    const next = on[i + 1] ?? on[i - 1];
    void api(`/api/canvas/${S.canvas.items[i].id}/close`, {}).then(() => next?.isConnected && next.focus(), (x) => desk.toast(x.message));
    return;
  }
  const n = (to + on.length) % on.length;
  page.canvas.focusItem(S.canvas.items[n].id);
  page.tabs.children[n]?.focus();
}

/** The list of canvases was drawn: with many of them a field finds one by its name. */
let field = null;
function listed(drawer) {
  field ??= make('input', { type: 'search', className: 'wb-find', placeholder: 'Find by name', autocomplete: 'off', attrs: { 'aria-label': 'Find by name' } });
  if (S.canvas.items.length <= MANY && !field.value) return;
  const had = field === document.activeElement || drawer.dataset.find === '1';
  field.oninput = field.onblur = () => ((drawer.dataset.find = field === document.activeElement ? '1' : ''), sift());
  const sift = () => {
    const words = field.value.trim().toLowerCase();
    for (const row of drawer.querySelectorAll('.cd-row')) row.hidden = !!words && !row.querySelector('.cd-title').textContent.toLowerCase().includes(words);
  };
  drawer.querySelector('.cd-list').before(field);
  if (had) field.focus();
  sift();
}

/** Review mode: the page over the whole desktop. Kriya's window stays on it, and its bar beside hers. */
function full() {
  const on = !!page && page.on && page.root.classList.contains('review');
  document.documentElement.classList.toggle('wb-review', on);
  if (!on) return;
  const [r, her] = [page.box.getBoundingClientRect(), desk.kriya?.form === 'float' && !desk.phone ? document.getElementById('kriya')?.getBoundingClientRect() : null];
  const beside = her && her.top < r.top + 60 && her.right > r.right - 420 && her.left < r.right ? r.right - her.left : 0;
  page.root.style.setProperty('--beside', `${Math.max(0, Math.round(beside))}px`);
}

export function mount(el, on, opts = {}) {
  styles();
  desk = on;
  talk = talkFor(desk);
  let live = null;
  let last = null;
  let name = '';
  let wanted = opts.tab ?? null;
  let wantedAt = Date.now();
  let later = 0;
  let still = false; // the person comments on the page (pointnotes.js): it stays as it is until they are done
  let missed = false;
  let told = [];
  let hear = () => {};
  const off = [];
  const holder = make('div', { className: 'wb-holder', attrs: { 'data-titles': 'own' } });
  if (!page) holder.append(make('p', { className: 'wb-none', textContent: 'Loading…' }));
  el.replaceChildren(holder);

  function take() {
    clearTimeout(later);
    if (!live || !page?.canvas) return;
    if (still) return void (missed = true);
    let shared = live.state.canvas;
    // Another page came to the front while the person types here or talks: theirs stays until they have finished.
    const mine = S.loaded ? S.canvas.focus : null;
    if (mine && mine !== shared.focus && shared.items.some((i) => i.id === mine) && desk.occupied?.()) {
      shared = { ...shared, focus: mine };
      later = setTimeout(take, 300);
    }
    const part = ownPart(shared, desk.apps(), last);
    S.viewer = live.state.viewer;
    S.approvals = live.state.approvals;
    S.hostWorkers = { ...S.hostWorkers, ...live.state.hostWorkers };
    for (const [id, f] of page.frames) if (!part.canvas.items.some((i) => i.id === id)) f.el.remove(), page.frames.delete(id);
    if (S.loaded) page.news.takeCanvas(part.canvas);
    else (S.canvas = part.canvas), (S.loaded = true), page.render.invalidate('review', 'canvas');
    if (S.canvas.focus) last = S.canvas.focus;
    const t = S.canvas.items.find((i) => i.id === S.canvas.focus)?.title ?? '';
    if (t === name) return;
    name = t;
    holder.dispatchEvent(new CustomEvent('os-title', { detail: name, bubbles: true }));
  }
  function go({ tab } = {}) {
    if (!tab) return;
    if (!page?.canvas || !live) return void (wanted = tab);
    const id = meant(S.canvas.items.map((i) => ({ id: i.id, name: i.title })), tab);
    if (!id) (wanted = tab), (wantedAt = Date.now()); // Kriya made it a moment ago: this window hears of it next
    else wanted = null;
    if (id) page.canvas.focusItem(id), (last = id), take();
  }

  const ready = (async () => {
    await Promise.race([setCanvasConfig(), new Promise((r) => setTimeout(r, 1500))]); // where canvas pages live
    if (!page) await load(holder).catch((e) => ((page?.popups.remove(), (page = null)), Promise.reject(e)));
    holder.replaceChildren(page.box);
    live = await watch((what, e) => {
      if (!live) return;
      if (still && ['canvas.state', 'app.data', 'again'].includes(what)) return void told.push([what, e]);
      hear(what, e);
    });
    hear = (what, e) => {
      if (what === 'canvas.state') return page.canvas.postToFrame({ upa: 'state', itemId: e.itemId, state: e.state, from: e.from, picked: e.picked });
      if (what === 'app.data' || what === 'again') return page.canvas.dataChanged(what === 'again' ? { why: 'again' } : e);
      if (what === 'all' || what === 'canvas') take(), wanted && S.loaded && (Date.now() - wantedAt < 3000 ? go({ tab: wanted }) : (wanted = null));
      else if (what === 'approval') page.render.invalidate('canvas');
      if (['all', 'approval', 'publish', 'tools'].includes(what)) void page.publish.refreshPublishApps();
    };
    page.on = true;
    take();
    void page.publish.refreshPublishApps();
    off.push(desk.on('apps', take), desk.on('kriya', full), desk.on('room', full));
    if (wanted) go({ tab: wanted });
  })();
  ready.catch((e) => holder.replaceChildren(make('p', { className: 'wb-none', textContent: e?.message || 'The whiteboard did not start.' }), button('Try again', () => location.reload())));

  return {
    ready,
    shown(yes) {
      if (!page?.canvas) return;
      page.on = yes;
      if (!yes) place.shut();
      full();
    },
    go,
    title: () => name,
    /** The id of the page in front, or null. */
    item: () => (page?.canvas && page.on ? S.canvas.focus : null),
    /** The page in front, for comments; none is there: the Whiteboard itself. */
    point() {
      const el = page?.box.querySelector('.canvas-body > iframe.frame:not([hidden])');
      const item = S.canvas.items.find((i) => i.id === S.canvas.focus);
      page?.review?.pointApi.set(false);
      return el && item ? { el, canvas: { id: item.id, version: item.current, title: item.title } } : null;
    },
    hold(on) {
      still = on;
      if (on) return;
      if (missed) (missed = false), take();
      const list = told;
      told = [];
      list.forEach((x) => hear(...x));
    },
    focus: () => (page?.tabs?.querySelector('.active') ?? holder.querySelector('button'))?.focus({ preventScroll: true }),
    close() {
      if (page?.canvas) {
        page.on = false;
        place.shut();
        full();
        S.view = null;
        S.canvas = { items: [], focus: null };
        S.loaded = false;
        page.canvas.renderCanvas(); // its pages go, as the window does
        page.frames.clear();
      }
      clearTimeout(later);
      off.forEach((f) => f?.());
      live?.stop();
    },
  };
}
