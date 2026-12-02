// The pure parts of the speech-to-text models that run on ONNX Runtime Web directly (no Transformers.js pipeline):
// Parakeet Ultra and Fluid Speech Mini (NVIDIA Parakeet TDT: a FastConformer encoder and a token-and-duration
// transducer). Their features (log-mel), the decoding loop and the tokenizers. No DOM, no ONNX Runtime: web/voiceworker.js runs the networks and passes them
// in; test/asrnets.test.ts tests these in Node (docs/kriya-one/browser-voice.md).

// ---------------------------------------------------------------- FFT (any size: radix 2, 3, 4, 5 and plain DFT)

const fftPlans = new Map();
function factors(n) {
  const out = [];
  for (const p of [4, 2, 3, 5]) while (n % p === 0 && n > 1) (out.push(p), (n /= p));
  for (let p = 7; n > 1; p += 2) while (n % p === 0) (out.push(p), (n /= p));
  return out;
}
/** In-place-free complex FFT of size n (re, im: Float64Array n) → [re, im]. Recursive mixed radix (Cooley-Tukey). */
export function fft(re, im) {
  const n = re.length;
  if (!fftPlans.has(n)) {
    const c = new Float64Array(n);
    const s = new Float64Array(n);
    for (let k = 0; k < n; k++) (c[k] = Math.cos((2 * Math.PI * k) / n)), (s[k] = -Math.sin((2 * Math.PI * k) / n));
    fftPlans.set(n, { c, s, f: factors(n) });
  }
  const { c, s, f } = fftPlans.get(n);
  const outR = new Float64Array(n);
  const outI = new Float64Array(n);
  rec(re, im, 0, 1, n, outR, outI, 0, f, 0, c, s, n);
  return [outR, outI];
}
// x[off + stride*j], j < len → out[o … o+len), with twiddles of the full size N (index k * N/len).
function rec(re, im, off, stride, len, oR, oI, o, f, fi, c, s, N) {
  if (len === 1) {
    oR[o] = re[off];
    oI[o] = im[off];
    return;
  }
  const p = fi < f.length ? f[fi] : len;
  const m = len / p;
  // p sub-transforms of size m: x[off + stride*(p*j + r)] → out[o + r*m …]
  for (let r = 0; r < p; r++) rec(re, im, off + stride * r, stride * p, m, oR, oI, o + r * m, f, fi + 1, c, s, N);
  const tw = N / len;
  const tR = new Float64Array(p);
  const tI = new Float64Array(p);
  for (let k = 0; k < m; k++) {
    for (let r = 0; r < p; r++) {
      const a = oR[o + r * m + k];
      const b = oI[o + r * m + k];
      const w = (r * k * tw) % N;
      tR[r] = a * c[w] - b * s[w];
      tI[r] = a * s[w] + b * c[w];
    }
    for (let q = 0; q < p; q++) {
      let sr = 0;
      let si = 0;
      for (let r = 0; r < p; r++) {
        const w = (((r * q * m) % len) * tw) % N;
        sr += tR[r] * c[w] - tI[r] * s[w];
        si += tR[r] * s[w] + tI[r] * c[w];
      }
      oR[o + q * m + k] = sr;
      oI[o + q * m + k] = si;
    }
  }
}

/** |FFT|² of a real frame (length n), the first n/2+1 bins. */
export function powerSpectrum(frame) {
  const [r, i] = fft(Float64Array.from(frame), new Float64Array(frame.length));
  const out = new Float64Array((frame.length >> 1) + 1);
  for (let k = 0; k < out.length; k++) out[k] = r[k] * r[k] + i[k] * i[k];
  return out;
}

// ---------------------------------------------------------------- mel filters (librosa's slaney scale and norm)

const hzToMel = (f) => (f < 1000 ? (3 * f) / 200 : 15 + (27 * Math.log(f / 1000)) / Math.log(6.4));
const melToHz = (m) => (m < 15 ? (200 * m) / 3 : 1000 * Math.exp((Math.log(6.4) * (m - 15)) / 27));
/** librosa.filters.mel(sr, n_fft, n_mels, fmin=0, fmax=sr/2, htk=False, norm='slaney') as rows of n_fft/2+1. */
export function slaneyMel(sr, nFft, nMels, fmin = 0, fmax = sr / 2) {
  const bins = (nFft >> 1) + 1;
  const fft = Array.from({ length: bins }, (_, k) => (k * sr) / nFft);
  const lo = hzToMel(fmin);
  const hi = hzToMel(fmax);
  const pts = Array.from({ length: nMels + 2 }, (_, i) => melToHz(lo + ((hi - lo) * i) / (nMels + 1)));
  const out = [];
  for (let m = 0; m < nMels; m++) {
    const row = new Float32Array(bins);
    const enorm = 2 / (pts[m + 2] - pts[m]);
    for (let k = 0; k < bins; k++) {
      const up = (fft[k] - pts[m]) / (pts[m + 1] - pts[m]);
      const down = (pts[m + 2] - fft[k]) / (pts[m + 2] - pts[m + 1]);
      row[k] = Math.max(0, Math.min(up, down)) * enorm;
    }
    out.push(row);
  }
  return out;
}

// ---------------------------------------------------------------- Parakeet's features (NeMo / ParakeetFeatureExtractor)

/**
 * Parakeet's log-mel: pre-emphasis 0.97, n/2 zeros each side, a symmetric 400-sample Hann centred in 512, |FFT|²,
 * 128 slaney mels, log(x + 2^-24), and each mel normalised by its mean and (unbiased) std over the valid frames.
 * Returns {feats: Float32Array frames×mels (time-major), frames, valid}: frames = 1 + n/hop, valid = n/hop
 * ('hf', Fluid Speech's reference) or frames ('nemo', NeMo's preprocessor: all frames count). Frames past valid are 0.
 */
