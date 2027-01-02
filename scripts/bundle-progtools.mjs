#!/usr/bin/env node
// NAT-TOOLS2 · Bundle pinned, SHA-256-verified uv, relocatable CPython (python-build-standalone) and portable Git
// (desktop/dugite-native on macOS/Linux; Git for Windows MinGit on Windows) into an app bundle's `vendor/progtools/`
// directory. Runs on Node 22+ with zero external dependencies (no external tar/unzip required).
//
// Usage:
//   node scripts/bundle-progtools.mjs --platform darwin|linux|win32 --arch arm64|x64 --out <dir> [--cache <dir>]
//
// Output layout (<out>):
//   VERSION                        versions, release tags, SHA-256 checksums, platform/arch
//   licenses/
//     SOURCE.txt                   upstream source links + GPL-2.0-only / PSF-2.0 / Apache-2.0|MIT summary
//     git-LICENSE.txt              GPL-2.0-only notice + source links for Git
//     python-LICENSE.txt           PSF-2.0 notice (from python-build-standalone when present)
//     uv-LICENSE.txt               uv Apache-2.0 / MIT licence (from uv release archive when present)
//   uv/bin/uv(.exe)                pinned uv binary
//   python/                        unpacked python-build-standalone CPython (install_only_stripped)
//     bin/python3, bin/python      (POSIX)
//     python.exe, python3.cmd      (Windows)
//   git/                           unpacked portable Git (unmodified Git 2.56.1)
//     shim/git                     relocatable POSIX wrapper resolving its own directory via $0
//     bin/git, libexec/git-core/, share/git-core/templates/, etc/gitconfig, ssl/cacert.pem  (POSIX)
//     cmd/git.exe, ...             (Windows MinGit)

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PINS_PATH = path.join(REPO, 'server', 'progtools-pins.json');

