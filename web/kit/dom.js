// The one element helper of the panel's web code (web/kit/README.md): plain ES module, no framework, no build step.
//   h(tag, attrs, ...kids)     an element: attributes, properties, listeners and children in one call
//   esc(s)                     a string safe to put into HTML
//   on(el, type, fn, opts)     addEventListener; returns the function that removes it
//   reducedMotion()            true when the viewer asked for less motion

/**
 * h(tag, attrs, ...kids) → an element.
 * attrs: `class` → className; `html` → innerHTML; `value` → the property; `dataset: { a: 1 }` → data-a;
 * `style` a string or an object (`{ gap: '4px', '--x': 1 }`); `on…` with a function → addEventListener(k.slice(2));
 * `true` → an empty attribute; null / undefined / false skipped; anything else setAttribute(String(v)).
 * kids: flattened deeply; null / undefined / false skipped; Nodes appended; anything else as text.
 */
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = Array.isArray(v) ? v.filter(Boolean).join(' ') : String(v);
    else if (k === 'html') el.innerHTML = String(v);
    else if (k === 'value') el.value = v;
    else if (k === 'dataset' && typeof v === 'object') {
      for (const [d, dv] of Object.entries(v)) if (dv !== null && dv !== undefined && dv !== false) el.dataset[d] = dv === true ? '' : String(dv);
    } else if (k === 'style' && typeof v === 'object') {
      for (const [p, pv] of Object.entries(v)) {
        if (pv === null || pv === undefined || pv === false) continue;
        if (p.includes('-')) el.style.setProperty(p, String(pv));
        else el.style[p] = String(pv);
      }
    } else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, kids);
  return el;
}

function append(el, kids) {
  for (const c of kids.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
}

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** HTML-escape: for the rare place that builds markup as a string (`h('p', { html: … })`). */
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
}

/** addEventListener that hands back its own removal: `const off = on(window, 'resize', fn); … off();` */
export function on(el, type, fn, opts) {
  el.addEventListener(type, fn, opts);
  return () => el.removeEventListener(type, fn, opts);
}

/** True when the viewer asked for less motion (prefers-reduced-motion: reduce). */
export function reducedMotion() {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}
