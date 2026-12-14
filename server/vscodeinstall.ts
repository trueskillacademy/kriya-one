// NAT-VSC1: VS Code for the canvas on a native install (docs/kriya-one/vscode.md "Where it comes from").
//
// The Docker edition baked code-server into its image (/opt/code-server). A native install ships without it (the
// installers stay small) and fetches it here, the first time VS Code is opened, into Kriya's own folder:
//
//   <KRIYA_VSCODE_HOME = ~/Kriya/vscode>/code-server-<version>-<platform>/   the release, as checked below
//                                       /data/                                code-server's settings, state, extensions
//                                       /.download/                           the archive while it downloads (resumes)
//
// Never under the agent's state/ or .one/ (the native guard always blocks those, NAT-WIN3) and never in a folder the
// guard lets the assistant's commands write: code-server runs as the user, outside the guard (like a desktop VS Code),
// so what it runs must not be something a guarded command could change. Its data folder is blocked to the guard
// (nativeguard.ts alwaysBlockedPaths).
//
// Steps (install()):
//   1. the release archive for this OS and CPU (PINS: version, URL, size, SHA-256), hashed while it streams in; a
//      broken-off download resumes (Range); an archive whose hash isn't the pinned one is deleted, never unpacked;
//   2. unpacked here in Node (extractTarGz: no tar program run), into a staging folder: no absolute or `..` paths, a
//      link only to a place inside the release, a hard link only to a file unpacked before;
//   3. licence check (checkLicences): code-server is MIT (Coder), its VS Code build MIT (Microsoft), every built-in
//      extension and bundled npm package carries an open-source licence once GitHub Copilot's extension and
//      @vscode/copilot-api (GitHub's own terms) are taken out (trim(), as the Docker image did);
//   4. SEC2: bundled npm packages with a known High/Critical CVE (tools/vscode/dep-pins.json) are replaced by the
//      pinned fixed version from the npm registry (sha512 checked); the install stops if an old copy stays;
//   5. Kriya's own extension (tools/vscode/kriya-control) goes in as a built-in extension (again on every start, so a
//      Kriya upgrade brings its new one);
//   6. `<release>/lib/node <release> --version` must answer the pinned version; then the staging folder is renamed
//      into place with a marker (.kriya-install.json). Anything failing leaves nothing half-installed.
//
// KRIYA_VSCODE_DOWNLOAD=0 turns downloading off (an offline or managed machine): VS Code then opens in the user's own
// desktop VS Code when there is one (vscode.ts openDesktopVsCode), as it does on a platform code-server has no build for.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { config } from './config.ts';
import { classifyDownloadError, downloads } from './downloads.ts';
import { kriyaBaseDir } from './runtime.ts';

/** The code-server release Kriya fetches. coder/code-server, MIT. SHA-256s: each archive downloaded and hashed here, and the digest GitHub lists for the asset. */
export const CODE_SERVER_VERSION = '4.150.0';
export type CsPlatform = 'linux-amd64' | 'linux-arm64' | 'macos-arm64' | 'macos-amd64' | 'windows-amd64';
export type Pin = { version: string; platform: CsPlatform; url: string; size: number; sha256: string };
const asset = (platform: CsPlatform, size: number, sha256: string): Pin => ({
  version: CODE_SERVER_VERSION,
  platform,
  url: `https://github.com/coder/code-server/releases/download/v${CODE_SERVER_VERSION}/code-server-${CODE_SERVER_VERSION}-${platform}.tar.gz`,
  size,
  sha256,
});
export const PINS: Record<CsPlatform, Pin> = {
  'linux-amd64': asset('linux-amd64', 221_715_895, 'd3f85e164e984c41c763fe15583a3c12644849fa353f10a04c48e96a5a4ff210'),
  'linux-arm64': asset('linux-arm64', 222_272_606, 'be3c30e6e4269081324c52347035f1cb50a9f2f7ff22ede7fe5a20a9a8894b59'),
  'macos-arm64': asset('macos-arm64', 213_408_771, '5c2c2183b4d4f4e797d8335c5a3b530c1a0e7115aefaa8c8898240249ea792ac'),
  'macos-amd64': asset('macos-amd64', 227_774_585, 'ffd5e99fd5a053b371c9307b1b93de45bfade8bc23d838400c6748af79a5f598'),
  'windows-amd64': asset('windows-amd64', 207_550_980, 'dc56d4d0d4d6cff4af4e838b6f16401ac75c363328ffc87a374f84505e2fb6c4'),
};

/**
 * NAT-MACX64: code-server's macos-amd64 build carries a Node.js built for macOS 13.5 (LC_BUILD_VERSION minos), which
 * does not start on an older Intel Mac (Kriya One's Intel build runs from macOS 12). Darwin 22.6 is macOS 13.5.
 * The reason Settings shows, or null when this Mac (or OS) is not too old for it.
 */
