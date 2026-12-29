import { NewAppError } from './osnewapprules.ts';
import type { Picture } from './osnewappicon.ts';

// An icon drawn by a worker: one small SVG, which is not trusted. It never reaches a page. Kriya reads it here with a
// strict list of what may be in it (shapes, plain colours, gradients), draws it itself into a picture, and only that
// picture is used. Whatever is not on the list (scripts, events, links, styles, other files, text, <foreignObject>, …)
// refuses the whole drawing. Plain Node, no browser, so it is the same on every computer and with every engine.
//
// The tile is always Kriya's: its shape, light and edge, and the room around the symbol. The worker gives the symbol and,
// if it likes, the tile's colour (a first <rect> over the whole 64 × 64).

export const SVG_MAX = 24 * 1024;
const MAX_SHAPES = 150;
const MAX_POINTS = 40_000;
/** Edges crossed while drawing: a drawing made to keep Kriya busy ends here. */
const MAX_WORK = 12_000_000;
const no = (why: string) => new NewAppError(422, 'icon', why);

type M = [number, number, number, number, number, number];
type Pt = [number, number];
type Rgba = [number, number, number, number];
interface Node_ {
  tag: string;
  at: Record<string, string>;
  kids: Node_[];
}

// ---------------------------------------------------------------- reading: a strict little XML

