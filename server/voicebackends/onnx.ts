import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isOnnxInstalled,
  ONNX_ENGINE_VERSION,
  onnxNodeModulesDir,
  voiceEngineRoot,
} from '../voiceengineinstall.ts';
import type {
  VoiceBackend,
  VoiceBackendStartOptions,
  VoiceHealth,
  VoiceTranscribeRequest,
  VoiceTranscribeResult,
  VoiceTtsRequest,
  VoiceTtsResult,
} from '../voicehost.ts';

// Stage 2A Default Native Voice Backend: spawns server/voicedaemon/server.ts on bundled Node 24
// with NODE_PATH pointing at ~/Kriya/engine/voice/v1.31.1/node_modules and per-launch KRIYA_VOICE_TOKEN.

const DAEMON_ENTRY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'voicedaemon', 'server.ts');

export class OnnxVoiceBackend implements VoiceBackend {
  readonly id = 'onnx' as const;
  readonly label = 'ONNX Runtime';
  readonly version = ONNX_ENGINE_VERSION;

  private proc: ChildProcess | null = null;
  private baseUrl = '';
  private token = '';
  private lastEp = 'cpu';
  private lastRamProfile: 'low' | 'std' | 'high' = 'std';
  private stderrTail = '';

  isInstalled(engineRoot = voiceEngineRoot()): boolean {
    if (process.env.KRIYA_VOICE_MOCK === '1') return true;
    return isOnnxInstalled(engineRoot);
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
    if (!this.isInstalled(engineRoot)) {
      throw new Error(`ONNX Runtime voice engine (${ONNX_ENGINE_VERSION}) is not installed in ${engineRoot}`);
    }

    const token = crypto.randomBytes(24).toString('hex');
    const nm = onnxNodeModulesDir(engineRoot);
    const delim = process.platform === 'win32' ? ';' : ':';
    const existingNodePath = process.env.NODE_PATH ? `${delim}${process.env.NODE_PATH}` : '';

    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      // Bound glibc malloc arenas on Linux so Tier-1 session.release() returns RSS cleanly and low-RAM hosts avoid arena bloat.
      ...(process.platform === 'linux' && !process.env.MALLOC_ARENA_MAX ? { MALLOC_ARENA_MAX: '2' } : {}),
      NODE_PATH: `${nm}${existingNodePath}`,
      KRIYA_VOICE_TOKEN: token,
      KRIYA_VOICE_ENGINE_DIR: engineRoot,
      KRIYA_VOICE_MODELS_DIR: opts.modelsDir,
      KRIYA_VOICE_RUNTIME_DIR: opts.runtimeDir,
      KRIYA_VOICE_PORT: '0',
      KRIYA_VOICE_EP: opts.forceCpu || opts.ep === 'cpu' ? 'cpu' : 'auto',
      ...(opts.softIdleMs ? { KRIYA_VOICE_SOFT_IDLE_MS: String(opts.softIdleMs) } : {}),
      ...(opts.hardIdleMs ? { KRIYA_VOICE_HARD_IDLE_MS: String(opts.hardIdleMs) } : {}),
      ...(opts.idleExitMin ? { KRIYA_VOICE_IDLE_EXIT_MIN: String(opts.idleExitMin) } : {}),
      ...(opts.asrModel ? { KRIYA_VOICE_ASR_MODEL: opts.asrModel } : {}),
      ...(opts.ttsModel ? { KRIYA_VOICE_TTS_MODEL: opts.ttsModel } : {}),
      ...(opts.env ?? {}),
    };

