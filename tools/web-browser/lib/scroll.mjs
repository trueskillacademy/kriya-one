// Scrolling as a person does it: a mouse wheel at a point, so the thing under that point scrolls (an open cart drawer, a
// modal's list, an overflow:auto panel), never a click (item 103: "scroll down" once clicked a floating "Scroll to
// Top" button). One primitive for browser_act's scroll verbs and for the live view's clicker scroll (item 102,
// server.mjs api/scroll):
//   1. plan (in the page): which scroll container, and the point to wheel at:
//      - a point given (the user's pointer in the live view): the scroll container under it;
//      - a target ("[12]", "the cart drawer", near some text): that container;
//      - else the topmost visible one: an open drawer or dialog wins over the page behind it, else the page;
//      a container already at its end in that direction hands over to the one around it, but never out of a drawer or
//      dialog to the page behind it ("nothing scrolled (end of the cart drawer)");
//   2. a mouseWheel at that point (CDP), then what moved, measured: "cart drawer "Your cart" scrolled 420 px".
//      A container that ignores the wheel is scrolled by script, and the result says so.
// The in-page code is plain functions sent with .toString() (as lib/dom.mjs does).
import { VIEWPORT, sleep } from './browser.mjs';

/* eslint-disable no-undef */
function scrollKit() {
  const W = innerWidth, H = innerHeight;
  const SCROLLS = /^(auto|scroll|overlay)$/;
  const DIALOG = 'dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true]';
  const OVERLAY = /drawer|modal|dialog|popup|pop-up|overlay|offcanvas|off-canvas|flyout|lightbox|minicart|mini-cart|cart|sheet/i;
  const norm = (s) => String(s || '').replace(/[‘’“”]/g, "'").replace(/\s+/g, ' ').trim();
  const doc = document.scrollingElement || document.documentElement;
  const st = (e) => getComputedStyle(e);
  const parent = (e) => e.parentElement || (e.getRootNode && e.getRootNode() instanceof ShadowRoot ? e.getRootNode().host : null);
  const contains = (a, b) => { for (let x = b; x; x = parent(x)) if (x === a) return true; return false; };
  /** The page's own scroll is locked (html/body overflow hidden, as sites do behind an open drawer). */
  const locked = () => st(document.documentElement).overflowY === 'hidden' || (!!document.body && st(document.body).overflowY === 'hidden' && st(document.documentElement).overflowY === 'visible');
  const docMax = () => Math.max(0, doc.scrollHeight - innerHeight);
  const docScrolls = () => docMax() > 2 && !locked();
  const box = (e) => {
    const r = e.getBoundingClientRect();
    const L = Math.max(0, r.left), T = Math.max(0, r.top), R = Math.min(W, r.right), B = Math.min(H, r.bottom);
    return R - L >= 24 && B - T >= 24 ? { L, T, R, B } : null;
  };
  function isScroller(e) {
    if (!e || e === doc || e === document.documentElement || e.nodeType !== 1) return false;
    if (e.scrollHeight - e.clientHeight <= 2) return false;
    const s = st(e);
    if (!SCROLLS.test(s.overflowY) || s.visibility === 'hidden' || s.display === 'none') return false;
    for (let x = e; x; x = parent(x)) if (+st(x).opacity === 0) return false;
    return !!box(e);
  }
  const top = (e) => (e === doc ? Math.round(scrollY) : Math.round(e.scrollTop));
  const max = (e) => (e === doc ? docMax() : Math.max(0, e.scrollHeight - e.clientHeight));
  const client = (e) => (e === doc ? innerHeight : e.clientHeight);
  const canMove = (e, dir) => (dir > 0 ? top(e) < max(e) - 1 : top(e) > 1);

  /** The drawer / dialog / fixed panel an element is in (its own layer over the page), or null. */
  function layerOf(e) {
    for (let x = e; x && x !== document.body && x !== document.documentElement; x = parent(x)) {
      if (x.matches?.(DIALOG) || st(x).position === 'fixed') return x;
    }
    return null;
  }
  const words = (e) => (e && e.nodeType === 1 ? norm(`${e.id || ''} ${typeof e.className === 'string' ? e.className : e.getAttribute('class') || ''} ${e.getAttribute('aria-label') || ''}`).replace(/[-_]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase() : '');
  function titleOf(e) {
    const lb = e.getAttribute('aria-labelledby');
    if (lb) { const s = norm(lb.split(/\s+/).map((id) => document.getElementById(id)?.innerText || '').join(' ')); if (s) return s; }
    if (norm(e.getAttribute('aria-label'))) return norm(e.getAttribute('aria-label'));
    const h = e.querySelector('h1,h2,h3,h4,h5,h6,[role=heading],legend,header');
    return h ? norm(h.innerText).slice(0, 50) : '';
  }
  /** What a person would call it: "the page", "cart drawer", "drawer", "dialog", "list", "menu", "sidebar", "panel". */
  function kindOf(e) {
    if (e === doc) return 'page';
    const layer = layerOf(e);
    const role = (e.getAttribute('role') || '').toLowerCase();
    const w = `${words(e)} ${layer && layer !== e ? words(layer) : ''} ${(() => { let s = ''; for (let x = parent(e), i = 0; x && i < 4 && x !== layer; x = parent(x), i++) s += ` ${words(x)}`; return s; })()}`;
    if (/\b(cart|minicart|mini cart|basket|bag)\b/.test(w) && (layer || /drawer|offcanvas|flyout|sidebar|panel/.test(w))) return 'cart drawer';
    if (/^(UL|OL)$/.test(e.tagName) || /^(list|listbox|grid|tree|feed)$/.test(role) || /\blist\b/.test(words(e))) return 'list';
    if (/^(menu|menubar)$/.test(role) || /\bmenu\b/.test(words(e))) return 'menu';
    if (/drawer|offcanvas|off canvas|flyout/.test(w)) return 'drawer';
    if ((layer && layer.matches(DIALOG)) || /modal|dialog|popup|pop up|lightbox/.test(w)) return 'dialog';
    if (/sidebar|side bar|aside/.test(w) || e.tagName === 'ASIDE') return 'sidebar';
    if (/^(TEXTAREA)$/.test(e.tagName)) return 'text box';
    return 'panel';
  }
  function nameOf(e) {
    if (e === doc) return 'the page';
    const k = kindOf(e);
    let t = titleOf(e);
    if (!t) { const l = layerOf(e); if (l && l !== e) t = titleOf(l); }
    return `${k}${t ? ` "${t.slice(0, 40)}"` : ''}`;
  }
  /** The element at a viewport point, through open shadow roots. */
  function hitAt(x, y) {
    let e = document.elementFromPoint(x, y);
    for (let i = 0; i < 8 && e?.shadowRoot; i++) { const d = e.shadowRoot.elementFromPoint(x, y); if (!d || d === e) break; e = d; }
    return e;
  }
  /** The scroll containers from an element outwards: its own, then the ones around it in the same layer; the page
   *  only when the element is not in a drawer / dialog / fixed panel. */
  function chainFrom(e) {
    const out = [];
    let inLayer = false;
    for (let x = e; x && x !== document.documentElement; x = parent(x)) {
      if (x !== document.body && isScroller(x)) out.push(x);
      else if (x === document.body && x !== doc && isScroller(x)) out.push(x);
      if (x.matches?.(DIALOG) || st(x).position === 'fixed') { inLayer = true; break; }
    }
    if (!inLayer && docScrolls()) out.push(doc);
    return out;
  }
  /** A point inside e that really is e (not covered), or null. The page: a point not over a fixed element or an inner
   *  scroll container, else the centre. */
  function pointIn(e) {
    const FR = [[0.5, 0.5], [0.5, 0.35], [0.5, 0.65], [0.35, 0.5], [0.65, 0.5], [0.3, 0.3], [0.7, 0.3], [0.3, 0.7], [0.7, 0.7], [0.5, 0.15], [0.5, 0.85]];
    if (e === doc) {
      for (const [fx, fy] of FR) {
        const x = Math.round(W * fx), y = Math.round(H * fy), h = hitAt(x, y);
        if (h && !layerOf(h) && chainFrom(h)[0] === doc) return { x, y };
      }
      return { x: Math.round(W / 2), y: Math.round(H / 2) };
    }
    const b = box(e);
    if (!b) return null;
    for (const [fx, fy] of FR) {
      const x = Math.round(b.L + (b.R - b.L) * fx), y = Math.round(b.T + (b.B - b.T) * fy), h = hitAt(x, y);
      if (h && contains(e, h)) return { x, y };
    }
    return null;
  }
  /** Every visible scroll container of the page (and open shadow roots). Bounded by node and time budgets. */
  function all() {
    const out = [];
    const deadline = performance.now() + 400;
    let total = 0, stop = false;
    const visit = (root) => {
      if (stop) return;
      const tw = document.createTreeWalker(root, 1);
      for (let n = tw.currentNode.nodeType === 1 ? tw.currentNode : tw.nextNode(); n; n = tw.nextNode()) {
        if (++total > 12000 || ((total & 255) === 0 && performance.now() > deadline)) { stop = true; return; }
        if (isScroller(n)) out.push(n);
        if (n.shadowRoot) visit(n.shadowRoot);
        if (stop) return;
      }
    };
    if (document.body) visit(document.body);
    return out;
  }
  const z = (e) => { let best = 0; for (let x = e; x; x = parent(x)) { const v = parseInt(st(x).zIndex, 10); if (Number.isFinite(v) && v > best) best = v; } return best; };
  const area = (e) => { const b = box(e); return b ? (b.R - b.L) * (b.B - b.T) : 0; };
  /** A fixed element covering most of the screen (a drawer's backdrop). */
  const backdrop = () => {
    if (!document.body) return false;
    const deadline = performance.now() + 150;
    const tw = document.createTreeWalker(document.body, 1);
    for (let x = tw.nextNode(), i = 0; x && i < 4000; x = tw.nextNode(), i++) {
      if ((i & 255) === 0 && performance.now() > deadline) return false;
      const s = st(x);
      if (s.position !== 'fixed' || s.display === 'none' || s.visibility === 'hidden' || +s.opacity === 0) continue;
      if (area(x) >= 0.7 * W * H) return true;
    }
    return false;
  };
  /** The topmost open drawer / dialog that scrolls, or null. */
  function overlay(list) {
    const bd = backdrop(), lk = locked();
    const c = list.filter((e) => {
      const l = layerOf(e);
      if (!l || !pointIn(e)) return false;
      return l.matches(DIALOG) || bd || lk || OVERLAY.test(`${words(l)} ${words(e)}`);
    });
    c.sort((a, b) => z(layerOf(b)) - z(layerOf(a)) || area(b) - area(a));
    return c[0] ?? null;
  }
  /** The page's main scroller: the document, else (a full-height app layout) its largest scroll container. */
  function main(list) {
    if (docScrolls()) return doc;
    const inPage = list.filter((e) => !layerOf(e) && pointIn(e));
    inPage.sort((a, b) => area(b) - area(a));
    return inPage[0] ?? null;
  }
  const info = (e) => ({ name: nameOf(e), kind: kindOf(e), top: top(e), max: max(e), client: client(e), page: e === doc });
  return { isDialog: (x) => !!x?.matches?.(DIALOG), doc, W, H, norm, words, isScroller, chainFrom, pointIn, all, overlay, main, hitAt, info, canMove, kindOf, nameOf, layerOf, titleOf, top, max };
}

/** Which container to scroll and where to wheel. o = {dir, x?, y? (a point), index?: {n, gen} (the element list),
 *  name? (words naming a container), near?: {x, y} (an element's point: its container)}. Returns
 *  {x, y, name, kind, top, max, client, page, end?} and keeps the element for JS_STATE, or {error}. */
function pagePlan(o, K) {
  const dir = o.dir < 0 ? -1 : 1;
  let start = null; // the element whose scroll chain decides
  let chosen = null;
  if (o.index) {
    const s = window.__kriyaEls;
    if (!s || s.gen !== o.index.gen) return { error: 'the page changed since the element list: browser_read({elements: true}) again' };
    const e = s.els[o.index.n - 1];
    if (!e || !e.isConnected) return { error: `[${o.index.n}] is gone from the page: browser_read({elements: true}) again` };
    start = e;
  } else if (o.near || (o.x != null && o.y != null)) {
    const p = o.near ?? o;
    start = K.hitAt(p.x, p.y);
    if (!start) return { error: 'nothing at that point' };
  } else if (o.name) {
    const q = K.norm(o.name).toLowerCase();
    if (/^(the\s+)?(page|window|document|site)$/.test(q)) chosen = K.doc;
    else {
      const STOP = new Set('the a an in inside within on of to down up scroll this that its it'.split(' '));
      const want = q.split(/[^\p{L}\p{N}]+/u).filter((w) => w && !STOP.has(w));
      const list = K.all();
      let best = null;
      for (const e of list) {
        const l = K.layerOf(e);
        const SYN = { 'cart drawer': 'cart drawer basket bag panel sidebar', drawer: 'drawer panel sidebar flyout', dialog: 'dialog modal popup', list: 'list items results', menu: 'menu', sidebar: 'sidebar panel', panel: 'panel section box' };
        const hay = `${K.kindOf(e)} ${SYN[K.kindOf(e)] ?? ''} ${K.nameOf(e)} ${K.words(e)} ${l ? `${K.words(l)} ${K.titleOf(l)} ${K.isDialog(l) ? SYN.dialog : `${SYN.drawer} overlay`}` : ''}`.toLowerCase();
        const toks = new Set(hay.split(/[^\p{L}\p{N}]+/u));
        let s = 0;
        for (const w of want) if (toks.has(w) || [...toks].some((t) => t.length > 3 && (t.startsWith(w) || w.startsWith(t)))) s++;
        if (!s) continue;
        const score = s / want.length + (K.pointIn(e) ? 0.2 : 0) + (l ? 0.05 : 0);
        if (!best || score > best.score) best = { e, score };
      }
      if (!best) return { error: `no scroll container here matches "${o.name}"`, none: true };
      chosen = best.e;
    }
  } else {
    const list = K.all();
    chosen = K.overlay(list) ?? K.main(list);
    if (!chosen) return { error: 'nothing on this page scrolls', none: true };
  }
  let chain;
  if (chosen) chain = chosen === K.doc ? [K.doc] : K.chainFrom(chosen);
  else {
    chain = K.chainFrom(start);
    if (!chain.length && o.near) {
      // "the list near 'Subtotal'": the scroll container closest to that text, in its drawer / dialog if it is in one
      const p = o.near, l = K.layerOf(start);
      const dist = (e) => { const r = e.getBoundingClientRect(); const dx = Math.max(r.left - p.x, 0, p.x - r.right), dy = Math.max(r.top - p.y, 0, p.y - r.bottom); return Math.hypot(dx, dy); };
      const c = K.all().filter((e) => K.pointIn(e) && K.layerOf(e) === l).sort((a, b) => dist(a) - dist(b))[0];
      if (c) { chain = K.chainFrom(c); start = null; }
    }
    if (!chain.length) return { error: `${o.index ? `[${o.index.n}]` : o.near ? 'that text' : 'that point'} is not in anything that scrolls`, none: true };
  }
  const e = chain.find((x) => K.canMove(x, dir));
  const first = chain[0];
  if (!e) { window.__kriyaScroll = { e: first }; return { ...K.info(first), end: true, x: null, y: null }; }
  // The wheel goes where the element really is: the given point when it is inside it, else a free point in it.
  let p = null;
  if (o.x != null && o.y != null && !o.index) p = { x: o.x, y: o.y };
  if (o.near && start && e !== K.doc && e.contains(start)) p = { x: o.near.x, y: o.near.y };
  if (!p || (e !== K.doc && !e.contains(K.hitAt(p.x, p.y)))) p = K.pointIn(e);
  window.__kriyaScroll = { e };
  return { ...K.info(e), x: p ? p.x : null, y: p ? p.y : null };
}

/** Where the planned container is now: {top, max, page} (page: the document's scrollY). */
function pageState(o) {
  const s = window.__kriyaScroll;
  const doc = document.scrollingElement || document.documentElement;
  const e = s?.e;
  const top = !e ? null : e === doc ? Math.round(scrollY) : Math.round(e.scrollTop);
  const max = !e ? null : e === doc ? Math.max(0, doc.scrollHeight - innerHeight) : Math.max(0, e.scrollHeight - e.clientHeight);
  return { top, max, page: Math.round(scrollY) };
}

/** By script: dy px, or to an edge ('top' | 'bottom'). For a container that ignores the wheel, and for edges. */
function pageScrollBy(o) {
  const s = window.__kriyaScroll;
  const doc = document.scrollingElement || document.documentElement;
  const e = s?.e;
  if (!e) return false;
  const max = e === doc ? Math.max(0, doc.scrollHeight - innerHeight) : e.scrollHeight - e.clientHeight;
  const to = o.edge === 'top' ? 0 : o.edge === 'bottom' ? max : Math.max(0, Math.min(max, (e === doc ? scrollY : e.scrollTop) + o.dy));
  if (e === doc) window.scrollTo({ top: to, behavior: 'instant' });
  else e.scrollTo({ top: to, behavior: 'instant' });
  return true;
}

/** The visible scroll containers, for browser_read({elements: true}) ("list (scrolls)"): [{e, x, y, box, kind, name}]. */
function pageScrollers(o, K) {
  const out = [];
  for (const e of K.all()) {
    const p = K.pointIn(e);
    if (!p) continue;
    const r = e.getBoundingClientRect();
    const title = K.titleOf(e) || (K.layerOf(e) && K.layerOf(e) !== e ? K.titleOf(K.layerOf(e)) : '');
    out.push({ e, x: p.x, y: p.y, box: [r.left, r.top, r.right, r.bottom].map(Math.round), kind: K.kindOf(e), name: title, top: K.top(e), max: K.max(e) });
  }
  return out;
}
/* eslint-enable no-undef */

const wrap = (fn) => `((o) => (${fn.toString()})(o, (${scrollKit.toString()})()))`;
export const JS_PLAN = wrap(pagePlan);
export const JS_STATE = `(${pageState.toString()})()`;
export const JS_SCROLL_BY = `((o) => (${pageScrollBy.toString()})(o))`;
/** For lib/dom.mjs: the kit and the scroll-container finder, run inside its element list. */
export const SCROLL_KIT = scrollKit;
export const SCROLLERS = pageScrollers;

/**
 * Scroll once. `page` = { js(expr, arg) → value, wheel(dy, x, y) }: a browser tab (lib/browser.mjs) or the live view's
 * CDP connection (server.mjs). o = plan options (dir, x/y, index, name, near) plus one amount: `frac` (of the
 * container's visible height), `px`, or `edge` ('top' | 'bottom'). Returns {moved, name, kind, top, max, end, via,
 * pageMoved, error}.
 */
export async function scrollOnce(page, o) {
  const dir = o.dir < 0 ? -1 : 1;
  const plan = await page.js(JS_PLAN, { dir, x: o.x ?? null, y: o.y ?? null, index: o.index ?? null, name: o.name ?? null, near: o.near ?? null });
  if (!plan || plan.error) return { moved: 0, error: plan?.error ?? 'the page did not answer', none: !!plan?.none };
  const base = { name: plan.name, kind: plan.kind, page: plan.page };
  if (plan.end) return { ...base, moved: 0, end: true, top: plan.top, max: plan.max };
  const before = plan.top;
  const page0 = (await page.js(JS_STATE)).page;
  if (o.edge) {
    await page.js(JS_SCROLL_BY, { edge: o.edge });
    await sleep(250);
    const s = await page.js(JS_STATE);
    return { ...base, moved: s.top - before, top: s.top, max: s.max, via: 'script', pageMoved: plan.page ? 0 : s.page - page0 };
  }
  const dy = dir * Math.max(1, Math.round(o.px ?? (o.frac ?? 0.8) * (plan.client || VIEWPORT.height)));
  let via = 'wheel';
  if (plan.x != null) {
    await page.wheel(dy, plan.x, plan.y);
    await settle(page, before);
  }
  let s = await page.js(JS_STATE);
  if (s.top === before) {
    // no wheel point, or the container ignores the wheel (a script-driven list): by script
    await page.js(JS_SCROLL_BY, { dy });
    await sleep(200);
    s = await page.js(JS_STATE);
    via = 'script';
  }
  return { ...base, moved: s.top - before, top: s.top, max: s.max, end: false, via, pageMoved: plan.page ? 0 : s.page - page0, at: plan.x != null ? [plan.x, plan.y] : null };
}

/** Wait for a (smooth) wheel scroll to come to rest: up to ~1.5 s. */
async function settle(page, before) {
  let last = before, still = 0;
  for (let i = 0; i < 15 && still < 2; i++) {
    await sleep(i ? 100 : 150);
    const t = (await page.js(JS_STATE)).top;
    if (t !== last) { last = t; still = 0; } else if (t !== before) still++;
    else if (i >= 4) break; // nothing moved after ~0.5 s
  }
}

/** One phrase for a result: "cart drawer "Your cart" scrolled 420 px (420/1180)", "nothing scrolled (end of the list)". */
export function movedPhrase(r) {
  if (r.error) return `nothing scrolled (${r.error})`;
  const where = r.name === 'the page' ? 'the page' : r.name;
  if (r.end || !r.moved) return `nothing scrolled (${r.end ? `end of ${where === 'the page' ? 'the page' : `the ${where}`}` : `${where} did not move`})`;
  const extra = r.pageMoved ? `; the page behind moved ${Math.abs(r.pageMoved)} px too` : '';
  return `${where} scrolled ${Math.abs(r.moved)} px ${r.moved > 0 ? 'down' : 'up'} (${r.top}/${r.max}px${r.via === 'script' ? ', by script' : ''}${extra})`;
}
