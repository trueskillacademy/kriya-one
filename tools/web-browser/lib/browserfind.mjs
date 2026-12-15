// NAT-BROWSER1 (0.5.3) · which browser the web-browser tool runs: no side effects (the server's /healthz and Setup, the
// install script and the tool all ask it). In this order:
//   1. WEB_BROWSER_CHROME, CHROMIUM_PATH (set by hand: always first)
//   2. a browser installed on this computer (native runtime only; the agent image has its own): Google Chrome,
//      Chromium, Microsoft Edge, Brave —
//        Linux    the PATH (google-chrome[-stable], chromium[-browser], microsoft-edge[-stable], brave-browser[-stable]),
//                 then /usr/bin, /opt/google/chrome, /opt/microsoft/msedge, /opt/brave.com/brave, /snap/bin
//        macOS    /Applications and ~/Applications (Chrome, Chromium, Edge, Brave), Homebrew's chromium
//        Windows  Program Files, Program Files (x86) and %LOCALAPPDATA% (Chrome, Edge, Brave, Chromium)
//   3. Kriya's own Chromium: the Playwright cache that lib/browserinstall.mjs installs into — PLAYWRIGHT_BROWSERS_PATH
//      when set (then only there, as Playwright does), else ~/.cache/ms-playwright (Linux),
//      ~/Library/Caches/ms-playwright (macOS), %LOCALAPPDATA%\ms-playwright (Windows); the newest chromium-N first.
// About every laptop has Chrome, Edge or Brave: that one is used, Kriya downloads nothing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const LINUX_ON_PATH = ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge-stable', 'microsoft-edge', 'brave-browser-stable', 'brave-browser'];
const LINUX_FIXED = [
  '/usr/bin/google-chrome-stable', '/usr/bin/google-chrome', '/opt/google/chrome/chrome',
  '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium',
  '/usr/bin/microsoft-edge-stable', '/usr/bin/microsoft-edge', '/opt/microsoft/msedge/msedge',
  '/usr/bin/brave-browser-stable', '/usr/bin/brave-browser', '/opt/brave.com/brave/brave', '/snap/bin/brave',
];
const MAC_APPS = [
  'Google Chrome.app/Contents/MacOS/Google Chrome',
  'Chromium.app/Contents/MacOS/Chromium',
  'Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  'Brave Browser.app/Contents/MacOS/Brave Browser',
];

const isNative = (env) => env.KRIYA_RUNTIME === 'native';
const homeOf = (env, platform) => (platform === 'win32' ? env.USERPROFILE || env.HOME || os.homedir() : env.HOME || (isNative(env) ? os.homedir() : '/home/agent'));

