// One persistent Chromium for the tool: its own profile under
// state/profile (logins survive restarts), no debugging port: it is held over --remote-debugging-pipe by the broker
// lib/browserd.mjs (as the user kriya-browser in the agent image, SEC1), detached from whoever started it, so the MCP
// servers, the canvas backend and the guard reach the same browser through its socket (lib/sockcdp.mjs) and
// whichever of them finds it gone starts it again. How it is launched (headless or on a virtual display, GPU or
// software, the honest identity) is lib/engine.mjs; state/engine.json says how the running one was; lib/guard.mjs
// applies the identity to every target.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensurePulse, pulseEnv } from './audio.mjs';
import { ensureDisplay, xvfbPath } from './display.mjs';
import { displayWanted, gpuWanted, identity, siteNeedsDisplay, softwareRenderer } from './engine.mjs';
import { readSettings } from './settings.mjs';
import { audioOn } from './sound.mjs';
import { SCHEME, connectUrl, jsonRequest, placement } from './sockcdp.mjs';

export const TOOL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Runtime data under UPA_HOME (the tool folder is read-only in the agent image), as file-downloader does.
export const STATE = process.env.WEB_BROWSER_STATE || (process.env.UPA_HOME ? path.join(process.env.UPA_HOME, 'tool-data', 'web-browser') : path.join(TOOL_DIR, 'state'));
export const PROFILE = path.join(STATE, 'profile');
export const VIEWPORT = { width: 1280, height: 800 };
const ACTIVE = path.join(STATE, 'active.json');
const ENGINE = path.join(STATE, 'engine.json');
const LOCK = path.join(STATE, 'launch.lock');
fs.mkdirSync(STATE, { recursive: true });

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function chromePath(env = process.env, platform = process.platform, exists = fs.existsSync, readdir = fs.readdirSync) {
  const pm = platform === 'win32' ? path.win32 : path;
  const cands = [env.WEB_BROWSER_CHROME, env.CHROMIUM_PATH];
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || (env.USERPROFILE ? pm.join(env.USERPROFILE, 'AppData', 'Local') : '');
    const progFiles = env.ProgramFiles || 'C:\\Program Files';
    const progFilesX86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    for (const root of [env.PLAYWRIGHT_BROWSERS_PATH, localAppData ? pm.join(localAppData, 'ms-playwright') : '']) {
      if (!root || !exists(root)) continue;
      let entries = [];
      try {
        entries = readdir(root);
      } catch {
        continue;
      }
      const dirs = entries.filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
      for (const d of dirs) for (const s of ['chrome-win64\\chrome.exe', 'chrome-win\\chrome.exe']) cands.push(pm.join(root, d, s));
    }
    // System Chrome, Microsoft Edge, and Brave (Chromium) on Windows (real DirectX/ANGLE GPU support)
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
    return cands.find((f) => f && exists(f)) ?? null;
  }
  cands.push('/usr/local/bin/chromium');
  const native = env.KRIYA_RUNTIME === 'native';
  const fallbackHome = native ? os.homedir() : '/home/agent';
  const home = env.HOME || fallbackHome;
  const pwRoots = [
    env.PLAYWRIGHT_BROWSERS_PATH,
    ...(platform === 'darwin' ? [path.join(home, 'Library/Caches/ms-playwright')] : []),
    path.join(home, '.cache/ms-playwright'),
  ];
  for (const root of pwRoots) {
    if (!root || !exists(root)) continue;
    let entries = [];
    try {
      entries = readdir(root);
    } catch {
      continue;
    }
    const dirs = entries.filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
    const subpaths =
      platform === 'darwin'
        ? [
            'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
            'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
            'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium',
            'chrome-mac-x64/Chromium.app/Contents/MacOS/Chromium',
            'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
          ]
        : ['chrome-linux-arm64/chrome', 'chrome-linux64/chrome', 'chrome-linux/chrome'];
    for (const d of dirs) for (const s of subpaths) cands.push(path.join(root, d, s));
  }
  if (native) {
    if (platform === 'darwin') {
      cands.push(
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        path.join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
        '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        '/opt/homebrew/bin/chromium',
      );
    } else {
      cands.push('/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/microsoft-edge', '/usr/bin/brave-browser', '/snap/bin/chromium');
    }
  }
  return cands.find((f) => f && exists(f)) ?? null;
}

/** Helpful guidance when no Chromium-compatible browser is installed (including Safari-only Macs, T6). */
export function browserMissingHint(platform = process.platform) {
  if (platform === 'darwin') {
    return 'no Chromium-based browser found on macOS (Safari does not support CDP). Install Google Chrome, Brave, or Microsoft Edge, or run `npx playwright-core install chromium`.';
  }
  if (platform === 'win32') {
    return 'no Chromium-based browser found on Windows. Install Google Chrome, Microsoft Edge, or Brave, or run `npx playwright-core install chromium`.';
  }
  return 'no Chromium found (set CHROMIUM_PATH, install Chromium/Chrome/Edge/Brave, or run `npx playwright-core install chromium`).';
}

