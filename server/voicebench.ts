import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BenchOutput } from './voicedaemon/bench.ts';
import { onnxNodeModulesDir } from './voiceengineinstall.ts';
import { ortBinDir, probeHardware, type HardwareInfo, type OrtProvider } from './voicehw.ts';
import { daemonThreads, selectVoiceModels, type BenchResult, type VoiceSelection } from './voiceselect.ts';
import { readyVcRuntime } from './winvcruntime.ts';

// NAT-VOX2: the voice micro-benchmark, from the main server's side. It runs server/voicedaemon/bench.ts as a child
// process (never in the server, never in the voice daemon) with a hard time limit, keeps the result in
// <home>/.one/voice-bench.json and hands server/voiceselect.ts the hardware and the result. It runs once during voice
// setup (before any model is downloaded, so 'auto' downloads the measured choice), once for an install that has the
// engine but no result yet, and when the user asks (Settings → Voice → How voice runs here → "Re-test this computer").
// It never starts while voice is in use (VOX1's lease: a turn or the setup holds the voice host), never with less than
// MIN_FREE_GB free, and KRIYA_VOICE_BENCH=0 turns it off.

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const BENCH_ENTRY = path.join(HERE, 'voicedaemon', 'bench.ts');
/** The test's own budget (bench.ts stops measuring after it) and the hard limit on the whole child (start included). */
export const BENCH_BUDGET_MS = 6000;
export const BENCH_KILL_MS = 10_000;
/** Memory the test may add on top of its start (bench.ts stops when it goes over). */
export const BENCH_MAX_RSS_MB = 200;
export const MIN_FREE_GB = 0.5;

export interface BenchRunArgs {
  providers: OrtProvider[];
  threads: number;
  budgetMs: number;
  maxRssMb: number;
}

export type BenchSpawner = (args: BenchRunArgs, engineRoot: string) => Promise<BenchOutput>;

