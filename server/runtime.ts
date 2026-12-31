import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Centralized runtime mode, system PATH, Kriya-owned CLI bin dir, and cross-OS Chromium discovery (L5, L18, X6, X20).

export type KriyaRuntime = 'container' | 'native';

/** Explicit runtime mode: 'native' (an installed Kriya One) or 'container', the historical name of a plain source-checkout run (npm start, tests). */
export function resolveRuntime(env: NodeJS.ProcessEnv = process.env): KriyaRuntime {
  return env.KRIYA_RUNTIME === 'native' ? 'native' : 'container';
}

/** True when running in Kriya Native mode (KRIYA_RUNTIME=native). */
export function isNative(env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveRuntime(env) === 'native';
}

/** Resolve the user's home directory across POSIX and Windows. */
export function userHomeDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  return (platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME) || os.homedir();
}

/** Base Kriya data folder: KRIYA_DIR, else ~/Kriya (%USERPROFILE%\Kriya). */
export function kriyaBaseDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const win = platform === 'win32';
  const pm = win ? path.win32 : path;
  const norm = (p: string) => (win ? pm.normalize(p.replace(/\//g, '\\')) : path.resolve(p));
  if (env.KRIYA_DIR?.trim()) return norm(env.KRIYA_DIR.trim());
  return pm.join(userHomeDir(env, platform), 'Kriya');
}

/** Kriya-owned CLI bin directory (~/Kriya/bin) so Kriya-managed CLIs never clobber user global installs (L18). */
export function kriyaBinDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const pm = platform === 'win32' ? path.win32 : path;
  return pm.join(kriyaBaseDir(env, platform), 'bin');
}

/** Kriya-owned npm prefix for managed CLIs in native mode (~/Kriya/cli). */
export function kriyaCliPrefix(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const pm = platform === 'win32' ? path.win32 : path;
  return pm.join(kriyaBaseDir(env, platform), 'cli');
}

/** NAT-TOOLS1: Kriya-owned programming tools root (~/Kriya/tools): npm cache/global prefix, uv Python, Windows MinGit. */
export function kriyaToolsDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const pm = platform === 'win32' ? path.win32 : path;
  return pm.join(kriyaBaseDir(env, platform), 'tools');
}

/** NAT-TOOLS1: npm cache directory inside Kriya's folder (never writes to ~/.npm). */
export function kriyaNpmCacheDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const pm = platform === 'win32' ? path.win32 : path;
  return pm.join(kriyaToolsDir(env, platform), 'npm-cache');
}

/** NAT-TOOLS1: npm global prefix for assistant/worker global installs inside Kriya's folder (separate from ~/Kriya/cli). */
export function kriyaNpmPrefixDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const pm = platform === 'win32' ? path.win32 : path;
  return pm.join(kriyaToolsDir(env, platform), 'npm-global');
}

/** NAT-TOOLS1: where `uv python install` stores standalone CPython inside Kriya's folder. */
export function kriyaPythonDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const pm = platform === 'win32' ? path.win32 : path;
  return pm.join(kriyaToolsDir(env, platform), 'python');
}

/** NAT-TOOLS1: where Windows portable MinGit is unpacked inside Kriya's folder. */
export function kriyaMinGitDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const pm = platform === 'win32' ? path.win32 : path;
  return pm.join(kriyaToolsDir(env, platform), 'mingit');
}

/** NAT-TOOLS2: where Kriya-managed portable Git (dugite-native) is unpacked on macOS/Linux. */
export function kriyaPortableGitDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const pm = platform === 'win32' ? path.win32 : path;
  return pm.join(kriyaToolsDir(env, platform), 'git');
}

/** NAT-TOOLS2: directory holding the relocatable git entry point (separate from ~/Kriya/bin so user Git precedence works). */
export function kriyaPortableGitShimDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const pm = platform === 'win32' ? path.win32 : path;
  return platform === 'win32' ? pm.join(kriyaMinGitDir(env, platform), 'cmd') : pm.join(kriyaPortableGitDir(env, platform), 'shim');
}

/** Cross-OS fallback system PATH (never hardcodes POSIX /usr/bin:/bin on Windows). */
export function defaultSystemPath(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (platform === 'win32') {
    const existing = env.PATH || env.Path;
    if (existing) return existing;
    const sysRoot = env.SystemRoot || env.WINDIR || 'C:\\Windows';
    return [path.win32.join(sysRoot, 'System32'), sysRoot, path.win32.join(sysRoot, 'System32', 'Wbem')].join(';');
  }
  if (env.PATH) return env.PATH;
  return platform === 'darwin'
    ? '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
    : '/usr/local/bin:/usr/bin:/bin';
}

const isDir = (p: string) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/**
 * NAT-UPG1: a working folder that outlives an upgrade, for the backend and every tmux server it starts: the first
 * existing one of `prefer` (the agent's home), the user's home, the temp folder. Never the app bundle: an in-place
 * upgrade deletes it, and a tmux server whose own cwd is gone starts new panes there on macOS (`-c` ignored).
 */
export function stableCwd(prefer: (string | undefined)[] = [], env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = isDir): string {
  for (const d of [...prefer, userHomeDir(env), os.tmpdir()]) if (d && path.isAbsolute(d) && exists(d)) return d;
  return path.parse(os.tmpdir()).root || '/';
}

/**
 * The folders an upgrade replaces: the app root, the updater's `<appRoot>.prev` backup and, inside a macOS bundle,
 * the whole `Kriya One.app`. A process whose cwd is in one of them breaks on the next upgrade.
 */
