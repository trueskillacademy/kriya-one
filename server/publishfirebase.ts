import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { config, REPO } from './config.ts';
import { classifyDownloadError, downloads } from './downloads.ts';
import { resolveNpmBin } from './engineinstall.ts';
import { killTree } from './killtree.ts';
import { prependPath } from './managedtools.ts';
import { checkFirestoreRules } from './publishrules.ts';
import { defaultSystemPath, findOnPath, isNative, kriyaBinDir, kriyaCliPrefix, userHomeDir } from './runtime.ts';
import { onPath, scrubbedEnv, SYSTEM_PATH } from './safeenv.ts';

// PUB1 "Put it online" — Firebase & Google Cloud provider client.
// Runs ONLY inside the Kriya One server process (`upa`), never as the agent user (`agent`).
// Two supported headless auth methods:
//   1. `firebase login --no-localhost` (firebase-tools v15 two-step PKCE link + code; isolated XDG_CONFIG_HOME in .one/publish/)
//   2. Least-privilege Service Account JSON key (RS256 JWT assertion → Google OAuth2 token endpoint, zero npm deps)
// Hosting deploys use Firebase Hosting REST API v1beta1 (versions, :populateFiles, upload, finalize, channels/releases, rollback).
// T2 security rules deploys use Firebase Rules REST API v1, gated by checkFirestoreRules().
// Local dry-runs use `firebase emulators:start --only hosting` in an isolated temp folder and always shut down cleanly.

export type PublishFirebaseErrorCode =
  | 'SITE_NOT_FOUND'
  | 'SITE_ID_TAKEN'
  | 'PROJECT_ID_TAKEN'
  | 'SERVICE_ACCOUNT_ONLY'
  | 'TOS_REQUIRED'
  | 'QUOTA_EXCEEDED'
  | 'PERMISSION_DENIED'
  | 'OPERATION_FAILED'
  | 'OPERATION_TIMEOUT';

export class PublishFirebaseError extends Error {
  status: number;
  code?: PublishFirebaseErrorCode;
  siteId?: string;
  projectId?: string;
  suggestedSiteIds?: string[];
  suggestions?: string[];
  consoleUrl?: string;
  httpStatus?: number;
  gcpStatus?: string;
  partialProgress?: Record<string, boolean>;
  constructor(
    message: string,
    status = 400,
    extra?: {
      code?: PublishFirebaseErrorCode;
      siteId?: string;
      projectId?: string;
      suggestedSiteIds?: string[];
      suggestions?: string[];
      consoleUrl?: string;
      httpStatus?: number;
      gcpStatus?: string;
      partialProgress?: Record<string, boolean>;
    },
  ) {
    super(message);
    this.status = status;
    if (extra?.code) this.code = extra.code;
    if (extra?.siteId) this.siteId = extra.siteId;
    if (extra?.projectId) this.projectId = extra.projectId;
    if (extra?.suggestedSiteIds) this.suggestedSiteIds = extra.suggestedSiteIds;
    if (extra?.suggestions) this.suggestions = extra.suggestions;
    if (extra?.consoleUrl) this.consoleUrl = extra.consoleUrl;
    if (extra?.httpStatus !== undefined) this.httpStatus = extra.httpStatus;
    if (extra?.gcpStatus) this.gcpStatus = extra.gcpStatus;
    if (extra?.partialProgress) this.partialProgress = extra.partialProgress;
  }
}

export interface ApiBases {
  hosting: string;
  rules: string;
  firebase: string;
  oauth: string;
  cloudresourcemanager: string;
  serviceusage: string;
  firestore: string;
  identitytoolkit: string;
  functions?: string;
  run?: string;
  billing?: string;
  iam?: string;
}

export const DEFAULT_API_BASES: Required<ApiBases> = {
  hosting: 'https://firebasehosting.googleapis.com',
  rules: 'https://firebaserules.googleapis.com',
  firebase: 'https://firebase.googleapis.com',
  oauth: 'https://oauth2.googleapis.com/token',
  cloudresourcemanager: 'https://cloudresourcemanager.googleapis.com',
  serviceusage: 'https://serviceusage.googleapis.com',
  firestore: 'https://firestore.googleapis.com',
  identitytoolkit: 'https://identitytoolkit.googleapis.com',
  functions: 'https://cloudfunctions.googleapis.com',
  run: 'https://run.googleapis.com',
  billing: 'https://cloudbilling.googleapis.com',
  iam: 'https://iam.googleapis.com',
};

const OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/firebase',
  'https://www.googleapis.com/auth/firebase.hosting',
  'https://www.googleapis.com/auth/cloud-platform',
].join(' ');

export interface ServiceAccountJson {
  type: 'service_account';
  project_id: string;
  private_key_id?: string;
  private_key: string;
  client_email: string;
  client_id?: string;
  token_uri: string;
}

export interface ParsedLoginPrompt {
  sessionId: string | null;
  url: string | null;
}

const LOGIN_URL_RE = /https:\/\/(?:auth\.firebase\.tools\/login|accounts\.google\.com\/o\/oauth2\/\S+)\S*/;
const SESSION_ID_RE = /session ID:\s*\n+\s*([A-Z0-9]{4,12})\b/i;
// dev.6 review (P1): never a leading "-" (the code is an argument of `firebase login`: no option can be slipped in).
const AUTH_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9/_\-.~=+]{5,511}$/;

// ---------------------------------------------------------------- which `firebase` the server may run (dev.6 review, P1)
// In the container the server runs as `upa` with CAP_DAC_READ_SEARCH (it reads every secret), while the agent writes
// ~/.local/bin and ~/.npm-global/bin. SEC-PATH (dev.7) pins the server's PATH to safeenv.ts SYSTEM_PATH (root's
// folders only), and a system install puts firebase-tools root-owned at DEFAULT_FIREBASE_BIN
// (`/usr/local/bin/firebase`). With server and sessions split (UPA_SESSION_USER), sign-in runs only a firebase binary
// whose path and realpath are root-owned and not group/other-writable all the way up, with SYSTEM_PATH only.
// Everything else the CLI does here (the Hosting emulator) runs as the session user, like the code the agent wrote.
// Not split (a dev server, the tests): the user's own firebase, as before.
export const FIREBASE_TOOLS_VERSION = '15.38.1';
export const DEFAULT_FIREBASE_BIN = '/usr/local/bin/firebase';
const TRUSTED_BIN_DIRS = [...new Set(['/usr/local/bin', ...SYSTEM_PATH.split(':').filter((d) => d && d !== '/usr/local/bin'), path.join(config.appRoot, 'bin'), '/opt/upa/bin'])];

/** The session user when the server and the sessions run as different users (the container), else ''. */
export function splitUser(): string {
  const u = process.env.UPA_SESSION_USER || '';
  let me = '';
  try {
    me = os.userInfo().username;
  } catch {}
  return u && u !== me ? u : '';
}

/** True when every directory above `start` up to `/` is owned by root and not group/other-writable (unless sticky). */
function rootOwnedParents(start: string): boolean {
  let p = path.resolve(start);
  while (p !== path.dirname(p)) {
    p = path.dirname(p);
    const d = fs.statSync(p);
    if (d.uid !== 0 || (d.mode & 0o022 && !(d.mode & 0o1000))) return false;
  }
  return true;
}

/** Owned by root, executable, and writable by no one else: the file, its symlink chain, and every folder above them. */
export function isRootOwnedExecutable(file: string): boolean {
  try {
    if (!path.isAbsolute(file)) return false;
    if (!rootOwnedParents(file)) return false;
    const p = fs.realpathSync(file);
    const st = fs.statSync(p);
    if (!st.isFile() || st.uid !== 0 || st.mode & 0o022) return false;
    fs.accessSync(p, fs.constants.X_OK);
    return rootOwnedParents(p);
  } catch {
    return false;
  }
}

/** The firebase the server itself may run for the sign-in, or null (cross-OS discovery, X15). */
export function loginFirebaseBin(
  explicit?: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (p: string) => boolean = fs.existsSync,
): string | null {
  const wanted = explicit || env.UPA_FIREBASE_BIN || '';
  if (platform === 'win32') {
    if (wanted) return wanted;
    const cands = [
      path.win32.join(kriyaBinDir(env, 'win32'), 'firebase.cmd'),
      path.win32.join(kriyaCliPrefix(env, 'win32'), 'firebase.cmd'),
      ...(env.APPDATA ? [path.win32.join(env.APPDATA, 'npm', 'firebase.cmd')] : []),
    ];
    for (const c of cands) if (exists(c)) return c;
    return findOnPath('firebase.cmd', env.PATH || env.Path, 'win32', exists) || findOnPath('firebase.exe', env.PATH || env.Path, 'win32', exists) || 'firebase.cmd';
  }
  if (!splitUser()) {
    if (wanted) return wanted;
    // NAT-FB1: Kriya's own pinned firebase-tools first (~/Kriya/cli/bin), then the PATH and the usual install folders
    // (a macOS app started by launchd gets a short PATH without Homebrew or npm's), else the bare name.
    const managed = managedFirebaseBin(env, platform);
    if (exists(managed)) return managed;
    const h = userHomeDir(env, platform);
    const dirs = [env.PATH ?? '', path.dirname(process.execPath), '/opt/homebrew/bin', '/usr/local/bin', path.join(h, '.npm-global', 'bin'), path.join(h, '.local', 'bin')].join(':');
    return findOnPath('firebase', dirs, platform, exists) || 'firebase';
  }
  if (wanted) return isRootOwnedExecutable(wanted) ? wanted : null;
  for (const d of TRUSTED_BIN_DIRS) {
    const f = path.join(d, 'firebase');
    if (exists(f) && isRootOwnedExecutable(f)) return f;
  }
  return null;
}

const NOT_INSTALLED =
  'Google link-and-code sign-in requires the Firebase CLI installed on this computer. Install firebase-tools, or sign in with a service account key below.';

// ---------------------------------------------------------------- NAT-FB1: Kriya's own firebase-tools, installed on demand
// A fresh Mac, PC or Linux machine has no `firebase`. In Kriya Native the server installs the pinned firebase-tools
// with its own bundled npm into the managed npm prefix the engines' CLIs use (~/Kriya/cli, `npm install -g --prefix`:
// no sudo, no Homebrew, nothing global of the user's touched), and puts its bin folder on the PATH so publish/deploy
// commands and the assistant's workers find it too. Never with the server and the sessions split (the container: only
// a root-installed firebase is trusted there) or when UPA_FIREBASE_BIN names one.

/** Kriya's own firebase: <prefix>/bin/firebase, or <prefix>\firebase.cmd on Windows. */
export function managedFirebaseBin(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const pm = platform === 'win32' ? path.win32 : path;
  const prefix = kriyaCliPrefix(env, platform);
  return platform === 'win32' ? pm.join(prefix, 'firebase.cmd') : pm.join(prefix, 'bin', 'firebase');
}
/** The folder Kriya's own firebase is in (what goes on the PATH). */
export const managedFirebaseDir = (env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform) =>
  (platform === 'win32' ? path.win32 : path).dirname(managedFirebaseBin(env, platform));

/** May Kriya install firebase-tools itself here? */
export function canInstallFirebase(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.UPA_FIREBASE_BIN || env.KRIYA_FIREBASE_AUTO_INSTALL === '0' || splitUser()) return false;
  return env.KRIYA_FIREBASE_AUTO_INSTALL === '1' || isNative(env);
}

const quoteWinCmd = (file: string, args: string[]) => `"${file}"${args.map((a) => (/[\s"&|<>^()]/.test(a) ? ` "${a.replace(/"/g, '""')}"` : ` ${a}`)).join('')}`;

/** `file args…` as Windows can start it: a .cmd only through cmd.exe (without it Node refuses: "spawn EINVAL"). */
export function winCmdSpec(file: string, args: string[], platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): { file: string; args: string[]; verbatim: boolean } {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(file)) return { file, args, verbatim: false };
  return { file: env.ComSpec || env.COMSPEC || 'cmd.exe', args: ['/d', '/s', '/c', `"${quoteWinCmd(file, args)}"`], verbatim: true };
}