// ---------------------------------------------------------------- CDP client (Node's built-in WebSocket)
export class CDP {
  static connect(url) {
    return new Promise((resolve, reject) => {
      const ws = String(url).startsWith(SCHEME) ? connectUrl(where().socket, url) : new WebSocket(url);
      const c = new CDP(ws);
      const t = setTimeout(() => (ws.close(), reject(new Error('CDP connect timed out'))), 5000);
      ws.onopen = () => (clearTimeout(t), resolve(/\/devtools\/page\//.test(url) ? c.identify() : c));
      ws.onerror = () => (clearTimeout(t), reject(new Error('CDP connect failed')));
    });
  }

  constructor(ws) {
    this.ws = ws;
    this.n = 0;
    this.pending = new Map();
    this.handlers = new Map();
    this.closed = false;
    ws.onmessage = (e) => {
      const m = JSON.parse(typeof e.data === 'string' ? e.data : Buffer.from(e.data).toString());
      if (m.id && this.pending.has(m.id)) {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result ?? {});
      } else if (m.method) for (const f of this.handlers.get(m.method) ?? []) f(m.params, m.sessionId);
    };
    ws.onclose = () => {
      this.closed = true;
      for (const p of this.pending.values()) p.reject(new Error('lost the connection to the page'));
      this.pending.clear();
      for (const f of this.handlers.get('close') ?? []) f();
    };
  }

  /** Every client of a page sets the identity too (lib/engine.mjs): Chromium resets navigator.platform at the next
   *  navigation while any attached client has no override, whatever the guard set. */
  async identify() {
    const id = engineState()?.identity;
    if (id) await this.send('Emulation.setUserAgentOverride', { userAgent: id.userAgent, acceptLanguage: id.acceptLanguage, platform: id.platform, userAgentMetadata: id.userAgentMetadata }, 5000).catch(() => {});
    return this;
  }

  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
    return () => { const l = this.handlers.get(method); const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); };
  }

  /** `sessionId`: a flat session of a target attached through this connection (Target.attachToTarget flatten). */
  send(method, params = {}, timeout = 20000, sessionId = undefined) {
    if (this.closed) return Promise.reject(new Error('lost the connection to the page'));
    const id = ++this.n;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => (this.pending.delete(id), reject(new Error(`${method} timed out`))), timeout);
      this.pending.set(id, { resolve: (v) => (clearTimeout(t), resolve(v)), reject: (e) => (clearTimeout(t), reject(e)) });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  close() {
    try { this.ws.close(); } catch {}
  }
}

// ---------------------------------------------------------------- the browser process
/** Where the broker's socket is and whether Chromium runs as its own user (lib/sockcdp.mjs placement). */
export const where = () => placement(STATE);

/** The DevTools JSON endpoints (/json/list, /json/new?url, /json/close/<id>, /json/version), through the broker. */
export async function http(p, method = 'GET', timeout = 2000) {
  return jsonRequest(where().socket, p, Math.max(timeout, 1000));
}

export async function running() {
  try { await http('/json/version', 'GET', 1000); return true; } catch { return false; }
}

function chromeVersion(exe) {
  try { return execFileSync(exe, ['--version'], { encoding: 'utf8', timeout: 5000 }).match(/(\d+\.\d+\.\d+\.\d+)/)?.[1] ?? '140.0.0.0'; } catch { return '140.0.0.0'; }
}

/** How the running browser was launched (state/engine.json): display, gpu, renderer, identity, why. */
export function engineState() {
  try { return JSON.parse(fs.readFileSync(ENGINE, 'utf8')); } catch { return null; }
}

/** The guard (lib/guard.mjs) for the running browser: started if it isn't alive. */
export async function ensureGuard(fresh = false) {
  const pidFile = path.join(STATE, 'guard.pid');
  // Alive, and really the guard (on Linux check /proc/cmdline; on macOS/Windows verify PID liveness with signal 0).
  try {
    const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
    if (Number.isInteger(pid) && pid > 0) {
      if (process.platform === 'linux') {
        if (fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('guard.mjs')) return;
      } else {
        process.kill(pid, 0);
        return;
      }
    }
  } catch {}
  if (!engineState()) return;
  fs.rmSync(pidFile, { force: true });
  const log = fs.openSync(path.join(STATE, 'guard.log'), 'a');
  const p = spawn(process.execPath, [path.join(TOOL_DIR, 'lib', 'guard.mjs')], { detached: true, stdio: ['ignore', log, log], env: { ...process.env, WEB_BROWSER_STATE: STATE, GUARD_FRESH: fresh ? '1' : '' }, windowsHide: true });
  p.unref();
  fs.closeSync(log);
  for (let i = 0; i < 50 && !fs.existsSync(pidFile) && p.exitCode === null; i++) await sleep(100);
}

/** The WebGL renderer of a fresh tab (null: no WebGL at all, the GPU process failed). */
async function renderer() {
  const pg = await http('/json/new?about:blank', 'PUT');
  try {
    const c = await CDP.connect(pg.webSocketDebuggerUrl);
    try {
      const r = await c.send('Runtime.evaluate', { returnByValue: true, expression: `(() => { const g = document.createElement('canvas').getContext('webgl'); const d = g && g.getExtension('WEBGL_debug_renderer_info'); return d ? g.getParameter(d.UNMASKED_RENDERER_WEBGL) : null; })()` }, 15000);
      return r.result?.value ?? null;
    } finally { c.close(); }
  } finally { await http(`/json/close/${pg.id}`).catch(() => {}); }
}

// ---------------------------------------------------------------- UPG4: a broker an older build started
// browserd is detached: it outlives the Kriya server that started it, so after an upgrade (the same app folder, new
// code) the old build's broker, guard and Chromium kept serving the new build's tools until stopped by hand. Each
// broker records the build that started it (browserd.json `build`); a running broker of another build is stopped
// (Browser.close: Chromium reopens its tabs at the next start, the guard exits with it) and the next use starts one
// of this build: ensureBrowser before any use, and the canvas backend at its start (the server's start-up check runs
// it), so a server restart onto a new build clears it too.