export function macosTooOld(platform: NodeJS.Platform = process.platform, arch: string = process.arch, release: string = os.release()): string | null {
  if (platform !== 'darwin' || arch !== 'x64') return null;
  const [maj = 0, min = 0] = release.split('.').map((x) => Number(x) || 0);
  return maj > 22 || (maj === 22 && min >= 6) ? null : 'VS Code for the canvas needs macOS 13.5 or newer on an Intel Mac (code-server’s build); the rest of Kriya One works on this Mac.';
}

/** This computer's code-server build, or null (no build: Windows on Arm, 32-bit, other OSes, Intel Macs before macOS 13.5). */
export function platformKey(platform: NodeJS.Platform = process.platform, arch: string = process.arch, release: string = os.release()): CsPlatform | null {
  const cpu = arch === 'x64' ? 'amd64' : arch === 'arm64' ? 'arm64' : null;
  if (!cpu) return null;
  if (platform === 'linux') return `linux-${cpu}`;
  if (platform === 'darwin') return macosTooOld(platform, arch, release) ? null : `macos-${cpu}`;
  if (platform === 'win32' && cpu === 'amd64') return 'windows-amd64';
  return null;
}

export class VsInstallError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

// ---------------------------------------------------------------- where

/** Kriya's VS Code folder: KRIYA_VSCODE_HOME, else ~/Kriya/vscode (%USERPROFILE%\Kriya\vscode). */
export function vscodeHome(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const own = env.KRIYA_VSCODE_HOME?.trim();
  if (own) return path.resolve(own);
  return (platform === 'win32' ? path.win32 : path).join(kriyaBaseDir(env, platform), 'vscode');
}
/** code-server's own data (settings, state, extensions) on a native install. */
export const vscodeDataDir = (env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform) =>
  (platform === 'win32' ? path.win32 : path).join(vscodeHome(env, platform), 'data');
export const releaseDir = (pin: Pin, home = vscodeHome()) => path.join(home, `code-server-${pin.version}-${pin.platform}`);
const MARKER = '.kriya-install.json';

/** The release's own Node (code-server's native modules are built for it), or null (the Docker image left it out). */
export function bundledNode(dir: string, platform: NodeJS.Platform = process.platform): string | null {
  const p = path.join(dir, 'lib', platform === 'win32' ? 'node.exe' : 'node');
  return fs.existsSync(p) ? p : null;
}

/** The installed, checked release for this computer, or null. */
export function installedDir(pin: Pin | null = currentPin(), home = vscodeHome()): string | null {
  if (!pin) return null;
  const dir = releaseDir(pin, home);
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, MARKER), 'utf8'));
    if (m?.version !== pin.version || m?.sha256 !== pin.sha256) return null;
    if (!fs.existsSync(path.join(dir, 'out', 'node', 'entry.js'))) return null;
    return dir;
  } catch {
    return null;
  }
}

/**
 * This computer's pin. KRIYA_VSCODE_MIRROR: a mirror of the release folder (a company's, or a test's), in place of
 * https://github.com/coder/code-server/releases/download; the SHA-256 checked is the same.
 */
export const currentPin = (env: NodeJS.ProcessEnv = process.env): Pin | null => {
  const k = platformKey();
  if (!k) return null;
  const mirror = env.KRIYA_VSCODE_MIRROR?.trim().replace(/\/+$/, '');
  return mirror ? { ...PINS[k], url: `${mirror}/v${CODE_SERVER_VERSION}/code-server-${CODE_SERVER_VERSION}-${k}.tar.gz` } : PINS[k];
};
export const downloadsOff = (env: NodeJS.ProcessEnv = process.env) => /^(0|off|false|no)$/i.test(env.KRIYA_VSCODE_DOWNLOAD?.trim() ?? '');

// ---------------------------------------------------------------- state (Settings shows it)

export type InstallState = 'not-installed' | 'downloading' | 'installing' | 'ready' | 'error' | 'unsupported' | 'disabled';
export type InstallStatus = { state: InstallState; version: string; platform: CsPlatform | null; size: number | null; bytes?: number; step?: string; error?: string; dir?: string };

let live: { state: 'downloading' | 'installing' | 'error'; bytes: number; step: string; error?: string } | null = null;
let inflight: Promise<string> | null = null;

