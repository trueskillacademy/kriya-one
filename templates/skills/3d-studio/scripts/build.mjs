// Checks a design and makes everything its canvas page needs.
//   node build.mjs <design folder> [--draft] [--set name=value,...] [--view iso,front] [--cut x=0]
//   ... --ends     also look for clashes with every slider at both ends (a small design always does this)
//   node build.mjs <design folder> --fit name=value,...     only look for clashes at these values; changes no files
// --draft: model checks and pictures only (quick, while shaping the model). --set only affects the pictures.
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib'; import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { render, VIEWS } from './lib/raster.mjs';
import * as C from '../runtime/app/cad.js';
import { pack } from '../runtime/app/pack.js';
import { weld, watertight, readStl, read3mf } from '../runtime/app/files.js';
import { boxOf, explodeVectors } from '../runtime/app/maths.js';
import { unzipSync, strFromU8 } from '../runtime/vendor/fflate.js';

const runtime = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'runtime');
const args = process.argv.slice(2), opt = n => { const i = args.indexOf('--' + n); return i < 0 ? null : args.splice(i, 2)[1]; }, flag = n => { const i = args.indexOf('--' + n); if (i >= 0) args.splice(i, 1); return i >= 0; };
const draft = flag('draft'), setText = opt('set'), fitText = opt('fit'), viewText = opt('view'), cutText = opt('cut');
const allEnds = flag('ends');
if (!args[0] || !fs.existsSync(path.join(args[0], 'model.js'))) { console.error('Usage: node build.mjs <folder with model.js> [--draft] [--set a=1,b=2] [--view iso,front] [--cut x=0] [--ends]'); process.exit(1); }
const dir = path.resolve(args[0]), errors = [], warnings = [], t0 = performance.now(), ms = t => Math.round(performance.now() - t);
const say = (...a) => console.log(...a), kb = n => n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB', f1 = v => +(+v).toFixed(1);
if (!fs.existsSync(path.join(dir, 'package.json'))) fs.writeFileSync(path.join(dir, 'package.json'), '{ "type": "module", "private": true }\n');

await C.loadEngine(zlib.brotliDecompressSync(fs.readFileSync(path.join(runtime, 'vendor', 'occt.wasm.br'))));
const load = f => import(pathToFileURL(path.join(dir, f)).href), has = f => fs.existsSync(path.join(dir, f));
const why = e => typeof e === 'number' || e?.constructor?.name === 'CppException' ? 'the CAD engine could not make this shape (often a fillet that is too big, or a cut that leaves nothing)' : (e?.stack || String(e)).split('\n').slice(0, 3).join(' | ');
let design, model;
try { design = await load('model.js'); if (!design.about?.title) throw new Error('model.js must export about = { title }'); } catch (e) { die('model.js does not load: ' + why(e)); }
const values = t => Object.fromEntries(t.split(',').filter(Boolean).map(s => { const [k, v] = s.split('='); return [k, v === 'true' ? true : v === 'false' ? false : isNaN(v) ? v : +v]; }));
const builtAt = performance.now();
try { model = C.buildModel(design, fitText === null ? {} : values(fitText)); } catch (e) { die('build() failed at the starting values: ' + why(e)); }
const buildMs = ms(builtAt); let t = performance.now(); const meshes = C.meshModel(model), meshMs = ms(t);
const boxes = model.parts.map(p => boxOf(meshes[p.shape].positions, p.matrix)), solid = model.parts.map((p, i) => p.kind !== 'context' && i).filter(i => i !== false);
const size = [0, 1, 2].map(k => [Math.min(...solid.map(i => boxes[i].min[k])), Math.max(...solid.map(i => boxes[i].max[k]))]), overall = size.map(([a, b]) => b - a);
const told = C.describe(model), mass = told.mass, grams = [...told.parts.filter(p => p.kind !== 'context'), ...told.extras].reduce((n, p) => n + p.grams, 0);

// ---- shape checks ----
model.shapes.forEach((s, i) => { const who = model.parts.find(p => p.shape === i).id;
  if (!C.validShape(s)) errors.push(`"${who}" is not a valid solid`);
  const w = watertight(weld(meshes[i])); if (!w.closed) errors.push(`"${who}" is not closed (${w.open} open edges)`); });
