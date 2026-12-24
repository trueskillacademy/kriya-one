// Try it: the robot on a desk, with servo limits, a one-point distance sensor and a touch pad like the real parts. Metres and kilograms.
const RAD = Math.PI / 180, STEP = 1 / 240;
export const SERVO = { torque: .176, speed: 600 };         // Nm and degrees a second at 4.8 V [seller: 1.8 kgf cm, 0.1 s for 60 degrees]
const TURN = 80, NOD = 25, CONE = 12.5, CALM = 220;        // limits, half the sensor's 25 degree view, and the gentle speed the program keeps to
export const note = 'Drag the ball and watch. A model for getting a feel: real servos, sensors and glue joints differ. It does not show parts breaking.';
export const sets = { reach: { label: 'How far it looks', value: '0.6', options: [{ value: '0.3', label: '30 cm' }, { value: '0.6', label: '60 cm' }, { value: '1', label: '1 m' }] } };
export const scenes = [
  { id: 'follow', label: 'Follow the ball' }, { id: 'round', label: 'Ball goes round' }, { id: 'tilt', label: 'Tilted desk, 15°', tilt: 15 }, { id: 'fall', label: 'Drop, 30 cm', height: .3 },
];
export const pad = [
  { id: 'left', icon: 'left', label: 'Look to its left', keys: ['ArrowRight', 'd'], side: 'right' }, { id: 'right', icon: 'right', label: 'Look to its right', keys: ['ArrowLeft', 'a'], side: 'left' },
  { id: 'down', icon: 'back', label: 'Look down', keys: ['ArrowDown', 's'], side: 'left' }, { id: 'up', icon: 'up', label: 'Look up', keys: ['ArrowUp', 'w'], side: 'right' },
].map(p => p.icon === 'left' ? { ...p, icon: 'next' } : p.icon === 'right' ? { ...p, icon: 'prev' } : p); // we face the robot, so its left is on our right
export const look = [-20, 17], distance = 1.5;
export const actions = [{ id: 'pat', label: 'Pat its head' }, { id: 'roll', label: 'Roll the ball past' }, { id: 'nudge', label: 'Give it a nudge' }, { id: 'nap', label: 'Nap or wake' }];

