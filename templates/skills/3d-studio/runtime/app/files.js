// STL and 3MF writers, and the watertight test. No CAD engine needed.
import { zipSync, strToU8 } from '../vendor/fflate.js';
import { apply } from './maths.js';

/** Join points that are the same place, drop collapsed triangles. */
export function weld(mesh, grid = 1e-4) {
  const map = new Map(), pos = [], idx = [], to = new Uint32Array(mesh.positions.length / 3);
  for (let i = 0; i < to.length; i++) {
    const x = mesh.positions[3 * i], y = mesh.positions[3 * i + 1], z = mesh.positions[3 * i + 2];
    const k = Math.round(x / grid) + '_' + Math.round(y / grid) + '_' + Math.round(z / grid);
    let n = map.get(k); if (n === undefined) { n = pos.length / 3; map.set(k, n); pos.push(x, y, z); } to[i] = n;
  }
  for (let i = 0; i < mesh.index.length; i += 3) { const a = to[mesh.index[i]], b = to[mesh.index[i + 1]], c = to[mesh.index[i + 2]]; if (a !== b && b !== c && a !== c) idx.push(a, b, c); }
  return { positions: Float32Array.from(pos), index: Uint32Array.from(idx) };
}
/** Closed when every edge is used by triangles running both ways equally often. */
export function watertight(mesh) {
  const n = mesh.positions.length / 3, e = new Map(); let open = 0, vol = 0; const p = mesh.positions;
  for (let i = 0; i < mesh.index.length; i += 3) {
    const t = [mesh.index[i], mesh.index[i + 1], mesh.index[i + 2]];
    for (let k = 0; k < 3; k++) { const a = t[k], b = t[(k + 1) % 3], key = a < b ? a * n + b : b * n + a; e.set(key, (e.get(key) || 0) + (a < b ? 1 : -1)); }
    const [a, b, c] = t.map(v => v * 3);
    vol += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6;
  }
  for (const v of e.values()) if (v) open++;
  return { closed: open === 0 && vol > 0, open, volume: vol, triangles: mesh.index.length / 3 };
}
export function merge(list) {
  let v = 0, t = 0; for (const { mesh } of list) { v += mesh.positions.length; t += mesh.index.length; }
  const positions = new Float32Array(v), index = new Uint32Array(t); let vo = 0, to = 0;
  for (const { mesh, matrix } of list) {
    for (let i = 0; i < mesh.positions.length; i += 3) positions.set(apply(matrix, mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]), vo + i);
    for (let i = 0; i < mesh.index.length; i++) index[to + i] = mesh.index[i] + vo / 3;
    vo += mesh.positions.length; to += mesh.index.length;
  }
  return { positions, index };
}
export function writeStl(mesh, title = 'part') {
  const n = mesh.index.length / 3, buf = new ArrayBuffer(84 + 50 * n), d = new DataView(buf), p = mesh.positions;
  const head = strToU8(('3d-studio ' + title).replace(/[^\x20-\x7e]/g, '').slice(0, 79)); new Uint8Array(buf).set(head); d.setUint32(80, n, true);
  for (let i = 0, o = 84; i < mesh.index.length; i += 3, o += 50) {
    const [a, b, c] = [0, 1, 2].map(k => mesh.index[i + k] * 3), u = [0, 1, 2].map(k => p[b + k] - p[a + k]), w = [0, 1, 2].map(k => p[c + k] - p[a + k]);
    const nn = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...nn) || 1;
    nn.forEach((x, k) => d.setFloat32(o + 4 * k, x / l, true));
    [a, b, c].forEach((q, j) => { for (let k = 0; k < 3; k++) d.setFloat32(o + 12 + 12 * j + 4 * k, p[q + k], true); });
  }
  return new Uint8Array(buf);
}
export function readStl(bytes) {
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), n = d.getUint32(80, true), positions = new Float32Array(n * 9), index = Uint32Array.from({ length: n * 3 }, (_, i) => i);
  for (let i = 0; i < n; i++) for (let k = 0; k < 9; k++) positions[i * 9 + k] = d.getFloat32(84 + 50 * i + 12 + 4 * k, true);
  return { positions, index };
}
const esc = s => String(s).replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
const num = v => String(+v.toFixed(5));
/** One object per part, so names and colours survive; parts with the same shape share its mesh. */
export function write3mf(meshes, parts, title = 'design') {
  const colours = [...new Set(parts.map(p => p.colour))], obj = [], items = []; let id = 2; const shapeId = new Map();
  for (const [s, m] of meshes) {
    const sid = id++; shapeId.set(s, sid); const v = [], t = [];
    for (let i = 0; i < m.positions.length; i += 3) v.push(`<vertex x="${num(m.positions[i])}" y="${num(m.positions[i + 1])}" z="${num(m.positions[i + 2])}"/>`);
    for (let i = 0; i < m.index.length; i += 3) t.push(`<triangle v1="${m.index[i]}" v2="${m.index[i + 1]}" v3="${m.index[i + 2]}"/>`);
    const p = parts.find(q => q.shape === s);
    obj.push(`<object id="${sid}" type="model" name="${esc(p.name)}" pid="1" pindex="${colours.indexOf(p.colour)}"><mesh><vertices>${v.join('')}</vertices><triangles>${t.join('')}</triangles></mesh></object>`);
  }
  for (const p of parts) { const m = p.matrix; items.push(`<item objectid="${shapeId.get(p.shape)}" partnumber="${esc(p.id)}" transform="${[0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14].map(k => num(m[k])).join(' ')}"/>`); }
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><metadata name="Title">${esc(title)}</metadata><metadata name="Application">3d-studio</metadata><resources><basematerials id="1">${colours.map((c, i) => `<base name="Colour ${i + 1}" displaycolor="${c.toUpperCase()}"/>`).join('')}</basematerials>${obj.join('')}</resources><build>${items.join('')}</build></model>`;
  return zipSync({
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'),
    '3D/3dmodel.model': strToU8(xml),
  }, { level: 6 });
}
/** Reads back what write3mf made, for checking. */
export function read3mf(xml) {
  const out = []; for (const o of xml.matchAll(/<object id="(\d+)"[^>]*>(.*?)<\/object>/gs)) {
    const positions = [], index = [];
    for (const v of o[2].matchAll(/<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"/g)) positions.push(+v[1], +v[2], +v[3]);
    for (const t of o[2].matchAll(/<triangle v1="(\d+)" v2="(\d+)" v3="(\d+)"/g)) index.push(+t[1], +t[2], +t[3]);
    out.push({ id: +o[1], mesh: { positions: Float32Array.from(positions), index: Uint32Array.from(index) } });
  }
  return { objects: out, items: (xml.match(/<item /g) || []).length };
}
