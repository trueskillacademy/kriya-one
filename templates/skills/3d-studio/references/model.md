# Writing model.js

```js
export const about = {
  title: 'Phone stand',            // also names the export files
  tagline: 'Holds a phone upright or sideways',
  notice: '',                      // a warning shown at the top of the page, e.g. 'Draft: not tested yet'
};
export const params = {
  width: { label: 'Width', value: 70, min: 50, max: 100, step: 1, unit: 'mm', group: 'Stand', hint: 'Optional help' },
  style: { label: 'Style', type: 'choice', value: 'plain', options: [{ value: 'plain', label: 'Plain' }, { value: 'ribbed', label: 'Ribbed' }] },
};
export function build(p, cad) {
  const { slab, cyl, cut, screw } = cad, x = p.width / 2 - 8, m3 = screw(3, 12);
  const base = cut(slab(p.width, 80, 6, 5), [x, -x].map(at => cyl(3.4, 10).translate([at, 0, -2])));
  return {
    parts: [
      { id: 'base', name: 'Base', kind: 'print', material: 'pla', shape: base, note: 'Print flat.' },
      ...[x, -x].map((at, i) => ({ id: `screw-${i + 1}`, name: 'Screw M3 x 12', kind: 'buy', material: 'steel', shape: m3, at: [at, 0, 6], explode: [0, 0, 30] })),
    ],
    gaps: [{ a: 'base', b: 'screw-1', min: 0, why: 'the screw drops through its hole' }],
    allow: [],
  };
}
```

Millimetres, degrees, Z up, the front faces -Y, standing on z = 0. `build` must give the same result for the same `p`:
no random numbers, no dates. It runs in Node and in the user's browser, so import nothing outside the design folder.

## Drawing functions (`cad`)

Everything starts centred on x = 0, y = 0 with its bottom at z = 0. Diameters, not radii.

| Function | Gives |
|---|---|
| `box(w, d, h)` | block |
| `slab(w, d, h, radius)` | block with rounded upright corners |
| `cyl(dia, h)`, `cone(d1, d2, h)`, `tube(outer, inner, h)` | round things |
| `prism([[x, y], ...], h, plane)` | a flat outline made thick. `plane` is `'XY'` (grows to +Z), `'XZ'` (grows to **-Y**) or `'YZ'` (grows to +X; points are [y, z]) |
| `lathe([[radius, z], ...])` | an outline turned around Z |
| `gear({ teeth, module, width, bore })`, `bearing(od, id, w)` | gear, ball bearing |
| `screw(d, length)`, `nut(d)` | metric cap screw (underside of the head at z = 0, shank down), nut |
| `all(a, b, ...)` | joined into one. Lists and empty entries are fine |
| `cut(a, b, ...)` | `a` with the others taken away |
| `group(a, b, ...)` | several solids as one part, not joined. Fast for grids |
| `once(key, make)` | keeps a shape between rebuilds. The key must contain **every** value the shape depends on |
| `rad(degrees)` | radians |
| `r` | the replicad library underneath, for freer shapes: `r.draw([x, y]).lineTo(...).threePointsArcTo(end, mid).close().sketchOnPlane('XZ').extrude(h)` |

Every shape has `.translate([x, y, z])`, `.rotate(degrees, [point], [axis])`, `.mirror(plane)`, `.intersect(other)`,
`.fillet(radius, filter)` and `.chamfer(size, filter)`. Each returns a new shape; the old one stays usable.

Filters pick edges: `e => e.inDirection('Z')` (upright edges), `e => e.inPlane('XY', 6)` (edges lying at z = 6),
`e => e.inBox([x, y, z], [x, y, z])`. Without a filter every edge is rounded.

## Parts

