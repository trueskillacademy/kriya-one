import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { classifyDownloadError, downloads } from './downloads.ts';
import { downloadToolBytes, prependPath, sha256, ToolInstallError, writeAtomic } from './managedtools.ts';
import { splitUser } from './publishfirebase.ts';
import { isNative, kriyaBinDir, kriyaToolsDir } from './runtime.ts';
import { extractTarGz } from './vscodeinstall.ts';

// Settings → Sign-ins → Google Cloud CLI: gcloud, installed on demand (docs/kriya-one/GOOGLE-CLOUD.md).
//
//   archive   Google's own versioned release for this OS and CPU, pinned here by size and SHA-256. Anything else is never
//             unpacked. The Linux and Windows archives hold Google's Python; the Mac ones don't, so a Mac also gets the
//             standalone CPython Kriya already pins (progtools-pins.json, PSF-2.0). Nothing of the system's is used.
//   unpack    in Node, into a staging folder beside the final one; it must answer `gcloud version` there; then it is
//             renamed into place. When any step fails the staging folder goes and an older install stays as it was.
//   place     ~/Kriya/tools/gcloud, and a small starter ~/Kriya/bin/gcloud (gcloud.cmd): the folder that is on the
//             PATH of the assistant and its workers (prependPath now, safeenv.ts sessionPath after a restart).
//   starter   it gives gcloud a throwaway config folder, never ~/.config/gcloud and never Kriya's sign-in: on the PATH
//             gcloud is not signed in. Signed-in commands go through gcloudaccount.ts, with an approval for changes.

const execFileP = promisify(execFile);

export const GCLOUD_VERSION = '596.0.2';
export type GcloudPin = { name: string; size: number; sha256: string };
/** https://dl.google.com/dl/cloudsdk/channels/rapid/downloads/ (the windows-x86_64 one is the "bundled-python" archive). */
export const GCLOUD_PINS: Record<string, GcloudPin> = {
  'linux-x64': { name: 'google-cloud-cli-596.0.2-linux-x86_64.tar.gz', size: 87918599, sha256: 'afa23b16c3c9fafd20eaab4b538d945584d8d5696adcd4a4183f0cc878ca974b' },
  'linux-arm64': { name: 'google-cloud-cli-596.0.2-linux-arm.tar.gz', size: 85680606, sha256: '30a6304684631dde78e612c28a341bb96428b88a119f988f026e5ed8c4212868' },
  'darwin-arm64': { name: 'google-cloud-cli-596.0.2-darwin-arm.tar.gz', size: 55621367, sha256: 'eed9504e0197f6cd0c49269ddd6118a2dbc0318dcea1aa7596aa108194034be0' },
  'darwin-x64': { name: 'google-cloud-cli-596.0.2-darwin-x86_64.tar.gz', size: 55715459, sha256: '0c09479e1eb3b3ca53ec423d8c2e7f03ee92bee34b5a068f82dcce2f4d7c2cc4' },
  'win32-x64': { name: 'google-cloud-cli-596.0.2-windows-x86_64.zip', size: 107483406, sha256: '5be7c23d6554e82eb2544e19760243b1805edfcadbbd878bda958c0a571b1e1c' },
};
const releases = () => (process.env.KRIYA_GCLOUD_RELEASE_URL || 'https://dl.google.com/dl/cloudsdk/channels/rapid/downloads').replace(/\/+$/, '');
const MAX_UNPACKED = 1536 * 1024 * 1024;
const MARKER = '.kriya-install.json';
const DL = 'tool:gcloud';

/** The standalone CPython for a Mac: the pin Kriya's own Python has. */
export function macPythonPin(key: string): (GcloudPin & { url: string }) | null {
  const p = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'progtools-pins.json'), 'utf8')).python;
  const a = p.assets[key];
  return a ? { name: a.name, size: a.sizeBytes, sha256: a.sha256, url: `${p.releaseBase}/${p.releaseTag}/${encodeURIComponent(a.name)}` } : null;
}

// ---------------------------------------------------------------- where

const pmOf = (platform: NodeJS.Platform) => (platform === 'win32' ? path.win32 : path);
export const gcloudDir = (env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform) => pmOf(platform).join(kriyaToolsDir(env, platform), 'gcloud');
export const gcloudStarter = (env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform) =>
  pmOf(platform).join(kriyaBinDir(env, platform), platform === 'win32' ? 'gcloud.cmd' : 'gcloud');

/** Kriya installs it itself only in Kriya Native, as with Firebase's tools; never where the sessions run as another user. */
export function canInstallGcloud(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, arch: string = process.arch): boolean {
  return !!GCLOUD_PINS[`${platform}-${arch}`] && !splitUser() && isNative(env);
}

