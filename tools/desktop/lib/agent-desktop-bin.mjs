// NAT-DESKCTL1 (0.5.9, stream desktop-setup): pinned agent-desktop 1.4.1 official GitHub release archives,
// SHA-256 verification before unpack, pure-Node tar.gz extraction into Kriya's own data folder, and
// resolveAgentDesktop() -> { path, version, ok, why } for tools/desktop.
//
// Zero external dependencies (Node stdlib only) so tools/desktop and server/ can both import it directly.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const execFileAsync = promisify(execFile);

export const AGENT_DESKTOP_VERSION = '1.4.1';
export const AGENT_DESKTOP_TAG = `v${AGENT_DESKTOP_VERSION}`;
export const AGENT_DESKTOP_REPO = 'https://github.com/vercel-labs/agent-desktop';
export const AGENT_DESKTOP_LICENSE = 'Apache-2.0';
const DEFAULT_RELEASE_BASE = `${AGENT_DESKTOP_REPO}/releases/download/${AGENT_DESKTOP_TAG}`;
const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024;
const MAX_EXTRACT_BYTES = 128 * 1024 * 1024;
const MAX_EXTRACT_FILES = 64;

/**
 * Official release archives of agent-desktop v1.4.1 (github.com/vercel-labs/agent-desktop/releases/tag/v1.4.1).
 * Every SHA-256 was verified directly against the downloaded release archive and checksums.txt.
 */
export const AGENT_DESKTOP_PLATFORMS = Object.freeze({
  'darwin/arm64': Object.freeze({
    name: 'agent-desktop-v1.4.1-aarch64-apple-darwin.tar.gz',
    sha256: '2954c39e95c9091092f3a7422be3c996cb272022dcc4e1bbe4ebb2263f61c038',
    exe: 'agent-desktop',
    helpers: Object.freeze(['agent-desktop-macos-helper']),
  }),
  'darwin/x64': Object.freeze({
    name: 'agent-desktop-v1.4.1-x86_64-apple-darwin.tar.gz',
    sha256: 'd8d0b4705f353ac666c4ce775c72d2d196c16d63514aa75a36b6a903b9f77710',
    exe: 'agent-desktop',
    helpers: Object.freeze(['agent-desktop-macos-helper']),
  }),
  'win32/x64': Object.freeze({
    name: 'agent-desktop-v1.4.1-x86_64-pc-windows-msvc.tar.gz',
    sha256: '6eedf935ad62b73bd8fe2ce029d870694455f9a0b26bc5a548d4e0eebf8a0f7d',
    exe: 'agent-desktop.exe',
    helpers: Object.freeze([]),
  }),
  'win32/arm64': Object.freeze({
    name: 'agent-desktop-v1.4.1-aarch64-pc-windows-msvc.tar.gz',
    sha256: '7e8962f55c58cd52e21363bd3b45cf41073bdc53f80df59ce340a3d8c6e6c1b2',
    exe: 'agent-desktop.exe',
    helpers: Object.freeze([]),
  }),
  'linux/x64': Object.freeze({
    name: 'agent-desktop-v1.4.1-x86_64-unknown-linux-gnu.tar.gz',
    sha256: 'c23fe4e4bcc59dc3775482a623c73c7984c62b2f8dd0ffdec0a92e6bebff6605',
    exe: 'agent-desktop',
    helpers: Object.freeze(['agent-desktop-linux-clipboard-owner']),
  }),
  'linux/arm64': Object.freeze({
    name: 'agent-desktop-v1.4.1-aarch64-unknown-linux-gnu.tar.gz',
    sha256: 'f249f9fe0ed4018eca51803b10d59a97daf9187c18c86d6b7d395b39f7dadc06',
    exe: 'agent-desktop',
    helpers: Object.freeze(['agent-desktop-linux-clipboard-owner']),
  }),
});

/** Archive filename -> pinned lowercase SHA-256. */
export const AGENT_DESKTOP_SHA256 = Object.freeze(
  Object.fromEntries(Object.values(AGENT_DESKTOP_PLATFORMS).map((p) => [p.name, p.sha256])),
);

export class AgentDesktopError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = 'AgentDesktopError';
    this.status = status;
  }
}

