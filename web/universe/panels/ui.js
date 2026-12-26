// What the OS view's panels (Files, Whiteboard, AI Workforce, Settings, tool) share: building elements without HTML
// strings (names and contents from the server are only ever text), the panels' stylesheet, icons, and the phone's
// "list first, then the detail, with a way back".
import { icon } from '../../icons.js';

/** An element: props are set as properties (textContent, never innerHTML), `attrs` as attributes. */
export function make(tag, props = {}, ...kids) {
  const { attrs, ...rest } = props;
  const el = Object.assign(document.createElement(tag), rest);
  for (const [k, v] of Object.entries(attrs ?? {})) if (v !== null && v !== undefined && v !== false) el.setAttribute(k, v === true ? '' : String(v));
  el.append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
  return el;
}

// Lucide shapes (ISC, as web/icons.js) that web/icons.js doesn't have.
const MORE = {
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  unlink: '<path d="m18.84 12.25 1.72-1.71h-.02a5.004 5.004 0 0 0-.12-7.07 5.006 5.006 0 0 0-6.95 0l-1.72 1.71"/><path d="m5.17 11.75-1.71 1.71a5.004 5.004 0 0 0 .12 7.07 5.006 5.006 0 0 0 6.95 0l1.71-1.71"/><path d="M8 2v3M2 8h3M16 22v-3M22 16h-3"/>',
  image: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
  music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  film: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M7 3v18M3 7.5h4M3 12h18M3 16.5h4M17 3v18M17 7.5h4M17 16.5h4"/>',
  sheet: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
  'folder-up': '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/><path d="M12 10v6M9 13l3-3 3 3"/>',
  wand: '<path d="m21.64 3.64-1.28-1.28a1.21 1.21 0 0 0-1.72 0L2.36 18.64a1.21 1.21 0 0 0 0 1.72l1.28 1.28a1.2 1.2 0 0 0 1.72 0L21.64 5.36a1.2 1.2 0 0 0 0-1.72"/><path d="m14 7 3 3M5 6v4M19 14v4M10 2v2M7 8H3M21 16h-4M11 3H9"/>',
};
export function ic(name) {
  const i = icon(Object.hasOwn(MORE, name) ? '' : name);
  if (Object.hasOwn(MORE, name)) i.innerHTML = MORE[name]; // our own constant shapes, never data
  return i;
}

let css = null;
/** The panels' stylesheet, once per page. */
export function styles() {
  if (css || document.querySelector('link[data-os-panels]')) return;
  css = make('link', { rel: 'stylesheet', href: new URL('./panels.css', import.meta.url).href, attrs: { 'data-os-panels': '' } });
  document.head.append(css);
}

export const button = (label, onclick, { cls = 'btn', icon: i, attrs } = {}) => make('button', { type: 'button', className: cls, onclick, attrs }, i ? ic(i) : null, label ? make('span', { textContent: label }) : null);

/**
 * Two steps in one panel on a phone, and in a window narrower than `narrow` px: the list, then the detail with a way back.
 * Otherwise both show side by side.
 * → { el, list, detail, back, show('list'|'detail'), at() }
 */
export function twoPane(desk, { cls, listLabel, backLabel, narrow = 0 }) {
  const list = make('nav', { className: 'osp-list', attrs: { 'aria-label': listLabel } });
  const back = make('button', { type: 'button', className: 'osp-back', onclick: () => show('list') }, ic('arrow-left'), make('span', { textContent: backLabel }));
  const detail = make('section', { className: 'osp-detail' });
  const el = make('div', { className: `osp osp-two ${cls}` }, list, make('div', { className: 'osp-main' }, back, detail));
  let at = 'list';
  let slim = false;
  const phone = () => !!desk.phone || slim;
  function show(which, focus = true) {
    at = which;
    el.dataset.pane = which;
    if (!phone() || !focus) return;
    const to = which === 'list' ? list.querySelector('[aria-current], button, a') : back;
    to?.focus({ preventScroll: true });
  }
  const sync = () => el.classList.toggle('phone', phone());
  sync();
  show('list', false);
  const off = desk.on?.('phone', sync);
  const size = new ResizeObserver(() => {
    if (!el.offsetWidth) return; // put away: as it was
    slim = el.offsetWidth < narrow;
    sync();
  });
  if (narrow) size.observe(el);
  return { el, list, detail, back, show, at: () => at, off: () => (off?.(), size.disconnect()) };
}

export const sizeText = (n) => (n < 1024 ? `${n} bytes` : n < 1024 ** 2 ? `${Math.round(n / 1024)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(1)} GB`);
export function whenText(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const now = new Date();
  const day = 86_400_000;
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (ms >= start) return `Today ${time}`;
  if (ms >= start - day) return `Yesterday ${time}`;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}

