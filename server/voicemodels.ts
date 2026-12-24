import crypto from 'node:crypto';
import fs from 'node:fs';
import { isTlsTrustError, TLS_PROXY_HINT } from './systemca.ts';
import type http from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ASR_MODELS, modelFiles, TTS_MODELS, VAD_MODEL } from '../web/browservoicelib.js';
import { downloads } from './downloads.ts';

// The in-browser voice's model mirror (docs/kriya-one/browser-voice.md). Browsers load the weights from this server
// (GET /voice-models/<org>/<repo>/resolve/<revision>/<file>) and fall back to Hugging Face when it can't serve them.
// The first time a file is asked for (or a model is chosen in Settings → Voice: prefetch), the server downloads it
// from Hugging Face at the pinned revision into its data volume, checks its size and SHA-256 against the repo's
// listing, and serves it from there afterwards: other devices on the LAN load fast, and it works offline. The weights
// are never in the image. Only the repos below, at their pinned revisions, are served.

/** Pinned revisions (commit SHAs of the Hugging Face repos). Change with care: a new one downloads everything again. */
export const REVISIONS: Record<string, string> = {
  'onnx-community/moonshine-base-ONNX': 'b1e9b6aae3c3c7298f10c3798393fdf38e8fbbad',
  'onnx-community/moonshine-tiny-ONNX': 'a6da1241cd305dcd64eab1edbd615f2bb9aabb95',
  'onnx-community/whisper-base': '27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c',
  'onnx-community/whisper-large-v3-turbo': '360ebcde2559d60bb474678be3c1de9ef347d01a',
  'ryusei-46/parakeet-ultra-ONNX-WebGPU': '9c2bb9be4df050e495f0765470fff9335d8a3bd0',
  'mosiah/fluid-speech-mini-onnx-webgpu': '4c63803a0204f141cca5f83495f6a2669c078d21',
  // 0.4.9 V5: Parakeet TDT-CTC 110M (NVIDIA, CC BY 4.0), the ONNX int4 build by mewse.
  'mewse/parakeet-tdt_ctc-110m-onnx-int4': '0c0efa6d1b69d8a6dfcf4b3a4f78f5a2fc2369de',
  'onnx-community/Kokoro-82M-v1.0-ONNX': '1939ad2a8e416c0acfeecc08a694d14ef25f2231',
  'onnx-community/silero-vad': 'e71cae966052b992a7eca6b17738916ce0eca4ec',
  'Supertone/supertonic-3': '3cadd1ee6394adea1bd021217a0e650ede09a323',
  'KittenML/kitten-tts-2-nano': '0843ae614780b04e4260c91b601e374c4b81250d',
  'Zyphra/ZONOS3-Mini': '2921b8821772b0bd10a04456863d21abf9d2f283',
  // 0.4.10 V6 / 0.4.12: Rumble-2-Flash (Reson8, Apache-2.0), converted for the browser by Kriya, on Hugging Face as
  // UPSTREAM_REPOS says (commit of 5 Dec 2026, all 12 files checked against its SHA256SUMS).
  'kriya-local/rumble-2-flash-web': 'cb585cf0922482bdcc404befc0cc271bdaf929e8',
};

/**
 * Repos the browser knows by a Kriya name → the Hugging Face repo that has the files. web/ names no organisation
 * (test/brand.test.ts), so the catalogue (web/browservoicelib.js) uses the Kriya name and the server, which fetches
 * from Hugging Face, keeps the real one: its mirror downloads from there, and the voice status hands the map to
 * browsers (`upstream`) for their direct fallback (browservoicelib upstreamUrl).
 */
export const UPSTREAM_REPOS: Record<string, string> = {
  'kriya-local/rumble-2-flash-web': 'trueskillacademy/rumble-2-flash-web',
};
/** The Hugging Face repo a repo's files come from. */
export const upstreamRepo = (repo: string) => UPSTREAM_REPOS[repo] ?? repo;

