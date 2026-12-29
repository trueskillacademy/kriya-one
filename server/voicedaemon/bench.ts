import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { onnxNodeModulesDir, voiceEngineRoot } from '../voiceengineinstall.ts';
import { benchInput, buildBenchModel, REF_DIM, REF_FLOPS, REF_FRAMES } from './benchmodel.ts';

// NAT-VOX2: the voice micro-benchmark, a process of its own (spawned by server/voicebench.ts, killed if it overruns):
// it never runs inside the main server or the voice daemon, so a slow or crashing provider costs neither. It loads the
// installed ONNX Runtime (the voice engine), runs the fixed reference workload (benchmodel.ts) on each execution
// provider asked for and prints one JSON line:
//   {ok, providers: {cpu: {ok, refRtf, refRtf1, gflops, sessionMs, runs}, dml: {...}}, baseRssMb, peakRssMb, ms}
// refRtf: seconds per reference second at the daemon's thread count; refRtf1: the same on one thread (CPU only: how
// fast one core is, which is what the voice models mostly depend on). Budget: KRIYA_VOICE_BENCH_ARGS.budgetMs in all
// (default 8 s), each measurement ≤ 1.5 s; memory over maxRssMb (default 200 MB above the start) stops it.

export interface BenchArgs {
  providers: string[];
  threads: number;
  budgetMs?: number;
  maxRssMb?: number;
  perRunMs?: number;
}

export interface ProviderBench {
  ok: boolean;
  refRtf?: number;
  refRtf1?: number;
  gflops?: number;
  sessionMs?: number;
  runs?: number;
  error?: string;
}

export interface BenchOutput {
  ok: boolean;
  providers: Record<string, ProviderBench>;
  threads: number;
  baseRssMb: number;
  peakRssMb: number;
  ms: number;
  stopped?: string;
  error?: string;
}

const ORT_EP: Record<string, unknown> = { cpu: 'cpu', dml: 'dml', coreml: 'coreml', cuda: 'cuda' };
const rssMb = () => process.memoryUsage().rss / 2 ** 20;
const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!;

export async function runBench(ort: any, args: BenchArgs): Promise<BenchOutput> {
  const t0 = performance.now();
  const budget = args.budgetMs ?? 8000;
  const perRun = args.perRunMs ?? 1500;
  const maxRss = args.maxRssMb ?? 200;
  const base = rssMb();
  let peak = base;
  let stopped = '';
  const tick = setInterval(() => {
    peak = Math.max(peak, rssMb());
    if (peak - base > maxRss) stopped = `memory over ${maxRss} MB`;
  }, 25);
  tick.unref();
  const model = buildBenchModel();
  const input = benchInput();
  const left = () => budget - (performance.now() - t0);

  /** Median seconds of one run (= the reference RTF), after one warm-up run. */
  const measure = async (ep: string, threads: number): Promise<ProviderBench> => {
    const s0 = performance.now();
    const session = await ort.InferenceSession.create(model, {
      executionProviders: [ORT_EP[ep] ?? ep],
      intraOpNumThreads: threads,
      interOpNumThreads: 1,
      graphOptimizationLevel: 'all',
      enableCpuMemArena: false,
      logSeverityLevel: 3,
    });
    const sessionMs = Math.round(performance.now() - s0);
    try {
      const x = new ort.Tensor('float32', input, [1, REF_FRAMES, REF_DIM]);
      await session.run({ x });
      const times: number[] = [];
      const until = performance.now() + Math.min(perRun, Math.max(0, left()));
      while (times.length < 5 || (performance.now() < until && times.length < 200)) {
        if (stopped) break;
        const t = performance.now();
        await session.run({ x });
        times.push(performance.now() - t);
        if (left() < -2000) break; // far over: stop even short of 5
      }
      if (!times.length) throw new Error(stopped || 'no run finished');
      const sec = median(times) / 1000;
      return { ok: true, refRtf: round4(sec), gflops: Math.round(REF_FLOPS / sec / 1e8) / 10, sessionMs, runs: times.length };
    } finally {
      await session.release?.();
    }
  };

  const out: Record<string, ProviderBench> = {};
  try {
    for (const ep of args.providers) {
      if (stopped || left() <= 0) {
        out[ep] = { ok: false, error: stopped || 'out of time' };
        continue;
      }
      try {
        out[ep] = await measure(ep, args.threads);
        if (ep === 'cpu' && !stopped && left() > 0) {
          const one = args.threads === 1 ? out[ep] : await measure('cpu', 1);
          out[ep]!.refRtf1 = one.refRtf;
        }
      } catch (e) {
        out[ep] = { ok: false, error: String((e as Error).message ?? e).split('\n')[0]!.slice(0, 200) };
      }
    }
  } finally {
    clearInterval(tick);
  }
  peak = Math.max(peak, rssMb());
  return {
    ok: Object.values(out).some((p) => p.ok),
    providers: out,
    threads: args.threads,
    baseRssMb: Math.round(base),
    peakRssMb: Math.round(peak),
    ms: Math.round(performance.now() - t0),
    ...(stopped ? { stopped } : {}),
  };
}

const round4 = (n: number) => Math.round(n * 1e5) / 1e5;

function loadOrt(): any {
  const pkg = path.join(onnxNodeModulesDir(voiceEngineRoot(process.env)), 'onnxruntime-node', 'package.json');
  return createRequire(pkg)('onnxruntime-node');
}

const isMain = () => {
  if (!process.argv[1]) return false;
  try {
    const a = fs.realpathSync(process.argv[1]);
    const b = fs.realpathSync(fileURLToPath(import.meta.url));
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
};

if (isMain()) {
  const t0 = performance.now();
  let args: BenchArgs = { providers: ['cpu'], threads: 2 };
  try {
    args = { ...args, ...JSON.parse(process.env.KRIYA_VOICE_BENCH_ARGS || '{}') };
  } catch {}
  (async () => {
    let r: BenchOutput;
    try {
      r = await runBench(loadOrt(), args);
    } catch (e) {
      r = { ok: false, providers: {}, threads: args.threads, baseRssMb: 0, peakRssMb: Math.round(rssMb()), ms: Math.round(performance.now() - t0), error: (e as Error).message };
    }
    process.stdout.write(`${JSON.stringify(r)}\n`, () => process.exit(0));
  })();
}
