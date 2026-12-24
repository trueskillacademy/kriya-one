import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {
  AUDIOCPP_ENGINE_VERSION,
  audioCppAssetFor,
  audioCppEngineDir,
  findAudioCppBinary,
  voiceEngineRoot,
} from '../voiceengineinstall.ts';
import { detectProfile } from '../voicedaemon/runtime.ts';
import { decodeTo16k, encodeWav, parseWav } from '../voicedaemon/wav.ts';
import type {
  VoiceBackend,
  VoiceBackendStartOptions,
  VoiceHealth,
  VoiceTranscribeRequest,
  VoiceTranscribeResult,
  VoiceTtsRequest,
  VoiceTtsResult,
} from '../voicehost.ts';

// Stage 2B First-Class Optional Backend: 0xShug0/audio.cpp v0.9.8 (Apache-2.0) GGML C++ server (`audiocpp_server`).
// Unlocks native Metal/Vulkan GPU inference for Supertonic-3 F16 (313 MB), ZONOS3-Mini (native GGML, zero browser
// WebGPU), and Cohere Transcribe 2.0 Nano (544 MB Q8_0, 14 langs, streaming).
// Maps Kriya routes (/v1/transcribe, /v1/tts, /v1/voices) onto audio.cpp's native OpenAI endpoints, calls
// POST /v1/tasks/unload_all_models on Tier-1 idle, and stops cleanly on Tier-2 idle (0 MB RAM).

export interface AudioCppModelInfo {
  id: string;
  ggufModel: string;
  kind: 'asr' | 'tts';
  label: string;
  mb: number;
  licence: string;
  voices?: Record<string, string>;
}

export const AUDIOCPP_MODELS: Record<string, AudioCppModelInfo> = {
  'cohere-transcribe-2-nano': {
    id: 'cohere-transcribe-2-nano',
    ggufModel: 'cohere-transcribe-2.0-nano-q8_0',
    kind: 'asr',
    label: 'Cohere Transcribe 2.0 Nano (GGUF Q8_0)',
    mb: 544,
    licence: 'Apache-2.0',
  },
  'moonshine-tiny': {
    id: 'moonshine-tiny',
    ggufModel: 'moonshine-streaming-tiny-q8_0',
    kind: 'asr',
    label: 'Moonshine Streaming Tiny (GGUF Q8_0)',
    mb: 60,
    licence: 'MIT',
  },
  'moonshine-base': {
    id: 'moonshine-base',
    ggufModel: 'moonshine-streaming-small-q8_0',
    kind: 'asr',
    label: 'Moonshine Streaming Small (GGUF Q8_0)',
    mb: 301,
    licence: 'MIT',
  },
  'whisper-base': {
    id: 'whisper-base',
    ggufModel: 'whisper-large-v3-turbo-q4_k',
    kind: 'asr',
    label: 'Whisper (GGUF)',
    mb: 982,
    licence: 'MIT',
  },
  'whisper-large-v3-turbo': {
    id: 'whisper-large-v3-turbo',
    ggufModel: 'whisper-large-v3-turbo-q4_k',
    kind: 'asr',
    label: 'Whisper large-v3-turbo (GGUF Q4_K)',
    mb: 982,
    licence: 'MIT',
  },
  'fluid-speech-mini': {
    id: 'fluid-speech-mini',
    ggufModel: 'fluid-speech-mini-q8_0',
    kind: 'asr',
    label: 'Fluid Speech Mini (GGUF Q8_0)',
    mb: 320,
    licence: 'CC BY 4.0',
  },
  'parakeet-ultra': {
    id: 'parakeet-ultra',
    ggufModel: 'parakeet-tdt-0.6b-v3-q8_0',
    kind: 'asr',
    label: 'Parakeet TDT 0.6B v3 (GGUF Q8_0)',
    mb: 916,
    licence: 'CC BY 4.0',
  },
  'supertonic-3': {
    id: 'supertonic-3',
    ggufModel: 'supertonic-3-f16',
    kind: 'tts',
    label: 'Supertonic 3 (GGUF F16, Metal/Vulkan)',
    mb: 313,
    licence: 'OpenRAIL-M',
    voices: { F1: 'F1 (female)', F2: 'F2 (female)', M1: 'M1 (male)', M2: 'M2 (male)' },
  },
  'zonos3-mini': {
    id: 'zonos3-mini',
    ggufModel: 'zonos3-mini-q4_0',
    kind: 'tts',
    label: 'ZONOS3-Mini (Native GGML, streaming)',
    mb: 942,
    licence: 'Apache-2.0',
    voices: { default: 'Savannah (US, female)' },
  },
  kokoro: {
    id: 'kokoro',
    ggufModel: 'kokoro-82m-q8_0',
    kind: 'tts',
    label: 'Kokoro-82M (GGUF Q8_0)',
    mb: 190,
    licence: 'Apache-2.0 (dynamic libespeak-ng)',
    voices: { af_heart: 'Heart (US, female)', af_bella: 'Bella (US, female)', am_michael: 'Michael (US, male)', bf_emma: 'Emma (UK, female)' },
  },
};

