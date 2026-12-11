// devtoolsd: starts chrome-devtools-mcp for one session (DT1). In the image it runs as `kriya-devtools` inside the
// jail (bin/kriya-devtoolsd, the one command `agent` may run as that user); stdin/stdout are the MCP channel the
// relay (mcp.mjs) holds. Each session gets its own folder /var/lib/kriya-devtools/s-<key>: home and tmp (0700, the
// throwaway Chromium profile is made in tmp by --isolated and deleted when the browser closes) and files (0755:
// screenshots and traces the session asked to save, readable by the session; kept a day). Nothing is taken from the
// caller but the session key. Without that user (a dev checkout) it runs as the caller, in its temp folder.
//
//   node lib/devtoolsd.mjs <session key>
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serverArgs, serverEnv } from './policy.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ISOLATED_ROOT = '/var/lib/kriya-devtools';
export const HEADLESS_SHELL = '/usr/local/bin/chromium-headless-shell';
const KEEP_FILES_MS = 24 * 3600_000;

/** Cross-OS user tag (never calls process.getuid() unguarded on Windows). */
export function uidTag(getuid = process.getuid) {
  return typeof getuid === 'function' ? String(getuid()) : 'native';
}

/** Resolve the native state/temp directory for web-devtools (prefers <instDir>/devtools-tmp, else os.tmpdir()). */
export function nativeStateRoot(env = process.env, platform = process.platform, getuid = process.getuid) {
  if (env.WEB_DEVTOOLS_STATE?.trim()) return env.WEB_DEVTOOLS_STATE.trim();
  const pm = platform === 'win32' ? path.win32 : path;
  if (env.KRIYA_RUNTIME === 'native') {
    const agentRoot = env.KRIYA_AGENT_ROOT || env.UPA_HOME;
    if (agentRoot?.trim()) {
      return pm.join(pm.dirname(agentRoot.trim()), 'devtools-tmp');
    }
  }
  return pm.join(os.tmpdir(), `kriya-devtools-${uidTag(getuid)}`);
}

/** Helpful OS-specific guidance when no Chrome/Edge/Brave/Chromium/Playwright binary is installed (T1/T6). */
export function missingBrowserGuidance(platform = process.platform, env = process.env) {
  const pwCmd = env.KRIYA_RUNTIME === 'native'
    ? 'npx playwright-core install chromium-headless-shell'
    : 'npx playwright install chromium-headless-shell';
  if (platform === 'darwin') {
    return (
      `No Chromium-based browser found on macOS (Safari does not support Chrome DevTools Protocol). ` +
      `Install Google Chrome, Brave, or Microsoft Edge, or download Playwright's lightweight headless shell on demand with: ${pwCmd}`
    );
  }
  if (platform === 'win32') {
    return (
      `No Chromium-based browser found on Windows. ` +
      `Install Google Chrome, Microsoft Edge, or Brave, or run: ${pwCmd}`
    );
  }
  return (
    `No Chromium-based browser found (set WEB_DEVTOOLS_CHROMIUM or CHROMIUM_PATH, install Chromium/Chrome/Brave/Edge, or run: ${pwCmd})`
  );
}

/** A root-owned file nobody else can change, in root-owned folders (strict: no program of the caller's choice). */
function trusted(exe) {
  try {
    let p = fs.realpathSync(exe);
    const st = fs.statSync(p);
    if (!st.isFile() || st.uid !== 0 || st.mode & 0o022) return false;
    for (p = path.dirname(p); ; p = path.dirname(p)) {
      const d = fs.statSync(p);
      if (d.uid !== 0 || d.mode & 0o022) return false;
      if (p === '/') return true;
    }
  } catch {
    return false;
  }
}

