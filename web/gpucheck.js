// The GPU check (Kriya One 0.4.10, G1): what this browser's WebGPU adapter says about itself (adapterProfile), and a
// few seconds of sustained GPU load that measures its throughput and how much the page stutters meanwhile
// (sustainedCheck). browservoicelib.js gpuTier turns both into none / weak / mid / strong; web/browservoice.js
// gpuTierHere runs them (once per GPU and browser version) for Settings → Voice and the setup's Voice step.

import { gpuAdapter } from './browservoicelib.js';

/**
 * What the adapter says (no device needed): vendor and architecture (every Chromium), description and type
 * ('integrated GPU', 'discrete GPU', 'CPU': only with developer features on, so never relied on), whether it is the
 * fallback (software) adapter, shader-f16, and the limits a big model needs.
 */
export function adapterProfile(a) {
  if (!a) return null;
  const i = a.info ?? {};
  const l = a.limits ?? {};
  const has = (f) => !!a.features?.has?.(f);
  return {
    vendor: String(i.vendor ?? ''),
    architecture: String(i.architecture ?? ''),
    description: String(i.description ?? ''),
    type: String(i.type ?? ''),
    isFallbackAdapter: !!(i.isFallbackAdapter ?? a.isFallbackAdapter),
    f16: has('shader-f16'),
    subgroups: has('subgroups'),
    maxBufferSize: Number(l.maxBufferSize ?? 0),
    maxStorageBufferBindingSize: Number(l.maxStorageBufferBindingSize ?? 0),
    maxComputeWorkgroupStorageSize: Number(l.maxComputeWorkgroupStorageSize ?? 0),
    maxComputeInvocationsPerWorkgroup: Number(l.maxComputeInvocationsPerWorkgroup ?? 0),
  };
}

/** The tiled f32 matrix multiply (n²) of the GPU self-test, as WGSL. */
export const matmulWgsl = (n) => `@group(0) @binding(0) var<storage, read> A: array<f32>;
@group(0) @binding(1) var<storage, read> B: array<f32>;
@group(0) @binding(2) var<storage, read_write> C: array<f32>;
const N = ${n}u;
var<workgroup> ta: array<f32, 256>;
var<workgroup> tb: array<f32, 256>;
@compute @workgroup_size(16, 16) fn main(@builtin(global_invocation_id) g: vec3u, @builtin(local_invocation_id) l: vec3u) {
  var s = 0.0;
  for (var k = 0u; k < N; k += 16u) {
    ta[l.y * 16u + l.x] = A[g.y * N + k + l.x];
    tb[l.y * 16u + l.x] = B[(k + l.y) * N + g.x];
    workgroupBarrier();
    for (var j = 0u; j < 16u; j++) { s += ta[l.y * 16u + j] * tb[j * 16u + l.x]; }
    workgroupBarrier();
  }
  C[g.y * N + g.x] = s;
}`;

/** A matmul on a device: run(times) → ms for that many n² multiplies submitted at once. */
export function matmulRunner(dev, n = 1024) {
  const pipe = dev.createComputePipeline({ layout: 'auto', compute: { module: dev.createShaderModule({ code: matmulWgsl(n) }), entryPoint: 'main' } });
  const buf = () => dev.createBuffer({ size: n * n * 4, usage: GPUBufferUsage.STORAGE });
  const bind = dev.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [buf(), buf(), buf()].map((buffer, binding) => ({ binding, resource: { buffer } })) });
  const submit = (times) => {
    const enc = dev.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(pipe);
    pass.setBindGroup(0, bind);
    for (let i = 0; i < times; i++) pass.dispatchWorkgroups(n / 16, n / 16);
    pass.end();
    dev.queue.submit([enc.finish()]);
    return dev.queue.onSubmittedWorkDone();
  };
  const run = async (times) => {
    const t = performance.now();
    await submit(times);
    return performance.now() - t;
  };
  return { submit, run, flops: (times) => 2 * n ** 3 * times };
}

/** Frame intervals (ms) while it runs: stop() → the list. Nothing when the page is hidden (no frames then). */
function frameRecorder(raf = globalThis.requestAnimationFrame) {
  const gaps = [];
  let last = null;
  let on = !!raf;
  const tick = (t) => {
    if (!on) return;
    if (last !== null) gaps.push(t - last);
    last = t;
    raf(tick);
  };
  if (on) raf(tick);
  return () => ((on = false), gaps);
}

const pct = (xs, p) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};
const round = (x, d = 1) => (x === null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);

/**
 * Frame statistics from intervals (ms): p95, the share of frames longer than LONG_FRAME_MS, the longest, how many.
 */
export const LONG_FRAME_MS = 50;
export function frameStats(gaps) {
  if (!gaps?.length) return { frames: 0, p95: null, longShare: null, max: null };
  return { frames: gaps.length, p95: round(pct(gaps, 0.95)), longShare: round(gaps.filter((g) => g > LONG_FRAME_MS).length / gaps.length, 3), max: round(Math.max(...gaps)) };
}

/**
 * Sustained load (0.4.10): about ms of back-to-back matmul batches (each ~batchMs, two in flight, the way a model's
 * run keeps the GPU busy), after baseMs of quiet to see how the page runs without it. Returns {gflops (the whole run),
 * first, last (the first and last thirds: a GPU that throttles falls off), batches, ms, base: frameStats before,
 * load: frameStats during}, or null when no device could be made. A GPU so slow that one batch takes over 1.5 s
 * stops early (it has said enough). gpu: navigator.gpu (an adapter makes one device only, so it asks for its own).
 */
export async function sustainedCheck(gpu = globalThis.navigator?.gpu, { ms = 3000, baseMs = 500, batchMs = 50, n = 1024, raf = globalThis.requestAnimationFrame } = {}) {
  const adapter = await gpuAdapter(gpu).catch(() => null);
  const dev = adapter ? await adapter.requestDevice().catch(() => null) : null;
  if (!dev) return null;
  try {
    const mm = matmulRunner(dev, n);
    let stop = frameRecorder(raf);
    await new Promise((r) => setTimeout(r, baseMs));
    const base = frameStats(stop());
    const one = await mm.run(1); // compiles; a very slow GPU says so here
    const times = Math.max(1, Math.min(256, Math.round(batchMs / Math.max(one, 0.2))));
    stop = frameRecorder(raf);
    const done = [];
    const t0 = performance.now();
    let pending = mm.submit(times);
    let prev = t0;
    for (;;) {
      const now = performance.now();
      const next = now - t0 < ms ? mm.submit(times) : null;
      await pending;
      const t = performance.now();
      done.push(t - prev);
      prev = t;
      if (!next) break;
      pending = next;
      if (done.at(-1) > 1500) {
        await next;
        done.push(performance.now() - prev);
        break;
      }
    }
    const load = frameStats(stop());
    const total = done.reduce((a, x) => a + x, 0);
    const g = (xs) => round(xs.length ? (mm.flops(times) * xs.length) / (xs.reduce((a, x) => a + x, 0) / 1000) / 1e9 : null, 0);
    const third = Math.max(1, Math.floor(done.length / 3));
    return { gflops: g(done), first: g(done.slice(0, third)), last: g(done.slice(-third)), batches: done.length, batchMs: round(total / done.length), ms: Math.round(total), base, load };
  } finally {
    dev.destroy();
  }
}
