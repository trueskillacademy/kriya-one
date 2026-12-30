// The launchers' (kriya-host.tgz, kriya-clicker.tgz) shared part: which prebuilt kriya-host binary this computer
// needs, where the Kriya portal serves it, its download checked against the portal's SHA256SUMS, a cache of it, and
// running it. No dependencies: Node's fetch and crypto. npm/kriya-clicker/lib/platform.js is the same file (a test
// checks that they don't drift apart). See docs/KRIYA-HOST-NPX.md.
//
// The portal (https://getkriya.in, or $KRIYA_PORTAL_URL):
//   /host/latest.json                              {"version": "0.4.0"}: the newest kriya-host (`update` moves to it)
//   /host/<version>/SHA256SUMS                     sha256sum's format: "<64 hex>  kriya-host-linux-arm64"
//   /host/<version>/kriya-host-<os>-<arch>[.exe]   host/build.sh's names: os linux|darwin|windows, arch amd64|arm64
// The cache: ~/.kriya/host/<version>/ (or $KRIYA_HOST_CACHE/<version>/): the binary and the SHA256SUMS it was checked
// against; `current` (in the cache's root) names the version `update` moved to.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_PORTAL = 'https://getkriya.in';
export const PRIMARY_PORTAL_HOST = 'getkriya.in';
export const MIRROR_PORTAL_HOST = 'kriya-ai.web.app';

export function mirrorPortalUrl(u) {
  let url;
  try {
    url = new URL(u);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== PRIMARY_PORTAL_HOST) return null;
  url.hostname = MIRROR_PORTAL_HOST;
  return url.href;
}

export function isHtmlBlockPage(res, buf) {
  const ct = String(res?.headers?.get?.('content-type') || '').toLowerCase();
  if (ct.startsWith('text/html')) return true;
  const head = Buffer.from(buf.subarray(0, 512)).toString('utf8');
  return /^\s*(?:<!doctype\s+html|<html(?:\s|>|$))/i.test(head);
}

/** node's process.platform-process.arch → host/build.sh's target. */
export const PLATFORMS = Object.freeze({
  'darwin-arm64': { goos: 'darwin', goarch: 'arm64' },
  'darwin-x64': { goos: 'darwin', goarch: 'amd64' },
  'linux-arm64': { goos: 'linux', goarch: 'arm64' },
  'linux-x64': { goos: 'linux', goarch: 'amd64' },
  'win32-arm64': { goos: 'windows', goarch: 'arm64' },
  'win32-x64': { goos: 'windows', goarch: 'amd64' },
});

export class PlatformError extends Error {}

/** The binary's file name on the portal for a platform/arch (as process.platform/process.arch name them). */
export function binaryName(platform, arch) {
  const p = PLATFORMS[`${platform}-${arch}`];
  if (!p) {
    throw new PlatformError(
      `kriya-host has no prebuilt binary for ${platform}/${arch}. Supported: ${Object.keys(PLATFORMS).join(', ')}. ` +
        'Other machines: build it from source (host/build.sh in the Kriya repository) and set KRIYA_HOST_BINARY to it.',
    );
  }
  return `kriya-host-${p.goos}-${p.goarch}${p.goos === 'windows' ? '.exe' : ''}`;
}

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** Downloads only over https (plain http only from this computer, for tests). Returns the URL, or throws. */
export function checkUrl(u) {
  let url;
  try {
    url = new URL(u);
  } catch {
    throw new PlatformError(`not a URL: ${u}`);
  }
  if (url.protocol === 'https:') return url;
  if (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname)) return url;
  throw new PlatformError(`refusing ${url.protocol}//${url.host}: kriya-host is downloaded over https only (http only from 127.0.0.1 or localhost)`);
}

/** The portal's base URL: $KRIYA_PORTAL_URL, else https://getkriya.in (no trailing slash). */
export function portalBase(env = process.env) {
  return checkUrl(env.KRIYA_PORTAL_URL || DEFAULT_PORTAL).href.replace(/\/+$/, '');
}

const VERSION_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

/** The binary's and its SHA256SUMS' URLs on the portal. */
export function hostUrls(base, version, platform, arch) {
  if (!VERSION_RE.test(version)) throw new PlatformError(`not a version: ${version}`);
  const name = binaryName(platform, arch);
  return { name, binary: `${base}/host/${version}/${name}`, sums: `${base}/host/${version}/SHA256SUMS` };
}

/** The cache folder: $KRIYA_HOST_CACHE, else ~/.kriya/host. */
export function cacheRoot(env = process.env) {
  return path.resolve(env.KRIYA_HOST_CACHE || path.join(os.homedir(), '.kriya', 'host'));
}

export function cachePath(env, version, platform, arch) {
  return path.join(cacheRoot(env), version, binaryName(platform, arch));
}

