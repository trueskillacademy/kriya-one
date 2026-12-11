import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { splitPathList } from './config.ts';
import { isNative } from './runtime.ts';

// Settings → System → Version and updates:
// - Native mode (U1): checks the native release manifest (`latest.json` from GitHub Releases
//   trueskillacademy/kriya-one or configurable KRIYA_UPDATE_MANIFEST_URL), returning version, platform-specific
//   asset URL, SHA-256 digest, size, and release notes URL — never instructing native users to run `kriya-one update`.
// - Container mode: checks the public OCI image registry (Docker Registry HTTP API v2) as before.

const DEFAULT_IMAGE = 'ghcr.io/trueskillacademy/kriya-one:latest';
const DOWNLOAD_BASE = (process.env.KRIYA_ONE_DOWNLOAD || 'https://getkriya.in').replace(/\/+$/, '');
export const DEFAULT_NATIVE_MANIFEST_URL = 'https://github.com/trueskillacademy/kriya-one/releases/latest/download/latest.json';
const ACCEPT = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(',');
const CACHE_MS = 10 * 60_000;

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
  channel?: 'native' | 'container';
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
export function parseImage(image: string): { registry: string; repo: string; tag: string; ref: string; local: boolean } {
  let i = image.replace(/@.*$/, '');
  let tag = 'latest';
  const lastPart = i.slice(i.lastIndexOf('/') + 1);
  if (lastPart.includes(':')) (tag = lastPart.slice(lastPart.indexOf(':') + 1)), (i = i.slice(0, i.lastIndexOf(':')));
  const first = i.split('/')[0]!;
  const hasReg = i.includes('/') && (first.includes('.') || first.includes(':') || first === 'localhost');
  const registry = hasReg ? first : 'registry-1.docker.io';
  let repo = hasReg ? i.slice(first.length + 1) : i;
  if (!hasReg && !repo.includes('/')) repo = `library/${repo}`;
  if (/^v?\d+(\.\d+)+/.test(tag)) tag = 'latest';
  return { registry, repo, tag, ref: `${i}:${tag}`, local: !i.includes('/') };
}

/** A newer than b: dotted numbers, a leading v and anything after - left out. */
export function newer(a: string, b: string): boolean {
  const n = (s: string) => s.replace(/^v/, '').replace(/-.*$/, '').split('.').map((x) => Number(x) || 0);
  const x = n(a);
  const y = n(b);
  for (let k = 0; k < Math.max(x.length, y.length); k++) {
    if ((x[k] ?? 0) !== (y[k] ?? 0)) return (x[k] ?? 0) > (y[k] ?? 0);
  }
  return false;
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

const arch = () => (process.arch === 'x64' ? 'amd64' : process.arch);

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
    const res = await doFetch(manifestUrl, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`release manifest HTTP ${res.status} from ${manifestUrl}`);
    raw = await res.json();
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

async function registryGet(registry: string, repo: string, what: string, auth: { token?: string }): Promise<Response> {
  const scheme = /^(localhost|127\.0\.0\.1)(:|$)/.test(registry) ? 'http' : 'https';
  const url = `${scheme}://${registry}/v2/${repo}/${what}`;
  const go = () => fetch(url, { headers: { accept: ACCEPT, ...(auth.token ? { authorization: `Bearer ${auth.token}` } : {}) }, signal: AbortSignal.timeout(20_000) });
  let r = await go();
  if (r.status === 401 && !auth.token) {
    const wa = r.headers.get('www-authenticate') ?? '';
    const realm = wa.match(/realm="([^"]+)"/)?.[1];
    if (!realm) throw new Error(`${registry} asks for a sign-in`);
    const q = new URLSearchParams({ scope: wa.match(/scope="([^"]+)"/)?.[1] ?? `repository:${repo}:pull` });
    const svc = wa.match(/service="([^"]+)"/)?.[1];
    if (svc) q.set('service', svc);
    const t = await fetch(`${realm}?${q}`, { signal: AbortSignal.timeout(20_000) });
    if (!t.ok) throw new Error(`${registry}: no anonymous access (${t.status})`);
    const j = (await t.json()) as { token?: string; access_token?: string };
    auth.token = j.token ?? j.access_token;
    r = await go();
  }
  if (!r.ok) throw new Error(`${registry}/${repo}: ${what.split('/')[0]} ${r.status}`);
  return r;
}

