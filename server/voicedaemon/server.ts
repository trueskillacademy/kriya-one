import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import { fileURLToPath } from 'node:url';
import { onnxEngineVersion } from '../voiceengineinstall.ts';
import * as voiceModels from '../voicemodels.ts';
import * as voiceRuntime from '../voiceruntime.ts';
import { getOrLoadAsr, getOrLoadTts, listOnnxModels, listVoicesForModel, ONNX_ASR_IDS, ONNX_TTS_IDS, runAsr, runTts } from './drivers.ts';
import { detectProfile, withAutoModels, VoiceRuntimeManager } from './runtime.ts';
import { AudioDecodeError, decodeTo16k, encodeWav } from './wav.ts';

// Standalone Node 24 loopback HTTP voice daemon (Stage 2A default backend).
// Speaks both OpenAI (/v1/audio/transcriptions, /v1/audio/speech, /v1/models) and Kriya
// (/v1/transcribe, /v1/tts, /v1/voices, /v1/info, /v1/warmup, /v1/unload, /health) routes on 127.0.0.1.

const MAX_BODY_BYTES = 64 * 1024 * 1024;
/** NAT-VOICEDISP1: how long a stop waits for the requests it is still answering (KRIYA_VOICE_STOP_WAIT_MS). */
export const STOP_WAIT_MS = 10_000;

function json(res: http.ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(payload)),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

async function readBody(req: http.IncomingMessage, max = MAX_BODY_BYTES): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const c of req) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
    total += b.length;
    if (total > max) throw Object.assign(new Error('request body too large'), { status: 413 });
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}

/** Parse a multipart/form-data body using Node 24's built-in Request/FormData parser. */
async function parseMultipart(req: http.IncomingMessage): Promise<FormData> {
  const ct = String(req.headers['content-type'] ?? '');
  if (!ct.toLowerCase().includes('multipart/form-data')) {
    throw Object.assign(new Error('expected multipart/form-data'), { status: 415 });
  }
  const body = await readBody(req);
  const r = new Request('http://127.0.0.1/upload', {
    method: 'POST',
    headers: { 'content-type': ct },
    body: new Uint8Array(body),
  });
  return r.formData();
}

