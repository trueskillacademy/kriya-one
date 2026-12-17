import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { classifyDownloadError, downloads } from './downloads.ts';
import { kriyaBinDir } from './runtime.ts';

// NAT-GH1 / NAT-FB1: CLIs Kriya installs for itself on demand, so a fresh native machine needs no Homebrew, no sudo
// and no package manager for a one-click sign-in. They go to Kriya's own managed bin folder (runtime.ts kriyaBinDir:
// ~/Kriya/bin, %USERPROFILE%\Kriya\bin; the folder Kriya Native already puts agy in and kriya-native.sh puts first on
// the PATH), and that folder is put on this server's PATH so the assistant, its workers and their git see them too.
//
//   gh   GitHub CLI's official release archive for this OS and CPU, pinned (GH_VERSION) with the SHA-256 of every
//        archive written here, checked again against the release's own gh_<ver>_checksums.txt, then the one `gh`
//        binary taken out of the archive here (no tar/unzip run), written next to its final name and renamed into
//        place (0755). An archive whose hash isn't the pinned one is never unpacked.
//   firebase   firebase-tools from npm into ~/Kriya/cli (publishfirebase.ts installFirebaseTools; the same managed
//        npm prefix as the engines' CLIs) whose bin folder is put on the PATH the same way.

export class ToolInstallError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

// ---------------------------------------------------------------- the PATH

/** Put `dir` first on `env`'s PATH (Path on Windows) unless it is there already. Returns whether it changed. */
export function prependPath(dir: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
  if (!dir) return false;
  const win = platform === 'win32';
  const delim = win ? ';' : ':';
  const key = win ? (env.Path !== undefined && env.PATH === undefined ? 'Path' : 'PATH') : 'PATH';
  const cur = env[key] ?? '';
  const norm = (d: string) => (win ? d.replace(/[\\/]+$/, '').toLowerCase() : d.replace(/\/+$/, ''));
  const parts = cur.split(delim).filter(Boolean);
  if (parts.some((p) => norm(p) === norm(dir))) return false;
  env[key] = [dir, ...parts].join(delim);
  return true;
}

// ---------------------------------------------------------------- hashes

export const sha256 = (b: Buffer | Uint8Array) => crypto.createHash('sha256').update(b).digest('hex');

/** `sha256  name` lines of a release's checksums file, as a map name → lowercase hash. */
export function parseChecksums(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = line.trim().match(/^([0-9a-fA-F]{64})\s+\*?(\S+)$/);
    if (m) out.set(m[2]!, m[1]!.toLowerCase());
  }
  return out;
}

/** Parse a single-asset `.sha256` sidecar (`<64-hex>  <name>` or bare `<64-hex>`). Returns lowercase hash or null. */
export function parseSingleSha256(text: string): string | null {
  const first = String(text ?? '').trim().split(/\r?\n/)[0]?.trim() ?? '';
  const m = first.match(/^([0-9a-fA-F]{64})(?:\s+\*?\S+)?$/);
  return m ? m[1]!.toLowerCase() : null;
}

// ---------------------------------------------------------------- archives (one file out of a .tar.gz or a .zip)

const cstr = (b: Buffer, s: number, n: number) => {
  const z = b.indexOf(0, s);
  return b.toString('utf8', s, z >= s && z < s + n ? z : s + n);
};

/** The first regular file of a gzipped tar whose path matches `want`, or null. Handles ustar prefixes, GNU long names and pax paths. */
export function tarGzEntry(gz: Buffer, want: RegExp, maxBytes = 512 * 1024 * 1024): Buffer | null {
  const t = zlib.gunzipSync(gz, { maxOutputLength: maxBytes });
  let off = 0;
  let longName: string | null = null;
  while (off + 512 <= t.length) {
    const h = t.subarray(off, off + 512);
    if (h.every((x) => x === 0)) break;
    const size = parseInt(cstr(h, 124, 12).trim() || '0', 8);
    if (!Number.isFinite(size) || size < 0) throw new ToolInstallError('The download isn’t a valid archive', 502);
    const type = String.fromCharCode(h[156] || 48);
    const prefix = cstr(h, 345, 155);
    let name = longName ?? (prefix ? `${prefix}/${cstr(h, 0, 100)}` : cstr(h, 0, 100));
    longName = null;
    const dataAt = off + 512;
    if (dataAt + size > t.length) throw new ToolInstallError('The download is cut short', 502);
    const data = t.subarray(dataAt, dataAt + size);
    off = dataAt + Math.ceil(size / 512) * 512;
    if (type === 'L') {
      longName = cstr(data, 0, data.length);
      continue;
    }
    if (type === 'x') {
      const m = data.toString('utf8').match(/^\d+ path=(.*)$/m);
      if (m) longName = m[1]!;
      continue;
    }
    if ((type === '0' || type === '\0' || type === '7') && want.test(name.replace(/\\/g, '/'))) return Buffer.from(data);
    name = '';
  }
  return null;
}

