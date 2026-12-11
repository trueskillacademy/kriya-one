import path from 'node:path';
import { config, paths } from './config.ts';
import { AudioCppVoiceBackend } from './voicebackends/audiocpp.ts';
import { OnnxVoiceBackend } from './voicebackends/onnx.ts';
import { detectProfile } from './voicedaemon/runtime.ts';
import { voiceEngineRoot, type VoiceEngineBackendId } from './voiceengineinstall.ts';

// Pluggable Native Background Voice Host supervisor (Stage 2A ONNX Runtime default + Stage 2B audio.cpp optional).
// Handles lazy spawn coalescing, loopback routing, Tier-1 idle soft-unload, Tier-2 hard process exit (0 MB RAM),
// DirectML/CoreML/GPU crash -> automatic CPU EP retry, and clean SIGTERM shutdown.

export interface VoiceBackendStartOptions {
  engineRoot: string;
  modelsDir: string;
  runtimeDir: string;
  ggufModelsDir?: string;
  ep: 'auto' | 'cpu';
  forceCpu?: boolean;
  idleExitMin?: number;
  softIdleMs?: number;
  hardIdleMs?: number;
  asrModel?: string;
  ttsModel?: string;
  startTimeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

export interface VoiceHealth {
  ok: boolean;
  running: boolean;
  backend: VoiceEngineBackendId;
  version: string;
  pid: number | null;
  rssMb: number;
  ep: string;
  ramProfile: 'low' | 'std' | 'high';
  loaded: string[];
  idleExitInS: number | null;
}

export interface VoiceTranscribeRequest {
  audio: Buffer;
  mime: string;
  ext: string;
  model?: string;
  language?: string;
  prompt?: string;
  keywords?: string[];
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface VoiceTranscribeResult {
  text: string;
  ms: number;
  model?: string;
  ep?: string;
  pieces?: number;
}

export interface VoiceTtsRequest {
  text: string;
  model?: string;
  voice?: string;
  speed?: number;
  language?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface VoiceTtsResult {
  audio: Buffer;
  type: string;
  ms: number;
  model?: string;
  ep?: string;
}

export interface VoiceBackend {
  readonly id: VoiceEngineBackendId;
  readonly label: string;
  readonly version: string;
  isInstalled(engineRoot?: string): boolean;
  isRunning(): boolean;
  pid(): number | null;
  url(): string;
  start(opts: VoiceBackendStartOptions): Promise<void>;
  health(): Promise<VoiceHealth>;
  models(): Promise<Array<{ id: string; kind: string; label?: string; cached?: boolean; loaded?: boolean }>>;
  voices(model?: string): Promise<{ voices: Array<{ id: string; label: string }>; default: string | null }>;
  transcribe(req: VoiceTranscribeRequest): Promise<VoiceTranscribeResult>;
  tts(req: VoiceTtsRequest): Promise<VoiceTtsResult>;
  warmup(opts: { asr?: string; tts?: string }): Promise<{ ok: boolean; loaded: string[]; rssMb: number }>;
  unload(): Promise<{ ok: boolean; unloaded: string[]; rssMb: number }>;
  stop(): Promise<void>;
  stopSync(): void;
}

const GPU_CRASH_RE = /directml|\bdml\b|dxgi_error_device|coreml|metal|vulkan|cuda|tdr|device.*removed|exited early|ECONNRESET|socket hang up|fetch failed/i;

export interface VoiceHostOptions {
  engineRoot?: () => string;
  modelsDir?: () => string;
  runtimeDir?: () => string;
  softIdleMs?: number;
  hardIdleMs?: number;
  env?: NodeJS.ProcessEnv;
}

export class VoiceHost {
  private backends = new Map<VoiceEngineBackendId, VoiceBackend>();
  private activeId: VoiceEngineBackendId = 'onnx';
  private starting: Promise<VoiceBackend> | null = null;
  private forceCpuFallback = new Set<VoiceEngineBackendId>();
  private consecutiveFailures = 0;
  private softTimer: ReturnType<typeof setTimeout> | null = null;
  private hardTimer: ReturnType<typeof setTimeout> | null = null;
  private activeRequests = 0;
  private lastActivity = 0;
  private opts: VoiceHostOptions;

  constructor(opts: VoiceHostOptions = {}) {
    this.opts = opts;
    this.registerBackend(new OnnxVoiceBackend());
    this.registerBackend(new AudioCppVoiceBackend());
  }

  registerBackend(b: VoiceBackend): void {
    this.backends.set(b.id, b);
  }

  getBackend(id: VoiceEngineBackendId = this.activeBackendId()): VoiceBackend {
    const b = this.backends.get(id);
    if (!b) throw new Error(`unknown voice backend: ${id}`);
    return b;
  }

