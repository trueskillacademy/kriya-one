// Model tab: adjust, parts, measure, cut, explode, and "point and ask".
import { $, h, esc, mm } from './main.js';

export function modelTab(app, panel) {
  const { viewer: v, icon, info } = app, tools = $('.tools'), tray = $('.tray'); let mode = '', marks = [], sizes = [], off = [];
  const clear = () => { v.unmark(marks); marks = []; };

  // ---- side panel ----
  const kinds = { print: 'Print', make: 'Make', buy: 'Buy', context: 'For scale' }, groups = {}, defs = Object.entries(info.params);
  panel.append(h(`<div><p class="lead">${esc(info.about.tagline || '')}</p><dl class="facts sizes"></dl></div>`));
  const facts = () => { const o = app.overall, g = app.ctx.kg * 1000;
    $('.sizes', panel).innerHTML = [['Width', mm(o[0]) + ' mm'], ['Depth', mm(o[1]) + ' mm'], ['Height', mm(o[2]) + ' mm'], ['Weight, estimated', g > 2000 ? (g / 1000).toFixed(1) + ' kg' : Math.round(g) + ' g'], ...app.extras.map(e => [`${e.name}, assumed`, e.grams < 100 ? Math.round(e.grams) + ' g' : (e.grams / 1000).toFixed(1) + ' kg']), ...Object.entries(app.facts)].map(([k, x]) => `<dt>${esc(k)}</dt><dd>${esc(x)}</dd>`).join(''); };
  // things worth knowing about this version, each one showing the parts it is about
  const notes = h('<section class="findings" hidden><h2>What the 3D check found</h2><ul></ul></section>'); panel.append(notes); let shown = -1;
  const drawNotes = () => { notes.hidden = !app.findings.length; $('ul', notes).replaceChildren(...app.findings.map((f, i) => { const li = h(`<li><p>${esc(f.text)}</p>${f.parts?.length ? `<button type="button" class="btn" aria-pressed="${i === shown}">${icon(i === shown ? 'eye' : 'only', 16)}${i === shown ? 'Show everything' : 'Show these parts'}</button>` : ''}</li>`), b = $('button', li); if (b) b.onclick = () => { shown = i === shown ? -1 : i; v.select(null); v.only(shown < 0 ? null : f.parts); drawNotes(); drawParts(); v.stage.scrollIntoView({ block: 'nearest' }); $(`li:nth-child(${i + 1}) button`, notes).focus({ preventScroll: true }); }; return li; })); };
  if (defs.length) {
    const box = h(`<section><div class="head"><h2>Adjust</h2><button type="button" class="btn quiet back" hidden>${icon('reset', 16)}Start values</button></div><div class="fields"></div><p class="say" role="status"></p></section>`); panel.append(box);
    let last = null, timer = 0; const values = { ...app.params }, say = (t, bad) => { const s = $('.say', box); s.textContent = t; s.classList.toggle('bad', !!bad); }, inputs = {};
    const go = () => { clearTimeout(timer); timer = setTimeout(async () => { try { const r = await app.rebuild({ ...values }); if (r) say(`Rebuilt in ${(r.ms / 1000).toFixed(1)} s`); } catch (e) { say(e.message, true); } $('.back', box).hidden = !app.changed() && Object.keys(values).every(k => values[k] === app.start[k]); }, 180); };
    for (const [k, d] of defs) {
      if (d.group && d.group !== last) { last = d.group; if (new Set(defs.map(x => x[1].group)).size > 1) $('.fields', box).append(h(`<h3 class="small muted" style="margin:10px 0 0;font-family:inherit;font-weight:600">${esc(d.group)}</h3>`)); }
      const id = 'p-' + k; let f;
      if (d.type === 'choice') { f = h(`<div class="field"><div class="top"><label for="${id}">${esc(d.label)}</label><select id="${id}">${d.options.map(o => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('')}</select></div></div>`); const s = $('select', f); inputs[k] = x => { s.value = x; }; s.onchange = () => { values[k] = d.options[s.selectedIndex].value; go(); }; }
      else if (d.type === 'switch') { f = h(`<div class="field"><div class="top"><label for="${id}">${esc(d.label)}</label><input type="checkbox" id="${id}"></div></div>`); const c = $('input', f); inputs[k] = x => { c.checked = x; }; c.onchange = () => { values[k] = c.checked; go(); }; }
      else {
        f = h(`<div class="field"><div class="top"><label for="${id}">${esc(d.label)}</label><input type="number" inputmode="decimal" id="${id}" min="${d.min}" max="${d.max}" step="${d.step || 'any'}"><span class="unit">${esc(d.unit || '')}</span></div><input type="range" min="${d.min}" max="${d.max}" step="${d.step || 'any'}" aria-label="${esc(d.label)} slider"></div>`);
        const [n, r] = f.querySelectorAll('input'); inputs[k] = x => { n.value = x; r.value = x; f.classList.remove('bad'); };
        const set = (x, other) => { const good = x !== '' && Number.isFinite(+x) && +x >= d.min && +x <= d.max; f.classList.toggle('bad', !good); if (!good) return say(`${d.label}: from ${d.min} to ${d.max} ${d.unit || ''}`, true); values[k] = +x; other.value = x; go(); };
        n.oninput = () => set(n.value, r); r.oninput = () => set(r.value, n); n.onchange = () => { if (f.classList.contains('bad')) { inputs[k](values[k]); say(''); } }; n.onfocus = r.onpointerdown = () => app.engine.start().then(() => {});
      }
      if (d.hint) f.append(h(`<p class="hint">${esc(d.hint)}</p>`)); inputs[k](values[k]); $('.fields', box).append(f);
    }
    const back = $('.back', box); back.hidden = !app.changed(); back.onclick = () => { Object.assign(values, app.start); for (const k in inputs) inputs[k](values[k]); go(); };
    off.push(app.on(() => { if (!app.engine.busy) for (const k in inputs) if (document.activeElement?.id !== 'p-' + k && values[k] !== app.params[k]) { values[k] = app.params[k]; inputs[k](values[k]); } }));
  }
  const list = h(`<section><div class="head"><h2>Parts</h2><button type="button" class="btn quiet all">${icon('eye', 16)}Show all</button></div><div class="tree"></div></section>`); panel.append(list);
  const open = {};
  function drawParts() {
    const tree = $('.tree', list); tree.querySelectorAll('details').forEach(d => { open[d.dataset.g] = d.open; }); tree.replaceChildren(); for (const k in groups) delete groups[k];
    for (const p of app.parts) (groups[p.group || 'All parts'] ??= []).push(p);
    const names = Object.keys(groups);
    for (const g of names) {
      const ps = groups[g], on = ps.some(p => v.parts.get(p.id).visible), row = h(`<div class="group-row"><details class="group" data-g="${esc(g)}" ${(open[g] ?? (names.length === 1 || app.parts.length < 14)) || ps.some(p => p.id === v.selected) ? 'open' : ''}><summary>${icon('down', 16).replace('<svg', '<svg class="turn"')}<span>${esc(g)}</span><span class="count num">${ps.length}</span></summary><ul class="parts"></ul></details><button type="button" class="icon-btn" aria-pressed="${on}" aria-label="${on ? 'Hide' : 'Show'} ${esc(g)}" title="${on ? 'Hide' : 'Show'}">${icon(on ? 'eye' : 'eye-off')}</button></div>`), d = $('details', row);
      $(':scope > button', row).onclick = () => { v.show(ps.map(p => p.id), !on); drawParts(); };
      for (const p of ps) {
        const vis = v.parts.get(p.id).visible, sel = p.id === v.selected, li = h(`<li><div class="part ${sel ? 'on' : ''} ${vis ? '' : 'off'}"><button type="button" class="name" aria-expanded="${sel}"><span class="dot" style="background:${p.colour}"></span><span>${esc(p.name)}</span></button><button type="button" class="icon-btn" aria-label="${vis ? 'Hide' : 'Show'} ${esc(p.name)}" title="${vis ? 'Hide' : 'Show'}">${icon(vis ? 'eye' : 'eye-off')}</button></div></li>`);
        $('.name', li).onclick = () => { v.select(sel ? null : p.id); drawParts(); }; $('.icon-btn', li).onclick = () => { v.show(p.id, !vis); drawParts(); };
        if (sel) { const b = v.parts.get(p.id).box, s = [0, 1, 2].map(k => mm(b.max[k] - b.min[k])).join(' × '); const a = h(`<div class="about small"><p><span class="tag">${kinds[p.kind]}</span> <span class="num">${s} mm, ${p.grams > 2000 ? (p.grams / 1000).toFixed(1) + ' kg' : p.grams.toFixed(p.grams < 10 ? 1 : 0) + ' g'}</span></p>${p.spec ? `<p>${esc(p.spec)}</p>` : ''}${p.note ? `<p>${esc(p.note)}</p>` : ''}<button type="button" class="btn">${icon('only', 16)}Show only this</button></div>`); $('.btn', a).onclick = () => { v.only([p.id]); drawParts(); }; li.append(a); }
        $('.parts', d).append(li);
      }
      tree.append(row);
    }
  }
  $('.all', list).onclick = () => { v.only(null); shown = -1; drawNotes(); drawParts(); };

  // ---- tools ----
  const TOOLS = { view: ['view', 'View'], size: ['size', 'Size'], measure: ['ruler', 'Measure'], cut: ['cut', 'Cut'], explode: ['explode', 'Explode'], ask: ['ask', 'Ask'] };
  for (const [k, [i, t]] of Object.entries(TOOLS)) tools.append(h(`<button type="button" data-t="${k}" aria-pressed="false">${icon(i, 20)}<span>${t}</span></button>`));
  tools.onclick = e => { const k = e.target.closest('button')?.dataset.t; if (k) setMode(mode === k ? '' : k); };
  const shut = `<button type="button" class="icon-btn shut" aria-label="Close" title="Close">${icon('close')}</button>`;
  function setMode(m) {
    clear(); if (mode === 'size') { v.controls.removeEventListener('change', size.redraw); v.unmark(sizes); sizes = []; } mode = m; for (const b of tools.children) b.setAttribute('aria-pressed', b.dataset.t === m || (b.dataset.t === 'cut' && !!v.clip) || (b.dataset.t === 'explode' && v.apart > 0));
    v.stage.classList.toggle('aim', m === 'measure' || m === 'ask'); tray.hidden = !m; tray.replaceChildren(); if (m) { ({ view, size, measure, cut, explode, ask })[m](); const s = $('.shut', tray); if (s) s.onclick = () => setMode(''); }
  }
  function view() { tray.append(h(`<div class="row"><div class="seg">${Object.entries({ iso: 'Angle', front: 'Front', right: 'Side', top: 'Top', back: 'Back' }).map(([k, t]) => `<button type="button" data-v="${k}">${t}</button>`).join('')}</div>${shut}</div>`)); tray.append(h(`<div class="row"><button type="button" class="btn fit">${icon('fit', 16)}Fit to view</button></div>`)); $('.seg', tray).onclick = e => { const k = e.target.dataset.v; if (k) v.view(k); }; $('.fit', tray).onclick = () => v.fit(); }
  function size() {
    const draw = () => { v.unmark(sizes); const { min: a, max: b } = v.box, g = v.span * .05, c = v.camera.position, m = v.box.getCenter(v.size.clone()), left = c.x < m.x, front = c.y < m.y;
      const x0 = left ? a.x - g : b.x + g, x1 = left ? b.x + g : a.x - g, y = front ? a.y - g : b.y + g; // the two floor edges nearest the eye, and the upright at the far end
      sizes = [[[a.x, y, a.z], [b.x, y, a.z], v.size.x], [[x0, a.y, a.z], [x0, b.y, a.z], v.size.y], [[x1, y, a.z], [x1, y, b.z], v.size.z]].flatMap(([p, q, l]) => [v.line([p, q]), v.label(mm(l) + ' mm', p.map((x, k) => (x + q[k]) / 2), true)]); };
    draw(); size.redraw = draw; v.controls.addEventListener('change', draw); v.fit(1.18);
    tray.append(h(`<div class="row"><p class="num">Overall <strong>${app.overall.map(mm).join(' × ')} mm</strong> (width, depth, height)</p>${shut}</div>`));
  }
  function measure() {
    let first = null; tray.append(h(`<div class="row"><p role="status">Tap an edge or hole for its size, or two points for the distance.</p><button type="button" class="btn wipe" hidden>Clear</button>${shut}</div>`)); const p = $('p', tray), wipe = $('.wipe', tray);
    wipe.onclick = () => { clear(); first = null; wipe.hidden = true; p.textContent = 'Tap an edge or hole for its size, or two points for the distance.'; };
    measure.tap = hit => { if (!hit) return; if (!first) clear(); wipe.hidden = false; const s = hit.snap, at = s?.at || hit.point; marks.push(v.dot(at)); if (s) marks.push(v.line(s.path));
      const what = !s ? `Point on ${hit.name}` : s.kind === 'circle' ? `Ø ${mm2(s.r * 2)} mm, radius ${mm2(s.r)} mm` : s.length ? `Edge ${mm2(s.length)} mm` : 'Corner';
      if (!first) { first = at; if (s && s.kind !== 'corner') marks.push(v.label(what, at, true, true)); p.innerHTML = `<strong class="num">${esc(what)}</strong>. Tap a second point for the distance.`; return; }
      const d = at.map((x, k) => x - first[k]), l = Math.hypot(...d); marks.push(v.line([first, at]), v.label(mm2(l) + ' mm', at.map((x, k) => (x + first[k]) / 2), true)); p.innerHTML = `<strong class="num">${mm2(l)} mm</strong><br><span class="num muted">across ${mm2(Math.abs(d[0]))}, deep ${mm2(Math.abs(d[1]))}, up ${mm2(Math.abs(d[2]))}</span>`; first = null; };
  }
  function cut() {
    const c = v.clip || { axis: 'x', flip: false, at: v.box.getCenter(v.size.clone()).x + v.size.x * .001 };
    tray.append(h(`<div class="row"><div class="seg" role="group" aria-label="Cut across">${[['x', 'Width'], ['y', 'Depth'], ['z', 'Height']].map(([a, t]) => `<button type="button" data-a="${a}">${t}</button>`).join('')}</div><button type="button" class="icon-btn flip" aria-label="Keep the other side" title="Keep the other side">${icon('flip')}</button><span style="flex:1"></span>${shut}</div>`));
    tray.append(h(`<div class="row"><input type="range" min="0" max="1000" aria-label="Where to cut"><output class="num" style="min-width:56px;text-align:right"></output><button type="button" class="btn none">Clear</button></div>`)); const r = $('input', tray);
    const put = () => { const a = v.box.min[c.axis], b = v.box.max[c.axis]; r.value = (c.at - a) / (b - a) * 1000; $('output', tray).textContent = mm(c.at - a) + ' mm'; for (const x of tray.querySelectorAll('[data-a]')) x.setAttribute('aria-pressed', x.dataset.a === c.axis); v.section({ ...c }); };
    r.oninput = () => { const a = v.box.min[c.axis], b = v.box.max[c.axis]; c.at = a + (b - a) * r.value / 1000; put(); };
    tray.onclick = e => { const a = e.target.dataset?.a; if (a && mode === 'cut') { c.axis = a; c.at = (v.box.min[a] + v.box.max[a]) / 2 + v.size[a] * .001; put(); } }; $('.flip', tray).onclick = () => { c.flip = !c.flip; put(); }; $('.none', tray).onclick = () => { v.section(null); setMode(''); }; put();
  }
  function explode() {
    tray.append(h(`<div class="row"><span>Apart</span><input type="range" min="0" max="100" value="${Math.round(v.apart * 100) || 100}" aria-label="How far apart"><button type="button" class="btn none">Clear</button>${shut}</div>`)); const r = $('input', tray), was = v.apart; r.oninput = () => v.explode(r.value / 100);
    $('.none', tray).onclick = () => { v.explode(0); setMode(''); v.fit(); }; if (!was) glide(r); 
  }
  function glide(r) { if (matchMedia('(prefers-reduced-motion: reduce)').matches) { v.explode(1); v.fit(); return; } const t0 = performance.now(); v.apart = 1; v.fit(); const step = t => { if (mode !== 'explode' || r.matches(':active')) return; const x = Math.min(1, Math.max(0, (t - t0) / 500)), e = 1 - (1 - x) ** 3; r.value = e * 100; v.explode(e); if (x < 1) requestAnimationFrame(step); }; v.explode(0); requestAnimationFrame(step); }
  function ask() {
    let hit = null; tray.append(h(`<form><div class="row"><p>Tap the spot you want changed.</p>${shut}</div><div class="more" hidden><textarea aria-label="What should change here?" placeholder="What should change here?" maxlength="1500"></textarea><div class="row" style="margin-top:8px"><button class="btn main">${icon('send', 16)}Ask for this change</button><p class="say" role="status"></p></div></div></form>`)); const f = $('form', tray), box = $('textarea', f);
    ask.tap = x => { if (!x) { if (!hit) $('p', f).textContent = 'Nothing there. Tap on a part.'; return; } clear(); hit = x; marks.push(v.dot(x.point), v.label(x.name, x.point, true, true)); $('p', f).innerHTML = `On <strong>${esc(x.name)}</strong>`; $('.more', f).hidden = false; box.focus({ preventScroll: true }); };
    f.onsubmit = async e => { e.preventDefault(); if (!hit) return; const text = box.value.trim(), say = $('.say', f); if (!text) { say.textContent = 'Write what should change.'; return box.focus(); }
      const r = x => x.map(n => Math.round(n * 10) / 10), data = { design: info.slug, part: hit.id, part_name: hit.name, point_mm: r(hit.point), point_on_part_mm: r(hit.own), facing: r(hit.normal), near: hit.snap ? { kind: hit.snap.kind, at_mm: r(hit.snap.at), diameter_mm: hit.snap.r ? mm2(hit.snap.r * 2) : undefined } : null, params: app.params, exploded: v.apart > 0, request: text };
      const msg = `Change request for "${info.about.title}", part "${hit.name}" (${hit.id}) at ${r(hit.point).join(', ')} mm: ${text}`;
      try { if (!window.UPA?.send) throw 0; await window.UPA.send(msg, { data, image: v.picture() }); box.value = ''; say.textContent = 'Sent to the chat.'; } catch { try { await navigator.clipboard.writeText(msg); say.textContent = 'Could not reach the chat, so the request was copied. Paste it there.'; } catch { say.textContent = 'Could not reach the chat. Please type the request there.'; } } };
  }
  v.onTap = hit => { if (mode === 'measure') return measure.tap(hit); if (mode === 'ask') return ask.tap(hit); v.select(hit && hit.id !== v.selected ? hit.id : null); drawParts(); if (v.selected) $('.part.on', list)?.scrollIntoView({ block: 'nearest' }); };
  v.onKey = e => { if (e.key === 'Escape' && mode) { setMode(''); return true; } };
  off.push(app.on(() => { facts(); if (shown >= 0) { shown = -1; v.only(null); } drawNotes(); drawParts(); if (mode === 'size') setMode('size'); if (mode === 'measure') setMode('measure'); if (mode === 'ask') clear(); if (v.clip && mode !== 'cut') v.section(v.clip); }));
  facts(); drawNotes(); drawParts();
  return () => { setMode(''); v.section(null); if (shown >= 0) v.only(null); if (v.apart) { v.explode(0); v.fit(); } v.select(null); tray.onclick = null; tools.onclick = null; for (const f of off) f(); };
}
const mm2 = v => (Math.round(v * 100) / 100).toString();