/** chrome-devtools-mcp's entry: UPA_NODE_MODULES, checkout node_modules, or container /opt/upa/node_modules. */
export function serverEntry(env = process.env) {
  const rel = 'chrome-devtools-mcp/out/Default/gen/src/bin/chrome-devtools-mcp.js';
  const roots = [env.UPA_NODE_MODULES, path.resolve(HERE, '../../../node_modules'), '/opt/upa/node_modules'].filter(Boolean);
  for (const nm of roots) {
    const p = path.join(nm, rel);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function nativeChromiumCandidates(env = process.env, platform = process.platform, exists = fs.existsSync, readdir = fs.readdirSync) {
  if (platform === 'win32') {
    const pm = path.win32;
    const cands = [env.WEB_DEVTOOLS_CHROMIUM, env.CHROMIUM_PATH].filter(Boolean);
    const localAppData = env.LOCALAPPDATA || (env.USERPROFILE ? pm.join(env.USERPROFILE, 'AppData', 'Local') : '');
    const progFiles = env.ProgramFiles || 'C:\\Program Files';
    const progFilesX86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    for (const root of [env.PLAYWRIGHT_BROWSERS_PATH, localAppData ? pm.join(localAppData, 'ms-playwright') : ''].filter(Boolean)) {
      if (!exists(root)) continue;
      let entries = [];
      try {
        entries = readdir(root);
      } catch {
        continue;
      }
      const shells = entries.filter((d) => /^chromium_headless_shell-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
      for (const d of shells) {
        for (const s of ['chrome-headless-shell-win64\\chrome-headless-shell.exe', 'chrome-win\\headless_shell.exe']) {
          cands.push(pm.join(root, d, s));
        }
      }
      const chromes = entries.filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
      for (const d of chromes) {
        for (const s of ['chrome-win64\\chrome.exe', 'chrome-win\\chrome.exe']) cands.push(pm.join(root, d, s));
      }
    }
    cands.push(
      pm.join(progFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      pm.join(progFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ...(localAppData ? [pm.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe')] : []),
      pm.join(progFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      pm.join(progFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      ...(localAppData ? [pm.join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe')] : []),
      pm.join(progFiles, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      pm.join(progFilesX86, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      ...(localAppData ? [pm.join(localAppData, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe')] : []),
    );
    return cands;
  }
  const cands = [env.WEB_DEVTOOLS_CHROMIUM, HEADLESS_SHELL, env.CHROMIUM_PATH, '/usr/local/bin/chromium'].filter(Boolean);
  const home = env.HOME || os.homedir();
  const pwRoots = [
    env.PLAYWRIGHT_BROWSERS_PATH,
    ...(platform === 'darwin' ? [path.join(home, 'Library', 'Caches', 'ms-playwright')] : []),
    path.join(home, '.cache', 'ms-playwright'),
  ].filter(Boolean);
  for (const root of pwRoots) {
    if (!exists(root)) continue;
    let entries = [];
    try {
      entries = readdir(root);
    } catch {
      continue;
    }
    const shells = entries.filter((d) => /^chromium_headless_shell-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
    const shellSubpaths =
      platform === 'darwin'
        ? [
            'chrome-headless-shell-mac-arm64/chrome-headless-shell',
            'chrome-headless-shell-mac-x64/chrome-headless-shell',
            'chrome-mac/headless_shell',
          ]
        : ['chrome-headless-shell-linux-arm64/chrome-headless-shell', 'chrome-headless-shell-linux64/chrome-headless-shell', 'chrome-linux/headless_shell'];
    for (const d of shells) {
      for (const s of shellSubpaths) cands.push(path.join(root, d, s));
    }
    const chromes = entries.filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
    const chromeSubpaths =
      platform === 'darwin'
        ? [
            'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
            'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
            'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium',
            'chrome-mac-x64/Chromium.app/Contents/MacOS/Chromium',
            'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
          ]
        : ['chrome-linux-arm64/chrome', 'chrome-linux64/chrome', 'chrome-linux/chrome'];
    for (const d of chromes) {
      for (const s of chromeSubpaths) cands.push(path.join(root, d, s));
    }
  }
  if (platform === 'darwin') {
    cands.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      path.join(home, 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome'),
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/opt/homebrew/bin/chromium',
    );
  } else {
    cands.push('/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/microsoft-edge', '/usr/bin/brave-browser', '/snap/bin/chromium');
  }
  return cands;
}

/** Discover a Chromium binary for web-devtools (strict container mode: root-owned headless shell only; native/dev: Playwright or system Chromium). */
export function findChromium(strict, env = process.env, platform = process.platform, exists = fs.existsSync, readdir = fs.readdirSync) {
  const cands = strict ? [HEADLESS_SHELL] : nativeChromiumCandidates(env, platform, exists, readdir);
  return cands.find((c) => exists(c) && (!strict || trusted(c))) ?? null;
}

/** Session folders older than a day (their server long gone): removed, in the background. */
async function sweep(root) {
  const now = Date.now();
  for (const d of await fs.promises.readdir(root).catch(() => [])) {
    if (!d.startsWith('s-')) continue;
    const p = path.join(root, d);
    const st = await fs.promises.lstat(p).catch(() => null);
    if (st?.isDirectory() && now - st.mtimeMs > KEEP_FILES_MS) await fs.promises.rm(p, { recursive: true, force: true }).catch(() => {});
  }
}

function main() {
  const die = (m) => {
    process.stderr.write(`web-devtools: ${m}\n`);
    process.exit(2);
  };
  const key = String(process.argv[2] || '');
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(key)) die('a session key ([a-z0-9-]) is the one argument');
  const strict = process.env.KRIYA_RUNTIME !== 'native' && process.env.WEB_DEVTOOLS_STRICT === '1';
  const hasUid = typeof process.getuid === 'function';
  const myUid = hasUid ? process.getuid() : null;
  const root = strict ? ISOLATED_ROOT : nativeStateRoot(process.env, process.platform);
  if (strict) {
    let st;
    try {
      st = fs.statSync(root);
    } catch {
      die(`no ${root} (the image makes it)`);
    }
    if (hasUid && st.uid !== myUid) die(`${root} is not this user's`);
  } else fs.mkdirSync(root, { recursive: true, mode: 0o711 });
  const dir = path.join(root, `s-${key}`);
  try {
    fs.mkdirSync(dir, { mode: 0o711 });
  } catch (e) {
    if (e.code !== 'EEXIST' || (hasUid && fs.lstatSync(dir).uid !== myUid) || !fs.lstatSync(dir).isDirectory()) die(`can't make ${dir}: ${e.message}`);
  }
  const home = path.join(dir, 'home'), tmp = path.join(dir, 'tmp'), files = path.join(dir, 'files');
  for (const [d, m] of [[home, 0o700], [tmp, 0o700], [files, 0o755]]) {
    fs.mkdirSync(d, { recursive: true });
    try { fs.chmodSync(d, m); } catch {}
  }
  // Playwright's headless shell (in the image beside Chromium): full Chromium's process-singleton needs a new unix
  // socket, which the jail's seccomp filter refuses; the shell has none and renders and traces the same.
  const exe = findChromium(strict, process.env);
  if (!exe) die(strict ? 'no Chromium (a root-owned one) found' : missingBrowserGuidance(process.platform, process.env));
  const entry = serverEntry();
  if (!entry) die('chrome-devtools-mcp is not installed (npm ci)');
  void sweep(root);
  if (process.platform !== 'win32') {
    try { process.umask(0o022); } catch {}
  }
  const child = spawn(process.execPath, serverArgs({ entry, exe, workspace: files }), {
    stdio: 'inherit',
    cwd: files,
    env: serverEnv({ home, tmp, base: process.env }),
    windowsHide: true,
  });
  const done = (code) => {
    // The throwaway profile goes with the browser (--isolated); what's left of tmp and home goes now, files stay a day.
    for (const d of [tmp, home]) fs.rmSync(d, { recursive: true, force: true });
    process.exit(code ?? 0);
  };
  child.on('exit', (code, sig) => done(code ?? (sig ? 1 : 0)));
  child.on('error', (e) => die(e.message));
  for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => child.kill(s));
}

const isMain = () => {
  if (!process.argv[1]) return false;
  try {
    const a = fs.realpathSync(process.argv[1]);
    const b = fs.realpathSync(fileURLToPath(import.meta.url));
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
};
if (isMain()) main();
