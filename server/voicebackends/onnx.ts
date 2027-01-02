import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isOnnxInstalled,
  onnxEngineVersion,
  onnxNodeModulesDir,
  voiceEngineRoot,
} from '../voiceengineinstall.ts';
import { placeVcRuntime } from '../winvcruntime.ts';
import type {
  VoiceBackend,
  VoiceBackendStartOptions,
  VoiceHealth,
  VoiceTranscribeRequest,
  VoiceTranscribeResult,
  VoiceTtsRequest,
  VoiceTtsResult,
} from '../voicehost.ts';

/** voicedaemon/server.ts STOP_WAIT_MS (not imported: that module loads the daemon). */
const STOP_WAIT_MS = 10_000;

// Stage 2A Default Native Voice Backend: spawns server/voicedaemon/server.ts on bundled Node 24
// with NODE_PATH pointing at ~/Kriya/engine/voice/v1.31.1/node_modules (v1.19.2 on Intel Macs) and per-launch KRIYA_VOICE_TOKEN.

const DAEMON_ENTRY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'voicedaemon', 'server.ts');

export class OnnxVoiceBackend implements VoiceBackend {
  readonly id = 'onnx' as const;
  readonly label = 'ONNX Runtime';
  readonly version = onnxEngineVersion();

  private proc: ChildProcess | null = null;
  private baseUrl = '';
  private token = '';
  private lastEp = 'cpu';
  private lastRamProfile: 'low' | 'std' | 'high' = 'std';
  private stderrTail = '';
  /** NAT-VOX1: how the last daemon ended (who stopped it, its code), for an error that would else say only "fetch failed". */
  private lastExit: { code: number | null; signal: string | null; by: 'kriya' | 'itself'; why?: string; stderr: string; at: number } | null = null;
  private stopWhy = '';
  /** NAT-VOX3: told when the daemon exits by itself (VoiceHost counts native crashes: 0xC0000005 on oldwindows). */
  onExitItself: ((x: { code: number | null; signal: string | null }) => void) | null = null;