/** sha256sum's output ("<hash>  name", "<hash> *name") → Map name → lowercase hash. Other lines are skipped. */
export function parseSums(text) {
  const out = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64}) [ *](.+?)\s*$/.exec(line);
    if (m) out.set(m[2].replace(/^.*\//, ''), m[1].toLowerCase());
  }
  return out;
}

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** Throws unless buf is what SHA256SUMS says name is. */
export function verify(buf, name, sums) {
  const want = sums.get(name);
  if (!want) throw new PlatformError(`SHA256SUMS doesn't list ${name}: refusing to run it`);
  const got = sha256(buf);
  if (got !== want) throw new PlatformError(`${name} doesn't match SHA256SUMS (expected ${want}, got ${got}): refusing to run it. Try again later, or tell Kriya's maintainers.`);
  return got;
}

/** Semantic versions: 1 when a > b, -1 when a < b, 0 when equal (a pre-release sorts before its release). */
export function compareVersions(a, b) {
  const [ma, pa = ''] = a.split(/-(.*)/s);
  const [mb, pb = ''] = b.split(/-(.*)/s);
  const na = ma.split('.').map(Number);
  const nb = mb.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (na[i] !== nb[i]) return na[i] > nb[i] ? 1 : -1;
  if (pa === pb) return 0;
  if (!pa || !pb) return pa ? -1 : 1;
  return pa > pb ? 1 : -1;
}

/** The version to run: $KRIYA_HOST_VERSION, else the newer of the launcher's own and the one `update` moved to. */
export function pickVersion(own, env = process.env) {
  if (env.KRIYA_HOST_VERSION) return env.KRIYA_HOST_VERSION;
  let cur = '';
  try {
    cur = fs.readFileSync(path.join(cacheRoot(env), 'current'), 'utf8').trim();
  } catch {}
  return VERSION_RE.test(cur) && compareVersions(cur, own) > 0 ? cur : own;
}

async function getOnce(url, fetchImpl) {
  checkUrl(url);
  let r;
  try {
    r = await fetchImpl(url, { redirect: 'follow', cache: 'no-store' });
  } catch (e) {
    throw new PlatformError(`can't download ${url}: ${e.cause?.message || e.message}`);
  }
  if (r.url) checkUrl(r.url); // a redirect must stay on https too
  if (!r.ok) throw new PlatformError(`can't download ${url}: HTTP ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (isHtmlBlockPage(r, buf)) {
    throw new PlatformError(`refused ${url}: got an HTML page instead of a Kriya file (blocked by a firewall?)`);
  }
  return buf;
}

async function get(url, fetchImpl, mirrorState = null, log = () => {}) {
  const m = mirrorPortalUrl(url);
  const target = mirrorState?.used && m ? m : url;
  try {
    return await getOnce(target, fetchImpl);
  } catch (err) {
    if (m && !mirrorState?.used) {
      if (mirrorState) mirrorState.used = true;
      log(`${PRIMARY_PORTAL_HOST} could not be reached; trying ${MIRROR_PORTAL_HOST} instead.`);
      return await getOnce(m, fetchImpl);
    }
    throw err;
  }
}

/** The newest version the portal has (/host/latest.json). */
export async function latestVersion(base, fetchImpl = fetch, log = () => {}) {
  const b = await get(`${base}/host/latest.json`, fetchImpl, { used: false }, log);
  let v;
  try {
    v = JSON.parse(b.toString('utf8')).version;
  } catch {}
  if (typeof v !== 'string' || !VERSION_RE.test(v)) throw new PlatformError(`${base}/host/latest.json has no version`);
  return v;
}

function writeAtomic(file, buf, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, buf, { mode });
    fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/**
 * The kriya-host binary of this version, checked: from the cache when it still matches the SHA256SUMS kept beside it
 * (and refresh is false), else downloaded from the portal and checked against the portal's SHA256SUMS first (refresh:
 * the portal's SHA256SUMS is read again either way). Returns { binary, version, downloaded }.
 */
export async function ensureBinary({ version, platform = process.platform, arch = process.arch, env = process.env, refresh = false, fetchImpl = fetch, log = () => {} }) {
  const u = hostUrls(portalBase(env), version, platform, arch);
  const file = cachePath(env, version, platform, arch);
  const sumsFile = path.join(path.dirname(file), 'SHA256SUMS');
  if (!refresh && fs.existsSync(file) && fs.existsSync(sumsFile)) {
    try {
      verify(fs.readFileSync(file), u.name, parseSums(fs.readFileSync(sumsFile, 'utf8')));
      return { binary: file, version, downloaded: false };
    } catch {
      log(`the cached ${u.name} ${version} doesn't match its SHA256SUMS: downloading it again`);
    }
  }
  const mirrorState = { used: false };
  const sumsText = (await get(u.sums, fetchImpl, mirrorState, log)).toString('utf8');
  const sums = parseSums(sumsText);
  if (!sums.has(u.name)) throw new PlatformError(`${u.sums} doesn't list ${u.name}: refusing to run it (no build for this platform in ${version}?)`);
  if (fs.existsSync(file)) {
    try {
      verify(fs.readFileSync(file), u.name, sums);
      writeAtomic(sumsFile, sumsText, 0o644);
      return { binary: file, version, downloaded: false };
    } catch {}
  }
  log(`downloading ${mirrorState.used && mirrorPortalUrl(u.binary) ? mirrorPortalUrl(u.binary) : u.binary}`);
  const buf = await get(u.binary, fetchImpl, mirrorState, log);
  verify(buf, u.name, sums);
  writeAtomic(file, buf, 0o755);
  writeAtomic(sumsFile, sumsText, 0o644);
  return { binary: file, version, downloaded: true };
}