/**
 * Models a server serves from a folder of its own (a dev build, or before they are on Hugging Face): repo → {dir: its
 * folder under localModelDir(), hosted: whether Hugging Face has it too}. A file the folder has is served from there;
 * one it lacks is downloaded from Hugging Face only when hosted (else 404: the browser falls back to another model).
 */
export const LOCAL_SOURCES: Record<string, { dir: string; hosted: boolean }> = {
  'kriya-local/rumble-2-flash-web': { dir: 'rumble-2-flash-web', hosted: true },
};
/** The local model folder: $KRIYA_MODEL_DIR, else <data>/models ($UPA_HOME / $KRIYA_AGENT_ROOT, /agent in container). */
export const localModelDir = () => process.env.KRIYA_MODEL_DIR || path.join(process.env.UPA_HOME || process.env.KRIYA_AGENT_ROOT || '/agent', 'models');
const localSource = (repo: string, file: string) => (LOCAL_SOURCES[repo] ? path.join(localModelDir(), LOCAL_SOURCES[repo].dir, file) : '');

// Read when used (not at import), so a test can point it at a stand-in.
const hf = () => (process.env.UPA_VOICE_MODEL_UPSTREAM || 'https://huggingface.co').replace(/\/+$/, '');
let root = '';
/** Where the files go: a folder of the server's own (Kriya One: $UPA_HOME/.one/voice-models, the data volume). */
export const setRoot = (dir: string) => void (root = dir);
export const getRoot = () => root;
export const mirrorOn = () => !!root && process.env.UPA_VOICE_MIRROR !== '0';

// File names as the repos have them (ZONOS3's voices have spaces: "Mandarin Chinese/…"): no control characters or
// backslashes, no empty, hidden or ".." segments.
const SAFE = /^[^\u0000-\u001f\u007f\\:*?"<>|]+$/;
/** GET /voice-models/… → {repo, rev, file}, or null when it is not one this server serves. */
export function parseModelPath(p: string): { repo: string; rev: string; file: string } | null {
  const m = p.match(/^\/voice-models\/([\w.-]+\/[\w.-]+)\/resolve\/([\w.-]+)\/(.+)$/);
  if (!m) return null;
  const [, repo, rev, raw] = m as unknown as [string, string, string, string];
  let file: string;
  try {
    file = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const pinned = REVISIONS[repo];
  if (!pinned || !SAFE.test(file) || file.split('/').some((s) => !s || s.startsWith('.'))) return null;
  // "main" (what a library asks for when it isn't told a revision) is the pinned one; any other revision isn't served.
  if (rev !== 'main' && rev !== pinned) return null;
  return { repo, rev: pinned, file };
}

const local = (repo: string, rev: string, file: string) => path.join(root, repo, rev, file);

/**
 * NAT-VOX1: sized for a slow PC on a slow link (oldwindows: Windows 10, 3.6 GB RAM, ~1 GB free). There is no total
 * time limit on a file any more (a 300 MB model on a slow link takes as long as it takes): a download is given up only
 * when no byte came for `stallMs`, and a dropped connection resumes where it stopped (HTTP Range), up to `attempts`
 * times. Read when used, so a test can shrink them.
 */
export const limits = { listingTimeoutMs: 60_000, stallMs: 90_000, attempts: 4, retryBaseMs: 2_000 };

export class MirrorError extends Error {
  status: number;
  /** What failed, for the logs and voice-autosetup.json: the URL asked for, the file, the HTTP status, the error code. */
  url?: string;
  file?: string;
  code?: string;
  /** Worth another try (a network error, a 5xx, a stall, a short body). */
  retryable: boolean;
  constructor(status: number, message: string, more: { url?: string; file?: string; code?: string; retryable?: boolean } = {}) {
    super(message);
    this.status = status;
    if (more.url) this.url = more.url;
    if (more.file) this.file = more.file;
    if (more.code) this.code = more.code;
    this.retryable = more.retryable ?? false;
  }
}

/** undici's "fetch failed" says nothing: its cause has the code (ECONNRESET, UND_ERR_SOCKET, ENOTFOUND …). */
export function netDetail(e: unknown): { message: string; code?: string } {
  const err = e as Error & { code?: string; cause?: Error & { code?: string; errors?: (Error & { code?: string })[] } };
  const cause = err?.cause;
  const code = err?.code || cause?.code || cause?.errors?.find((x) => x?.code)?.code;
  const why = cause?.message && cause.message !== err?.message ? `: ${cause.message}` : '';
  const proxy = isTlsTrustError(e) ? ` (${TLS_PROXY_HINT})` : ''; // NAT-TLS1
  return { message: `${err?.message || String(e)}${why}${proxy}`, ...(code ? { code } : {}) };
}

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms).unref());
const retryableStatus = (s: number) => s === 408 || s === 429 || s >= 500;

