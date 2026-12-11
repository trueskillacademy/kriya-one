import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ASR_MODELS, modelFiles, TTS_MODELS, VAD_MODEL } from '../web/browservoicelib.js';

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

type Entry = { size: number; sha256?: string };
const listings = new Map<string, Promise<Map<string, Entry>>>();
/** The repo's files at the revision, with sizes and the SHA-256 of the large (LFS) ones. */
function listing(repo: string, rev: string): Promise<Map<string, Entry>> {
  const key = `${repo}@${rev}`;
  if (!listings.has(key)) {
    const p = (async () => {
      const out = new Map<string, Entry>();
      const walk = async (dir: string) => {
        const r = await fetch(`${hf()}/api/models/${upstreamRepo(repo)}/tree/${rev}${dir ? `/${dir.split('/').map(encodeURIComponent).join('/')}` : ''}`, { signal: AbortSignal.timeout(20_000) });
        if (!r.ok) throw new Error(`listing ${repo}: HTTP ${r.status}`);
        for (const f of (await r.json()) as { type: string; path: string; size: number; lfs?: { oid: string } }[]) {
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

const inflight = new Map<string, Promise<string>>();
/** The file on disk, downloaded (and checked) first if it isn't there yet. */
export function ensureFile(repo: string, rev: string, file: string): Promise<string> {
  const own = localSource(repo, file);
  if (own && fs.existsSync(own) && fs.statSync(own).isFile()) return Promise.resolve(own);
  // Not on Hugging Face, or the mirror is off (a local source is served then, but nothing is downloaded): 404.
  if (own && (!LOCAL_SOURCES[repo]!.hosted || !mirrorOn())) return Promise.reject(new MirrorError(404, `${file} is not in this server’s model folder (${LOCAL_SOURCES[repo]!.dir})`));
  const dest = local(repo, rev, file);
  if (fs.existsSync(dest)) return Promise.resolve(dest);
  const key = dest;
  if (!inflight.has(key)) {
    const p = (async () => {
      const want = (await listing(repo, rev)).get(file);
      if (!want) throw new MirrorError(404, `${file} is not in ${repo}`);
      const r = await fetch(`${hf()}/${upstreamRepo(repo)}/resolve/${rev}/${file.split('/').map(encodeURIComponent).join('/')}`, { signal: AbortSignal.timeout(30 * 60_000) });
      if (!r.ok || !r.body) throw new MirrorError(502, `Hugging Face: HTTP ${r.status} for ${repo}/${file}`);
      fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
      const tmp = `${dest}.${process.pid}.part`;
      const hash = crypto.createHash('sha256');
      let size = 0;
      const body = Readable.fromWeb(r.body as import('node:stream/web').ReadableStream);
      body.on('data', (c: Buffer) => (hash.update(c), (size += c.length)));
      try {
        await pipeline(body, fs.createWriteStream(tmp, { mode: 0o600 }));
        if (size !== want.size) throw new MirrorError(502, `${file}: got ${size} bytes, the repo says ${want.size}`);
        if (want.sha256 && hash.digest('hex') !== want.sha256) throw new MirrorError(502, `${file}: its SHA-256 is not the repo's`);
        fs.renameSync(tmp, dest);
      } catch (e) {
        fs.rmSync(tmp, { force: true });
        throw e;
      }
      return dest;
    })();
    inflight.set(key, p);
    p.finally(() => inflight.delete(key)).catch(() => {});
  }
  return inflight.get(key)!;
}

export class MirrorError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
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

export type Choice = { asr: string; tts: string; ttsVoice?: string; device: string };
const prefetching = new Map<string, { done: number; total: number; error?: string }>();

/** What 'auto' can become in a browser (browservoicelib recommendAsr, English: Parakeet Ultra is opt-in only). */
export const AUTO_ASR = ['parakeet-110m', 'fluid-speech-mini', 'moonshine-base'];

/** The files a choice needs (both the WebGPU and the WASM variant: the browsers on the LAN differ). */
export function choiceFiles(c: Choice): { repo: string; file: string }[] {
  const out: { repo: string; file: string }[] = [];
  const add = (repo: string, files: string[]) => files.forEach((file) => out.push({ repo, file }));
  // 'auto' (0.4.8): each browser runs the model recommended for it, so the mirror has both ready.
  const asrs = (c.asr === 'auto' ? AUTO_ASR : [c.asr]).map((id) => ASR_MODELS[id]).filter(Boolean);
  const tts = TTS_MODELS[c.tts];
  const devices = c.device === 'auto' ? ['webgpu', 'wasm'] : [c.device];
  for (const d of devices) {
    for (const asr of asrs) add(asr.repo, modelFiles(asr, d));
    if (tts) add(tts.repo, modelFiles(tts, d));
  }
  add(VAD_MODEL.repo, modelFiles(VAD_MODEL, 'wasm'));
  return out.filter((x, i) => out.findIndex((y) => y.repo === x.repo && y.file === x.file) === i);
}

/** Download what a choice needs, in the background (one at a time). */
export function prefetch(c: Choice): void {
  if (!mirrorOn()) return;
  const key = JSON.stringify(c);
  if (prefetching.has(key) && !prefetching.get(key)!.error) return;
  const files = choiceFiles(c).filter((x) => REVISIONS[x.repo]);
  const st = { done: 0, total: files.length } as { done: number; total: number; error?: string };
  prefetching.set(key, st);
  void (async () => {
    // Folders ("web/zac/") and globs ("web/edit/*.json") are what the repo has under them.
    for (const x of [...files]) {
      if (!x.file.endsWith('/') && !x.file.includes('*')) continue;
      files.splice(files.indexOf(x), 1);
      try {
        const re = new RegExp(`^${x.file.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}${x.file.endsWith('/') ? '' : '$'}`);
        for (const f of (await listing(x.repo, REVISIONS[x.repo]!)).keys()) if (re.test(f)) files.push({ repo: x.repo, file: f });
      } catch (e) {
        st.error = (e as Error).message;
      }
    }
    st.total = files.length;
    for (const x of files) {
      try {
        await ensureFile(x.repo, REVISIONS[x.repo]!, x.file);
      } catch (e) {
        // A variant a repo doesn't have isn't an error worth stopping for; anything else is shown.
        if (!(e instanceof MirrorError && e.status === 404)) st.error = (e as Error).message;
      }
      st.done++;
    }
    if (st.error) console.error(`voice-models: prefetch: ${st.error}`);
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
