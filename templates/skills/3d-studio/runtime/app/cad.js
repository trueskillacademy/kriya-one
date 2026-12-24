// The CAD core, used both by scripts/build.mjs (Node) and by cad-worker.js (browser).
// It turns a design's build(params, cad) into parts, meshes, checks and files. Millimetres, Z up.
import { library } from './libs.js';
import { matrixOf, apply, IDENTITY } from './maths.js';
import { writeStl, write3mf, weld, merge } from './files.js';

const r = await library('replicad'); // occt.js stays a plain file: it finds its way by its own address

export const MATERIALS = { // colour, density g/cm3, look
  pla: ['#e8e9ec', 1.24, 'matt'], petg: ['#dfe3ea', 1.27, 'matt'], tpu: ['#3a3d45', 1.21, 'matt'],
  steel: ['#8d95a3', 7.85, 'metal'], stainless: ['#b4bac4', 7.9, 'metal'], aluminium: ['#c3c8d0', 2.7, 'metal'],
  brass: ['#c9a55a', 8.5, 'metal'], rubber: ['#2b2d33', 1.15, 'matt'], wood: ['#b98d5d', 0.65, 'matt'],
  plywood: ['#c9a477', 0.6, 'matt'], acrylic: ['#a9cfe8', 1.18, 'clear'], glass: ['#bcd9e6', 2.5, 'clear'],
  board: ['#1f6b4a', 1.85, 'matt'], plastic: ['#40454f', 1.1, 'matt'], generic: ['#9aa3b5', 1, 'matt'],
};

let oc = null, memory = null;
export async function loadEngine(wasmBinary) {
  if (oc) return; const { default: initOcct } = await import('../vendor/occt.js');
  oc = await new Promise((ok, bad) => initOcct({ print() {}, printErr() {},
    instantiateWasm(imports, done) { WebAssembly.instantiate(wasmBinary, imports).then(w => { memory = [...Object.values(w.instance.exports), ...Object.values(imports).flatMap(x => Object.values(x))].find(x => x instanceof WebAssembly.Memory); done(w.instance, w.module); }, bad); return {}; } }).then(ok, bad));
  r.setOC(oc);
}
export const heapMB = () => Math.round((memory?.buffer.byteLength || 0) / 1e6);

// replicad's moves use up the shape they are called on. Work on a copy instead, so a shape can be placed many times.
for (const name of ['translate', 'rotate', 'mirror', 'scale']) { const move = r.Shape.prototype[name]; r.Shape.prototype[name] = function (...a) { return move.apply(this.clone(), a); }; }