export function loadPins() {
  return JSON.parse(fs.readFileSync(PINS_PATH, 'utf8'));
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function parseSingleSha256(text) {
  const first = String(text ?? '').trim().split(/\r?\n/)[0]?.trim() ?? '';
  const m = first.match(/^([0-9a-fA-F]{64})(?:\s+\*?\S+)?$/);
  return m ? m[1].toLowerCase() : null;
}

const cstr = (b, s, n) => {
  const z = b.indexOf(0, s);
  return b.toString('utf8', s, z >= s && z < s + n ? z : s + n);
};

/** Extract every entry of a .tar.gz archive safely into destDir (preserving executable bits and intra-tree symlinks). */
export function extractTarGzToDir(gz, destDir, opts = {}) {
  const maxFiles = opts.maxFiles ?? 40_000;
  const maxTotalBytes = opts.maxTotalBytes ?? 768 * 1024 * 1024;
  const maxFileBytes = opts.maxFileBytes ?? 256 * 1024 * 1024;
  const filter = opts.filter ?? (() => true);
  const t = zlib.gunzipSync(gz, { maxOutputLength: maxTotalBytes + 64 * 1024 * 1024 });
  const root = path.resolve(destDir);

  const normalizeRel = (raw) => {
    const cleaned = raw.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/\/+$/, '');
    if (!cleaned || cleaned === '.') return null;
    if (cleaned.startsWith('/') || /^[A-Za-z]:/.test(cleaned) || cleaned.includes('\0')) {
      throw new Error(`archive contains invalid path: ${raw}`);
    }
    const segs = cleaned.split('/').filter(Boolean);
    if (segs.some((s) => s === '..')) throw new Error(`archive path escapes target: ${raw}`);
    const target = path.resolve(root, ...segs);
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new Error(`archive path escapes target: ${raw}`);
    }
    return segs;
  };

  const dirs = [];
  const files = [];
  const symlinks = [];
  const hardlinks = [];
  let off = 0;
  let longName = null;
  let longLink = null;
  let totalBytes = 0;
  let count = 0;

  while (off + 512 <= t.length) {
    const h = t.subarray(off, off + 512);
    if (h.every((x) => x === 0)) break;
    const size = parseInt(cstr(h, 124, 12).trim() || '0', 8);
    if (!Number.isFinite(size) || size < 0) throw new Error('invalid tar header size');
    const mode = parseInt(cstr(h, 100, 8).trim() || '644', 8) & 0o777;
    const type = String.fromCharCode(h[156] || 48);
    const prefix = cstr(h, 345, 155);
    const rawName = longName ?? (prefix ? `${prefix}/${cstr(h, 0, 100)}` : cstr(h, 0, 100));
    const rawLink = longLink ?? cstr(h, 157, 100);
    longName = null;
    longLink = null;

    const dataAt = off + 512;
    if (dataAt + size > t.length) throw new Error('tar archive truncated');
    const data = t.subarray(dataAt, dataAt + size);
    off = dataAt + Math.ceil(size / 512) * 512;

    if (type === 'L') { longName = cstr(data, 0, data.length); continue; }
    if (type === 'K') { longLink = cstr(data, 0, data.length); continue; }
    if (type === 'x') {
      const text = data.toString('utf8');
      const pm = text.match(/^\d+ path=(.*)$/m);
      if (pm) longName = pm[1];
      const lm = text.match(/^\d+ linkpath=(.*)$/m);
      if (lm) longLink = lm[1];
      continue;
    }
    if (type === 'g') continue;

    const segs = normalizeRel(rawName);
    if (!segs) continue;
    const rel = segs.join('/');
    if (!filter(rel, type)) continue;
    if (++count > maxFiles) throw new Error('archive exceeds maxFiles');
    const target = path.resolve(root, ...segs);

    if (type === '5') {
      dirs.push({ target });
    } else if (type === '0' || type === '\0' || type === '7') {
      if (size > maxFileBytes) throw new Error(`archive file too large: ${rel}`);
      totalBytes += size;
      if (totalBytes > maxTotalBytes) throw new Error('archive unpacked size too large');
      files.push({ rel, target, mode: mode & 0o111 ? 0o755 : 0o644, data: Buffer.from(data) });
    } else if (type === '2') {
      const linkTarget = rawLink.replace(/\\/g, '/');
      if (!linkTarget || linkTarget.startsWith('/') || /^[A-Za-z]:/.test(linkTarget) || linkTarget.includes('\0')) {
        throw new Error(`unsafe symlink: ${rel} -> ${rawLink}`);
      }
      const resolved = path.resolve(path.dirname(target), linkTarget);
      if (resolved !== root && !resolved.startsWith(root + path.sep)) {
        throw new Error(`symlink escapes target: ${rel} -> ${rawLink}`);
      }
      symlinks.push({ rel, target, linkTarget });
    } else if (type === '1') {
      const linkSegs = normalizeRel(rawLink);
      if (!linkSegs) throw new Error(`invalid hardlink: ${rel} -> ${rawLink}`);
      hardlinks.push({ rel, target, linkPath: path.resolve(root, ...linkSegs) });
    }
  }

  fs.mkdirSync(root, { recursive: true });
  for (const d of dirs) fs.mkdirSync(d.target, { recursive: true });
  for (const f of files) {
    fs.mkdirSync(path.dirname(f.target), { recursive: true });
    fs.writeFileSync(f.target, f.data, { mode: f.mode });
    if (process.platform !== 'win32') fs.chmodSync(f.target, f.mode);
  }
  for (const hl of hardlinks) {
    fs.mkdirSync(path.dirname(hl.target), { recursive: true });
    if (!fs.existsSync(hl.linkPath)) continue;
    try { fs.linkSync(hl.linkPath, hl.target); } catch { fs.copyFileSync(hl.linkPath, hl.target); }
  }
  for (const sl of symlinks) {
    fs.mkdirSync(path.dirname(sl.target), { recursive: true });
    fs.rmSync(sl.target, { force: true });
    fs.symlinkSync(sl.linkTarget, sl.target);
  }
  return files.length + hardlinks.length + symlinks.length;
}