type Entry = { size: number; sha256?: string };
const listings = new Map<string, Promise<Map<string, Entry>>>();
/** The repo's files at the revision, with sizes and the SHA-256 of the large (LFS) ones. */
function listing(repo: string, rev: string): Promise<Map<string, Entry>> {
  const key = `${repo}@${rev}`;
  if (!listings.has(key)) {
    const p = (async () => {
      const out = new Map<string, Entry>();
      const get = async (url: string) => {
        for (let attempt = 1; ; attempt++) {
          try {
            const r = await fetch(url, { signal: AbortSignal.timeout(limits.listingTimeoutMs) });
            if (!r.ok) throw new MirrorError(r.status === 404 ? 404 : 502, `listing ${repo}: HTTP ${r.status} (${url})`, { url, retryable: retryableStatus(r.status) });
            return (await r.json()) as { type: string; path: string; size: number; lfs?: { oid: string } }[];
          } catch (e) {
            const me = e instanceof MirrorError ? e : new MirrorError(502, `listing ${repo}: ${netDetail(e).message} (${url})`, { url, code: netDetail(e).code, retryable: true });
            if (!me.retryable || attempt >= limits.attempts) throw me;
            console.error(`voice-models: ${me.message}; trying again (${attempt}/${limits.attempts})`);
            await sleep(limits.retryBaseMs * attempt);
          }
        }
      };
      const walk = async (dir: string) => {
        for (const f of await get(`${hf()}/api/models/${upstreamRepo(repo)}/tree/${rev}${dir ? `/${dir.split('/').map(encodeURIComponent).join('/')}` : ''}`)) {
          if (f.type === 'directory') await walk(f.path);
          else out.set(f.path, { size: f.size, ...(f.lfs?.oid ? { sha256: f.lfs.oid } : {}) });
        }
      };
      await walk('');
      return out;
    })();
    listings.set(key, p);
    p.catch(() => listings.delete(key));
  }
  return listings.get(key)!;
}

const pidAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/**
 * NAT-VOX1: a download a process left behind (`<dest>.<pid>.part`: the voice daemon was stopped mid-file, the PC
 * restarted) is picked up where it stopped instead of starting over. Only the part of a process that is gone (or one
 * untouched for 10 minutes), so two live processes never write the same file. Returns the bytes already there.
 */