export function installedVersion(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(gcloudDir(env, platform), MARKER), 'utf8')).version;
    return typeof v === 'string' && fs.existsSync(gcloudStarter(env, platform)) ? v : null;
  } catch {
    return null;
  }
}

/** Settings that hold for every gcloud Kriya starts: no usage reports, no update or survey prompts, no log files. */
export const QUIET_ENV: Record<string, string> = {
  CLOUDSDK_CORE_DISABLE_USAGE_REPORTING: 'true',
  CLOUDSDK_COMPONENT_MANAGER_DISABLE_UPDATE_CHECK: 'true',
  CLOUDSDK_SURVEY_DISABLE_PROMPTS: 'true',
  CLOUDSDK_CORE_DISABLE_FILE_LOGGING: 'true',
  CLOUDSDK_CORE_CHECK_GCE_METADATA: 'false', // on a Google VM: not the VM's own account
  PYTHONDONTWRITEBYTECODE: '1',
};

/** gcloud without its shell or cmd starter: its Python runs lib/gcloud.py, so no argument passes through a shell. */
export function gcloudArgv(args: string[], dir = gcloudDir(), platform: NodeJS.Platform = process.platform): { file: string; args: string[]; env: Record<string, string> } {
  const pm = pmOf(platform);
  const python =
    platform === 'win32' ? pm.join(dir, 'platform', 'bundledpython', 'python.exe') : platform === 'darwin' ? pm.join(dir, 'kriya-python', 'bin', 'python3') : pm.join(dir, 'platform', 'bundledpythonunix', 'bin', 'python3');
  return { file: python, args: [pm.join(dir, 'lib', 'gcloud.py'), ...args], env: { ...QUIET_ENV, CLOUDSDK_ROOT_DIR: dir, CLOUDSDK_PYTHON: python, PYTHONUNBUFFERED: '1' } };
}

// ---------------------------------------------------------------- the starter on the PATH

const SIGN_IN_HINT = 'Kriya: sign in to Google Cloud in Settings, Sign-ins, Google Cloud CLI. Signed-in commands run with the gcloud_run tool, and changes wait for an approval.';
const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export function starterText(dir: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    const d = dir.replace(/%/g, '%%');
    return [
      '@echo off',
      'rem Written by Kriya One with its own Google Cloud CLI. Settings, Google Cloud CLI, Remove takes it away.',
      'setlocal DisableDelayedExpansion',
      'if /i "%~1"=="init" goto signin',
      'if /i "%~1 %~2"=="auth login" goto signin',
      'if /i "%~1 %~2"=="auth application-default" goto signin',
      'if /i "%~1 %~2"=="auth activate-service-account" goto signin',
      'set "CLOUDSDK_CONFIG=%TEMP%\\kriya-gcloud"',
      'if not exist "%CLOUDSDK_CONFIG%" mkdir "%CLOUDSDK_CONFIG%"',
      ...Object.entries(QUIET_ENV).map(([k, v]) => `set "${k}=${v}"`),
      `call "${d}\\bin\\gcloud.cmd" %*`,
      'exit /b %ERRORLEVEL%',
      ':signin',
      `echo ${SIGN_IN_HINT} 1>&2`,
      'exit /b 1',
      '',
    ].join('\r\n');
  }
  return [
    '#!/bin/sh',
    '# Written by Kriya One with its own Google Cloud CLI. Settings, Google Cloud CLI, Remove takes it away.',
    'case "${1-} ${2-}" in',
    `  init\\ *|"auth login"|"auth application-default"|"auth activate-service-account") echo ${shq(SIGN_IN_HINT)} >&2; exit 1 ;;`,
    'esac',
    '# A throwaway config folder of this user: not ~/.config/gcloud, and not the sign-in Kriya keeps.',
    'd="${TMPDIR:-/tmp}/kriya-gcloud-$(id -u)"',
    'mkdir -m 700 "$d" 2>/dev/null',
    'if [ -L "$d" ] || [ ! -d "$d" ] || [ ! -O "$d" ]; then echo "Kriya: $d is not a folder of yours, so gcloud was not started" >&2; exit 1; fi',
    'chmod 700 "$d"',
    'export CLOUDSDK_CONFIG="$d"',
    ...Object.entries(QUIET_ENV).map(([k, v]) => `export ${k}=${v}`),
    ...(platform === 'darwin' ? [`export CLOUDSDK_PYTHON=${shq(path.join(dir, 'kriya-python', 'bin', 'python3'))}`] : ['unset CLOUDSDK_PYTHON']),
    `exec ${shq(path.join(dir, 'bin', 'gcloud'))} "$@"`,
    '',
  ].join('\n');
}

