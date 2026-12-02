// Kitten TTS 2 (mini/nano/pico, English) for onnxruntime-web. Self-contained ES module (Web Worker OK).
// G2P = misaki us_gold -> us_silver -> CMUdict(cmu_misaki_us.json) -> custom lexicon; OOV words without an entry
// are spelled letter by letter (the Python lib uses a 0.75M BART here; not exported to ONNX).
export const SAMPLE_RATE = 24000;
const END_TOKEN = 10;

// ---------- voices: .npz (zip, STORED or DEFLATE) of float32 [510,256] .npy ----------
export async function parseNpz(buf) {
  const dv = new DataView(buf), u8 = new Uint8Array(buf), out = {};
  let eocd = u8.length - 22; while (dv.getUint32(eocd, true) !== 0x06054b50) eocd--;
  let p = dv.getUint32(eocd + 16, true); const n = dv.getUint16(eocd + 10, true);
  for (let i = 0; i < n; i++) {
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
    const fnl = dv.getUint16(p + 28, true), exl = dv.getUint16(p + 30, true), cml = dv.getUint16(p + 32, true);
    const lho = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + fnl));
    p += 46 + fnl + exl + cml;
    const start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
    let data = u8.slice(start, start + csize);
    if (method === 8) data = new Uint8Array(await new Response(new Blob([data]).stream()
      .pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    // .npy: magic(6) ver(2) headerlen(u16 v1 / u32 v2) header; assume '<f4', C order
    const hl = data[6] === 1 ? data[8] | (data[9] << 8) : new DataView(data.buffer).getUint32(8, true);
    const off = data[6] === 1 ? 10 + hl : 12 + hl;
    const header = new TextDecoder().decode(data.subarray(off - hl, off));
    const shape = header.match(/\((\d+), *(\d+)\)/).slice(1).map(Number);
    out[name.replace(/\.npy$/, '')] = { shape, data: new Float32Array(data.slice(off).buffer) };
  }
  return out;
}

// ---------- English G2P ----------
export class EnglishG2P {
  constructor(gold, silver, cmu, custom = {}) { Object.assign(this, { gold, silver, cmu, custom }); }
  static pick(e) { return e == null ? null : typeof e === 'string' ? e : (e.DEFAULT ?? Object.values(e)[0]); }
  word(w) {
    const lw = w.toLowerCase();
    for (const k of [w, lw, lw[0]?.toUpperCase() + lw.slice(1)]) {
      const e = this.custom[k] ?? EnglishG2P.pick(this.gold[k]) ?? EnglishG2P.pick(this.silver[k]);
      if (e) return e;
    }
    if (this.cmu[lw]) return this.cmu[lw];
    if (lw.endsWith("'s")) { const s = this.word(lw.slice(0, -2)); if (s) return s + (/[ptkfθ]$/.test(s) ? 's' : /[szʃʒʧʤ]$/.test(s) ? 'ᵻz' : 'z'); }
    if (w.includes('-')) return w.split('-').filter(Boolean).map(x => this.word(x)).join(' ');
    return null;
  }
  phonemize(text) {
    const DIG = 'zero one two three four five six seven eight nine'.split(' ');
    text = text.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[’‘]/g, "'");
    const toks = text.match(/\d|[A-Za-z][A-Za-z'\-]*|[.,!?;:—…"()“”]/g) || [];
    let out = '', oov = [];
    for (const t of toks) {
      if (/^[.,!?;:—…"()“”]$/.test(t)) { out = out.trimEnd() + t + ' '; continue; }
      const w = /^\d$/.test(t) ? DIG[+t] : t.replace(/['\-]+$/, '');
      let ps = this.word(w);
      if (!ps) { oov.push(w); ps = [...w.toLowerCase()].map(c => this.word(c) || '').join(' '); }
      out += ps + ' ';
    }
    out = out.trim().replace(/ɾ/g, 'T').replace(/ʔ/g, 't').replace(/'/g, '').replace(/g/g, 'ɡ');
    return { phonemes: out, oov };
  }
}

export function tokenize(phonemes, vocab) {
  const ids = [0];
  for (const ch of phonemes) { if (ch in vocab) ids.push(vocab[ch]); else if (ch === '(' || ch === ')') ids.push(vocab[',']); }
  ids.push(END_TOKEN, 0); return ids;
}

// one chunk (<= ~350 phonemes): returns Float32Array @24 kHz
export async function synth(ort, session, ids, pack, speed = 1.0, keepStart = true) {
  const [rows, dim] = pack.shape, r = Math.min(ids.length - 1, rows - 1);
  const style = new ort.Tensor('float32', pack.data.slice(r * dim, (r + 1) * dim), [1, dim]);
  const feeds = { input_ids: new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
                  style, speed: new ort.Tensor('float32', new Float32Array([speed]), [1]) };
  const o = await session.run(feeds);
  let w = o.waveform.data, dur = o.durations.data; const total = dur.reduce((a, b) => a + Number(b), 0);
  const spf = Math.max(1, Math.round(w.length / Math.max(total, 1)));
  const lead = keepStart ? 0 : Math.max(0, Number(dur[0]) - 1) * spf, trail = Math.max(0, Number(dur[dur.length - 1]) - 1) * spf;
  if (lead + trail + spf < w.length) w = w.slice(lead, w.length - trail); else w = w.slice();
  const f = Math.min(120, w.length >> 3);
  for (let i = 0; i < f; i++) { w[i] *= i / f; w[w.length - 1 - i] *= i / f; }
  for (let i = 0; i < w.length; i++) w[i] = Math.max(-1, Math.min(1, w[i]));
  return w;
}