| Key | Meaning |
|---|---|
| `id` | lower-case letters, digits, hyphens; unique; keep it the same between versions |
| `name` | what the user reads |
| `kind` | `print`, `make` (by hand or in a workshop), `buy`, or `context` (the phone in the stand, the wall: shown, but not weighed, checked or exported) |
| `material` | pla, petg, tpu, steel, stainless, aluminium, brass, rubber, wood, plywood, acrylic, glass, board, plastic, generic |
| `shape` | drawn where it is, or drawn at the origin and placed with `at` and `turn` |
| `at: [x, y, z]`, `turn: [rx, ry, rz]` | placing: turned about X, then Y, then Z, then moved. Single-part exports lie **as drawn**, so draw a printed part in the position it is printed in, and place it with these |
| `explode: [x, y, z]` | where it goes when the design is pulled apart and where it comes from in Build it |
| `group`, `colour`, `note` | heading in the parts list, colour, one line of advice ("Print flat, no supports") |
| `look` | `matt`, `metal`, `clear`, `glow` |
| `grams` | the real weight, when volume times material would be wrong (motors, boards) |
| `hidden: true` | starts hidden |

Repeat a part by using the same `shape` object with different `id` and `at`; that keeps files small and checks quick.

## What build() can also return

- `gaps: [{ a, b, min, why }]`: these two parts must stay at least `min` apart. Checked on every build. Give one for
  each sliding, moving or tight fit. It also stops the "only 0.05 mm apart" note for that pair.
- `allow: [{ a, b, why }]`: this overlap is meant (a screw cutting its thread, a press fit). `*` works: `'screw-*'`.
  Do not use it to silence a mistake.
- `facts: { 'Holds phones up to': '12 mm thick' }`: extra lines on the Model tab. May be a function of the weight:
  `w => ({ 'Printed plastic': Math.round(w.kg * 1000) + ' g' })`; `w.of(part => ...)` gives kilograms of some parts.
- `extras: [{ id, name, grams, centre, why }]`: weight that is not drawn, such as wires.
- `findings: [{ text, parts }]`: things you want the user to know, shown with a button that shows those parts.

## Rules of thumb for printed parts

These are starting points, not tested with the user's printer.

- Sliding fit: 0.2 to 0.3 mm on each side. Press fit: 0.05 to 0.1. Make the gap a slider (0.1 to 0.5).
- A pin that must turn freely by hand: 0.3 to 0.5 mm wider hole. For something that must swing by a tiny weight (a balance,
  a pendulum) a snug hole rubs too much: let it hang on an edge or roll in a much wider hole, and work out the friction.
- Walls at least 1.6 mm, and 2.4 or more where it is loaded. Holes print small: add 0.2 to 0.4 mm.
- Screws into plastic: the hole is about 0.8 of the screw's diameter, and the wall around it at least 2 mm.
- Layers are the weak direction. Lay the part so that the load runs along them, and say so in `note`.
- Overhangs up to 45 degrees need no support. A chamfer below is better than a fillet.
- Leave room for hands, plugs and screwdrivers.

## Things that move

The check sees only the position that is drawn. To check the ends of a movement, add a slider for it while you work, for
example `swing` in degrees that turns the moving parts, and run `build.mjs <folder> --fit swing=-8` and `--fit swing=8`.
Take the slider out afterwards, or keep it if it helps the user.

## Mistakes that cost time

- **A fillet fails** ("the CAD engine could not make this shape"): the radius is bigger than the smallest edge next to
  it, or two rounded edges meet awkwardly. Make it smaller, filter to fewer edges, or round the pieces before joining.
- **Faces that only touch.** Two solids meeting exactly on a face, or a cut that ends exactly on one, give bad solids.
  Let joined pieces overlap by 0.01 or more and let cuts run past the surface.
- **Works at the start values, fails at a slider end.** Tie sizes together (`Math.min(p.arm * 0.35, 3)`) or narrow
  the slider.
- **Rounding an edge twice.** `slab(..., radius)` already has round upright corners; `.fillet(..., e => e.inDirection('Z'))`
  on it fails.
- **`prism(..., 'XZ')` grows towards -Y**, not +Y.
- **A wrong `once` key** shows an old shape after a slider moves.