/** The npm command (no shell on POSIX; cmd.exe with every argument quoted for npm.cmd on Windows). */
export function firebaseInstallCmd(
  npmBin: string,
  prefix: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): { file: string; args: string[]; verbatim: boolean } {
  const args = ['install', '-g', '--prefix', prefix, '--no-audit', '--no-fund', '--loglevel', 'error', `firebase-tools@${FIREBASE_TOOLS_VERSION}`];
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(npmBin)) return { file: env.ComSpec || env.COMSPEC || 'cmd.exe', args: ['/d', '/s', '/c', `"${quoteWinCmd(npmBin, args)}"`], verbatim: true };
  return { file: npmBin, args, verbatim: false };
}

type Runner = (file: string, args: string[], o: { env: Record<string, string>; timeoutMs: number; verbatim: boolean }) => Promise<{ code: number; out: string }>;
const runCmd: Runner = (file, args, o) =>
  new Promise((resolve) => {
    const c = execFile(file, args, { env: o.env, timeout: o.timeoutMs, maxBuffer: 4 << 20, windowsHide: true, windowsVerbatimArguments: o.verbatim }, (err, out, e) => {
      resolve({ code: err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0, out: `${out ?? ''}\n${e ?? ''}` });
    });
    c.stdin?.end();
  });

let fbInstalling: Promise<string> | null = null;
let fbInstallError = '';
/** What the Firebase card shows: may Kriya install it, is it installing now, why the last try failed. */
export function firebaseInstallStatus(): { canInstall: boolean; installing: boolean; error: string | null } {
  return { canInstall: canInstallFirebase(), installing: !!fbInstalling, error: fbInstallError || null };
}

/** Install the pinned firebase-tools into Kriya's managed prefix; returns the firebase it installed. */
export function installFirebaseTools(o: { npmBin?: string; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; run?: Runner; exists?: (p: string) => boolean } = {}): Promise<string> {
  const env = o.env ?? process.env;
  const platform = o.platform ?? process.platform;
  const exists = o.exists ?? fs.existsSync;
  fbInstalling ??= (async () => {
    fbInstallError = '';
    const prefix = kriyaCliPrefix(env, platform);
    if (platform !== 'win32') fs.mkdirSync(prefix, { recursive: true });
    const npmBin = o.npmBin ?? resolveNpmBin(platform, env);
    const cmd = firebaseInstallCmd(npmBin, prefix, platform, env);
    const delim = platform === 'win32' ? ';' : ':';
    const nodeDir = (platform === 'win32' ? path.win32 : path).dirname(process.execPath);
    const runEnv: Record<string, string> = { ...scrubbedEnv(env), PATH: [nodeDir, defaultSystemPath(platform, env)].join(delim), NPM_CONFIG_PREFIX: prefix, NPM_CONFIG_UPDATE_NOTIFIER: 'false' };
    const estBytes = 95 * 1024 * 1024;
    downloads.start('tool:firebase', {
      kind: 'tool',
      name: 'Firebase CLI',
      bytesTotal: estBytes,
      step: `Downloading firebase-tools ${FIREBASE_TOOLS_VERSION} from npm…`,
      retryTarget: '/api/one/accounts/firebase/start',
    });
    let elapsedTicks = 0;
    const tick = setInterval(() => {
      elapsedTicks++;
      const frac = Math.min(0.9, 1 - Math.exp(-elapsedTicks / 18));
      downloads.progress('tool:firebase', Math.round(estBytes * frac), estBytes, `Installing firebase-tools ${FIREBASE_TOOLS_VERSION}…`);
    }, 500);
    tick.unref?.();
    let r: { code: number; out: string };
    try {
      r = await (o.run ?? runCmd)(cmd.file, cmd.args, { env: runEnv, timeoutMs: 10 * 60_000, verbatim: cmd.verbatim });
    } finally {
      clearInterval(tick);
    }
    const bin = managedFirebaseBin(env, platform);
    if (r.code !== 0 || !exists(bin)) {
      const classified = classifyDownloadError(r.out);
      const why =
        classified.reason === 'tls-proxy'
          ? `${classified.title}`
          : classified.reason === 'disk-full'
            ? `${classified.title}`
            : /ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|network/i.test(r.out)
              ? 'npm couldn’t reach the internet from this computer'
              : r.out.trim().split('\n').slice(-2).join(' ').slice(0, 200) || `npm exited with ${r.code}`;
      downloads.fail('tool:firebase', r.out || why);
      throw new PublishFirebaseError(`Kriya couldn’t set up the Firebase tools on this computer (${why}). Try again, or sign in with a service account key below.`, 502);
    }
    prependPath(managedFirebaseDir(env, platform), env === process.env ? process.env : env, platform);
    cliCache = null;
    downloads.done('tool:firebase');
    console.log(`kriya-one: installed firebase-tools ${FIREBASE_TOOLS_VERSION} into ${prefix}`);
    return bin;
  })()
    .catch((e) => {
      fbInstallError = (e as Error).message;
      throw e;
    })
    .finally(() => (fbInstalling = null));
  return fbInstalling;
}

// Installed before: on the PATH from the start (publish/deploy commands, the assistant's workers).
if (isNative() && !splitUser() && fs.existsSync(managedFirebaseBin())) prependPath(managedFirebaseDir());

// ---------------------------------------------------------------- NAT-FB1: the environment and the pseudo-terminal

/** Names that make firebase-tools think nobody can answer (CI systems, AI agents: env.js detectAIAgent). Never passed. */
export const NON_INTERACTIVE_ENV = /^(CI|CONTINUOUS_INTEGRATION|BUILD_NUMBER|RUN_ID|GITHUB_ACTIONS|GITLAB_CI|BUILDKITE|CIRCLECI|TRAVIS|JENKINS_URL|TF_BUILD|CODEBUILD_BUILD_ID|AI_AGENT|ANTIGRAVITY_AGENT|CLAUDECODE|CLAUDE_CODE|CLAUDE_CODE_.*|CLINE_ACTIVE|CODEX_.*|CURSOR_.*|GEMINI_CLI|OPENCODE.*|ANDROID_STUDIO_AGENT|KIRO_.*|FIREBASE_TOKEN|GOOGLE_APPLICATION_CREDENTIALS|NO_TTY)$/;

/**
 * The environment `firebase login` runs with: built from nothing (no CI or AI-agent markers, no tokens of the
 * server's), its own private HOME and XDG folders, node on the PATH (firebase is a node script), no browser.
 */
export function firebaseEnv(
  firebaseHome: string,
  o: { pty?: boolean; platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; execPath?: string } = {},
): Record<string, string> {
  const platform = o.platform ?? process.platform;
  const base = o.env ?? process.env;
  const win = platform === 'win32';
  const pm = win ? path.win32 : path;
  const cfgDir = pm.join(firebaseHome, '.config');
  const nodeDir = pm.dirname(o.execPath ?? process.execPath);
  const sys = splitUser() && !win ? SYSTEM_PATH : defaultSystemPath(platform, base);
  const out: Record<string, string> = {
    PATH: splitUser() && !win ? SYSTEM_PATH : [...new Set([nodeDir, ...sys.split(win ? ';' : ':')].filter(Boolean))].join(win ? ';' : ':'),
    HOME: firebaseHome,
    XDG_CONFIG_HOME: cfgDir,
    XDG_CACHE_HOME: pm.join(firebaseHome, '.cache'),
    BROWSER: win ? 'none' : '/bin/false',
    NO_COLOR: '1',
    FIREBASE_SKIP_UPDATE_CHECK: '1',
    ...(o.pty ? { TERM: 'xterm-256color', COLUMNS: '200', LINES: '50' } : {}),
  };
  if (win) {
    out.USERPROFILE = firebaseHome;
    for (const k of ['SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA']) if (base[k]) out[k] = base[k]!;
  } else if (base.LANG) out.LANG = base.LANG;
  for (const k of Object.keys(out)) if (NON_INTERACTIVE_ENV.test(k)) delete out[k];
  return out;
}