/** The registry's newest image for the tag this one follows: its version and revision labels. */
export async function latest(image: string): Promise<{ version: string | null; revision: string | null; notes: string | null }> {
  const { registry, repo, tag } = parseImage(image);
  const auth: { token?: string } = {};
  let m = (await (await registryGet(registry, repo, `manifests/${tag}`, auth)).json()) as any;
  if (Array.isArray(m.manifests)) {
    const p = m.manifests.find((x: any) => x.platform?.os === 'linux' && x.platform?.architecture === arch()) ?? m.manifests.find((x: any) => x.platform?.os === 'linux');
    if (!p) throw new Error(`no linux/${arch()} image in ${repo}:${tag}`);
    m = await (await registryGet(registry, repo, `manifests/${p.digest}`, auth)).json();
  }
  if (!m.config?.digest) throw new Error(`${repo}:${tag}: no image config`);
  const cfg = (await (await registryGet(registry, repo, `blobs/${m.config.digest}`, auth)).json()) as any;
  const labels: Record<string, string> = cfg.config?.Labels ?? {};
  return { version: labels['org.opencontainers.image.version'] ?? null, revision: labels['org.opencontainers.image.revision'] ?? null, notes: labels['one.kriya.notes'] ?? null };
}

export async function check(
  force = false,
  opts: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; arch?: string; fetchImpl?: typeof fetch } = {},
): Promise<Check> {
  const env = opts.env ?? process.env;
  if (!force && last && Date.now() - Date.parse(last.at) < CACHE_MS) return last;
  const current = version(env);
  const at = new Date().toISOString();

  // U1: Native release manifest channel (zero Docker/GHCR assumptions).
  if (isNative(env)) {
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

  const image = env.KRIYA_ONE_IMAGE || DEFAULT_IMAGE;
  if (parseImage(image).local) {
    return (last = { at, latest: null, revision: null, newer: false, changes: [], notes: null, channel: 'container', error: `${image} is a local image: rebuild it to update` });
  }
  try {
    const l = await latest(image);
    const isNewer = !!l.version && newer(l.version, current);
    let changes: string[] = [];
    if (isNewer) {
      try {
        const r = await fetch(`${DOWNLOAD_BASE}/CHANGELOG`, { signal: AbortSignal.timeout(10_000) });
        if (r.ok) changes = changesBetween(await r.text(), current, l.version);
      } catch {}
    }
    return (last = { at, latest: l.version, revision: l.revision, newer: isNewer, changes, notes: l.notes, channel: 'container', error: null });
  } catch (e) {
    return (last = { at, latest: null, revision: null, newer: false, changes: [], notes: null, channel: 'container', error: (e as Error).message });
  }
}

export type Share = { name: string; path: string; mode: 'ro' | 'rw'; host: string | null };
/**
 * The folders mounted/shared with this instance: KRIYA_ONE_SHARES (path:name:ro|rw, |-separated), else UPA_FILE_ROOTS;
 * ro or rw from container mounts (/proc/self/mountinfo) when in a container.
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

/** What Settings → System → Version shows. Never instructs native users to run `kriya-one update` or `kriya-one config`. */
export function view(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, cpuArch: string = process.arch) {
  const name = env.KRIYA_ONE_NAME || 'assistant';
  if (isNative(env)) {
    return {
      runtime: 'native' as const,
      channel: 'native' as const,
      platform: nativePlatformKey(platform, cpuArch),
      manifestUrl: nativeManifestUrl(env),
      selfUpdateSupported: true,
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
  const opt = name === 'assistant' ? '' : ` --name ${name}`;
  return {
    runtime: 'container' as const,
    channel: 'container' as const,
    selfUpdateSupported: false,
    sharesApi: false,
    shares: shares(env),
    addShare: `kriya-one config${opt} --add-share PATH:NAME`,
    removeShare: `kriya-one config${opt} --remove-share NAME`,
    version: version(env),
    image: env.KRIYA_ONE_IMAGE || DEFAULT_IMAGE,
    name,
    command: `kriya-one update${opt}`,
    checkCommand: `kriya-one update --check${opt}`,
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