function writeStarter(env: NodeJS.ProcessEnv, platform: NodeJS.Platform) {
  const file = gcloudStarter(env, platform);
  writeAtomic(file, Buffer.from(starterText(gcloudDir(env, platform), platform)), 0o755);
  // Git Bash finds no .cmd by its bare name.
  if (platform === 'win32') writeAtomic(path.join(path.dirname(file), 'gcloud'), Buffer.from('#!/bin/sh\nexec "$(dirname "$0")/gcloud.cmd" "$@"\n'), 0o755);
}

// ---------------------------------------------------------------- unpacking the Windows archive

/**
 * Unpack a zip into `dest` without its first `strip` path parts. Every name is checked before the first file is written:
 * no absolute path, drive, `..`, stream (`a:b`), link, or two names for one file. One entry at a time, off the main
 * thread, so the server goes on answering.
 */
export async function unzipTo(zip: Buffer, dest: string, o: { strip?: number; maxBytes?: number } = {}): Promise<number> {
  const bad = (why: string, name = '') => new ToolInstallError(`The download isn’t a plain release (${why}${name ? `: ${name.slice(0, 200)}` : ''}): nothing was installed`);
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65_535); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw bad('no list of files, it may be cut short');
  const root = path.resolve(dest);
  const count = zip.readUInt16LE(end + 10);
  let p = zip.readUInt32LE(end + 16);
  let total = 0;
  const seen = new Set<string>();
  const entries: { target: string; method: number; start: number; csize: number; usize: number; crc: number }[] = [];
  for (let n = 0; n < count; n++) {
    if (p + 46 > zip.length || zip.readUInt32LE(p) !== 0x02014b50) throw bad('a broken list of files');
    const nlen = zip.readUInt16LE(p + 28);
    const raw = zip.toString('utf8', p + 46, p + 46 + nlen);
    const method = zip.readUInt16LE(p + 10);
    const crc = zip.readUInt32LE(p + 16);
    const csize = zip.readUInt32LE(p + 20);
    const usize = zip.readUInt32LE(p + 24);
    const mode = zip.readUInt32LE(p + 38) >>> 16;
    const local = zip.readUInt32LE(p + 42);
    p += 46 + nlen + zip.readUInt16LE(p + 30) + zip.readUInt16LE(p + 32);
    const name = raw.replace(/\\/g, '/');
    if (name.startsWith('/') || /[:\0]/.test(name)) throw bad('an absolute path', raw);
    const parts = name.split('/').filter((s) => s && s !== '.');
    if (parts.includes('..')) throw bad('“..” in a path', raw);
    // No link is ever made from a zip. Google's has six, to documents and test files of parts gcloud doesn't load.
    if ((mode & 0o170000) === 0o120000) continue;
    const kept = parts.slice(o.strip ?? 0);
    if (!kept.length || name.endsWith('/')) continue;
    const target = path.join(root, ...kept);
    if (!target.startsWith(root + path.sep)) throw bad('outside the folder', raw);
    if (seen.has(target.toLowerCase())) throw bad('a file twice', raw);
    seen.add(target.toLowerCase());
    total += usize;
    if (total > (o.maxBytes ?? MAX_UNPACKED)) throw bad('it unpacks to more than it should');
    if (method !== 0 && method !== 8) throw bad('a compression Kriya can’t read', raw);
    if (local + 30 > zip.length || zip.readUInt32LE(local) !== 0x04034b50) throw bad('a broken entry', raw);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    if (start + csize > zip.length) throw bad('cut short', raw);
    entries.push({ target, method, start, csize, usize, crc });
  }
  const inflate = promisify(zlib.inflateRaw) as (b: Buffer, o: zlib.ZlibOptions) => Promise<Buffer>;
  const dirs = new Set<string>();
  await fs.promises.mkdir(root, { recursive: true });
  for (const e of entries) {
    const packed = zip.subarray(e.start, e.start + e.csize);
    const data = e.method === 0 ? packed : await inflate(packed, { maxOutputLength: Math.max(1, e.usize) });
    if (data.length !== e.usize || zlib.crc32(data) !== e.crc) throw bad('a damaged file', path.basename(e.target));
    const dir = path.dirname(e.target);
    if (!dirs.has(dir)) {
      await fs.promises.mkdir(dir, { recursive: true });
      dirs.add(dir);
    }
    await fs.promises.writeFile(e.target, data, { flag: 'wx' });
  }
  return entries.length;
}