function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

/** Read RSS in MB for a child PID on Linux (/proc/<pid>/status), else 0. */
function readPidRssMb(pid: number | null): number {
  if (!pid || process.platform !== 'linux') return 0;
  try {
    const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const m = status.match(/^VmRSS:\s+(\d+)\s+kB$/m);
    return m ? Math.round((Number(m[1]) / 1024) * 10) / 10 : 0;
  } catch {
    return 0;
  }
}

export interface AudioCppBackendOptions {
  /** Override binary + args builder for tests (defaults to audiocpp_server inside ~/Kriya/engine/audiocpp/v0.9.8). */
  binaryOverride?: string;
  argsBuilder?: (opts: { port: number; backend: string; modelsRoot: string }) => string[];
}

/** Map a Kriya model id to the corresponding audio.cpp GGUF model name. */
export function resolveAudioCppModel(id: string | undefined, kind: 'asr' | 'tts'): string {
  if (!id || id === 'auto') {
    return kind === 'asr' ? AUDIOCPP_MODELS['cohere-transcribe-2-nano']!.ggufModel : AUDIOCPP_MODELS['supertonic-3']!.ggufModel;
  }
  const hit = AUDIOCPP_MODELS[id];
  if (hit && hit.kind === kind) return hit.ggufModel;
  return id;
}

/** Determine the CLI --backend flag for audiocpp_server based on host platform, manifest, and forceCpu. */
export function resolveAudioCppHwBackend(
  engineRoot: string,
  forceCpu: boolean,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): 'metal' | 'vulkan' | 'cpu' {
  if (forceCpu) return 'cpu';
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(audioCppEngineDir(engineRoot), 'engine.json'), 'utf8'));
    if (manifest?.hwBackend === 'metal' || manifest?.hwBackend === 'vulkan' || manifest?.hwBackend === 'cpu') {
      return manifest.hwBackend;
    }
  } catch {}
  const asset = audioCppAssetFor(platform, arch, true);
  return asset?.backend ?? 'cpu';
}

/** True if `buf` is a valid RIFF/WAVE PCM/float audio buffer accepted directly by audiocpp_server. */
export const isWavBuffer = (buf: Buffer): boolean => parseWav(buf) !== null;

/**
 * Server-side WAV defense for audiocpp_server: audiocpp_server v0.9.8 only accepts WAV uploads.
 * If a non-WAV buffer arrives (e.g. WebM/Opus from a phone, curl, or browser fallback), transcode it to
 * 16 kHz mono 16-bit PCM WAV via server/voicedaemon/wav.ts before posting to audiocpp_server.
 */
export async function ensureAudioCppWav(audio: Buffer, mime = '', ext = ''): Promise<Buffer> {
  if (isWavBuffer(audio)) return audio;
  const pcm16k = await decodeTo16k(audio, mime, ext ? `speech.${ext}` : '');
  return encodeWav(pcm16k, 16000);
}

/** Find a local .gguf file for `model` inside `modelsRoot` (up to 2 directory levels deep). */
export function findLocalGguf(modelsRoot: string, model: string): string | null {
  if (!modelsRoot || !model || !fs.existsSync(modelsRoot)) return null;
  const needle = model.toLowerCase().replace(/\.gguf$/i, '');
  const scan = (dir: string, depth: number): string | null => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isFile() && /\.gguf$/i.test(e.name)) {
        const stem = e.name.toLowerCase().replace(/\.gguf$/i, '');
        if (stem === needle || stem.includes(needle)) return full;
      } else if (e.isDirectory() && depth < 2) {
        const nested = scan(full, depth + 1);
        if (nested) return nested;
      }
    }
    return null;
  };
  return scan(modelsRoot, 0);
}

