// The page's interactive elements as the agent sees them (browser_read({elements: true})) and how an index from that
// list, an accessible name, or a row ("the ⋯ in the gpu-box row") becomes one exact element.
// The in-page code is written as plain functions here and sent with .toString(): `kit` (accessible name, role, state,
// visibility, context, a walk through open shadow roots and same-origin iframes) is shared by all of them.
//
// One row per element: `[12] button "Actions for gpu-box" @1213,143 · in: row "gpu-box 100.64.0.7"`.
// A field's value is shown, never a password's, a vault-filled field's (data-kriya-vault) or a card/one-time code's.

import { SCROLL_KIT, SCROLLERS } from './scroll.mjs';

/* eslint-disable no-undef */
// ---------------------------------------------------------------- in the page
function kit() {
  const SEL = 'a[href],button,input:not([type=hidden]),textarea,select,summary,label,[role=button],[role=link],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=checkbox],[role=radio],[role=switch],[role=option],[role=textbox],[role=searchbox],[role=combobox],[role=slider],[role=spinbutton],[role=treeitem],[onclick],[tabindex]:not([tabindex="-1"]),[contenteditable=""],[contenteditable=true],.xterm';
  const norm = (s) => String(s || '').replace(/[‘’“”]/g, "'").replace(/\s+/g, ' ').trim();
  const low = (s) => norm(s).toLowerCase();
  const W = innerWidth, H = innerHeight;

  /** Every element of the document, its open shadow roots and same-origin iframes: [el, ox, oy] (ox/oy: the frame's
   *  offset in the top viewport). Bounded by node and time budgets so huge SPAs (30k-50k+ nodes) never hang. */
  function walk(fn, { maxNodes = 12000, maxMs = 600 } = {}) {
    const deadline = performance.now() + maxMs;
    let count = 0, truncated = false;
    const visit = (root, ox, oy) => {
      if (truncated) return;
      const tw = (root.ownerDocument || root).createTreeWalker(root, 1);
      for (let n = tw.currentNode.nodeType === 1 ? tw.currentNode : tw.nextNode(); n; n = tw.nextNode()) {
        if (++count > maxNodes || ((count & 255) === 0 && performance.now() > deadline)) { truncated = true; return; }
        fn(n, ox, oy);
        if (n.shadowRoot) visit(n.shadowRoot, ox, oy);
        if (n.tagName === 'IFRAME' || n.tagName === 'FRAME') {
          let d = null;
          try { d = n.contentDocument; } catch {}
          if (d && d.body) { const r = n.getBoundingClientRect(); visit(d.body, ox + r.left + n.clientLeft, oy + r.top + n.clientTop); }
        }
        if (truncated) return;
      }
    };
    visit(document.body || document.documentElement, 0, 0);
    return { count, truncated };
  }

  const byId = (e, id) => (e.getRootNode().getElementById?.(id)) || e.ownerDocument.getElementById(id);
  const textOf = (e) => norm(e.innerText ?? e.textContent);
  const secret = (e) => e.type === 'password' || !!e.closest('[data-kriya-vault]') || /^(cc-number|cc-csc|one-time-code)$/.test(e.getAttribute('autocomplete') || '');

  function roleOf(e) {
    const r = (e.getAttribute('role') || '').trim().split(/\s+/)[0].toLowerCase();
    if (r && r !== 'presentation' && r !== 'none' && r !== 'generic') return r;
    const t = e.tagName;
    if (t === 'INPUT') {
      const ty = (e.type || 'text').toLowerCase();
      if (/^(button|submit|reset|image)$/.test(ty)) return 'button';
      if (ty === 'checkbox' || ty === 'radio') return ty;
      if (ty === 'range') return 'slider';
      if (ty === 'file') return 'file input';
      if (ty === 'search') return 'searchbox';
      if (/^(date|datetime-local|month|week|time)$/.test(ty)) return 'date field';
      return e.getAttribute('list') ? 'combobox' : 'textbox';
    }
    if (t === 'TEXTAREA' || e.isContentEditable || e.classList?.contains('xterm')) return 'textbox';
    if (t === 'SELECT') return 'select';
    if (t === 'BUTTON' || t === 'SUMMARY') return 'button';
    if (t === 'A') return 'link';
    if (t === 'LABEL') return 'label';
    if (t === 'IMG') return 'image';
    return 'clickable';
  }

  function nameOf(e) {
    const lb = e.getAttribute('aria-labelledby');
    if (lb) { const s = norm(lb.split(/\s+/).map((id) => { const x = byId(e, id); return x ? textOf(x) : ''; }).join(' ')); if (s) return s; }
    const al = norm(e.getAttribute('aria-label'));
    if (al) return al;
    if (e.classList?.contains('xterm')) {
      const helper = e.querySelector('.xterm-helper-textarea');
      return norm(helper?.getAttribute('aria-label')) || 'Terminal';
    }
    const t = e.tagName;
    if (t === 'INPUT' && /^(button|submit|reset)$/.test(e.type)) return norm(e.value) || (e.type === 'submit' ? 'Submit' : e.type === 'reset' ? 'Reset' : '');
    if (t === 'INPUT' && e.type === 'image') return norm(e.alt || e.value);
    if (t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT') {
      const l = e.labels ? norm([...e.labels].map((x) => {
        // the label's own words, without the text of the control inside it
        const c = x.cloneNode(true);
        c.querySelectorAll('input,select,textarea').forEach((n) => n.remove());
        return c.textContent;
      }).join(' ')) : '';
      return l || norm(e.placeholder) || norm(e.title) || norm(e.getAttribute('name')?.replace(/[_-]+/g, ' '));
    }
    if (t === 'IMG') return norm(e.alt || e.title);
    const tx = textOf(e);
    if (tx) return tx;
    const img = e.querySelector('img[alt]');
    if (img && norm(img.alt)) return norm(img.alt);
    const lab = e.querySelector('[aria-label]');
    if (lab && norm(lab.getAttribute('aria-label'))) return norm(lab.getAttribute('aria-label'));
    const st = e.querySelector('svg title');
    if (st && norm(st.textContent)) return norm(st.textContent);
    return norm(e.title || e.getAttribute('data-tooltip') || e.getAttribute('placeholder'));
  }

  function stateOf(e, focused) {
    const s = [];
    const ac = e.getAttribute('aria-checked');
    if ((e.type === 'checkbox' || e.type === 'radio') && e.tagName === 'INPUT') s.push(e.checked ? 'checked' : 'unchecked');
    else if (ac === 'true') s.push('checked');
    else if (ac === 'mixed') s.push('mixed');
    else if (ac === 'false') s.push('unchecked');
    if (e.getAttribute('aria-selected') === 'true' || (e.tagName === 'OPTION' && e.selected)) s.push('selected');
    if (e.getAttribute('aria-pressed') === 'true') s.push('pressed');
    const ex = e.getAttribute('aria-expanded');
    if (ex === 'true') s.push('expanded');
    else if (ex === 'false') s.push('collapsed');
    if (e.disabled || e.getAttribute('aria-disabled') === 'true') s.push('disabled');
    if (e === focused) s.push('focused');
    if (secret(e) && e.value) s.push('filled');
    return s;
  }

  function valueOf(e) {
    if (secret(e)) return null;
    if (e.tagName === 'SELECT') return norm(e.selectedOptions?.[0]?.text) || null;
    if (e.tagName === 'TEXTAREA' || (e.tagName === 'INPUT' && !/^(button|submit|reset|image|checkbox|radio|file|hidden)$/.test(e.type))) return e.value ? norm(e.value) : null;
    if (e.isContentEditable && e.getAttribute('aria-label')) return textOf(e) || null;
    return null;
  }

  /** The element's point that really is it (not covered by an overlay), viewport px of the top page, or null. */
  function pointOf(e, ox = 0, oy = 0) {
    const cs = getComputedStyle(e);
    if (cs.visibility === 'hidden' || cs.display === 'none' || cs.pointerEvents === 'none' && e.tagName !== 'LABEL') return null;
    for (let x = e; x; x = x.parentElement) if (+getComputedStyle(x).opacity === 0) return null;
    const r = e.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    const root = e.getRootNode();
    const local = (lx, ly) => {
      const hit = (root.elementFromPoint ? root : e.ownerDocument).elementFromPoint(lx, ly);
      return hit && (hit === e || e.contains(hit) || (hit.tagName === 'LABEL' && hit.control === e));
    };
    for (const [fx, fy] of [[0.5, 0.5], [0.25, 0.5], [0.75, 0.5], [0.5, 0.25], [0.5, 0.75]]) {
      const lx = r.left + r.width * fx, ly = r.top + r.height * fy;
      const gx = lx + ox, gy = ly + oy;
      if (gx < 0 || gy < 0 || gx >= W || gy >= H) continue;
      if (!local(lx, ly)) continue;
      if (ox || oy) { // in a frame: the frame itself must be what is at that point of the top page
        const top = document.elementFromPoint(gx, gy);
        if (!top || !/^I?FRAME$/.test(top.tagName)) continue;
      }
      return { x: gx, y: gy, box: [r.left + ox, r.top + oy, r.right + ox, r.bottom + oy] };
    }
    return null;
  }

  /** Where the element is: its dialog/menu, and its table row / list item / section (so identical icons in repeated
   *  rows can be told apart). */
  function contextOf(e, name) {
    const out = [];
    const titled = (x) => norm((x.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => (id && byId(x, id) ? textOf(byId(x, id)) : '')).join(' ')) || norm(x.getAttribute('aria-label')) || textOf(x.querySelector('h1,h2,h3,h4,h5,h6,legend,[role=heading]') || { innerText: '' });
    const dlg = e.closest('dialog,[role=dialog],[role=alertdialog]');
    if (dlg) out.push(`dialog "${titled(dlg).slice(0, 50)}"`);
    const menu = e.closest('[role=menu],[role=listbox],[role=menubar]');
    if (menu && menu !== e) out.push(menu.getAttribute('aria-label') ? `menu "${norm(menu.getAttribute('aria-label')).slice(0, 40)}"` : 'menu');
    const row = e.parentElement?.closest('tr,[role=row],li,[role=listitem],[role=article],article');
    if (row && row !== e) {
      let t = textOf(row);
      if (name && t.toLowerCase().startsWith(name.toLowerCase()) && t.length > name.length + 2) t = t.slice(name.length).trim();
      if (t) out.push(`${/^(TR)$/.test(row.tagName) || row.getAttribute('role') === 'row' ? 'row' : 'item'} "${t.slice(0, 60)}"`);
    }
    if (!row && !dlg) {
      const sec = e.closest('section,form,fieldset,nav,header,footer,aside,[role=region],[role=navigation],[role=toolbar],[role=tablist]');
      if (sec) { const t = titled(sec); const tag = sec.getAttribute('role') || sec.tagName.toLowerCase(); out.push(t ? `${tag} "${t.slice(0, 50)}"` : tag); }
    }
    if (e.ownerDocument !== document) out.push(`frame "${norm(e.ownerDocument.title || e.ownerDocument.location?.pathname || '').slice(0, 40)}"`);
    return out.slice(0, 2).join(' › ');
  }

  /** Deep document.activeElement (through shadow roots and frames). */
  function focusedEl() {
    let a = document.activeElement;
    for (let i = 0; i < 10 && a; i++) {
      if (a.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
      else if (/^I?FRAME$/.test(a.tagName)) { try { a = a.contentDocument?.activeElement || null; } catch { break; } } else break;
    }
    return a;
  }

  /** The visible interactive elements of the viewport: [{e, role, name, point, ox, oy}] in reading order. */
  function visible() {
    const VA = W * H, items = [], labels = [], seen = new Set();
    let below = 0;
    const w = walk((e, ox, oy) => {
      let hit = e.matches(SEL);
      if (!hit) {
        // A div/span with a click handler and the hand cursor (frameworks): the outermost one, not inside a control.
        const r = e.getBoundingClientRect();
        if (r.width < 4 || r.height < 4 || r.bottom + oy < 0 || r.top + oy > H || r.width * r.height > VA / 4) return;
        if (getComputedStyle(e).cursor !== 'pointer' || (e.parentElement && getComputedStyle(e.parentElement).cursor === 'pointer')) return;
        if (e.closest(SEL) || e.querySelector(SEL)) return;
        hit = true;
      }
      if (e.tagName === 'LABEL' && e.control) { labels.push([e, ox, oy]); return; } // its control is listed (or, hidden, the label is all there is: below)
      const r = e.getBoundingClientRect();
      if (r.top + oy >= H) { if (r.width && getComputedStyle(e).display !== 'none') below++; return; }
      if (r.bottom + oy <= 0 || r.right + ox <= 0 || r.left + ox >= W) return;
      const p = pointOf(e, ox, oy);
      if (!p) return;
      seen.add(e);
      items.push({ e, p, ox, oy });
    });
    // A label whose control is hidden (a styled checkbox): the label stands for it.
    for (const [e, ox, oy] of labels) {
      if (seen.has(e.control) || seen.has(e)) continue;
      const p = pointOf(e, ox, oy);
      if (p && p.y >= 0) { seen.add(e); items.push({ e, p, ox, oy, forControl: e.control }); }
    }
    // Drop a [tabindex]/[onclick] wrapper whose only job is to hold a listed control at the same place.
    const list = items.filter((it) => !(it.e.matches('[tabindex],[onclick]') && !it.e.matches('a,button,input,select,textarea,[role],.xterm') && items.some((o) => o !== it && it.e.contains(o.e))));
    list.sort((a, b) => Math.round(a.p.box[1] / 8) - Math.round(b.p.box[1] / 8) || a.p.box[0] - b.p.box[0]);
    return { list, below, truncated: w.truncated };
  }

  /** One element's row data. */
  function describe(it, focused) {
    const e = it.forControl || it.e;
    const role = roleOf(e);
    const name = (it.forControl ? norm(it.e.textContent) : nameOf(e)).slice(0, 80);
    return { role, name, state: stateOf(e, focused), value: valueOf(e), x: Math.round(it.p.x), y: Math.round(it.p.y), box: it.p.box.map(Math.round), ctx: contextOf(e, name) };
  }

  return { SEL, norm, low, walk, roleOf, nameOf, stateOf, valueOf, pointOf, contextOf, focusedEl, visible, describe, secret, W, H };
}

/** The element list: stores the elements on window.__kriyaEls (the page's own handle for "click [n]") under a fresh
 *  generation id, returns the rows. */
function pageElements(o, K) {
  const { list, below, truncated } = K.visible();
  const focused = K.focusedEl();
  const max = o.max || 150;
  const shown = list.slice(0, max);
  const gen = Math.random().toString(36).slice(2, 10);
  window.__kriyaEls = { gen, els: shown.map((it) => it.forControl ? it.e : it.e), url: location.href };
  return { gen, rows: shown.map((it) => K.describe(it, focused)), more: list.length - shown.length, below, truncated, url: location.href };
}

/** Resolve [n] of list `gen`: the same element, still with the same role and name, still visible. */
function pageResolve(o, K) {
  const s = window.__kriyaEls;
  if (!s || s.gen !== o.gen) return { stale: 'the page changed since the element list (reloaded or navigated)' };
  const e = s.els[o.n - 1];
  if (!e) return { stale: `there is no [${o.n}] in the last element list` };
  if (!e.isConnected) return { stale: `[${o.n}] (${o.role} "${o.name}") is gone from the page` };
  const ctl = e.tagName === 'LABEL' && e.control && !K.pointOf(e.control) ? e.control : null;
  const role = K.roleOf(ctl || e), name = (ctl ? K.norm(e.textContent) : K.nameOf(e)).slice(0, 80);
  if (role !== o.role || name !== o.name) return { stale: `[${o.n}] is now ${role} "${name.slice(0, 50)}", not ${o.role} "${o.name.slice(0, 50)}"` };
  // its frame's offset in the top page
  let ox = 0, oy = 0;
  for (let w = e.ownerDocument.defaultView; w && w !== window && w.frameElement; w = w.parent) { const fr = w.frameElement.getBoundingClientRect(); ox += fr.left + w.frameElement.clientLeft; oy += fr.top + w.frameElement.clientTop; }
  const p = K.pointOf(e, ox, oy);
  if (!p) return { stale: `[${o.n}] (${o.role} "${o.name.slice(0, 50)}") is no longer visible (scrolled away or covered)` };
  return { x: p.x, y: p.y, box: p.box, under: `${role}${name ? ` "${name.slice(0, 50)}"` : ''}` };
}

/** DOM-first matching. o = {quoted, bare, row, inner, kinds, exactOnly}:
 *  - exact: elements whose accessible name equals `quoted` (or the bare description), case and spaces ignored;
 *    a field's VALUE never counts as its name;
 *  - row: the visible row (tr, role=row, li, …) whose text contains `row`, then the element inside it that `inner`
 *    describes (an icon-only "⋯" button when it says dots/more/actions). Returns {rowBox} when the row is there but
 *    nothing in it fits (a vision pass can crop to it). */
function pageMatch(o, K) {
  const kindOk = (role) => {
    if (!o.kinds.length) return true;
    const k = { button: /^(button|clickable|switch|menuitem|tab)$/, link: /^(link|clickable)$/, input: /^(textbox|searchbox|combobox|date field)$/, checkbox: /^(checkbox|radio|switch|menuitemcheckbox)$/, select: /^(select|combobox|listbox)$/, tab: /^tab$/, menu: /^(menuitem|option|menuitemcheckbox|menuitemradio)$/, icon: /^(button|link|clickable)$/, img: /^(image|link|button)$/ };
    return o.kinds.some((x) => (k[x] || /./).test(role));
  };
  const out = (e, p, how) => ({ x: p.x, y: p.y, box: p.box, kind: K.roleOf(e), under: `${K.roleOf(e)}${K.nameOf(e) ? ` "${K.nameOf(e).slice(0, 50)}"` : ''}`, inView: true, exact: true, how });
  if (o.row) {
    const key = K.low(o.row);
    let best = null;
    K.walk((e, ox, oy) => {
      if (!e.matches('tr,[role=row],li,[role=listitem],[role=article],article,[role=gridcell],[role=treeitem]')) return;
      const t = K.low(e.innerText);
      if (!t.includes(key)) return;
      const r = e.getBoundingClientRect();
      if (r.bottom + oy <= 0 || r.top + oy >= K.H || r.height < 2) return;
      // word-bounded beats inside a longer word ("row-5" vs "row-50"); the smallest row wins
      const exactCell = [...e.querySelectorAll('td,th,[role=cell],[role=gridcell],a,span,div')].some((c) => K.low(c.innerText) === key);
      const bounded = new RegExp(`(^|[^\\p{L}\\p{N}_-])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}_-])`, 'u').test(t);
      const s = (exactCell ? 4 : 0) + (bounded ? 2 : 0) - t.length / 10000;
      if (!best || s > best.s) best = { e, s, ox, oy, r };
    });
    if (!best) return { noRow: true };
    const row = best.e;
    const rowBox = [best.r.left + best.ox, best.r.top + best.oy, best.r.right + best.ox, best.r.bottom + best.oy];
    const inner = K.low(o.inner || '');
    const quoted = o.innerQuoted ? K.low(o.innerQuoted) : null;
    const dots = /[⋯…⋮]|\.\.\.|\b(dots?|three[- ]dots|kebab|ellipsis|more|overflow|actions?|options?|menu)\b/.test(inner);
    const words = inner.replace(/[⋯…⋮]|\.\.\./g, ' ').split(/[^\p{L}\p{N}@#+-]+/u).filter((w) => w && !/^(the|a|an|button|icon|link|three|dots?|three-dots|kebab|ellipsis|more|overflow|menu|in|on|of|for|row|btn)$/.test(w));
    const cands = [];
    K.walk((e, ox, oy) => {
      if (!row.contains(e) || e === row || !e.matches(K.SEL)) return;
      const p = K.pointOf(e, ox, oy);
      if (!p) return;
      const name = K.low(K.nameOf(e)), role = K.roleOf(e), text = K.low(e.innerText);
      let s = 0, evidence = false;
      if (quoted) { const q = name === quoted ? 200 : name.includes(quoted) ? 60 : 0; s += q; evidence ||= q > 0; }
      if (dots && (/[⋯…⋮]|\.\.\.|\b(more|actions?|options?|menu|overflow)\b/.test(name) || e.getAttribute('aria-haspopup'))) { s += 60; evidence = true; }
      const iconOnly = !text && /^(button|link|clickable)$/.test(role);
      if (iconOnly) s += dots ? 30 : 10;
      for (const w of words) if (name.split(/[^\p{L}\p{N}@#+-]+/u).includes(w)) { s += 40 / words.length; evidence = true; }
      // nothing said but "the button"/"the icon": an icon-only control will do; else the words must fit
      if (!evidence && !(iconOnly && (dots || (!words.length && !quoted)))) return;
      if (kindOk(role)) s += 15;
      if (name === key) s -= 25; // the row's own name link is not "the ⋯ in that row"
      cands.push({ e, p, s });
    });
    cands.sort((a, b) => b.s - a.s);
    const c = cands[0];
    if (!c || c.s < 20) return { rowBox, none: true };
    return out(c.e, c.p, 'row');
  }
  const names = [o.quoted, o.bare].filter(Boolean).map(K.low);
  if (!names.length) return null;
  const hits = [];
  K.walk((e, ox, oy) => {
    if (!e.matches(K.SEL) && !e.matches('img[alt],svg[aria-label]')) return;
    const name = K.low(K.nameOf(e));
    if (!name) return;
    const i = names.indexOf(name);
    if (i < 0) return;
    const p = K.pointOf(e, ox, oy);
    if (!p) return;
    hits.push({ e, p, s: (i === 0 ? 2 : 1) + (kindOk(K.roleOf(e)) ? 4 : 0) });
  });
  hits.sort((a, b) => b.s - a.s);
  if (!hits.length) return null;
  // several identical names with the same score: ambiguous (repeated rows) unless a kind decides
  if (o.exactOnly && hits.length > 1 && hits[1].s === hits[0].s) return { ambiguous: hits.length };
  return out(hits[0].e, hits[0].p, 'name');
}

/** What a click changed: a snapshot before, compared after. Counts DOM mutations from the first snapshot on. */
function pageSnap(o, K) {
  if (!window.__kriyaMut) {
    window.__kriyaMut = { n: 0 };
    try { new MutationObserver((l) => { window.__kriyaMut.n += l.length; }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true }); } catch {}
  }
  const vis = (sel) => [...document.querySelectorAll(sel)].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== 'hidden'; }).length;
  const f = K.focusedEl();
  const at = o && o.x != null ? document.elementFromPoint(o.x, o.y)?.closest('[aria-expanded],[aria-checked],[aria-pressed],input[type=checkbox],input[type=radio]') : null;
  return {
    url: location.href,
    mut: window.__kriyaMut.n,
    focus: f && f !== document.body ? `${K.roleOf(f)}${K.nameOf(f) ? ` "${K.nameOf(f).slice(0, 40)}"` : ''}` : '',
    editable: !!f && (f.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(f.tagName)),
    dialogs: vis('dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true]'),
    menus: vis('[role=menu],[role=listbox],[role=tooltip]'),
    state: at ? `${at.getAttribute('aria-expanded') ?? ''}|${at.checked ?? at.getAttribute('aria-checked') ?? ''}|${at.getAttribute('aria-pressed') ?? ''}` : '',
    scroll: Math.round(scrollY),
  };
}

/** Is the target a large container rather than the control the instruction names? {container, why}. */
function pageContainer(o, K) {
  const VA = K.W * K.H;
  const area = o.box ? Math.max(0, (o.box[2] - o.box[0]) * (o.box[3] - o.box[1])) / VA : 0;
  const el = document.elementFromPoint(o.x, o.y);
  if (!el) return { container: false };
  const ctl = el.closest('a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=menuitem],[role=tab],[role=checkbox],[role=switch],[role=option]');
  const host = ctl || el;
  const r = host.getBoundingClientRect();
  const hostArea = (r.width * r.height) / VA;
  const inside = host.querySelectorAll(K.SEL).length;
  const tag = host.tagName.toLowerCase() + (host.id ? `#${host.id}` : '');
  if (area > 0.4) return { container: true, why: `a box of ${Math.round(area * 100)}% of the screen (${tag} there)` };
  if (!ctl && /^(MAIN|SECTION|DIV|BODY|HTML|ARTICLE|ASIDE|FORM|TABLE|TBODY|UL|OL|NAV|HEADER|FOOTER|IFRAME)$/.test(el.tagName) && inside >= 5)
    return { container: true, why: `${tag}, ${inside} controls inside` };
  if (!ctl && hostArea > 0.4) return { container: true, why: `${tag}, ${Math.round(hostArea * 100)}% of the screen` };
  if (ctl && inside >= 5 && hostArea > 0.15) return { container: true, why: `${tag}, ${inside} controls inside` };
  return { container: false };
}
/** The web-browser tool's list adds the scroll containers on screen after the controls (an open drawer, a modal's
 *  list, an overflow panel), so the agent can name them: "scroll down inside [14]" (lib/scroll.mjs). Kept apart from
 *  pageElements, whose code Kriya Host also runs on the desk (host/assets/desk_web.json). */
function addScrollers(r, SK, scrollers) {
  const s = window.__kriyaEls;
  if (!s || s.gen !== r.gen) return r;
  let list = [];
  try { list = scrollers({}, SK()).slice(0, 12); } catch {}
  s.scrolls = r.rows.length;
  for (const c of list) {
    s.els.push(c.e);
    r.rows.push({ role: `${c.kind} (scrolls)`, name: String(c.name || '').replace(/\s+/g, ' ').trim().slice(0, 80), state: [`at ${c.top}/${c.max}px`], value: null, x: c.x, y: c.y, box: c.box, ctx: '' });
  }
  return r;
}
/** [n] of such a list: a scroll container resolves to its centre; anything else as JS_RESOLVE. */
function resolveScroller(o, base) {
  const s = window.__kriyaEls;
  if (!s || s.gen !== o.gen || s.scrolls == null || o.n <= s.scrolls) return base(o);
  const e = s.els[o.n - 1];
  if (!e) return { stale: `there is no [${o.n}] in the last element list` };
  if (!e.isConnected) return { stale: `[${o.n}] (${o.role}) is gone from the page` };
  const r = e.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return { stale: `[${o.n}] (${o.role}) is no longer visible` };
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, box: [r.left, r.top, r.right, r.bottom], under: `${o.role}${o.name ? ` "${o.name.slice(0, 50)}"` : ''}`, scrolls: true };
}
/* eslint-enable no-undef */

const wrap = (fn) => `((o) => (${fn.toString()})(o, (${kit.toString()})()))`;
export const JS_ELEMENTS = wrap(pageElements);
export const JS_RESOLVE = wrap(pageResolve);
export const JS_MATCH = wrap(pageMatch);
export const JS_SNAP = wrap(pageSnap);
export const JS_CONTAINER = wrap(pageContainer);
/** The web-browser tool's element list and [n]: with the scroll containers ("list (scrolls)"). */
export const JS_ELEMENTS_SCROLLS = `((o) => (${addScrollers.toString()})((${JS_ELEMENTS})(o), ${SCROLL_KIT.toString()}, ${SCROLLERS.toString()}))`;
export const JS_RESOLVE_SCROLLS = `((o) => (${resolveScroller.toString()})(o, ${JS_RESOLVE}))`;

// ---------------------------------------------------------------- in node
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** The element list as text rows: `[12] button "Actions for gpu-box" @1213,143 · in: row "gpu-box 100.64.0.7"`. */
export function formatElements(r) {
  if (!r.rows.length) return '(no visible interactive elements in the viewport: scroll, or browser_screenshot for canvases and images)';
  const lines = r.rows.map((x, i) => {
    let s = `[${i + 1}] ${x.role}${x.name ? ` "${clip(x.name, 70)}"` : ''}`;
    if (x.state.length) s += ` (${x.state.join(', ')})`;
    if (x.value != null) s += ` = "${clip(x.value, 40)}"`;
    s += ` @${x.x},${x.y}`;
    if (x.ctx) s += ` · in: ${x.ctx}`;
    return s;
  });
  if (r.more > 0) lines.push(`… ${r.more} more on screen not listed`);
  if (r.below > 0) lines.push(`… ${r.below} more below: scroll for more`);
  if (r.truncated) lines.push('… partial list (large page)');
  return lines.join('\n');
}

/** "[12]", "element [12]", "#12", "the element 12" → 12; else null. */
export function indexOf(target) {
  const m = String(target ?? '').trim().match(/^(?:the\s+)?(?:element\s+|item\s+|number\s+)?(?:\[(\d{1,4})\]|#(\d{1,4}))$/i) || String(target ?? '').trim().match(/^(?:the\s+)?element\s+(\d{1,4})$/i);
  return m ? Number(m[1] ?? m[2]) : null;
}

const KINDS = { button: 'button', btn: 'button', link: 'link', hyperlink: 'link', box: 'input', field: 'input', input: 'input', textbox: 'input', textarea: 'input', searchbox: 'input',
  checkbox: 'checkbox', radio: 'checkbox', tab: 'tab', menu: 'menu', 'menuitem': 'menu', dropdown: 'select', select: 'select', icon: 'icon', toggle: 'button', switch: 'button', image: 'img' };
const Q = /["'‘’“”](.+?)["'‘’“”]/;

/** A target description, taken apart for DOM-first matching: {quoted, bare, row, inner, innerQuoted, kinds}. */
export function parseTarget(desc) {
  const d = String(desc ?? '').trim().replace(/\s+/g, ' ');
  const res = { quoted: null, bare: null, row: null, inner: null, innerQuoted: null, kinds: [] };
  // "the ⋯ button in the gpu-box row", "the delete button in the row for gpu-box", "… in the row containing 'x'"
  let m = d.match(/^(.+?)\s+(?:in|on|of|inside|within|from)\s+(?:the\s+)?(?:table\s+)?(?:row|line|entry|item|list item)\s+(?:for|of|with|containing|named|labell?ed|called|that (?:says|contains|has)|matching)\s+(.+)$/i)
    || d.match(/^(.+?)\s+(?:in|on|of|inside|within|from)\s+(?:the\s+)?(.+?)\s+(?:row|line|entry|list item)$/i);
  if (m && !/^(first|second|third|last|top|bottom|next|previous|this|that|same|header|selected)$/i.test(m[2].trim())) {
    res.row = m[2].trim().replace(/^["'‘’“”](.*)["'‘’“”]$/, '$1');
    res.inner = m[1].trim();
    res.innerQuoted = (res.inner.match(Q) || [])[1] || null;
  }
  const head = res.row ? res.inner : d;
  res.quoted = (head.match(Q) || [])[1] || null;
  if (!res.quoted && !res.row) {
    const n = head.match(/\b(?:named|labell?ed|called|titled|that says|saying|with (?:the )?(?:text|label|name))\s+(.+)$/i);
    if (n) res.quoted = n[1].trim();
  }
  const words = head.toLowerCase().replace(Q, ' ').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  res.kinds = [...new Set(words.map((w) => KINDS[w]).filter(Boolean))];
  if (!res.row) {
    // "the Open settings button" → "open settings": an exact name when nothing else is said
    const bare = head.replace(Q, '').replace(/^(?:on\s+)?(?:the|a|an)\s+/i, '').replace(/\s+(?:button|btn|link|field|box|input|textbox|checkbox|tab|icon|menu item|option|toggle|switch|dropdown)$/i, '').trim();
    if (bare && bare.length <= 80 && !/\b(at|near|top|bottom|left|right|corner|first|second|third|last|blue|red|green|big|small)\b/i.test(bare)) res.bare = bare;
    if (res.quoted && res.bare && res.bare.toLowerCase() === res.quoted.toLowerCase()) res.bare = null;
  }
  return res;
}

/** Does the description name a small control (so a container-sized target is wrong)? */
export const namesControl = (desc) => /\b(button|btn|icon|link|checkbox|radio|tab|toggle|switch|dots|three[- ]dots|kebab|ellipsis|menu ?item|arrow|chevron)\b|[⋯…⋮]/i.test(String(desc ?? ''));

/** One phrase for what a click changed (before/after snapshots), e.g. "menu opened", "nothing changed". */
export function changePhrase(a, b) {
  if (!a || !b) return '';
  if (a.url !== b.url) return 'page changed (new URL)';
  const out = [];
  if (b.dialogs > a.dialogs) out.push('dialog opened');
  else if (b.dialogs < a.dialogs) out.push('dialog closed');
  if (b.menus > a.menus) out.push('menu opened');
  else if (b.menus < a.menus) out.push('menu closed');
  if (a.state && b.state && a.state !== b.state) {
    const [ea, ca] = a.state.split('|'), [eb, cb] = b.state.split('|');
    if (ea !== eb) out.push(eb === 'true' ? 'expanded' : 'collapsed');
    else if (ca !== cb) out.push(cb === 'true' ? 'checked' : 'unchecked');
    else out.push('pressed state changed');
  }
  if (!out.length && b.focus !== a.focus && b.editable) out.push(`focused ${b.focus}`);
  if (!out.length && b.mut > a.mut) out.push(`page changed (${b.mut - a.mut} DOM change${b.mut - a.mut > 1 ? 's' : ''})`);
  if (!out.length && b.scroll !== a.scroll) out.push('scrolled');
  // focus moving to the clicked button itself is not a change
  return out.length ? out.join(', ') : 'nothing changed';
}
