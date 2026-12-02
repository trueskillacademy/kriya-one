import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { bpeDecoder, embedRows, encoderCalls, HIDDEN, logMel, NMEL, rumbleHear, rumbleMaxTokens, WIN_FRAMES } from '../web/rumbleasr.js';

// Rumble-2-Flash's pipeline in the browser (0.4.10 V6, web/rumbleasr.js): the pure parts, in Node. The ONNX graphs run
// in test/rumble-webgpu-browser.test.ts (headless Chromium on a real GPU, the model from a local folder).

const fx = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'rumble-detok.json'), 'utf8'));

test('the detokeniser: token ids → the same text as Hugging Face tokenizers (decode, skip_special_tokens) on real clips', () => {
  const decode = bpeDecoder(fx.tokenizer);
  assert.ok(fx.clips.length >= 40);
  for (const c of fx.clips) assert.equal(decode(c.tokens), c.text, c.id);
  // Digits, commas, apostrophes come through as they are.
  assert.ok(fx.clips.some((c: { text: string }) => /\d,\d{3}/.test(c.text)));
});

test('the detokeniser: special tokens are dropped, a character split over two tokens is joined, unknown ids skipped', () => {
  const decode = bpeDecoder(fx.tokenizer);
  const id = (s: string) => fx.tokenizer.model.vocab[s];
  const special = (s: string) => fx.tokenizer.added_tokens.find((a: { content: string }) => a.content === s).id;
  // "₹" is three UTF-8 bytes, here over two tokens ("Ġâ" + "Ĥ¹").
  assert.equal(decode([id('Ġâ'), id('Ĥ¹')]), '₹');
  assert.equal(decode([special('<|im_start|>'), id('Ġâ'), id('Ĥ¹'), special('<|im_end|>')]), '₹');
  assert.equal(decode([special('<asr_text>'), special('<non_speech>')]), '', '<non_speech> is not text');
  assert.equal(decode([99999999]), '');
  // A cut UTF-8 sequence becomes U+FFFD, as tokenizers does, rather than throwing.
  assert.equal(decode([id('Ġâ')]), '�');
});

// The log-mel and the encoder windows are the V6 job's rumble.js, which matched the Transformers processor (max |Δ| ≤
// 7e-6) and Python ONNX Runtime token for token. These values are that reference's output on the same signal.
const melFilters = (() => {
  // The real filters are in the model folder (mel_filters.json, 135 KB); a stand-in bank keeps this test self-contained:
  // triangles over the 201 bins, the same shape as Slaney's.
  const f = new Float32Array(201 * NMEL);
  for (let m = 0; m < NMEL; m++) {
    const c = 1 + (m * 199) / (NMEL - 1);
    for (let b = 0; b < 201; b++) f[b * NMEL + m] = Math.max(0, 1 - Math.abs(b - c) / 2);
  }
  return f;
})();
const tone = (n: number) => Float32Array.from({ length: n }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 440 * i) / 16000) + 0.1 * Math.sin((2 * Math.PI * 1234 * i) / 16000) * Math.sin(i / 3000));

test('log-mel: 128 mels a 10 ms frame, a tone peaks in its own band, the floor 8 below the peak, short audio padded to 0.5 s', () => {
  const { mel, F } = logMel(tone(16000 * 3 + 123), melFilters);
  assert.equal(F, 300);
  assert.equal(mel.length, NMEL * F);
  const at = (m: number, f: number) => mel[m * F + f]!;
  // 440 Hz is bin 11 of 201 (40 Hz a bin): the band whose centre is nearest is the loudest.
  const band = Math.round(((11 - 1) * (NMEL - 1)) / 199);
  let best = 0;
  for (let m = 0; m < NMEL; m++) if (at(m, 150) > at(best, 150)) best = m;
  assert.ok(Math.abs(best - band) <= 1, `peak band ${best}, expected ~${band}`);
  const max = Math.max(...mel);
  const min = Math.min(...mel);
  assert.ok(Math.abs(max - min - 2) < 1e-6, 'clamped to 8 (log10) below the peak: (8)/4 = 2 apart');
  assert.equal(logMel(new Float32Array(1600), melFilters).F, 50, 'under 0.5 s: padded to 8000 samples');
});

test('log-mel with the model’s own filters equals the V6 reference (when the model folder is here)', { skip: !process.env.KRIYA_RUMBLE_DIR && 'set KRIYA_RUMBLE_DIR to the model folder' }, () => {
  const mf = new Float32Array(JSON.parse(fs.readFileSync(path.join(process.env.KRIYA_RUMBLE_DIR!, 'mel_filters.json'), 'utf8')).data);
  const { mel, F } = logMel(tone(16000 * 3 + 123), mf);
  assert.equal(F, 300);
  // rumble.js (V6) on the same signal and filters.
  for (const [i, v] of [[0, 0.7965959906578064], [1000, -0.6255688071250916], [5000, 1.233582615852356], [38399, -0.6255688071250916]] as const) assert.ok(Math.abs(mel[i]! - v) < 1e-6, `mel[${i}]`);
});