function checkToken(req: http.IncomingMessage, token: string): boolean {
  if (!token) return true;
  const auth = String(req.headers.authorization ?? '');
  if (!auth.startsWith('Bearer ')) return false;
  const got = Buffer.from(auth.slice(7));
  const want = Buffer.from(token);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

export interface DaemonOptions {
  port?: number;
  host?: string;
  token?: string;
  modelsDir?: string;
  runtimeDir?: string;
  forceCpu?: boolean;
  env?: NodeJS.ProcessEnv;
  onHardIdle?: () => void;
}

export interface RunningDaemon {
  server: http.Server;
  runtime: VoiceRuntimeManager;
  port: number;
  host: string;
  token: string;
  close: () => Promise<void>;
}

/** Create and start the loopback ONNX voice daemon HTTP server. */
export async function startVoiceDaemon(opts: DaemonOptions = {}): Promise<RunningDaemon> {
  const env = opts.env ?? process.env;
  const host = opts.host ?? '127.0.0.1';
  const port = opts.port ?? Number(env.KRIYA_VOICE_PORT ?? 0);
  const token = opts.token ?? (env.KRIYA_VOICE_TOKEN ?? '');
  const forceCpu = opts.forceCpu ?? env.KRIYA_VOICE_EP === 'cpu';

  if (opts.modelsDir ?? env.KRIYA_VOICE_MODELS_DIR) {
    voiceModels.setRoot(opts.modelsDir ?? env.KRIYA_VOICE_MODELS_DIR!);
  }
  if (opts.runtimeDir ?? env.KRIYA_VOICE_RUNTIME_DIR) {
    voiceRuntime.setRoot(opts.runtimeDir ?? env.KRIYA_VOICE_RUNTIME_DIR!);
  }

  // NAT-VOX2: 'auto' is the main server's measured choice (KRIYA_VOICE_AUTO_ASR/TTS, server/voiceselect.ts).
  const profile = withAutoModels(detectProfile(env), env, { asr: ONNX_ASR_IDS, tts: ONNX_TTS_IDS });
  let server: http.Server | null = null;
  let closing: Promise<void> | null = null;

  const runtime = new VoiceRuntimeManager(profile, {
    forceCpu,
    onHardIdle: () => {
      if (opts.onHardIdle) {
        opts.onHardIdle();
        return;
      }
      void shutdown(0);
    },
  });

  // Asked twice (SIGTERM, then the host again): both wait for the same stop.
  const shutdown = (code?: number): Promise<void> => (closing ??= stopNow(code));
  const stopNow = async (code?: number) => {
    // NAT-VOICEDISP1: no new connections first, then the requests being answered end, then the sessions are freed
    // (through the same queue). A stuck request holds this for waitMs at most; its session is never freed under it.
    const waitMs = Number(env.KRIYA_VOICE_STOP_WAIT_MS) > 0 ? Number(env.KRIYA_VOICE_STOP_WAIT_MS) : STOP_WAIT_MS;
    const deadline = Date.now() + waitMs;
    const closed = server ? new Promise<void>((resolve) => server!.close(() => resolve())) : Promise.resolve();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([closed, new Promise<void>((resolve) => (timer = setTimeout(resolve, waitMs)))]);
    clearTimeout(timer);
    const freed = await runtime.dispose(Math.max(50, deadline - Date.now())).catch(() => false);
    if (!freed) process.stderr.write(`voicedaemon: a request was still running after ${waitMs} ms: stopping without it\n`);
    server?.closeAllConnections();
    await closed;
    if (typeof code === 'number') process.exit(code);
  };

  server = http.createServer(async (req, res) => {
    // While stopping, a connection its client would keep open ends with its answer (else close() waits for its timeout).
    res.on('finish', () => void (closing && setImmediate(() => server?.closeIdleConnections())));
    try {
      const url = new URL(req.url ?? '/', `http://${host}`);
      const p = url.pathname;
      const method = req.method ?? 'GET';

      // GET /health is always reachable on loopback for supervisor liveness checks (still honors token if sent).
      if (p === '/health' && method === 'GET') {
        return json(res, 200, {
          ok: true,
          backend: 'onnx',
          version: onnxEngineVersion(),
          pid: process.pid,
          rssMb: runtime.rssMb(),
          ep: runtime.activeEp(),
          ramProfile: profile.id,
          singleModelOnly: profile.singleModelOnly,
          loaded: runtime.loadedKeys(),
          idleExitInS: runtime.idleExitInS(),
          downloading: runtime.downloadProgress(),
        });
      }

      if (!checkToken(req, token)) {
        return json(res, 401, { error: 'unauthorized' });
      }
      // A kept-alive connection can still bring a request while the daemon stops: nothing of it ran, so say "again".
      if (closing) {
        res.setHeader('connection', 'close');
        return json(res, 503, { error: 'the voice engine is stopping', code: 'STOPPING', retryable: true });
      }

      if (p === '/v1/info' && method === 'GET') {
        return json(res, 200, {
          backend: 'onnx',
          engine: 'onnxruntime-node',
          version: onnxEngineVersion(),
          pid: process.pid,
          rssMb: runtime.rssMb(),
          ep: runtime.activeEp(),
          ramProfile: profile.id,
          ramGb: profile.ramGb,
          singleModelOnly: profile.singleModelOnly,
          defaults: { asr: profile.defaultAsr, tts: profile.defaultTts },
          limits: { max_audio_s: 1200 },
          loaded: runtime.loadedKeys(),
          idleExitInS: runtime.idleExitInS(),
          downloading: runtime.downloadProgress(),
        });
      }

      if (p === '/v1/models' && method === 'GET') {
        return json(res, 200, { object: 'list', data: listOnnxModels(runtime) });
      }

      if (p === '/v1/voices' && method === 'GET') {
        const model = url.searchParams.get('model') ?? env.KRIYA_VOICE_TTS_MODEL ?? profile.defaultTts;
        return json(res, 200, listVoicesForModel(model, runtime));
      }

      if ((p === '/v1/audio/transcriptions' || p === '/v1/transcribe') && method === 'POST') {
        const ct = String(req.headers['content-type'] ?? '').toLowerCase();
        let audioBuf: Buffer;
        let mime = 'audio/wav';
        let filename = 'speech.wav';
        let model = env.KRIYA_VOICE_ASR_MODEL || '';
        let language = 'en';
        let prompt = '';
        let responseFormat = 'json';

        if (ct.includes('multipart/form-data')) {
          const form = await parseMultipart(req);
          const file = form.get('file');
          if (!(file instanceof Blob)) {
            return json(res, 400, { error: 'multipart field "file" is required' });
          }
          audioBuf = Buffer.from(await file.arrayBuffer());
          mime = file.type || 'audio/wav';
          filename = (file as File).name || 'speech.wav';
          const str = (k: string) => {
            const v = form.get(k);
            return typeof v === 'string' ? v.trim() : '';
          };
          if (str('model')) model = str('model');
          if (str('language')) language = str('language');
          if (str('prompt')) prompt = str('prompt');
          if (!prompt && str('keywords')) {
            try {
              const kw = JSON.parse(str('keywords'));
              if (Array.isArray(kw)) prompt = kw.filter((x) => typeof x === 'string').join(', ').slice(0, 600);
            } catch {}
          }
          if (str('response_format')) responseFormat = str('response_format');
        } else {
          // Raw audio body fallback
          audioBuf = await readBody(req);
          mime = ct || 'audio/wav';
          filename = '';
          model = url.searchParams.get('model') || model;
          language = url.searchParams.get('language') || language;
        }

        const samples = await decodeTo16k(audioBuf, mime, filename);
        const result = await runAsr(samples, runtime, { model, prompt, language });
        if (responseFormat === 'text') {
          res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
          return void res.end(result.text);
        }
        return json(res, 200, {
          text: result.text,
          model: result.model,
          ep: result.ep,
          ms: result.ms,
          pieces: result.pieces,
        });
      }

      if ((p === '/v1/audio/speech' || p === '/v1/tts') && method === 'POST') {
        const raw = await readBody(req, 1024 * 1024);
        let b: Record<string, unknown>;
        try {
          b = JSON.parse(raw.toString('utf8'));
        } catch {
          return json(res, 400, { error: 'invalid JSON body' });
        }
        const text = String(b.input ?? b.text ?? '').trim();
        if (!text) return json(res, 400, { error: 'input/text is required' });
        const model = typeof b.model === 'string' && b.model.trim() ? b.model.trim() : env.KRIYA_VOICE_TTS_MODEL || undefined;
        const voice = typeof b.voice === 'string' && b.voice.trim() ? b.voice.trim() : undefined;
        const speed = typeof b.speed === 'number' && Number.isFinite(b.speed) ? b.speed : undefined;
        const language = typeof b.language === 'string' && b.language.trim() ? b.language.trim() : 'en';

        const r = await runTts(text, runtime, { model, voice, speed, language });
        const wav = encodeWav(r.audio, r.rate);
        res.writeHead(200, {
          'content-type': 'audio/wav',
          'content-length': String(wav.length),
          'cache-control': 'no-store',
          'x-voice-model': r.model,
          'x-voice-ep': r.ep,
          'x-voice-ms': String(r.ms),
        });
        return void res.end(wav);
      }

      if (p === '/v1/warmup' && method === 'POST') {
        const raw = await readBody(req, 64 * 1024);
        const b = raw.length ? (JSON.parse(raw.toString('utf8')) as { asr?: string; tts?: string }) : {};
        const warmed: string[] = [];
        await runtime.withActivity(() =>
          runtime.serial(async () => {
            if (b.asr) {
              const d = await getOrLoadAsr(b.asr, runtime);
              warmed.push(`asr:${d.id}`);
            }
            if (b.tts) {
              const d = await getOrLoadTts(b.tts, runtime);
              warmed.push(`tts:${d.id}`);
            }
          }),
        );
        return json(res, 200, { ok: true, warmed, loaded: runtime.loadedKeys(), rssMb: runtime.rssMb() });
      }

      if (p === '/v1/unload' && method === 'POST') {
        const raw = await readBody(req, 64 * 1024);
        const b = raw.length ? (JSON.parse(raw.toString('utf8')) as { kind?: 'asr' | 'tts' | 'vad'; model?: string }) : {};
        const unloaded = await runtime.serial(() => runtime.unload(b));
        return json(res, 200, { ok: true, unloaded, loaded: runtime.loadedKeys(), rssMb: runtime.rssMb() });
      }

      return json(res, 404, { error: 'not found' });
    } catch (e) {
      const err = e as Error & { status?: number; url?: string; file?: string; code?: string; retryable?: boolean };
      const status = err instanceof AudioDecodeError ? err.status : typeof err.status === 'number' ? err.status : 500;
      // NAT-VOX1: a model download's URL, file, error code and whether to retry go back to the server (voice-autosetup.json).
      const net = err instanceof voiceModels.MirrorError ? {} : voiceModels.netDetail(err);
      if (status >= 500) process.stderr.write(`voicedaemon: ${req.url ?? ""}: ${err.message}${err.code ? ` [${err.code}]` : ''}\n`);
      if (!res.headersSent) json(res, status, { error: ('message' in net ? net.message : err.message) || 'internal error', ...(err.url ? { url: err.url } : {}), ...(err.file ? { file: err.file } : {}), ...(err.code || ('code' in net && net.code) ? { code: err.code || (net as { code?: string }).code } : {}), ...(typeof err.retryable === 'boolean' ? { retryable: err.retryable } : {}) });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server!.once('error', reject);
    server!.listen(port, host, () => {
      server!.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address() as net.AddressInfo;
  return {
    server,
    runtime,
    port: addr.port,
    host,
    token,
    close: () => shutdown(),
  };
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

// Standalone entry point when spawned by server/voicebackends/onnx.ts
if (isMain()) {
  startVoiceDaemon()
    .then((d) => {
      const onSig = () => void d.close().then(() => process.exit(0));
      process.on('SIGTERM', onSig);
      process.on('SIGINT', onSig);
      // Emit machine-readable ready line on stdout for voicebackends/onnx.ts supervisor.
      process.stdout.write(
        JSON.stringify({
          ready: true,
          port: d.port,
          host: d.host,
          pid: process.pid,
          ramProfile: d.runtime.profile.id,
          ep: d.runtime.activeEp(),
        }) + '\n',
      );
    })
    .catch((e) => {
      process.stderr.write(`voicedaemon: fatal: ${(e as Error).stack || (e as Error).message}\n`);
      process.exit(1);
    });
}
