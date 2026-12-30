import { execFile, spawn, spawnSync, type ChildProcess, type SpawnOptions } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { config, isNativeRuntime, paths } from './config.ts';
import { KRIYA_BWRAP, kriyaBwrapState, linuxSandboxDiagnosis, sandboxEnableCommand, sysPath, type LinuxSandboxDiagnosis } from './linuxsandbox.ts';
import { kriyaBinDir, kriyaCliPrefix, kriyaPythonDir, kriyaToolsDir } from './runtime.ts';
import { onPath } from './safeenv.ts';

// D13 · Native Worker Sandbox (Phase 1: Linux Bubblewrap + seccomp + systemd --user scopes; Phase 2: macOS Seatbelt).
// Platform-abstracted so Linux (bwrap), macOS (Seatbelt / sandbox-exec), and Phase 3 (Windows AppContainer) plug into
// the exact same NativeGuardBackend interface and policy plan.
//
// Security model matches Kriya Host (host/sandbox.go, host/sandbox_bwrap.go, host/sandbox_linux.go, host/limits.go):
//   - Files: read-write ONLY on the worker's folder, instance shared/tmp and user-approved RW shares; read-only on
//     system directories (/usr, /lib, /bin, /etc minus sensitive host files) and user-approved RO shares; $HOME is an
//     empty read-only tmpfs unless explicitly allowed subpaths are bound into it.
//   - Key files (alwaysBlockedPaths): strictly hidden everywhere (SSH/GPG keys, cloud credentials, git credentials,
//     browser profiles, password stores, Kriya's own secrets/vault/state/env, session agent sockets).
//   - Resource limits: wrapped in a transient `systemd-run --user --scope` unit (TasksMax=4096 liberal default,
//     optional MemoryMax) when available, for deterministic cgroup reaping with 0 orphan processes.
//   - Honest state (never silent downgrade): probes `bwrap` at startup; if Ubuntu 24.04 AppArmor blocks unprivileged
//     user namespaces, reports state='blocked' with the diagnosis (linuxsandbox.ts: the sysctl, the profile, the
//     probe's error) and the one command that fixes it (NAT-LNX1: `sudo sh …/kriya-native.sh sandbox-enable`, a
//     profile for Kriya's own root-owned bwrap copy), and refuses guarded execution unless the user explicitly sets
//     KRIYA_NATIVE_GUARD=unguarded.

const execFileP = promisify(execFile);

export type NativeGuardPlatform = 'linux' | 'darwin' | 'win32' | 'other';
export type NativeGuardBackendId = 'bwrap' | 'seatbelt' | 'appcontainer' | 'none';
export type BwrapProbeState = 'usable' | 'blocked' | 'missing' | 'unsupported';
export type SeatbeltProbeState = 'usable' | 'blocked' | 'missing' | 'unsupported';
export type NativeGuardMode = 'guard' | 'unguarded';
/**
 * S2: 'shell' guards one command shell (strictest, env scrubbed); 'engine' wraps a whole engine process (its
 * auth/config allowed, its MCP token kept); 'app' a Kriya tool-app backend (shell filesystem rules, its env kept).
 */
export type NativeGuardRole = 'shell' | 'engine' | 'app';

export interface NativeGuardCapabilities {
  platform: NativeGuardPlatform;
  available: boolean;
  backend: NativeGuardBackendId;
  mode: NativeGuardMode;
  bwrap: BwrapProbeState;
  seatbelt?: SeatbeltProbeState;
  seccomp: boolean;
  systemdScope: boolean;
  jobObject?: boolean;
  restrictedToken?: boolean;
  /** S7 (Windows): the strongest isolation kriya-win-guard can start (appcontainer | lowil | restricted | none). */
  winIsolation?: string;
  /** S7 (Windows): same-user file reads of non-granted files are actually denied (AppContainer only). */
  fileIsolation?: boolean;
  reason: string;
  hint: string;
  blockedPaths: string[];
  /** NAT-LNX1 (Linux): why bwrap can or can't start (the userns sysctl, the AppArmor profile, the probe) and the fix. */
  linux?: LinuxSandboxDiagnosis;
}

export interface NativeGuardLimits {
  tasksMax?: number;
  memoryMax?: string;
}

export interface NativeGuardPolicy {
  mode?: NativeGuardMode;
  rw?: string[];
  ro?: string[];
  blocked?: string[];
  limits?: NativeGuardLimits;
  /** Attach cBPF seccomp filter (Linux bwrap --seccomp). Default: true when arch supported. */
  seccomp?: boolean;
  /** Wrap in systemd-run --user --scope when available on Linux. Default: true. */
  useScope?: boolean;
  /** S2: what is guarded (default 'shell'). */
  role?: NativeGuardRole;
  /** S5: macOS only — let the sandbox reach securityd (an engine whose own sign-in is in the Keychain). Never for shells. */
  keychain?: boolean;
  /** S15: process-count cap applied with RLIMIT_NPROC inside the guard (0: platform default). */
  nproc?: number;
  /** S13: env names guarded commands may keep although they look like secrets (Settings → Secrets → "Commands may use this"). */
  passEnv?: string[];
  /** S13: env names that are always removed from guarded commands (the user's secrets by name). */
  scrubEnv?: string[];
  /**
   * NAT-SHELL1: the shell keeps the session's own UPA_TOKEN (S13 removes it otherwise): only for a session whose
   * toolset is "shell", whose tools and reports are the `kriya-tool` / `kriya` commands (they need the token).
   */
  passSessionToken?: boolean;
  /** S16: the worker folder itself is read-only (the master's folder: CLAUDE.md, memory/); rw subfolders come via rw. */
  cwdReadOnly?: boolean;
  /** S2: an engine plan's own sign-in files/folders, taken off the blocked list for that engine only (role 'engine'). */
  allowSecrets?: string[];
  /** LIVEREV1: nothing outside is reached: Linux a network of its own, macOS no outgoing connection but to `port` here. */
  offline?: { port: number };
}

export interface NativeGuardJob {
  id: string;
  cwd: string;
  tmpDir?: string;
  runtimeRw?: string[];
  runtimeRo?: string[];
  progs?: string[];
}

export interface NativeGuardPlan {
  id: string;
  platform: NativeGuardPlatform;
  backend: NativeGuardBackendId;
  mode: NativeGuardMode;
  home: string;
  cwd: string;
  rw: string[];
  ro: string[];
  runtimeRw: string[];
  runtimeRo: string[];
  blocked: string[];
  links: Record<string, string>;
  tmpDir: string;
  limits: { tasksMax: number; memoryMax: string };
  seccomp: boolean;
  useScope: boolean;
  scopeUnit?: string;
  /** S16: the worker folder is read-only (master). */
  cwdReadOnly?: boolean;
  /** S7: the strongest kriya-win-guard isolation probed when the plan was made (Windows). */
  winIsolation?: string;
  /** S2: 'shell' (default) or 'engine'. */
  role?: NativeGuardRole;
  /** S5: macOS Seatbelt may reach securityd (engine plans that need their Keychain sign-in only). */
  keychain?: boolean;
  /** S15: RLIMIT_NPROC soft cap applied inside the guard (0: none). */
  nproc?: number;
  /** S14: per-worker writable cache root (inside tmpDir). */
  cacheDir?: string;
  /** S13: env names kept / always removed for guarded commands. */
  passEnv?: string[];
  scrubEnv?: string[];
  /** NAT-SHELL1: the shell keeps the session's UPA_TOKEN (a "shell" toolset: kriya-tool / kriya need it). */
  passSessionToken?: boolean;
  /** LIVEREV1: see NativeGuardPolicy. */
  offline?: { port: number };
}

export interface NativeGuardCommand {
  file: string;
  args: string[];
  env: Record<string, string>;
  plan: NativeGuardPlan;
  seccompBuf?: Buffer;
  scopeUnit?: string;
  profilePath?: string;
  seatbeltProfile?: string;
}

export interface SeatbeltProfileOptions {
  cwd: string;
  tmpDir?: string;
  home?: string;
  rw?: string[];
  ro?: string[];
  runtimeRw?: string[];
  runtimeRo?: string[];
  blocked?: string[];
  agentHome?: string;
  env?: NodeJS.ProcessEnv;
}

/**
 * Platform backend contract:
 *   - Phase 1 (Linux): Bubblewrap (bwrap) + cBPF seccomp + systemd --user scope (implemented below)
 *   - Phase 2 (macOS): Seatbelt (`sandbox-exec -f <profile.sb>`) — hook registered below
 *   - Phase 3 (Windows): AppContainer / restricted token + Job Object — hook registered below
 */
export interface NativeGuardBackend {
  readonly id: NativeGuardBackendId;
  readonly platform: NativeGuardPlatform;
  probe(env?: NodeJS.ProcessEnv): NativeGuardCapabilities;
  buildCommand(plan: NativeGuardPlan, argv: string[], env: Record<string, string>, seccompFd?: number): NativeGuardCommand;
  reap?(unitOrId: string): Promise<void>;
}

// ---------------------------------------------------------------- constants & key files

/**
 * NAT-LNX1: the fix when Ubuntu's AppArmor userns restriction blocks bwrap. Not a profile for the system /usr/bin/bwrap
 * (that would loosen bwrap for every program): Kriya's own root-owned copy plus a profile for that path only.
 */
export const BWRAP_APPARMOR_FIX = sandboxEnableCommand();

export const DEFAULT_TASKS_MAX = 4096;
export const MIN_TASKS_MAX = 64;
export const MAX_TASKS_MAX = 65536;
export const MIN_MEMORY_BYTES = 256 * 1024 * 1024;
export const NATIVE_SCOPE_PREFIX = 'kriya-nw-';

const RE_MEM_PCT = /^([1-9][0-9]?|100)%$/;
const RE_MEM_SIZE = /^([1-9][0-9]{0,5})([KMGT])$/;
const RE_SCOPE_UNIT = /^kriya-nw-[a-zA-Z0-9._-]{1,64}\.scope$/;

export const KEY_FILES_COMMON: Record<string, string[]> = {
  'ssh-gpg': ['~/.ssh', '~/.gnupg'],
  claude: ['~/.claude/.credentials.json', '~/.config/claude-token.env'],
  git: ['~/.git-credentials', '~/.config/git/credentials', '~/.cache/git/credential', '~/.git-credential-cache', '~/.gcm', '~/.netrc'],
  kriya: ['~/.kriya-host', '~/.config/kriya-android-helper', '~/.config/kriya-release', '~/Kriya/backup'],
  browser: [
    '~/.config/google-chrome',
    '~/.config/chromium',
    '~/.config/BraveSoftware',
    '~/.config/microsoft-edge',
    '~/.mozilla',
    '~/.snap/firefox',
    '~/.snap/chromium',
  ],
  cloud: ['~/.aws', '~/.config/gcloud', '~/.azure', '~/.kube', '~/.pypirc'],
  passwords: ['~/.password-store', '~/.local/share/keyrings', '~/.config/1Password', '~/.config/Bitwarden'],
};

/** Phase 2 (macOS Seatbelt) key paths. */
export const KEY_FILES_DARWIN: string[] = [
  '~/Library/Keychains',
  '/Library/Keychains',
  '~/Library/Cookies',
  '~/Library/Safari',
  '~/Library/Application Support/Google/Chrome',
  '~/Library/Application Support/Firefox',
  '~/Library/Application Support/BraveSoftware',
  '~/Library/Application Support/Microsoft Edge',
  '~/Library/Application Support/1Password',
  '~/Library/Group Containers/2BUA8C4S2C.com.1password',
  '~/Library/Application Support/Bitwarden',
];

/** Phase 3 (Windows Job Object + Restricted Token) key paths. */
export const KEY_FILES_WIN32: string[] = [
  '~/AppData/Local/Google/Chrome',
  '~/AppData/Local/Google/Chrome/User Data',
  '~/AppData/Local/Microsoft/Edge',
  '~/AppData/Local/Microsoft/Edge/User Data',
  '~/AppData/Roaming/Mozilla/Firefox',
  '~/AppData/Local/BraveSoftware',
  '~/AppData/Local/1Password',
  '~/AppData/Roaming/Bitwarden',
];

/** Sensitive host system files masked even inside read-only /etc binds. */
export const SENSITIVE_SYSTEM_PATHS: string[] = ['/etc/shadow', '/etc/gshadow', '/etc/sudoers', '/etc/sudoers.d'];

/** Folders under those below with sockets of system services: not for a program that has no network (offline). */
const SERVICE_SOCKETS = ['/run/systemd/resolve', '/nix/var/nix/daemon-socket'];
const LINUX_SYSTEM_RO = ['/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libx32', '/etc', '/opt', '/snap', '/nix', '/run/systemd/resolve'];
export const SANDBOX_EXEC_BIN = '/usr/bin/sandbox-exec';

const DARWIN_SYSTEM_RO = [
  '/usr',
  '/bin',
  '/sbin',
  '/System',
  '/Library',
  '/Applications',
  '/opt/homebrew',
  '/usr/local',
  '/private/etc',
  '/etc',
  '/dev',
  '/private/var/db/timezone',
  '/var/db/timezone',
];

// ---------------------------------------------------------------- path helpers

