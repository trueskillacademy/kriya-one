import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config, paths, type NativeVoiceBackendPref } from './config.ts';
import { AUDIOCPP_MODELS, AudioCppVoiceBackend } from './voicebackends/audiocpp.ts';
import { OnnxVoiceBackend } from './voicebackends/onnx.ts';
import { detectProfile, type RamProfileId } from './voicedaemon/runtime.ts';
import { audioCppAssetFor, installAudioCppEngine, installOnnxEngine, voiceEngineRoot, type InstallProgress, type VoiceEngineBackendId } from './voiceengineinstall.ts';

// Pluggable Native Background Voice Host supervisor (Stage 2A ONNX Runtime + Stage 2B audio.cpp).
// Automatic hardware-capability detection (detectVoiceCapabilities + resolveAutoBackend) selects the best backend
// automatically ('auto' default): Metal/Vulkan >=8 GB -> audio.cpp for supported models, ONNX Runtime for ONNX-only
// models, <6 GB low-RAM (e.g. 3.5 GB Win10), CPU-only hosts, linux-arm64, or transparent audio.cpp failure fallback.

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
  ramProfile: RamProfileId;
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
  /** Optional local model presence probe (used under backend='auto' to skip audio.cpp when GGUF is absent). */
  hasLocalModel?(model: string | undefined, kind: 'asr' | 'tts', modelsDir?: string): boolean;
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

// ---------------------------------------------------------------- automatic hardware capability detection

export interface VoiceGpuInfo {
  available: boolean;
  kind: 'metal' | 'vulkan' | 'directml' | 'cuda' | 'none';
  name: string;
}

export interface VoiceCapabilities {
  os: NodeJS.Platform;
  arch: string;
  ramGb: number;
  ramProfile: RamProfileId;
  gpu: VoiceGpuInfo;
  recommendedBackend: VoiceEngineBackendId;
  reason: string;
}

export interface DetectCapabilitiesOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  arch?: string;
  totalMemBytes?: number;
  cpuCount?: number;
  /** Injectable GPU probe for deterministic cross-OS unit tests. */
  probeGpu?: (platform: NodeJS.Platform, arch: string, env: NodeJS.ProcessEnv) => VoiceGpuInfo;
}

const SOFTWARE_GPU_RE = /microsoft basic|swiftshader|llvmpipe|lavapipe|software|virtualbox|vmware svga|qxl|bochs|basic render/i;

/** Parse Windows Win32_VideoController adapter names and pick the first non-software hardware GPU, else null. */
export function parseWindowsGpuNames(output: string): string | null {
  const names = output
    .split(/\r?\n/)
    .map((l) => l.replace(/^Name\s*=\s*/i, '').trim())
    .filter((l) => l && !/^name$/i.test(l) && !SOFTWARE_GPU_RE.test(l));
  return names[0] ?? null;
}

/** Parse Linux `vulkaninfo --summary` output and return the first non-CPU/non-software hardware GPU name, else null. */
export function parseLinuxVulkanSummary(output: string): string | null {
  const blocks = output.split(/GPU\d+:/);
  for (const block of blocks.slice(1)) {
    const devType = block.match(/deviceType\s*=\s*(\S+)/)?.[1] ?? '';
    const devName = block.match(/deviceName\s*=\s*(.+)/)?.[1]?.trim() ?? '';
    if (!devName || SOFTWARE_GPU_RE.test(devName) || /CPU|OTHER/i.test(devType)) continue;
    return devName;
  }
  return null;
}

let cachedHostGpu: { key: string; info: VoiceGpuInfo } | null = null;

