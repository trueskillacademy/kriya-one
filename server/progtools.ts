import { execFile, execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { downloads } from './downloads.ts';
import {
  downloadToolBytes,
  extractTarGzToDir,
  extractZipToDir,
  parseSingleSha256,
  sha256,
  tarGzEntry,
  ToolInstallError,
  writeAtomic,
  zipEntry,
} from './managedtools.ts';
import {
  defaultSystemPath,
  insideAppDirs,
  kriyaBinDir,
  kriyaMinGitDir,
  kriyaNpmCacheDir,
  kriyaNpmPrefixDir,
  kriyaPortableGitDir,
  kriyaPortableGitShimDir,
  kriyaPythonDir,
  kriyaToolsDir,
} from './runtime.ts';
import { setupChanged } from './setupevents.ts';

// NAT-TOOLS1 / NAT-TOOLS2 · Programming tools available by default on every native install:
//   1. Bundled Node.js (Node 24, or 22 on Intel Mac) exposed as node, npm and npx on the PATH of the assistant, its
//      workers and host workers, inside the guard, with npm's cache and global prefix inside Kriya's folder. Never
//      shadows a user's own newer or equal Node already on PATH (NODE_PRECEDENCE_RULE).
//   2. Python installed automatically on first start via uv (Apache-2.0/MIT, single binary): checksum-verified uv +
//      `uv python install` (latest stable standalone CPython) into ~/Kriya/tools/python; shims for python3/python + uv
//      in ~/Kriya/bin; live NAT-PROG1 progress, background retry on offline failure, fallback offer, removable in Settings.
//   3. Git available by default on all OSes without the 1 GB Apple Command Line Tools dialog: prefers any existing real
//      user Git (Homebrew, Apple CLT via `xcode-select -p`, Linux/Windows system Git — NEVER running macOS /usr/bin/git
//      stubs when CLT is absent); when absent, auto-installs checksum-verified portable Git (dugite-native on macOS/Linux,
//      portable MinGit on Windows) into ~/Kriya/tools with GPL-2.0-only notice + source link, removable in Settings.
//   4. Not bundled (Swift/Xcode, Java, C/C++ compilers): detected safely (never triggering macOS xcrun/java stubs),
//      reported plainly with official installer links.
//   5. Awareness: Setup and Settings → System list each tool (name, version, origin, Install/Remove); master and worker
//      prompts get one concise line (toolsPromptLine) listing what is on PATH, installing, or missing.

const execFileP = promisify(execFile);

export type ToolId = 'node' | 'python' | 'git';
export type ToolSource = 'bundled' | 'kriya' | 'system' | 'homebrew' | 'macos-clt' | 'none';
export type ToolState = 'ready' | 'installing' | 'missing';

export interface ProgToolEntry {
  id: ToolId;
  name: string;
  commands: string[];
  state: ToolState;
  version: string | null;
  source: ToolSource;
  sourceLabel: string;
  path: string | null;
  removable: boolean;
  installKind: 'none' | 'uv-python' | 'portable-git' | 'mingit' | 'macos-clt' | 'manual';
  installSizeLabel?: string;
  installHint?: string;
  offerOnce?: boolean;
  offerDismissed?: boolean;
}

export interface NotBundledToolEntry {
  id: 'swift' | 'java' | 'compilers';
  name: string;
  commands: string[];
  installed: boolean;
  version: string | null;
  sourceLabel: string;
  message: string;
  installerUrl: string;
  installerLabel: string;
}

export interface ToolOffer {
  tool: 'python' | 'git';
  message: string;
  sizeLabel: string;
  reason?: string;
  installKind: 'uv-python' | 'portable-git' | 'mingit' | 'macos-clt' | 'manual';
  createdAt: string;
}

export interface ProgToolsView {
  platform: NodeJS.Platform;
  arch: string;
  tools: ProgToolEntry[];
  notBundled: NotBundledToolEntry[];
  npmCacheDir: string;
  npmPrefixDir: string;
  pythonDir: string;
  minGitDir: string;
  portableGitDir: string;
  nodeRule: string;
  gitRule: string;
  promptLine: string;
  pendingOffer: ToolOffer | null;
  autoInstallErrors?: Partial<Record<'python' | 'git', string>>;
}

/** Documented Node.js PATH precedence rule (also in docs/TOOLS.md and Settings). */
export const NODE_PRECEDENCE_RULE =
  'If you already have Node.js on PATH with the same or a newer version than Kriya’s bundled Node, Kriya keeps yours first and never shadows it. If you have no Node.js (or only an older version), Kriya puts its bundled Node.js first so node, npm and npx work immediately.';

/** Documented Git PATH precedence rule (also in docs/TOOLS.md and Settings). */
export const GIT_PRECEDENCE_RULE =
  'If you already have Git on this computer (Homebrew, Apple Command Line Tools, or system Git), Kriya keeps yours first and never shadows it. If you do not have Git, Kriya installs a checksum-verified portable Git into Kriya’s folder (never triggering macOS’s 1 GB Xcode Command Line Tools dialog).';

// ---------------------------------------------------------------- pinned releases (SHA-256 verified)

export const UV_VERSION = '0.13.15';
/** SHA-256 of each official astral-sh/uv release archive for UV_VERSION. */
export const UV_SHA256: Record<string, string> = {
  'uv-x86_64-unknown-linux-gnu.tar.gz': '0bfe1e1319fcf977189b2cae1e39de6525f9412714a580b5c6d209d03e7dceab',
  'uv-aarch64-unknown-linux-gnu.tar.gz': '9c7ffc5ef480251577f6388ef1c09b5d717a61df5b23bdbd03ebf63ee9102767',
  'uv-x86_64-apple-darwin.tar.gz': '75e3ab5a3697d6dcc63c1a164d22e1737b7f3d14f81ee0a139eae6727f95def5',
  'uv-aarch64-apple-darwin.tar.gz': 'fd5de59c5e2bb987ee79ecfc4176973a0ad0befa8a8833e2dbf09a17678a6c21',
  'uv-x86_64-pc-windows-msvc.zip': 'acd56d3aa1f34368c52f7f5d3230abdf3e17f43247c396c0096821f5219b5c6c',
  'uv-aarch64-pc-windows-msvc.zip': '3992b7145b046670430ef0b7797c6df30072f934c944cc3cd0ef67630eef2055',
};

const uvReleasesBase = (env: NodeJS.ProcessEnv = process.env) =>
  (env.KRIYA_UV_RELEASE_URL || 'https://github.com/astral-sh/uv/releases/download').replace(/\/+$/, '');

export type ToolArchiveAsset = { name: string; kind: 'tar.gz' | 'zip'; exe: string; entry: RegExp };

/** Official uv archive for an OS and CPU, or null when unsupported. */
export function uvAsset(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  _version = UV_VERSION,
): ToolArchiveAsset | null {
  if (platform === 'darwin') {
    if (arch === 'arm64') return { name: 'uv-aarch64-apple-darwin.tar.gz', kind: 'tar.gz', exe: 'uv', entry: /(^|\/)uv$/ };
    if (arch === 'x64') return { name: 'uv-x86_64-apple-darwin.tar.gz', kind: 'tar.gz', exe: 'uv', entry: /(^|\/)uv$/ };
    return null;
  }
  if (platform === 'linux') {
    if (arch === 'arm64') return { name: 'uv-aarch64-unknown-linux-gnu.tar.gz', kind: 'tar.gz', exe: 'uv', entry: /(^|\/)uv$/ };
    if (arch === 'x64') return { name: 'uv-x86_64-unknown-linux-gnu.tar.gz', kind: 'tar.gz', exe: 'uv', entry: /(^|\/)uv$/ };
    return null;
  }
  if (platform === 'win32') {
    if (arch === 'x64') return { name: 'uv-x86_64-pc-windows-msvc.zip', kind: 'zip', exe: 'uv.exe', entry: /(^|\/)uv\.exe$/ };
    if (arch === 'arm64') return { name: 'uv-aarch64-pc-windows-msvc.zip', kind: 'zip', exe: 'uv.exe', entry: /(^|\/)uv\.exe$/ };
    return null;
  }
  return null;
}

export const MINGIT_VERSION = '2.56.1';
export const MINGIT_TAG = 'v2.56.1.windows.1';
/** SHA-256 of official Git for Windows portable MinGit archives for MINGIT_TAG. */
export const MINGIT_SHA256: Record<string, string> = {
  'MinGit-2.56.1-64-bit.zip': '4a92850b6e917da4fd010669b614b55dccf5b0ec333a534cc4be4700dfefdafd',
  'MinGit-2.56.1-arm64.zip': '96571e442e90523a90e5fd8661b4c4e43bc192910f3c6db938816e6955b4cc8c',
};

const minGitReleasesBase = (env: NodeJS.ProcessEnv = process.env) =>
  (env.KRIYA_MINGIT_RELEASE_URL || 'https://github.com/git-for-windows/git/releases/download').replace(/\/+$/, '');

export function minGitAsset(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  version = MINGIT_VERSION,
): { name: string; tag: string; sizeBytes: number; sizeLabel: string } | null {
  if (platform !== 'win32') return null;
  const tag = version === MINGIT_VERSION ? MINGIT_TAG : `v${version}.windows.1`;
  if (arch === 'x64') return { name: `MinGit-${version}-64-bit.zip`, tag, sizeBytes: 39_849_768, sizeLabel: '~38 MB' };
  if (arch === 'arm64') return { name: `MinGit-${version}-arm64.zip`, tag, sizeBytes: 37_983_254, sizeLabel: '~36 MB' };
  return null;
}

export const DUGITE_VERSION = '2.56.1';
export const DUGITE_TAG = 'v2.56.1-1';
export const DUGITE_BUILD = '43cd244';
/** SHA-256 of official desktop/dugite-native portable Git tarballs for DUGITE_TAG (macOS & Linux). */
export const DUGITE_SHA256: Record<string, string> = {
  'dugite-native-v2.56.1-43cd244-macOS-arm64.tar.gz': '50d3cc0c2370304a137f52083912607b458fd05b2e1fed323379a8d264b5582a',
  'dugite-native-v2.56.1-43cd244-macOS-x64.tar.gz': '4522e2bdcc52c8f205f5fe561d337a24fa0a16d190ac47eb85fcc09a5fdb9da4',
  'dugite-native-v2.56.1-43cd244-ubuntu-arm64.tar.gz': '6b6ee4dd181bc513d4a5b63be9ddfd11c629c870a6bcd4fa5485ab9348f6e8be',
  'dugite-native-v2.56.1-43cd244-ubuntu-x64.tar.gz': 'ec5d29407d0cf0a0cbd00bbd89b79a91a8213c03581893fcc5e3709387c9ca19',
};

const portableGitReleasesBase = (env: NodeJS.ProcessEnv = process.env) =>
  (env.KRIYA_GIT_RELEASE_URL || 'https://github.com/desktop/dugite-native/releases/download').replace(/\/+$/, '');

export interface PortableGitAsset {
  name: string;
  tag: string;
  sizeBytes: number;
  sizeLabel: string;
}

/** Official desktop/dugite-native portable Git archive for macOS/Linux (x64/arm64), or null when unsupported. */
export function portableGitAsset(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  version = DUGITE_VERSION,
  build = DUGITE_BUILD,
): PortableGitAsset | null {
  const tag = version === DUGITE_VERSION ? DUGITE_TAG : `v${version}-1`;
  if (platform === 'darwin') {
    if (arch === 'arm64') return { name: `dugite-native-v${version}-${build}-macOS-arm64.tar.gz`, tag, sizeBytes: 63_505_301, sizeLabel: '~61 MB' };
    if (arch === 'x64') return { name: `dugite-native-v${version}-${build}-macOS-x64.tar.gz`, tag, sizeBytes: 67_474_483, sizeLabel: '~64 MB' };
    return null;
  }
  if (platform === 'linux') {
    if (arch === 'arm64') return { name: `dugite-native-v${version}-${build}-ubuntu-arm64.tar.gz`, tag, sizeBytes: 25_260_990, sizeLabel: '~24 MB' };
    if (arch === 'x64') return { name: `dugite-native-v${version}-${build}-ubuntu-x64.tar.gz`, tag, sizeBytes: 67_478_414, sizeLabel: '~64 MB' };
    return null;
  }
  return null;
}

// ---------------------------------------------------------------- semver & state file helpers

export function parseSemver(raw: string | null | undefined): [number, number, number] | null {
  if (!raw) return null;
  const m = String(raw).match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
}

/** Compare two version strings: >0 if a > b, 0 if equal, <0 if a < b. */
export function compareSemver(a: string | null | undefined, b: string | null | undefined): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa && !pb) return 0;
  if (!pa) return -1;
  if (!pb) return 1;
  for (let i = 0; i < 3; i++) {
    if (pa[i]! !== pb[i]!) return pa[i]! - pb[i]!;
  }
  return 0;
}