  /** How the last voice daemon ended, in a few words ('' when none did). */
  exitNote(): string {
    const x = this.lastExit;
    if (!x) return '';
    const how = x.by === 'kriya' ? `Kriya stopped it${x.why ? ` (${x.why})` : ''}` : `it exited by itself (code ${x.code ?? '-'}${x.signal ? `, ${x.signal}` : ''})`;
    return `${how}${x.by === 'itself' && x.stderr ? `: ${x.stderr.trim().split(/\r?\n/).slice(-2).join(' | ').slice(0, 300)}` : ''}`;
  }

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
      throw new Error(`ONNX Runtime voice engine (${this.version}) is not installed in ${engineRoot}`);
    }

    const token = crypto.randomBytes(24).toString('hex');
    const nm = onnxNodeModulesDir(engineRoot);
    // An engine set up by an older Kriya does not have them yet.
    if (process.platform === 'win32') placeVcRuntime(path.join(nm, 'onnxruntime-node', 'bin', 'napi-v6', 'win32', process.arch));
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
    child.on('exit', (code, signal) => {
      const by = this.stopWhy ? 'kriya' : 'itself';
      this.lastExit = { code, signal, by, ...(this.stopWhy ? { why: this.stopWhy } : {}), stderr: this.stderrTail, at: Date.now() };
      this.stopWhy = '';
      if (by === 'itself' && this.baseUrl) console.error(`voicehost: the ONNX voice daemon (pid ${child.pid}) ${this.exitNote()}`);
      if (by === 'itself') {
        try {
          this.onExitItself?.({ code, signal });
        } catch {}
      }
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

    const r = await this.ask('transcribing', '/v1/transcribe', {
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
    const r = await this.ask('speaking', '/v1/audio/speech', {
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

  /**
   * Load (and first download) models. NAT-VOX1: no fixed time limit, since a slow PC on a slow link downloads a 300 MB
   * model for many minutes. It goes over node:http, not fetch: undici's 300 s headers timeout would end it with a bare
   * "fetch failed". The caller ends it with `ctl.signal` (VoiceHost.autoSetup does when the download stops moving).
   */
  async warmup(want: { asr?: string; tts?: string }, ctl: { signal?: AbortSignal } = {}): Promise<{ ok: boolean; loaded: string[]; rssMb: number }> {
    const signal = ctl.signal;
    const what = [want.asr, want.tts].filter(Boolean).join(' & ') || 'models';
    if (!this.baseUrl) throw new Error(`the voice engine is not running, so ${what} could not load${this.exitNote() ? ` (${this.exitNote()})` : ''}`);
    const body = JSON.stringify(want);
    const u = new URL(`${this.baseUrl}/v1/warmup`);
    const res = await new Promise<{ status: number; text: string }>((resolve, reject) => {
      const req = http.request(
        { host: u.hostname, port: u.port, path: u.pathname, method: 'POST', headers: this.headers({ 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) }), signal },
        (r) => {
          let text = '';
          r.setEncoding('utf8');
          r.on('data', (c) => (text += c));
          r.on('end', () => resolve({ status: r.statusCode ?? 0, text }));
          r.on('error', reject);
        },
      );
      req.on('error', (e) => {
        if (signal?.aborted) return reject(signal.reason instanceof Error ? signal.reason : e);
        // The daemon went away under the call: say why, never only "socket hang up" / "fetch failed".
        setTimeout(() => reject(new Error(`the voice engine stopped while preparing ${what}${this.exitNote() ? `: ${this.exitNote()}` : ''} (${(e as Error).message})`)), 300).unref();
      });
      req.end(body);
    });
    let j: { ok?: boolean; loaded?: string[]; rssMb?: number; error?: string; url?: string; file?: string; code?: string; retryable?: boolean } = {};
    try {
      j = JSON.parse(res.text);
    } catch {}
    if (res.status < 200 || res.status >= 300) {
      const more = { status: res.status, ...(j.url ? { url: j.url } : {}), ...(j.file ? { file: j.file } : {}), ...(j.code ? { code: j.code } : {}), ...(typeof j.retryable === 'boolean' ? { retryable: j.retryable } : {}) };
      throw Object.assign(new Error(j.error ? `${what}: ${j.error}` : `voicedaemon /v1/warmup HTTP ${res.status}`), more);
    }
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

  /**
   * A call to the daemon that ends with no answer says what happened to the daemon, never only "fetch failed"
   * (NAT-VOICEDISP1). A caller's abort and a timeout stay what they are.
   */
  private async ask(doing: string, p: string, init: RequestInit): Promise<Response> {
    const child = this.proc;
    if (!this.baseUrl) throw new Error(`the voice engine stopped before ${doing}${this.exitNote() ? `: ${this.exitNote()}` : ''}`);
    try {
      return await fetch(`${this.baseUrl}${p}`, init);
    } catch (e) {
      const err = e as Error & { cause?: { code?: string } };
      if (init.signal?.aborted || err.name === 'AbortError' || err.name === 'TimeoutError') throw e;
      // Its exit is told a moment after the connection breaks.
      for (let i = 0; i < 10 && child && child.exitCode === null && child.signalCode === null; i++) await new Promise((r) => setTimeout(r, 30));
      throw Object.assign(new Error(`the voice engine stopped while ${doing}${this.exitNote() ? `: ${this.exitNote()}` : ''} (${err.message})`), { cause: e, ...(err.cause?.code ? { code: err.cause.code } : {}) });
    }
  }

  async stop(why = '', opts: { force?: boolean } = {}): Promise<void> {
    const child = this.proc;
    if (child && child.exitCode === null) this.stopWhy = why || 'stopped';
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
        // NAT-VOICEDISP1: the daemon ends its running requests itself (STOP_WAIT_MS at most); force: it had its time.
      }, opts.force ? 1000 : STOP_WAIT_MS + 2000);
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
    if (child && child.exitCode === null) this.stopWhy = 'server exit';
    this.proc = null;
    this.baseUrl = '';
    if (!child || child.exitCode !== null) return;
    try {
      child.kill('SIGTERM');
    } catch {}
  }
}