/** The build of this tool's code: the app folder's BUILD_ID, as the Kriya server reads it (UPA_BUILD_ID wins), or
 *  null (a checkout without one: nothing is ever called stale then). */
export function codeBuild(env = process.env, toolDir = TOOL_DIR) {
  const ok = (s) => (/^[0-9A-Za-z][0-9A-Za-z.+_:-]{0,119}$/.test(s) ? s : null);
  if (env.UPA_BUILD_ID) return ok(String(env.UPA_BUILD_ID).trim());
  try { return ok(fs.readFileSync(path.join(toolDir, '..', '..', 'BUILD_ID'), 'utf8').trim()); } catch { return null; }
}

/** What the running broker wrote about itself (its run folder's browserd.json), or null. */
export function brokerInfo(place = where()) {
  try { return JSON.parse(fs.readFileSync(path.join(place.run, 'browserd.json'), 'utf8')); } catch { return null; }
}

/** A broker another build started: this build is known and the broker's record names another (or none: a broker
 *  from before 0.5.0 RC3 wrote no build). No record at all (it is still starting) is never stale. */
export const brokerStale = (info, ours) => !!ours && !!info && typeof info === 'object' && info.build !== ours;

/** Stop the running broker when an older (another) build started it; true when it did. Never one of another user's
 *  (isolated: kriya-browser's, replaced with the image). */
export async function retireStaleBroker({ place = where(), ours = codeBuild(), log = (m) => console.error(m) } = {}) {
  if (place.isolated) return false;
  const info = brokerInfo(place);
  if (!brokerStale(info, ours) || !(await running())) return false;
  log(`web-browser: the running browser (broker pid ${info.pid}) is build ${info.build || 'from before 0.5.0 RC3'}, this is ${ours}: stopping it so this build's starts`);
  await stopBrowser();
  if (await running()) {
    try { if (Number.isInteger(info.pid) && info.pid > 0) process.kill(info.pid, 'SIGTERM'); } catch {}
    for (let i = 0; i < 60 && (await running()); i++) await sleep(100);
  }
  return true;
}

let starting = null;
let nextLaunch = null; // restartBrowser(): the display to launch with once
/** Start Chromium if it isn't running (one per tool: a lock file keeps the MCP server and the backend from racing). */
export function ensureBrowser() {
  starting ??= (async () => {
    if ((await running()) && !(await retireStaleBroker())) return void (await ensureGuard());
    const exe = chromePath();
    if (!exe) throw new Error(browserMissingHint());
    let fd = null;
    for (let i = 0; i < 100 && fd === null; i++) {
      try { fd = fs.openSync(LOCK, 'wx'); } catch {
        try { if (Date.now() - fs.statSync(LOCK).mtimeMs > 30000) fs.rmSync(LOCK, { force: true }); } catch {}
        await sleep(200);
        if (await running()) return void (await ensureGuard()); // the other process started it
      }
    }
    try {
      if (await running()) return void (await ensureGuard());
      const settings = readSettings(STATE);
      const want = { display: nextLaunch?.display ?? displayWanted(settings, process.env, !!xvfbPath()), ...gpuWanted({ ...process.env, ...(settings.gpu && !process.env.KRIYA_GPU ? { KRIYA_GPU: '1' } : {}) }) };
      nextLaunch = null;
      await launch(exe, want, settings);
      if (want.gpu) {
        const r = await renderer().catch(() => null);
        if (softwareRenderer(r)) { // the GPU process did not come up on the GPU: software, as without one
          await stopBrowser();
          await launch(exe, { ...want, gpu: false, reason: `the GPU did not start (WebGL: ${r ?? 'none'}): software rendering` }, settings);
        } else saveEngine({ renderer: r });
      }
      if (!engineState()?.renderer) saveEngine({ renderer: await renderer().catch(() => null) });
      await fitViewport().catch(() => {});
    } finally {
      if (fd !== null) { fs.closeSync(fd); fs.rmSync(LOCK, { force: true }); }
    }
  })().finally(() => { starting = null; });
  return starting;
}

function saveEngine(patch) {
  fs.writeFileSync(ENGINE, JSON.stringify({ ...(engineState() ?? {}), ...patch }));
}

/** The command that starts the broker: through sudo as kriya-browser when the browser is isolated, else node. */
export function brokerCommand(opts, place = where(), env = process.env) {
  const json = JSON.stringify(opts);
  if (place.isolated) {
    const wrapper = env.WEB_BROWSER_BROKER || path.join(TOOL_DIR, 'bin', 'kriya-browserd');
    return [env.WEB_BROWSER_SUDO || 'sudo', ['-n', '-u', env.WEB_BROWSER_USER || 'kriya-browser', wrapper, json]];
  }
  return [process.execPath, [path.join(TOOL_DIR, 'lib', 'browserd.mjs'), json]];
}