/** Probe real host GPU capability (cached per platform/arch for fast status endpoints). */
export function probeHostGpu(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  env: NodeJS.ProcessEnv = process.env,
): VoiceGpuInfo {
  const cacheKey = `${platform}:${arch}:${env.KRIYA_VOICE_GPU ?? ''}`;
  if (cachedHostGpu && cachedHostGpu.key === cacheKey) return cachedHostGpu.info;

  const store = (info: VoiceGpuInfo): VoiceGpuInfo => {
    cachedHostGpu = { key: cacheKey, info };
    return info;
  };

  if (env.KRIYA_VOICE_GPU === 'none' || env.KRIYA_VOICE_GPU === 'cpu') {
    return store({ available: false, kind: 'none', name: 'CPU only' });
  }

  // macOS Apple Silicon: Metal GPU is always natively available.
  if (platform === 'darwin' && arch === 'arm64') {
    return store({ available: true, kind: 'metal', name: 'Apple Silicon Metal' });
  }
  if (platform === 'darwin') {
    return store({ available: false, kind: 'none', name: 'Intel Mac CPU' });
  }

  // Windows x64: check Win32_VideoController (excluding software adapters) + vulkan-1.dll.
  if (platform === 'win32') {
    let gpuName: string | null = null;
    try {
      const ps = spawnSync(
        'powershell.exe',
        ['-NoLogo', '-NoProfile', '-Command', '(Get-CimInstance Win32_VideoController).Name'],
        { encoding: 'utf8', timeout: 3000, windowsHide: true },
      );
      if (ps.status === 0 && ps.stdout) gpuName = parseWindowsGpuNames(ps.stdout);
    } catch {}
    if (!gpuName) {
      try {
        const wm = spawnSync('wmic', ['path', 'win32_VideoController', 'get', 'name'], {
          encoding: 'utf8',
          timeout: 3000,
          windowsHide: true,
        });
        if (wm.status === 0 && wm.stdout) gpuName = parseWindowsGpuNames(wm.stdout);
      } catch {}
    }
    const sysRoot = env.SystemRoot || env.WINDIR || 'C:\\Windows';
    const hasVulkanDll = fs.existsSync(path.win32.join(sysRoot, 'System32', 'vulkan-1.dll'));
    if (gpuName && hasVulkanDll) return store({ available: true, kind: 'vulkan', name: gpuName });
    if (gpuName) return store({ available: true, kind: 'directml', name: gpuName });
    return store({ available: false, kind: 'none', name: 'CPU only' });
  }

  // Linux: check /dev/dri/renderD* + vulkaninfo (excluding llvmpipe/lavapipe/swiftshader) or /dev/nvidia0.
  if (platform === 'linux') {
    let hasDriRender = false;
    try {
      hasDriRender = fs.readdirSync('/dev/dri').some((f) => /^renderD\d+$/.test(f));
    } catch {}
    const hasNvidia = fs.existsSync('/dev/nvidia0');
    if (hasDriRender || hasNvidia) {
      try {
        const vi = spawnSync('vulkaninfo', ['--summary'], { encoding: 'utf8', timeout: 3000 });
        if (vi.status === 0 && vi.stdout) {
          const vkName = parseLinuxVulkanSummary(vi.stdout);
          if (vkName) return store({ available: true, kind: 'vulkan', name: vkName });
        }
      } catch {}
      if (hasNvidia) return store({ available: true, kind: 'cuda', name: 'NVIDIA GPU' });
      if (hasDriRender) return store({ available: true, kind: 'vulkan', name: 'Linux DRI GPU' });
    }
    return store({ available: false, kind: 'none', name: 'CPU only' });
  }

  return store({ available: false, kind: 'none', name: 'CPU only' });
}

/**
 * Detect host OS, arch, RAM profile, and real GPU capability, and recommend the optimal V2 native voice backend:
 *  - Low-RAM (< 6 GB, e.g. 3.5 GB Win10): 'onnx' (low-RAM single-model moonshine-tiny + kitten-nano)
 *  - linux/arm64 (no upstream audio.cpp v0.9.8 prebuilt): 'onnx' (CPU NEON)
 *  - macOS arm64 + >= 8 GB RAM + Metal GPU: 'audiocpp' (Metal)
 *  - Windows x64 / Linux x64 + >= 8 GB RAM + real hardware Vulkan GPU: 'audiocpp' (Vulkan)
 *  - Otherwise (CPU-only, software GPU, DirectML-only, or 6-8 GB RAM): 'onnx'
 */
export function detectVoiceCapabilities(opts: DetectCapabilitiesOptions = {}): VoiceCapabilities {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const totalMemBytes = opts.totalMemBytes ?? os.totalmem();
  const cpuCount = opts.cpuCount ?? (os.cpus().length || 2);

  const profile = detectProfile(env, totalMemBytes, cpuCount, platform, arch);
  const gpu = opts.probeGpu ? opts.probeGpu(platform, arch, env) : probeHostGpu(platform, arch, env);
  const hasAudioCppPrebuilt = !!audioCppAssetFor(platform, arch, true);

  // 1. Low-RAM (< 6 GB, e.g. 3.5 GB Win10): ONNX low-RAM single-model mode wins cleanly (~185-260 MB RSS, 0 eSpeak).
  if (profile.ramGb < 6) {
    return {
      os: platform,
      arch,
      ramGb: profile.ramGb,
      ramProfile: profile.id,
      gpu,
      recommendedBackend: 'onnx',
      reason: `${profile.ramGb} GB low-RAM mode`,
    };
  }

  // 2. Platforms without upstream audio.cpp v0.9.8 prebuilts (e.g. linux/arm64 GB10 / Raspberry Pi).
  if (!hasAudioCppPrebuilt) {
    return {
      os: platform,
      arch,
      ramGb: profile.ramGb,
      ramProfile: profile.id,
      gpu,
      recommendedBackend: 'onnx',
      reason: `${platform}/${arch}, ${profile.ramGb} GB RAM (ONNX Runtime native)`,
    };
  }

  // 3. macOS Apple Silicon (darwin/arm64) + >= 8 GB RAM + Metal GPU -> audio.cpp Metal!
  if (platform === 'darwin' && arch === 'arm64' && profile.ramGb >= 8 && gpu.available && gpu.kind === 'metal') {
    return {
      os: platform,
      arch,
      ramGb: profile.ramGb,
      ramProfile: profile.id,
      gpu,
      recommendedBackend: 'audiocpp',
      reason: `${gpu.name}, ${profile.ramGb} GB RAM`,
    };
  }

  // 4. Windows x64 / Linux x64 + >= 8 GB RAM + hardware Vulkan GPU -> audio.cpp Vulkan!
  if (
    (platform === 'win32' || platform === 'linux') &&
    arch === 'x64' &&
    profile.ramGb >= 8 &&
    gpu.available &&
    gpu.kind === 'vulkan'
  ) {
    return {
      os: platform,
      arch,
      ramGb: profile.ramGb,
      ramProfile: profile.id,
      gpu,
      recommendedBackend: 'audiocpp',
      reason: `${gpu.name} Vulkan, ${profile.ramGb} GB RAM`,
    };
  }

  // 5. Fallback: CPU-only, DirectML-only without Vulkan, or < 8 GB RAM -> ONNX Runtime.
  const hwDesc = gpu.available ? `${gpu.name} (${gpu.kind.toUpperCase()})` : 'CPU-only';
  return {
    os: platform,
    arch,
    ramGb: profile.ramGb,
    ramProfile: profile.id,
    gpu,
    recommendedBackend: 'onnx',
    reason: `${hwDesc}, ${profile.ramGb} GB RAM`,
  };
}