const shq = (a: string) => `'${a.replace(/'/g, `'\\''`)}'`;

/**
 * How to run `bin args…` on a real pseudo-terminal, with no shell in between where the OS allows it:
 *   darwin  /usr/bin/script -q /dev/null bin args…        (BSD script takes the command as its own arguments)
 *   linux   python3 -I bin/kriya-devterm-pty -- bin args…  (Kriya's own PTY helper; stdin in frames), else
 *           script -q -e -c '<each argument single-quoted>' /dev/null (util-linux script only takes a command line)
 *   win32   null: Windows has no `script`; firebase runs on pipes with --interactive instead.
 */
export function ptySpawnSpec(
  bin: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
  has: { script?: string | null; python3?: string | null } = {},
): { file: string; args: string[]; framed: boolean } | null {
  if (platform === 'win32') return null;
  const script = has.script !== undefined ? has.script : fs.existsSync('/usr/bin/script') ? '/usr/bin/script' : null;
  if (platform === 'darwin') return script ? { file: script, args: ['-q', '/dev/null', bin, ...args], framed: false } : null;
  const py = has.python3 !== undefined ? has.python3 : onPath('python3', SYSTEM_PATH);
  if (py) return { file: py, args: ['-I', path.join(REPO, 'bin', 'kriya-devterm-pty'), '--', bin, ...args], framed: true };
  if (script) return { file: script, args: ['-q', '-e', '-c', [bin, ...args].map(shq).join(' '), '/dev/null'], framed: false };
  return null;
}

/** A keystroke frame for bin/kriya-devterm-pty (kind "d"). */
const ptyFrame = (s: string) => {
  const b = Buffer.from(s);
  const head = Buffer.alloc(5);
  head.write('d', 0);
  head.writeUInt32BE(b.length, 1);
  return Buffer.concat([head, b]);
};

/** firebase-tools before the two-step `login [auth_code]` refuse any login without a terminal. */
export const NEEDS_TERMINAL_RE = /Cannot run login in non-interactive mode|login:ci/i;

/** Parse `firebase login --no-localhost` output (v15 two-step PKCE session ID + URL, or wrapped URL). */
export function parseFirebaseLoginOutput(raw: string): ParsedLoginPrompt {
  const clean = String(raw ?? '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r\n/g, '\n');
  const sessionId = clean.match(SESSION_ID_RE)?.[1]?.toUpperCase() ?? null;
  const lines = clean.split('\n');
  let url: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i]!.match(LOGIN_URL_RE);
    if (!m) continue;
    let u = m[0];
    const atEnd = lines[i]!.trimEnd().endsWith(u);
    for (let j = i + 1; atEnd && j < lines.length && /^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+$/.test(lines[j]!.trim()); j++) {
      u += lines[j]!.trim();
    }
    url = u;
    break;
  }
  return { sessionId, url };
}

function runFirebaseCli(
  args: string[],
  opts: { firebaseHome: string; firebaseBin?: string; timeoutMs?: number },
): Promise<{ code: number; stdout: string; stderr: string }> {
  const bin = loginFirebaseBin(opts.firebaseBin);
  if (!bin) return Promise.resolve({ code: 127, stdout: '', stderr: NOT_INSTALLED });
  const cfgDir = path.join(opts.firebaseHome, '.config');
  fs.mkdirSync(cfgDir, { recursive: true, mode: 0o700 });
  const env = firebaseEnv(opts.firebaseHome);
  return new Promise((resolve) => {
    // firebase-tools writes firebase-debug.log in process.cwd(); use the server's private 0700 firebaseHome so it
    // never fails from a read-only server cwd (e.g. /opt/upa) and never litters the workspace.
    const isWinCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin);
    const execTarget = isWinCmd ? process.env.ComSpec || process.env.COMSPEC || 'cmd.exe' : bin;
    const execArgs = isWinCmd ? ['/d', '/s', '/c', `"${quoteWinCmd(bin, args)}"`] : args;
    const p = execFile(execTarget, execArgs, { cwd: opts.firebaseHome, env, timeout: opts.timeoutMs ?? 30_000, maxBuffer: 1 << 20, windowsHide: true, ...(isWinCmd ? { windowsVerbatimArguments: true } : {}) }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as any).code === 'number' ? (err as any).code : (err as any).code === 'ENOENT' ? 127 : 1) : 0;
      resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    });
    p.stdin?.end();
  });
}

let cliCache: { key: string; at: number; res: { available: boolean; version: string | null } } | null = null;
export function _resetCliCache() {
  cliCache = null;
}

export function checkFirebaseCli(
  firebaseBin?: string,
  o: { platform?: NodeJS.Platform; exec?: typeof execFile } = {},
): Promise<{ available: boolean; version: string | null }> {
  const platform = o.platform ?? process.platform;
  const bin = loginFirebaseBin(firebaseBin, platform);
  if (!bin) return Promise.resolve({ available: false, version: null });
  let mtime = 0;
  try {
    mtime = fs.statSync(bin).mtimeMs;
  } catch {}
  const key = `${bin}:${mtime}`;
  if (cliCache && cliCache.key === key && cliCache.res.available && Date.now() - cliCache.at < 60_000) {
    return Promise.resolve(cliCache.res);
  }
  return new Promise((resolve) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-fb-ver-'));
    const env: NodeJS.ProcessEnv =
      platform === 'win32'
        ? firebaseEnv(cwd, { platform }) // (cmd.exe and Node need SystemRoot and PATHEXT)
        : { PATH: splitUser() ? SYSTEM_PATH : process.env.PATH || SYSTEM_PATH, HOME: cwd, NO_COLOR: '1', FIREBASE_SKIP_UPDATE_CHECK: '1' };
    const c = winCmdSpec(bin, ['--version'], platform);
    const p = (o.exec ?? execFile)(c.file, c.args, { cwd, env, timeout: 15_000, windowsHide: true, windowsVerbatimArguments: c.verbatim }, (err, stdout) => {
      try {
        fs.rmSync(cwd, { recursive: true, force: true });
      } catch {}
      if (err) return resolve({ available: false, version: null });
      const v = String(stdout ?? '').trim().split('\n')[0]?.trim() || null;
      const res = { available: !!v, version: v };
      if (res.available) cliCache = { key, at: Date.now(), res };
      resolve(res);
    });
    p.stdin?.end();
  });
}

export const firebaseConfigFile = (firebaseHome: string) =>
  path.join(firebaseHome, '.config', 'configstore', 'firebase-tools.json');

export interface FirebaseConfigStore {
  user?: { email?: string };
  tokens?: { access_token?: string; refresh_token?: string; expires_at?: number };
  tempLoginState?: { sessionId?: string; codeVerifier?: string };
}

export function readFirebaseConfigStore(firebaseHome: string): FirebaseConfigStore | null {
  try {
    const f = firebaseConfigFile(firebaseHome);
    const st = fs.lstatSync(f);
    if (!st.isFile() || st.isSymbolicLink()) return null;
    return JSON.parse(fs.readFileSync(f, 'utf8')) as FirebaseConfigStore;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- NAT-FB1: an older firebase-tools, on a pseudo-terminal
// Before the two-step `firebase login [auth_code]`, firebase-tools (<= 15.x of early 2026) throw "Cannot run login in
// non-interactive mode" when stdin is not a terminal, which is always the case for a server started by launchd,
// systemd or Electron. Such a firebase runs on a pseudo-terminal (ptySpawnSpec) with --interactive (also what makes
// it ask on plain pipes, Windows) and --reauth (no Gemini / usage questions first); it prints the link, waits at
// "Enter authorization code:", and the code the person pastes is typed into it by finishFirebaseLogin.

type LegacyLogin = { child: ChildProcess; home: string; send: (s: string) => void; out: () => string; closed: Promise<number>; timer: NodeJS.Timeout };
let legacy: LegacyLogin | null = null;
const LEGACY_MS = 15 * 60_000;

function endLegacy(l: LegacyLogin | null) {
  if (!l) return;
  clearTimeout(l.timer);
  if (legacy === l) legacy = null;
  if (l.child.exitCode === null && !killTree(l.child.pid, 'SIGTERM')) {
    try {
      l.child.kill('SIGTERM');
    } catch {}
  }
}

/** Stop a sign-in that waits for its code (Cancel, a new start). */
export function cancelFirebaseLogin() {
  endLegacy(legacy);
}

/** The spawn of an interactive `firebase login` (PTY where there is one, else plain pipes with --interactive). */
export function legacyLoginSpawn(
  bin: string,
  platform: NodeJS.Platform = process.platform,
  has: { script?: string | null; python3?: string | null } = {},
  env: NodeJS.ProcessEnv = process.env,
): { file: string; args: string[]; framed: boolean; pty: boolean; verbatim: boolean } {
  const args = ['login', '--no-localhost', '--reauth', '--interactive'];
  const pty = ptySpawnSpec(bin, args, platform, has);
  if (pty) return { ...pty, pty: true, verbatim: false };
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(bin)) return { file: env.ComSpec || env.COMSPEC || 'cmd.exe', args: ['/d', '/s', '/c', `"${quoteWinCmd(bin, args)}"`], framed: false, pty: false, verbatim: true };
  return { file: bin, args, framed: false, pty: false, verbatim: false };
}

function startLegacyLogin(bin: string, firebaseHome: string): Promise<{ sessionId: string | null; url: string }> {
  endLegacy(legacy);
  const spec = legacyLoginSpawn(bin);
  const child = spawn(spec.file, spec.args, {
    cwd: firebaseHome,
    env: firebaseEnv(firebaseHome, { pty: spec.pty }),
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    windowsHide: true,
    windowsVerbatimArguments: spec.verbatim,
  });
  let out = '';
  const send = (s: string) => {
    try {
      child.stdin?.write(spec.framed ? ptyFrame(s) : s);
    } catch {}
  };
  const closed = new Promise<number>((resolve) => child.on('close', (code) => resolve(typeof code === 'number' ? code : 1)));
  const l: LegacyLogin = { child, home: firebaseHome, send, out: () => out, closed, timer: setTimeout(() => endLegacy(l), LEGACY_MS) };
  l.timer.unref?.();
  legacy = l;
  return new Promise((resolve, reject) => {
    let settled = false;
    const answered = new Set<string>();
    const finish = (e: Error | null, v?: { sessionId: string | null; url: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(first);
      if (e) {
        endLegacy(l);
        reject(e);
      } else resolve(v!);
    };
    const first = setTimeout(() => finish(new PublishFirebaseError('Firebase didn’t show a sign-in link within 30 seconds: check this computer’s internet connection and try again.', 504)), 30_000);
    const onData = (d: Buffer) => {
      const chunk = d.toString('utf8');
      // A prompt asks the terminal where the cursor is (ESC[6n): answer as a terminal would.
      for (let i = 0; i < chunk.split('\x1b[6n').length - 1; i++) send('\x1b[1;1R');
      out = (out + chunk).slice(-32_768);
      const clean = out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
      // Older releases ask about Gemini and usage reports first when --reauth doesn't skip them: no to both.
      for (const q of ['Enable Gemini', 'Allow Firebase to collect']) {
        if (!answered.has(q) && clean.includes(q)) {
          answered.add(q);
          send('n\r');
        }
      }
      const p = parseFirebaseLoginOutput(out);
      if (p.url && /authorization code/i.test(clean.slice(clean.indexOf('https://')))) finish(null, { sessionId: p.sessionId, url: p.url });
    };
    child.stdout!.on('data', onData);
    child.stderr!.on('data', onData);
    child.on('error', () => finish(new PublishFirebaseError(NOT_INSTALLED, 503)));
    void closed.then((code) => {
      if (legacy === l) legacy = null;
      clearTimeout(l.timer);
      const snippet = out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim().split('\n').slice(-3).join(' ').slice(0, 220);
      finish(new PublishFirebaseError(code === 127 ? NOT_INSTALLED : `Could not start Firebase sign-in${snippet ? `: ${snippet}` : '.'}`, code === 127 ? 503 : 502));
    });
  });
}

/** Step 1 of `firebase login --no-localhost` (v15 two-step PKCE): returns session ID + sign-in URL, exits immediately. */
export async function startFirebaseLogin(opts: { firebaseHome: string; firebaseBin?: string; install?: () => Promise<string>; find?: () => string | null; platform?: NodeJS.Platform }): Promise<{ sessionId: string | null; url: string }> {
  fs.mkdirSync(opts.firebaseHome, { recursive: true, mode: 0o700 });
  cancelFirebaseLogin();
  const missing = { code: 127, stdout: '', stderr: NOT_INSTALLED };
  let r = opts.find && !opts.find() ? missing : await runFirebaseCli(['login', '--no-localhost'], opts);
  if (r.code === 127 && !opts.firebaseBin && (opts.install || canInstallFirebase())) {
    // NAT-FB1: no firebase on this computer yet: Kriya installs its own, then tries again.
    await (opts.install ?? installFirebaseTools)();
    r = await runFirebaseCli(['login', '--no-localhost'], opts);
  }
  if (r.code === 127) throw new PublishFirebaseError(NOT_INSTALLED, 503);
  // An older firebase on Windows (no pseudo-terminal there): Kriya's own pinned, two-step firebase-tools instead,
  // when it may install one and isn't already running it.
  if (NEEDS_TERMINAL_RE.test(`${r.stdout}\n${r.stderr}`) && (opts.platform ?? process.platform) === 'win32' && !opts.firebaseBin && (opts.install || canInstallFirebase()) && loginFirebaseBin() !== managedFirebaseBin()) {
    await (opts.install ?? installFirebaseTools)();
    r = await runFirebaseCli(['login', '--no-localhost'], opts);
  }
  if (NEEDS_TERMINAL_RE.test(`${r.stdout}\n${r.stderr}`)) {
    const bin = loginFirebaseBin(opts.firebaseBin);
    if (!bin) throw new PublishFirebaseError(NOT_INSTALLED, 503);
    scrubFirebaseHome(opts.firebaseHome);
    fs.mkdirSync(path.join(opts.firebaseHome, '.config'), { recursive: true, mode: 0o700 });
    return startLegacyLogin(bin, opts.firebaseHome);
  }
  const parsed = parseFirebaseLoginOutput(`${r.stdout}\n${r.stderr}`);
  if (!parsed.url) {
    const snippet = (r.stderr || r.stdout).trim().split('\n').slice(-4).join(' ').slice(0, 220);
    throw new PublishFirebaseError(`Could not start Firebase sign-in${snippet ? `: ${snippet}` : '.'}`, 502);
  }
  try {
    const f = firebaseConfigFile(opts.firebaseHome);
    if (fs.existsSync(f)) fs.chmodSync(f, 0o600);
  } catch {}
  return { sessionId: parsed.sessionId, url: parsed.url };
}

/** Step 2 of `firebase login --no-localhost`: exchanges the single-use PKCE authorization code in the isolated server-only configstore. */
export async function finishFirebaseLogin(
  rawCode: string,
  opts: { firebaseHome: string; firebaseBin?: string },
): Promise<{ account: string; accessToken: string; refreshToken: string | null; expiresAt: number }> {
  const code = String(rawCode ?? '').trim();
  if (!AUTH_CODE_RE.test(code)) {
    throw new PublishFirebaseError('That does not look like the authorization code Firebase showed. Copy the full code and paste it again.');
  }
  const l = legacy;
  const r = l && l.home === opts.firebaseHome ? await finishLegacy(l, code) : await runFirebaseCli(['login', '--no-localhost', code], { ...opts, timeoutMs: 45_000 });
  if (r.code === 127) throw new PublishFirebaseError(NOT_INSTALLED, 503);
  const cfg = readFirebaseConfigStore(opts.firebaseHome);
  // dev.6 review (P6): the tokens leave the CLI's own file at once (the caller seals them with the vault key); nothing
  // of the sign-in stays in plain text under .one/publish/.
  scrubFirebaseHome(opts.firebaseHome);
  if (r.code !== 0 || !cfg?.tokens?.access_token) {
    // Scrub the code from any CLI error output before returning
    const rawErr = (r.stderr || r.stdout).split(code).join('[code]').trim().split('\n').slice(-3).join(' ').slice(0, 220);
    throw new PublishFirebaseError(`Firebase sign-in did not complete${rawErr ? `: ${rawErr}` : '. Start a new link and try again.'}`, 400);
  }
  return {
    account: cfg.user?.email || 'Google account',
    accessToken: cfg.tokens.access_token,
    refreshToken: cfg.tokens.refresh_token ?? null,
    expiresAt: typeof cfg.tokens.expires_at === 'number' ? cfg.tokens.expires_at : Date.now() + 3000_000,
  };
}

/** The waiting interactive firebase gets the code typed in; its exit (and what it said) is the result. */
async function finishLegacy(l: LegacyLogin, code: string): Promise<{ code: number; stdout: string; stderr: string }> {
  l.send(`${code}\r`);
  let t: NodeJS.Timeout | undefined;
  const exit = await Promise.race([l.closed, new Promise<number>((r) => (t = setTimeout(() => r(124), 60_000)))]);
  clearTimeout(t);
  endLegacy(l);
  return { code: exit, stdout: l.out().replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''), stderr: '' };
}

/** Remove the CLI's configstore (tokens, the PKCE verifier), caches, and debug logs from its isolated home. */
export function scrubFirebaseHome(firebaseHome: string) {
  for (const d of ['.config', '.cache']) {
    try {
      fs.rmSync(path.join(firebaseHome, d), { recursive: true, force: true });
    } catch {}
  }
  try {
    for (const f of fs.readdirSync(firebaseHome)) {
      if (/^firebase-debug(?:\.\d+)?\.log$/.test(f)) fs.rmSync(path.join(firebaseHome, f), { force: true });
    }
  } catch {}
}

// firebase-tools' own OAuth client (an installed app's public client, in its lib/api.js): a refresh token from
// `firebase login` is redeemed with it, the way the CLI itself does (auth.js refreshTokens).
const FIREBASE_CLI_CLIENT_ID = '563584335869-fgrhgmd47bqnekij5i8b5pr03ho849e6.apps.googleusercontent.com';
const FIREBASE_CLI_CLIENT_SECRET = 'j9iVZfS8kkCEFUPaAeJV0sAi';

/** A new access token for a `firebase login` refresh token (dev.6 review, P6: the sign-in lasted an hour). */
export async function refreshOAuthToken(refreshToken: string, opts: { oauthUrl?: string; fetchImpl?: typeof fetch } = {}): Promise<{ accessToken: string; expiresAt: number; refreshToken: string | null }> {
  const doFetch = opts.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await doFetch(opts.oauthUrl || DEFAULT_API_BASES.oauth, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: FIREBASE_CLI_CLIENT_ID, client_secret: FIREBASE_CLI_CLIENT_SECRET }).toString(),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new PublishFirebaseError(`Could not reach Google's sign-in server: ${(e as Error).message}`, 502);
  }
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok || !j?.access_token) {
    throw new PublishFirebaseError('Your Firebase sign-in expired. Sign in again under Settings → Accounts → Firebase / Google Cloud.', 401);
  }
  const expiresIn = typeof j.expires_in === 'number' ? j.expires_in : 3600;
  return { accessToken: String(j.access_token), expiresAt: Date.now() + expiresIn * 1000, refreshToken: typeof j.refresh_token === 'string' ? j.refresh_token : null };
}