export function adoptPart(dest: string, tmp: string): number {
  const dir = path.dirname(dest);
  const base = path.basename(dest);
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return 0;
  }
  const re = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.(\\d+)\\.part$`);
  let best = '';
  let bestSize = -1;
  for (const n of names) {
    const m = n.match(re);
    if (!m) continue;
    const f = path.join(dir, n);
    if (f === tmp) continue;
    let st: fs.Stats;
    try {
      st = fs.statSync(f);
    } catch {
      continue;
    }
    const owner = Number(m[1]);
    if (owner !== process.pid && pidAlive(owner) && Date.now() - st.mtimeMs < 10 * 60_000) continue;
    if (st.size > bestSize) {
      if (best) fs.rmSync(best, { force: true });
      best = f;
      bestSize = st.size;
    } else fs.rmSync(f, { force: true });
  }
  if (best) {
    try {
      fs.rmSync(tmp, { force: true });
      fs.renameSync(best, tmp);
    } catch {
      return fs.existsSync(tmp) ? fs.statSync(tmp).size : 0;
    }
  }
  try {
    return fs.statSync(tmp).size;
  } catch {
    return 0;
  }
}

/** Windows: an antivirus scan holds a just-written file for a moment (EPERM/EBUSY/EACCES on rename): try again. */
async function renameRetry(from: string, to: string) {
  for (let i = 0; ; i++) {
    try {
      return fs.renameSync(from, to);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? '';
      if (i >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes(code)) throw e;
      await sleep(250 * (i + 1));
    }
  }
}

/** One attempt: the rest of the file from `tmp`'s size on (Range), into `tmp`. Never blocks the event loop. */
async function downloadOnce(url: string, tmp: string, want: Entry, label: string, onBytes?: (have: number) => void): Promise<void> {
  let have = 0;
  try {
    have = fs.statSync(tmp).size;
  } catch {}
  if (have > want.size) {
    fs.rmSync(tmp, { force: true });
    have = 0;
  }
  onBytes?.(have);
  if (have === want.size) return;
  const ac = new AbortController();
  let stall: NodeJS.Timeout | null = null;
  const arm = () => {
    if (stall) clearTimeout(stall);
    stall = setTimeout(() => ac.abort(new MirrorError(504, `${label}: no data for ${Math.round(limits.stallMs / 1000)} s (${url})`, { url, code: 'STALLED', retryable: true })), limits.stallMs);
    stall.unref();
  };
  arm();
  try {
    let r: Response;
    try {
      r = await fetch(url, { signal: ac.signal, headers: have > 0 ? { range: `bytes=${have}-` } : {} });
    } catch (e) {
      if (ac.signal.aborted && ac.signal.reason instanceof MirrorError) throw ac.signal.reason;
      const d = netDetail(e);
      throw new MirrorError(502, `${label}: ${d.message} (${url})`, { url, code: d.code, retryable: true });
    }
    if (have > 0 && r.status === 200) (have = 0), onBytes?.(0); // the server ignored the Range: from the start
    if (!(r.status === 200 || (have > 0 && r.status === 206)) || !r.body) {
      if (r.status === 416) fs.rmSync(tmp, { force: true });
      throw new MirrorError(r.status === 404 ? 404 : 502, `${label}: Hugging Face answered HTTP ${r.status} (${url})`, { url, retryable: retryableStatus(r.status) || r.status === 416 });
    }
    const body = Readable.fromWeb(r.body as import('node:stream/web').ReadableStream);
    body.on('data', (chunk: Buffer) => {
      arm();
      have += chunk.length;
      onBytes?.(have);
    });
    try {
      await pipeline(body, fs.createWriteStream(tmp, { mode: 0o600, flags: have > 0 ? 'a' : 'w' }));
    } catch (e) {
      if (ac.signal.aborted && ac.signal.reason instanceof MirrorError) throw ac.signal.reason;
      const d = netDetail(e);
      throw new MirrorError(502, `${label}: the download broke off: ${d.message} (${url})`, { url, code: d.code, retryable: true });
    }
  } finally {
    if (stall) clearTimeout(stall);
  }
}

/** SHA-256 of a file, read as a stream (a 300 MB model never blocks the server). */
async function sha256File(f: string): Promise<string> {
  const h = crypto.createHash('sha256');
  for await (const c of fs.createReadStream(f)) h.update(c as Buffer);
  return h.digest('hex');
}

const inflight = new Map<string, Promise<string>>();
const fileProgressListeners = new Map<string, Set<(have: number, total: number) => void>>();

/** The file on disk, downloaded (and checked) first if it isn't there yet. */
export function ensureFile(repo: string, rev: string, file: string, onBytes?: (have: number, total: number) => void): Promise<string> {
  const own = localSource(repo, file);
  if (own && fs.existsSync(own) && fs.statSync(own).isFile()) return Promise.resolve(own);
  // Not on Hugging Face, or the mirror is off (a local source is served then, but nothing is downloaded): 404.
  if (own && (!LOCAL_SOURCES[repo]!.hosted || !mirrorOn())) return Promise.reject(new MirrorError(404, `${file} is not in this server’s model folder (${LOCAL_SOURCES[repo]!.dir})`));
  const dest = local(repo, rev, file);
  if (fs.existsSync(dest)) return Promise.resolve(dest);
  const key = dest;
  if (onBytes) {
    let set = fileProgressListeners.get(key);
    if (!set) fileProgressListeners.set(key, (set = new Set()));
    set.add(onBytes);
  }
  if (!inflight.has(key)) {
    const p = (async () => {
      const want = (await listing(repo, rev)).get(file);
      if (!want) throw new MirrorError(404, `${file} is not in ${repo}`, { file });
      const url = `${hf()}/${upstreamRepo(repo)}/resolve/${rev}/${file.split('/').map(encodeURIComponent).join('/')}`;
      const label = `${repo}/${file}`;
      fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
      const tmp = `${dest}.${process.pid}.part`;
      const resumed = adoptPart(dest, tmp);
      if (resumed > 0) console.log(`voice-models: ${label}: resuming at ${resumed} of ${want.size} bytes`);
      const notify = (have: number) => {
        for (const fn of fileProgressListeners.get(key) ?? []) {
          try {
            fn(have, want.size);
          } catch {}
        }
      };
      for (let attempt = 1; ; attempt++) {
        try {
          await downloadOnce(url, tmp, want, label, notify);
          const size = fs.statSync(tmp).size;
          if (size < want.size) throw new MirrorError(502, `${label}: got ${size} bytes, the repo says ${want.size} (${url})`, { url, retryable: true });
          if (size > want.size) {
            fs.rmSync(tmp, { force: true });
            throw new MirrorError(502, `${label}: got ${size} bytes, the repo says ${want.size} (${url})`, { url, retryable: true });
          }
          if (want.sha256 && (await sha256File(tmp)) !== want.sha256) {
            fs.rmSync(tmp, { force: true });
            throw new MirrorError(502, `${label}: its SHA-256 is not the repo's (${url})`, { url, code: 'SHA256', retryable: true });
          }
          await renameRetry(tmp, dest);
          notify(want.size);
          return dest;
        } catch (e) {
          const me = e instanceof MirrorError ? e : new MirrorError(502, `${label}: ${netDetail(e).message} (${url})`, { url, code: netDetail(e).code });
          me.file ??= file;
          me.url ??= url;
          if (!me.retryable || attempt >= limits.attempts) {
            // A part that may resume later stays (a stall, a dropped connection); a wrong one is gone already.
            console.error(`voice-models: ${me.message}${me.code ? ` [${me.code}]` : ''}; giving up after ${attempt} attempt${attempt === 1 ? '' : 's'}`);
            throw me;
          }
          let have = 0;
          try {
            have = fs.statSync(tmp).size;
          } catch {}
          console.error(`voice-models: ${me.message}${me.code ? ` [${me.code}]` : ''}; trying again from byte ${have} (${attempt}/${limits.attempts})`);
          await sleep(limits.retryBaseMs * attempt);
        }
      }
    })();
    inflight.set(key, p);
    p.finally(() => {
      inflight.delete(key);
      fileProgressListeners.delete(key);
    }).catch(() => {});
  }
  return inflight.get(key)!;
}

