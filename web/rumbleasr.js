// Rumble-2-Flash (Reson8, Apache-2.0; a Qwen3-ASR-0.6B fine-tune) in the browser (0.4.10 V6): the pipeline that
// web/voiceworker.js makeRumble runs on ONNX Runtime Web's JSPI build (web/vendor/voice/ort-jspi/), WebGPU only.
// Ported from the V6 research job's rumble.js, which matched the Transformers processor (mel max |Δ| ≤ 7e-6) and gave
// token-for-token the same output as Python ONNX Runtime on 20/20 clips:
//   log-mel (Whisper / Qwen3-ASR maths: 400-point FFT, hop 160, 128 mels) → the encoder on 8 s windows (all full
//   windows in one batch, the tail trimmed to the 1 s chunks it needs) → the int8 token-embedding table looked up
//   here → greedy decode with the K/V cache kept on the GPU (the decoder graph's argmax output: 8 bytes a step) →
//   the byte-level BPE detokeniser below (the model's tokenizer.json).
// No imports: ONNX Runtime and the sessions are handed in, so test/rumbleasr.test.ts runs the pure parts in Node.

export const NFFT = 400;
export const HOP = 160;
export const NMEL = 128;
const NBIN = NFFT / 2 + 1;
export const WIN_FRAMES = 800; // an 8 s window of mel frames
const CHUNK = 100; // a 1 s chunk of mel frames…
const TPC = 13; // …is 13 encoder tokens
export const HIDDEN = 1024;
const HANN = new Float64Array(NFFT).map((_, k) => 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / NFFT));

// A mixed-radix recursive complex FFT for n = 400 = 4²·5² (twiddles precomputed, scratch per depth).
function makeFFT(n) {
  const factors = [];
  let m = n;
  for (const p of [4, 2, 5, 3]) while (m % p === 0) (factors.push(p), (m /= p));
  if (m !== 1) throw new Error('fft size');
  const cos = new Float64Array(n);
  const sin = new Float64Array(n);
  for (let k = 0; k < n; k++) (cos[k] = Math.cos((-2 * Math.PI * k) / n)), (sin[k] = Math.sin((-2 * Math.PI * k) / n));
  const scratch = factors.map(() => [new Float64Array(n), new Float64Array(n)]);
  function rec(inR, inI, off, stride, len, outR, outI, oOff, depth) {
    if (len === 1) return void ((outR[oOff] = inR[off]), (outI[oOff] = inI[off]));
    const p = factors[depth];
    const mlen = len / p;
    const [sR, sI] = scratch[depth];
    for (let r = 0; r < p; r++) rec(inR, inI, off + r * stride, stride * p, mlen, sR, sI, oOff + r * mlen, depth + 1);
    const tw = n / len;
    for (let k = 0; k < mlen; k++) {
      for (let q = 0; q < p; q++) {
        const kk = k + q * mlen;
        let ar = 0;
        let ai = 0;
        for (let r = 0; r < p; r++) {
          const idx = ((r * kk) % len) * tw;
          const yr = sR[oOff + r * mlen + k];
          const yi = sI[oOff + r * mlen + k];
          ar += yr * cos[idx] - yi * sin[idx];
          ai += yr * sin[idx] + yi * cos[idx];
        }
        outR[oOff + kk] = ar;
        outI[oOff + kk] = ai;
      }
    }
  }
  const zr = new Float64Array(n);
  const zi = new Float64Array(n);
  const oR = new Float64Array(n);
  const oI = new Float64Array(n);
  return (frame) => (zr.set(frame), zi.fill(0), rec(zr, zi, 0, 1, n, oR, oI, 0, 0), [oR, oI]);
}
let fft = null;

/**
 * 16 kHz samples → {mel: Float32Array [128 × F] (mel-major), F}: reflect-padded STFT, power, the model's mel filters
 * (melFilters: Float32Array [201 × 128], mel_filters.json), log10, clamped to 8 below the max, (x + 4) / 4.
 */