// ---------------------------------------------------------------- Service Account JWT OAuth2 (zero external deps)

// GCP project IDs: 6-30 lowercase letters, digits, or hyphens; starts with a letter, ends with a letter or digit.
const PROJECT_ID_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const SITE_ID_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;
const CHANNEL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,35}$/;

export function validProjectId(id: string): boolean {
  return PROJECT_ID_RE.test(id);
}
export function validSiteId(id: string): boolean {
  return SITE_ID_RE.test(id);
}
export function validChannelId(id: string): boolean {
  return CHANNEL_ID_RE.test(id) && id.toLowerCase() !== 'live';
}

/** Generate clean, valid GCP / Firebase project ID suggestions (6-30 chars, starts with letter, ends with letter/digit). */
export function suggestFreeProjectIds(baseProjectId: string, count = 3): string[] {
  let cleanBase = String(baseProjectId || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!/^[a-z]/.test(cleanBase)) cleanBase = `app-${cleanBase || 'proj'}`;
  cleanBase = cleanBase.slice(0, 24).replace(/-+$/g, '') || 'my-app';
  const out: string[] = [];
  const push = (cand: string) => {
    const trimmed = cand.replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/g, '');
    if (trimmed !== baseProjectId && validProjectId(trimmed) && !out.includes(trimmed)) out.push(trimmed);
  };
  while (out.length < count) {
    const rand = crypto.randomBytes(2).toString('hex');
    push(`${cleanBase}-${rand}`);
  }
  return out.slice(0, count);
}

/** Validate a pasted/uploaded Google Cloud Service Account JSON key. */
export function validateServiceAccount(raw: string | Record<string, unknown>): ServiceAccountJson {
  let obj: any;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      throw new PublishFirebaseError('That is not valid JSON. Download a JSON key from Google Cloud Console → IAM & Admin → Service Accounts.');
    }
  } else {
    obj = raw;
  }
  if (!obj || typeof obj !== 'object') throw new PublishFirebaseError('Service account key must be a JSON object.');
  if (obj.type !== 'service_account') throw new PublishFirebaseError('Expected `"type": "service_account"` in the JSON key file.');
  const project_id = String(obj.project_id ?? '').trim();
  const client_email = String(obj.client_email ?? '').trim();
  const private_key = String(obj.private_key ?? '').trim();
  const token_uri = String(obj.token_uri ?? DEFAULT_API_BASES.oauth).trim();
  if (!project_id || !validProjectId(project_id)) throw new PublishFirebaseError('Service account JSON has an invalid or missing `project_id`.');
  if (!client_email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(client_email)) throw new PublishFirebaseError('Service account JSON has an invalid or missing `client_email`.');
  if (!private_key.includes('BEGIN') || !private_key.includes('PRIVATE KEY')) throw new PublishFirebaseError('Service account JSON is missing a valid PEM `private_key`.');
  try {
    crypto.createPrivateKey(private_key);
  } catch {
    throw new PublishFirebaseError('The `private_key` in the service account JSON could not be parsed as an RSA private key.');
  }
  try {
    const u = new URL(token_uri);
    if (!['https:', 'http:'].includes(u.protocol)) throw new Error('scheme');
  } catch {
    throw new PublishFirebaseError('Service account JSON has an invalid `token_uri`.');
  }
  return {
    type: 'service_account',
    project_id,
    private_key_id: typeof obj.private_key_id === 'string' ? obj.private_key_id : undefined,
    private_key,
    client_email,
    client_id: typeof obj.client_id === 'string' ? obj.client_id : undefined,
    token_uri,
  };
}

const b64url = (v: Buffer | string) => Buffer.from(v).toString('base64url');

/** Mint a short-lived Google OAuth2 Bearer access token using an RS256 signed JWT assertion. */
export async function mintServiceAccountToken(
  sa: ServiceAccountJson,
  opts: { oauthUrl?: string; fetchImpl?: typeof fetch; scopes?: string } = {},
): Promise<{ accessToken: string; expiresAt: number }> {
  const nowSec = Math.floor(Date.now() / 1000);
  // dev.6 review: never sa.token_uri (a pasted key file names it: a signed assertion goes to Google's endpoint only).
  const tokenEndpoint = opts.oauthUrl || DEFAULT_API_BASES.oauth;
  const header = { alg: 'RS256', typ: 'JWT', ...(sa.private_key_id ? { kid: sa.private_key_id } : {}) };
  const claim = {
    iss: sa.client_email,
    sub: sa.client_email,
    scope: opts.scopes || OAUTH_SCOPES,
    aud: tokenEndpoint,
    iat: nowSec,
    exp: nowSec + 3600,
  };
  const unsigned = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claim))}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsigned);
  signer.end();
  const sig = signer.sign(sa.private_key).toString('base64url');
  const assertion = `${unsigned}.${sig}`;

  const doFetch = opts.fetchImpl ?? fetch;
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  });
  let res: Response;
  try {
    res = await doFetch(tokenEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new PublishFirebaseError(`Could not reach Google OAuth token server: ${(e as Error).message}`, 502);
  }
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok || !j?.access_token) {
    throw new PublishFirebaseError(`Service account authentication failed: ${j?.error_description || j?.error || `HTTP ${res.status}`}`, 401);
  }
  const expiresIn = typeof j.expires_in === 'number' ? j.expires_in : 3600;
  return { accessToken: String(j.access_token), expiresAt: Date.now() + expiresIn * 1000 };
}

// ---------------------------------------------------------------- Firebase REST API helpers

export async function apiReq(
  url: string,
  token: string,
  opts: { method?: string; body?: unknown; rawBody?: Buffer; contentType?: string; headers?: Record<string, string>; fetchImpl?: typeof fetch } = {},
): Promise<any> {
  const doFetch = opts.fetchImpl ?? fetch;
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, ...opts.headers };
  let body: BodyInit | undefined;
  if (opts.rawBody !== undefined) {
    headers['content-type'] = opts.contentType || 'application/octet-stream';
    body = new Uint8Array(opts.rawBody);
  } else if (opts.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  let res: Response;
  try {
    res = await doFetch(url, {
      method: opts.method || (body !== undefined ? 'POST' : 'GET'),
      headers,
      body,
      signal: AbortSignal.timeout(45_000),
    });
  } catch (e) {
    throw new PublishFirebaseError(`Firebase API request failed: ${(e as Error).message}`, 502);
  }
  const text = await res.text();
  let parsed: any = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { raw: text.slice(0, 300) };
  }
  if (!res.ok) {
    const msg = parsed?.error?.message || parsed?.message || `HTTP ${res.status}`;
    const gcpStatus = typeof parsed?.error?.status === 'string' ? parsed.error.status : undefined;
    const err = new PublishFirebaseError(
      `Firebase API error (${res.status}): ${msg}`,
      res.status === 401 || res.status === 403 ? res.status : 502,
      { httpStatus: res.status, gcpStatus },
    );
    throw err;
  }
  return parsed;
}

export async function listProjects(token: string, bases: Partial<ApiBases> = {}, fetchImpl?: typeof fetch) {
  const b = { ...DEFAULT_API_BASES, ...bases };
  const r = await apiReq(`${b.firebase}/v1beta1/projects?pageSize=50`, token, { fetchImpl });
  return Array.isArray(r.results) ? r.results.map((p: any) => ({ projectId: String(p.projectId), displayName: String(p.displayName || p.projectId) })) : [];
}

export async function listSites(
  token: string,
  projectId: string,
  bases: Partial<ApiBases> = {},
  fetchImpl?: typeof fetch,
): Promise<Array<{ siteId: string; defaultUrl: string; type: string }>> {
  const b = { ...DEFAULT_API_BASES, ...bases };
  const r = await apiReq(`${b.hosting}/v1beta1/projects/${encodeURIComponent(projectId)}/sites`, token, { fetchImpl });
  return Array.isArray(r.sites)
    ? r.sites.map((s: any) => ({
        siteId: String(s.name || '').split('/').pop() || projectId,
        defaultUrl: String(s.defaultUrl || `https://${projectId}.web.app`),
        type: String(s.type || 'DEFAULT_SITE'),
      }))
    : [];
}

/** Generate clean, valid Firebase Hosting site ID suggestions with free suffixes (<= 63 chars). */
export function suggestFreeSiteIds(baseSiteId: string, projectId?: string, count = 3): string[] {
  const cleanBase = baseSiteId
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 54) || 'site';
  const out: string[] = [];
  const push = (cand: string) => {
    const trimmed = cand.replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63);
    if (trimmed !== baseSiteId && validSiteId(trimmed) && !out.includes(trimmed)) out.push(trimmed);
  };
  if (projectId) {
    const projTail = projectId.toLowerCase().replace(/[^a-z0-9]/g, '').slice(-4);
    if (projTail.length >= 2) push(`${cleanBase}-${projTail}`);
  }
  while (out.length < count) {
    const rand = crypto.randomBytes(2).toString('hex');
    push(`${cleanBase}-${rand}`);
  }
  return out.slice(0, count);
}

/** Probe whether a Firebase Hosting site exists in `projectId` via projects.sites.list. */
export async function hostingSiteExists(opts: {
  token: string;
  projectId: string;
  siteId: string;
  bases?: Partial<ApiBases>;
  fetchImpl?: typeof fetch;
}): Promise<boolean> {
  const sites = await listSites(opts.token, opts.projectId, opts.bases, opts.fetchImpl);
  return sites.some((s) => s.siteId === opts.siteId);
}

export interface CreateHostingSiteResult {
  siteId: string;
  defaultUrl: string;
  type: string;
  created: boolean;
}

const SITE_TAKEN_RE = /already exists|already taken|not available|unavailable|globally|in use|ALREADY_EXISTS/i;