/** Return the path of a pinned repo file if already cached locally (local source or voice-models mirror), else null. */
export function localFile(repo: string, file: string): string | null {
  const own = localSource(repo, file);
  if (own && fs.existsSync(own) && fs.statSync(own).isFile()) return own;
  const pinned = REVISIONS[repo];
  if (!pinned || !root) return null;
  const dest = local(repo, pinned, file);
  return fs.existsSync(dest) ? dest : null;
}

/**
 * Resolve a pinned voice model file directly on disk (for server/voicedaemon/drivers.ts): checks localModelDir()
 * and $UPA_HOME/.one/voice-models/<repo>/<pinned>/<file>, downloading and SHA-256 verifying via ensureFile() if absent.
 */
export async function resolveLocalOrEnsure(repo: string, file: string): Promise<string> {
  const pinned = REVISIONS[repo];
  if (!pinned) throw new MirrorError(404, `unpinned voice model repo: ${repo}`);
  if (!SAFE.test(file) || file.split('/').some((s) => !s || s.startsWith('.'))) {
    throw new MirrorError(400, `invalid voice model file path: ${file}`);
  }
  const hit = localFile(repo, file);
  if (hit) return hit;
  return ensureFile(repo, pinned, file);
}

const TYPES: Record<string, string> = { '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.data': 'application/octet-stream', '.onnx': 'application/octet-stream', '.bin': 'application/octet-stream', '.onnx_data': 'application/octet-stream' };

