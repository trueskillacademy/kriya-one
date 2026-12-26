import zlib from 'node:zlib';

// An app's icon for its own program: one square PNG from the page, checked, made smaller, and put into the two files
// the systems want (.ico for Windows, .icns for a Mac). Plain Node, so it is the same on every computer.

export interface Picture {
  size: number;
  /** RGBA, 8 bit. */
  data: Buffer;
}

const SIGN = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_SIDE = 1024;

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc(b: Buffer) {
  let c = 0xffffffff;
  for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A square 8-bit RGB or RGBA PNG of 64 to 1024 pixels, or an error in plain words. Nothing else is read. */
export function readPng(b: Buffer): Picture {
  const bad = () => new Error('The icon is not a picture Kriya can use.');
  if (b.length < 57 || !b.subarray(0, 8).equals(SIGN)) throw bad();
  let at = 8;
  let size = 0;
  let channels = 4;
  const parts: Buffer[] = [];
  while (at + 12 <= b.length) {
    const len = b.readUInt32BE(at);
    const type = b.toString('latin1', at + 4, at + 8);
    if (at + 12 + len > b.length) throw bad();
    const body = b.subarray(at + 8, at + 8 + len);
    if (crc(b.subarray(at + 4, at + 8 + len)) !== b.readUInt32BE(at + 8 + len)) throw bad();
    if (type === 'IHDR') {
      if (len !== 13) throw bad();
      size = body.readUInt32BE(0);
      const colour = body[9];
      if (size !== body.readUInt32BE(4) || size < 64 || size > MAX_SIDE || body[8] !== 8 || (colour !== 6 && colour !== 2) || body[10] || body[11] || body[12]) throw bad();
      channels = colour === 6 ? 4 : 3;
    } else if (!size) throw bad();
    else if (type === 'IDAT') parts.push(body);
    else if (type === 'IEND') break;
    at += 12 + len;
  }
  const line = size * channels;
  const want = (line + 1) * size;
  let raw: Buffer;
  try {
    raw = zlib.inflateSync(Buffer.concat(parts), { maxOutputLength: want });
  } catch {
    throw bad();
  }
  if (!size || raw.length !== want) throw bad();
  const px = Buffer.alloc(line * size);
  for (let y = 0; y < size; y++) {
    const f = raw[y * (line + 1)]!;
    if (f > 4) throw bad();
    for (let x = 0; x < line; x++) {
      const v = raw[y * (line + 1) + 1 + x]!;
      const a = x >= channels ? px[y * line + x - channels]! : 0;
      const up = y ? px[(y - 1) * line + x]! : 0;
      const c = x >= channels && y ? px[(y - 1) * line + x - channels]! : 0;
      let p = 0;
      if (f === 1) p = a;
      else if (f === 2) p = up;
      else if (f === 3) p = (a + up) >> 1;
      else if (f === 4) {
        const [da, db, dc] = [Math.abs(up - c), Math.abs(a - c), Math.abs(a + up - 2 * c)];
        p = da <= db && da <= dc ? a : db <= dc ? up : c;
      }
      px[y * line + x] = (v + p) & 0xff;
    }
  }
  if (channels === 4) return { size, data: px };
  const data = Buffer.alloc(size * size * 4, 255);
  for (let i = 0; i < size * size; i++) px.copy(data, i * 4, i * 3, i * 3 + 3);
  return { size, data };
}

export function writePng(p: Picture): Buffer {
  const chunk = (type: string, body: Buffer) => {
    const t = Buffer.concat([Buffer.from(type, 'latin1'), body]);
    const out = Buffer.alloc(t.length + 8);
    out.writeUInt32BE(body.length, 0);
    t.copy(out, 4);
    out.writeUInt32BE(crc(t), t.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(p.size, 0);
  head.writeUInt32BE(p.size, 4);
  head.set([8, 6, 0, 0, 0], 8);
  const line = p.size * 4;
  const raw = Buffer.alloc((line + 1) * p.size);
  for (let y = 0; y < p.size; y++) p.data.copy(raw, y * (line + 1) + 1, y * line, (y + 1) * line);
  return Buffer.concat([SIGN, chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** Another size: every new pixel is the average of what it covers (see-through pixels don't bleed their colour in). */
export function resize(p: Picture, size: number): Picture {
  if (size === p.size) return p;
  const data = Buffer.alloc(size * size * 4);
  const k = p.size / size;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const sum = [0, 0, 0, 0];
      let area = 0;
      for (let v = Math.floor(y * k); v < Math.min(p.size, Math.max(Math.ceil((y + 1) * k), Math.floor(y * k) + 1)); v++)
        for (let u = Math.floor(x * k); u < Math.min(p.size, Math.max(Math.ceil((x + 1) * k), Math.floor(x * k) + 1)); u++) {
          const w = Math.max(0, Math.min(u + 1, (x + 1) * k) - Math.max(u, x * k)) * Math.max(0, Math.min(v + 1, (y + 1) * k) - Math.max(v, y * k));
          const i = (v * p.size + u) * 4;
          const a = p.data[i + 3]! * w;
          for (let c = 0; c < 3; c++) sum[c]! += p.data[i + c]! * a;
          sum[3]! += a;
          area += w;
        }
      const o = (y * size + x) * 4;
      for (let c = 0; c < 3; c++) data[o + c] = sum[3] ? Math.round(sum[c]! / sum[3]!) : 0;
      data[o + 3] = area ? Math.round(sum[3]! / area) : 0;
    }
  return { size, data };
}

export const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
export function toIco(p: Picture): Buffer {
  const files = ICO_SIZES.map((s) => writePng(resize(p, s)));
  const head = Buffer.alloc(6 + 16 * files.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(files.length, 4);
  let at = head.length;
  files.forEach((f, i) => {
    const o = 6 + 16 * i;
    head[o] = head[o + 1] = ICO_SIZES[i]! & 0xff; // 256 is written as 0
    head.writeUInt16LE(1, o + 4);
    head.writeUInt16LE(32, o + 6);
    head.writeUInt32LE(f.length, o + 8);
    head.writeUInt32LE(at, o + 12);
    at += f.length;
  });
  return Buffer.concat([head, ...files]);
}

/** The PNG entries macOS reads since 10.7, with their double-size twins. */
export const ICNS_TYPES: [string, number][] = [['icp4', 16], ['icp5', 32], ['ic07', 128], ['ic08', 256], ['ic09', 512], ['ic10', 1024], ['ic11', 32], ['ic12', 64], ['ic13', 256], ['ic14', 512]];
export function toIcns(p: Picture): Buffer {
  const made = new Map<number, Buffer>();
  const body = ICNS_TYPES.map(([type, size]) => {
    if (!made.has(size)) made.set(size, writePng(resize(p, size)));
    const png = made.get(size)!;
    const h = Buffer.alloc(8);
    h.write(type, 0, 'latin1');
    h.writeUInt32BE(png.length + 8, 4);
    return Buffer.concat([h, png]);
  });
  const h = Buffer.alloc(8);
  h.write('icns', 0, 'latin1');
  h.writeUInt32BE(8 + body.reduce((n, b) => n + b.length, 0), 4);
  return Buffer.concat([h, ...body]);
}