/**
 * Create a Firebase Hosting site (`projects.sites.create`).
 * If the site already exists in this project, returns `created: false`.
 * If the site ID is globally taken by another Firebase project, throws a 409 `PublishFirebaseError`
 * (`code: 'SITE_ID_TAKEN'`) with clean `suggestedSiteIds`.
 */
export async function createHostingSite(opts: {
  token: string;
  projectId: string;
  siteId: string;
  bases?: Partial<ApiBases>;
  fetchImpl?: typeof fetch;
}): Promise<CreateHostingSiteResult> {
  const { token, projectId, siteId, fetchImpl } = opts;
  if (!validProjectId(projectId)) throw new PublishFirebaseError(`Invalid Firebase project ID "${projectId}".`);
  if (!validSiteId(siteId)) throw new PublishFirebaseError(`Invalid Firebase Hosting site ID "${siteId}".`);
  const b = { ...DEFAULT_API_BASES, ...(opts.bases ?? {}) };
  try {
    const created = await apiReq(
      `${b.hosting}/v1beta1/projects/${encodeURIComponent(projectId)}/sites?siteId=${encodeURIComponent(siteId)}`,
      token,
      { method: 'POST', body: {}, fetchImpl },
    );
    const actualId = String(created.name || '').split('/').pop() || siteId;
    return {
      siteId: actualId,
      defaultUrl: String(created.defaultUrl || `https://${actualId}.web.app`),
      type: String(created.type || 'USER_SITE'),
      created: true,
    };
  } catch (e) {
    if (e instanceof PublishFirebaseError && (e.message.includes('(409)') || (e.message.includes('(400)') && SITE_TAKEN_RE.test(e.message)))) {
      // Check if it already belongs to this project (idempotent) vs globally taken by another project.
      try {
        const existing = (await listSites(token, projectId, opts.bases, fetchImpl)).find((s) => s.siteId === siteId);
        if (existing) {
          return { siteId: existing.siteId, defaultUrl: existing.defaultUrl, type: existing.type, created: false };
        }
      } catch {
        // Fall through to globally-taken error
      }
      const suggested = suggestFreeSiteIds(siteId, projectId);
      throw new PublishFirebaseError(
        `Hosting site ID "${siteId}" is already taken globally in Firebase. Try a free suffix such as "${suggested[0]}" or "${suggested[1]}".`,
        409,
        { code: 'SITE_ID_TAKEN', siteId, projectId, suggestedSiteIds: suggested },
      );
    }
    throw e;
  }
}

// ---------------------------------------------------------------- PUB-PROJ1: End-to-End Firebase Project & Resource Provisioning

export const FIREBASE_CONSOLE_URL = 'https://console.firebase.google.com/';
export const FIRESTORE_LOCATIONS = [
  { id: 'asia-south1', label: 'Mumbai (asia-south1)' },
  { id: 'asia-southeast1', label: 'Singapore (asia-southeast1)' },
  { id: 'us-central1', label: 'Iowa, US (us-central1)' },
  { id: 'us-east1', label: 'South Carolina, US (us-east1)' },
  { id: 'europe-west1', label: 'Belgium, EU (europe-west1)' },
] as const;

const TOS_RE = /terms of service|accept.*terms|\btos\b|terms_not_accepted|firebase terms/i;
const QUOTA_RE = /quota|project limit|limit exceeded|too many projects|billing.*quota|exceeded.*projects/i;
const ALREADY_EXISTS_RE = /already exists|already_exists|already has firebase|already initialized|in use|requested entity already exists/i;
const LOCATION_ID_RE = /^[a-z][a-z0-9-]{2,31}$/;
const GCP_PARENT_RE = /^(?:organizations|folders)\/[0-9]{1,32}$/;
const SAFE_OP_PATH_RE = /^[A-Za-z0-9_./:()-]+$/;

export function validFirestoreLocation(id: string): boolean {
  return LOCATION_ID_RE.test(id);
}

export function validGcpParent(parent: string): boolean {
  return GCP_PARENT_RE.test(parent);
}

const LRO_BACKOFF_MS = [20, 40, 80, 150, 300, 600, 1000];

function classifyProvisionError(
  err: unknown,
  opts: {
    projectId: string;
    context: string;
    treatConflictAsTaken?: boolean;
    partialProgress?: Record<string, boolean>;
  },
): PublishFirebaseError {
  const fbErr = err instanceof PublishFirebaseError ? err : null;
  const msg = fbErr?.message || (err as Error)?.message || String(err);
  const httpStatus = fbErr?.httpStatus ?? fbErr?.status ?? 502;
  const gcpStatus = (fbErr?.gcpStatus || '').toUpperCase();
  const extraBase = { projectId: opts.projectId, ...(opts.partialProgress ? { partialProgress: opts.partialProgress } : {}) };

  if (fbErr?.code && fbErr.code !== 'OPERATION_FAILED') {
    if (opts.partialProgress && !fbErr.partialProgress) fbErr.partialProgress = opts.partialProgress;
    return fbErr;
  }
  if (opts.treatConflictAsTaken && (httpStatus === 409 || gcpStatus === 'ALREADY_EXISTS' || ALREADY_EXISTS_RE.test(msg))) {
    const suggestions = suggestFreeProjectIds(opts.projectId);
    return new PublishFirebaseError(
      `Project ID "${opts.projectId}" is already taken globally in Google Cloud / Firebase. Try one of: ${suggestions.join(', ')}.`,
      409,
      { ...extraBase, code: 'PROJECT_ID_TAKEN', suggestions },
    );
  }
  if (TOS_RE.test(msg)) {
    return new PublishFirebaseError(
      `Google Cloud / Firebase Terms of Service must be accepted once before creating projects via API. Open ${FIREBASE_CONSOLE_URL} in your browser, accept the terms, and retry — Kriya will resume automatically.`,
      412,
      { ...extraBase, code: 'TOS_REQUIRED', consoleUrl: FIREBASE_CONSOLE_URL },
    );
  }
  if (httpStatus === 429 || gcpStatus === 'RESOURCE_EXHAUSTED' || QUOTA_RE.test(msg)) {
    return new PublishFirebaseError(
      `Google Cloud / Firebase project quota reached while ${opts.context}: ${msg}. Delete an unused project or request a quota increase in Google Cloud Console.`,
      429,
      { ...extraBase, code: 'QUOTA_EXCEEDED' },
    );
  }
  if (httpStatus === 403 || gcpStatus === 'PERMISSION_DENIED') {
    return new PublishFirebaseError(
      `Permission denied while ${opts.context} for "${opts.projectId}": ${msg}. Make sure you are signed in with a Google OAuth account that can create projects (and check organization policies if using Google Workspace).`,
      403,
      { ...extraBase, code: 'PERMISSION_DENIED' },
    );
  }
  return new PublishFirebaseError(
    `Failed while ${opts.context} for "${opts.projectId}": ${msg}`,
    fbErr?.status ?? 502,
    { ...extraBase, code: 'OPERATION_FAILED', httpStatus, gcpStatus: gcpStatus || undefined },
  );
}

/** Poll a Google Cloud / Firebase Long-Running Operation (`op.name`) until `done: true`. */
export async function pollOperation(opts: {
  baseUrl: string;
  version: string;
  op: any;
  token: string;
  projectId: string;
  context: string;
  treatConflictAsTaken?: boolean;
  partialProgress?: Record<string, boolean>;
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
  maxWaitMs?: number;
}): Promise<any> {
  let cur = opts.op;
  const deadline = Date.now() + (opts.maxWaitMs ?? 120_000);
  let attempt = 0;

  while (cur && !cur.done && typeof cur.name === 'string' && cur.name) {
    if (Date.now() >= deadline) {
      throw new PublishFirebaseError(
        `Timed out waiting for Google Cloud operation (${opts.context}) on "${opts.projectId}". Re-run to resume idempotently.`,
        504,
        { code: 'OPERATION_TIMEOUT', projectId: opts.projectId, ...(opts.partialProgress ? { partialProgress: opts.partialProgress } : {}) },
      );
    }
    const waitMs = opts.pollIntervalMs ?? LRO_BACKOFF_MS[Math.min(attempt, LRO_BACKOFF_MS.length - 1)]!;
    attempt += 1;
    await sleep(waitMs);
    const opPath = cur.name.replace(/^\/+/, '');
    if (!SAFE_OP_PATH_RE.test(opPath) || opPath.includes('..') || opPath.includes('://')) {
      throw new PublishFirebaseError(`Invalid Google Cloud operation path "${cur.name}".`, 502, {
        code: 'OPERATION_FAILED',
        projectId: opts.projectId,
        ...(opts.partialProgress ? { partialProgress: opts.partialProgress } : {}),
      });
    }
    const pollUrl = `${opts.baseUrl.replace(/\/+$/, '')}/${opts.version}/${opPath}`;
    try {
      cur = await apiReq(pollUrl, opts.token, { method: 'GET', fetchImpl: opts.fetchImpl });
    } catch (e) {
      throw classifyProvisionError(e, {
        projectId: opts.projectId,
        context: opts.context,
        treatConflictAsTaken: opts.treatConflictAsTaken,
        partialProgress: opts.partialProgress,
      });
    }
  }

  if (cur?.error) {
    const codeNum = typeof cur.error.code === 'number' ? cur.error.code : 500;
    const statusStr = typeof cur.error.status === 'string' ? cur.error.status : undefined;
    // gRPC error codes: 6=ALREADY_EXISTS, 7=PERMISSION_DENIED, 8=RESOURCE_EXHAUSTED, 9=FAILED_PRECONDITION
    const mappedHttp = codeNum === 6 ? 409 : codeNum === 7 ? 403 : codeNum === 8 ? 429 : codeNum === 9 ? 412 : codeNum >= 400 ? codeNum : 502;
    const rawErr = new PublishFirebaseError(String(cur.error.message || 'Operation failed'), mappedHttp, {
      httpStatus: mappedHttp,
      gcpStatus: statusStr || (codeNum === 6 ? 'ALREADY_EXISTS' : codeNum === 7 ? 'PERMISSION_DENIED' : codeNum === 8 ? 'RESOURCE_EXHAUSTED' : undefined),
    });
    throw classifyProvisionError(rawErr, {
      projectId: opts.projectId,
      context: opts.context,
      treatConflictAsTaken: opts.treatConflictAsTaken,
      partialProgress: opts.partialProgress,
    });
  }
  return cur;
}

export interface CreateFirebaseProjectResult {
  projectId: string;
  displayName: string;
  projectNumber?: string;
  projectCreated: boolean;
  firebaseAdded: boolean;
}

/**
 * Create a new GCP project (`cloudresourcemanager/v3/projects`) and add Firebase (`firebase/v1beta1/projects/{id}:addFirebase`).
 * Polls both LROs until `done: true`.
 * - Invalid projectId → 400 PublishFirebaseError
 * - Globally taken (409 / ALREADY_EXISTS) → 409 PublishFirebaseError (`code: 'PROJECT_ID_TAKEN'`, `suggestions`)
 * - Terms of service / quota / permission errors → typed PublishFirebaseError (`TOS_REQUIRED`, `QUOTA_EXCEEDED`, `PERMISSION_DENIED`)
 * - Idempotent resume: when `reuseIfOwned: true`, reuses an already-created accessible project and handles already-Firebase cleanly.
 */
