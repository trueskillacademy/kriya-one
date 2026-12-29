// devtoolsd: starts chrome-devtools-mcp for one session (DT1). In the image it runs as `kriya-devtools` inside the
// jail (bin/kriya-devtoolsd, the one command `agent` may run as that user); stdin/stdout are the MCP channel the
// relay (mcp.mjs) holds. Each session gets its own folder /var/lib/kriya-devtools/s-<key>: home and tmp (0700, the
// throwaway Chromium profile is made in tmp by --isolated and deleted when the browser closes) and files (0755:
// screenshots and traces the session asked to save, readable by the session; kept a day). Nothing is taken from the
// caller but the session key. Without that user (a dev checkout) it runs as the caller, in its temp folder.
//
//   node lib/devtoolsd.mjs <session key>
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { serverArgs, serverEnv } from './policy.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ISOLATED_ROOT = '/var/lib/kriya-devtools';
export const HEADLESS_SHELL = '/usr/local/bin/chromium-headless-shell';
export const SESSION_MEM_LIMIT_GB = 4;
/** A page can grow by about 1 GB a second: above this it is not given the 3 s. */
const SESSION_MEM_HARD_GB = 6;
const SESSION_MEM_SUSTAIN_MS = 3_000;
const SESSION_MEM_SAMPLE_MS = 1_000;
const KEEP_FILES_MS = 24 * 3600_000;

export function memoryLimitMessage(limitGb = SESSION_MEM_LIMIT_GB) {
  return `the page used more than ${limitGb} GB; pause its animation loop or make the scene smaller`;
}

/** Triggers when RSS stays continuously above limitBytes for sustainMs, or is above hardBytes at one look. */
export function createMemoryWatch({ limitBytes = SESSION_MEM_LIMIT_GB * 1024 ** 3, hardBytes = SESSION_MEM_HARD_GB * 1024 ** 3, sustainMs = SESSION_MEM_SUSTAIN_MS, now = () => Date.now() } = {}) {
  let overSince = 0;
  return {
    sample(bytes) {
      if (bytes > hardBytes) {
        overSince = 0;
        return true;
      }
      if (bytes > limitBytes) {
        const t = now();
        if (!overSince) {
          overSince = t;
          return false;
        }
        if (t - overSince >= sustainMs) {
          overSince = 0;
          return true;
        }
        return false;
      }
      overSince = 0;
      return false;
    },
    reset() {
      overSince = 0;
    },
  };
}

/**
 * The server's output passes through as it comes (pass); a line of our own (own) waits for the end of a line that is
 * only half written, such as a large screenshot.
 */
export function lineGate(write) {
  let whole = true;
  const waiting = [];
  const flush = () => {
    for (const l of waiting.splice(0)) write(Buffer.from(l + '\n'));
  };
  return {
    pass(chunk) {
      const end = waiting.length ? chunk.indexOf(10) + 1 : 0;
      if (end) write(chunk.subarray(0, end)), flush();
      if (end < chunk.length) write(chunk.subarray(end));
      whole = chunk.length ? chunk[chunk.length - 1] === 10 : whole;
    },
    own(line) {
      waiting.push(line);
      if (whole) flush();
    },
  };
}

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

function hasWholePathAfter(str, prefix, target) {
  if (!str || !target) return false;
  const needle = prefix + target;
  let i = str.indexOf(needle);
  while (i !== -1) {
    const before = i === 0 ? '' : str[i - 1];
    const after = str[i + needle.length] ?? '';
    if ((i === 0 || before === ' ' || before === '\0') && (after === '' || after === '/' || after === ' ' || after === '\0')) return true;
    i = str.indexOf(needle, i + 1);
  }
  return false;
}

function isBrowserExec(cmd) {
  const idx = cmd.indexOf(' --');
  const head = idx > 0 ? cmd.slice(0, idx) : cmd;
  return /(?:chrom|headless[_-]shell|msedge|brave)/i.test(head);
}

function matchesSessionTmp(p, normTmp) {
  if (!normTmp) return false;
  if (hasWholePathAfter(p.env, 'TMPDIR=', normTmp)) return true;
  if (!isBrowserExec(p.cmd)) return false;
  return (
    hasWholePathAfter(p.cmd, '--user-data-dir=', normTmp) ||
    hasWholePathAfter(p.cmd, '--disk-cache-dir=', normTmp) ||
    hasWholePathAfter(p.cmd, '--crash-dumps-dir=', normTmp)
  );
}

function readAllProcs(selfPid = process.pid) {
  const all = new Map();
  if (process.platform === 'linux') {
    let names = [];
    try {
      names = fs.readdirSync('/proc');
    } catch {}
    for (const name of names) {
      if (!/^\d+$/.test(name)) continue;
      const pid = Number(name);
      if (pid === selfPid) continue;
      try {
        const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
        const rp = stat.lastIndexOf(')');
        const fields = stat.slice(rp + 2).split(' ');
        const ppid = Number(fields[1]);
        const pgrp = Number(fields[2]);
        const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim();
        const env = fs.readFileSync(`/proc/${pid}/environ`, 'utf8');
        all.set(pid, { pid, ppid, pgrp, cmd, env });
      } catch {}
    }
  } else if (process.platform !== 'win32') {
    const r = spawnSync('ps', ['-eo', 'pid=,ppid=,pgid=,args='], { encoding: 'utf8' });
    for (const line of (r.stdout || '').split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
      if (!m) continue;
      const pid = Number(m[1]);
      if (pid === selfPid) continue;
      all.set(pid, { pid, ppid: Number(m[2]), pgrp: Number(m[3]), cmd: m[4], env: '' });
    }
  }
  return all;
}