t = performance.now(); const fit = C.fitCheck(model), fitMs = ms(t);
const alike = (list, key, text, to) => { const m = new Map(); for (const x of list) { const k = key(x); m.has(k) ? m.get(k).n++ : m.set(k, { x, n: 1 }); } for (const { x, n } of m.values()) to.push(text(x) + (n > 1 ? `, and ${n - 1} more pair${n > 2 ? 's' : ''} just like it` : '')); };
const shapeOf = id => model.parts.find(p => p.id === id).shape;
alike(fit.overlaps.filter(o => !o.why), o => [shapeOf(o.a), shapeOf(o.b), Math.round(o.volume)].join(), o => `"${o.a}" and "${o.b}" run into each other: ${f1(o.volume)} mm3, about ${o.size.map(f1).join(' x ')} mm around (${o.at.map(f1).join(', ')})`, errors);
for (const g of fit.gaps) if (!g.ok) errors.push(`gap ${g.a} to ${g.b} is ${g.error || f1(g.gap) + ' mm, wanted at least ' + g.min} (${g.why || ''})`);
alike(fit.close.filter(c => c.gap < 1 && !model.gaps.some(g => [g.a, g.b].includes(c.a) && [g.a, g.b].includes(c.b))), c => [shapeOf(c.a), shapeOf(c.b), c.gap.toFixed(2)].join(), c => `"${c.a}" and "${c.b}" are only ${c.gap.toFixed(2)} mm apart`, warnings);
if (fit.loose.length) warnings.push(`not touching any other part: ${fit.loose.join(', ')}`);

if (fitText !== null) { say(`${fitText || 'start values'}: ${overall.map(f1).join(' x ')} mm, ${errors.length} problems (${fitMs} ms)`); for (const e of errors) say('  ERROR  ' + e); for (const w of warnings) say('  look   ' + w); for (const g of fit.gaps) say(`  gap    ${g.why}: ${g.gap === undefined ? g.error : f1(g.gap) + ' mm'}`); process.exit(errors.length ? 1 : 0); }

// ---- every slider at both ends ----
const ends = [];
if (!draft) for (const [k, d] of Object.entries(design.params || {})) for (const v of d.type === 'choice' ? d.options.map(o => o.value) : d.type === 'switch' ? [false, true] : [d.min, d.max]) {
  if (v === d.value) continue; const at = performance.now();
  try { const m = C.buildModel(design, { [k]: v }); m.shapes.forEach((s, i) => { if (!C.validShape(s)) throw new Error(`"${m.parts.find(p => p.shape === i).id}" is not valid`); });
    const took = ms(at); let hit = ''; if (fitMs < 1500) { const bad = C.fitCheck(m), o = bad.overlaps.filter(o => !o.why), g = bad.gaps.filter(g => !g.ok); hit = [...o.map(o => `${o.a} runs into ${o.b} (${f1(o.volume)} mm3)`), ...g.map(g => `gap ${g.a} to ${g.b} is ${f1(g.gap)} mm`)].join('; '); }
    ends.push({ param: k, value: v, ms: took, problem: hit }); if (hit) warnings.push(`with ${k} = ${v}: ${hit}`);
  } catch (e) { ends.push({ param: k, value: v, problem: why(e) }); errors.push(`with ${k} = ${v}: ${why(e)}`); }
}

if (!draft && fitMs >= 1500) { // a big design: only looked for clashes at both ends when asked, several at once
  if (!allEnds) warnings.push('the sliders were moved to both ends and every solid was valid, but clashes there were not looked for. Run again with --ends to do that');
  else { const { execFile } = await import('node:child_process'), { fileURLToPath } = await import('node:url'), todo = ends.filter(e => !e.problem);
    const one = async () => { for (let e; (e = todo.shift());) await new Promise(ok => execFile(process.execPath, [fileURLToPath(import.meta.url), dir, '--fit', `${e.param}=${e.value}`], { maxBuffer: 1e7 }, (_, out, err) => {
      const bad = out.split('\n').filter(l => l.startsWith('  ERROR')).map(l => l.slice(9)); if (!out) bad.push(err.trim().split('\n')[0] || 'the check stopped early'); e.problem = bad.join('; '); if (bad.length) warnings.push(`with ${e.param} = ${e.value}: ${e.problem}`); ok(); })); };
    const { availableParallelism } = await import('node:os'); await Promise.all(Array.from({ length: Math.max(1, Math.min(6, availableParallelism() >> 1)) }, one)); say(`clashes looked for at ${ends.length} slider ends`); } }

