// Desk robot: a small printed companion that turns, nods, looks for things with a distance sensor and likes being patted.
// Millimetres, Z up, standing on z = 0, facing -Y. It turns about the Z axis and nods about the X axis at height AXIS.
export const about = {
  title: 'Desk robot',
  tagline: 'Turns, nods, follows a ball and likes a pat',
  notice: '',
};

const THEMES = { cream: ['#f4ead7', '#ff7d5c', '#54b06a'], mint: ['#c9ead9', '#ffb038', '#f2708f'], night: ['#3a4470', '#ffc24a', '#66d1c1'] }; // shell, accents, topper
export const params = {
  theme:  { label: 'Colours', type: 'choice', value: 'cream', options: [{ value: 'cream', label: 'Cream and coral' }, { value: 'mint', label: 'Mint and mango' }, { value: 'night', label: 'Night and honey' }], group: 'Looks' },
  topper: { label: 'On its head', type: 'choice', value: 'sprout', options: [{ value: 'sprout', label: 'Sprout' }, { value: 'bobble', label: 'Bobble' }, { value: 'none', label: 'Nothing' }], group: 'Looks' },
  foot:   { label: 'Body width', value: 78, min: 76, max: 92, step: 1, unit: 'mm', group: 'Body', hint: 'A wider body is harder to knock over.' },
  arm:    { label: 'Arm thickness', value: 4.5, min: 3.5, max: 6, step: .5, unit: 'mm', group: 'Body', hint: 'The two arms carry the head. Thicker arms take a harder fall.' },
  gap:    { label: 'Fitting gap', value: .25, min: .15, max: .45, step: .05, unit: 'mm', group: 'Printing', hint: 'Space between parts that slide together. Raise it if your printer makes tight parts.' },
};

export const AXIS = 77.5, FLOOR = 45;      // nod axis, top of the yoke's floor
const W = 2.4, FRONT = -19.5, BACK = 28.5, SPLIT = 14, HW = 60, HH = 50, INNER = HW / 2 + .8; // head walls and size, inner face of the arms
const EYE = [7.6, 72];                     // half the distance between the eyes, height

/** SG90-size servo: shaft up on the Z axis, case bottom at z = 0, long side towards +X. */
const servo = c => c.once('servo', () => { const { all, cut, slab, cyl } = c, body = slab(22.8, 12.2, 22.7, .8).translate([5.4, 0, 0]);
  const lug = cut(slab(32.2, 12, 2.5, .8).translate([5.4, 0, 15.9]), cyl(2, 5).translate([-8.6, 0, 15]), cyl(2, 5).translate([19.4, 0, 15]));
  return all(body, lug, cyl(11.8, 4).translate([0, 0, 22.7]), cyl(5, 4).translate([6.4, 0, 22.7]), cyl(4.6, 3.2).translate([0, 0, 26.7])); });