    const entry = fs.existsSync(DAEMON_ENTRY) ? DAEMON_ENTRY : path.join(process.cwd(), 'server', 'voicedaemon', 'server.ts');
    const child = spawn(process.execPath, [entry], {
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.proc = child;
    this.token = token;
    this.baseUrl = '';
    this.stderrTail = '';

    child.stderr?.on('data', (d) => {
      this.stderrTail = (this.stderrTail + d.toString()).slice(-2000);
    });
    child.on('exit', () => {
      if (this.proc === child) {
        this.proc = null;
        this.baseUrl = '';
      }
    });

    const ready = await new Promise<{ port: number; host: string; ramProfile?: 'low' | 'std' | 'high'; ep?: string }>(
      (resolve, reject) => {
        let buf = '';
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          try {
            child.kill('SIGKILL');
          } catch {}
          reject(new Error(`voicedaemon start timed out${this.stderrTail ? `: ${this.stderrTail.trim()}` : ''}`));
        }, opts.startTimeoutMs ?? 20_000);

        const done = (err: Error | null, info?: { port: number; host: string; ramProfile?: 'low' | 'std' | 'high'; ep?: string }) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (err) reject(err);
          else resolve(info!);
        };

        child.stdout?.on('data', (chunk) => {
          buf += chunk.toString();
          for (const line of buf.split('\n')) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('{')) continue;
            try {
              const j = JSON.parse(trimmed);
              if (j && j.ready === true && Number.isInteger(j.port)) {
                done(null, { port: j.port, host: j.host || '127.0.0.1', ramProfile: j.ramProfile, ep: j.ep });
                return;
              }
            } catch {}
          }
        });
        child.once('error', (e) => done(e));
        child.once('exit', (code, sig) =>
          done(new Error(`voicedaemon exited early (code=${code}, sig=${sig})${this.stderrTail ? `: ${this.stderrTail.trim()}` : ''}`)),
        );
      },
    );

    this.baseUrl = `http://${ready.host}:${ready.port}`;
    if (ready.ep) this.lastEp = ready.ep;
    if (ready.ramProfile) this.lastRamProfile = ready.ramProfile;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return { ...(this.token ? { authorization: `Bearer ${this.token}` } : {}), ...extra };
  }

  async health(): Promise<VoiceHealth> {
    if (!this.isRunning()) {
      return {
        ok: false,
        running: false,
        backend: this.id,
        version: this.version,
        pid: null,
        rssMb: 0,
        ep: this.lastEp,
        ramProfile: this.lastRamProfile,
        loaded: [],
        idleExitInS: null,
      };
    }
    const r = await fetch(`${this.baseUrl}/health`, {
      headers: this.headers(),
      signal: AbortSignal.timeout(3000),
    });
    if (!r.ok) throw new Error(`voicedaemon /health HTTP ${r.status}`);
    const j = (await r.json()) as Record<string, unknown>;
    this.lastEp = String(j.ep ?? this.lastEp);
    if (j.ramProfile === 'low' || j.ramProfile === 'std' || j.ramProfile === 'high') {
      this.lastRamProfile = j.ramProfile;
    }
    return {
      ok: j.ok === true,
      running: true,
      backend: this.id,
      version: this.version,
      pid: typeof j.pid === 'number' ? j.pid : this.pid(),
      rssMb: typeof j.rssMb === 'number' ? j.rssMb : 0,
      ep: this.lastEp,
      ramProfile: this.lastRamProfile,
      loaded: Array.isArray(j.loaded) ? j.loaded.map(String) : [],
      idleExitInS: typeof j.idleExitInS === 'number' ? j.idleExitInS : null,
    };
  }

  async models(): Promise<Array<{ id: string; kind: string; label?: string; cached?: boolean; loaded?: boolean }>> {
    const r = await fetch(`${this.baseUrl}/v1/models`, {
      headers: this.headers(),
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) throw new Error(`voicedaemon /v1/models HTTP ${r.status}`);
    const j = (await r.json()) as { data?: Array<{ id: string; kind: string; label?: string; cached?: boolean; loaded?: boolean }> };
    return Array.isArray(j.data) ? j.data : [];
  }

  async voices(model?: string): Promise<{ voices: Array<{ id: string; label: string }>; default: string | null }> {
    const q = model ? `?model=${encodeURIComponent(model)}` : '';
    const r = await fetch(`${this.baseUrl}/v1/voices${q}`, {
      headers: this.headers(),
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) throw new Error(`voicedaemon /v1/voices HTTP ${r.status}`);
    const j = (await r.json()) as { voices?: Array<{ id: string; label: string }>; default?: string | null };
    return { voices: Array.isArray(j.voices) ? j.voices : [], default: j.default ?? null };
  }

  async transcribe(req: VoiceTranscribeRequest): Promise<VoiceTranscribeResult> {
    const form = new FormData();
    const ext = req.ext || 'wav';
    form.set('file', new Blob([new Uint8Array(req.audio)], { type: req.mime || 'audio/wav' }), `speech.${ext}`);
    if (req.model) form.set('model', req.model);
    if (req.language) form.set('language', req.language);
    if (req.prompt) form.set('prompt', req.prompt);
    if (req.keywords?.length) form.set('keywords', JSON.stringify(req.keywords));

    const r = await fetch(`${this.baseUrl}/v1/transcribe`, {
      method: 'POST',
      headers: this.headers(),
      body: form,
      signal: req.signal
        ? AbortSignal.any([req.signal, AbortSignal.timeout(req.timeoutMs ?? 180_000)])
        : AbortSignal.timeout(req.timeoutMs ?? 180_000),
    });
    if (!r.ok) {
      const body = (await r.text().catch(() => '')).slice(0, 300);
      throw Object.assign(new Error(`voicedaemon transcribe failed (${r.status}): ${body}`), { status: r.status });
    }
    const j = (await r.json()) as { text?: string; model?: string; ep?: string; ms?: number; pieces?: number };
    return {
      text: String(j.text ?? '').trim(),
      ms: Number(j.ms ?? 0),
      model: j.model,
      ep: j.ep,
      pieces: j.pieces,
    };
  }

  async tts(req: VoiceTtsRequest): Promise<VoiceTtsResult> {
    const t0 = Date.now();
    const r = await fetch(`${this.baseUrl}/v1/audio/speech`, {
      method: 'POST',
      headers: this.headers({ 'content-type': 'application/json' }),
      body: JSON.stringify({
        input: req.text,
        ...(req.model ? { model: req.model } : {}),
        ...(req.voice ? { voice: req.voice } : {}),
        ...(req.speed ? { speed: req.speed } : {}),
        ...(req.language ? { language: req.language } : {}),
        response_format: 'wav',
      }),
      signal: req.signal
        ? AbortSignal.any([req.signal, AbortSignal.timeout(req.timeoutMs ?? 120_000)])
        : AbortSignal.timeout(req.timeoutMs ?? 120_000),
    });
    if (!r.ok) {
      const body = (await r.text().catch(() => '')).slice(0, 300);
      throw Object.assign(new Error(`voicedaemon tts failed (${r.status}): ${body}`), { status: r.status });
    }
    const audio = Buffer.from(await r.arrayBuffer());
    return {
      audio,
      type: r.headers.get('content-type') || 'audio/wav',
      ms: Number(r.headers.get('x-voice-ms')) || Date.now() - t0,
      model: r.headers.get('x-voice-model') || req.model,
      ep: r.headers.get('x-voice-ep') || this.lastEp,
    };
  }

  async warmup(opts: { asr?: string; tts?: string }): Promise<{ ok: boolean; loaded: string[]; rssMb: number }> {
    const r = await fetch(`${this.baseUrl}/v1/warmup`, {
      method: 'POST',
      headers: this.headers({ 'content-type': 'application/json' }),
      body: JSON.stringify(opts),
      signal: AbortSignal.timeout(180_000),
    });
    if (!r.ok) throw new Error(`voicedaemon /v1/warmup HTTP ${r.status}`);
    const j = (await r.json()) as { ok?: boolean; loaded?: string[]; rssMb?: number };
    return { ok: j.ok !== false, loaded: j.loaded ?? [], rssMb: j.rssMb ?? 0 };
  }

  async unload(): Promise<{ ok: boolean; unloaded: string[]; rssMb: number }> {
    if (!this.isRunning()) return { ok: true, unloaded: [], rssMb: 0 };
    const r = await fetch(`${this.baseUrl}/v1/unload`, {
      method: 'POST',
      headers: this.headers({ 'content-type': 'application/json' }),
      body: '{}',
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) throw new Error(`voicedaemon /v1/unload HTTP ${r.status}`);
    const j = (await r.json()) as { ok?: boolean; unloaded?: string[]; rssMb?: number };
    return { ok: j.ok !== false, unloaded: j.unloaded ?? [], rssMb: j.rssMb ?? 0 };
  }

  async stop(): Promise<void> {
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
      }, 4000);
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
