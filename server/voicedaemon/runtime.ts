import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Hardware profile detection, ONNX Runtime Execution Provider selection, serial queue,
// single-model low-RAM eviction (3.5 GB Win10 budget), and 2-tier idle memory release.

export type RamProfileId = 'low' | 'std' | 'high';
export type ExecutionProvider = 'cpu' | 'coreml' | 'dml' | 'cuda';

export interface VoiceProfile {
  id: RamProfileId;
  ramGb: number;
  cpus: number;
  platform: NodeJS.Platform;
  arch: string;
  intraOpNumThreads: number;
  enableCpuMemArena: boolean;
  /** On < 4.5 GiB hosts (e.g. 3.5 GB Win10), evict ASR before loading TTS and vice versa. */
  singleModelOnly: boolean;
  /** Default ASR model when user picks 'auto'. */
  defaultAsr: string;
  /** Default TTS model when user picks 'auto' or on low-RAM hosts. */
  defaultTts: string;
  /** Tier-1 idle timeout (ms): release ONNX sessions (active RSS -> ~45 MB). */
  softIdleMs: number;
  /** Tier-2 idle timeout (ms): exit daemon cleanly (RSS -> 0 MB; transparent respawn on next request). */
  hardIdleMs: number;
}

const GiB = 1024 ** 3;

export function detectProfile(
  env: NodeJS.ProcessEnv = process.env,
  totalMemBytes: number = os.totalmem(),
  cpuCount: number = os.cpus().length || 2,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): VoiceProfile {
  const overrideGb = Number(env.KRIYA_VOICE_RAM_GB);
  const ramGb = Number.isFinite(overrideGb) && overrideGb > 0 ? overrideGb : Math.round((totalMemBytes / GiB) * 10) / 10;
  const cpus = Math.max(1, cpuCount);

  const id: RamProfileId = ramGb < 6 ? 'low' : ramGb < 14 ? 'std' : 'high';
  const singleModelOnly = ramGb < 4.5;
  const intraOpNumThreads = id === 'low' ? Math.min(2, cpus) : id === 'std' ? Math.min(4, cpus) : Math.min(6, cpus);
  const enableCpuMemArena = id !== 'low';

  const defaultAsr =
    id === 'low'
      ? 'moonshine-tiny'
      : platform === 'darwin' && arch === 'arm64'
        ? 'fluid-speech-mini'
        : 'parakeet-110m';
  const defaultTts = id === 'low' ? 'kitten-nano' : 'supertonic-3';

  const envSoft = Number(env.KRIYA_VOICE_SOFT_IDLE_MS);
  const envHard = Number(env.KRIYA_VOICE_HARD_IDLE_MS);
  const envHardMin = Number(env.KRIYA_VOICE_IDLE_EXIT_MIN);

  const softIdleMs = Number.isFinite(envSoft) && envSoft > 0 ? envSoft : 2 * 60_000;
  const hardIdleMs =
    Number.isFinite(envHard) && envHard > 0
      ? envHard
      : Number.isFinite(envHardMin) && envHardMin > 0
        ? envHardMin * 60_000
        : id === 'low'
          ? 2 * 60_000
          : 10 * 60_000;

  return {
    id,
    ramGb,
    cpus,
    platform,
    arch,
    intraOpNumThreads,
    enableCpuMemArena,
    singleModelOnly,
    defaultAsr,
    defaultTts,
    softIdleMs,
    hardIdleMs,
  };
}

/**
 * NAT-VOX2: what 'auto' runs, as the main server chose it (server/voiceselect.ts: hardware + the micro-benchmark),
 * passed in KRIYA_VOICE_AUTO_ASR / KRIYA_VOICE_AUTO_TTS. Only models the daemon knows (known), and never on the
 * low-RAM profile: there the smallest models stay (the 0.5.0 rule), whatever the variables say.
 */
export function withAutoModels(profile: VoiceProfile, env: NodeJS.ProcessEnv, known: { asr: string[]; tts: string[] }): VoiceProfile {
  if (profile.id === 'low') return profile;
  const asr = env.KRIYA_VOICE_AUTO_ASR?.trim();
  const tts = env.KRIYA_VOICE_AUTO_TTS?.trim();
  return {
    ...profile,
    ...(asr && known.asr.includes(asr) ? { defaultAsr: asr } : {}),
    ...(tts && known.tts.includes(tts) ? { defaultTts: tts } : {}),
  };
}

export interface EpSelectOptions {
  /** Force CPU execution provider (e.g. user setting or post-DirectML/CoreML crash fallback). */
  forceCpu?: boolean;
  /** Whether the model weights are int4/q4/q8/int8 quantized (CoreML prefers fp32/fp16; CPU NEON wins on q4/q8). */
  quantized?: boolean;
  env?: NodeJS.ProcessEnv;
}