const GEOMETRY: Record<string, string[]> = {
  path: ['d'], rect: ['x', 'y', 'width', 'height', 'rx', 'ry'], circle: ['cx', 'cy', 'r'], ellipse: ['cx', 'cy', 'rx', 'ry'],
  line: ['x1', 'y1', 'x2', 'y2'], polyline: ['points'], polygon: ['points'], g: [],
};
const LOOK = ['fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'opacity', 'transform'];
const ALLOWED: Record<string, string[]> = {
  svg: ['xmlns', 'viewBox', 'width', 'height', 'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'role', 'aria-hidden'],
  defs: [], title: [], desc: [],
  linearGradient: ['x1', 'y1', 'x2', 'y2', 'gradientUnits', 'gradientTransform'],
  radialGradient: ['cx', 'cy', 'r', 'gradientUnits', 'gradientTransform'],
  stop: ['offset', 'stop-color', 'stop-opacity'],
  ...Object.fromEntries(Object.entries(GEOMETRY).map(([k, v]) => [k, [...v, ...LOOK]])),
};
/** What may stand in what. */
const INSIDE: Record<string, RegExp> = {
  svg: /^(defs|title|desc|linearGradient|radialGradient|g|path|rect|circle|ellipse|line|polyline|polygon)$/,
  g: /^(title|desc|g|path|rect|circle|ellipse|line|polyline|polygon)$/,
  defs: /^(linearGradient|radialGradient)$/, linearGradient: /^stop$/, radialGradient: /^stop$/,
};

/** The drawing as a tree, or an error that says what is not allowed. Nothing outside the lists above gets through. */
export function readSvg(text: string): Node_ {
  if (Buffer.byteLength(text) > SVG_MAX) throw no(`The drawing is too large: ${SVG_MAX / 1024} KB is the most.`);
  const src = text.replace(/^\uFEFF?\s*(<\?xml [^<>?]*\?>)?/, '').replace(/<!--(?:(?!--)[\s\S])*-->/g, '').trim();
  if (/[&\0]/.test(src) || /<[!?]/.test(src)) throw no('The drawing holds something other than shapes.');
  const tags = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[A-Za-z_][\w:.-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
  let root: Node_ | null = null;
  const open: Node_[] = [];
  let at = 0;
  let count = 0;
  while (at < src.length) {
    const up = open.at(-1);
    if (src[at] !== '<') {
      const end = src.indexOf('<', at);
      const said = src.slice(at, end < 0 ? src.length : end);
      if (said.trim() && !/^(title|desc)$/.test(up?.tag ?? '')) throw no('The drawing holds text. An icon has none.');
      at += said.length;
      continue;
    }
    tags.lastIndex = at;
    const m = tags.exec(src);
    if (!m) throw no('The drawing is broken: it can’t be read.');
    at = tags.lastIndex;
    const [, close, tag, rest, self] = m as unknown as [string, string, string, string, string];
    if (close) {
      if (rest || self || up?.tag !== tag) throw no('The drawing is broken: it can’t be read.');
      open.pop();
      continue;
    }
    if (!Object.hasOwn(ALLOWED, tag)) throw no(`The drawing holds <${tag.slice(0, 30)}>, which an icon may not have.`);
    if (root && !up) throw no('The drawing is broken: it can’t be read.');
    if (up ? !INSIDE[up.tag]?.test(tag) : tag !== 'svg') throw no(`The drawing is broken: <${tag}> is in the wrong place.`);
    if (++count > MAX_SHAPES * 3 || open.length > 12) throw no('The drawing has too many parts.');
    const n: Node_ = { tag, at: Object.create(null), kids: [] };
    for (const [, name, a, b] of rest.matchAll(/([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const v = (a ?? b ?? '').trim();
      if (name !== 'id' && !ALLOWED[tag]!.includes(name!)) throw no(`The drawing uses “${name!.slice(0, 30)}”, which an icon may not have.`);
      if (name! in n.at) throw no('The drawing is broken: it can’t be read.');
      // The only address that is allowed is one of the drawing's own gradients.
      if (/url|:|\\|@/i.test(v) && name !== 'xmlns' && !(/^(fill|stroke)$/.test(name!) && /^url\(#[\w-]+\)$/.test(v))) throw no('The drawing points at something outside itself.');
      if (name === 'xmlns' && v !== 'http://www.w3.org/2000/svg') throw no('The drawing is not a plain SVG.');
      n.at[name!] = v;
    }
    (up ? up.kids : []).push(n);
    root ??= n;
    if (!self) open.push(n);
  }
  if (!root || open.length) throw no('The drawing is broken: it can’t be read.');
  return root;
}

// ---------------------------------------------------------------- numbers, colours, places

const NUM = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
function num(v: string | undefined, otherwise: number, percent = 0): number {
  if (v === undefined || v === '') return otherwise;
  const pc = percent && v.endsWith('%');
  const s = pc ? v.slice(0, -1) : v.replace(/px$/, '');
  if (!NUM.test(s) || Math.abs(Number(s)) > 1e5) throw no(`The drawing holds a number Kriya can’t read: ${v.slice(0, 20)}`);
  return pc ? (Number(s) / 100) * percent : Number(s);
}
const share = (v: string | undefined) => Math.max(0, Math.min(1, num(v, 1, 1)));
const NAMES: Record<string, string> = {
  white: 'fff', black: '000', red: 'f00', green: '008000', blue: '00f', yellow: 'ff0', orange: 'ffa500', gold: 'ffd700', purple: '800080', pink: 'ffc0cb',
  gray: '808080', grey: '808080', silver: 'c0c0c0', navy: '000080', teal: '008080', cyan: '0ff', brown: 'a52a2a', tomato: 'ff6347', coral: 'ff7f50', crimson: 'dc143c',
};
function colour(v: string): Rgba {
  if (v === 'transparent') return [0, 0, 0, 0];
  const hex = v.match(/^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i)?.[1] ?? NAMES[v.toLowerCase()];
  if (hex) {
    const h = hex.length < 6 ? [...hex].map((c) => c + c).join('') : hex;
    const p = [0, 2, 4, 6].map((i) => (h.length > i ? parseInt(h.slice(i, i + 2), 16) : 255));
    return [p[0]!, p[1]!, p[2]!, p[3]! / 255];
  }
  const m = v.match(/^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*(?:[,/]\s*([\d.]+%?)\s*)?\)$/i);
  if (m) return [Math.min(255, +m[1]!), Math.min(255, +m[2]!), Math.min(255, +m[3]!), share(m[4])];
  throw no(`The drawing holds a colour Kriya can’t read: ${v.slice(0, 20)}`);
}

const ID: M = [1, 0, 0, 1, 0, 0];
const mul = (a: M, b: M): M => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
const on = (m: M, [x, y]: Pt): Pt => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
function inverse(m: M): M | null {
  const d = m[0] * m[3] - m[1] * m[2];
  if (!Number.isFinite(d) || Math.abs(d) < 1e-12) return null;
  return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
}
function transform(v: string | undefined): M {
  let m = ID;
  if (!v) return m;
  const parts = [...v.matchAll(/([a-zA-Z]+)\s*\(([^()]*)\)/g)];
  if (v.replace(/([a-zA-Z]+)\s*\(([^()]*)\)/g, '').replace(/[\s,]/g, '')) throw no('The drawing holds a transform Kriya can’t read.');
  for (const [, name, args] of parts) {
    const n = args!.trim().split(/[\s,]+/).map((x) => num(x, NaN));
    const [a = 0, b, c] = n;
    const r = (a * Math.PI) / 180;
    if (n.some(Number.isNaN)) throw no('The drawing holds a transform Kriya can’t read.');
    if (name === 'translate' && n.length <= 2) m = mul(m, [1, 0, 0, 1, a, b ?? 0]);
    else if (name === 'scale' && n.length <= 2) m = mul(m, [a, 0, 0, b ?? a, 0, 0]);
    else if (name === 'rotate' && (n.length === 1 || n.length === 3)) {
      const [x, y] = [b ?? 0, c ?? 0];
      m = mul(mul(mul(m, [1, 0, 0, 1, x, y]), [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0]), [1, 0, 0, 1, -x, -y]);
    } else if (name === 'skewX' && n.length === 1) m = mul(m, [1, 0, Math.tan(r), 1, 0, 0]);
    else if (name === 'skewY' && n.length === 1) m = mul(m, [1, Math.tan(r), 0, 1, 0, 0]);
    else if (name === 'matrix' && n.length === 6) m = mul(m, n as unknown as M);
    else throw no('The drawing holds a transform Kriya can’t read.');
  }
  return m;
}

// ---------------------------------------------------------------- shapes as lines

interface Line {
  p: Pt[];
  closed: boolean;
}
const STEPS = 20;
function arc(out: Pt[], from: Pt, rx: number, ry: number, turn: number, large: boolean, sweep: boolean, to: Pt) {
  if (!rx || !ry || (from[0] === to[0] && from[1] === to[1])) return void out.push(to);
  [rx, ry] = [Math.abs(rx), Math.abs(ry)];
  const f = (turn * Math.PI) / 180;
  const [c, s] = [Math.cos(f), Math.sin(f)];
  const [dx, dy] = [(from[0] - to[0]) / 2, (from[1] - to[1]) / 2];
  const [x, y] = [c * dx + s * dy, -s * dx + c * dy];
  const k = Math.sqrt(Math.max(1, (x * x) / (rx * rx) + (y * y) / (ry * ry)));
  [rx, ry] = [rx * k, ry * k];
  const den = rx * rx * y * y + ry * ry * x * x;
  const q = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, (rx * rx * ry * ry - den) / den));
  const [cx, cy] = [(q * rx * y) / ry, (-q * ry * x) / rx];
  const a0 = Math.atan2((y - cy) / ry, (x - cx) / rx);
  let d = Math.atan2((-y - cy) / ry, (-x - cx) / rx) - a0;
  if (sweep && d < 0) d += 2 * Math.PI;
  if (!sweep && d > 0) d -= 2 * Math.PI;
  const [mx, my] = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
  const n = Math.max(2, Math.ceil((Math.abs(d) / Math.PI) * 32));
  for (let i = 1; i < n; i++) {
    const [u, v] = [rx * Math.cos(a0 + (d * i) / n) + cx, ry * Math.sin(a0 + (d * i) / n) + cy];
    out.push([c * u - s * v + mx, s * u + c * v + my]);
  }
  out.push(to);
}
function curve(out: Pt[], a: Pt, b: Pt, c: Pt, d: Pt) {
  for (let i = 1; i <= STEPS; i++) {
    const t = i / STEPS;
    const u = 1 - t;
    out.push([0, 1].map((k) => u * u * u * a[k]! + 3 * u * u * t * b[k]! + 3 * u * t * t * c[k]! + t * t * t * d[k]!) as Pt);
  }
}
const TAKES: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
function pathLines(d: string): Line[] {
  const bad = () => no('The drawing holds a path Kriya can’t read.');
  const lines: Line[] = [];
  let cur: Line | null = null;
  let at: Pt = [0, 0];
  let start: Pt = [0, 0];
  let c1: Pt | null = null; // the last handle of a cubic, or of a quadratic
  let q1: Pt | null = null;
  let i = 0;
  let cmd = '';
  let points = 0;
  const skip = () => {
    while (i < d.length && /[\s,]/.test(d[i]!)) i++;
  };
  const number = /[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/iy;
  const next = (flag = false) => {
    skip();
    if (flag) {
      if (d[i] !== '0' && d[i] !== '1') throw bad();
      return Number(d[i++]);
    }
    number.lastIndex = i;
    const m = number.exec(d);
    if (!m) throw bad();
    i = number.lastIndex;
    return num(m[0], NaN);
  };
  for (skip(); i < d.length; skip()) {
    if (/[a-zA-Z]/.test(d[i]!)) cmd = d[i++]!;
    else if (!cmd || /z/i.test(cmd)) throw bad();
    else if (cmd === 'M') cmd = 'L';
    else if (cmd === 'm') cmd = 'l';
    const C = cmd.toUpperCase();
    if (!(C in TAKES) || (!cur && C !== 'M' && !lines.length)) throw bad();
    const n = Array.from({ length: TAKES[C]! }, (_, k) => next(C === 'A' && (k === 3 || k === 4)));
    const [ox, oy] = cmd === C ? [0, 0] : at;
    const pt = (k: number): Pt => [n[k]! + ox, n[k + 1]! + oy];
    if (C === 'M') {
      at = start = pt(0);
      lines.push((cur = { p: [at], closed: false }));
    } else if (C === 'Z') {
      if (cur) cur.closed = true;
      cur = null;
      at = start;
    } else {
      if (!cur) lines.push((cur = { p: [at], closed: false }));
      const out: Pt[] = cur.p;
      let to: Pt;
      let [c, q]: (Pt | null)[] = [null, null];
      if (C === 'L') out.push((to = pt(0)));
      else if (C === 'H') out.push((to = [n[0]! + ox, at[1]]));
      else if (C === 'V') out.push((to = [at[0], n[0]! + oy]));
      else if (C === 'A') arc(out, at, n[0]!, n[1]!, n[2]!, !!n[3], !!n[4], (to = pt(5)));
      else if (C === 'C' || C === 'S') {
        const a: Pt = C === 'C' ? pt(0) : c1 ? [2 * at[0] - c1[0], 2 * at[1] - c1[1]] : at;
        c = pt(C === 'C' ? 2 : 0);
        curve(out, at, a, c, (to = pt(C === 'C' ? 4 : 2)));
      } else {
        q = C === 'Q' ? pt(0) : q1 ? [2 * at[0] - q1[0], 2 * at[1] - q1[1]] : at;
        to = pt(C === 'Q' ? 2 : 0);
        const third = (e: Pt): Pt => [e[0] + (2 / 3) * (q![0] - e[0]), e[1] + (2 / 3) * (q![1] - e[1])];
        curve(out, at, third(at), third(to), to);
      }
      at = to;
      c1 = c;
      q1 = q;
      if ((points += 1) > MAX_POINTS / 8) throw no('The drawing has too many parts.');
      continue;
    }
    c1 = q1 = null;
  }
  return lines;
}
function linesOf(n: Node_): Line[] {
  const a = n.at;
  const v = (k: string, o = 0) => num(a[k], o);
  const size = (k: string, o = 0) => Math.max(0, v(k, o));
  const round = (cx: number, cy: number, rx: number, ry: number): Line[] => (rx && ry ? [{ p: Array.from({ length: 64 }, (_, i) => [cx + rx * Math.cos((i * Math.PI) / 32), cy + ry * Math.sin((i * Math.PI) / 32)] as Pt), closed: true }] : []);
  if (n.tag === 'path') return pathLines(a.d ?? '');
  if (n.tag === 'circle') return round(v('cx'), v('cy'), size('r'), size('r'));
  if (n.tag === 'ellipse') return round(v('cx'), v('cy'), size('rx'), size('ry'));
  if (n.tag === 'line') return [{ p: [[v('x1'), v('y1')], [v('x2'), v('y2')]], closed: false }];
  if (n.tag === 'rect') {
    const [x, y, w, h] = [v('x'), v('y'), size('width'), size('height')];
    if (!w || !h) return [];
    const rx = Math.min(size('rx', size('ry')), w / 2);
    const ry = Math.min(size('ry', size('rx')), h / 2);
    if (!rx || !ry) return [{ p: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], closed: true }];
    const p: Pt[] = [[x + rx, y], [x + w - rx, y]];
    arc(p, p.at(-1)!, rx, ry, 0, false, true, [x + w, y + ry]);
    p.push([x + w, y + h - ry]);
    arc(p, p.at(-1)!, rx, ry, 0, false, true, [x + w - rx, y + h]);
    p.push([x + rx, y + h]);
    arc(p, p.at(-1)!, rx, ry, 0, false, true, [x, y + h - ry]);
    p.push([x, y + ry]);
    arc(p, p.at(-1)!, rx, ry, 0, false, true, [x + rx, y]);
    return [{ p, closed: true }];
  }
  const l = (a.points ?? '').split(/[\s,]+/).filter(Boolean).map((x) => num(x, 0));
  if (l.length % 2 || l.length > 4000) throw no('The drawing holds points Kriya can’t read.');
  return l.length < 4 ? [] : [{ p: Array.from({ length: l.length / 2 }, (_, i) => [l[2 * i]!, l[2 * i + 1]!] as Pt), closed: n.tag === 'polygon' }];
}

/** A stroke as a heap of pieces that are all turned the same way: together (non-zero) they are its outline. */
function strokeOf(lines: Line[], width: number, cap: string, join: string, limit: number): Pt[][] {
  const out: Pt[][] = [];
  const r = width / 2;
  const add = (...p: Pt[]) => {
    let area = 0;
    p.forEach(([x, y], i) => ((area += x * p[(i + 1) % p.length]![1] - y * p[(i + 1) % p.length]![0])));
    if (area) out.push(area > 0 ? p : p.reverse());
  };
  const dot = ([x, y]: Pt) => add(...Array.from({ length: 24 }, (_, i) => [x + r * Math.cos((i * Math.PI) / 12), y + r * Math.sin((i * Math.PI) / 12)] as Pt));
  for (const l of lines) {
    const p = l.p.filter(([x, y], i) => !i || Math.hypot(x - l.p[i - 1]![0], y - l.p[i - 1]![1]) > 1e-6);
    if (l.closed && p.length > 1 && Math.hypot(p[0]![0] - p.at(-1)![0], p[0]![1] - p.at(-1)![1]) < 1e-6) p.pop();
    if (p.length < 2) {
      if (cap === 'round') dot(p[0]!);
      else if (cap === 'square') add([p[0]![0] - r, p[0]![1] - r], [p[0]![0] + r, p[0]![1] - r], [p[0]![0] + r, p[0]![1] + r], [p[0]![0] - r, p[0]![1] + r]);
      continue;
    }
    const n = p.length;
    const dir = (i: number): Pt => {
      const [a, b] = [p[i % n]!, p[(i + 1) % n]!];
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return [(b[0] - a[0]) / d, (b[1] - a[1]) / d];
    };
    const runs = l.closed ? n : n - 1;
    for (let i = 0; i < runs; i++) {
      let [a, b] = [p[i]!, p[(i + 1) % n]!];
      const [x, y] = dir(i);
      if (!l.closed && cap === 'square') {
        if (!i) a = [a[0] - x * r, a[1] - y * r];
        if (i === runs - 1) b = [b[0] + x * r, b[1] + y * r];
      }
      add([a[0] - y * r, a[1] + x * r], [b[0] - y * r, b[1] + x * r], [b[0] + y * r, b[1] - x * r], [a[0] + y * r, a[1] - x * r]);
      if (!l.closed && i === runs - 1) break;
      const c = p[(i + 1) % n]!;
      const [u, v] = dir(i + 1);
      const turn = x * v - y * u;
      if (Math.abs(turn) < 1e-4 && x * u + y * v > 0) continue;
      if (join === 'round') {
        dot(c);
        continue;
      }
      const s = turn > 0 ? 1 : -1; // the outer side
      const [e, f]: Pt[] = [[c[0] + s * y * r, c[1] - s * x * r], [c[0] + s * v * r, c[1] - s * u * r]];
      const half = Math.sqrt(Math.max(0, (1 + x * u + y * v) / 2)); // the cosine of half the turn: 1 / the miter's length
      const m: Pt = [e![0] + f![0] - 2 * c[0], e![1] + f![1] - 2 * c[1]];
      const len = Math.hypot(...m);
      if (join === 'miter' && half > 1e-3 && 1 / half <= limit && len > 1e-9) add(c, e!, [c[0] + (m[0] / len) * (r / half), c[1] + (m[1] / len) * (r / half)], f!);
      else add(c, e!, f!);
    }
    if (!l.closed && cap === 'round') dot(p[0]!), dot(p.at(-1)!);
  }
  return out;
}

// ---------------------------------------------------------------- what is to be drawn

type Paint = (x: number, y: number) => Rgba;
interface Item {
  polys: Pt[][];
  evenodd: boolean;
  /** From the drawing's own place to the 64 × 64, and what it is filled with there. */
  m: M;
  paint: Paint | Rgba;
  alpha: number;
  whole: boolean;
}
const INHERITED = ['fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit'];

function items(root: Node_): Item[] {
  const box = (root.at.viewBox ?? `0 0 ${num(root.at.width, 64)} ${num(root.at.height, 64)}`).trim().split(/[\s,]+/).map((x) => num(x, NaN));
  const [bx, by, bw, bh] = box as [number, number, number, number];
  if (box.length !== 4 || box.some(Number.isNaN) || !(bw > 0) || Math.abs(bw - bh) > 0.01 * bw) throw no('The drawing is not square.');
  const grads = new Map<string, Node_>();
  const find = (n: Node_) => {
    if (/Gradient$/.test(n.tag) && n.at.id) grads.set(n.at.id, n);
    n.kids.forEach(find);
  };
  find(root);
  const out: Item[] = [];
  let points = 0;

  function paintOf(v: string, lines: Line[]): Paint | Rgba | null {
    if (v === 'none') return null;
    const id = v.match(/^url\(#(.+)\)$/)?.[1];
    if (!id) return colour(v);
    const g = grads.get(id);
    if (!g) throw no('The drawing uses a gradient that is not in it.');
    const stops = g.kids.map((s) => {
      const c = colour(s.at['stop-color'] ?? 'black');
      return { at: Math.max(0, Math.min(1, num(s.at.offset, 0, 1))), c: [c[0], c[1], c[2], c[3] * share(s.at['stop-opacity'])] as Rgba };
    });
    if (!stops.length || stops.length > 12) throw no('The drawing uses a gradient Kriya can’t read.');
    stops.forEach((s, i) => i && (s.at = Math.max(s.at, stops[i - 1]!.at)));
    const units = g.at.gradientUnits ?? 'objectBoundingBox';
    if (units !== 'objectBoundingBox' && units !== 'userSpaceOnUse') throw no('The drawing uses a gradient Kriya can’t read.');
    const own = units === 'objectBoundingBox';
    const [full, x, y] = [own ? 1 : bw, own ? 0 : bx, own ? 0 : by];
    let m = transform(g.at.gradientTransform);
    if (own) {
      const b = bounds(lines.map((l) => l.p));
      if (!b || b[2] - b[0] <= 0 || b[3] - b[1] <= 0) return stops.at(-1)!.c; // a plain line has no box: the last colour, as browsers do
      m = mul([b[2] - b[0], 0, 0, b[3] - b[1], b[0], b[1]], m);
    }
    const back = inverse(m);
    if (!back) return stops.at(-1)!.c;
    const at = (t: number): Rgba => {
      if (t <= stops[0]!.at) return stops[0]!.c;
      const i = stops.findIndex((s) => s.at >= t);
      if (i < 0) return stops.at(-1)!.c;
      const [a, b] = [stops[i - 1]!, stops[i]!];
      const k = b.at > a.at ? (t - a.at) / (b.at - a.at) : 1;
      return [0, 1, 2, 3].map((j) => a.c[j]! + (b.c[j]! - a.c[j]!) * k) as Rgba;
    };
    const n = (k: string, o: number, from: number) => (g.at[k] === undefined || g.at[k]!.endsWith('%') ? from + num(g.at[k] ?? `${o * 100}%`, 0, full) : num(g.at[k], 0));
    if (g.tag === 'linearGradient') {
      const [x1, y1, x2, y2] = [n('x1', 0, x), n('y1', 0, y), n('x2', 1, x), n('y2', 0, y)];
      const d = (x2 - x1) ** 2 + (y2 - y1) ** 2;
      if (!d) return stops.at(-1)!.c;
      return (px, py) => {
        const [u, v2] = on(back, [px, py]);
        return at(((u - x1) * (x2 - x1) + (v2 - y1) * (y2 - y1)) / d);
      };
    }
    const [cx, cy, r] = [n('cx', 0.5, x), n('cy', 0.5, y), n('r', 0.5, 0)];
    if (!(r > 0)) return stops.at(-1)!.c;
    return (px, py) => {
      const [u, v2] = on(back, [px, py]);
      return at(Math.hypot(u - cx, v2 - cy) / r);
    };
  }

  function walk(n: Node_, m: M, look: Record<string, string>, alpha: number) {
    if (!(n.tag === 'svg' || Object.hasOwn(GEOMETRY, n.tag))) return;
    const mine = { ...look };
    for (const k of INHERITED) if (n.at[k] !== undefined && n.at[k] !== 'inherit') mine[k] = n.at[k]!;
    m = mul(m, transform(n.at.transform));
    alpha *= share(n.at.opacity);
    if (n.tag === 'svg' || n.tag === 'g') return n.kids.forEach((k) => walk(k, m, mine, alpha));
    const lines = linesOf(n).filter((l) => l.p.length);
    const width = Math.max(0, num(mine['stroke-width'], 1));
    const fill = paintOf(mine.fill!, lines);
    const stroke = width ? paintOf(mine.stroke!, lines) : null;
    const whole = n.tag === 'rect' && !out.length && !stroke;
    const put = (polys: Pt[][], paint: Paint | Rgba | null, a: number, evenodd: boolean, turned: boolean) => {
      if (!paint || !a || !polys.length) return;
      points += polys.reduce((t, p) => t + p.length, 0);
      if (out.length >= MAX_SHAPES || points > MAX_POINTS) throw no('The drawing has too many parts.');
      if (turned && m[0] * m[3] - m[1] * m[2] < 0) polys = polys.map((p) => [...p].reverse());
      const b = bounds(polys.map((p) => p.map((q) => on(m, q))))!;
      out.push({ polys, evenodd, m, paint, alpha: a, whole: whole && b[0] <= 0.5 && b[1] <= 0.5 && b[2] >= 63.5 && b[3] >= 63.5 });
    };
    put(lines.map((l) => l.p).filter((p) => p.length > 2), fill, alpha * share(mine['fill-opacity']), mine['fill-rule'] === 'evenodd', false);
    if (stroke) put(strokeOf(lines, width, mine['stroke-linecap']!, mine['stroke-linejoin']!, num(mine['stroke-miterlimit'], 4)), stroke, alpha * share(mine['stroke-opacity']), false, true);
  }
  const k = 64 / bw;
  walk(root, [k, 0, 0, k, -bx * k, -by * k], { fill: 'black', stroke: 'none', 'stroke-linecap': 'butt', 'stroke-linejoin': 'miter' }, 1);
  return out;
}
function bounds(polys: Pt[][]): [number, number, number, number] | null {
  let b: [number, number, number, number] | null = null;
  for (const p of polys) for (const [x, y] of p) b = b ? [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)] : [x, y, x, y];
  return b;
}

// ---------------------------------------------------------------- drawing

const DOWN = 4; // lines looked at in each pixel's height; across it is exact
/** Draws one shape onto a layer of RGBA floats (colours already times their share). */
function draw(layer: Float32Array, size: number, it: Item, fit: M, work: { left: number }) {
  const m = mul(mul([size / 64, 0, 0, size / 64, 0, 0], fit), it.m);
  const back = inverse(m);
  if (!back) return;
  // [upper y, lower y, x at the upper, x per y, direction]
  const edges: [number, number, number, number, number][] = [];
  for (const poly of it.polys) {
    const p = poly.map((q) => on(m, q));
    p.forEach((a, i) => {
      const b = p[(i + 1) % p.length]!;
      if (a[1] === b[1]) return;
      const [u, v, w] = a[1] < b[1] ? [a, b, 1] : [b, a, -1];
      if (v[1] > 0 && u[1] < size) edges.push([u[1], v[1], u[0], (v[0] - u[0]) / (v[1] - u[1]), w]);
    });
  }
  if (!edges.length) return;
  edges.sort((a, b) => a[0] - b[0]);
  const last = edges.reduce((n, e) => Math.max(n, e[1]), 0);
  const cover = new Float32Array(size + 1);
  let next = 0;
  let live: typeof edges = [];
  for (let y = Math.max(0, Math.floor(edges[0]![0])); y < Math.min(size, Math.ceil(last)); y++) {
    cover.fill(0);
    let any = false;
    for (let k = 0; k < DOWN; k++) {
      const at = y + (k + 0.5) / DOWN;
      while (next < edges.length && edges[next]![0] <= at) live.push(edges[next++]!);
      live = live.filter((e) => e[1] > at);
      if ((work.left -= live.length + 1) < 0) throw no('The drawing is too complicated.');
      const xs = live.map((e) => [e[2] + (at - e[0]) * e[3], e[4]] as Pt).sort((a, b) => a[0] - b[0]);
      let wind = 0;
      for (let i = 0; i + 1 < xs.length; i++) {
        wind += it.evenodd ? 1 : xs[i]![1];
        if (it.evenodd ? !(wind & 1) : !wind) continue;
        const [a, b] = [Math.max(0, xs[i]![0]), Math.min(size, xs[i + 1]![0])];
        if (b <= a) continue;
        any = true;
        const [ia, ib] = [Math.floor(a), Math.floor(b)];
        if (ia === ib) cover[ia]! += (b - a) / DOWN;
        else {
          cover[ia]! += (ia + 1 - a) / DOWN;
          for (let x = ia + 1; x < ib; x++) cover[x]! += 1 / DOWN;
          cover[ib]! += (b - ib) / DOWN;
        }
      }
    }
    if (!any) continue;
    for (let x = 0; x < size; x++) {
      if (!cover[x]) continue;
      const c = typeof it.paint === 'function' ? it.paint(...on(back, [x + 0.5, y + 0.5])) : it.paint;
      const a = Math.min(1, cover[x]!) * c[3] * it.alpha;
      const i = 4 * (y * size + x);
      for (let j = 0; j < 3; j++) layer[i + j] = c[j]! * a + layer[i + j]! * (1 - a);
      layer[i + 3] = a + layer[i + 3]! * (1 - a);
    }
  }
}
/** A soft shadow: three plain averages, first along, then down. */
function blur(a: Float32Array, size: number, sigma: number): Float32Array {
  const r = Math.max(1, Math.round(sigma * 0.94));
  for (const [step, line] of [[1, size], [size, 1]] as const)
    for (let turn = 0; turn < 3; turn++) {
      const out = new Float32Array(a.length);
      for (let l = 0; l < size; l++) {
        let sum = 0;
        for (let i = -r; i < size; i++) {
          if (i + r < size) sum += a[l * line + (i + r) * step]!;
          if (i - r - 1 >= 0) sum -= a[l * line + (i - r - 1) * step]!;
          if (i >= 0) out[l * line + i * step] = sum / (2 * r + 1);
        }
      }
      a = out;
    }
  return a;
}
const over = (to: Float32Array, from: Float32Array) => {
  for (let i = 0; i < to.length; i += 4) {
    const k = 1 - from[i + 3]!;
    for (let j = 0; j < 4; j++) to[i + j] = from[i + j]! + to[i + j]! * k;
  }
};

const LIGHT = '<radialGradient id="h" cx=".25" cy="0" r=".95"><stop offset="0" stop-color="#fff" stop-opacity=".5"/><stop offset=".6" stop-color="#fff" stop-opacity="0"/></radialGradient>';
const EDGE = '<linearGradient id="e" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".65"/><stop offset=".4" stop-color="#fff" stop-opacity=".08"/><stop offset="1" stop-color="#000" stop-opacity=".22"/></linearGradient>';
const ours = (inner: string) => items(readSvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${inner}</svg>`));

/** The drawing as a finished icon: on Kriya's tile, with the same room around it as the ready-made ones. */
export function drawIcon(svg: string, tile: readonly [string, string] = ['#6CCBFF', '#1B5FDC'], size = 512): Picture {
  const all = items(readSvg(svg));
  const ground = all[0]?.whole ? all.shift()! : null;
  const b = bounds(all.map((i) => i.polys.map((p) => p.map((q) => on(i.m, q)))).flat());
  if (!b) throw no('The drawing is empty.');
  const work = { left: MAX_WORK };
  const layer = () => new Float32Array(size * size * 4);
  const put = (to: Float32Array, list: Item[], fit: M = ID) => list.forEach((i) => draw(to, size, i, fit, work));

  // The tile is never see-through: its own colour lies under the one the drawing brings.
  const out = layer();
  put(out, ours(`<defs><linearGradient id="b" x1=".15" y1="0" x2=".85" y2="1"><stop offset="0" stop-color="${tile[0]}"/><stop offset="1" stop-color="${tile[1]}"/></linearGradient>${LIGHT}</defs><rect width="64" height="64" fill="url(#b)"/>`));
  if (ground) put(out, [ground]);
  put(out, ours(`<defs>${LIGHT}</defs><rect width="64" height="64" fill="url(#h)"/>`));

  // Too large, too small or off to one side: brought to the size and the middle of the ready-made ones.
  const [w, h] = [b[2] - b[0], b[3] - b[1]];
  const span = Math.max(w, h);
  if (!(span > 0)) throw no('The drawing is empty.');
  const k = b[0] < 8 || b[1] < 8 || b[2] > 56 || b[3] > 56 || span < 32 ? 43 / span : 1;
  const [mx, my] = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
  const off = k !== 1 || Math.abs(mx - 32) > 4 || Math.abs(my - 32) > 4;
  const sign = layer();
  put(sign, all, off ? [k, 0, 0, k, 32 - mx * k, 32 - my * k] : ID);

  // Can it be seen at all?
  let seen = 0;
  for (let i = 0; i < out.length; i += 4) {
    const a = sign[i + 3]!;
    if (a > 0.3 && [0, 1, 2].reduce((n, j) => n + Math.abs(sign[i + j]! - out[i + j]! * a), 0) > 90) seen++;
  }
  if (seen < size * size * 0.025) throw no('The drawing can hardly be seen on its tile.');

  const dark = blur(Float32Array.from({ length: size * size }, (_, i) => sign[4 * i + 3]!), size, (1.8 * size) / 64);
  const shadow = layer();
  const down = Math.round((2 * size) / 64);
  for (let y = down; y < size; y++)
    for (let x = 0; x < size; x++) {
      const a = dark[(y - down) * size + x]! * 0.38;
      shadow.set([11 * a, 16 * a, 48 * a, a], 4 * (y * size + x));
    }
  over(out, shadow);
  over(out, sign);
  put(out, ours(`<defs>${EDGE}</defs><rect x=".6" y=".6" width="62.8" height="62.8" rx="15.4" fill="none" stroke="url(#e)" stroke-width="1.2"/>`));

  const shape = layer();
  put(shape, ours('<rect width="64" height="64" rx="16" fill="#fff"/>'));
  const data = Buffer.alloc(size * size * 4);
  for (let i = 0; i < data.length; i += 4) {
    for (let j = 0; j < 3; j++) data[i + j] = Math.max(0, Math.min(255, Math.round(out[i + j]!)));
    data[i + 3] = Math.round(shape[i + 3]! * 255);
  }
  return { size, data };
}