/** The first file of a zip whose path matches `want` (stored or deflated), or null. */
export function zipEntry(zip: Buffer, want: RegExp, maxBytes = 512 * 1024 * 1024): Buffer | null {
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65_535); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ToolInstallError('The download isn’t a valid archive', 502);
  const count = zip.readUInt16LE(eocd + 10);
  let p = zip.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (p + 46 > zip.length || zip.readUInt32LE(p) !== 0x02014b50) throw new ToolInstallError('The download isn’t a valid archive', 502);
    const method = zip.readUInt16LE(p + 10);
    const csize = zip.readUInt32LE(p + 20);
    const usize = zip.readUInt32LE(p + 24);
    const nlen = zip.readUInt16LE(p + 28);
    const elen = zip.readUInt16LE(p + 30);
    const clen = zip.readUInt16LE(p + 32);
    const local = zip.readUInt32LE(p + 42);
    const name = zip.toString('utf8', p + 46, p + 46 + nlen).replace(/\\/g, '/');
    p += 46 + nlen + elen + clen;
    if (name.endsWith('/') || !want.test(name)) continue;
    if (usize > maxBytes) throw new ToolInstallError('The archive’s file is too large', 502);
    if (local + 30 > zip.length || zip.readUInt32LE(local) !== 0x04034b50) throw new ToolInstallError('The download isn’t a valid archive', 502);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(start, start + csize);
    const out = method === 0 ? Buffer.from(raw) : method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: maxBytes }) : null;
    if (!out) throw new ToolInstallError('The archive uses a compression Kriya can’t read', 502);
    if (out.length !== usize) throw new ToolInstallError('The download is cut short', 502);
    return out;
  }
  return null;
}

/**
 * Unpack every regular file of a zip archive into `destDir` in Node (no external unzip binary), rejecting path
 * traversal (`..`, absolute paths, drive letters) and enforcing total/per-file size caps.
 */