// ---------------------------------------------------------------- install, remove

export type GcloudInstallOpts = {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  arch?: string;
  version?: string;
  pin?: GcloudPin;
  pythonPin?: GcloudPin & { url: string };
  fetchImpl?: typeof fetch;
  /** Run `gcloud version` before it goes in place (off in tests that use a stand-in archive of another OS). */
  check?: boolean;
};

let installing: Promise<string> | null = null;
let installError = '';

export type GcloudInstallView = { state: 'unsupported' | 'not-installed' | 'installing' | 'ready' | 'error'; version: string | null; latest: string; size: number | null; error: string | null };
export function installView(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, arch: string = process.arch): GcloudInstallView {
  const key = `${platform}-${arch}`;
  const pin = GCLOUD_PINS[key];
  const version = installedVersion(env, platform);
  const size = pin ? pin.size + (platform === 'darwin' ? (macPythonPin(key)?.size ?? 0) : 0) : null;
  const state = installing ? 'installing' : installError ? 'error' : version ? 'ready' : canInstallGcloud(env, platform, arch) ? 'not-installed' : 'unsupported';
  return { state, version, latest: GCLOUD_VERSION, size, error: installing ? null : installError || null };
}

/** Download, check, unpack and put the pinned gcloud in place. Once at a time: a second call waits for the first. */
export function installGcloud(o: GcloudInstallOpts = {}): Promise<string> {
  installing ??= (async () => {
    installError = '';
    try {
      return await run(o);
    } catch (e) {
      const c = classifyDownloadError(e);
      const err =
        c.reason === 'disk-full'
          ? new ToolInstallError('There is not enough free disk space for the Google Cloud CLI (it needs about 1 GB while it installs): nothing was changed', 507)
          : e instanceof ToolInstallError
            ? e
            : new ToolInstallError(`The Google Cloud CLI couldn’t be installed: ${(e as Error).message}`);
      installError = err.message;
      downloads.fail(DL, err);
      throw err;
    }
  })().finally(() => (installing = null));
  return installing;
}

async function fetchPinned(url: string, label: string, pin: GcloudPin, before: number, total: number, fetchImpl: typeof fetch): Promise<Buffer> {
  let b: Buffer;
  try {
    b = await downloadToolBytes(url, label, fetchImpl, 30 * 60_000, (n) => downloads.progress(DL, before + n, total, `Downloading ${label}…`), pin.size);
  } catch (e) {
    throw e instanceof ToolInstallError ? e : new ToolInstallError(`The ${label} download stopped half-way (${(e as Error).message}): nothing was installed. Try again.`);
  }
  if (b.length !== pin.size) throw new ToolInstallError(`The ${label} download was cut short (${b.length} of ${pin.size} bytes): nothing was installed. Try again.`);
  if (sha256(b) !== pin.sha256) throw new ToolInstallError(`The ${label} download didn’t match its checksum (it may have been changed on the way): nothing was installed`);
  return b;
}

const LEFTOVER = /^\.gcloud-(staging|old)-[0-9a-f]+$/;
const rm = (p: string) => fs.promises.rm(p, { recursive: true, force: true, maxRetries: 3 });

/** What an install that was stopped half-way left. An old copy goes back in place when the new one never got there. */
async function sweep(tools: string, dest: string) {
  const left = fs.existsSync(tools) ? fs.readdirSync(tools).filter((n) => LEFTOVER.test(n)) : [];
  const old = left.find((n) => n.startsWith('.gcloud-old-'));
  if (old && !fs.existsSync(dest)) fs.renameSync(path.join(tools, old), dest);
  for (const n of left) await rm(path.join(tools, n));
}