/** Choose the ONNX Runtime Execution Provider chain for this host profile and model precision. */
export function selectExecutionProviders(profile: VoiceProfile, opts: EpSelectOptions = {}): ExecutionProvider[] {
  const env = opts.env ?? process.env;
  if (opts.forceCpu || env.KRIYA_VOICE_EP === 'cpu' || profile.id === 'low') {
    return ['cpu'];
  }
  if (profile.platform === 'darwin' && profile.arch === 'arm64') {
    return opts.quantized ? ['cpu'] : ['coreml', 'cpu'];
  }
  if (profile.platform === 'win32' && profile.arch === 'x64') {
    return ['dml', 'cpu'];
  }
  if (profile.platform === 'linux' && env.KRIYA_VOICE_CUDA === '1') {
    return ['cuda', 'cpu'];
  }
  return ['cpu'];
}

/** Build onnxruntime-node InferenceSession options for a model. */
export function ortSessionOptions(profile: VoiceProfile, opts: EpSelectOptions = {}): Record<string, unknown> {
  return {
    executionProviders: selectExecutionProviders(profile, opts),
    graphOptimizationLevel: 'all',
    intraOpNumThreads: profile.intraOpNumThreads,
    interOpNumThreads: 1,
    enableCpuMemArena: profile.enableCpuMemArena,
    logSeverityLevel: 3,
  };
}

/** Strict serial execution queue: prevents concurrent ORT session creation/release races and bounds peak RAM. */
export function createSerialQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return function run<T>(fn: () => Promise<T>): Promise<T> {
    const next = tail.then(() => fn());
    tail = next.catch(() => {});
    return next;
  };
}

export interface LoadedModelHandle {
  kind: 'asr' | 'tts' | 'vad';
  id: string;
  ep: string;
  loadedAt: number;
  release: () => Promise<void>;
}

export interface ActiveModelDownloadSpec {
  kind: 'asr' | 'tts';
  model: string;
  label: string;
  dir: string;
  expectedBytes: number;
}

export interface ModelDownloadProgress {
  kind: 'asr' | 'tts';
  model: string;
  label: string;
  downloadedBytes: number;
  totalBytes: number;
  downloadedMb: number;
  totalMb: number;
  pct: number | null;
}

function measureDirBytes(dir: string): number {
  if (!dir || !fs.existsSync(dir)) return 0;
  let total = 0;
  const walk = (d: string, depth: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory() && depth < 4) {
        walk(full, depth + 1);
      } else if (e.isFile()) {
        try {
          total += fs.statSync(full).size;
        } catch {}
      }
    }
  };
  walk(dir, 0);
  return total;
}

const toMb1 = (bytes: number): number => Math.round((Math.max(0, bytes) / 1_000_000) * 10) / 10;

/**
 * Manages loaded models, single-model low-RAM eviction, Tier-1 soft unload, and Tier-2 hard idle exit.
 */
export class VoiceRuntimeManager {
  readonly profile: VoiceProfile;
  readonly forceCpu: boolean;
  readonly serial = createSerialQueue();
  private models = new Map<string, LoadedModelHandle>();
  private softTimer: ReturnType<typeof setTimeout> | null = null;
  private hardTimer: ReturnType<typeof setTimeout> | null = null;
  private lastActivity = Date.now();
  private activeRequests = 0;
  private onHardIdle: (() => void) | null = null;
  private activeDownload: ActiveModelDownloadSpec | null = null;

  constructor(profile: VoiceProfile, opts: { forceCpu?: boolean; onHardIdle?: () => void } = {}) {
    this.profile = profile;
    this.forceCpu = !!opts.forceCpu;
    this.onHardIdle = opts.onHardIdle ?? null;
    this.armTimers();
  }

  /** Current process RSS in megabytes (rounded to 1 decimal). */
  rssMb(): number {
    return Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;
  }

  /** Seconds remaining before Tier-2 hard process exit. */
  idleExitInS(): number {
    if (this.activeRequests > 0) return Math.round(this.profile.hardIdleMs / 1000);
    const leftMs = Math.max(0, this.profile.hardIdleMs - (Date.now() - this.lastActivity));
    return Math.round(leftMs / 1000);
  }

  /** Loaded model keys (`asr:<id>`, `tts:<id>`). */
  loadedKeys(): string[] {
    return [...this.models.keys()];
  }

  /** Track an active on-demand or bootstrap model download so /health reports live byte-level progress (NAT-UX3). */
  beginDownload(spec: ActiveModelDownloadSpec): void {
    this.activeDownload = spec;
  }

  endDownload(): void {
    this.activeDownload = null;
  }

