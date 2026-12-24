// Tries the Try it, Simulate and Build it tabs without a screen, so a mistake shows up here and not on the canvas.
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib'; import { pathToFileURL } from 'node:url';
const CLAIM = /\b(is|are|be|was) safe\b|\bsafe to\b|\bsafely\b|\bwill (hold|not break|survive|not tip)\b|\bguarante/i;
export async function checkTab(name, m, ctx, ids, runtime) {
  const errors = [], warnings = [], notes = [], bad = t => errors.push(`${name}: ${t}`), claims = (t, where) => { if (CLAIM.test(String(t))) bad(`${where} states safety as a fact: "${String(t).slice(0, 90)}". Say what the figure is and that it is an estimate`); };
  if (name === 'simulate') {
    const D = m.inputs || {}, start = Object.fromEntries(Object.entries(D).map(([k, d]) => [k, d.value])), cases = [start]; if (!Object.keys(D).length) bad('no inputs');
    for (const [k, d] of Object.entries(D)) for (const v of d.type === 'choice' ? d.options.map(o => o.value) : [d.min, d.max]) cases.push({ ...start, [k]: v }); for (const t of m.tests || []) cases.push({ ...start, ...t.set });
    let rows = 0; for (const c of cases) { const r = m.run({ ...c }, ctx), where = JSON.stringify(c);
      if (!r?.verdict?.title) bad(`no verdict at ${where}`); claims(r.verdict.title + ' ' + r.verdict.text, where); claims(r.weakest?.text, where); for (const id of r.weakest?.parts || []) if (!ids.has(id)) bad(`the weakest spot names a part that is not there: ${id}`);
      for (const g of r.groups) for (const x of g.rows) { rows++; if (!x.how) bad(`"${x.name}" does not say how it was worked out`); if (/NaN|undefined|Infinity/.test(`${x.value} ${x.sub || ''} ${x.was || ''}`)) bad(`"${x.name}" is "${x.value}" at ${where}`); claims(`${x.value} ${x.sub || ''} ${x.says || ''} ${x.how}`, `"${x.name}"`); } }
    notes.push(`simulate: ${cases.length} cases, ${rows} figures, each with its method`);
  }
  if (name === 'try') {
    const P = await import(pathToFileURL(path.join(runtime, 'app', 'physics.js')).href), R = await P.loadPhysics(zlib.brotliDecompressSync(fs.readFileSync(path.join(runtime, 'vendor', 'rapier.wasm.br'))));
    const set = Object.fromEntries(Object.entries(m.sets || {}).map(([k, d]) => [k, d.value])); let worst = 0;
    for (const s of m.scenes) { const kit = new P.Kit(R, ctx), g = m.make(kit, ctx, s, { ...set }), held = new Set(), run = sec => { for (let i = 0; i < sec / P.STEP; i++) g.step(held); }, look = w => { if (!kit.fine()) bad(`scene "${s.label}" flies apart ${w}`); const r = g.read(); if (/NaN|undefined/.test(JSON.stringify(r.rows))) bad(`scene "${s.label}" shows a missing figure ${w}`); claims(r.says.text, s.label); };
      const t = performance.now(); run(1); look('at rest'); for (const p of m.pad || []) { held.add(p.id); run(.5); held.delete(p.id); look(`with "${p.label}"`); } for (const a of m.actions || []) { g.act(a.id); run(.5); look(`after "${a.label}"`); } if (m.stop) { g.act('stop'); run(.3); look('after stop'); }
      worst = Math.max(worst, (performance.now() - t) / (1 + .5 * ((m.pad || []).length + (m.actions || []).length) + .3)); kit.end(); }
    claims(m.note, 'the note'); notes.push(`try: ${m.scenes.length} scenes, every control used; one second takes at most ${worst.toFixed(0)} ms to work out here`);
  }
  if (name === 'build') {
    const g = m.guide(ctx), used = new Set(); let steps = 0; const known = (list, where) => { for (const id of list || []) { if (!ids.has(id)) bad(`${where} names a part that is not there: ${id}`); used.add(id); } };
    for (const s of g.shop) { known(s.parts, `"${s.name}"`); if (!['print', 'make', 'buy'].includes(s.kind)) bad(`"${s.name}": kind must be print, make or buy`); } const listed = new Set(g.shop.flatMap(s => s.parts || [])); used.clear();
    for (const s of g.stages) for (const x of s.steps) { steps++; known(x.parts, `step "${x.title}"`); if (!x.text) bad(`step "${x.title}" has no text`); claims(x.text, `step "${x.title}"`); }
    const real = ctx.parts.filter(p => p.kind !== 'context').map(p => p.id), unlisted = real.filter(id => !listed.has(id)), never = real.filter(id => !used.has(id)); if (unlisted.length) bad(`parts missing from the shopping list: ${unlisted.slice(0, 8).join(', ')}`); if (never.length) bad(`parts that no step puts in place: ${never.slice(0, 8).join(', ')}`);
    if (g.wiring) { const w = new Set(g.wiring.nodes.map(n => n.id)); for (const l of g.wiring.links) for (const e of [l.from, l.to]) if (!w.has(e)) bad(`the wiring names "${e}", which is not in its list`); known(g.wiring.nodes.flatMap(n => n.parts || []), 'the wiring'); }
    notes.push(`build: ${g.shop.length} lines to get, ${g.stages.length} stages, ${steps} steps, every part placed`);
  }
  return { errors: [...new Set(errors)].slice(0, 12), warnings, notes };
}