/** Run bench.ts in a child process; its one JSON line, or an error result (killed, crashed, no output). */
export const spawnBench: BenchSpawner = (args, engineRoot) =>
  new Promise((resolve) => {
    const t0 = Date.now();
    const nm = onnxNodeModulesDir(engineRoot);
    readyVcRuntime(nm); // (a throw here rejects: the test is then skipped with its message)
    const child = spawn(process.execPath, [BENCH_ENTRY], {
      env: {
        ...process.env,
        ...(process.platform === 'linux' && !process.env.MALLOC_ARENA_MAX ? { MALLOC_ARENA_MAX: '2' } : {}),
        NODE_PATH: nm,
        KRIYA_VOICE_ENGINE_DIR: engineRoot,
        KRIYA_VOICE_BENCH_ARGS: JSON.stringify(args),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
    const fail = (error: string): BenchOutput => ({ ok: false, providers: {}, threads: args.threads, baseRssMb: 0, peakRssMb: 0, ms: Date.now() - t0, error });
    const kill = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {}
      resolve(fail(`the test ran over ${BENCH_KILL_MS / 1000} s and was stopped`));
    }, BENCH_KILL_MS);
    kill.unref();
    child.on('error', (e) => {
      clearTimeout(kill);
      resolve(fail(e.message));
    });
    child.on('close', (code) => {
      clearTimeout(kill);
      const line = out.trim().split(/\r?\n/).at(-1) ?? '';
      try {
        resolve(JSON.parse(line) as BenchOutput);
      } catch {
        resolve(fail(`the test ended (code ${code}) without a result${err ? `: ${err.trim().split(/\r?\n/).at(-1)}` : ''}`));
      }
    });
  });

interface Stored {
  bench: BenchResult;
  /** The machine it ran on: a result from other hardware (more RAM, another GPU) is not used. */
  machine: string;
}

export interface VoiceBenchmarkOptions {
  stateFile: () => string;
  engineRoot: () => string;
  /** Voice is in use (a turn, or the setup when the call is not the setup's own). */
  busy: () => boolean;
  engineInstalled: () => boolean;
  /** NAT-VOX3: why the native engine is not used on this computer (no AVX, or it crashed): then no test runs either. */
  nativeBlocked?: () => string;
  language?: () => string;
  probe?: () => HardwareInfo;
  spawn?: BenchSpawner;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
}

export interface BenchRunOutcome {
  ok: boolean;
  bench?: BenchResult;
  skipped?: string;
  selection: VoiceSelection;
  changed: boolean;
}

export class VoiceBenchmark {
  private hw: HardwareInfo | null = null;
  private running: Promise<BenchRunOutcome> | null = null;
  private triedOnce = false;
  private lastSkip = '';
  private o: VoiceBenchmarkOptions;
  constructor(o: VoiceBenchmarkOptions) {
    this.o = o;
  }

  private env() {
    return this.o.env ?? process.env;
  }

  /** The probed hardware (once per process; a re-test probes again). */
  hardware(fresh = false): HardwareInfo {
    if (!this.hw || fresh) this.hw = this.o.probe ? this.o.probe() : probeHardware({ ortBinDir: ortBinDir(onnxNodeModulesDir(this.o.engineRoot())), env: this.env() });
    return this.hw;
  }

  private machineKey(hw: HardwareInfo) {
    return `${hw.os}/${hw.arch} ${Math.round(hw.ramGb)} GB ${hw.cpu.model} ${hw.cpu.threads}t ${hw.gpu?.name ?? 'no GPU'} ${hw.providers.join('+')}`;
  }

  /** The last result on this machine, or null. */
  lastBench(): BenchResult | null {
    try {
      const s = JSON.parse(fs.readFileSync(this.o.stateFile(), 'utf8')) as Stored;
      return s?.bench && s.machine === this.machineKey(this.hardware()) ? s.bench : null;
    } catch {
      return null;
    }
  }

  /** What 'auto' runs here now, and why. */
  selection(): VoiceSelection {
    return selectVoiceModels(this.hardware(), this.lastBench(), { language: this.o.language?.() ?? 'en' });
  }

  isRunning() {
    return !!this.running;
  }

  /** Why the last run did not happen ('' when it did). */
  skipReason() {
    return this.lastSkip;
  }

  /** Why a run can't start now, or ''. */
  blocker(opts: { fromSetup?: boolean } = {}): string {
    if (this.env().KRIYA_VOICE_BENCH === '0') return 'the test is turned off (KRIYA_VOICE_BENCH=0)';
    const blocked = this.o.nativeBlocked?.();
    if (blocked) return blocked;
    if (!this.o.engineInstalled()) return 'the voice engine is not installed yet';
    if (!opts.fromSetup && this.o.busy()) return 'voice is in use: try again when it is quiet';
    const free = this.hardware().os === 'darwin' ? null : os.freemem() / 1024 ** 3;
    if (free !== null && free < MIN_FREE_GB && !this.o.probe) return `less than ${MIN_FREE_GB} GB of memory is free`;
    return '';
  }

  /** Run the test (coalesced: a second call while one runs gets the same answer). */
  run(opts: { fromSetup?: boolean } = {}): Promise<BenchRunOutcome> {
    if (this.running) return this.running;
    this.triedOnce = true;
    const before = this.selection();
    const why = this.blocker(opts);
    if (why) {
      this.lastSkip = why;
      return Promise.resolve({ ok: false, skipped: why, selection: before, changed: false });
    }
    const p = (async (): Promise<BenchRunOutcome> => {
      const hw = this.hardware(true);
      const args: BenchRunArgs = { providers: hw.providers, threads: daemonThreads(hw), budgetMs: BENCH_BUDGET_MS, maxRssMb: BENCH_MAX_RSS_MB };
      const out = await (this.o.spawn ?? spawnBench)(args, this.o.engineRoot());
      const bench: BenchResult = { at: (this.o.now?.() ?? new Date()).toISOString(), ...out, threads: args.threads };
      if (bench.ok) {
        try {
          fs.mkdirSync(path.dirname(this.o.stateFile()), { recursive: true });
          fs.writeFileSync(this.o.stateFile(), JSON.stringify({ bench, machine: this.machineKey(hw) } satisfies Stored, null, 2), { mode: 0o600 });
        } catch (e) {
          console.error(`voice test: could not save ${this.o.stateFile()}: ${(e as Error).message}`);
        }
      }
      this.lastSkip = bench.ok ? '' : bench.error || 'the test failed';
      const selection = this.selection();
      const cpu = bench.providers.cpu;
      console.log(`voice test: ${bench.ok ? `CPU ${cpu?.refRtf1 ?? '?'} s per test second (1 thread), ${cpu?.refRtf ?? '?'} (${args.threads}), peak ${bench.peakRssMb} MB, ${bench.ms} ms` : `failed: ${this.lastSkip}`} → ${selection.asr} + ${selection.tts}`);
      return { ok: bench.ok, bench, selection, changed: selection.asr !== before.asr || selection.tts !== before.tts, ...(bench.ok ? {} : { skipped: this.lastSkip }) };
    })().finally(() => {
      this.running = null;
    });
    this.running = p;
    return p;
  }

  /** For an install that has the engine but has never been tested: one run in the background, when voice is quiet. */
  ensureOnce(): void {
    if (this.triedOnce || this.running || this.lastBench() || this.blocker()) return;
    void this.run().catch(() => {});
  }

  /** For Settings: the hardware, the last test, the choice and its why. */
  view() {
    const hw = this.hardware();
    return { hardware: hw, bench: this.lastBench(), selection: this.selection(), running: this.isRunning(), skipped: this.lastSkip || null };
  }
}