interface InstalledState {
  python?: {
    version: string;
    uvVersion: string;
    pythonExe: string;
    uvBin: string;
    installedAt: string;
  };
  mingit?: {
    version: string;
    dir: string;
    gitExe: string;
    installedAt: string;
  };
  portableGit?: {
    version: string;
    tag: string;
    dir: string;
    gitExe: string;
    installedAt: string;
  };
  pythonRemovedByUserAt?: string;
  gitRemovedByUserAt?: string;
  autoInstall?: {
    pythonError?: string;
    gitError?: string;
    updatedAt?: string;
  };
  gitCltOfferedAt?: string;
  gitCltDismissedAt?: string;
  pendingOffer?: ToolOffer | null;
}

function statePath(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  // Always use the host OS's path format when reading/writing state on this machine's filesystem (cross-OS tests).
  const hostPm = process.platform === 'win32' ? path.win32 : path;
  const dir = platform === process.platform ? kriyaToolsDir(env, platform) : kriyaToolsDir(env, process.platform);
  return hostPm.join(dir, 'installed.json');
}

function readState(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): InstalledState {
  try {
    const raw = fs.readFileSync(statePath(env, platform), 'utf8');
    const j = JSON.parse(raw);
    return j && typeof j === 'object' ? (j as InstalledState) : {};
  } catch {
    return {};
  }
}

function writeState(next: InstalledState, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform) {
  const file = statePath(env, platform);
  writeAtomic(file, Buffer.from(JSON.stringify(next, null, 2) + '\n', 'utf8'), 0o644);
}

function updateState(fn: (s: InstalledState) => void, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform) {
  const s = readState(env, platform);
  fn(s);
  writeState(s, env, platform);
}

// ---------------------------------------------------------------- OS-safe probing helpers

function normPathKey(p: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? p.replace(/[\\/]+$/, '').toLowerCase() : p.replace(/\/+$/, '');
}

