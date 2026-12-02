// The live view's sound, without a browser: the wire format (app/audio-wire.js) and the jitter buffer
// (app/audio-worklet.js) fed a 440 Hz tone in 20 ms packets over a simulated network.
//   node tools/web-browser/test/audio-buffer-test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AUDIO, HEAD, PING, STATE, WireReader, pack, packAudio, unpackAudio } from '../app/audio-wire.js';
import { JitterBuffer } from '../app/audio-worklet.js';

test('wire: messages survive any split, audio batches keep their numbers and packets', () => {
  const pk = [Uint8Array.of(1, 2, 3), new Uint8Array(300).fill(7), Uint8Array.of()];
  const bytes = Buffer.concat([pack(HEAD, Uint8Array.of(9, 9)), packAudio(42, pk), pack(PING), pack(STATE, new TextEncoder().encode('{"error":"x"}'))]);
  for (const size of [1, 3, 7, 64, bytes.length]) {
    const w = new WireReader(), got = [];
    for (let o = 0; o < bytes.length; o += size) got.push(...w.push(new Uint8Array(bytes.subarray(o, o + size))));
    assert.deepEqual(got.map((m) => m.type), [HEAD, AUDIO, PING, STATE], `split ${size}`);
    const a = unpackAudio(got[1].payload);
    assert.equal(a.seq, 42);
    assert.deepEqual(a.packets.map((p) => [...p]), pk.map((p) => [...p]));
  }
});

// A simulated network: 20 ms packets of a 440 Hz tone sent on time, delivered after delay(i) ms (in order, as TCP),
// played in 128-sample quanta at 48 kHz. Returns the buffer's stats, the clicks heard and the max buffer.
function run(seconds, delay) {
  const R = 48000, jb = new JitterBuffer(R);
  const per = 960, quantum = 128, pkts = Math.round((seconds * 1000) / 20);
  const arrive = [];
  let last = 0;
  for (let i = 0; i < pkts; i++) arrive.push((last = Math.max(last, i * 20 + delay(i))));
  let next = 0, t = 0, prev = 0, clicks = 0, maxBuf = 0;
  const L = new Float32Array(quantum), Rr = new Float32Array(quantum);
  while (t < seconds * 1000) { // until the last packet is due (the stream goes on)
    while (next < pkts && arrive[next] <= t) {
      const x = new Float32Array(per);
      for (let k = 0; k < per; k++) x[k] = 0.4 * Math.sin((2 * Math.PI * 440 * (next * per + k)) / R);
      jb.push(x, x);
      next++;
    }
    jb.process(L, Rr);
    for (let k = 0; k < quantum; k++) { if (Math.abs(L[k] - prev) > 0.12) clicks++; prev = L[k]; }
    maxBuf = Math.max(maxBuf, jb.bufferMs);
    t += (quantum / R) * 1000;
  }
  return { ...jb.snapshot(), clicks, maxBuf };
}
const rnd = (seed) => () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);

test('jitter buffer: no underrun and no click with 0–150 ms of random delay', () => {
  const r = rnd(7);
  const s = run(30, () => r() * 150);
  assert.equal(s.underruns, 0, JSON.stringify(s));
  assert.equal(s.clicks, 0, JSON.stringify(s));
  assert.equal(s.targetMs, 200);
});

test('jitter buffer: a 300 ms stall is one underrun, faded (no click), and the target grows', () => {
  const r = rnd(11);
  const s = run(20, (i) => r() * 150 + (i * 20 >= 8000 && i * 20 < 8300 ? 8300 - i * 20 : 0));
  assert.equal(s.underruns, 1, JSON.stringify(s));
  assert.equal(s.clicks, 0, JSON.stringify(s));
  assert.ok(s.gapMs > 0 && s.gapMs < 300, `gap ${s.gapMs} ms`);
  assert.equal(s.targetMs, 280);
});

test('jitter buffer: grows to at most 500 ms, then shrinks back when steady; a burst is trimmed', () => {
  const jb = new JitterBuffer(48000);
  const L = new Float32Array(128), R = new Float32Array(128);
  for (let k = 0; k < 6; k++) { // six underruns: 200 + 6×80 > 500
    jb.push(new Float32Array(48000).fill(0.1));
    for (let q = 0; q < 400; q++) jb.process(L, R);
  }
  assert.equal(jb.targetMs, 500);
  assert.equal(jb.stats.underruns, 6);
  // A burst (1 s queued), then 45 s steady (as much arrives as plays): the excess is trimmed, and the target shrinks
  // by 20 ms every 10 s once 30 s passed without an underrun.
  jb.push(new Float32Array(48000).fill(0.1));
  for (let q = 0; q < (45 * 48000) / 128; q++) { jb.push(new Float32Array(128).fill(0.1)); jb.process(L, R); }
  assert.ok(jb.targetMs < 500 && jb.targetMs >= 440, `target ${jb.targetMs}`);
  assert.ok(jb.stats.trims > 0, 'the extra second queued was trimmed');
  assert.ok(jb.bufferMs < jb.targetMs + 250, `buffer ${jb.bufferMs}`);
});
