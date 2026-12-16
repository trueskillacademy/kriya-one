import { execFile, execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { downloads } from './downloads.ts';
import {
  downloadToolBytes,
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
  kriyaPythonDir,
  kriyaToolsDir,
} from './runtime.ts';
import { setupChanged } from './setupevents.ts';

// NAT-TOOLS1 · Programming tools for non-developer laptops:
//   1. Bundled Node.js (Node 24, or 22 on Intel Mac) exposed as node, npm and npx on the PATH of the assistant, its
//      workers and host workers, inside the guard, with npm's cache and global prefix inside Kriya's folder. Never
//      shadows a user's own newer or equal Node already on PATH (NODE_PRECEDENCE_RULE).
//   2. Python on demand via uv (MIT, single binary): checksum-verified uv + `uv python install` (latest stable
//      standalone CPython) into ~/Kriya/tools/python; shims for python3/python + uv in ~/Kriya/bin; NAT-PROG1 progress;
//      removable from Settings.
//   3. Git: on macOS detects whether Apple Command Line Tools are installed using `xcode-select -p` (NEVER running the
//      /usr/bin/git xcrun shim, which pops up Apple's modal dialog), and offers it once with a clear ~1 GB explanation;
//      on Windows offers checksum-verified portable MinGit unpacked into ~/Kriya/tools/mingit (removable).
//   4. Not bundled (Swift/Xcode, Java, C/C++ compilers): detected safely (never triggering macOS xcrun/java stubs),
//      reported plainly with official installer links.
//   5. Awareness: Setup and Settings → System list each tool (name, version, origin, Install/Remove); master and worker
//      prompts get one concise line (toolsPromptLine) listing what is on PATH and what is not.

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
  installKind: 'none' | 'uv-python' | 'mingit' | 'macos-clt' | 'manual';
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
  installKind: 'uv-python' | 'mingit' | 'macos-clt' | 'manual';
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
  nodeRule: string;
  promptLine: string;
  pendingOffer: ToolOffer | null;
}