test('encoder windows: full 8 s windows in one batch, the tail cut to the 1 s chunks it needs, padded tokens marked', () => {
  const calls = (F: number) => encoderCalls(new Float32Array(NMEL * F), F).map((c) => [c.W, c.fr, c.nt, c.valid.reduce((a: number, b: number) => a + b, 0)]);
  assert.deepEqual(calls(100), [[1, 100, 13, 13]]);
  assert.deepEqual(calls(WIN_FRAMES), [[1, 800, 104, 104]]);
  assert.deepEqual(calls(2000), [[2, 800, 104, 208], [1, 400, 52, 52]]);
  assert.deepEqual(calls(1650), [[2, 800, 104, 208], [1, 100, 13, 7]]); // 50 frames into the last second: 7 tokens
  // The mel lands where the window says: frame 805 of mel 3 is frame 5 of the second window.
  const F = 1650;
  const mel = new Float32Array(NMEL * F);
  mel[3 * F + 805] = 7;
  const [batch] = encoderCalls(mel, F);
  assert.equal(batch!.mw[(1 * NMEL + 3) * 800 + 5], 7);
});

test('the int8 embedding rows: int8 × the row’s scale', () => {
  const E8 = new Int8Array(3 * HIDDEN).map((_, i) => (i % 7) - 3);
  const ES = Float32Array.from([0.5, 2, 0.25]);
  const out = embedRows(E8, ES, [2, 1], new Float32Array(2 * HIDDEN));
  assert.equal(out[0], E8[2 * HIDDEN]! * 0.25);
  assert.equal(out[HIDDEN + 5], E8[HIDDEN + 5]! * 2);
});

test('the token budget: generous for speech (~3 a second), a stop for a loop; never past 448', () => {
  assert.equal(rumbleMaxTokens(16000 * 10), 80);
  assert.equal(rumbleMaxTokens(16000), 26);
  assert.equal(rumbleMaxTokens(16000 * 120), 448);
});

test('rumbleHear: greedy decode with the K/V cache handed back each step, every run through the queue, stops at EOS', async () => {
  // A stand-in ONNX Runtime: the encoder gives one row per valid token; the decoder says 5, 6, then EOS.
  class Tensor {
    type: string;
    data: Float32Array;
    dims: number[];
    constructor(type: string, data: Float32Array, dims: number[]) {
      this.type = type;
      this.data = data;
      this.dims = dims;
    }
    async getData() {
      return this.data;
    }
    disposed = false;
    dispose() {
      this.disposed = true;
    }
  }
  const ort = { Tensor };
  const pc = { prefix: [1, 2], suffix_en: [3], eos: [9], layers: 2, kv_heads: 8, head_dim: 128 };
  const say = [5, 6, 9];
  const feedsSeen: Record<string, unknown>[] = [];
  const outs: Record<string, Tensor>[] = [];
  const enc = { run: async (f: { valid: Tensor }) => ({ emb: new Tensor('float32', new Float32Array(f.valid.data.length * HIDDEN), [1]) }) };
  const dec = {
    run: async (feeds: Record<string, unknown>, fetches: string[]) => {
      feedsSeen.push(feeds);
      const o: Record<string, Tensor> = { next_token: new Tensor('int64', Float32Array.from([say[feedsSeen.length - 1]!]), [1]) };
      for (const n of fetches.slice(1)) o[n] = new Tensor('float32', new Float32Array(1), [1]);
      outs.push(o);
      return o;
    },
  };
  let queued = 0;
  const run = <T>(fn: () => T) => (queued++, fn());
  const M = { ort, enc, dec, pc, E8: new Int8Array(10 * HIDDEN), ES: new Float32Array(10), melFilters, decode: (ids: number[]) => ids.join(' ') };
  const r = await rumbleHear(M, tone(16000), { run });
  assert.equal(r.text, '5 6');
  assert.deepEqual(r.tokens, [5, 6]);
  assert.equal(queued, 1 + 3, 'one encoder call (1 s) and three decoder steps, each through the queue');
  // Prefill: the prompt + 13 audio rows + the suffix; empty past K/V. Then one row a step, the last step's present K/V as past.
  assert.deepEqual((feedsSeen[0]!.inputs_embeds as Tensor).dims, [1, 2 + 13 + 1, HIDDEN]);
  assert.deepEqual((feedsSeen[0]!.past_key_0 as Tensor).dims, [1, 8, 0, 128]);
  assert.deepEqual((feedsSeen[1]!.inputs_embeds as Tensor).dims, [1, 1, HIDDEN]);
  assert.equal(feedsSeen[1]!.past_value_1, outs[0]!.present_value_1);
  // Every GPU-side K/V is let go of (the steps' as they are replaced, the last one at the end).
  for (const o of outs) for (const [n, t] of Object.entries(o)) if (n.startsWith('present')) assert.ok(t.disposed, n);
});
