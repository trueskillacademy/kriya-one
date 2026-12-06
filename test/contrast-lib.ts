// The theme contrast check (0.4.14 UI2): every text / background pair of the theme tokens, in every theme, against
// WCAG 2.x. Used by test/theme-contrast.test.ts; no browser: the colours are read from the CSS itself.
//   tokensFor(css, theme)   the custom properties as one theme resolves them (var() followed, colours only)
//   ratio(a, b)             the WCAG contrast ratio of two colours (b under a when a has alpha)
//   check(tokens, pairs, theme)  the pairs below their minimum: [] when all pass
// A theme: 'light' | 'dark' (picked), 'system-light' | 'system-dark' (no choice, the OS says), 'hc-light' | 'hc-dark'.

export type Theme = 'light' | 'dark' | 'system-light' | 'system-dark' | 'hc-light' | 'hc-dark';
export const THEMES: Theme[] = ['light', 'dark', 'system-light', 'system-dark', 'hc-light', 'hc-dark'];

/** Top-level rules as {selector, body, media}; @media and @supports blocks are opened one level. */
export function rules(css: string, media = ''): { selector: string; body: string; media: string }[] {
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: { selector: string; body: string; media: string }[] = [];
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf('{', i);
    if (open < 0) break;
    let depth = 1;
    let j = open + 1;
    for (; j < css.length && depth; j++) {
      if (css[j] === '{') depth++;
      else if (css[j] === '}') depth--;
    }
    const head = css.slice(i, open).trim();
    const body = css.slice(open + 1, j - 1);
    if (head.startsWith('@media')) out.push(...rules(body, head));
    else if (!head.startsWith('@')) out.push({ selector: head, body, media });
    i = j;
  }
  return out;
}

/** The <html> a theme is: its data-theme / data-contrast, and whether the OS is dark. */
function situation(t: Theme) {
  const theme = t === 'light' || t === 'hc-light' ? 'light' : t === 'dark' || t === 'hc-dark' ? 'dark' : null;
  return { theme, contrast: t.startsWith('hc-') ? 'more' : null, osDark: t === 'system-dark' };
}

/** Does one :root selector (no commas) match the theme's <html>? Only the shapes the token files use. */
function matches(sel: string, t: Theme): boolean {
  const s = situation(t);
  sel = sel.trim().replace(/^:where\((.*)\)$/, '$1').trim();
  if (!/^(html)?:root/.test(sel) && sel !== 'html') return false;
  const rest = sel.replace(/^(html)?(:root)?/, '');
  // Every attribute condition must hold.
  for (const m of rest.matchAll(/(:not\()?\[data-(theme|contrast)="([\w-]+)"\]\)?/g)) {
    const val = m[2] === 'theme' ? s.theme : s.contrast;
    const eq = val === m[3];
    if (m[1] ? eq : !eq) return false;
  }
  // Anything else on the selector (a descendant, another attribute): not a :root rule.
  return rest.replace(/(:not\()?\[data-(theme|contrast)="([\w-]+)"\]\)?/g, '').trim() === '';
}

function mediaHolds(media: string, t: Theme): boolean {
  if (!media) return true;
  const s = situation(t);
  if (/prefers-color-scheme:\s*dark/.test(media)) return s.osDark;
  if (/prefers-color-scheme:\s*light/.test(media)) return !s.osDark;
  return false; // print, prefers-reduced-motion, …: not a colour situation we check
}

const specificity = (sel: string) => (sel.trim().startsWith(':where(') ? 0 : 1 + (sel.match(/\[data-/g)?.length ?? 0));

/** The custom properties a theme ends up with, from the stylesheets in cascade order (var() resolved). */
export function tokensFor(cssList: string[], t: Theme): Record<string, string> {
  const decls: { name: string; value: string; spec: number; order: number }[] = [];
  let order = 0;
  for (const css of cssList) {
    for (const r of rules(css)) {
      if (!mediaHolds(r.media, t)) continue;
      const sels = r.selector.split(',').filter((x) => matches(x, t));
      if (!sels.length) continue;
      const spec = Math.max(...sels.map(specificity));
      for (const m of r.body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);?/g)) decls.push({ name: m[1], value: m[2].trim(), spec, order: order++ });
    }
  }
  const raw: Record<string, { value: string; spec: number; order: number }> = {};
  for (const d of decls) {
    const cur = raw[d.name];
    if (!cur || d.spec > cur.spec || (d.spec === cur.spec && d.order > cur.order)) raw[d.name] = d;
  }
  const out: Record<string, string> = {};
  const resolve = (v: string, depth = 0): string =>
    depth > 10 ? v : v.replace(/var\((--[\w-]+)(?:\s*,\s*([^()]+))?\)/g, (_, n: string, fb?: string) => resolve(raw[n]?.value ?? fb ?? '', depth + 1));
  for (const [k, v] of Object.entries(raw)) out[k] = resolve(v.value);
  return out;
}