export function parakeetFeatures(audio, { filters, nFft = 512, hop = 160, win = 400, preemph = 0.97, mode = 'hf' } = {}) {
  const n = audio.length;
  const x = new Float32Array(n);
  if (n) x[0] = audio[0];
  for (let i = 1; i < n; i++) x[i] = Math.fround(audio[i] - Math.fround(preemph) * audio[i - 1]);
  const window = new Float64Array(nFft);
  const left = (nFft - win) >> 1;
  for (let i = 0; i < win; i++) window[left + i] = Math.fround(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (win - 1)));
  const pad = nFft >> 1;
  const frames = 1 + Math.floor(n / hop);
  const valid = mode === 'nemo' ? frames : Math.min(Math.floor(n / hop), frames);
  const mels = filters.length;
  const feats = new Float32Array(frames * mels);
  const frame = new Float64Array(nFft);
  for (let t = 0; t < frames; t++) {
    for (let j = 0; j < nFft; j++) {
      const i = t * hop + j - pad;
      frame[j] = i >= 0 && i < n ? x[i] * window[j] : 0;
    }
    const p = powerSpectrum(frame);
    for (let m = 0; m < mels; m++) {
      const row = filters[m];
      let e = 0;
      for (let k = 0; k < row.length; k++) if (row[k]) e += Math.fround(p[k]) * row[k];
      feats[t * mels + m] = Math.log(Math.fround(e) + 2 ** -24);
    }
  }
  for (let m = 0; m < mels; m++) {
    let sum = 0;
    for (let t = 0; t < valid; t++) sum += feats[t * mels + m];
    const mean = sum / Math.max(1, valid);
    let v = 0;
    for (let t = 0; t < valid; t++) v += (feats[t * mels + m] - mean) ** 2;
    const sd = Math.sqrt(v / Math.max(valid - 1, 1)) + 1e-5;
    for (let t = 0; t < frames; t++) feats[t * mels + m] = t < valid ? (feats[t * mels + m] - mean) / sd : 0;
  }
  return { feats, frames, valid, mels };
}

/** frames×mels (time-major) → mels×frames (NeMo's encoder input, [1, 128, T]). */
export function transpose(feats, frames, mels) {
  const out = new Float32Array(feats.length);
  for (let t = 0; t < frames; t++) for (let m = 0; m < mels; m++) out[m * frames + t] = feats[t * mels + m];
  return out;
}

/** FastConformer's 8× subsampling (3 convs, kernel 3, stride 2): the encoder frames for `frames` feature frames. */
export function subsampled(frames, { kernel = 3, stride = 2, layers = 3 } = {}) {
  const pad = Math.floor((kernel - 1) / 2) * 2 - kernel;
  for (let i = 0; i < layers; i++) frames = Math.floor((frames + pad) / stride + 1);
  return frames;
}

// ---------------------------------------------------------------- TDT greedy decoding

/**
 * Greedy token-and-duration decoding (NeMo's label looping, transformers' ParakeetForTDT.generate). step(t) → the
 * joint's logits (vocab + durations) at encoder frame t for the current decoder state; emit(token) advances the
 * decoder with a token that isn't blank. Blank with duration 0 moves one frame; maxPerFrame tokens in one frame move
 * one frame. Returns the tokens (without blanks).
 */
export async function tdtGreedy({ frames, vocab, blank, durations = [0, 1, 2, 3, 4], maxPerFrame = 10, eos = -1, step, emit }) {
  const out = [];
  let t = 0;
  let here = 0;
  let budget = maxPerFrame * frames;
  while (t < frames && budget-- > 0) {
    const logits = await step(t);
    let tok = 0;
    for (let i = 1; i < vocab; i++) if (logits[i] > logits[tok]) tok = i;
    let d = 0;
    for (let i = 1; i < durations.length; i++) if (logits[vocab + i] > logits[vocab + d]) d = i;
    let adv = durations[d];
    if (tok === eos) break;
    if (tok !== blank) {
      out.push(tok);
      await emit(tok);
      here++;
    }
    if (tok === blank && adv === 0) adv = 1;
    if (adv === 0 && here >= maxPerFrame) adv = 1;
    if (adv > 0) here = 0;
    t += adv;
  }
  return out;
}

/** SentencePiece pieces → text: ▁ is a space, <0xNN> a byte, special tokens (<…>, <|…|>) dropped. */
export function piecesText(ids, pieceOf) {
  const bytes = [];
  const enc = new TextEncoder();
  for (const id of ids) {
    const p = pieceOf(id);
    if (!p || /^<\|.*\|>$|^<(unk|pad|blk|s|\/s)>$/.test(p)) continue;
    const b = p.match(/^<0x([0-9A-Fa-f]{2})>$/);
    if (b) bytes.push(parseInt(b[1], 16));
    else bytes.push(...enc.encode(p.replace(/▁/g, ' ')));
  }
  return new TextDecoder().decode(new Uint8Array(bytes)).replace(/\s+/g, ' ').trim();
}

/** vocab.txt ("piece id" a line) → id → piece. */
export function parseVocabTxt(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const at = line.lastIndexOf(' ');
    if (at > 0) out[Number(line.slice(at + 1))] = line.slice(0, at);
  }
  return out;
}

/** tokenizer.json (Hugging Face) → id → piece (the model's vocabulary and its added tokens). */
export function tokenizerPieces(json) {
  const out = [];
  const v = json?.model?.vocab ?? {};
  if (Array.isArray(v)) v.forEach(([p], i) => (out[i] = p));
  else for (const [p, i] of Object.entries(v)) out[i] = p;
  for (const a of json?.added_tokens ?? []) out[a.id] = a.content;
  return out;
}