/** GET /voice-models/…: true when handled. */
export async function route(req: http.IncomingMessage, res: http.ServerResponse, p: string): Promise<boolean> {
  if (!p.startsWith('/voice-models/')) return false;
  const m = parseModelPath(p);
  // 404 and 502 tell the browser to load it from Hugging Face instead (web/voiceworker.js). A local source (it
  // downloads nothing) is served with the mirror off too.
  if (!m || (!mirrorOn() && !LOCAL_SOURCES[m.repo])) return res.writeHead(404, { 'content-type': 'text/plain' }).end('not mirrored here'), true;
  try {
    const f = await ensureFile(m.repo, m.rev, m.file);
    const st = fs.statSync(f);
    const own = f === localSource(m.repo, m.file);
    // A local folder's files may change (a newer build copied in): revalidated, not cached for a year.
    const head = { 'content-type': TYPES[path.extname(f)] ?? 'application/octet-stream', 'content-length': String(st.size), 'cache-control': own ? 'no-cache' : 'public, max-age=31536000, immutable', 'x-voice-mirror': own ? 'local' : 'hit' };
    if (req.method === 'HEAD') return res.writeHead(200, head).end(), true;
    res.writeHead(200, head);
    await pipeline(fs.createReadStream(f), res).catch(() => {});
  } catch (e) {
    const status = e instanceof MirrorError ? e.status : 502;
    if (!res.headersSent) res.writeHead(status, { 'content-type': 'text/plain' }).end((e as Error).message);
  }
  return true;
}

// ---------------------------------------------------------------- prefetch, and what is here

export type Choice = { asr: string; tts: string; ttsVoice?: string; device: string; language?: string };
const prefetching = new Map<string, { done: number; total: number; error?: string }>();
let lastPrefetchChoice: Choice | null = null;

/** Retry the last voice-model prefetch (POST /api/one/voice/prefetch). */
export function retryPrefetch(c?: Choice | null): boolean {
  const target = c ?? lastPrefetchChoice;
  if (!target || !mirrorOn()) return false;
  prefetching.delete(JSON.stringify(target));
  prefetch(target);
  return true;
}

/** What 'auto' can become in a browser (browservoicelib recommendAsr, English: Parakeet Ultra is opt-in only). */
export const AUTO_ASR = ['parakeet-110m', 'fluid-speech-mini', 'moonshine-base'];

/** … and in another language (recommendAsr): the larger one where the graphics card carries it. */
export const AUTO_ASR_OTHER = ['whisper-base', 'whisper-large-v3-turbo'];

/** The files a choice needs (both the WebGPU and the WASM variant: the browsers on the LAN differ). */
export function choiceFiles(c: Choice): { repo: string; file: string }[] {
  const out: { repo: string; file: string }[] = [];
  const add = (repo: string, files: string[]) => files.forEach((file) => out.push({ repo, file }));
  // 'auto' (0.4.8): each browser runs the model recommended for it, so the mirror has both ready.
  const asrs = (c.asr === 'auto' ? (c.language && c.language !== 'en' ? AUTO_ASR_OTHER : AUTO_ASR) : [c.asr]).map((id) => ASR_MODELS[id]).filter(Boolean);
  const tts = TTS_MODELS[c.tts];
  const devices = c.device === 'auto' ? ['webgpu', 'wasm'] : [c.device];
  for (const d of devices) {
    for (const asr of asrs) add(asr.repo, modelFiles(asr, d));
    if (tts) add(tts.repo, modelFiles(tts, d));
  }
  add(VAD_MODEL.repo, modelFiles(VAD_MODEL, 'wasm'));
  return out.filter((x, i) => out.findIndex((y) => y.repo === x.repo && y.file === x.file) === i);
}