// ---------------------------------------------------------------- colours

type RGBA = [number, number, number, number];

/** #rgb, #rrggbb, #rrggbbaa, rgb()/rgba(), white/black, color-mix(in srgb, X p%, transparent). Null otherwise. */
export function parseColor(v: string): RGBA | null {
  v = v.trim().toLowerCase();
  if (v === 'white') return [255, 255, 255, 1];
  if (v === 'black') return [0, 0, 0, 1];
  let m = v.match(/^#([0-9a-f]{3,8})$/);
  if (m) {
    let h = m[1];
    if (h.length === 3) h = [...h].map((c) => c + c).join('');
    if (h.length !== 6 && h.length !== 8) return null;
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
    return [n(0), n(2), n(4), h.length === 8 ? n(6) / 255 : 1];
  }
  m = v.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/);
  if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : +m[4]];
  m = v.match(/^color-mix\(in srgb,\s*(.+?)\s+([\d.]+)%,\s*transparent\)$/);
  if (m) {
    const c = parseColor(m[1]);
    return c ? [c[0], c[1], c[2], c[3] * (+m[2] / 100)] : null;
  }
  return null;
}

const over = (a: RGBA, b: RGBA): RGBA => [0, 1, 2].map((i) => a[i] * a[3] + b[i] * (1 - a[3])).concat(1) as RGBA;