const MODEL_MISSING_RE = /model.*not\s*(found|loaded|available)|no\s*models?\s*(loaded|available|found)|unknown\s*model|not\s*loaded/i;

export class AudioCppVoiceBackend implements VoiceBackend {
  readonly id = 'audiocpp' as const;
  readonly label = 'audio.cpp (GGML)';
  readonly version = AUDIOCPP_ENGINE_VERSION;

  private proc: ChildProcess | null = null;
  private baseUrl = '';
  private modelsRoot = '';
  private hwBackend: 'metal' | 'vulkan' | 'cpu' = 'cpu';
  private stderrTail = '';
  private opts: AudioCppBackendOptions;

  constructor(opts: AudioCppBackendOptions = {}) {
    this.opts = opts;
  }

  isInstalled(engineRoot = voiceEngineRoot()): boolean {
    if (this.opts.binaryOverride) return fs.existsSync(this.opts.binaryOverride);
    return !!findAudioCppBinary(engineRoot);
  }

  /**
   * NAT-VOICE1: check whether the required local .gguf file exists before routing an 'auto' ASR/TTS call
   * to audiocpp_server, avoiding wasted HTTP 400 round-trips when GGUFs have not been downloaded yet.
   */
  hasLocalModel(model: string | undefined, kind: 'asr' | 'tts', modelsDir?: string): boolean {
    const root = this.modelsRoot || (modelsDir ? path.join(path.dirname(modelsDir), 'voice-models-gguf') : '');
    if (!root) return false;
    const ggufModel = resolveAudioCppModel(model, kind);
    return !!findLocalGguf(root, ggufModel);
  }

  isRunning(): boolean {
    return !!this.proc && this.proc.exitCode === null && !this.proc.killed && !!this.baseUrl;
  }

  pid(): number | null {
    return this.isRunning() ? (this.proc!.pid ?? null) : null;
  }

  url(): string {
    return this.baseUrl;
  }

  async start(opts: VoiceBackendStartOptions): Promise<void> {
    if (this.isRunning()) return;
    const engineRoot = opts.engineRoot || voiceEngineRoot();
    const bin = this.opts.binaryOverride ?? findAudioCppBinary(engineRoot);
    if (!bin) {
      throw new Error(`audio.cpp (${AUDIOCPP_ENGINE_VERSION}) is not installed in ${engineRoot}`);
    }

    const port = await freeLoopbackPort();
    const modelsRoot = opts.ggufModelsDir || path.join(path.dirname(opts.modelsDir), 'voice-models-gguf');
    fs.mkdirSync(modelsRoot, { recursive: true });
    this.modelsRoot = modelsRoot;

    const hwBackend = resolveAudioCppHwBackend(engineRoot, !!opts.forceCpu || opts.ep === 'cpu');
    this.hwBackend = hwBackend;

    const args = this.opts.argsBuilder
      ? this.opts.argsBuilder({ port, backend: hwBackend, modelsRoot })
      : ['--host', '127.0.0.1', '--port', String(port), '--backend', hwBackend, '--models-root', modelsRoot, '--ui'];

    // Ensure shared libraries adjacent to audiocpp_server are discoverable on POSIX.
    const binDir = path.dirname(bin);
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...(process.platform === 'linux'
        ? { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH ? `${binDir}:${process.env.LD_LIBRARY_PATH}` : binDir }
        : process.platform === 'darwin'
          ? { DYLD_LIBRARY_PATH: process.env.DYLD_LIBRARY_PATH ? `${binDir}:${process.env.DYLD_LIBRARY_PATH}` : binDir }
          : {}),
      ...(opts.env ?? {}),
    };

