import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { downloads } from './downloads.ts';
import { placeVcRuntime, type VcRuntimePlaces, vcRuntimeProblem } from './winvcruntime.ts';

// V2 Native Background Voice Engine Installer (Stage 2A ONNX Runtime + Stage 2B audio.cpp).
// Downloads SHA-512 / SHA-256 verified runtime engines on demand into ~/Kriya/engine/ (never bundled into core
// installers, preserving 49-99 MB installer sizes). Zero Python, zero npm CLI required, MIT / Apache-2.0 only.

export const ONNX_ENGINE_VERSION = 'v1.31.1';
/**
 * NAT-MACX64-ONNX · Intel Macs: onnxruntime-node dropped its darwin/x64 prebuilt after 1.23.2, and 1.20.1 .. 1.23.2's
 * darwin/x64 binaries need macOS 13.3 / 13.4 (Mach-O LC_BUILD_VERSION minos). 1.19.2 is the newest release whose
 * darwin/x64 binding and dylib are built for macOS 11.0, so Intel Macs (macOS 12+) get 1.19.2 (napi-v3); every other
 * platform keeps 1.31.1. 1.19.2 runs the voice models (opset <= 21, IR <= 10) on CPU; checked by
 * scripts/voice-engine-smoke.mjs on the macos-15-intel runner.
 */
export const ONNX_MAC_X64_ENGINE_VERSION = 'v1.19.2';
export const AUDIOCPP_ENGINE_VERSION = 'v0.9.8';

export type VoiceEngineBackendId = 'onnx' | 'audiocpp';

export interface PinnedNpmPackage {
  name: string;
  version: string;
  tarball: string;
  /** Base64 SHA-512 digest (npm dist.integrity without the "sha512-" prefix). */
  sha512: string;
  /** Optional approximate compressed tarball size in bytes (for smooth aggregate download progress). */
  bytes?: number;
  /** Optional relative subpaths inside the package to skip during extraction. */
  skipPrefixes?: string[];
}

/**
 * Verified npm registry tarballs for Stage 2A (checked 2026-12-11).
 * Notice: `phonemizer` (eSpeak NG, GPL-3.0) is intentionally omitted here — Kokoro loads it exclusively from
 * `$UPA_HOME/.one/voice-runtime/` (server/voiceruntime.ts) only if the user selects Kokoro.
 */
const ORT_131: PinnedNpmPackage[] = [
  {
    name: 'onnxruntime-node',
    version: '1.31.1',
    tarball: 'https://registry.npmjs.org/onnxruntime-node/-/onnxruntime-node-1.31.1.tgz',
    sha512: 'ijnSghbDHVWaQ2nDPmVccPlCHI8kH1Mx1aJ4a/qzRP16bBcVs4E3EqZQKZCkhWnbqN1tuQWxagimFtDpbPYYQw==',
    bytes: 185_000_000,
  },
  {
    name: 'onnxruntime-common',
    version: '1.31.1',
    tarball: 'https://registry.npmjs.org/onnxruntime-common/-/onnxruntime-common-1.31.1.tgz',
    sha512: 'F+nnYNiQtmNJ95V6R/isBJqiVpdANCrsMEg1OaF+Bkbl3GAtzWLR7Ng17Ld0QtYtYJyotOHPJzOQn1Y6PLZjpg==',
    bytes: 45_000,
  },
];

/** onnxruntime-node 1.19.2 (MIT, 2024-09) for darwin/x64: its napi-v3 darwin/x64 files are built for macOS 11.0. */
const ORT_1192: PinnedNpmPackage[] = [
  {
    name: 'onnxruntime-node',
    version: '1.19.2',
    tarball: 'https://registry.npmjs.org/onnxruntime-node/-/onnxruntime-node-1.19.2.tgz',
    sha512: '9eHMP/HKbbeUcqte1JYzaaRC8JPn7ojWeCeoyShO86TOR97OCyIyAIOGX3V95ErjslVhJRXY8Em/caIUc0hm1Q==',
    bytes: 69_912_718,
  },
  {
    name: 'onnxruntime-common',
    version: '1.19.2',
    tarball: 'https://registry.npmjs.org/onnxruntime-common/-/onnxruntime-common-1.19.2.tgz',
    sha512: 'a4R7wYEVFbZBlp0BfhpbFWqe4opCor3KM+5Wm22Az3NGDcQMiU2hfG/0MfnBs+1ZrlSGmlgWeMcXQkDk1UFb8Q==',
    bytes: 45_000,
  },
];

/** The JS side of the engine, the same on every platform. */
const ENGINE_JS: PinnedNpmPackage[] = [
  {
    name: '@huggingface/transformers',
    version: '4.3.2',
    tarball: 'https://registry.npmjs.org/@huggingface/transformers/-/transformers-4.3.2.tgz',
    sha512: 'V3+dqf3iWlRYJ9I9GreM3zGQd0lAXnnoPeddmkOQYWAEE4l/+Fi6p7tx/qVUJlKQgLXGim2W76rTOzz+eC0i7g==',
    bytes: 1_800_000,
  },
  {
    name: '@huggingface/jinja',
    version: '0.5.10',
    tarball: 'https://registry.npmjs.org/@huggingface/jinja/-/jinja-0.5.10.tgz',
    sha512: 'SgS1D1bglQ94ceD4ZCL6eayUDy9uV1xuyk61OjgSxU5GJh7upqZCKII0JoTYMc6wWsg3JUgaPRX0ElQzXPk3Cw==',
    bytes: 25_000,
  },
  {
    name: '@huggingface/tokenizers',
    version: '0.2.0',
    tarball: 'https://registry.npmjs.org/@huggingface/tokenizers/-/tokenizers-0.2.0.tgz',
    sha512: 'LidMHe1FpcSYH4vcSjXooda34pC0M8m1gmDOv7SQi6Iv+ib1zX7J3sHBCC9/3FPCkn2k1b55FneVqMRxrr99pg==',
    bytes: 1_200_000,
  },
  {
    name: 'kokoro-js',
    version: '1.2.1',
    tarball: 'https://registry.npmjs.org/kokoro-js/-/kokoro-js-1.2.1.tgz',
    sha512: 'oq0HZJWis3t8lERkMJh84WLU86dpYD0EuBPtqYnLlQzyFP1OkyBRDcweAqCfhNOpltyN9j/azp1H6uuC47gShw==',
    bytes: 1_200_000,
  },
];

/** The default engine (onnxruntime-node 1.31.1): every platform but darwin/x64. */
export const ONNX_PACKAGES: PinnedNpmPackage[] = [...ORT_131, ...ENGINE_JS];
/** The Intel Mac engine (onnxruntime-node 1.19.2). */
export const ONNX_MAC_X64_PACKAGES: PinnedNpmPackage[] = [...ORT_1192, ...ENGINE_JS];

