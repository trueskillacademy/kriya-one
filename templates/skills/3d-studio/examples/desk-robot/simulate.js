// Simulate: how a fall, a knock and daily moves treat the robot. Weights and balance points come from the drawn parts. Metres, kilograms, newtons.
import { SERVO } from './try.js';
const G = 9.81, RAD = Math.PI / 180;
const SURFACE = { carpet: ['thick carpet', .008], wood: ['wooden floor', .002], tile: ['stone or tile', .0012] }; // how far floor and plastic give before the robot stops [assumed]
const PLA = 40, GRIP = .6;                                  // MPa a print stands when bent along its layers, and rubber on a desk [assumed]
export const inputs = {
  drop: { label: 'Drop height', value: 75, min: 0, max: 150, step: 1, unit: 'cm', hint: 'A desk is about 75 cm high.' },
  floor: { label: 'Falls on', type: 'choice', value: 'wood', options: [{ value: 'carpet', label: 'Thick carpet' }, { value: 'wood', label: 'Wooden floor' }, { value: 'tile', label: 'Stone or tile' }] },
  lean: { label: 'Desk slope', value: 0, min: 0, max: 40, step: 1, unit: '°' },
  busy: { label: 'Time spent moving', value: 30, min: 0, max: 100, step: 5, unit: '%' },
};
export const use = ['arm', 'foot'];
export const tests = [
  { label: 'Standing on a desk', set: { drop: 0, floor: 'wood', lean: 0, busy: 30 } }, { label: 'Off the desk, wood', set: { drop: 75, floor: 'wood', lean: 0, busy: 30 } }, { label: 'Off the desk, carpet', set: { drop: 75, floor: 'carpet', lean: 0, busy: 30 } },
  { label: 'Low table, tile', set: { drop: 40, floor: 'tile', lean: 0, busy: 30 } }, { label: 'Tilted shelf, 20°', set: { drop: 0, floor: 'wood', lean: 20, busy: 30 } },
];
const n = (x, d = 1) => x.toFixed(d), RANK = { ok: 0, watch: 1, over: 2 }, grade = (at, max) => at > max ? 'over' : at > .6 * max ? 'watch' : 'ok';

export function figures({ drop, floor, lean, busy }, ctx) {
  const real = [...ctx.parts.filter(p => p.kind !== 'context'), ...ctx.extras], sum = l => { const g = l.reduce((a, p) => a + p.grams, 0); return { kg: g / 1000, c: [0, 1, 2].map(k => l.reduce((a, p) => a + p.grams * p.centre[k], 0) / g / 1000) }; };
  const robot = sum(real), head = sum(real.filter(p => p.group === 'Head' || /^(servo-nod|oled|sensor|touch|nod-|holder-)/.test(p.id))), top = sum(real.filter(p => p.group === 'Head' || p.group === 'Neck and arms' || /^(servo-nod|oled|sensor|touch|nod-|holder-|horn|pivot)/.test(p.id)));
  // falling
  const h = drop / 100, give = SURFACE[floor][1], speed = Math.sqrt(2 * G * h), joules = robot.kg * G * h, stop = 2 * h / give; // peak, in g: twice the average for a push that rises and falls evenly
  const a = ctx.params.arm, wide = 22, lever = .0775 - .045, Z = wide * a * a / 6, load = head.kg * G * stop, stress = load / 2 * lever * 1000 / Z, toBreak = PLA * Z * 2 / (lever * 1000) / (head.kg * G) * give / 2;
  // standing: the nearest line between two feet decides
  const feet = ctx.parts.filter(p => p.id.startsWith('foot-')).map(p => p.centre.slice(0, 2).map(v => v / 1000)).sort((p, q) => Math.atan2(p[1], p[0]) - Math.atan2(q[1], q[0]));
  const near = Math.min(...feet.map((p, i) => { const q = feet[(i + 1) % feet.length], e = [q[0] - p[0], q[1] - p[1]], l = Math.hypot(...e); return ((robot.c[0] - p[0]) * -e[1] + (robot.c[1] - p[1]) * e[0]) / l; })) + .0043;
  const tip = Math.atan(near / robot.c[2]) / RAD, slide = Math.atan(GRIP) / RAD, push = robot.kg * G * near / .1;
  // moving: the head's weight off its axis, plus speeding it up to 220 degrees a second in a tenth of a second
  const off = Math.hypot(head.c[1], head.c[2] - .0775), box = (m, u, v) => m * (u * u + v * v) / 12, acc = 220 * RAD / .1, nod = head.kg * G * off + (box(head.kg, .048, .05) + head.kg * off * off) * acc, turn = (box(top.kg, .06, .048) + top.kg * top.c[1] ** 2) * acc + .004;
  const rest = 45 + 80 + 20, move = 2 * 180, average = rest + 2 * 10 + move * busy / 100, stall = rest + 2 * 700;
  return { robot, head, speed, joules, stop, stress, toBreak, tip, slide, push, nod, turn, average, stall, lean, near, load };
}

