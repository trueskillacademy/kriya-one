import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import * as lib from '../web/browservoicelib.js';

// Kriya One 0.4.10, G1: the GPU tier (none / weak / mid / strong) from more than one GFLOP/s number (web/browservoicelib.js
// gpuTier), on recorded adapter profiles (test/fixtures/gpu-profiles.json: the desk's Intel UHD, NVIDIA GB10 and the
// SwiftShader fallback measured in Chromium; Apple M4 and a Radeon 780M estimated), and what speech-to-text it
// recommends. Before 0.4.10 the desk passed the one-number self-test (≥ 100 GFLOP/s) and was offered models it could
// not carry.

type Profile = { deviceMemory: number; gpu: Record<string, unknown>; gflops: number; sustained: any };
const P: Record<string, Profile> = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'gpu-profiles.json'), 'utf8'));
const { gpuTier, fitsHere, recommendAsr, GPU_TIERS, GPU_SELFTEST_GFLOPS } = lib;
const tierOf = (p: Profile, o: Record<string, unknown> = {}) => gpuTier({ gpu: p.gpu, gflops: p.gflops, sustained: p.sustained, deviceMemory: p.deviceMemory, ...o });
const asrOf = (p: Profile, o: Record<string, unknown> = {}) => recommendAsr({ gpu: p.gpu, gflops: p.gflops, sustained: p.sustained, deviceMemory: p.deviceMemory, ...o });

test('gpuTier: the four tiers, in order', () => {
  assert.equal(typeof gpuTier, 'function', 'gpuTier is exported');
  assert.deepEqual(GPU_TIERS, ['none', 'weak', 'mid', 'strong']);
});

test('the desk (i3-1215U, Intel UHD, ~10 GB): weak, "integrated Intel graphics — light models only", Moonshine base', () => {
  for (const k of ['intel-uhd-i3-1215u', 'intel-uhd-i3-1215u-dev']) {
    const t = tierOf(P[k]!);
    assert.equal(t.tier, 'weak', k);
    assert.equal(t.kind, 'integrated');
    assert.equal(t.line, 'This computer: integrated Intel graphics — light models only');
    assert.equal(t.checked, 'sustained');
    assert.ok(t.reasons.length >= 1);
    assert.equal(asrOf(P[k]!).id, 'moonshine-base', k);
  }
  // The founder's case: the quick self-test said ≥ 100 GFLOP/s (as it did in the founder's Chrome), before any sustained check:
  // 0.4.9 recommended Parakeet 110M on that alone.
  const quick = { gpu: P['intel-uhd-i3-1215u']!.gpu, gflops: GPU_SELFTEST_GFLOPS + 10, deviceMemory: 8 };
  assert.equal(gpuTier(quick).tier, 'weak');
  assert.equal(gpuTier(quick).checked, 'quick');
  assert.equal(recommendAsr(quick).id, 'moonshine-base');
  assert.match(recommendAsr(quick).why, /light/);
  // Even a fast-looking result on that old integrated Intel stays weak unless the user says 16 GB+ and it ran smoothly.
  const fast = { ...P['intel-uhd-i3-1215u']!.sustained, gflops: 400, first: 400, last: 400 };
  assert.equal(tierOf(P['intel-uhd-i3-1215u']!, { sustained: fast }).tier, 'weak');
  assert.equal(tierOf(P['intel-uhd-i3-1215u']!, { sustained: fast, ramGb: 16 }).tier, 'mid');
  assert.equal(tierOf(P['intel-uhd-i3-1215u']!, { ramGb: 16 }).tier, 'weak', 'at 98 GFLOP/s: weak whatever the RAM');
  // No heavy model fits.
  assert.equal(fitsHere(tierOf(P['intel-uhd-i3-1215u']!), { minTier: 'strong' }).ok, false);
  assert.deepEqual(tierOf(P['intel-uhd-i3-1215u']!).offers, []);
});

test('NVIDIA GB10: strong; Parakeet 110M by default, Rumble-2-Flash offered (opt-in), heavy models fit', () => {
  const t = tierOf(P['nvidia-gb10']!);
  assert.equal(t.tier, 'strong');
  assert.match(t.line, /^This computer: NVIDIA graphics — /);
  assert.deepEqual(t.offers, ['rumble-2-flash']);
  assert.equal(t.f16, false, 'no shader-f16 there: the Rumble worker picks a dtype from this');
  assert.equal(fitsHere(t, { minTier: 'strong' }).ok, true);
  const r = asrOf(P['nvidia-gb10']!);
  assert.equal(r.id, 'parakeet-110m', 'the heavy model is never the default');
  assert.equal(r.tier.tier, 'strong');
  // Only the quick self-test (a page that hasn't run the sustained check): strong already on a GPU this fast.
  assert.equal(gpuTier({ gpu: P['nvidia-gb10']!.gpu, gflops: 2355, deviceMemory: 32 }).tier, 'strong');
});

