// Uploaded SVG logos, made safe to serve from the launchpad's own origin: an allowlist of shape, paint and text
// elements is rebuilt tag by tag; scripts, event handlers, foreign content, external references and entity tricks
// never survive. Anything this reader can't follow (unbalanced tags, an internal DTD) is refused, not guessed at.

export class SvgError extends Error {}

const ELEMENTS = new Set(
  [
    'svg', 'g', 'defs', 'symbol', 'use', 'title', 'desc', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline',
    'polygon', 'text', 'tspan', 'textPath', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask', 'pattern',
    'image', 'style', 'marker', 'filter', 'feBlend', 'feColorMatrix', 'feComponentTransfer', 'feComposite',
    'feDropShadow', 'feFlood', 'feFuncA', 'feFuncB', 'feFuncG', 'feFuncR', 'feGaussianBlur', 'feMerge', 'feMergeNode',
    'feMorphology', 'feOffset',
  ].map((e) => e.toLowerCase()),
);
// Every other element (scripts, foreignObject, animation, editor metadata, …) is dropped with everything inside it,
// except these, whose children are kept without them.
const UNWRAP = new Set(['a', 'switch']);
const NS = { svg: 'http://www.w3.org/2000/svg', xlink: 'http://www.w3.org/1999/xlink' };
const ENTITY = /&(?!(?:amp|lt|gt|quot|apos|#\d{1,7}|#x[0-9a-fA-F]{1,6});)/g;
const RASTER_DATA = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/;

/** url(...) only to a fragment in this file (gradients, clip paths, filters); anything else makes the value unsafe. */
function urlsLocal(v: string) {
  for (const m of v.matchAll(/url\s*\(\s*(['"]?)(.*?)\1\s*\)/gi)) if (!m[2].startsWith('#')) return false;
  return true;
}

/** CSS from a style element or attribute: @import goes, external url()s become none; script-ish CSS empties it. */
export function cleanCss(css: string) {
  const out = css.replace(/@import[^;]*;?/gi, '').replace(/url\s*\(\s*(['"]?)(?!#)[^)]*?\1\s*\)/gi, 'none');
  return /expression\s*\(|behavior\s*:|-moz-binding|javascript:|<\//i.test(out) || !urlsLocal(out) ? '' : out;
}

function cleanAttr(el: string, name: string, value: string): string | null {
  const n = name.toLowerCase();
  if (n.startsWith('on')) return null;
  if (n === 'xmlns') return el === 'svg' ? NS.svg : null;
  if (n === 'xmlns:xlink') return NS.xlink;
  if (n === 'href' || n === 'xlink:href') {
    if (value.startsWith('#')) return value;
    if (el === 'image' && RASTER_DATA.test(value)) return value.replace(/\s+/g, '');
    return null;
  }
  if (n.includes(':') && n !== 'xml:space' && n !== 'xml:lang') return null; // editor namespaces (inkscape:, sodipodi:, …)
  if (/javascript:|vbscript:|data:/i.test(value)) return null;
  if (n === 'style') return cleanCss(value) || null;
  if (!urlsLocal(value)) return null;
  return value;
}

const escAttr = (v: string) => v.replace(ENTITY, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const escText = (v: string) => v.replace(ENTITY, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const ATTR = /\s*([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?/y;

/** The sanitised SVG text, or an SvgError saying why the file was refused. */
export function sanitizeSvg(input: Buffer | string): string {
  let src: string;
  try {
    src = typeof input === 'string' ? input : new TextDecoder('utf-8', { fatal: true }).decode(input);
  } catch {
    throw new SvgError('the SVG is not UTF-8 text');
  }
  src = src.replace(/^﻿/, '');
  const out: string[] = [];
  // keep: written; unwrap: only its children are written (<a>, whose href is never kept); drop: nothing inside is.
  const stack: { name: string; mode: 'keep' | 'unwrap' | 'drop' }[] = [];
  let dropDepth = 0; // > 0 while inside a dropped element
  let roots = 0;
  let rootAt = -1;
  let usesXlink = false;
  let i = 0;
  const keeping = () => dropDepth === 0;
  const inStyle = () => stack.at(-1)?.name.toLowerCase() === 'style';

  while (i < src.length) {
    const lt = src.indexOf('<', i);
    const text = src.slice(i, lt < 0 ? src.length : lt);
    if (text.trim()) {
      if (!stack.length) throw new SvgError('text outside the <svg> element');
      if (keeping()) out.push(escText(inStyle() ? cleanCss(text) : text));
    } else if (keeping() && stack.length) out.push(text);
    if (lt < 0) break;
    i = lt;
    if (src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4);
      if (end < 0) throw new SvgError('an unclosed comment');
      i = end + 3;
      continue;
    }
    if (src.startsWith('<![CDATA[', i)) {
      const end = src.indexOf(']]>', i);
      if (end < 0) throw new SvgError('an unclosed CDATA section');
      const body = src.slice(i + 9, end);
      if (keeping() && stack.length) out.push(escText(inStyle() ? cleanCss(body) : body));
      i = end + 3;
      continue;
    }
    if (src.startsWith('<?', i)) {
      const end = src.indexOf('?>', i);
      if (end < 0) throw new SvgError('an unclosed processing instruction');
      i = end + 2;
      continue;
    }
    if (src.startsWith('<!', i)) {
      const end = src.indexOf('>', i);
      const decl = src.slice(i, end < 0 ? src.length : end + 1);
      if (end < 0 || decl.includes('[') || /<!ENTITY/i.test(decl)) throw new SvgError('DTDs and entities are not allowed in an SVG logo');
      i = end + 1;
      continue;
    }
    if (src.startsWith('</', i)) {
      const m = /^<\/\s*([\w:.-]+)\s*>/.exec(src.slice(i, i + 200));
      if (!m) throw new SvgError('a malformed closing tag');
      const top = stack.pop();
      if (!top || top.name.toLowerCase() !== m[1].toLowerCase()) throw new SvgError(`unbalanced tags near </${m[1]}>`);
      if (top.mode === 'drop') dropDepth--;
      else if (top.mode === 'keep') out.push(`</${top.name}>`);
      i += m[0].length;
      continue;
    }
    // An opening tag and its attributes.
    const nm = /^<([A-Za-z][\w:.-]*)/.exec(src.slice(i, i + 200));
    if (!nm) throw new SvgError('a malformed tag');
    const name = nm[1];
    const lower = name.toLowerCase();
    let j = i + nm[0].length;
    const attrs: [string, string][] = [];
    let selfClosing = false;
    for (;;) {
      const close = /^\s*(\/?)>/.exec(src.slice(j, j + 400));
      if (close) {
        j += close[0].length;
        selfClosing = close[1] === '/';
        break;
      }
      ATTR.lastIndex = j;
      const a = ATTR.exec(src);
      if (!a || a[0].length === 0) throw new SvgError(`a malformed attribute in <${name}>`);
      attrs.push([a[1], a[2] ?? a[3] ?? a[4] ?? '']);
      j = ATTR.lastIndex;
    }
    i = j;
    if (!stack.length) {
      if (lower !== 'svg') throw new SvgError('the file is not an SVG (its root element is not <svg>)');
      if (++roots > 1) throw new SvgError('more than one root element');
    }
    const mode = !keeping() ? 'drop' : ELEMENTS.has(lower) ? 'keep' : UNWRAP.has(lower) ? 'unwrap' : 'drop';
    if (mode === 'keep') {
      const kept: string[] = [];
      let hasNs = false;
      for (const [an, av] of attrs) {
        const v = cleanAttr(lower, an, av);
        if (v === null) continue;
        if (an === 'xmlns') hasNs = true;
        kept.push(` ${an}="${escAttr(v)}"`);
      }
      if (!stack.length) {
        if (!hasNs) kept.unshift(` xmlns="${NS.svg}"`);
        rootAt = out.length;
      }
      if (kept.some((k) => k.startsWith(' xlink:'))) usesXlink = true;
      out.push(`<${name}${kept.join('')}${selfClosing ? '/>' : '>'}`);
    }
    if (!selfClosing) {
      stack.push({ name, mode });
      if (mode === 'drop') dropDepth++;
    }
  }
  if (stack.length) throw new SvgError(`<${stack.at(-1)!.name}> is never closed`);
  if (!roots) throw new SvgError('the file is not an SVG');
  // xlink:href needs its namespace declared on the root, or the whole file fails to parse.
  if (usesXlink && !out[rootAt].includes(' xmlns:xlink=')) out[rootAt] = out[rootAt].replace(/^<(\S+?)(?=[\s/>])/, `$& xmlns:xlink="${NS.xlink}"`);
  return out.join('').trim();
}

/** width × height of an SVG for layout (viewBox first, then width/height in px); null when it has neither. */
export function svgSize(svg: string): { w: number; h: number } | null {
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? '';
  const vb = /viewBox="\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*"/.exec(root);
  if (vb && Number(vb[1]) > 0 && Number(vb[2]) > 0) return { w: Number(vb[1]), h: Number(vb[2]) };
  const w = /\swidth="([\d.]+)(?:px)?"/.exec(root)?.[1];
  const h = /\sheight="([\d.]+)(?:px)?"/.exec(root)?.[1];
  return w && h && Number(w) > 0 && Number(h) > 0 ? { w: Number(w), h: Number(h) } : null;
}
