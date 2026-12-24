// Try it tab: runs the design's own scene (try.js) with physics. The physics engine loads only when this tab opens.
import { $, h, esc } from './main.js';
import { Kit, loadPhysics, spun, STEP } from './physics.js';
let engine = null;

export default async function tryTab(app, panel) {
  const m = await import('../try.js'), { viewer: v, icon, info } = app, over = $('.over'), size = n => (n / 1e6).toFixed(1) + ' MB'; let gone = false, game = null, kit = null , last = 0, owed = 0, shown = 0;
  const state = app.tryState ??= { scene: m.scenes[0].id, set: Object.fromEntries(Object.entries(m.sets || {}).map(([k, d]) => [k, d.value])) };
  // ---- panel
  panel.append(h(`<p class="callout">${icon('info')}<span>${esc(m.note || 'A model to play with, not proof.')}</span></p>`));
  const scenes = h('<section><h2>Scene</h2><div class="presets"></div></section>'), sets = h('<section class="fields"></section>'), acts = h('<section><h2>Do</h2><div class="presets"></div></section>'), read = h('<section><h2>Readings</h2><div class="reads"></div></section>'); panel.append(scenes, sets, acts, read);
  for (const s of m.scenes) { const b = h(`<button type="button" class="btn" data-id="${esc(s.id)}">${esc(s.label)}</button>`); b.onclick = () => { state.scene = s.id; begin(); }; $('.presets', scenes).append(b); }
  for (const [k, d] of Object.entries(m.sets || {})) { const f = h(`<div class="field"><div class="top"><label for="t-${k}">${esc(d.label)}</label><select id="t-${k}">${d.options.map(o => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('')}</select></div></div>`), s = $('select', f); s.value = state.set[k]; s.onchange = () => { state.set[k] = s.value; if (game?.change) game.change(k, s.value); else begin(); }; sets.append(f); }
  for (const a of m.actions || []) { const b = h(`<button type="button" class="btn" data-act="${esc(a.id)}">${esc(a.label)}</button>`); b.onclick = () => { game?.act(a.id); v.draw(); }; $('.presets', acts).append(b); }
  const reset = h(`<button type="button" class="btn reset">${icon('reset', 16)}Reset</button>`); reset.onclick = () => begin(); $('.presets', acts).append(reset);
  if (!m.actions?.length) $('h2', acts).textContent = 'Start again';
  // ---- buttons over the picture
  const says = h('<p class="says" role="status"></p>'), padBox = h('<div class="pad"><div class="left"></div><div class="mid"></div><div class="right"></div></div>'); over.append(says, padBox);
  const held = new Set(), keyOf = {};
  const press = (id, b) => { held.add(id); b?.classList.add('on'); v.draw(); }, lift = (id, b) => { held.delete(id); b?.classList.remove('on'); };
  for (const p of m.pad || []) {
    const b = h(`<button type="button" data-pad="${p.id}" aria-label="${esc(p.label)}" title="${esc(p.label)}">${icon(p.icon, 26)}</button>`); $('.' + p.side, padBox).append(b); for (const k of p.keys || []) keyOf[k.toLowerCase()] = [p.id, b];
    b.onpointerdown = e => { b.setPointerCapture?.(e.pointerId); press(p.id, b); e.preventDefault(); }; b.onpointerup = b.onpointercancel = b.onlostpointercapture = () => lift(p.id, b); b.oncontextmenu = e => e.preventDefault();
    b.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { press(p.id, b); e.preventDefault(); e.stopPropagation(); } }; b.onkeyup = e => { if (e.key === 'Enter' || e.key === ' ') lift(p.id, b); }; b.onblur = () => lift(p.id, b);
  }
  if (m.stop) { const b = h(`<button type="button" class="stop">${icon('stop', 20)}<span>${esc(m.stop.label)}</span></button>`); b.onclick = () => { held.clear(); game?.act('stop'); v.draw(); }; $('.mid', padBox).append(b); }
  const typing = e => /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.ctrlKey || e.metaKey || e.altKey;
  const down = e => { if (typing(e)) return; if (m.stop?.keys?.includes(e.key) && e.target.tagName !== 'BUTTON') { held.clear(); game?.act('stop'); e.preventDefault(); return; } const k = keyOf[e.key.toLowerCase()]; if (!k || (e.key.startsWith('Arrow') && e.target.closest?.('.tabs'))) return; press(...k); e.preventDefault(); };
  const up = e => { const k = keyOf[e.key.toLowerCase()]; if (k) lift(...k); }, blur = () => { held.clear(); padBox.querySelectorAll('.on').forEach(b => b.classList.remove('on')); };
  addEventListener('keydown', down); addEventListener('keyup', up); addEventListener('blur', blur); v.onKey = e => !!keyOf[e.key.toLowerCase()];
  // ---- picking up loose things
  const c = v.canvas, spot = e => { const b = c.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
  const grab = e => { if (!kit || !e.isPrimary) return; const at = spot(e), x = v.pickExtra(...at), t = x && kit.things.find(q => q.node === x.node && q.kg); if (!t) return; const front = v.pick(...at); if (front && v.camera.position.distanceTo({ x: front.point[0], y: front.point[1], z: front.point[2] }) < x.distance - 1) return;
    const o = kit.where(t), q = t.rb.rotation(), p = x.at.map(n => n / 1000); kit.hold = { t, own: spun({ x: -q.x, y: -q.y, z: -q.z, w: q.w }, p.map((n, k) => n - o[k])), to: p, low: Math.min(.05, p[2]) }; t.rb.wakeUp(); v.controls.enabled = false; c.setPointerCapture?.(e.pointerId); e.stopImmediatePropagation(); };
  const move = e => { if (!kit?.hold) return; const p = v.onPlane(...spot(e), kit.hold.to.map(n => n * 1000)); if (p) kit.hold.to = [p[0] / 1000, p[1] / 1000, Math.max(kit.hold.low, p[2] / 1000)]; }, drop = () => { if (kit) kit.hold = null; v.controls.enabled = true; };
  c.addEventListener('pointerdown', grab, true); c.addEventListener('pointermove', move); c.addEventListener('pointerup', drop); c.addEventListener('pointercancel', drop);
  v.onTap = hit => { if (hit) game?.tap?.(hit); };

  // ---- running
  const meter = b => b ? `<span class="meter" aria-hidden="true"><i class="${b.state || ''}" style="width:${Math.min(100, b.at / b.max * 100).toFixed(1)}%"></i>${(b.marks || []).map(x => `<b style="left:${(x / b.max * 100).toFixed(1)}%"></b>`).join('')}</span>` : '';
  function show() { const r = app.tryRead = game.read(); if (says.textContent !== r.says.text) says.textContent = r.says.text; says.className = 'says ' + r.says.state; $('.reads', read).innerHTML = r.rows.map(x => `<div class="fig read"><span>${esc(x.name)}</span><span class="val">${esc(x.value)}</span>${meter(x.bar)}${x.sub ? `<span class="sub">${esc(x.sub)}</span>` : ''}</div>`).join(''); }
  let seen = null;
  function follow() { const p = kit.where(game.follow); if (seen) v.carry(p.map((x, k) => (x - seen[k]) * 1000)); seen = p; }
  function begin() {
    if (!engine || gone) return; game?.end?.(); kit?.end(); blur(); const scene = m.scenes.find(s => s.id === state.scene) || m.scenes[0]; for (const b of $('.presets', scenes).children) b.setAttribute('aria-pressed', b.dataset.id === scene.id);
    kit = new Kit(engine, app.ctx, v); game = app.game = m.make(kit, app.ctx, scene, state.set); app.kit = kit; seen = null; owed = last = shown = 0; v.view(m.look || 'iso', true); const p = kit.where(game.follow); v.carry(p.map(x => x * 1000)); v.zoom(m.distance || 1.25); seen = p; kit.draw(); show(); v.draw();
  }
  v.onFrame = now => {
    if (!game || gone) return false; if (document.hidden) { last = 0; return false; } owed += Math.min(.05, last ? (now - last) / 1000 : STEP); last = now; const t0 = performance.now(); let n = 0;
    while (owed >= STEP) { game.step(held); owed -= STEP; n++; if (performance.now() - t0 > 24) { owed = 0; break; } } // a slow device runs in slow motion rather than freezing
    app.stepMs = n ? (performance.now() - t0) / n : app.stepMs; if (!kit.fine()) { begin(); return true; } follow(); kit.draw(); if (now - shown > 120) { shown = now; show(); } return true;
  };
  const wake = () => v.draw(); document.addEventListener('visibilitychange', wake);
  const off = app.on(() => { begin(); });
  v.explode(0); v.edges(false); v.noGrid = true; v.gridNode.visible = false; v.noFloor = true;
  if (!engine) { app.busy('Loading the physics engine'); try { engine = await loadPhysics(null, info.physics, (got, total) => app.busy(got >= total ? 'Starting the physics engine' : `Loading the physics engine, ${size(got)} of ${size(total)}`)); } catch (e) { app.busy(''); throw e; } app.busy(''); }
  if (!gone) begin();
  return () => {
    gone = true; off(); game?.end?.(); kit?.end(); game = kit = app.game = app.kit = null; removeEventListener('keydown', down); removeEventListener('keyup', up); removeEventListener('blur', blur); document.removeEventListener('visibilitychange', wake);
    c.removeEventListener('pointerdown', grab, true); c.removeEventListener('pointermove', move); c.removeEventListener('pointerup', drop); c.removeEventListener('pointercancel', drop); drop(); v.onFrame = null; v.edges(true); v.noGrid = v.noFloor = false; v.grid(); v.view('iso', true);
  };
}
