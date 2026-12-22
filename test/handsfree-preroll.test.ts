import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-ignore plain JS module shared with the browser
import { PREROLL_S, prerollChunks } from '../web/voice.js';

// HANDSFREE-PREROLL1 (0.5.8): the hands-free pre-roll is a second, read from the listener's ring by sample position.
// The browser test (test/handsfree-preroll-browser.test.ts) checks it reaches the WAV and the compressed upload.

test('the pre-roll is 1.0 s (was 0.6 s)', () => {
  assert.equal(PREROLL_S, 1.0);
});

test('prerollChunks: from PREROLL_S before the VAD fired up to the newest chunk, cut mid-chunk', () => {
  const rate = 1000;
  // 30 chunks of 100 samples: sample values = their position in the stream (the ring ends at 3000).
  const ring = Array.from({ length: 30 }, (_, k) => Float32Array.from({ length: 100 }, (_, i) => k * 100 + i));
  const out = prerollChunks(2250, ring, 3000, rate); // the VAD fired at 2250: from 1250 on
  const flat = out.flatMap((c: Float32Array) => [...c]);
  assert.equal(flat[0], 1250);
  assert.equal(flat.at(-1), 2999);
  assert.equal(flat.length, 1750, 'the second before the trigger, and everything since (the take setting up)');
  for (let i = 1; i < flat.length; i++) assert.equal(flat[i], flat[i - 1] + 1, 'no gap, no repeat');
});

test('prerollChunks: a ring shorter than the pre-roll gives all of it; an empty ring nothing', () => {
  const ring = [new Float32Array(50).fill(1), new Float32Array(50).fill(2)];
  assert.equal(prerollChunks(100, ring, 100, 1000).reduce((n: number, c: Float32Array) => n + c.length, 0), 100);
  assert.deepEqual(prerollChunks(100, [], 0, 1000), []);
});