export function detectPlatform(p: string = process.platform): NativeGuardPlatform {
  if (p === 'linux' || p === 'darwin' || p === 'win32') return p;
  return 'other';
}

const RE_WIN_ABS = /^(?:[A-Za-z]:[\\/]|\\\\)/;

function isWinStylePath(p: string): boolean {
  return RE_WIN_ABS.test(p);
}

function normPathForCompare(p: string, win = false): string {
  if (win || isWinStylePath(p)) {
    const cleaned = path.win32.normalize(p.replace(/\//g, '\\')).replace(/[\\]+$/, '');
    return (cleaned.endsWith(':') ? `${cleaned}\\` : cleaned).toLowerCase();
  }
  return path.resolve(p);
}

export function within(target: string, base: string): boolean {
  if (process.platform === 'win32' || isWinStylePath(target) || isWinStylePath(base)) {
    const t = normPathForCompare(target, true);
    const b = normPathForCompare(base, true);
    if (!t || !b) return false;
    if (b.endsWith('\\')) return t.startsWith(b);
    return t === b || t.startsWith(`${b}\\`);
  }
  const t = path.resolve(target);
  const b = path.resolve(base);
  if (b === '/') return t.startsWith('/');
  return t === b || t.startsWith(b + path.sep);
}

function underAny(target: string, dirs: string[]): boolean {
  const win = process.platform === 'win32' || isWinStylePath(target);
  return dirs.some((d) => within(target, d) && normPathForCompare(target, win) !== normPathForCompare(d, win));
}

function expandHome(p: string, homeDir: string, platform: NativeGuardPlatform = detectPlatform()): string {
  const s = p.trim();
  if (!s) return '';
  const win = platform === 'win32' || isWinStylePath(homeDir) || isWinStylePath(s);
  const pm = win ? path.win32 : path;
  if (s === '~') return pm.normalize(homeDir);
  if (s.startsWith('~/') || s.startsWith('~\\')) return pm.normalize(pm.join(homeDir, s.slice(2)));
  if (win) return isWinStylePath(s) ? pm.normalize(s.replace(/\//g, '\\')) : '';
  return path.isAbsolute(s) ? path.resolve(s) : '';
}

function dedupeSorted(list: string[]): string[] {
  return [...new Set(list.filter(Boolean))].sort();
}

function realPathSafe(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    // Walk up until an existing parent resolves (same pattern as host/sandbox.go realPath).
    let d = path.dirname(p);
    let rest = path.basename(p);
    while (d !== path.dirname(d)) {
      try {
        return path.join(fs.realpathSync(d), rest);
      } catch {
        rest = path.join(path.basename(d), rest);
        d = path.dirname(d);
      }
    }
    return path.resolve(p);
  }
}

export function isBlockedPath(p: string, blocked: string[]): boolean {
  return blocked.some((b) => within(p, b));
}

/**
 * The other Kriya One instances on this computer and their secrets: under ~/Kriya, $KRIYA_DIR (an absolute path: a
 * `--data` folder) and the folders ~/.config/kriya-one/*.dir name, as host/sandbox.go kriyaInstances (NAT-SEC3).
 */
function discoverKriyaInstanceSecrets(homeDir: string, kriyaDirEnv?: string): string[] {
  const out: string[] = [];
  const candidates = new Set<string>();
  const bases = new Set([path.join(homeDir, 'Kriya')]);
  const kd = kriyaDirEnv?.trim();
  if (kd && path.isAbsolute(kd)) bases.add(path.resolve(kd));
  for (const base of bases) {
    try {
      for (const e of fs.readdirSync(base)) candidates.add(path.join(base, e));
    } catch {}
  }
  const cfgDir = path.join(homeDir, '.config', 'kriya-one');
  try {
    for (const f of fs.readdirSync(cfgDir)) {
      if (!f.endsWith('.dir')) continue;
      const d = fs.readFileSync(path.join(cfgDir, f), 'utf8').trim();
      if (path.isAbsolute(d) && d.length < 400) candidates.add(d);
    }
  } catch {}
  for (const d of candidates) {
    // A fresh instance may have only `.one` yet (as host/sandbox.go counts it).
    const looksLikeKriya =
      fs.existsSync(path.join(d, 'kriya-one.env')) ||
      ['agent', 'data'].some((sub) => fs.existsSync(path.join(d, sub, 'state')) || fs.existsSync(path.join(d, sub, '.one')));
    if (!looksLikeKriya) continue;
    out.push(path.join(d, 'kriya-one.env'));
    for (const sub of ['agent', 'data']) {
      for (const secretDir of ['.one', 'state', 'tool-data', '.provision']) {
        out.push(path.join(d, sub, secretDir));
      }
      for (const stateSecret of ['vault', 'secrets.env', 'auth.json']) {
        out.push(path.join(d, sub, 'state', stateSecret));
      }
    }
  }
  return out;
}

/**
 * Every path strictly hidden from native workers (matching host/sandbox.go alwaysBlocked + sensitive host files).
 */
export function alwaysBlockedPaths(
  env: NodeJS.ProcessEnv = process.env,
  platform: NativeGuardPlatform = detectPlatform(),
  agentHome: string = paths.home,
): string[] {
  const win = platform === 'win32';
  const pm = win ? path.win32 : path;
  const homeRaw = win ? env.USERPROFILE || env.HOME || os.homedir() : env.HOME || os.homedir();
  const homeDir = win ? pm.normalize(homeRaw.replace(/\//g, '\\')) : path.resolve(homeRaw);
  const raw: string[] = [];
  for (const group of Object.values(KEY_FILES_COMMON)) raw.push(...group);
  if (platform === 'darwin') {
    raw.push(...KEY_FILES_DARWIN, '/etc/sudoers', '/etc/sudoers.d', '/private/etc/sudoers', '/private/etc/sudoers.d');
  }
  if (platform === 'win32') {
    raw.push(...KEY_FILES_WIN32);
    if (env.LOCALAPPDATA) {
      raw.push(
        pm.join(env.LOCALAPPDATA, 'Google', 'Chrome'),
        pm.join(env.LOCALAPPDATA, 'Microsoft', 'Edge'),
        pm.join(env.LOCALAPPDATA, 'BraveSoftware'),
        pm.join(env.LOCALAPPDATA, '1Password'),
      );
    }
    if (env.APPDATA) {
      raw.push(pm.join(env.APPDATA, 'Mozilla', 'Firefox'), pm.join(env.APPDATA, 'Bitwarden'));
    }
  }
  if (platform === 'linux') raw.push(...SENSITIVE_SYSTEM_PATHS);
  if (env.KRIYA_HOST_CLAUDE_TOKEN_FILE) raw.push(env.KRIYA_HOST_CLAUDE_TOKEN_FILE);

  // Every ~/.kriya-host* directory on this machine
  try {
    for (const e of fs.readdirSync(homeDir)) {
      if (e.startsWith('.kriya-host')) raw.push(pm.join(homeDir, e));
    }
  } catch {}

  // Current instance secrets/vault/state + any other Kriya instances (~/Kriya, $KRIYA_DIR, ~/.config/kriya-one/*.dir)
  const agentIsAbs = agentHome && (win ? isWinStylePath(agentHome) || path.isAbsolute(agentHome) : path.isAbsolute(agentHome));
  if (agentIsAbs) {
    for (const secretDir of ['.one', 'state', 'tool-data', '.provision']) {
      raw.push(pm.join(agentHome, secretDir));
    }
    for (const stateSecret of ['vault', 'secrets.env', 'auth.json']) {
      raw.push(pm.join(agentHome, 'state', stateSecret));
    }
    raw.push(pm.join(pm.dirname(agentHome), 'kriya-one.env'));
  }
  // NAT-VSC1: the VS Code on the canvas keeps its settings, state, extensions and their stored sign-ins here
  // (vscodeinstall.ts vscodeDataDir: KRIYA_VSCODE_HOME, else ~/Kriya/vscode, + data).
  raw.push(pm.join(env.KRIYA_VSCODE_HOME?.trim() ? pm.resolve(env.KRIYA_VSCODE_HOME.trim()) : pm.join(env.KRIYA_DIR?.trim() ? pm.resolve(env.KRIYA_DIR.trim()) : pm.join(homeDir, 'Kriya'), 'vscode'), 'data'));
  if (!win || process.platform === 'win32') raw.push(...discoverKriyaInstanceSecrets(homeDir, env.KRIYA_DIR));

  // Session doors (SSH/GPG agent sockets, session D-Bus, systemd user socket)
  if (env.SSH_AUTH_SOCK && path.isAbsolute(env.SSH_AUTH_SOCK)) raw.push(env.SSH_AUTH_SOCK);
  if (env.XDG_RUNTIME_DIR && path.isAbsolute(env.XDG_RUNTIME_DIR)) {
    for (const d of ['gnupg', 'keyring', 'gcr', 'bus', 'systemd', 'ssh-agent.socket', 'openssh_agent']) {
      raw.push(path.join(env.XDG_RUNTIME_DIR, d));
    }
  }

  const expanded = raw.map((p) => expandHome(p, homeDir, platform)).filter(Boolean);
  const withResolved = [...expanded];
  if (!win || process.platform === 'win32') {
    for (const p of expanded) {
      const r = realPathSafe(p);
      if (r !== p) withResolved.push(r);
    }
  }
  return dedupeSorted(withResolved);
}

// ---------------------------------------------------------------- resource limit validation (matching host/limits.go)

export function validateTasksMax(n: number | undefined): number {
  if (n === undefined || n === 0) return DEFAULT_TASKS_MAX;
  if (!Number.isInteger(n) || n < MIN_TASKS_MAX || n > MAX_TASKS_MAX) {
    throw new Error(`tasksMax must be between ${MIN_TASKS_MAX} and ${MAX_TASKS_MAX} (or 0 for default ${DEFAULT_TASKS_MAX})`);
  }
  return n;
}

export function validateMemoryMax(s: string | undefined): string {
  const v = String(s ?? '').trim();
  if (!v) return '';
  const low = v.toLowerCase();
  if (low === 'off' || low === 'none' || low === 'unlimited' || low === 'infinity') return '';
  const up = v.toUpperCase();
  const pct = up.match(RE_MEM_PCT);
  if (pct) {
    const n = Number(pct[1]);
    if (n < 10 || n > 95) throw new Error(`memoryMax percentage must be between 10% and 95% (got ${v})`);
    return `${n}%`;
  }
  const sz = up.match(RE_MEM_SIZE);
  if (sz) {
    const qty = Number(sz[1]);
    const mult = sz[2] === 'K' ? 1024 : sz[2] === 'M' ? 1024 ** 2 : sz[2] === 'G' ? 1024 ** 3 : 1024 ** 4;
    if (qty <= 0 || qty * mult < MIN_MEMORY_BYTES) throw new Error(`memoryMax size must be at least 256M (got ${v})`);
    return `${sz[1]}${sz[2]}`;
  }
  throw new Error(`memoryMax must be a percentage (10%-95%), a size (e.g. 4G, 512M), or off (got ${v})`);
}

export function resolveNativeLimits(override?: NativeGuardLimits, env: NodeJS.ProcessEnv = process.env): { tasksMax: number; memoryMax: string } {
  let tasksMax = DEFAULT_TASKS_MAX;
  let memoryMax = '';
  const envTasks = Number(env.KRIYA_NATIVE_TASKS_MAX || '');
  if (Number.isInteger(envTasks) && envTasks >= MIN_TASKS_MAX && envTasks <= MAX_TASKS_MAX) tasksMax = envTasks;
  if (env.KRIYA_NATIVE_MEMORY_MAX) {
    try {
      memoryMax = validateMemoryMax(env.KRIYA_NATIVE_MEMORY_MAX);
    } catch {}
  }
  if (override?.tasksMax !== undefined) tasksMax = validateTasksMax(override.tasksMax);
  if (override?.memoryMax !== undefined) memoryMax = validateMemoryMax(override.memoryMax);
  return { tasksMax, memoryMax };
}

// ---------------------------------------------------------------- Linux cBPF seccomp filter (x86_64 + arm64)

const BPF_LD = 0x00;
const BPF_W = 0x00;
const BPF_ABS = 0x20;
const BPF_JMP = 0x05;
const BPF_JEQ = 0x10;
const BPF_JGE = 0x30;
const BPF_K = 0x00;
const BPF_RET = 0x06;

export const SECCOMP_RET_ALLOW = 0x7fff0000;
export const SECCOMP_RET_EPERM = 0x00050000 | 1;

export const AUDIT_ARCH_X86_64 = 0xc000003e;
export const AUDIT_ARCH_AARCH64 = 0xc00000b7;

interface SockFilter {
  code: number;
  jt: number;
  jf: number;
  k: number;
}

const SECCOMP_TABLE: Record<string, { arch: number; ioctl: number; denied: number[] }> = {
  arm64: {
    arch: AUDIT_ARCH_AARCH64,
    ioctl: 29,
    denied: [
      219, // keyctl
      217, // add_key
      218, // request_key
      40, // mount
      39, // umount2
      41, // pivot_root
      265, // open_by_handle_at
      425, 426, 427, // io_uring_*
      442, // mount_setattr
      428, 429, 430, 431, 432, // open_tree..fspick
    ],
  },
  x64: {
    arch: AUDIT_ARCH_X86_64,
    ioctl: 16,
    denied: [
      250, // keyctl
      248, // add_key
      249, // request_key
      165, // mount
      166, // umount2
      155, // pivot_root
      304, // open_by_handle_at
      425, 426, 427, // io_uring_*
      442, // mount_setattr
      428, 429, 430, 431, 432, // open_tree..fspick
    ],
  },
};

/**
 * Build the classic BPF seccomp program for Bubblewrap (`bwrap --seccomp <fd>`), identical to host/sandbox_linux.go:
 * denies wrong-arch calls, x32 syscalls (x64), mount/pivot_root/open_by_handle_at/keyring/io_uring syscalls, and
 * terminal-injection ioctls (TIOCSTI / TIOCLINUX). Returns null on unsupported CPU architectures.
 */
/** Mount-family syscalls (mount, umount2, pivot_root, mount_setattr, open_tree..fspick): same numbers on both arches' tables. */
const MOUNT_FAMILY: Record<string, number[]> = { arm64: [40, 39, 41, 442, 428, 429, 430, 431, 432], x64: [165, 166, 155, 442, 428, 429, 430, 431, 432] };

/**
 * profile 'shell' (default): the full deny list. profile 'engine' (S2: a whole engine process): the mount family stays
 * allowed so the engine's own guarded shell can build its nested bwrap sandbox inside it (mount works only inside that
 * new user namespace); keyring, open_by_handle_at, io_uring and terminal injection stay denied.
 */
export function buildSeccompFilter(arch: string = process.arch, profile: NativeGuardRole = 'shell'): Buffer | null {
  const base = SECCOMP_TABLE[arch];
  if (!base) return null;
  const t = profile === 'engine' ? { ...base, denied: base.denied.filter((n) => !MOUNT_FAMILY[arch]!.includes(n)) } : base;
  const insns: SockFilter[] = [];
  const stmt = (code: number, k: number) => insns.push({ code, jt: 0, jf: 0, k });
  const jeq = (k: number, jt: number, jf: number) => insns.push({ code: BPF_JMP | BPF_JEQ | BPF_K, jt, jf, k });

  // Load seccomp_data.arch (offset 4); reject mismatched architecture.
  stmt(BPF_LD | BPF_W | BPF_ABS, 4);
  jeq(t.arch, 1, 0);
  stmt(BPF_RET | BPF_K, SECCOMP_RET_EPERM);

  // Load seccomp_data.nr (offset 0).
  stmt(BPF_LD | BPF_W | BPF_ABS, 0);
  if (arch === 'x64') {
    // Reject x32 ABI syscalls (bit 30 set).
    insns.push({ code: BPF_JMP | BPF_JGE | BPF_K, jt: 0, jf: 1, k: 0x40000000 });
    stmt(BPF_RET | BPF_K, SECCOMP_RET_EPERM);
  }
  for (const nr of t.denied) {
    jeq(nr, 0, 1);
    stmt(BPF_RET | BPF_K, SECCOMP_RET_EPERM);
  }
  // Reject ioctl(fd, TIOCSTI=0x5412 | TIOCLINUX=0x541C, ...)
  jeq(t.ioctl, 0, 5);
  stmt(BPF_LD | BPF_W | BPF_ABS, 24); // args[1] low 32 bits (request)
  jeq(0x5412, 2, 0);
  jeq(0x541c, 1, 0);
  stmt(BPF_RET | BPF_K, SECCOMP_RET_ALLOW);
  stmt(BPF_RET | BPF_K, SECCOMP_RET_EPERM);

  // Allow everything else.
  stmt(BPF_RET | BPF_K, SECCOMP_RET_ALLOW);

  const buf = Buffer.alloc(insns.length * 8);
  for (let i = 0; i < insns.length; i++) {
    const f = insns[i]!;
    buf.writeUInt16LE(f.code, i * 8);
    buf.writeUInt8(f.jt, i * 8 + 2);
    buf.writeUInt8(f.jf, i * 8 + 3);
    buf.writeUInt32LE(f.k >>> 0, i * 8 + 4);
  }
  return buf;
}

/** Write BPF bytes to an unlinked temp file and return an open readable FD (for `bwrap --seccomp <fd>`). */
export function openSeccompFd(buf: Buffer): number {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-seccomp-'));
  const file = path.join(dir, 'filter.bpf');
  fs.writeFileSync(file, buf, { mode: 0o600 });
  const fd = fs.openSync(file, 'r');
  try {
    fs.unlinkSync(file);
    fs.rmdirSync(dir);
  } catch {}
  return fd;
}

// ---------------------------------------------------------------- probes (bwrap + systemd --user scope)

export function bwrapBin(env: NodeJS.ProcessEnv = process.env): string {
  if (env.KRIYA_NATIVE_BWRAP) return env.KRIYA_NATIVE_BWRAP;
  // NAT-LNX1: Kriya's own copy (the one its AppArmor profile allows) when sandbox-enable installed it, root-owned.
  // Inside Kriya's own bwrap (the nested shell sandbox) root's files show as the overflow uid, so the copy the outer
  // guard ran (read-only here, /usr is bound read-only) is used as it is.
  const own = sysPath(KRIYA_BWRAP, env);
  if (process.platform === 'linux') {
    const st = kriyaBwrapState(own);
    if (st === 'installed' || (st === 'untrusted' && env.KRIYA_NATIVE_GUARD === 'bwrap')) return own;
  }
  return onPath('bwrap', env.PATH) || '';
}

export function systemdRunBin(env: NodeJS.ProcessEnv = process.env): string {
  if (env.KRIYA_NATIVE_SYSTEMD_RUN) return env.KRIYA_NATIVE_SYSTEMD_RUN;
  return onPath('systemd-run', env.PATH) || '';
}

export function systemctlBin(env: NodeJS.ProcessEnv = process.env): string {
  if (env.KRIYA_NATIVE_SYSTEMCTL) return env.KRIYA_NATIVE_SYSTEMCTL;
  return onPath('systemctl', env.PATH) || '';
}

export function probeBwrap(env: NodeJS.ProcessEnv = process.env): { state: BwrapProbeState; detail: string } {
  if (process.platform !== 'linux') return { state: 'unsupported', detail: `not Linux (${process.platform})` };
  const bin = bwrapBin(env);
  if (!bin || !fs.existsSync(bin)) return { state: 'missing', detail: 'bwrap not found on PATH' };
  const r = spawnSync(bin, ['--ro-bind', '/', '/', 'true'], { encoding: 'utf8', timeout: 5000, env });
  if (r.status === 0 && !r.error) return { state: 'usable', detail: '' };
  const msg = (r.stderr || r.stdout || r.error?.message || 'bwrap probe failed').trim().split('\n').pop() ?? 'bwrap probe failed';
  return { state: 'blocked', detail: msg };
}

/** How a program finds the user's session bus, which systemd-run needs. */
const SESSION_BUS = ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'] as const;
let scopeCache: { bin: string; at: number; ok: boolean } | null = null;

export function probeSystemdScope(env: NodeJS.ProcessEnv = process.env, refresh = false): boolean {
  if (process.platform !== 'linux') return false;
  if (env.KRIYA_NATIVE_NO_SCOPE === '1') return false;
  const bin = systemdRunBin(env);
  if (!bin || !fs.existsSync(bin)) return false;
  if (!refresh && scopeCache && scopeCache.bin === bin && Date.now() - scopeCache.at < 60_000) return scopeCache.ok;
  const r = spawnSync(bin, ['--user', '--scope', '--quiet', '--collect', '--', 'true'], { encoding: 'utf8', timeout: 5000, env });
  const ok = r.status === 0 && !r.error;
  scopeCache = { bin, at: Date.now(), ok };
  return ok;
}

export function scopeUnitName(id: string): string {
  const safe = id.replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 32) || 'worker';
  return `${NATIVE_SCOPE_PREFIX}${safe}-${Date.now()}.scope`;
}

export function systemdScopeArgs(unit: string, limits: { tasksMax: number; memoryMax: string }, argv: string[]): string[] {
  const tasks = validateTasksMax(limits.tasksMax);
  const mem = validateMemoryMax(limits.memoryMax);
  const args = ['--user', '--scope', '--quiet', '--collect', `--unit=${unit}`, '-p', `TasksMax=${tasks}`];
  if (mem) args.push('-p', `MemoryMax=${mem}`);
  args.push('--', ...argv);
  return args;
}

export async function reapNativeScope(unit: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  if (process.platform !== 'linux' || !unit) return;
  const normalized = unit.endsWith('.scope') ? unit : `${unit}.scope`;
  if (!RE_SCOPE_UNIT.test(normalized)) return;
  const bin = systemctlBin(env);
  if (!bin) return;
  await execFileP(bin, ['--user', 'stop', normalized], { timeout: 5000, env }).catch(() => {});
  await execFileP(bin, ['--user', 'reset-failed', normalized], { timeout: 3000, env }).catch(() => {});
}

// ---------------------------------------------------------------- bwrap command construction

function liveAllowed(ps: string[], blocked: string[]): string[] {
  const out: string[] = [];
  for (const p of ps) {
    try {
      const r = fs.realpathSync(p);
      if (!isBlockedPath(p, blocked) && !isBlockedPath(r, blocked)) out.push(r);
    } catch {
      if (!isBlockedPath(p, blocked)) out.push(p);
    }
  }
  return dedupeSorted(out);
}

function rootLinks(raw: string[], ro: string[], blocked: string[]): [string, string][] {
  const out: [string, string][] = [];
  const seen = new Set<string>();
  for (const p of raw) {
    if (seen.has(p) || underAny(p, ro) || ro.includes(p)) continue;
    try {
      const st = fs.lstatSync(p);
      if (!st.isSymbolicLink()) continue;
      const target = fs.readlinkSync(p);
      const real = fs.realpathSync(p);
      if (isBlockedPath(p, blocked) || isBlockedPath(real, blocked)) continue;
      if (!ro.includes(real) && !underAny(real, ro)) continue;
      seen.add(p);
      out.push([p, target]);
    } catch {}
  }
  return out;
}

/**
 * Build the bubblewrap CLI argument list for a resolved NativeGuardPlan (modeled on host/sandbox_bwrap.go).
 * Pure/deterministic for a given filesystem state so unit tests verify every bind, mask, and symlink.
 */
export function bwrapArgs(plan: NativeGuardPlan, argv: string[], seccompFd?: number): string[] {
  // Without a network, a socket of a system service is still a way out: the resolver answers names, the Nix daemon downloads.
  const ro = liveAllowed(plan.ro, plan.blocked).filter((p) => !(plan.offline && SERVICE_SOCKETS.some((s) => within(p, s))));
  const rw = liveAllowed(plan.rw, plan.blocked);
  const args: string[] = ['--die-with-parent', '--unshare-pid', '--unshare-ipc', '--unshare-uts', '--unshare-cgroup-try'];
  // S12: a guarded shell gets its own session (setsid): no controlling terminal to inject keystrokes into (TIOCSTI on
  // kernels < 6.2), even when seccomp is not applied. An engine keeps the pane's terminal (its TUI needs SIGWINCH).
  if ((plan.role ?? 'shell') !== 'engine') args.push('--new-session');
  if (plan.offline) args.push('--unshare-net');

  for (const p of ro) {
    if (p === '/dev' || p.startsWith('/proc') || within(p, plan.home)) continue;
    args.push('--ro-bind-try', p, p);
  }
  for (const [linkPath, target] of rootLinks(plan.ro, ro, plan.blocked)) {
    args.push('--symlink', target, linkPath);
  }

  args.push('--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp');

  // Empty tmpfs at $HOME so only explicitly allowed subpaths exist inside it, then remounted read-only below.
  args.push('--tmpfs', plan.home);

  for (const p of ro) {
    if (within(p, plan.home) && p !== plan.home) args.push('--ro-bind-try', p, p);
  }
  for (const p of plan.runtimeRo) {
    args.push('--ro-bind-try', p, p);
  }
  for (const p of rw) {
    args.push('--bind-try', p, p);
  }
  for (const p of plan.runtimeRw) {
    args.push('--bind-try', p, p);
  }

  if (plan.offline) for (const s of SERVICE_SOCKETS) if (underAny(s, ro) && fs.existsSync(s)) args.push('--tmpfs', s);

  // Strictly mask any blocked path that sits under any bound tree.
  const bound = [...rw, ...ro, ...plan.runtimeRo, ...plan.runtimeRw];
  const masked = new Set<string>();
  for (const blk of plan.blocked) {
    let st: fs.Stats;
    let real: string;
    try {
      st = fs.statSync(blk);
      real = fs.realpathSync(blk);
    } catch {
      continue;
    }
    if (masked.has(real)) continue;
    if (!underAny(blk, bound) && !underAny(real, bound)) continue;
    masked.add(real);
    if (!st.isDirectory()) {
      args.push('--ro-bind', '/dev/null', real);
      continue;
    }
    const inner = [...plan.runtimeRw, ...ro, ...plan.runtimeRo].filter((r) => within(r, real) && r !== real);
    args.push('--perms', inner.length ? '0111' : '0000', '--tmpfs', real);
    for (const r of inner) {
      args.push(plan.runtimeRw.includes(r) ? '--bind-try' : '--ro-bind-try', r, r);
    }
  }

  // Recreate symlinks inside $HOME whose resolved targets were bound above.
  for (const p of Object.keys(plan.links).sort()) {
    const r = plan.links[p]!;
    if (within(p, plan.home) && p !== plan.home && (rw.includes(r) || ro.includes(r)) && !underAny(p, [...rw, ...ro]) && !rw.includes(p) && !ro.includes(p)) {
      args.push('--symlink', r, p);
    }
  }
  args.push('--remount-ro', plan.home);

  args.push('--chdir', plan.cwd, '--setenv', 'TMPDIR', plan.tmpDir, '--setenv', 'TMP', plan.tmpDir, '--setenv', 'KRIYA_NATIVE_GUARD', 'bwrap');
  // S14: caches go to the worker's own writable folder ($HOME stays read-only).
  for (const [k, v] of Object.entries(cacheEnv(plan))) args.push('--setenv', k, v);
  if (seccompFd !== undefined) args.push('--seccomp', String(seccompFd));
  args.push('--', ...argv);
  return args;
}

// ---------------------------------------------------------------- S13/S14/S15/S6: what a guarded process gets

/** S14: toolchains installed in the user's home, made visible read-only to guarded commands. */
export const HOME_TOOLCHAINS = ['~/.nvm', '~/.volta', '~/.bun', '~/.deno', '~/.cargo/bin', '~/.rustup', '~/.local/bin', '~/.local/share/pnpm', '~/go/bin', '~/.pyenv', '~/.sdkman', '~/.npm-global'];

/** S14 + NAT-TOOLS1: per-worker writable caches & npm global prefix under its own tmp folder (inside Kriya's folder). */
export function cacheEnv(plan: Pick<NativeGuardPlan, 'tmpDir' | 'cacheDir' | 'platform'>): Record<string, string> {
  const pm = plan.platform === 'win32' ? path.win32 : path;
  const c = plan.cacheDir || pm.join(plan.tmpDir, '.cache');
  const npmCache = pm.join(c, 'npm');
  const npmPrefix = pm.join(c, 'npm-global');
  return {
    XDG_CACHE_HOME: c,
    npm_config_cache: npmCache,
    NPM_CONFIG_CACHE: npmCache,
    npm_config_prefix: npmPrefix,
    NPM_CONFIG_PREFIX: npmPrefix,
    NPM_CONFIG_UPDATE_NOTIFIER: 'false',
    PIP_CACHE_DIR: pm.join(c, 'pip'),
    PIP_REQUIRE_VIRTUALENV: '1',
    UV_CACHE_DIR: pm.join(c, 'uv'),
    UV_PYTHON_DOWNLOADS: 'never',
    GOCACHE: pm.join(c, 'go-build'),
    GOMODCACHE: pm.join(c, 'go-mod'),
    YARN_CACHE_FOLDER: pm.join(c, 'yarn'),
    npm_config_store_dir: pm.join(c, 'pnpm-store'),
    CARGO_TARGET_DIR: pm.join(c, 'cargo-target'),
    PYTHONPYCACHEPREFIX: pm.join(c, 'pycache'),
    CLANG_MODULE_CACHE_PATH: pm.join(c, 'clang'), // swiftc and clang; without it they can't even load Swift's own library
  };
}

/** S13: env names never passed to a guarded shell (Kriya's own tokens, platform and engine credentials). */
export const GUARD_SCRUB_ALWAYS = [
  'UPA_TOKEN',
  'KRIYA_TOOL_TOKEN',
  'KRIYA_ENGINE_KEY',
  'UPA_PASSWORD',
  'UPA_SSO_KEY',
  'UPA_LAUNCHPAD_TOKEN',
  'UPA_INBOUND_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'OPENAI_API_KEY',
  'CODEX_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'KRIYA_ONE_VAULT_KEY_FILE',
  'KRIYA_HOST_CLAUDE_TOKEN_FILE',
];
const RE_SECRETISH = /(TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|API_?KEY|PRIVATE_?KEY|CREDENTIAL|AUTH_KEY|ACCESS_KEY|SESSION_KEY)/i;
const SECRETISH_EXEMPT = new Set(['KRIYA_NATIVE_PLAN', 'KRIYA_NATIVE_GUARD', 'SSH_AUTH_SOCK', 'GPG_AGENT_INFO', 'GIT_ASKPASS', 'SSH_ASKPASS']);

/**
 * S13: the environment a guarded shell's commands get: Kriya's tokens, engine credentials, the user's secrets (by
 * name, plan.scrubEnv) and anything named like a secret are removed, except the names the user let commands use
 * (plan.passEnv). Kriya's own panel token never passes, whatever is allowed.
 */
export function scrubGuardedEnv(env: Record<string, string | undefined>, plan: Pick<NativeGuardPlan, 'passEnv' | 'scrubEnv' | 'passSessionToken'>): Record<string, string> {
  const pass = new Set((plan.passEnv ?? []).filter((n) => !['UPA_TOKEN', 'KRIYA_TOOL_TOKEN', 'KRIYA_ENGINE_KEY'].includes(n)));
  // NAT-SHELL1: the session's own token, and only that one, for a "shell" toolset's kriya-tool / kriya commands.
  if (plan.passSessionToken) pass.add('UPA_TOKEN');
  const always = new Set([...GUARD_SCRUB_ALWAYS, ...(plan.scrubEnv ?? [])]);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    if (pass.has(k)) {
      out[k] = v;
      continue;
    }
    if (always.has(k) || GUARD_SCRUB_ALWAYS.includes(k)) continue;
    if (RE_SECRETISH.test(k) && !SECRETISH_EXEMPT.has(k)) continue;
    out[k] = v;
  }
  return out;
}

/** S6: egress proxy env for a guarded process (loopback stays direct; the proxy refuses metadata / LAN / off-list). */
export function proxyEnv(url: string | undefined = process.env.KRIYA_EGRESS_PROXY_URL): Record<string, string> {
  if (!url) return {};
  const noProxy = 'localhost,127.0.0.1,::1';
  return { HTTP_PROXY: url, HTTPS_PROXY: url, ALL_PROXY: url, http_proxy: url, https_proxy: url, all_proxy: url, NO_PROXY: noProxy, no_proxy: noProxy, KRIYA_EGRESS_PROXY_URL: url };
}

/**
 * The full env for a guarded process: S13 scrub (shells only — an engine needs its own MCP token and endpoint key),
 * S14 caches, S6 proxy, and the guard's TMPDIR.
 */
export function guardedEnv(env: Record<string, string | undefined>, plan: NativeGuardPlan, proxyUrl: string | undefined = process.env.KRIYA_EGRESS_PROXY_URL): Record<string, string> {
  const role = plan.role ?? 'shell';
  const base: Record<string, string> = role === 'shell' ? scrubGuardedEnv(env, plan) : Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined));
  // An engine keeps the cache/config dirs its harness chose (e.g. OpenCode's XDG dirs); a shell always gets its own.
  const merged = role === 'engine' ? { ...cacheEnv(plan), ...base } : { ...base, ...cacheEnv(plan) };
  // NAT-TOOLS2: ensure guarded workers always see Kriya's managed Python install dir even if not inherited.
  if (!merged.UV_PYTHON_INSTALL_DIR) {
    merged.UV_PYTHON_INSTALL_DIR = kriyaPythonDir(env as NodeJS.ProcessEnv, plan.platform === 'other' ? process.platform : plan.platform);
  }
  // An AppContainer shell can't reach the loopback proxy (its internetClient capability already keeps it off the LAN).
  const proxy = plan.offline || (plan.platform === 'win32' && role === 'shell') ? {} : proxyEnv(proxyUrl);
  return { ...merged, ...proxy, TMPDIR: plan.tmpDir, TMP: plan.tmpDir, ...(plan.platform === 'win32' ? { TEMP: plan.tmpDir } : {}) };
}

/** S15: default process cap inside the guard. Linux counts per user namespace (bwrap's own), macOS per user. */
export function defaultNproc(platform: NativeGuardPlatform, env: NodeJS.ProcessEnv = process.env, tasksMax = DEFAULT_TASKS_MAX): number {
  const raw = (env.KRIYA_NATIVE_NPROC ?? '').trim();
  const n = Number(raw);
  if (raw && Number.isInteger(n) && n >= 0 && n <= MAX_TASKS_MAX) return n;
  if (platform === 'linux') return tasksMax;
  if (platform === 'darwin') return 512; // headroom over the user's current processes (nprocLimitFor)
  return 0; // Windows: the Job Object caps active processes (--max-procs)
}

/**
 * S15: the RLIMIT_NPROC soft cap to apply. Linux: bwrap's user namespace counts only the sandbox's processes, so the
 * cap is absolute. macOS counts every process of the user, so the cap is the user's current count + headroom.
 */
export function nprocLimitFor(plan: Pick<NativeGuardPlan, 'platform' | 'nproc'>, currentUserProcs?: number): number {
  const n = plan.nproc ?? 0;
  if (!n) return 0;
  if (plan.platform === 'darwin') return (currentUserProcs ?? countUserProcs()) + n;
  return n;
}

function countUserProcs(): number {
  try {
    const uid = typeof process.getuid === 'function' ? process.getuid() : -1;
    if (uid < 0) return 0;
    const r = spawnSync('/bin/ps', ['-U', String(uid), '-o', 'pid='], { encoding: 'utf8', timeout: 3000 });
    return r.status === 0 ? r.stdout.split('\n').filter((l) => l.trim()).length : 0;
  } catch {
    return 0;
  }
}

/** S15: run argv under a process-count cap (POSIX sh `ulimit -u`; falls back to the hard limit, never fails the run). */
export function nprocWrap(argv: string[], limit: number): string[] {
  if (!limit || limit < 1 || process.platform === 'win32') return argv;
  const n = Math.floor(limit);
  // bash/zsh spell RLIMIT_NPROC `-u`, dash (Debian/Ubuntu /bin/sh) `-p`.
  return ['/bin/sh', '-c', `ulimit -S -u ${n} 2>/dev/null || ulimit -S -p ${n} 2>/dev/null || ulimit -S -u "$(ulimit -H -u)" 2>/dev/null; exec "$@"`, 'kriya-nproc', ...argv];
}

// ---------------------------------------------------------------- plan resolution

function runtimeRootsOf(prog: string, env: NodeJS.ProcessEnv): string[] {
  if (!prog) return [];
  const found = path.isAbsolute(prog) ? prog : onPath(prog, env.PATH);
  if (!found) return [];
  try {
    const real = fs.realpathSync(found);
    const out = [path.dirname(real)];
    if (path.basename(out[0]!) === 'bin') out.push(path.dirname(out[0]!));
    const nm = `${path.sep}node_modules${path.sep}`;
    const idx = real.indexOf(nm);
    if (idx > 0) out.push(real.slice(0, idx));
    return out;
  } catch {
    return [];
  }
}

export function systemRoPaths(platform: NativeGuardPlatform = detectPlatform()): string[] {
  const cands = platform === 'darwin' ? DARWIN_SYSTEM_RO : platform === 'linux' ? LINUX_SYSTEM_RO : [];
  if (platform !== detectPlatform()) return [...cands];
  return cands.filter((p) => {
    try {
      fs.lstatSync(p);
      return true;
    } catch {
      return false;
    }
  });
}

/** NAT-WIN3: the guarded workers' tmp folders, under the agent's home beside (never inside) state/. */
export const NATIVE_TMP = 'native-tmp';

export function resolveNativeGuardPlan(
  job: NativeGuardJob,
  policy: NativeGuardPolicy = {},
  env: NodeJS.ProcessEnv = process.env,
  platform: NativeGuardPlatform = detectPlatform(),
  agentHome: string = paths.home,
  appRoot: string = config.appRoot,
): NativeGuardPlan {
  const win = platform === 'win32';
  const pm = win ? path.win32 : path;
  const homeRaw = win ? env.USERPROFILE || env.HOME || os.homedir() : env.HOME || os.homedir();
  const homeDir = win ? pm.normalize(homeRaw.replace(/\//g, '\\')) : path.resolve(homeRaw);
  const mode: NativeGuardMode = policy.mode ?? (env.KRIYA_NATIVE_GUARD === 'unguarded' ? 'unguarded' : 'guard');
  if (policy.offline && (mode !== 'guard' || (platform !== 'linux' && platform !== 'darwin'))) throw new Error('this computer has no guard that keeps a program off the network');
  const ownBlocked = (policy.blocked ?? []).map((p) => expandHome(p, homeDir, platform)).filter(Boolean);
  // S2: an engine may read its own sign-in (e.g. ~/.claude/.credentials.json for Claude Code); nothing else is unblocked.
  const unblock = policy.role === 'engine' ? (policy.allowSecrets ?? []).map((p) => expandHome(p, homeDir, platform)).filter(Boolean) : [];
  const blocked = dedupeSorted([
    ...alwaysBlockedPaths(env, platform, agentHome),
    ...ownBlocked,
    ...(win && process.platform !== 'win32' ? [] : ownBlocked.map((p) => realPathSafe(p))),
  ]).filter((b) => !unblock.some((u) => within(b, u)));

  const links: Record<string, string> = {};
  const addLink = (p: string, r: string) => {
    if (p !== r) links[p] = r;
  };

  const normAbs = (p: string) => (win ? pm.normalize(p.replace(/\//g, '\\')) : path.resolve(p));
  const resolveReal = (p: string) => (win && process.platform !== 'win32' ? normAbs(p) : realPathSafe(p));

  const cwdRaw = normAbs(job.cwd);
  const cwdReal = resolveReal(cwdRaw);
  if (isBlockedPath(cwdRaw, blocked) || isBlockedPath(cwdReal, blocked)) {
    throw new Error(`worker folder ${cwdRaw} is inside a blocked secret path`);
  }
  addLink(cwdRaw, cwdReal);

  // NAT-WIN3: the worker's tmp folder is NOT under state/ (always blocked): Windows' guard refuses a grant there
  // ("grant …\\state\\native-tmp\\master is inside …\\state"), which stopped every session on Windows. Its own folder
  // beside state/, with the same per-worker layout.
  const tmpDir = normAbs(job.tmpDir || pm.join(agentHome, NATIVE_TMP, job.id.replace(/[^a-zA-Z0-9._-]/g, '-')));
  if (isBlockedPath(tmpDir, blocked)) throw new Error(`the guarded worker's tmp folder ${tmpDir} is inside a blocked secret path`);
  const rw: string[] = policy.cwdReadOnly ? [tmpDir] : [cwdReal, tmpDir];
  const ro: string[] = [...systemRoPaths(platform), ...(policy.cwdReadOnly ? [cwdReal] : [])];

  for (const p of (policy.rw ?? []).map((x) => expandHome(x, homeDir, platform)).filter(Boolean)) {
    const r = resolveReal(p);
    if (isBlockedPath(p, blocked) || isBlockedPath(r, blocked)) {
      throw new Error(`${p} is a blocked secret path: a guarded worker cannot be granted it`);
    }
    addLink(p, r);
    rw.push(r);
  }
  for (const p of (policy.ro ?? []).map((x) => expandHome(x, homeDir, platform)).filter(Boolean)) {
    const r = resolveReal(p);
    if (isBlockedPath(p, blocked) || isBlockedPath(r, blocked)) {
      throw new Error(`${p} is a blocked secret path: a guarded worker cannot be granted it`);
    }
    addLink(p, r);
    ro.push(r);
  }

  const runtimeRo: string[] = [...(job.runtimeRo ?? [])];
  if (appRoot && fs.existsSync(appRoot)) runtimeRo.push(resolveReal(appRoot));
  // NAT-TOOLS2: bundled uv/Python/Git directory (when overridden via KRIYA_BUNDLED_TOOLS_DIR or living under
  // /tmp, e.g. an AppImage mount) goes in runtimeRo so it is mounted read-only AFTER --tmpfs /tmp and $HOME.
  if (env.KRIYA_BUNDLED_TOOLS_DIR?.trim()) {
    const bp = env.KRIYA_BUNDLED_TOOLS_DIR.trim();
    if ((!win || process.platform === 'win32') && fs.existsSync(bp)) {
      const br = resolveReal(bp);
      if (!isBlockedPath(bp, blocked) && !isBlockedPath(br, blocked)) {
        addLink(bp, br);
        runtimeRo.push(br);
      }
    }
  }
  for (const prog of [...(job.progs ?? []), process.execPath]) {
    for (const root of runtimeRootsOf(prog, env)) {
      if (!within(homeDir, root)) runtimeRo.push(root);
    }
  }

  // S14: toolchains in the user's home stay usable (read-only) so guarded builds find node/cargo/go/pyenv.
  // NAT-TOOLS1: Kriya's own managed bin & tools dirs (~/Kriya/bin, ~/Kriya/tools: uv, Python, MinGit, npm-global)
  // are also mounted read-only so guarded workers can execute them without modifying them.
  // ENGINE-CLI1: and ~/Kriya/cli, the engine CLIs Kriya installs itself: npm makes cli/bin/claude a link into cli/lib, and
  // a program's own roots (runtimeRootsOf) are only those of the link's target. On Windows npm puts claude.cmd, a file,
  // in cli itself, which those roots cover.
  const kriyaToolRoots = [
    kriyaBinDir(env, platform === 'other' ? process.platform : platform),
    kriyaToolsDir(env, platform === 'other' ? process.platform : platform),
    win ? '' : kriyaCliPrefix(env, platform === 'other' ? process.platform : platform),
  ];
  for (const p of kriyaToolRoots) {
    if (!p) continue;
    if ((!win || process.platform === 'win32') && !fs.existsSync(p)) continue;
    const r = resolveReal(p);
    if (isBlockedPath(p, blocked) || isBlockedPath(r, blocked)) continue;
    addLink(p, r);
    ro.push(r);
  }
  if (!win) {
    for (const t of HOME_TOOLCHAINS) {
      const p = expandHome(t, homeDir, platform);
      if (!p || !fs.existsSync(p)) continue;
      const r = resolveReal(p);
      if (isBlockedPath(p, blocked) || isBlockedPath(r, blocked)) continue;
      addLink(p, r);
      ro.push(r);
    }
  }

  // The worker's own tmp folder: bound explicitly so TMPDIR and the S14 caches exist.
  const runtimeRw = dedupeSorted([...(job.runtimeRw ?? []), tmpDir].map((p) => resolveReal(normAbs(p))));
  const limits = resolveNativeLimits(policy.limits, env);
  const role: NativeGuardRole = policy.role ?? 'shell';
  const useScope = platform === 'linux' && policy.useScope !== false && probeSystemdScope(env);
  const backend: NativeGuardBackendId = platform === 'linux' ? 'bwrap' : platform === 'darwin' ? 'seatbelt' : platform === 'win32' ? 'appcontainer' : 'none';

  return {
    id: job.id,
    platform,
    backend,
    mode,
    home: homeDir,
    cwd: cwdReal,
    rw: dedupeSorted(rw),
    ro: dedupeSorted(ro),
    runtimeRw,
    runtimeRo: dedupeSorted(runtimeRo),
    blocked,
    links,
    tmpDir,
    limits,
    seccomp: platform === 'linux' && policy.seccomp !== false && buildSeccompFilter() !== null,
    useScope,
    ...(useScope ? { scopeUnit: scopeUnitName(job.id) } : {}),
    role,
    // S5: only an engine plan that asks for it (its own Keychain sign-in) may reach securityd; never a shell.
    keychain: role === 'engine' && policy.keychain === true,
    nproc: policy.nproc ?? defaultNproc(platform, env, limits.tasksMax),
    cacheDir: pm.join(tmpDir, '.cache'),
    passEnv: [...new Set(policy.passEnv ?? [])],
    scrubEnv: [...new Set(policy.scrubEnv ?? [])],
    ...(policy.passSessionToken && role === 'shell' ? { passSessionToken: true } : {}),
    ...(policy.cwdReadOnly ? { cwdReadOnly: true } : {}),
    ...(policy.offline ? { offline: { port: policy.offline.port } } : {}),
    ...(platform === 'win32' && process.platform === 'win32' ? { winIsolation: nativeGuardStatus(false, env).winIsolation } : {}),
  };
}

/** Create the worker's tmp and cache folders (0700) before a guarded start. */
export function ensurePlanDirs(plan: Pick<NativeGuardPlan, 'tmpDir' | 'cacheDir'>): void {
  fs.mkdirSync(plan.tmpDir, { recursive: true, mode: 0o700 });
  if (plan.cacheDir) fs.mkdirSync(plan.cacheDir, { recursive: true, mode: 0o700 });
}

/** S4: thrown when a guarded run is wanted but the OS guard cannot run (never a silent unguarded fallback). */
export class NativeGuardUnavailableError extends Error {
  readonly hint: string;
  constructor(caps: Pick<NativeGuardCapabilities, 'reason' | 'hint'>) {
    super(
      `Kriya's native guard is unavailable (${caps.reason}), so workers are not started unprotected. ` +
        `${caps.hint ? `Fix: ${caps.hint} ` : ''}` +
        'To run without protection anyway, set KRIYA_NATIVE_GUARD=unguarded (Settings → Safety Shield → Command fence shows it in amber).',
    );
    this.name = 'NativeGuardUnavailableError';
    this.hint = caps.hint;
  }
}

/**
 * S4: fail closed. 'guard' when the OS guard is usable, 'unguarded' only on the explicit KRIYA_NATIVE_GUARD=unguarded
 * opt-in; otherwise throws NativeGuardUnavailableError with the exact fix.
 */
export function requireNativeGuard(env: NodeJS.ProcessEnv = process.env, caps?: NativeGuardCapabilities): NativeGuardMode {
  if (env.KRIYA_NATIVE_GUARD === 'unguarded') return 'unguarded';
  const c = caps ?? nativeGuardStatus(false, env);
  if (!c.available) throw new NativeGuardUnavailableError(c);
  return 'guard';
}

// ---------------------------------------------------------------- platform backend registry

const linuxBwrapBackend: NativeGuardBackend = {
  id: 'bwrap',
  platform: 'linux',
  probe(env = process.env): NativeGuardCapabilities {
    const mode: NativeGuardMode = env.KRIYA_NATIVE_GUARD === 'unguarded' ? 'unguarded' : 'guard';
    const bw = probeBwrap(env);
    const scope = probeSystemdScope(env);
    const seccomp = buildSeccompFilter() !== null;
    const blockedPaths = alwaysBlockedPaths(env, 'linux');
    if (bw.state === 'usable') {
      return {
        platform: 'linux',
        available: true,
        backend: 'bwrap',
        mode,
        bwrap: 'usable',
        seccomp,
        systemdScope: scope,
        reason: scope ? 'Bubblewrap + seccomp + systemd user scope ready' : 'Bubblewrap + seccomp ready (no systemd user scope)',
        hint: '',
        blockedPaths,
        linux: linuxSandboxDiagnosis(bwrapBin(env), bw, env),
      };
    }
    const linux = linuxSandboxDiagnosis(bwrapBin(env), bw, env);
    if (bw.state === 'missing') {
      return {
        platform: 'linux',
        available: false,
        backend: 'none',
        mode,
        bwrap: 'missing',
        seccomp,
        systemdScope: scope,
        reason: 'bubblewrap (bwrap) is not installed',
        hint: 'Install bubblewrap: sudo apt install bubblewrap (Debian/Ubuntu) or sudo dnf install bubblewrap (Fedora).',
        blockedPaths,
        linux,
      };
    }
    // NAT-LNX1: say which cause it is (Ubuntu's userns restriction, a profile written but not loaded, or another
    // error) and the one command for it; never run unguarded instead.
    return {
      platform: 'linux',
      available: false,
      backend: 'none',
      mode,
      bwrap: 'blocked',
      seccomp,
      systemdScope: scope,
      reason:
        linux.state === 'userns-restricted'
          ? `Ubuntu's AppArmor user-namespace restriction blocks bubblewrap (kernel.apparmor_restrict_unprivileged_userns=1; ${bw.detail})`
          : linux.state === 'profile-not-loaded'
            ? `bubblewrap still blocked: the AppArmor profile ${linux.profile?.file} is not loaded (${bw.detail})`
            : `bubblewrap could not start (${bw.detail})`,
      hint: linux.command || `bwrap failed: ${bw.detail}`,
      blockedPaths,
      linux,
    };
  },
  buildCommand(plan, argv, env, seccompFd): NativeGuardCommand {
    const bw = bwrapBin(env);
    if (!bw) throw new Error('bwrap is not installed on PATH');
    const seccompBuf = plan.seccomp ? buildSeccompFilter(process.arch, plan.role ?? 'shell') ?? undefined : undefined;
    const bwArgs = bwrapArgs(plan, nprocWrap(argv, nprocLimitFor(plan)), seccompBuf && seccompFd !== undefined ? seccompFd : undefined);
    const childEnv: Record<string, string> = { ...guardedEnv(env, plan), KRIYA_NATIVE_GUARD: 'bwrap' };
    if (plan.useScope && plan.scopeUnit) {
      const sd = systemdRunBin(env);
      if (sd) {
        // Whether there is a session bus was asked with Kriya's environment. A program that is started with less than that
        // (an app's copy) would leave systemd-run without it: systemd-run gets the way there, the program does not.
        const bus = Object.fromEntries(SESSION_BUS.filter((k) => process.env[k] && !childEnv[k]).map((k) => [k, process.env[k]!]));
        return {
          file: sd,
          args: systemdScopeArgs(plan.scopeUnit, plan.limits, [bw, ...Object.keys(bus).flatMap((k) => ['--unsetenv', k]), ...bwArgs]),
          env: { ...childEnv, ...bus },
          plan,
          seccompBuf,
          scopeUnit: plan.scopeUnit,
        };
      }
    }
    return { file: bw, args: bwArgs, env: childEnv, plan, seccompBuf };
  },
  async reap(unit) {
    await reapNativeScope(unit);
  },
};

// ---------------------------------------------------------------- macOS Seatbelt (sandbox-exec) backend (D13 Phase 2)

export function sandboxExecBin(env: NodeJS.ProcessEnv = process.env): string {
  if (env.KRIYA_NATIVE_SANDBOX_EXEC) return env.KRIYA_NATIVE_SANDBOX_EXEC;
  return SANDBOX_EXEC_BIN;
}

/**
 * Strictly escape a string for embedding inside an SBPL double-quoted string literal.
 * Rejects NUL bytes and unsupported ASCII control characters, and escapes backslashes, double quotes,
 * CR, LF, and tabs so hostile paths can never break out of SBPL string delimiters or inject rules.
 */
export function escapeSbplString(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    const code = s.charCodeAt(i);
    if (code === 0) throw new Error('SBPL string cannot contain NUL byte');
    if (ch === '\\') out += '\\\\';
    else if (ch === '"') out += '\\"';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (code < 0x20 || code === 0x7f) {
      throw new Error(`SBPL string contains unsupported control character (0x${code.toString(16).padStart(2, '0')})`);
    } else {
      out += ch;
    }
  }
  return out;
}

export function sbplQuote(s: string): string {
  return `"${escapeSbplString(s)}"`;
}

function darwinCanonicalVariants(p: string): string[] {
  const resolved = path.resolve(p);
  const out = [resolved];
  for (const prefix of ['/tmp', '/var', '/etc']) {
    if (resolved === prefix || resolved.startsWith(`${prefix}/`)) {
      out.push(`/private${resolved}`);
    } else if (resolved === `/private${prefix}` || resolved.startsWith(`/private${prefix}/`)) {
      out.push(resolved.slice('/private'.length));
    }
  }
  return out;
}

// S5: no com.apple.SecurityServer / com.apple.securityd.xpc here — securityd is the Keychain's door: a guarded shell
// that reaches it can read items made by the `security` CLI (Claude Code's sign-in, Kriya's vault key) without a
// prompt. TLS keeps working: certificate trust is trustd (com.apple.trustd.agent), not securityd.
export const SEATBELT_MACH_SERVICES = [
  'com.apple.system.opendirectoryd.libinfo',
  'com.apple.system.notification_center',
  'com.apple.logd',
  'com.apple.system.logger',
  'com.apple.coreservices.launchservicesd',
  'com.apple.trustd.agent',
  'com.apple.trustd',
  'com.apple.ocspd',
  'com.apple.cfprefsd.daemon',
  'com.apple.cfprefsd.agent',
  'com.apple.diagnosticd',
  'com.apple.analyticsd',
  'com.apple.FSEvents',
  'com.apple.dnssd.service',
  'com.apple.mDNSResponder',
  'com.apple.system.DirectoryService.libinfo_v1',
];

/** S5: the Keychain's mach services: only for an engine plan whose own sign-in lives in the Keychain (plan.keychain). */
export const SEATBELT_KEYCHAIN_SERVICES = ['com.apple.SecurityServer', 'com.apple.securityd.xpc'];
/** S5: Keychain CLIs a guarded shell may never run. */
export const SEATBELT_DENIED_EXEC = ['/usr/bin/security'];

/**
 * NAT-SEATBELT1: the user's git config files (relative to home). Without a read of them a guarded `git` exits 128
 * ("unable to access '~/.gitconfig': Operation not permitted"). Only these exact files are allowed, read-only, as
 * literals: never their folders (~/.config/git/credentials stays denied), never a write.
 */
// 0.5.7 (Mac gate): ~/.config/git/ignore too (git's default core.excludesFile; `git status` warned it could not read it).
export const SEATBELT_GIT_CONFIG_FILES: readonly string[] = ['.gitconfig', '.config/git/config', '.config/git/ignore'];

/** NAT-SEATBELT1: the exact git config files a guarded worker may read (plus a symlink's target file, unless blocked). */
function seatbeltGitConfigLiterals(homeDir: string, blocked: string[]): string[] {
  const out: string[] = [];
  for (const rel of SEATBELT_GIT_CONFIG_FILES) {
    const p = path.join(homeDir, rel);
    if (isBlockedPath(p, blocked)) continue;
    out.push(p);
    let real = '';
    try {
      real = fs.realpathSync(p);
    } catch {}
    // A dotfiles-repo symlink: allow the target FILE only (never its folder), and never into a blocked secret path.
    if (real && real !== p && !isBlockedPath(real, blocked)) {
      try {
        if (fs.statSync(real).isFile()) out.push(real);
      } catch {}
    }
  }
  return [...new Set(out.flatMap(darwinCanonicalVariants))];
}

/**
 * MACGUARD1: the browser builds Playwright downloads (~/Library/Caches/ms-playwright/<browser>-<revision>), so a guarded
 * worker can check a web page in a headless browser. Read-only, and only these folders: whatever else is there (a tool's
 * browser profile such as mcp-chrome-*, with cookies and sign-ins) stays denied, and so does the listing of the folder.
 */
export const SEATBELT_BROWSER_BUILD = /^(chromium|chromium_headless_shell|firefox|webkit|ffmpeg)-\d+$/;

function seatbeltBrowserBuilds(homeDir: string, blocked: string[]): string[] {
  const root = path.join(homeDir, 'Library', 'Caches', 'ms-playwright');
  try {
    // Real folders only (a Dirent of a symlink is not a directory): a link could lead anywhere.
    const builds = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && SEATBELT_BROWSER_BUILD.test(e.name));
    return dedupeSorted(liveAllowed(builds.map((e) => realPathSafe(path.join(root, e.name))), blocked).flatMap(darwinCanonicalVariants));
  } catch {
    return [];
  }
}

/**
 * MACGUARD1 · The arguments of a guarded /bin/bash on macOS without the user's start files. Engines start their shell as
 * a login shell (`-c -l <command>`), which reads ~/.profile: the guard refuses that (it can hold keys), so every command
 * printed "~/.profile: Operation not permitted". A login shell still gets the system's /etc/profile (PATH: path_helper).
 */
export function bashArgsWithoutUserStartFiles(args: string[]): string[] {
  const clean = ['--noprofile', '--norc'];
  const rest: string[] = [];
  let login = false;
  let i = 0;
  for (; i < args.length && /^[-+]./.test(args[i]!) && args[i] !== '--'; i++) {
    const a = args[i]!;
    if (a === '--login') login = true;
    else if (/^-[a-zA-Z]*l[a-zA-Z]*$/.test(a)) {
      login = true;
      if (a !== '-l') rest.push(a.replace('l', ''));
    } else rest.push(a);
    if (/^[-+][a-zA-Z]*[oO]$/.test(a) && i + 1 < args.length) rest.push(args[++i]!); // -o / -O take a name
  }
  const plain = [...clean, ...rest, ...args.slice(i)];
  return login ? [...clean, '-c', '[ -r /etc/profile ] && . /etc/profile; exec /bin/bash "$@"', 'bash', ...plain] : plain;
}

/**
 * Generate a macOS Seatbelt SBPL `(version 1)` profile enforcing:
 *   - `(deny default)` + explicit `(deny file-write*)`
 *   - read-only access on system directories and approved RO shares
 *   - read-write access ONLY on worker `cwd`, worker private `tmpDir`, instance runtimeRw dirs, and approved RW shares
 *     (NEVER blanket `/tmp` or `/private/tmp` so workers cannot write into other processes' temp folders)
 *   - explicit `(deny file-read* file-write* ...)` on all key files (SSH/GPG/cloud/git, Keychains, Safari/Chrome/Brave/Firefox/Edge,
 *     Cookies, password managers, and Kriya's own `state/vault`, `state/secrets.env`, `state/auth.json`, `.one`, `kriya-one.env`)
 *   - open network with `(deny network-outbound (subpath ...))` on blocked paths (session sockets / agent doors)
 */
export function buildSeatbeltProfile(planOrOpts: NativeGuardPlan | SeatbeltProfileOptions): string {
  const isPlan = 'platform' in planOrOpts && 'backend' in planOrOpts;
  const keychain = isPlan && planOrOpts.keychain === true && planOrOpts.role === 'engine';
  const env = isPlan ? process.env : (planOrOpts.env ?? process.env);
  const homeDir = path.resolve(planOrOpts.home || env.HOME || os.homedir());
  const agentHome = isPlan ? paths.home : (planOrOpts.agentHome ?? paths.home);
  const blockedRaw = isPlan
    ? planOrOpts.blocked
    : dedupeSorted([
        ...alwaysBlockedPaths(env, 'darwin', agentHome),
        ...(planOrOpts.blocked ?? []).map((p) => expandHome(p, homeDir)).filter(Boolean),
      ]);
  const blocked = dedupeSorted(blockedRaw.flatMap(darwinCanonicalVariants));

  const cwdReal = realPathSafe(path.resolve(planOrOpts.cwd));
  if (isBlockedPath(path.resolve(planOrOpts.cwd), blocked) || isBlockedPath(cwdReal, blocked)) {
    throw new Error(`worker folder ${planOrOpts.cwd} is inside a blocked secret path`);
  }

  const tmpDirRaw = planOrOpts.tmpDir ? path.resolve(planOrOpts.tmpDir) : '';
  const tmpDir = tmpDirRaw ? realPathSafe(tmpDirRaw) : '';
  const roRaw = planOrOpts.ro ?? DARWIN_SYSTEM_RO;
  const rwRaw = isPlan
    ? planOrOpts.rw
    : [cwdReal, ...(planOrOpts.rw ?? []).map((p) => expandHome(p, homeDir)).filter(Boolean)];
  const runtimeRoRaw = planOrOpts.runtimeRo ?? [];
  const runtimeRwRaw = planOrOpts.runtimeRw ?? [];

  // Keep tmpDir separated when it lives under a blocked parent (e.g. an explicit tmpDir under agent/state/) so it can be allowed
  // narrowly after the general blocked denies while keeping agent/state/{vault,secrets.env,auth.json} strictly denied.
  // Never grant blanket write access to `/tmp` or `/private/tmp` — only the worker's own private tmpDir is writable.
  const tmpVariants = new Set<string>([
    ...(tmpDirRaw ? darwinCanonicalVariants(tmpDirRaw) : []),
    ...(tmpDir ? darwinCanonicalVariants(tmpDir) : []),
  ]);
  const rwGeneral = rwRaw.filter((p) => !tmpDir || !tmpVariants.has(path.resolve(p)));
  const roAllowed = dedupeSorted(liveAllowed(roRaw, blocked).flatMap(darwinCanonicalVariants));
  const cwdRo = isPlan && planOrOpts.cwdReadOnly === true;
  const rwAllowed = dedupeSorted(
    liveAllowed([...(cwdRo ? [] : [cwdReal]), ...rwGeneral.filter((p) => !cwdRo || realPathSafe(path.resolve(p)) !== cwdReal)], blocked).flatMap(darwinCanonicalVariants),
  );
  const runtimeRoAllowed = dedupeSorted(liveAllowed(runtimeRoRaw, blocked).flatMap(darwinCanonicalVariants));
  const runtimeRwAllowed = dedupeSorted(
    [...runtimeRwRaw.map((p) => realPathSafe(path.resolve(p))), ...(tmpDir ? [tmpDir] : [])].flatMap(darwinCanonicalVariants),
  );

  const lines: string[] = [
    '(version 1)',
    '(deny default)',
    '(deny file-write*)',
    '(allow process-exec process-fork)',
    '(allow signal (target same-sandbox))',
    '(allow process-info* (target same-sandbox))',
    '(allow sysctl-read)',
    '(allow file-read-metadata)',
    '(allow pseudo-tty)',
    '(allow ipc-posix-sem ipc-posix-shm)',
    `(allow mach-lookup (global-name ${[...SEATBELT_MACH_SERVICES, ...(keychain ? SEATBELT_KEYCHAIN_SERVICES : [])].map(sbplQuote).join(' ')}))`,
    // S5: explicit, last-match-wins denies for the Keychain's doors (unless this is a Keychain-signed-in engine).
    ...(keychain ? [] : [`(deny mach-lookup (global-name ${SEATBELT_KEYCHAIN_SERVICES.map(sbplQuote).join(' ')}))`, `(deny process-exec (literal ${SEATBELT_DENIED_EXEC.map(sbplQuote).join(') (literal ')}))`]),
    '(allow file-read* (literal "/") (literal "/private") (literal "/var") (literal "/tmp") (literal "/private/tmp") (literal "/Users") (literal "/Applications"))',
    '(allow file-read* file-write-data file-ioctl (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper") (regex #"^/dev/ttys[0-9]+$") (literal "/dev/ptmx"))',
    '(allow file-read* (literal "/dev/random") (literal "/dev/urandom") (literal "/dev/autofs_nowait"))',
  ];

  for (const p of roAllowed) {
    lines.push(`(allow file-read* (subpath ${sbplQuote(p)}))`);
  }
  for (const p of rwAllowed) {
    lines.push(`(allow file-read* file-write* (subpath ${sbplQuote(p)}))`);
  }
  // NAT-SEATBELT1: read-only, exact files: the user's git config (before the blocked denies, which still win).
  const gitConfig = seatbeltGitConfigLiterals(homeDir, blocked);
  if (gitConfig.length) lines.push(`(allow file-read* ${gitConfig.map((p) => `(literal ${sbplQuote(p)})`).join(' ')})`);
  // MACGUARD1: read-only, the downloaded browser builds (never a profile folder beside them).
  for (const p of seatbeltBrowserBuilds(homeDir, blocked)) lines.push(`(allow file-read* (subpath ${sbplQuote(p)}))`);
  // Chromium starts only with these two: the power notifications' IOKit client, and its own port for its child processes.
  lines.push('(allow iokit-open (iokit-user-client-class "RootDomainUserClient"))');
  lines.push('(allow mach-register mach-lookup (global-name-regex #"^org[.]chromium[.]Chromium[.]MachPortRendezvousServer[.][0-9]+$"))');
  // In SBPL, the last matching rule wins: deny all key files & Kriya secrets after general allow rules.
  for (const p of blocked) {
    lines.push(`(deny file-read* file-write* (subpath ${sbplQuote(p)}))`);
  }
  for (const p of runtimeRoAllowed) {
    lines.push(`(allow file-read* (subpath ${sbplQuote(p)}))`);
  }
  for (const p of runtimeRwAllowed) {
    lines.push(`(allow file-read* file-write* (subpath ${sbplQuote(p)}))`);
  }
  // Re-deny any blocked secret nested inside a runtimeRw/runtimeRo/tmpDir folder (e.g. ~/.claude/.credentials.json).
  const lateAllowed = [...runtimeRwAllowed, ...runtimeRoAllowed];
  for (const p of blocked) {
    if (underAny(p, lateAllowed)) {
      lines.push(`(deny file-read* file-write* (subpath ${sbplQuote(p)}))`);
    }
  }
  // MACGUARD1: with CLAUDE_CODE_TMPDIR (engineguard.ts), Claude Code, which runs outside this sandbox, keeps files it trusts
  // (its git config for commands, CA bundles) in claude-host-<uid> here, beside claude-<uid>, the commands' own. Commands
  // read those, never write them (as in /tmp before), and can't move the tmp folder away to put another in its place.
  if (tmpDir) {
    for (const p of darwinCanonicalVariants(tmpDir)) {
      lines.push(`(deny file-write* (subpath ${sbplQuote(path.join(p, `claude-host-${process.getuid?.() ?? 0}`))}))`, `(deny file-write-unlink (literal ${sbplQuote(p)}))`);
    }
  }
  // Open network (matching Kriya Host 9 Dec 2026 model), blocking unix sockets under blocked key/session paths.
  const offline = isPlan ? planOrOpts.offline : undefined;
  if (offline) {
    // Kriya comes in over a Unix socket in the program's own folder; the program itself reaches its own port and nothing else.
    lines.push('(deny network*)');
    lines.push('(allow network-bind network-inbound (local ip "localhost:*"))');
    lines.push('(allow network-bind network-inbound (local unix-socket))');
    lines.push(`(allow network-outbound (remote ip "localhost:${Math.trunc(offline.port)}"))`);
  } else lines.push('(allow network*)');
  lines.push('(allow system-socket)');
  for (const p of blocked) {
    lines.push(`(deny network-outbound (subpath ${sbplQuote(p)}))`);
  }
  return lines.join('\n') + '\n';
}

/** Write an SBPL profile to a mode-0600 temp file (caller removes it on process exit via removeSeatbeltProfileFile). */
export function writeSeatbeltProfileFile(profile: string, dir: string = os.tmpdir()): string {
  fs.mkdirSync(dir, { recursive: true });
  const rand = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const file = path.join(dir, `kriya-seatbelt-${rand}.sb`);
  fs.writeFileSync(file, profile, { mode: 0o600, flag: 'wx' });
  fs.chmodSync(file, 0o600);
  return file;
}

export function removeSeatbeltProfileFile(file: string | undefined): void {
  if (!file) return;
  try {
    fs.unlinkSync(file);
  } catch {}
}

/** Build `/usr/bin/sandbox-exec` CLI arguments (defaults to `-f <profilePath>`; supports inline `-p <profile>`). */
export function seatbeltArgs(
  plan: NativeGuardPlan,
  argv: string[],
  opts: { inline?: boolean; profilePath?: string; profile?: string } = {},
): string[] {
  const profile = opts.profile ?? buildSeatbeltProfile(plan);
  if (opts.inline) return ['-p', profile, '--', ...argv];
  if (!opts.profilePath) throw new Error('seatbeltArgs requires profilePath when inline is false');
  return ['-f', opts.profilePath, '--', ...argv];
}

/**
 * Probe macOS Seatbelt by running `/usr/bin/sandbox-exec -p '(version 1)(allow default)' /usr/bin/true`.
 * Reports honest status/errors and never silently drops isolation.
 */
export function probeDarwinSandbox(
  env: NodeJS.ProcessEnv = process.env,
  platformOverride?: NativeGuardPlatform,
): { state: SeatbeltProbeState; detail: string } {
  const plat = platformOverride ?? detectPlatform();
  if (plat !== 'darwin' && !env.KRIYA_NATIVE_SANDBOX_EXEC) {
    return { state: 'unsupported', detail: `not macOS (${plat})` };
  }
  const bin = sandboxExecBin(env);
  if (!bin || !fs.existsSync(bin)) {
    return { state: 'missing', detail: `${bin || SANDBOX_EXEC_BIN} not found` };
  }
  const trueBin = env.KRIYA_NATIVE_TRUE_BIN || (fs.existsSync('/usr/bin/true') ? '/usr/bin/true' : '/bin/true');
  const r = spawnSync(bin, ['-p', '(version 1)(allow default)', trueBin], { encoding: 'utf8', timeout: 5000, env });
  if (r.status === 0 && !r.error) return { state: 'usable', detail: '' };
  const msg = (r.stderr || r.stdout || r.error?.message || 'sandbox-exec probe failed').trim().split('\n').pop() ?? 'sandbox-exec probe failed';
  return { state: 'blocked', detail: msg };
}

/** Phase 2: macOS Seatbelt (`sandbox-exec`) backend — plugs into NativeGuardBackend without changing callers. */
const darwinSeatbeltBackend: NativeGuardBackend = {
  id: 'seatbelt',
  platform: 'darwin',
  probe(env = process.env): NativeGuardCapabilities {
    const mode: NativeGuardMode = env.KRIYA_NATIVE_GUARD === 'unguarded' ? 'unguarded' : 'guard';
    const sb = probeDarwinSandbox(env);
    const blockedPaths = alwaysBlockedPaths(env, 'darwin');
    if (sb.state === 'usable') {
      return {
        platform: 'darwin',
        available: true,
        backend: 'seatbelt',
        mode,
        bwrap: 'unsupported',
        seatbelt: 'usable',
        seccomp: false,
        systemdScope: false,
        reason: 'macOS Seatbelt (sandbox-exec) ready',
        hint: '',
        blockedPaths,
      };
    }
    if (sb.state === 'missing') {
      return {
        platform: 'darwin',
        available: false,
        backend: 'none',
        mode,
        bwrap: 'unsupported',
        seatbelt: 'missing',
        seccomp: false,
        systemdScope: false,
        reason: `macOS Seatbelt (sandbox-exec) is missing (${sb.detail})`,
        hint: 'Ensure /usr/bin/sandbox-exec is available on macOS, or set KRIYA_NATIVE_GUARD=unguarded explicitly.',
        blockedPaths,
      };
    }
    if (sb.state === 'blocked') {
      return {
        platform: 'darwin',
        available: false,
        backend: 'none',
        mode,
        bwrap: 'unsupported',
        seatbelt: 'blocked',
        seccomp: false,
        systemdScope: false,
        reason: `macOS Seatbelt (sandbox-exec) probe failed (${sb.detail})`,
        hint: 'Verify sandbox-exec execution permissions on macOS, or set KRIYA_NATIVE_GUARD=unguarded explicitly.',
        blockedPaths,
      };
    }
    return {
      platform: 'darwin',
      available: false,
      backend: 'none',
      mode,
      bwrap: 'unsupported',
      seatbelt: 'unsupported',
      seccomp: false,
      systemdScope: false,
      reason: `macOS Seatbelt native guard (D13 Phase 2) requires macOS (${sb.detail})`,
      hint: 'Run on macOS (Darwin) to use /usr/bin/sandbox-exec Seatbelt isolation.',
      blockedPaths,
    };
  },
  buildCommand(plan, argv, env): NativeGuardCommand {
    const bin = sandboxExecBin(env);
    if (!bin) throw new Error('sandbox-exec is not available');
    const profile = buildSeatbeltProfile(plan);
    const inline = env.KRIYA_NATIVE_SEATBELT_INLINE === '1';
    const profilePath = inline ? undefined : writeSeatbeltProfileFile(profile);
    const args = seatbeltArgs(plan, nprocWrap(argv, nprocLimitFor(plan)), { inline, profilePath, profile });
    const resolvedTmpDir = plan.tmpDir ? realPathSafe(path.resolve(plan.tmpDir)) : plan.tmpDir;
    const childEnv: Record<string, string> = {
      ...guardedEnv(env, plan),
      TMPDIR: resolvedTmpDir,
      TMP: resolvedTmpDir,
      KRIYA_NATIVE_GUARD: 'seatbelt',
    };
    return {
      file: bin,
      args,
      env: childEnv,
      plan,
      ...(profilePath ? { profilePath } : {}),
      seatbeltProfile: profile,
    };
  },
};

// ---------------------------------------------------------------- Phase 3: Windows Job Object + Restricted Token guard

export type WinGuardProbeState = 'usable' | 'missing' | 'degraded' | 'unsupported';

export interface WinGuardProbeResult {
  state: WinGuardProbeState;
  bin: string;
  jobObject: boolean;
  killOnJobClose: boolean;
  jobMemoryLimit: boolean;
  restrictedToken: boolean;
  appContainer?: boolean;
  isolation?: string;
  fileIsolation?: boolean;
  detail: string;
}

/** Locate kriya-win-guard.exe from env override, app bundle, %LOCALAPPDATA%\Kriya\bin, or PATH. */
export function winGuardBin(
  env: NodeJS.ProcessEnv = process.env,
  appRoot: string = env.KRIYA_APP_ROOT || config.appRoot,
  exists: (p: string) => boolean = fs.existsSync,
): string {
  if (env.KRIYA_WIN_GUARD_BIN) return env.KRIYA_WIN_GUARD_BIN;
  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  const localAppData = env.LOCALAPPDATA || (env.USERPROFILE ? path.win32.join(env.USERPROFILE, 'AppData', 'Local') : '');
  const candidates = [
    path.join(appRoot, 'bin', 'kriya-win-guard.exe'),
    path.join(appRoot, 'host', 'bin', 'kriya-win-guard.exe'),
    path.join(appRoot, '..', 'bin', 'kriya-win-guard.exe'),
    path.join(appRoot, 'host-dist', `kriya-win-guard-windows-${arch}.exe`),
    path.join(appRoot, 'host-dist', 'kriya-win-guard.exe'),
    ...(localAppData ? [path.join(localAppData, 'Kriya', 'bin', 'kriya-win-guard.exe'), path.join(localAppData, 'Kriya', 'One', 'bin', 'kriya-win-guard.exe')] : []),
  ];
  for (const c of candidates) {
    if (c && exists(c)) return c;
  }
  return onPath('kriya-win-guard.exe', env.PATH) || onPath('kriya-win-guard', env.PATH) || '';
}

/** Probe kriya-win-guard.exe on Windows (honest reporting: never silently claims full isolation when absent/degraded). */
export function probeWinGuard(
  env: NodeJS.ProcessEnv = process.env,
  appRoot: string = config.appRoot,
  platform: NativeGuardPlatform = detectPlatform(),
  exists: (p: string) => boolean = fs.existsSync,
): WinGuardProbeResult {
  if (platform !== 'win32') {
    return {
      state: 'unsupported',
      bin: '',
      jobObject: false,
      killOnJobClose: false,
      jobMemoryLimit: false,
      restrictedToken: false,
      detail: `not Windows (${platform})`,
    };
  }
  const bin = winGuardBin(env, appRoot, exists);
  if (!bin || !exists(bin)) {
    return {
      state: 'missing',
      bin: bin || '',
      jobObject: false,
      killOnJobClose: false,
      jobMemoryLimit: false,
      restrictedToken: false,
      detail: 'kriya-win-guard.exe not found',
    };
  }
  if (process.platform !== 'win32') {
    return {
      state: 'degraded',
      bin,
      jobObject: false,
      killOnJobClose: false,
      jobMemoryLimit: false,
      restrictedToken: false,
      detail: 'cannot execute Windows helper binary on non-Windows host',
    };
  }
  const r = spawnSync(bin, ['--probe', '--isolation', 'appcontainer'], { encoding: 'utf8', timeout: 15000, env });
  if (r.status === 0 && !r.error) {
    try {
      const parsed = JSON.parse((r.stdout || '').trim()) as {
        ok?: boolean;
        jobObject?: boolean;
        killOnJobClose?: boolean;
        jobMemoryLimit?: boolean;
        restrictedToken?: boolean;
        appContainer?: boolean;
        isolation?: string;
        fileIsolation?: boolean;
        reason?: string;
      };
      // S7: usable when the Job Object works and SOME isolation can start; the label below says which (honestly).
      const isolation = parsed.isolation || (parsed.restrictedToken ? 'restricted' : 'none');
      if (parsed.jobObject && parsed.killOnJobClose && isolation !== 'none') {
        return {
          state: 'usable',
          bin,
          jobObject: Boolean(parsed.jobObject),
          killOnJobClose: Boolean(parsed.killOnJobClose),
          jobMemoryLimit: Boolean(parsed.jobMemoryLimit),
          restrictedToken: Boolean(parsed.restrictedToken),
          appContainer: Boolean(parsed.appContainer),
          isolation,
          fileIsolation: Boolean(parsed.fileIsolation),
          detail: parsed.ok ? '' : parsed.reason || '',
        };
      }
      return {
        state: 'degraded',
        bin,
        jobObject: Boolean(parsed.jobObject),
        killOnJobClose: Boolean(parsed.killOnJobClose),
        jobMemoryLimit: Boolean(parsed.jobMemoryLimit),
        restrictedToken: Boolean(parsed.restrictedToken),
        detail: parsed.reason || 'kriya-win-guard probe reported unavailable',
      };
    } catch (e) {
      return {
        state: 'degraded',
        bin,
        jobObject: false,
        killOnJobClose: false,
        jobMemoryLimit: false,
        restrictedToken: false,
        detail: `invalid probe JSON: ${(e as Error).message}`,
      };
    }
  }
  const msg = (r.stderr || r.stdout || r.error?.message || 'kriya-win-guard --probe failed').trim().split('\n').pop() ?? 'probe failed';
  return {
    state: 'degraded',
    bin,
    jobObject: false,
    killOnJobClose: false,
    jobMemoryLimit: false,
    restrictedToken: false,
    detail: msg,
  };
}

/** Build deterministic CLI arguments for kriya-win-guard.exe from a resolved NativeGuardPlan. */
export function winGuardIsolation(plan: Pick<NativeGuardPlan, 'role' | 'winIsolation'>, env: NodeJS.ProcessEnv = process.env, caps?: Pick<NativeGuardCapabilities, 'winIsolation'>): string {
  // An engine / app backend must reach loopback (the panel API, the Kriya proxy), which an AppContainer can't: they
  // run under the restricted token + Job Object. A shell gets the strongest isolation the probe found.
  if ((plan.role ?? 'shell') !== 'shell') return 'restricted';
  const forced = (env.KRIYA_WIN_ISOLATION || '').trim();
  if (forced === 'appcontainer' || forced === 'lowil' || forced === 'restricted') return forced;
  const best = caps?.winIsolation || plan.winIsolation;
  return best === 'appcontainer' || best === 'lowil' || best === 'restricted' ? best : 'appcontainer';
}

export function winGuardArgs(plan: NativeGuardPlan, argv: string[], planFile?: string, isolation: string = winGuardIsolation(plan)): string[] {
  const args: string[] = ['--isolation', isolation];
  if (planFile) {
    args.push('--plan', planFile);
  } else {
    args.push('--cwd', plan.cwd, '--tmp', plan.tmpDir);
    for (const b of plan.blocked) args.push('--block', b);
  }
  if (plan.limits.memoryMax) args.push('--memory', validateMemoryMax(plan.limits.memoryMax));
  if (plan.limits.tasksMax) args.push('--max-procs', String(validateTasksMax(plan.limits.tasksMax)));
  args.push('--', ...argv);
  return args;
}

/** Phase 3: Windows Job Object (KILL_ON_JOB_CLOSE + optional memory cap) + Restricted Token + key-file path guard. */
const win32NativeGuardBackend: NativeGuardBackend = {
  id: 'appcontainer',
  platform: 'win32',
  probe(env = process.env): NativeGuardCapabilities {
    const mode: NativeGuardMode = env.KRIYA_NATIVE_GUARD === 'unguarded' ? 'unguarded' : 'guard';
    const blockedPaths = alwaysBlockedPaths(env, 'win32');
    const p = probeWinGuard(env);
    if (p.state === 'usable') {
      return {
        platform: 'win32',
        available: true,
        backend: 'appcontainer',
        mode,
        bwrap: 'unsupported',
        seccomp: false,
        systemdScope: false,
        jobObject: p.jobObject,
        restrictedToken: p.restrictedToken,
        winIsolation: p.isolation,
        fileIsolation: !!p.fileIsolation,
        // S7: honest — only an AppContainer stops same-user file reads; anything else is process limits only.
        reason: p.fileIsolation
          ? 'Windows AppContainer (file isolation) + Job Object (KILL_ON_JOB_CLOSE) ready'
          : `Windows Job Object + ${p.isolation === 'lowil' ? 'Low Integrity token' : 'restricted token'}: process limits only — same-user file reads are NOT blocked${p.detail ? ` (AppContainer: ${p.detail})` : ''}`,
        hint: '',
        blockedPaths,
      };
    }
    if (p.state === 'missing') {
      return {
        platform: 'win32',
        available: false,
        backend: 'none',
        mode,
        bwrap: 'unsupported',
        seccomp: false,
        systemdScope: false,
        jobObject: false,
        restrictedToken: false,
        reason: 'kriya-win-guard.exe not found (D13 Phase 3 Windows native guard degraded)',
        hint: 'Build host/cmd/kriya-win-guard (GOOS=windows GOARCH=amd64 go build) or install the Kriya One Windows bundle, or set KRIYA_NATIVE_GUARD=unguarded explicitly.',
        blockedPaths,
      };
    }
    if (p.state === 'degraded') {
      return {
        platform: 'win32',
        available: false,
        backend: 'none',
        mode,
        bwrap: 'unsupported',
        seccomp: false,
        systemdScope: false,
        jobObject: p.jobObject,
        restrictedToken: p.restrictedToken,
        reason: `Windows native guard degraded (D13 Phase 3: ${p.detail})`,
        hint: 'Reinstall kriya-win-guard.exe or set KRIYA_NATIVE_GUARD=unguarded explicitly.',
        blockedPaths,
      };
    }
    return {
      platform: 'win32',
      available: false,
      backend: 'none',
      mode,
      bwrap: 'unsupported',
      seccomp: false,
      systemdScope: false,
      jobObject: false,
      restrictedToken: false,
      reason: 'Windows native guard (D13 Phase 3: Job Object + Restricted Token) requires Windows',
      hint: 'Run on Windows with kriya-win-guard.exe (built from host/cmd/kriya-win-guard).',
      blockedPaths,
    };
  },
  buildCommand(plan, argv, env): NativeGuardCommand {
    const bin = winGuardBin(env);
    if (!bin) throw new Error('kriya-win-guard.exe is not installed (set KRIYA_WIN_GUARD_BIN or bundle bin/kriya-win-guard.exe)');
    const args = winGuardArgs(plan, argv, undefined, winGuardIsolation(plan, process.env, nativeGuardStatus()));
    const childEnv: Record<string, string> = { ...guardedEnv(env, plan), KRIYA_NATIVE_GUARD: 'appcontainer' };
    return { file: bin, args, env: childEnv, plan };
  },
};

const backends = new Map<NativeGuardPlatform, NativeGuardBackend>([
  ['linux', linuxBwrapBackend],
  ['darwin', darwinSeatbeltBackend],
  ['win32', win32NativeGuardBackend],
]);

/** Register or replace a platform backend (Phase 2 macOS Seatbelt, Phase 3 Windows AppContainer, or tests). */
export function registerNativeGuardBackend(platform: NativeGuardPlatform, backend: NativeGuardBackend): void {
  backends.set(platform, backend);
  cachedStatus = null;
}

export function getNativeGuardBackend(platform: NativeGuardPlatform = detectPlatform()): NativeGuardBackend | null {
  return backends.get(platform) ?? null;
}

// ---------------------------------------------------------------- high-level API

let cachedStatus: NativeGuardCapabilities | null = null;

export function nativeGuardStatus(refresh = false, env: NodeJS.ProcessEnv = process.env): NativeGuardCapabilities {
  if (cachedStatus && !refresh && env === process.env) return cachedStatus;
  const plat = detectPlatform();
  const backend = getNativeGuardBackend(plat);
  const caps: NativeGuardCapabilities = backend
    ? backend.probe(env)
    : {
        platform: plat,
        available: false,
        backend: 'none',
        mode: env.KRIYA_NATIVE_GUARD === 'unguarded' ? 'unguarded' : 'guard',
        bwrap: 'unsupported',
        seccomp: false,
        systemdScope: false,
        reason: `unsupported native guard platform: ${plat}`,
        hint: '',
        blockedPaths: alwaysBlockedPaths(env, plat),
      };
  if (env === process.env) cachedStatus = caps;
  return caps;
}

/**
 * Prepare a guarded (or explicitly unguarded) worker command. Never silently drops isolation: if guard mode is
 * requested and the platform backend is unavailable (e.g. Ubuntu 24.04 AppArmor blocking bwrap), throws an error
 * containing the exact remediation hint.
 */
export function prepareNativeCommand(
  job: NativeGuardJob,
  argv: string[],
  env: Record<string, string>,
  policy: NativeGuardPolicy = {},
  procEnv: NodeJS.ProcessEnv = process.env,
): NativeGuardCommand {
  const plan = resolveNativeGuardPlan(job, policy, procEnv);
  if (plan.mode === 'unguarded') {
    ensurePlanDirs(plan);
    return {
      file: argv[0]!,
      args: argv.slice(1),
      env: { ...env, TMPDIR: plan.tmpDir, TMP: plan.tmpDir, KRIYA_NATIVE_GUARD: 'unguarded' },
      plan: { ...plan, backend: 'none' },
    };
  }
  const caps = nativeGuardStatus(false, procEnv);
  if (!caps.available) {
    throw new Error(
      `native guard unavailable (${caps.reason}). ${caps.hint ? `Fix: ${caps.hint} ` : ''}` +
        'Set KRIYA_NATIVE_GUARD=unguarded to opt into unguarded native execution explicitly.',
    );
  }
  const backend = getNativeGuardBackend(plan.platform);
  if (!backend) throw new Error(`no native guard backend for ${plan.platform}`);
  ensurePlanDirs(plan);
  return backend.buildCommand(plan, argv, env);
}

/**
 * Spawn a command under the Linux native guard, attaching the cBPF seccomp filter on FD 3 when running bwrap directly.
 */
export function spawnNativeGuarded(
  job: NativeGuardJob,
  argv: string[],
  env: Record<string, string>,
  policy: NativeGuardPolicy = {},
  spawnOpts: SpawnOptions = {},
  procEnv: NodeJS.ProcessEnv = process.env,
): { child: ChildProcess; command: NativeGuardCommand } {
  const plan = resolveNativeGuardPlan(job, policy, procEnv);
  if (plan.mode === 'unguarded') {
    const command = prepareNativeCommand(job, argv, env, policy, procEnv);
    const child = spawn(command.file, command.args, { cwd: plan.cwd, ...spawnOpts, env: command.env });
    return { child, command };
  }
  const caps = nativeGuardStatus(false, procEnv);
  if (!caps.available) {
    throw new Error(
      `native guard unavailable (${caps.reason}). ${caps.hint ? `Fix: ${caps.hint} ` : ''}` +
        'Set KRIYA_NATIVE_GUARD=unguarded to opt into unguarded native execution explicitly.',
    );
  }
  const backend = getNativeGuardBackend(plan.platform);
  if (!backend) throw new Error(`no native guard backend for ${plan.platform}`);
  ensurePlanDirs(plan);

  let seccompFd: number | undefined;
  // S12: `systemd-run --scope` execs bwrap in place and keeps inherited FDs, so the seccomp filter goes on FD 3 with or
  // without the scope (it used to be dropped whenever the scope was used — the default on desktops).
  if (plan.platform === 'linux' && plan.seccomp) {
    const buf = buildSeccompFilter(process.arch, plan.role ?? 'shell');
    if (buf) seccompFd = openSeccompFd(buf);
  }
  const command = backend.buildCommand(plan, argv, env, seccompFd !== undefined ? 3 : undefined);
  const stdio = Array.isArray(spawnOpts.stdio) ? [...spawnOpts.stdio] : ['ignore', 'pipe', 'pipe'];
  if (seccompFd !== undefined) stdio[3] = seccompFd;
  try {
    const child = spawn(command.file, command.args, { cwd: plan.cwd, ...spawnOpts, env: command.env, stdio: stdio as SpawnOptions['stdio'] });
    if (command.profilePath) {
      const cleanup = () => removeSeatbeltProfileFile(command.profilePath);
      child.once('exit', cleanup);
      child.once('error', cleanup);
    }
    return { child, command };
  } catch (e) {
    removeSeatbeltProfileFile(command.profilePath);
    throw e;
  } finally {
    if (seccompFd !== undefined) {
      try {
        fs.closeSync(seccompFd);
      } catch {}
    }
  }
}

export const nativeGuardWanted = (env: NodeJS.ProcessEnv = process.env): boolean => isNativeRuntime(env);
