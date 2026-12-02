// Tiny SVG helpers for the architecture map (scripts/arch-map.mjs): a sequence diagram and a box diagram, drawn
// with classes only, so the page's theme (or, in a standalone .svg, prefers-color-scheme) colours them.
// No dependencies; text is measured by an average glyph width, which is good enough for labels we write ourselves.

export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const CHAR = { 11: 5.9, 12: 6.4, 13: 6.9, 14: 7.5, 15: 8 };
/** Break text into lines of at most `width` px at `size` px (words kept whole; "\n" forces a break). */
export function wrap(text, width, size = 12) {
  const max = Math.max(6, Math.floor(width / (CHAR[size] ?? size * 0.54)));
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const word of para.split(' ')) {
      if (line && (line + ' ' + word).length > max) (out.push(line), (line = word));
      else line = line ? `${line} ${word}` : word;
    }
    out.push(line);
  }
  return out;
}

const lines = (ls, x, y, cls, size, anchor = 'middle', lh = size + 3) =>
  `<text class="${cls}" x="${x}" y="${y}" font-size="${size}" text-anchor="${anchor}">${ls.map((l, i) => `<tspan x="${x}" dy="${i ? lh : 0}">${esc(l)}</tspan>`).join('')}</text>`;

/** The colours, as CSS custom properties: light by default, dark by media query (standalone files) . */
export const PALETTE = `
  --d-bg: #ffffff; --d-ink: #0b1433; --d-muted: #5b6478; --d-line: #a9b3ce; --d-soft: #eef1f8; --d-accent: #c26a00;
  --d-ui: #e8efff; --d-ui-b: #4868da; --d-srv: #ecebff; --d-srv-b: #5b4bd6; --d-eng: #fff1d6; --d-eng-b: #c98a14;
  --d-store: #e3f4ea; --d-store-b: #1f8a5b; --d-ext: #f1f2f5; --d-ext-b: #8a92a6; --d-host: #dff3f3; --d-host-b: #0b7a7a;`;
export const PALETTE_DARK = `
  --d-bg: #0e1014; --d-ink: #e8ebf5; --d-muted: #a0a8bd; --d-line: #4a5268; --d-soft: #171a21; --d-accent: #f5a524;
  --d-ui: #15203f; --d-ui-b: #6f8cf0; --d-srv: #1d1a3d; --d-srv-b: #8f82f5; --d-eng: #33260a; --d-eng-b: #e0a53a;
  --d-store: #0f2a1e; --d-store-b: #3fbf87; --d-ext: #1a1d24; --d-ext-b: #6d7588; --d-host: #0c2a2b; --d-host-b: #35b3b3;`;

export const SVG_CSS = `
  .d-t { fill: var(--d-ink); font-family: "IBM Plex Sans", system-ui, -apple-system, "Segoe UI", sans-serif; }
  .d-m { fill: var(--d-muted); font-family: "IBM Plex Sans", system-ui, -apple-system, "Segoe UI", sans-serif; }
  .d-b { font-weight: 700; }
  .d-mono { font-family: "IBM Plex Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace; }
  .d-box { stroke-width: 1.5; }
  .k-ui { fill: var(--d-ui); stroke: var(--d-ui-b); } .k-srv { fill: var(--d-srv); stroke: var(--d-srv-b); }
  .k-eng { fill: var(--d-eng); stroke: var(--d-eng-b); } .k-store { fill: var(--d-store); stroke: var(--d-store-b); }
  .k-ext { fill: var(--d-ext); stroke: var(--d-ext-b); } .k-host { fill: var(--d-host); stroke: var(--d-host-b); }
  .k-group { fill: var(--d-soft); stroke: var(--d-line); stroke-dasharray: 5 4; }
  .d-life { stroke: var(--d-line); stroke-width: 1.2; stroke-dasharray: 3 5; }
  .d-arr { stroke: var(--d-ink); stroke-width: 1.5; fill: none; }
  .d-arr.dash { stroke-dasharray: 6 4; }
  .d-head { fill: var(--d-ink); }
  .d-num { fill: var(--d-accent); } .d-num-t { fill: var(--d-bg); font: 700 11px "IBM Plex Mono", ui-monospace, monospace; }
  .d-note { fill: var(--d-soft); stroke: var(--d-line); }
  .d-lblbg { fill: var(--d-bg); opacity: .92; }`;