export interface OnnxRuntimePin {
  /** The engine folder's name under <engineRoot>/voice/ (and what /health reports), e.g. 'v1.31.1'. */
  version: string;
  /** onnxruntime-node's native folder: bin/<napi>/<platform>/<arch>. */
  napi: 'napi-v6' | 'napi-v3';
  packages: PinnedNpmPackage[];
}

/** Which ONNX Runtime this platform gets (darwin/x64: 1.19.2, see ONNX_MAC_X64_ENGINE_VERSION; else 1.31.1). */
export function onnxRuntimeFor(platform: NodeJS.Platform = process.platform, arch: string = process.arch): OnnxRuntimePin {
  if (platform === 'darwin' && arch === 'x64') return { version: ONNX_MAC_X64_ENGINE_VERSION, napi: 'napi-v3', packages: ONNX_MAC_X64_PACKAGES };
  return { version: ONNX_ENGINE_VERSION, napi: 'napi-v6', packages: ONNX_PACKAGES };
}

/** The engine version this platform installs and runs ('v1.19.2' on Intel Macs, else 'v1.31.1'). */
export const onnxEngineVersion = (platform: NodeJS.Platform = process.platform, arch: string = process.arch): string =>
  onnxRuntimeFor(platform, arch).version;

/** onnxruntime-node's native folder for this platform, relative to the package: bin/napi-v6/linux/x64. */
export const ortHostBinRel = (platform: NodeJS.Platform = process.platform, arch: string = process.arch): string =>
  `bin/${onnxRuntimeFor(platform, arch).napi}/${platform}/${arch}`;

export interface AudioCppAsset {
  id: string;
  platform: NodeJS.Platform;
  arch: string;
  backend: 'metal' | 'vulkan' | 'cpu';
  filename: string;
  url: string;
  sha256: string;
  bytes: number;
  archive: 'tar.gz' | 'zip';
  binaryName: string;
}

/**
 * Verified 0xShug0/audio.cpp v0.9.8 (Apache-2.0) prebuilt server archives (checked 2026-12-11).
 * Dynamic libespeak-ng loading only (never static GPL). Linux arm64 has no upstream v0.9.8 prebuilt.
 */
export const AUDIOCPP_ASSETS: AudioCppAsset[] = [
  {
    id: 'darwin-arm64-metal',
    platform: 'darwin',
    arch: 'arm64',
    backend: 'metal',
    filename: 'audio-v0.9.8-bin-macos-arm64-metal.tar.gz',
    url: 'https://github.com/0xShug0/audio.cpp/releases/download/v0.9.8/audio-v0.9.8-bin-macos-arm64-metal.tar.gz',
    sha256: '1382a6e0f0127e252b6fd2a9ceb1c7456d631b302b2c99ce7e1ef4183bb4b371',
    bytes: 44_993_254,
    archive: 'tar.gz',
    binaryName: 'audiocpp_server',
  },
  {
    id: 'win32-x64-vulkan',
    platform: 'win32',
    arch: 'x64',
    backend: 'vulkan',
    filename: 'audio-v0.9.8-bin-windows-x64-vulkan-portable.zip',
    url: 'https://github.com/0xShug0/audio.cpp/releases/download/v0.9.8/audio-v0.9.8-bin-windows-x64-vulkan-portable.zip',
    sha256: '555af5f016e8bd7a00ec1f5d804f641fe48b52e757e9273b7eecebf3a43c35d4',
    bytes: 57_820_788,
    archive: 'zip',
    binaryName: 'audiocpp_server.exe',
  },
  {
    id: 'win32-x64-cpu',
    platform: 'win32',
    arch: 'x64',
    backend: 'cpu',
    filename: 'audio-v0.9.8-bin-windows-x64-cpu-portable.zip',
    url: 'https://github.com/0xShug0/audio.cpp/releases/download/v0.9.8/audio-v0.9.8-bin-windows-x64-cpu-portable.zip',
    sha256: '4dde346d0000d354b86f774dc6220f06f2fde572dea4e55e254dfb47c61e5b1f',
    bytes: 40_509_614,
    archive: 'zip',
    binaryName: 'audiocpp_server.exe',
  },
  {
    id: 'linux-x64-vulkan',
    platform: 'linux',
    arch: 'x64',
    backend: 'vulkan',
    filename: 'audio-v0.9.8-bin-ubuntu-x64-vulkan-portable.tar.gz',
    url: 'https://github.com/0xShug0/audio.cpp/releases/download/v0.9.8/audio-v0.9.8-bin-ubuntu-x64-vulkan-portable.tar.gz',
    sha256: '0c37d0bb525408def9835421974c522d40f0e89c3f19f664e030391b8680d735',
    bytes: 91_554_076,
    archive: 'tar.gz',
    binaryName: 'audiocpp_server',
  },
  {
    id: 'linux-x64-cpu',
    platform: 'linux',
    arch: 'x64',
    backend: 'cpu',
    filename: 'audio-v0.9.8-bin-ubuntu-x64-cpu-portable.tar.gz',
    url: 'https://github.com/0xShug0/audio.cpp/releases/download/v0.9.8/audio-v0.9.8-bin-ubuntu-x64-cpu-portable.tar.gz',
    sha256: '40e5535ba091ddb4f9e7daaa9ea46eea95d7c6b05b1f70634e34770d080a0bca',
    bytes: 77_739_307,
    archive: 'tar.gz',
    binaryName: 'audiocpp_server',
  },
];

export class VoiceEngineInstallError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