// ---- kit handed to model.js as `cad` ----
const rad = d => d * Math.PI / 180;
const box = (w, d, h) => r.makeBox([-w / 2, -d / 2, 0], [w / 2, d / 2, h]);
const cyl = (dia, h) => r.makeCylinder(dia / 2, h);
const cone = (d1, d2, h) => r.draw([0, 0]).lineTo([d1 / 2, 0]).lineTo([Math.max(d2 / 2, 1e-3), h]).lineTo([0, h]).close().sketchOnPlane('XZ').revolve();
const tube = (outer, inner, h) => cyl(outer, h).cut(cyl(inner, h + 2).translate([0, 0, -1]));
const slab = (w, d, h, radius = 0) => (radius > 0 ? r.drawRoundedRectangle(w, d, radius) : r.drawRectangle(w, d)).sketchOnPlane('XY').extrude(h);
function outline(points) { let p = r.draw(points[0]); for (const q of points.slice(1)) p = p.lineTo(q); return p.close(); }
const prism = (points, h, plane = 'XY') => outline(points).sketchOnPlane(plane).extrude(h);
/** Turn a profile of [radius, z] points around Z. */
const lathe = points => outline(points).sketchOnPlane('XZ').revolve();
const all = (...s) => { s = s.flat(9).filter(Boolean); let a = s[0]; for (const b of s.slice(1)) a = a.fuse(b); return a; };
const cut = (a, ...s) => { for (const b of s.flat(9).filter(Boolean)) a = a.cut(b); return a; };
/** Several solids as one part without joining them: fast for grids of bars or holes. */
const group = (...s) => r.makeCompound(s.flat(9).filter(Boolean));
/** Involute spur gear, bottom at z = 0. A tooth is centred on +X; turn it by 180/teeth to mesh. */
function gear({ teeth: z, module: m, width, bore = 0, pressure = 20, backlash = 0.1, fine = 3 }) {
  const rp = m * z / 2, rb = rp * Math.cos(rad(pressure)), ra = rp + m, rf = rp - 1.25 * m;
  const inv = a => Math.tan(a) - a, half = Math.PI / 2 / z - backlash / 2 / rp, start = Math.max(rb, rf);
  const at = R => half + inv(rad(pressure)) - inv(Math.acos(Math.min(1, rb / R)));
  const P = (R, a) => [R * Math.cos(a), R * Math.sin(a)], step = 2 * Math.PI / z;
  const radii = Array.from({ length: fine + 1 }, (_, i) => start + (ra - start) * i / fine);
  let pen = null; const go = q => { pen = pen ? pen.lineTo(q) : r.draw(q); };
  for (let i = 0; i < z; i++) {
    const c = i * step;
    if (rf < start - 1e-6) go(P(rf, c - at(start)));
    for (const R of radii) go(P(R, c - at(R)));
    for (const R of [...radii].reverse()) go(P(R, c + at(R)));
    if (rf < start - 1e-6) go(P(rf, c + at(start)));
  }
  const g = pen.close().sketchOnPlane('XY').extrude(width);
  return bore ? g.cut(cyl(bore, width + 2).translate([0, 0, -1])) : g;
}
/** Deep-groove ball bearing as three simple bodies would be heavy: rings with a recess on each side. */
const bearing = (od, id, w) => { const t = (od - id) / 2, a = id / 2 + t * .3, b = od / 2 - t * .3, k = w * .1;
  return lathe([[id / 2, 0], [a, 0], [a, k], [b, k], [b, 0], [od / 2, 0], [od / 2, w], [b, w], [b, w - k], [a, w - k], [a, w], [id / 2, w]]); };
/** Metric cap screw, head up, underside of the head at z = 0, shank down. */
const screw = (d, len) => cut(all(cyl(d * 1.5, d), cyl(d, len + .01).translate([0, 0, -len])), r.drawPolysides(d * .48, 6).sketchOnPlane('XY', d * .45).extrude(d));
const nut = d => r.drawPolysides(d * .92, 6).sketchOnPlane('XY').extrude(d * .8).cut(cyl(d, d + 2).translate([0, 0, -1]));
/** Keeps a shape between rebuilds: once('motor', () => ...). Put every value the shape depends on in the key. */
const kept = new Map();
function once(key, make) { let s = kept.get(key); if (s) kept.delete(key); else s = make(); kept.set(key, s); if (kept.size > 160) kept.delete(kept.keys().next().value); return s; }
export const cad = { r, once, box, cyl, cone, tube, slab, outline, prism, lathe, all, cut, group, gear, bearing, screw, nut, rad };

// ---- parameters ----
export function readParams(defs, given = {}) {
  const out = {};
  for (const [k, d] of Object.entries(defs || {})) {
    let v = given[k] ?? d.value;
    if (d.type === 'choice') { if (!d.options.some(o => o.value === v)) v = d.value; }
    else if (d.type === 'switch') v = !!v;
    else { v = Number(v); if (!Number.isFinite(v)) v = d.value; v = Math.min(d.max, Math.max(d.min, v)); }
    out[k] = v;
  }
  return out;
}