function releaseBase(env = process.env) {
  return String(env.KRIYA_AGENT_DESKTOP_RELEASE_URL || DEFAULT_RELEASE_BASE).replace(/\/+$/, '');
}

/** Return the pinned official release asset for `platform`/`arch`, or null when no official archive exists. */
export function agentDesktopAsset(platform = process.platform, arch = process.arch, env = process.env) {
  const key = `${platform}/${arch}`;
  const entry = AGENT_DESKTOP_PLATFORMS[key];
  if (!entry) return null;
  const base = releaseBase(env);
  return {
    key,
    version: AGENT_DESKTOP_VERSION,
    name: entry.name,
    url: `${base}/${entry.name}`,
    sha256: entry.sha256,
    exe: entry.exe,
    helpers: [...entry.helpers],
  };
}

function userHome(env = process.env, platform = process.platform) {
  return (platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME) || os.homedir();
}

function kriyaDataBase(env = process.env, platform = process.platform) {
  const win = platform === 'win32';
  const pm = win ? path.win32 : path;
  if (env.KRIYA_DIR?.trim()) {
    return win ? pm.normalize(env.KRIYA_DIR.trim().replace(/\//g, '\\')) : path.resolve(env.KRIYA_DIR.trim());
  }
  return pm.join(userHome(env, platform), 'Kriya');
}

/** Where Kriya keeps the downloaded agent-desktop binary and its helper (~/Kriya/tools/agent-desktop/1.4.1). */
export function agentDesktopDir(env = process.env, platform = process.platform) {
  if (env.KRIYA_AGENT_DESKTOP_DIR?.trim()) return path.resolve(env.KRIYA_AGENT_DESKTOP_DIR.trim());
  const pm = platform === 'win32' ? path.win32 : path;
  return pm.join(kriyaDataBase(env, platform), 'tools', 'agent-desktop', AGENT_DESKTOP_VERSION);
}

export function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function isUsableBinary(filePath, platform = process.platform) {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size === 0) return false;
    if (platform !== 'win32' && (st.mode & 0o111) === 0) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve the installed agent-desktop binary without downloading anything.
 * Contract for tools/desktop: returns { path, version, ok, why }.
 */
export function resolveAgentDesktop(opts = {}) {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;

  if (env.KRIYA_AGENT_DESKTOP_BIN?.trim()) {
    const custom = path.resolve(env.KRIYA_AGENT_DESKTOP_BIN.trim());
    if (isUsableBinary(custom, platform)) {
      return { path: custom, version: AGENT_DESKTOP_VERSION, ok: true, why: null };
    }
    return { path: null, version: null, ok: false, why: `KRIYA_AGENT_DESKTOP_BIN is not an executable file: ${custom}` };
  }

  const asset = agentDesktopAsset(platform, arch, env);
  if (!asset) {
    return {
      path: null,
      version: null,
      ok: false,
      why: `No official agent-desktop ${AGENT_DESKTOP_VERSION} release is published for ${platform}/${arch}.`,
    };
  }

  const expectedHash = (opts.pins?.[asset.name] ?? asset.sha256).toLowerCase();
  const dir = opts.dir ? path.resolve(opts.dir) : agentDesktopDir(env, platform);
  const pm = platform === 'win32' ? path.win32 : path;
  const exePath = pm.join(dir, asset.exe);
  const manifestPath = pm.join(dir, 'install.json');

  if (!fs.existsSync(manifestPath)) {
    return {
      path: null,
      version: null,
      ok: false,
      why: `The program for using this computer’s apps (agent-desktop ${AGENT_DESKTOP_VERSION}) is not installed yet: “Set it up” in Companion’s window or in Settings → Devices → Machines → Companion (Beta) downloads it.`,
    };
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    return { path: null, version: null, ok: false, why: 'The agent-desktop install record is damaged. Press “Set it up” for Companion (Beta) in Settings to reinstall it.' };
  }

  if (manifest?.version !== AGENT_DESKTOP_VERSION || String(manifest?.sha256 ?? '').toLowerCase() !== expectedHash) {
    return {
      path: null,
      version: null,
      ok: false,
      why: `Installed agent-desktop does not match pinned version ${AGENT_DESKTOP_VERSION}. Press “Set it up” for Companion (Beta) in Settings to reinstall it.`,
    };
  }

  if (!isUsableBinary(exePath, platform)) {
    return {
      path: null,
      version: null,
      ok: false,
      why: `The agent-desktop program is missing from ${dir}. Press “Set it up” for Companion (Beta) in Settings to reinstall it.`,
    };
  }

  return { path: exePath, version: AGENT_DESKTOP_VERSION, ok: true, why: null };
}

// ---------------------------------------------------------------- pure-Node tar.gz extraction

const cstr = (b, s, n) => {
  const z = b.indexOf(0, s);
  return b.toString('utf8', s, z >= s && z < s + n ? z : s + n);
};

function extractTarGzToDir(gz, destDir, platform = process.platform) {
  let tar;
  try {
    tar = zlib.gunzipSync(gz, { maxOutputLength: MAX_EXTRACT_BYTES });
  } catch {
    throw new AgentDesktopError('The downloaded archive is damaged or cut short: nothing was installed.', 502);
  }

  const root = path.resolve(destDir);
  const files = [];
  let off = 0;
  let longName = null;
  let totalBytes = 0;

  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((x) => x === 0)) break;
    const size = parseInt(cstr(h, 124, 12).trim() || '0', 8);
    if (!Number.isFinite(size) || size < 0) throw new AgentDesktopError('The download is not a valid archive.', 502);
    const mode = parseInt(cstr(h, 100, 8).trim() || '755', 8) & 0o777;
    const type = String.fromCharCode(h[156] || 48);
    const prefix = cstr(h, 345, 155);
    const rawName = longName ?? (prefix ? `${prefix}/${cstr(h, 0, 100)}` : cstr(h, 0, 100));
    longName = null;

    const dataAt = off + 512;
    if (dataAt + size > tar.length) throw new AgentDesktopError('The download is cut short.', 502);
    const data = tar.subarray(dataAt, dataAt + size);
    off = dataAt + Math.ceil(size / 512) * 512;

    if (type === 'L') {
      longName = cstr(data, 0, data.length);
      continue;
    }
    if (type === 'x') {
      const m = data.toString('utf8').match(/^\d+ path=(.*)$/m);
      if (m) longName = m[1];
      continue;
    }
    if (type === 'g' || type === '5') continue;
    if (type !== '0' && type !== '\0' && type !== '7') continue;

    const cleaned = rawName.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/\/+$/, '');
    if (!cleaned || cleaned === '.') continue;
    if (cleaned.startsWith('/') || /^[A-Za-z]:/.test(cleaned) || cleaned.includes('\0')) {
      throw new AgentDesktopError(`The archive contains an invalid path: ${rawName}`, 502);
    }
    const segs = cleaned.split('/').filter(Boolean);
    if (segs.some((s) => s === '..')) {
      throw new AgentDesktopError(`The archive path escapes the target folder: ${rawName}`, 502);
    }
    const target = path.resolve(root, ...segs);
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new AgentDesktopError(`The archive path escapes the target folder: ${rawName}`, 502);
    }
    if (files.length + 1 > MAX_EXTRACT_FILES) throw new AgentDesktopError('The archive has too many files.', 502);
    totalBytes += size;
    if (totalBytes > MAX_EXTRACT_BYTES) throw new AgentDesktopError('The unpacked archive is larger than expected.', 502);

    files.push({ rel: segs.join('/'), target, mode: mode & 0o111 ? 0o755 : 0o644, data: Buffer.from(data) });
  }

  fs.mkdirSync(root, { recursive: true });
  for (const f of files) {
    fs.mkdirSync(path.dirname(f.target), { recursive: true });
    fs.writeFileSync(f.target, f.data, { mode: f.mode });
    if (platform !== 'win32') fs.chmodSync(f.target, f.mode);
  }
  return files.map((f) => f.rel);
}