  activeBackendId(): VoiceEngineBackendId {
    return config.nativeVoice?.backend ?? this.activeId;
  }

  setActiveBackend(id: VoiceEngineBackendId): void {
    if (this.activeId !== id) {
      const prev = this.backends.get(this.activeId);
      if (prev?.isRunning()) void prev.stop().catch(() => {});
      this.activeId = id;
    }
  }

  private engineRoot(): string {
    return this.opts.engineRoot?.() ?? config.voiceEngineDir ?? voiceEngineRoot();
  }

  private modelsDir(): string {
    return this.opts.modelsDir?.() ?? path.join(paths.home, '.one', 'voice-models');
  }

  private runtimeDir(): string {
    return this.opts.runtimeDir?.() ?? path.join(paths.home, '.one', 'voice-runtime');
  }

  private idleDurations(): { softMs: number; hardMs: number } {
    const profile = detectProfile(this.opts.env ?? process.env);
    const cfgMin = config.nativeVoice?.idleExitMin;
    const hardMs =
      this.opts.hardIdleMs ??
      (typeof cfgMin === 'number' && cfgMin > 0 ? cfgMin * 60_000 : profile.hardIdleMs);
    const softMs = this.opts.softIdleMs ?? Math.min(profile.softIdleMs, hardMs);
    return { softMs, hardMs };
  }

  private clearIdleTimers() {
    if (this.softTimer) {
      clearTimeout(this.softTimer);
      this.softTimer = null;
    }
    if (this.hardTimer) {
      clearTimeout(this.hardTimer);
      this.hardTimer = null;
    }
  }

  private armIdleTimers(backend: VoiceBackend) {
    this.clearIdleTimers();
    if (this.activeRequests > 0 || !backend.isRunning()) return;
    const { softMs, hardMs } = this.idleDurations();

    this.softTimer = setTimeout(() => {
      if (this.activeRequests > 0 || !backend.isRunning()) return;
      void backend.unload().catch(() => {});
    }, softMs);
    this.softTimer.unref();

    this.hardTimer = setTimeout(() => {
      if (this.activeRequests > 0 || !backend.isRunning()) return;
      void backend.stop().catch(() => {});
    }, hardMs);
    this.hardTimer.unref();
  }

  /** Lazy spawn coalescing: concurrent callers share one start promise. */
  async ensureRunning(backendId: VoiceEngineBackendId = this.activeBackendId(), forceCpuOverride = false): Promise<VoiceBackend> {
    const b = this.getBackend(backendId);
    // Stop any other running backend when switching.
    for (const [id, other] of this.backends) {
      if (id !== backendId && other.isRunning()) await other.stop();
    }
    if (b.isRunning() && !forceCpuOverride) return b;
    if (this.starting && !forceCpuOverride) return this.starting;

    const p = (async () => {
      if (forceCpuOverride && b.isRunning()) await b.stop();
      const { softMs, hardMs } = this.idleDurations();
      const forceCpu = forceCpuOverride || this.forceCpuFallback.has(backendId) || config.nativeVoice?.ep === 'cpu';
      await b.start({
        engineRoot: this.engineRoot(),
        modelsDir: this.modelsDir(),
        runtimeDir: this.runtimeDir(),
        ep: forceCpu ? 'cpu' : 'auto',
        forceCpu,
        idleExitMin: config.nativeVoice?.idleExitMin,
        softIdleMs: softMs,
        hardIdleMs: hardMs,
        asrModel: config.nativeVoice?.asr,
        ttsModel: config.nativeVoice?.tts,
        env: this.opts.env,
      });
      this.lastActivity = Date.now();
      this.armIdleTimers(b);
      return b;
    })().finally(() => {
      if (this.starting === p) this.starting = null;
    });

    this.starting = p;
    return p;
  }

  /**
   * Run a backend operation with activity tracking and automatic DirectML/CoreML/GPU crash -> CPU EP retry.
   * If a GPU EP crashes on the first attempt while ep === 'auto', restarts the backend on CPU EP and retries once.
   */
  private async runWithRetry<T>(
    backendId: VoiceEngineBackendId,
    fn: (b: VoiceBackend) => Promise<T>,
  ): Promise<T> {
    this.activeRequests++;
    this.clearIdleTimers();
    let backend: VoiceBackend | null = null;
    try {
      const canCpuRetry = () => !this.forceCpuFallback.has(backendId) && config.nativeVoice?.ep !== 'cpu';
      try {
        backend = await this.ensureRunning(backendId);
        const res = await fn(backend);
        this.consecutiveFailures = 0;
        return res;
      } catch (e) {
        const msg = String((e as Error)?.message ?? e);
        const crashed = !backend?.isRunning() || GPU_CRASH_RE.test(msg);
        if (crashed && canCpuRetry()) {
          console.error(`voicehost: ${backendId} failed (${msg}); retrying once with CPU execution provider`);
          this.forceCpuFallback.add(backendId);
          await backend?.stop().catch(() => {});
          backend = await this.ensureRunning(backendId, true);
          const res = await fn(backend);
          this.consecutiveFailures = 0;
          return res;
        }
        this.consecutiveFailures++;
        throw e;
      }
    } finally {
      this.activeRequests = Math.max(0, this.activeRequests - 1);
      this.lastActivity = Date.now();
      if (backend && this.activeRequests === 0) this.armIdleTimers(backend);
    }
  }