// ---- building ----
export function buildModel(design, given) {
  const params = readParams(design.params, given);
  const out = design.build(params, cad);
  if (!out || !Array.isArray(out.parts) || !out.parts.length) throw new Error('build() must return { parts: [...] } with at least one part');
  const shapes = [], ids = new Set();
  const parts = out.parts.filter(Boolean).map((p, i) => {
    if (!p.id || !/^[a-z0-9-]+$/.test(p.id)) throw new Error(`part ${i + 1}: id must be lower-case letters, digits and hyphens (got ${JSON.stringify(p.id)})`);
    if (ids.has(p.id)) throw new Error(`two parts share the id "${p.id}"`); ids.add(p.id);
    if (!p.shape?.wrapped) throw new Error(`part "${p.id}" has no shape`);
    if (p.kind && !['print', 'make', 'buy', 'context'].includes(p.kind)) throw new Error(`part "${p.id}": kind must be print, make, buy or context`);
    if (p.material && !MATERIALS[p.material]) throw new Error(`part "${p.id}": unknown material "${p.material}". Use one of: ${Object.keys(MATERIALS).join(', ')}`);
    let s = shapes.indexOf(p.shape); if (s < 0) s = shapes.push(p.shape) - 1;
    const mat = MATERIALS[p.material || 'generic'];
    return { id: p.id, name: p.name || p.id, group: p.group || '', kind: p.kind || 'make', material: p.material || 'generic',
      colour: p.colour || mat[0], look: p.look || mat[2], shape: s, matrix: matrixOf(p.at, p.turn), explode: p.explode || null,
      hidden: !!p.hidden, note: p.note || '', body: p.body || '', grams: p.grams ?? null, spec: p.spec || '' };
  });
  const has = new Set(parts.map(p => p.id)); for (const f of out.findings || []) for (const id of f.parts || []) if (!has.has(id)) throw new Error(`finding "${String(f.text).slice(0, 40)}" names a part that is not there: "${id}"`);
  return { params, parts, shapes, findings: out.findings || [], extras: (out.extras || []).map(e => ({ centre: [0, 0, 0], why: '', ...e })), facts: out.facts || {}, allow: out.allow || [], gaps: out.gaps || [] };
}
function matrixTrsf(m) { const t = new oc.gp_Trsf(); t.SetValues(m[0], m[4], m[8], m[12], m[1], m[5], m[9], m[13], m[2], m[6], m[10], m[14]); return t; }
/** The part in place. Shares geometry with the original, so files stay small. */
export function placed(model, part) {
  const t = matrixTrsf(part.matrix), l = new oc.TopLoc_Location(t), w = model.shapes[part.shape].wrapped.Moved(l, false);
  l.delete?.(); t.delete?.();
  return r.cast(w);
}
export function meshShape(shape, { tolerance = .15, angle = .35, edges = true } = {}) {
  const m = shape.mesh({ tolerance, angularTolerance: angle });
  const out = { positions: Float32Array.from(m.vertices), normals: Float32Array.from(m.normals), index: Uint32Array.from(m.triangles), lines: new Float32Array(0), starts: new Uint32Array(0) };
  if (edges) { // one polyline per CAD edge, as segment pairs, plus where each edge starts
    const e = shape.meshEdges({ tolerance, angularTolerance: angle });
    out.lines = Float32Array.from(e.lines); out.starts = Uint32Array.from(e.edgeGroups.map(g => g.start));
  }
  return out;
}
const seen = new WeakMap(), remember = (s, what, make) => { let m = seen.get(s); if (!m) seen.set(s, m = {}); return m[what] ??= make(); };
export function meshModel(model) { return model.shapes.map(s => remember(s, 'mesh', () => meshShape(s, { tolerance: Math.min(.6, Math.max(.04, sizeOf(s) / 1500)) }))); }
const sizeOf = s => { const [a, b] = s.boundingBox.bounds; return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]); };
/** Weight and balance point of every part, from its volume and material (or the grams given). */
export function massOf(model) {
  const own = model.shapes.map(s => remember(s, 'mass', () => { const q = r.measureShapeVolumeProperties(s); return { v: q.volume, c: [...q.centerOfMass] }; }));
  return model.parts.map(p => ({ id: p.id, volume: own[p.shape].v, grams: p.grams ?? own[p.shape].v / 1000 * MATERIALS[p.material][1], centre: apply(p.matrix, ...own[p.shape].c) }));
}
/** The parts with their weights, and the texts that quote weights (a fact or finding may be a function of them). */
export function describe(model) {
  const mass = massOf(model), parts = model.parts.map((p, i) => ({ ...p, grams: Math.round(mass[i].grams * 10) / 10, centre: mass[i].centre.map(v => Math.round(v * 10) / 10) }));
  const list = [...parts.filter(p => p.kind !== 'context'), ...model.extras], sum = l => l.reduce((n, p) => n + p.grams, 0) / 1000;
  const w = { kg: sum(list), of: test => sum(list.filter(test)), centre: [0, 1, 2].map(k => list.reduce((n, p) => n + p.grams * p.centre[k], 0) / 1000 / (sum(list) || 1)) }, say = t => typeof t === 'function' ? t(w) : t;
  return { parts, mass, extras: model.extras, facts: Object.fromEntries(Object.entries(model.facts).map(([k, v]) => [k, say(v)])), findings: model.findings.map(f => ({ ...f, text: say(f.text) })) };
}

