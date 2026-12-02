import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fft, parakeetFeatures, parseVocabTxt, piecesText, powerSpectrum, slaneyMel, subsampled, tdtGreedy, tokenizerPieces, transpose } from '../web/asrnets.js';

// The pure parts of Parakeet Ultra and Fluid Speech Mini in the browser (web/asrnets.js; web/voiceworker.js makeTdt
// runs the networks): the FFT, the mel filters and features, the TDT decoding loop and the tokenizers. Checked against
// the models' own references (Fluid Speech Mini's transcribe.py and mel_filters.npy) when this was written.

test('FFT: any size (400 for Whisper-style features, 512 for Parakeet) matches the plain DFT', () => {
  for (const n of [8, 12, 30, 400, 512]) {
    const re = Float64Array.from({ length: n }, (_, i) => Math.sin(i * 1.7) + (i % 5) * 0.1);
    const [r, im] = fft(re, new Float64Array(n));
    let err = 0;
    for (let k = 0; k < n; k++) {
      let a = 0;
      let b = 0;
      for (let j = 0; j < n; j++) (a += re[j]! * Math.cos((2 * Math.PI * j * k) / n)), (b -= re[j]! * Math.sin((2 * Math.PI * j * k) / n));
      err = Math.max(err, Math.abs(a - r[k]!), Math.abs(b - im[k]!));
    }
    assert.ok(err < 1e-9, `n=${n}: ${err}`);
  }
  const p = powerSpectrum(new Float64Array(16).fill(1));
  assert.equal(p.length, 9);
  assert.equal(Math.round(p[0]!), 256);
  assert.ok(p[3]! < 1e-20);
});

test('mel filters: librosa slaney 128 × 257, the same as Fluid Speech Mini ships (mel_filters.npy)', () => {
  const f = slaneyMel(16000, 512, 128);
  assert.equal(f.length, 128);
  assert.equal(f[0]!.length, 257);
  // Values from fluid-speech-mini-onnx-webgpu@4c63803a mel_filters.npy.
  for (const [m, k, v] of [[0, 1, 0.02837754227221012], [10, 20, 0], [64, 90, 0], [127, 250, 0.005223188549280167]] as const) assert.ok(Math.abs(f[m]![k]! - v) < 1e-7, `${m},${k}`);
});

test('Parakeet features: frames and valid frames per layout, each mel normalised, padding zero', () => {
  const audio = Float32Array.from({ length: 16000 }, (_, i) => Math.sin(i / 7) * 0.3 + Math.sin(i / 31) * 0.2);
  const filters = slaneyMel(16000, 512, 128);
  const hf = parakeetFeatures(audio, { filters });
  assert.deepEqual([hf.frames, hf.valid, hf.mels], [101, 100, 128]);
  assert.equal(hf.feats[100 * 128 + 5], 0, 'past the valid frames: 0');
  let mean = 0;
  for (let t = 0; t < 100; t++) mean += hf.feats[t * 128 + 40]!;
  assert.ok(Math.abs(mean / 100) < 1e-4);
  const nemo = parakeetFeatures(audio, { filters, mode: 'nemo' });
  assert.equal(nemo.valid, 101);
  const tr = transpose(hf.feats, hf.frames, hf.mels);
  assert.equal(tr[40 * 101 + 7], hf.feats[7 * 128 + 40]);
  assert.equal(subsampled(101), 13);
  assert.equal(subsampled(800), 100);
  assert.equal(subsampled(1), 1);
});

test('TDT greedy decoding: tokens and durations, blank moves on, at most N tokens a frame, eos stops', async () => {
  const V = 5; // tokens 0-3, blank 4; then durations [0,1,2,3,4]
  const logits = (tok: number, dur: number) => Float32Array.from({ length: V + 5 }, (_, i) => (i === tok || i === V + dur ? 1 : 0));
  // frame 0: token 1 (dur 0), then token 2 (dur 2) → frame 2: blank (dur 0 → 1) → frame 3: token 3 (dur 1) → end
  const plan: Record<string, Float32Array[]> = { 0: [logits(1, 0), logits(2, 2)], 2: [logits(4, 0)], 3: [logits(3, 1)] };
  const seen: number[] = [];
  const emitted: number[] = [];
  const out = await tdtGreedy({ frames: 4, vocab: V, blank: 4, step: async (t: number) => (seen.push(t), plan[t]!.shift()!), emit: async (k: number) => void emitted.push(k) });
  assert.deepEqual(out, [1, 2, 3]);
  assert.deepEqual(emitted, [1, 2, 3]);
  assert.deepEqual(seen, [0, 0, 2, 3]);
  // A model stuck on one frame: maxPerFrame tokens, then the next frame.
  const stuck = await tdtGreedy({ frames: 2, vocab: V, blank: 4, maxPerFrame: 3, step: async () => logits(1, 0), emit: async () => {} });
  assert.equal(stuck.length, 6);
  const eos = await tdtGreedy({ frames: 9, vocab: V, blank: 4, eos: 3, step: async () => logits(3, 1), emit: async () => {} });
  assert.deepEqual(eos, []);
});

test('tokenizers: SentencePiece pieces to text (▁ spaces, byte pieces, special tokens dropped)', () => {
  const pieces = parseVocabTxt('<unk> 0\n<|nospeech|> 1\n▁Hello 2\n, 3\n▁wor 4\nld 5\n<0xE2> 6\n<0x82> 7\n<0xB9> 8\n<blk> 9\n');
  assert.equal(pieces[4], '▁wor');
  assert.equal(piecesText([1, 2, 3, 4, 5, 9], (i) => pieces[i]), 'Hello, world');
  assert.equal(piecesText([2, 6, 7, 8], (i) => pieces[i]), 'Hello₹');
  const tj = tokenizerPieces({ model: { vocab: { '▁a': 0, b: 1 } }, added_tokens: [{ id: 2, content: '<pad>' }] });
  assert.deepEqual(tj, ['▁a', 'b', '<pad>']);
  assert.equal(piecesText([0, 1, 2], (i) => tj[i]), 'ab');
});