async function run(o: GcloudInstallOpts): Promise<string> {
  const env = o.env ?? process.env;
  const platform = o.platform ?? process.platform;
  const key = `${platform}-${o.arch ?? process.arch}`;
  const version = o.version ?? GCLOUD_VERSION;
  const fetchImpl = o.fetchImpl ?? fetch;
  const pin = o.pin ?? GCLOUD_PINS[key];
  if (!pin) throw new ToolInstallError(`Google has no Cloud CLI that Kriya can install for this computer (${key})`, 501);
  const py = platform === 'darwin' ? (o.pythonPin ?? macPythonPin(key)) : null;
  if (platform === 'darwin' && !py) throw new ToolInstallError(`No Python is pinned for ${key}: Kriya won’t install the Google Cloud CLI`, 501);
  const total = pin.size + (py?.size ?? 0);
  downloads.start(DL, { kind: 'tool', name: 'Google Cloud CLI', bytesTotal: total, step: `Downloading Google Cloud CLI ${version}…`, retryTarget: '/api/one/accounts/gcloud/install' });

  const dest = gcloudDir(env, platform);
  const tools = path.dirname(dest);
  fs.mkdirSync(tools, { recursive: true });
  await sweep(tools, dest);
  const tag = crypto.randomBytes(6).toString('hex');
  const staging = path.join(tools, `.gcloud-staging-${tag}`);
  const unpack = async (b: Buffer, name: string, to: string) => {
    if (name.endsWith('.zip')) return void (await unzipTo(b, to, { strip: 1 }));
    const file = path.join(staging, `.${name}`);
    await fs.promises.writeFile(file, b, { mode: 0o600 });
    try {
      await extractTarGz(file, to, { strip: 1, maxBytes: MAX_UNPACKED, platform });
    } catch (e) {
      throw new ToolInstallError(`The download couldn’t be unpacked: ${(e as Error).message}. Nothing was installed.`);
    }
    await rm(file);
  };
  try {
    fs.mkdirSync(staging, { mode: 0o700 });
    const archive = await fetchPinned(`${releases()}/${pin.name}`, 'Google Cloud CLI', pin, 0, total, fetchImpl);
    const python = py ? await fetchPinned(py.url, 'Python for Google Cloud CLI', py, pin.size, total, fetchImpl) : null;
    downloads.step(DL, 'installing', 'Unpacking…', { bytesDone: total, bytesTotal: total });
    const sdk = path.join(staging, 'sdk');
    await unpack(archive, pin.name, sdk);
    if (python) await unpack(python, py!.name, path.join(sdk, 'kriya-python'));
    if (o.check !== false) {
      downloads.step(DL, 'installing', 'Checking that it starts…');
      await checkStarts(sdk, version, path.join(staging, 'config'), platform);
    }
    fs.writeFileSync(path.join(sdk, MARKER), JSON.stringify({ version, archive: pin.name, sha256: pin.sha256, ...(py ? { python: py.name } : {}), at: new Date().toISOString() }, null, 2));
    // The older copy steps aside and comes back if the new one can't take its place.
    const old = path.join(tools, `.gcloud-old-${tag}`);
    const had = fs.existsSync(dest);
    if (had) fs.renameSync(dest, old);
    try {
      fs.renameSync(sdk, dest);
      writeStarter(env, platform);
    } catch (e) {
      if (had) {
        await rm(dest);
        fs.renameSync(old, dest);
      }
      throw e;
    }
    if (had) await rm(old).catch(() => {}); // a file still in use (Windows): swept next time
    prependPath(kriyaBinDir(env, platform), env, platform);
    downloads.done(DL);
    console.log(`kriya-one: installed Google Cloud CLI ${version} into ${dest}`);
    return dest;
  } finally {
    await rm(staging).catch(() => {});
  }
}

async function checkStarts(dir: string, version: string, config: string, platform: NodeJS.Platform) {
  const c = gcloudArgv(['version'], dir, platform);
  const base: Record<string, string> = {};
  for (const k of ['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'LANG']) if (process.env[k]) base[k] = process.env[k]!;
  let out = '';
  try {
    out = (await execFileP(c.file, c.args, { env: { ...base, ...c.env, HOME: config, USERPROFILE: config, CLOUDSDK_CONFIG: config }, timeout: 120_000, windowsHide: true })).stdout;
  } catch (e) {
    const why = String((e as { stderr?: string }).stderr || (e as Error).message).trim().split('\n').slice(-2).join(' ').slice(0, 240);
    throw new ToolInstallError(`The Google Cloud CLI doesn’t start on this computer (${why}): nothing was installed`);
  }
  if (!out.includes(`Google Cloud SDK ${version}`)) throw new ToolInstallError('The Google Cloud CLI that was downloaded isn’t the expected version: nothing was installed');
}

export async function removeGcloud(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (installing) throw new ToolInstallError('The Google Cloud CLI is being installed: wait until it is done', 409);
  const starter = gcloudStarter(env, platform);
  for (const f of platform === 'win32' ? [starter, path.join(path.dirname(starter), 'gcloud')] : [starter]) fs.rmSync(f, { force: true });
  const dest = gcloudDir(env, platform);
  await rm(dest);
  await sweep(path.dirname(dest), dest);
  await rm(dest); // an old copy that sweep put back
  installError = '';
  downloads.dismiss(DL);
}

// Installed before: on the PATH from the start.
if (isNative() && !splitUser() && installedVersion()) prependPath(kriyaBinDir());