test('Apple M4 (16 GB): strong; Fluid Speech Mini stays the Mac default; strong needs 16 GB known on shared memory', () => {
  const t = tierOf(P['apple-m4']!);
  assert.equal(t.tier, 'strong');
  assert.equal(t.kind, 'unified');
  assert.match(t.line, /Apple silicon graphics/);
  assert.equal(asrOf(P['apple-m4']!, { mac: true }).id, 'fluid-speech-mini');
  // An 8 GB Mac (deviceMemory says 8): mid, and the reason says to tell Settings the RAM.
  const m8 = tierOf(P['apple-m4']!, { deviceMemory: 8 });
  assert.equal(m8.tier, 'mid');
  assert.ok(m8.reasons.some((x: string) => /RAM|memory/.test(x)));
  assert.equal(tierOf(P['apple-m4']!, { deviceMemory: 8, ramGb: 16 }).tier, 'strong');
  assert.equal(tierOf(P['apple-m4']!, { ramGb: 8 }).tier, 'mid');
  // Nothing measured yet on a Mac: mid (as 0.4.9: Fluid Speech Mini without the self-test).
  assert.equal(gpuTier({ gpu: P['apple-m4']!.gpu }).tier, 'mid');
  assert.equal(recommendAsr({ gpu: P['apple-m4']!.gpu, mac: true }).id, 'fluid-speech-mini');
});

test('software / fallback adapter (SwiftShader): none, Moonshine base on the CPU', () => {
  const t = tierOf(P.swiftshader!);
  assert.equal(t.tier, 'none');
  assert.equal(t.kind, 'software');
  assert.match(t.line, /^This computer: no GPU for WebGPU here \(software rendering\) — /);
  assert.equal(asrOf(P.swiftshader!).id, 'moonshine-base');
  // isFallbackAdapter alone is enough (a fallback adapter with a vendor string that doesn't say so).
  assert.equal(gpuTier({ gpu: { vendor: 'x', architecture: 'y', isFallbackAdapter: true }, gflops: 50 }).tier, 'none');
  assert.equal(gpuTier({ gpu: null }).tier, 'none');
  assert.match(gpuTier({ gpu: null }).line, /no WebGPU in this browser/);
  assert.equal(fitsHere(gpuTier({ gpu: null }), { minTier: 'weak' }).ok, false);
});

test('Radeon 780M (integrated, 32 GB): mid, Parakeet 110M; integrated graphics never reaches strong', () => {
  const t = tierOf(P['amd-780m']!, { ramGb: 32 });
  assert.equal(t.tier, 'mid');
  assert.equal(asrOf(P['amd-780m']!, { ramGb: 32 }).id, 'parakeet-110m');
  assert.deepEqual(t.offers, []);
  assert.equal(tierOf(P['amd-780m']!, { ramGb: 32, sustained: { ...P['amd-780m']!.sustained, gflops: 3000, first: 3000, last: 3000 } }).tier, 'mid');
});

test('the sustained check decides: page jank or throttling under load lowers the tier; so does slow throughput', () => {
  const gb = P['nvidia-gb10']!;
  const s = gb.sustained;
  // Frames stall while the GPU is busy (other pages would stutter): weak, whatever the GFLOP/s.
  assert.equal(tierOf(gb, { sustained: { ...s, load: { frames: 60, p95: 120, longShare: 0.4, max: 300 } } }).tier, 'weak');
  // Some stutter: at most mid.
  assert.equal(tierOf(gb, { sustained: { ...s, load: { frames: 150, p95: 40, longShare: 0.06, max: 60 } } }).tier, 'mid');
  // A page that was already slow before the load isn't held against the GPU.
  assert.equal(tierOf(gb, { sustained: { ...s, base: { frames: 15, p95: 60, longShare: 0.3, max: 70 }, load: { frames: 90, p95: 62, longShare: 0.3, max: 75 } } }).tier, 'strong');
  // Throttling: the last third under 60 % of the first.
  assert.equal(tierOf(gb, { sustained: { ...s, first: 2000, last: 900 } }).tier, 'mid');
  // Throughput classes.
  const at = (g: number) => tierOf(gb, { sustained: { ...s, gflops: g, first: g, last: g } }).tier;
  assert.equal(at(150), 'weak');
  assert.equal(at(500), 'mid');
  assert.equal(at(1200), 'strong');
  // Little RAM: weak.
  assert.equal(tierOf(gb, { ramGb: 4 }).tier, 'weak');
  // Small buffers can't hold a big model: not strong.
  assert.equal(tierOf(gb, { gpu: { ...gb.gpu, maxBufferSize: 2 ** 28, maxStorageBufferBindingSize: 2 ** 27 } }).tier, 'mid');
});

test('real takes count: Parakeet 110M slow or broken here lowers the tier to weak', () => {
  assert.equal(tierOf(P['nvidia-gb10']!, { measured: { 'parakeet-110m': 0.9 } }).tier, 'weak');
  assert.equal(tierOf(P['nvidia-gb10']!, { failed: { 'parakeet-110m': { at: 1 } } }).tier, 'weak');
  assert.equal(tierOf(P['nvidia-gb10']!, { measured: { 'parakeet-110m': 0.1 } }).tier, 'strong');
});

test('fitsHere: the capability check another model (Rumble-2-Flash) asks', () => {
  const strong = tierOf(P['nvidia-gb10']!);
  const mid = tierOf(P['amd-780m']!, { ramGb: 32 });
  assert.deepEqual(fitsHere(mid, { minTier: 'mid' }), { ok: true, why: '' });
  const no = fitsHere(mid, { minTier: 'strong' });
  assert.equal(no.ok, false);
  assert.match(no.why, /graphics/);
  assert.equal(fitsHere(strong, { minTier: 'strong', f16: true }).ok, false, 'needs shader-f16, the GB10 has none in Chromium');
});