export function extractZipToDir(
  zip: Buffer,
  destDir: string,
  opts: { maxFiles?: number; maxTotalBytes?: number; maxFileBytes?: number } = {},
): string[] {
  const maxFiles = opts.maxFiles ?? 20_000;
  const maxTotalBytes = opts.maxTotalBytes ?? 512 * 1024 * 1024;
  const maxFileBytes = opts.maxFileBytes ?? 256 * 1024 * 1024;
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65_535); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ToolInstallError('The download isn’t a valid archive', 502);
  const count = zip.readUInt16LE(eocd + 10);
  if (count > maxFiles) throw new ToolInstallError('The archive has too many files', 502);
  let p = zip.readUInt32LE(eocd + 16);
  const root = path.resolve(destDir);
  const entries: { rel: string; target: string; data: Buffer }[] = [];
  let totalBytes = 0;

  for (let n = 0; n < count; n++) {
    if (p + 46 > zip.length || zip.readUInt32LE(p) !== 0x02014b50) throw new ToolInstallError('The download isn’t a valid archive', 502);
    const method = zip.readUInt16LE(p + 10);
    const csize = zip.readUInt32LE(p + 20);
    const usize = zip.readUInt32LE(p + 24);
    const nlen = zip.readUInt16LE(p + 28);
    const elen = zip.readUInt16LE(p + 30);
    const clen = zip.readUInt16LE(p + 32);
    const local = zip.readUInt32LE(p + 42);
    const rawName = zip.toString('utf8', p + 46, p + 46 + nlen).replace(/\\/g, '/');
    p += 46 + nlen + elen + clen;

    if (!rawName || rawName.endsWith('/')) continue;
    if (rawName.startsWith('/') || /^[A-Za-z]:/.test(rawName) || rawName.includes('\0')) {
      throw new ToolInstallError(`The archive contains an invalid path: ${rawName}`, 502);
    }
    const segs = rawName.split('/').filter(Boolean);
    if (segs.some((s) => s === '..')) {
      throw new ToolInstallError(`The archive path escapes the target folder: ${rawName}`, 502);
    }
    const target = path.resolve(root, ...segs);
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new ToolInstallError(`The archive path escapes the target folder: ${rawName}`, 502);
    }
    if (usize > maxFileBytes) throw new ToolInstallError('The archive’s file is too large', 502);
    totalBytes += usize;
    if (totalBytes > maxTotalBytes) throw new ToolInstallError('The archive’s unpacked size is too large', 502);
    if (local + 30 > zip.length || zip.readUInt32LE(local) !== 0x04034b50) throw new ToolInstallError('The download isn’t a valid archive', 502);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(start, start + csize);
    const out = method === 0 ? Buffer.from(raw) : method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: maxFileBytes }) : null;
    if (!out) throw new ToolInstallError('The archive uses a compression Kriya can’t read', 502);
    if (out.length !== usize) throw new ToolInstallError('The download is cut short', 502);
    entries.push({ rel: segs.join('/'), target, data: out });
  }

  fs.mkdirSync(root, { recursive: true });
  const written: string[] = [];
  for (const e of entries) {
    fs.mkdirSync(path.dirname(e.target), { recursive: true });
    fs.writeFileSync(e.target, e.data);
    written.push(e.rel);
  }
  return written;
}

/**
 * Unpack a gzipped tar archive into `destDir` in Node (no external tar binary), preserving executable modes and
 * intra-tree symlinks/hardlinks while rejecting path traversal (`..`, absolute paths, drive letters, escaping symlinks)
 * and enforcing file count and size caps.
 */
