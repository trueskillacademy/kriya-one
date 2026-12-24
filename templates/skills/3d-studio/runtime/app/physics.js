// Rigid-body physics for the Try it tab. Metres, kilograms and seconds in here; the 3D view stays in millimetres.
// Runs without a screen too (view = null), which is how the build script tries every scene.
import { apply } from './maths.js';
import { library } from './libs.js';
import { fetchPacked } from './pack.js';

export async function loadPhysics(bytes, info, onBytes) {
  const R = await library('rapier'); await R.start(bytes ?? await fetchPacked(new URL('../vendor/rapier.wasm.br', import.meta.url).href, { keep: info?.key, onBytes })); return R;
}
export const STEP = 1 / 240;
const V = (x, y, z) => ({ x, y, z }), at = p => V(p[0], p[1], p[2]), Q0 = { x: 0, y: 0, z: 0, w: 1 };
export const turned = ([x, y, z], deg) => { const l = Math.hypot(x, y, z) || 1, a = deg * Math.PI / 360, s = Math.sin(a) / l; return { x: x * s, y: y * s, z: z * s, w: Math.cos(a) }; };
export const spun = (q, v) => { const { x, y, z, w } = q, [a, b, c] = v, tx = 2 * (y * c - z * b), ty = 2 * (z * a - x * c), tz = 2 * (x * b - y * a); return [a + w * tx + y * tz - z * ty, b + w * ty + z * tx - x * tz, c + w * tz + x * ty - y * tx]; };
function matrix(p, q) { const { x, y, z, w } = q; return [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0, 2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0, 2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0, p.x * 1000, p.y * 1000, p.z * 1000, 1]; }
const times = (a, b) => { const o = new Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[4 * c + r] = a[r] * b[4 * c] + a[4 + r] * b[4 * c + 1] + a[8 + r] * b[4 * c + 2] + a[12 + r] * b[4 * c + 3]; return o; };