/** Documented Node.js PATH precedence rule (also in docs/TOOLS.md and Settings). */
export const NODE_PRECEDENCE_RULE =
  'If you already have Node.js on PATH with the same or a newer version than Kriya’s bundled Node, Kriya keeps yours first and never shadows it. If you have no Node.js (or only an older version), Kriya puts its bundled Node.js first so node, npm and npx work immediately.';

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
): { name: string; tag: string } | null {
  if (platform !== 'win32') return null;
  const tag = version === MINGIT_VERSION ? MINGIT_TAG : `v${version}.windows.1`;
  if (arch === 'x64') return { name: `MinGit-${version}-64-bit.zip`, tag };
  if (arch === 'arm64') return { name: `MinGit-${version}-arm64.zip`, tag };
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

/**
 * Compute PATH + npm/uv environment variables for Kriya's server, master, workers and local host workers:
 * - Exposes bundled Node.js (node, npm, npx) respecting NODE_PRECEDENCE_RULE (never shadows a user's newer/equal node).
 * - Keeps npm cache and global prefix inside Kriya's own folder (zero writes to ~/.npm or system dirs).
 * - Exposes ~/Kriya/bin (uv, python3, python, gh) and Windows portable MinGit when installed.
 */
export function buildToolsEnv(opts: ToolsEnvOptions = {}): Record<string, string> {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const win = platform === 'win32';
  const pm = win ? path.win32 : path;
  const delim = win ? ';' : ':';
  const exists = opts.exists ?? defaultExists;

  const placement = resolveNodePlacement(opts);
  const rawPath = env.PATH || (win ? env.Path : '') || defaultSystemPath(platform, env);
  const kBin = kriyaBinDir(env, platform);
  const npmCache = kriyaNpmCacheDir(env, platform);
  const npmPrefix = kriyaNpmPrefixDir(env, platform);
  const npmGlobalBin = win ? npmPrefix : pm.join(npmPrefix, 'bin');
  const pythonDir = kriyaPythonDir(env, platform);
  const uvCache = pm.join(kriyaToolsDir(env, platform), 'uv-cache');
  const minGitCmd = pm.join(kriyaMinGitDir(env, platform), 'cmd');
  const minGitExe = pm.join(minGitCmd, 'git.exe');
  const hasMinGit = win && exists(minGitExe);

  const bundledKey = placement.bundledDir ? normPathKey(placement.bundledDir, platform) : '';
  const baseWithoutBundled = rawPath
    .split(delim)
    .filter(Boolean)
    .filter((d) => !bundledKey || normPathKey(d, platform) !== bundledKey);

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
  if (placement.position === 'before' && placement.bundledDir) push(placement.bundledDir);
  for (const d of baseWithoutBundled) push(d);
  if (placement.position === 'after' && placement.bundledDir) push(placement.bundledDir);
  if (hasMinGit) push(minGitCmd);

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
 * (`~/Kriya/bin`: uv, python3, python, gh), npm-global bin, and bundled Node.js (respecting NODE_PRECEDENCE_RULE) on
 * `PATH` so login profiles never strip them for shell-toolset or host workers.
 */
export function progToolsPathShellSnippet(opts: ToolsEnvOptions = {}): string {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  if (platform === 'win32') return '';
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const kBin = kriyaBinDir(env, platform);
  const npmGlobalBin = path.join(kriyaNpmPrefixDir(env, platform), 'bin');
  const placement = resolveNodePlacement({ ...opts, env, platform });
  // Only re-inject bundledDir after login profiles when it is an explicit KRIYA_NODE_BIN or inside Kriya's app folder
  // (never re-inject a developer's shared ~/.local/bin, which may also hold unrelated CLIs like claude).
  const appRoot = env.KRIYA_APP_ROOT || path.resolve(import.meta.dirname, '..');
  const dedicatedBundled = Boolean(placement.bundledDir) && (Boolean(env.KRIYA_NODE_BIN?.trim()) || insideAppDirs(placement.bundledDir, appRoot));
  const lines: string[] = [];
  const prepend = (d: string) => {
    if (!d) return;
    lines.push(`_kt_d=${q(d)}; case ":$PATH:" in *":$_kt_d:"*) ;; *) export PATH="$_kt_d\${PATH:+:$PATH}" ;; esac`);
  };
  const append = (d: string) => {
    if (!d) return;
    lines.push(`_kt_d=${q(d)}; case ":$PATH:" in *":$_kt_d:"*) ;; *) export PATH="\${PATH:+$PATH:}$_kt_d" ;; esac`);
  };
  if (dedicatedBundled && placement.position === 'before') prepend(placement.bundledDir);
  prepend(npmGlobalBin);
  prepend(kBin);
  if (dedicatedBundled && placement.position === 'after') append(placement.bundledDir);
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
    installHint: 'Downloads uv and the latest standalone Python (~40 MB, checksum-verified) into Kriya’s folder. Removable anytime.',
  };
}

export function detectGit(opts: DetectOptions = {}): ProgToolEntry {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const win = platform === 'win32';
  const pm = win ? path.win32 : path;
  const delim = win ? ';' : ':';
  const exists = opts.exists ?? defaultExists;
  const probeVersion = opts.probeVersion ?? defaultProbeVersion;
  const xcodeSelect = opts.xcodeSelectPath ?? defaultXcodeSelectPath;
  const st = readState(env, platform);

  if (gitInstalling) {
    return {
      id: 'git',
      name: 'Git',
      commands: ['git'],
      state: 'installing',
      version: null,
      source: 'kriya',
      sourceLabel: win ? 'Installing portable MinGit…' : 'Installing…',
      path: null,
      removable: false,
      installKind: win ? 'mingit' : platform === 'darwin' ? 'macos-clt' : 'manual',
    };
  }

  // 1. Windows Kriya-managed portable MinGit
  if (win) {
    const mgExe = pm.join(kriyaMinGitDir(env, platform), 'cmd', 'git.exe');
    if (exists(mgExe)) {
      const ver = st.mingit?.version || probeVersion(mgExe, ['--version']);
      return {
        id: 'git',
        name: 'Git',
        commands: ['git'],
        state: 'ready',
        version: ver,
        source: 'kriya',
        sourceLabel: 'Installed by Kriya (portable MinGit)',
        path: mgExe,
        removable: true,
        installKind: 'mingit',
        installSizeLabel: '~35 MB',
      };
    }
  }

  // 2. macOS: check non-shim paths first, then check `xcode-select -p` (NEVER execute /usr/bin/git shim without CLT!)
  if (platform === 'darwin') {
    const rawPath = env.PATH || defaultSystemPath(platform, env);
    const dirs = [...new Set(['/opt/homebrew/bin', '/usr/local/bin', ...rawPath.split(delim).filter(Boolean)])];
    for (const d of dirs) {
      if (d === '/usr/bin') continue;
      const cand = path.posix.join(d, 'git');
      if (exists(cand)) {
        const ver = probeVersion(cand, ['--version']);
        if (ver) {
          const origin = classifyPosixOrigin(cand, 'darwin');
          return {
            id: 'git',
            name: 'Git',
            commands: ['git'],
            state: 'ready',
            version: ver,
            source: origin.source,
            sourceLabel: origin.label,
            path: cand,
            removable: false,
            installKind: 'macos-clt',
          };
        }
      }
    }
    const cltDir = xcodeSelect();
    const cltGit = cltDir ? path.posix.join(cltDir, 'usr', 'bin', 'git') : null;
    if (cltDir && cltGit && exists(cltGit)) {
      const ver = cleanVersion(probeVersion('/usr/bin/git', ['--version']) || probeVersion(cltGit, ['--version']));
      return {
        id: 'git',
        name: 'Git',
        commands: ['git'],
        state: 'ready',
        version: ver,
        source: 'macos-clt',
        sourceLabel: 'Apple Command Line Tools',
        path: '/usr/bin/git',
        removable: false,
        installKind: 'macos-clt',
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
      installKind: 'macos-clt',
      installSizeLabel: '~1 GB',
      installHint: 'Git on macOS comes from Apple’s Command Line Tools (~1 GB). Clicking Install opens Apple’s installer window for you to confirm — Kriya never triggers it silently.',
      offerOnce: true,
      offerDismissed: Boolean(st.gitCltDismissedAt),
    };
  }

  // 3. Linux or Windows system Git
  const rawPath = env.PATH || (win ? env.Path : '') || defaultSystemPath(platform, env);
  const dirs = rawPath.split(delim).filter(Boolean);
  if (win) {
    const pf = env.ProgramFiles || 'C:\\Program Files';
    dirs.push(pm.join(pf, 'Git', 'cmd'));
  }
  const found = findBinInDirs(win ? ['git.exe'] : ['git'], dirs, platform, exists, [pm.join(kriyaMinGitDir(env, platform), 'cmd')]);
  if (found) {
    const ver = probeVersion(found, ['--version']);
    return {
      id: 'git',
      name: 'Git',
      commands: ['git'],
      state: 'ready',
      version: ver,
      source: 'system',
      sourceLabel: 'Installed on this computer',
      path: found,
      removable: false,
      installKind: win ? 'mingit' : 'manual',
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
    installKind: win ? 'mingit' : 'manual',
    installSizeLabel: win ? '~35 MB' : undefined,
    installHint: win
      ? 'Downloads portable MinGit (~35 MB, checksum-verified) into Kriya’s folder. Removable anytime.'
      : 'Install Git using your Linux package manager (e.g. sudo apt install git) or from git-scm.com.',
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
  const missing: string[] = [];
  for (const t of view.tools) {
    if (t.state === 'ready') {
      const ver = t.version ? ` ${t.version}` : '';
      if (t.id === 'node') {
        ready.push(`node${ver}/npm/npx${t.source === 'bundled' ? ' (Kriya)' : ''}`);
      } else if (t.id === 'python') {
        ready.push(`python3${ver}${t.source === 'kriya' ? '/uv (uv venv/pip)' : ''}`);
      } else if (t.id === 'git') {
        ready.push(`git${ver}${t.source === 'kriya' ? ' (Kriya MinGit)' : ''}`);
      }
    } else if (t.id === 'python') {
      missing.push('python3 (offer ~40 MB via programming_tools; do not run python3)');
    } else if (t.id === 'git') {
      if (view.platform === 'darwin') {
        missing.push('git (macOS Command Line Tools ~1 GB; offer once via programming_tools, never run /usr/bin/git)');
      } else if (view.platform === 'win32') {
        missing.push('git (offer MinGit ~35 MB via programming_tools)');
      } else {
        missing.push('git');
      }
    }
  }
  const parts = [`PATH tools: ${ready.join(', ') || 'none'}`];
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
  const view: ProgToolsView = {
    platform,
    arch,
    tools,
    notBundled,
    npmCacheDir: kriyaNpmCacheDir(env, platform),
    npmPrefixDir: kriyaNpmPrefixDir(env, platform),
    pythonDir: kriyaPythonDir(env, platform),
    minGitDir: kriyaMinGitDir(env, platform),
    nodeRule: NODE_PRECEDENCE_RULE,
    promptLine: toolsPromptLine({ platform, tools, notBundled }),
    pendingOffer,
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

      const found = await runUv(uvBin, ['python', 'find', '--managed-python', '--install-dir', pyDir], uvEnv);
      const pythonExe = found.stdout.trim().split(/\r?\n/)[0]?.trim() ?? '';
      if (!pythonExe || !fs.existsSync(pythonExe)) {
        throw new ToolInstallError('uv finished installing Python, but Kriya couldn’t locate the Python binary', 502);
      }

      writePythonShims(pythonExe, env, platform);
      const pyVer = probeVersion(pythonExe, ['--version']) || '3';
      updateState(
        (s) => {
          s.python = { version: pyVer, uvVersion: version, pythonExe, uvBin, installedAt: new Date().toISOString() };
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
    },
    env,
    platform,
  );
  if (env === process.env) activateProgTools({ env: process.env, platform });
  invalidateToolsCache();
  setupChanged('progtools:python-removed');
  return { removed: true };
}

// ---------------------------------------------------------------- 3. Git (Windows MinGit & macOS CLT)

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
      bytesTotal: 35 * 1024 * 1024,
      step: `Downloading ${asset.name}…`,
      retryTarget: '/api/one/tools/git/install',
    });

    try {
      const archive = await downloadToolBytes(url, 'MinGit', fetchImpl, timeoutMs, (loaded, total) => {
        downloads.progress('tool:git', loaded, total ?? 35 * 1024 * 1024, `Downloading ${asset.name}…`);
      });
      downloads.step('tool:git', 'installing', 'Verifying SHA-256 and unpacking MinGit…');
      if (sha256(archive) !== pinned) {
        throw new ToolInstallError('The MinGit download didn’t match its checksum: nothing was installed', 502);
      }

      const staging = `${destDir}.staging.${process.pid}`;
      fs.rmSync(staging, { recursive: true, force: true });
      try {
        extractZipToDir(archive, staging);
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
    if (platform === 'darwin') {
      if (g.offerDismissed) {
        return {
          state: 'already-offered',
          tool: 'git',
          message: 'Git on macOS needs Apple’s Command Line Tools (~1 GB). You can install it anytime from Settings → System → Programming tools or by running `xcode-select --install`.',
          settingsPath,
          installEndpoint: '/api/one/tools/git/install',
        };
      }
      const message = 'This needs Git. On macOS, Git comes from Apple’s Command Line Tools (~1 GB) and opens Apple’s installer window for you to confirm. Install it from Settings → System → Programming tools?';
      updateState(
        (s) => {
          s.gitCltOfferedAt = new Date().toISOString();
          s.pendingOffer = {
            tool: 'git',
            message,
            sizeLabel: '~1 GB',
            ...(reason ? { reason: reason.slice(0, 200) } : {}),
            installKind: 'macos-clt',
            createdAt: new Date().toISOString(),
          };
        },
        env,
        platform,
      );
      invalidateToolsCache();
      return { state: 'offered', tool: 'git', message, settingsPath, installEndpoint: '/api/one/tools/git/install' };
    }
    if (platform === 'win32') {
      const message = 'This needs Git, install portable MinGit? ~35 MB — checksum-verified into Kriya’s folder (removable anytime in Settings → System → Programming tools).';
      updateState(
        (s) => {
          s.pendingOffer = {
            tool: 'git',
            message,
            sizeLabel: '~35 MB',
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
    return {
      state: 'manual',
      tool: 'git',
      message: 'Git is not installed on this computer. Install it via your package manager (e.g. `sudo apt install git`) or from https://git-scm.com/downloads/linux.',
      settingsPath,
      installerUrl: 'https://git-scm.com/downloads/linux',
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