    const child = spawn(bin, args, {
      cwd: binDir,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.proc = child;
    this.baseUrl = `http://127.0.0.1:${port}`;
    this.stderrTail = '';

    child.stderr?.on('data', (d) => {
      this.stderrTail = (this.stderrTail + d.toString()).slice(-2000);
    });
    child.stdout?.on('data', (d) => {
      this.stderrTail = (this.stderrTail + d.toString()).slice(-2000);
    });
    child.on('exit', () => {
      if (this.proc === child) {
        this.proc = null;
        this.baseUrl = '';
      }
    });

    // Poll GET /health until audiocpp_server answers 200 OK.
    const deadline = Date.now() + (opts.startTimeoutMs ?? 20_000);
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(
          `audiocpp_server exited early (code=${child.exitCode}, sig=${child.signalCode})${this.stderrTail ? `: ${this.stderrTail.trim()}` : ''}`,
        );
      }
      try {
        const r = await fetch(`${this.baseUrl}/health`, { signal: AbortSignal.timeout(1000) });
        if (r.ok) return;
      } catch {}
      await new Promise((r) => setTimeout(r, 120));
    }
    await this.stop();
    throw new Error(`audiocpp_server did not become healthy in time${this.stderrTail ? `: ${this.stderrTail.trim()}` : ''}`);
  }

  async health(): Promise<VoiceHealth> {
    const profile = detectProfile();
    if (!this.isRunning()) {
      return {
        ok: false,
        running: false,
        backend: this.id,
        version: this.version,
        pid: null,
        rssMb: 0,
        ep: this.hwBackend,
        ramProfile: profile.id,
        loaded: [],
        idleExitInS: null,
      };
    }
    const r = await fetch(`${this.baseUrl}/health`, { signal: AbortSignal.timeout(3000) });
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    const loaded = Array.isArray(j.loaded_models)
      ? j.loaded_models.map(String)
      : Array.isArray(j.loaded)
        ? j.loaded.map(String)
        : [];
    return {
      ok: r.ok,
      running: true,
      backend: this.id,
      version: this.version,
      pid: this.pid(),
      rssMb: typeof j.rssMb === 'number' ? j.rssMb : readPidRssMb(this.pid()),
      ep: typeof j.backend === 'string' ? j.backend : this.hwBackend,
      ramProfile: profile.id,
      loaded,
      idleExitInS: null,
    };
  }

  async models(): Promise<Array<{ id: string; kind: string; label?: string; cached?: boolean; loaded?: boolean }>> {
    if (!this.isRunning()) {
      return Object.values(AUDIOCPP_MODELS).map((m) => ({ id: m.id, kind: m.kind, label: m.label, cached: false, loaded: false }));
    }
    const r = await fetch(`${this.baseUrl}/v1/models`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(`audiocpp_server /v1/models HTTP ${r.status}`);
    const j = (await r.json()) as { data?: Array<{ id: string; kind?: string; loaded?: boolean }> };
    return (j.data ?? []).map((m) => ({
      id: m.id,
      kind: m.kind ?? (/tts|supertonic|zonos|kokoro|kitten/i.test(m.id) ? 'tts' : 'asr'),
      loaded: m.loaded,
    }));
  }

  async voices(model?: string): Promise<{ voices: Array<{ id: string; label: string }>; default: string | null }> {
    const info = (model && AUDIOCPP_MODELS[model]) || AUDIOCPP_MODELS['supertonic-3']!;
    const entries = Object.entries(info.voices ?? { F1: 'F1 (female)' });
    return {
      voices: entries.map(([id, label]) => ({ id, label })),
      default: entries[0]?.[0] ?? null,
    };
  }

  /** Attempt to load a local GGUF file from modelsRoot via audiocpp_server POST /v1/tasks/load_model. */
  private async tryLoadModel(model: string): Promise<boolean> {
    const ggufPath = findLocalGguf(this.modelsRoot, model);
    if (!ggufPath || !this.baseUrl) return false;
    try {
      const r = await fetch(`${this.baseUrl}/v1/tasks/load_model`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, path: ggufPath }),
        signal: AbortSignal.timeout(30_000),
      });
      return r.ok;
    } catch {
      return false;
    }
  }

  async transcribe(req: VoiceTranscribeRequest): Promise<VoiceTranscribeResult> {
    const t0 = Date.now();
    // audiocpp_server v0.9.8 only accepts WAV uploads; convert any non-WAV buffer to 16 kHz mono WAV first.
    const wavBuf = await ensureAudioCppWav(req.audio, req.mime, req.ext);
    const model = resolveAudioCppModel(req.model, 'asr');
    const lang = req.language ? req.language.split('-')[0]!.toLowerCase() : '';
    const prompt = req.prompt || (req.keywords?.length ? req.keywords.join(', ').slice(0, 600) : '');

    const post = async () => {
      const form = new FormData();
      form.set('file', new Blob([new Uint8Array(wavBuf)], { type: 'audio/wav' }), 'speech.wav');
      form.set('model', model);
      if (lang) form.set('language', lang);
      if (prompt) form.set('prompt', prompt);
      form.set('response_format', 'json');
      return fetch(`${this.baseUrl}/v1/audio/transcriptions`, {
        method: 'POST',
        body: form,
        signal: req.signal
          ? AbortSignal.any([req.signal, AbortSignal.timeout(req.timeoutMs ?? 180_000)])
          : AbortSignal.timeout(req.timeoutMs ?? 180_000),
      });
    };

    let r = await post();
    if (!r.ok) {
      let body = (await r.text().catch(() => '')).slice(0, 300);
      if ((r.status === 400 || r.status === 404) && (await this.tryLoadModel(model))) {
        r = await post();
        if (!r.ok) body = (await r.text().catch(() => '')).slice(0, 300);
      }
      if (!r.ok) {
        const modelMissing = (r.status === 400 || r.status === 404) && (MODEL_MISSING_RE.test(body) || !findLocalGguf(this.modelsRoot, model));
        throw Object.assign(new Error(`audiocpp transcribe failed (${r.status}): ${body}`), { status: r.status, modelMissing });
      }
    }
    const j = (await r.json()) as { text?: string };
    return {
      text: String(j.text ?? '').trim(),
      ms: Date.now() - t0,
      model,
      ep: this.hwBackend,
    };
  }

  async tts(req: VoiceTtsRequest): Promise<VoiceTtsResult> {
    const t0 = Date.now();
    const model = resolveAudioCppModel(req.model, 'tts');
    const post = () =>
      fetch(`${this.baseUrl}/v1/audio/speech`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          input: req.text,
          voice: req.voice || 'F1',
          ...(req.speed ? { speed: req.speed } : {}),
          response_format: 'wav',
        }),
        signal: req.signal
          ? AbortSignal.any([req.signal, AbortSignal.timeout(req.timeoutMs ?? 120_000)])
          : AbortSignal.timeout(req.timeoutMs ?? 120_000),
      });

    let r = await post();
    if (!r.ok) {
      let body = (await r.text().catch(() => '')).slice(0, 300);
      if ((r.status === 400 || r.status === 404) && (await this.tryLoadModel(model))) {
        r = await post();
        if (!r.ok) body = (await r.text().catch(() => '')).slice(0, 300);
      }
      if (!r.ok) {
        const modelMissing = (r.status === 400 || r.status === 404) && (MODEL_MISSING_RE.test(body) || !findLocalGguf(this.modelsRoot, model));
        throw Object.assign(new Error(`audiocpp tts failed (${r.status}): ${body}`), { status: r.status, modelMissing });
      }
    }
    const audio = Buffer.from(await r.arrayBuffer());
    return {
      audio,
      type: r.headers.get('content-type') || 'audio/wav',
      ms: Date.now() - t0,
      model,
      ep: this.hwBackend,
    };
  }

  async warmup(): Promise<{ ok: boolean; loaded: string[]; rssMb: number }> {
    const h = await this.health();
    return { ok: h.ok, loaded: h.loaded, rssMb: h.rssMb };
  }

  /** Tier-1 idle soft-unload via audio.cpp's native POST /v1/tasks/unload_all_models endpoint. */
  async unload(): Promise<{ ok: boolean; unloaded: string[]; rssMb: number }> {
    if (!this.isRunning()) return { ok: true, unloaded: [], rssMb: 0 };
    const r = await fetch(`${this.baseUrl}/v1/tasks/unload_all_models`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) throw new Error(`audiocpp_server /v1/tasks/unload_all_models HTTP ${r.status}`);
    const j = (await r.json().catch(() => ({}))) as { unloaded?: string[] };
    return { ok: true, unloaded: j.unloaded ?? ['all'], rssMb: readPidRssMb(this.pid()) };
  }

  /** Tier-2 idle hard exit (SIGTERM -> 0 MB RAM). */
  async stop(_why = '', opts: { force?: boolean } = {}): Promise<void> {
    const child = this.proc;
    this.baseUrl = '';
    if (!child || child.exitCode !== null) {
      this.proc = null;
      return;
    }
    await new Promise<void>((resolve) => {
      const killer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {}
        resolve();
      }, opts.force ? 1000 : 4000);
      child.once('exit', () => {
        clearTimeout(killer);
        resolve();
      });
      try {
        child.kill('SIGTERM');
      } catch {
        clearTimeout(killer);
        resolve();
      }
    });
    if (this.proc === child) this.proc = null;
  }

  stopSync(): void {
    const child = this.proc;
    this.proc = null;
    this.baseUrl = '';
    if (!child || child.exitCode !== null) return;
    try {
      child.kill('SIGTERM');
    } catch {}
  }
}