/** The launcher's own version (its package.json). */
export function ownVersion(from) {
  return JSON.parse(fs.readFileSync(new URL('../package.json', from), 'utf8')).version;
}

/**
 * Run kriya-host with these arguments: stdio inherited, its exit code (or the signal that ended it) passed on.
 * Launcher commands: `update` (move to the portal's latest version, then `kriya-host start`); `start` reads the
 * portal's SHA256SUMS again first. KRIYA_HOST_BINARY: run that binary instead. KRIYA_HOST_DRY_RUN=1: print what would
 * run, as JSON, without downloading or running anything (KRIYA_HOST_PLATFORM / KRIYA_HOST_ARCH then stand in for this
 * computer's).
 */
export async function launch(args, { from, env = process.env, name = 'kriya-host', fetchImpl = fetch } = {}) {
  const dry = env.KRIYA_HOST_DRY_RUN === '1';
  const platform = (dry && env.KRIYA_HOST_PLATFORM) || process.platform;
  const arch = (dry && env.KRIYA_HOST_ARCH) || process.arch;
  const say = (m) => process.stderr.write(`${name}: ${m}\n`);
  const update = args[0] === 'update';
  const runArgs = update ? ['start', ...args.slice(1)] : args;
  let bin;
  try {
    let version = pickVersion(ownVersion(from), env);
    if (dry) {
      const base = portalBase(env);
      const u = env.KRIYA_HOST_BINARY ? null : hostUrls(base, version, platform, arch);
      const binary = env.KRIYA_HOST_BINARY ? path.resolve(env.KRIYA_HOST_BINARY) : cachePath(env, version, platform, arch);
      process.stdout.write(JSON.stringify({ platform, arch, version, base, name: u?.name ?? null, url: u?.binary ?? null, sums: u?.sums ?? null, binary, update, args: runArgs }) + '\n');
      return 0;
    }
    if (env.KRIYA_HOST_BINARY) {
      if (!fs.existsSync(env.KRIYA_HOST_BINARY)) throw new PlatformError(`KRIYA_HOST_BINARY=${env.KRIYA_HOST_BINARY}: no such file`);
      bin = path.resolve(env.KRIYA_HOST_BINARY);
    } else {
      if (update && !env.KRIYA_HOST_VERSION) {
        const latest = await latestVersion(portalBase(env), fetchImpl);
        if (compareVersions(latest, version) > 0) version = latest;
        say(`kriya-host ${version} (the portal's latest: ${latest})`);
      }
      bin = (await ensureBinary({ version, platform, arch, env, refresh: runArgs[0] === 'start', fetchImpl, log: say })).binary;
      if (update) writeAtomic(path.join(cacheRoot(env), 'current'), `${version}\n`, 0o644);
    }
  } catch (e) {
    if (!(e instanceof PlatformError)) throw e;
    say(e.message);
    return 1;
  }
  const { spawn } = await import('node:child_process');
  return await new Promise((resolve) => {
    // KRIYA_HOST_LAUNCHER=1: kriya-host's start copies itself out of this cache for the service (host/service.go).
    const child = spawn(bin, runArgs, { stdio: 'inherit', env: { ...env, KRIYA_HOST_LAUNCHER: '1' } });
    // Ctrl-C reaches kriya-host itself (same terminal process group): wait for it to end rather than die first.
    const fwd = (sig) => () => {
      try {
        child.kill(sig);
      } catch {}
    };
    const handlers = { SIGINT: () => {}, SIGTERM: fwd('SIGTERM'), SIGHUP: fwd('SIGHUP') };
    for (const [s, h] of Object.entries(handlers)) process.on(s, h);
    const off = () => {
      for (const [s, h] of Object.entries(handlers)) process.off(s, h);
    };
    child.on('error', (e) => {
      off();
      say(`can't run ${bin}: ${e.message}`);
      resolve(1);
    });
    child.on('exit', (code, signal) => {
      off();
      if (signal) {
        try {
          process.kill(process.pid, signal); // end the same way, so a caller sees the signal
        } catch {}
        resolve(128 + ({ SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15 }[signal] ?? 1));
      } else resolve(code ?? 1);
    });
  });
}
