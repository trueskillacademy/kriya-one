import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { splitPathList } from './config.ts';
import { isNative } from './runtime.ts';

// Settings → Updates (U1): checks the native release manifest (`latest.json` from GitHub Releases
// trueskillacademy/kriya-one, or KRIYA_UPDATE_MANIFEST_URL), returning the version, the platform's asset URL, its
// SHA-256 digest and size, and the release notes. server/nativeupdater.ts applies it. A source checkout (npm start)
// is checked the same way but updates with git.

const DOWNLOAD_BASE = (process.env.KRIYA_ONE_DOWNLOAD || 'https://getkriya.in').replace(/\/+$/, '');
export const DEFAULT_NATIVE_MANIFEST_URL = 'https://github.com/trueskillacademy/kriya-one/releases/latest/download/latest.json';
export const PRIMARY_RELEASE_HOST = 'getkriya.in';
export const MIRROR_RELEASE_HOST = 'kriya-ai.web.app';
export const PINNED_RELEASE_HOSTS = Object.freeze(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com', 'getkriya.in', 'kriya-ai.web.app']);
const CACHE_MS = 10 * 60_000;

export function mirrorReleaseUrl(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.hostname.toLowerCase() !== PRIMARY_RELEASE_HOST) return null;
  u.hostname = MIRROR_RELEASE_HOST;
  return u.toString();
}

export function isAllowedReleaseUrl(url: string, extraAllowedUrl?: string, allowFile = false): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol === 'file:') return allowFile;
  const host = u.hostname.toLowerCase();
  if (u.protocol === 'https:') {
    let extraHost = '';
    if (extraAllowedUrl) {
      try {
        extraHost = new URL(extraAllowedUrl).hostname.toLowerCase();
      } catch {}
    }
    return PINNED_RELEASE_HOSTS.includes(host) || (!!extraHost && host === extraHost);
  }
  return u.protocol === 'http:' && (host === '127.0.0.1' || host === 'localhost' || host === '[::1]');
}

export function isHtmlBlockPage(res: Response, head: Buffer | Uint8Array | string): boolean {
  const ct = String(res.headers.get('content-type') || '').toLowerCase();
  if (ct.startsWith('text/html')) return true;
  const text = Buffer.isBuffer(head)
    ? head.subarray(0, 512).toString('utf8')
    : head instanceof Uint8Array
      ? Buffer.from(head.subarray(0, 512)).toString('utf8')
      : String(head || '').slice(0, 512);
  return /^\s*(?:<!doctype\s+html|<html(?:\s|>|$))/i.test(text);
}

async function resolveReleaseResponseOnce(
  url: string,
  opts: { fetchImpl: typeof fetch; timeoutMs: number; headers?: Record<string, string>; extraAllowedUrl?: string },
): Promise<{ res: Response; finalUrl: string }> {
  let cur = url;
  for (let i = 0; i <= 5; i++) {
    if (!isAllowedReleaseUrl(cur, opts.extraAllowedUrl, i === 0)) {
      throw new Error(`refused ${cur}: Kriya downloads only over HTTPS from its release hosts, never from a redirect elsewhere`);
    }
    const res = await opts.fetchImpl(cur, {
      redirect: 'manual',
      headers: opts.headers,
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      await res.body?.cancel().catch(() => {});
      const loc = res.headers.get('location');
      if (!loc) throw new Error(`redirect without Location from ${cur}`);
      cur = new URL(loc, cur).toString();
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`release HTTP ${res.status} from ${cur}`);
    }
    if (isHtmlBlockPage(res, '')) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`refused ${cur}: got an HTML page instead of a Kriya release file (blocked by a firewall?)`);
    }
    return { res, finalUrl: cur };
  }
  throw new Error(`too many redirects from ${url}`);
}

async function fetchReleaseOnce(
  url: string,
  opts: { fetchImpl: typeof fetch; timeoutMs: number; headers?: Record<string, string>; extraAllowedUrl?: string },
): Promise<{ res: Response; body: Buffer }> {
  const { res, finalUrl } = await resolveReleaseResponseOnce(url, opts);
  const body = Buffer.from(await res.arrayBuffer());
  if (isHtmlBlockPage(res, body)) {
    throw new Error(`refused ${finalUrl}: got an HTML page instead of a Kriya release file (blocked by a firewall?)`);
  }
  return { res, body };
}