export async function createFirebaseProject(opts: {
  token: string;
  projectId: string;
  displayName?: string;
  parent?: string;
  reuseIfOwned?: boolean;
  bases?: Partial<ApiBases>;
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
}): Promise<CreateFirebaseProjectResult> {
  const { token, projectId, fetchImpl, pollIntervalMs } = opts;
  if (!validProjectId(projectId)) {
    throw new PublishFirebaseError(
      `Invalid Firebase project ID "${projectId}": use 6–30 lowercase letters, digits, or hyphens, starting with a letter and ending with a letter or digit.`,
      400,
    );
  }
  if (opts.parent !== undefined && opts.parent !== '' && !validGcpParent(String(opts.parent).trim())) {
    throw new PublishFirebaseError(`Invalid GCP parent "${opts.parent}": expected "organizations/<id>" or "folders/<id>".`, 400);
  }
  const displayName = String(opts.displayName || projectId).trim().slice(0, 30) || projectId;
  const b = { ...DEFAULT_API_BASES, ...(opts.bases ?? {}) };

  let projectCreated = false;
  let projectNumber: string | undefined;

  // Step 1: Create GCP project via Cloud Resource Manager v3
  try {
    const createBody: Record<string, unknown> = {
      projectId,
      displayName,
      ...(opts.parent ? { parent: opts.parent } : {}),
    };
    const op = await apiReq(`${b.cloudresourcemanager}/v3/projects`, token, {
      method: 'POST',
      body: createBody,
      fetchImpl,
    });
    const doneOp = await pollOperation({
      baseUrl: b.cloudresourcemanager,
      version: 'v3',
      op,
      token,
      projectId,
      context: 'creating GCP project',
      treatConflictAsTaken: true,
      fetchImpl,
      pollIntervalMs,
    });
    projectCreated = true;
    const resp = doneOp?.response ?? doneOp;
    if (typeof resp?.name === 'string' && resp.name.startsWith('projects/')) {
      projectNumber = resp.name.split('/').pop();
    }
  } catch (e) {
    const classified = classifyProvisionError(e, {
      projectId,
      context: 'creating GCP project',
      treatConflictAsTaken: true,
    });
    if (classified.code === 'PROJECT_ID_TAKEN' && opts.reuseIfOwned) {
      // Idempotent resume: verify caller owns this active project before continuing to :addFirebase
      try {
        const existing = await apiReq(`${b.cloudresourcemanager}/v3/projects/${encodeURIComponent(projectId)}`, token, {
          method: 'GET',
          fetchImpl,
        });
        if (existing && existing.state !== 'DELETE_REQUESTED') {
          projectCreated = false;
          if (typeof existing.name === 'string' && existing.name.startsWith('projects/')) {
            projectNumber = existing.name.split('/').pop();
          }
        } else {
          throw classified;
        }
      } catch {
        throw classified;
      }
    } else {
      throw classified;
    }
  }

  // Step 2: Add Firebase to the GCP project (`:addFirebase` + LRO poll; idempotent if already Firebase)
  let firebaseAdded = false;
  try {
    const op = await apiReq(`${b.firebase}/v1beta1/projects/${encodeURIComponent(projectId)}:addFirebase`, token, {
      method: 'POST',
      body: {},
      fetchImpl,
    });
    const doneOp = await pollOperation({
      baseUrl: b.firebase,
      version: 'v1beta1',
      op,
      token,
      projectId,
      context: 'enabling Firebase on project',
      partialProgress: { projectCreated: true, firebaseAdded: false },
      fetchImpl,
      pollIntervalMs,
    });
    firebaseAdded = true;
    const resp = doneOp?.response ?? doneOp;
    if (!projectNumber && resp?.projectNumber) projectNumber = String(resp.projectNumber);
  } catch (e) {
    const fbErr = e instanceof PublishFirebaseError ? e : null;
    const httpStatus = fbErr?.httpStatus ?? fbErr?.status ?? 0;
    const gcpStatus = (fbErr?.gcpStatus || '').toUpperCase();
    const msg = fbErr?.message || (e as Error)?.message || '';
    if (httpStatus === 409 || gcpStatus === 'ALREADY_EXISTS' || ALREADY_EXISTS_RE.test(msg)) {
      firebaseAdded = false;
    } else {
      throw classifyProvisionError(e, {
        projectId,
        context: 'enabling Firebase on project',
        partialProgress: { projectCreated: true, firebaseAdded: false },
      });
    }
  }

  return { projectId, displayName, projectNumber, projectCreated, firebaseAdded };
}

export interface FirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
}

export interface CreateWebAppResult {
  appId: string;
  displayName: string;
  created: boolean;
  config: FirebaseWebConfig;
}

/**
 * Ensure a Firebase Web App exists for `projectId` (reusing an existing app with matching `displayName` idempotently)
 * and return its public Firebase Web SDK config (`apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, `appId`).
 */
export async function createWebAppAndConfig(opts: {
  token: string;
  projectId: string;
  displayName: string;
  bases?: Partial<ApiBases>;
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
}): Promise<CreateWebAppResult> {
  const { token, projectId, fetchImpl, pollIntervalMs } = opts;
  if (!validProjectId(projectId)) throw new PublishFirebaseError(`Invalid Firebase project ID "${projectId}".`, 400);
  const displayName = String(opts.displayName || projectId).trim().slice(0, 64) || projectId;
  const b = { ...DEFAULT_API_BASES, ...(opts.bases ?? {}) };

  let appId = '';
  let created = false;

  // Idempotent lookup: reuse matching web app by displayName if already present
  const listed = await apiReq(`${b.firebase}/v1beta1/projects/${encodeURIComponent(projectId)}/webApps`, token, {
    method: 'GET',
    fetchImpl,
  });
  const apps: any[] = Array.isArray(listed?.apps) ? listed.apps : [];
  const match = apps.find((a) => String(a.displayName || '').trim().toLowerCase() === displayName.toLowerCase());
  if (match?.appId) {
    appId = String(match.appId);
    created = false;
  } else {
    const op = await apiReq(`${b.firebase}/v1beta1/projects/${encodeURIComponent(projectId)}/webApps`, token, {
      method: 'POST',
      body: { displayName },
      fetchImpl,
    });
    const doneOp = await pollOperation({
      baseUrl: b.firebase,
      version: 'v1beta1',
      op,
      token,
      projectId,
      context: 'creating Firebase Web App',
      fetchImpl,
      pollIntervalMs,
    });
    const resp = doneOp?.response ?? doneOp;
    appId = String(resp?.appId || resp?.name?.split('/').pop() || '');
    if (!appId) {
      const reListed = await apiReq(`${b.firebase}/v1beta1/projects/${encodeURIComponent(projectId)}/webApps`, token, {
        method: 'GET',
        fetchImpl,
      });
      const found = (Array.isArray(reListed?.apps) ? reListed.apps : []).find(
        (a: any) => String(a.displayName || '').trim().toLowerCase() === displayName.toLowerCase(),
      );
      appId = String(found?.appId || '');
    }
    if (!appId) throw new PublishFirebaseError('Firebase did not return a Web App ID.', 502);
    created = true;
  }

  const rawCfg = await apiReq(
    `${b.firebase}/v1beta1/projects/${encodeURIComponent(projectId)}/webApps/${encodeURIComponent(appId)}/config`,
    token,
    { method: 'GET', fetchImpl },
  );
  // Strictly return only public Firebase Web SDK config keys (never tokens or secrets)
  const config: FirebaseWebConfig = {
    apiKey: String(rawCfg.apiKey || ''),
    authDomain: String(rawCfg.authDomain || `${projectId}.firebaseapp.com`),
    projectId: String(rawCfg.projectId || projectId),
    storageBucket: String(rawCfg.storageBucket || `${projectId}.firebasestorage.app`),
    messagingSenderId: String(rawCfg.messagingSenderId || ''),
    appId: String(rawCfg.appId || appId),
  };
  return { appId, displayName, created, config };
}

export async function enableGoogleApi(opts: {
  token: string;
  projectId: string;
  service: string;
  bases?: Partial<ApiBases>;
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
}): Promise<void> {
  const b = { ...DEFAULT_API_BASES, ...(opts.bases ?? {}) };
  const op = await apiReq(
    `${b.serviceusage}/v1/projects/${encodeURIComponent(opts.projectId)}/services/${encodeURIComponent(opts.service)}:enable`,
    opts.token,
    { method: 'POST', body: {}, fetchImpl: opts.fetchImpl },
  );
  if (op && !op.done && typeof op.name === 'string' && op.name) {
    await pollOperation({
      baseUrl: b.serviceusage,
      version: 'v1',
      op,
      token: opts.token,
      projectId: opts.projectId,
      context: `enabling ${opts.service}`,
      fetchImpl: opts.fetchImpl,
      pollIntervalMs: opts.pollIntervalMs,
    });
  }
}

export interface EnsureFirestoreResult {
  name: string;
  locationId: string;
  type: string;
  created: boolean;
}

/**
 * Enable `firestore.googleapis.com` and ensure the `(default)` Cloud Firestore database exists in `FIRESTORE_NATIVE` mode.
 * Idempotent: returns `created: false` if `(default)` already exists.
 */
export async function ensureFirestoreDatabase(opts: {
  token: string;
  projectId: string;
  locationId?: string;
  bases?: Partial<ApiBases>;
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
}): Promise<EnsureFirestoreResult> {
  const { token, projectId, fetchImpl, pollIntervalMs } = opts;
  const locationId = String(opts.locationId || 'asia-south1').trim().toLowerCase();
  if (!validProjectId(projectId)) throw new PublishFirebaseError(`Invalid Firebase project ID "${projectId}".`, 400);
  if (!LOCATION_ID_RE.test(locationId)) throw new PublishFirebaseError(`Invalid Firestore locationId "${locationId}".`, 400);
  const b = { ...DEFAULT_API_BASES, ...(opts.bases ?? {}) };

  await enableGoogleApi({ token, projectId, service: 'firestore.googleapis.com', bases: opts.bases, fetchImpl, pollIntervalMs });

  const dbPath = `projects/${encodeURIComponent(projectId)}/databases/(default)`;
  try {
    const existing = await apiReq(`${b.firestore}/v1/${dbPath}`, token, { method: 'GET', fetchImpl });
    return {
      name: String(existing.name || `projects/${projectId}/databases/(default)`),
      locationId: String(existing.locationId || locationId),
      type: String(existing.type || 'FIRESTORE_NATIVE'),
      created: false,
    };
  } catch (e) {
    const fbErr = e instanceof PublishFirebaseError ? e : null;
    const isNotFound = fbErr?.httpStatus === 404 || fbErr?.gcpStatus === 'NOT_FOUND' || (fbErr?.message.includes('(404)') ?? false);
    if (!isNotFound) throw classifyProvisionError(e, { projectId, context: 'checking Firestore database' });
  }

  try {
    const op = await apiReq(
      `${b.firestore}/v1/projects/${encodeURIComponent(projectId)}/databases?databaseId=(default)`,
      token,
      { method: 'POST', body: { locationId, type: 'FIRESTORE_NATIVE' }, fetchImpl },
    );
    const doneOp = await pollOperation({
      baseUrl: b.firestore,
      version: 'v1',
      op,
      token,
      projectId,
      context: 'creating Firestore database',
      fetchImpl,
      pollIntervalMs,
    });
    const resp = doneOp?.response ?? doneOp;
    return {
      name: String(resp?.name || `projects/${projectId}/databases/(default)`),
      locationId: String(resp?.locationId || locationId),
      type: String(resp?.type || 'FIRESTORE_NATIVE'),
      created: true,
    };
  } catch (e) {
    const fbErr = e instanceof PublishFirebaseError ? e : null;
    const isConflict = fbErr?.httpStatus === 409 || fbErr?.gcpStatus === 'ALREADY_EXISTS' || ALREADY_EXISTS_RE.test(fbErr?.message || '');
    if (isConflict) {
      return {
        name: `projects/${projectId}/databases/(default)`,
        locationId,
        type: 'FIRESTORE_NATIVE',
        created: false,
      };
    }
    throw classifyProvisionError(e, { projectId, context: 'creating Firestore database' });
  }
}

export type AuthProviderName = 'email' | 'password' | 'email-password' | 'anonymous' | 'google';

export interface EnsureAuthResult {
  initialized: boolean;
  alreadyInitialized: boolean;
  enabledProviders: string[];
  manualSteps: string[];
}

/**
 * Enable `identitytoolkit.googleapis.com`, initialize Firebase Auth (`:initializeAuth`, idempotent on 409),
 * enable Email/Password or Anonymous sign-in via `PATCH .../config?updateMask=...`, and return a clear 1-click
 * Console instruction in `manualSteps` when Google Sign-In is requested without blocking provisioning.
 */
