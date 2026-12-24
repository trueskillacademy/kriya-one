// The compact mesh file: positions as 16-bit steps inside each shape's box, normals as bytes. Then gzip.
const pad = n => (n + 3) & ~3;
export function pack(meshes) {
  const heads = [], bufs = []; let at = 0;
  const put = a => { const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength), o = at; bufs.push([o, u]); at = pad(at + u.length); return [o, a.length]; };
  for (const m of meshes) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const arr of [m.positions, m.lines]) for (let i = 0; i < arr.length; i++) { const k = i % 3; if (arr[i] < min[k]) min[k] = arr[i]; if (arr[i] > max[k]) max[k] = arr[i]; }
    const step = min.map((v, k) => (max[k] - v) / 65535 || 1), q = arr => Uint16Array.from(arr, (v, i) => Math.round((v - min[i % 3]) / step[i % 3]));
    const small = m.positions.length / 3 < 65536;
    heads.push({ min, step, p: put(q(m.positions)), n: put(Int8Array.from(m.normals, v => Math.round(v * 127))), i: put(small ? Uint16Array.from(m.index) : m.index), w: small ? 2 : 4, l: put(q(m.lines)), s: put(m.starts) });
  }
  const head = new TextEncoder().encode(JSON.stringify(heads)), out = new Uint8Array(4 + pad(head.length) + at);
  new DataView(out.buffer).setUint32(0, head.length, true); out.set(head, 4);
  for (const [o, u] of bufs) out.set(u, 4 + pad(head.length) + o);
  return out;
}
export function unpack(bytes) {
  const b = bytes.buffer, len = new DataView(b, bytes.byteOffset).getUint32(0, true), heads = JSON.parse(new TextDecoder().decode(new Uint8Array(b, bytes.byteOffset + 4, len))), base = bytes.byteOffset + 4 + pad(len);
  return heads.map(h => {
    const f = ([o, n]) => { const a = new Uint16Array(b, base + o, n), r = new Float32Array(n); for (let i = 0; i < n; i++) r[i] = h.min[i % 3] + a[i] * h.step[i % 3]; return r; };
    return { positions: f(h.p), normals: Float32Array.from(new Int8Array(b, base + h.n[0], h.n[1]), v => v / 127), index: Uint32Array.from(new (h.w === 2 ? Uint16Array : Uint32Array)(b, base + h.i[0], h.i[1])), lines: f(h.l), starts: Uint32Array.from(new Uint32Array(b, base + h.s[0], h.s[1])) };
  });
}
/** Bytes of a .gz or .br file, unpacked. A server may already have unpacked it, so look at the first bytes. `onBytes(got, total)` reports progress. */
export async function fetchPacked(url, { onBytes, keep } = {}) {
  let cache = null, res = null; // big engine files are kept on this device, so a new version of a design does not fetch them again
  if (keep) { try { cache = await caches.open('3d-studio-engine'); res = await cache.match('https://engine.invalid/' + keep); } catch { cache = null; } }
  const cached = !!res; res ??= await fetch(url);
  if (!res.ok) throw new Error(`could not load ${url} (${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0, chunks = []; let got = 0;
  for (const rd = res.body.getReader(); ;) { const { done, value } = await rd.read(); if (done) break; chunks.push(value); got += value.length; if (!cached) onBytes?.(got, total); }
  const raw = new Uint8Array(got); let o = 0; for (const c of chunks) { raw.set(c, o); o += c.length; }
  if (cache && !cached) cache.put('https://engine.invalid/' + keep, new Response(raw)).catch(() => {});
  return open(raw, /\.br$/.test(url));
}
async function open(raw, packed) {
  if (packed) return raw[0] === 0 && raw[1] === 0x61 ? raw : (await import('../vendor/brotli.js')).unbrotli(raw);
  if (raw[0] !== 0x1f || raw[1] !== 0x8b) return raw;
  if (typeof DecompressionStream === 'undefined') return (await import('../vendor/fflate.js')).gunzipSync(raw);
  return new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}