/** Fetch a small release file (e.g. latest.json) with pinned-host redirect checks, HTML block-page detection, and one-time getkriya.in -> kriya-ai.web.app fallback. */
export async function fetchWithMirror(
  url: string,
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number; headers?: Record<string, string>; extraAllowedUrl?: string; log?: (msg: string) => void } = {},
): Promise<{ res: Response; body: Buffer; usedMirror: boolean }> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const log = opts.log ?? ((s: string) => console.log(s));
  const mirror = mirrorReleaseUrl(url);
  try {
    const r = await fetchReleaseOnce(url, { fetchImpl, timeoutMs, headers: opts.headers, extraAllowedUrl: opts.extraAllowedUrl });
    return { ...r, usedMirror: false };
  } catch (err) {
    if (mirror) {
      log(`${PRIMARY_RELEASE_HOST} could not be reached; trying ${MIRROR_RELEASE_HOST} instead.`);
      const r = await fetchReleaseOnce(mirror, { fetchImpl, timeoutMs, headers: opts.headers, extraAllowedUrl: opts.extraAllowedUrl });
      return { ...r, usedMirror: true };
    }
    throw err;
  }
}

async function downloadReleaseToFileOnce(
  url: string,
  destPath: string,
  opts: { fetchImpl: typeof fetch; timeoutMs: number; headers?: Record<string, string>; extraAllowedUrl?: string; maxBytes?: number },
): Promise<{ res: Response; bytes: number }> {
  const { res, finalUrl } = await resolveReleaseResponseOnce(url, opts);
  if (!res.body) throw new Error(`empty response body while downloading ${finalUrl}`);

  let head = Buffer.alloc(0);
  let headChecked = false;
  let bytes = 0;
  const maxBytes = opts.maxBytes;

  const inspectHead = new Transform({
    transform(chunk, _enc, cb) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buf.length;
      if (maxBytes !== undefined && bytes > maxBytes) {
        cb(new Error(`release file exceeds maximum size (${bytes} > ${maxBytes})`));
        return;
      }
      if (!headChecked) {
        const need = 512 - head.length;
        if (need > 0) head = Buffer.concat([head, buf.subarray(0, need)]);
        if (head.length >= 512) {
          headChecked = true;
          if (isHtmlBlockPage(res, head)) {
            cb(new Error(`refused ${finalUrl}: got an HTML page instead of a Kriya release file (blocked by a firewall?)`));
            return;
          }
        }
      }
      cb(null, buf);
    },
    flush(cb) {
      if (!headChecked) {
        headChecked = true;
        if (isHtmlBlockPage(res, head)) {
          cb(new Error(`refused ${finalUrl}: got an HTML page instead of a Kriya release file (blocked by a firewall?)`));
          return;
        }
      }
      cb();
    },
  });

  try {
    await pipeline(Readable.fromWeb(res.body as any), inspectHead, fs.createWriteStream(destPath, { mode: 0o600 }));
    if (bytes === 0) throw new Error(`empty response body while downloading ${finalUrl}`);
    return { res, bytes };
  } catch (err) {
    fs.rmSync(destPath, { force: true });
    throw err;
  }
}

/** Stream a large release file directly to disk without buffering it in memory, inspecting only content-type and the first 512 bytes for HTML block pages. */
export async function downloadToFileWithMirror(
  url: string,
  destPath: string,
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number; headers?: Record<string, string>; extraAllowedUrl?: string; maxBytes?: number; log?: (msg: string) => void } = {},
): Promise<{ res: Response; bytes: number; usedMirror: boolean }> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 10 * 60_000;
  const log = opts.log ?? ((s: string) => console.log(s));
  const mirror = mirrorReleaseUrl(url);
  try {
    const r = await downloadReleaseToFileOnce(url, destPath, {
      fetchImpl,
      timeoutMs,
      headers: opts.headers,
      extraAllowedUrl: opts.extraAllowedUrl,
      maxBytes: opts.maxBytes,
    });
    return { ...r, usedMirror: false };
  } catch (err) {
    if (mirror) {
      log(`${PRIMARY_RELEASE_HOST} could not be reached; trying ${MIRROR_RELEASE_HOST} instead.`);
      const r = await downloadReleaseToFileOnce(mirror, destPath, {
        fetchImpl,
        timeoutMs,
        headers: opts.headers,
        extraAllowedUrl: opts.extraAllowedUrl,
        maxBytes: opts.maxBytes,
      });
      return { ...r, usedMirror: true };
    }
    throw err;
  }
}

export type NativeManifestAsset = {
  url: string;
  sha256: string;
  size: number;
  filename?: string;
  format?: string;
};