  /** True if native voice failed twice in a row (UI/caller can activate browser fallback). */
  shouldFallbackToBrowser(): boolean {
    return this.consecutiveFailures >= 2;
  }

  isForcedCpu(backendId: VoiceEngineBackendId = this.activeBackendId()): boolean {
    return this.forceCpuFallback.has(backendId) || config.nativeVoice?.ep === 'cpu';
  }

  resetFailures(): void {
    this.consecutiveFailures = 0;
  }

  async transcribe(req: VoiceTranscribeRequest, backendId: VoiceEngineBackendId = this.activeBackendId()): Promise<VoiceTranscribeResult> {
    return this.runWithRetry(backendId, (b) => b.transcribe(req));
  }

  async tts(req: VoiceTtsRequest, backendId: VoiceEngineBackendId = this.activeBackendId()): Promise<VoiceTtsResult> {
    return this.runWithRetry(backendId, (b) => b.tts(req));
  }

  async warmup(opts: { asr?: string; tts?: string }, backendId: VoiceEngineBackendId = this.activeBackendId()) {
    return this.runWithRetry(backendId, (b) => b.warmup(opts));
  }

  async models(backendId: VoiceEngineBackendId = this.activeBackendId()) {
    const b = this.getBackend(backendId);
    if (!b.isRunning()) return [];
    return b.models();
  }

  async voices(model?: string, backendId: VoiceEngineBackendId = this.activeBackendId()) {
    const b = this.getBackend(backendId);
    if (b.isRunning()) return b.voices(model);
    if (backendId === 'audiocpp') return b.voices(model);
    return { voices: [], default: null };
  }

  /** Tier-1 soft unload (or full stop when `{ stop: true }`). */
  async unload(opts: { stop?: boolean; backend?: VoiceEngineBackendId } = {}) {
    const b = this.getBackend(opts.backend ?? this.activeBackendId());
    if (opts.stop) {
      await b.stop();
      this.clearIdleTimers();
      return { ok: true, stopped: true, unloaded: ['all'], rssMb: 0 };
    }
    if (!b.isRunning()) return { ok: true, stopped: false, unloaded: [], rssMb: 0 };
    const r = await b.unload();
    return { ...r, stopped: false };
  }

  /** Live health/RSS/EP summary without spawning the daemon if it is currently asleep (0 MB RAM). */
  async status(backendId: VoiceEngineBackendId = this.activeBackendId()): Promise<VoiceHealth & { installed: boolean; forcedCpu: boolean }> {
    const b = this.getBackend(backendId);
    const installed = b.isInstalled(this.engineRoot());
    const forcedCpu = this.isForcedCpu(backendId);
    if (!b.isRunning()) {
      const profile = detectProfile(this.opts.env ?? process.env);
      return {
        ok: installed,
        running: false,
        installed,
        forcedCpu,
        backend: b.id,
        version: b.version,
        pid: null,
        rssMb: 0,
        ep: forcedCpu ? 'cpu' : 'auto',
        ramProfile: profile.id,
        loaded: [],
        idleExitInS: null,
      };
    }
    try {
      const h = await b.health();
      return { ...h, installed, forcedCpu };
    } catch {
      const profile = detectProfile(this.opts.env ?? process.env);
      return {
        ok: false,
        running: b.isRunning(),
        installed,
        forcedCpu,
        backend: b.id,
        version: b.version,
        pid: b.pid(),
        rssMb: 0,
        ep: forcedCpu ? 'cpu' : 'auto',
        ramProfile: profile.id,
        loaded: [],
        idleExitInS: null,
      };
    }
  }

  async stop(): Promise<void> {
    this.clearIdleTimers();
    await Promise.all([...this.backends.values()].map((b) => b.stop().catch(() => {})));
  }

  stopSync(): void {
    this.clearIdleTimers();
    for (const b of this.backends.values()) b.stopSync();
  }
}

export const voiceHost = new VoiceHost();

// Guarantee zero orphan voice daemons when the main server exits.
process.on('exit', () => voiceHost.stopSync());
