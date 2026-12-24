# The optional tabs

All three files get `ctx`, the design as it is now:
`{ params, parts, extras, facts, overall: [w, d, h] mm, kg, centre: [x, y, z] mm }`. Each entry in `parts` has `id`,
`name`, `kind`, `group`, `material`, `grams` and `centre` (mm). In the browser it also has `box: { min, max }`; the
build has no `box`, so do not depend on it. Take weights and positions from `ctx`, so the figures follow the sliders.

## guide.js: Build it

```js
export function guide(ctx) {
  return {
    intro: 'Measure your phone case before printing.',
    tools: ['3D printer', 'Small screwdriver'],
    shop: [
      { name: 'Base', qty: '1', kind: 'print', parts: ['base'], note: 'Flat side down.' },
      { name: 'Screw M3 x 12', qty: '2', kind: 'buy', parts: ['screw-1', 'screw-2'], unproven: 'length' },
    ],
    stages: [{ title: '1. Put it together', note: 'optional', steps: [
      { title: 'Try the holes', parts: ['base'], text: 'Drop a screw through each hole.',
        pass: ['It falls through by itself'], fail: 'Open the hole with a 3.5 mm drill bit.', unproven: 'hole size' },
      { title: 'Screw it down', parts: ['screw-1', 'screw-2'], text: 'Finger tight, then a quarter turn.' },
    ] }],
    notes: [{ title: 'Good to know', points: ['...'] }, { title: 'Sizes', rows: [['Slot', '12 mm']] }],
    // wiring: only for electronics, see below
  };
}
```

- `kind` is `print`, `make` or `buy`. `price` is possible, but prices age: leave it out unless the user asked.
- Every part except `context` must be in `shop` and must be put in place by some step. The build checks both.
- A step shows the parts of all earlier steps and moves its own in along their `explode` direction.
- One action per step. `pass` is what to look for, `fail` what to do otherwise.

`wiring: { nodes: [{ id, label, sub, col, row, parts }], links: [{ from, to, kind }], kinds: { power: '5 V and GND' }, notes: [] }`
draws a diagram. `col` is 0, 1 or 2; `row` starts at 0; `kind` is `power`, `stop` or `signal` (three line styles; the
texts in `kinds` say what each one means here). `notes` is required, and may be empty. Keep connected boxes next to each other.

## simulate.js: Simulate

```js
export const inputs = { load: { label: 'Weight on it', value: 200, min: 0, max: 1000, step: 10, unit: 'g' } };
export const use = ['width'];                    // sliders of the model to repeat here
export const tests = [{ label: 'A phone', set: { load: 200 } }, { label: 'A tablet', set: { load: 600 } }];
export function run(v, ctx) {
  const moment = v.load / 1000 * 9.81 * 0.05, stress = moment / 1.2e-7 / 1e6, limit = 30;
  const state = stress > limit ? 'over' : stress > .6 * limit ? 'watch' : 'ok';
  return {
    verdict: { state, title: state === 'over' ? 'It would probably bend' : 'Below the bending limit', text: 'One or two sentences.' },
    weakest: { state, parts: ['base'], label: `${stress.toFixed(0)} MPa`, text: 'the thin neck behind the lip.' },
    tilt: { axis: [1, 0, 0], deg: 0 },           // optional: leans the picture
    groups: [{ title: 'Strength', rows: [{
      name: 'Bending', value: `${stress.toFixed(0)} MPa`, state, sub: `A print stands about ${limit} MPa`,
      bar: { at: stress, max: 60, marks: [limit], state }, unproven: 'print strength',
      how: 'Weight times distance, divided by the section modulus of the neck.' }] }],
  };
}
```

- `inputs` needs at least one entry. `tests` are buttons and must set every input.
- `state` is `ok`, `watch` or `over`. `how` is required on every row, in words a careful reader could repeat.
- `weakest.parts` are tinted. Add `see: { hide: ['cover'] }` if something hides them.
- Say what you assumed inside `how`, and mark guessed inputs with `unproven`.
- Work in metres, newtons and kilograms and convert at the end. Check one figure by hand before you trust the file.
- Plastic starting values, all assumptions: PLA 40 MPa along the layers, about half across them; PETG about 35.
- Ask of every design: what bends most, what tips it, what happens when it falls, what gets hot.

## try.js: Try it

Physics with metres, kilograms and seconds; positions are in the same axes as the model. One step is 1/240 s.