export type RepoFile = { repo: string; file: string };
const isGroup = (f: string) => f.endsWith('/') || f.includes('*');
const groupRe = (f: string) => new RegExp(`^${f.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}${f.endsWith('/') ? '' : '$'}`);
/** Written when a folder or glob of a repo is here whole (its files alone don't say that). */
const groupMark = (x: RepoFile) => local(x.repo, REVISIONS[x.repo] ?? '-', `.whole-${crypto.createHash('sha256').update(x.file).digest('hex').slice(0, 16)}`);
/** NAT-MODELSAVE1: are all of these on this server? */
export const filesHere = (files: RepoFile[]) => files.every((x) => (isGroup(x.file) ? fs.existsSync(groupMark(x)) : !!localFile(x.repo, x.file)));

/**
 * NAT-MODELSAVE1: get all of these, one after the other, telling the bytes over all of them (what was here already
 * counts as done). Throws at the first that fails; optional: one its repo doesn't have is passed over.
 */
export async function fetchFiles(files: RepoFile[], onBytes: (done: number, total: number | null, step?: string) => void, alive: () => boolean = () => true, optional = false): Promise<void> {
  const all = new Map<string, RepoFile & { size: number }>();
  for (const x of files) {
    const here = !isGroup(x.file) && localFile(x.repo, x.file);
    if (here) {
      all.set(`${x.repo}/${x.file}`, { ...x, size: fs.statSync(here).size });
      continue;
    }
    const list = await listing(x.repo, REVISIONS[x.repo]!);
    const names = isGroup(x.file) ? [...list.keys()].filter((f) => groupRe(x.file).test(f)) : [x.file];
    for (const file of names) {
      const size = list.get(file)?.size;
      if (size === undefined && optional) continue;
      if (size === undefined) throw new MirrorError(404, `${file} is not in ${x.repo}`, { file });
      all.set(`${x.repo}/${file}`, { repo: x.repo, file, size });
    }
  }
  const total = [...all.values()].reduce((n, x) => n + x.size, 0);
  let done = 0;
  let i = 0;
  for (const x of all.values()) {
    if (!alive()) return;
    const step = `File ${++i} of ${all.size}`;
    onBytes(done, total, step);
    const before = done;
    await ensureFile(x.repo, REVISIONS[x.repo]!, x.file, (have) => onBytes(before + have, total, step));
    done += x.size;
  }
  onBytes(done, total);
  for (const x of files) if (isGroup(x.file)) fs.writeFileSync(groupMark(x), '');
}