export function status(): InstallStatus {
  const pin = currentPin();
  const base = { version: CODE_SERVER_VERSION, platform: pin?.platform ?? null, size: pin?.size ?? null };
  if (!pin) {
    const why = macosTooOld();
    return { ...base, state: 'unsupported', ...(why ? { error: why } : {}) };
  }
  const dir = installedDir(pin);
  if (dir) return { ...base, state: 'ready', dir };
  if (live) return { ...base, state: live.state, bytes: live.bytes, step: live.step, ...(live.error ? { error: live.error } : {}) };
  if (downloadsOff()) return { ...base, state: 'disabled' };
  return { ...base, state: 'not-installed' };
}

/** Tests. */
export function _resetState() {
  live = null;
  inflight = null;
}

export type InstallOpts = {
  pin?: Pin;
  home?: string;
  fetchImpl?: typeof fetch;
  /** The dependency pins (tools/vscode/dep-pins.json) and where their fixed versions come from. */
  depPins?: Record<string, DepPin>;
  registry?: string;
  /** Run `<release>/lib/node <release> --version` (off in tests with a stand-in release). */
  smoke?: boolean;
  stallMs?: number;
};

/** Install the release (once at a time; a second call waits for the first). Resolves to its folder. */
export function install(o: InstallOpts = {}): Promise<string> {
  const pin = o.pin ?? currentPin();
  if (!pin) return Promise.reject(new VsInstallError(`VS Code for the canvas (code-server) has no build for ${process.platform} ${process.arch}`, 404));
  const done = installedDir(pin, o.home);
  if (done) return Promise.resolve(done);
  if (inflight) return inflight;
  live = { state: 'downloading', bytes: 0, step: 'download' };
  downloads.start('vscode', {
    kind: 'vscode',
    name: 'VS Code',
    bytesTotal: pin.size,
    step: `Downloading code-server ${pin.version}…`,
    retryTarget: '/api/vscode/install',
  });
  inflight = run(pin, o).then(
    (dir) => {
      live = null;
      inflight = null;
      downloads.done('vscode');
      return dir;
    },
    (e) => {
      live = { state: 'error', bytes: live?.bytes ?? 0, step: live?.step ?? 'download', error: (e as Error).message };
      inflight = null;
      downloads.fail('vscode', e);
      throw e;
    },
  );
  return inflight;
}

async function run(pin: Pin, o: InstallOpts): Promise<string> {
  const home = o.home ?? vscodeHome();
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const dl = path.join(home, '.download');
  fs.mkdirSync(dl, { recursive: true, mode: 0o700 });
  const archive = path.join(dl, path.basename(new URL(pin.url).pathname));
  await download(pin, archive, o);
  live = { state: 'installing', bytes: pin.size, step: 'unpack' };
  downloads.step('vscode', 'installing', 'Unpacking VS Code…', { bytesDone: pin.size, bytesTotal: pin.size });
  // Leftovers of an install that stopped half-way.
  for (const e of fs.readdirSync(home)) if (e.startsWith('.staging-')) fs.rmSync(path.join(home, e), { recursive: true, force: true });
  const staging = path.join(home, `.staging-${crypto.randomBytes(6).toString('hex')}`);
  try {
    await extractTarGz(archive, staging, { strip: 1 });
    live.step = 'licence';
    downloads.step('vscode', 'installing', 'Checking licences…');
    trim(staging);
    const lic = checkLicences(staging);
    live.step = 'patch';
    downloads.step('vscode', 'installing', 'Applying security fixes…');
    const deps = await patchDeps(staging, o.depPins ?? loadDepPins(), o.fetchImpl ?? fetch, o.registry);
    live.step = 'extension';
    downloads.step('vscode', 'installing', 'Adding Kriya’s extension…');
    addKriyaControl(staging);
    if (o.smoke !== false) {
      live.step = 'check';
      downloads.step('vscode', 'installing', 'Checking VS Code starts…');
      smoke(staging, pin.version);
    }
    fs.writeFileSync(path.join(staging, MARKER), JSON.stringify({ version: pin.version, platform: pin.platform, sha256: pin.sha256, url: pin.url, at: new Date().toISOString(), licences: lic, patched: deps }, null, 2));
    const dest = releaseDir(pin, home);
    fs.rmSync(dest, { recursive: true, force: true });
    fs.renameSync(staging, dest);
    fs.rmSync(archive, { force: true });
    // Older releases of ours go: one copy on disk.
    for (const e of fs.readdirSync(home)) if (/^code-server-\d/.test(e) && path.join(home, e) !== dest) fs.rmSync(path.join(home, e), { recursive: true, force: true });
    console.log(`vscode: code-server ${pin.version} (${pin.platform}) installed in ${dest}`);
    return dest;
  } catch (e) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw e;
  }
}

