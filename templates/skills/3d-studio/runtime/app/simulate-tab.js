// Simulate tab: runs the design's own sums (simulate.js) live, and marks the weakest spot on the model.
import { $, h, esc } from './main.js';
import { fields } from './fields.js';
const STATE = { ok: 'Within the limit', watch: 'Close to the limit', over: 'Over the limit' };

export default async function simulateTab(app, panel) {
  const m = await import('../simulate.js'), { viewer: v, icon, info } = app, values = app.simValues ??= Object.fromEntries(Object.entries(m.inputs).map(([k, d]) => [k, d.value])); let marks = [], open = new Set(['']);
  panel.append(h(`<p class="callout">${icon('warn')}<span>Estimates from sums, not tests. Tap a figure to see how it was worked out.</span></p>`));
  const tests = h('<div class="presets" role="group" aria-label="Ready-made cases"></div>'); if (m.tests?.length) panel.append(tests);
  const say = (t, bad) => { note.textContent = t; note.classList.toggle('bad', !!bad); }, note = h('<p class="say" role="status"></p>');
  const own = fields(m.inputs, values, run, say); panel.append(own.box);
  const used = Object.fromEntries((m.use || []).map(k => [k, info.params[k]])), held = Object.fromEntries((m.use || []).map(k => [k, app.params[k]]));
  const shared = fields(used, held, async () => { try { say('Rebuilding'); await app.rebuild({ ...app.params, ...held }); say(''); } catch (e) { say(e.message, true); } }, say); panel.append(shared.box, note);
  const out = h('<div class="out"></div>'); panel.append(out);
  for (const t of m.tests || []) { const b = h(`<button type="button" class="btn" aria-pressed="false">${esc(t.label)}</button>`); b.onclick = () => { Object.assign(values, t.set); for (const k in values) own.put[k](values[k]); run(); }; tests.append(b); }

  const meter = b => { if (!b) return ''; const at = x => Math.min(100, Math.max(0, x / b.max * 100)).toFixed(1); return `<span class="meter" aria-hidden="true"><i class="${b.state || ''}" style="width:${at(b.at)}%"></i>${(b.marks || []).map(x => `<b style="left:${at(x)}%"></b>`).join('')}</span>`; };
  function run() {
    const r = m.run(values, app.ctx); app.simResult = r;
    [...tests.children].forEach((b, i) => b.setAttribute('aria-pressed', Object.entries(m.tests[i].set).every(([k, x]) => values[k] === x || Math.abs(values[k] - x) < 1e-6)));
    out.querySelectorAll('.fig').forEach(d => d.open ? open.add(d.dataset.k) : open.delete(d.dataset.k));
    out.innerHTML = `<div class="verdict ${r.verdict.state}" role="status"><strong>${esc(r.verdict.title)}</strong>${esc(r.verdict.text)}</div>${r.weakest ? `<p class="small"><strong>Weakest spot:</strong> ${esc(r.weakest.text)}</p>` : ''}` + r.groups.map(g => `<section><h2>${esc(g.title)}</h2>${g.rows.map(x => `<details class="fig" data-k="${esc(x.name)}" ${open.has(x.name) ? 'open' : ''}><summary><span>${esc(x.name)}</span><span class="val">${esc(x.value)}</span>${meter(x.bar)}<span class="sub">${x.state ? `<span class="state ${x.state}">${esc(x.says || STATE[x.state])}</span>` : ''}${x.sub ? `<span>${esc(x.sub)}</span>` : ''}${x.was ? `<span>${esc(x.was)}</span>` : ''}${x.unproven ? `<span class="tag">Unproven: ${esc(x.unproven)}</span>` : ''}</span></summary><p class="how">Estimate. ${esc(x.how)}</p></details>`).join('')}</section>`).join('');
    v.unmark(marks); marks = []; if (r.tilt) v.tilt(r.tilt.axis, r.tilt.deg);
    const w = r.weakest, colour = { ok: '#3f6fd8', watch: '#f5a524', over: '#dc3545' }[w?.state] || '#f5a524'; v.tint(w ? Object.fromEntries(w.parts.map(id => [id, colour])) : null);
    if (w?.parts.length) { const b = v.parts.get(w.parts[0])?.box; if (b) marks.push(v.label(w.label, w.at || [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, b.max[2]], true, true)); }
    if (w?.see) v.only([...v.parts.values()].filter(p => !p.hidden && !w.see.hide.some(q => p.id.startsWith(q))).map(p => p.id));
  }
  const off = app.on(() => { for (const k in held) { held[k] = app.params[k]; shared.put[k](held[k]); } run(); }); run();
  return () => { off(); v.unmark(marks); v.tint(null); v.tilt([1, 0, 0], 0); v.only(null); };
}