export function extractTarGzToDir(
  gz: Buffer,
  destDir: string,
  opts: { maxFiles?: number; maxTotalBytes?: number; maxFileBytes?: number } = {},
): string[] {
  const maxFiles = opts.maxFiles ?? 20_000;
  const maxTotalBytes = opts.maxTotalBytes ?? 512 * 1024 * 1024;
  const maxFileBytes = opts.maxFileBytes ?? 256 * 1024 * 1024;
  const t = zlib.gunzipSync(gz, { maxOutputLength: maxTotalBytes + 32 * 1024 * 1024 });
  const root = path.resolve(destDir);

  const normalizeRel = (raw: string): string[] | null => {
    const cleaned = raw.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/\/+$/, '');
    if (!cleaned || cleaned === '.') return null;
    if (cleaned.startsWith('/') || /^[A-Za-z]:/.test(cleaned) || cleaned.includes('\0')) {
      throw new ToolInstallError(`The archive contains an invalid path: ${raw}`, 502);
    }
    const segs = cleaned.split('/').filter(Boolean);
    if (segs.some((s) => s === '..')) {
      throw new ToolInstallError(`The archive path escapes the target folder: ${raw}`, 502);
    }
    const target = path.resolve(root, ...segs);
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new ToolInstallError(`The archive path escapes the target folder: ${raw}`, 502);
    }
    return segs;
  };

  type DirEntry = { kind: 'dir'; rel: string; target: string };
  type FileEntry = { kind: 'file'; rel: string; target: string; mode: number; data: Buffer };
  type SymlinkEntry = { kind: 'symlink'; rel: string; target: string; linkTarget: string };
  type HardlinkEntry = { kind: 'hardlink'; rel: string; target: string; linkPath: string };
  const dirs: DirEntry[] = [];
  const files: FileEntry[] = [];
  const symlinks: SymlinkEntry[] = [];
  const hardlinks: HardlinkEntry[] = [];

  let off = 0;
  let longName: string | null = null;
  let longLink: string | null = null;
  let totalBytes = 0;
  let count = 0;

  while (off + 512 <= t.length) {
    const h = t.subarray(off, off + 512);
    if (h.every((x) => x === 0)) break;
    const size = parseInt(cstr(h, 124, 12).trim() || '0', 8);
    if (!Number.isFinite(size) || size < 0) throw new ToolInstallError('The download isn’t a valid archive', 502);
    const mode = parseInt(cstr(h, 100, 8).trim() || '644', 8) & 0o777;
    const type = String.fromCharCode(h[156] || 48);
    const prefix = cstr(h, 345, 155);
    const rawName = longName ?? (prefix ? `${prefix}/${cstr(h, 0, 100)}` : cstr(h, 0, 100));
    const rawLink = longLink ?? cstr(h, 157, 100);
    longName = null;
    longLink = null;

    const dataAt = off + 512;
    if (dataAt + size > t.length) throw new ToolInstallError('The download is cut short', 502);
    const data = t.subarray(dataAt, dataAt + size);
    off = dataAt + Math.ceil(size / 512) * 512;

    if (type === 'L') {
      longName = cstr(data, 0, data.length);
      continue;
    }
    if (type === 'K') {
      longLink = cstr(data, 0, data.length);
      continue;
    }
    if (type === 'x') {
      const text = data.toString('utf8');
      const pm = text.match(/^\d+ path=(.*)$/m);
      if (pm) longName = pm[1]!;
      const lm = text.match(/^\d+ linkpath=(.*)$/m);
      if (lm) longLink = lm[1]!;
      continue;
    }
    if (type === 'g') continue;

    const segs = normalizeRel(rawName);
    if (!segs) continue;
    if (++count > maxFiles) throw new ToolInstallError('The archive has too many files', 502);
    const rel = segs.join('/');
    const target = path.resolve(root, ...segs);

    if (type === '5') {
      dirs.push({ kind: 'dir', rel, target });
      continue;
    }
    if (type === '0' || type === '\0' || type === '7') {
      if (size > maxFileBytes) throw new ToolInstallError('The archive’s file is too large', 502);
      totalBytes += size;
      if (totalBytes > maxTotalBytes) throw new ToolInstallError('The archive’s unpacked size is too large', 502);
      files.push({ kind: 'file', rel, target, mode: mode & 0o111 ? 0o755 : 0o644, data: Buffer.from(data) });
      continue;
    }
    if (type === '2') {
      const linkTarget = rawLink.replace(/\\/g, '/');
      if (!linkTarget || linkTarget.startsWith('/') || /^[A-Za-z]:/.test(linkTarget) || linkTarget.includes('\0')) {
        throw new ToolInstallError(`The archive contains an unsafe symlink: ${rawName} -> ${rawLink}`, 502);
      }
      const resolved = path.resolve(path.dirname(target), linkTarget);
      if (resolved !== root && !resolved.startsWith(root + path.sep)) {
        throw new ToolInstallError(`The archive symlink escapes the target folder: ${rawName} -> ${rawLink}`, 502);
      }
      symlinks.push({ kind: 'symlink', rel, target, linkTarget });
      continue;
    }
    if (type === '1') {
      const linkSegs = normalizeRel(rawLink);
      if (!linkSegs) throw new ToolInstallError(`The archive contains an invalid hardlink: ${rawName} -> ${rawLink}`, 502);
      hardlinks.push({ kind: 'hardlink', rel, target, linkPath: path.resolve(root, ...linkSegs) });
      continue;
    }
  }

  fs.mkdirSync(root, { recursive: true });
  const written: string[] = [];
  for (const d of dirs) fs.mkdirSync(d.target, { recursive: true });
  for (const f of files) {
    fs.mkdirSync(path.dirname(f.target), { recursive: true });
    fs.writeFileSync(f.target, f.data, { mode: f.mode });
    if (process.platform !== 'win32') fs.chmodSync(f.target, f.mode);
    written.push(f.rel);
  }
  for (const hl of hardlinks) {
    fs.mkdirSync(path.dirname(hl.target), { recursive: true });
    if (!fs.existsSync(hl.linkPath)) throw new ToolInstallError(`The archive hardlink target is missing: ${hl.rel}`, 502);
    try {
      fs.linkSync(hl.linkPath, hl.target);
    } catch {
      fs.copyFileSync(hl.linkPath, hl.target);
    }
    written.push(hl.rel);
  }
  for (const sl of symlinks) {
    fs.mkdirSync(path.dirname(sl.target), { recursive: true });
    fs.rmSync(sl.target, { force: true });
    fs.symlinkSync(sl.linkTarget, sl.target);
    written.push(sl.rel);
  }
  return written;
}

