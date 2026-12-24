// Small shared maths. Matrices are 16 numbers, column by column (as three.js and Rapier helpers expect).
export const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
/** Turn about X, then Y, then Z (degrees, fixed axes), then move. */
export function matrixOf(at = [0, 0, 0], turn = [0, 0, 0]) {
  const c = v => { const x = Math.cos(v * Math.PI / 180); return Math.abs(x) < 1e-12 ? 0 : x; }, s = v => { const x = Math.sin(v * Math.PI / 180); return Math.abs(x) < 1e-12 ? 0 : x; };
  const [cx, cy, cz] = turn.map(c), [sx, sy, sz] = turn.map(s);
  return [cz * cy, sz * cy, -sy, 0, cz * sy * sx - sz * cx, sz * sy * sx + cz * cx, cy * sx, 0, cz * sy * cx + sz * sx, sz * sy * cx - cz * sx, cy * cx, 0, at[0], at[1], at[2], 1];
}
export const apply = (m, x, y, z) => [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
export const turnOnly = (m, x, y, z) => [m[0] * x + m[4] * y + m[8] * z, m[1] * x + m[5] * y + m[9] * z, m[2] * x + m[6] * y + m[10] * z];
export function boxOf(positions, m = IDENTITY, box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }) {
  for (let i = 0; i < positions.length; i += 3) { const p = apply(m, positions[i], positions[i + 1], positions[i + 2]);
    for (let k = 0; k < 3; k++) { if (p[k] < box.min[k]) box.min[k] = p[k]; if (p[k] > box.max[k]) box.max[k] = p[k]; } }
  return box;
}
/** Where each part goes when the design is pulled apart: its own `explode`, or straight away from the middle. */
export function explodeVectors(parts, boxes) {
  const all = { min: [0, 1, 2].map(k => Math.min(...boxes.map(b => b.min[k]))), max: [0, 1, 2].map(k => Math.max(...boxes.map(b => b.max[k]))) };
  const mid = all.min.map((v, k) => (v + all.max[k]) / 2);
  return parts.map((p, i) => p.explode || mid.map((m, k) => ((boxes[i].min[k] + boxes[i].max[k]) / 2 - m) * .9));
}
