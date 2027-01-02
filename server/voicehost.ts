import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config, paths, type NativeVoiceBackendPref } from './config.ts';
import { cpuBlocksNativeVoice, probeCpuFeatures, shortCpuName, type CpuFeatures } from './cpufeatures.ts';
import { AUDIOCPP_MODELS, AudioCppVoiceBackend } from './voicebackends/audiocpp.ts';
import { OnnxVoiceBackend } from './voicebackends/onnx.ts';
import { ASR_MODELS, TTS_MODELS } from '../web/browservoicelib.js';
import { VoiceBenchmark } from './voicebench.ts';
import { hardwareFromCaps } from './voicehw.ts';
import { detectProfile, selectExecutionProviders, type ModelDownloadProgress, type RamProfileId } from './voicedaemon/runtime.ts';
import { audioCppAssetFor, installAudioCppEngine, installOnnxEngine, onnxEngineVersion, voiceEngineRoot, VoiceEngineInstallError, type InstallProgress, type VoiceEngineBackendId } from './voiceengineinstall.ts';
import { type MissingRuntime, vcRuntimeMissing } from './winvcruntime.ts';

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
  /** Active on-demand or bootstrap model download progress, if any (NAT-UX3). */
  downloading?: ModelDownloadProgress | null;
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
  /** `ctl.signal` ends a long load (a slow download) early; a backend may ignore it. */
  warmup(opts: { asr?: string; tts?: string }, ctl?: { signal?: AbortSignal }): Promise<{ ok: boolean; loaded: string[]; rssMb: number }>;
  unload(): Promise<{ ok: boolean; unloaded: string[]; rssMb: number }>;
  /** `why` (e.g. "idle 2 min") is what a later error says about the stop. force: its requests had their time already. */
  stop(why?: string, opts?: { force?: boolean }): Promise<void>;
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
/** The error names the graphics path itself (not only "the connection broke"). */
const GPU_NAMED_RE = /directml|\bdml\b|dxgi_error_device|coreml|metal|vulkan|cuda|\btdr\b|device.*removed/i;
/** NAT-VOICEDISP1: the session was freed before this request could use it: load it again and ask once more. */
const DISPOSED_RE = /session already disposed/i;
/** The engine was stopping (or gone) when the request came: nothing of it ran. */
const NOT_RUN_RE = /voice engine is stopping|voice engine stopped before|ECONNREFUSED/i;
/** How long stopping a backend waits for the requests it is still answering. */
const STOP_WAIT_MS = 20_000;

export interface VoiceHostOptions {
  engineRoot?: () => string;
  modelsDir?: () => string;
  runtimeDir?: () => string;
  softIdleMs?: number;
  hardIdleMs?: number;
  /** NAT-VOICEDISP1: how long a stop waits for running requests (default 20 s). */
  stopWaitMs?: number;
  env?: NodeJS.ProcessEnv;
  /** Injectable capabilities override for tests. */
  detectCaps?: () => VoiceCapabilities;
  /** Optional on-demand backend installer (e.g. auto-install ONNX Runtime when audio.cpp fails under 'auto'). */
  ensureBackend?: (id: VoiceEngineBackendId, engineRoot: string) => Promise<void>;
  /** NAT-VOX3: this computer's processor (tests inject one; default cpufeatures.ts probeCpuFeatures, once per process). */
  probeCpu?: () => CpuFeatures;
  /** NAT-VOX3: where the native engine's crashes are counted (default <home>/.one/voice-native-crashes.json). */
  crashFile?: () => string;
  /** Windows: the Visual C++ runtime the engine needs and this PC lacks (tests inject it). */
  vcRuntime?: () => MissingRuntime | null;
  /** NAT-MACX64-ONNX: where "the engine has no build for this computer" is kept (default <home>/.one/voice-native-unavailable.json). */
  unavailableFile?: () => string;
  /** NAT-VOX2: the hardware probe + micro-benchmark behind 'auto' (tests inject one). */
  benchmark?: VoiceBenchmark;
}

/** NAT-VOX3: 'browser': the native engine is not used on this computer (no AVX, or it crashed twice); voice runs in the window. */
export type NativeVoiceAutoSetupState = 'idle' | 'installing' | 'testing' | 'ready' | 'error' | 'browser';

/** NAT-VOX3: why the native voice engine is not started on this computer. */
export interface NativeVoiceBlock {
  /** no-engine (NAT-MACX64-ONNX): the engine's install said it has no build for this computer (HTTP 409). */
  why: 'no-avx' | 'crashed' | 'no-engine' | 'no-runtime';
  /** no-runtime: what to install, from where (web/one/runtimecard.js). */
  needs?: MissingRuntime;
  /** The processor, short ("Intel Celeron J1900"), '' when unknown. */
  cpu: string;
  /** What Settings and the setup's voice step say. */
  message: string;
  /** crashed: how many, and the last exit ("0xC0000005, access violation"). */
  crashes?: number;
  exit?: string;
}

/** NAT-VOX3: this many native crashes of the voice engine (counted across server starts) and it isn't started again. */
export const NATIVE_CRASH_LIMIT = 2;
const WIN_CRASH: Record<number, string> = { 0xc0000005: 'access violation', 0xc000001d: 'illegal instruction', 0xc0000096: 'privileged instruction', 0xc00000fd: 'stack overflow', 0xc0000409: 'stack buffer overrun' };
const CRASH_SIGNALS = new Set(['SIGSEGV', 'SIGILL', 'SIGBUS', 'SIGFPE']);
/**
 * Did the native voice engine crash (not a JS error, not Kriya stopping it)? A Windows exception code (oldwindows:
 * 3221225477 = 0xC0000005, an access violation; 0xC000001D is what an AVX instruction on a pre-AVX CPU raises) or a
 * crash signal elsewhere.
 */
export function isNativeCrashExit(code: number | null, signal: string | null): boolean {
  if (signal && CRASH_SIGNALS.has(signal)) return true;
  return typeof code === 'number' && (code >>> 0) in WIN_CRASH;
}
/** "0xC0000005, access violation" / "SIGSEGV". */
export function nativeExitText(code: number | null, signal: string | null): string {
  if (signal) return signal;
  if (typeof code !== 'number') return 'no exit code';
  const u = code >>> 0;
  const hex = `0x${u.toString(16).toUpperCase().padStart(8, '0')}`;
  return WIN_CRASH[u] ? `${hex}, ${WIN_CRASH[u]}` : `code ${code}`;
}

export type VoiceBootstrapState =
  | 'browser'
  | 'idle'
  | 'checking'
  | 'downloading_engine'
  | 'downloading_models'
  | 'testing'
  | 'ready'
  | 'error';

export type VoiceBootstrapStepStatus = 'pending' | 'active' | 'done' | 'error';

export interface VoiceBootstrapStep {
  status: VoiceBootstrapStepStatus;
  label: string;
  detail: string;
}

export interface VoiceBootstrapSteps {
  engine: VoiceBootstrapStep;
  models: VoiceBootstrapStep;
  test: VoiceBootstrapStep;
}

export interface VoiceSelfTestResult {
  ok: boolean;
  skipped?: boolean;
  phrase?: string;
  transcript?: string;
  /** NAT-QA3: the transcript matches the phrase (selfTestHeard: a fuzzy match). */
  heard?: boolean;
  ttsModel?: string;
  asrModel?: string;
  audioBytes?: number;
  ms?: number;
  error?: string;
}

export interface VoiceBootstrapStatus {
  /** Windows: the Microsoft component to install before the native engine can run. */
  needs?: MissingRuntime;
  state: VoiceBootstrapState;
  engineSummary?: string;
  label: string;
  pct: number | null;
  downloadedBytes?: number;
  totalBytes?: number;
  downloadedMb?: number;
  totalMb?: number;
  error?: string;
  /** Structured per-stage checklist status for Setup UI (NAT-UX3). */
  steps?: VoiceBootstrapSteps;
  /** Active ASR and TTS models ensured by voice bootstrap (NAT-UX3). */
  models?: { asr: string; tts: string };
  /** Live TTS -> ASR round-trip self-test result (NAT-UX3). */
  selfTest?: VoiceSelfTestResult;
  /** True when fast-pathed in automated tests (KRIYA_VOICE_AUTO_SETUP=0 or UPA_NO_AGENTS=1). */
  fastPath?: boolean;
  /** Active on-demand model download progress (NAT-UX3). */
  downloading?: ModelDownloadProgress | null;
}

// NAT-QA3: no names in the phrase: speech-to-text heard "Hello from Kriya" as "Hello from Korea" (a name it doesn't
// know), and the setup page then showed "Verified (Hello from Korea)". Plain words come back as they were said.
export const VOICE_SELF_TEST_PHRASE = 'Hello, this is a voice test';