/** Remove the release (Settings → VS Code → Remove). Its data (settings, extensions) stays. */
export function uninstall(home = vscodeHome()) {
  if (inflight) throw new VsInstallError('VS Code is being installed: wait until it is done', 409);
  for (const e of fs.existsSync(home) ? fs.readdirSync(home) : []) if (/^code-server-\d/.test(e) || e === '.download' || e.startsWith('.staging-')) fs.rmSync(path.join(home, e), { recursive: true, force: true });
  live = null;
}

// ---------------------------------------------------------------- 1. download

async function sha256File(f: string): Promise<string> {
  const h = crypto.createHash('sha256');
  for await (const c of fs.createReadStream(f)) h.update(c as Buffer);
  return h.digest('hex');
}

async function download(pin: Pin, file: string, o: InstallOpts) {
  const fetchImpl = o.fetchImpl ?? fetch;
  const stallMs = o.stallMs ?? 60_000;
  const part = `${file}.part`;
  // A whole archive from an install that stopped after the download (a step failed): checked again, then used.
  if (fs.existsSync(file)) {
    if (fs.statSync(file).size === pin.size && (await sha256File(file)) === pin.sha256) return;
    fs.rmSync(file, { force: true });
  }
  for (let attempt = 1; ; attempt++) {
    let have = 0;
    try {
      have = fs.statSync(part).size;
    } catch {}
    if (have > pin.size) (fs.rmSync(part, { force: true }), (have = 0));
    if (live) live.bytes = have;
    downloads.progress('vscode', have, pin.size, `Downloading code-server ${pin.version}…`);
    try {
      if (have < pin.size) {
        const ac = new AbortController();
        let stall: NodeJS.Timeout | null = null;
        const arm = () => {
          if (stall) clearTimeout(stall);
          stall = setTimeout(() => ac.abort(new VsInstallError(`the download stalled (no data for ${Math.round(stallMs / 1000)} s)`)), stallMs);
          stall.unref?.();
        };
        arm();
        try {
          const r = await fetchImpl(pin.url, { redirect: 'follow', signal: ac.signal, headers: { 'user-agent': 'Kriya-One', ...(have ? { range: `bytes=${have}-` } : {}) } });
          if (have && r.status === 200) have = 0; // Range ignored: from the start
          if (!(r.status === 200 || (have && r.status === 206)) || !r.body) {
            if (r.status === 416) fs.rmSync(part, { force: true });
            throw new VsInstallError(`GitHub answered HTTP ${r.status} for ${pin.url}`);
          }
          const out = fs.createWriteStream(part, { flags: have ? 'a' : 'w', mode: 0o600 });
          try {
            for await (const c of Readable.fromWeb(r.body as import('node:stream/web').ReadableStream)) {
              arm();
              if (!out.write(c)) await new Promise<void>((res) => out.once('drain', () => res()));
              have += (c as Buffer).length;
              if (live) live.bytes = have;
              downloads.progress('vscode', have, pin.size, `Downloading code-server ${pin.version}…`);
              if (have > pin.size) throw new VsInstallError(`the download is larger than the release (${pin.size} bytes)`);
            }
          } finally {
            await new Promise((res) => out.end(res));
          }
        } catch (e) {
          if (ac.signal.aborted && ac.signal.reason instanceof VsInstallError) throw ac.signal.reason;
          throw e;
        } finally {
          if (stall) clearTimeout(stall);
        }
      }
      const size = fs.statSync(part).size;
      if (size !== pin.size) throw new VsInstallError(`got ${size} of ${pin.size} bytes`);
      if ((await sha256File(part)) !== pin.sha256) {
        fs.rmSync(part, { force: true });
        throw Object.assign(new VsInstallError(`the download of code-server ${pin.version} didn’t match its pinned SHA-256 (it may have been changed on the way): nothing was installed`), { final: true });
      }
      fs.renameSync(part, file);
      return;
    } catch (e) {
      const classified = classifyDownloadError(e);
      if (classified.reason === 'tls-proxy' || classified.reason === 'disk-full') {
        throw new VsInstallError(`${classified.title}: ${classified.detail}`);
      }
      if ((e as { final?: boolean }).final || attempt >= 3) throw e instanceof VsInstallError ? e : new VsInstallError(`the download of code-server failed: ${(e as Error).message}`);
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
}

// ---------------------------------------------------------------- 2. unpack

const blockMode = (h: Buffer, s: number, n: number) => parseInt(h.toString('utf8', s, s + n).replace(/\0.*$/s, '').trim() || '0', 8);
const cstr = (b: Buffer, s: number, n: number) => {
  const z = b.indexOf(0, s);
  return b.toString('utf8', s, z >= s && z < s + n ? z : s + n);
};
/** A tar size field: octal, or GNU base-256 for large files. */
const sizeOf = (h: Buffer) => {
  if (h[124]! & 0x80) {
    let n = 0;
    for (let i = 125; i < 136; i++) n = n * 256 + h[i]!;
    return n;
  }
  return blockMode(h, 124, 12);
};

/**
 * Unpack a .tar.gz into `dest` (created; must not exist or be empty), streaming. `strip` leading path parts are dropped
 * (the release's top folder). Refused: absolute paths, `..`, a path through a link out of `dest`, a link whose target is
 * outside `dest`, a hard link to anything but a file unpacked before. Symbolic links are left out on Windows.
 */
export async function extractTarGz(file: string, dest: string, o: { strip?: number; maxBytes?: number; platform?: NodeJS.Platform } = {}) {
  const strip = o.strip ?? 0;
  const maxBytes = o.maxBytes ?? 2 * 1024 * 1024 * 1024;
  const win = (o.platform ?? process.platform) === 'win32';
  fs.mkdirSync(dest, { recursive: true });
  const root = fs.realpathSync(dest);
  const inside = (p: string) => p === root || p.startsWith(root + path.sep);
  const realDirs = new Map<string, boolean>();
  const bad = (why: string, name: string) => new VsInstallError(`the archive is not a plain release (${why}: ${name.slice(0, 200)})`);
  /** The entry's path under root, or null when stripped away entirely. */
  const target = (raw: string): string | null => {
    const name = raw.replace(/\\/g, '/');
    if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) throw bad('absolute path', raw);
    const parts = name.split('/').filter((p) => p && p !== '.');
    if (parts.some((p) => p === '..')) throw bad('“..” in a path', raw);
    const kept = parts.slice(strip);
    if (!kept.length) return null;
    const abs = path.join(root, ...kept);
    if (!inside(abs)) throw bad('outside the folder', raw);
    return abs;
  };
  /** The folder a file goes in: created, and really inside root (no link on the way out). */
  const parentOk = (abs: string) => {
    const dir = path.dirname(abs);
    if (realDirs.get(dir)) return;
    fs.mkdirSync(dir, { recursive: true });
    if (!inside(fs.realpathSync(dir))) throw bad('a path through a link', abs);
    realDirs.set(dir, true);
  };
  const exists = (p: string) => {
    try {
      fs.lstatSync(p);
      return true;
    } catch {
      return false;
    }
  };

  let total = 0;
  let buf: Buffer = Buffer.alloc(0);
  let longName: string | null = null;
  let longLink: string | null = null;
  // The entry being read: its data still to come and where it goes.
  type Cur = { left: number; pad: number; fd: number | null; kind: 'file' | 'meta' | 'skip'; meta: Buffer[]; type: string };
  let cur: Cur | null = null as Cur | null;
  const files = new Set<string>();

  const finishMeta = (type: string, data: Buffer) => {
    if (type === 'L') longName = cstr(data, 0, data.length);
    else if (type === 'K') longLink = cstr(data, 0, data.length);
    else if (type === 'x') {
      const txt = data.toString('utf8');
      const p = txt.match(/^\d+ path=(.*)$/m);
      const l = txt.match(/^\d+ linkpath=(.*)$/m);
      if (p) longName = p[1]!;
      if (l) longLink = l[1]!;
    }
  };

  const header = (h: Buffer): boolean => {
    if (h.every((x) => x === 0)) return false;
    const size = sizeOf(h);
    if (!Number.isFinite(size) || size < 0) throw bad('a broken header', '');
    const type = String.fromCharCode(h[156] || 48);
    const prefix = cstr(h, 345, 155);
    const name = longName ?? (prefix && h.toString('latin1', 257, 262) === 'ustar' ? `${prefix}/${cstr(h, 0, 100)}` : cstr(h, 0, 100));
    const link = longLink ?? cstr(h, 157, 100);
    const pad = (512 - (size % 512)) % 512;
    if (type === 'L' || type === 'K' || type === 'x' || type === 'g') {
      cur = { left: size, pad, fd: null, kind: type === 'g' ? 'skip' : 'meta', meta: [], type };
      return true;
    }
    longName = null;
    longLink = null;
    const abs = target(name);
    const mode = blockMode(h, 100, 8) & 0o777;
    if (abs === null) {
      cur = { left: size, pad, fd: null, kind: 'skip', meta: [], type };
      return true;
    }
    if (type === '5') {
      parentOk(path.join(abs, 'x'));
      cur = { left: size, pad, fd: null, kind: 'skip', meta: [], type };
      return true;
    }
    if (type === '0' || type === '\0' || type === '7') {
      parentOk(abs);
      if (exists(abs) && fs.lstatSync(abs).isSymbolicLink()) throw bad('a file over a link', name);
      const fd = fs.openSync(abs, 'w', win ? undefined : mode || 0o644);
      if (!win) fs.fchmodSync(fd, mode || 0o644);
      files.add(abs);
      cur = { left: size, pad, fd, kind: 'file', meta: [], type };
      if (size === 0) (fs.closeSync(fd), (cur.fd = null));
      return true;
    }
    if (type === '2') {
      if (path.isAbsolute(link) || /^[a-zA-Z]:/.test(link)) throw bad('a link to an absolute path', name);
      if (!inside(path.resolve(path.dirname(abs), link))) throw bad('a link out of the folder', name);
      if (!win) {
        parentOk(abs);
        if (exists(abs)) throw bad('a link over an existing entry', name);
        fs.symlinkSync(link, abs);
      }
      cur = { left: size, pad, fd: null, kind: 'skip', meta: [], type };
      return true;
    }
    if (type === '1') {
      const from = target(link);
      if (!from || !files.has(from)) throw bad('a hard link to something not unpacked before', name);
      parentOk(abs);
      if (exists(abs)) fs.rmSync(abs, { force: true });
      fs.copyFileSync(from, abs);
      cur = { left: size, pad, fd: null, kind: 'skip', meta: [], type };
      return true;
    }
    // Devices, fifos and the rest: not in a release.
    throw bad(`entry type ${JSON.stringify(type)}`, name);
  };

  let ended = false;
  const gunzip = fs.createReadStream(file).pipe(zlib.createGunzip());
  try {
    for await (const chunk of gunzip) {
      total += (chunk as Buffer).length;
      if (total > maxBytes) throw new VsInstallError('the archive unpacks to more than it should');
      buf = buf.length ? Buffer.concat([buf, chunk as Buffer]) : (chunk as Buffer);
      let off = 0;
      for (;;) {
        if (ended) break;
        if (cur) {
          const c: Cur = cur;
          if (c.left > 0) {
            const n = Math.min(c.left, buf.length - off);
            if (n <= 0) break;
            const slice = buf.subarray(off, off + n);
            if (c.kind === 'file' && c.fd !== null) fs.writeSync(c.fd, slice);
            else if (c.kind === 'meta') c.meta.push(Buffer.from(slice));
            c.left -= n;
            off += n;
            if (c.left > 0) break;
          }
          if (c.fd !== null) (fs.closeSync(c.fd), (c.fd = null));
          if (c.kind === 'meta') finishMeta(c.type, Buffer.concat(c.meta));
          if (c.pad > 0) {
            const n = Math.min(c.pad, buf.length - off);
            c.pad -= n;
            off += n;
            if (c.pad > 0) break;
          }
          cur = null;
          continue;
        }
        if (buf.length - off < 512) break;
        const more = header(buf.subarray(off, off + 512));
        off += 512;
        if (!more) ended = true;
      }
      buf = off >= buf.length ? Buffer.alloc(0) : Buffer.from(buf.subarray(off));
      if (ended) break;
    }
  } finally {
    const c = cur as { fd: number | null } | null;
    if (c?.fd != null) fs.closeSync(c.fd);
    gunzip.destroy();
  }
  if (cur) throw new VsInstallError('the archive is cut short');
  return { files: files.size };
}

// ---------------------------------------------------------------- 3. what stays out, and the licences

/** Parts of the release Kriya leaves out (as the Docker image did): GitHub Copilot, its API package (GitHub's own terms) and agent runtime (trim()), the Mermaid preview. */
export const TRIM = ['lib/vscode/extensions/copilot', 'lib/vscode/extensions/mermaid-markdown-features', 'lib/vscode/node_modules/@vscode/copilot-api'];

export function trim(dir: string) {
  for (const p of TRIM) fs.rmSync(path.join(dir, ...p.split('/')), { recursive: true, force: true });
  // The Copilot agent runtime's platform binaries (@microsoft/copilot-sdk-<os>-<cpu>, about 220 MB; @github/… in older
  // releases): an AI service of its own that Kriya doesn't use. Its small JS front (copilot-sdk) stays.
  for (const scope of ['@github', '@microsoft']) {
    const d = path.join(dir, 'lib', 'vscode', 'node_modules', scope);
    if (fs.existsSync(d)) for (const e of fs.readdirSync(d)) if (/^copilot-sdk-/.test(e) || (scope === '@github' && e.startsWith('copilot'))) fs.rmSync(path.join(d, e), { recursive: true, force: true });
  }
}

/** Licence words that are not an open-source licence. */
const NOT_OPEN = /^(SEE LICEN[SC]E|UNLICENSED$|proprietary|commercial)/i;

export type Licences = { codeServer: string; vscode: string; packages: number; extensions: number; licences: Record<string, number> };

/**
 * The release's licences, or an error: code-server's own MIT licence (Coder Technologies), VS Code's MIT one (the
 * built-in extensions' and the editor's: Microsoft), and every bundled npm package and built-in extension with an open
 * licence (none "SEE LICENSE IN …", UNLICENSED or proprietary after trim()).
 */
export function checkLicences(dir: string): Licences {
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  if (pkg.name !== 'code-server' || pkg.license !== 'MIT') throw new VsInstallError(`licence check: the release's package.json says ${pkg.name} / ${pkg.license}, not code-server / MIT`);
  const lic = fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8');
  if (!/^\s*(The )?MIT License/.test(lic) || !/Coder Technologies/.test(lic)) throw new VsInstallError("licence check: code-server's LICENSE is not Coder's MIT licence");
  const counts: Record<string, number> = {};
  const bad: string[] = [];
  let packages = 0;
  let extensions = 0;
  let vscode = '';
  const note = (l: string, where: string) => {
    counts[l] = (counts[l] ?? 0) + 1;
    if (NOT_OPEN.test(l)) bad.push(`${where} (${l})`);
  };
  const licOf = (p: Record<string, unknown>) => {
    const l = p.license ?? p.licenses;
    if (typeof l === 'string') return l;
    if (Array.isArray(l)) return l.map((x) => (typeof x === 'string' ? x : (x as { type?: string })?.type ?? '?')).join(' OR ');
    if (l && typeof l === 'object') return String((l as { type?: string }).type ?? '?');
    return '(none)';
  };
  const ext = path.join(dir, 'lib', 'vscode', 'extensions');
  for (const e of fs.existsSync(ext) ? fs.readdirSync(ext, { withFileTypes: true }) : []) {
    if (!e.isDirectory()) continue;
    try {
      const p = JSON.parse(fs.readFileSync(path.join(ext, e.name, 'package.json'), 'utf8'));
      extensions++;
      note(licOf(p), `extension ${e.name}`);
      if (e.name === 'git' && typeof p.license === 'string') vscode = p.license;
    } catch {}
  }
  const walk = (d: string, depth: number) => {
    if (depth > 12) return;
    let ents: fs.Dirent[];
    try {
      ents = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      if (!e.isDirectory() || e.isSymbolicLink()) continue;
      const p = path.join(d, e.name);
      if (e.name === 'extensions' && d === path.join(dir, 'lib', 'vscode')) continue;
      const parent = path.basename(d);
      if (parent === 'node_modules' || (parent.startsWith('@') && path.basename(path.dirname(d)) === 'node_modules')) {
        try {
          const j = JSON.parse(fs.readFileSync(path.join(p, 'package.json'), 'utf8'));
          if (j.name && j.version) (packages++, note(licOf(j), `${j.name}@${j.version}`));
        } catch {}
      }
      walk(p, depth + 1);
    }
  };
  walk(dir, 0);
  if (vscode && vscode !== 'MIT') bad.push(`VS Code's built-in extensions (${vscode})`);
  if (bad.length) throw new VsInstallError(`licence check: not open source: ${bad.slice(0, 5).join(', ')}${bad.length > 5 ? ` and ${bad.length - 5} more` : ''}`);
  return { codeServer: 'MIT', vscode: vscode || 'MIT', packages, extensions, licences: counts };
}

// ---------------------------------------------------------------- 4. SEC2: bundled packages with a known CVE

export type DepPin = { min: string; version: string; sha512: string; why: string; major?: string };
export const loadDepPins = (): Record<string, DepPin> => JSON.parse(fs.readFileSync(path.join(config.appRoot, 'tools', 'vscode', 'dep-pins.json'), 'utf8'));

const ver = (v: string) => String(v).split(/[-+]/)[0]!.split('.').map((n) => Number.parseInt(n, 10) || 0);
export function below(v: string, min: string) {
  const a = ver(v);
  const b = ver(min);
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  return false;
}

/** Every bundled copy of a pinned package: [{name, version, dir}]. */
export function depCopies(dir: string, names: string[]) {
  const want = new Set(names);
  const out: { name: string; version: string; dir: string }[] = [];
  const walk = (d: string) => {
    let ents: fs.Dirent[];
    try {
      ents = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      if (!e.isDirectory() || e.isSymbolicLink()) continue;
      const p = path.join(d, e.name);
      const base = path.basename(d);
      if (base === 'node_modules' || (base.startsWith('@') && path.basename(path.dirname(d)) === 'node_modules')) {
        const name = base.startsWith('@') ? `${base}/${e.name}` : e.name;
        if (want.has(name)) {
          try {
            const j = JSON.parse(fs.readFileSync(path.join(p, 'package.json'), 'utf8'));
            if (j.name === name) out.push({ name, version: j.version, dir: p });
          } catch {}
        }
      }
      walk(p);
    }
  };
  walk(dir);
  return out;
}

/** Replace every bundled copy below its pin's minimum by the pinned version (sha512 checked), then check none is left. */
export async function patchDeps(dir: string, pins: Record<string, DepPin>, fetchImpl: typeof fetch = fetch, registry = 'https://registry.npmjs.org') {
  const done: string[] = [];
  const fresh = new Map<string, string>();
  const tmpRoot = path.join(dir, '..', `.deps-${crypto.randomBytes(4).toString('hex')}`);
  try {
    for (const c of depCopies(dir, Object.keys(pins))) {
      const pin = pins[c.name]!;
      if (!below(c.version, pin.min)) continue;
      if (ver(c.version)[0] !== ver(pin.version)[0] && !pin.major) throw new VsInstallError(`${c.name} ${c.version}: not the major version of its pin (${pin.version})`);
      if (!fresh.has(c.name)) {
        const url = `${registry}/${c.name}/-/${path.basename(c.name)}-${pin.version}.tgz`;
        const r = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(120_000) });
        if (!r.ok) throw new VsInstallError(`${url}: HTTP ${r.status}`);
        const b = Buffer.from(await r.arrayBuffer());
        if (crypto.createHash('sha512').update(b).digest('hex') !== pin.sha512) throw new VsInstallError(`${c.name} ${pin.version} from the npm registry didn’t match its pinned sha512`);
        const at = path.join(tmpRoot, c.name.replace('/', '__'));
        fs.mkdirSync(at, { recursive: true });
        fs.writeFileSync(path.join(at, 'p.tgz'), b);
        await extractTarGz(path.join(at, 'p.tgz'), path.join(at, 'x'), { strip: 1 });
        const j = JSON.parse(fs.readFileSync(path.join(at, 'x', 'package.json'), 'utf8'));
        if (j.name !== c.name || j.version !== pin.version) throw new VsInstallError(`${url} holds ${j.name}@${j.version}`);
        fresh.set(c.name, path.join(at, 'x'));
      }
      // The package's own files go; its nested node_modules (private dependencies) stays.
      for (const e of fs.readdirSync(c.dir)) if (e !== 'node_modules') fs.rmSync(path.join(c.dir, e), { recursive: true, force: true });
      fs.cpSync(fresh.get(c.name)!, c.dir, { recursive: true });
      done.push(`${c.name} ${c.version} → ${pin.version} (${path.relative(dir, c.dir).split(path.sep).join('/')})`);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
  const left = depCopies(dir, Object.keys(pins)).filter((c) => below(c.version, pins[c.name]!.min));
  if (left.length) throw new VsInstallError(`still vulnerable: ${left.map((c) => `${c.name} ${c.version}`).join(', ')}`);
  return done;
}

// ---------------------------------------------------------------- 5. Kriya's extension, 6. the check

/** Kriya's own extension (code_open / code_diff / code_run / code_state) as a built-in one of the release. */
export function addKriyaControl(dir: string, from = path.join(config.appRoot, 'tools', 'vscode', 'kriya-control')) {
  const to = path.join(dir, 'lib', 'vscode', 'extensions', 'kriya-control');
  fs.rmSync(to, { recursive: true, force: true });
  fs.cpSync(from, to, { recursive: true });
}

/** The extension is this Kriya's (again on every start: an upgraded Kriya brings its new one). */
export function refreshKriyaControl(dir: string, from = path.join(config.appRoot, 'tools', 'vscode', 'kriya-control')) {
  const to = path.join(dir, 'lib', 'vscode', 'extensions', 'kriya-control');
  const same = (f: string) => {
    try {
      return fs.readFileSync(path.join(to, f)).equals(fs.readFileSync(path.join(from, f)));
    } catch {
      return false;
    }
  };
  if (!same('extension.js') || !same('package.json')) addKriyaControl(dir, from);
}

function smoke(dir: string, version: string) {
  const node = bundledNode(dir);
  if (!node) throw new VsInstallError('the release has no Node of its own (lib/node)');
  const r = spawnSync(node, [dir, '--version'], { encoding: 'utf8', timeout: 60_000, windowsHide: true, env: { ...process.env, HOME: path.join(dir, '..', '.check-home'), USERPROFILE: path.join(dir, '..', '.check-home') } });
  fs.rmSync(path.join(dir, '..', '.check-home'), { recursive: true, force: true });
  // It may say something first ("Wrote default config file …"): the version line is `<version> <commit> …`.
  if (r.status !== 0 || !String(r.stdout).split(/\r?\n/).some((l) => l.startsWith(`${version} `))) throw new VsInstallError(`code-server didn’t start (--version: ${String(r.stdout || r.stderr || r.error?.message).trim().slice(0, 200)})`);
}