/** Where Kriya's own Chromium goes (and Playwright's `install chromium` puts it): the Playwright cache. */
export function kriyaBrowserDir(env = process.env, platform = process.platform) {
  if (env.PLAYWRIGHT_BROWSERS_PATH?.trim()) return env.PLAYWRIGHT_BROWSERS_PATH.trim();
  const home = homeOf(env, platform);
  if (platform === 'win32') return path.win32.join(env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local'), 'ms-playwright');
  if (platform === 'darwin') return path.posix.join(home, 'Library', 'Caches', 'ms-playwright');
  return path.posix.join(home, '.cache', 'ms-playwright');
}

/** The product a browser's path names (for Setup and /healthz). */
export function browserName(p) {
  const s = String(p);
  if (/msedge|microsoft-edge|Microsoft Edge/i.test(s)) return 'Microsoft Edge';
  if (/brave/i.test(s)) return 'Brave';
  if (/google-chrome|Google Chrome\.app|Google[\\/]Chrome|google[\\/]chrome/.test(s) && !/for Testing/.test(s)) return 'Google Chrome';
  return 'Chromium';
}

/** Every place looked at, in order: [{ path, kind: 'env' | 'system' | 'kriya' }] (most don't exist). */
export function browserCandidates(env = process.env, platform = process.platform, exists = fs.existsSync, readdir = fs.readdirSync) {
  const pm = platform === 'win32' ? path.win32 : path.posix;
  const out = [];
  const add = (kind, ...ps) => { for (const p of ps) if (p) out.push({ path: p, kind }); };
  add('env', env.WEB_BROWSER_CHROME, env.CHROMIUM_PATH);
  const home = homeOf(env, platform);

  // ---- 2. installed on this computer
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || pm.join(home, 'AppData', 'Local');
    const pf = env.ProgramFiles || 'C:\\Program Files';
    const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const app = (...rel) => [pf, pf86, local].map((root) => pm.join(root, ...rel));
    add('system',
      ...app('Google', 'Chrome', 'Application', 'chrome.exe'),
      pm.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      pm.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      pm.join(local, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      ...app('BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      ...app('Chromium', 'Application', 'chrome.exe'),
    );
  } else if (isNative(env)) {
    if (platform === 'darwin') {
      for (const base of ['/Applications', pm.join(home, 'Applications')]) add('system', ...MAC_APPS.map((a) => pm.join(base, a)));
      add('system', '/opt/homebrew/bin/chromium', '/usr/local/bin/chromium');
    } else {
      for (const dir of String(env.PATH || '').split(':')) if (dir && pm.isAbsolute(dir)) add('system', ...LINUX_ON_PATH.map((n) => pm.join(dir, n)));
      add('system', ...LINUX_FIXED);
    }
  } else add('system', '/usr/local/bin/chromium'); // the agent image's own

  // ---- 3. Kriya's own Chromium (the Playwright cache)
  const roots = env.PLAYWRIGHT_BROWSERS_PATH?.trim()
    ? [env.PLAYWRIGHT_BROWSERS_PATH.trim()]
    : platform === 'darwin' ? [kriyaBrowserDir(env, platform), pm.join(home, '.cache', 'ms-playwright')] : [kriyaBrowserDir(env, platform)];
  const subpaths =
    platform === 'win32' ? ['chrome-win64\\chrome.exe', 'chrome-win\\chrome.exe']
    : platform === 'darwin' ? [
        'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium',
        'chrome-mac-x64/Chromium.app/Contents/MacOS/Chromium',
        'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
      ]
    : ['chrome-linux-arm64/chrome', 'chrome-linux64/chrome', 'chrome-linux/chrome'];
  for (const root of roots) {
    if (!exists(root)) continue;
    let dirs = [];
    try { dirs = readdir(root); } catch { continue; }
    dirs = dirs.filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
    for (const d of dirs) add('kriya', ...subpaths.map((s) => pm.join(root, d, s)));
  }
  return out;
}

/** Every browser that is there, in the order of use: [{ path, kind, name }]. */
export function findBrowsers(env = process.env, platform = process.platform, exists = fs.existsSync, readdir = fs.readdirSync) {
  const seen = new Set();
  const out = [];
  for (const c of browserCandidates(env, platform, exists, readdir)) {
    if (seen.has(c.path) || !exists(c.path)) continue;
    seen.add(c.path);
    out.push({ path: c.path, kind: c.kind, name: c.kind === 'kriya' ? 'Chromium' : browserName(c.path) });
  }
  return out;
}

/** The browser the tool uses: { path, kind, name }, or null (none: lib/browserinstall.mjs installs one). */
export function findBrowser(env = process.env, platform = process.platform, exists = fs.existsSync, readdir = fs.readdirSync) {
  return findBrowsers(env, platform, exists, readdir)[0] ?? null;
}

/** Its path, or null (the tool's long-standing API). */
export function chromePath(env = process.env, platform = process.platform, exists = fs.existsSync, readdir = fs.readdirSync) {
  return findBrowser(env, platform, exists, readdir)?.path ?? null;
}

/** "Google Chrome (installed on this computer)", "Kriya's own Chromium", "Chromium (CHROMIUM_PATH)". */
export function browserLabel(b) {
  if (!b) return 'none';
  if (b.kind === 'kriya') return 'Kriya’s own Chromium';
  if (b.kind === 'env') return `${b.name} (set by CHROMIUM_PATH / WEB_BROWSER_CHROME)`;
  return `${b.name} (installed on this computer)`;
}

/** The major version in "156.0.8078.4" (a profile's "Last Version", a browser's --version), or 0. */
export const major = (v) => Number(String(v ?? '').match(/(\d+)\.\d+/)?.[1] ?? 0);

/**
 * The browser for a profile. A new profile (no `Last Version`): the first found. An existing one stays on the browser
 * that made it, as long as that one is not older than the profile (Chromium refuses or resets a profile from a newer
 * version, and with it the logins):
 *   - `used` = the record of the browser it last ran on (recordBrowserUsed); Kriya's own Chromium matches any of its
 *     versions (the newest), a system browser its path;
 *   - no record (a profile from 0.5.2 or earlier, which used the Playwright cache before any system browser): Kriya's own.
 * Switching an existing profile to another product loses its logins on macOS: Chrome, Chromium/Chrome for Testing,
 * Edge and Brave each keep the cookie key under their own Keychain item. When that browser is gone: the first that is
 * not older than the profile, else the first. CHROMIUM_PATH / WEB_BROWSER_CHROME always win.
 * `versionOf(path)` → "X.Y.Z.W" or '' (unknown counts as fitting).
 */
export function pickForProfile(found, profileVersion, versionOf, used = null) {
  if (!found.length) return null;
  const want = major(profileVersion);
  if (!want || found[0].kind === 'env') return found[0];
  const fits = (b) => {
    const v = major(versionOf(b.path));
    return !v || v >= want;
  };
  const kriyaOwn = () => found.find((b) => b.kind === 'kriya');
  const same = !used ? kriyaOwn() : used.kind === 'kriya' ? kriyaOwn() : found.find((b) => b.path === used.path);
  if (same && fits(same)) return same;
  return found.find(fits) ?? found[0];
}

const USED = 'browser-used.json';

/** The browser for the profile in `stateDir` (<stateDir>/profile, the tool's): findBrowsers + pickForProfile. */
export function profileBrowser(stateDir, { env = process.env, platform = process.platform, exists = fs.existsSync, readdir = fs.readdirSync, versionOf = () => '' } = {}) {
  const found = findBrowsers(env, platform, exists, readdir);
  if (found.length < 2) return found[0] ?? null;
  const read = (f) => {
    try { return fs.readFileSync(path.join(stateDir, f), 'utf8').trim(); } catch { return ''; }
  };
  let used = null;
  try { used = JSON.parse(read(USED) || 'null'); } catch {}
  return pickForProfile(found, read(path.join('profile', 'Last Version')), versionOf, used?.path ? used : null);
}

/** Remember which browser runs the profile in `stateDir` (profileBrowser keeps it next time). Never throws. */
export function recordBrowserUsed(stateDir, b) {
  if (!b?.path) return;
  try {
    const f = path.join(stateDir, USED);
    let prev = null;
    try { prev = JSON.parse(fs.readFileSync(f, 'utf8')); } catch {}
    if (prev?.path === b.path && prev?.kind === b.kind) return;
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(`${f}.${process.pid}.tmp`, JSON.stringify({ path: b.path, kind: b.kind, name: b.name, at: Date.now() }));
    fs.renameSync(`${f}.${process.pid}.tmp`, f);
  } catch {}
}