export type NativeManifest = {
  version: string;
  revision?: string | null;
  releasedAt?: string | null;
  notes?: string | null;
  notesUrl?: string | null;
  changes?: string[];
  assets: Record<string, NativeManifestAsset>;
};

export type NativeLatest = {
  version: string;
  revision: string | null;
  notes: string | null;
  notesUrl: string | null;
  changes: string[];
  platform: string;
  asset: NativeManifestAsset | null;
  manifestUrl: string;
};

export type Check = {
  at: string;
  latest: string | null;
  revision: string | null;
  newer: boolean;
  changes: string[];
  notes: string | null;
  notesUrl?: string | null;
  channel?: 'native';
  platform?: string;
  asset?: NativeManifestAsset | null;
  error: string | null;
};

let last: Check | null = null;

/** Clear the cached update check (used by tests or after an update is applied). */
export function resetCheckCache(): void {
  last = null;
}

/** package.json's version (or KRIYA_ONE_VERSION override). */
export function version(env: NodeJS.ProcessEnv = process.env): string {
  if (env.KRIYA_ONE_VERSION) return env.KRIYA_ONE_VERSION;
  try {
    return String(JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'package.json'), 'utf8')).version || 'dev');
  } catch {
    return 'dev';
  }
}

/** Platform asset key in the native release manifest: darwin-arm64, darwin-x64, win32-x64, linux-arm64, linux-x64. */
export function nativePlatformKey(
  platform: NodeJS.Platform = process.platform,
  cpuArch: string = process.arch,
): string {
  const normArch = cpuArch === 'amd64' || cpuArch === 'x86_64' ? 'x64' : cpuArch === 'aarch64' ? 'arm64' : cpuArch;
  return `${platform}-${normArch}`;
}

/** Configured native release manifest URL (KRIYA_UPDATE_MANIFEST_URL or GitHub Releases latest.json). */
export function nativeManifestUrl(env: NodeJS.ProcessEnv = process.env): string {
  const custom = env.KRIYA_UPDATE_MANIFEST_URL?.trim();
  return custom || DEFAULT_NATIVE_MANIFEST_URL;
}

/** The image the installer ran (KRIYA_ONE_IMAGE in the container) and the tag it follows: a version tag follows latest. */
export function newer(a: string, b: string): boolean {
  return compareVersions(a, b) > 0;
}

/**
 * Semver order (NAT-UPD2): X.Y.Z numerically, then a pre-release below its release (0.5.1-rc.1 < 0.5.1), pre-release
 * identifiers one by one (numbers as numbers, below words; fewer below more): 0.5.1-dev.2 < 0.5.1-dev.3 < 0.5.1-dev.10.
 * A leading v and +build metadata are ignored. desktop/updater.mjs compareVersions is the same.
 */
export function compareVersions(a: string, b: string): number {
  const parse = (s: string) => {
    const v = String(s || '').trim().replace(/^v/, '').replace(/\+.*$/, '');
    const dash = v.indexOf('-');
    const core = (dash < 0 ? v : v.slice(0, dash)).split('.').map((x) => Number(x) || 0);
    return { core, pre: dash < 0 ? [] : v.slice(dash + 1).split('.') };
  };
  const x = parse(a);
  const y = parse(b);
  for (let k = 0; k < Math.max(x.core.length, y.core.length); k++) {
    const d = (x.core[k] ?? 0) - (y.core[k] ?? 0);
    if (d) return Math.sign(d);
  }
  if (!x.pre.length || !y.pre.length) return Math.sign(y.pre.length - x.pre.length);
  for (let k = 0; k < Math.max(x.pre.length, y.pre.length); k++) {
    const p = x.pre[k];
    const q = y.pre[k];
    if (p === undefined || q === undefined) return p === undefined ? -1 : 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Math.sign(Number(p) - Number(q));
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

/** The CHANGELOG's sections ("## 0.5.0 …", newest first) newer than `from` and up to `to`. */
export function changesBetween(text: string, from: string, to: string | null): string[] {
  const out: string[] = [];
  let on = false;
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^##\s+(\S+)/);
    if (m) on = newer(m[1]!, from) && (!to || !newer(m[1]!, to));
    if (on && out.length < 60) out.push(line);
  }
  while (out.length && !out[out.length - 1]!.trim()) out.pop();
  return out;
}


function parseNativeAsset(raw: unknown): NativeManifestAsset | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const url = typeof r.url === 'string' ? r.url.trim() : '';
  const sha256 = typeof r.sha256 === 'string' ? r.sha256.trim().toLowerCase() : '';
  const size = Number(r.size);
  if (!url || !/^(https?:\/\/|file:\/\/)/i.test(url)) return null;
  if (!/^[a-f0-9]{64}$/.test(sha256)) return null;
  if (!Number.isFinite(size) || size < 0) return null;
  return {
    url,
    sha256,
    size: Math.round(size),
    ...(typeof r.filename === 'string' && r.filename.trim() ? { filename: r.filename.trim() } : {}),
    ...(typeof r.format === 'string' && r.format.trim() ? { format: r.format.trim() } : {}),
  };
}