```js
export const note = 'Drag the ball and drop it on the stand. A model to play with, not proof.';
export const scenes = [{ id: 'flat', label: 'On a table' }, { id: 'slope', label: 'Tilted, 10°' }];
export const actions = [{ id: 'nudge', label: 'Give it a nudge' }];
export const pad = [];                           // buttons over the picture, see below
export const look = [-25, 18], distance = 1.6;   // camera: degrees round from straight in front, degrees up; how far away
export function make(kit, ctx, scene, set) {
  const ids = ctx.parts.filter(p => p.kind !== 'context').map(p => p.id);
  const table = kit.thing({ box: [.8, .6, .04], place: [0, 0, -.02], colour: '#d9b48a', name: 'table' });
  const stand = kit.body({ parts: ids });        // weight, balance and inertia come from the parts
  kit.hull(stand, { box: [.07, .08, .006], place: [0, 0, .003], grip: .5 });
  const ball = kit.thing({ ball: .02, kg: .05, place: [.12, -.05, .021], colour: '#ff9f1c', name: 'ball' });
  return {
    follow: stand,                               // the camera stays with this body
    step(held) { kit.tick(); },                  // held: a Set of the pad ids that are pressed
    act(id) { if (id === 'nudge') stand.rb.applyImpulse({ x: .03, y: 0, z: 0 }, true); },
    read() { const up = kit.facing(stand, [0, 0, 1])[2], lean = Math.acos(Math.min(1, up)) * 180 / Math.PI; return {
      says: lean > 45 ? { state: 'over', text: 'It fell over' } : { state: 'ok', text: 'Standing' },
      rows: [{ name: 'Leaning', value: `${lean.toFixed(0)}°` }] }; },
  };
}
```

- **Collision shapes are yours to add** with `kit.hull`: `box: [x, y, z]`, `ball: radius` or `rod: [radius, length]` with
  `along: [x, y, z]` (upright without it); also `place`, `turn`, `grip`, `bounce`, `round`. Use a few simple ones, not one per part.
- `kit.thing` makes scenery and toys. With `kg` it is loose and can be dragged by the user; without, it is fixed. Also
  `rough` (0 shiny to 1 matt), `hull: { grip, bounce }`, `solid: false` (only for show), `turn`. Give loose things a `name`.
  A ball that rolls off the table falls for ever; Reset brings it back. Make the table big enough, or give it a low edge.
- **Dragging** moves a thing in the plane that faces the camera, so it goes left, right and up, but hardly towards or away
  from the viewer. Put loose things level with where they should go, or help in `step()`: while something is held,
  `kit.hold` is `{ t: thing, to: [x, y, z] }`, and you may change `kit.hold.to` before `kit.tick()` (pull `y` towards a tray,
  for example). It is `null` when nothing is held.
- **Small and thin things.** A falling coin moves several millimetres in a step and can pass through a thin floor. Make
  collision floors about 5 mm thick, growing downwards from the real surface, but not so thick that they touch what is below.
  A coin has once been seen sinking slowly through a round floor (`rod`), so prefer a `box` under it and play 20 seconds.
- `kit.body` takes `place` and `turn` (a quaternion; `turned([x, y, z], degrees)` from `./app/physics.js` is not
  available before the first build, so write `{ x: Math.sin(a / 2), y: 0, z: 0, w: Math.cos(a / 2) }` for a turn about X).
- `kit.hinge(bodyA, bodyB, pointA, pointB, axis, [min, max])` joins two bodies; points are in each body's own
  coordinates, which are the model's axes in metres. For a motor: `j.configureMotorPosition(angle, stiffness, damping)`
  and `j.setMotorMaxForce(torque)` in Nm. For friction in a free hinge: `j.configureMotorPosition(0, 0, 150)` and the rubbing
  torque as the maximum. Damping is scaled to the weight of the parts: about 100 to 200 is calm, very high values shake.
  Two bodies joined by a hinge do not collide with each other; all others do. `kit.weld(a, b)` fixes them together.
- `kit.where(b)` is where the model's origin has moved to for a design body (so [0, 0, 0] at the start), and the centre for a
  thing. Also `kit.velocity(b)`, `kit.spin(b)` (radians a second), `kit.twist(b, [Nm, Nm, Nm])`,
  (about X, positive turns Y towards Z; about Y, Z towards X; about Z, X towards Y). `push` and `twist` last one step, so call them in every `step()`. Use them for
  effects a hinge lacks, such as a pin rolling in a wide hole, and give the other body the opposite twist. `kit.facing(b, [x, y, z])`, `kit.point(b, [x, y, z])`, `kit.push(b, [N, N, N], at)`,
  `kit.press(hullA, hullB)` (newtons), `kit.time`, `kit.remove(thing)`.
- Every body needs all its parts exactly once. A part in no body stays still in the air; one in the wrong body
  pokes out. Hide `context` parts at the start of `make` with `kit.view?.show(ids, false)` and show them again in `end()`.
- `pad: [{ id, label, icon, side, keys }]`: `icon` is up, back, left, right, turnl or turnr; `side` is left or right;
  `keys` such as `['ArrowUp', 'w']`. `stop: { label, keys }` adds a stop button that calls `act('stop')`.
- `sets: { speed: { label, value: '1', options: [{ value: '1', label: 'Slow' }] } }` adds a choice, passed in as `set`.
- Optional in the returned object: `tap(hit)` when a part is tapped (`hit.id`), `change(key, value)` for a choice
  without a restart, `end()` to tidy up.
- `try.js` may import from `./model.js` and `./simulate.js`, so that sizes and limits are written down once.
- `kit.body({ parts, extras: ctx.extras })` also counts weight that is not drawn, such as wires.
- The build and `try.mjs` call `make` without a picture, so write `kit.view?.` with the question mark.
- Limit motors to what the real one can give, and give simulated sensors the real one's limits.