/** Extract every regular file of a .zip archive safely into destDir. */
export function extractZipToDir(zip, destDir, opts = {}) {
  const maxFiles = opts.maxFiles ?? 40_000;
  const maxTotalBytes = opts.maxTotalBytes ?? 768 * 1024 * 1024;
  const maxFileBytes = opts.maxFileBytes ?? 256 * 1024 * 1024;
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65_535); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a valid zip archive');
  const count = zip.readUInt16LE(eocd + 10);
  if (count > maxFiles) throw new Error('zip has too many files');
  let p = zip.readUInt32LE(eocd + 16);
  const root = path.resolve(destDir);
  const entries = [];
  let totalBytes = 0;

  for (let n = 0; n < count; n++) {
    if (p + 46 > zip.length || zip.readUInt32LE(p) !== 0x02014b50) throw new Error('corrupt zip central directory');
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
      throw new Error(`zip contains invalid path: ${rawName}`);
    }
    const segs = rawName.split('/').filter(Boolean);
    if (segs.some((s) => s === '..')) throw new Error(`zip path escapes target: ${rawName}`);
    const target = path.resolve(root, ...segs);
    if (target !== root && !target.startsWith(root + path.sep)) throw new Error(`zip path escapes target: ${rawName}`);
    if (usize > maxFileBytes) throw new Error(`zip file too large: ${rawName}`);
    totalBytes += usize;
    if (totalBytes > maxTotalBytes) throw new Error('zip unpacked size too large');
    if (local + 30 > zip.length || zip.readUInt32LE(local) !== 0x04034b50) throw new Error('corrupt zip local header');
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(start, start + csize);
    const out = method === 0 ? Buffer.from(raw) : method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: maxFileBytes }) : null;
    if (!out || out.length !== usize) throw new Error(`zip extraction failed for ${rawName}`);
    entries.push({ target, data: out });
  }
  fs.mkdirSync(root, { recursive: true });
  for (const e of entries) {
    fs.mkdirSync(path.dirname(e.target), { recursive: true });
    fs.writeFileSync(e.target, e.data);
  }
  return entries.length;
}

/**
 * Filter out optional third-party helpers bundled by dugite-native that Kriya does not use:
 * - git-credential-manager (.NET runtime DLLs/dylibs/so: ~40 MB compressed / ~110 MB unpacked; Kriya uses git-credential-kriya)
 * - git-lfs (optional MIT Go helper; on macOS x64 dugite-native's git-lfs is built for macOS 13.0 which fails macOS 12 macho-check)
 * Every Git 2.56.1 binary, template, gitconfig, and SSL CA bundle stays 100% unmodified.
 */
export function keepDugiteEntry(rel) {
  if (!rel.startsWith('libexec/git-core/')) return true;
  const name = rel.slice('libexec/git-core/'.length);
  if (name === 'git-lfs' || name.startsWith('git-credential-manager')) return false;
  if (name === 'createdump' || name === 'NOTICE' || name === 'ThirdPartyNotices.txt') return false;
  if (/\.(dll|dylib|so(\.\d+)*|pdb|deps\.json|runtimeconfig\.json|xml)$/i.test(name)) return false;
  if (/^(Microsoft\.|System\.|Avalonia\.|SkiaSharp|HarfBuzz|MicroCom|Tmds\.|Atlassian\.|GitHub\.|GitLab\.|AzureRepos)/i.test(name)) return false;
  return true;
}

function removeDanglingSymlinks(dir) {
  if (!fs.existsSync(dir)) return;
  const walk = (p) => {
    for (const e of fs.readdirSync(p, { withFileTypes: true })) {
      const full = path.join(p, e.name);
      if (e.isSymbolicLink()) {
        if (!fs.existsSync(full)) fs.rmSync(full, { force: true });
      } else if (e.isDirectory()) {
        walk(full);
      }
    }
  };
  walk(dir);
}