const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').split(/\s+/).filter(Boolean);
/**
 * Did speech-to-text hear the self-test phrase? A fuzzy match: at least 60% of the phrase's words, in any order
 * (a dropped "a", "test" heard as "tests", punctuation and case never fail it).
 */
export function selfTestHeard(transcript: string, phrase = VOICE_SELF_TEST_PHRASE): boolean {
  const want = words(phrase);
  const got = new Set(words(transcript).map((w) => w.replace(/s$/, '')));
  if (!want.length) return false;
  const hit = want.filter((w) => got.has(w.replace(/s$/, ''))).length;
  return hit / want.length >= 0.6;
}

/** NAT-VOX2: tell the ONNX daemon what 'auto' means (voicedaemon/server.ts; ignored on the low-RAM profile). */
export function autoModelEnv(auto: { asr: string; tts: string }): NodeJS.ProcessEnv {
  return { KRIYA_VOICE_AUTO_ASR: auto.asr, KRIYA_VOICE_AUTO_TTS: auto.tts };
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

/** Concise label naming which local voice engine was enabled (NAT-UX3). */
export function voiceEngineEnabledLabel(backend: VoiceEngineBackendId, caps: VoiceCapabilities): string {
  if (backend === 'audiocpp') {
    if (caps.os === 'darwin' && caps.arch === 'arm64' && caps.gpu.kind === 'metal') {
      return 'audio.cpp (Apple Silicon Metal)';
    }
    if (caps.gpu.available && caps.gpu.kind === 'vulkan') {
      return 'audio.cpp (Vulkan GPU)';
    }
    return 'audio.cpp';
  }
  return 'ONNX voice server';
}

/** Resolve the exact active ASR & TTS models that voicehost / voicedaemon use on the first turn (NAT-UX3). */
/** "Moonshine tiny (28 MB) for listening · Kitten TTS nano (23 MB) for speaking" (the catalogue's CPU download sizes). */
export function voiceModelsLine(m: { asr: string; tts: string }): string {
  const one = (list: Record<string, { label?: string; mb?: Record<string, number> }>, id: string) => {
    const e = list[id];
    const mb = e?.mb?.wasm ?? e?.mb?.webgpu;
    return `${e?.label ?? id}${mb ? ` (${mb} MB)` : ''}`;
  };
  return `${one(ASR_MODELS as never, m.asr)} for listening · ${one(TTS_MODELS as never, m.tts)} for speaking`;
}

export function resolveActiveVoiceModels(
  env: NodeJS.ProcessEnv = process.env,
  caps?: VoiceCapabilities,
  /** NAT-VOX2: what 'auto' means here (server/voiceselect.ts); else detectProfile's defaults. */
  auto?: { asr: string; tts: string },
): { asr: string; tts: string } {
  const totalBytes = caps ? Math.round(caps.ramGb * 1024 ** 3) : os.totalmem();
  const profile = detectProfile(env, totalBytes, undefined, caps?.os, caps?.arch);
  const asrCfg = config.nativeVoice?.asr?.trim();
  const ttsCfg = config.nativeVoice?.tts?.trim();
  const asr = asrCfg && asrCfg !== 'auto' ? asrCfg : (auto?.asr ?? profile.defaultAsr);
  const tts = ttsCfg && ttsCfg !== 'auto' ? ttsCfg : (auto?.tts ?? profile.defaultTts);
  return { asr, tts };
}

function buildReadySteps(
  saved: Partial<NativeVoiceAutoSetupStatus> | null,
  caps: VoiceCapabilities,
  models: { asr: string; tts: string },
): VoiceBootstrapSteps {
  const engineDetail = saved?.engineLabel || voiceEngineEnabledLabel(saved?.backend ?? caps.recommendedBackend, caps);
  const m = saved?.models ?? models;
  const testDetail = saved?.selfTest?.ok
    ? saved.selfTest.skipped
      ? 'Local voice ready'
      : saved.selfTest.transcript
        ? `Verified (“${saved.selfTest.transcript.slice(0, 48)}”)`
        : 'Speech synthesis & recognition verified'
    : 'Local voice ready';
  return {
    engine: {
      status: 'done',
      label: 'Installing & enabling local voice engine',
      detail: engineDetail,
    },
    models: {
      status: 'done',
      label: 'Downloading voice recognition & synthesis models',
      detail: `${m.asr} & ${m.tts} ready`,
    },
    test: {
      status: 'done',
      label: 'Testing voice recognition & speech synthesis',
      detail: testDetail,
    },
  };
}

export interface NativeVoiceAutoSetupStatus {
  state: NativeVoiceAutoSetupState;
  note?: string;
  backend?: VoiceEngineBackendId;
  engineLabel?: string;
  models?: { asr: string; tts: string };
  selfTest?: VoiceSelfTestResult;
  /** NAT-VOX1: what failed exactly (the step, the model, the URL and file, the HTTP status, the error code). */
  error?: VoiceSetupError;
  /** How many runs ended in an error (a network error is tried again at the next start, up to AUTO_SETUP_MAX_TRIES). */
  tries?: number;
  /** NAT-MACX64-ONNX: the ONNX engine version this run installed or tried (an error from another version is retried). */
  engineVersion?: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface VoiceSetupError {
  stage: 'engine' | 'models' | 'test';
  message: string;
  model?: string;
  url?: string;
  file?: string;
  status?: number;
  code?: string;
  /** A network error, a 5xx, a stall or a stopped engine: worth trying again later. */
  retryable: boolean;
}

/** NAT-VOX1: a failed voice setup that is worth another try is run again at the next server start, this many runs in all. */
export const AUTO_SETUP_MAX_TRIES = 3;
const RETRYABLE_RE = /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|ENETUNREACH|UND_ERR|socket hang up|other side closed|timed? ?out|aborted|no data for|broke off|stopped while|HTTP (408|429|5\d\d)|got \d+ bytes/i;

/** The exact error of a failed setup step, from the error a backend or the model mirror threw. */
export function setupError(stage: VoiceSetupError['stage'], err: unknown, model?: string): VoiceSetupError {
  const e = err as Error & { status?: number; url?: string; file?: string; code?: string; retryable?: boolean; cause?: { code?: string } };
  const message = e?.message || String(err);
  const url = e?.url || message.match(/\((https?:\/\/[^)\s]+)\)/)?.[1];
  const status = typeof e?.status === 'number' ? e.status : Number(message.match(/HTTP (\d{3})/)?.[1]) || undefined;
  const code = e?.code || e?.cause?.code;
  const file = e?.file || (url ? decodeURIComponent(url.split('/resolve/')[1]?.split('/').slice(1).join('/') ?? '') || undefined : undefined);
  return {
    stage,
    message,
    ...(model ? { model } : {}),
    ...(url ? { url } : {}),
    ...(file ? { file } : {}),
    ...(status ? { status } : {}),
    ...(code ? { code } : {}),
    retryable: typeof e?.retryable === 'boolean' ? e.retryable : RETRYABLE_RE.test(`${message} ${code ?? ''}`),
  };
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
  /** Warm up active ASR + TTS speech models during setup (defaults to true in real runs when no custom installer is injected). */
  warmupModels?: boolean;
  /** Run live TTS -> ASR round-trip self-test before marking ready (defaults to same as warmupModels; skipped in fast test env). */
  runSelfTest?: boolean;
  /** NAT-VOX2: run the computer test before the models (default: in real runs, i.e. no injected installer). */
  benchmark?: boolean;
  /** Optional explicit ASR / TTS model ids (mainly for deterministic tests). */
  asrModel?: string;
  ttsModel?: string;
  /** Stop the daemon immediately after the /health self-check (default false; idle timers sleep it automatically). */
  stopAfterCheck?: boolean;
}

interface PersistedAutoSetupRecord extends NativeVoiceAutoSetupStatus {
  attempted: boolean;
}

export class VoiceHost {
  private backends = new Map<VoiceEngineBackendId, VoiceBackend>();
  private activePref: NativeVoiceBackendPref = 'auto';
  private starting = new Map<VoiceEngineBackendId, Promise<VoiceBackend>>();
  /** NAT-VOICEDISP1: requests each backend answers now; a backend with one is never stopped under it. */
  private inflight = new Map<VoiceEngineBackendId, number>();
  private idleWaiters = new Map<VoiceEngineBackendId, Set<() => void>>();
  private stopping = new Map<VoiceEngineBackendId, Promise<void>>();
  /** Not wanted any more (a switch), but still answering: stopped by its last request. */
  private retired = new Set<VoiceEngineBackendId>();
  /** Times a backend was stopped although a request still ran (it had its time): that request is not asked again. */
  private cutOff = new Map<VoiceEngineBackendId, number>();
  /** Started on the processor only. */
  private startedOnCpu = new Map<VoiceEngineBackendId, boolean>();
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
  private activeDownload: ModelDownloadProgress | null = null;
  private autoSetupPromise: Promise<NativeVoiceAutoSetupStatus> | null = null;
  private autoSetupStateFile: string | null = null;
  /** NAT-VOX1: autoSetup ran (or looked at its saved state) in this process: a saved error is tried again only once per start. */
  private autoSetupLooked = false;

  /** NAT-VOX2: this computer's hardware, its voice test and the models 'auto' runs (server/voiceselect.ts). */
  readonly benchmark: VoiceBenchmark;

  constructor(opts: VoiceHostOptions = {}) {
    this.opts = opts;
    this.benchmark =
      opts.benchmark ??
      new VoiceBenchmark({
        stateFile: () => path.join(paths.home, '.one', 'voice-bench.json'),
        engineRoot: () => this.engineRoot(),
        // VOX1's lease: a turn or the setup in progress holds the voice host; the test waits for quiet.
        busy: () => this.activeRequests > 0 || !!this.autoSetupPromise,
        engineInstalled: () => this.getBackend('onnx').isInstalled(this.engineRoot()),
        nativeBlocked: () => this.nativeBlock()?.message ?? '',
        language: () => config.nativeVoice?.language || 'en',
        env: opts.env,
        // Given capabilities (tests, or a host told what it is): the selector sees the same machine.
        ...(opts.detectCaps ? { probe: () => hardwareFromCaps(this.capabilities()) } : {}),
      });
    this.registerBackend(new OnnxVoiceBackend());
    this.registerBackend(new AudioCppVoiceBackend());
  }

  registerBackend(b: VoiceBackend): void {
    this.backends.set(b.id, b);
    // NAT-VOX3: a native crash of the engine (the backend says when its process exited by itself) is counted.
    (b as { onExitItself?: (x: { code: number | null; signal: string | null }) => void }).onExitItself = (x) => this.noteNativeExit(b.id, x.code, x.signal);
  }

  // ---------------------------------------------------------------- NAT-VOX3: processors without AVX, native crashes

  /** This computer's processor (name, AVX, AVX2). */
  cpu(): CpuFeatures {
    return this.opts.probeCpu ? this.opts.probeCpu() : probeCpuFeatures({ env: this.opts.env ?? process.env });
  }

  private crashFile(): string {
    return this.opts.crashFile?.() ?? path.join(paths.home, '.one', 'voice-native-crashes.json');
  }

  private readCrashes(): { count: number; code: number | null; signal: string | null; at?: string } {
    try {
      const r = JSON.parse(fs.readFileSync(this.crashFile(), 'utf8'));
      return { count: Number.isInteger(r?.count) && r.count > 0 ? r.count : 0, code: typeof r?.code === 'number' ? r.code : null, signal: typeof r?.signal === 'string' ? r.signal : null, ...(typeof r?.at === 'string' ? { at: r.at } : {}) };
    } catch {
      return { count: 0, code: null, signal: null };
    }
  }

  /** Forget the counted crashes (the user retries the native engine, or it came up ready). */
  clearNativeCrashes(): void {
    try {
      fs.rmSync(this.crashFile(), { force: true });
    } catch {}
  }

  /** A backend's process exited by itself: a native crash is counted (kept across server starts). */
  noteNativeExit(id: VoiceEngineBackendId, code: number | null, signal: string | null): void {
    if (!isNativeCrashExit(code, signal)) return;
    const prev = this.readCrashes();
    const rec = { count: prev.count + 1, code, signal, backend: id, at: new Date().toISOString() };
    try {
      fs.mkdirSync(path.dirname(this.crashFile()), { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.crashFile(), JSON.stringify(rec, null, 2) + '\n', { mode: 0o600 });
    } catch {}
    console.error(
      `voicehost: the native voice engine crashed (${nativeExitText(code, signal)}), ${rec.count} of ${NATIVE_CRASH_LIMIT}` +
        (rec.count >= NATIVE_CRASH_LIMIT ? ': it is not started again on this computer; voice runs in the window (in-browser voice)' : ''),
    );
  }

  /** Why the native voice engine is not started on this computer (no AVX on x64, or it crashed twice), or null. */
  nativeBlock(): NativeVoiceBlock | null {
    const cpu = this.cpu();
    const name = shortCpuName(cpu.name);
    if (cpuBlocksNativeVoice(cpu)) {
      return {
        why: 'no-avx',
        cpu: name,
        message: `This processor${name ? ` (${name})` : ''} has no AVX, which the native voice engine needs: voice runs in this window instead (in-browser voice).`,
      };
    }
    const needs = this.opts.vcRuntime ? this.opts.vcRuntime() : vcRuntimeMissing();
    if (needs) {
      return {
        why: 'no-runtime',
        cpu: name,
        needs,
        message: 'Voice needs a free Microsoft component that this PC doesn’t have yet: until it is installed, voice runs in this window (in-browser voice). Settings → Voice has the link.',
      };
    }
    const c = this.readCrashes();
    if (c.count >= NATIVE_CRASH_LIMIT) {
      const exit = nativeExitText(c.code, c.signal);
      return {
        why: 'crashed',
        cpu: name,
        crashes: c.count,
        exit,
        message: `The native voice engine crashed twice on this computer (${exit}): voice runs in this window instead (in-browser voice). Settings → Voice → retry the setup to try it again.`,
      };
    }
    const u = this.readUnavailable();
    if (u) {
      return {
        why: 'no-engine',
        cpu: name,
        message: `The native voice engine can't be installed on this computer (${u.reason}): voice runs in this window instead (in-browser voice). Settings → Voice → retry the setup to try it again.`,
      };
    }
    return null;
  }

  // ---------------------------------------------------------------- NAT-MACX64-ONNX: no engine build for this computer

  private unavailableFile(): string {
    return this.opts.unavailableFile?.() ?? path.join(paths.home, '.one', 'voice-native-unavailable.json');
  }

  /** The saved "no engine build here", only while it is about the engine version this Kriya installs (an update retries). */
  private readUnavailable(): { reason: string; version: string } | null {
    try {
      const r = JSON.parse(fs.readFileSync(this.unavailableFile(), 'utf8'));
      if (typeof r?.reason !== 'string' || r.version !== onnxEngineVersion()) return null;
      return { reason: r.reason, version: r.version };
    } catch {
      return null;
    }
  }

  /** The engine's install said it has no build for this computer: voice moves to the window, with that reason. */
  noteEngineUnavailable(reason: string): void {
    try {
      fs.mkdirSync(path.dirname(this.unavailableFile()), { recursive: true, mode: 0o700 });
      const rec = { version: onnxEngineVersion(), platform: process.platform, arch: process.arch, reason, at: new Date().toISOString() };
      fs.writeFileSync(this.unavailableFile(), JSON.stringify(rec, null, 2) + '\n', { mode: 0o600 });
    } catch {}
  }

  clearEngineUnavailable(): void {
    try {
      fs.rmSync(this.unavailableFile(), { force: true });
    } catch {}
  }

  private blockedBootstrap(blk: NativeVoiceBlock, models: { asr: string; tts: string }): VoiceBootstrapStatus {
    return {
      state: 'browser',
      engineSummary: blk.message,
      label: 'Voice runs in this window (in-browser voice)',
      pct: 100,
      models,
      ...(blk.needs ? { needs: blk.needs } : {}),
      steps: {
        engine: { status: 'done', label: 'How voice runs here', detail: blk.message },
        models: { status: 'done', label: 'Voice models', detail: 'This window downloads them the first time you talk' },
        test: {
          status: 'done',
          label: 'Native voice engine',
          detail: blk.why === 'no-avx' ? 'Not used: it needs a processor with AVX' : blk.why === 'no-engine' ? 'Not installed: no build for this computer' : blk.why === 'no-runtime' ? 'Waits for the Microsoft component' : 'Not started again after two crashes',
        },
      },
    };
  }

  private loggedBlock = '';
  /** autoSetup's end when the native engine is not used here: saved, so the next start says the same at once. */
  private finishBlocked(stateFile: string, blk: NativeVoiceBlock, startedAt = new Date().toISOString()): NativeVoiceAutoSetupStatus {
    const models = resolveActiveVoiceModels(this.opts.env ?? process.env, this.capabilities());
    const st: NativeVoiceAutoSetupStatus = { state: 'browser', note: blk.message, models, startedAt, finishedAt: new Date().toISOString() };
    this.autoSetupState = st;
    this.bootstrapState = this.blockedBootstrap(blk, models);
    this.writePersistedAutoSetup(stateFile, { attempted: true, ...st });
    if (this.loggedBlock !== blk.message) {
      this.loggedBlock = blk.message;
      console.log(`voice setup: the native voice engine is not used here: ${blk.message}`);
    }
    return { ...st };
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
        if (this.backends.get(prevConcrete)?.isRunning()) void this.stopWhenIdle(prevConcrete).catch(() => {});
      }
    }
  }

  /** NAT-VOX2: the models 'auto' runs here (the measured choice, else the hardware table; the low-RAM row below 6 GB). */
  autoModels(): { asr: string; tts: string } {
    try {
      const s = this.benchmark.selection();
      return { asr: s.asr, tts: s.tts };
    } catch (e) {
      const p = detectProfile(this.opts.env ?? process.env);
      console.error(`voicehost: voice model selection failed (${(e as Error).message}); using ${p.defaultAsr} + ${p.defaultTts}`);
      return { asr: p.defaultAsr, tts: p.defaultTts };
    }
  }

  /**
   * NAT-MODELSAVE1: the model the ONNX engine runs for this setting ('auto' by name), and which build of its files.
   * Null: audio.cpp runs it (its own file is here, or it was chosen), or the ONNX engine doesn't have it.
   */
  onnxModel(kind: 'asr' | 'tts', model: string, pref: NativeVoiceBackendPref): { id: string; variant: 'webgpu' | 'wasm' } | null {
    const caps = this.capabilities();
    const by = resolveAutoBackend({ preference: pref, caps, model, kind, audioCppFailed: this.audioCppAutoFailed, audioCppHasLocalModel: this.audioCppHasLocalModel(model, kind) }).backend;
    if (by !== 'onnx') return null;
    const id = model && model !== 'auto' ? model : this.autoModels()[kind];
    const m = (kind === 'tts' ? TTS_MODELS : ASR_MODELS)[id as keyof typeof ASR_MODELS] as { kind?: string } | undefined;
    if (!m || m.kind === 'zonos' || m.kind === 'paradee') return null;
    // As voicedaemon/drivers.ts: only these two come in a build for the graphics card.
    if (m.kind !== 'whisper' && m.kind !== 'moonshine') return { id, variant: 'wasm' };
    const env = { ...process.env, ...(this.opts.env ?? {}) };
    const profile = detectProfile(env, Math.round(caps.ramGb * 1024 ** 3), undefined, caps.os, caps.arch);
    const ep = selectExecutionProviders(profile, { quantized: true, forceCpu: this.isForcedCpu('onnx'), env })[0];
    return { id, variant: (ep === 'cuda' || ep === 'dml') && profile.id !== 'low' ? 'webgpu' : 'wasm' };
  }

  /** The first setup, if it runs now, is over. */
  async setupDone(): Promise<void> {
    await this.autoSetupPromise?.catch(() => {});
  }

  /**
   * NAT-VOX2: "Re-test this computer". When the choice changes and the ONNX daemon is idle, it is stopped so the next
   * turn starts it with the new models (it never stops under a turn).
   */
  async retest() {
    const r = await this.benchmark.run();
    const onnx = this.backends.get('onnx');
    if (r.changed && onnx?.isRunning()) await this.stopWhenIdle('onnx').catch(() => {});
    return r;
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

    this.hardTimer = setTimeout(async () => {
      if (this.activeRequests > 0 || !backend.isRunning()) return;
      // NAT-VOX1: a daemon still downloading a model is not idle (it was stopped mid-file on oldwindows).
      if (await this.probeDaemonDownloading(backend)) return this.armIdleTimers(backend);
      if (this.activeRequests > 0 || !backend.isRunning()) return;
      void this.stopBackend(backend.id, `no voice use for ${Math.round(hardMs / 1000)} s`).catch(() => {});
    }, hardMs);
    this.hardTimer.unref();
  }

  // ---------------------------------------------------------------- NAT-VOICEDISP1: never stop a backend under a request

  /** Count a request on a backend while `fn` runs. */
  private async holding<T>(b: VoiceBackend, fn: () => Promise<T>): Promise<T> {
    this.inflight.set(b.id, (this.inflight.get(b.id) ?? 0) + 1);
    try {
      return await fn();
    } finally {
      const left = Math.max(0, (this.inflight.get(b.id) ?? 1) - 1);
      this.inflight.set(b.id, left);
      if (!left) {
        for (const wake of this.idleWaiters.get(b.id) ?? []) wake();
        this.idleWaiters.delete(b.id);
        if (this.retired.delete(b.id)) void this.stopBackend(b.id, 'another voice engine is used now').catch(() => {});
      }
    }
  }

  /** True when the backend answers nothing any more; false when that took longer than `ms`. */
  private whenIdle(id: VoiceEngineBackendId, ms: number): Promise<boolean> {
    if (!this.inflight.get(id)) return Promise.resolve(true);
    return new Promise((resolve) => {
      const set = this.idleWaiters.get(id) ?? new Set();
      this.idleWaiters.set(id, set);
      const wake = () => (clearTimeout(timer), resolve(true));
      const timer = setTimeout(() => (set.delete(wake), resolve(false)), ms);
      set.add(wake);
    });
  }

  /** Stop a backend once its requests ended (stopWaitMs at most, then all the same). Requests that come meanwhile wait for the stop. */
  private stopBackend(id: VoiceEngineBackendId, why?: string): Promise<void> {
    const now = this.stopping.get(id);
    if (now) return now;
    this.retired.delete(id);
    const waitMs = this.opts.stopWaitMs ?? STOP_WAIT_MS;
    const p = (async () => {
      await this.starting.get(id)?.catch(() => {});
      const idle = await this.whenIdle(id, waitMs);
      if (!idle) this.cutOff.set(id, (this.cutOff.get(id) ?? 0) + 1);
      if (!idle) console.error(`voicehost: ${id}: a request was still running after ${Math.round(waitMs / 1000)} s; stopping it anyway`);
      await this.getBackend(id).stop(why, { force: !idle });
    })().finally(() => this.stopping.delete(id));
    this.stopping.set(id, p);
    return p;
  }

  /** Stop a backend another one replaces: now when it is idle, else its last request does it (nobody waits for that). */
  private async stopWhenIdle(id: VoiceEngineBackendId): Promise<void> {
    if (this.inflight.get(id)) this.retired.add(id);
    else await this.stopBackend(id, 'another voice engine is used now');
  }

  /** Does this model already run on the processor here (so a crash is not the graphics path's)? */
  private runsOnCpu(id: VoiceEngineBackendId, model: string | undefined, kind: 'asr' | 'tts' | undefined): boolean {
    if (id !== 'onnx') return false;
    const caps = this.capabilities();
    const env = { ...process.env, ...(this.opts.env ?? {}) };
    const profile = detectProfile(env, Math.round(caps.ramGb * 1024 ** 3), undefined, caps.os, caps.arch);
    const wanted = model && model !== 'auto' ? model : kind ? this.autoModels()[kind] : '';
    const m = (kind === 'tts' ? TTS_MODELS : ASR_MODELS)[wanted as keyof typeof ASR_MODELS] as { kind?: string; dtype?: { wasm?: unknown } } | undefined;
    // As the drivers do (voicedaemon/drivers.ts): Kitten and Kokoro always, the quantized ones where no provider runs them.
    if (m?.kind === 'kitten' || m?.kind === 'kokoro') return true;
    const quantized = ['moonshine', 'whisper', 'rumble'].includes(m?.kind ?? '') || (typeof m?.dtype?.wasm === 'string' && /int4|int2|q4|q8/i.test(m.dtype.wasm));
    return selectExecutionProviders(profile, { quantized, env })[0] === 'cpu';
  }

  /** Lazy spawn coalescing: concurrent callers share one start promise. */
  async ensureRunning(backendId: VoiceEngineBackendId = this.activeBackendId()): Promise<VoiceBackend> {
    const b = this.getBackend(backendId);
    // NAT-VOX3: never start a native engine on a processor it can't run on, or one that crashed twice here.
    const blk = this.nativeBlock();
    if (blk) throw Object.assign(new Error(blk.message), { nativeBlocked: true, retryable: false });
    await this.stopping.get(backendId)?.catch(() => {});
    this.retired.delete(backendId);
    // Stop any other running backend when switching: now, or when its requests ended.
    for (const [id, other] of this.backends) {
      if (id !== backendId && other.isRunning()) await this.stopWhenIdle(id);
    }
    const starting = this.starting.get(backendId);
    if (starting) return starting;
    if (b.isRunning()) return b;

    const p = (async () => {
      const { softMs, hardMs } = this.idleDurations();
      const forceCpu = this.isForcedCpu(backendId);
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
        env: { ...(this.opts.env ?? {}), ...autoModelEnv(this.autoModels()) },
      });
      this.startedOnCpu.set(backendId, forceCpu);
      this.lastActivity = Date.now();
      this.armIdleTimers(b);
      return b;
    })().finally(() => this.starting.delete(backendId));

    this.starting.set(backendId, p);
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
      return this.runConcreteWithRetry('onnx', fn, signal, model, kind);
    }
    if (
      prefOrId === 'auto' &&
      backendId === 'onnx' &&
      !this.getBackend('onnx').isInstalled(this.engineRoot())
    ) {
      if (hasLocalGguf !== false && isAudioCppSupportedModel(model, kind) && this.getBackend('audiocpp').isInstalled(this.engineRoot())) {
        return this.runConcreteWithRetry('audiocpp', fn, signal, model, kind);
      }
      await this.ensureInstalled('onnx');
    }

    try {
      return await this.runConcreteWithRetry(backendId, fn, signal, model, kind);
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
          await this.stopWhenIdle('audiocpp').catch(() => {});
          return this.runConcreteWithRetry('onnx', fn, signal, model, kind);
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
        await this.stopWhenIdle('onnx').catch(() => {});
        return this.runConcreteWithRetry('audiocpp', fn, signal, model, kind);
      }
      throw e;
    }
  }

  private async runConcreteWithRetry<T>(
    backendId: VoiceEngineBackendId,
    fn: (b: VoiceBackend) => Promise<T>,
    signal?: AbortSignal,
    model?: string,
    kind?: 'asr' | 'tts',
  ): Promise<T> {
    if (signal?.aborted) {
      throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
    }
    this.activeRequests++;
    this.clearIdleTimers();
    let backend: VoiceBackend | null = null;
    // Did this request run on an engine started for the processor only? (Another request may move it there meanwhile.)
    let onCpu = false;
    let cuts = 0;
    const attempt = async (): Promise<T> => {
      do backend = await this.ensureRunning(backendId);
      while (this.stopping.has(backendId)); // a stop began between the start and here: start again after it
      const b = backend;
      onCpu = this.startedOnCpu.get(backendId) === true;
      cuts = this.cutOff.get(backendId) ?? 0;
      const res = await this.holding(b, () => fn(b));
      this.consecutiveFailures = 0;
      return res;
    };
    try {
      onCpu = this.isForcedCpu(backendId);
      try {
        return await attempt();
      } catch (e) {
        if (isAbortError(e, signal)) throw e;
        if ((e as { nativeBlocked?: boolean })?.nativeBlocked) throw e;
        // Kriya stopped the engine after waiting for this request: starting it again for it would undo the stop.
        if ((this.cutOff.get(backendId) ?? 0) !== cuts) throw e;
        const err = e as Error & { modelMissing?: boolean; status?: number };
        const msg = String(err?.message ?? e);
        const isClientModelErr = err?.modelMissing === true || err?.status === 400 || err?.status === 404;
        const b = backend as VoiceBackend | null;
        // One retry at most, for one of two reasons.
        try {
          if (!isClientModelErr && (DISPOSED_RE.test(msg) || NOT_RUN_RE.test(msg))) {
            console.error(`voicehost: ${backendId} failed (${msg}); asking once more`);
            if (b?.isRunning()) await b.unload().catch(() => {});
            return await attempt();
          }
          const crashed = !isClientModelErr && (!b?.isRunning() || GPU_CRASH_RE.test(msg));
          // On the processor already, the same again would only fail (or wait) twice.
          if (crashed && !onCpu && (GPU_NAMED_RE.test(msg) || !this.runsOnCpu(backendId, model, kind))) {
            console.error(`voicehost: ${backendId} failed (${msg}); retrying once with CPU execution provider`);
            this.forceCpuFallback.add(backendId);
            // Several requests may have crashed together: only the first finds the old engine still up.
            if (!this.startedOnCpu.get(backendId)) await this.stopBackend(backendId, 'moving to the processor').catch(() => {});
            return await attempt();
          }
        } catch (again) {
          if (!isAbortError(again, signal)) this.consecutiveFailures++;
          throw again;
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
    return this.consecutiveFailures >= 2 || !!this.nativeBlock();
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
      await this.stopBackend(id, 'stopped in Settings');
      this.clearIdleTimers();
      return { ok: true, stopped: true, unloaded: ['all'], rssMb: 0 };
    }
    if (!b.isRunning()) return { ok: true, stopped: false, unloaded: [], rssMb: 0 };
    if (!(await this.whenIdle(id, this.opts.stopWaitMs ?? STOP_WAIT_MS))) return { ok: false, stopped: false, unloaded: [], rssMb: 0 };
    const r = await b.unload();
    return { ...r, stopped: false };
  }

  /** Fetch live model download progress from a running ONNX voicedaemon /health endpoint (NAT-UX3). */
  private async probeDaemonDownloading(b: VoiceBackend, h?: VoiceHealth): Promise<ModelDownloadProgress | null> {
    if (h && h.downloading !== undefined) return h.downloading ?? null;
    if (!(b instanceof OnnxVoiceBackend) || !b.isRunning()) return null;
    const base = b.url();
    if (!base) return null;
    try {
      const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(1000) });
      if (!r.ok) return null;
      const j = (await r.json()) as { downloading?: ModelDownloadProgress | null };
      return j?.downloading ?? null;
    } catch {
      return null;
    }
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
      // Also check if ONNX daemon is running (e.g. under 'auto' when audio.cpp is recommended but ONNX handles ASR/TTS).
      const onnxB = this.backends.get('onnx');
      if (onnxB && onnxB !== b && onnxB.isRunning()) {
        const dl = await this.probeDaemonDownloading(onnxB);
        this.activeDownload = dl;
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
          downloading: dl,
        };
      }
      this.activeDownload = null;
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
        downloading: null,
      };
    }
    try {
      const h = await b.health();
      const dl = await this.probeDaemonDownloading(b, h);
      this.activeDownload = dl;
      return { ...h, downloading: dl, installed, forcedCpu, preference: pref, caps };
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
        downloading: null,
      };
    }
  }

  async stop(): Promise<void> {
    this.clearIdleTimers();
    await Promise.all([...this.backends.keys()].map((id) => this.stopBackend(id).catch(() => {})));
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
      const validStates: NativeVoiceAutoSetupState[] = ['idle', 'installing', 'testing', 'ready', 'error', 'browser'];
      const st = validStates.includes(raw.state as NativeVoiceAutoSetupState) ? (raw.state as NativeVoiceAutoSetupState) : 'idle';
      return {
        attempted: raw.attempted === true,
        state: st,
        ...(typeof raw.note === 'string' ? { note: raw.note } : {}),
        ...(raw.backend === 'onnx' || raw.backend === 'audiocpp' ? { backend: raw.backend } : {}),
        ...(typeof raw.engineLabel === 'string' ? { engineLabel: raw.engineLabel } : {}),
        ...(raw.models && typeof raw.models.asr === 'string' && typeof raw.models.tts === 'string' ? { models: { asr: raw.models.asr, tts: raw.models.tts } } : {}),
        ...(raw.selfTest && typeof raw.selfTest === 'object' && typeof raw.selfTest.ok === 'boolean' ? { selfTest: raw.selfTest } : {}),
        ...(raw.error && typeof raw.error === 'object' && typeof raw.error.message === 'string' ? { error: raw.error } : {}),
        ...(Number.isInteger(raw.tries) && (raw.tries as number) > 0 ? { tries: raw.tries } : {}),
        ...(typeof raw.engineVersion === 'string' ? { engineVersion: raw.engineVersion } : {}),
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

  /** Live user-friendly bootstrap progress for Setup ("Setting things up…") and Chat mic pill (NAT-UX1 / NAT-UX3). */
  bootstrapStatus(stateFile?: string): VoiceBootstrapStatus {
    const env = this.opts.env ?? process.env;
    const caps = this.capabilities();
    const engineSummary = voiceEngineSummary(caps);
    const activeModels = resolveActiveVoiceModels(env, caps, this.autoModels());

    // Mid-chat on-demand model download takes immediate precedence so the Chat pill never looks frozen (NAT-UX3).
    if (this.activeDownload && this.bootstrapState.state !== 'downloading_engine' && this.bootstrapState.state !== 'downloading_models') {
      const dl = this.activeDownload;
      const what = dl.kind === 'tts' ? 'voice model' : 'speech model';
      return {
        state: 'downloading_models',
        engineSummary,
        label: `Downloading ${what} (${dl.label})…`,
        pct: dl.pct,
        downloadedBytes: dl.downloadedBytes,
        totalBytes: dl.totalBytes,
        downloadedMb: dl.downloadedMb,
        totalMb: dl.totalMb,
        downloading: dl,
        models: activeModels,
        steps: {
          engine: { status: 'done', label: 'Installing & enabling local voice engine', detail: voiceEngineEnabledLabel(caps.recommendedBackend, caps) },
          models: { status: 'active', label: 'Downloading voice recognition & synthesis models', detail: `Downloading ${dl.label}…` },
          test: { status: 'done', label: 'Testing voice recognition & speech synthesis', detail: 'Local voice ready' },
        },
      };
    }

    if (this.bootstrapState.state !== 'idle') {
      return { engineSummary, models: activeModels, ...this.bootstrapState };
    }
    const blk = this.nativeBlock();
    if (blk) return this.blockedBootstrap(blk, activeModels);
    // Fast-path in automated tests / disabled auto-setup so existing setup flows never hang.
    if (env.KRIYA_VOICE_AUTO_SETUP === '0' || env.UPA_NO_AGENTS === '1') {
      return {
        state: 'ready',
        engineSummary,
        label: 'Everything is ready!',
        pct: 100,
        fastPath: true,
        models: activeModels,
        steps: buildReadySteps({ selfTest: { ok: true, skipped: true } }, caps, activeModels),
      };
    }
    const sf = stateFile ?? this.autoSetupStateFile;
    if (sf) {
      const saved = this.readPersistedAutoSetup(sf);
      if (saved?.state === 'ready') {
        return {
          state: 'ready',
          engineSummary,
          label: 'Everything is ready!',
          pct: 100,
          models: saved.models ?? activeModels,
          selfTest: saved.selfTest,
          steps: buildReadySteps(saved, caps, activeModels),
        };
      }
      if (saved?.state === 'error') {
        return {
          state: 'error',
          engineSummary,
          label: 'Voice setup paused — you can retry in Settings',
          pct: null,
          error: saved.note,
          models: saved.models ?? activeModels,
          selfTest: saved.selfTest,
          steps: {
            engine: {
              status: saved.engineLabel ? 'done' : 'error',
              label: 'Installing & enabling local voice engine',
              detail: saved.engineLabel || saved.note || 'Could not install voice engine',
            },
            models: {
              status: saved.selfTest?.ok === false ? 'done' : saved.engineLabel ? 'error' : 'pending',
              label: 'Downloading voice recognition & synthesis models',
              detail: saved.selfTest?.ok === false ? `${(saved.models ?? activeModels).asr} & ${(saved.models ?? activeModels).tts} ready` : saved.note || 'Waiting…',
            },
            test: {
              status: saved.selfTest?.ok === false ? 'error' : 'pending',
              label: 'Testing voice recognition & speech synthesis',
              detail: saved.selfTest?.error || 'Waiting…',
            },
          },
        };
      }
    }
    // If an engine is already installed on disk (e.g. pre-installed or upgrading), report ready cleanly.
    const root = this.engineRoot();
    if (this.getBackend(caps.recommendedBackend).isInstalled(root) || this.getBackend('onnx').isInstalled(root)) {
      return {
        state: 'ready',
        engineSummary,
        label: 'Everything is ready!',
        pct: 100,
        models: activeModels,
        steps: buildReadySteps(null, caps, activeModels),
      };
    }
    return {
      state: 'idle',
      engineSummary,
      label: 'Preparing local voice…',
      pct: null,
      models: activeModels,
      steps: {
        engine: { status: 'pending', label: 'Installing & enabling local voice engine', detail: engineSummary },
        models: { status: 'pending', label: 'Downloading voice recognition & synthesis models', detail: 'Waiting…' },
        test: { status: 'pending', label: 'Testing voice recognition & speech synthesis', detail: 'Waiting…' },
      },
    };
  }

  /**
   * Quiet, non-blocking, idempotent background native voice bootstrap (UX-SETUP1 / NAT-UX1 / NAT-UX3):
   * detects CPU/GPU/RAM capabilities, sets backend='auto', installs the optimal engine(s) if absent
   * with live byte-level download progress, downloads & warms BOTH active ASR and TTS models with live progress,
   * enables native voice, and runs a real TTS -> ASR round-trip self-test before marking ready.
   */
  autoSetup(opts: AutoSetupNativeVoiceOptions = {}): Promise<NativeVoiceAutoSetupStatus> {
    const rt = opts.runtime ?? (process.env.KRIYA_RUNTIME === 'native' || config.runtime === 'native' ? 'native' : 'container');
    if (rt !== 'native') {
      return Promise.resolve({ state: 'idle' });
    }
    if (this.autoSetupPromise) return this.autoSetupPromise;

    const stateFile = opts.stateFile ?? this.autoSetupStateFile ?? path.join(paths.home, '.one', 'voice-autosetup.json');
    this.autoSetupStateFile = stateFile;

    // NAT-VOX3: no native engine (nor its 185 MB download) on a processor without AVX, nor after two native crashes
    // (oldwindows: 0xC0000005 at two starts). Retrying in Settings (force) forgets the crashes, never the processor.
    if (opts.force) {
      this.clearNativeCrashes();
      this.clearEngineUnavailable();
    }
    const blocked = this.nativeBlock();
    if (blocked) {
      this.autoSetupLooked = true;
      return Promise.resolve(this.finishBlocked(stateFile, blocked));
    }

    const firstLook = !this.autoSetupLooked;
    this.autoSetupLooked = true;
    const savedBefore = this.readPersistedAutoSetup(stateFile);
    // NAT-VOX1: a setup that failed on a network error (oldwindows: "fetch failed") is tried again once per server
    // start, AUTO_SETUP_MAX_TRIES runs in all, instead of showing the old error for ever. Within one run: no retry spam.
    // NAT-MACX64-ONNX: an engine install that failed for an engine version this Kriya no longer installs (Intel Macs:
    // "onnxruntime-node@v1.31.1 has no prebuilt binary for darwin/x64" before 1.19.2) is run again, once.
    const engineChanged =
      firstLook && savedBefore?.state === 'error' && savedBefore.error?.stage === 'engine' && savedBefore.engineVersion !== onnxEngineVersion();
    const retryNow =
      engineChanged ||
      (firstLook &&
        savedBefore?.state === 'error' &&
        (savedBefore.tries ?? 1) < AUTO_SETUP_MAX_TRIES &&
        (savedBefore.error ? savedBefore.error.retryable : RETRYABLE_RE.test(savedBefore.note ?? '')));
    if (retryNow) console.log(`voice setup: the last try failed (${savedBefore!.note}); trying again (${(savedBefore!.tries ?? 1) + 1}/${AUTO_SETUP_MAX_TRIES})`);
    if (!opts.force && !retryNow) {
      const saved = savedBefore;
      // NAT-VOX3: a saved 'browser' (blocked then) that no longer applies (the crashes were forgotten) runs again.
      if (saved?.attempted && saved.state !== 'browser') {
        const { attempted: _a, ...pub } = saved;
        this.autoSetupState = pub;
        const caps = this.capabilities();
        const env = this.opts.env ?? process.env;
        const engineSummary = voiceEngineSummary(caps);
        const models = pub.models ?? resolveActiveVoiceModels(env, caps, this.autoModels());
        this.bootstrapState =
          pub.state === 'ready'
            ? {
                state: 'ready',
                engineSummary,
                label: 'Everything is ready!',
                pct: 100,
                models,
                selfTest: pub.selfTest,
                steps: buildReadySteps(pub, caps, models),
              }
            : pub.state === 'error'
              ? {
                  state: 'error',
                  engineSummary,
                  label: 'Voice setup paused — you can retry in Settings',
                  pct: null,
                  error: pub.note,
                  models,
                  selfTest: pub.selfTest,
                }
              : { state: 'idle', engineSummary, label: 'Preparing local voice…', pct: null, models };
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
      const resolvedDefaults = resolveActiveVoiceModels(env, caps, this.autoModels());
      const pick = (m: string | undefined) => (m?.trim() && m.trim() !== 'auto' ? m.trim() : '');
      let activeAsr = pick(opts.asrModel) || resolvedDefaults.asr;
      let activeTts = pick(opts.ttsModel) || resolvedDefaults.tts;
      const activeModels = { asr: activeAsr, tts: activeTts };

      const steps: VoiceBootstrapSteps = {
        engine: {
          status: 'active',
          label: 'Installing & enabling local voice engine',
          detail: engineSummary,
        },
        models: {
          status: 'pending',
          // The founder: the setup says which models it downloads, and how big they are.
          label: `Downloading the voice models: ${voiceModelsLine(activeModels)}`,
          detail: 'Waiting…',
        },
        test: {
          status: 'pending',
          label: 'Testing voice recognition & speech synthesis',
          detail: 'Waiting…',
        },
      };

      let enabledEngineLabel = voiceEngineEnabledLabel(target, caps);
      let selfTestResult: VoiceSelfTestResult | undefined;

      const cloneSteps = (): VoiceBootstrapSteps => ({
        engine: { ...steps.engine },
        models: { ...steps.models },
        test: { ...steps.test },
      });

      const setBootstrap = (patch: Partial<VoiceBootstrapStatus> & { state: VoiceBootstrapState; label: string }) => {
        this.bootstrapState = {
          engineSummary,
          models: activeModels,
          pct: null,
          ...patch,
          steps: cloneSteps(),
        };
      };

      const onInstallProgress = (p: InstallProgress) => {
        const downloadedBytes = p.downloadedBytes ?? p.loaded ?? 0;
        const totalBytes = p.totalBytes ?? p.total ?? 0;
        const downloadedMb = p.downloadedMb ?? Math.round((downloadedBytes / 1_000_000) * 10) / 10;
        const totalMb = p.totalMb ?? Math.round((totalBytes / 1_000_000) * 10) / 10;
        const rawPct = p.pct ?? (totalBytes > 0 ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : null);
        // Map engine download smoothly into 10..45% of overall bootstrap progress.
        const pct = rawPct !== null ? Math.max(10, Math.min(45, Math.round(10 + rawPct * 0.35))) : 15;
        const verb = p.state === 'extracting' ? 'Unpacking voice engine…' : p.state === 'verifying' ? 'Verifying voice engine…' : 'Downloading voice engine…';
        steps.engine.status = 'active';
        steps.engine.detail = totalMb > 0 ? `${verb} (${downloadedMb.toFixed(1)} / ${totalMb.toFixed(1)} MB)` : verb;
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

      // NAT-VOX1: the whole setup counts as voice use, so the idle timers never stop the daemon under its download
      // (oldwindows: the low-RAM profile's 2-min timer ended the daemon mid-file: "fetch failed").
      this.activeRequests++;
      this.clearIdleTimers();
      let stage: VoiceSetupError['stage'] = 'engine';
      let stageModel: string | undefined;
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

        // NAT-VOX2: test this computer once (a few seconds, its own process) before any model is downloaded, so
        // 'auto' downloads the measured choice. Skippable (KRIYA_VOICE_BENCH=0); a failed test leaves the table's.
        const shouldBench = opts.benchmark ?? (!opts.installBackend && env.UPA_NO_AGENTS !== '1' && env.KRIYA_VOICE_AUTO_SETUP !== '0');
        if (shouldBench && !this.benchmark.lastBench()) {
          setBootstrap({ state: 'checking', label: 'Testing this computer’s speed for voice…', pct: 46 });
          const b = await this.benchmark.run({ fromSetup: true }).catch((e) => ({ ok: false, skipped: (e as Error).message }) as { ok: boolean; skipped?: string });
          if (!b.ok) console.log(`voice setup: computer test skipped (${b.skipped ?? 'no result'}); using the hardware table`);
          const auto = resolveActiveVoiceModels(env, caps, this.autoModels());
          activeAsr = pick(opts.asrModel) || auto.asr;
          activeTts = pick(opts.ttsModel) || auto.tts;
          activeModels.asr = activeAsr;
          activeModels.tts = activeTts;
        }

        this.autoSetupState = {
          state: 'testing',
          backend: target,
          note: 'Checking voice engine…',
          startedAt,
        };

        let readyBackend: VoiceEngineBackendId = target;
        let checked: VoiceBackend | null = null;
        try {
          steps.engine.detail = `Starting ${voiceEngineEnabledLabel(target, caps)}…`;
          setBootstrap({ state: 'downloading_engine', label: 'Starting local voice engine…', pct: 46 });
          checked = await this.ensureRunning(target);
          const h = await checked.health();
          if (!h?.ok) throw new Error(`${target} health check returned not ok`);
        } catch (primaryErr) {
          if (target === 'audiocpp' && this.getBackend('onnx').isInstalled(root)) {
            this.audioCppAutoFailed = true;
            await this.stopWhenIdle('audiocpp').catch(() => {});
            checked = await this.ensureRunning('onnx');
            const h = await checked.health();
            if (!h?.ok) throw primaryErr;
            readyBackend = 'onnx';
          } else {
            throw primaryErr;
          }
        }

        enabledEngineLabel = voiceEngineEnabledLabel(readyBackend, caps);
        steps.engine.status = 'done';
        steps.engine.detail = enabledEngineLabel;
        stage = 'models';

        // Stage 2 (NAT-UX3): Download & warm BOTH active ASR and TTS models with live byte-level progress.
        const shouldWarmup =
          opts.warmupModels !== undefined
            ? opts.warmupModels
            : !opts.installBackend && env.UPA_NO_AGENTS !== '1' && env.KRIYA_VOICE_AUTO_SETUP !== '0';
        const shouldSelfTest =
          opts.runSelfTest !== undefined
            ? opts.runSelfTest
            : shouldWarmup;

        // Resolve the exact backends voicehost will route ASR and TTS to on the very first turn.
        const resolveTurnBackend = async (modelId: string, kind: 'asr' | 'tts'): Promise<VoiceBackend> => {
          const res = resolveAutoBackend({
            preference: 'auto',
            caps,
            model: modelId,
            kind,
            audioCppFailed: this.audioCppAutoFailed,
            audioCppHasLocalModel: this.audioCppHasLocalModel(modelId, kind),
          });
          if (res.backend === 'onnx' && this.getBackend('onnx').isInstalled(root)) {
            return this.ensureRunning('onnx');
          }
          if (res.backend === 'audiocpp' && this.getBackend('audiocpp').isInstalled(root)) {
            return this.ensureRunning('audiocpp');
          }
          return checked!;
        };

        let asrBackend: VoiceBackend = checked!;
        let ttsBackend: VoiceBackend = checked!;

        if (shouldWarmup && checked) {
          steps.models.status = 'active';
          steps.models.detail = `Preparing ${activeAsr} & ${activeTts}…`;
          setBootstrap({
            state: 'downloading_models',
            label: 'Downloading voice recognition & synthesis models…',
            pct: 50,
          });

          asrBackend = await resolveTurnBackend(activeAsr, 'asr');
          ttsBackend = asrBackend.id === 'onnx' && resolveAutoBackend({
            preference: 'auto',
            caps,
            model: activeTts,
            kind: 'tts',
            audioCppFailed: this.audioCppAutoFailed,
            audioCppHasLocalModel: this.audioCppHasLocalModel(activeTts, 'tts'),
          }).backend === 'onnx'
            ? asrBackend
            : await resolveTurnBackend(activeTts, 'tts');

          // Poll voicedaemon /health while models download so Setup & Chat show real byte-level MB / %.
          let pollTimer: ReturnType<typeof setInterval> | null = null;
          // NAT-VOX1: no fixed time limit on a download; a load that shows no progress for stallMs is ended (backstop:
          // the mirror itself retries a stalled file and gives up after 4 tries with the exact error).
          const stallMs = Number(env.KRIYA_VOICE_SETUP_STALL_MS) > 0 ? Number(env.KRIYA_VOICE_SETUP_STALL_MS) : 15 * 60_000;
          let warmAbort = new AbortController();
          let lastMove = Date.now();
          let lastBytes = -1;
          const pollTargets = [...new Set([asrBackend, ttsBackend])];
          const startModelPoll = (stageIndex: 0 | 1, totalStages: 1 | 2) => {
            if (pollTimer) clearInterval(pollTimer);
            pollTimer = setInterval(async () => {
              if (Date.now() - lastMove > stallMs && !warmAbort.signal.aborted) {
                warmAbort.abort(new Error(`no progress for ${Math.round(stallMs / 60_000)} min while preparing ${stageModel ?? 'the voice models'}`));
              }
              for (const b of pollTargets) {
                const dl = await this.probeDaemonDownloading(b);
                if (!dl) continue;
                if (dl.downloadedBytes !== lastBytes) {
                  lastBytes = dl.downloadedBytes;
                  lastMove = Date.now();
                }
                this.activeDownload = dl;
                const rawPct = dl.pct ?? 0;
                const base = totalStages === 2 ? (stageIndex === 0 ? 50 : 68) : 50;
                const span = totalStages === 2 ? 18 : 36;
                const overallPct = Math.max(base, Math.min(86, Math.round(base + (rawPct / 100) * span)));
                const what = dl.kind === 'tts' ? 'speech synthesis model' : 'speech recognition model';
                const detail =
                  dl.totalMb > 0
                    ? `Downloading ${what} (${dl.label}) · ${dl.downloadedMb.toFixed(1)} / ${dl.totalMb.toFixed(1)} MB`
                    : `Downloading ${what} (${dl.label})…`;
                steps.models.detail = detail;
                setBootstrap({
                  state: 'downloading_models',
                  label: `Downloading ${what}…`,
                  pct: overallPct,
                  downloadedBytes: dl.downloadedBytes,
                  totalBytes: dl.totalBytes,
                  downloadedMb: dl.downloadedMb,
                  totalMb: dl.totalMb,
                  downloading: dl,
                });
                break;
              }
            }, 400);
            pollTimer.unref();
          };

          const warmWithFallback = async (b: VoiceBackend, req: { asr?: string; tts?: string }): Promise<VoiceBackend> => {
            stageModel = req.asr ?? req.tts;
            warmAbort = new AbortController();
            lastMove = Date.now();
            try {
              await this.holding(b, () => b.warmup(req, { signal: warmAbort.signal }));
              return b;
            } catch (warmErr) {
              if (b.id === 'audiocpp' && this.getBackend('onnx').isInstalled(root)) {
                this.audioCppAutoFailed = true;
                const onnxB = await this.ensureRunning('onnx');
                await this.holding(onnxB, () => onnxB.warmup(req, { signal: warmAbort.signal }));
                return onnxB;
              }
              throw warmErr;
            }
          };

          try {
            if (asrBackend === ttsBackend) {
              startModelPoll(0, 2);
              asrBackend = await warmWithFallback(asrBackend, { asr: activeAsr });
              ttsBackend = asrBackend;
              steps.models.detail = `${activeAsr} ready · preparing ${activeTts}…`;
              setBootstrap({
                state: 'downloading_models',
                label: 'Downloading speech synthesis model…',
                pct: 68,
              });
              startModelPoll(1, 2);
              ttsBackend = await warmWithFallback(ttsBackend, { tts: activeTts });
              asrBackend = ttsBackend;
            } else {
              startModelPoll(0, 2);
              asrBackend = await warmWithFallback(asrBackend, { asr: activeAsr });
              steps.models.detail = `${activeAsr} ready · preparing ${activeTts}…`;
              setBootstrap({
                state: 'downloading_models',
                label: 'Downloading speech synthesis model…',
                pct: 68,
              });
              startModelPoll(1, 2);
              ttsBackend = await warmWithFallback(ttsBackend, { tts: activeTts });
            }
          } finally {
            if (pollTimer) clearInterval(pollTimer);
            this.activeDownload = null;
          }

          steps.models.status = 'done';
          steps.models.detail = `${activeAsr} & ${activeTts} ready`;
          if (asrBackend.id === 'onnx' && ttsBackend.id === 'onnx' && readyBackend === 'audiocpp' && this.audioCppAutoFailed) {
            readyBackend = 'onnx';
            enabledEngineLabel = voiceEngineEnabledLabel(readyBackend, caps);
            steps.engine.detail = enabledEngineLabel;
          }
        } else {
          steps.models.status = 'done';
          steps.models.detail = `${activeAsr} & ${activeTts} ready`;
        }

        // Stage 3 (NAT-UX3): Real live sample TTS -> ASR round-trip self-test before marking ready.
        stage = 'test';
        stageModel = undefined;
        if (shouldSelfTest && checked) {
          steps.test.status = 'active';
          steps.test.detail = 'Synthesizing & recognizing test sample…';
          setBootstrap({
            state: 'testing',
            label: 'Testing voice recognition & speech synthesis…',
            pct: 90,
          });
          const t0 = Date.now();
          try {
            // As a real request runs: one that fails on the graphics card moves to the processor.
            const ttsRes = await this.runConcreteWithRetry(ttsBackend.id, (b) => b.tts({
              text: VOICE_SELF_TEST_PHRASE,
              model: activeTts,
              language: config.nativeVoice?.language || 'en',
            }), undefined, activeTts, 'tts');
            const audio = ttsRes?.audio;
            const isBareWavHeader =
              Buffer.isBuffer(audio) &&
              audio.length >= 44 &&
              audio.subarray(0, 4).toString('ascii') === 'RIFF' &&
              audio.length <= 44;
            if (!Buffer.isBuffer(audio) || audio.length === 0 || isBareWavHeader) {
              throw new Error('speech synthesis self-test returned empty audio');
            }
            steps.test.detail = 'Verifying speech recognition on test sample…';
            setBootstrap({
              state: 'testing',
              label: 'Testing voice recognition & speech synthesis…',
              pct: 95,
            });
            const asrRes = await this.runConcreteWithRetry(asrBackend.id, (b) => b.transcribe({
              audio,
              mime: ttsRes.type || 'audio/wav',
              ext: 'wav',
              model: activeAsr,
              language: config.nativeVoice?.language || 'en',
            }), undefined, activeAsr, 'asr');
            const transcript = String(asrRes?.text ?? '').trim();
            if (!transcript) {
              throw new Error('speech recognition self-test returned empty transcript');
            }
            selfTestResult = {
              ok: true,
              phrase: VOICE_SELF_TEST_PHRASE,
              transcript,
              heard: selfTestHeard(transcript),
              ttsModel: ttsRes.model || activeTts,
              asrModel: asrRes.model || activeAsr,
              audioBytes: audio.length,
              ms: Date.now() - t0,
            };
            steps.test.status = 'done';
            steps.test.detail = `Verified (“${transcript.slice(0, 48)}”)`;
          } catch (testErr) {
            const msg = (testErr as Error)?.message || String(testErr);
            selfTestResult = {
              ok: false,
              phrase: VOICE_SELF_TEST_PHRASE,
              ttsModel: activeTts,
              asrModel: activeAsr,
              error: msg,
              ms: Date.now() - t0,
            };
            steps.test.status = 'error';
            steps.test.detail = msg;
            throw testErr;
          }
        } else {
          selfTestResult = { ok: true, skipped: true };
          steps.test.status = 'done';
          steps.test.detail = 'Local voice readiness check passed';
        }

        if (opts.stopAfterCheck) {
          for (const b of new Set([checked, asrBackend, ttsBackend].filter(Boolean) as VoiceBackend[])) {
            await this.stopBackend(b.id).catch(() => {});
          }
        }

        const finishedAt = new Date().toISOString();
        const label = readyBackend === 'audiocpp' ? 'audio.cpp' : 'ONNX Runtime';
        const done: NativeVoiceAutoSetupStatus = {
          state: 'ready',
          backend: readyBackend,
          engineLabel: enabledEngineLabel,
          models: activeModels,
          selfTest: selfTestResult,
          note: `Ready (${label} · ${caps.reason})`,
          startedAt,
          finishedAt,
        };
        this.autoSetupState = done;
        setBootstrap({
          state: 'ready',
          label: 'Everything is ready!',
          pct: 100,
          models: activeModels,
          selfTest: selfTestResult,
        });
        this.writePersistedAutoSetup(stateFile, { attempted: true, ...done });
        this.clearNativeCrashes();
        this.clearEngineUnavailable();
        console.log(`voice setup: ready (${label}, ${activeAsr} & ${activeTts})`);
        return { ...done };
      } catch (err) {
        const finishedAt = new Date().toISOString();
        const errMsg = (err as Error)?.message || String(err);
        const error = setupError(stage, err, stageModel);
        const tries = (!engineChanged && (retryNow || opts.force) ? (savedBefore?.state === 'error' ? (savedBefore.tries ?? 1) : 0) : 0) + 1;
        // NAT-VOX1: the exact error in server.log, not only in voice-autosetup.json (whose note was "fetch failed").
        console.error(
          `voice setup: failed while ${stage === 'engine' ? 'installing the engine' : stage === 'models' ? `preparing ${stageModel ?? 'the models'}` : 'testing'}: ${errMsg}` +
            `${error.code ? ` [${error.code}]` : ''}${error.url ? ` url=${error.url}` : ''}${error.retryable ? ` (tried ${tries}/${AUTO_SETUP_MAX_TRIES}; tried again at the next start)` : ''}`,
        );
        if (steps.test.status === 'active') {
          steps.test.status = 'error';
          steps.test.detail = errMsg;
        } else if (steps.models.status === 'active') {
          steps.models.status = 'error';
          steps.models.detail = errMsg;
        } else if (steps.engine.status !== 'done') {
          steps.engine.status = 'error';
          steps.engine.detail = errMsg;
        }
        // NAT-MACX64-ONNX: the engine has no build for this computer (409): voice moves to the window, not "attention needed".
        if (stage === 'engine' && err instanceof VoiceEngineInstallError && err.status === 409) this.noteEngineUnavailable(errMsg);
        // NAT-VOX3: that was the native engine's second crash here: voice moves to the window now, not "paused".
        const nowBlocked = this.nativeBlock();
        if (nowBlocked) return this.finishBlocked(stateFile, nowBlocked, startedAt);
        const fail: NativeVoiceAutoSetupStatus = {
          state: 'error',
          backend: target,
          ...(steps.engine.status === 'done' ? { engineLabel: enabledEngineLabel } : {}),
          models: activeModels,
          ...(selfTestResult ? { selfTest: selfTestResult } : {}),
          note: errMsg,
          error,
          tries,
          engineVersion: onnxEngineVersion(),
          startedAt,
          finishedAt,
        };
        this.autoSetupState = fail;
        setBootstrap({
          state: 'error',
          label: 'Voice setup paused — you can retry in Settings',
          pct: null,
          error: errMsg,
          models: activeModels,
          ...(selfTestResult ? { selfTest: selfTestResult } : {}),
        });
        this.writePersistedAutoSetup(stateFile, { attempted: true, ...fail });
        return { ...fail };
      } finally {
        this.autoSetupPromise = null;
        this.activeRequests = Math.max(0, this.activeRequests - 1);
        this.lastActivity = Date.now();
        const running = [...this.backends.values()].find((b) => b.isRunning());
        if (running && this.activeRequests === 0) this.armIdleTimers(running);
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