export async function ensureAuthConfig(opts: {
  token: string;
  projectId: string;
  providers?: AuthProviderName[];
  bases?: Partial<ApiBases>;
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
}): Promise<EnsureAuthResult> {
  const { token, projectId, fetchImpl, pollIntervalMs } = opts;
  if (!validProjectId(projectId)) throw new PublishFirebaseError(`Invalid Firebase project ID "${projectId}".`, 400);
  const b = { ...DEFAULT_API_BASES, ...(opts.bases ?? {}) };
  const wanted = new Set((opts.providers ?? []).map((p) => String(p).trim().toLowerCase()));

  await enableGoogleApi({ token, projectId, service: 'identitytoolkit.googleapis.com', bases: opts.bases, fetchImpl, pollIntervalMs });

  let alreadyInitialized = false;
  try {
    await apiReq(`${b.identitytoolkit}/v2/projects/${encodeURIComponent(projectId)}/identityPlatform:initializeAuth`, token, {
      method: 'POST',
      body: {},
      fetchImpl,
    });
  } catch (e) {
    const fbErr = e instanceof PublishFirebaseError ? e : null;
    const isAlready = fbErr?.httpStatus === 409 || fbErr?.gcpStatus === 'ALREADY_EXISTS' || ALREADY_EXISTS_RE.test(fbErr?.message || '');
    if (isAlready) {
      alreadyInitialized = true;
    } else {
      throw classifyProvisionError(e, { projectId, context: 'initializing Firebase Authentication' });
    }
  }

  const signIn: Record<string, unknown> = {};
  const masks: string[] = [];
  const enabledProviders: string[] = [];
  const manualSteps: string[] = [];

  if (wanted.has('email') || wanted.has('password') || wanted.has('email-password')) {
    signIn.email = { enabled: true, passwordRequired: true };
    masks.push('signIn.email');
    enabledProviders.push('email');
  }
  if (wanted.has('anonymous')) {
    signIn.anonymous = { enabled: true };
    masks.push('signIn.anonymous');
    enabledProviders.push('anonymous');
  }

  if (masks.length > 0) {
    await apiReq(
      `${b.identitytoolkit}/v2/projects/${encodeURIComponent(projectId)}/config?updateMask=${encodeURIComponent(masks.join(','))}`,
      token,
      { method: 'PATCH', body: { signIn }, fetchImpl },
    );
  }

  if (wanted.has('google')) {
    manualSteps.push(
      `Enable Google Sign-In (1-click in Firebase Console): open https://console.firebase.google.com/project/${encodeURIComponent(projectId)}/authentication/providers, click Google, toggle Enable, pick your support email, and click Save (Google requires OAuth consent branding in Console once per project).`,
    );
  }

  return { initialized: true, alreadyInitialized, enabledProviders, manualSteps };
}

/**
 * Build the Firebase Hosting v1beta1 `sites.channels.releases.create` URL and JSON body.
 * PUB-PREV1: Firebase rejects requests that set `type` together with `versionName`
 * (`400: Release type should be unspecified when you provide a version name`).
 * Omit `type` whenever `versionName` is provided; keep `type`-only form only when `versionName` is omitted (e.g. SITE_DISABLE).
 */
export function buildHostingReleaseRequest(opts: {
  siteId: string;
  channelId: string;
  versionName?: string;
  type?: 'DEPLOY' | 'ROLLBACK' | 'SITE_DISABLE';
  message?: string;
  bases?: Partial<ApiBases>;
}): { url: string; body: Record<string, unknown> } {
  const b = { ...DEFAULT_API_BASES, ...(opts.bases ?? {}) };
  const baseUrl = `${b.hosting}/v1beta1/sites/${encodeURIComponent(opts.siteId)}/channels/${encodeURIComponent(opts.channelId)}/releases`;
  const message = opts.message || 'Published from Kriya One';
  if (opts.versionName) {
    return {
      url: `${baseUrl}?versionName=${encodeURIComponent(opts.versionName)}`,
      body: { message },
    };
  }
  return {
    url: baseUrl,
    body: { ...(opts.type ? { type: opts.type } : {}), message },
  };
}

export interface DeployFileEntry {
  /** Leading-slash URL path, e.g. `/index.html`, `/assets/app.js` */
  webPath: string;
  /** Absolute file path on disk */
  absPath: string;
  /**
   * The bytes read (once, without following links) and hashed by the scan (publish.ts scanDeployFolder). A deploy
   * uploads these, never the file again: what goes live is exactly what the approval's fingerprint names (dev.6 P2).
   */
  data?: Buffer;
}

export interface HostingDeployResult {
  siteId: string;
  channelId: string;
  versionName: string;
  releaseName: string;
  url: string;
  expireTime: string | null;
  uploadedCount: number;
  totalFiles: number;
  releaseTime: string;
}

export const HOSTING_HEADERS = [
  { glob: '**', headers: { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'strict-origin-when-cross-origin' } },
];

/**
 * Deploy files to Firebase Hosting (`live` or a preview channel) via Hosting REST API v1beta1:
 *   1. (Preview) Create/ensure channel with TTL (default 7d)
 *   2. Create version
 *   3. Gzip each file + SHA-256 hash → :populateFiles
 *   4. Upload only uploadRequiredHashes
 *   5. Finalize version (PATCH status=FINALIZED)
 *   6. Create release on the target channel
 */
export async function deployHosting(opts: {
  token: string;
  projectId?: string;
  siteId: string;
  channelId: string;
  files: DeployFileEntry[];
  expiresTtl?: string;
  message?: string;
  hostingConfig?: Record<string, unknown>;
  createSiteIfMissing?: boolean;
  bases?: Partial<ApiBases>;
  fetchImpl?: typeof fetch;
}): Promise<HostingDeployResult> {
  const b = { ...DEFAULT_API_BASES, ...(opts.bases ?? {}) };
  const { token, projectId, siteId, channelId, files, fetchImpl } = opts;
  if (!validSiteId(siteId)) throw new PublishFirebaseError(`Invalid Firebase Hosting site ID "${siteId}".`);
  const isLive = channelId === 'live';
  if (!isLive && !validChannelId(channelId)) {
    throw new PublishFirebaseError(`Invalid preview channel ID "${channelId}" (use letters, digits, hyphens, underscores).`);
  }

  // PUB-PREV1: Firebase Hosting returns a bare 403 ("caller does not have permission") when `siteId` doesn't exist in `projectId`.
  // Probe `projects.sites.list` on 403/404 to turn that into a clear missing-site message (or auto-create when opted in).
  const withMissingSiteCheck = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (
        projectId &&
        e instanceof PublishFirebaseError &&
        (e.status === 403 || e.message.includes('(403)') || e.message.includes('(404)'))
      ) {
        let exists = true;
        try {
          exists = await hostingSiteExists({ token, projectId, siteId, bases: opts.bases, fetchImpl });
        } catch {
          // If listing sites also fails (real permission/auth error), rethrow the original error.
          throw e;
        }
        if (!exists) {
          if (opts.createSiteIfMissing) {
            await createHostingSite({ token, projectId, siteId, bases: opts.bases, fetchImpl });
            return await fn();
          }
          throw new PublishFirebaseError(
            `site ${siteId} doesn't exist in project ${projectId}; create it?`,
            404,
            { code: 'SITE_NOT_FOUND', siteId, projectId },
          );
        }
      }
      throw e;
    }
  };

  let channelUrl = `https://${siteId}.web.app`;
  let expireTime: string | null = null;
  if (!isLive) {
    const ttl = opts.expiresTtl || '604800s'; // 7 days default
    const ensureChannel = async () => {
      try {
        return await apiReq(
          `${b.hosting}/v1beta1/sites/${encodeURIComponent(siteId)}/channels?channelId=${encodeURIComponent(channelId)}`,
          token,
          { method: 'POST', body: { ttl }, fetchImpl },
        );
      } catch (e) {
        // If the preview channel already exists (409), refresh its TTL and fetch URL
        if (e instanceof PublishFirebaseError && e.message.includes('409')) {
          return await apiReq(
            `${b.hosting}/v1beta1/sites/${encodeURIComponent(siteId)}/channels/${encodeURIComponent(channelId)}?updateMask=ttl`,
            token,
            { method: 'PATCH', body: { ttl }, fetchImpl },
          );
        }
        throw e;
      }
    };
    const ch = await withMissingSiteCheck(ensureChannel);
    if (ch.url) channelUrl = String(ch.url);
    if (ch.expireTime) expireTime = String(ch.expireTime);
  }

  // 1. Create version
  const ver = await withMissingSiteCheck(() =>
    apiReq(`${b.hosting}/v1beta1/sites/${encodeURIComponent(siteId)}/versions`, token, {
      method: 'POST',
      body: {
        config: opts.hostingConfig ?? { headers: HOSTING_HEADERS },
      },
      fetchImpl,
    }),
  );
  const versionName = String(ver.name || '');
  if (!versionName) throw new PublishFirebaseError('Firebase Hosting did not return a version name.', 502);

  // 2. Gzip + SHA-256 every file (exact Firebase Hosting v1beta1 content addressing)
  const fileMap: Record<string, string> = {};
  const blobsByHash = new Map<string, Buffer>();
  for (const f of files) {
    if (!f.data) throw new PublishFirebaseError(`Internal: ${f.webPath} was not read by the scan; re-run publish_plan.`, 500);
    const gz = zlib.gzipSync(f.data, { level: 9 });
    const hash = crypto.createHash('sha256').update(gz).digest('hex');
    fileMap[f.webPath] = hash;
    blobsByHash.set(hash, gz);
  }

  // 3. Populate files
  const pop = await apiReq(`${b.hosting}/v1beta1/${versionName}:populateFiles`, token, {
    method: 'POST',
    body: { files: fileMap },
    fetchImpl,
  });
  const required: string[] = Array.isArray(pop.uploadRequiredHashes) ? pop.uploadRequiredHashes : [];
  const uploadBase = String(pop.uploadUrl || '');
  if (required.length && !uploadBase) {
    throw new PublishFirebaseError('Firebase Hosting returned uploadRequiredHashes without an uploadUrl.', 502);
  }

  // 4. Upload missing blobs
  for (const hash of required) {
    const gz = blobsByHash.get(hash);
    if (!gz) continue;
    await apiReq(`${uploadBase.replace(/\/+$/, '')}/${hash}`, token, {
      method: 'POST',
      rawBody: gz,
      contentType: 'application/octet-stream',
      fetchImpl,
    });
  }

  // 5. Finalize version
  await apiReq(`${b.hosting}/v1beta1/${versionName}?updateMask=status`, token, {
    method: 'PATCH',
    body: { status: 'FINALIZED' },
    fetchImpl,
  });

  // 6. Release on target channel (PUB-PREV1: omit `type` when `versionName` is set)
  const relReq = buildHostingReleaseRequest({
    siteId,
    channelId,
    versionName,
    message: opts.message || 'Published from Kriya One',
    bases: opts.bases,
  });
  const rel = await apiReq(relReq.url, token, { method: 'POST', body: relReq.body, fetchImpl });

  return {
    siteId,
    channelId,
    versionName,
    releaseName: String(rel.name || ''),
    url: channelUrl,
    expireTime,
    uploadedCount: required.length,
    totalFiles: files.length,
    releaseTime: String(rel.releaseTime || new Date().toISOString()),
  };
}

export interface HostingReleaseSummary {
  releaseName: string;
  versionName: string;
  type: string;
  message: string;
  releaseTime: string;
  fileCount: number | null;
}

/** List release history for a Hosting channel (default `live`) for status cards & one-click rollback. */
export async function listHostingReleases(opts: {
  token: string;
  siteId: string;
  channelId?: string;
  pageSize?: number;
  bases?: Partial<ApiBases>;
  fetchImpl?: typeof fetch;
}): Promise<HostingReleaseSummary[]> {
  const b = { ...DEFAULT_API_BASES, ...(opts.bases ?? {}) };
  const ch = opts.channelId || 'live';
  const size = Math.max(1, Math.min(opts.pageSize ?? 10, 50));
  const r = await apiReq(
    `${b.hosting}/v1beta1/sites/${encodeURIComponent(opts.siteId)}/channels/${encodeURIComponent(ch)}/releases?pageSize=${size}`,
    opts.token,
    { fetchImpl: opts.fetchImpl },
  );
  const list = Array.isArray(r.releases) ? r.releases : [];
  return list.map((rel: any) => ({
    releaseName: String(rel.name || ''),
    versionName: String(rel.version?.name || ''),
    type: String(rel.type || 'DEPLOY'),
    message: String(rel.message || ''),
    releaseTime: String(rel.releaseTime || ''),
    fileCount: rel.version?.fileCount !== undefined ? Number(rel.version.fileCount) : null,
  }));
}