const open = (w, h, title, desc, standalone) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(title)}"${standalone ? ` width="${w}" height="${h}"` : ''}>` +
  `<title>${esc(title)}</title>${desc ? `<desc>${esc(desc)}</desc>` : ''}` +
  (standalone ? `<style>svg {${PALETTE}} @media (prefers-color-scheme: dark) { svg {${PALETTE_DARK}} }${SVG_CSS}</style><rect width="${w}" height="${h}" fill="var(--d-bg)"/>` : '') +
  `<defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="d-head" d="M0 0 10 5 0 10z"/></marker></defs>`;

/**
 * A sequence diagram. lanes: [{ t: title, s: subtitle, k: kind }]; steps: [{ a, b, t, dash? }] with lane indexes
 * (a === b: something that lane does by itself, drawn as a note on its lifeline).
 */
export function seq({ title, desc, lanes, steps, width = 1200, standalone = false }) {
  const n = lanes.length;
  const lw = width / n;
  const cx = (i) => lw * i + lw / 2;
  const headH = 58;
  let y = headH + 34;
  let body = '';
  steps.forEach((s, i) => {
    const num = i + 1;
    if (s.a === s.b) {
      const w = Math.min(lw * 1.5, 300);
      const ls = wrap(s.t, w - 40, 12);
      const h = ls.length * 15 + 14;
      const x = Math.max(6, Math.min(cx(s.a) - w / 2, width - w - 6));
      body += `<rect class="d-note" x="${x}" y="${y - 12}" width="${w}" height="${h}" rx="8"/>` +
        `<circle class="d-num" cx="${x + 15}" cy="${y - 12 + h / 2}" r="9"/><text class="d-num-t" x="${x + 15}" y="${y - 8 + h / 2}" text-anchor="middle">${num}</text>` +
        lines(ls, x + 30, y + 5, 'd-t', 12, 'start');
      y += h + 22;
      return;
    }
    const x1 = cx(s.a);
    const x2 = cx(s.b);
    const span = Math.abs(x2 - x1);
    const ls = wrap(s.t, Math.max(span - 44, 150), 12);
    const mid = (x1 + x2) / 2;
    const th = ls.length * 15;
    const widest = Math.max(...ls.map((l) => l.length)) * 6.4 + 34;
    const lx = Math.max(widest / 2 + 4, Math.min(mid, width - widest / 2 - 4));
    body += `<rect class="d-lblbg" x="${lx - widest / 2}" y="${y - 12}" width="${widest}" height="${th + 2}" rx="4"/>` +
      `<circle class="d-num" cx="${lx - widest / 2 + 11}" cy="${y - 4}" r="9"/><text class="d-num-t" x="${lx - widest / 2 + 11}" y="${y}" text-anchor="middle">${num}</text>` +
      lines(ls, lx + 11, y, 'd-t', 12) +
      `<line class="d-arr${s.dash ? ' dash' : ''}" x1="${x1 + (x2 > x1 ? 3 : -3)}" y1="${y + th - 2}" x2="${x2 + (x2 > x1 ? -4 : 4)}" y2="${y + th - 2}" marker-end="url(#ah)"/>`;
    y += th + 30;
  });
  const height = y + 6;
  let head = '';
  lanes.forEach((l, i) => {
    head += `<line class="d-life" x1="${cx(i)}" y1="${headH}" x2="${cx(i)}" y2="${height - 6}"/>`;
  });
  let top = '';
  lanes.forEach((l, i) => {
    const w = Math.min(lw - 14, 210);
    top += `<rect class="d-box k-${l.k ?? 'srv'}" x="${cx(i) - w / 2}" y="6" width="${w}" height="${headH - 8}" rx="10"/>` +
      lines(wrap(l.t, w - 10, 13).slice(0, 1), cx(i), l.s ? 27 : 36, 'd-t d-b', 13) +
      (l.s ? lines(wrap(l.s, w - 8, 11).slice(0, 1), cx(i), 44, 'd-m d-mono', 11) : '');
  });
  return `${open(width, height, title, desc, standalone)}${head}${body}${top}</svg>`;
}