export function run(v, ctx) {
  const f = figures(v, ctx), [ground] = SURFACE[v.floor], arm = v.drop ? grade(f.stress, PLA) : 'ok', stand = grade(v.lean, Math.min(f.tip, f.slide)), power = f.average > 1500 ? 'over' : f.average > 500 ? 'watch' : 'ok', gears = grade(f.nod, SERVO.torque);
  const spots = [
    { of: f.stress / PLA, state: arm, parts: ['yoke'], label: `Arms ${n(f.stress, 0)} MPa`, text: `the two arms, where they meet the neck. A fall on its side bends them with about ${n(f.stress, 0)} MPa, and a print stands roughly ${PLA}.`, see: { hide: ['ear'] } },
    { of: v.lean / f.tip, state: stand, parts: ctx.parts.filter(p => p.id.startsWith('foot-')).map(p => p.id), label: `Tips at ${n(f.tip, 0)}°`, text: `its stance. It tips sideways at about ${n(f.tip, 0)}°.` },
    { of: f.nod / SERVO.torque, state: gears, parts: ['servo-nod'], label: `Nod ${n(100 * f.nod / SERVO.torque, 0)}%`, text: `the nodding servo, which works at ${n(100 * f.nod / SERVO.torque, 0)}% of its strength in a quick nod.`, see: { hide: ['head', 'cap', 'holder', 'pat', 'topper', 'touch'] } },
  ].sort((a, b) => RANK[b.state] - RANK[a.state] || b.of - a.of)[0];
  const verdict = arm === 'over' ? { state: 'over', title: 'The arms would probably snap', text: `A fall from ${v.drop} cm on ${ground} bends them past what a print usually stands. Thicker arms or a softer floor help.` }
    : stand === 'over' ? { state: 'over', title: f.tip < f.slide ? 'It tips over' : 'It slides', text: `The desk slopes ${v.lean}°. It tips at about ${n(f.tip, 0)}° and slides at about ${n(f.slide, 0)}°.` }
    : arm === 'watch' ? { state: 'watch', title: 'A risky fall', text: 'The arms may come through, but there is little to spare. Landing on an ear is the worst case.' } : stand === 'watch' ? { state: 'watch', title: 'Close to tipping', text: `It tips at about ${n(f.tip, 0)}°.` }
    : { state: 'ok', title: v.drop ? 'Below the bending limit' : 'At ease', text: v.drop ? 'The arms bend less than a print usually stands. Glue joints and gears are not checked.' : 'Standing, turning and nodding are all well within the estimates.' };
  return {
    verdict, weakest: { ...spots, see: spots.see || { hide: [] } }, tilt: { axis: [0, 1, 0], deg: v.lean },
    groups: [
      { title: 'Falling', rows: [
        { name: 'Speed when it lands', value: `${n(f.speed)} m/s`, how: 'Square root of 2 x 9.81 x height, without air drag.' },
        { name: 'Energy to absorb', value: `${n(f.joules, 2)} J`, how: `Weight times height, for ${n(f.robot.kg * 1000, 0)} g.` },
        { name: 'Hardest jolt', value: v.drop ? `${n(f.stop, 0)} g` : '0 g', sub: `Stops within ${n(SURFACE[v.floor][1] * 1000)} mm`, unproven: 'how far the floor and plastic give', how: `Twice the height divided by the stopping distance, for a push that rises and falls evenly. Assumed distances: carpet 8 mm, wood 2 mm, tile 1.2 mm. This is the roughest guess on the page.` },
        { name: 'Bending in the arms', value: `${n(f.stress, 0)} MPa`, state: arm, sub: `A print stands about ${PLA} MPa`, unproven: 'print strength', bar: { at: f.stress, max: 100, marks: [PLA], state: arm }, how: `Landing on its side, the jolt on the ${n(f.head.kg * 1000, 0)} g head is shared by two arms, each 22 mm wide and ${n(ctx.params.arm)} mm thick, bent at the neck 32.5 mm below. 40 MPa is assumed for PLA bent along its layers. Printed standing up, the arms are far weaker.` },
        { name: 'Arms reach that limit from', value: `${n(Math.min(f.toBreak * 100, 999), 0)} cm`, how: `The same sum turned round, for ${ground}.` },
      ] },
      { title: 'Standing', rows: [
        { name: 'Tips over at', value: `${n(f.tip, 0)}°`, state: stand, sub: `Slides at about ${n(f.slide, 0)}°`, bar: { at: v.lean, max: 45, marks: [f.tip], state: stand }, how: `The balance point is ${n(f.robot.c[2] * 1000, 0)} mm up and ${n(f.near * 1000, 0)} mm from the nearest edge between two feet. Sliding assumes rubber feet with grip ${GRIP}.` },
        { name: 'Push on the head that tips it', value: `${n(f.push / G * 1000, 0)} g`, sub: `${n(f.push, 2)} N`, how: 'A slow push at the top of the head, 100 mm up, towards the side where its feet are closest. A tap can tip it with less if it is quick and long.' },
      ] },
      { title: 'Moving', rows: [
        { name: 'Work for the nodding servo', value: `${n(100 * f.nod / SERVO.torque, 0)}%`, state: gears, sub: `${n(f.nod * 1000)} of ${n(SERVO.torque * 1000, 0)} mNm`, bar: { at: f.nod, max: SERVO.torque, state: gears }, how: 'Head weight times its distance from the nod axis, plus speeding it up to 220° a second in 0.1 s. Strength is the seller’s 1.8 kgf cm at 4.8 V. Wires pulling on the head are not counted.' },
        { name: 'Work for the turning servo', value: `${n(100 * f.turn / SERVO.torque, 0)}%`, sub: `${n(f.turn * 1000)} of ${n(SERVO.torque * 1000, 0)} mNm`, how: 'Speeding head and arms up in the same way, plus 4 mNm assumed for rubbing.' },
        { name: 'Current, on average', value: `${n(f.average, 0)} mA`, state: power, says: power === 'ok' ? 'Within a plain USB port' : 'More than a plain USB port gives', sub: 'At 5 V', bar: { at: f.average, max: 1000, marks: [500], state: power }, unproven: 'servo current', how: 'Assumed: screen 45 mA, board with Wi-Fi 80, sensor 20, each servo 10 at rest and 180 more while moving. Measure yours.' },
        { name: 'Current if both servos jam', value: `${n(f.stall / 1000)} A`, sub: 'Use a 5 V, 2 A supply', unproven: 'servo current', how: 'Assumed 700 mA for each jammed servo, plus the rest. A computer’s USB port may switch off or the board may restart.' },
      ] },
    ],
  };
}