// ---- files ----
/** A STEP assembly: every different shape is stored once and placed as often as it is used, with names and colours. */
function writeStep(model, parts, title) {
  const text = t => new oc.TCollection_ExtendedString(t, true), name = (label, t) => oc.TDataStd_Name.Set(label, text(t));
  const doc = new oc.TDocStd_Document(text('XmlOcaf')); oc.XCAFDoc_ShapeTool.SetAutoNaming(false);
  const tool = oc.XCAFDoc_DocumentTool.ShapeTool(doc.Main()), colours = oc.XCAFDoc_DocumentTool.ColorTool(doc.Main()), one = parts.length === 1, root = one ? null : tool.NewShape(), labels = new Map();
  if (root) name(root, title);
  const count = new Map(); for (const p of parts) count.set(p.shape, (count.get(p.shape) || 0) + 1);
  for (const p of parts) {
    let label = labels.get(p.shape);
    if (!label) { labels.set(p.shape, label = tool.AddShape(model.shapes[p.shape].wrapped, false, false)); name(label, count.get(p.shape) > 1 ? p.name.replace(/,[^,]*$/, '') : p.name);
      const n = parseInt(p.colour.slice(1), 16), c = new oc.Quantity_ColorRGBA((n >> 16) / 255, (n >> 8 & 255) / 255, (n & 255) / 255, 1); colours.SetColor(label, c, oc.XCAFDoc_ColorType.XCAFDoc_ColorSurf); }
    if (root) { const t = matrixTrsf(p.matrix), l = new oc.TopLoc_Location(t); name(tool.AddComponent(root, label, l), p.name); }
  }
  tool.UpdateAssemblies();
  const writer = new oc.STEPCAFControl_Writer(new oc.XSControl_WorkSession(), false); writer.SetColorMode(true); writer.SetNameMode(true);
  oc.Interface_Static.SetCVal('write.step.unit', 'MM'); oc.Interface_Static.SetIVal('write.surfacecurve.mode', 1); oc.Interface_Static.SetIVal('write.step.assembly', 2); oc.Interface_Static.SetIVal('write.step.schema', 5);
  try { if (!writer.Perform(doc, 'out.step', new oc.Message_ProgressRange())) throw new Error('could not write the STEP file'); const b = oc.FS.readFile('/out.step'); oc.FS.unlink('/out.step'); return new Uint8Array(b); }
  finally { writer.delete?.(); doc.delete?.(); }
}
const fine = s => meshShape(s, { tolerance: Math.min(.1, Math.max(.01, sizeOf(s) / 8000)), angle: .2, edges: false });
/** kind: stl | step | 3mf. ids: null for the whole design, one id for a single part lying as drawn. */
export async function exportFile(model, kind, ids, title) {
  const chosen = ids ? model.parts.filter(p => ids.includes(p.id)) : model.parts.filter(p => p.kind !== 'context');
  if (!chosen.length) throw new Error('no such part');
  const list = ids?.length === 1 ? [{ ...chosen[0], matrix: IDENTITY }] : chosen;
  if (kind === 'step') return writeStep(model, list, title);
  const used = [...new Set(list.map(p => p.shape))], meshes = new Map(used.map(i => [i, weld(fine(model.shapes[i]))]));
  if (kind === 'stl') return writeStl(merge(list.map(p => ({ mesh: meshes.get(p.shape), matrix: p.matrix }))), title);
  return write3mf(meshes, list, title);
}
export async function openStep(bytes) {
  const s = await r.importSTEP(new Blob([bytes])), b = s.boundingBox.bounds;
  return { min: b[0], max: b[1], volume: r.measureVolume(s), solids: s.solids.length };
}