/** Find PIDs belonging ONLY to this session's process tree or exact whole tmp path (by PID/PGID, never by process name). */
export function findSessionPids(tmpDir, rootPid = 0, { procs } = {}) {
  const selfPid = process.pid;
  const all = procs ? new Map(procs.filter((p) => p.pid !== selfPid).map((p) => [p.pid, p])) : readAllProcs(selfPid);
  const normTmp = tmpDir && tmpDir.length > 1 ? tmpDir.replace(/\/+$/, '') : tmpDir || '';
  const matched = new Set();
  const pgrps = new Set();
  if (rootPid > 0 && all.has(rootPid)) {
    matched.add(rootPid);
    const rp = all.get(rootPid);
    if (rp.pgrp === rootPid) pgrps.add(rp.pgrp);
  }
  for (const p of all.values()) {
    if (matchesSessionTmp(p, normTmp)) {
      matched.add(p.pid);
      if (p.pgrp === p.pid) pgrps.add(p.pgrp);
    }
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const p of all.values()) {
      if (!matched.has(p.pid) && (matched.has(p.ppid) || pgrps.has(p.pgrp))) {
        matched.add(p.pid);
        changed = true;
      }
    }
  }
  return [...matched];
}

function signalPids(pids, sig) {
  for (const pid of pids) {
    try { process.kill(pid, sig); } catch {}
  }
}

/** Total resident memory (bytes) of this session's process tree. */
export function sessionTreeRssBytes(tmpDir, rootPid = 0) {
  if (process.platform === 'win32') return 0;
  const pids = findSessionPids(tmpDir, rootPid);
  if (!pids.length) return 0;
  let totalKb = 0;
  if (process.platform === 'linux') {
    for (const pid of pids) {
      try {
        const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
        const m = /^VmRSS:\s+(\d+)\s+kB/m.exec(status);
        if (m) totalKb += Number(m[1]);
      } catch {}
    }
  } else {
    const r = spawnSync('ps', ['-o', 'rss=', '-p', pids.join(',')], { encoding: 'utf8' });
    for (const line of (r.stdout || '').split('\n')) {
      const n = Number(line.trim());
      if (Number.isFinite(n) && n > 0) totalKb += n;
    }
  }
  return totalKb * 1024;
}

async function reapPids(listFn) {
  const first = listFn();
  if (!first.length) return;
  signalPids(first, 'SIGTERM');
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) {
    if (!listFn().length) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  const stuck = listFn();
  if (stuck.length) signalPids(stuck, 'SIGKILL');
}

async function reapSession(tmpDir, childPid) {
  if (process.platform === 'win32') {
    if (childPid > 0) spawnSync('taskkill', ['/pid', String(childPid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  await reapPids(() => findSessionPids(tmpDir, childPid));
}

async function reapBrowserOnly(tmpDir, childPid) {
  if (process.platform === 'win32') return;
  await reapPids(() => findSessionPids(tmpDir, childPid).filter((pid) => pid !== childPid));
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
    stdio: ['pipe', 'pipe', 'inherit'],
    cwd: files,
    env: serverEnv({ home, tmp, base: process.env }),
    detached: process.platform !== 'win32',
    windowsHide: true,
  });
  let room = true;
  const gate = lineGate((b) => (room = process.stdout.write(b)));
  child.stdout.on('data', (d) => {
    gate.pass(d);
    if (!room) child.stdout.pause();
  });
  process.stdout.on('drain', () => child.stdout.resume());
  let pendingMemError = null;
  let reapingBrowser = false;
  readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
    if (pendingMemError && line.trim()) {
      try {
        const m = JSON.parse(line);
        if (m?.method === 'tools/call' && m.id != null) {
          const msg = pendingMemError;
          pendingMemError = null;
          gate.own(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: msg }], isError: true } }));
          return;
        }
      } catch {}
    }
    if (!child.stdin.destroyed) child.stdin.write(line + '\n');
  }).on('close', () => {
    if (!child.stdin.destroyed) child.stdin.end();
  });

  const memWatcher = createMemoryWatch();
  const memWatch = setInterval(() => {
    if (closing || reapingBrowser || process.platform === 'win32') return;
    if (!memWatcher.sample(sessionTreeRssBytes(tmp, child.pid ?? 0))) return;
    reapingBrowser = true;
    pendingMemError = memoryLimitMessage(SESSION_MEM_LIMIT_GB);
    process.stderr.write(`web-devtools: ${pendingMemError}\n`);
    void reapBrowserOnly(tmp, child.pid ?? 0).finally(() => {
      reapingBrowser = false;
    });
  }, SESSION_MEM_SAMPLE_MS);
  memWatch.unref();

  let closing = false;
  const finish = async (code) => {
    if (closing) return;
    closing = true;
    clearInterval(parentWatch);
    clearInterval(memWatch);
    await reapSession(tmp, child.pid ?? 0);
    // The throwaway profile goes with the browser (--isolated); what's left of tmp and home goes now, files stay a day.
    for (const d of [tmp, home]) {
      try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
    }
    process.exit(code ?? 0);
  };
  const shutdown = (sig, code = 0) => {
    if (closing) return;
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      try { process.kill(child.pid, sig); } catch {}
      setTimeout(() => void finish(code), 3000).unref();
    } else {
      void finish(code);
    }
  };
  // If parent (mcp.mjs) is SIGKILL'd, our PPID changes (reparented to PID 1 / subreaper): tear down immediately.
  const parentPid = process.ppid;
  const parentWatch = setInterval(() => {
    if (process.platform !== 'win32' && parentPid > 1 && process.ppid !== parentPid) shutdown('SIGTERM', 1);
  }, 500);
  parentWatch.unref();

  child.on('exit', (code, sig) => void finish(code ?? (sig ? 1 : 0)));
  child.on('error', (e) => die(e.message));
  for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => shutdown(s, 0));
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