// ---- pictures ----
const shown = setText ? (() => { const given = values(setText), m = C.buildModel(design, given); return { m, meshes: C.meshModel(m) }; })() : { m: model, meshes };
const items = shown.m.parts.filter(p => !p.hidden || cutText).map(p => ({ id: p.id, mesh: shown.meshes[p.shape], matrix: p.matrix, colour: p.colour })), pics = path.join(dir, 'pictures');
fs.rmSync(pics, { recursive: true, force: true }); fs.mkdirSync(pics);
const pic = (name, list, o) => { fs.writeFileSync(path.join(pics, name + '.png'), render(list, o)); return name + '.png'; };
const views = viewText ? viewText.split(',') : ['iso', 'back', 'front', 'side', 'top']; for (const v of views) if (!VIEWS[v]) die(`no view called "${v}". There is: ${Object.keys(VIEWS).join(', ')}`);
const made = views.map(v => pic(v, items, { view: v }));
const ex = explodeVectors(shown.m.parts, shown.m.parts.map(p => boxOf(shown.meshes[p.shape].positions, p.matrix)));
if (items.length > 1) made.push(pic('exploded', shown.m.parts.map((p, i) => ({ id: p.id, mesh: shown.meshes[p.shape], colour: p.colour, matrix: p.matrix.map((v, k) => k > 11 && k < 15 ? v + ex[i][k - 12] : v) })), { view: 'iso' }));
{ const [axis, at] = cutText ? cutText.split('=') : ['x', (size[0][0] + size[0][1]) / 2]; made.push(pic('cut-' + axis, shown.m.parts.map(p => ({ id: p.id, mesh: shown.meshes[p.shape], matrix: p.matrix, colour: p.colour })), { view: { x: 'side', y: 'back', z: 'top' }[axis], cut: { axis, at: +at + .013, flip: axis === 'y' } })); }

// ---- files, reopened to check them ----
const slug = design.about.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'design', files = [], xdir = path.join(dir, 'exports'); let stepCheck = null;
if (!draft && !errors.length) {
  fs.rmSync(xdir, { recursive: true, force: true }); fs.mkdirSync(path.join(xdir, 'parts'), { recursive: true });
  const save = async (rel, kind, ids, title) => { const at = performance.now(), b = await C.exportFile(model, kind, ids, title); fs.writeFileSync(path.join(xdir, rel), b);
    const back = new Uint8Array(fs.readFileSync(path.join(xdir, rel))); let note = '';
    if (kind === 'step') { const s = await C.openStep(back), d = [0, 1, 2].map(k => s.max[k] - s.min[k]); note = `reopened: ${s.solids} solids, ${d.map(f1).join(' x ')} mm`;
      const want = ids ? null : overall; if (want && d.some((v, k) => Math.abs(v - want[k]) > .6)) errors.push(`${rel} reopened at ${d.map(f1)} mm but the model is ${want.map(f1)} mm`); if (!ids) stepCheck = { size: d, solids: s.solids }; }
    else if (kind === 'stl') { const w = watertight(weld(readStl(back))); note = `${w.triangles} triangles, ${w.closed ? 'watertight' : 'NOT closed: ' + w.open + ' open edges'}`; if (!w.closed) errors.push(`${rel} is not watertight`); }
    else { const q = read3mf(strFromU8(unzipSync(back)['3D/3dmodel.model'])), bad = q.objects.filter(o => !watertight(o.mesh).closed); note = `${q.objects.length} meshes, ${q.items} parts, ${bad.length ? bad.length + ' NOT closed' : 'watertight'}`; if (bad.length) errors.push(`${rel} is not watertight`); }
    let file = 'exports/' + rel; if (b.length > 1e6 && kind !== '3mf') { fs.writeFileSync(path.join(dir, file + '.gz'), zlib.gzipSync(b, { level: 6 })); if (ids) fs.rmSync(path.join(dir, file)); file += '.gz'; } // the page unpacks it before saving
    files.push({ file, kind, ids, bytes: b.length, note, ms: ms(at) }); };
  for (const k of ['step', 'stl', '3mf']) await save(`${slug}.${k}`, k, null, design.about.title);
  const seen = new Set(); for (const p of model.parts) { if (seen.has(p.shape) || !['print', 'make'].includes(p.kind)) continue; seen.add(p.shape); for (const k of ['step', 'stl', '3mf']) await save(`parts/${p.id}.${k}`, k, [p.id], p.name); }
}

// ---- the other tabs, tried without a screen ----
const tabs = ['model']; const partIds = new Set(model.parts.map(p => p.id));
const ctx = { params: model.params, parts: told.parts, extras: told.extras, facts: told.facts, overall, kg: grams / 1000, centre: [0, 1, 2].map(k => [...told.parts.filter(p => p.kind !== 'context'), ...told.extras].reduce((n, p) => n + p.grams * p.centre[k], 0) / (grams || 1)) };
if (!draft) for (const [file, name] of [['try.js', 'try'], ['simulate.js', 'simulate'], ['guide.js', 'build']]) if (has(file)) {
  try { const m = await load(file), { checkTab } = await import('./lib/check-tabs.mjs'); const r = await checkTab(name, m, ctx, partIds, runtime); errors.push(...r.errors); warnings.push(...r.warnings); for (const l of r.notes) say('  ' + l); } catch (e) { errors.push(`${file}: ${why(e)}`); }
  tabs.push(name);
}
tabs.push('export');