/** Fetch and validate the native release manifest (`latest.json`) for the given platform/arch (U1). */
export async function fetchNativeManifest(opts: {
  url?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
} = {}): Promise<NativeLatest> {
  const env = opts.env ?? process.env;
  const manifestUrl = opts.url?.trim() || nativeManifestUrl(env);
  const platformKey = nativePlatformKey(opts.platform ?? process.platform, opts.arch ?? process.arch);
  const doFetch = opts.fetchImpl ?? fetch;

  let raw: unknown;
  if (manifestUrl.startsWith('file://')) {
    const filePath = new URL(manifestUrl);
    raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } else {
    const { body } = await fetchWithMirror(manifestUrl, {
      fetchImpl: doFetch,
      timeoutMs: 20_000,
      headers: { accept: 'application/json' },
      extraAllowedUrl: manifestUrl,
    });
    raw = JSON.parse(body.toString('utf8'));
  }

  if (!raw || typeof raw !== 'object') throw new Error('invalid release manifest: expected JSON object');
  const m = raw as Record<string, unknown>;
  const ver = typeof m.version === 'string' ? m.version.trim().replace(/^v/, '') : '';
  if (!ver) throw new Error('invalid release manifest: missing version');

  const assetsObj = m.assets && typeof m.assets === 'object' ? (m.assets as Record<string, unknown>) : {};
  const rawAsset = assetsObj[platformKey];
  const asset = rawAsset !== undefined ? parseNativeAsset(rawAsset) : null;
  if (rawAsset !== undefined && !asset) {
    throw new Error(`invalid release manifest asset for ${platformKey} (requires valid url, 64-char sha256, and size)`);
  }

  const notesUrl =
    typeof m.notesUrl === 'string' && /^https?:\/\//i.test(m.notesUrl.trim())
      ? m.notesUrl.trim()
      : `https://github.com/trueskillacademy/kriya-one/releases/tag/v${ver}`;
  const notes = typeof m.notes === 'string' ? m.notes : null;
  const revision = typeof m.revision === 'string' ? m.revision : null;
  const changes = Array.isArray(m.changes) ? m.changes.filter((c): c is string => typeof c === 'string').slice(0, 60) : [];

  return { version: ver, revision, notes, notesUrl, changes, platform: platformKey, asset, manifestUrl };
}

export async function check(
  force = false,
  opts: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; arch?: string; fetchImpl?: typeof fetch } = {},
): Promise<Check> {
  const env = opts.env ?? process.env;
  if (!force && last && Date.now() - Date.parse(last.at) < CACHE_MS) return last;
  const current = version(env);
  const at = new Date().toISOString();

  // U1: the native release manifest channel.
  {
    const platformKey = nativePlatformKey(opts.platform ?? process.platform, opts.arch ?? process.arch);
    try {
      const m = await fetchNativeManifest({ env, platform: opts.platform, arch: opts.arch, fetchImpl: opts.fetchImpl });
      const isNewer = !!m.version && newer(m.version, current);
      return (last = {
        at,
        latest: m.version,
        revision: m.revision,
        newer: isNewer,
        changes: m.changes,
        notes: m.notes,
        notesUrl: m.notesUrl,
        channel: 'native',
        platform: m.platform,
        asset: m.asset,
        error: null,
      });
    } catch (e) {
      return (last = {
        at,
        latest: null,
        revision: null,
        newer: false,
        changes: [],
        notes: null,
        notesUrl: null,
        channel: 'native',
        platform: platformKey,
        asset: null,
        error: (e as Error).message,
      });
    }
  }

}

export type Share = { name: string; path: string; mode: 'ro' | 'rw'; host: string | null };
/**
 * The folders shared with this instance: KRIYA_ONE_SHARES (path:name:ro|rw, |-separated), else UPA_FILE_ROOTS.
 */