  /** Live byte-level progress for the currently downloading model (reads completed + .part files on disk). */
  downloadProgress(): ModelDownloadProgress | null {
    const cur = this.activeDownload;
    if (!cur) return null;
    const downloadedBytes = measureDirBytes(cur.dir);
    const totalBytes = Math.max(cur.expectedBytes, downloadedBytes);
    const pct = totalBytes > 0 ? Math.max(0, Math.min(99, Math.round((downloadedBytes / totalBytes) * 100))) : null;
    return {
      kind: cur.kind,
      model: cur.model,
      label: cur.label,
      downloadedBytes,
      totalBytes,
      downloadedMb: toMb1(downloadedBytes),
      totalMb: toMb1(totalBytes),
      pct,
    };
  }

  /** Primary EP label for status reporting. */
  activeEp(): string {
    const eps = [...new Set([...this.models.values()].map((m) => m.ep))];
    if (eps.length) return eps.join('+');
    return selectExecutionProviders(this.profile, { forceCpu: this.forceCpu })[0] ?? 'cpu';
  }

  get<T extends LoadedModelHandle>(kind: 'asr' | 'tts' | 'vad', id: string): T | undefined {
    return this.models.get(`${kind}:${id}`) as T | undefined;
  }

  /**
   * Register a newly loaded model. Enforces:
   *  - at most one model per kind (evicts previous ASR when switching ASR model), and
   *  - on low-RAM hosts (< 4.5 GiB, e.g. 3.5 GB Win10), at most ONE model total (evicts ASR before TTS and vice versa!).
   */
  async register<T extends LoadedModelHandle>(handle: T): Promise<T> {
    const key = `${handle.kind}:${handle.id}`;
    const toEvict: [string, LoadedModelHandle][] = [];
    for (const [k, existing] of this.models.entries()) {
      if (k === key) continue;
      if (this.profile.singleModelOnly || existing.kind === handle.kind) {
        toEvict.push([k, existing]);
      }
    }
    for (const [k, existing] of toEvict) {
      this.models.delete(k);
      await existing.release().catch(() => {});
    }
    this.models.set(key, handle);
    return handle;
  }

  /**
   * Evict before loading a new model so peak RAM stays under budget on low-RAM hosts (< 4.5 GiB).
   * Called BEFORE allocating new ORT sessions!
   */
  async evictBeforeLoad(kind: 'asr' | 'tts' | 'vad', id: string): Promise<string[]> {
    const wantKey = `${kind}:${id}`;
    if (this.models.has(wantKey)) return [];
    const evicted: string[] = [];
    for (const [k, existing] of [...this.models.entries()]) {
      if (this.profile.singleModelOnly || existing.kind === kind) {
        this.models.delete(k);
        await existing.release().catch(() => {});
        evicted.push(k);
      }
    }
    return evicted;
  }

  /** Tier-1 soft unload: release loaded ONNX sessions without exiting the daemon process. */
  async unload(filter?: { kind?: 'asr' | 'tts' | 'vad'; model?: string }): Promise<string[]> {
    const unloaded: string[] = [];
    for (const [k, handle] of [...this.models.entries()]) {
      if (filter?.kind && handle.kind !== filter.kind) continue;
      if (filter?.model && handle.id !== filter.model) continue;
      this.models.delete(k);
      await handle.release().catch(() => {});
      unloaded.push(k);
    }
    if (unloaded.length && typeof globalThis.gc === 'function') {
      try {
        globalThis.gc();
      } catch {}
    }
    return unloaded;
  }

  /** Track request activity and reset idle timers. */
  async withActivity<T>(fn: () => Promise<T>): Promise<T> {
    this.activeRequests++;
    this.clearTimers();
    try {
      return await fn();
    } finally {
      this.activeRequests = Math.max(0, this.activeRequests - 1);
      this.lastActivity = Date.now();
      if (this.activeRequests === 0) this.armTimers();
    }
  }

  private clearTimers() {
    if (this.softTimer) {
      clearTimeout(this.softTimer);
      this.softTimer = null;
    }
    if (this.hardTimer) {
      clearTimeout(this.hardTimer);
      this.hardTimer = null;
    }
  }

  armTimers() {
    this.clearTimers();
    if (this.activeRequests > 0) return;

    this.softTimer = setTimeout(() => {
      if (this.activeRequests > 0) return;
      void this.serial(() => this.unload());
    }, this.profile.softIdleMs);
    this.softTimer.unref();

    this.hardTimer = setTimeout(() => {
      if (this.activeRequests > 0) return;
      this.onHardIdle?.();
    }, this.profile.hardIdleMs);
    this.hardTimer.unref();
  }

  /**
   * Free every session, after the requests already in the queue (NAT-VOICEDISP1: never under one that runs). False when
   * the queue did not get there within `waitMs`: the sessions in use are left to the process's exit.
   */
  async dispose(waitMs = 10_000): Promise<boolean> {
    this.clearTimers();
    let gaveUp = false;
    const freed = this.serial(async () => {
      if (!gaveUp) await this.unload();
      return !gaveUp;
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(!(gaveUp = true)), Math.max(0, waitMs));
    });
    try {
      return await Promise.race([freed, late]);
    } finally {
      clearTimeout(timer);
    }
  }
}
