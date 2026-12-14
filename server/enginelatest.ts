import { AGY_MIN_VERSION } from './agyproto.ts';
import { CLAUDE_CODE_VERSION } from './claudecode.ts';
import { CODEX_VERSION } from './codexproto.ts';

// NAT-AGY-VER1 · Founder 14 Dec: "don't pin, download the latest". The engines Kriya installs (Antigravity, Codex,
// Claude Code) follow the vendor's latest release from its official channel, over HTTPS:
//   agy     Google's own installer manifest (https://antigravity.google/install.sh reads it): one JSON per platform,
//           <base>/manifests/<os>_<arch>.json = { version, url (Google's storage bucket), sha512 }; the tarball is
//           checked against that sha512 before anything is unpacked (engineinstall.ts agyLatestLines).
//   claude  npm's dist-tag `latest` of @anthropic-ai/claude-code; npm checks the tarball against the registry's
//   codex   integrity hash (dist.integrity, sha512) as it installs; Kriya installs that exact version.
// What came down is smoke-tested and the last known-good copy kept (engineinstall.ts). FLOORS is the minimum Kriya
// runs: below it an engine is "outdated" (agy 1.5.16 has no `agy login` and can't read the unified token file).

export type LatestId = 'claude' | 'codex' | 'agy';
export const FOLLOW_LATEST: readonly LatestId[] = ['claude', 'codex', 'agy'];
export const FLOORS: Record<LatestId, string> = { claude: CLAUDE_CODE_VERSION, codex: CODEX_VERSION, agy: AGY_MIN_VERSION };
export const NPM_PACKAGES: Record<'claude' | 'codex', string> = { claude: '@anthropic-ai/claude-code', codex: '@openai/codex' };
/** Google's update service (the base the official install.sh and agy's own updater use). */
export const AGY_MANIFEST_BASE = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app';
const AGY_DOWNLOAD_PREFIX = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/';
const NPM_REGISTRY = 'https://registry.npmjs.org';

export type Latest = { version: string; source: 'manifest' | 'npm' | 'pin'; url?: string; sha512?: string; integrity?: string };

/** The manifest's platform name, as install.sh builds it (linux_arm64, darwin_amd64, linux_amd64_musl …). */
export function agyManifestPlatform(platform: NodeJS.Platform = process.platform, arch: string = process.arch, musl = false): string {
  const os = platform === 'darwin' ? 'darwin' : platform === 'win32' ? 'windows' : 'linux';
  const a = arch === 'arm64' || arch === 'aarch64' ? 'arm64' : 'amd64';
  return `${os}_${a}${os === 'linux' && musl ? '_musl' : ''}`;
}
const isMusl = () => {
  try {
    return process.platform === 'linux' && !(process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header?.glibcVersionRuntime;
  } catch {
    return false;
  }
};

const SEMVER = /^\d+\.\d+\.\d+$/;
/** Tests serve the tarball on localhost (KRIYA_ENGINE_LATEST_TEST=1); a real install takes only Google's bucket over HTTPS. */
const testMode = () => process.env.KRIYA_ENGINE_LATEST_TEST === '1';
export const allowedAgyUrl = (u: string) => u.startsWith(AGY_DOWNLOAD_PREFIX) || (testMode() && /^http:\/\/127\.0\.0\.1:\d+\//.test(u));

const cache = new Map<LatestId, { at: number; latest: Latest }>();
const TTL_MS = 6 * 60 * 60_000;
export const clearLatestCache = () => cache.clear();

/** The vendor's latest for an engine (cached 6 h unless `fresh`); throws with why when the channel gives no usable answer. */
export async function fetchLatest(id: LatestId, fetcher: typeof fetch = fetch, fresh = false): Promise<Latest> {
  const hit = cache.get(id);
  if (!fresh && hit && Date.now() - hit.at < TTL_MS) return hit.latest;
  const get = async (url: string) => {
    const r = await fetcher(url, { signal: AbortSignal.timeout(20_000), headers: { accept: 'application/json' } });
    if (!r.ok) throw new Error(`${url} answered HTTP ${r.status}`);
    return (await r.json()) as Record<string, unknown>;
  };
  let latest: Latest;
  if (id === 'agy') {
    const url = `${(testMode() && process.env.KRIYA_AGY_MANIFEST_URL) || AGY_MANIFEST_BASE}/manifests/${agyManifestPlatform(process.platform, process.arch, isMusl())}.json`;
    const m = await get(url);
    const version = String(m.version ?? '');
    const dl = String(m.url ?? '');
    const sha512 = String(m.sha512 ?? '').toLowerCase();
    if (!SEMVER.test(version)) throw new Error(`Antigravity’s release manifest has no usable version (${version.slice(0, 40)})`);
    if (!allowedAgyUrl(dl)) throw new Error(`Antigravity’s release manifest points outside Google’s download bucket (${dl.slice(0, 120)}): not used`);
    if (!/^[0-9a-f]{128}$/.test(sha512)) throw new Error('Antigravity’s release manifest has no sha512: not used');
    latest = { version, source: 'manifest', url: dl, sha512 };
  } else {
    const pkg = NPM_PACKAGES[id];
    const j = await get(`${NPM_REGISTRY}/${pkg.replace('/', '%2f')}/latest`);
    const version = String(j.version ?? '');
    if (j.name !== pkg || !SEMVER.test(version)) throw new Error(`npm’s latest ${pkg} is not a release version (${version.slice(0, 40)})`);
    const integrity = String((j.dist as { integrity?: unknown } | undefined)?.integrity ?? '');
    latest = { version, source: 'npm', ...(integrity ? { integrity } : {}) };
  }
  cache.set(id, { at: Date.now(), latest });
  return latest;
}