/** Shared host engine directory: KRIYA_VOICE_ENGINE_DIR, else ~/Kriya/engine (or %USERPROFILE%\Kriya\engine). */
export function voiceEngineRoot(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const win = platform === 'win32';
  const pm = win ? path.win32 : path;
  const norm = (p: string) => (win ? pm.normalize(p.replace(/\//g, '\\')) : path.resolve(p));
  if (env.KRIYA_VOICE_ENGINE_DIR?.trim()) return norm(env.KRIYA_VOICE_ENGINE_DIR.trim());
  const homeDir = win ? env.USERPROFILE || env.HOME || os.homedir() : env.HOME || os.homedir();
  const kriyaBase = env.KRIYA_DIR?.trim() ? norm(env.KRIYA_DIR.trim()) : pm.join(homeDir, 'Kriya');
  return pm.join(kriyaBase, 'engine');
}

export const onnxEngineDir = (engineRoot = voiceEngineRoot(), platform: NodeJS.Platform = process.platform, arch: string = process.arch) =>
  path.join(engineRoot, 'voice', onnxEngineVersion(platform, arch));
export const onnxNodeModulesDir = (engineRoot = voiceEngineRoot(), platform: NodeJS.Platform = process.platform, arch: string = process.arch) =>
  path.join(onnxEngineDir(engineRoot, platform, arch), 'node_modules');
export const audioCppEngineDir = (engineRoot = voiceEngineRoot()) => path.join(engineRoot, 'audiocpp', AUDIOCPP_ENGINE_VERSION);

/** Select the best pinned audio.cpp v0.9.8 asset for the host OS/arch, or null when unsupported (e.g. linux/arm64). */
export function audioCppAssetFor(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  preferGpu = true,
): AudioCppAsset | null {
  const matches = AUDIOCPP_ASSETS.filter((a) => a.platform === platform && a.arch === arch);
  if (!matches.length) return null;
  if (preferGpu) {
    return matches.find((a) => a.backend === 'metal' || a.backend === 'vulkan') ?? matches[0]!;
  }
  return matches.find((a) => a.backend === 'cpu') ?? matches[0]!;
}

// ---------------------------------------------------------------- integrity & pure-JS archive extraction

const shaDigest = (alg: 'sha256' | 'sha512', buf: Buffer, enc: 'hex' | 'base64'): string =>
  crypto.createHash(alg).update(buf).digest(enc);

export const normalizeSha512 = (s: string): string => s.trim().replace(/^sha512-/i, '');

function safeTarget(destDir: string, rel: string): string {
  const clean = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.split('/').some((seg) => seg === '..' || seg === '')) {
    throw new VoiceEngineInstallError(`unsafe archive entry path: ${rel}`, 502);
  }
  const resolvedRoot = path.resolve(destDir);
  const full = path.resolve(resolvedRoot, clean);
  if (full !== resolvedRoot && !full.startsWith(resolvedRoot + path.sep)) {
    throw new VoiceEngineInstallError(`archive entry escapes destination: ${rel}`, 502);
  }
  return full;
}

/** Parse PAX extended header records (`<len> <key>=<value>\n`) into a string map. */
function parsePaxHeader(buf: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  const text = buf.toString('utf8');
  let i = 0;
  while (i < text.length) {
    const sp = text.indexOf(' ', i);
    if (sp < 0) break;
    const len = Number(text.slice(i, sp));
    if (!Number.isFinite(len) || len <= 0) break;
    const rec = text.slice(sp + 1, i + len).replace(/\n$/, '');
    const eq = rec.indexOf('=');
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    i += len;
  }
  return out;
}

export interface ExtractTarOptions {
  /** Number of leading path components to strip (npm tarballs use 1 for "package/"). */
  stripComponents?: number;
  /** Optional predicate on the stripped relative POSIX path; return false to skip extracting that entry. */
  filter?: (relPath: string) => boolean;
}

/**
 * Pure-JS ustar/PAX/GNU-LongName tar extractor (zero external tar binary required, identical on Linux/macOS/Windows).
 * Returns the list of extracted relative paths.
 */
export function extractTar(tar: Buffer, destDir: string, opts: ExtractTarOptions = {}): string[] {
  const strip = opts.stripComponents ?? 0;
  const extracted: string[] = [];
  fs.mkdirSync(destDir, { recursive: true });

  let pax: Record<string, string> | null = null;
  let gnuLongName: string | null = null;
  let gnuLongLink: string | null = null;

  for (let off = 0; off + 512 <= tar.length; ) {
    const h = tar.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;

    const str = (a: number, n: number) => h.subarray(a, a + n).toString('utf8').replace(/\0.*$/s, '');
    const rawName = [str(345, 155), str(0, 100)].filter(Boolean).join('/');
    const mode = parseInt(str(100, 8).trim() || '644', 8) & 0o777;
    const rawSize = parseInt(str(124, 12).trim() || '0', 8);
    const type = String.fromCharCode(h[156] || 48);
    const rawLink = str(157, 100);
    const size = pax?.size ? Number(pax.size) : rawSize;

    if (!Number.isFinite(size) || size < 0 || off + 512 + size > tar.length) {
      throw new VoiceEngineInstallError('corrupt tar archive header or truncated entry', 502);
    }

    const body = tar.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;

    if (type === 'x') {
      pax = parsePaxHeader(body);
      continue;
    }
    if (type === 'g') continue; // global PAX header
    if (type === 'L') {
      gnuLongName = body.toString('utf8').replace(/\0.*$/s, '');
      continue;
    }
    if (type === 'K') {
      gnuLongLink = body.toString('utf8').replace(/\0.*$/s, '');
      continue;
    }

    const fullName = (pax?.path ?? gnuLongName ?? rawName).replace(/^\.\//, '').replace(/\/+$/, '');
    const linkTarget = pax?.linkpath ?? gnuLongLink ?? rawLink;
    pax = null;
    gnuLongName = null;
    gnuLongLink = null;

    if (!fullName) continue;
    const segs = fullName.split('/').filter(Boolean);
    if (segs.length <= strip) continue;
    const rel = segs.slice(strip).join('/');
    if (opts.filter && !opts.filter(rel)) continue;

    const dest = safeTarget(destDir, rel);
    if (type === '5') {
      fs.mkdirSync(dest, { recursive: true });
      extracted.push(rel);
    } else if (type === '0' || type === '\0') {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, body, { mode: mode || 0o644 });
      if (process.platform !== 'win32' && mode) {
        try {
          fs.chmodSync(dest, mode);
        } catch {}
      }
      extracted.push(rel);
    } else if (type === '2') {
      // Symlink: only allow relative symlinks that stay within destDir
      if (path.isAbsolute(linkTarget)) continue;
      const resolvedLink = path.resolve(path.dirname(dest), linkTarget);
      const resolvedRoot = path.resolve(destDir);
      if (resolvedLink !== resolvedRoot && !resolvedLink.startsWith(resolvedRoot + path.sep)) continue;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.rmSync(dest, { force: true });
      createTarSymlink(linkTarget, dest, resolvedLink);
      extracted.push(rel);
    }
  }
  return extracted;
}

/**
 * Create a symlink during tar extraction with Windows NTFS junction support (X7):
 * - On Windows, directory links use `'junction'` (requires neither Admin nor Developer Mode).
 * - If a Windows file symlink throws EPERM (unprivileged account), copies the target file instead when present.
 */
export function createTarSymlink(
  linkTarget: string,
  dest: string,
  resolvedTarget: string = path.resolve(path.dirname(dest), linkTarget),
  platform: NodeJS.Platform = process.platform,
  fsApi: Pick<typeof fs, 'statSync' | 'symlinkSync' | 'copyFileSync'> = fs,
): 'junction' | 'symlink' | 'copy' {
  if (platform === 'win32') {
    let isDir = linkTarget.endsWith('/') || linkTarget.endsWith('\\');
    if (!isDir) {
      try {
        isDir = fsApi.statSync(resolvedTarget).isDirectory();
      } catch {}
    }
    if (isDir) {
      fsApi.symlinkSync(resolvedTarget, dest, 'junction');
      return 'junction';
    }
    try {
      fsApi.symlinkSync(linkTarget, dest, 'file');
      return 'symlink';
    } catch (e: any) {
      if (e?.code === 'EPERM') {
        try {
          if (fsApi.statSync(resolvedTarget).isFile()) {
            fsApi.copyFileSync(resolvedTarget, dest);
            return 'copy';
          }
        } catch {}
      }
      throw e;
    }
  }
  fsApi.symlinkSync(linkTarget, dest);
  return 'symlink';
}

/** Pure-JS ZIP extractor (STORED & DEFLATE) for Windows audio.cpp archives without requiring PowerShell/unzip. */
export function extractZip(zip: Buffer, destDir: string, opts: { filter?: (relPath: string) => boolean } = {}): string[] {
  const extracted: string[] = [];
  fs.mkdirSync(destDir, { recursive: true });

  // Locate End of Central Directory (EOCD) signature 0x06054b50 from the end of the buffer.
  let eocd = -1;
  const minOff = Math.max(0, zip.length - 65_557);
  for (let i = zip.length - 22; i >= minOff; i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new VoiceEngineInstallError('invalid zip archive: missing EOCD signature', 502);

  const entryCount = zip.readUInt16LE(eocd + 10);
  let pos = zip.readUInt32LE(eocd + 16);

  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > zip.length || zip.readUInt32LE(pos) !== 0x02014b50) {
      throw new VoiceEngineInstallError('corrupt zip central directory header', 502);
    }
    const method = zip.readUInt16LE(pos + 10);
    const compSize = zip.readUInt32LE(pos + 20);
    const nameLen = zip.readUInt16LE(pos + 28);
    const extraLen = zip.readUInt16LE(pos + 30);
    const commentLen = zip.readUInt16LE(pos + 32);
    const extAttr = zip.readUInt32LE(pos + 38);
    const localOff = zip.readUInt32LE(pos + 42);
    const rawName = zip.subarray(pos + 46, pos + 46 + nameLen).toString('utf8').replace(/\\/g, '/');
    pos += 46 + nameLen + extraLen + commentLen;

    const isDir = rawName.endsWith('/');
    const rel = rawName.replace(/^\.\//, '').replace(/\/+$/, '');
    if (!rel) continue;
    if (opts.filter && !opts.filter(rel)) continue;

    const dest = safeTarget(destDir, rel);
    if (isDir) {
      fs.mkdirSync(dest, { recursive: true });
      extracted.push(rel);
      continue;
    }

    if (localOff + 30 > zip.length || zip.readUInt32LE(localOff) !== 0x04034b50) {
      throw new VoiceEngineInstallError(`corrupt zip local header for ${rel}`, 502);
    }
    const lNameLen = zip.readUInt16LE(localOff + 26);
    const lExtraLen = zip.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    if (dataStart + compSize > zip.length) {
      throw new VoiceEngineInstallError(`truncated zip entry ${rel}`, 502);
    }
    const rawData = zip.subarray(dataStart, dataStart + compSize);
    let data: Buffer;
    if (method === 0) data = rawData;
    else if (method === 8) data = zlib.inflateRawSync(rawData);
    else throw new VoiceEngineInstallError(`unsupported zip compression method ${method} for ${rel}`, 502);

    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const posixMode = (extAttr >>> 16) & 0o777;
    fs.writeFileSync(dest, data, { mode: posixMode || 0o644 });
    if (process.platform !== 'win32' && posixMode) {
      try {
        fs.chmodSync(dest, posixMode);
      } catch {}
    }
    extracted.push(rel);
  }
  return extracted;
}

// ---------------------------------------------------------------- pruning, macOS dylib dedup, and GPL guard

/**
 * macOS .dylib deduplication: in onnxruntime-node's darwin binary dir, libonnxruntime.1.dylib and
 * libonnxruntime.1.31.1.dylib are identical ~45.3 MB copies in the npm tarball. Replace the major-version alias
 * with a relative symlink to the versioned dylib.
 */
export function dedupDarwinDylibs(onnxPkgDir: string): { linked: string[]; savedBytes: number } {
  const linked: string[] = [];
  let savedBytes = 0;
  const binRoot = path.join(onnxPkgDir, 'bin');
  // bin/napi-v6/darwin (1.31.1) or bin/napi-v3/darwin (1.19.2, Intel Macs).
  const darwinRoots = fs.existsSync(binRoot)
    ? fs.readdirSync(binRoot).map((n) => path.join(binRoot, n, 'darwin')).filter((d) => fs.existsSync(d))
    : [];
  const archDirs = darwinRoots.flatMap((root) =>
    fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => ({ name: d.name, dir: path.join(root, d.name) })),
  );
  for (const archDir of archDirs) {
    const dir = archDir.dir;
    const entries = fs.readdirSync(dir);
    const versioned = entries.find((f) => /^libonnxruntime\.\d+\.\d+\.\d+\.dylib$/.test(f));
    if (!versioned) continue;
    const versionedPath = path.join(dir, versioned);
    const vStat = fs.lstatSync(versionedPath);
    if (!vStat.isFile() || vStat.isSymbolicLink()) continue;

    for (const alias of entries) {
      if (alias === versioned || !/^libonnxruntime(\.\d+)?\.dylib$/.test(alias)) continue;
      const aliasPath = path.join(dir, alias);
      const aStat = fs.lstatSync(aliasPath);
      if (aStat.isSymbolicLink() || !aStat.isFile()) continue;
      if (aStat.size !== vStat.size) continue;
      // Confirm byte-for-byte identity before replacing with a symlink.
      const h1 = shaDigest('sha256', fs.readFileSync(versionedPath), 'hex');
      const h2 = shaDigest('sha256', fs.readFileSync(aliasPath), 'hex');
      if (h1 !== h2) continue;
      // On non-admin Windows (e.g. cross-platform tests), file symlinks throw EPERM; test via temp link before replacing.
      const tmpLink = `${aliasPath}.lnk-${process.pid}`;
      try {
        fs.rmSync(tmpLink, { force: true });
        fs.symlinkSync(versioned, tmpLink);
      } catch (e: any) {
        if (e?.code === 'EPERM' && process.platform === 'win32') continue;
        throw e;
      }
      fs.rmSync(aliasPath, { force: true });
      fs.renameSync(tmpLink, aliasPath);
      linked.push(`${archDir.name}/${alias} -> ${versioned}`);
      savedBytes += aStat.size;
    }
  }
  return { linked, savedBytes };
}

/**
 * Prune non-host onnxruntime-node prebuilt binaries (keeping only bin/<napi>/<platform>/<arch>, napi-v3 on Intel Macs),
 * remove unused sharp / onnxruntime-web / nested onnxruntime-node directories, and deduplicate macOS dylibs.
 */
export function pruneOnnxInstall(
  installRoot: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): { removed: string[]; dylibDedup: { linked: string[]; savedBytes: number } } {
  const removed: string[] = [];
  const nm = path.join(installRoot, 'node_modules');
  const ortPkg = path.join(nm, 'onnxruntime-node');
  const binDir = path.join(ortPkg, 'bin');
  const keepNapi = onnxRuntimeFor(platform, arch).napi;

  if (fs.existsSync(binDir)) {
    for (const napi of fs.readdirSync(binDir, { withFileTypes: true })) {
      if (!napi.isDirectory()) continue;
      const napiPath = path.join(binDir, napi.name);
      if (napi.name !== keepNapi) {
        fs.rmSync(napiPath, { recursive: true, force: true });
        removed.push(`onnxruntime-node/bin/${napi.name}`);
        continue;
      }
      for (const osDir of fs.readdirSync(napiPath, { withFileTypes: true })) {
        if (!osDir.isDirectory()) continue;
        const osPath = path.join(napiPath, osDir.name);
        if (osDir.name !== platform) {
          fs.rmSync(osPath, { recursive: true, force: true });
          removed.push(`onnxruntime-node/bin/${napi.name}/${osDir.name}`);
          continue;
        }
        for (const archDir of fs.readdirSync(osPath, { withFileTypes: true })) {
          if (!archDir.isDirectory()) continue;
          if (archDir.name !== arch) {
            fs.rmSync(path.join(osPath, archDir.name), { recursive: true, force: true });
            removed.push(`onnxruntime-node/bin/${napi.name}/${osDir.name}/${archDir.name}`);
          }
        }
      }
    }
  }

  // Prune sharp, onnxruntime-web, nested onnxruntime-node, and GPL phonemizer if ever present.
  const pruneTargets = [
    path.join(nm, 'sharp'),
    path.join(nm, 'onnxruntime-web'),
    path.join(nm, 'phonemizer'),
    path.join(nm, '@huggingface', 'transformers', 'node_modules', 'sharp'),
    path.join(nm, '@huggingface', 'transformers', 'node_modules', 'onnxruntime-web'),
    path.join(nm, '@huggingface', 'transformers', 'node_modules', 'onnxruntime-node'),
    path.join(nm, 'kokoro-js', 'node_modules', 'phonemizer'),
    // kokoro.web.js inlines GPL eSpeak NG WASM for browsers; Node only uses dist/kokoro.js + GPL-isolated voice-runtime.
    path.join(nm, 'kokoro-js', 'dist', 'kokoro.web.js'),
    path.join(nm, 'kokoro-js', 'dist', 'kokoro.web.cjs'),
  ];
  for (const target of pruneTargets) {
    if (fs.existsSync(target)) {
      fs.rmSync(target, { recursive: true, force: true });
      removed.push(path.relative(nm, target));
    }
  }

  // Neutralize the image-only static `import sharp from "sharp"` in @huggingface/transformers so audio-only
  // inference runs cleanly with zero native libvips/sharp installed (transformers.node.mjs guards usage with `if (sharp)`).
  const tfNodeEntry = path.join(nm, '@huggingface', 'transformers', 'dist', 'transformers.node.mjs');
  if (fs.existsSync(tfNodeEntry)) {
    const src = fs.readFileSync(tfNodeEntry, 'utf8');
    if (src.includes('import sharp from "sharp";')) {
      fs.writeFileSync(
        tfNodeEntry,
        src.replace('import sharp from "sharp";', 'const sharp = () => { throw new Error("sharp (image processing) is not installed in the voice engine"); };'),
        'utf8',
      );
    }
  }

  const dylibDedup = dedupDarwinDylibs(ortPkg);
  return { removed, dylibDedup };
}

// Same GPL symbol guard pattern as test/voiceruntime.test.ts (constructed dynamically to avoid false positives).
const GPL_ESPEAK_RE = new RegExp(['espeak_[A-Za-z]', 'synthesize_ipa', 'espeak-ng-data'].join('|'), 'i');

/**
 * Scan an installed engine directory for GPL eSpeak NG symbols. Returns matching relative paths (must be empty).
 */
export function scanGplEspeakSymbols(rootDir: string): string[] {
  const hits: string[] = [];
  if (!fs.existsSync(rootDir)) return hits;
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isSymbolicLink()) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(m?js|cjs|wasm|data|json|node|so|dylib|dll)$/i.test(e.name)) {
        const st = fs.statSync(p);
        // Only scan text/JS/WASM/JSON/data files up to 100 MB (skipping giant unrelated binaries if any, though ORT is checked too).
        if (st.size > 120 * 1024 * 1024) continue;
        const buf = fs.readFileSync(p);
        if (GPL_ESPEAK_RE.test(buf.toString('latin1'))) {
          hits.push(path.relative(rootDir, p));
        }
      }
    }
  };
  walk(rootDir);
  return hits;
}