async function downloadArchiveBytes(url, fetchImpl, timeoutMs, onProgress) {
  let r;
  try {
    r = await fetchImpl(url, {
      redirect: 'follow',
      headers: { 'user-agent': 'Kriya-One' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new AgentDesktopError(`Could not reach GitHub to download agent-desktop (${msg}): check your internet connection and try again.`, 502);
  }
  if (!r.ok) {
    throw new AgentDesktopError(`Could not download agent-desktop (HTTP ${r.status}).`, 502);
  }
  const len = Number(r.headers.get('content-length') || 0);
  if (len > MAX_DOWNLOAD_BYTES) {
    throw new AgentDesktopError('The agent-desktop download is larger than expected.', 502);
  }
  if (!r.body) {
    const b = Buffer.from(await r.arrayBuffer());
    if (b.length > MAX_DOWNLOAD_BYTES) throw new AgentDesktopError('The agent-desktop download is larger than expected.', 502);
    onProgress?.(b.length, len || b.length);
    return b;
  }
  const reader = r.body.getReader();
  const chunks = [];
  let loaded = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        loaded += value.byteLength;
        if (loaded > MAX_DOWNLOAD_BYTES) {
          await reader.cancel().catch(() => {});
          throw new AgentDesktopError('The agent-desktop download is larger than expected.', 502);
        }
        chunks.push(value);
        onProgress?.(loaded, len > 0 ? len : null);
      }
    }
  } catch (e) {
    if (e instanceof AgentDesktopError) throw e;
    const msg = e instanceof Error ? e.message : String(e);
    throw new AgentDesktopError(`The agent-desktop download was cut off (${msg}): try again.`, 502);
  }
  const out = Buffer.concat(chunks);
  if (len > 0 && out.length !== len) {
    throw new AgentDesktopError(`The agent-desktop download was cut off (${out.length} of ${len} bytes): try again.`, 502);
  }
  return out;
}