/** A short status line that a screen reader reads. */
export const statusLine = (cls = 'osp-note') => make('p', { className: cls, attrs: { role: 'status' } });

const borrowed = new Map();
/**
 * Rules of Classic's stylesheet (web/style.css), taken as it is served instead of copied: those whose every selector
 * names one of `classes` (so nothing for body, :root or bare elements comes along), scoped under `.osp`, and the
 * animations they name. For parts of Classic the panels reuse: the term box, Transcript, Point & say.
 */
export function borrow(classes) {
  const key = classes.join(',');
  if (borrowed.has(key)) return borrowed.get(key);
  const re = new RegExp(`\\.(${classes.map((c) => c.replace(/[-]/g, '\\-')).join('|')})(?![\\w-])`);
  const p = fetch('/ui/style.css', { cache: 'force-cache' }).then((r) => r.text()).then(async (text) => {
    const all = new CSSStyleSheet();
    await all.replace(text.replace(/@import[^;]+;/g, ''));
    const rules = [...all.cssRules];
    const kept = [];
    for (const r of rules) {
      if (!r.selectorText) continue;
      const sels = r.selectorText.split(',').map((x) => x.trim());
      if (!sels.every((x) => re.test(x))) continue;
      kept.push(`${sels.map((x) => `.osp ${x}`).join(', ')} { ${r.style.cssText} }`);
    }
    const names = new Set(rules.filter((r) => r.selectorText && re.test(r.selectorText)).flatMap((r) => (r.style?.animationName || '').split(',').map((x) => x.trim())).filter(Boolean));
    const frames = rules.filter((r) => r.type === CSSRule.KEYFRAMES_RULE && names.has(r.name)).map((r) => r.cssText);
    const sheet = new CSSStyleSheet();
    await sheet.replace([...frames, ...kept].join('\n'));
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  }).catch(() => {});
  borrowed.set(key, p);
  return p;
}

const scopedSheets = new Map();
let lastSheet = Promise.resolve(); // they count in the order they were asked for, whichever arrives first
// A selector list's parts: a comma inside (…) or […] is not between two of them.
const parts = (list) => {
  const out = [''];
  let deep = 0;
  for (const c of list) {
    if ('(['.includes(c)) deep++;
    else if (')]'.includes(c)) deep--;
    if (c === ',' && !deep) out.push('');
    else out[out.length - 1] += c;
  }
  return out;
};
/** A page's styles measured by the window it stands in: the width rules ask the container `window`, vw and vh are its own (--w, --h). */
export const inWindow = (css) => css
  .replace(/@media\s+(\((?:min|max)-width:[^{]*?)\s*\{/g, '@container window $1 {') // native-copy: allow (CSS's word)
  .replace(/(?<![\w.#-])(\d*\.?\d+)[dsl]?v([wh])\b/g, (_, n, d) => `calc(${n} * var(--${d}) / 100)`);
/**
 * A whole stylesheet of another page (Settings' web/one/page.css and settings.css), served as it is, its rules moved
 * under `scope`: `:root`, `html` and `body` become the scope element, everything else is looked for inside it. So that
 * page looks here as it does by itself, in a window of any width, and nothing of it reaches the desktop.
 * `text`: the styles themselves, when they are no file.
 */
export function scopedSheet(url, scope, text = null) {
  const key = `${url} ${scope}`;
  if (scopedSheets.has(key)) return scopedSheets.get(key);
  const before = lastSheet;
  const p = Promise.resolve(text ?? fetch(url).then((r) => r.text())).then(async (css) => {
    const sheet = new CSSStyleSheet();
    await sheet.replace(inWindow(css.replace(/@import[^;]+;/g, '')));
    const one = (sel) => {
      const s = sel.trim();
      const m = s.match(/^((?::root|html)(?:\[[^\]]*\]|:not\([^)]*\)|:is\([^)]*\))*)(\s+body)?(.*)$/);
      if (m) return m[3].trim() ? `${m[1]} ${scope}${m[2] && !/^\s/.test(m[3]) ? '' : ' '}${m[3].trim()}` : `${m[1]} ${scope}`;
      const b = s.match(/^body((?:\[[^\]]*\]|[.:#][\w-]+(?:\([^)]*\))?)*)(.*)$/);
      if (b) return `${scope}${b[1]}${b[2]}`;
      return `${scope} ${s}`;
    };
    const walk = (rules) => {
      for (const r of [...rules]) {
        if (r instanceof CSSStyleRule) r.selectorText = parts(r.selectorText).map(one).join(', ');
        else if (r.cssRules && !(r instanceof CSSKeyframesRule)) walk(r.cssRules);
      }
    };
    walk(sheet.cssRules);
    await before;
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    return sheet;
  }).catch(() => null);
  scopedSheets.set(key, p);
  lastSheet = p;
  return p;
}