/** Measure disk footprint of a directory (skipping symlinks so deduplicated dylibs are counted once). */
export function dirSizeBytes(rootDir: string): number {
  if (!fs.existsSync(rootDir)) return 0;
  let total = 0;
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isSymbolicLink()) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) total += fs.statSync(p).size;
    }
  };
  walk(rootDir);
  return total;
}

// ---------------------------------------------------------------- HTTP fetch helper

async function fetchBuffer(
  url: string,
  fetcher: typeof fetch,
  onProgress?: (loaded: number, total: number) => void,
  timeoutMs = 10 * 60_000,
): Promise<Buffer> {
  let r: Response;
  try {
    r = await fetcher(url, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    const host = (() => {
      try {
        return new URL(url).host;
      } catch {
        return url;
      }
    })();
    throw new VoiceEngineInstallError(
      `couldn't reach ${host} (${(e as Error).message}): is this machine offline?`,
      502,
    );
  }
  if (!r.ok) throw new VoiceEngineInstallError(`${url}: HTTP ${r.status}`, 502);
  const total = Number(r.headers.get('content-length')) || 0;
  if (!r.body || !onProgress) {
    const buf = Buffer.from(await r.arrayBuffer());
    onProgress?.(buf.length, total || buf.length);
    return buf;
  }
  const reader = r.body.getReader();
  const chunks: Buffer[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const b = Buffer.from(value);
    chunks.push(b);
    loaded += b.length;
    onProgress(loaded, total || loaded);
  }
  return Buffer.concat(chunks);
}

// ---------------------------------------------------------------- install / uninstall / status

export interface InstallProgress {
  backend: VoiceEngineBackendId;
  state: 'idle' | 'downloading' | 'extracting' | 'verifying' | 'done' | 'error';
  step: string;
  loaded: number;
  total: number;
  /** Aggregate byte-level progress across all packages/archives in this install (NAT-UX1). */
  downloadedBytes?: number;
  totalBytes?: number;
  pct?: number | null;
  downloadedMb?: number;
  totalMb?: number;
  error?: string;
}

const toMb = (bytes: number): number => Math.round((Math.max(0, bytes) / 1_000_000) * 10) / 10;
const toPct = (loaded: number, total: number): number | null =>
  total > 0 ? Math.max(0, Math.min(100, Math.round((loaded / total) * 100))) : null;

const progressMap = new Map<VoiceEngineBackendId, InstallProgress>();
const inflightMap = new Map<string, Promise<unknown>>();

export function getInstallProgress(backend: VoiceEngineBackendId): InstallProgress | null {
  const p = progressMap.get(backend);
  return p ? { ...p } : null;
}

export interface OnnxInstallOptions {
  engineRoot?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  packages?: PinnedNpmPackage[];
  fetcher?: typeof fetch;
  onProgress?: (p: InstallProgress) => void;
  /** Windows: where the Visual C++ runtime comes from (tests). */
  vcRuntime?: VcRuntimePlaces;
}

export interface OnnxInstallResult {
  dir: string;
  nodeModules: string;
  version: string;
  platform: NodeJS.Platform;
  arch: string;
  bytes: number;
  removed: string[];
  dylibDedup: { linked: string[]; savedBytes: number };
}

/** Check whether Stage 2A ONNX Runtime engine is installed for this host. */
export function isOnnxInstalled(
  engineRoot = voiceEngineRoot(),
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): boolean {
  const nm = onnxNodeModulesDir(engineRoot, platform, arch);
  const ortPkg = path.join(nm, 'onnxruntime-node', 'package.json');
  const hostBin = path.join(nm, 'onnxruntime-node', ...ortHostBinRel(platform, arch).split('/'));
  const tfPkg = path.join(nm, '@huggingface', 'transformers', 'package.json');
  return fs.existsSync(ortPkg) && fs.existsSync(hostBin) && fs.existsSync(tfPkg);
}

/**
 * Download, verify (SHA-512), extract, prune, deduplicate, and GPL-check the Stage 2A ONNX voice engine
 * into `<engineRoot>/voice/<onnxEngineVersion()>/` (v1.31.1; v1.19.2 on Intel Macs).
 */
export async function installOnnxEngine(opts: OnnxInstallOptions = {}): Promise<OnnxInstallResult> {
  const engineRoot = opts.engineRoot ?? voiceEngineRoot();
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const pin = onnxRuntimeFor(platform, arch);
  const packages = opts.packages ?? pin.packages;
  const fetcher = opts.fetcher ?? fetch;
  const dest = onnxEngineDir(engineRoot, platform, arch);
  const lockKey = `onnx:${dest}`;

  if (inflightMap.has(lockKey)) return inflightMap.get(lockKey) as Promise<OnnxInstallResult>;

  const dlId = 'voice:engine:onnx';
  const estTotal = packages.reduce((sum, p) => sum + (p.bytes ?? 0), 0);
  downloads.start(dlId, {
    kind: 'voice-engine',
    name: 'Voice engine (ONNX)',
    bytesTotal: estTotal > 0 ? estTotal : null,
    step: 'Starting voice engine download…',
    retryTarget: '/api/one/voice/engine/install',
  });

  const report = (p: Omit<InstallProgress, 'backend'>) => {
    const downloadedBytes = p.downloadedBytes ?? p.loaded;
    const totalBytes = p.totalBytes ?? p.total;
    const full: InstallProgress = {
      backend: 'onnx',
      ...p,
      downloadedBytes,
      totalBytes,
      pct: p.pct !== undefined ? p.pct : toPct(downloadedBytes, totalBytes),
      downloadedMb: toMb(downloadedBytes),
      totalMb: toMb(totalBytes),
    };
    progressMap.set('onnx', full);
    if (p.state === 'downloading') downloads.progress(dlId, downloadedBytes, totalBytes > 0 ? totalBytes : null, `Downloading ${p.step}…`);
    else if (p.state === 'verifying' || p.state === 'extracting') downloads.step(dlId, 'installing', p.step);
    else if (p.state === 'done') downloads.done(dlId);
    else if (p.state === 'error') downloads.fail(dlId, p.error || p.step);
    opts.onProgress?.(full);
  };

  const run = (async (): Promise<OnnxInstallResult> => {
    const tmp = `${dest}.${process.pid}.${Date.now()}.part`;
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(path.join(tmp, 'node_modules'), { recursive: true, mode: 0o755 });
    const pkgSizes = packages.map((pkg) => Math.max(0, pkg.bytes ?? 0));
    let completedBytes = 0;
    try {
      const problem = platform === 'win32' ? vcRuntimeProblem(opts.vcRuntime) : '';
      if (problem) throw new VoiceEngineInstallError(problem, 409);
      for (let idx = 0; idx < packages.length; idx++) {
        const pkg = packages[idx]!;
        const remainingEst = () => pkgSizes.slice(idx + 1).reduce((a, b) => a + b, 0);
        const startTotal = completedBytes + (pkgSizes[idx] || 0) + remainingEst();
        report({
          state: 'downloading',
          step: `${pkg.name}@${pkg.version}`,
          loaded: 0,
          total: pkgSizes[idx] || 0,
          downloadedBytes: completedBytes,
          totalBytes: startTotal,
        });
        const tgz = await fetchBuffer(pkg.tarball, fetcher, (loaded, total) => {
          const curTotal = Math.max(loaded, total || pkgSizes[idx] || 0);
          pkgSizes[idx] = curTotal;
          const aggLoaded = completedBytes + loaded;
          const aggTotal = completedBytes + curTotal + remainingEst();
          report({
            state: 'downloading',
            step: `${pkg.name}@${pkg.version}`,
            loaded,
            total: curTotal,
            downloadedBytes: aggLoaded,
            totalBytes: aggTotal,
          });
        });
        completedBytes += tgz.length;
        pkgSizes[idx] = tgz.length;
        const actualSha512 = shaDigest('sha512', tgz, 'base64');
        const expectedSha512 = normalizeSha512(pkg.sha512);
        if (actualSha512 !== expectedSha512) {
          throw new VoiceEngineInstallError(
            `${pkg.name}@${pkg.version}: SHA-512 mismatch (got ${actualSha512.slice(0, 16)}…, expected ${expectedSha512.slice(0, 16)}…)`,
            502,
          );
        }

        const aggAfter = completedBytes + remainingEst();
        report({
          state: 'extracting',
          step: `${pkg.name}@${pkg.version}`,
          loaded: tgz.length,
          total: tgz.length,
          downloadedBytes: completedBytes,
          totalBytes: Math.max(completedBytes, aggAfter),
        });
        const tar = zlib.gunzipSync(tgz);
        const pkgDest = path.join(tmp, 'node_modules', ...pkg.name.split('/'));
        const hostBin = ortHostBinRel(platform, arch);
        const napiDir = `bin/${pin.napi}`;
        extractTar(tar, pkgDest, {
          stripComponents: 1,
          filter: (rel) => {
            if (pkg.name === 'onnxruntime-node' && rel.startsWith('bin/')) {
              if (!rel.startsWith(`${napiDir}/`)) return false;
              // Allow directory entries leading up to host bin or files inside host bin.
              return rel === napiDir || rel === `${napiDir}/${platform}` || rel === hostBin || rel.startsWith(`${hostBin}/`);
            }
            // Never extract browser bundles containing inlined GPL eSpeak NG WASM or unused duplicate voice embeddings.
            if (pkg.name === 'kokoro-js') {
              if (/^dist\/kokoro\.web\./i.test(rel)) return false;
              if (rel === 'voices' || rel.startsWith('voices/')) return false;
            }
            if (pkg.name === '@huggingface/transformers' && /^dist\/transformers\.web\./i.test(rel)) {
              return false;
            }
            return true;
          },
        });
      }

      report({ state: 'verifying', step: 'pruning and verifying licence guard', loaded: 1, total: 1 });
      const { removed, dylibDedup } = pruneOnnxInstall(tmp, platform, arch);

      // Verify host binary dir is present for onnxruntime-node.
      const hostBinDir = path.join(tmp, 'node_modules', 'onnxruntime-node', ...ortHostBinRel(platform, arch).split('/'));
      if (!fs.existsSync(hostBinDir)) {
        throw new VoiceEngineInstallError(
          `onnxruntime-node@${pin.version} has no prebuilt binary for ${platform}/${arch}`,
          409,
        );
      }
      if (platform === 'win32') placeVcRuntime(hostBinDir, opts.vcRuntime);

      // GPL guard: zero eSpeak NG symbols in default voice engine install.
      const gplHits = scanGplEspeakSymbols(tmp);
      if (gplHits.length) {
        throw new VoiceEngineInstallError(
          `GPL guard refused install: unexpected eSpeak symbol(s) in ${gplHits.slice(0, 5).join(', ')}`,
          500,
        );
      }

      // Write install manifest for introspection.
      const manifest = {
        backend: 'onnx',
        version: pin.version,
        platform,
        arch,
        installedAt: new Date().toISOString(),
        packages: packages.map((p) => ({ name: p.name, version: p.version, sha512: normalizeSha512(p.sha512) })),
        dylibDedup,
      };
      fs.writeFileSync(path.join(tmp, 'engine.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o644 });

      fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o755 });
      fs.rmSync(dest, { recursive: true, force: true });
      fs.renameSync(tmp, dest);

      const bytes = dirSizeBytes(dest);
      report({ state: 'done', step: 'ready', loaded: bytes, total: bytes });
      return {
        dir: dest,
        nodeModules: path.join(dest, 'node_modules'),
        version: pin.version,
        platform,
        arch,
        bytes,
        removed,
        dylibDedup,
      };
    } catch (e) {
      fs.rmSync(tmp, { recursive: true, force: true });
      report({ state: 'error', step: 'failed', loaded: 0, total: 0, error: (e as Error).message });
      throw e;
    }
  })().finally(() => inflightMap.delete(lockKey));

  inflightMap.set(lockKey, run);
  return run;
}

/** Cleanly remove the Stage 2A ONNX Runtime engine directory. */
export function uninstallOnnxEngine(engineRoot = voiceEngineRoot()): { removed: boolean; dir: string } {
  const dir = onnxEngineDir(engineRoot);
  const existed = fs.existsSync(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  progressMap.delete('onnx');
  return { removed: existed, dir };
}

// ---------------------------------------------------------------- Stage 2B: audio.cpp installer

export interface AudioCppInstallOptions {
  engineRoot?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  preferGpu?: boolean;
  asset?: AudioCppAsset;
  fetcher?: typeof fetch;
  onProgress?: (p: InstallProgress) => void;
}

export interface AudioCppInstallResult {
  dir: string;
  binary: string;
  version: string;
  assetId: string;
  backend: 'metal' | 'vulkan' | 'cpu';
  bytes: number;
}

/** Locate the installed audiocpp_server binary inside `<engineRoot>/audiocpp/v0.9.8/`, or null if absent. */
export function findAudioCppBinary(
  engineRoot = voiceEngineRoot(),
  platform: NodeJS.Platform = process.platform,
): string | null {
  const root = audioCppEngineDir(engineRoot);
  if (!fs.existsSync(root)) return null;
  const targetName = platform === 'win32' ? 'audiocpp_server.exe' : 'audiocpp_server';
  const walk = (d: string, depth: number): string | null => {
    if (depth > 4) return null;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isFile() && e.name === targetName) return p;
      if (e.isDirectory()) {
        const hit = walk(p, depth + 1);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(root, 0);
}

export function isAudioCppInstalled(
  engineRoot = voiceEngineRoot(),
  platform: NodeJS.Platform = process.platform,
): boolean {
  return !!findAudioCppBinary(engineRoot, platform);
}

/**
 * Download, verify (SHA-256), and extract the Stage 2B 0xShug0/audio.cpp v0.9.8 prebuilt server
 * into `<engineRoot>/audiocpp/v0.9.8/`.
 */
export async function installAudioCppEngine(opts: AudioCppInstallOptions = {}): Promise<AudioCppInstallResult> {
  const engineRoot = opts.engineRoot ?? voiceEngineRoot();
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const preferGpu = opts.preferGpu !== false;
  const asset = opts.asset ?? audioCppAssetFor(platform, arch, preferGpu);
  if (!asset) {
    throw new VoiceEngineInstallError(
      `audio.cpp ${AUDIOCPP_ENGINE_VERSION} has no prebuilt binary for ${platform}/${arch} (use the default ONNX Runtime backend, or build audio.cpp from source with -DAUDIOCPP_MODEL_SET=custom)`,
      409,
    );
  }
  const fetcher = opts.fetcher ?? fetch;
  const dest = audioCppEngineDir(engineRoot);
  const lockKey = `audiocpp:${dest}`;

  if (inflightMap.has(lockKey)) return inflightMap.get(lockKey) as Promise<AudioCppInstallResult>;

  const dlId = 'voice:engine:audiocpp';
  downloads.start(dlId, {
    kind: 'voice-engine',
    name: 'Voice engine (audio.cpp)',
    bytesTotal: asset.bytes > 0 ? asset.bytes : null,
    step: `Downloading ${asset.filename}…`,
    retryTarget: '/api/one/voice/engine/install',
  });

  const report = (p: Omit<InstallProgress, 'backend'>) => {
    const downloadedBytes = p.downloadedBytes ?? p.loaded;
    const totalBytes = p.totalBytes ?? p.total;
    const full: InstallProgress = {
      backend: 'audiocpp',
      ...p,
      downloadedBytes,
      totalBytes,
      pct: p.pct !== undefined ? p.pct : toPct(downloadedBytes, totalBytes),
      downloadedMb: toMb(downloadedBytes),
      totalMb: toMb(totalBytes),
    };
    progressMap.set('audiocpp', full);
    if (p.state === 'downloading') downloads.progress(dlId, downloadedBytes, totalBytes > 0 ? totalBytes : null, `Downloading ${p.step}…`);
    else if (p.state === 'verifying' || p.state === 'extracting') downloads.step(dlId, 'installing', p.step);
    else if (p.state === 'done') downloads.done(dlId);
    else if (p.state === 'error') downloads.fail(dlId, p.error || p.step);
    opts.onProgress?.(full);
  };

  const run = (async (): Promise<AudioCppInstallResult> => {
    const tmp = `${dest}.${process.pid}.${Date.now()}.part`;
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true, mode: 0o755 });
    try {
      report({ state: 'downloading', step: asset.filename, loaded: 0, total: asset.bytes });
      const raw = await fetchBuffer(asset.url, fetcher, (loaded, total) => {
        report({ state: 'downloading', step: asset.filename, loaded, total: total || asset.bytes });
      });

      report({ state: 'verifying', step: 'verifying SHA-256', loaded: raw.length, total: raw.length });
      const actualSha256 = shaDigest('sha256', raw, 'hex');
      if (actualSha256 !== asset.sha256.toLowerCase()) {
        throw new VoiceEngineInstallError(
          `${asset.filename}: SHA-256 mismatch (got ${actualSha256.slice(0, 16)}…, expected ${asset.sha256.slice(0, 16)}…)`,
          502,
        );
      }

      report({ state: 'extracting', step: asset.filename, loaded: raw.length, total: raw.length });
      if (asset.archive === 'tar.gz') {
        extractTar(zlib.gunzipSync(raw), tmp);
      } else {
        extractZip(raw, tmp);
      }

      // Locate binary in tmp before moving into place.
      const binName = asset.binaryName;
      let foundBin: string | null = null;
      const walk = (d: string, depth: number) => {
        if (foundBin || depth > 4) return;
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, e.name);
          if (e.isFile() && e.name === binName) {
            foundBin = p;
            return;
          }
          if (e.isDirectory()) walk(p, depth + 1);
        }
      };
      walk(tmp, 0);
      if (!foundBin) {
        throw new VoiceEngineInstallError(`${asset.filename}: expected binary ${binName} not found in archive`, 502);
      }
      if (platform !== 'win32') {
        try {
          fs.chmodSync(foundBin, 0o755);
        } catch {}
      }

      const manifest = {
        backend: 'audiocpp',
        version: AUDIOCPP_ENGINE_VERSION,
        assetId: asset.id,
        hwBackend: asset.backend,
        platform: asset.platform,
        arch: asset.arch,
        sha256: asset.sha256,
        installedAt: new Date().toISOString(),
      };
      fs.writeFileSync(path.join(tmp, 'engine.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o644 });

      fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o755 });
      fs.rmSync(dest, { recursive: true, force: true });
      fs.renameSync(tmp, dest);

      const finalBin = findAudioCppBinary(engineRoot, platform)!;
      const bytes = dirSizeBytes(dest);
      report({ state: 'done', step: 'ready', loaded: bytes, total: bytes });
      return {
        dir: dest,
        binary: finalBin,
        version: AUDIOCPP_ENGINE_VERSION,
        assetId: asset.id,
        backend: asset.backend,
        bytes,
      };
    } catch (e) {
      fs.rmSync(tmp, { recursive: true, force: true });
      report({ state: 'error', step: 'failed', loaded: 0, total: 0, error: (e as Error).message });
      throw e;
    }
  })().finally(() => inflightMap.delete(lockKey));

  inflightMap.set(lockKey, run);
  return run;
}