/** Roll back the `live` Hosting channel to a previously finalized `versionName`. */
export async function rollbackHosting(opts: {
  token: string;
  siteId: string;
  versionName: string;
  message?: string;
  bases?: Partial<ApiBases>;
  fetchImpl?: typeof fetch;
}): Promise<HostingReleaseSummary> {
  if (!opts.versionName.startsWith(`sites/${opts.siteId}/versions/`)) {
    throw new PublishFirebaseError(`Version "${opts.versionName}" does not belong to site "${opts.siteId}".`);
  }
  // PUB-PREV1: omit `type` when `versionName` is provided (Firebase Hosting infers ROLLBACK on the server).
  const relReq = buildHostingReleaseRequest({
    siteId: opts.siteId,
    channelId: 'live',
    versionName: opts.versionName,
    message: opts.message || 'Rolled back from Kriya One',
    bases: opts.bases,
  });
  const rel = await apiReq(relReq.url, opts.token, { method: 'POST', body: relReq.body, fetchImpl: opts.fetchImpl });
  return {
    releaseName: String(rel.name || ''),
    versionName: String(rel.version?.name || opts.versionName),
    type: String(rel.type || 'ROLLBACK'),
    message: String(rel.message || ''),
    releaseTime: String(rel.releaseTime || new Date().toISOString()),
    fileCount: rel.version?.fileCount !== undefined ? Number(rel.version.fileCount) : null,
  };
}

/** The Firestore rules that are online now; null when there are none (then everything is shut). */
export async function currentFirestoreRules(opts: { token: string; projectId: string; bases?: Partial<ApiBases> }): Promise<string | null> {
  const b = { ...DEFAULT_API_BASES, ...(opts.bases ?? {}) };
  try {
    const rel = await apiReq(`${b.rules}/v1/projects/${encodeURIComponent(opts.projectId)}/releases/cloud.firestore`, opts.token);
    const set = await apiReq(`${b.rules}/v1/${rel.rulesetName}`, opts.token);
    return (set.source?.files ?? []).map((f: any) => String(f.content ?? '')).join('\n');
  } catch (e) {
    if (e instanceof PublishFirebaseError && e.httpStatus === 404) return null;
    throw e;
  }
}

/** Publish validated Cloud Firestore security rules via Firebase Rules REST API v1. Refuses unsafe rules before any network call. */
export async function deployFirestoreRules(opts: {
  token: string;
  projectId: string;
  rulesSource: string;
  bases?: Partial<ApiBases>;
  fetchImpl?: typeof fetch;
}): Promise<{ rulesetName: string; releaseName: string }> {
  const check = checkFirestoreRules(opts.rulesSource);
  if (!check.ok) {
    throw new PublishFirebaseError(`Refused to deploy Firestore security rules: ${check.summary}`, 400);
  }
  const b = { ...DEFAULT_API_BASES, ...(opts.bases ?? {}) };
  const rs = await apiReq(`${b.rules}/v1/projects/${encodeURIComponent(opts.projectId)}/rulesets`, opts.token, {
    method: 'POST',
    body: { source: { files: [{ name: 'firestore.rules', content: opts.rulesSource }] } },
    fetchImpl: opts.fetchImpl,
  });
  const rulesetName = String(rs.name || '');
  if (!rulesetName) throw new PublishFirebaseError('Firebase Rules API did not return a ruleset name.', 502);

  const releaseName = `projects/${opts.projectId}/releases/cloud.firestore`;
  try {
    await apiReq(`${b.rules}/v1/${releaseName}`, opts.token, {
      method: 'PATCH',
      body: { release: { name: releaseName, rulesetName }, updateMask: 'rulesetName' },
      fetchImpl: opts.fetchImpl,
    });
  } catch (e) {
    if (e instanceof PublishFirebaseError && e.message.includes('404')) {
      await apiReq(`${b.rules}/v1/projects/${encodeURIComponent(opts.projectId)}/releases`, opts.token, {
        method: 'POST',
        body: { name: releaseName, rulesetName },
        fetchImpl: opts.fetchImpl,
      });
    } else {
      throw e;
    }
  }
  return { rulesetName, releaseName };
}

// ---------------------------------------------------------------- Local Firebase Hosting Emulator Dry-Run

export interface EmulatorDryRunResult {
  ok: boolean;
  url: string;
  status: number;
  contentType: string;
  bytes: number;
  bodySnippet: string;
  checks: { path: string; status: number; bytes: number; contentType: string }[];
  error?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Is 127.0.0.1:port free (nothing listens there)? */
function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)));
  });
}

/**
 * Dry-run the scanned files (exactly the bytes the plan hashed: no app.json, rules or links, nothing changed later)
 * against the local Firebase Hosting emulator (`firebase emulators:start --only hosting`) with an isolated
 * HOME/XDG_CONFIG_HOME. Probes `/` and top web assets, then shuts the emulator down cleanly.
 * dev.6 review (P3): the emulator is the CLI the agent may have installed itself, so with the server and the sessions
 * split it runs as the session user, never as the server; it gets a copy of the public bytes only. A
 * port something else already listens on is refused (never probed: its answer would come back to the assistant), and
 * the answer at `/` must be the approved index.html.
 */
export async function dryRunHostingEmulator(opts: {
  files: DeployFileEntry[];
  projectId?: string;
  port: number;
  firebaseBin?: string;
  timeoutMs?: number;
}): Promise<EmulatorDryRunResult> {
  const bin = opts.firebaseBin || process.env.UPA_FIREBASE_BIN || (!splitUser() && fs.existsSync(managedFirebaseBin()) ? managedFirebaseBin() : 'firebase');
  const projectId = opts.projectId && opts.projectId.startsWith('demo-') ? opts.projectId : `demo-${(opts.projectId || 'kriya-dryrun').replace(/[^a-z0-9-]/gi, '').toLowerCase() || 'kriya-dryrun'}`;
  const url = `http://127.0.0.1:${opts.port}`;
  const fail = (error: string): EmulatorDryRunResult => ({ ok: false, url, status: 0, contentType: '', bytes: 0, bodySnippet: '', checks: [], error });
  const index = opts.files.find((f) => f.webPath === '/index.html');
  if (!index?.data || opts.files.some((f) => !f.data)) return fail('Internal: the files were not read by the scan; re-run publish_plan.');
  if (!(await portFree(opts.port))) return fail(`Port ${opts.port} is in use by something else on this machine: pick another emulator_port.`);

  const user = splitUser();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-hosting-emu-'));
  // The session user reads the public copy and writes only in its own home there (group `agent`, the server's group).
  const home = path.join(tmp, 'home');
  const pubDir = path.join(tmp, 'public');
  fs.mkdirSync(home, { mode: 0o770 });
  fs.mkdirSync(pubDir, { mode: 0o750 });
  for (const f of opts.files) {
    const dest = path.join(pubDir, ...f.webPath.split('/').filter(Boolean));
    if (!dest.startsWith(pubDir + path.sep)) return fail(`Refused: ${f.webPath}`);
    fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o750 });
    fs.writeFileSync(dest, f.data!, { mode: 0o640, flag: 'wx' });
  }
  const firebaseJson = path.join(tmp, 'firebase.json');
  fs.writeFileSync(
    firebaseJson,
    JSON.stringify({
      hosting: { public: 'public', ignore: ['firebase.json', '**/.*', '**/node_modules/**'] },
      emulators: { hosting: { host: '127.0.0.1', port: opts.port }, ui: { enabled: false } },
    }),
    { mode: 0o640 },
  );
  if (user) {
    for (const d of [tmp, home, pubDir]) fs.chmodSync(d, d === home ? 0o770 : 0o750);
  }

  let child: ChildProcess | null = null;
  let logs = '';
  try {
    const env: Record<string, string> = {
      PATH: defaultSystemPath(),
      HOME: home,
      ...(process.platform === 'win32' ? { USERPROFILE: home } : {}),
      XDG_CONFIG_HOME: path.join(home, '.config'),
      XDG_CACHE_HOME: path.join(home, '.cache'),
      BROWSER: process.platform === 'win32' ? 'none' : '/bin/false',
      NO_COLOR: '1',
    };
    const cmd = { file: bin, args: ['emulators:start', '--only', 'hosting', '--project', projectId, '--config', firebaseJson], env: env };
    // Its working folder is its own home: the CLI writes firebase-debug.log there first (and dies if it can't); the
    // session user may write only there (dev.6 e2e). `public` is found next to the --config file, not in the cwd.
    const isWinCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd.file);
    const spawnFile = isWinCmd ? process.env.ComSpec || process.env.COMSPEC || 'cmd.exe' : cmd.file;
    const spawnArgs = isWinCmd ? ['/d', '/s', '/c', `"${quoteWinCmd(cmd.file, cmd.args)}"`] : cmd.args;
    child = spawn(spawnFile, spawnArgs, { cwd: home, env: cmd.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, ...(isWinCmd ? { windowsVerbatimArguments: true } : {}) });
    child.stdout?.on('data', (d) => (logs += String(d)));
    child.stderr?.on('data', (d) => (logs += String(d)));
    child.once('error', (e) => (logs += `\n${e.message}`));

    let exited: number | null = null;
    child.once('exit', (c) => (exited = c ?? 1));

    const deadline = Date.now() + (opts.timeoutMs ?? 25_000);
    let rootRes: Response | null = null;
    while (Date.now() < deadline && exited === null) {
      try {
        const r = await fetch(`${url}/`, { signal: AbortSignal.timeout(1500) });
        if (r.status > 0 && exited === null) {
          rootRes = r;
          break;
        }
      } catch {}
      await sleep(150);
    }

    if (!rootRes) {
      return fail(`Hosting emulator did not answer on ${url}${exited !== null ? ` (exit ${exited})` : ''}: ${logs.slice(-300).trim()}`);
    }

    const rootBuf = Buffer.from(await rootRes.arrayBuffer());
    const rootCt = rootRes.headers.get('content-type') || '';
    if (rootRes.status === 200 && !rootBuf.equals(index.data)) {
      return fail(`The answer on ${url}/ is not this app's index.html (another server on that port?).`);
    }

    // Probe up to 5 top-level static files of the plan
    const probeNames = opts.files
      .map((f) => f.webPath)
      .filter((p) => /^\/[^/]+\.(html|css|js|mjs|json|svg)$/i.test(p))
      .sort()
      .slice(0, 5);
    const checks: EmulatorDryRunResult['checks'] = [];
    for (const p of probeNames) {
      const r = await fetch(`${url}${p}`, { signal: AbortSignal.timeout(5000) });
      const b = Buffer.from(await r.arrayBuffer());
      checks.push({ path: p, status: r.status, bytes: b.length, contentType: r.headers.get('content-type') || '' });
    }

    return {
      ok: rootRes.status === 200 && checks.every((c) => c.status === 200),
      url,
      status: rootRes.status,
      contentType: rootCt,
      bytes: rootBuf.length,
      bodySnippet: rootBuf.toString('utf8').slice(0, 240),
      checks,
    };
  } catch (e) {
    return fail((e as Error).message);
  } finally {
    if (child && child.exitCode === null) {
      const c = child;
      const gone = new Promise<void>((r) => (c.exitCode !== null ? r() : c.once('exit', () => r())));
      c.kill('SIGTERM');
      await Promise.race([gone, sleep(5000)]);
      if (c.exitCode === null) {
        // As the session user, it runs under sudo: sudo passes TERM on but a KILL only kills sudo, and the emulator would
        // keep its port (dev.6 e2e). So the session user stops its own emulator, found by this run's own config path.
        if (user && process.platform !== 'win32') {
          try {
            const k = { file: 'pkill', args: ['-KILL', '-f', '--', firebaseJson], env: { PATH: defaultSystemPath() } };
            execFileSync(k.file, k.args, { env: k.env, stdio: 'ignore', timeout: 10_000, windowsHide: true });
          } catch {}
        } else {
          killTree(c.pid, 'SIGKILL');
        }
        c.kill('SIGKILL');
        await Promise.race([gone, sleep(3000)]);
      }
    }
    // What the session user wrote in its home there is its own: it removes that, the server the rest.
    if (user) {
      try {
        const rm = { file: 'rm', args: ['-rf', '--', home], env: { PATH: SYSTEM_PATH } };
        execFileSync(rm.file, rm.args, { env: rm.env, stdio: 'ignore', timeout: 15_000 });
      } catch {}
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
