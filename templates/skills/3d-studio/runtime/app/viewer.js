// The 3D view: draws only when something changed, so a phone stays cool.
import T from './three.js';
import { boxOf, explodeVectors, apply } from './maths.js';

const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
export const VIEWS = { iso: [-35, 25], front: [0, 4], back: [180, 4], left: [-90, 4], right: [90, 4], top: [0, 89.9] };

export class Viewer {
  constructor(stage) {
    this.stage = stage; this.canvas = stage.querySelector('canvas'); this.labelBox = stage.querySelector('.labels');
    this.renderer = new T.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2)); this.renderer.localClippingEnabled = true;
    this.renderer.toneMapping = T.NeutralToneMapping; this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true; this.renderer.shadowMap.type = T.PCFShadowMap; this.renderer.shadowMap.autoUpdate = false;
    this.scene = new T.Scene(); this.camera = new T.PerspectiveCamera(32, 1, 1, 10000); this.camera.up.set(0, 0, 1);
    this.root = new T.Group(); this.extra = new T.Group(); this.marks = new T.Group(); this.ground = new T.Group(); this.scene.add(this.root, this.extra, this.marks, this.ground);
    const pm = new T.PMREMGenerator(this.renderer), room = new RoomFor(); this.scene.environment = pm.fromScene(room, .04).texture; this.scene.environmentIntensity = .55; this.scene.environmentRotation.x = Math.PI / 2; pm.dispose();
    this.sun = new T.DirectionalLight('#fff', 2.1); this.sun.castShadow = true; this.sun.shadow.mapSize.set(2048, 2048); this.sun.shadow.radius = 4; this.scene.add(this.sun, this.sun.target);
    this.floor = new T.Mesh(new T.PlaneGeometry(1, 1), new T.ShadowMaterial({ opacity: .2 })); this.floor.receiveShadow = true; this.ground.add(this.floor);
    this.controls = new T.OrbitControls(this.camera, this.canvas); Object.assign(this.controls, { enableDamping: !matchMedia('(prefers-reduced-motion: reduce)').matches, dampingFactor: .12, zoomToCursor: true, screenSpacePanning: true });
    this.controls.addEventListener('change', () => this.draw());
    this.parts = new Map(); this.shapes = []; this.labels = new Set(); this.clip = null; this.apart = 0; this.selected = null; this.wantShadow = true;
    this.plane = new T.Plane(); this.lineMat = new T.LineBasicMaterial({ transparent: true });
    this.theme(); matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.theme());
    new MutationObserver(() => this.theme()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-contrast', 'class'] });
    new ResizeObserver(() => this.resize()).observe(stage); this.resize(); this.listen();
    this.canvas.addEventListener('webglcontextlost', e => e.preventDefault()); this.canvas.addEventListener('webglcontextrestored', () => { this.wantShadow = true; this.draw(); });
  }
  theme() {
    this.dark = getComputedStyle(document.documentElement).colorScheme.includes('dark') && !getComputedStyle(document.documentElement).colorScheme.includes('light');
    this.lineMat.color.set(this.dark ? '#aab4cc' : '#101a3a'); this.lineMat.opacity = this.dark ? .38 : .42; this.floor.material.opacity = this.dark ? .36 : .16;
    this.accent = css('--ts-accent') || '#f5a524'; this.gridColour = css('--ts-border-strong'); this.grid(); this.onTheme?.(); this.draw();
  }
  resize() { const w = this.stage.clientWidth, h = this.stage.clientHeight; if (!w || !h) return; this.renderer.setSize(w, h, false); const was = this.camera.aspect; this.camera.aspect = w / h; this.camera.updateProjectionMatrix(); this.w = w; this.h = h; if (this.untouched && was !== this.camera.aspect) this.view('iso', true); this.draw(); }

  // ---- model ----
  setModel(parts, meshes, keepView) {
    const old = this.parts; this.root.clear(); for (const s of this.shapes) { s.geo.dispose(); s.lines.dispose(); }
    this.shapes = meshes.map(m => {
      const geo = new T.BufferGeometry(); geo.setAttribute('position', new T.BufferAttribute(m.positions, 3)); geo.setAttribute('normal', new T.BufferAttribute(m.normals, 3)); geo.setIndex(new T.BufferAttribute(m.index, 1)); geo.computeBoundingSphere();
      const lines = new T.BufferGeometry(); lines.setAttribute('position', new T.BufferAttribute(m.lines, 3)); return { geo, lines, mesh: m };
    });
    this.parts = new Map(); const boxes = parts.map(p => boxOf(meshes[p.shape].positions, p.matrix)), away = explodeVectors(parts, boxes);
    parts.forEach((p, i) => {
      const s = this.shapes[p.shape], look = { metal: { metalness: .75, roughness: .38 }, clear: { metalness: 0, roughness: .1, transparent: true, opacity: .32, depthWrite: false }, matt: { metalness: 0, roughness: .62 }, glow: { metalness: 0, roughness: 1 } }[p.look] || {};
      const mat = new T.MeshStandardMaterial({ color: p.colour, ...look }); solidCut(mat);
      const node = new T.Group(); node.matrixAutoUpdate = false; const mesh = new T.Mesh(s.geo, mat), edges = new T.LineSegments(s.lines, this.lineMat); mesh.castShadow = p.look !== 'clear'; mesh.receiveShadow = true; mesh.userData.id = p.id;
      node.add(mesh, edges); this.root.add(node); const base = new T.Matrix4().fromArray(p.matrix);
      this.parts.set(p.id, { ...p, node, mesh, edges, mat, base, away: away[i], box: boxes[i], visible: old.get(p.id)?.visible ?? !p.hidden });
    });
    for (const p of this.parts.values()) p.node.visible = p.visible;
    if (this.selected && !this.parts.has(this.selected)) this.selected = null;
    this.measureBox(); this.place(); this.applyClip(); this.paint(); this.grid(); if (!keepView) this.view('iso', true);
  }
  measureBox() {
    const b = new T.Box3(), own = [...this.parts.values()].filter(p => p.kind !== 'context'); for (const p of own.length ? own : this.parts.values()) b.union(new T.Box3(new T.Vector3(...p.box.min), new T.Vector3(...p.box.max)));
    this.box = b; this.size = b.getSize(new T.Vector3()); this.span = this.size.length() || 1;
  }
  place() { for (const p of this.parts.values()) { p.node.matrix.copy(p.base); if (this.apart) { const e = p.node.matrix.elements; for (let k = 0; k < 3; k++) e[12 + k] += p.away[k] * this.apart; } p.node.matrixWorldNeedsUpdate = true; } this.shadowSoon(); }
  explode(t) { this.apart = t; this.place(); }
  /** Moves one part (used by Try it and Build it). m: 16 numbers, or null for its own place. */
  pose(id, m) { const p = this.parts.get(id); if (!p) return; if (m) p.node.matrix.fromArray(m); else p.node.matrix.copy(p.base); p.node.matrixWorldNeedsUpdate = true; }
  show(ids, on) { for (const id of [ids].flat()) { const p = this.parts.get(id); if (p) p.node.visible = p.visible = on; } this.shadowSoon(); }
  only(ids) { for (const p of this.parts.values()) p.node.visible = p.visible = ids ? ids.includes(p.id) : !p.hidden; this.shadowSoon(); }
  select(id) { this.selected = id; this.paint(); this.draw(); }
  /** Tints parts: { id: colour }. Used to mark the weakest spot. */
  tint(map) { this.tints = map; this.paint(); this.draw(); }
  paint() { for (const p of this.parts.values()) { const c = this.tints?.[p.id]; p.mat.color.set(c || p.colour); const on = p.id === this.selected; p.mat.emissive.set(on ? this.accent : p.look === 'glow' ? p.colour : '#000'); p.mat.emissiveIntensity = on ? .38 : p.look === 'glow' ? .85 : 0; } }
  shadowSoon() { this.wantShadow = true; this.draw(); }
  grid() {
    if (this.gridNode) { this.ground.remove(this.gridNode); this.gridNode.geometry.dispose(); this.gridNode.material.dispose(); } if (!this.box || !this.size) return;
    const step = [1, 5, 10, 50, 100, 500, 1000].find(s => this.span / s < 22) || 1000, n = Math.ceil(this.span * 1.3 / step) * 2, c = this.box.getCenter(new T.Vector3());
    const g = this.gridNode = new T.GridHelper(n * step, n, this.gridColour, this.gridColour); g.rotation.x = Math.PI / 2; g.position.set(Math.round(c.x / step) * step, Math.round(c.y / step) * step, this.box.min.z - this.span * .002); g.material.transparent = true; g.material.opacity = .28; g.visible = !this.noGrid; this.ground.add(g);
    this.floor.scale.setScalar(this.span * 6); this.floor.position.set(c.x, c.y, this.box.min.z - this.span * .001); this.lightUp(c, this.span);
  }
  lightUp(c, span) { this.sun.position.set(c.x - span * .8, c.y - span * 1.1, c.z + span * 1.9); this.sun.target.position.copy(c); const s = this.sun.shadow.camera, r = span * .95; Object.assign(s, { left: -r, right: r, top: r, bottom: -r, near: span * .2, far: span * 5 }); s.updateProjectionMatrix(); this.sun.shadow.normalBias = span * .0006; this.sun.shadow.bias = -.0004; this.shadowSoon(); }

  /** Leans the whole design and the ground under it, to show a slope. Degrees about an axis through the origin; 0 puts it back. */
  tilt(axis, deg) { const q = new T.Quaternion().setFromAxisAngle(new T.Vector3(...axis), deg * Math.PI / 180); for (const g of [this.root, this.marks, this.ground]) g.quaternion.copy(q); this.shadowSoon(); }
  /** Turns a part glassy, so what is behind or inside it can be seen. */
  ghost(id, on) { const p = this.parts.get(id); if (!p || !!p.ghosted === on) return; p.ghosted = on; if (on) { p.was = [p.mat.transparent, p.mat.opacity, p.mat.depthWrite]; Object.assign(p.mat, { transparent: true, opacity: .1, depthWrite: false }); } else [p.mat.transparent, p.mat.opacity, p.mat.depthWrite] = p.was; p.edges.visible = !on; p.mesh.castShadow = !on && p.look !== 'clear'; p.mat.needsUpdate = true; this.shadowSoon(); }
  /** Looks at just these parts, from where the camera is now. */
  fitParts(ids) { const all = this.box, b = new T.Box3(); for (const id of ids) { const p = this.parts.get(id); if (p) b.union(new T.Box3(new T.Vector3(...p.box.min), new T.Vector3(...p.box.max))); } if (b.isEmpty()) return; this.box = b; this.fit(1.15); this.box = all; }
  edges(on) { for (const p of this.parts.values()) p.edges.visible = on; this.draw(); }

  // ---- things in Try it that are not part of the design (sizes in metres) ----
  extraShape(s, colour, rough) {
    const k = 1000, geo = s.heart ? heart(s.heart * k) : s.box ? new T.BoxGeometry(...s.box.map(v => v * k)) : s.ball ? new T.SphereGeometry(s.ball * k, 24, 16) : new T.CylinderGeometry((s.tip ?? s.rod[0]) * k, s.rod[0] * k, s.rod[1] * k, 20);
    if (s.rod) { const [x, y, z] = s.along || [0, 0, 1]; geo.applyQuaternion(new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 1, 0), new T.Vector3(x, y, z).normalize())); }
    const m = new T.Mesh(geo, new T.MeshStandardMaterial({ color: colour, roughness: rough })); m.castShadow = !s.box || Math.max(...s.box) < 2; m.receiveShadow = true; m.matrixAutoUpdate = false; this.extra.add(m); return m;
  }
  placeExtra(node, m) { node.matrix.fromArray(m); node.matrixWorldNeedsUpdate = true; }
  dropExtra(node) { this.extra.remove(node); node.geometry.dispose(); node.material.dispose(); }
  pickExtra(x, y) { const ray = new T.Raycaster(); ray.setFromCamera(new T.Vector2(x / this.w * 2 - 1, 1 - y / this.h * 2), this.camera); const h = ray.intersectObjects(this.extra.children, false)[0]; return h ? { node: h.object, at: h.point.toArray(), distance: h.distance } : null; }
  /** Where the pointer is on the plane that faces the camera through a point. */
  onPlane(x, y, through) { const ray = new T.Raycaster(); ray.setFromCamera(new T.Vector2(x / this.w * 2 - 1, 1 - y / this.h * 2), this.camera); const n = this.camera.getWorldDirection(new T.Vector3()), out = new T.Vector3(); return ray.ray.intersectPlane(new T.Plane().setFromNormalAndCoplanarPoint(n, new T.Vector3(...through)), out) ? out.toArray() : null; }
  /** Moves camera, aim and light along with something. */
  carry(d) { const v = new T.Vector3(...d); this.camera.position.add(v); this.controls.target.add(v); this.sun.position.add(v); this.sun.target.position.add(v); this.sun.target.updateMatrixWorld(); }
  // ---- camera ----
  view(name, still) {
    if (!this.box) return; const [turn, tilt] = (Array.isArray(name) ? name : VIEWS[name]).map(d => d * Math.PI / 180), c = this.box.getCenter(new T.Vector3()), dir = new T.Vector3(Math.sin(turn) * Math.cos(tilt), -Math.cos(turn) * Math.cos(tilt), Math.sin(tilt));
    this.frame(c, dir, still); this.untouched = still;
  }
  frame(c, dir, still, more = 1) { // far enough to fit every corner of the box
    const f = Math.tan(this.camera.fov * Math.PI / 360), right = new T.Vector3().crossVectors(new T.Vector3(0, 0, 1), dir).normalize(), up = new T.Vector3().crossVectors(dir, right); let d = 0;
    const room = Math.max(.6, 1 - 130 / this.h), grow = more + this.apart * .75; for (let i = 0; i < 8; i++) { const v = new T.Vector3(i & 1 ? this.box.max.x : this.box.min.x, i & 2 ? this.box.max.y : this.box.min.y, i & 4 ? this.box.max.z : this.box.min.z).sub(c).multiplyScalar(grow); d = Math.max(d, v.dot(dir) + Math.abs(v.dot(up)) / f / room, v.dot(dir) + Math.abs(v.dot(right)) / f / this.camera.aspect / .9); }
    d *= .95; const to = c.clone().addScaledVector(dir, d), aim = c.clone().addScaledVector(up, -d * f * 50 / this.h); to.addScaledVector(up, -d * f * 50 / this.h); this.controls.minDistance = this.span * .05; this.controls.maxDistance = this.span * 12; this.camera.near = this.span * .01; this.camera.far = this.span * 30; this.camera.updateProjectionMatrix();
    if (still || !this.controls.enableDamping) { this.camera.position.copy(to); this.controls.target.copy(aim); this.controls.update(); this.draw(); return; }
    const p0 = this.camera.position.clone(), a0 = this.controls.target.clone(), t0 = performance.now(); this.fly = now => { const t = Math.min(1, (now - t0) / 320), e = 1 - (1 - t) ** 3; this.camera.position.lerpVectors(p0, to, e); const r = p0.distanceTo(a0) * (1 - e) + to.distanceTo(aim) * e; this.controls.target.lerpVectors(a0, aim, e); this.camera.position.sub(this.controls.target).setLength(r).add(this.controls.target); if (t === 1) this.fly = null; }; this.draw();
  }
  fit(more) { const dir = this.camera.position.clone().sub(this.controls.target).normalize(); this.frame(this.box.getCenter(new T.Vector3()), dir, false, more); }
  turn(dx, dy) { const s = new T.Spherical(), v = this.camera.position.clone().sub(this.controls.target), q = new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 0, 1), new T.Vector3(0, 1, 0)); v.applyQuaternion(q); s.setFromVector3(v); s.theta += dx; s.phi = Math.min(Math.PI - .02, Math.max(.02, s.phi + dy)); v.setFromSpherical(s).applyQuaternion(q.invert()); this.camera.position.copy(this.controls.target).add(v); this.controls.update(); this.draw(); }
  zoom(f) { this.camera.position.sub(this.controls.target).multiplyScalar(f).add(this.controls.target); this.controls.update(); this.draw(); }

  // ---- cut ----
  section(c) { this.clip = c; this.applyClip(); this.draw(); }
  applyClip() {
    const c = this.clip; if (c) { const n = new T.Vector3(); n[c.axis] = c.flip ? 1 : -1; this.plane.set(n, c.flip ? -c.at : c.at); }
    for (const p of this.parts.values()) { const on = !!c, side = on ? T.DoubleSide : T.FrontSide; p.mat.clippingPlanes = on ? [this.plane] : null; if (p.mat.side !== side) { p.mat.side = side; p.mat.needsUpdate = true; } } this.lineMat.clippingPlanes = c ? [this.plane] : null;
  }

  // ---- pointing ----
  listen() {
    let from = null, many = false; const c = this.canvas;
    c.addEventListener('pointerdown', e => { many = !e.isPrimary || (from && many); from = { x: e.clientX, y: e.clientY, t: e.timeStamp }; this.untouched = false; });
    c.addEventListener('pointerup', e => { if (!from || many || Math.hypot(e.clientX - from.x, e.clientY - from.y) > 7 || e.timeStamp - from.t > 700 || e.button) { if (e.isPrimary) many = false; return; } const b = c.getBoundingClientRect(); this.onTap?.(this.pickNear(e.clientX - b.left, e.clientY - b.top, e.pointerType === 'touch' ? 12 : 5), e); });
    c.addEventListener('wheel', () => { this.untouched = false; }, { passive: true });
    c.addEventListener('keydown', e => { if (this.onKey?.(e)) return; const k = { ArrowLeft: [-.12, 0], ArrowRight: [.12, 0], ArrowUp: [0, -.1], ArrowDown: [0, .1] }[e.key]; if (k) this.turn(...k); else if (e.key === '+' || e.key === '=') this.zoom(.88); else if (e.key === '-') this.zoom(1.14); else return; e.preventDefault(); });
  }
  /** What is under a finger: a thin wire is hard to hit exactly, so look a little around the spot too. */
  pickNear(x, y, r) { let hit = this.pick(x, y); for (let i = 0; i < 16 && !hit; i++) { const a = i * Math.PI / 4, d = i < 8 ? r / 2 : r; hit = this.pick(x + d * Math.cos(a), y + d * Math.sin(a)); } return hit; }
  pick(x, y) {
    const ray = new T.Raycaster(); ray.setFromCamera(new T.Vector2(x / this.w * 2 - 1, 1 - y / this.h * 2), this.camera);
    const hit = ray.intersectObjects([...this.parts.values()].filter(p => p.node.visible).map(p => p.mesh), false).find(h => !this.clip || this.plane.distanceToPoint(h.point) >= 0); if (!hit) return null;
    const p = this.parts.get(hit.object.userData.id), m = p.node.matrixWorld; const normal = hit.face.normal.clone().transformDirection(m), own = hit.point.clone().applyMatrix4(m.clone().invert());
    return { id: p.id, name: p.name, point: hit.point.toArray(), own: own.toArray(), normal: normal.toArray(), snap: this.snap(p, x, y, hit) };
  }
  /** The CAD edge under the finger: a circle (its centre and diameter), a straight edge, or a corner. */
  snap(p, x, y, hit) {
    const { lines, starts } = this.shapes[p.shape].mesh, m = p.node.matrixWorld, reach = matchMedia('(pointer: coarse)').matches ? 20 : 10, v = new T.Vector3(), at = i => v.set(lines[3 * i], lines[3 * i + 1], lines[3 * i + 2]).applyMatrix4(m).clone(); let best = null, bd = reach;
    const scr = q => { const s = q.clone().project(this.camera); return [(s.x + 1) * this.w / 2, (1 - s.y) * this.h / 2]; }, room = this.camera.position.distanceTo(hit.point) * .05;
    for (let i = 0; i < lines.length / 3; i += 2) { const a = at(i), b = at(i + 1), [ax, ay] = scr(a), [bx, by] = scr(b), l = (bx - ax) ** 2 + (by - ay) ** 2, t = l ? Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / l)) : 0, d = Math.hypot(ax + (bx - ax) * t - x, ay + (by - ay) * t - y); if (d < bd) { const q = a.clone().lerp(b, t); if (q.distanceTo(hit.point) < room) { bd = d; best = { i, q }; } } }
    if (!best) return null; let g = 0; while (g + 1 < starts.length && starts[g + 1] <= best.i) g++; const s0 = starts[g], s1 = starts[g + 1] ?? lines.length / 3, pts = [at(s0)]; for (let i = s0; i < s1; i += 2) pts.push(at(i + 1));
    const len = pts.slice(1).reduce((n, q, i) => n + q.distanceTo(pts[i]), 0), ends = [pts[0], pts.at(-1)], straight = ends[0].distanceTo(ends[1]) > len * .9999;
    if (!straight && pts.length > 3) { const c = circle(pts[0], pts[Math.floor(pts.length / 3)], pts[Math.floor(pts.length * 2 / 3)]); if (c && pts.every(q => Math.abs(q.distanceTo(c.centre) - c.r) < c.r * .01)) return { kind: 'circle', at: c.centre.toArray(), r: c.r, path: pts }; }
    for (const e of ends) { const [ex, ey] = scr(e); if (Math.hypot(ex - x, ey - y) < reach) return { kind: 'corner', at: e.toArray(), length: straight ? len : 0, path: pts }; }
    return { kind: straight ? 'line' : 'curve', at: best.q.toArray(), length: len, path: pts };
  }

  // ---- marks and labels ----
  label(text, at, strong, above) { const el = document.createElement('div'); el.className = 'label' + (strong ? ' strong' : '') + (above ? ' above' : ''); el.textContent = text; this.labelBox.append(el); const l = { el, at: new T.Vector3(...at), remove: () => { el.remove(); this.labels.delete(l); this.draw(); }, set: t => { el.textContent = t; this.draw(); } }; this.labels.add(l); this.draw(); return l; }
  line(points, colour = this.accent) { const g = new T.BufferGeometry().setFromPoints(points.map(p => p.isVector3 ? p : new T.Vector3(...p))), m = new T.Line(g, new T.LineBasicMaterial({ color: colour, depthTest: false, transparent: true })); m.renderOrder = 9; this.marks.add(m); this.draw(); return m; }
  dot(at, colour = this.accent) { const m = new T.Mesh(new T.SphereGeometry(1, 16, 12), new T.MeshBasicMaterial({ color: colour, depthTest: false, transparent: true })); m.position.set(...at); m.renderOrder = 10; m.userData.px = 5; this.marks.add(m); this.draw(); return m; }
  unmark(list) { for (const m of list) { m.remove ? m.isObject3D ? (this.marks.remove(m), m.geometry.dispose(), m.material.dispose()) : m.remove() : 0; } this.draw(); }
  picture() { this.render(); return this.canvas.toDataURL('image/jpeg', .82); }

  // ---- drawing ----
  draw() { if (!this.frameId) this.frameId = requestAnimationFrame(t => { this.frameId = 0; this.tick(t); }); }
  tick(t) { const more = this.onFrame?.(t); this.fly?.(t); const moved = this.controls.update(); this.render(); if (more || this.fly || moved) this.draw(); }
  render() {
    if (this.wantShadow) { this.renderer.shadowMap.needsUpdate = true; this.wantShadow = false; }
    this.floor.visible = !this.noFloor && this.camera.position.z > this.floor.position.z; const f = Math.tan(this.camera.fov * Math.PI / 360) * 2 / this.h;
    for (const m of this.marks.children) if (m.userData.px) m.scale.setScalar(this.camera.position.distanceTo(m.position) * f * m.userData.px);
    this.renderer.render(this.scene, this.camera);
    for (const l of this.labels) { const s = l.at.clone().applyQuaternion(this.root.quaternion).project(this.camera), on = s.z < 1; l.el.style.display = on ? '' : 'none'; if (on) l.el.style.transform = `translate(${((s.x + 1) * this.w / 2).toFixed(1)}px, ${((1 - s.y) * this.h / 2).toFixed(1)}px) translate(-50%, -50%)`; }
  }
}
function circle(a, b, c) { const u = b.clone().sub(a), v = c.clone().sub(a), n = u.clone().cross(v), d = 2 * n.lengthSq(); if (d < 1e-12) return null; const o = n.clone().cross(u).multiplyScalar(v.lengthSq()).add(v.clone().cross(n).multiplyScalar(u.lengthSq())).divideScalar(d); return { centre: a.clone().add(o), r: o.length() }; }
class RoomFor extends T.RoomEnvironment {}
/** Behind a cut you see the inside faces of a solid. Painting them flat with a hatch reads as the cut surface. */
function solidCut(mat) {
  mat.onBeforeCompile = s => { s.fragmentShader = s.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>\n#ifdef DOUBLE_SIDED\nif (!gl_FrontFacing) { vec3 flat_ = mix(diffuse, vec3(.5), .15); float h_ = step(mod(gl_FragCoord.x + gl_FragCoord.y, 14.), 2.); gl_FragColor = linearToOutputTexel(vec4(flat_ * mix(.85, .5, h_) + .03, 1.)); }\n#endif'); };
  mat.customProgramCacheKey = () => 'cut';
}

/** A small heart that faces the front, for Try it: a ball pushed into shape. */
function heart(w) { const g = new T.SphereGeometry(w / 2, 28, 20), p = g.attributes.position; for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i); p.setXYZ(i, x * 1.05, p.getY(i) * .5, z * .85 + Math.abs(x) * .75 - w * .12); } g.computeVertexNormals(); return g; }