/** Models natively supported by Stage 2B audio.cpp (ONNX-only models like parakeet-110m, rumble-2-flash, kitten-nano return false). */
const ONNX_ONLY_MODELS = new Set(['parakeet-110m', 'rumble-2-flash', 'kitten-nano']);

export function isAudioCppSupportedModel(model: string | undefined, kind?: 'asr' | 'tts'): boolean {
  const id = (model || '').trim();
  if (!id || id === 'auto') return true;
  if (ONNX_ONLY_MODELS.has(id)) return false;
  const entry = AUDIOCPP_MODELS[id];
  if (entry) return !kind || entry.kind === kind;
  // Also allow raw audio.cpp family/GGUF names (e.g. moonshine-*, whisper-*, cohere-*, supertonic-*, zonos*, kokoro*).
  return /^(cohere|moonshine|whisper|supertonic|zonos|kokoro|parakeet-tdt|fluid-speech)/i.test(id);
}

export interface ResolveAutoBackendOptions {
  preference: NativeVoiceBackendPref;
  caps: VoiceCapabilities;
  model?: string;
  kind?: 'asr' | 'tts';
  audioCppFailed?: boolean;
  /** NAT-VOICE1: false when audio.cpp's required local GGUF is absent -> route directly to ONNX under 'auto'. */
  audioCppHasLocalModel?: boolean;
}

export interface AutoBackendResolution {
  backend: VoiceEngineBackendId;
  reason: string;
  fallbackFrom?: VoiceEngineBackendId;
}

/**
 * Resolve the concrete backend ('onnx' | 'audiocpp') for a preference ('auto' | 'onnx' | 'audiocpp'),
 * host capabilities, optional model id, and runtime failure state.
 */
export function resolveAutoBackend(opts: ResolveAutoBackendOptions): AutoBackendResolution {
  if (opts.preference === 'onnx') {
    return { backend: 'onnx', reason: 'user selected ONNX Runtime' };
  }
  if (opts.preference === 'audiocpp') {
    return { backend: 'audiocpp', reason: 'user selected audio.cpp' };
  }
  // preference === 'auto'
  if (opts.caps.recommendedBackend === 'onnx') {
    return { backend: 'onnx', reason: opts.caps.reason };
  }
  if (opts.audioCppFailed) {
    return {
      backend: 'onnx',
      reason: 'audio.cpp unavailable; fell back to ONNX Runtime',
      fallbackFrom: 'audiocpp',
    };
  }
  if (opts.model && opts.model !== 'auto' && !isAudioCppSupportedModel(opts.model, opts.kind)) {
    return {
      backend: 'onnx',
      reason: `${opts.model} runs on ONNX Runtime`,
      fallbackFrom: 'audiocpp',
    };
  }
  if (opts.audioCppHasLocalModel === false) {
    return {
      backend: 'onnx',
      reason: 'GGUF model not downloaded locally; using ONNX Runtime',
      fallbackFrom: 'audiocpp',
    };
  }
  return { backend: 'audiocpp', reason: opts.caps.reason };
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: string };
  return e.name === 'AbortError' || e.code === 'ABORT_ERR';
}

// ---------------------------------------------------------------- VoiceHost supervisor

const GPU_CRASH_RE = /directml|\bdml\b|dxgi_error_device|coreml|metal|vulkan|cuda|tdr|device.*removed|exited early|ECONNRESET|socket hang up|fetch failed/i;

export interface VoiceHostOptions {
  engineRoot?: () => string;
  modelsDir?: () => string;
  runtimeDir?: () => string;
  softIdleMs?: number;
  hardIdleMs?: number;
  env?: NodeJS.ProcessEnv;
  /** Injectable capabilities override for tests. */
  detectCaps?: () => VoiceCapabilities;
  /** Optional on-demand backend installer (e.g. auto-install ONNX Runtime when audio.cpp fails under 'auto'). */
  ensureBackend?: (id: VoiceEngineBackendId, engineRoot: string) => Promise<void>;
}

export type NativeVoiceAutoSetupState = 'idle' | 'installing' | 'testing' | 'ready' | 'error';

export type VoiceBootstrapState =
  | 'idle'
  | 'checking'
  | 'downloading_engine'
  | 'downloading_models'
  | 'testing'
  | 'ready'
  | 'error';

export interface VoiceBootstrapStatus {
  state: VoiceBootstrapState;
  engineSummary?: string;
  label: string;
  pct: number | null;
  downloadedBytes?: number;
  totalBytes?: number;
  downloadedMb?: number;
  totalMb?: number;
  error?: string;
}