export function appReplacedDirs(appRoot: string): string[] {
  if (!appRoot) return [];
  const root = path.resolve(appRoot);
  const i = root.indexOf('.app/Contents/');
  return [root, `${root}.prev`, ...(i > 0 ? [root.slice(0, i + 4)] : [])];
}

/** `dir` is one of `appReplacedDirs(appRoot)` or inside one. */
export function insideAppDirs(dir: string, appRoot: string): boolean {
  const d = path.resolve(dir);
  return appReplacedDirs(appRoot).some((r) => d === r || d.startsWith(r + path.sep));
}

const realDir = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};

/**
 * The version's program folder that `dir` lies in, under Kriya's own app folder (~/Kriya/app/0.5.12, or an AppImage's
 * copy, app/desktop-<id>), and where in the program it is; null for any other folder.
 */
export function versionFolder(dir: string, env: NodeJS.ProcessEnv = process.env): { version: string; rel: string } | null {
  const apps = path.join(kriyaBaseDir(env), 'app');
  for (const a of [apps, realDir(apps)]) {
    const m = dir.startsWith(`${a}/`) && /^(\d+\.\d+\.\d+[^/]*|desktop-[0-9a-f]{16})\/(?:kriya\/)?(.+)$/.exec(dir.slice(a.length + 1));
    if (m) return { version: m[1]!, rel: m[2]! };
  }
  return null;
}

/** `dir` belongs to another version of Kriya than the one at `appRoot`. */
export function otherVersion(dir: string, appRoot: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const v = versionFolder(dir, env);
  return !!v && v.version !== versionFolder(path.join(realDir(appRoot), 'server'), env)?.version;
}

/** Folder lists that hold some of Kriya's own folders among the user's. */
export const FOLDER_LISTS = ['PATH', 'TERMINFO_DIRS'];

/** At server start: "Update now" and Roll back start this version with the PATH of the one before; its folders leave the lists. */
export function dropOtherVersions(appRoot: string, env: NodeJS.ProcessEnv = process.env): void {
  for (const k of FOLDER_LISTS) if (env[k]) env[k] = env[k]!.split(':').filter((d) => !otherVersion(d, appRoot, env)).join(':');
}

/** Cross-OS PATH lookup supporting both POSIX and Windows (with injectable exists for tests). */
export function findOnPath(
  name: string,
  pathVar: string | undefined,
  platform: NodeJS.Platform = process.platform,
  exists: (p: string) => boolean = fs.existsSync,
): string | null {
  if (!pathVar) return null;
  const delim = platform === 'win32' ? ';' : ':';
  const pm = platform === 'win32' ? path.win32 : path;
  for (const dir of pathVar.split(delim)) {
    const clean = dir.trim().replace(/^"|"$/g, '');
    if (!clean) continue;
    const cand = pm.join(clean, name);
    if (exists(cand)) return cand;
  }
  return null;
}

/** Ordered list of candidate Chromium/Chrome/Edge executables for the given OS (X20). */
export function chromiumCandidates(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const out: string[] = [];
  if (env.CHROMIUM_PATH?.trim()) out.push(env.CHROMIUM_PATH.trim());

  if (platform === 'darwin') {
    const home = userHomeDir(env, platform);
    for (const base of ['/Applications', path.posix.join(home, 'Applications')]) {
      out.push(
        path.posix.join(base, 'Google Chrome.app/Contents/MacOS/Google Chrome'),
        path.posix.join(base, 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge'),
        path.posix.join(base, 'Brave Browser.app/Contents/MacOS/Brave Browser'),
        path.posix.join(base, 'Chromium.app/Contents/MacOS/Chromium'),
      );
    }
    out.push('/opt/homebrew/bin/chromium', '/usr/local/bin/chromium');
    return out;
  }

  if (platform === 'win32') {
    const pf = env.ProgramFiles || 'C:\\Program Files';
    const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const local = env.LOCALAPPDATA || path.win32.join(userHomeDir(env, platform), 'AppData', 'Local');
    out.push(
      path.win32.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.win32.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.win32.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.win32.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.win32.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.win32.join(local, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.win32.join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      path.win32.join(pf86, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      path.win32.join(local, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    );
    return out;
  }

  out.push(
    '/usr/local/bin/chromium',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/microsoft-edge',
    '/usr/bin/brave-browser',
  );
  return out;
}

/** First existing Chromium/Chrome/Edge executable on this machine, or undefined (Playwright's own). */
export function findChromiumPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (p: string) => boolean = fs.existsSync,
): string | undefined {
  for (const cand of chromiumCandidates(env, platform)) {
    if (cand && exists(cand)) return cand;
  }
  return undefined;
}

/** Default Playwright browser cache directory per OS. */
export function playwrightCacheDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  if (env.PLAYWRIGHT_BROWSERS_PATH?.trim()) return env.PLAYWRIGHT_BROWSERS_PATH.trim();
  const home = userHomeDir(env, platform);
  if (platform === 'darwin') return path.posix.join(home, 'Library', 'Caches', 'ms-playwright');
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local');
    return path.win32.join(local, 'ms-playwright');
  }
  return path.posix.join(home, '.cache', 'ms-playwright');
}

/** Whether a Chromium-compatible browser (system Chrome/Edge/Chromium or Playwright cache) is available. */
export function hasChromium(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (p: string) => boolean = fs.existsSync,
): boolean {
  if (findChromiumPath(env, platform, exists)) return true;
  if (env.PLAYWRIGHT_BROWSERS_PATH?.trim()) return true;
  return exists(playwrightCacheDir(env, platform));
}