/** Cleanly remove the Stage 2B audio.cpp engine directory. */
export function uninstallAudioCppEngine(engineRoot = voiceEngineRoot()): { removed: boolean; dir: string } {
  const dir = audioCppEngineDir(engineRoot);
  const existed = fs.existsSync(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  progressMap.delete('audiocpp');
  return { removed: existed, dir };
}

/** Unified status view for Settings -> Voice and GET /api/one/voice/engine. */
export function voiceEnginesStatus(
  engineRoot = voiceEngineRoot(),
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
) {
  const onnxDir = onnxEngineDir(engineRoot, platform, arch);
  const onnxInstalled = isOnnxInstalled(engineRoot, platform, arch);
  const acppDir = audioCppEngineDir(engineRoot);
  const acppBin = findAudioCppBinary(engineRoot, platform);
  const acppAsset = audioCppAssetFor(platform, arch, true);
  let acppManifest: { hwBackend?: string; assetId?: string } | null = null;
  if (acppBin) {
    try {
      acppManifest = JSON.parse(fs.readFileSync(path.join(acppDir, 'engine.json'), 'utf8'));
    } catch {}
  }
  return {
    engineRoot,
    platform,
    arch,
    onnx: {
      id: 'onnx' as const,
      version: onnxEngineVersion(platform, arch),
      installed: onnxInstalled,
      supported: ['linux', 'darwin', 'win32'].includes(platform) && ['x64', 'arm64'].includes(arch),
      dir: onnxDir,
      bytes: onnxInstalled ? dirSizeBytes(onnxDir) : 0,
      progress: getInstallProgress('onnx'),
    },
    audiocpp: {
      id: 'audiocpp' as const,
      version: AUDIOCPP_ENGINE_VERSION,
      installed: !!acppBin,
      supported: !!acppAsset,
      reason: acppAsset ? null : `No prebuilt audio.cpp ${AUDIOCPP_ENGINE_VERSION} binary for ${platform}/${arch}`,
      hwBackend: acppManifest?.hwBackend ?? acppAsset?.backend ?? null,
      assetId: acppManifest?.assetId ?? acppAsset?.id ?? null,
      dir: acppDir,
      binary: acppBin,
      bytes: acppBin ? dirSizeBytes(acppDir) : 0,
      progress: getInstallProgress('audiocpp'),
    },
  };
}
