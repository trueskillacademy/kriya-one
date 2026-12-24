// Wall hook: a base screwed to the wall and a hook that slides into it and hides the screws.
// Millimetres, Z up. The wall is the plane y = 0 and the hook reaches towards -Y.
export const about = {
  title: 'Wall hook',
  tagline: 'Slide-in hook that hides its own screws',
  notice: '',                       // shown at the top and beside the exports, e.g. 'Draft: not tested yet'
};

export const params = {
  reach:  { label: 'Reach',           value: 38,  min: 22,  max: 70,  step: 1,   unit: 'mm', group: 'Hook' },
  lip:    { label: 'Lip height',      value: 16,  min: 6,   max: 36,  step: 1,   unit: 'mm', group: 'Hook' },
  arm:    { label: 'Arm thickness',   value: 9,   min: 6,   max: 14,  step: 0.5, unit: 'mm', group: 'Hook' },
  width:  { label: 'Base width',      value: 38,  min: 32,  max: 60,  step: 1,   unit: 'mm', group: 'Base' },
  height: { label: 'Base height',     value: 84,  min: 70,  max: 130, step: 1,   unit: 'mm', group: 'Base' },
  slack:  { label: 'Sliding gap',     value: 0.2, min: 0.1, max: 0.5, step: 0.05, unit: 'mm', group: 'Printing', hint: 'Space on each side of the slide. Raise it if your printer makes tight parts.' },
};

const T = 9, DEPTH = 4.5, STOP = 8;  // base thickness, slide depth, closed end below the slide
const SCREW = 4, HEAD = 8;           // countersunk 4 mm wood screw

export function build(p, cad) {
  const { r, slab, cyl, cone, all, cut, prism } = cad;
  const lay = s => s.rotate(90, [0, 0, 0], [1, 0, 0]);          // XY drawing to upright, thickness towards -Y
  const holes = [STOP + 14, p.height - 14];

  // The slide: narrow at the front, wide at the back, so the hook cannot pull out.
  // `gap` is measured square to each face, so the tongue keeps the same space all round.
  const g = p.slack, slope = 3 / DEPTH, half = (y, gap) => 8 + slope * (y + T) - gap * Math.hypot(1, slope);
  const slide = (gap, from, to) => { const y0 = -T - (gap || 0.01), y1 = -T + DEPTH - gap, a = half(y0, gap), b = half(y1, gap);
    return prism([[-a, y0], [a, y0], [b, y1], [-b, y1]], to - from).translate([0, 0, from]); };

  let base = lay(slab(p.width, p.height, T, 6)).translate([0, 0, p.height / 2]);
  base = base.fillet(1.5, e => e.inPlane('XZ', T));
  base = cut(base, slide(0, STOP, p.height + 1));
  const sink = lay(all(cyl(SCREW + 0.6, 20), cone(HEAD + 0.6, SCREW + 0.6, 2.4).rotate(180, [0, 0, 0], [1, 0, 0]).translate([0, 0, T - DEPTH])));
  base = cut(base, holes.map(z => sink.translate([0, 0, z])));

  // The hook: tongue, cover plate and a J-shaped arm in one piece.
  const top = p.height, h = top - STOP - g;
  const cover = lay(slab(24, h, 4, 4)).translate([0, -T - g, STOP + g + h / 2]);
  const y = -T - g, z = STOP + 6, a = p.arm;
  const arm = r.draw([y, z]).lineTo([y - p.reach, z]).lineTo([y - p.reach, z + a + p.lip]).lineTo([y - p.reach + a * 0.8, z + a + p.lip])
    .lineTo([y - p.reach + a * 0.8, z + a]).lineTo([y, z + a]).close()
    .fillet(Math.min(a * 0.35, p.lip * 0.45), f => f.inBox([y - p.reach - 1, z - 1], [y - 6, z + a + p.lip + 1]))
    .sketchOnPlane('YZ').extrude(14).translate([-7, 0, 0]);
  const hook = all(slide(g, STOP + g, top), cover, arm);

  const screw = lay(all(cyl(SCREW, 32).translate([0, 0, -32 + T - DEPTH - 2.2]), cone(SCREW, HEAD, 2.2).translate([0, 0, T - DEPTH - 2.2])));
  const plug = lay(cut(cyl(6, 28), cyl(SCREW, 30).translate([0, 0, -1])).translate([0, 0, -28]));

  return {
    parts: [
      { id: 'base', name: 'Base', kind: 'print', material: 'petg', colour: '#4868da', shape: base, explode: [0, 0, 0], note: 'Print flat on its back. No supports.' },
      { id: 'hook', name: 'Hook', kind: 'print', material: 'petg', colour: '#e8e9ec', shape: hook, explode: [0, -70, 30], note: 'Print on its side so the layers run along the arm.' },
      ...holes.flatMap((z, i) => [
        { id: `screw-${i + 1}`, name: `Wood screw 4 x 35, ${i ? 'top' : 'bottom'}`, kind: 'buy', material: 'steel', shape: screw, at: [0, 0, z], explode: [0, -34, 0] },
        { id: `plug-${i + 1}`, name: `6 mm wall plug, ${i ? 'top' : 'bottom'}`, kind: 'buy', material: 'plastic', shape: plug, at: [0, 0, z], explode: [0, 30, 0] },
      ]),
    ],
    // Checked on every build: these two parts must stay at least `min` apart.
    gaps: [
      { a: 'hook', b: 'base', min: g, why: 'the Sliding gap, on every face of the slide' },
      { a: 'hook', b: 'screw-1', min: g, why: 'the hook slides past the screw heads' },
    ],
    // Overlaps that are meant to be there, with the reason. Everything else is reported.
    allow: [],
  };
}