/**
 * A box diagram on a fixed canvas. boxes: [{ x, y, w, h, t, s?, k, items?: [chips] }]; groups: dashed frames with a
 * label; arrows: [{ from: [x, y], to: [x, y], t?, dash?, via?: [[x, y]…] }].
 */
export function boxes({ title, desc, width = 1200, height, groups = [], boxes: bs = [], arrows = [], standalone = false }) {
  let out = open(width, height, title, desc, standalone);
  for (const g of groups) {
    out += `<rect class="d-box k-group" x="${g.x}" y="${g.y}" width="${g.w}" height="${g.h}" rx="14"/>` +
      `<text class="d-m d-mono" x="${g.x + 14}" y="${g.y + 20}" font-size="11.5" letter-spacing=".06em">${esc(g.t.toUpperCase())}</text>`;
  }
  for (const a of arrows) {
    const pts = [a.from, ...(a.via ?? []), a.to];
    out += `<polyline class="d-arr${a.dash ? ' dash' : ''}" points="${pts.map((p) => p.join(',')).join(' ')}" marker-end="url(#ah)"${a.both ? ' marker-start="url(#ah)"' : ''}/>`;
    if (a.t) {
      const [p, q] = a.at ? [a.at, a.at] : [pts[Math.floor((pts.length - 1) / 2)], pts[Math.floor((pts.length - 1) / 2) + 1]];
      const ls = wrap(a.t, a.tw ?? 170, 11);
      const mx = (p[0] + q[0]) / 2;
      const my = (p[1] + q[1]) / 2 - (ls.length - 1) * 7;
      const w = Math.max(...ls.map((l) => l.length)) * 5.9 + 10;
      out += `<rect class="d-lblbg" x="${mx - w / 2}" y="${my - 11}" width="${w}" height="${ls.length * 14 + 4}" rx="4"/>` + lines(ls, mx, my, 'd-m', 11, 'middle', 14);
    }
  }
  for (const b of bs) {
    out += `<rect class="d-box k-${b.k}" x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="12"/>`;
    const tl = wrap(b.t, b.w - 16, 14);
    out += lines(tl, b.x + b.w / 2, b.y + 24, 'd-t d-b', 14);
    let yy = b.y + 24 + tl.length * 17;
    if (b.s) {
      const sl = wrap(b.s, b.w - 20, 12);
      out += lines(sl, b.x + b.w / 2, yy, 'd-m', 12);
      yy += sl.length * 15 + 4;
    }
    if (b.items) {
      // Chips: small mono labels in rows.
      let cxp = b.x + 12;
      let cy = yy + 2;
      for (const it of b.items) {
        const w = it.length * 6.3 + 14;
        if (cxp + w > b.x + b.w - 10) ((cxp = b.x + 12), (cy += 24));
        out += `<rect x="${cxp}" y="${cy - 13}" width="${w}" height="19" rx="5" fill="var(--d-bg)" stroke="var(--d-line)"/>` +
          `<text class="d-t d-mono" x="${cxp + 7}" y="${cy + 1}" font-size="10.5">${esc(it)}</text>`;
        cxp += w + 6;
      }
    }
  }
  return `${out}</svg>`;
}