/** Download what a choice needs, in the background (one at a time). */
export function prefetch(c: Choice): void {
  if (!mirrorOn()) return;
  lastPrefetchChoice = c;
  const key = JSON.stringify(c);
  if (prefetching.has(key) && !prefetching.get(key)!.error) return;
  const files = choiceFiles(c).filter((x) => REVISIONS[x.repo]);
  const st = { done: 0, total: files.length } as { done: number; total: number; error?: string };
  prefetching.set(key, st);
  const dlId = 'voice:models';
  const modelName = 'Voice models';
  void (async () => {
    let firstErr: unknown = null;
    // Folders ("web/zac/") and globs ("web/edit/*.json") are what the repo has under them.
    for (const x of [...files]) {
      if (!x.file.endsWith('/') && !x.file.includes('*')) continue;
      files.splice(files.indexOf(x), 1);
      try {
        const re = new RegExp(`^${x.file.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}${x.file.endsWith('/') ? '' : '$'}`);
        for (const f of (await listing(x.repo, REVISIONS[x.repo]!)).keys()) if (re.test(f)) files.push({ repo: x.repo, file: f });
      } catch (e) {
        st.error = (e as Error).message;
        firstErr ??= e;
      }
    }
    st.total = files.length;
    // Compute total missing bytes across the files to fetch so progress bar reflects real MB.
    const missing: { repo: string; file: string; size: number }[] = [];
    let totalBytes = 0;
    // One listing per repo for the sizes: a listing that fails is not cached by listing(), so asking it again per file
    // would send Hugging Face a tree request (with retries) for every file of that repo.
    const repoListing = new Map<string, Promise<Map<string, Entry> | null>>();
    const sizesOf = (repo: string) => {
      if (!repoListing.has(repo)) {
        repoListing.set(
          repo,
          listing(repo, REVISIONS[repo]!).catch((e) => {
            st.error = (e as Error).message;
            firstErr ??= e;
            return null;
          }),
        );
      }
      return repoListing.get(repo)!;
    };
    for (const x of files) {
      const own = localSource(x.repo, x.file);
      if (own && fs.existsSync(own) && fs.statSync(own).isFile()) {
        st.done++;
        continue;
      }
      const dest = local(x.repo, REVISIONS[x.repo]!, x.file);
      if (fs.existsSync(dest)) {
        st.done++;
        continue;
      }
      const size = (await sizesOf(x.repo))?.get(x.file)?.size ?? 0;
      totalBytes += size;
      missing.push({ repo: x.repo, file: x.file, size });
    }
    if (!missing.length && !st.error) return;
    downloads.start(dlId, {
      kind: 'voice-model',
      name: modelName,
      bytesTotal: totalBytes > 0 ? totalBytes : null,
      step: `Downloading voice models (0/${missing.length})…`,
      retryTarget: '/api/one/voice/prefetch',
    });
    let completedBytes = 0;
    for (let i = 0; i < missing.length; i++) {
      const x = missing[i]!;
      const stepLabel = `Downloading ${path.basename(x.file)} (${i + 1}/${missing.length})…`;
      try {
        await ensureFile(x.repo, REVISIONS[x.repo]!, x.file, (have, fileTotal) => {
          const effTotal = totalBytes > 0 ? Math.max(totalBytes, completedBytes + fileTotal) : null;
          downloads.progress(dlId, completedBytes + have, effTotal, stepLabel);
        });
        completedBytes += x.size;
      } catch (e) {
        // A variant a repo doesn't have isn't an error worth stopping for; anything else is shown.
        if (!(e instanceof MirrorError && e.status === 404)) {
          st.error = (e as Error).message;
          firstErr ??= e;
        }
      }
      st.done++;
    }
    if (st.error) {
      console.error(`voice-models: prefetch: ${st.error}`);
      downloads.fail(dlId, firstErr ?? st.error);
    } else {
      downloads.done(dlId);
    }
  })();
}

/** For Settings → Voice: per model, how much of it this server already has. */
export function mirrorView(c: Choice | null) {
  if (!mirrorOn()) return { on: false };
  const have = (repo: string, files: string[]) => files.filter((f) => fs.existsSync(localSource(repo, f) || '-') || fs.existsSync(local(repo, REVISIONS[repo] ?? '-', f))).length;
  const models: Record<string, { have: number; files: number }> = {};
  for (const [id, m] of [...Object.entries(ASR_MODELS), ...Object.entries(TTS_MODELS)]) {
    const files = [...new Set([...modelFiles(m, 'webgpu'), ...modelFiles(m, 'wasm')])];
    // A folder counts as there when its folder is (the prefetch fills it whole).
    const there = (f: string) => (f.endsWith('/') || f.includes('*') ? fs.existsSync(local(m.repo, REVISIONS[m.repo] ?? '-', f.replace(/\*.*$/, ''))) : have(m.repo, [f]) === 1);
    models[id] = { have: files.filter(there).length, files: files.length };
  }
  const p = c ? prefetching.get(JSON.stringify(c)) : undefined;
  return { on: true, models, prefetch: p ? { ...p } : null };
}