async function launch(exe, { display, gpu, reason }, settings) {
  const place = where();
  // An audio output like any desktop (PulseAudio, lib/audio.mjs), when it is installed; Chromium (another user when
  // isolated) reaches its socket through the group.
  const pulse = (await ensurePulse(STATE, { shared: place.isolated }).catch(() => false)) ? pulseEnv(STATE).PULSE_SERVER : null;
  let displayEnv = null;
  if (display === 'virtual') {
    displayEnv = await ensureDisplay(STATE).catch(() => null);
    if (!displayEnv) display = 'headless';
  }
  // The honest identity (lib/engine.mjs): this machine's architecture in the user agent, platform and client hints.
  // The guard applies the client hints to every target; --user-agent covers what it does not reach.
  const id = identity({ version: chromeVersion(exe), arch: process.arch });
  const gpuMemMb = Number(process.env.KRIYA_GPU_MEM_MB) || settings.gpuMemMb || null;
  const opts = { state: STATE, run: place.isolated ? undefined : place.run, exe, display, displayEnv, gpu, gpuMemMb, userAgent: id.userAgent, viewport: VIEWPORT, pulse, build: codeBuild() };
  const [cmd, args] = brokerCommand(opts, place);
  const log = fs.openSync(path.join(STATE, 'browserd.log'), 'a');
  const p = spawn(cmd, args, { detached: true, stdio: ['ignore', log, log], env: { ...process.env }, windowsHide: true });
  p.unref();
  fs.closeSync(log);
  fs.writeFileSync(ENGINE, JSON.stringify({ display, gpu, reason, gpuMemMb, identity: id, pid: p.pid, isolated: place.isolated, isolation: place.reason, at: Date.now() }));
  for (let i = 0; i < 80; i++) {
    await sleep(250);
    if (await running()) return void (await ensureGuard(true));
    if (p.exitCode !== null && p.exitCode !== 0 && i > 2) break;
  }
  throw new Error(`Chromium did not come up (see ${path.join(STATE, 'browserd.log')} and ${path.join(place.run, 'chrome.log')})`);
}

/** Restart the browser on another display, keeping each (non-private) session on its page. */
export async function restartBrowser({ display }) {
  const priv = Object.entries(sessions()).filter(([, s]) => s.private).map(([n]) => n);
  if (priv.length) throw new Error(`private sessions are open (${priv.join(', ')}): close them first`);
  const list = await pages().catch(() => []);
  const urls = Object.fromEntries(Object.entries(sessions()).map(([n, s]) => [n, list.find((t) => t.id === s.id)?.url]).filter(([, u]) => u));
  await stopBrowser();
  nextLaunch = { display };
  await ensureBrowser();
  const restored = await pages();
  for (const t of restored.slice(1)) await http(`/json/close/${t.id}`).catch(() => {});
  for (const [n, url] of Object.entries(urls)) {
    let id;
    if (n === 'main' && restored[0]) id = restored[0].id;
    else id = (await (await browserCdp()).send('Target.createTarget', { url: 'about:blank', newWindow: true, background: true, width: VIEWPORT.width, height: VIEWPORT.height })).targetId;
    saveSession(n, { id });
    const pg = (await pages()).find((t) => t.id === id);
    if (!pg) continue;
    const c = await CDP.connect(pg.webSocketDebuggerUrl);
    await c.send('Page.navigate', { url }).catch(() => {});
    c.close();
  }
}

/** Before opening `url`: switch to the virtual display if the site needs it (Launchpad settings → browser & gpu).
 *  Returns a note for the result, or ''. */
export async function displayFor(url) {
  const settings = readSettings(STATE);
  if (!siteNeedsDisplay(url, settings.displaySites) || engineState()?.display === 'virtual' || !(await running())) return '';
  if (!xvfbPath()) return ' [this site wants the virtual display, but Xvfb is not installed]';
  try {
    await restartBrowser({ display: 'virtual' });
    return ' [switched the browser to the virtual display for this site]';
  } catch (e) {
    return ` [this site wants the virtual display; not switched: ${e.message}]`;
  }
}

export async function stopBrowser() {
  try {
    const c = await CDP.connect((await http('/json/version')).webSocketDebuggerUrl);
    await c.send('Browser.close', {}, 3000).catch(() => {});
    c.close();
  } catch {}
  for (let i = 0; i < 40 && (await running()); i++) await sleep(100);
}

// ---------------------------------------------------------------- tabs
const isPage = (t) => t.type === 'page' && !/^(devtools|chrome-extension):/.test(t.url);
export async function pages() {
  return (await http('/json/list')).filter(isPage);
}

