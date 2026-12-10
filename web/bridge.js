// upa bridge for canvas pages and tool apps. Loaded as /_upa/bridge.js (injected into HTML pages automatically).
//
//   UPA.onState((state, item) => render(state))   called on load and whenever the state changes
//   UPA.setState({ device: 'mobile' })             merge into the item's state (the assistant can read it)
//   UPA.send('Make the logo bigger', { data, image })   a message to the assistant from this page
//   UPA.decide('approve' | 'changes', comment)     ask the user to decide the item's pending approval (the panel confirms)
//   UPA.fileUrl('/abs/path.png')                   a URL the browser can load for a local file
//   UPA.url('/files?path=…')                       a root-relative URL of this server, as this page may load it
//   UPA.panelUrl('/dl/…')                          an absolute URL on the control panel's own origin (stable file links)
//
// The page runs in its own, opaque origin (server/canvasorigin.ts): it can't reach the panel, and has no cookie. What
// it may load and call goes under its canvas token, /_c/<token>/…: the panel hands it over (in the frame's URL and by
// postMessage). The bridge puts root-relative URLs (/files?…, /api/…) under it: fetch, XHR, EventSource, window.open,
// and src/href attributes. localStorage is kept by the server for this item (an opaque origin has none).
//
// Point & say (the panel's review overlay, web/review.js) asks the page, over postMessage from the panel window only:
//   {upa:'probe', id, points:[{x, y, box?}]}  → {upa:'probe:result', id, results:[{el, inside}], viewport}
//                                               what is under each pin (tag, id, classes, short CSS path, text, box)
//   {upa:'snapshot', id}                      → {upa:'snapshot:result', id, html, path, viewport}
//                                               the DOM as shown now, for the server's screenshot
//   {upa:'scroll', id, dx, dy}                → {upa:'scroll:result', id, viewport}   (wheel over the overlay)
//   {upa:'scroll', id, page: 1 | -1, frac?}   → {upa:'scroll:result', id, end, viewport}   a page (or frac of one) down / up (the clicker
//                                               in review mode, cross-origin pages); end: already at the bottom / top
//   {upa:'scroll', px}                        → no reply: px down (or up) in the page's own scroller, at once (the gamepad's
//                                               analog sticks, ~60 a second: web/gamepad.js)
//   {upa:'locate', id, paths:[css…]}          → {upa:'locate:result', id, rects}      where a past review's elements are now
(() => {
  if (window.UPA) return;
  const q = new URLSearchParams(location.search);
  const tokenIn = location.pathname.match(/^\/_c\/([\w-]{32})(?=\/)/);
  let token = tokenIn ? tokenIn[1] : null;
  /** This page's path without its token (/canvas/<id>/v1/index.html). */
  const pagePath = tokenIn ? location.pathname.slice(tokenIn[0].length) : location.pathname;
  const itemId = q.get('item') || (pagePath.match(/^\/canvas\/([\w-]+)\//) || [])[1] || null;
  const embedded = window.parent !== window;

  // ---- the canvas origin: root-relative URLs under the token ----
  const SERVER = new URL(location.href).origin; // this server (the page's own origin is "null")
  let panelOrigin = null; // the control panel framing this page (from its canvas-token message)
  const withToken = (u) => {
    if (!token || typeof u !== 'string') return u;
    if (u.startsWith('/') && !u.startsWith('//')) return u.startsWith('/_c/') ? u : `/_c/${token}${u}`;
    if (/^https?:/i.test(u)) {
      try {
        const x = new URL(u);
        if (x.origin === SERVER && !x.pathname.startsWith('/_c/')) return `${SERVER}/_c/${token}${x.pathname}${x.search}${x.hash}`;
      } catch {}
    }
    return u;
  };
  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    if (input instanceof Request) {
      const u = withToken(input.url);
      return nativeFetch(u === input.url ? input : new Request(u, input), init);
    }
    return nativeFetch(input instanceof URL ? withToken(input.href) : withToken(input), init);
  };
  const xhrOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u, ...rest) {
    return xhrOpen.call(this, m, withToken(u), ...rest);
  };
  if (window.EventSource) {
    const ES = window.EventSource;
    window.EventSource = function (u, o) {
      return new ES(withToken(u), o);
    };
    window.EventSource.prototype = ES.prototype;
  }
  const nativeOpen = window.open;
  window.open = (u, ...rest) => nativeOpen.call(window, withToken(u), ...rest);
  const ATTR = ['src', 'href', 'action', 'poster', 'data'];
  const fix = (el) => {
    if (!token || el.nodeType !== 1) return;
    for (const a of ATTR) {
      const v = el.getAttribute(a);
      if (v && v !== withToken(v)) el.setAttribute(a, withToken(v));
    }
  };
  if (token) {
    new MutationObserver((list) => {
      for (const r of list) {
        if (r.type === 'attributes') fix(r.target);
        else for (const n of r.addedNodes) if (n.nodeType === 1) (fix(n), n.querySelectorAll && n.querySelectorAll('[src],[href],[action],[poster],[data]').forEach(fix));
      }
    }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ATTR });
    // Keep the token alive while the page is open (it expires half an hour after its last use).
    setInterval(() => nativeFetch(`/_c/${token}/_upa/ping`).catch(() => {}), 5 * 60_000);
  }

  // ---- storage: an opaque origin has no localStorage; this item's is kept by the server ----
  function storage(load, save) {
    const m = new Map(Object.entries(load()));
    let t = null;
    const changed = () => save && (clearTimeout(t), (t = setTimeout(() => save(Object.fromEntries(m)), 300)));
    const api = {
      get length() {
        return m.size;
      },
      key: (i) => [...m.keys()][i] ?? null,
      getItem: (k) => (m.has(String(k)) ? m.get(String(k)) : null),
      setItem: (k, v) => (m.set(String(k), String(v)), changed()),
      removeItem: (k) => (m.delete(String(k)), changed()),
      clear: () => (m.clear(), changed()),
    };
    return new Proxy(api, {
      get: (o, k) => (k in o ? o[k] : typeof k === 'string' && m.has(k) ? m.get(k) : undefined),
      set: (o, k, v) => (k in o ? false : (api.setItem(k, v), true)),
      deleteProperty: (o, k) => (api.removeItem(k), true),
      has: (o, k) => k in o || m.has(k),
      ownKeys: () => [...m.keys()],
      getOwnPropertyDescriptor: (o, k) => (m.has(k) ? { value: m.get(k), enumerable: true, configurable: true, writable: true } : undefined),
    });
  }
  const usable = (k) => {
    try {
      return !!window[k];
    } catch {
      return false;
    }
  };
  if (!usable('localStorage')) {
    const load = () => {
      if (!token) return {};
      try {
        const x = new XMLHttpRequest();
        xhrOpen.call(x, 'GET', `/_c/${token}/_upa/storage`, false); // before the page's own scripts read it
        x.send();
        return x.status === 200 ? JSON.parse(x.responseText) : {};
      } catch {
        return {};
      }
    };
    const save = (all) => token && nativeFetch(`/_c/${token}/_upa/storage`, { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: JSON.stringify(all), keepalive: true }).catch(() => {});
    try {
      Object.defineProperty(window, 'localStorage', { value: storage(load, save), configurable: true });
    } catch {}
  }
  if (!usable('sessionStorage')) {
    try {
      Object.defineProperty(window, 'sessionStorage', { value: storage(() => ({})), configurable: true });
    } catch {}
  }

  // Input in the page counts as activity for the panel (it takes the focus back after a while without any).
  let lastActive = 0;
  const active = () => {
    if (!embedded || Date.now() - lastActive < 10_000) return;
    lastActive = Date.now();
    window.parent.postMessage({ upa: 'activity' }, '*');
  };
  for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart']) addEventListener(ev, active, { capture: true, passive: true });

  // ---- the clicker: with the focus in this page, the panel's clicker keys go to the panel (web/canvaskeys.js) ----
  // Only the keys the panel said it takes ({upa:'clicker-keys'} from the window this page is shown in): until it has,
  // or opened on its own, every key stays this page's. Real presses only, without Ctrl / Alt / Meta, no auto-repeats.
  // In a text box (input, textarea, select, contenteditable) only non-text keys go (PageUp / PageDown, F5, volume …):
  // letters, ".", Tab, Enter, Esc and Space keep typing. Enter on a focused button, link or control activates it, as
  // it would, unless it follows a handed-over Tab (the USB clicker's double press is Tab then Enter). A handed-over
  // key's default (PageDown scrolling this page) is prevented; the page's own listeners still see it.
  let clickerKeys = null; // Set of keys (letters lowercased) the panel takes, or null
  // The panel's keyboard shortcuts with Ctrl / Alt / Meta (web/shortcuts.js: Ctrl + ← / →, Alt + R): [{key, ctrl, alt,
  // shift, meta}]. Handed over as they are pressed (with their modifiers), never from a text box (there Ctrl + ←
  // moves by a word), no release.
  let combos = [];
  let anywhere = new Set(); // keys handed over from a text box too: Esc while the panel records a voice message
  const comboHit = (e) => combos.some((c) => !!c.ctrl === e.ctrlKey && !!c.alt === e.altKey && !!c.meta === e.metaKey && !!c.shift === e.shiftKey &&
    (e.key.toLowerCase() === c.key.toLowerCase() || (c.key.length === 1 && (e.code === 'Key' + c.key.toUpperCase() || e.code === 'Digit' + c.key))));
  let lastTab = 0;
  const handed = new Set(); // keys whose press went to the panel: their release goes too
  const SHARED = new Set(['Tab', 'Enter', 'Escape', ' ']);
  const focused = () => {
    let a = document.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
    return a;
  };
  const typing = (a) => !!a && (a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable || (a.tagName === 'INPUT' && !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file', 'image'].includes(a.type)));
  const keyCaptured = (a) => {
    for (let cur = a; cur;) {
      if (typeof cur.closest === 'function' && cur.closest('[data-kriya-keys="capture"], .xterm')) return true;
      const root = typeof cur.getRootNode === 'function' ? cur.getRootNode() : null;
      cur = root && root.host ? root.host : null;
    }
    return false;
  };
  const control = (a) => !!a && (/^(BUTTON|INPUT|SUMMARY|AUDIO|VIDEO)$/.test(a.tagName) || (a.tagName === 'A' && a.hasAttribute('href')) || /^(button|link|menuitem|menuitemcheckbox|menuitemradio|tab|checkbox|radio|option|switch|treeitem)$/.test(a.getAttribute('role') || ''));
  function clickerKey(e) {
    if (!e.isTrusted || !e.key) return;
    if (e.type === 'keydown' && (keyCaptured(e.target) || keyCaptured(focused()))) {
      if (e.key === 'Escape' && e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        if (!e.repeat) window.parent.postMessage({ upa: 'keys-exit' }, '*');
      }
      return;
    }
    if ((e.ctrlKey || e.altKey || e.metaKey) && e.type === 'keydown') {
      if (e.isComposing || !comboHit(e) || typing(focused())) return;
      e.preventDefault();
      if (!e.repeat) window.parent.postMessage({ upa: 'clicker-key', key: e.key, code: e.code, up: false, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey }, '*');
      return;
    }
    if (!clickerKeys) return;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const up = e.type === 'keyup';
    if (up) {
      if (!handed.delete(k)) return;
    } else {
      if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing || !clickerKeys.has(k)) return;
      const a = focused();
      if ((k.length === 1 || SHARED.has(k)) && typing(a) && !anywhere.has(k)) return;
      if (k === 'Enter' && control(a) && Date.now() - lastTab > 450) return;
      if (k === 'Tab') lastTab = Date.now();
      handed.add(k);
    }
    e.preventDefault();
    if (e.repeat) return;
    window.parent.postMessage({ upa: 'clicker-key', key: e.key, code: e.code, up, shiftKey: e.shiftKey }, '*');
  }
  if (embedded) {
    addEventListener('keydown', clickerKey, true);
    addEventListener('keyup', clickerKey, true);
    addEventListener('message', (e) => {
      const d = e.data;
      if (e.source !== window.parent || !d || d.upa !== 'clicker-keys' || !Array.isArray(d.keys)) return;
      const keys = d.keys.filter((k) => typeof k === 'string' && k && k.length <= 30).slice(0, 40);
      clickerKeys = keys.length ? new Set(keys.map((k) => (k.length === 1 ? k.toLowerCase() : k))) : null;
      anywhere = new Set((Array.isArray(d.anywhere) ? d.anywhere : []).filter((k) => k === 'Escape'));
      combos = (Array.isArray(d.combos) ? d.combos : []).filter((c) => c && typeof c.key === 'string' && c.key && c.key.length <= 24 && (c.ctrl === true || c.alt === true || c.meta === true)).slice(0, 20);
    });
    window.parent.postMessage({ upa: 'clicker-hello' }, '*');
  }
  const listeners = [];
  let state = null;
  let item = null;

  const emit = () => {
    for (const f of listeners) {
      try {
        f(state, item);
      } catch (e) {
        console.error('UPA.onState listener failed', e);
      }
    }
  };

  async function call(path, body) {
    const r = await nativeFetch(withToken(path), { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  }

  // The state also comes pushed (from the panel, the item's event stream) and from setState: an answer asked for
  // before one of those is older than it, however late it arrives, and must not take the state back. Nor does an
  // earlier ask's answer replace a later one's.
  let asks = 0;
  let pushes = 0;
  async function load() {
    if (!itemId) return;
    const ask = ++asks;
    const push = pushes;
    const j = await call(`/api/canvas/${itemId}`);
    if (ask !== asks) return;
    item = j;
    if (push === pushes) state = j.state || {};
    emit();
  }

  // ---- Point & say ----

  const viewport = () => ({
    w: innerWidth,
    h: innerHeight,
    sx: Math.round(scrollX),
    sy: Math.round(scrollY),
    dpr: devicePixelRatio || 1,
    dark: matchMedia('(prefers-color-scheme: dark)').matches,
  });
  const ATTRS = ['role', 'aria-label', 'href', 'src', 'alt', 'title', 'name', 'type', 'placeholder'];
  function cssPath(el) {
    const parts = [];
    while (el && el.nodeType === 1 && parts.length < 5) {
      if (el.id) {
        parts.unshift(`#${CSS.escape(el.id)}`);
        break;
      }
      let s = el.tagName.toLowerCase();
      const cls = [...el.classList].filter((c) => /^[A-Za-z_-][\w-]*$/.test(c)).slice(0, 2);
      if (cls.length) s += cls.map((c) => `.${c}`).join('');
      const p = el.parentElement;
      if (p) {
        const same = [...p.children].filter((x) => x.tagName === el.tagName);
        if (same.length > 1) s += `:nth-of-type(${same.indexOf(el) + 1})`;
      }
      parts.unshift(s);
      if (el === document.body) break;
      el = p;
    }
    return parts.join(' > ');
  }
  function describe(el) {
    if (!el || el.nodeType !== 1) return null;
    const r = el.getBoundingClientRect();
    const attrs = {};
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (v) attrs[a] = v.slice(0, 160);
    }
    if ('value' in el && typeof el.value === 'string' && el.value && el.type !== 'password') attrs.value = el.value.slice(0, 80);
    return {
      tag: el.tagName.toLowerCase(),
      id: el.id || null,
      classes: [...el.classList].slice(0, 4),
      path: cssPath(el),
      text: (el.innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 140),
      rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
      attrs,
    };
  }
  /** A pin: the element under it. A box: the smallest element around it, and the top-level elements inside it. */
  function probe(p) {
    if (!p.box) return { el: describe(document.elementFromPoint(p.x, p.y)), inside: [] };
    const b = p.box;
    const fits = (r) => r.left >= b.x - 2 && r.top >= b.y - 2 && r.right <= b.x + b.w + 2 && r.bottom <= b.y + b.h + 2;
    let el = document.elementFromPoint(b.x + b.w / 2, b.y + b.h / 2);
    while (el && el.parentElement && el !== document.body) {
      const r = el.getBoundingClientRect();
      if (r.left <= b.x + 4 && r.top <= b.y + 4 && r.right >= b.x + b.w - 4 && r.bottom >= b.y + b.h - 4) break;
      el = el.parentElement;
    }
    const all = [...document.body.querySelectorAll('*')].slice(0, 4000).filter((x) => {
      const r = x.getBoundingClientRect();
      return r.width * r.height > 64 && fits(r) && getComputedStyle(x).visibility !== 'hidden';
    });
    const inside = all.filter((x) => !all.some((y) => y !== x && y.contains(x))).slice(0, 8).map(describe);
    return { el: describe(el), inside };
  }
  /** The DOM as shown now, for the server's headless render: no scripts, canvases as images, form values kept. */
  function snapshot() {
    const live = [...document.documentElement.querySelectorAll('*')];
    const root = document.documentElement.cloneNode(true);
    const copy = [...root.querySelectorAll('*')];
    live.forEach((el, i) => {
      const c = copy[i];
      if (!c) return;
      if (el.scrollTop || el.scrollLeft) c.setAttribute('data-upa-scroll', `${Math.round(el.scrollTop)},${Math.round(el.scrollLeft)}`);
      if (el.tagName === 'CANVAS') {
        try {
          const img = document.createElement('img');
          for (const a of el.attributes) img.setAttribute(a.name, a.value);
          const r = el.getBoundingClientRect();
          img.style.width = `${r.width}px`;
          img.style.height = `${r.height}px`;
          img.src = el.toDataURL('image/png');
          c.replaceWith(img);
        } catch {}
      } else if (el.tagName === 'INPUT') {
        if (el.type === 'checkbox' || el.type === 'radio') el.checked ? c.setAttribute('checked', '') : c.removeAttribute('checked');
        else if (el.type !== 'password' && el.type !== 'file') c.setAttribute('value', el.value);
      } else if (el.tagName === 'TEXTAREA') c.textContent = el.value;
      else if (el.tagName === 'SELECT') [...c.options].forEach((o, j) => (el.options[j]?.selected ? o.setAttribute('selected', '') : o.removeAttribute('selected')));
      else if (el.tagName === 'DETAILS' && el.open) c.setAttribute('open', '');
      else if (el.tagName === 'STYLE' && el.sheet) {
        // Rules added from script (CSS-in-JS) are only in the CSSOM.
        try {
          c.textContent = [...el.sheet.cssRules].map((r) => r.cssText).join('\n');
        } catch {}
      }
    });
    for (const s of root.querySelectorAll('script, noscript')) s.remove();
    for (const el of root.querySelectorAll('*')) for (const a of [...el.attributes]) if (/^on/i.test(a.name)) el.removeAttribute(a.name);
    const extra = (document.adoptedStyleSheets ?? []).map((sh) => {
      try {
        return [...sh.cssRules].map((r) => r.cssText).join('\n');
      } catch {
        return '';
      }
    });
    if (extra.length) {
      const st = document.createElement('style');
      st.textContent = extra.join('\n');
      (root.querySelector('head') ?? root).append(st);
    }
    return `<!doctype html>\n${root.outerHTML}`;
  }
  /** A page up or down (the clicker in review mode, for pages the panel can't reach itself): web/pagescroll.js's twin. */
  let going = null; // { el, to, at }: where the last page scroll is headed (quick presses add up)
  /** The element the page scrolls with: the document, else its largest scrollable element (web/pagescroll.js). */
  function scroller() {
    const se = document.scrollingElement || document.documentElement;
    const hidden = (el) => el && getComputedStyle(el).overflowY === 'hidden';
    let el = se;
    if (!(se.scrollHeight - se.clientHeight > 2 && !hidden(document.documentElement) && !hidden(document.body))) {
      let area = 0;
      for (const x of [...document.body.querySelectorAll('*')].slice(0, 5000)) {
        if (x.scrollHeight - x.clientHeight <= 2 || !/^(auto|scroll|overlay)$/.test(getComputedStyle(x).overflowY)) continue;
        const a = x.clientWidth * x.clientHeight;
        if (a > area) (el = x), (area = a);
      }
    }
    return el;
  }
  // The gamepad's analog scroll asks ~60 times a second: the scroller found once a second is enough.
  let pxScroller = null;
  function scrollPx(px) {
    if (!pxScroller || Date.now() - pxScroller.at > 1000 || !pxScroller.el.isConnected) pxScroller = { el: scroller(), at: Date.now() };
    pxScroller.el.scrollBy({ top: px, behavior: 'instant' });
  }
  function scrollPage(dir, frac) {
    const f = typeof frac === 'number' && frac > 0 && frac <= 1 ? frac : 0.8;
    const el = scroller();
    const max = el.scrollHeight - el.clientHeight;
    const top = going && going.el === el && Date.now() - going.at < 600 ? going.to : el.scrollTop;
    if (max <= 2 || (dir > 0 && top >= max - 2) || (dir < 0 && top <= 2)) return 'end';
    const to = Math.max(0, Math.min(max, top + dir * Math.round(el.clientHeight * f)));
    going = { el, to, at: Date.now() };
    el.scrollTo({ top: to, behavior: 'smooth' });
    return 'scrolled';
  }
  // Only the window this page is shown in (the panel) may ask.
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || typeof d.upa !== 'string' || window.parent === window || e.source !== window.parent) return;
    const reply = (msg) => e.source.postMessage({ ...msg, id: d.id }, e.origin === 'null' ? '*' : e.origin);
    try {
      if (d.upa === 'probe' && Array.isArray(d.points)) reply({ upa: 'probe:result', results: d.points.slice(0, 40).map(probe), viewport: viewport() });
      else if (d.upa === 'locate' && Array.isArray(d.paths))
        reply({
          upa: 'locate:result',
          rects: d.paths.slice(0, 40).map((sel) => {
            try {
              const r = typeof sel === 'string' && sel ? document.querySelector(sel)?.getBoundingClientRect() : null;
              return r && r.width + r.height > 0 ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
            } catch {
              return null;
            }
          }),
          viewport: viewport(),
        });
      else if (d.upa === 'snapshot') reply({ upa: 'snapshot:result', html: snapshot(), path: pagePath + location.search, viewport: viewport() });
      else if (d.upa === 'scroll' && typeof d.px === 'number' && Number.isFinite(d.px)) scrollPx(Math.max(-2000, Math.min(2000, d.px)));
      else if (d.upa === 'scroll' && (d.page === 1 || d.page === -1)) reply({ upa: 'scroll:result', end: scrollPage(d.page, d.frac) === 'end', viewport: viewport() });
      else if (d.upa === 'scroll') {
        scrollBy(Number(d.dx) || 0, Number(d.dy) || 0);
        requestAnimationFrame(() => reply({ upa: 'scroll:result', viewport: viewport() }));
      }
    } catch (err) {
      reply({ upa: `${d.upa}:result`, error: String(err?.message ?? err) });
    }
  });

  window.addEventListener('message', (e) => {
    const d = e.data;
    // The panel hands this page its canvas token (a fresh one replaces it for the calls).
    if (d && d.upa === 'canvas-token' && embedded && e.source === window.parent && typeof d.token === 'string' && /^[\w-]{32}$/.test(d.token)) return void ((token = d.token), (panelOrigin = /^https?:\/\//.test(e.origin) ? e.origin : panelOrigin));
    if (!d || d.itemId !== itemId) return;
    if (d.upa === 'state') {
      pushes++;
      state = d.state || {};
      emit();
    } else if (d.upa === 'item') {
      load().catch(() => {});
    }
  });

  // Opened on its own (not inside the control panel): follow its item's own event stream (canvasorigin.ts).
  if (!embedded && itemId && token) {
    const es = new EventSource(`/_c/${token}/_upa/events`);
    es.onmessage = (ev) => {
      const e = JSON.parse(ev.data);
      if (e.type === 'canvas.state' && e.itemId === itemId) {
        pushes++;
        state = e.state || {};
        emit();
      } else if (e.type === 'canvas' || e.type === 'approval') load().catch(() => {});
    };
  }

  window.UPA = {
    itemId,
    get state() {
      return state;
    },
    get item() {
      return item;
    },
    onState(f) {
      listeners.push(f);
      if (state !== null) f(state, item);
    },
    async setState(patch, opts = {}) {
      if (!itemId) throw new Error('not a canvas item');
      const j = await call(`/api/canvas/${itemId}/state`, { state: patch, replace: !!opts.replace });
      pushes++;
      state = j.state;
      return state;
    },
    async send(text, opts = {}) {
      if (!itemId) throw new Error('not a canvas item');
      return call(`/api/canvas/${itemId}/send`, { text, data: opts.data, image: opts.image });
    },
    // The page asks; the user decides. Inside the panel it asks the panel, which shows its own sheet and decides only
    // on the user's tap there (web/app.js confirmDecision); the server takes no decision from a page itself
    // (server/panelauth.ts). Resolves with {id, status, comment}, rejects when the user cancels.
    async decide(decision, comment) {
      await load();
      const a = item && item.approval;
      if (!a || a.status !== 'pending') throw new Error('nothing is waiting for approval here');
      if (window.parent === window) throw new Error('approve it in the panel: a page opened on its own cannot decide');
      const rid = Math.random().toString(36).slice(2) + Date.now().toString(36);
      return new Promise((resolve, reject) => {
        const on = (e) => {
          const d = e.data;
          if (e.source !== window.parent || !d || d.upa !== 'decide:result' || d.rid !== rid) return;
          window.removeEventListener('message', on);
          if (d.error) reject(new Error(d.error));
          else resolve(d.approval);
        };
        window.addEventListener('message', on);
        window.parent.postMessage({ upa: 'decide', rid, decision, comment: comment || null }, '*');
      });
    },
    fileUrl(p) {
      return withToken(`/files?path=${encodeURIComponent(p)}`);
    },
    url: (u) => withToken(u),
    // A URL on the control panel's own origin (e.g. a stable /dl/ link, filelinks.ts): the origin the panel's token
    // message came from; opened on its own, this server's (the canvas origin sends /dl/ links on to the panel's port).
    panelUrl: (u) => new URL(u, panelOrigin || SERVER).href,
  };

  load().catch((e) => console.warn('UPA: could not load the item', e));
})();