/** Friendly, jargon-free 1-line summary of how local voice runs on this computer (NAT-UX1). */
export function voiceEngineSummary(caps: VoiceCapabilities): string {
  if (caps.os === 'darwin' && caps.arch === 'arm64' && caps.gpu.kind === 'metal') {
    return 'Using local background voice (Apple Silicon)';
  }
  if (caps.gpu.available && caps.recommendedBackend === 'audiocpp') {
    return 'Using local background voice (hardware accelerated)';
  }
  return 'Using local background voice (runs privately on this computer)';
}

export interface NativeVoiceAutoSetupStatus {
  state: NativeVoiceAutoSetupState;
  note?: string;
  backend?: VoiceEngineBackendId;
  startedAt?: string;
  finishedAt?: string;
}

export interface AutoSetupNativeVoiceOptions {
  /** Persisted guard file path so auto-setup runs once and never spams retries across boots. */
  stateFile?: string;
  /** Re-run even if previously attempted. */
  force?: boolean;
  /** Override runtime detection for tests. */
  runtime?: 'native' | 'container';
  /** Callback to enable native voice in persisted settings (mode: 'native', backend: 'auto'). */
  onEnableNative?: (info: { backend: VoiceEngineBackendId; caps: VoiceCapabilities }) => void | Promise<void>;
  /** Injectable backend installer for deterministic unit tests (optionally emits InstallProgress). */
  installBackend?: (id: VoiceEngineBackendId, engineRoot: string, onProgress?: (p: InstallProgress) => void) => Promise<void>;
  /** Warm up lightweight default speech models during setup (defaults to true in real runs when no custom installer is injected). */
  warmupModels?: boolean;
  /** Stop the daemon immediately after the /health self-check (default false; idle timers sleep it automatically). */
  stopAfterCheck?: boolean;
}

interface PersistedAutoSetupRecord extends NativeVoiceAutoSetupStatus {
  attempted: boolean;
}

export class VoiceHost {
  private backends = new Map<VoiceEngineBackendId, VoiceBackend>();
  private activePref: NativeVoiceBackendPref = 'auto';
  private starting: Promise<VoiceBackend> | null = null;
  private installing = new Map<VoiceEngineBackendId, Promise<void>>();
  private forceCpuFallback = new Set<VoiceEngineBackendId>();
  private audioCppAutoFailed = false;
  private consecutiveFailures = 0;
  private softTimer: ReturnType<typeof setTimeout> | null = null;
  private hardTimer: ReturnType<typeof setTimeout> | null = null;
  private activeRequests = 0;
  private lastActivity = 0;
  private opts: VoiceHostOptions;
  private autoSetupState: NativeVoiceAutoSetupStatus = { state: 'idle' };
  private bootstrapState: VoiceBootstrapStatus = { state: 'idle', label: 'Preparing local voice…', pct: null };
  private autoSetupPromise: Promise<NativeVoiceAutoSetupStatus> | null = null;
  private autoSetupStateFile: string | null = null;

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

  capabilities(): VoiceCapabilities {
    if (this.opts.detectCaps) return this.opts.detectCaps();
    return detectVoiceCapabilities({ env: this.opts.env ?? process.env });
  }

  activePreference(): NativeVoiceBackendPref {
    return config.nativeVoice?.backend ?? this.activePref;
  }

  /** Probe whether audio.cpp has the required GGUF locally (undefined if kind is omitted or backend has no probe). */
  private audioCppHasLocalModel(model: string | undefined, kind?: 'asr' | 'tts'): boolean | undefined {
    if (!kind) return undefined;
    const acpp = this.backends.get('audiocpp');
    if (!acpp || typeof acpp.hasLocalModel !== 'function') return undefined;
    return acpp.hasLocalModel(model, kind, this.modelsDir());
  }

  /** Concrete backend id for the current preference (resolves 'auto' via detectVoiceCapabilities + resolveAutoBackend). */
  activeBackendId(model?: string, kind?: 'asr' | 'tts'): VoiceEngineBackendId {
    const pref = this.activePreference();
    const res = resolveAutoBackend({
      preference: pref,
      caps: this.capabilities(),
      model,
      kind,
      audioCppFailed: this.audioCppAutoFailed,
      audioCppHasLocalModel: this.audioCppHasLocalModel(model, kind),
    });
    return res.backend;
  }

