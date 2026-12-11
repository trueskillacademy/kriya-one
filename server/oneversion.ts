import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { splitPathList } from './config.ts';
import { isNative } from './runtime.ts';

// Settings → System → Version and updates: the version this Kriya One runs, a "Check for updates" against the public
// image's registry (anonymous, the Docker Registry HTTP API v2, the same check as `kriya-one update --check` in
// deploy/one/install.sh), what changed (the portal's CHANGELOG), and the command that updates it. A container can't
// replace itself: the kriya-one command on the host pulls the new image and recreates it with the saved options.

const DEFAULT_IMAGE = 'ghcr.io/trueskillacademy/kriya-one:latest';
const DOWNLOAD_BASE = (process.env.KRIYA_ONE_DOWNLOAD || 'https://getkriya.in').replace(/\/+$/, '');
const ACCEPT = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(',');
const CACHE_MS = 10 * 60_000;

export type Check = { at: string; latest: string | null; revision: string | null; newer: boolean; changes: string[]; notes: string | null; error: string | null };
let last: Check | null = null;

/** package.json's version (the image's org.opencontainers.image.version is the same release). */
export function version(): string {
  if (process.env.KRIYA_ONE_VERSION) return process.env.KRIYA_ONE_VERSION;
  try {
    return String(JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'package.json'), 'utf8')).version || 'dev');
  } catch {
    return 'dev';
  }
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

export async function check(force = false): Promise<Check> {
  if (!force && last && Date.now() - Date.parse(last.at) < CACHE_MS) return last;
  const current = version();
  const at = new Date().toISOString();
  const image = process.env.KRIYA_ONE_IMAGE || DEFAULT_IMAGE;
  if (parseImage(image).local) return (last = { at, latest: null, revision: null, newer: false, changes: [], notes: null, error: `${image} is a local image: rebuild it to update` });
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
    return (last = { at, latest: l.version, revision: l.revision, newer: isNewer, changes, notes: l.notes, error: null });
  } catch (e) {
    return (last = { at, latest: null, revision: null, newer: false, changes: [], notes: null, error: (e as Error).message });
  }
}

export type Share = { name: string; path: string; mode: 'ro' | 'rw'; host: string | null };
/**
 * The folders the installer mounted under /shared/<name>: KRIYA_ONE_SHARES (path:name:ro|rw, |-separated, as the
 * installer saved them), else UPA_FILE_ROOTS; ro or rw from this container's own mounts (/proc/self/mountinfo).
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
      const at = `${prefix}${m[2]}`;
      out.push({ name: m[2]!, path: at, mode: ro.has(at) ? (ro.get(at) ? 'ro' : 'rw') : (m[3] as 'ro' | 'rw'), host: m[1]! });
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

/** What the card shows before a check: the version, the image, the command for this one (its --name). */
export function view() {
  const name = process.env.KRIYA_ONE_NAME || 'assistant';
  const opt = name === 'assistant' ? '' : ` --name ${name}`;
  return {
    shares: shares(),
    addShare: `kriya-one config${opt} --add-share PATH:NAME`,
    removeShare: `kriya-one config${opt} --remove-share NAME`,
    version: version(),
    image: process.env.KRIYA_ONE_IMAGE || DEFAULT_IMAGE,
    name,
    command: `kriya-one update${opt}`,
    checkCommand: `kriya-one update --check${opt}`,
    portal: DOWNLOAD_BASE,
    last,
  };
}

type Ctx = { json: (res: http.ServerResponse, status: number, body: unknown) => void };
/** /api/one/version (GET: the view) and /api/one/version/check (POST: check the registry now). */
export async function route(_req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, ctx: Ctx): Promise<boolean> {
  if (p === '/api/one/version' && method === 'GET') return ctx.json(res, 200, view()), true;
  if (p === '/api/one/version/check' && method === 'POST') return await check(true), ctx.json(res, 200, view()), true;
  return false;
}