const HEADWARD = /^(head|cap$|visor|holder|pat$|cheek|topper|servo-nod|oled|sensor|touch|nod-screw|holder-screw|eye|smile)/, NECK = /^(yoke|ear|horn|pivot)/;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function make(kit, ctx, scene, set) {
  const AXIS = .0775, B = ctx.params.foot / 2000, th = (scene.tilt || 0) * RAD, turn = { x: 0, y: Math.sin(th / 2), z: 0, w: Math.cos(th / 2) }, high = scene.height || 0; let reach = +set.reach;
  // ---- the desk and what is on it
  const onDesk = (x, y, z) => [x * Math.cos(th) + z * Math.sin(th), y, -x * Math.sin(th) + z * Math.cos(th)];
  kit.thing({ box: [1.1, .8, .04], place: onDesk(0, 0, -.02), turn, colour: high ? '#c9ccd6' : '#d9b48a', hull: { grip: .8 }, name: 'desk' });
  if (!high) for (const s of [[[.15, .11, .02], .16, .17, .01, '#4868da', .25], [[.14, .1, .016], .162, .17, .028, '#f2b84b', .2]]) kit.thing({ box: s[0], place: onDesk(s[1], s[2], s[3]), turn, colour: s[4], kg: s[5], hull: { grip: .8 }, name: 'book' });
  if (!high && !th) { kit.thing({ rod: [.038, .09], kg: .3, place: [-.15, .15, .046], colour: '#e9eef8', hull: { grip: .7 }, name: 'mug' }); kit.thing({ rod: [.0345, .002], place: [-.15, .15, .0905], colour: '#5a3a26', solid: false }); }
  const R = .02, ball = kit.thing({ ball: R, kg: .012, place: high ? [.3, -.25, R] : onDesk(.095, -.11, R + .001), colour: '#ff9f1c', rough: .5, hull: { grip: .7, bounce: .45 }, name: 'ball' });

  // ---- the robot: body, neck and head on two servo joints
  const ids = t => ctx.parts.filter(p => t(p.id)).map(p => p.id), start = { place: onDesk(0, 0, .0005 + high), turn: high ? { x: .1, y: .06, z: 0, w: .9932 } : turn };
  const body = kit.body({ parts: ids(i => !HEADWARD.test(i) && !NECK.test(i)), extras: ctx.extras, ...start }), neck = kit.body({ parts: ids(i => NECK.test(i)), ...start }), head = kit.body({ parts: ids(i => HEADWARD.test(i)), ...start });
  const g = { grip: .6, bounce: .1 }; for (const p of ctx.parts.filter(p => p.id.startsWith('foot-'))) kit.hull(body, { rod: [.005, .002], place: [p.centre[0] / 1000, p.centre[1] / 1000, .001], grip: 1 });
  kit.hull(body, { rod: [B, .024], round: .006, place: [0, 0, .018], ...g }); kit.hull(body, { rod: [B * .84, .012], round: .004, place: [0, 0, .034], ...g });
  kit.hull(neck, { rod: [.012, .078], along: [1, 0, 0], place: [0, 0, AXIS], ...g }); const skull = kit.hull(head, { box: [.06, .048, .05], round: .01, place: [0, .0045, AXIS], ...g });
  const turnJ = kit.hinge(body, neck, [0, 0, .04], [0, 0, .04], [0, 0, 1], [-(TURN + 8) * RAD, (TURN + 8) * RAD]), nodJ = kit.hinge(neck, head, [0, 0, AXIS], [0, 0, AXIS], [1, 0, 0], [-(NOD + 5) * RAD, (NOD + 5) * RAD]);
  for (const j of [turnJ, nodJ]) { j.configureMotorPosition(0, 5000, 130); j.setMotorMaxForce(SERVO.torque); }

  // ---- its program
  let aim = [0, 0], sent = [0, 0], phase = 0, seenAt = -9, sees = false, echo = 0, near = Infinity, hands = -9, patted = -9, startled = -9, nap = false, tilted = 0, blink = 2, lost = 0, level = .5, sway = [0, 0, 0, 0], last = [0, 0], hearts = [], landed = !high, wasFace = '';
  const inHead = v => { const q = head.rb.rotation(), o = kit.where(head), d = v.map((x, k) => x - o[k]); return kit.facing({ rb: { rotation: () => ({ x: -q.x, y: -q.y, z: -q.z, w: q.w }) } }, d); };
  function sense() { // one distance, and how strong the echo is, for whatever is nearest inside a 25 degree cone. The empty desk is learnt first and ignored.
    const b = inHead(kit.where(ball)), d = [b[0], b[1] + .0185, b[2] - .0944], far = Math.hypot(...d), off = Math.acos(clamp(-d[1] / far, -1, 1)) / RAD; sees = far - R < reach && off < CONE + Math.asin(Math.min(1, R / far)) / RAD; echo = sees ? 1 - (off / (CONE + Math.asin(Math.min(1, R / far)) / RAD)) ** 2 : 0; near = sees ? Math.max(0, far - R) : Infinity;
  }
  function think() {
    const t = kit.time, busy = t - hands < 2.5, w = 2 * Math.PI * 2.2; sense(); const found = sees && t - seenAt >= 1.2;
    const sad = tilted > 40; let go;
    if (nap || sad) go = sad ? aim : [0, 20]; else if (busy) go = aim;
    else if (t - patted < 2.4) go = [aim[0], -14 + 5 * Math.sin((t - patted) * 9)];
    else if (t - seenAt < 1.2) { // it looks in a small circle and leans towards the side where the echo is stronger
      phase += w * STEP; const A = 3.5, c = Math.cos(phase - .36), s = Math.sin(phase - .36); level += (echo - level) * STEP * 3; const k = 690 * STEP * clamp(echo - level, -.15, .15); aim = [aim[0] + k * c, aim[1] + k * s]; go = [aim[0] + A * Math.cos(phase), aim[1] + A * Math.sin(phase)]; lost = t;
    } else { const q = t - lost, wide = Math.min(1, q / 1.2); go = [clamp(aim[0] * (1 - wide) + 72 * wide * Math.sin(q * 1.5), -TURN, TURN), 10 + 20 * Math.sin(q * 3.7)]; }
    aim = [clamp(aim[0], -TURN, TURN), clamp(aim[1], -NOD, NOD)]; go = [clamp(go[0], -TURN, TURN), clamp(go[1], -NOD, NOD)];
    if (found && !busy) { aim = [...sent]; level = echo; } if (sees) seenAt = t;                 // found again: start from where it is looking now
    for (const k of [0, 1]) sent[k] += clamp(go[k] - sent[k], -CALM * STEP, CALM * STEP); // smooth moves are kinder to the gears
    turnJ.configureMotorPosition(sent[0] * RAD, 5000, 130); nodJ.configureMotorPosition(sent[1] * RAD, 5000, 130);
  }
  // ---- its face: the eyes are drawn on the screen, so they can move and change
  const own = Object.fromEntries(head.parts.map(p => [p.id, { p, m: p.m }])), put = (id, sx, sz, dx, dz) => { const o = own[id]; if (!o) return; const m = [...o.m]; for (const k of [0, 1, 2]) { m[k] *= sx; m[8 + k] *= sz; } m[12] += dx; m[14] += dz; o.p.m = m; };
  function face() {
    const t = kit.time, happy = t - patted < 2.6, wide = t - startled < 1.2 || near < .06, dizzy = tilted > 40, sleepy = !nap && t - Math.max(seenAt, patted, hands, 0) > 14, mode = happy ? 'happy' : 'open'; if (t > blink + .16) blink = t + 2 + 2.5 * Math.abs(Math.sin(t * 7.3));
    if (mode !== wasFace) { kit.view?.show(['smile-left', 'smile-right'], happy); kit.view?.show(['eye-left', 'eye-right'], !happy); wasFace = mode; }
    const shut = t > blink ? .12 : 1, h = nap ? .1 : dizzy ? .45 : wide ? 1.22 : sleepy ? .42 : 1, gx = clamp((sent[0] - aim[0]) * -.12, -1.6, 1.6), bob = happy ? Math.sin((t - patted) * 14) * .5 : 0;
    for (const [s, n] of [[1, 'left'], [-1, 'right']]) { put(`eye-${n}`, dizzy ? .7 + .3 * s * Math.sin(t * 5) : wide ? 1.1 : 1, h * shut, gx, dizzy ? s * Math.sin(t * 5) : nap ? -2 : 0); put(`smile-${n}`, 1, 1, 0, bob); }
    const a = kit.velocity(head), acc = [a[0] - last[0], a[1] - last[1]]; last = [a[0], a[1]]; // the sprout is springy
    for (const k of [0, 1]) { sway[2 + k] += -sway[k] * 420 * STEP - sway[2 + k] * 5 * STEP - acc[k] * 9; sway[k] = clamp(sway[k] + sway[2 + k] * STEP, -.35, .35); }
    const o = own.topper; if (o) { const m = [...o.m], [x, y] = sway; m[8] = x; m[9] = y; m[2] = -x; m[6] = -y; o.p.m = m; }
  }
  function pat() { if (nap) { nap = false; } patted = kit.time; for (let i = 0; i < 4; i++) hearts.push({ at: kit.time + i * .28, x: [-.018, .02, -.006, .012][i] }); }
  const alive = [];
  function step(held) {
    const h = { left: [1, 0], right: [-1, 0], up: [0, -1], down: [0, 1] }; for (const k in h) if (held.has(k)) { if (kit.time - hands > .1) aim = [...sent]; hands = kit.time; nap = false; aim = aim.map((v, i) => v + h[k][i] * [110, 60][i] * STEP); }
    tilted = Math.acos(clamp(kit.facing(body, [0, 0, 1])[2], -1, 1)) / RAD;
    if (scene.id === 'round' && kit.hold?.t !== ball) { const w = kit.time * .35, to = [.17 * Math.sin(Math.sin(w) * 1.15), -.17 * Math.cos(Math.sin(w) * 1.15), .07 + .035 * Math.sin(w * 2.7)], p = kit.where(ball), v = kit.velocity(ball); kit.push(ball, [0, 1, 2].map(k => ball.kg * (120 * (to[k] - p[k]) - 18 * v[k] + (k === 2 ? 9.81 : 0)))); }
    if (!landed && kit.where(body)[2] < .05) { landed = true; startled = kit.time; }
    if (!high || landed) think(); face();
    if (kit.press(skull, ball.hull) > .02 && kit.where(ball)[2] > kit.where(head)[2] + .1 && kit.time - patted > 1) pat();       // the ball can pat it too
    while (hearts.length && hearts[0].at <= kit.time) { const o = hearts.shift(), p = kit.point(head, [o.x, -.005, .12]), t = kit.thing({ heart: .013, kg: 1e-4, place: p, colour: '#ff5d73', solid: false, name: 'heart' }); t.rb.setGravityScale(-.003, true); t.rb.setAdditionalMass?.(1e-4, true); t.rb.setLinvel({ x: o.x * .6, y: 0, z: .06 }, true); alive.push({ t, till: kit.time + 1.5 }); }
    while (alive.length && alive[0].till < kit.time) kit.remove(alive.shift().t);
    kit.tick();
  }
  function act(id) {
    if (id === 'pat') pat();
    if (id === 'nap') { nap = !nap; hands = -9; }
    if (id === 'nudge') { startled = kit.time; const p = kit.point(head, [0, 0, .1]); head.rb.applyImpulseAtPoint({ x: .022, y: .012, z: 0 }, { x: p[0], y: p[1], z: p[2] }, true); }
    if (id === 'roll') { const p = onDesk(-.24, -.12, R + .002); ball.rb.setTranslation({ x: p[0], y: p[1], z: p[2] }, true); ball.rb.setLinvel({ x: .17, y: 0, z: 0 }, true); ball.rb.setAngvel({ x: 0, y: 8.5, z: 0 }, true); }
  }
  function read() {
    const t = kit.time, n = kit.facing(neck, [0, -1, 0]), b = kit.facing(body, [0, -1, 0]), l = kit.facing(body, [1, 0, 0]), f = kit.facing(head, [0, -1, 0]), nk = kit.facing(neck, [0, 0, 1]), dot = (a, c) => a[0] * c[0] + a[1] * c[1] + a[2] * c[2];
    const yaw = Math.atan2(dot(n, l), dot(n, b)) / RAD, pitch = Math.asin(clamp(dot(f, nk), -1, 1)) / RAD, d = [0, 1, 2].map(k => kit.where(ball)[k] - kit.point(head, [0, -.0185, .0944])[k]), off = Math.acos(clamp(dot(d, f) / Math.hypot(...d), -1, 1)) / RAD, slid = Math.hypot(...[0, 1, 2].map(k => kit.where(body)[k] - start.place[k])) * 1000;
    const says = tilted > 40 ? { state: 'over', text: 'Oops, it fell over. Press Reset' } : t - patted < 2.6 ? { state: 'ok', text: 'It likes that' } : nap ? { state: 'ok', text: 'Asleep. Pat it to wake it' } : t - startled < 1.2 ? { state: 'watch', text: 'Whoa!' } : t - hands < 2.5 ? { state: 'ok', text: 'You are steering' } : t - seenAt < 1.2 ? { state: 'ok', text: 'It has found the ball' } : { state: 'ok', text: 'Looking for the ball' };
    return { says, rows: [
      { name: 'Distance sensor', value: sees ? `${Math.round(near * 1000)} mm` : 'Nothing near', sub: 'It cannot tell left from right, so it looks around in small circles and goes where the echo is stronger', bar: { at: sees ? near : 0, max: reach, state: 'ok' } },
      { name: 'Touch pad', value: t - patted < .4 ? 'Touched' : 'Not touched' },
      { name: 'Turned', value: Math.abs(yaw) < .5 ? '0°' : `${Math.abs(yaw).toFixed(0)}° to its ${yaw > 0 ? 'left' : 'right'}`, bar: { at: Math.abs(yaw), max: 90, marks: [TURN], state: 'ok' } }, { name: 'Nodding', value: Math.abs(pitch) < .5 ? '0°' : `${Math.abs(pitch).toFixed(0)}° ${pitch > 0 ? 'up' : 'down'}`, bar: { at: Math.abs(pitch), max: 30, marks: [NOD], state: 'ok' } },
      { name: 'Leaning', value: `${tilted.toFixed(0)}°` },
    ], figures: { yaw, pitch, off, sees, tilted, slid, near, patted: t - patted < 2.6, nap, y: kit.where(body)[1], z: kit.where(body)[2] } };
  }
  const change = (k, v) => { reach = +v; }, tap = hit => { if (HEADWARD.test(hit.id)) pat(); };
  const end = () => { kit.view?.show(['smile-left', 'smile-right'], false); kit.view?.show(['eye-left', 'eye-right'], true); };
  return { step, act, read, change, tap, end, follow: body, start };
}