// ---- the page ----
if (!errors.length && !draft) {
  const copy = d => { fs.rmSync(path.join(dir, d), { recursive: true, force: true }); fs.cpSync(path.join(runtime, d), path.join(dir, d), { recursive: true }); };
  copy('app'); copy('vendor'); if (!has('try.js')) for (const f of fs.readdirSync(path.join(dir, 'vendor'))) if (f.startsWith('rapier')) fs.rmSync(path.join(dir, 'vendor', f));
  fs.cpSync(path.join(runtime, '..', 'licences'), path.join(dir, 'vendor', 'licences'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true }); const mesh = zlib.gzipSync(pack(meshes), { level: 9 }); fs.writeFileSync(path.join(dir, 'data', 'model.bin.gz'), mesh);
  fs.writeFileSync(path.join(dir, 'data', 'preview.png'), render(items, { width: 420, height: 420, clear: true }));
  const engine = fs.readFileSync(path.join(runtime, 'vendor', 'occt.wasm.br')), rap = path.join(runtime, 'vendor', 'rapier.wasm.br');
  const hash = f => crypto.createHash('sha256').update(f).digest('hex').slice(0, 16);
  const info = { about: design.about, slug, params: design.params || {}, parts: told.parts, overall, facts: told.facts, findings: told.findings, extras: told.extras, tabs,
    files: files.map(({ file, kind, ids, bytes }) => ({ file, kind, ids, bytes })), engine: { bytes: engine.length, key: 'occt-' + hash(engine) }, physics: has('try.js') && fs.existsSync(rap) ? { bytes: fs.statSync(rap).size, key: 'rapier-' + hash(fs.readFileSync(rap)) } : null };
  const esc = s => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
  fs.writeFileSync(path.join(dir, 'index.html'), fs.readFileSync(path.join(runtime, 'index.html'), 'utf8').replaceAll('{{title}}', () => esc(design.about.title)).replace('{{info}}', () => JSON.stringify(info).replaceAll('<', '\\u003c')));
}

const report = { ok: !errors.length, title: design.about.title, params: model.params, overall_mm: overall.map(f1), parts: model.parts.length, shapes: model.shapes.length, triangles: model.parts.reduce((n, p) => n + meshes[p.shape].index.length / 3, 0),
  grams: Math.round(grams), ms: { build: buildMs, mesh: meshMs, fit: fitMs, total: ms(t0) }, memory_mb: Math.round(process.memoryUsage().rss / 1e6), engine_heap_mb: C.heapMB(), errors, warnings, fit, ends, files, step_reopened: stepCheck, tabs, pictures: made.map(m => 'pictures/' + m) };
fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 1));
finish();
function finish() {
  say(`${report.ok ? 'OK' : 'PROBLEMS'}  ${report.title}: ${report.parts} parts, ${report.overall_mm.join(' x ')} mm, ${report.grams} g (from volume and material)`);
  say(`time: shape ${buildMs} ms, mesh ${meshMs} ms, fit ${fitMs} ms (${fit.pairs} close pairs), all ${report.ms.total} ms; memory ${report.memory_mb} MB`);
  for (const e of errors) say('  ERROR  ' + e); for (const w of warnings) say('  look   ' + w);
  { const m = []; alike(fit.overlaps.filter(o => o.why), o => o.why, o => `${o.a} / ${o.b}: ${o.why}`, m); for (const x of m) say('  meant  ' + x); }
  for (const f of files.filter(f => !f.ids)) say(`  file   ${f.file}  ${kb(f.bytes)}  ${f.note}`); if (files.length > 3) say(`  file   ${files.length - 3} files for single parts, all reopened`);
  say(`pictures to look at: ${made.map(m => path.join(dir, 'pictures', m)).join('  ')}`);
  if (errors.length) { say('The canvas page was NOT updated. Fix the errors and run this again.'); process.exitCode = 1; } else if (draft) say('Draft only: run without --draft to make the page.'); else say(`page ready: ${dir}  (tabs: ${tabs.join(', ')})`);
}
function die(m) { console.error('ERROR  ' + m); process.exit(1); }