async function fetchVerified(url, expectedSha, cacheFile, sidecarUrl, fetchImpl = fetch) {
  const want = expectedSha.toLowerCase();
  if (cacheFile && fs.existsSync(cacheFile)) {
    const cached = fs.readFileSync(cacheFile);
    if (sha256(cached) === want) return cached;
    fs.rmSync(cacheFile, { force: true });
  }
  if (sidecarUrl) {
    const sr = await fetchImpl(sidecarUrl, { redirect: 'follow', headers: { 'user-agent': 'Kriya-One-Packager' } });
    if (!sr.ok) throw new Error(`failed to fetch checksum sidecar ${sidecarUrl} (HTTP ${sr.status})`);
    const parsed = parseSingleSha256(await sr.text());
    if (!parsed || parsed !== want) {
      throw new Error(`published checksum sidecar for ${sidecarUrl} (${parsed}) does not match pinned SHA-256 (${want})`);
    }
  }
  const r = await fetchImpl(url, { redirect: 'follow', headers: { 'user-agent': 'Kriya-One-Packager' } });
  if (!r.ok) throw new Error(`failed to download ${url} (HTTP ${r.status})`);
  const buf = Buffer.from(await r.arrayBuffer());
  const actual = sha256(buf);
  if (actual !== want) {
    throw new Error(`SHA-256 mismatch for ${url}: expected ${want}, got ${actual}`);
  }
  if (cacheFile) {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    const tmp = `${cacheFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, cacheFile);
  }
  return buf;
}

/** Python's own licence in an unpacked CPython: at its root on Windows, in lib/python3.x elsewhere. pip inside it has more. */
export function pythonLicence(dir) {
  const lib = path.join(dir, 'lib');
  const versions = fs.existsSync(lib) ? fs.readdirSync(lib).filter((n) => /^python3\.\d+$/.test(n)).map((n) => path.join(lib, n)) : [];
  return [dir, ...versions].map((d) => path.join(d, 'LICENSE.txt')).find((f) => fs.existsSync(f)) ?? null;
}

/** Relocatable POSIX shim for bundled portable Git: resolves its own directory dynamically via $0 (works in .app, AppImage, .deb). */
export const BUNDLED_GIT_SHIM = [
  '#!/bin/sh',
  '# Kriya bundled portable Git shim (NAT-TOOLS2 · dugite-native, relocatable via $0)',
  '_d=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)',
  'export GIT_EXEC_PATH="${GIT_EXEC_PATH:-$_d/libexec/git-core}"',
  'export GIT_TEMPLATE_DIR="${GIT_TEMPLATE_DIR:-$_d/share/git-core/templates}"',
  'if [ -z "${GIT_CONFIG_SYSTEM:-}" ] && [ -f "$_d/etc/gitconfig" ]; then',
  '  export GIT_CONFIG_SYSTEM="$_d/etc/gitconfig"',
  'fi',
  'if [ -z "${GIT_SSL_CAINFO:-}" ]; then',
  '  if [ -n "${NODE_EXTRA_CA_CERTS:-}" ] && [ -f "$NODE_EXTRA_CA_CERTS" ]; then',
  '    export GIT_SSL_CAINFO="$NODE_EXTRA_CA_CERTS"',
  '  elif [ -f "$_d/ssl/cacert.pem" ]; then',
  '    export GIT_SSL_CAINFO="$_d/ssl/cacert.pem"',
  '  fi',
  'fi',
  'exec "$_d/bin/git" "$@"',
  '',
].join('\n');

export async function bundleProgTools({
  platform,
  arch,
  outDir,
  cacheDir,
  env = process.env,
  fetchImpl = fetch,
  pins = loadPins(),
  log = (m) => console.log(`[bundle-progtools] ${m}`),
}) {
  const key = `${platform}-${arch}`;
  const uvAsset = pins.uv.assets[key];
  const pyAsset = pins.python.assets[key];
  const isWin = platform === 'win32';
  const gitGroup = isWin ? pins.git.mingit : pins.git.dugite;
  const gitAsset = gitGroup.assets[key];
  if (!uvAsset || !pyAsset || !gitAsset) {
    throw new Error(`bundle-progtools: unsupported target ${key}`);
  }

  const uvBase = (env.KRIYA_UV_RELEASE_URL || pins.uv.releaseBase).replace(/\/+$/, '');
  const pyBase = (env.KRIYA_PYTHON_RELEASE_URL || pins.python.releaseBase).replace(/\/+$/, '');
  const gitBase = (isWin ? (env.KRIYA_MINGIT_RELEASE_URL || gitGroup.releaseBase) : (env.KRIYA_GIT_RELEASE_URL || gitGroup.releaseBase)).replace(/\/+$/, '');

  const uvUrl = `${uvBase}/${pins.uv.version}/${uvAsset.name}`;
  const pyUrl = `${pyBase}/${pins.python.releaseTag}/${encodeURIComponent(pyAsset.name)}`;
  const gitUrl = `${gitBase}/${gitGroup.tag}/${gitAsset.name}`;

  log(`Target ${key}: uv ${pins.uv.version}, CPython ${pins.python.version} (${pins.python.releaseTag}), Git ${pins.git.version} (${gitGroup.tag})`);

  const uvBuf = await fetchVerified(uvUrl, uvAsset.sha256, cacheDir ? path.join(cacheDir, uvAsset.name) : '', `${uvUrl}.sha256`, fetchImpl);
  const pyBuf = await fetchVerified(pyUrl, pyAsset.sha256, cacheDir ? path.join(cacheDir, pyAsset.name) : '', '', fetchImpl);
  const gitBuf = await fetchVerified(gitUrl, gitAsset.sha256, cacheDir ? path.join(cacheDir, gitAsset.name) : '', isWin ? '' : `${gitUrl}.sha256`, fetchImpl);

  const absOut = path.resolve(outDir);
  const staging = `${absOut}.staging.${process.pid}`;
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(path.join(staging, 'uv', 'bin'), { recursive: true });
  fs.mkdirSync(path.join(staging, 'licenses'), { recursive: true });

  try {
    // 1. Unpack uv binary + licence
    const uvTmp = path.join(staging, '_uv_tmp');
    if (uvAsset.kind === 'zip') extractZipToDir(uvBuf, uvTmp);
    else extractTarGzToDir(uvBuf, uvTmp);
    const findFile = (dir, pred) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { const r = findFile(full, pred); if (r) return r; }
        else if (pred(e.name, full)) return full;
      }
      return null;
    };
    const uvSrc = findFile(uvTmp, (n) => n === uvAsset.exe);
    if (!uvSrc) throw new Error(`uv binary (${uvAsset.exe}) not found in ${uvAsset.name}`);
    const uvDst = path.join(staging, 'uv', 'bin', uvAsset.exe);
    fs.copyFileSync(uvSrc, uvDst);
    if (process.platform !== 'win32') fs.chmodSync(uvDst, 0o755);
    const uvLic = findFile(uvTmp, (n) => /^LICENSE/i.test(n));
    fs.writeFileSync(
      path.join(staging, 'licenses', 'uv-LICENSE.txt'),
      uvLic ? fs.readFileSync(uvLic, 'utf8') : `uv ${pins.uv.version}\nLicensed under Apache-2.0 OR MIT\nSource: ${pins.uv.sourceUrl}\n`,
    );
    fs.rmSync(uvTmp, { recursive: true, force: true });

    // 2. Unpack relocatable CPython (python-build-standalone install_only_stripped)
    const pyTmp = path.join(staging, '_py_tmp');
    extractTarGzToDir(pyBuf, pyTmp);
    const pyInner = fs.existsSync(path.join(pyTmp, 'python')) ? path.join(pyTmp, 'python') : pyTmp;
    fs.renameSync(pyInner, path.join(staging, 'python'));
    fs.rmSync(pyTmp, { recursive: true, force: true });
    if (isWin) {
      if (!fs.existsSync(path.join(staging, 'python', 'python.exe'))) throw new Error('bundled CPython missing python.exe');
      fs.writeFileSync(path.join(staging, 'python', 'python3.cmd'), '@echo off\r\n"%~dp0python.exe" %*\r\n', 'utf8');
    } else {
      if (!fs.existsSync(path.join(staging, 'python', 'bin', 'python3'))) throw new Error('bundled CPython missing bin/python3');
      if (!fs.existsSync(path.join(staging, 'python', 'bin', 'python'))) {
        fs.symlinkSync('python3', path.join(staging, 'python', 'bin', 'python'));
      }
    }
    const pyLic = pythonLicence(path.join(staging, 'python'));
    fs.writeFileSync(
      path.join(staging, 'licenses', 'python-LICENSE.txt'),
      pyLic
        ? fs.readFileSync(pyLic, 'utf8')
        : `Python ${pins.python.version} (python-build-standalone ${pins.python.releaseTag})\nLicensed under Python Software Foundation License 2.0 (PSF-2.0)\nSource: ${pins.python.upstreamSourceUrl}\nBuild scripts: ${pins.python.sourceUrl}\n`,
    );

    // 3. Unpack portable Git (dugite-native on POSIX, MinGit on Windows)
    const gitDst = path.join(staging, 'git');
    if (isWin) {
      extractZipToDir(gitBuf, gitDst);
      if (!fs.existsSync(path.join(gitDst, 'cmd', 'git.exe'))) throw new Error('bundled MinGit missing cmd/git.exe');
    } else {
      extractTarGzToDir(gitBuf, gitDst, { filter: (rel) => keepDugiteEntry(rel) });
      if (!fs.existsSync(path.join(gitDst, 'bin', 'git'))) throw new Error('bundled dugite-native missing bin/git');
      fs.mkdirSync(path.join(gitDst, 'shim'), { recursive: true });
      const shimPath = path.join(gitDst, 'shim', 'git');
      fs.writeFileSync(shimPath, BUNDLED_GIT_SHIM, { mode: 0o755 });
      if (process.platform !== 'win32') fs.chmodSync(shimPath, 0o755);
    }

    // 4. Write GPL-2.0-only notice + SOURCE.txt + VERSION
    const gitNotice = [
      `Git ${pins.git.version} (${isWin ? `Git for Windows MinGit ${gitGroup.tag}` : `desktop/dugite-native ${gitGroup.tag}`})`,
      '',
      'Licence: GNU General Public License, version 2 only (GPL-2.0-only).',
      'Full text: https://www.gnu.org/licenses/old-licenses/gpl-2.0.txt',
      `Git source code: ${pins.git.upstreamSourceUrl}`,
      `Prebuilt release & build scripts: ${gitGroup.releaseUrl}`,
      '',
      'Kriya One ships this unmodified Git binary as a separate executable and does not link against it.',
      'Optional non-Git helpers from dugite-native (git-credential-manager and git-lfs) are omitted on macOS/Linux.',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(staging, 'licenses', 'git-LICENSE.txt'), gitNotice, 'utf8');
    const sourceTxt = [
      `Kriya One bundled programming tools (${key})`,
      '',
      `1. uv ${pins.uv.version}`,
      `   Licence: ${pins.uv.license}`,
      `   Archive: ${uvUrl}`,
      `   SHA-256: ${uvAsset.sha256}`,
      `   Source:  ${pins.uv.sourceUrl}`,
      '',
      `2. Python ${pins.python.version} (python-build-standalone ${pins.python.releaseTag})`,
      `   Licence: ${pins.python.license}`,
      `   Archive: ${pyUrl}`,
      `   SHA-256: ${pyAsset.sha256}`,
      `   Source:  ${pins.python.upstreamSourceUrl}`,
      `   Build:   ${pins.python.sourceUrl}`,
      '',
      `3. Git ${pins.git.version} (${isWin ? `MinGit ${gitGroup.tag}` : `dugite-native ${gitGroup.tag}`})`,
      `   Licence: ${pins.git.license} (separate unmodified executable, never linked)`,
      `   Archive: ${gitUrl}`,
      `   SHA-256: ${gitAsset.sha256}`,
      `   Source:  ${pins.git.upstreamSourceUrl}`,
      `   Build:   ${gitGroup.releaseUrl}`,
      '',
    ].join('\n');
    fs.writeFileSync(path.join(staging, 'licenses', 'SOURCE.txt'), sourceTxt, 'utf8');
    fs.writeFileSync(
      path.join(staging, 'VERSION'),
      `target=${key}\nuv=${pins.uv.version}\npython=${pins.python.version}+${pins.python.releaseTag}\ngit=${pins.git.version} (${gitGroup.tag})\n`,
      'utf8',
    );

    removeDanglingSymlinks(staging);

    fs.rmSync(absOut, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(absOut), { recursive: true });
    fs.renameSync(staging, absOut);
  } catch (err) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw err;
  }

  // Host smoke check when packaging for the same OS & CPU
  if (platform === process.platform && arch === process.arch) {
    const checks = isWin
      ? [
          [path.join(absOut, 'uv', 'bin', 'uv.exe'), ['--version']],
          [path.join(absOut, 'python', 'python.exe'), ['--version']],
          [path.join(absOut, 'git', 'cmd', 'git.exe'), ['--version']],
        ]
      : [
          [path.join(absOut, 'uv', 'bin', 'uv'), ['--version']],
          [path.join(absOut, 'python', 'bin', 'python3'), ['--version']],
          [path.join(absOut, 'git', 'shim', 'git'), ['--version']],
        ];
    for (const [bin, args] of checks) {
      const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 10_000 });
      if (r.status !== 0) throw new Error(`smoke check failed for ${bin}: ${r.stderr || r.stdout}`);
      log(`verified ${path.relative(absOut, bin)}: ${(r.stdout || r.stderr).trim()}`);
    }
  }

  return absOut;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  let platform = process.platform;
  let arch = process.arch;
  let outDir = '';
  let cacheDir = '';
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--platform') platform = args[++i] ?? '';
    else if (a === '--arch') arch = args[++i] ?? '';
    else if (a === '--out') outDir = args[++i] ?? '';
    else if (a === '--cache') cacheDir = args[++i] ?? '';
    else throw new Error(`unknown option: ${a}`);
  }
  if (!outDir) throw new Error('usage: node scripts/bundle-progtools.mjs --platform darwin|linux|win32 --arch arm64|x64 --out <dir> [--cache <dir>]');
  await bundleProgTools({ platform, arch, outDir, cacheDir });
}