function defaultExists(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Safely run `xcode-select -p` on macOS (NEVER triggers Apple's GUI CLT install dialog). */
export function defaultXcodeSelectPath(): string | null {
  if (process.platform !== 'darwin') return null;
  try {
    const out = execFileSync('/usr/bin/xcode-select', ['-p'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return out || null;
  } catch {
    return null;
  }
}

/** Extract a clean `X.Y.Z` (or `X.Y`) version string from tool output, or null. */
function cleanVersion(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const m = String(raw).match(/(\d+\.\d+(?:\.\d+)?)/);
  return m ? m[1]! : null;
}

/** Probe a binary's version string (best effort, short timeout). */
export function defaultProbeVersion(bin: string, args: string[] = ['--version']): string | null {
  try {
    const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 4000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    if (r.status !== 0 && !r.stdout && !r.stderr) return null;
    const text = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim();
    return cleanVersion(text);
  } catch {
    return null;
  }
}

function findBinInDirs(
  names: string[],
  dirs: string[],
  platform: NodeJS.Platform,
  exists: (p: string) => boolean,
  excludeDirs: string[] = [],
): string | null {
  const pm = platform === 'win32' ? path.win32 : path;
  const ex = new Set(excludeDirs.filter(Boolean).map((d) => normPathKey(d, platform)));
  for (const d of dirs) {
    const clean = d.trim().replace(/^"|"$/g, '');
    if (!clean || ex.has(normPathKey(clean, platform))) continue;
    for (const n of names) {
      const cand = pm.join(clean, n);
      if (exists(cand)) return cand;
    }
  }
  return null;
}

// ---------------------------------------------------------------- 1. Bundled Node.js & PATH/npm env

export interface ToolsEnvOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  bundledNodeDir?: string;
  bundledNodeVersion?: string;
  findUserNode?: (searchDirs: string[], bundledDir: string) => { path: string; version: string | null } | null;
  exists?: (p: string) => boolean;
  xcodeSelectPath?: () => string | null;
}

/** Directory containing Kriya's bundled node/npm/npx (process.execPath's directory or KRIYA_NODE_BIN). */
export function resolveBundledNodeDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const pm = platform === 'win32' ? path.win32 : path;
  if (env.KRIYA_NODE_BIN?.trim()) return pm.dirname(env.KRIYA_NODE_BIN.trim());
  if (platform === process.platform && process.execPath) return pm.dirname(process.execPath);
  return '';
}

function defaultFindUserNode(
  searchDirs: string[],
  bundledDir: string,
  platform: NodeJS.Platform,
  exists: (p: string) => boolean,
  probeVersion: (bin: string, args?: string[]) => string | null,
): { path: string; version: string | null } | null {
  const names = platform === 'win32' ? ['node.exe'] : ['node'];
  const found = findBinInDirs(names, searchDirs, platform, exists, bundledDir ? [bundledDir] : []);
  if (!found) return null;
  return { path: found, version: probeVersion(found, ['-v']) };
}

export interface NodePlacement {
  bundledDir: string;
  bundledVersion: string;
  userPath: string | null;
  userVersion: string | null;
  /** 'after': keep user's newer/equal node first; 'before': bundled Node wins (no user node or older user node). */
  position: 'before' | 'after' | 'none';
  effectivePath: string | null;
  effectiveVersion: string | null;
  effectiveSource: 'bundled' | 'system' | 'none';
}

export function resolveNodePlacement(opts: ToolsEnvOptions & { probeVersion?: (bin: string, args?: string[]) => string | null } = {}): NodePlacement {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const pm = platform === 'win32' ? path.win32 : path;
  const delim = platform === 'win32' ? ';' : ':';
  const exists = opts.exists ?? defaultExists;
  const probeVersion = opts.probeVersion ?? defaultProbeVersion;

  const bundledDir = opts.bundledNodeDir ?? resolveBundledNodeDir(env, platform);
  const bundledVersion = opts.bundledNodeVersion ?? process.versions.node;
  const rawPath = env.PATH || (platform === 'win32' ? env.Path : '') || defaultSystemPath(platform, env);
  const searchDirs = rawPath.split(delim).filter(Boolean);

  const user = opts.findUserNode
    ? opts.findUserNode(searchDirs, bundledDir)
    : defaultFindUserNode(searchDirs, bundledDir, platform, exists, probeVersion);

  if (!bundledDir) {
    return {
      bundledDir: '',
      bundledVersion,
      userPath: user?.path ?? null,
      userVersion: user?.version ?? null,
      position: 'none',
      effectivePath: user?.path ?? null,
      effectiveVersion: user?.version ?? null,
      effectiveSource: user ? 'system' : 'none',
    };
  }

  const userWins = Boolean(user && user.version && compareSemver(user.version, bundledVersion) >= 0);
  const bundledBin = pm.join(bundledDir, platform === 'win32' ? 'node.exe' : 'node');
  return {
    bundledDir,
    bundledVersion,
    userPath: user?.path ?? null,
    userVersion: user?.version ?? null,
    position: userWins ? 'after' : 'before',
    effectivePath: userWins ? user!.path : bundledBin,
    effectiveVersion: userWins ? user!.version : bundledVersion,
    effectiveSource: userWins ? 'system' : 'bundled',
  };
}

export interface GitPlacement {
  userPath: string | null;
  userSource: Exclude<ToolSource, 'bundled' | 'kriya' | 'none'> | null;
  userSourceLabel: string | null;
  kriyaDir: string;
  kriyaExe: string | null;
  /** 'before': no real user Git (put Kriya portable Git before /usr/bin so macOS stubs are never hit); 'after': keep user Git first; 'none': no Kriya portable Git installed. */
  kriyaPosition: 'before' | 'after' | 'none';
  effectivePath: string | null;
  effectiveSource: ToolSource;
}

/**
 * Determine Git PATH precedence without ever executing macOS `/usr/bin/git` stubs when CLT is absent.
 * Prefers an existing real user Git (Homebrew / Apple CLT / system) whenever present; otherwise puts Kriya's
 * portable Git shim before system directories so `/usr/bin/git` stubs on macOS are never triggered.
 */
export function resolveGitPlacement(opts: ToolsEnvOptions = {}): GitPlacement {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const win = platform === 'win32';
  const pm = win ? path.win32 : path;
  const delim = win ? ';' : ':';
  const exists = opts.exists ?? defaultExists;
  const xcodeSelect = opts.xcodeSelectPath ?? defaultXcodeSelectPath;

  const kBin = kriyaBinDir(env, platform);
  const kriyaDir = kriyaPortableGitShimDir(env, platform);
  const kriyaGitRoot = win ? kriyaMinGitDir(env, platform) : kriyaPortableGitDir(env, platform);
  const kriyaExeCand = pm.join(kriyaDir, win ? 'git.exe' : 'git');
  const kriyaRealBin = win ? kriyaExeCand : pm.join(kriyaGitRoot, 'bin', 'git');
  const hasKriya = win ? exists(kriyaExeCand) : exists(kriyaExeCand) && exists(kriyaRealBin);
  const excludeDirs = [kBin, kriyaDir, pm.join(kriyaGitRoot, 'bin'), pm.join(kriyaMinGitDir(env, platform), 'cmd')];

  const rawPath = env.PATH || (win ? env.Path : '') || defaultSystemPath(platform, env);
  const rawDirs = rawPath.split(delim).filter(Boolean);

  let userPath: string | null = null;
  let userSource: GitPlacement['userSource'] = null;
  let userSourceLabel: string | null = null;

  if (platform === 'darwin') {
    const dirs = [...new Set(['/opt/homebrew/bin', '/usr/local/bin', ...rawDirs])].filter((d) => normPathKey(d, 'darwin') !== '/usr/bin');
    const nonClt = findBinInDirs(['git'], dirs, 'darwin', exists, excludeDirs);
    if (nonClt) {
      const origin = classifyPosixOrigin(nonClt, 'darwin');
      userPath = nonClt;
      userSource = origin.source as GitPlacement['userSource'];
      userSourceLabel = origin.label;
    } else {
      const cltDir = xcodeSelect();
      const cltGit = cltDir ? path.posix.join(cltDir, 'usr', 'bin', 'git') : null;
      if (cltDir && cltGit && exists(cltGit)) {
        userPath = '/usr/bin/git';
        userSource = 'macos-clt';
        userSourceLabel = 'Apple Command Line Tools';
      }
    }
  } else {
    const dirs = [...rawDirs];
    if (win) {
      const pf = env.ProgramFiles || 'C:\\Program Files';
      dirs.push(pm.join(pf, 'Git', 'cmd'));
    }
    const found = findBinInDirs(win ? ['git.exe'] : ['git'], dirs, platform, exists, excludeDirs);
    if (found) {
      userPath = found;
      userSource = 'system';
      userSourceLabel = 'Installed on this computer';
    }
  }

  if (userPath && userSource) {
    return {
      userPath,
      userSource,
      userSourceLabel,
      kriyaDir,
      kriyaExe: hasKriya ? kriyaExeCand : null,
      kriyaPosition: hasKriya ? 'after' : 'none',
      effectivePath: userPath,
      effectiveSource: userSource,
    };
  }
  if (hasKriya) {
    return {
      userPath: null,
      userSource: null,
      userSourceLabel: null,
      kriyaDir,
      kriyaExe: kriyaExeCand,
      kriyaPosition: 'before',
      effectivePath: kriyaExeCand,
      effectiveSource: 'kriya',
    };
  }
  return {
    userPath: null,
    userSource: null,
    userSourceLabel: null,
    kriyaDir,
    kriyaExe: null,
    kriyaPosition: 'none',
    effectivePath: null,
    effectiveSource: 'none',
  };
}

/**
 * Compute PATH + npm/uv environment variables for Kriya's server, master, workers and local host workers:
 * - Exposes bundled Node.js (node, npm, npx) respecting NODE_PRECEDENCE_RULE (never shadows a user's newer/equal node).
 * - Keeps npm cache and global prefix inside Kriya's own folder (zero writes to ~/.npm or system dirs).
 * - Exposes ~/Kriya/bin (uv, python3, python, gh) and Kriya's portable Git (respecting user Git precedence and
 *   preceding /usr/bin on macOS when Apple CLT is absent).
 */
export function buildToolsEnv(opts: ToolsEnvOptions = {}): Record<string, string> {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const win = platform === 'win32';
  const pm = win ? path.win32 : path;
  const delim = win ? ';' : ':';

  const placement = resolveNodePlacement(opts);
  const gitPlacement = resolveGitPlacement(opts);
  const rawPath = env.PATH || (win ? env.Path : '') || defaultSystemPath(platform, env);
  const kBin = kriyaBinDir(env, platform);
  const npmCache = kriyaNpmCacheDir(env, platform);
  const npmPrefix = kriyaNpmPrefixDir(env, platform);
  const npmGlobalBin = win ? npmPrefix : pm.join(npmPrefix, 'bin');
  const pythonDir = kriyaPythonDir(env, platform);
  const uvCache = pm.join(kriyaToolsDir(env, platform), 'uv-cache');

  const bundledKey = placement.bundledDir ? normPathKey(placement.bundledDir, platform) : '';
  const gitKey = gitPlacement.kriyaDir ? normPathKey(gitPlacement.kriyaDir, platform) : '';
  const baseWithoutManaged = rawPath
    .split(delim)
    .filter(Boolean)
    .filter((d) => {
      const k = normPathKey(d, platform);
      if (bundledKey && k === bundledKey) return false;
      if (gitKey && k === gitKey) return false;
      return true;
    });

  const ordered: string[] = [];
  const seen = new Set<string>();
  const push = (d: string) => {
    if (!d) return;
    const k = normPathKey(d, platform);
    if (seen.has(k)) return;
    seen.add(k);
    ordered.push(d);
  };

  // Kriya's managed bin (uv, python3, python, gh) and npm-global bin come first for Kriya-installed tools.
  push(kBin);
  push(npmGlobalBin);
  if (gitPlacement.kriyaPosition === 'before') push(gitPlacement.kriyaDir);
  if (placement.position === 'before' && placement.bundledDir) push(placement.bundledDir);
  for (const d of baseWithoutManaged) push(d);
  if (placement.position === 'after' && placement.bundledDir) push(placement.bundledDir);
  if (gitPlacement.kriyaPosition === 'after') push(gitPlacement.kriyaDir);

  const out: Record<string, string> = {
    PATH: ordered.join(delim),
    NPM_CONFIG_CACHE: npmCache,
    npm_config_cache: npmCache,
    NPM_CONFIG_PREFIX: npmPrefix,
    npm_config_prefix: npmPrefix,
    NPM_CONFIG_UPDATE_NOTIFIER: 'false',
    UV_CACHE_DIR: uvCache,
    UV_PYTHON_INSTALL_DIR: pythonDir,
  };
  return out;
}

/** Apply Kriya's programming-tools PATH and npm/uv env vars to `targetEnv` (default: process.env). */
export function activateProgTools(opts: ToolsEnvOptions & { targetEnv?: NodeJS.ProcessEnv } = {}): Record<string, string> {
  const target = opts.targetEnv ?? process.env;
  const platform = opts.platform ?? process.platform;
  const computed = buildToolsEnv({ ...opts, env: opts.env ?? target, platform });
  for (const [k, v] of Object.entries(computed)) {
    if (k === 'PATH' && platform === 'win32' && target.Path !== undefined && target.PATH === undefined) {
      target.Path = v;
    } else {
      target[k] = v;
    }
  }
  invalidateToolsCache();
  return computed;
}

/**
 * POSIX shell snippet for tmux env files (sourced AFTER `bash -lc` runs `/etc/profile`): keeps Kriya's managed bin
 * (`~/Kriya/bin`: uv, python3, python, gh), npm-global bin, portable Git shim (respecting user Git precedence), and
 * bundled Node.js (respecting NODE_PRECEDENCE_RULE) on `PATH` so login profiles (such as macOS path_helper) never
 * strip or reorder them ahead of Kriya's managed tools.
 */
export function progToolsPathShellSnippet(opts: ToolsEnvOptions = {}): string {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  if (platform === 'win32') return '';
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const kBin = kriyaBinDir(env, platform);
  const npmGlobalBin = path.join(kriyaNpmPrefixDir(env, platform), 'bin');
  const placement = resolveNodePlacement({ ...opts, env, platform });
  const gitPlacement = resolveGitPlacement({ ...opts, env, platform });
  // Only re-inject bundledDir after login profiles when it is an explicit KRIYA_NODE_BIN or inside Kriya's app folder
  // (never re-inject a developer's shared ~/.local/bin, which may also hold unrelated CLIs like claude).
  const appRoot = env.KRIYA_APP_ROOT || path.resolve(import.meta.dirname, '..');
  const dedicatedBundled = Boolean(placement.bundledDir) && (Boolean(env.KRIYA_NODE_BIN?.trim()) || insideAppDirs(placement.bundledDir, appRoot));
  const lines: string[] = [];
  const prepend = (d: string) => {
    if (!d) return;
    lines.push(`_kt_d=${q(d)}; case ":$PATH:" in *":$_kt_d:"*) ;; *) export PATH="$_kt_d\${PATH:+:$PATH}" ;; esac`);
  };
  const forceFront = (d: string) => {
    if (!d) return;
    lines.push(`_kt_d=${q(d)}; case "$PATH:" in "$_kt_d:"*) ;; *) export PATH="$_kt_d\${PATH:+:$PATH}" ;; esac`);
  };
  const append = (d: string) => {
    if (!d) return;
    lines.push(`_kt_d=${q(d)}; case ":$PATH:" in *":$_kt_d:"*) ;; *) export PATH="\${PATH:+$PATH:}$_kt_d" ;; esac`);
  };
  if (dedicatedBundled && placement.position === 'before') prepend(placement.bundledDir);
  if (gitPlacement.kriyaPosition === 'before') forceFront(gitPlacement.kriyaDir);
  prepend(npmGlobalBin);
  prepend(kBin);
  if (dedicatedBundled && placement.position === 'after') append(placement.bundledDir);
  if (gitPlacement.kriyaPosition === 'after') append(gitPlacement.kriyaDir);
  if (lines.length) lines.push('unset _kt_d', '');
  return lines.join('\n');
}

// ---------------------------------------------------------------- 2 & 3 & 4. Detection

export interface DetectOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  arch?: string;
  exists?: (p: string) => boolean;
  xcodeSelectPath?: () => string | null;
  probeVersion?: (bin: string, args?: string[]) => string | null;
  bundledNodeDir?: string;
  bundledNodeVersion?: string;
  findUserNode?: (searchDirs: string[], bundledDir: string) => { path: string; version: string | null } | null;
}

function classifyPosixOrigin(binPath: string, platform: NodeJS.Platform): { source: ToolSource; label: string } {
  if (platform === 'darwin') {
    if (binPath.startsWith('/opt/homebrew/') || binPath.startsWith('/usr/local/Cellar/')) {
      return { source: 'homebrew', label: 'Homebrew' };
    }
    if (binPath === '/usr/bin/git' || binPath.startsWith('/Library/Developer/CommandLineTools/') || binPath.startsWith('/Applications/Xcode.app/')) {
      return { source: 'macos-clt', label: 'Apple Command Line Tools' };
    }
  }
  return { source: 'system', label: 'Installed on this computer' };
}

export function detectNode(opts: DetectOptions = {}): ProgToolEntry {
  const p = resolveNodePlacement(opts);
  if (p.effectiveSource === 'bundled') {
    return {
      id: 'node',
      name: 'Node.js',
      commands: ['node', 'npm', 'npx'],
      state: 'ready',
      version: p.effectiveVersion,
      source: 'bundled',
      sourceLabel: 'Bundled with Kriya',
      path: p.effectivePath,
      removable: false,
      installKind: 'none',
    };
  }
  if (p.effectiveSource === 'system') {
    const platform = opts.platform ?? process.platform;
    const origin = p.effectivePath ? classifyPosixOrigin(p.effectivePath, platform) : { source: 'system' as ToolSource, label: 'Installed on this computer' };
    return {
      id: 'node',
      name: 'Node.js',
      commands: ['node', 'npm', 'npx'],
      state: 'ready',
      version: p.effectiveVersion,
      source: origin.source,
      sourceLabel: origin.label,
      path: p.effectivePath,
      removable: false,
      installKind: 'none',
    };
  }
  return {
    id: 'node',
    name: 'Node.js',
    commands: ['node', 'npm', 'npx'],
    state: 'missing',
    version: null,
    source: 'none',
    sourceLabel: 'Not installed',
    path: null,
    removable: false,
    installKind: 'none',
  };
}

let pythonInstalling = false;
let gitInstalling = false;

export function detectPython(opts: DetectOptions = {}): ProgToolEntry {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const win = platform === 'win32';
  const pm = win ? path.win32 : path;
  const delim = win ? ';' : ':';
  const exists = opts.exists ?? defaultExists;
  const probeVersion = opts.probeVersion ?? defaultProbeVersion;
  const xcodeSelect = opts.xcodeSelectPath ?? defaultXcodeSelectPath;

  if (pythonInstalling) {
    return {
      id: 'python',
      name: 'Python',
      commands: ['python3', 'python', 'uv'],
      state: 'installing',
      version: null,
      source: 'kriya',
      sourceLabel: 'Installing via uv…',
      path: null,
      removable: false,
      installKind: 'uv-python',
      installSizeLabel: '~40 MB',
    };
  }

  // 1. Check Kriya-managed Python (installed via uv)
  const st = readState(env, platform);
  const kBin = kriyaBinDir(env, platform);
  const shim = pm.join(kBin, win ? 'python3.cmd' : 'python3');
  if (st.python?.pythonExe && exists(st.python.pythonExe) && exists(shim)) {
    const ver = st.python.version || probeVersion(st.python.pythonExe, ['--version']);
    return {
      id: 'python',
      name: 'Python',
      commands: ['python3', 'python', 'uv'],
      state: 'ready',
      version: ver,
      source: 'kriya',
      sourceLabel: `Installed by Kriya (uv ${st.python.uvVersion || UV_VERSION})`,
      path: shim,
      removable: true,
      installKind: 'uv-python',
      installSizeLabel: '~40 MB',
    };
  }

  // 2. Check existing Python on PATH (on macOS, NEVER invoke /usr/bin/python3 stub when CLT is absent!)
  const cltDir = platform === 'darwin' ? xcodeSelect() : null;
  const rawPath = env.PATH || (win ? env.Path : '') || defaultSystemPath(platform, env);
  const dirs = rawPath.split(delim).filter(Boolean);
  const candidates = win ? ['python3.exe', 'python.exe'] : ['python3', 'python'];
  for (const d of dirs) {
    const clean = d.trim().replace(/^"|"$/g, '');
    if (!clean || normPathKey(clean, platform) === normPathKey(kBin, platform)) continue;
    for (const name of candidates) {
      const cand = pm.join(clean, name);
      if (!exists(cand)) continue;
      // macOS /usr/bin/python3 is an xcrun stub unless CLT is actually installed!
      if (platform === 'darwin' && (cand === '/usr/bin/python3' || cand === '/usr/bin/python')) {
        if (!cltDir || !exists(path.posix.join(cltDir, 'usr', 'bin', 'python3'))) continue;
      }
      // Windows Store python3.exe alias in WindowsApps pops up Microsoft Store; skip it.
      if (win && /\\Microsoft\\WindowsApps\\python3?\.exe$/i.test(cand)) continue;
      const ver = probeVersion(cand, ['--version']);
      if (!ver) continue;
      const origin = classifyPosixOrigin(cand, platform);
      return {
        id: 'python',
        name: 'Python',
        commands: ['python3', 'python'],
        state: 'ready',
        version: ver,
        source: origin.source,
        sourceLabel: origin.label,
        path: cand,
        removable: false,
        installKind: 'uv-python',
        installSizeLabel: '~40 MB',
      };
    }
  }

  return {
    id: 'python',
    name: 'Python',
    commands: ['python3', 'python', 'uv'],
    state: 'missing',
    version: null,
    source: 'none',
    sourceLabel: 'Not installed',
    path: null,
    removable: false,
    installKind: 'uv-python',
    installSizeLabel: '~40 MB',
    installHint: 'Installs automatically on first start via uv (~40 MB, checksum-verified) into Kriya’s folder. Removable anytime.',
  };
}

export function detectGit(opts: DetectOptions = {}): ProgToolEntry {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const win = platform === 'win32';
  const probeVersion = opts.probeVersion ?? defaultProbeVersion;
  const st = readState(env, platform);
  const mgAsset = win ? minGitAsset(platform, arch) : null;
  const pgAsset = !win ? portableGitAsset(platform, arch) : null;
  const defaultInstallKind: ProgToolEntry['installKind'] = win ? 'mingit' : pgAsset ? 'portable-git' : 'manual';
  const defaultSizeLabel = win ? mgAsset?.sizeLabel ?? '~38 MB' : pgAsset?.sizeLabel;

  if (gitInstalling) {
    return {
      id: 'git',
      name: 'Git',
      commands: ['git'],
      state: 'installing',
      version: null,
      source: 'kriya',
      sourceLabel: win ? 'Installing portable MinGit…' : 'Installing portable Git…',
      path: null,
      removable: false,
      installKind: defaultInstallKind,
      ...(defaultSizeLabel ? { installSizeLabel: defaultSizeLabel } : {}),
    };
  }

  // Prefer any existing real user Git (Homebrew, Apple CLT via xcode-select -p, system Git);
  // never execute macOS /usr/bin/git stubs when CLT is absent.
  const gp = resolveGitPlacement({ env, platform, exists: opts.exists, xcodeSelectPath: opts.xcodeSelectPath });

  if (gp.userPath && gp.userSource) {
    let ver: string | null = null;
    if (gp.userSource === 'macos-clt') {
      const cltDir = (opts.xcodeSelectPath ?? defaultXcodeSelectPath)();
      const cltGit = cltDir ? path.posix.join(cltDir, 'usr', 'bin', 'git') : null;
      ver = cleanVersion(probeVersion('/usr/bin/git', ['--version']) || (cltGit ? probeVersion(cltGit, ['--version']) : null));
    } else {
      ver = probeVersion(gp.userPath, ['--version']);
    }
    return {
      id: 'git',
      name: 'Git',
      commands: ['git'],
      state: 'ready',
      version: ver,
      source: gp.userSource,
      sourceLabel: gp.userSourceLabel || 'Installed on this computer',
      path: gp.userPath,
      removable: false,
      installKind: defaultInstallKind,
    };
  }

  if (gp.kriyaExe) {
    const ver = (win ? st.mingit?.version : st.portableGit?.version) || probeVersion(gp.kriyaExe, ['--version']);
    return {
      id: 'git',
      name: 'Git',
      commands: ['git'],
      state: 'ready',
      version: ver,
      source: 'kriya',
      sourceLabel: win ? 'Installed by Kriya (portable MinGit)' : 'Installed by Kriya (portable Git)',
      path: gp.kriyaExe,
      removable: true,
      installKind: defaultInstallKind,
      ...(defaultSizeLabel ? { installSizeLabel: defaultSizeLabel } : {}),
    };
  }

  return {
    id: 'git',
    name: 'Git',
    commands: ['git'],
    state: 'missing',
    version: null,
    source: 'none',
    sourceLabel: 'Not installed',
    path: null,
    removable: false,
    installKind: defaultInstallKind,
    ...(defaultSizeLabel ? { installSizeLabel: defaultSizeLabel } : {}),
    installHint: win
      ? `Installs automatically on first start when Git is absent: portable MinGit (${defaultSizeLabel}, checksum-verified) into Kriya’s folder. Removable anytime.`
      : pgAsset
        ? `Installs automatically on first start when Git is absent: portable Git (${pgAsset.sizeLabel}, checksum-verified) into Kriya’s folder without requiring Apple Command Line Tools or admin rights. Removable anytime.`
        : 'Install Git using your package manager (e.g. sudo apt install git) or from git-scm.com.',
  };
}

export function detectNotBundled(opts: DetectOptions = {}): NotBundledToolEntry[] {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const win = platform === 'win32';
  const pm = win ? path.win32 : path;
  const delim = win ? ';' : ':';
  const exists = opts.exists ?? defaultExists;
  const probeVersion = opts.probeVersion ?? defaultProbeVersion;
  const xcodeSelect = opts.xcodeSelectPath ?? defaultXcodeSelectPath;

  const rawPath = env.PATH || (win ? env.Path : '') || defaultSystemPath(platform, env);
  const dirs = rawPath.split(delim).filter(Boolean);
  const cltDir = platform === 'darwin' ? xcodeSelect() : null;

  const safeFind = (names: string[], macStubBins: string[]): string | null => {
    for (const d of dirs) {
      const clean = d.trim().replace(/^"|"$/g, '');
      if (!clean) continue;
      for (const n of names) {
        const cand = pm.join(clean, n);
        if (!exists(cand)) continue;
        if (platform === 'darwin' && macStubBins.includes(cand)) {
          if (!cltDir || !exists(path.posix.join(cltDir, 'usr', 'bin', n))) continue;
        }
        return cand;
      }
    }
    return null;
  };

  // Swift / Xcode
  const swiftBin = safeFind(win ? ['swift.exe'] : ['swift'], ['/usr/bin/swift']);
  const swiftVer = swiftBin ? probeVersion(swiftBin, ['--version']) : null;

  // Java (JDK): on macOS /usr/bin/java is a stub unless a JVM exists under /Library/Java/JavaVirtualMachines or JAVA_HOME
  let javaBin: string | null = null;
  if (platform === 'darwin') {
    if (env.JAVA_HOME && exists(path.posix.join(env.JAVA_HOME, 'bin', 'java'))) {
      javaBin = path.posix.join(env.JAVA_HOME, 'bin', 'java');
    } else {
      javaBin = findBinInDirs(['java'], dirs.filter((d) => d !== '/usr/bin'), 'darwin', exists);
    }
  } else {
    javaBin = findBinInDirs(win ? ['java.exe'] : ['java'], dirs, platform, exists);
  }
  const javaVer = javaBin ? probeVersion(javaBin, ['-version']) : null;

  // C / C++ compilers
  const compBin = safeFind(
    win ? ['cl.exe', 'gcc.exe', 'clang.exe'] : ['clang', 'gcc', 'cc'],
    ['/usr/bin/clang', '/usr/bin/gcc', '/usr/bin/cc'],
  );
  const compVer = compBin ? probeVersion(compBin, ['--version']) : null;

  return [
    {
      id: 'swift',
      name: 'Swift / Xcode',
      commands: ['swift', 'xcodebuild'],
      installed: Boolean(swiftBin && swiftVer),
      version: swiftVer,
      sourceLabel: swiftBin && swiftVer ? 'Installed on this computer' : 'Not bundled by Kriya',
      message: platform === 'darwin'
        ? 'Kriya does not bundle Swift or Xcode. Install Xcode from the Mac App Store or Swift from swift.org.'
        : 'Kriya does not bundle Swift. Download the official toolchain from swift.org.',
      installerUrl: platform === 'darwin' ? 'https://developer.apple.com/xcode/' : 'https://www.swift.org/install/',
      installerLabel: platform === 'darwin' ? 'Get Xcode / Swift' : 'Install Swift',
    },
    {
      id: 'java',
      name: 'Java (JDK)',
      commands: ['java', 'javac'],
      installed: Boolean(javaBin && javaVer),
      version: javaVer,
      sourceLabel: javaBin && javaVer ? 'Installed on this computer' : 'Not bundled by Kriya',
      message: 'Kriya does not bundle Java. Install an open-source JDK from Adoptium (Eclipse Temurin).',
      installerUrl: 'https://adoptium.net/',
      installerLabel: 'Download Java (Adoptium)',
    },
    {
      id: 'compilers',
      name: 'C / C++ compilers',
      commands: win ? ['cl', 'gcc', 'clang'] : ['clang', 'gcc', 'make'],
      installed: Boolean(compBin && compVer),
      version: compVer,
      sourceLabel: compBin && compVer ? 'Installed on this computer' : 'Not bundled by Kriya',
      message: platform === 'darwin'
        ? 'Kriya does not bundle C/C++ compilers. Install Apple Command Line Tools (xcode-select --install).'
        : win
          ? 'Kriya does not bundle C/C++ compilers. Install Microsoft Visual Studio Build Tools.'
          : 'Kriya does not bundle C/C++ compilers. Install them via your Linux package manager (e.g. build-essential).',
      installerUrl: platform === 'darwin'
        ? 'https://developer.apple.com/xcode/resources/'
        : win
          ? 'https://visualstudio.microsoft.com/visual-cpp-build-tools/'
          : 'https://gcc.gnu.org/install/',
      installerLabel: platform === 'darwin'
        ? 'Apple Developer Tools'
        : win
          ? 'Visual Studio Build Tools'
          : 'GCC installation guide',
    },
  ];
}

// ---------------------------------------------------------------- prompt awareness one-liner

export function toolsPromptLine(
  view: Pick<ProgToolsView, 'platform' | 'tools' | 'notBundled'>,
): string {
  const ready: string[] = [];
  const installing: string[] = [];
  const missing: string[] = [];
  for (const t of view.tools) {
    if (t.state === 'ready') {
      const ver = t.version ? ` ${t.version}` : '';
      if (t.id === 'node') {
        ready.push(`node${ver}/npm/npx${t.source === 'bundled' ? ' (Kriya)' : ''}`);
      } else if (t.id === 'python') {
        ready.push(`python3${ver}${t.source === 'kriya' ? '/uv (uv venv/pip)' : ''}`);
      } else if (t.id === 'git') {
        ready.push(`git${ver}${t.source === 'kriya' ? (view.platform === 'win32' ? ' (Kriya MinGit)' : ' (Kriya portable)') : ''}`);
      }
    } else if (t.state === 'installing') {
      if (t.id === 'python') installing.push('python3/uv (installing in background)');
      else if (t.id === 'git') installing.push('git (installing portable git in background)');
    } else if (t.id === 'python') {
      missing.push('python3 (auto-installs when online; offer ~40 MB via programming_tools as fallback; do not run python3)');
    } else if (t.id === 'git') {
      if (view.platform === 'darwin') {
        missing.push('git (auto-installs portable git when online; offer via programming_tools as fallback; never run /usr/bin/git)');
      } else if (view.platform === 'win32') {
        missing.push('git (auto-installs MinGit when online; offer via programming_tools as fallback)');
      } else {
        missing.push('git (auto-installs portable git when online; offer via programming_tools as fallback)');
      }
    }
  }
  const parts = [`PATH tools: ${ready.join(', ') || 'none'}`];
  if (installing.length) parts.push(`installing: ${installing.join('; ')}`);
  if (missing.length) parts.push(`missing: ${missing.join('; ')}`);
  parts.push('not bundled: Swift/Xcode, Java, compilers (link official installer)');
  return parts.join('; ') + '.';
}

// ---------------------------------------------------------------- cached inventory view

let cachedView: { at: number; view: ProgToolsView } | null = null;
const CACHE_TTL_MS = 10_000;

export function invalidateToolsCache() {
  cachedView = null;
}

export function toolsView(opts: DetectOptions & { refresh?: boolean } = {}): ProgToolsView {
  const isDefault = Object.keys(opts).filter((k) => k !== 'refresh').length === 0;
  if (isDefault && !opts.refresh && cachedView && Date.now() - cachedView.at < CACHE_TTL_MS) {
    return cachedView.view;
  }
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const tools = [detectNode(opts), detectPython(opts), detectGit(opts)];
  const notBundled = detectNotBundled(opts);
  const st = readState(env, platform);
  // Auto-clear a pending offer once that tool is installed.
  let pendingOffer = st.pendingOffer ?? null;
  if (pendingOffer) {
    const match = tools.find((t) => t.id === pendingOffer!.tool);
    if (match?.state === 'ready') pendingOffer = null;
  }
  const autoErrors: Partial<Record<'python' | 'git', string>> = {};
  if (st.autoInstall?.pythonError && tools.find((t) => t.id === 'python')?.state === 'missing') {
    autoErrors.python = st.autoInstall.pythonError;
  }
  if (st.autoInstall?.gitError && tools.find((t) => t.id === 'git')?.state === 'missing') {
    autoErrors.git = st.autoInstall.gitError;
  }
  const view: ProgToolsView = {
    platform,
    arch,
    tools,
    notBundled,
    npmCacheDir: kriyaNpmCacheDir(env, platform),
    npmPrefixDir: kriyaNpmPrefixDir(env, platform),
    pythonDir: kriyaPythonDir(env, platform),
    minGitDir: kriyaMinGitDir(env, platform),
    portableGitDir: kriyaPortableGitDir(env, platform),
    nodeRule: NODE_PRECEDENCE_RULE,
    gitRule: GIT_PRECEDENCE_RULE,
    promptLine: toolsPromptLine({ platform, tools, notBundled }),
    pendingOffer,
    ...(Object.keys(autoErrors).length ? { autoInstallErrors: autoErrors } : {}),
  };
  if (isDefault) cachedView = { at: Date.now(), view };
  return view;
}

/** Stable fingerprint of installed programming tools for promptsetup.ts change detection. */
export function toolsFingerprint(): string {
  const v = toolsView();
  return v.tools.map((t) => `${t.id}:${t.state}:${t.source}:${t.version ?? ''}`).join('|');
}

// ---------------------------------------------------------------- 2. Install & remove Python via uv

export interface InstallUvOpts {
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  uvVersion?: string;
  uvPins?: Record<string, string>;
  timeoutMs?: number;
  dest?: string;
  downloadId?: string;
}

/** Download, checksum-verify (against both compiled pin and .sha256 sidecar), and install `uv` into ~/Kriya/bin. */
export async function installUv(o: InstallUvOpts = {}): Promise<string> {
  const platform = o.platform ?? process.platform;
  const arch = o.arch ?? process.arch;
  const env = o.env ?? process.env;
  const version = o.uvVersion ?? UV_VERSION;
  const pins = o.uvPins ?? UV_SHA256;
  const fetchImpl = o.fetchImpl ?? fetch;
  const timeoutMs = o.timeoutMs ?? 5 * 60_000;
  const asset = uvAsset(platform, arch, version);
  if (!asset) {
    throw new ToolInstallError(`Kriya can’t install uv for this computer (${platform} ${arch}): install Python from python.org`, 501);
  }
  const pinned = pins[asset.name]?.toLowerCase();
  if (!pinned) throw new ToolInstallError(`No checksum is pinned for ${asset.name}: Kriya won’t install it`, 501);

  const base = `${uvReleasesBase(env)}/${version}`;
  const dlId = o.downloadId;
  if (dlId) downloads.step(dlId, 'downloading', `Checking checksum for uv ${version}…`);
  const sidecarBuf = await downloadToolBytes(`${base}/${asset.name}.sha256`, 'uv', fetchImpl, timeoutMs);
  const sidecarHash = parseSingleSha256(sidecarBuf.toString('utf8'));
  if (!sidecarHash || sidecarHash !== pinned) {
    throw new ToolInstallError('uv’s published checksum doesn’t match the one Kriya expects: nothing was installed', 502);
  }

  if (dlId) downloads.step(dlId, 'downloading', `Downloading uv ${version}…`);
  const archive = await downloadToolBytes(`${base}/${asset.name}`, 'uv', fetchImpl, timeoutMs, (loaded, total) => {
    if (dlId) downloads.progress(dlId, loaded, total ?? 16 * 1024 * 1024, `Downloading uv ${version}…`);
  });

  if (dlId) downloads.step(dlId, 'installing', 'Verifying SHA-256 and unpacking uv…');
  if (sha256(archive) !== pinned) {
    throw new ToolInstallError('The uv download didn’t match its checksum: nothing was installed', 502);
  }
  const bin = asset.kind === 'zip' ? zipEntry(archive, asset.entry) : tarGzEntry(archive, asset.entry);
  if (!bin || !bin.length) throw new ToolInstallError('The uv archive contains no uv binary', 502);

  const pm = platform === 'win32' ? path.win32 : path;
  const dest = o.dest ?? pm.join(kriyaBinDir(env, platform), asset.exe);
  writeAtomic(dest, bin, 0o755);
  return dest;
}

export interface InstallPythonOpts extends InstallUvOpts {
  runUv?: (uvBin: string, args: string[], env: NodeJS.ProcessEnv) => Promise<{ stdout: string; stderr: string }>;
  probeVersion?: (bin: string, args?: string[]) => string | null;
}

function writePythonShims(pythonExe: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform) {
  const kBin = kriyaBinDir(env, platform);
  const pm = platform === 'win32' ? path.win32 : path;
  fs.mkdirSync(kBin, { recursive: true });
  if (platform === 'win32') {
    const body = `@echo off\r\n"${pythonExe}" %*\r\n`;
    writeAtomic(pm.join(kBin, 'python3.cmd'), Buffer.from(body, 'utf8'), 0o755);
    writeAtomic(pm.join(kBin, 'python.cmd'), Buffer.from(body, 'utf8'), 0o755);
  } else {
    const q = pythonExe.replace(/'/g, `'\\''`);
    const body = `#!/bin/sh\n# Kriya-managed Python shim (NAT-TOOLS1)\nexec '${q}' "$@"\n`;
    writeAtomic(path.join(kBin, 'python3'), Buffer.from(body, 'utf8'), 0o755);
    writeAtomic(path.join(kBin, 'python'), Buffer.from(body, 'utf8'), 0o755);
  }
}

let inFlightPython: Promise<{ version: string; uvVersion: string; pythonExe: string; uvBin: string }> | null = null;

/** Install uv (checksum-verified) + latest stable standalone CPython into Kriya's folder, expose on PATH. */
export async function installPython(o: InstallPythonOpts = {}): Promise<{ version: string; uvVersion: string; pythonExe: string; uvBin: string }> {
  const isDefaultRun = !o.env && !o.fetchImpl && !o.runUv;
  if (isDefaultRun && inFlightPython) return inFlightPython;

  const task = (async () => {
    const platform = o.platform ?? process.platform;
    const env = o.env ?? process.env;
    const version = o.uvVersion ?? UV_VERSION;
    const probeVersion = o.probeVersion ?? defaultProbeVersion;
    const pyDir = kriyaPythonDir(env, platform);
    const uvCache = (platform === 'win32' ? path.win32 : path).join(kriyaToolsDir(env, platform), 'uv-cache');

    pythonInstalling = true;
    invalidateToolsCache();
    downloads.start('tool:python', {
      kind: 'tool',
      name: 'Python (via uv)',
      bytesTotal: 40 * 1024 * 1024,
      step: `Downloading uv ${version}…`,
      retryTarget: '/api/one/tools/python/install',
    });

    try {
      const uvBin = await installUv({ ...o, downloadId: 'tool:python' });
      fs.mkdirSync(pyDir, { recursive: true });
      fs.mkdirSync(uvCache, { recursive: true });

      const uvEnv: NodeJS.ProcessEnv = {
        ...env,
        UV_PYTHON_INSTALL_DIR: pyDir,
        UV_CACHE_DIR: uvCache,
      };
      const runUv = o.runUv ?? (async (bin: string, args: string[], runEnv: NodeJS.ProcessEnv) => {
        const r = await execFileP(bin, args, { env: runEnv, timeout: 10 * 60_000, maxBuffer: 8 * 1024 * 1024 });
        return { stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? '') };
      });

      downloads.step('tool:python', 'installing', 'Installing latest stable Python via uv…');
      await runUv(uvBin, ['python', 'install', '--install-dir', pyDir], uvEnv);

      // `uv python find` reads UV_PYTHON_INSTALL_DIR from uvEnv (it does not accept `--install-dir`).
      const found = await runUv(uvBin, ['python', 'find', '--managed-python'], uvEnv);
      const pythonExe = found.stdout.trim().split(/\r?\n/)[0]?.trim() ?? '';
      if (!pythonExe || !fs.existsSync(pythonExe)) {
        throw new ToolInstallError('uv finished installing Python, but Kriya couldn’t locate the Python binary', 502);
      }

      writePythonShims(pythonExe, env, platform);
      const pyVer = probeVersion(pythonExe, ['--version']) || '3';
      updateState(
        (s) => {
          s.python = { version: pyVer, uvVersion: version, pythonExe, uvBin, installedAt: new Date().toISOString() };
          delete s.pythonRemovedByUserAt;
          if (s.autoInstall) delete s.autoInstall.pythonError;
          if (s.pendingOffer?.tool === 'python') s.pendingOffer = null;
        },
        env,
        platform,
      );
      if (env === process.env) activateProgTools({ env: process.env, platform });
      downloads.done('tool:python');
      invalidateToolsCache();
      setupChanged('progtools:python-installed');
      return { version: pyVer, uvVersion: version, pythonExe, uvBin };
    } catch (e) {
      downloads.fail('tool:python', e);
      throw e;
    } finally {
      pythonInstalling = false;
      invalidateToolsCache();
    }
  })();

  if (isDefaultRun) {
    inFlightPython = task.finally(() => {
      inFlightPython = null;
    });
    return inFlightPython;
  }
  return task;
}

/** Remove Kriya-managed Python + uv + shims (never touches a user's system Python). */
export function removePython(opts: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {}): { removed: boolean } {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const win = platform === 'win32';
  const pm = win ? path.win32 : path;
  const st = readState(env, platform);
  const kBin = kriyaBinDir(env, platform);
  const pyDir = kriyaPythonDir(env, platform);
  const hasAny = Boolean(st.python) || fs.existsSync(pyDir);
  if (!hasAny) {
    throw new ToolInstallError('Kriya didn’t install Python on this computer, so it can’t remove it from here.', 400);
  }
  fs.rmSync(pyDir, { recursive: true, force: true });
  for (const name of win ? ['python3.cmd', 'python.cmd', 'uv.exe'] : ['python3', 'python', 'uv']) {
    fs.rmSync(pm.join(kBin, name), { force: true });
  }
  updateState(
    (s) => {
      delete s.python;
      s.pythonRemovedByUserAt = new Date().toISOString();
      if (s.autoInstall) delete s.autoInstall.pythonError;
    },
    env,
    platform,
  );
  if (env === process.env) activateProgTools({ env: process.env, platform });
  invalidateToolsCache();
  setupChanged('progtools:python-removed');
  return { removed: true };
}

// ---------------------------------------------------------------- 3. Git (portable dugite-native on macOS/Linux & MinGit on Windows)

function portableGitSourceNotice(kind: 'dugite-native' | 'mingit', version: string, tag: string, url: string, sha: string): string {
  const releaseUrl =
    kind === 'mingit'
      ? `https://github.com/git-for-windows/git/releases/tag/${tag}`
      : `https://github.com/desktop/dugite-native/releases/tag/${tag}`;
  return [
    `Kriya One portable Git (${kind} ${tag}, Git ${version})`,
    '',
    'Kriya One does not link to Git: it downloads and runs this unmodified prebuilt binary',
    'as a separate executable in user space when no system/Homebrew/Apple CLT Git is present.',
    '',
    `Downloaded from: ${url}`,
    `SHA-256:         ${sha}`,
    '',
    'Licences:',
    '  - Git: GNU General Public License, version 2 only (GPL-2.0-only)',
    '    Full text: https://www.gnu.org/licenses/old-licenses/gpl-2.0.txt',
    `    Source:    https://github.com/git/git/tree/v${version}`,
    `  - Build / packaging (${kind}): ${releaseUrl}`,
    ...(kind === 'dugite-native'
      ? [
          '  - Bundled helpers (where included): Git LFS (MIT, https://github.com/git-lfs/git-lfs),',
          '    Git Credential Manager (MIT, https://github.com/git-ecosystem/git-credential-manager)',
        ]
      : ['  - Git for Windows build & MSYS2 runtime notices are included in this directory (LICENSE.txt / etc/).']),
    '',
  ].join('\n');
}

function writePortableGitShim(gitDir: string, shimPath: string) {
  const q = gitDir.replace(/'/g, `'\\''`);
  const body = [
    '#!/bin/sh',
    '# Kriya-managed portable Git shim (NAT-TOOLS2 · dugite-native)',
    `_g='${q}'`,
    'export GIT_EXEC_PATH="${GIT_EXEC_PATH:-$_g/libexec/git-core}"',
    'export GIT_TEMPLATE_DIR="${GIT_TEMPLATE_DIR:-$_g/share/git-core/templates}"',
    'if [ -z "${GIT_CONFIG_SYSTEM:-}" ] && [ -f "$_g/etc/gitconfig" ]; then',
    '  export GIT_CONFIG_SYSTEM="$_g/etc/gitconfig"',
    'fi',
    'if [ -z "${GIT_SSL_CAINFO:-}" ]; then',
    '  if [ -n "${NODE_EXTRA_CA_CERTS:-}" ] && [ -f "$NODE_EXTRA_CA_CERTS" ]; then',
    '    export GIT_SSL_CAINFO="$NODE_EXTRA_CA_CERTS"',
    '  elif [ -f "$_g/ssl/cacert.pem" ]; then',
    '    export GIT_SSL_CAINFO="$_g/ssl/cacert.pem"',
    '  fi',
    'fi',
    'unset _g',
    `exec '${q}/bin/git' "$@"`,
    '',
  ].join('\n');
  writeAtomic(shimPath, Buffer.from(body, 'utf8'), 0o755);
}

export interface InstallMinGitOpts {
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  version?: string;
  pins?: Record<string, string>;
  timeoutMs?: number;
  destDir?: string;
  probeVersion?: (bin: string, args?: string[]) => string | null;
}

let inFlightMinGit: Promise<{ version: string; dir: string; gitExe: string }> | null = null;

/** Windows-only: download, checksum-verify and unpack portable MinGit into ~/Kriya/tools/mingit. */
export async function installMinGit(o: InstallMinGitOpts = {}): Promise<{ version: string; dir: string; gitExe: string }> {
  const isDefaultRun = !o.env && !o.fetchImpl && !o.destDir;
  if (isDefaultRun && inFlightMinGit) return inFlightMinGit;

  const task = (async () => {
    const platform = o.platform ?? process.platform;
    const arch = o.arch ?? process.arch;
    const env = o.env ?? process.env;
    const version = o.version ?? MINGIT_VERSION;
    const pins = o.pins ?? MINGIT_SHA256;
    const fetchImpl = o.fetchImpl ?? fetch;
    const timeoutMs = o.timeoutMs ?? 5 * 60_000;
    const probeVersion = o.probeVersion ?? defaultProbeVersion;

    const asset = minGitAsset(platform, arch, version);
    if (!asset) {
      throw new ToolInstallError('Portable MinGit is only for Windows (x64 or arm64).', 501);
    }
    const pinned = pins[asset.name]?.toLowerCase();
    if (!pinned) throw new ToolInstallError(`No checksum is pinned for ${asset.name}: Kriya won’t install it`, 501);

    const destDir = o.destDir ?? kriyaMinGitDir(env, platform);
    const url = `${minGitReleasesBase(env)}/${asset.tag}/${asset.name}`;
    gitInstalling = true;
    invalidateToolsCache();
    downloads.start('tool:git', {
      kind: 'tool',
      name: 'Git (portable MinGit)',
      bytesTotal: asset.sizeBytes,
      step: `Downloading ${asset.name}…`,
      retryTarget: '/api/one/tools/git/install',
    });

    try {
      const archive = await downloadToolBytes(url, 'MinGit', fetchImpl, timeoutMs, (loaded, total) => {
        downloads.progress('tool:git', loaded, total ?? asset.sizeBytes, `Downloading ${asset.name}…`);
      });
      downloads.step('tool:git', 'installing', 'Verifying SHA-256 and unpacking MinGit…');
      if (sha256(archive) !== pinned) {
        throw new ToolInstallError('The MinGit download didn’t match its checksum: nothing was installed', 502);
      }

      const staging = `${destDir}.staging.${process.pid}`;
      fs.rmSync(staging, { recursive: true, force: true });
      try {
        extractZipToDir(archive, staging);
        fs.writeFileSync(path.join(staging, 'SOURCE.txt'), portableGitSourceNotice('mingit', version, asset.tag, url, pinned), 'utf8');
        fs.rmSync(destDir, { recursive: true, force: true });
        fs.mkdirSync(path.dirname(destDir), { recursive: true });
        fs.renameSync(staging, destDir);
      } catch (err) {
        fs.rmSync(staging, { recursive: true, force: true });
        throw err;
      }

      const gitExe = path.join(destDir, 'cmd', 'git.exe');
      if (!fs.existsSync(gitExe)) {
        fs.rmSync(destDir, { recursive: true, force: true });
        throw new ToolInstallError('The MinGit archive has no cmd/git.exe in it', 502);
      }
      const ver = probeVersion(gitExe, ['--version']) || version;
      updateState(
        (s) => {
          s.mingit = { version: ver, dir: destDir, gitExe, installedAt: new Date().toISOString() };
          delete s.gitRemovedByUserAt;
          if (s.autoInstall) delete s.autoInstall.gitError;
          if (s.pendingOffer?.tool === 'git') s.pendingOffer = null;
        },
        env,
        platform,
      );
      if (env === process.env) activateProgTools({ env: process.env, platform });
      downloads.done('tool:git');
      invalidateToolsCache();
      setupChanged('progtools:git-installed');
      return { version: ver, dir: destDir, gitExe };
    } catch (e) {
      downloads.fail('tool:git', e);
      throw e;
    } finally {
      gitInstalling = false;
      invalidateToolsCache();
    }
  })();

  if (isDefaultRun) {
    inFlightMinGit = task.finally(() => {
      inFlightMinGit = null;
    });
    return inFlightMinGit;
  }
  return task;
}

/** Remove Kriya-managed Windows portable MinGit. */
export function removeMinGit(opts: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; destDir?: string } = {}): { removed: boolean } {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const destDir = opts.destDir ?? kriyaMinGitDir(env, platform);
  const st = readState(env, platform);
  if (!st.mingit && !fs.existsSync(destDir)) {
    throw new ToolInstallError('Kriya didn’t install Git on this computer, so it can’t remove it from here.', 400);
  }
  fs.rmSync(destDir, { recursive: true, force: true });
  updateState(
    (s) => {
      delete s.mingit;
      s.gitRemovedByUserAt = new Date().toISOString();
      if (s.autoInstall) delete s.autoInstall.gitError;
    },
    env,
    platform,
  );
  if (env === process.env) activateProgTools({ env: process.env, platform });
  invalidateToolsCache();
  setupChanged('progtools:git-removed');
  return { removed: true };
}

export interface InstallPortableGitOpts {
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  version?: string;
  build?: string;
  pins?: Record<string, string>;
  timeoutMs?: number;
  destDir?: string;
  probeVersion?: (bin: string, args?: string[]) => string | null;
}

let inFlightPortableGit: Promise<{ version: string; dir: string; gitExe: string }> | null = null;

/**
 * Cross-OS portable Git installer:
 * - Windows: checksum-verified portable MinGit (`installMinGit`).
 * - macOS & Linux (x64 / arm64): checksum-verified `desktop/dugite-native` tarball (verified against both compiled
 *   `DUGITE_SHA256` pin and `.sha256` sidecar), unpacked in Node into `~/Kriya/tools/git` with a relocatable shim in
 *   `~/Kriya/tools/git/shim/git` and GPL-2.0-only notice + source links in `SOURCE.txt`.
 */
export async function installPortableGit(o: InstallPortableGitOpts = {}): Promise<{ version: string; dir: string; gitExe: string }> {
  const platform = o.platform ?? process.platform;
  if (platform === 'win32') return installMinGit(o);

  const isDefaultRun = !o.env && !o.fetchImpl && !o.destDir;
  if (isDefaultRun && inFlightPortableGit) return inFlightPortableGit;

  const task = (async () => {
    const arch = o.arch ?? process.arch;
    const env = o.env ?? process.env;
    const version = o.version ?? DUGITE_VERSION;
    const build = o.build ?? DUGITE_BUILD;
    const pins = o.pins ?? DUGITE_SHA256;
    const fetchImpl = o.fetchImpl ?? fetch;
    const timeoutMs = o.timeoutMs ?? 5 * 60_000;
    const probeVersion = o.probeVersion ?? defaultProbeVersion;

    const asset = portableGitAsset(platform, arch, version, build);
    if (!asset) {
      throw new ToolInstallError(`Kriya can’t install portable Git for this computer (${platform} ${arch}): install Git from git-scm.com`, 501);
    }
    const pinned = pins[asset.name]?.toLowerCase();
    if (!pinned) throw new ToolInstallError(`No checksum is pinned for ${asset.name}: Kriya won’t install it`, 501);

    const destDir = o.destDir ?? kriyaPortableGitDir(env, platform);
    const base = `${portableGitReleasesBase(env)}/${asset.tag}`;
    const url = `${base}/${asset.name}`;
    gitInstalling = true;
    invalidateToolsCache();
    downloads.start('tool:git', {
      kind: 'tool',
      name: 'Git (portable)',
      bytesTotal: asset.sizeBytes,
      step: `Checking checksum for Git ${version}…`,
      retryTarget: '/api/one/tools/git/install',
    });

    try {
      const sidecarBuf = await downloadToolBytes(`${url}.sha256`, 'Git', fetchImpl, timeoutMs);
      const sidecarHash = parseSingleSha256(sidecarBuf.toString('utf8'));
      if (!sidecarHash || sidecarHash !== pinned) {
        throw new ToolInstallError('Portable Git’s published checksum doesn’t match the one Kriya expects: nothing was installed', 502);
      }

      downloads.step('tool:git', 'downloading', `Downloading ${asset.name}…`);
      const archive = await downloadToolBytes(url, 'Git', fetchImpl, timeoutMs, (loaded, total) => {
        downloads.progress('tool:git', loaded, total ?? asset.sizeBytes, `Downloading ${asset.name}…`);
      });

      downloads.step('tool:git', 'installing', 'Verifying SHA-256 and unpacking portable Git…');
      if (sha256(archive) !== pinned) {
        throw new ToolInstallError('The portable Git download didn’t match its checksum: nothing was installed', 502);
      }

      const staging = `${destDir}.staging.${process.pid}`;
      fs.rmSync(staging, { recursive: true, force: true });
      try {
        extractTarGzToDir(archive, staging);
        if (!fs.existsSync(path.join(staging, 'bin', 'git'))) {
          throw new ToolInstallError('The portable Git archive has no bin/git in it', 502);
        }
        writePortableGitShim(destDir, path.join(staging, 'shim', 'git'));
        fs.writeFileSync(path.join(staging, 'SOURCE.txt'), portableGitSourceNotice('dugite-native', version, asset.tag, url, pinned), 'utf8');
        fs.rmSync(destDir, { recursive: true, force: true });
        fs.mkdirSync(path.dirname(destDir), { recursive: true });
        fs.renameSync(staging, destDir);
      } catch (err) {
        fs.rmSync(staging, { recursive: true, force: true });
        throw err;
      }

      const gitExe = path.join(destDir, 'shim', 'git');
      const ver = probeVersion(gitExe, ['--version']) || version;
      updateState(
        (s) => {
          s.portableGit = { version: ver, tag: asset.tag, dir: destDir, gitExe, installedAt: new Date().toISOString() };
          delete s.gitRemovedByUserAt;
          if (s.autoInstall) delete s.autoInstall.gitError;
          if (s.pendingOffer?.tool === 'git') s.pendingOffer = null;
        },
        env,
        platform,
      );
      if (env === process.env) activateProgTools({ env: process.env, platform });
      downloads.done('tool:git');
      invalidateToolsCache();
      setupChanged('progtools:git-installed');
      return { version: ver, dir: destDir, gitExe };
    } catch (e) {
      downloads.fail('tool:git', e);
      throw e;
    } finally {
      gitInstalling = false;
      invalidateToolsCache();
    }
  })();

  if (isDefaultRun) {
    inFlightPortableGit = task.finally(() => {
      inFlightPortableGit = null;
    });
    return inFlightPortableGit;
  }
  return task;
}

/** Remove Kriya-managed portable Git (MinGit on Windows, dugite-native on macOS/Linux). Never touches system Git. */
export function removePortableGit(opts: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; destDir?: string } = {}): { removed: boolean } {
  const platform = opts.platform ?? process.platform;
  if (platform === 'win32') return removeMinGit(opts);
  const env = opts.env ?? process.env;
  const destDir = opts.destDir ?? kriyaPortableGitDir(env, platform);
  const st = readState(env, platform);
  if (!st.portableGit && !fs.existsSync(destDir)) {
    throw new ToolInstallError('Kriya didn’t install Git on this computer, so it can’t remove it from here.', 400);
  }
  fs.rmSync(destDir, { recursive: true, force: true });
  updateState(
    (s) => {
      delete s.portableGit;
      s.gitRemovedByUserAt = new Date().toISOString();
      if (s.autoInstall) delete s.autoInstall.gitError;
    },
    env,
    platform,
  );
  if (env === process.env) activateProgTools({ env: process.env, platform });
  invalidateToolsCache();
  setupChanged('progtools:git-removed');
  return { removed: true };
}

/**
 * macOS only: explicitly launch Apple's Command Line Tools installer dialog (`xcode-select --install`) after the user
 * clicks Install. Never called automatically.
 */
export function triggerMacOsCltInstall(opts: {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  spawnImpl?: typeof spawnSync;
} = {}): { started: boolean; message: string } {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  if (platform !== 'darwin') {
    throw new ToolInstallError('Apple Command Line Tools apply only to macOS.', 400);
  }
  const run = opts.spawnImpl ?? spawnSync;
  const r = run('/usr/bin/xcode-select', ['--install'], { encoding: 'utf8', timeout: 10_000 });
  const stderr = String(r.stderr ?? '');
  updateState(
    (s) => {
      s.gitCltOfferedAt = new Date().toISOString();
      if (s.pendingOffer?.tool === 'git') s.pendingOffer = null;
    },
    env,
    platform,
  );
  invalidateToolsCache();
  if (/already installed/i.test(stderr)) {
    return { started: false, message: 'Apple Command Line Tools are already installed on this Mac.' };
  }
  return {
    started: true,
    message: 'Opened Apple’s Command Line Tools installer window (~1 GB). Follow Apple’s prompt to finish installing Git, then refresh this page.',
  };
}

export function dismissGitOffer(opts: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {}) {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  updateState(
    (s) => {
      s.gitCltDismissedAt = new Date().toISOString();
      if (s.pendingOffer?.tool === 'git') s.pendingOffer = null;
    },
    env,
    platform,
  );
  invalidateToolsCache();
}

// ---------------------------------------------------------------- on-demand offer flow (approval-free)

export function readPendingOffer(opts: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {}): ToolOffer | null {
  return readState(opts.env ?? process.env, opts.platform ?? process.platform).pendingOffer ?? null;
}

export function dismissToolOffer(opts: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {}) {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  updateState(
    (s) => {
      s.pendingOffer = null;
    },
    env,
    platform,
  );
  invalidateToolsCache();
}

export interface OfferResult {
  state: 'ready' | 'offered' | 'already-offered' | 'not-bundled' | 'manual';
  tool: string;
  message: string;
  settingsPath: string;
  installEndpoint?: string;
  installerUrl?: string;
  version?: string | null;
}

/**
 * Called by the assistant or a worker when it first needs a programming tool that isn't installed yet:
 * - python: records an approval-free pending offer ("This needs Python, install it? ~40 MB") and points to Settings.
 * - git: on macOS offers Apple Command Line Tools once (no silent trigger); on Windows offers portable MinGit (~35 MB).
 * - swift / xcode / java / compilers: explains plainly that Kriya does not bundle it and links the official installer.
 */
export function offerTool(
  requested: string,
  reason?: string,
  opts: DetectOptions = {},
): OfferResult {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const key = requested.trim().toLowerCase();
  const settingsPath = '/setup#settings/system/tools';

  if (key === 'python' || key === 'python3' || key === 'uv') {
    const py = detectPython(opts);
    if (py.state === 'ready') {
      return { state: 'ready', tool: 'python', version: py.version, message: `Python ${py.version ?? ''} is already installed (${py.sourceLabel}).`, settingsPath };
    }
    const message = 'This needs Python, install it? ~40 MB — installs uv and standalone Python into Kriya’s folder (checksum-verified, removable anytime in Settings → System → Programming tools).';
    updateState(
      (s) => {
        s.pendingOffer = {
          tool: 'python',
          message,
          sizeLabel: '~40 MB',
          ...(reason ? { reason: reason.slice(0, 200) } : {}),
          installKind: 'uv-python',
          createdAt: new Date().toISOString(),
        };
      },
      env,
      platform,
    );
    invalidateToolsCache();
    return { state: 'offered', tool: 'python', message, settingsPath, installEndpoint: '/api/one/tools/python/install' };
  }

  if (key === 'git') {
    const g = detectGit(opts);
    if (g.state === 'ready') {
      return { state: 'ready', tool: 'git', version: g.version, message: `Git ${g.version ?? ''} is already installed (${g.sourceLabel}).`, settingsPath };
    }
    const arch = opts.arch ?? process.arch;
    if (platform === 'win32') {
      const mg = minGitAsset(platform, arch);
      const sizeLabel = mg?.sizeLabel ?? '~38 MB';
      const message = `This needs Git, install portable MinGit? ${sizeLabel} — checksum-verified into Kriya’s folder (removable anytime in Settings → System → Programming tools).`;
      updateState(
        (s) => {
          s.pendingOffer = {
            tool: 'git',
            message,
            sizeLabel,
            ...(reason ? { reason: reason.slice(0, 200) } : {}),
            installKind: 'mingit',
            createdAt: new Date().toISOString(),
          };
        },
        env,
        platform,
      );
      invalidateToolsCache();
      return { state: 'offered', tool: 'git', message, settingsPath, installEndpoint: '/api/one/tools/git/install' };
    }
    const pg = portableGitAsset(platform, arch);
    if (pg) {
      const message = `This needs Git, install portable Git? ${pg.sizeLabel} — checksum-verified into Kriya’s folder without requiring Apple Command Line Tools or admin rights (removable anytime in Settings → System → Programming tools).`;
      updateState(
        (s) => {
          s.pendingOffer = {
            tool: 'git',
            message,
            sizeLabel: pg.sizeLabel,
            ...(reason ? { reason: reason.slice(0, 200) } : {}),
            installKind: 'portable-git',
            createdAt: new Date().toISOString(),
          };
        },
        env,
        platform,
      );
      invalidateToolsCache();
      return { state: 'offered', tool: 'git', message, settingsPath, installEndpoint: '/api/one/tools/git/install' };
    }
    return {
      state: 'manual',
      tool: 'git',
      message: 'Git is not installed on this computer. Install it via your package manager (e.g. `sudo apt install git`) or from https://git-scm.com/downloads.',
      settingsPath,
      installerUrl: 'https://git-scm.com/downloads',
    };
  }

  if (key === 'node' || key === 'npm' || key === 'npx') {
    const n = detectNode(opts);
    return {
      state: n.state === 'ready' ? 'ready' : 'manual',
      tool: 'node',
      version: n.version,
      message: n.state === 'ready'
        ? `Node.js ${n.version ?? ''} (node, npm, npx) is already available (${n.sourceLabel}).`
        : 'Node.js was not found. Install it from https://nodejs.org/.',
      settingsPath,
      installerUrl: 'https://nodejs.org/',
    };
  }

  const nb = detectNotBundled(opts);
  const match =
    key === 'swift' || key === 'xcode'
      ? nb.find((x) => x.id === 'swift')
      : key === 'java' || key === 'jdk' || key === 'javac'
        ? nb.find((x) => x.id === 'java')
        : ['gcc', 'g++', 'clang', 'cc', 'c', 'c++', 'cpp', 'make', 'cmake', 'compiler', 'compilers'].includes(key)
          ? nb.find((x) => x.id === 'compilers')
          : null;
  if (match) {
    if (match.installed) {
      return {
        state: 'ready',
        tool: match.id,
        version: match.version,
        message: `${match.name} ${match.version ?? ''} is already installed on this computer.`,
        settingsPath,
      };
    }
    return {
      state: 'not-bundled',
      tool: match.id,
      message: `${match.message} Official installer: ${match.installerUrl}`,
      settingsPath,
      installerUrl: match.installerUrl,
    };
  }

  return {
    state: 'not-bundled',
    tool: key,
    message: `Kriya does not bundle "${requested}". Install it from its official website and Kriya will pick it up on PATH.`,
    settingsPath,
  };
}

// ---------------------------------------------------------------- 5. Automatic first-start install (with background retry)

export interface AutoInstallOpts {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  arch?: string;
  exists?: (p: string) => boolean;
  xcodeSelectPath?: () => string | null;
  installPythonImpl?: () => Promise<unknown>;
  installGitImpl?: () => Promise<unknown>;
  retryDelaysMs?: number[];
  log?: (line: string) => void;
}

export interface AutoInstallOutcome {
  python: 'already' | 'installed' | 'skipped-removed' | 'unsupported' | 'failed';
  git: 'already' | 'installed' | 'skipped-removed' | 'unsupported' | 'failed';
  errors: Partial<Record<'python' | 'git', string>>;
}

function hasKriyaPythonInstalled(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  exists: (p: string) => boolean,
): boolean {
  const win = platform === 'win32';
  const pm = win ? path.win32 : path;
  const st = readState(env, platform);
  const kBin = kriyaBinDir(env, platform);
  const shim = pm.join(kBin, win ? 'python3.cmd' : 'python3');
  const uvBin = pm.join(kBin, win ? 'uv.exe' : 'uv');
  return Boolean(st.python?.pythonExe && exists(st.python.pythonExe) && exists(shim) && exists(uvBin));
}

/**
 * Ensure Python (uv + standalone CPython) and portable Git (when no user Git is present) are installed automatically
 * on first start, using the pinned + SHA-256 verified installers with NAT-PROG1 progress and zero user prompt.
 * Respects user removals in Settings (`pythonRemovedByUserAt` / `gitRemovedByUserAt`) and never throws on offline failure.
 */
export async function ensureDefaultProgTools(opts: AutoInstallOpts = {}): Promise<AutoInstallOutcome> {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const exists = opts.exists ?? defaultExists;
  const log = opts.log ?? ((l: string) => console.log(`[progtools] ${l}`));

  // Ensure Kriya's bin & tools directories exist early so nativeguard always mounts them read-only for workers.
  if (platform === process.platform) {
    try {
      fs.mkdirSync(kriyaBinDir(env, platform), { recursive: true });
      fs.mkdirSync(kriyaToolsDir(env, platform), { recursive: true });
    } catch {}
  }

  const outcome: AutoInstallOutcome = { python: 'already', git: 'already', errors: {} };
  const st = readState(env, platform);

  // 1. Python (uv + standalone CPython): always auto-install Kriya's managed copy unless already present or removed by user.
  if (hasKriyaPythonInstalled(env, platform, exists)) {
    outcome.python = 'already';
  } else if (st.pythonRemovedByUserAt) {
    outcome.python = 'skipped-removed';
  } else if (!uvAsset(platform, arch)) {
    outcome.python = 'unsupported';
  } else {
    try {
      log(`auto-installing Python (uv ${UV_VERSION} + standalone CPython)…`);
      if (opts.installPythonImpl) {
        await opts.installPythonImpl();
      } else {
        await installPython({ env, platform, arch });
      }
      outcome.python = 'installed';
      log('Python ready');
    } catch (e) {
      const msg = (e as Error)?.message || 'Python install failed';
      outcome.python = 'failed';
      outcome.errors.python = msg;
      updateState(
        (s) => {
          s.autoInstall = { ...(s.autoInstall ?? {}), pythonError: msg, updatedAt: new Date().toISOString() };
        },
        env,
        platform,
      );
      invalidateToolsCache();
      log(`Python auto-install deferred (${msg}); will retry later`);
    }
  }

  // 2. Git: prefer any existing real user Git (Homebrew / Apple CLT / system); otherwise auto-install portable Git.
  const gp = resolveGitPlacement({ env, platform, exists, xcodeSelectPath: opts.xcodeSelectPath });
  const stAfterPy = readState(env, platform);
  const canInstallGit = platform === 'win32' ? Boolean(minGitAsset(platform, arch)) : Boolean(portableGitAsset(platform, arch));
  if (gp.userPath || gp.kriyaExe) {
    outcome.git = 'already';
  } else if (stAfterPy.gitRemovedByUserAt) {
    outcome.git = 'skipped-removed';
  } else if (!canInstallGit) {
    outcome.git = 'unsupported';
  } else {
    try {
      log(`auto-installing portable Git (${platform === 'win32' ? `MinGit ${MINGIT_VERSION}` : `dugite-native ${DUGITE_VERSION}`})…`);
      if (opts.installGitImpl) {
        await opts.installGitImpl();
      } else {
        await installPortableGit({ env, platform, arch });
      }
      outcome.git = 'installed';
      log('Git ready');
    } catch (e) {
      const msg = (e as Error)?.message || 'Git install failed';
      outcome.git = 'failed';
      outcome.errors.git = msg;
      updateState(
        (s) => {
          s.autoInstall = { ...(s.autoInstall ?? {}), gitError: msg, updatedAt: new Date().toISOString() };
        },
        env,
        platform,
      );
      invalidateToolsCache();
      log(`Git auto-install deferred (${msg}); will retry later`);
    }
  }

  return outcome;
}

const DEFAULT_RETRY_DELAYS_MS = [2 * 60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000];

let autoInstallTimer: NodeJS.Timeout | null = null;
let autoInstallRunning: Promise<AutoInstallOutcome> | null = null;
let autoInstallStopped = false;

/** Stop any scheduled background auto-install retry timer (on shutdown or in tests). */
export function stopDefaultProgToolsAutoInstall() {
  autoInstallStopped = true;
  if (autoInstallTimer) {
    clearTimeout(autoInstallTimer);
    autoInstallTimer = null;
  }
}

/**
 * Launch background auto-install of Python and portable Git on first start (non-blocking, idempotent).
 * If either fails (e.g. offline), retries in the background with exponential backoff (`.unref()`'d timers).
 */
export function startDefaultProgToolsAutoInstall(opts: AutoInstallOpts = {}): Promise<AutoInstallOutcome> {
  if (autoInstallRunning && !opts.env && !opts.installPythonImpl && !opts.installGitImpl) {
    return autoInstallRunning;
  }
  autoInstallStopped = false;
  if (autoInstallTimer) {
    clearTimeout(autoInstallTimer);
    autoInstallTimer = null;
  }
  const delays = opts.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;

  const runAttempt = (attempt: number): Promise<AutoInstallOutcome> => {
    const p = ensureDefaultProgTools(opts).then((res) => {
      if (!autoInstallStopped && (res.python === 'failed' || res.git === 'failed') && attempt < delays.length) {
        const delay = delays[attempt]!;
        autoInstallTimer = setTimeout(() => {
          autoInstallTimer = null;
          if (!autoInstallStopped) void runAttempt(attempt + 1);
        }, delay);
        autoInstallTimer.unref?.();
      }
      return res;
    });
    if (!opts.env && !opts.installPythonImpl && !opts.installGitImpl) {
      autoInstallRunning = p.finally(() => {
        autoInstallRunning = null;
      });
      return autoInstallRunning;
    }
    return p;
  };

  return runAttempt(0);
}