  setActiveBackend(pref: NativeVoiceBackendPref): void {
    if (this.activePref !== pref) {
      const prevConcrete = resolveAutoBackend({
        preference: this.activePref,
        caps: this.capabilities(),
        audioCppFailed: this.audioCppAutoFailed,
      }).backend;
      this.activePref = pref;
      this.audioCppAutoFailed = false;
      const nextConcrete = this.activeBackendId();
      if (prevConcrete !== nextConcrete) {
        const prev = this.backends.get(prevConcrete);
        if (prev?.isRunning()) void prev.stop().catch(() => {});
      }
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

  /** Ensure a backend is installed (uses opts.ensureBackend when provided, coalesced per backend id). */
  private async ensureInstalled(id: VoiceEngineBackendId): Promise<boolean> {
    const b = this.getBackend(id);
    const root = this.engineRoot();
    if (b.isInstalled(root)) return true;
    if (!this.opts.ensureBackend) return false;
    let p = this.installing.get(id);
    if (!p) {
      p = this.opts
        .ensureBackend(id, root)
        .catch((err) => {
          console.error(`voicehost: auto-install ${id} failed (${(err as Error).message})`);
        })
        .finally(() => {
          if (this.installing.get(id) === p) this.installing.delete(id);
        });
      this.installing.set(id, p);
    }
    await p;
    return b.isInstalled(root);
  }

  /**
   * Run a backend operation with activity tracking, GPU->CPU EP crash retry, and
   * automatic transparent audio.cpp -> onnx fallback when preference is 'auto'.
   */
  private async runWithRetry<T>(
    prefOrId: NativeVoiceBackendPref,
    model: string | undefined,
    kind: 'asr' | 'tts' | undefined,
    fn: (b: VoiceBackend) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (signal?.aborted) {
      throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
    }
    const caps = this.capabilities();
    const hasLocalGguf = this.audioCppHasLocalModel(model, kind);
    const resolved = resolveAutoBackend({
      preference: prefOrId,
      caps,
      model,
      kind,
      audioCppFailed: this.audioCppAutoFailed,
      audioCppHasLocalModel: hasLocalGguf,
    });
    const backendId = resolved.backend;

    // Under 'auto', if the recommended backend isn't installed yet while the other IS installed and supports the model, use it seamlessly.
    if (
      prefOrId === 'auto' &&
      backendId === 'audiocpp' &&
      !this.getBackend('audiocpp').isInstalled(this.engineRoot()) &&
      this.getBackend('onnx').isInstalled(this.engineRoot())
    ) {
      return this.runConcreteWithRetry('onnx', fn, signal);
    }
    if (
      prefOrId === 'auto' &&
      backendId === 'onnx' &&
      !this.getBackend('onnx').isInstalled(this.engineRoot())
    ) {
      if (hasLocalGguf !== false && isAudioCppSupportedModel(model, kind) && this.getBackend('audiocpp').isInstalled(this.engineRoot())) {
        return this.runConcreteWithRetry('audiocpp', fn, signal);
      }
      await this.ensureInstalled('onnx');
    }

    try {
      return await this.runConcreteWithRetry(backendId, fn, signal);
    } catch (e) {
      // Never count caller cancellations / aborts as backend crashes or trigger fallback!
      if (isAbortError(e, signal)) throw e;
      // Under 'auto', ANY runtime failure from audio.cpp (400/404 missing GGUF model, WAV error, Metal/Vulkan crash)
      // transparently falls back to ONNX Runtime (auto-installing ONNX Runtime on demand if not yet present)!
      if (prefOrId === 'auto' && backendId === 'audiocpp') {
        const onnxReady = await this.ensureInstalled('onnx');
        if (onnxReady) {
          console.error(`voicehost: auto audio.cpp failed (${(e as Error).message}); falling back to ONNX Runtime`);
          this.audioCppAutoFailed = true;
          await this.getBackend('audiocpp').stop().catch(() => {});
          return this.runConcreteWithRetry('onnx', fn, signal);
        }
      }
      // Symmetric fallback: if onnx crashes natively (e.g. ORT access violation on older pre-AVX CPUs), fall back to audio.cpp!
      if (
        prefOrId === 'auto' &&
        backendId === 'onnx' &&
        hasLocalGguf !== false &&
        isAudioCppSupportedModel(model, kind) &&
        this.getBackend('audiocpp').isInstalled(this.engineRoot())
      ) {
        console.error(`voicehost: auto onnx failed (${(e as Error).message}); falling back to audio.cpp`);
        await this.getBackend('onnx').stop().catch(() => {});
        return this.runConcreteWithRetry('audiocpp', fn, signal);
      }
      throw e;
    }
  }

  private async runConcreteWithRetry<T>(
    backendId: VoiceEngineBackendId,
    fn: (b: VoiceBackend) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (signal?.aborted) {
      throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
    }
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
        if (isAbortError(e, signal)) throw e;
        const err = e as Error & { modelMissing?: boolean; status?: number };
        const msg = String(err?.message ?? e);
        const isClientModelErr = err?.modelMissing === true || err?.status === 400 || err?.status === 404;
        const crashed = !isClientModelErr && (!backend?.isRunning() || GPU_CRASH_RE.test(msg));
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
    this.audioCppAutoFailed = false;
  }

  async transcribe(req: VoiceTranscribeRequest, pref: NativeVoiceBackendPref = this.activePreference()): Promise<VoiceTranscribeResult> {
    return this.runWithRetry(pref, req.model, 'asr', (b) => b.transcribe(req), req.signal);
  }

  async tts(req: VoiceTtsRequest, pref: NativeVoiceBackendPref = this.activePreference()): Promise<VoiceTtsResult> {
    return this.runWithRetry(pref, req.model, 'tts', (b) => b.tts(req), req.signal);
  }

  async warmup(opts: { asr?: string; tts?: string }, pref: NativeVoiceBackendPref = this.activePreference()) {
    return this.runWithRetry(pref, opts.asr ?? opts.tts, undefined, (b) => b.warmup(opts));
  }

  async models(pref: NativeVoiceBackendPref = this.activePreference()) {
    const id = resolveAutoBackend({ preference: pref, caps: this.capabilities(), audioCppFailed: this.audioCppAutoFailed }).backend;
    const b = this.getBackend(id);
    if (!b.isRunning()) return [];
    return b.models();
  }

  async voices(model?: string, pref: NativeVoiceBackendPref = this.activePreference()) {
    const id = resolveAutoBackend({ preference: pref, caps: this.capabilities(), model, kind: 'tts', audioCppFailed: this.audioCppAutoFailed }).backend;
    const b = this.getBackend(id);
    if (b.isRunning()) return b.voices(model);
    if (id === 'audiocpp') return b.voices(model);
    return { voices: [], default: null };
  }

  /** Tier-1 soft unload (or full stop when `{ stop: true }`). */
  async unload(opts: { stop?: boolean; backend?: NativeVoiceBackendPref } = {}) {
    const pref = opts.backend ?? this.activePreference();
    const id = resolveAutoBackend({ preference: pref, caps: this.capabilities(), audioCppFailed: this.audioCppAutoFailed }).backend;
    const b = this.getBackend(id);
    if (opts.stop) {
      await b.stop();
      this.clearIdleTimers();
      return { ok: true, stopped: true, unloaded: ['all'], rssMb: 0 };
    }
    if (!b.isRunning()) return { ok: true, stopped: false, unloaded: [], rssMb: 0 };
    const r = await b.unload();
    return { ...r, stopped: false };
  }

  /** Live health/RSS/EP/caps summary without spawning the daemon if it is currently asleep (0 MB RAM). */
  async status(pref: NativeVoiceBackendPref = this.activePreference()): Promise<
    VoiceHealth & { installed: boolean; forcedCpu: boolean; preference: NativeVoiceBackendPref; caps: VoiceCapabilities }
  > {
    const caps = this.capabilities();
    const resolved = resolveAutoBackend({ preference: pref, caps, audioCppFailed: this.audioCppAutoFailed });
    const b = this.getBackend(resolved.backend);
    const installed = b.isInstalled(this.engineRoot());
    const forcedCpu = this.isForcedCpu(resolved.backend);
    if (!b.isRunning()) {
      const profile = detectProfile(this.opts.env ?? process.env);
      return {
        ok: installed,
        running: false,
        installed,
        forcedCpu,
        preference: pref,
        caps,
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
      return { ...h, installed, forcedCpu, preference: pref, caps };
    } catch {
      const profile = detectProfile(this.opts.env ?? process.env);
      return {
        ok: false,
        running: b.isRunning(),
        installed,
        forcedCpu,
        preference: pref,
        caps,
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

  // ---------------------------------------------------------------- UX-SETUP1: silent background auto-bootstrap

  private readPersistedAutoSetup(stateFile: string): PersistedAutoSetupRecord | null {
    try {
      const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as Partial<PersistedAutoSetupRecord>;
      if (!raw || typeof raw !== 'object') return null;
      const validStates: NativeVoiceAutoSetupState[] = ['idle', 'installing', 'testing', 'ready', 'error'];
      const st = validStates.includes(raw.state as NativeVoiceAutoSetupState) ? (raw.state as NativeVoiceAutoSetupState) : 'idle';
      return {
        attempted: raw.attempted === true,
        state: st,
        ...(typeof raw.note === 'string' ? { note: raw.note } : {}),
        ...(raw.backend === 'onnx' || raw.backend === 'audiocpp' ? { backend: raw.backend } : {}),
        ...(typeof raw.startedAt === 'string' ? { startedAt: raw.startedAt } : {}),
        ...(typeof raw.finishedAt === 'string' ? { finishedAt: raw.finishedAt } : {}),
      };
    } catch {
      return null;
    }
  }

  private writePersistedAutoSetup(stateFile: string, rec: PersistedAutoSetupRecord): void {
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true, mode: 0o700 });
      const tmp = `${stateFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(rec, null, 2) + '\n', { mode: 0o600 });
      fs.renameSync(tmp, stateFile);
    } catch {
      // Never block or crash on persistence failures.
    }
  }

  /** Current status of background native voice auto-bootstrap (never triggers work or spawns daemons). */
  autoSetupStatus(stateFile?: string): NativeVoiceAutoSetupStatus {
    if (this.autoSetupState.state !== 'idle') return { ...this.autoSetupState };
    const sf = stateFile ?? this.autoSetupStateFile;
    if (sf) {
      const saved = this.readPersistedAutoSetup(sf);
      if (saved && saved.state !== 'idle') {
        const { attempted: _a, ...pub } = saved;
        return pub;
      }
    }
    return { state: 'idle' };
  }

  /** Live user-friendly bootstrap progress for Setup ("Setting things up…") and Chat mic pill (NAT-UX1). */
  bootstrapStatus(stateFile?: string): VoiceBootstrapStatus {
    const env = this.opts.env ?? process.env;
    const caps = this.capabilities();
    const engineSummary = voiceEngineSummary(caps);
    if (this.bootstrapState.state !== 'idle') {
      return { engineSummary, ...this.bootstrapState };
    }
    // Fast-path in automated tests / disabled auto-setup so existing setup flows never hang.
    if (env.KRIYA_VOICE_AUTO_SETUP === '0' || env.UPA_NO_AGENTS === '1') {
      return {
        state: 'ready',
        engineSummary,
        label: 'Everything is ready!',
        pct: 100,
      };
    }
    const sf = stateFile ?? this.autoSetupStateFile;
    if (sf) {
      const saved = this.readPersistedAutoSetup(sf);
      if (saved?.state === 'ready') {
        return { state: 'ready', engineSummary, label: 'Everything is ready!', pct: 100 };
      }
      if (saved?.state === 'error') {
        return {
          state: 'error',
          engineSummary,
          label: 'Voice setup paused — you can retry in Settings',
          pct: null,
          error: saved.note,
        };
      }
    }
    // If an engine is already installed on disk (e.g. pre-installed or upgrading), report ready cleanly.
    const root = this.engineRoot();
    if (this.getBackend(caps.recommendedBackend).isInstalled(root) || this.getBackend('onnx').isInstalled(root)) {
      return { state: 'ready', engineSummary, label: 'Everything is ready!', pct: 100 };
    }
    return { state: 'idle', engineSummary, label: 'Preparing local voice…', pct: null };
  }

  /**
   * Quiet, non-blocking, idempotent background native voice bootstrap (UX-SETUP1 / NAT-UX1):
   * detects CPU/GPU/RAM capabilities, sets backend='auto', installs the optimal engine(s) if absent
   * with live byte-level download progress, warms up default lightweight speech models, enables native voice,
   * and runs a real /health readiness check.
   */
  autoSetup(opts: AutoSetupNativeVoiceOptions = {}): Promise<NativeVoiceAutoSetupStatus> {
    const rt = opts.runtime ?? (process.env.KRIYA_RUNTIME === 'native' || config.runtime === 'native' ? 'native' : 'container');
    if (rt !== 'native') {
      return Promise.resolve({ state: 'idle' });
    }
    if (this.autoSetupPromise) return this.autoSetupPromise;

    const stateFile = opts.stateFile ?? this.autoSetupStateFile ?? path.join(paths.home, '.one', 'voice-autosetup.json');
    this.autoSetupStateFile = stateFile;

    if (!opts.force) {
      const saved = this.readPersistedAutoSetup(stateFile);
      if (saved?.attempted) {
        const { attempted: _a, ...pub } = saved;
        this.autoSetupState = pub;
        const caps = this.capabilities();
        const engineSummary = voiceEngineSummary(caps);
        this.bootstrapState =
          pub.state === 'ready'
            ? { state: 'ready', engineSummary, label: 'Everything is ready!', pct: 100 }
            : pub.state === 'error'
              ? { state: 'error', engineSummary, label: 'Voice setup paused — you can retry in Settings', pct: null, error: pub.note }
              : { state: 'idle', engineSummary, label: 'Preparing local voice…', pct: null };
        return Promise.resolve({ ...pub });
      }
    }

    const run = (async (): Promise<NativeVoiceAutoSetupStatus> => {
      const startedAt = new Date().toISOString();
      const caps = this.capabilities();
      const engineSummary = voiceEngineSummary(caps);
      const target = caps.recommendedBackend;
      const root = this.engineRoot();
      const env = this.opts.env ?? process.env;

      const setBootstrap = (patch: Partial<VoiceBootstrapStatus> & { state: VoiceBootstrapState; label: string }) => {
        this.bootstrapState = {
          engineSummary,
          pct: null,
          ...patch,
        };
      };

      const onInstallProgress = (p: InstallProgress) => {
        const downloadedBytes = p.downloadedBytes ?? p.loaded ?? 0;
        const totalBytes = p.totalBytes ?? p.total ?? 0;
        const downloadedMb = p.downloadedMb ?? Math.round((downloadedBytes / 1_000_000) * 10) / 10;
        const totalMb = p.totalMb ?? Math.round((totalBytes / 1_000_000) * 10) / 10;
        const rawPct = p.pct ?? (totalBytes > 0 ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : null);
        // Map engine download smoothly into 10..78% of overall bootstrap progress.
        const pct = rawPct !== null ? Math.max(10, Math.min(78, Math.round(10 + rawPct * 0.68))) : 15;
        const verb = p.state === 'extracting' ? 'Unpacking voice files…' : p.state === 'verifying' ? 'Verifying voice files…' : 'Downloading voice engine…';
        setBootstrap({
          state: 'downloading_engine',
          label: verb,
          pct,
          downloadedBytes,
          totalBytes,
          downloadedMb,
          totalMb,
        });
      };

      const doInstall = async (id: VoiceEngineBackendId, engineRoot: string): Promise<void> => {
        if (opts.installBackend) {
          await opts.installBackend(id, engineRoot, onInstallProgress);
          return;
        }
        if (id === 'audiocpp') {
          await installAudioCppEngine({ engineRoot, preferGpu: true, onProgress: onInstallProgress });
        } else {
          await installOnnxEngine({ engineRoot, onProgress: onInstallProgress });
        }
      };

      try {
        this.setActiveBackend('auto');
        setBootstrap({
          state: 'checking',
          label: 'Checking your computer for voice input & output…',
          pct: 5,
        });
        this.autoSetupState = {
          state: 'installing',
          backend: target,
          note: 'Preparing local voice in the background…',
          startedAt,
        };

        if (!this.getBackend(target).isInstalled(root)) {
          setBootstrap({ state: 'downloading_engine', label: 'Downloading voice engine…', pct: 10 });
          await doInstall(target, root);
        }
        // On Metal/Vulkan machines where audio.cpp is recommended, also quietly install ONNX Runtime
        // so ONNX-only models and transparent fallbacks work seamlessly.
        if (target === 'audiocpp' && !this.getBackend('onnx').isInstalled(root)) {
          await doInstall('onnx', root).catch((err) => {
            console.error(`voicehost: background ONNX fallback install skipped (${(err as Error).message})`);
          });
        }

        if (opts.onEnableNative) {
          await opts.onEnableNative({ backend: target, caps });
        }

        this.autoSetupState = {
          state: 'testing',
          backend: target,
          note: 'Checking voice readiness…',
          startedAt,
        };

        let readyBackend: VoiceEngineBackendId = target;
        let checked: VoiceBackend | null = null;
        try {
          setBootstrap({ state: 'testing', label: 'Testing voice readiness…', pct: 82 });
          checked = await this.ensureRunning(target);
          const h = await checked.health();
          if (!h?.ok) throw new Error(`${target} health check returned not ok`);
        } catch (primaryErr) {
          if (target === 'audiocpp' && this.getBackend('onnx').isInstalled(root)) {
            this.audioCppAutoFailed = true;
            await this.getBackend('audiocpp').stop().catch(() => {});
            checked = await this.ensureRunning('onnx');
            const h = await checked.health();
            if (!h?.ok) throw primaryErr;
            readyBackend = 'onnx';
          } else {
            throw primaryErr;
          }
        }

        // Warm up default lightweight speech models (ASR + TTS) in production runs so the first voice turn is instant.
        const shouldWarmup =
          opts.warmupModels !== undefined
            ? opts.warmupModels
            : !opts.installBackend && env.UPA_NO_AGENTS !== '1' && env.KRIYA_VOICE_AUTO_SETUP !== '0';
        if (shouldWarmup && checked) {
          setBootstrap({
            state: 'downloading_models',
            label: 'Downloading lightweight speech models…',
            pct: 86,
          });
          // Prefer ONNX for initial lightweight model warm-up if audio.cpp has no local GGUF yet.
          const warmupTarget =
            readyBackend === 'audiocpp' &&
            this.getBackend('onnx').isInstalled(root) &&
            !this.audioCppHasLocalModel(config.nativeVoice?.asr || 'moonshine-tiny', 'asr')
              ? await this.ensureRunning('onnx').catch(() => checked!)
              : checked;
          await warmupTarget
            .warmup({
              asr: config.nativeVoice?.asr && config.nativeVoice.asr !== 'auto' ? config.nativeVoice.asr : 'moonshine-tiny',
              tts: config.nativeVoice?.tts && config.nativeVoice.tts !== 'auto' ? config.nativeVoice.tts : 'kitten-nano',
            })
            .catch((err) => {
              console.error(`voicehost: background speech model warm-up skipped (${(err as Error).message})`);
            });
          setBootstrap({ state: 'testing', label: 'Testing voice readiness…', pct: 95 });
        }

        if (opts.stopAfterCheck && checked) {
          await checked.stop().catch(() => {});
        }

        const finishedAt = new Date().toISOString();
        const label = readyBackend === 'audiocpp' ? 'audio.cpp' : 'ONNX Runtime';
        const done: NativeVoiceAutoSetupStatus = {
          state: 'ready',
          backend: readyBackend,
          note: `Ready (${label} · ${caps.reason})`,
          startedAt,
          finishedAt,
        };
        this.autoSetupState = done;
        setBootstrap({ state: 'ready', label: 'Everything is ready!', pct: 100 });
        this.writePersistedAutoSetup(stateFile, { attempted: true, ...done });
        return { ...done };
      } catch (err) {
        const finishedAt = new Date().toISOString();
        const errMsg = (err as Error)?.message || String(err);
        const fail: NativeVoiceAutoSetupStatus = {
          state: 'error',
          backend: target,
          note: errMsg,
          startedAt,
          finishedAt,
        };
        this.autoSetupState = fail;
        setBootstrap({
          state: 'error',
          label: 'Voice setup paused — you can retry in Settings',
          pct: null,
          error: errMsg,
        });
        this.writePersistedAutoSetup(stateFile, { attempted: true, ...fail });
        return { ...fail };
      } finally {
        this.autoSetupPromise = null;
      }
    })();

    this.autoSetupPromise = run;
    return run;
  }
}

export const voiceHost = new VoiceHost({
  ensureBackend: async (id, engineRoot) => {
    if (config.runtime !== 'native' && process.env.KRIYA_RUNTIME !== 'native') return;
    if (id === 'onnx') await installOnnxEngine({ engineRoot });
  },
});

/** Trigger quiet, idempotent background native voice bootstrap on the singleton VoiceHost. */
export function autoSetupNativeVoice(opts: AutoSetupNativeVoiceOptions = {}): Promise<NativeVoiceAutoSetupStatus> {
  return voiceHost.autoSetup(opts);
}

// Guarantee zero orphan voice daemons when the main server exits.
process.on('exit', () => voiceHost.stopSync());