export function logMel(wav, melFilters) {
  fft ??= makeFFT(NFFT);
  let x = wav;
  if (x.length < 8000) {
    const y = new Float32Array(8000);
    y.set(x);
    x = y;
  }
  const L = x.length;
  const P = NFFT / 2;
  const padded = new Float64Array(L + NFFT);
  for (let i = 0; i < L; i++) padded[P + i] = x[i];
  for (let i = 0; i < P; i++) (padded[P - 1 - i] = x[i + 1]), (padded[P + L + i] = x[L - 2 - i]);
  const F = Math.floor(L / HOP);
  const frame = new Float64Array(NFFT);
  const pw = new Float64Array(NBIN);
  const logv = new Float64Array(NMEL * F);
  let mx = -Infinity;
  for (let f = 0; f < F; f++) {
    const o = f * HOP;
    for (let k = 0; k < NFFT; k++) frame[k] = padded[o + k] * HANN[k];
    const [R, I] = fft(frame);
    for (let b = 0; b < NBIN; b++) pw[b] = R[b] * R[b] + I[b] * I[b];
    for (let m = 0; m < NMEL; m++) {
      let s = 0;
      for (let b = 0; b < NBIN; b++) s += pw[b] * melFilters[b * NMEL + m];
      const v = Math.log10(Math.max(s, 1e-10));
      logv[m * F + f] = v;
      if (v > mx) mx = v;
    }
  }
  const mel = new Float32Array(NMEL * F);
  for (let i = 0; i < logv.length; i++) mel[i] = (Math.max(logv[i], mx - 8) + 4) / 4;
  return { mel, F };
}

const postCnn = (n) => {
  for (let i = 0; i < 3; i++) n = n > 0 ? Math.floor((n - 1) / 2) + 1 : 0;
  return n;
};

/**
 * The encoder's calls: all full 8 s windows in one batch [W, 128, 800], then the tail window trimmed to the 1 s chunks
 * it needs [1, 128, C·100]. valid [W, C·13] marks the real tokens (a chunk's padded end isn't).
 */
export function encoderCalls(mel, F) {
  const calls = [];
  const full = Math.floor(F / WIN_FRAMES);
  const rem = F - full * WIN_FRAMES;
  const make = (w0, W, C) => {
    const fr = C * CHUNK;
    const nt = C * TPC;
    const mw = new Float32Array(W * NMEL * fr);
    const valid = new Float32Array(W * nt);
    for (let w = 0; w < W; w++) {
      for (let m = 0; m < NMEL; m++) {
        for (let t = 0; t < fr; t++) {
          const f = (w0 + w) * WIN_FRAMES + t;
          if (f < F) mw[(w * NMEL + m) * fr + t] = mel[m * F + f];
        }
      }
      for (let c = 0; c < C; c++) {
        const n = postCnn(Math.min(Math.max(F - ((w0 + w) * WIN_FRAMES + c * CHUNK), 0), CHUNK));
        for (let j = 0; j < n; j++) valid[w * nt + c * TPC + j] = 1;
      }
    }
    return { mw, valid, W, fr, nt };
  };
  if (full) calls.push(make(0, full, 8));
  if (rem) calls.push(make(full, 1, Math.ceil(rem / CHUNK)));
  return calls;
}

/** Rows of the int8 embedding table (E8 [vocab × 1024], one fp32 scale a row in ES) into out from row0. */
export function embedRows(E8, ES, ids, out, row0 = 0) {
  for (let r = 0; r < ids.length; r++) {
    const id = ids[r];
    const s = ES[id];
    const o = (row0 + r) * HIDDEN;
    const src = id * HIDDEN;
    for (let j = 0; j < HIDDEN; j++) out[o + j] = E8[src + j] * s;
  }
  return out;
}

/** The most tokens a piece may take: ~3 a second is speech; past 6 a second plus 20 is a loop, not speech. */
export const rumbleMaxTokens = (samples, rate = 16000) => Math.min(448, Math.ceil((samples / rate) * 6) + 20);

// ---------------------------------------------------------------- the detokeniser (byte-level BPE, as GPT-2/Qwen)

let byteOf = null;
/** The byte-level alphabet: the character each byte is written as in the vocabulary → the byte. */
function byteMap() {
  if (byteOf) return byteOf;
  const bs = [];
  for (let b = 33; b <= 126; b++) bs.push(b);
  for (let b = 161; b <= 172; b++) bs.push(b);
  for (let b = 174; b <= 255; b++) bs.push(b);
  const cs = [...bs];
  let n = 0;
  for (let b = 0; b < 256; b++) if (!bs.includes(b)) (bs.push(b), cs.push(256 + n++));
  byteOf = new Map(bs.map((b, i) => [String.fromCodePoint(cs[i]), b]));
  return byteOf;
}