function luminance([r, g, b]: RGBA) {
  const f = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** The contrast ratio of fg on bg (a translucent bg lies on `under`, the page; a translucent fg on the result). */
export function ratio(fg: string | RGBA, bg: string | RGBA, under: string | RGBA = '#ffffff'): number {
  const p = (x: string | RGBA) => (typeof x === 'string' ? parseColor(x) : x);
  const u = p(under);
  let b = p(bg);
  let f = p(fg);
  if (!f || !b || !u) return NaN;
  b = over(b, over(u, [255, 255, 255, 1]));
  f = over(f, b);
  const [l1, l2] = [luminance(f), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

// ---------------------------------------------------------------- the pairs

/** body: text (4.5:1, high contrast 7:1); large: large text (3:1, high contrast 4.5:1); ui: borders, focus rings and
 *  control fills against what is around them (3:1 in every theme: WCAG 1.4.11 has no enhanced level). */
export type Level = 'body' | 'large' | 'ui';
export type Pair = { fg: string; bg: string; level: Level; why: string };

export const MIN: Record<'normal' | 'high', Record<Level, number>> = {
  normal: { body: 4.5, large: 3, ui: 3 },
  high: { body: 7, large: 4.5, ui: 3 },
};

const SURFACES = ['--ts-bg', '--ts-surface', '--ts-surface-raised', '--ts-surface-sunken'];
const TEXTS = ['--ts-text', '--ts-text-muted', '--ts-text-subtle', '--ts-link', '--ts-accent-text', '--ts-danger', '--ts-success', '--ts-warning', '--ts-info'];

/** Every text / background token pair the panel, the setup page, Help and the kit draw. */
export const PAIRS: Pair[] = [
  ...TEXTS.flatMap((fg) => SURFACES.map((bg) => ({ fg, bg, level: 'body' as Level, why: 'text on a surface' }))),
  { fg: '--ts-text', bg: '--ts-primary-tint', level: 'body', why: 'a hovered row' },
  { fg: '--ts-link', bg: '--ts-primary-tint', level: 'body', why: 'a hovered link / ghost button (canvas "Open")' },
  { fg: '--ts-text-muted', bg: '--ts-primary-tint', level: 'body', why: 'muted text on a selected row' },
  ...SURFACES.map((bg) => ({ fg: '--ts-primary-text', bg, level: 'body' as Level, why: 'brand-coloured words (a current tab, a pill)' })),
  { fg: '--ts-primary-text', bg: '--ts-primary-tint', level: 'body', why: 'the current section in Settings' },
  { fg: '--ts-text-on-brand', bg: '--ts-primary', level: 'body', why: 'a primary button' },
  { fg: '--ts-text-on-brand', bg: '--ts-primary-hover', level: 'body', why: 'a hovered primary button' },
  { fg: '--ts-text-on-brand', bg: '--ts-primary-pressed', level: 'body', why: 'a pressed primary button' },
  { fg: '--ts-on-accent', bg: '--ts-accent', level: 'body', why: 'an accent button' },
  { fg: '--ts-on-accent', bg: '--ts-accent-hover', level: 'body', why: 'a hovered accent button' },
  { fg: '--ts-success', bg: '--ts-success-bg', level: 'body', why: 'a success note' },
  { fg: '--ts-warning', bg: '--ts-warning-bg', level: 'body', why: 'a warning note' },
  { fg: '--ts-danger', bg: '--ts-danger-bg', level: 'body', why: 'an error note' },
  { fg: '--ts-info', bg: '--ts-info-bg', level: 'body', why: 'an info note' },
  { fg: '--ts-text', bg: '--ts-danger-bg', level: 'body', why: 'text in an error note' },
  { fg: '--ts-text', bg: '--ts-warning-bg', level: 'body', why: 'text in a warning note' },
  // The panel's own roles (web/style.css :where(:root), a pack may override them).
  { fg: '--bar-fg', bg: '--bar-bg', level: 'body', why: 'the app bar' },
  { fg: '--bar-dim', bg: '--bar-bg', level: 'body', why: 'dim words in the app bar' },
  { fg: '--bar-hi', bg: '--bar-bg', level: 'body', why: 'the clock and chips in the app bar' },
  { fg: '--bar-warn', bg: '--bar-bg', level: 'body', why: 'a warning in the app bar' },
  { fg: '--ts-white', bg: '--you', level: 'body', why: 'your chat bubble' },
  { fg: '--you-from', bg: '--you', level: 'body', why: 'the label on your chat bubble' },
  { fg: '--term-fg', bg: '--term-bg', level: 'body', why: 'the terminal' },
  { fg: '--pad-title', bg: '--pad-bg', level: 'body', why: 'the on-screen clicker' },
  // Non-text: what tells a control apart from the page.
  ...SURFACES.slice(0, 2).map((bg) => ({ fg: '--ts-border-strong', bg, level: 'ui' as Level, why: 'a field or button border' })),
  ...SURFACES.slice(0, 3).map((bg) => ({ fg: '--ts-focus', bg, level: 'ui' as Level, why: 'the focus ring' })),
  { fg: '--ts-primary', bg: '--ts-bg', level: 'ui', why: 'a primary button on the page' },
  { fg: '--ts-primary', bg: '--ts-surface', level: 'ui', why: 'a primary button on a card' },
  { fg: '--bar-focus', bg: '--bar-bg', level: 'ui', why: 'the focus ring in the app bar' },
];

export type Failure = { theme: Theme; fg: string; bg: string; fgValue: string; bgValue: string; ratio: number; min: number; why: string };

/** The pairs of `pairs` below their minimum in this theme ([] = all pass). A pair whose token is missing in the
 *  pack is skipped (e.g. a pack without a terminal role); one that is there but not a colour fails. */
export function check(tokens: Record<string, string>, t: Theme, pairs: Pair[] = PAIRS): Failure[] {
  const out: Failure[] = [];
  const level = t.startsWith('hc-') ? 'high' : 'normal';
  const page = tokens['--ts-bg'] ?? '#ffffff';
  for (const p of pairs) {
    const fv = tokens[p.fg];
    const bv = tokens[p.bg];
    if (fv === undefined || bv === undefined) continue;
    const r = ratio(fv, bv, page);
    const min = MIN[level][p.level];
    if (!(r >= min)) out.push({ theme: t, fg: p.fg, bg: p.bg, fgValue: fv, bgValue: bv, ratio: Math.round(r * 100) / 100, min, why: p.why });
  }
  return out;
}

export const describe = (f: Failure) => `${f.theme}: ${f.fg} (${f.fgValue}) on ${f.bg} (${f.bgValue}) is ${f.ratio}:1, needs ${f.min}:1 (${f.why})`;