// ---- checks ----
function triBoxes(m, k) { // each triangle's box in place, sorted along X, for a quick "could these touch?"
  const n = m.index.length / 3, w = new Float32Array(m.positions.length), b = new Float32Array(n * 6), order = Uint32Array.from({ length: n }, (_, i) => i);
  for (let i = 0; i < w.length; i += 3) w.set(apply(k, m.positions[i], m.positions[i + 1], m.positions[i + 2]), i);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { const q = [0, 1, 2].map(j => w[3 * m.index[3 * i + j] + c]); b[6 * i + c] = Math.min(...q); b[6 * i + 3 + c] = Math.max(...q); }
  order.sort((x, y) => b[6 * x] - b[6 * y]); return { b, order, w, index: m.index };
}
const undo = (m, q) => { const d = q.map((v, k) => v - m[12 + k]); return [0, 1, 2].map(c => m[4 * c] * d[0] + m[4 * c + 1] * d[1] + m[4 * c + 2] * d[2]); };
const relative = (a, b) => [undo(a, [b[12], b[13], b[14]]), ...[0, 1, 2].map(c => undo(a, [0, 1, 2].map(k => a[12 + k] + b[4 * c + k])))].flat().map(v => Math.round(v * 1e3) + 0).join();
function nearby(A, B, near) {
  const pick = (S, O) => { const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (const i of O.order) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], O.b[6 * i + c]); hi[c] = Math.max(hi[c], O.b[6 * i + 3 + c]); } return { b: S.b, order: S.order.filter(i => { for (let c = 0; c < 3; c++) if (S.b[6 * i + c] > hi[c] + near || S.b[6 * i + 3 + c] < lo[c] - near) return false; return true; }) }; };
  let a = pick(A, B), b = pick(B, a); a = pick(a, b); let j0 = 0; const live = [];
  for (const i of a.order) { while (j0 < b.order.length && b.b[6 * b.order[j0]] <= a.b[6 * i + 3] + near) live.push(b.order[j0++]);
    for (const j of live) { let hit = true; for (let c = 0; c < 3 && hit; c++) hit = a.b[6 * i + c] <= b.b[6 * j + 3 + c] + near && b.b[6 * j + c] <= a.b[6 * i + 3 + c] + near; if (hit) return true; } }
  return false;
}
/** Is a's first corner inside the closed mesh b? Counts crossings of a ray along X. */
function inside(a, b) {
  const [x, y, z] = [a.w[0], a.w[1] + 1.23e-4, a.w[2] + 2.17e-4], w = b.w, I = b.index; let n = 0;
  for (let i = 0; i < I.length; i += 3) { if (b.b[2 * i + 3] < x || b.b[2 * i + 1] > y || b.b[2 * i + 4] < y || b.b[2 * i + 2] > z || b.b[2 * i + 5] < z) continue;
    const [p, q, s] = [I[i] * 3, I[i + 1] * 3, I[i + 2] * 3], d = (w[q + 1] - w[p + 1]) * (w[s + 2] - w[p + 2]) - (w[q + 2] - w[p + 2]) * (w[s + 1] - w[p + 1]); if (!d) continue;
    const u = ((y - w[p + 1]) * (w[s + 2] - w[p + 2]) - (z - w[p + 2]) * (w[s + 1] - w[p + 1])) / d, v = ((w[q + 1] - w[p + 1]) * (z - w[p + 2]) - (w[q + 2] - w[p + 2]) * (y - w[p + 1])) / d;
    if (u >= 0 && v >= 0 && u + v <= 1 && w[p] + u * (w[q] - w[p]) + v * (w[s] - w[p]) > x) n++; }
  return n % 2 === 1;
}
export const partBox = s => s.boundingBox.bounds;
export function validShape(shape) { const a = new oc.BRepCheck_Analyzer(shape.wrapped, true, false, false); const ok = a.IsValid(); a.delete?.(); return ok; }
/** Solids sharing space, and pairs closer than `near` without touching. */
export function fitCheck(model, { near = 3, tiny = .5 } = {}) {
  const meshes = meshModel(model), items = model.parts.filter(p => p.kind !== 'context').map(p => { const s = placed(model, p); return { p, s, b: partBox(s), t: triBoxes(meshes[p.shape], p.matrix) }; });
  const done = new Map(), overlaps = [], close = [], touching = new Set(); let pairs = 0;
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
    const a = items[i], b = items[j];
    if ([0, 1, 2].some(k => a.b[0][k] > b.b[1][k] + near || b.b[0][k] > a.b[1][k] + near)) continue;
    if (!nearby(a.t, b.t, near + 1.2) && !inside(a.t, b.t) && !inside(b.t, a.t)) continue; // the slow, exact test only where meshes come close
    pairs++; const kind = `${a.p.shape} ${b.p.shape} ${relative(a.p.matrix, b.p.matrix)}`, back = done.get(kind);
    const d = back ? back.d : r.measureDistanceBetween(a.s, b.s); const res = back || { d, v: 0, size: null, mid: null }; if (!back) done.set(kind, res);
    if (d > near) continue;
    if (d < .6) { touching.add(a.p.id); touching.add(b.p.id); }
    if (d > 1e-3) { close.push({ a: a.p.id, b: b.p.id, gap: d }); continue; }
    touching.add(a.p.id); touching.add(b.p.id);
    let { v, size } = res, at = res.mid && apply(a.p.matrix, ...res.mid);
    if (!back) try { const x = a.s.intersect(b.s); v = r.measureVolume(x); if (v > tiny) { const q = x.boundingBox.bounds; size = [0, 1, 2].map(k => q[1][k] - q[0][k]); at = [0, 1, 2].map(k => (q[1][k] + q[0][k]) / 2); res.size = size; res.mid = undo(a.p.matrix, at); } res.v = v; }
    catch { v = 0; }
    if (v > tiny) {
      const ok = model.allow.find(w => match(w, a.p.id, b.p.id));
      overlaps.push({ a: a.p.id, b: b.p.id, volume: v, size, at, why: ok?.why || null });
    }
  }
  const gaps = model.gaps.map(g => { const a = items.find(i => i.p.id === g.a), b = items.find(i => i.p.id === g.b);
    if (!a || !b) return { ...g, error: 'no such part' };
    const gap = r.measureDistanceBetween(a.s, b.s); return { ...g, gap, ok: gap >= g.min - 1e-3 }; });
  const loose = items.filter(i => items.length > 1 && !touching.has(i.p.id)).map(i => i.p.id);
  return { overlaps, close, gaps, loose, pairs };
}
const like = (pat, id) => pat === id || (pat.includes('*') && new RegExp('^' + pat.split('*').map(x => x.replace(/[^a-z0-9-]/g, '')).join('.*') + '$').test(id));
const match = (w, a, b) => (like(w.a, a) && like(w.b, b)) || (like(w.a, b) && like(w.b, a));