export function build(p, cad) {
  const { r, once, slab, cyl, cone, box, all, cut, prism, screw } = cad, [shell, accent, leaf] = THEMES[p.theme], g = p.gap, a = p.arm, out = INNER + a;
  const up = s => s.rotate(90, [0, 0, 0], [1, 0, 0]);                 // a flat drawing stood up, thickness towards -Y
  const toX = s => s.rotate(90, [0, 0, 0], [0, 1, 0]);                // Z becomes +X
  const upright = (w, h, t, rad, z, back, x = 0) => up(slab(w, h, t, rad)).translate([x, back, z]); // rounded plate facing -Y, its back at y = back

  // ---- body: a pebble that opens underneath
  const B = p.foot / 2, dome = d => r.draw([0, 5.2 - (d > 0 ? 1 : 0)]).lineTo([B - 2.4 - d, 5.2 - (d > 0 ? 1 : 0)]).threePointsArcTo([25 - d * .6, 40 - d], [B - 1 - d, 21]).lineTo([0, 40 - d]).close().sketchOnPlane('XZ').revolve();
  const POSTS = [35, 145, 270].map(d => [28 * Math.cos(cad.rad(d)), 28 * Math.sin(cad.rad(d)), d]), shift = B - 39; // screw posts move out with the wall
  const posts = POSTS.map(([x, y, d]) => { const k = (28 + shift) / 28; return [x * k, y * k, d]; });
  // once(key, make) keeps a shape until a value in its key changes, so most rebuilds are quick
  const body = once(`body-${B}`, () => { let body = cut(dome(0), dome(W)); const inside = dome(W * .5);
  body = body.fillet(3, e => e.inPlane('XY', 40)); body = cut(body, cyl(38, 10).translate([0, 0, 35]));
  const stem = all(posts.map(([x, y, d]) => all(cyl(7, 25).translate([x, y, 5.2]), box(12, 3, 25).translate([6, 0, 0]).rotate(d, [0, 0, 0], [0, 0, 1]).translate([x, y, 5.2]))));
  body = cut(all(body, stem.intersect(inside)), posts.map(([x, y]) => cyl(2.1, 12).translate([x, y, 5])));
  body = cut(body, upright(13, 7.5, 20, 3.5, 10.8, B + 12)); return body; });

  const bow = once(`bow-${B}`, () => { const tie = all(prism([[0, 1.6], [12, 6.2], [12, -6.2], [0, -1.6]], 30).fillet(1.4, e => e.inDirection('Z')), prism([[0, 1.6], [-12, 6.2], [-12, -6.2], [0, -1.6]], 30).fillet(1.4, e => e.inDirection('Z')), slab(5.6, 6.4, 30, 2));
    return cut(up(tie).translate([0, -14 - shift, 30]).intersect(dome(-2.4)), dome(-.05)); });   // hugs the curve of the shell

  // ---- base plate: carries the turn servo and the board
  const feet = [55, 125, 225, 315].map(d => [(31 + shift) * Math.cos(cad.rad(d)), (31 + shift) * Math.sin(cad.rad(d))]), end = Math.min(34 + shift, 36);
  const base = once(`base-${B}-${g}`, () => { let base = cyl(2 * B - 4.8, 3).fillet(1.2).translate([0, 0, 2]);               // its edge shows as a coloured ring
  base = all(base, box(5.9, 11, 18.9).translate([-9.35, 0, 5]), box(5.9, 11, 18.9).translate([20.15, 0, 5]), cut(box(22, 16, 5).translate([0, end - 14, 5]), box(18 + 2 * g, 40, 5).translate([0, end - 14, 8]), box(14, 40, 9).translate([0, end - 14, 4.99])));
  return cut(base, posts.map(([x, y]) => all(cyl(3.2, 6).translate([x, y, 1]), cone(5.4, 2.6, 1.6).translate([x, y, 2]))), [-8.6, 19.4].map(x => cyl(1.6, 12).translate([x, 0, 12.5]))); });

  // ---- yoke: turns on the body and holds the head between two arms
  const yoke = once(`yoke-${a}`, () => { const armSide = prism([[-11, 0], [11, 0], [12.7, AXIS - 41 - 2], [-12.7, AXIS - 41 - 2]], out * 2, 'YZ').translate([-out, 0, 41]), knob = toX(cyl(26, out * 2)).translate([-out, 0, AXIS]);
  const ring = cut(up(slab(2 * out, 80, 26, 9)).translate([0, 13, 81]), up(slab(2 * INNER, 80, 28, 6)).translate([0, 14, FLOOR + 40]), box(100, 40, 30).translate([0, 0, AXIS + 13]));
  let yoke = all(ring.intersect(all(armSide, knob)), cyl(46, 4).translate([0, 0, 41]));
  yoke = all(yoke, slab(35, 10, 3.01, 4).translate([0, 0, 38]));
  const keyhole = toX(cyl(7.6, 1.75)).translate([INNER - .01, 0, AXIS]);
  return cut(yoke, cyl(5, 12).translate([0, 0, 36]), slab(8, 11, 12, 3.9).translate([0, 14.5, 36]), toX(cyl(5.2, 20)).translate([20, 0, AXIS]), keyhole, box(1.8, 5.8, 18).translate([INNER + .85, 0, AXIS - 18]),
    toX(cyl(3.4, 20)).translate([-out - 5, 0, AXIS]), toX(cyl(6.4, 20)).translate([-INNER - 2.3 - 20, 0, AXIS])); });

  // ---- head: a soft box split into a front and a back
  const headBlock = once('head-block', () => { let s = upright(HW, HH, BACK - FRONT, 14, AXIS, BACK); s = s.fillet(5, e => e.inPlane('XZ', -FRONT)); return s.fillet(12, e => e.inPlane('XZ', -BACK)); });
  const hollow = once('head-hollow', () => upright(HW - 2 * W, HH - 2 * W, BACK - FRONT - 2 * W, 14 - W, AXIS, BACK - W).fillet(9.6, e => e.inPlane('XZ', -BACK + W)));
  const half = box(100, 100, 100).translate([0, SPLIT + 50, AXIS - 50]);
  const pip = p.topper !== 'none', head = once(`head-${g}-${pip}`, () => { let head = cut(headBlock, hollow, half);
  const ribs = [1, -1].map(s => box(7, 16.5, 7).translate([24.3, 2.75, AXIS + s * 13.5 - 3.5]));
  head = all(head, ribs, toX(cyl(9, 8)).translate([-28, 0, AXIS]));
  return cut(head, ribs.map((_, i) => up(cyl(2.1, 10)).translate([21.5, 11.1, AXIS + (i ? -13.5 : 13.5)])),
    toX(cyl(2.6, 14)).translate([-31, 0, AXIS]), toX(cyl(13, 8)).translate([24.5, 0, AXIS]), toX(cyl(6.6, 8)).translate([24.5, 6.4, AXIS]),
    upright(33.4, 18.4, 10, 3, EYE[1], FRONT + 6), upright(38 + 2 * g, 23 + 2 * g, 5, 7, EYE[1], FRONT + 1),
    upright(10, 5, 10, 2.4, 94.4, FRONT + 6), [-22.3, 22.3].map(x => up(cyl(5.8, 5)).translate([x, FRONT + .8, 61.8])),
    cyl(18 + 2 * g, 5).translate([0, -1, 101.5]), slab(10, 8, 6, 3.9).translate([-9, 6, 50]), pip && cyl(3 + g, 6).translate([0, 10.6, 98])); });
  const cap = once(`cap-${g}-${pip}`, () => { let cap = cut(headBlock, hollow, box(100, 100, 100).translate([0, SPLIT - 50, AXIS - 50]));
  const i = W + g, lip = cut(upright(HW - 2 * i, HH - 2 * i, 4.8, 14 - i, AXIS, SPLIT + 2), upright(HW - 2 * i - 3, HH - 2 * i - 3, 10, 12.5 - i, AXIS, SPLIT + 4));
  cap = all(cap, cut(lip, cut(upright(HW, HH, 2, 14, AXIS, SPLIT + 2), hollow)), cut(upright(HW - 2 * W, HH - 2 * W, 2.4, 14 - W, AXIS, SPLIT + 2.4), upright(HW - 2 * i - 3, HH - 2 * i - 3, 10, 12.5 - i, AXIS, SPLIT + 4)));
  const heart = all(cyl(7.4, 20).translate([-2.7, 2.4, 0]), cyl(7.4, 20).translate([2.7, 2.4, 0]), prism([[-5.75, .4], [0, -6.4], [5.75, .4], [2.7, 3], [-2.7, 3]], 20));
  return cut(cap, up(heart).translate([0, BACK + 8, 80]), box(12, 3.2, 38).translate([21, 12.4, AXIS - 19]), pip && cyl(4, 8).translate([0, 10.6, 95])); });

  const visor = once('visor', () => cut(all(upright(38, 23, 1.8, 7, EYE[1], FRONT + 1).fillet(.7, e => e.inPlane('XZ', -FRONT + .8)), upright(33, 18, 1.5, 2.8, EYE[1], FRONT + 2.4)), upright(30.6, 15.6, 9, 1.6, EYE[1], FRONT + 4)));
  // holds the nod servo; two screws from behind fix it to the head
  const holder = once(`holder-${g}`, () => cut(all(box(3, 36, 18).translate([21.9, 5.6, AXIS - 9]), [1, -1].map(s => box(8, 2.8, 10.2).translate([21.4, 12.45, AXIS + s * 12.4 - 5.1]))),
    box(9, 22.8 + 2 * g, 12.2 + 2 * g).translate([22, 5.4, AXIS - 6.1 - g]), [-8.6, 19.4].map(y => toX(cyl(1.6, 9)).translate([18, y, AXIS])), [13.5, -13.5].map(z => up(cyl(2.8, 9)).translate([21.5, 17, AXIS + z]))));

  // ---- the parts to buy
  const horn2 = once('horn2', () => all(cyl(7, 3.1), slab(32, 5, 1.5, 2.4).translate([0, 0, 1.6]))), horn1 = once('horn1', () => all(cyl(7, 3.1), slab(20, 5, 1.5, 2.4).translate([7.5, 0, 1.6])));
  const board = once('esp', () => all(slab(18, 22.5, 1.2, 1).translate([0, 0, 0]), box(9, 7.4, 3.2).translate([0, 8.5, 1.2]), box(6, 6, .9).translate([0, -2, 1.2]), box(7, 3, 1.4).translate([0, -9.4, 1.2])));
  const oled = once('oled', () => cut(upright(35.4, 33.5, 1.2, 1, 0, 0), [-1, 1].flatMap(x => [-1, 1].map(z => up(cyl(2.6, 5)).translate([x * 15.4, 2, z * 14.4]))))), glass = once('glass', () => upright(34.5, 23, 1.5, .3, 0, 0));
  const tof = once('tof', () => all(upright(25, 10.7, 1.2, .8, 0, 0), upright(4.4, 2.4, 1, 0, 0, -1.2))), touch = once('touch', () => all(slab(15, 11, 1.2, .8), box(3, 2, .4).translate([4, 0, -.4])));
  const eye = once('eye', () => upright(7.6, 10.4, .15, 3.7, 0, 0)), happy = once('happy', () => cut(up(cyl(10, .15)), up(cyl(5, 2)).translate([0, 1, -.8]), box(20, 5, 20).translate([0, 0, -21])));
  const at = FRONT + W, face = at + .2;                              // inside of the front wall, front of the screen glass
  const m25 = once('m25', () => all(cone(2.5, 5, 1.5).translate([0, 0, -1.5]), cyl(2.5, 9).translate([0, 0, -10]))), m2 = once('m2', () => all(cyl(3.6, 1.3), cyl(2, 7).translate([0, 0, -7])));
  const top = p.topper === 'sprout' ? once('sprout', () => { const blade = s => { const l = r.draw([0, 0]).threePointsArcTo([19, 0], [10, 6.4]).threePointsArcTo([0, 0], [10, -6.4]).close().sketchOnPlane('XY').extrude(1.8); return l.fillet(.7).rotate(s * 38, [0, 0, 0], [1, 0, 0]).rotate(-32, [0, 0, 0], [0, 1, 0]).rotate(s > 0 ? 4 : 176, [0, 0, 0], [0, 0, 1]).translate([0, 0, 13]); };
    return all(cone(3, 2.6, 18).translate([0, 0, -3.5]), blade(1), blade(-1).scale(.82, [0, 0, 13])); })
    : p.topper === 'bobble' ? once('bobble', () => all(cone(3, 2.4, 18).translate([0, 0, -3.5]), r.makeSphere(5.5).translate([0, 0, 17]))) : null;

  const G = { base: 'Body', yoke: 'Neck and arms', head: 'Head', bits: 'Electronics', fix: 'Screws and feet' }, print = (id, name, shape, colour, group, explode, note, extra) => ({ id, name, kind: 'print', material: 'pla', shape, colour, group, explode, note, ...extra });
  const buy = (id, name, shape, grams, more) => ({ id, name, kind: 'buy', shape, grams, group: G.bits, material: 'plastic', ...more });
  const servoN = { at: [2, 0, AXIS], turn: [90, 0, 90] };
  const parts = [
    print('body', 'Body shell', body, shell, G.base, [0, 0, 0], 'Print upside down, on its flat top. No supports.'),
    print('base', 'Base plate', base, accent, G.base, [0, 0, -46], 'Print flat, posts up.'),
    print('yoke', 'Neck and arms', yoke, shell, G.yoke, [0, 0, 26], 'Print lying on its back, so the layers run up the arms. Supports under the round neck plate.'),
    print('head', 'Head, front', head, shell, G.head, [0, -18, 74], 'Print face down.'),
    print('cap', 'Head, back', cap, shell, G.head, [0, 62, 74], 'Print standing on its open edge. Supports inside the curve.'),
    print('visor', 'Face frame', visor, '#1b2030', G.head, [0, -50, 74], 'Print face down in black.'),
    print('holder', 'Nod servo holder', holder, accent, G.head, [0, 36, 74], 'Print flat on its large face.'),
    ...[1, -1].map(s => print(s > 0 ? 'ear-left' : 'ear-right', s > 0 ? 'Ear, left' : 'Ear, right', once('ear', () => cut(cyl(24, 4).fillet(1.8, e => e.inPlane('XY', 4)), cyl(9, 2.4).translate([0, 0, -.01]))), accent, G.yoke, [s * 34, 0, 30], '', { at: [s * out, 0, AXIS], turn: [0, s * 90, 0] })),
    print('pat', 'Patting spot', once('pat', () => cyl(18, 1.4).fillet(.6, e => e.inPlane('XY', 1.4))), accent, G.head, [0, 0, 92], '', { at: [0, -1, 101.5] }),
    print('bow', 'Bow tie', bow, accent, G.base, [0, -34, 0], 'Print standing up. Glue it on.'),
    ...[1, -1].map(s => print(s > 0 ? 'cheek-left' : 'cheek-right', s > 0 ? 'Cheek, left' : 'Cheek, right', once('cheek', () => up(cyl(5.4, 1.1)).fillet(.3, e => e.inPlane('XZ', 1.1))), accent, G.head, [0, -58, 74], '', { at: [s * 22.3, FRONT + .8, 61.8] })),
    top && print('topper', p.topper === 'sprout' ? 'Sprout' : 'Bobble', top, leaf, G.head, [0, 0, 104], 'Print flat on its back. Supports under the stem.', { at: [0, 10.6, 102.5] }),
    buy('servo-turn', 'Servo for turning, SG90 size', servo(cad), 9, { colour: '#3d6fd6', at: [0, 0, 8], explode: [0, 0, -18], note: 'Measure yours: copies differ by about 1 mm.' }),
    buy('servo-nod', 'Servo for nodding, SG90 size', servo(cad), 9, { colour: '#3d6fd6', ...servoN, explode: [-6, 48, 74] }),
    buy('horn-turn', 'Servo arm, double', horn2, .6, { colour: '#f7f7f5', at: [0, 0, 34.9], explode: [0, 0, 12] }),
    buy('horn-nod', 'Servo arm, single', horn1, .4, { colour: '#f7f7f5', at: [29.3, 0, AXIS], turn: [0, 90, 0], explode: [20, 0, 40] }),
    buy('esp32', 'ESP32-C3 SuperMini board', board, 3, { material: 'board', colour: '#20314f', at: [0, end - 11.25, 8], explode: [0, 20, -30] }),
    buy('capacitor', 'Capacitor 470 µF, 10 V', once('capa', () => toX(cyl(8, 12)).translate([-6, 0, 0])), 1.2, { colour: '#26324a', at: [3, -14, 9], explode: [0, -14, -30] }),
    buy('oled', 'Screen, 1.3 inch OLED', oled, 6, { material: 'board', colour: '#23407a', at: [0, face + 2.7, EYE[1]], explode: [0, 10, 74] }),
    buy('oled-glass', 'Screen glass', glass, 2, { colour: '#0b0d14', at: [0, face + 1.5, EYE[1]], explode: [0, 10, 74] }),
    buy('sensor', 'Distance sensor, VL53L0X', tof, 1.5, { material: 'board', colour: '#1c1a2e', at: [0, at + 2.4, 94.4], explode: [0, 14, 74] }),
    buy('touch', 'Touch pad, TTP223', touch, 1, { material: 'board', colour: '#a33a34', at: [0, -1, 98.8], explode: [0, 12, 84] }),
    ...posts.map(([x, y], n) => buy(`base-screw-${n + 1}`, 'Screw M2.5 x 10, countersunk', m25, .4, { group: G.fix, material: 'steel', at: [x, y, 2], turn: [180, 0, 0], explode: [0, 0, -66] })),
    ...[-8.6, 19.4].map((x, n) => buy(`turn-screw-${n + 1}`, 'Servo screw M2 x 7', m2, .2, { group: G.fix, material: 'steel', at: [x, 0, 26.4], explode: [0, 0, 6] })),
    ...[-8.6, 19.4].map((y, n) => buy(`nod-screw-${n + 1}`, 'Servo screw M2 x 7', m2, .2, { group: G.fix, material: 'steel', at: [17.9, y, AXIS], turn: [0, -90, 0], explode: [-24, 48, 74] })),
    ...[13.5, -13.5].map((z, n) => buy(`holder-screw-${n + 1}`, 'Screw M2.5 x 10', once('m25pan', () => all(cyl(4.6, 1.6), cyl(2.5, 10).translate([0, 0, -10]))), .4, { group: G.fix, material: 'steel', at: [21.5, 13.85, AXIS + z], turn: [-90, 0, 0], explode: [0, 60, 74] })),
    buy('horn-screw-turn', 'Servo arm screw', once('hs', () => all(cyl(4, 1.3), cyl(1.9, 5).translate([0, 0, -5]))), .2, { group: G.fix, material: 'steel', at: [0, 0, 38.01], explode: [0, 0, 60] }),
    buy('horn-screw-nod', 'Servo arm screw', once('hs', () => null), .2, { group: G.fix, material: 'steel', at: [32.41, 0, AXIS], turn: [0, 90, 0], explode: [26, 0, 30] }),
    buy('pivot', 'Pivot screw M3 x 12', once('m3', () => screw(3, 12)), .9, { group: G.fix, material: 'steel', at: [-INNER - 2.3, 0, AXIS], turn: [0, -90, 0], explode: [-26, 0, 30] }),
    ...feet.map(([x, y], n) => buy(`foot-${n + 1}`, 'Rubber foot, 10 mm', once('foot', () => cone(8.6, 10, 2)), .2, { group: G.fix, material: 'rubber', at: [x, y, 0], explode: [0, 0, -66] })),
    ...[1, -1].flatMap(s => [ // drawn on the screen, so they weigh nothing and are never exported
      { id: s > 0 ? 'eye-left' : 'eye-right', name: 'Eye, on the screen', kind: 'context', shape: eye, colour: '#8fe9ff', look: 'glow', grams: 0, group: G.head, at: [s * EYE[0], face, EYE[1]], explode: [0, 10, 74] },
      { id: s > 0 ? 'smile-left' : 'smile-right', name: 'Happy eye, on the screen', kind: 'context', hidden: true, shape: happy, colour: '#8fe9ff', look: 'glow', grams: 0, group: G.head, at: [s * EYE[0], face, EYE[1] - 1.5], explode: [0, 10, 74] }]),
  ].filter(Boolean);
  const screwIn = why => ({ why });
  return {
    parts,
    extras: [{ id: 'wires', name: 'Wires, tape and glue', grams: 9, centre: [0, 8, 45], why: 'assumed' }],
    facts: w => ({ 'Weight, with wires': `${Math.round(w.kg * 1000)} g`, 'Printed plastic': `${Math.round(w.of(q => q.kind === 'print') * 1000)} g`, 'Turns': '80° each way', 'Nods': '25° up and down' }),
    gaps: [{ a: 'yoke', b: 'body', min: .8, why: 'the neck turns over the body without rubbing' }, { a: 'yoke', b: 'head', min: .7, why: 'the head nods between the arms' }, { a: 'cap', b: 'yoke', min: .7, why: 'the back of the head clears the arms' }],
    allow: [
      ...posts.map((_, n) => ({ a: `base-screw-${n + 1}`, b: 'body', why: 'the screw cuts its own thread' })), ...[1, 2].flatMap(n => [{ a: `turn-screw-${n}`, b: 'base', why: 'the screw cuts its own thread' }, { a: `nod-screw-${n}`, b: 'holder', why: 'the screw cuts its own thread' }, { a: `holder-screw-${n}`, b: 'head', why: 'the screw cuts its own thread' }]),
      { a: 'pivot', b: 'head', why: 'the screw cuts its own thread' }, { a: 'horn-turn', b: 'servo-turn', why: 'the servo arm sits on the shaft' }, { a: 'horn-nod', b: 'servo-nod', why: 'the servo arm sits on the shaft' }, { a: 'horn-screw-turn', b: 'servo-turn', why: 'the screw goes into the shaft' }, { a: 'horn-screw-nod', b: 'servo-nod', why: 'the screw goes into the shaft' }, { a: 'horn-screw-turn', b: 'horn-turn', why: 'the screw goes through the arm' }, { a: 'horn-screw-nod', b: 'horn-nod', why: 'the screw goes through the arm' },
    ],
  };
}
