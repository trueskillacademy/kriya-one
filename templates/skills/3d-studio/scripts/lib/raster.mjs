// Draws a design to PNG without a browser or graphics card, so the assistant can look at it.
import zlib from 'node:zlib';
import { apply, turnOnly } from '../../runtime/app/maths.js';

export const VIEWS = { iso: [-35, 25], back: [145, 25], front: [0, 0], side: [90, 0], left: [-90, 0], top: [0, 89.99], under: [-35, -30] }; // turn, tilt in degrees
const hex = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));

export function render(items, { view = 'iso', width = 900, height = 700, cut = null, lines = true, zoom = 1, focus = null, clear = false } = {}) {
  const S = 2, W = width * S, H = height * S, [turn, tilt] = (Array.isArray(view) ? view : VIEWS[view]).map(d => d * Math.PI / 180);
  const right = [Math.cos(turn), Math.sin(turn), 0], fwd = [-Math.sin(turn) * Math.cos(tilt), Math.cos(turn) * Math.cos(tilt), -Math.sin(tilt)];
  const up = [right[1] * fwd[2] - right[2] * fwd[1], right[2] * fwd[0] - right[0] * fwd[2], right[0] * fwd[1] - right[1] * fwd[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], ax = cut ? 'xyz'.indexOf(cut.axis) : -1;
  const world = items.map(it => { const n = it.mesh.positions.length / 3, w = new Float32Array(n * 3), s = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { const q = apply(it.matrix, it.mesh.positions[3 * i], it.mesh.positions[3 * i + 1], it.mesh.positions[3 * i + 2]); w.set(q, 3 * i); s.set([dot(q, right), dot(q, up), dot(q, fwd)], 3 * i); } return { w, s }; });
  const lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
  world.forEach(({ s }, k) => { if (focus && !focus.includes(items[k].id)) return; for (let i = 0; i < s.length; i += 3) for (let j = 0; j < 2; j++) { lo[j] = Math.min(lo[j], s[i + j]); hi[j] = Math.max(hi[j], s[i + j]); } });
  const k = zoom * .9 * Math.min(W / (hi[0] - lo[0] || 1), H / (hi[1] - lo[1] || 1)), cx = (lo[0] + hi[0]) / 2, cy = (lo[1] + hi[1]) / 2;
  const X = v => W / 2 + (v - cx) * k, Y = v => H / 2 - (v - cy) * k;
  const z = new Float32Array(W * H).fill(Infinity), rgb = new Uint8Array(W * H * 3).fill(250), light = [-.3, .5, -1.05], L = Math.hypot(...light);
  items.forEach((it, n) => {
    const { w, s } = world[n], c = hex(it.colour), idx = it.mesh.index, N = it.mesh.normals;
    for (let t = 0; t < idx.length; t += 3) {
      const v = [idx[t], idx[t + 1], idx[t + 2]], p = v.map(i => [X(s[3 * i]), Y(s[3 * i + 1]), s[3 * i + 2]]);
      const area = (p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[1][1] - p[0][1]) * (p[2][0] - p[0][0]); if (Math.abs(area) < 1e-9) continue;
      const inside = area > 0; // seen from behind: only visible through a cut
      if (inside && !cut) continue;
      const sh = v.map(i => { const q = turnOnly(it.matrix, N[3 * i], N[3 * i + 1], N[3 * i + 2]), a = [dot(q, right), dot(q, up), dot(q, fwd)]; return .42 + .58 * Math.max(0, (a[0] * light[0] + a[1] * light[1] + a[2] * light[2]) / L); });
      const x0 = Math.max(0, Math.floor(Math.min(p[0][0], p[1][0], p[2][0]))), x1 = Math.min(W - 1, Math.ceil(Math.max(p[0][0], p[1][0], p[2][0])));
      const y0 = Math.max(0, Math.floor(Math.min(p[0][1], p[1][1], p[2][1]))), y1 = Math.min(H - 1, Math.ceil(Math.max(p[0][1], p[1][1], p[2][1])));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const px = x + .5, py = y + .5;
        const b0 = ((p[1][0] - px) * (p[2][1] - py) - (p[1][1] - py) * (p[2][0] - px)) / area, b1 = ((p[2][0] - px) * (p[0][1] - py) - (p[2][1] - py) * (p[0][0] - px)) / area, b2 = 1 - b0 - b1;
        if (b0 < 0 || b1 < 0 || b2 < 0) continue;
        const d = b0 * p[0][2] + b1 * p[1][2] + b2 * p[2][2], o = y * W + x; if (d >= z[o]) continue;
        if (cut) { const q = b0 * w[3 * v[0] + ax] + b1 * w[3 * v[1] + ax] + b2 * w[3 * v[2] + ax]; if (cut.flip ? q < cut.at : q > cut.at) continue; }
        z[o] = d; const g = inside ? .62 : b0 * sh[0] + b1 * sh[1] + b2 * sh[2], hatch = inside && ((x + y) % 16 < 3) ? .75 : 1;
        for (let j = 0; j < 3; j++) rgb[3 * o + j] = Math.min(255, c[j] * g * 1.12 * hatch);
      }
    }
  });
  if (lines) { const eps = (hi[0] - lo[0] + hi[1] - lo[1]) * .0012; items.forEach(it => { const l = it.mesh.lines, m = it.matrix; for (let i = 0; i + 5 < l.length; i += 6) {
    const a = apply(m, l[i], l[i + 1], l[i + 2]), b = apply(m, l[i + 3], l[i + 4], l[i + 5]);
    const A = [X(dot(a, right)), Y(dot(a, up)), dot(a, fwd)], B = [X(dot(b, right)), Y(dot(b, up)), dot(b, fwd)], n = Math.ceil(Math.max(Math.abs(A[0] - B[0]), Math.abs(A[1] - B[1]))) || 1;
    for (let j = 0; j <= n; j++) { const f = j / n, x = Math.round(A[0] + (B[0] - A[0]) * f), y = Math.round(A[1] + (B[1] - A[1]) * f); if (x < 0 || y < 0 || x >= W || y >= H) continue;
      if (cut) { const q = a[ax] + (b[ax] - a[ax]) * f; if (cut.flip ? q < cut.at : q > cut.at) continue; }
      const o = y * W + x; if (A[2] + (B[2] - A[2]) * f - eps < z[o]) for (let c = 0; c < 3; c++) rgb[3 * o + c] = rgb[3 * o + c] * .45; }
  } }); }
  if (clear) { // see-through background, for the preview the page shows while it loads
    const out = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const c = [0, 0, 0]; let n = 0; for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) { const o = (y * S + j) * W + x * S + i; if (z[o] === Infinity) continue; n++; for (let q = 0; q < 3; q++) c[q] += rgb[3 * o + q]; } if (n) out.set([...c.map(v => (v / n) & 0xf8), n * 255 / (S * S)], 4 * (y * width + x)); }
    return png(out, width, height, 4);
  }
  const out = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let c = 0; c < 3; c++) { let v = 0; for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) v += rgb[3 * ((y * S + j) * W + x * S + i) + c]; out[3 * (y * width + x) + c] = v / (S * S); }
  return png(out, width, height);
}
function png(rgb, w, h, ch = 3) {
  const raw = Buffer.alloc((w * ch + 1) * h); for (let y = 0; y < h; y++) Buffer.from(rgb.buffer, y * w * ch, w * ch).copy(raw, y * (w * ch + 1) + 1);
  const chunk = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length, 0); b.write(t, 4, 'latin1'); d.copy(b, 8); b.writeUInt32BE(zlib.crc32(b.subarray(4, 8 + d.length)) >>> 0, 8 + d.length); return b; };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.set([8, ch === 4 ? 6 : 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