/**
 * Download, SHA-256 verify, and install the pinned agent-desktop 1.4.1 archive into Kriya's data folder.
 * Skips downloading if already installed and verified (unless `force: true`).
 */
export async function installAgentDesktop(opts = {}) {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 5 * 60_000;

  const asset = agentDesktopAsset(platform, arch, env);
  if (!asset) {
    throw new AgentDesktopError(
      `No official agent-desktop ${AGENT_DESKTOP_VERSION} release is published for ${platform}/${arch}.`,
      501,
    );
  }

  const expectedHash = (opts.pins?.[asset.name] ?? asset.sha256).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(expectedHash)) {
    throw new AgentDesktopError(`No valid SHA-256 checksum is pinned for ${asset.name}.`, 501);
  }

  const dir = opts.dir ? path.resolve(opts.dir) : agentDesktopDir(env, platform);
  if (!opts.force) {
    const existing = resolveAgentDesktop({ env, platform, arch, dir, pins: opts.pins });
    if (existing.ok) {
      return { path: existing.path, version: existing.version, dir, alreadyInstalled: true };
    }
  }

  const archive = await downloadArchiveBytes(asset.url, fetchImpl, timeoutMs, opts.onProgress);
  const actualHash = sha256Hex(archive);
  if (actualHash !== expectedHash) {
    throw new AgentDesktopError(
      'The agent-desktop download did not match its expected SHA-256 checksum: nothing was installed.',
      502,
    );
  }

  const parent = path.dirname(dir);
  fs.mkdirSync(parent, { recursive: true });
  const stage = path.join(parent, `.agent-desktop-stage-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  const backup = path.join(parent, `.agent-desktop-old-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  let movedOld = false;
  try {
    extractTarGzToDir(archive, stage, platform);
    const stagedExe = path.join(stage, asset.exe);
    if (!isUsableBinary(stagedExe, platform)) {
      throw new AgentDesktopError(`The downloaded archive did not contain ${asset.exe}.`, 502);
    }
    const manifest = {
      version: AGENT_DESKTOP_VERSION,
      platform,
      arch,
      archive: asset.name,
      sha256: expectedHash,
      installedAt: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(stage, 'install.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o644 });

    if (fs.existsSync(dir)) {
      fs.renameSync(dir, backup);
      movedOld = true;
    }
    fs.renameSync(stage, dir);
    if (movedOld) fs.rmSync(backup, { recursive: true, force: true });
    return { path: path.join(dir, asset.exe), version: AGENT_DESKTOP_VERSION, dir, alreadyInstalled: false };
  } catch (e) {
    fs.rmSync(stage, { recursive: true, force: true });
    if (movedOld && !fs.existsSync(dir) && fs.existsSync(backup)) {
      try {
        fs.renameSync(backup, dir);
      } catch {
        // best effort rollback
      }
    }
    throw e;
  }
}

/**
 * Run a non-prompting probe of the installed agent-desktop binary (`--version` and `permissions`).
 */
const PERMISSION_HELP = {
  darwin: 'Your Mac has not allowed it yet. Turn on “node” in System Settings → Privacy & Security → Accessibility (the steps are below), then press Check again. No restart is needed.',
  linux: 'This desktop does not let other programs read its windows yet. Turn on Settings → Accessibility, then press Check again.',
  other: 'This computer has not allowed it yet. Follow the steps below, then press Check again.',
};

export async function probeAgentDesktop(opts = {}) {
  const resolved = resolveAgentDesktop(opts);
  const at = new Date().toISOString();
  if (!resolved.ok || !resolved.path) {
    return {
      at,
      ok: false,
      binaryOk: false,
      version: null,
      accessibility: 'not_checked',
      screenRecording: 'not_checked',
      summary: resolved.why || 'agent-desktop is not installed.',
      suggestion: null,
    };
  }

  let versionText = null;
  try {
    const { stdout } = await execFileAsync(resolved.path, ['--version'], { timeout: 5000, windowsHide: true });
    versionText = String(stdout ?? '').trim() || resolved.version;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return {
      at,
      ok: false,
      binaryOk: false,
      version: null,
      accessibility: 'not_checked',
      screenRecording: 'not_checked',
      summary: `agent-desktop could not start: ${msg.slice(0, 160)}`,
      suggestion: null,
    };
  }

  let accessibility = 'unknown';
  let screenRecording = 'unknown';
  let suggestion = null;
  try {
    const { stdout } = await execFileAsync(resolved.path, ['permissions'], { timeout: 5000, windowsHide: true });
    const parsed = JSON.parse(String(stdout ?? '{}'));
    const data = parsed?.data ?? {};
    const a11yState = String(data?.accessibility?.state ?? 'unknown').toLowerCase();
    const scrState = String(data?.screen_recording?.state ?? 'unknown').toLowerCase();
    accessibility = ['granted', 'denied', 'unknown'].includes(a11yState) ? a11yState : 'unknown';
    screenRecording = ['granted', 'denied', 'unknown'].includes(scrState) ? scrState : 'unknown';
    // Its own advice is for people at a terminal ("Run agent-desktop permissions --guide …"): Kriya says it in its words.
    if (accessibility === 'denied') suggestion = PERMISSION_HELP[opts.platform ?? process.platform] ?? PERMISSION_HELP.other;
  } catch {
    // Some environments or non-desktop sessions may fail permissions probe; report version + unknown permission.
  }

  const ok = accessibility === 'granted';
  const summary = ok
    ? `Ready: ${versionText} is installed and Accessibility permission is granted.`
    : accessibility === 'denied'
      ? `${versionText} is installed, but Accessibility permission is not granted yet.`
      : `${versionText} is installed; permission status could not be confirmed automatically.`;

  return {
    at,
    ok,
    binaryOk: true,
    version: versionText,
    accessibility,
    screenRecording,
    summary,
    suggestion,
  };
}

// ---------------------------------------------------------------- per-machine desktop.beta flag (read-only helper)

export function desktopBetaFile(env = process.env) {
  const home = env.UPA_HOME ? path.resolve(env.UPA_HOME) : path.join(kriyaDataBase(env), 'agent');
  return path.join(home, '.one', 'hosts', 'desktop-beta.json');
}

export function readDesktopBetaFlags(env = process.env) {
  try {
    const raw = JSON.parse(fs.readFileSync(desktopBetaFile(env), 'utf8'));
    const out = {};
    for (const [k, v] of Object.entries(raw?.flags ?? {})) {
      if (/^(local|[\w.-]{1,64})$/.test(k) && v && typeof v === 'object' && v['desktop.beta'] === true) {
        out[k] = true;
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** True only when the signed-in user explicitly turned "desktop.beta" on for `machineId` in Settings. Default: false. */
export function isDesktopBetaOn(machineId = 'local', env = process.env) {
  return readDesktopBetaFlags(env)[machineId] === true;
}
