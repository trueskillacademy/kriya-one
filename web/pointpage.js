// Point & say for a page that has no bridge: the OS view's own apps in their frame (web/universe/frame.js) and what
// stands in its page itself, Files, Settings, AI Workforce (web/universe/pointnotes.js). It answers what web/bridge.js
// answers in canvas pages and tools, with the same words (keep the two in step), and looks into open shadow roots too:
//   probe · locate · scroll · show · keep · back · snapshot, and turn (the next slide or sheet)
// An app may say more of a place (`app`, all optional): at(x, y, element) → { where, ref, text?, rect }, rect(ref), seen(x, y), show(ref),
// turn: { name, by(n) }, view() and view(what it gave), css(): styles that are only in document.fonts.

const ATTRS = ['role', 'aria-label', 'href', 'src', 'alt', 'title', 'name', 'type', 'placeholder'];
const up = (el) => el.parentElement ?? (el.getRootNode() instanceof ShadowRoot ? el.getRootNode().host : null);

// A field for a password, a code or a card: what is in it is never told, also while the page shows it in clear.
const SECRET = /pass(?:word|code|phrase|wd)?\b|secret|token|api[\s_-]?key|private[\s_-]?key|\b(?:otp|pin|cvc|cvv|2fa)\b/i;
const asked = new WeakSet(); // it was a password field once
function secret(el) {
  if (!el.matches?.('input, textarea')) return false;
  if (el.type === 'password') asked.add(el);
  const words = ['name', 'id', 'aria-label', 'placeholder'].map((a) => el.getAttribute(a) ?? '').join(' ');
  return asked.has(el) || el.hasAttribute('data-private') || /(?:password|one-time-code|\bcc-)/.test(el.autocomplete) || SECRET.test(words.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' '));
}
addEventListener('focusin', (e) => void secret(e.composedPath()[0]), true); // seen as one before its page shows it
const masked = (v) => '•'.repeat(Math.min(10, v.length));

function cssPath(el, root) {
  const parts = [];
  while (el && el.nodeType === 1 && el !== root && parts.length < 5) {
    if (el.id) {
      parts.unshift(`#${CSS.escape(el.id)}`);
      break;
    }
    const cls = [...el.classList].filter((c) => /^[A-Za-z_-][\w-]*$/.test(c)).slice(0, 2);
    let s = el.localName + cls.map((c) => `.${c}`).join('');
    const same = [...(el.parentNode?.children ?? [])].filter((x) => x.localName === el.localName);
    if (same.length > 1) s += `:nth-of-type(${same.indexOf(el) + 1})`;
    parts.unshift(s);
    el = up(el);
  }
  return parts.join(' > ');
}