export function shares(env: NodeJS.ProcessEnv = process.env, mountinfo = readMountinfo(), platform: NodeJS.Platform = process.platform): Share[] {
  const pm = platform === 'win32' ? path.win32 : path;
  const rawBase = isNative(env) && (env.UPA_SHARED_DIR || env.KRIYA_SHARED_ROOT)
    ? (platform === 'win32' ? pm.normalize((env.UPA_SHARED_DIR || env.KRIYA_SHARED_ROOT!).replace(/\//g, '\\')) : path.resolve(env.UPA_SHARED_DIR || env.KRIYA_SHARED_ROOT!))
    : '/shared';
  const sharedBase = rawBase.replace(/[/\\]+$/, '');
  const sep = platform === 'win32' ? '\\' : '/';
  const prefix = `${sharedBase}${sep}`;
  const ro = new Map<string, boolean>();
  for (const l of mountinfo.split('\n')) {
    const f = l.split(' ');
    if (f[4]?.startsWith(prefix)) ro.set(f[4], /(^|,)ro(,|$)/.test(f[5] ?? ''));
  }
  const out: Share[] = [];
  const saved = (env.KRIYA_ONE_SHARES ?? '').split('|').filter(Boolean);
  if (saved.length) {
    for (const e of saved) {
      const m = e.match(/^(.*):([^:]+):(ro|rw)$/);
      if (!m) continue;
      const hostPath = m[1]!;
      const at = `${prefix}${m[2]}`;
      out.push({ name: m[2]!, path: at, mode: ro.has(at) ? (ro.get(at) ? 'ro' : 'rw') : (m[3] as 'ro' | 'rw'), host: hostPath });
    }
    return out;
  }
  // X13: split UPA_FILE_ROOTS with path.delimiter / splitPathList (never raw ':', preserving Windows C:\... paths).
  for (const r of splitPathList(env.UPA_FILE_ROOTS, platform)) {
    const normR = platform === 'win32' ? pm.normalize(r.replace(/\//g, '\\')) : r;
    if (normR.startsWith(prefix)) {
      out.push({ name: normR.slice(prefix.length), path: normR, mode: ro.get(normR) ? 'ro' : 'rw', host: null });
    } else if (isNative(env) && normR && normR !== sharedBase) {
      out.push({ name: pm.basename(normR) || normR, path: normR, mode: 'rw', host: normR });
    }
  }
  return out;
}
function readMountinfo(): string {
  try {
    return fs.readFileSync('/proc/self/mountinfo', 'utf8');
  } catch {
    return '';
  }
}

/** Kriya Native updates itself in place on macOS and Windows; on Linux the package (.deb, AppImage) updates it. */
export function selfUpdateSupported(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== 'linux';
}

/** What Settings → Updates shows. */
export function view(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, cpuArch: string = process.arch) {
  const name = env.KRIYA_ONE_NAME || 'assistant';
  if (isNative(env)) {
    return {
      runtime: 'native' as const,
      channel: 'native' as const,
      platform: nativePlatformKey(platform, cpuArch),
      manifestUrl: nativeManifestUrl(env),
      // NAT-LNX3 F3: Linux installs (the .deb, the AppImage, install.sh) update with their package, never in place.
      selfUpdateSupported: selfUpdateSupported(platform),
      sharesApi: true,
      shares: shares(env, '', platform),
      addShare: null,
      removeShare: null,
      version: version(env),
      image: null,
      name,
      command: null,
      checkCommand: null,
      portal: DOWNLOAD_BASE,
      last,
    };
  }
  // A source checkout (npm start): it updates with git, so there is no self-update here.
  return {
    runtime: 'source' as const,
    channel: 'native' as const,
    platform: nativePlatformKey(platform, cpuArch),
    manifestUrl: nativeManifestUrl(env),
    selfUpdateSupported: false,
    sharesApi: false,
    shares: shares(env, '', platform),
    addShare: null,
    removeShare: null,
    version: version(env),
    image: null,
    name,
    command: null,
    checkCommand: null,
    portal: DOWNLOAD_BASE,
    last,
  };
}

type Ctx = { json: (res: http.ServerResponse, status: number, body: unknown) => void };
/** /api/one/version (GET: the view) and /api/one/version/check (POST: check the channel now). */
export async function route(_req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, ctx: Ctx): Promise<boolean> {
  if (p === '/api/one/version' && method === 'GET') return ctx.json(res, 200, view()), true;
  if (p === '/api/one/version/check' && method === 'POST') return await check(true), ctx.json(res, 200, view()), true;
  return false;
}
