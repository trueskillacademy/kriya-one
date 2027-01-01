// The app of an installed tool in the OS view (Hum Remix, Home Audio, Web Browser, Music and every tool with an app):
// the panel `tool`, its tab the tool's slug. The page is the tool's own (/tools/<slug>/app/), loaded through Kriya's own
// frame, canvas origin and sandbox (web/canvasframe.js, web/app/framed.js), as on the canvas. When that tool is open
// on Kriya's canvas too, it is the same item (?item=), so both share its state, as two tabs of Kriya do. Opened before
// there was one, it takes the item as soon as Kriya makes it or sets something in it (adopt), without being loaded again.
import { api } from '../../app/api.js';
import { appMicChanged, appMicReady, micFrame } from '../../app/appmic.js';
import { FRAME_ALLOW } from '../../app/framed.js';
import { greet, loadFrame, onCanvasOrigin, putBack, refocus, rescope, setCanvasConfig, tellData } from '../../canvasframe.js';
import { watch } from './live.js';
import { make, styles } from './ui.js';

export function mount(el, desk, opts = {}) {
  styles();
  const root = make('div', { className: 'osp osp-tool' });
  el.replaceChildren(root);
  let slug = null;
  let title = 'App';
  let frame = null;
  let live = null;
  let tools = null;
  let itemId = null;
  let next = null; // the same page loaded anew behind this one
  const setTitle = (t) => {
    title = t;
    desk.title?.(t);
    el.dispatchEvent(new CustomEvent('os-title', { detail: t, bubbles: true }));
  };
  const none = (t) => root.replaceChildren(make('p', { className: 'pv-none tool-none', textContent: t }));

  let own = false;
  // Its window has a thin edge instead of a title bar (thinwin.js): the page is told, and may say what it has to offer there.
  const thin = () => own && !desk.phone && opts.thin?.() === true;
  const tell = (m) => frame?.contentWindow?.postMessage(m, '*');
  const frameNews = () => own && opts.thin?.() && tell({ upa: 'window-frame', thin: thin() });
  const offPhone = desk.on('phone', frameNews);
  const said = (e) => e.data?.upa === 'window' && frame && e.source === frame.contentWindow && thin() && el.dispatchEvent(new CustomEvent('os-window', { detail: e.data }));
  addEventListener('message', said);
  const mic = (el) => micFrame(el, { slug, name: () => title, url: urlOf });
  // VS Code's folder is in its item's address (server/canvas.ts itemUrl), as on Classic's canvas: without it VS Code opens
  // on no folder, or the one it had last, and never takes what code_open has for this one.
  const folderOf = (id) => {
    const url = slug === 'vscode' && id && live?.state.canvas.items.find((i) => i.id === id)?.url;
    return url ? new URL(url, location.origin).searchParams.get('folder') : null;
  };
  let folder = null; // the one the page was loaded with
  const urlOf = () => {
    const f = folderOf(itemId) ?? folder;
    const q = new URLSearchParams({ ...(f ? { folder: f } : {}), ...(itemId ? { item: itemId } : {}), ...(own ? { os: '1' } : {}), ...(thin() ? { frame: 'thin' } : {}) }).toString();
    return `/tools/${encodeURIComponent(slug)}/app/${q && `?${q}`}`;
  };
  /** Its page from the start, at its address as it is now. */
  function anew() {
    const s = slug;
    slug = null;
    void open(s);
  }
  function adopt(id) {
    if (!frame) return;
    const to = folderOf(id || itemId);
    if (to && to !== folder) return anew(); // another folder is another page
    if (!id || id === itemId) return;
    itemId = id;
    void rescope(frame, urlOf(), id).catch((e) => console.warn('the app did not take its item', e));
  }
  // The person comments on what the app shows (pointnotes.js): it is told of nothing new until they are done.
  let still = false;
  let later = [];
  const wait = (f) => still && (later.push(f), true);
  function news(what, e) {
    if (what !== 'settings' && wait(() => news(what, e))) return;
    if (what === 'settings') void appMicChanged();
    if (!frame) return;
    const mine = (id) => live?.state.canvas.items.find((i) => i.id === id && i.kind === 'tool' && i.tool === slug)?.id;
    if (what === 'livereview' && e.frozen && e.app === `tool-${slug}`) {
      const s = slug; // it has another version now (Live review)
      slug = null;
      tools = null;
      void open(s);
    } else if (what === 'again') void tellData(frame, { why: 'again' }), follow(); // it may have got an item, or VS Code another folder, meanwhile
    else if (what === 'app.data') (e.tool === slug || (e.itemId && e.itemId === itemId)) && tellData(frame, e);
    else if (what === 'canvas.state') {
      if (e.from === 'agent') adopt(mine(e.itemId));
      if (e.itemId === itemId) frame.contentWindow?.postMessage({ upa: 'state', itemId, state: e.state, from: e.from, picked: e.picked }, '*');
    } else if (what === 'canvas') follow(mine(e.opened));
  }
  /** The item this window shows: the one just opened, else the one it has, else the last open one. */
  function follow(opened) {
    const open = live.state.canvas.items.filter((i) => i.kind === 'tool' && i.tool === slug);
    adopt(opened ?? (open.some((i) => i.id === itemId) ? null : open.at(-1)?.id));
  }
  // An app that can't follow changes itself: its page again behind this one, then in its place, scrolled as it was.
  function again(e) {
    if (e.data?.upa !== 'reload' || !e.data.keep || !frame || next || e.source !== frame.contentWindow || wait(() => again(e))) return;
    const was = frame;
    const el = (next = make('iframe', { className: 'tool-frame', title: was.title, allow: FRAME_ALLOW, style: 'visibility: hidden' }));
    mic(el);
    loadFrame(el, urlOf());
    void putBack(el, e.data.keep).then(() => {
      next = null;
      if (frame !== was || !was.isConnected) return el.remove();
      const had = document.activeElement === was;
      el.removeAttribute('style');
      el.addEventListener('load', () => (greet(el), frameNews()));
      frame = el;
      frameNews();
      was.remove();
      if (had) el.focus({ preventScroll: true }), refocus(el, e.data.keep);
    });
    root.append(el);
  }
  addEventListener('message', again);

  async function open(s) {
    if (typeof s !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(s)) return none('There is no such app.');
    if (s === slug && frame) return;
    tools ??= (await api('/api/tools')).tools;
    const t = tools.find((x) => x.slug === s);
    if (!t || !t.hasApp || t.error) return none(t?.error ? `${t.name} has a problem: it can’t open now.` : 'This app is not installed.');
    slug = s;
    setTitle(t.name);
    const item = live?.state.canvas.items.findLast((i) => i.kind === 'tool' && i.tool === s);
    itemId = item?.id ?? null;
    own = t.source === 'builtin';
    // os=1: Kriya's own tools leave their name out, the window has it. A tool the person made is loaded as it is.
    const el = (frame = make('iframe', { className: 'tool-frame', title: t.name, allow: FRAME_ALLOW }));
    folder = folderOf(itemId) ?? folder;
    await appMicReady;
    if (frame !== el) return; // it became another page meanwhile
    mic(el);
    loadFrame(el, urlOf());
    el.addEventListener('load', () => (greet(el), frameNews()));
    root.replaceChildren(el);
  }

  const ready = (async () => {
    await Promise.race([setCanvasConfig(), new Promise((r) => setTimeout(r, 1500))]); // where canvas pages live
    live = await watch(news).catch(() => null);
    await open(opts.tab);
  })().catch((e) => none(e?.message || 'The app did not open.'));
  // The canvas origin came after the first load: load the page there.
  onCanvasOrigin((at) => {
    // (On this port its address has /_c/ too: canvasframe.js loadFrame.)
    if (frame?.src && !frame.src.startsWith(`${at}/`)) anew();
  });

  return {
    ready,
    shown(on) {
      root.hidden = !on;
    },
    go({ tab } = {}) {
      if (tab) void open(tab);
    },
    title: () => title,
    point: () => frame && { el: frame, item: itemId },
    item: () => itemId,
    hold(on) {
      still = on;
      if (!on) later.splice(0).forEach((f) => f());
    },
    focus: () => frame?.focus(),
    press: (id, value) => thin() && tell({ upa: 'window-press', id, value }),
    close() {
      removeEventListener('message', again);
      removeEventListener('message', said);
      offPhone?.();
      live?.stop();
      frame?.remove();
    },
  };
}