/** root: what is reviewed, an element of this page; null: the whole page. free(f): runs f while the root can be hit. */
export function pointPage({ root = null, app = () => null, free = (f) => f() } = {}) {
  const top = root ?? document.documentElement;
  const zero = () => (root ? root.getBoundingClientRect() : { left: 0, top: 0 });
  const size = () => (root ? { w: root.clientWidth, h: root.clientHeight } : { w: innerWidth, h: innerHeight });
  const viewport = () => ({ ...size(), sx: 0, sy: 0, dpr: devicePixelRatio || 1, dark: document.documentElement.dataset.theme ? document.documentElement.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches });
  const inRoot = (r) => {
    const z = zero();
    return { x: r.left - z.left, y: r.top - z.top, w: r.width, h: r.height };
  };
  const held = new Map(); // a pin's key → the element under it

  /** The innermost element at this spot. */
  function under(x, y) {
    const z = zero();
    const [px, py] = [x + z.left, y + z.top];
    return free(() => {
      let el = document.elementsFromPoint(px, py).find((e) => top.contains(e)) ?? null;
      for (let next = el; (next = next?.shadowRoot?.elementsFromPoint(px, py).find((e) => e.getRootNode() === next.shadowRoot)); ) el = next;
      return el;
    });
  }
  const textOf = (el) => (el?.innerText ?? el?.textContent ?? '').replace(/\s+/g, ' ').trim();
  /** A picture or an icon says nothing itself: the thing it stands on does. */
  const holder = (el) => (/^(input|textarea|select)$/.test(el.localName) ? null : el.closest('button, a, label, li, tr, figure, [role="button"], [role="row"], [role="option"]'));
  function describe(el, text) {
    if (!el) return null;
    const attrs = {};
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (v && !/^(data|blob):/.test(v)) attrs[a] = v.slice(0, 160);
    }
    if ('value' in el && typeof el.value === 'string' && el.value && el.type !== 'hidden' && !secret(el)) attrs.value = el.value.slice(0, 80);
    const r = inRoot(el.getBoundingClientRect());
    return {
      tag: el.localName, id: el.id || null, classes: [...el.classList].slice(0, 4), path: cssPath(el, top),
      text: (text ?? (textOf(el) || textOf(holder(el)))).slice(0, 140),
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) }, attrs,
    };
  }
  function probe(p) {
    const b = p.box;
    const [x, y] = b ? [b.x + b.w / 2, b.y + b.h / 2] : [p.x, p.y];
    let el = under(x, y);
    const own = app()?.at?.(x, y, el) ?? null;
    if (b) {
      for (; el && el !== top && up(el); el = up(el)) {
        const r = inRoot(el.getBoundingClientRect());
        if (r.x <= b.x + 4 && r.y <= b.y + 4 && r.x + r.w >= b.x + b.w - 4 && r.y + r.h >= b.y + b.h - 4) break;
      }
    }
    if (typeof p.key === 'string' && el) held.set(p.key, el);
    let where = own?.where ?? '';
    if (b && own) {
      const end = app().at(b.x + b.w - 2, b.y + b.h - 2, null)?.where;
      const from = app().at(b.x + 2, b.y + 2, null)?.where;
      if (from && end && from !== end) where = `from ${from} to ${end}`;
    }
    return { el: describe(el, own?.text), inside: [], where, ref: own?.ref ?? null, rect: own?.rect ?? null };
  }

  function seen(el, x, y) {
    const { w, h } = size();
    if (x < 0 || y < 0 || x > w || y > h) return false;
    for (; el && el !== top; el = up(el)) {
      if (/^visible( visible)?$/.test(getComputedStyle(el).overflow)) continue;
      const r = inRoot(el.getBoundingClientRect());
      if (x < r.x - 1 || y < r.y - 1 || x > r.x + r.w + 1 || y > r.y + r.h + 1) return false;
    }
    return true;
  }
  function heldEl(k) {
    const got = held.get(k?.key);
    if (got?.isConnected) return got;
    try {
      return k?.path ? top.querySelector(k.path) : null;
    } catch {
      return null;
    }
  }
  function placed(k) {
    if (k?.ref && app()?.rect) {
      const r = app().rect(k.ref); // null: another slide or sheet is shown now
      if (!r) return { away: true };
      const [ax, ay] = Array.isArray(k.at) ? k.at : [0, 0];
      return { x: r.x, y: r.y, w: r.w, h: r.h, seen: app().seen ? app().seen(r.x + ax, r.y + ay) : r.seen !== false };
    }
    const el = heldEl(k);
    const r = el && inRoot(el.getBoundingClientRect());
    if (!r || r.w + r.h <= 0) return null;
    const [fx, fy] = Array.isArray(k.at) ? k.at : [r.w / 2, r.h / 2];
    return { ...r, seen: seen(el, r.x + Math.min(fx, r.w), r.y + Math.min(fy, r.h)) };
  }

  function every(at = top, out = [at]) {
    for (const e of at.querySelectorAll('*')) {
      out.push(e);
      if (e.shadowRoot) every(e.shadowRoot, out);
    }
    return out;
  }
  const scrolled = () => every().filter((e) => e.scrollTop || e.scrollLeft).map((e) => ({ e, x: e.scrollLeft, y: e.scrollTop }));
  let kept = { view: null, at: [] };
  function putBack() {
    if (kept.view !== null) app()?.view?.(kept.view);
    for (const { e } of scrolled()) if (!kept.at.some((k) => k.e === e)) e.scrollTo?.({ left: 0, top: 0, behavior: 'instant' });
    for (const k of kept.at) k.e.scrollTo?.({ left: k.x, top: k.y, behavior: 'instant' });
  }
  let scroller = null; // what the finger that is still down began to scroll
  function scrollAt({ x = size().w / 2, y = size().h / 2, dx = 0, dy = 0, same = false }) {
    if (same && scroller?.isConnected) return scroller.scrollBy({ left: dx, top: dy, behavior: 'instant' });
    scroller = null;
    const can = (e) => {
      const st = getComputedStyle(e);
      const go = (o, max, at, d) => d && /^(auto|scroll|overlay)$/.test(o) && max > 1 && (d > 0 ? at < max - 1 : at > 1);
      return go(st.overflowY, e.scrollHeight - e.clientHeight, e.scrollTop, dy) || go(st.overflowX, e.scrollWidth - e.clientWidth, e.scrollLeft, dx);
    };
    for (let e = under(x, y); e && e !== up(top); e = up(e)) if (can(e)) return (scroller = e).scrollBy({ left: dx, top: dy, behavior: 'instant' });
  }

  // ---- the page as it looks, for the server's picture: no scripts, canvases as pictures, shadow roots written out
  const rules = (sheet) => {
    try {
      return [...sheet.cssRules].map((r) => r.cssText).join('\n');
    } catch {
      return '';
    }
  };
  function copy(n) {
    if (n.nodeType === 3) return n.cloneNode();
    if (n.nodeType !== 1 || /^(script|noscript)$/.test(n.localName)) return null;
    if (/^(iframe|object|embed)$/.test(n.localName)) {
      // What stands in a frame of its own is not looked into: its place is there, empty.
      const box = document.createElement('div');
      box.className = n.className;
      box.style.cssText = `${n.style.cssText};background:#8882;display:block;width:${n.clientWidth}px;height:${n.clientHeight}px`;
      return box;
    }
    let c = n.cloneNode(false);
    if (n.localName === 'canvas') {
      try {
        const img = document.createElement('img');
        for (const a of n.attributes) img.setAttribute(a.name, a.value);
        img.style.width = `${n.offsetWidth}px`;
        img.style.height = `${n.offsetHeight}px`;
        img.src = n.toDataURL('image/png');
        c = img;
      } catch {} // drawn from another site: it stays empty
    }
    for (const a of [...c.attributes]) if (/^on/i.test(a.name) || a.name === 'nonce') c.removeAttribute(a.name);
    if (n.scrollTop || n.scrollLeft) c.setAttribute('data-upa-scroll', `${Math.round(n.scrollTop)},${Math.round(n.scrollLeft)}`);
    if (n.localName === 'input') {
      if (n.type === 'checkbox' || n.type === 'radio') c.toggleAttribute('checked', n.checked);
      else if (n.type === 'file' || n.type === 'hidden') c.removeAttribute('value');
      else c.setAttribute('value', secret(n) ? masked(n.value) : n.value);
    } else if (n.localName === 'option') c.toggleAttribute('selected', n.selected);
    else if (n.localName === 'textarea') return (c.textContent = secret(n) ? masked(n.value) : n.value), c;
    else if (n.localName === 'style' && n.sheet) return (c.textContent = rules(n.sheet)), c;
    if (n.shadowRoot) {
      const t = document.createElement('template');
      t.setAttribute('shadowrootmode', 'open');
      for (const sh of n.shadowRoot.adoptedStyleSheets) t.content.append(Object.assign(document.createElement('style'), { textContent: rules(sh) }));
      for (const k of n.shadowRoot.childNodes) t.content.append(copy(k) ?? '');
      c.append(t);
    }
    for (const k of n.childNodes) c.append(copy(k) ?? '');
    return c;
  }
  async function snapshot() {
    const html = document.documentElement.cloneNode(false);
    const head = document.createElement('head');
    const styles = root ? [...document.querySelectorAll('link[rel="stylesheet"], style')].filter((e) => !root.contains(e)) : [...document.head.querySelectorAll('link[rel="stylesheet"], style')];
    head.append(...styles.map(copy));
    for (const sh of document.adoptedStyleSheets) head.append(Object.assign(document.createElement('style'), { textContent: rules(sh) }));
    const more = app()?.css?.();
    if (more) head.append(Object.assign(document.createElement('style'), { textContent: more }));
    html.append(head);
    if (!root) html.append(copy(document.body));
    else {
      // The window's page alone, inside empty copies of what it stands in, so that its styles still find it.
      const fill = ';position:absolute!important;inset:0!important;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;margin:0!important;padding:0!important;border:0!important;transform:none!important;visibility:visible!important;display:block!important;opacity:1!important;border-radius:0!important';
      let inner = copy(root);
      inner.removeAttribute('inert');
      inner.style.cssText += ';position:absolute!important;inset:0!important;width:100%!important;height:100%!important;border-radius:0!important';
      for (let e = root.parentElement; e && e !== document.documentElement; e = e.parentElement) {
        const c = e.cloneNode(false);
        c.removeAttribute('inert');
        c.setAttribute('style', `${e.getAttribute('style') ?? ''}${fill}`);
        c.append(inner);
        inner = c;
      }
      html.append(inner);
    }
    let out = `<!doctype html>\n${html.outerHTML}`;
    for (const u of new Set(out.match(/blob:https?:[^"'\s)&]+/g) ?? [])) {
      const data = await fetch(u).then((r) => r.blob()).then((b) => new Promise((ok) => Object.assign(new FileReader(), { onload: (e) => ok(e.target.result), onerror: () => ok('data:,') }).readAsDataURL(b))).catch(() => 'data:,');
      out = out.replaceAll(u, data);
    }
    // Under a token of its own (server/canvasorigin.ts) an address is the same one without it.
    const token = location.pathname.match(/^\/_c\/[\w-]{32}(?=\/)/)?.[0];
    if (token) out = out.replaceAll(`${location.origin}${token}/`, '/').replaceAll(`${token}/`, '/');
    // The picture is made at an address of its own: what is this server's is asked there, not here.
    return out.replaceAll(/((?:href|src)=")(https?:\/\/[^/"]+)(?=\/)/g, (all, at, origin) => (origin === location.origin ? at : all));
  }

  const drawn = () => new Promise((ok) => (setTimeout(ok, 250), requestAnimationFrame(() => requestAnimationFrame(ok))));
  /** One question and its answer, as the bridge's messages have them. */
  return async function answer(op, d = {}) {
    if (op === 'probe') return { results: (d.points ?? []).map(probe), viewport: viewport(), turn: app()?.turn?.name ?? null };
    if (op === 'locate') return { rects: (d.keys ?? []).map(placed), viewport: viewport() };
    if (op === 'snapshot') return { html: await snapshot(), path: root ? '' : location.pathname, viewport: viewport() };
    if (op === 'scroll') scrollAt(d);
    else if (op === 'turn') await app()?.turn?.by(d.by === -1 ? -1 : 1);
    else if (op === 'show') {
      if (d.ref && app()?.show) await app().show(d.ref);
      else heldEl(d)?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    } else if (op === 'keep') kept = { view: app()?.view?.() ?? null, at: scrolled() };
    else if (op === 'back') putBack();
    else throw new Error(`pointpage: there is no “${op}”`);
    await drawn();
    return { viewport: viewport() };
  };
}
