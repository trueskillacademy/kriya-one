// NAT-MODELSAVE1's stand-ins, shared by test/modelsave.test.ts and test/modelsave-browser.test.ts: a model host
// (Hugging Face's listing and files) that can go on, pause or fail, and a Kriya One server (native mode, the voice
// engine's mock) that downloads from it.
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { encodeWav } from '../server/voicedaemon/wav.ts';
import { REVISIONS } from '../server/voicemodels.ts';
// @ts-ignore plain JS
import { ASR_MODELS, modelFiles, TTS_MODELS, VAD_MODEL } from '../web/browservoicelib.js';
import { freePort, tmpDir } from './harness.ts';

const REPO = path.resolve(import.meta.dirname, '..');
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until<T>(what: string, fn: () => T | Promise<T>, ms = 15_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(80);
  }
}

const BIG = 6_000_000;
const sizeOf = (f: string) => (/\.onnx$/.test(f) ? BIG : 64);
/** go: at once; pause: a third of each big file, then nothing until 'go'; fail: HTTP 404 on the big files (not retried). */
export type HubMode = 'go' | 'pause' | 'fail';
export async function hub() {
  const s = { mode: 'go' as HubMode, asked: [] as string[], url: '', close: () => {} };
  const files = new Map<string, Set<string>>();
  for (const m of [...Object.values(ASR_MODELS), ...Object.values(TTS_MODELS), VAD_MODEL] as any[]) {
    const set = files.get(m.repo) ?? new Set<string>();
    for (const d of ['webgpu', 'webgpu-nof16', 'wasm']) for (const f of modelFiles(m, d) as string[]) if (!f.endsWith('/') && !f.includes('*')) set.add(f);
    files.set(m.repo, set);
  }
  const srv = http.createServer(async (req, res) => {
    const u = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    let m = u.match(/^\/api\/models\/([^/]+\/[^/]+)\/tree\/[^/]+$/);
    if (m) return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify([...(files.get(m[1]!) ?? [])].map((p) => ({ type: 'file', path: p, size: sizeOf(p) }))));
    m = u.match(/^\/([^/]+\/[^/]+)\/resolve\/[^/]+\/(.+)$/);
    if (!m) return res.writeHead(404).end();
    s.asked.push(`${m[1]}/${m[2]}`);
    const total = sizeOf(m[2]!);
    const from = Number(String(req.headers.range ?? '').match(/bytes=(\d+)-/)?.[1] ?? 0);
    if (total === BIG && s.mode === 'fail') return res.writeHead(403).end('no');
    res.writeHead(from ? 206 : 200, { 'content-length': String(total - from) });
    let at = from;
    while (at < total && !res.destroyed) {
      if (s.mode === 'pause' && total === BIG && at >= BIG / 3) {
        await sleep(40);
        continue;
      }
      const n = Math.min(500_000, total - at);
      res.write(Buffer.alloc(n, 1));
      at += n;
      if (total === BIG) await sleep(15);
    }
    res.end();
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  s.url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  s.close = () => (srv.closeAllConnections(), srv.close());
  return s;
}

/** Put a model on the server's disk, as if it had been downloaded before. */
export function plant(home: string, kind: 'asr' | 'tts', id: string) {
  const m = (kind === 'asr' ? ASR_MODELS : TTS_MODELS)[id] as any;
  for (const f of modelFiles(m, 'wasm') as string[]) {
    const p = path.join(home, '.one', 'voice-models', m.repo, REVISIONS[m.repo]!, f);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, 'x');
  }
}

export async function kriya(hubUrl: string, extra: Record<string, string> = {}) {
  const home = tmpDir('kriya-modelsave-');
  const port = await freePort(2);
  const base = `http://127.0.0.1:${port}`;
  let proc: ChildProcess | null = null;
  let cookie = '';
  const k = {
    home, base, out: '',
    cookie: () => cookie,
    async start() {
      const env: NodeJS.ProcessEnv = {
        ...process.env, KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', UPA_HOME: home, HOME: path.join(home, 'home'), UPA_HOST: '127.0.0.1', UPA_PORT: String(port), UPA_CANVAS_PORT: String(port + 1), KRIYA_ONE_PORT: String(port),
        UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', KRIYA_VOICE_AUTO_SETUP: '0', KRIYA_VOICE_BENCH: '0', KRIYA_VOICE_MOCK: '1', KRIYA_VOICE_GPU: 'none', UPA_VOICE_MODEL_UPSTREAM: hubUrl, KRIYA_ONE_HEALTH_MS: '0', KRIYA_ONE_CLI: '0',
        CLAUDE_CONFIG_DIR: path.join(home, 'claude'), UPA_TMUX_SOCKET: `t2-modelsave-${port}`, ...extra,
      };
      for (const x of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_COOKIE_NAME', 'KRIYA_AGENT_ROOT']) delete env[x];
      fs.mkdirSync(path.join(home, 'home'), { recursive: true });
      const p = (proc = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] }));
      p.stderr!.on('data', (d) => (k.out += d));
      await new Promise<void>((ok, no) => {
        p.stdout!.on('data', (d) => ((k.out += d), k.out.includes('upa: http') && ok()));
        p.on('exit', (c) => no(new Error(`server exited ${c}: ${k.out.slice(-3000)}`)));
      });
      k.out = '';
    },
    async stop(sig: NodeJS.Signals = 'SIGTERM') {
      const p = proc;
      proc = null;
      // A killed server leaves its voice engine behind (it would end itself after 10 idle minutes): take it along.
      const left = sig === 'SIGKILL' && p?.pid ? spawnSync('pgrep', ['-P', String(p.pid), '-f', 'voicedaemon'], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).map(Number) : [];
      if (p && p.exitCode === null && p.signalCode === null) await new Promise<void>((ok) => (p.once('exit', () => ok()), p.kill(sig)));
      for (const pid of left) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {}
      }
    },
    page(p: string): Promise<string> {
      return new Promise((ok, no) =>
        http.get(base + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
          let s = '';
          r.setEncoding('utf8').on('data', (c) => (s += c)).on('end', () => ok(s));
        }).on('error', no));
    },
    async api(p: string, body?: unknown): Promise<any> {
      const token = body === undefined ? '' : ((await k.page('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '');
      const r = await fetch(base + p, { method: body === undefined ? 'GET' : 'POST', headers: { ...(cookie ? { cookie } : {}), ...(token ? { 'x-upa-panel': token } : {}), 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), redirect: 'manual' });
      const set = r.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0]!;
      const t = await r.text();
      assert.ok(r.status < 300, `${p}: ${r.status} ${t.slice(0, 400)}`);
      return t ? JSON.parse(t) : null;
    },
    /** Say something: {status, body} of the panel's own transcribe call; the engine's mock answers with the model it used. */
    async hear() {
      const r = await fetch(`${base}/api/voice/transcribe`, { method: 'POST', headers: { cookie, 'content-type': 'audio/wav' }, body: new Uint8Array(encodeWav(new Float32Array(16000).fill(0.1), 16000)) });
      return { status: r.status, body: (await r.json()) as { text?: string; error?: string } };
    },
    change: async (key: string) => (await k.api('/api/one/downloads')).items.find((x: any) => x.change?.key === key),
  };
  return k;
}
export const ONBOARD_PASSWORD = 'modelsave-pass-1234';