/** Write `data` as `dest` all at once: a temporary file next to it (mode), then renamed over it. */
export function writeAtomic(dest: string, data: Buffer, mode = 0o755) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = path.join(path.dirname(dest), `.${path.basename(dest)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, data, { mode, flag: 'wx' });
    if (process.platform !== 'win32') fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, dest);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

// ---------------------------------------------------------------- GitHub CLI (gh), pinned

export const GH_VERSION = '2.107.0';
/** SHA-256 of each official archive of GH_VERSION (github.com/cli/cli/releases, gh_2.107.0_checksums.txt). */
export const GH_SHA256: Record<string, string> = {
  'gh_2.107.0_linux_amd64.tar.gz': '3ff57ee1d323cf8ccb836f8fa4e59b9490aec0ebf596478e90f2ddd796bbb270',
  'gh_2.107.0_linux_arm64.tar.gz': '2aa49071b5cc4665ae6f3af7d513f874fa9a648daf0aa4107f0630444ffbca1f',
  'gh_2.107.0_macOS_amd64.zip': 'fdaeb8bc75e2af94ef5beb57723c9d7521e546070479dffa370f98de95f006be',
  'gh_2.107.0_macOS_arm64.zip': '91e143fc21df77ec3130b7e68711f71075dd6aae330296f25fc8819a2f574fbe',
  'gh_2.107.0_windows_amd64.zip': 'c3614688f33174151507c695fecdcf6cb66455106a6c6bcd765d6b1ef71c2135',
  'gh_2.107.0_windows_arm64.zip': '1c5eb26bb083ac483871170dfeefb535803b69a327bbebee9b0baa0ca83b3a20',
};
const GH_RELEASES = () => (process.env.KRIYA_GH_RELEASE_URL || 'https://github.com/cli/cli/releases/download').replace(/\/+$/, '');
const MAX_DOWNLOAD = 128 * 1024 * 1024;

export type GhAsset = { name: string; kind: 'tar.gz' | 'zip'; exe: string; entry: RegExp };

/** The official archive of gh `version` for an OS and CPU, or null where GitHub CLI publishes none. */
export function ghAsset(platform: NodeJS.Platform = process.platform, arch: string = process.arch, version = GH_VERSION): GhAsset | null {
  const a = arch === 'x64' ? 'amd64' : arch === 'arm64' ? 'arm64' : null;
  if (!a) return null;
  if (platform === 'darwin') return { name: `gh_${version}_macOS_${a}.zip`, kind: 'zip', exe: 'gh', entry: /(^|\/)bin\/gh$/ };
  if (platform === 'linux') return { name: `gh_${version}_linux_${a}.tar.gz`, kind: 'tar.gz', exe: 'gh', entry: /(^|\/)bin\/gh$/ };
  if (platform === 'win32') return { name: `gh_${version}_windows_${a}.zip`, kind: 'zip', exe: 'gh.exe', entry: /(^|\/)bin\/gh\.exe$/ };
  return null;
}

/** Where Kriya keeps its own gh: the managed bin folder (KRIYA_GH_DIR in tests). */
export function managedGhDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  return env.KRIYA_GH_DIR || kriyaBinDir(env, platform);
}
export function managedGhPath(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  return (platform === 'win32' ? path.win32 : path).join(managedGhDir(env, platform), platform === 'win32' ? 'gh.exe' : 'gh');
}

export async function downloadToolBytes(
  url: string,
  label: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  onBytes?: (loaded: number, total: number | null) => void,
  maxBytes = MAX_DOWNLOAD,
): Promise<Buffer> {
  let r: Response;
  try {
    r = await fetchImpl(url, { redirect: 'follow', headers: { 'user-agent': 'Kriya-One' }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    const c = classifyDownloadError(e);
    if (c.reason === 'tls-proxy') throw new ToolInstallError(`${label} couldn’t be downloaded: ${c.title}. ${c.hint}`, 502);
    throw new ToolInstallError(`${label} couldn’t be reached from this computer: check its internet connection and try again`, 502);
  }
  if (!r.ok) throw new ToolInstallError(`${label} couldn’t be downloaded (HTTP ${r.status})`, 502);
  const len = Number(r.headers.get('content-length') || 0);
  if (len > maxBytes) throw new ToolInstallError(`The ${label} download is larger than expected`, 502);
  if (!r.body || !onBytes) {
    const b = Buffer.from(await r.arrayBuffer());
    if (b.length > maxBytes) throw new ToolInstallError(`The ${label} download is larger than expected`, 502);
    onBytes?.(b.length, len || b.length);
    return b;
  }
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      loaded += value.byteLength;
      if (loaded > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new ToolInstallError(`The ${label} download is larger than expected`, 502);
      }
      chunks.push(value);
      onBytes(loaded, len > 0 ? len : null);
    }
  }
  return Buffer.concat(chunks);
}

async function download(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  onBytes?: (loaded: number, total: number | null) => void,
): Promise<Buffer> {
  return downloadToolBytes(url, 'GitHub CLI', fetchImpl, timeoutMs, onBytes);
}

export type GhInstallOpts = {
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  version?: string;
  pins?: Record<string, string>;
  timeoutMs?: number;
  /** Where to write gh (default: managedGhPath). */
  dest?: string;
};

/**
 * Download, check and install the pinned GitHub CLI into the managed bin folder. The archive's SHA-256 must be the
 * pinned one AND the one the release's checksums file names; only then is gh taken out of it. Returns gh's path.
 */
export async function installGh(o: GhInstallOpts = {}): Promise<string> {
  const platform = o.platform ?? process.platform;
  const env = o.env ?? process.env;
  const version = o.version ?? GH_VERSION;
  const pins = o.pins ?? GH_SHA256;
  const fetchImpl = o.fetchImpl ?? fetch;
  const timeoutMs = o.timeoutMs ?? 5 * 60_000;
  const asset = ghAsset(platform, o.arch ?? process.arch, version);
  if (!asset) throw new ToolInstallError(`Kriya can’t install GitHub CLI for this computer (${platform} ${o.arch ?? process.arch}): install it from cli.github.com`, 501);
  const pinned = pins[asset.name]?.toLowerCase();
  if (!pinned) throw new ToolInstallError(`No checksum is pinned for ${asset.name}: Kriya won’t install it`, 501);
  const base = `${GH_RELEASES()}/v${version}`;
  downloads.start('tool:gh', {
    kind: 'tool',
    name: 'GitHub CLI',
    bytesTotal: 14 * 1024 * 1024,
    step: `Checking checksums for gh ${version}…`,
    retryTarget: '/api/one/accounts/github/start',
  });
  try {
    const sums = parseChecksums((await download(`${base}/gh_${version}_checksums.txt`, fetchImpl, timeoutMs)).toString('utf8'));
    if (sums.get(asset.name) !== pinned) throw new ToolInstallError('GitHub CLI’s published checksum doesn’t match the one Kriya expects: nothing was installed', 502);
    downloads.step('tool:gh', 'downloading', `Downloading ${asset.name}…`);
    const archive = await download(`${base}/${asset.name}`, fetchImpl, timeoutMs, (loaded, total) => {
      downloads.progress('tool:gh', loaded, total ?? 14 * 1024 * 1024, `Downloading ${asset.name}…`);
    });
    downloads.step('tool:gh', 'installing', 'Verifying SHA-256 and unpacking…');
    if (sha256(archive) !== pinned) throw new ToolInstallError('The GitHub CLI download didn’t match its checksum (it may have been changed on the way): nothing was installed', 502);
    const bin = asset.kind === 'zip' ? zipEntry(archive, asset.entry) : tarGzEntry(archive, asset.entry);
    if (!bin || !bin.length) throw new ToolInstallError('The GitHub CLI download has no gh program in it', 502);
    const dest = o.dest ?? managedGhPath(env, platform);
    writeAtomic(dest, bin, 0o755);
    downloads.done('tool:gh');
    return dest;
  } catch (e) {
    downloads.fail('tool:gh', e);
    throw e;
  }
}