export class Kit {
  constructor(R, ctx, view = null) { this.R = R; this.ctx = ctx; this.view = view; this.world = new R.World(V(0, 0, -9.81)); this.world.timestep = STEP; this.world.numSolverIterations = 8; this.bodies = []; this.things = []; this.tyres = []; this.time = 0; }
  /** A moving or fixed group of the design's own parts. Weight, balance point and inertia come from the parts. Extra weights: [{ grams, centre }] in mm. */
  body({ parts = [], extras = [], fixed = false, place = [0, 0, 0], turn = Q0, damping = 0 }) {
    const R = this.R, desc = fixed ? R.RigidBodyDesc.fixed() : R.RigidBodyDesc.dynamic(); desc.setTranslation(...place).setRotation(turn).setCanSleep(false).setLinearDamping(damping).setAngularDamping(damping);
    const own = this.ctx.parts.filter(p => parts.includes(p.id)), list = [...own, ...extras];
    if (!fixed) {
      const kg = list.reduce((n, p) => n + p.grams, 0) / 1000 || .001, c = [0, 1, 2].map(k => list.reduce((n, p) => n + p.grams * p.centre[k], 0) / 1e6 / kg), I = [0, 0, 0];
      for (const p of list) { const m = p.grams / 1000, s = p.box ? [0, 1, 2].map(k => (p.box.max[k] - p.box.min[k]) / 1000) : [.05, .05, .05], d = p.centre.map((v, k) => v / 1000 - c[k]); for (let k = 0; k < 3; k++) { const a = (k + 1) % 3, b = (k + 2) % 3; I[k] += m * ((s[a] ** 2 + s[b] ** 2) / 12 + d[a] ** 2 + d[b] ** 2); } }
      desc.setAdditionalMassProperties(kg, at(c), at(I.map(v => Math.max(v, 1e-6))), Q0); var weight = kg, centre = c;
    }
    const body = { rb: this.world.createRigidBody(desc), parts: own.map(p => ({ id: p.id, m: p.matrix })), kg: weight, centre }; this.bodies.push(body); return body;
  }
  /** Adds a collision shape to a body. shape: { box:[x,y,z] } | { ball:r } | { rod:[r, length], along:[x,y,z] }, sizes in metres, centre at `place`. */
  hull(body, { box, ball, rod, along = [0, 0, 1], round = 0, place = [0, 0, 0], turn, grip = .6, bounce = 0, rule, layer }) {
    const C = this.R.ColliderDesc; let d, q = turn;
    if (box) d = round ? C.roundCuboid(box[0] / 2 - round, box[1] / 2 - round, box[2] / 2 - round, round) : C.cuboid(box[0] / 2, box[1] / 2, box[2] / 2); else if (ball) d = C.ball(ball);
    else { d = round ? C.roundCylinder(rod[1] / 2 - round, rod[0] - round, round) : C.cylinder(rod[1] / 2, rod[0]); const [x, y, z] = along; q = Math.abs(y) > .999 ? Q0 : turned([z, 0, -x], 90); }
    d.setTranslation(...place).setRotation(q || Q0).setFriction(grip).setRestitution(bounce).setDensity(0); if (rule) d.setFrictionCombineRule(this.R.CoefficientCombineRule[rule]); if (layer) d.setCollisionGroups(layer === 'ground' ? 0x0002ffff : 0x0001fffd); /* a tyre meets the ground through its own model */
    return this.world.createCollider(d, body.rb);
  }
  /** Something that is not part of the design: ground, a ball, a box. Give kg for a loose thing, none for a fixed one. colour: for the picture. */
  thing({ kg = 0, place = [0, 0, 0], turn = Q0, colour = '#8b7355', hull = {}, name = '', rough = .85, show = true, solid = true, ...shape }) {
    const R = this.R, desc = kg ? R.RigidBodyDesc.dynamic().setLinearDamping(.05).setAngularDamping(.4) : R.RigidBodyDesc.fixed(); desc.setTranslation(...place).setRotation(turn);
    const t = { rb: this.world.createRigidBody(desc), kg, name, shape }; this.things.push(t);
    if (solid) { t.hull = this.hull(t, { ...shape, ...hull }); if (kg) t.hull.setMass(kg); }
    if (this.view && show) t.node = this.view.extraShape(shape, colour, rough); return t;
  }
  remove(t) { this.world.removeRigidBody(t.rb); if (t.node) this.view.dropExtra(t.node); this.things = this.things.filter(x => x !== t); }
  hinge(a, b, pointA, pointB, axis, limits) { const j = this.world.createImpulseJoint(this.R.JointData.revolute(at(pointA), at(pointB), at(axis)), a.rb, b.rb, true); if (limits) j.setLimits(...limits); j.setContactsEnabled(false); return j; }
  weld(a, b, pointA = [0, 0, 0], pointB = [0, 0, 0]) { return this.world.createImpulseJoint(this.R.JointData.fixed(at(pointA), Q0, at(pointB), Q0), a.rb, b.rb, true); }
  /** A driven tyre on the ground given by `profile`, a list of [y, z] points seen from the side (metres, any x).
   *  It sticks like a stiff spring and slides when the pull passes grip x weight, in any direction, so it holds still on a slope and slips when it should.
   *  Set drive (Nm), brake (Nm it can hold) and drag (part of the weight) each step. inertia: wheel plus motor, as felt at the wheel. */
  tyre(body, { parts = [], axle, radius, grip, profile, drag = 0, inertia = 1, stiff = 9e4, side = 4e4, heading = [0, -1, 0], axis = [1, 0, 0] }) {
    const own = new Set(parts), t = { body, axle, radius, grip, profile, drag, inertia, stiff, side, heading, axis, drive: 0, brake: 0, spin: 0, angle: 0, weight: 0, speed: 0, slip: 0, sx: 0, sy: 0, twist: 0, parts: this.ctx.parts.filter(p => own.has(p.id)).map(p => ({ id: p.id, m: p.matrix })) };
    body.parts = body.parts.filter(p => !own.has(p.id)); this.tyres.push(t); return t;
  }
  roll(t, { w, v0, com }) {
    const c = this.point(t.body, t.axle), u = this.facing(t.body, t.heading); let best = null;
    for (let i = 0; i + 1 < t.profile.length; i++) { const [y0, z0] = t.profile[i], [y1, z1] = t.profile[i + 1], ey = y1 - y0, ez = z1 - z0, k = Math.max(0, Math.min(1, ((c[1] - y0) * ey + (c[2] - z0) * ez) / (ey * ey + ez * ez))), ny = c[1] - y0 - k * ey, nz = c[2] - z0 - k * ez, d = Math.hypot(ny, nz); if (!best || d < best.d) best = { d, n: [0, ny / d, nz / d] }; }
    const n = best.n, deep = t.radius - best.d;
    let N = 0, F = 0, S = 0;
    const p = c.map((x, k) => x - n[k] * best.d), a = [p[0] - com.x, p[1] - com.y, p[2] - com.z], v = [v0[0] + w[1] * a[2] - w[2] * a[1], v0[1] + w[2] * a[0] - w[0] * a[2], v0[2] + w[0] * a[1] - w[1] * a[0]], dot = (x, y) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
    if (deep > 0) {
      N = Math.max(0, t.stiff * deep - 1600 * dot(v, n)); const un = dot(u, n), f = u.map((x, k) => x - un * n[k]), fl = Math.hypot(...f) || 1; for (let k = 0; k < 3; k++) f[k] /= fl; const s = [n[1] * f[2] - n[2] * f[1], n[2] * f[0] - n[0] * f[2], n[0] * f[1] - n[1] * f[0]];
      t.speed = dot(v, f); const vf = t.speed - t.spin * t.radius, vs = dot(v, s), max = t.grip * N; const went = t.last ? p.map((x, k) => x - t.last[k]) : [0, 0, 0]; t.sx += dot(went, f) - t.spin * t.radius * STEP; t.sy += dot(went, s); // from where it really went, so it cannot creep
      F = -t.side * t.sx - 700 * vf; S = -t.side * t.sy - 700 * vs; const m = Math.hypot(F, S); if (m > max) { F *= max / m; S *= max / m; t.sx = -F / t.side; t.sy = -S / t.side; }
      this.push(t.body, [0, 1, 2].map(k => n[k] * N + f[k] * F + s[k] * S), p); const back = -(t.brake ? 0 : t.drag) * N * Math.max(-1, Math.min(1, t.speed / .02)); this.push(t.body, f.map(x => x * back), c); t.sliding = Math.hypot(vf, vs) > .05; t.last = p;
    } else { t.sx = t.sy = 0; t.last = null; t.speed = 0; t.sliding = false; }
    let hold = 0; if (t.brake) { t.twist += t.spin * STEP; hold = Math.max(-t.brake, Math.min(t.brake, -4000 * t.twist - 150 * t.spin)); if (Math.abs(hold) === t.brake) t.twist = -hold / 4000; } else t.twist = 0;
    t.weight = N; t.pull = F; t.spin += (t.drive + hold - F * t.radius) / t.inertia * STEP; t.angle += t.spin * STEP; t.slip = Math.abs(t.spin * t.radius - t.speed);
  }
  /** How hard two shapes press on each other, in newtons, over the last step. */
  press(a, b) { let n = 0; this.world.contactPair(a, b, m => { for (let i = 0; i < m.numContacts(); i++) n += m.contactImpulse(i); }); return n / STEP; }
  where(b) { const p = b.rb.translation(); return [p.x, p.y, p.z]; }
  velocity(b) { const p = b.rb.linvel(); return [p.x, p.y, p.z]; }
  spin(b) { const p = b.rb.angvel(); return [p.x, p.y, p.z]; }
  /** A point given in the body's own coordinates, in the world. */
  point(b, p) { const o = this.where(b), v = spun(b.rb.rotation(), p); return [o[0] + v[0], o[1] + v[1], o[2] + v[2]]; }
  facing(b, v) { return spun(b.rb.rotation(), v); }
  push(b, force, p) { const f = at(force.map(v => v * STEP)); if (p) b.rb.applyImpulseAtPoint(f, at(p), true); else b.rb.applyImpulse(f, true); }
  twist(b, torque) { b.rb.applyTorqueImpulse(at(torque.map(v => v * STEP)), true); }
  tick() { if (this.hold) { const { t, own, to } = this.hold, p = this.point(t, own), v = t.rb.linvel(), k = t.kg * 160, c = t.kg * 22; this.push(t, [k * (to[0] - p[0]) - c * v.x, k * (to[1] - p[1]) - c * v.y, k * (to[2] - p[2]) - c * v.z + t.kg * 9.81], p); } const seen = new Map(this.tyres.map(t => [t.body, { w: this.spin(t.body), v0: this.velocity(t.body), com: t.body.rb.worldCom() }])); for (const t of this.tyres) this.roll(t, seen.get(t.body)); /* speeds are read once, before any tyre pushes */ this.world.step(); this.time += STEP; }
  draw() { const v = this.view; for (const b of this.bodies) { const m = matrix(b.rb.translation(), b.rb.rotation()); for (const p of b.parts) v.pose(p.id, times(m, p.m)); }
    for (const t of this.tyres) { const m = matrix(t.body.rb.translation(), t.body.rb.rotation()), q = turned(t.axis, t.angle * 180 / Math.PI), o = spun(q, t.axle), r = times(m, matrix({ x: t.axle[0] - o[0], y: t.axle[1] - o[1], z: t.axle[2] - o[2] }, q)); for (const p of t.parts) v.pose(p.id, times(r, p.m)); }
    for (const t of this.things) if (t.node && (t.kg || !t.drawn)) { v.placeExtra(t.node, matrix(t.rb.translation(), t.rb.rotation())); t.drawn = true; } v.shadowSoon(); }
  fine() { return [...this.bodies, ...this.things].every(b => { const p = b.rb.translation(); return Number.isFinite(p.x + p.y + p.z) && Math.abs(p.x) + Math.abs(p.y) + Math.abs(p.z) < 1e4; }); }
  end() { for (const t of this.things) if (t.node) this.view.dropExtra(t.node); if (this.view) for (const b of this.bodies) for (const p of [...b.parts, ...this.tyres.flatMap(t => t.parts)]) this.view.pose(p.id, null); this.world.free(); }
}