// ---------------------------------------------------------------- sessions
// A session = one tab (CDP target) of the shared browser, so every session sees the same logins. "main" is the
// master's; workers use their own names. state/sessions/<name>.json = { id, item } (one file each: no write races
// between the MCP servers of the master and the workers). "main" also keeps active.json (what older code followed).
const SESSIONS = path.join(STATE, 'sessions');
export const SESSION_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export function sessionName(s) {
  const n = String(s ?? 'main').trim().toLowerCase() || 'main';
  if (!SESSION_RE.test(n)) throw new Error(`bad session name "${String(s).slice(0, 40)}" (a short slug: a-z 0-9 - _)`);
  return n;
}
const sessionFile = (n) => path.join(SESSIONS, `${n}.json`);
/** Per-session state files: event.json / control.json for main (as before), event-<name>.json for the others. */
export const statePath = (base, n) => path.join(STATE, n === 'main' ? `${base}.json` : `${base}-${n}.json`);
export function getSession(n) {
  try { return JSON.parse(fs.readFileSync(sessionFile(n), 'utf8')); } catch {}
  if (n === 'main') try { return { id: JSON.parse(fs.readFileSync(ACTIVE, 'utf8')).id }; } catch {}
  return null;
}
export function saveSession(n, patch) {
  fs.mkdirSync(SESSIONS, { recursive: true });
  const v = { ...(getSession(n) ?? {}), ...patch, at: Date.now() };
  const tmp = `${sessionFile(n)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v));
  fs.renameSync(tmp, sessionFile(n));
  if (n === 'main' && patch.id !== undefined) fs.writeFileSync(ACTIVE, JSON.stringify({ id: v.id, at: v.at }));
  return v;
}
export function dropSession(n) {
  fs.rmSync(sessionFile(n), { force: true });
}
/** { name: {id, item} } for every session (main included even before its first file). */
export function sessions() {
  const out = {};
  try { for (const f of fs.readdirSync(SESSIONS)) if (f.endsWith('.json')) { const n = f.slice(0, -5); const s = getSession(n); if (s) out[n] = s; } } catch {}
  if (!out.main) { const m = getSession('main'); if (m) out.main = m; }
  return out;
}
/** The session that owns a target id, or null. */
export function sessionOf(id) {
  return Object.entries(sessions()).find(([, s]) => s.id === id)?.[0] ?? null;
}

let browserConn = null;
/** A browser-level CDP connection (Target.*, Browser.* and download events), kept open. */
export async function browserCdp() {
  if (browserConn && !browserConn.closed) return browserConn;
  await ensureBrowser();
  browserConn = CDP.connect((await http('/json/version')).webSocketDebuggerUrl);
  try { browserConn = await browserConn; } catch (e) { browserConn = null; throw e; }
  return browserConn;
}

/** The tab of a session. "main": its tab, else the first tab no other session owns (the old single-tab
 *  behaviour). Others: their tab, or (create) a new one in its own window, so it renders and streams on its own.
 *  `priv` (create only): the new session gets its own browser context (lib/private.mjs), `profile` its cookies. */
export async function sessionPage(name, { create = false, priv = undefined, profile = null } = {}) {
  await ensureBrowser();
  let list = await pages();
  const rec = getSession(name);
  const found = rec?.id && list.find((t) => t.id === rec.id);
  // Its tab was a pop-up the page opened, and it closed: back on the tab that opened it (lib/popups.mjs).
  if (!found && rec?.openers?.length) {
    const ops = [...rec.openers];
    while (ops.length) {
      const back = list.find((t) => t.id === ops[ops.length - 1]);
      ops.pop();
      if (back) { saveSession(name, { id: back.id, openers: ops }); return back; }
    }
    saveSession(name, { openers: [] });
  }
  if (name === 'main' && priv === true) throw new Error('"main" can\'t be private: give the private session its own name');
  if (create && found && priv !== undefined && !!rec.private !== !!priv) throw new Error(`session "${name}" is already open as a ${rec.private ? 'private' : 'normal'} session: browser_close it first, or use another name`);
  if (found) return found;
  if (name === 'main') {
    const owned = new Set(Object.values(sessions()).map((s) => s.id));
    let pg = list.find((t) => !owned.has(t.id));
    if (!pg) pg = await http('/json/new?about:blank', 'PUT');
    saveSession('main', { id: pg.id });
    return pg;
  }
  let targetId;
  if (rec?.private) {
    // Its tab was closed: a new one in the same context, while the browser (and so the context) lives.
    const P = await import('./private.mjs');
    if (!(await P.contextAlive(rec.context))) {
      dropSession(name);
      if (!create) throw new Error(`private session "${name}" ended (the browser restarted): browser_open({url, session:"${name}", private:true}) starts a fresh one`);
      return sessionPage(name, { create, priv: priv ?? true, profile: profile ?? rec.profile });
    }
    targetId = await P.newTab(rec.context);
    saveSession(name, { id: targetId });
  } else {
    if (!create) throw new Error(rec ? `session "${name}" lost its tab: browser_open({url, session}) to reopen it` : `no session "${name}": browser_open({url, session:"${name}"}) creates it`);
    if (priv) {
      const P = await import('./private.mjs');
      const c = await P.openContext({ profile: profile ? P.profileName(profile) : null });
      targetId = c.targetId;
      saveSession(name, { id: targetId, private: true, context: c.context, profile: profile ? P.profileName(profile) : null });
    } else {
      const b = await browserCdp();
      ({ targetId } = await b.send('Target.createTarget', { url: 'about:blank', newWindow: true, background: true, width: VIEWPORT.width, height: VIEWPORT.height }));
      saveSession(name, { id: targetId });
    }
  }
  // With audio on, the guard routes the new tab's sound to the session's sink: wait for it (≤ 2 s), so the first page
  // the session opens already plays there.
  const st = readSettings(STATE);
  if (audioOn(STATE, null, st.audio, st.agentAudio)) for (let i = 0; i < 20 && !fs.existsSync(path.join(STATE, 'audio-routed', targetId)); i++) await sleep(100);
  for (let i = 0; i < 20; i++) {
    list = await pages();
    const pg = list.find((t) => t.id === targetId);
    if (pg) return pg;
    await sleep(100);
  }
  throw new Error(`could not open a tab for session "${name}"`);
}

/** Headless Chrome may take browser-UI height off --window-size: grow the window until the page is VIEWPORT. */
export async function fitViewport(target) {
  const pg = target ?? (await pages())[0]; // not activePage(): this runs inside ensureBrowser()
  if (!pg) return;
  const c = await CDP.connect(pg.webSocketDebuggerUrl);
  try {
    await fitWindow({
      inner: async () => (await c.send('Runtime.evaluate', { expression: '[innerWidth, innerHeight]', returnByValue: true })).result.value,
      window: () => c.send('Browser.getWindowForTarget', { targetId: pg.id }),
      setBounds: (windowId, bounds) => c.send('Browser.setWindowBounds', { windowId, bounds }),
    });
  } finally {
    c.close();
  }
}

/** fitViewport's sizing, on a window given as { inner() → [w, h], window() → {windowId, bounds}, setBounds(id, {width, height}) }.
 *  On a real display (Xvfb) a resize is acknowledged at once but reaches the page later: each resize is followed by a
 *  wait until the page's size has moved and settled, so the next measurement (this fit's next round, or Tab.attach's
 *  fit right after ensureBrowser's) never adds the browser UI's height a second time (CI 0.4.6: a 1280×943 page).
 *  A few rounds, for a UI that changes meanwhile (an info bar); a resize the page never sees is not tried again. */
export async function fitWindow(win, viewport = VIEWPORT, { settleMs = 3000, quietMs = 250, stepMs = 50, rounds = 3 } = {}) {
  const same = (a, b) => a[0] === b[0] && a[1] === b[1];
  const want = [viewport.width, viewport.height];
  let now = await win.inner();
  for (let i = 0; i < rounds && !same(now, want); i++) {
    const b = await win.window();
    await win.setBounds(b.windowId, { width: b.bounds.width + want[0] - now[0], height: b.bounds.height + want[1] - now[1] });
    const before = now;
    const end = Date.now() + settleMs;
    let last = before, since = Date.now();
    while (Date.now() < end) {
      await sleep(stepMs);
      const v = await win.inner();
      if (!same(v, last)) [last, since] = [v, Date.now()];
      // Moved, and no change for quietMs: a resize can land in steps, and the UI can change with it (an info bar).
      if (!same(last, before) && Date.now() - since >= quietMs) break;
    }
    if (same(last, before)) return; // the page never saw it: don't add the same difference again
    now = last;
  }
}

// ---------------------------------------------------------------- one tab: commands for the MCP verbs
export const KEYS = {
  Enter: [13, 'Enter'], Backspace: [8, 'Backspace'], Tab: [9, 'Tab'], Escape: [27, 'Escape'], Delete: [46, 'Delete'],
  ArrowLeft: [37, 'ArrowLeft'], ArrowUp: [38, 'ArrowUp'], ArrowRight: [39, 'ArrowRight'], ArrowDown: [40, 'ArrowDown'],
  Home: [36, 'Home'], End: [35, 'End'], PageUp: [33, 'PageUp'], PageDown: [34, 'PageDown'], ' ': [32, 'Space'],
};
const DIALOG = Symbol('dialog');
// Commands that work (or are needed) while a dialog is open.
const DIALOG_OK = new Set(['Page.handleJavaScriptDialog', 'Page.enable', 'Network.enable']);

/** Write a small JSON state file atomically. */
export function writeState(file, v) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v));
  fs.renameSync(tmp, file);
}

const EDIT_CMDS = { a: 'selectAll', c: 'copy', x: 'cut', v: 'paste', z: 'undo', y: 'redo' };

/** CDP key events for `key` (a KEYS name or one character) with modifiers (1 alt, 2 ctrl, 4 meta, 8 shift). */
export function keyEvents(key, mods = 0) {
  let vk, code;
  if (KEYS[key]) [vk, code] = KEYS[key];
  else if (key.length === 1) [vk, code] = [key.toUpperCase().charCodeAt(0), /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : /\d/.test(key) ? `Digit${key}` : ''];
  else return null;
  const down = { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods };
  if (key === 'Enter') Object.assign(down, { type: 'keyDown', text: '\r' });
  else if (key.length === 1 && !(mods & 6)) Object.assign(down, { type: 'keyDown', text: key });
  if (mods & 6 && EDIT_CMDS[key.toLowerCase()]) down.commands = [EDIT_CMDS[key.toLowerCase()]];
  return [down, { ...down, type: 'keyUp', text: undefined, commands: undefined }];
}

/** Thrown by Tab.cmd while the page shows a confirm/prompt/beforeunload dialog (its scripts are paused until answered). */
export class DialogOpen extends Error {
  constructor(d) { super(`the page is waiting for an answer: ${dialogLine(d)}`); this.dialog = d; }
}
const RISKY = /\b(delet\w*|remov\w*|pay\w*|purchas\w*|buy|order|submit\w*|transfer\w*|send|sign|cancel\w* (?:the |your )?(?:subscription|account|order|booking)|close (?:the |your )?account|discard\w*|unsubscrib\w*|permanent\w*|irreversibl\w*|can ?not be undone)\b/i;
/** One line for a pending dialog: what the site asks and how to answer it (browser_act). */
export function dialogLine(d) {
  const msg = `“${String(d.message || '').replace(/\s+/g, ' ').trim().slice(0, 200)}”`;
  if (d.type === 'beforeunload') return `Site asks whether to leave this page (unsaved changes?): browser_act "accept the dialog" leaves, "dismiss the dialog" stays.`;
  if (d.type === 'prompt') return `Site asks: ${msg} (a text answer${d.defaultPrompt ? `, suggested “${String(d.defaultPrompt).slice(0, 60)}”` : ''}; OK/Cancel): browser_act "type 'your answer' into the prompt", or "dismiss the dialog".`;
  const risky = RISKY.test(d.message || '') ? ' It commits something: ask the user before accepting.' : '';
  return `Site asks: ${msg} (OK/Cancel): browser_act "accept the dialog" or "dismiss the dialog".${risky}`;
}

export class Tab {
  constructor(session = 'main') {
    this.session = session; this.c = null; this.id = null;
    this.dialog = null; // the pending confirm/prompt/beforeunload {type, message, defaultPrompt, url}
    this.waiters = new Set(); // commands racing a dialog
    this.notes = []; // lines for the next result (alerts that were accepted, …)
    this.doc = null; // the last main-frame document response {url, status, auth}
    this.popupStack = getSession(session)?.openers ?? []; // the tabs that opened the pop-up it is on (lib/popups.mjs)
    this.popupNotes = []; // "→ pop-up closed, back on …"
  }

  /** Lines for the result of the verb that just ran: alerts the site showed, a dialog waiting for an answer. */
  drainNotes() {
    if (this.popupArrived) { this.popupArrived = false; this.popupNotes.push(this.arrivedTitle ? `→ on pop-up "${String(this.arrivedTitle).slice(0, 80)}" (the page opened it; the live view follows it)` : '→ on a pop-up the page opened (the live view follows it)'); }
    const out = [...this.popupNotes.splice(0), ...this.notes.splice(0)];
    if (this.dialog) out.push(dialogLine(this.dialog));
    return out;
  }

  onDialog(p) {
    if (p.type === 'alert') {
      // Nothing to decide: accept it at once (the page goes on) and tell the caller in the next result.
      this.notes.push(`Site said: “${String(p.message || '').replace(/\s+/g, ' ').trim().slice(0, 200)}” (an alert; dismissed with OK)`);
      this.c?.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
      return;
    }
    this.dialog = { type: p.type, message: p.message, defaultPrompt: p.defaultPrompt, url: p.url, at: Date.now() };
    writeState(statePath('dialog', this.session), this.dialog);
    for (const w of this.waiters) w();
  }

  /** Answer the pending dialog (accept with an optional prompt text, or dismiss). */
  async answerDialog(accept, promptText) {
    if (!this.dialog) throw new Error('no dialog is open on this page');
    const d = this.dialog;
    await this.c.send('Page.handleJavaScriptDialog', { accept, ...(promptText != null ? { promptText } : {}) });
    this.dialog = null;
    fs.rmSync(statePath('dialog', this.session), { force: true });
    return d;
  }

  /** Attach to the session's tab (create: open one if the session is new; priv/profile: lib/private.mjs). */
  async attach({ create = false, priv = undefined, profile = null } = {}) {
    const pg = await sessionPage(this.session, { create, priv, profile });
    if (this.id && pg.id !== this.id) {
      const rec = getSession(this.session);
      if (this.popupStack.includes(pg.id)) this.popupNotes.push(`→ pop-up closed, back on "${String(pg.title || pg.url).slice(0, 80)}"`);
      // BR2: the live view followed a pop-up this tab opened (or the user picked a tab in its strip): act there.
      else if (!this.following && (rec?.openers ?? []).includes(this.id)) this.popupArrived = true; // named in followPopups / drainNotes, once it has a title
      if (!this.following) this.popupStack = rec?.openers ?? [];
    }
    const switched = !!this.id && pg.id !== this.id;
    if (!this.c || this.c.closed || pg.id !== this.id) {
      this.c?.close();
      this.c = await CDP.connect(pg.webSocketDebuggerUrl);
      this.id = pg.id;
      this.dialog = null;
      this.doc = null;
      // Dialogs (alert/confirm/prompt/beforeunload) and the main document's HTTP status (HTTP logins, expired sessions).
      this.c.on('Page.javascriptDialogOpening', (p) => this.onDialog(p));
      this.c.on('Page.javascriptDialogClosed', () => { this.dialog = null; fs.rmSync(statePath('dialog', this.session), { force: true }); });
      this.c.on('Network.responseReceived', (p) => {
        if (p.type !== 'Document' || p.frameId !== this.id) return;
        const h = Object.fromEntries(Object.entries(p.response.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
        this.doc = { url: p.response.url, status: p.response.status, auth: h['www-authenticate'] ?? null, at: Date.now() };
      });
      await this.c.send('Page.enable').catch(() => {});
      await this.c.send('Network.enable', { maxTotalBufferSize: 1_000_000, maxResourceBufferSize: 100_000 }).catch(() => {});
      await fitViewport(pg).catch(() => {}); // a new tab may come with a smaller window
      if (switched) await this.c.send('Page.bringToFront', {}, 3000).catch(() => {}); // BR2: behind another tab, input would hang
      if (this.popupArrived) this.arrivedTitle = (await this.c.send('Runtime.evaluate', { expression: 'document.title || location.href', returnByValue: true }, 3000).catch(() => null))?.result?.value ?? '';
      await this.onAttach?.(this); // the network recorder (lib/netcapture.mjs) follows the new connection
    }
    return this;
  }

  /** Point the session at another tab. `popup`: the page opened it (window.open, target=_blank): when it closes the
   *  session goes back to this one (sessionPage); otherwise (browser_tabs) the way back is forgotten. */
  async follow(id, { popup = false } = {}) {
    this.popupStack = popup && this.id ? [...this.popupStack, this.id] : [];
    saveSession(this.session, { id, openers: this.popupStack });
    this.following = true;
    try { return await this.attach(); } finally { this.following = false; }
  }

  /** One CDP command. While a dialog waits for an answer the page's scripts are paused, so a command that would hang
   *  fails at once (DialogOpen), and one that opens a dialog (a click on "Delete") returns as soon as it opens. */
  async cmd(method, params, timeout) {
    await this.attach();
    if (this.dialog && !DIALOG_OK.has(method)) throw new DialogOpen(this.dialog);
    const sent = this.c.send(method, params, timeout);
    let wake;
    const opened = new Promise((r) => this.waiters.add((wake = r)));
    try {
      const r = await Promise.race([sent, opened.then(() => DIALOG)]);
      if (r !== DIALOG) return r;
      sent.catch(() => {}); // it answers once the dialog closes
      if (method === 'Runtime.evaluate') throw new DialogOpen(this.dialog);
      return {};
    } finally {
      this.waiters.delete(wake);
    }
  }

  async js(expr, arg, timeout = 10000) {
    const expression = arg === undefined ? expr : `(${expr})(${JSON.stringify(arg)})`;
    const cdpTimeout = Math.max(500, timeout - 250);
    const t0 = Date.now();
    let r;
    try {
      r = await this.cmd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, timeout: cdpTimeout }, timeout);
    } catch (e) {
      if (e instanceof DialogOpen) throw e;
      const clientTimedOut = /timed out/i.test(e.message);
      // Chromium's V8 execution-timeout guard often surfaces as CDP "Internal error" or "Execution was terminated".
      const v8TimedOut = !clientTimedOut && /Internal error|Execution was terminated/i.test(e.message) && Date.now() - t0 >= cdpTimeout - 150;
      if (clientTimedOut || v8TimedOut) {
        this.heavyUntil = Date.now() + 15_000;
        if (clientTimedOut) {
          const stale = this.c;
          this.c = null;
          if (stale && !stale.closed) {
            await stale.send('Runtime.terminateExecution', {}, 1000).catch(() => {});
            stale.close();
          }
        }
        if (v8TimedOut) throw new Error(`Runtime.evaluate timed out (${e.message})`);
      }
      throw e;
    }
    if (r.exceptionDetails) {
      const desc = r.exceptionDetails.exception?.description?.split('\n')[0] ?? r.exceptionDetails.text ?? 'page script failed';
      if (/Execution was terminated/i.test(desc)) {
        this.heavyUntil = Date.now() + 15_000;
        throw new Error(`Runtime.evaluate timed out (${desc})`);
      }
      throw new Error(desc);
    }
    return r.result?.value;
  }

  async info() {
    if (this.dialog) return { url: this.dialog.url || '?', title: '' };
    const v = await this.js('[location.href, document.title]', undefined, 4000).catch(() => null);
    return v ? { url: v[0], title: v[1] } : { url: '?', title: '' };
  }

  /** Wait for the page to finish what an action started (navigation, XHR re-render): ~0.4-8 s. */
  async settle(min = 400) {
    await sleep(min);
    let lastUrl = null, stable = 0;
    for (let i = 0; i < 40 && stable < 2 && !this.dialog; i++) {
      const v = await this.js('[document.readyState, location.href]', undefined, 2000).catch(() => null);
      if (v && v[0] === 'complete' && v[1] === lastUrl) stable++;
      else stable = 0;
      lastUrl = v?.[1] ?? null;
      await sleep(200);
    }
  }

  async mouse(x, y, { clicks = 1, button = 'left' } = {}) {
    this.pointer = [x, y];
    await this.cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
    for (let i = 1; i <= clicks; i++) {
      await this.cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: i });
      await this.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: i });
    }
  }

  async hover(x, y) {
    this.pointer = [x, y];
    await this.cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
  }

  async key(key, mods = 0) {
    const ev = keyEvents(key, mods);
    if (!ev) throw new Error(`unknown key ${JSON.stringify(key)}`);
    for (const e of ev) await this.cmd('Input.dispatchKeyEvent', e);
  }

  async insertText(text) {
    await this.cmd('Input.insertText', { text });
  }

  async wheel(dy, x = VIEWPORT.width / 2, y = VIEWPORT.height / 2) {
    await this.cmd('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: dy });
  }

  /** A screenshot of the viewport at one image pixel per CSS pixel (so model coordinates are click coordinates).
   *  CDP's clip is in DOCUMENT coordinates: it starts at the scroll offset (visualViewport.pageLeft/pageTop), or a
   *  scrolled page comes out as its top (blank where it was never painted) shifted by the scroll.
   *  `region` [x1, y1, x2, y2] (viewport CSS px): only that part, `zoom` image px per CSS px (a crop for a second
   *  grounding pass); the result's `origin` and `zoom` map image px back: viewport = origin + px / zoom. */
  async screenshot(format = 'jpeg', quality = 80, { region = null, zoom = 1 } = {}) {
    const [vw, vh, dpr, px, py] = await this.js('[innerWidth, innerHeight, devicePixelRatio, visualViewport ? visualViewport.pageLeft : scrollX, visualViewport ? visualViewport.pageTop : scrollY]');
    let [x1, y1, x2, y2] = region ?? [0, 0, vw, vh];
    x1 = Math.max(0, Math.floor(x1)); y1 = Math.max(0, Math.floor(y1)); x2 = Math.min(vw, Math.ceil(x2)); y2 = Math.min(vh, Math.ceil(y2));
    if (x2 - x1 < 1 || y2 - y1 < 1) throw new Error('screenshot region is off screen');
    const clip = { x: px + x1, y: py + y1, width: x2 - x1, height: y2 - y1, scale: zoom / (dpr || 1) };
    const r = await this.cmd('Page.captureScreenshot', { format, ...(format === 'jpeg' ? { quality } : {}), clip }, 30000);
    return { data: Buffer.from(r.data, 'base64'), width: Math.round((x2 - x1) * zoom), height: Math.round((y2 - y1) * zoom), origin: [x1, y1], zoom };
  }
}