/**
 * tokenizer.json (Hugging Face tokenizers: a BPE model, byte-level) → decode(ids) → text. Only decoding is needed
 * (the prompt's ids are fixed, prompt_config.json). Added tokens (<|im_end|>, <asr_text>, <non_speech>…) are dropped,
 * like skip_special_tokens; bytes that don't make UTF-8 become U+FFFD, as tokenizers does.
 */
export function bpeDecoder(tok) {
  const pieces = [];
  for (const [t, id] of Object.entries(tok?.model?.vocab ?? {})) pieces[id] = t;
  const added = new Set((tok?.added_tokens ?? []).map((a) => a.id));
  const bytes = byteMap();
  const utf8 = new TextDecoder('utf-8');
  return (ids) => {
    const out = [];
    for (const id of ids) {
      if (added.has(id)) continue;
      const p = pieces[id];
      if (p === undefined) continue;
      for (const ch of p) {
        const b = bytes.get(ch);
        if (b !== undefined) out.push(b);
      }
    }
    return utf8.decode(Uint8Array.from(out)).trim();
  };
}

// ---------------------------------------------------------------- the run (sessions from the caller)

/**
 * One piece of 16 kHz audio → {text, tokens, melMs, encMs, decMs}. M: {ort, enc, dec (InferenceSessions; dec with its
 * present_* outputs on the GPU), E8, ES, melFilters, pc (prompt_config.json), decode (bpeDecoder)}. run(fn): the
 * worker's one-ONNX-Runtime-call-at-a-time queue (0.4.9 R10): each session.run goes through it.
 */
export async function rumbleHear(M, wav, { run = (fn) => fn(), maxNew = rumbleMaxTokens(wav.length) } = {}) {
  const { ort, pc } = M;
  const t0 = performance.now();
  const { mel, F } = logMel(wav, M.melFilters);
  const calls = encoderCalls(mel, F);
  const t1 = performance.now();
  const audio = [];
  for (const c of calls) {
    const r = await run(() => M.enc.run({ mel: new ort.Tensor('float32', c.mw, [c.W, NMEL, c.fr]), valid: new ort.Tensor('float32', c.valid, [c.W, c.nt]) }));
    const emb = await r.emb.getData();
    for (let i = 0; i < c.valid.length; i++) if (c.valid[i]) audio.push(emb.slice(i * HIDDEN, (i + 1) * HIDDEN));
    r.emb.dispose?.();
  }
  const t2 = performance.now();
  const pre = pc.prefix;
  const suf = pc.suffix_en;
  const T = pre.length + audio.length + suf.length;
  const x = new Float32Array(T * HIDDEN);
  embedRows(M.E8, M.ES, pre, x, 0);
  let row = pre.length;
  for (const a of audio) (x.set(a, row * HIDDEN), row++);
  embedRows(M.E8, M.ES, suf, x, row);
  const layers = pc.layers ?? 14;
  const present = [];
  for (let i = 0; i < layers; i++) present.push(`present_key_${i}`, `present_value_${i}`);
  const past = present.map((n) => n.replace('present', 'past'));
  let feeds = { inputs_embeds: new ort.Tensor('float32', x, [1, T, HIDDEN]) };
  for (const n of past) feeds[n] = new ort.Tensor('float32', new Float32Array(0), [1, pc.kv_heads ?? 8, 0, pc.head_dim ?? 128]);
  const fetches = ['next_token', ...present];
  const tokens = [];
  let prev = null;
  try {
    for (let step = 0; step < maxNew; step++) {
      const o = await run(() => M.dec.run(feeds, fetches));
      if (prev) for (const n of present) prev[n]?.dispose?.();
      prev = o;
      const tok = Number((await o.next_token.getData())[0]);
      if (pc.eos.includes(tok)) break;
      tokens.push(tok);
      feeds = { inputs_embeds: new ort.Tensor('float32', embedRows(M.E8, M.ES, [tok], new Float32Array(HIDDEN)), [1, 1, HIDDEN]) };
      present.forEach((n, i) => (feeds[past[i]] = o[n]));
    }
  } finally {
    if (prev) for (const n of present) prev[n]?.dispose?.();
  }
  const t3 = performance.now();
  return { text: M.decode(tokens), tokens, melMs: t1 - t0, encMs: t2 - t1, decMs: t3 - t2 };
}
