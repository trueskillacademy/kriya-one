import zlib from 'node:zlib';

// A coloured dot on an app icon (Kriya One with several instances on one machine: install.sh --accent), so two
// installed apps tell apart in the dock, the taskbar and the app switcher. Plain PNG in and out, no dependencies:
// 8-bit RGB or RGBA, not interlaced (the brand packs' icons); anything else comes back as it was.

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

type Image = { w: number; h: number; px: Buffer }; // px: RGBA, row after row

function chunks(buf: Buffer) {
  const out: { type: string; data: Buffer }[] = [];
  let o = 8;
  while (o + 8 <= buf.length) {
    const len = buf.readUInt32BE(o);
    const type = buf.toString('latin1', o + 4, o + 8);
    out.push({ type, data: buf.subarray(o + 8, o + 8 + len) });
    o += 12 + len;
    if (type === 'IEND') break;
  }
  return out;
}

const paeth = (a: number, b: number, c: number) => {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

export function decode(buf: Buffer): Image | null {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(SIG)) return null;
  const cs = chunks(buf);
  const ihdr = cs.find((c) => c.type === 'IHDR')?.data;
  if (!ihdr) return null;
  const w = ihdr.readUInt32BE(0), h = ihdr.readUInt32BE(4), depth = ihdr[8], color = ihdr[9], interlace = ihdr[12];
  if (depth !== 8 || (color !== 6 && color !== 2) || interlace !== 0 || w > 4096 || h > 4096) return null;
  const bpp = color === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(cs.filter((c) => c.type === 'IDAT').map((c) => c.data)));
  const stride = w * bpp;
  if (raw.length < h * (stride + 1)) return null;
  const cur = Buffer.alloc(stride), prev = Buffer.alloc(stride);
  const px = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      const x = line[i];
      cur[i] = (f === 0 ? x : f === 1 ? x + a : f === 2 ? x + b : f === 3 ? x + ((a + b) >> 1) : f === 4 ? x + paeth(a, b, c) : x) & 0xff;
    }
    for (let x = 0; x < w; x++) {
      const d = (y * w + x) * 4, s = x * bpp;
      px[d] = cur[s]; px[d + 1] = cur[s + 1]; px[d + 2] = cur[s + 2]; px[d + 3] = bpp === 4 ? cur[s + 3] : 255;
    }
    cur.copy(prev);
  }
  return { w, h, px };
}

function chunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}

export function encode(img: Image): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.w, 0);
  ihdr.writeUInt32BE(img.h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const stride = img.w * 4;
  const raw = Buffer.alloc(img.h * (stride + 1));
  for (let y = 0; y < img.h; y++) img.px.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

/** Paint `rgb` over a pixel with coverage `a` (0..1). */
function blend(px: Buffer, i: number, rgb: [number, number, number], a: number) {
  if (a <= 0) return;
  const da = px[i + 3] / 255;
  const oa = a + da * (1 - a);
  for (let k = 0; k < 3; k++) px[i + k] = Math.round((rgb[k] * a + px[i + k] * da * (1 - a)) / (oa || 1));
  px[i + 3] = Math.round(oa * 255);
}

/** The icon with a dot of `hex` (#rrggbb) in its lower right corner, on a white ring; null when it can't be read. */
export function badge(png: Buffer, hex: string): Buffer | null {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return null;
  const img = decode(png);
  if (!img) return null;
  const rgb: [number, number, number] = [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
  const s = Math.min(img.w, img.h);
  const r = s * 0.19, ring = s * 0.035;
  const cx = img.w - r - ring - s * 0.04, cy = img.h - r - ring - s * 0.04;
  const x0 = Math.max(0, Math.floor(cx - r - ring - 1)), y0 = Math.max(0, Math.floor(cy - r - ring - 1));
  for (let y = y0; y < img.h; y++) {
    for (let x = x0; x < img.w; x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      const i = (y * img.w + x) * 4;
      blend(img.px, i, [255, 255, 255], Math.min(1, Math.max(0, r + ring + 0.5 - d)));
      blend(img.px, i, rgb, Math.min(1, Math.max(0, r + 0.5 - d)));
    }
  }
  return encode(img);
}
