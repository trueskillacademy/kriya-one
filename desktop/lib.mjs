// Kriya One desktop shell: the pure logic of main.mjs (no `electron` import), so node --test can exercise it directly.
// Paths of the Kriya app root and bundled Node, the instance's port, which URLs stay in the app window and which go to
// the person's own default browser, which permissions a page may have, the backend start/restart/stop commands, and
// the saved window bounds.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const INSTANCE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,30}$/;
export const DEFAULT_PORT = 8810;
export const HEALTH_TIMEOUT_MS = 30_000;
/** Permissions a Kriya page (loopback panel origin only) may have: the mic for voice, clipboard read, notifications. */
export const GRANTED_PERMISSIONS = new Set(['media', 'audioCapture', 'clipboard-read', 'clipboard-sanitized-write', 'notifications', 'fullscreen']);

const isFile = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

/** Instance settings: name, data folder (~/Kriya), instance folder and the env file kriya-native writes there. */
export function instanceInfo(env = process.env, home = os.homedir()) {
  const name = INSTANCE_NAME_RE.test(env.KRIYA_ONE_NAME || '') ? env.KRIYA_ONE_NAME : 'assistant';
  const dataDir = env.KRIYA_DIR ? path.resolve(env.KRIYA_DIR) : path.join(env.USERPROFILE || env.HOME || home, 'Kriya');
  const instDir = path.join(dataDir, name);
  return { name, dataDir, instDir, envFile: path.join(instDir, 'kriya-one.env') };
}

/** KEY=VALUE lines of kriya-one.env (quotes stripped, comments skipped). */
export function readEnvFile(file) {
  const out = {};
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return out;
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i <= 0) continue;
    let v = line.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[line.slice(0, i).trim()] = v;
  }
  return out;
}

const validPort = (p) => Number.isInteger(p) && p >= 1024 && p <= 65000;

/** The panel port and bind address: KRIYA_ONE_PORT, else the instance's kriya-one.env, else 8810 on 127.0.0.1. */
export function resolveEndpoint(env = process.env, saved = {}) {
  const port = [env.KRIYA_ONE_PORT, saved.KRIYA_ONE_PORT].map((v) => Number.parseInt(String(v ?? ''), 10)).find(validPort) ?? DEFAULT_PORT;
  // The window always talks to the loopback address, even when the server also listens on a LAN address.
  const bind = [env.KRIYA_ONE_BIND, saved.KRIYA_ONE_BIND].find((b) => b === '127.0.0.1' || b === 'localhost') || '127.0.0.1';
  return { port, canvasPort: port + 100, bind, base: `http://${bind}:${port}/` };
}

/** "Kriya One is running at http://127.0.0.1:8811/" (the macOS launcher's last line) → { port, base }. */
export function parseRunningUrl(text) {
  const m = String(text || '').match(/running at (http:\/\/(?:127\.0\.0\.1|localhost):(\d{4,5})\/)/);
  if (!m || !validPort(Number(m[2]))) return null;
  return { base: m[1], port: Number(m[2]) };
}

/**
 * Where the Kriya app (server/main.ts) and Node are. Packaged layouts:
 *   macOS  Kriya One.app/Contents/Resources/{app = this shell, kriya = Kriya, node/bin/node, kriya-launcher}
 *   Windows {app}\shell\KriyaOne.exe, {app}\shell\resources\app = this shell, {app}\app = Kriya, {app}\runtime\node\node.exe
 *   dev    <repo>/desktop = this shell, <repo> = Kriya (node on PATH, else Electron as Node)
 */
export function resolvePaths({ env = process.env, platform = process.platform, resourcesPath = '', shellDir, execPath = process.execPath } = {}) {
  const isApp = (d) => !!d && isFile(path.join(d, 'server', 'main.ts'));
  const cands = [
    env.KRIYA_APP_ROOT,
    resourcesPath && path.join(resourcesPath, 'kriya'),
    resourcesPath && path.join(resourcesPath, 'app', 'kriya'),
    resourcesPath && path.resolve(resourcesPath, '..', '..', 'app'),
    shellDir && path.resolve(shellDir, '..'),
  ].filter(Boolean);
  const appRoot = cands.find(isApp) || '';
  const nodeCands = [
    env.KRIYA_NODE_BIN,
    resourcesPath && path.join(resourcesPath, 'node', 'bin', 'node'),
    resourcesPath && path.resolve(resourcesPath, '..', '..', 'runtime', 'node', 'node.exe'),
    appRoot && platform === 'win32' && path.resolve(appRoot, '..', 'runtime', 'node', 'node.exe'),
  ].filter(Boolean);
  const bundled = nodeCands.find(isFile);
  const node = bundled ? { bin: bundled, env: {} } : { bin: execPath, env: { ELECTRON_RUN_AS_NODE: '1' } };
  const launcher = resourcesPath && platform === 'darwin' && isFile(path.join(resourcesPath, 'kriya-launcher')) ? path.join(resourcesPath, 'kriya-launcher') : '';
  return { appRoot, node, launcher };
}

/**
 * The command that starts, restarts or stops the Kriya backend on this platform: [file, args, extraEnv]. `port` is
 * passed only when the person chose one (KRIYA_ONE_PORT or kriya-one.env), so a first install may pick a free pair.
 */
export function backendCommand(action, { platform = process.platform, appRoot, launcher = '', inst, port, node, hasEnvFile = true }) {
  if (!['start', 'restart', 'stop'].includes(action)) throw new Error(`unknown backend action ${action}`);
  const first = action === 'start' && !hasEnvFile;
  if (platform === 'win32') {
    const ps1 = path.win32.join(appRoot, 'deploy', 'one', 'kriya-native.ps1');
    if (isFile(ps1) || !isFile(path.join(appRoot, 'scripts', 'native-start.mjs'))) {
      const cmd = first ? ['install', '-NoAutoStart'] : [action];
      return ['powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', ps1, ...cmd, '-Name', inst.name, '-Data', inst.dataDir, '-AppRoot', appRoot], {}];
    }
  }
  // macOS app: the bundle's launcher (App Translocation check, LaunchAgent path sync, install or start) with KRIYA_NO_OPEN=1.
  if (platform === 'darwin' && launcher && action === 'start') return ['/bin/sh', [launcher], { KRIYA_NO_OPEN: '1', KRIYA_ONE_NAME: inst.name, KRIYA_DIR: inst.dataDir }];
  const sh = path.join(appRoot, 'deploy', 'one', 'kriya-native.sh');
  if (platform !== 'win32' && isFile(sh)) {
    const cmd = first ? ['install', '--no-open'] : [action];
    return ['/bin/sh', [sh, ...cmd, '--name', inst.name, ...(port ? ['--port', String(port)] : []), '--data', inst.dataDir, '--app-root', appRoot], {}];
  }
  if (action === 'stop') return null; // no manager: the server stops itself on POST /api/shutdown (not wired here)
  return [node.bin, [path.join(appRoot, 'scripts', 'native-start.mjs'), '--name', inst.name, '--port', String(port || DEFAULT_PORT), '--data', inst.dataDir], node.env];
}

/** Is this URL one of Kriya's own loopback pages (the panel, or with canvas: true, the canvas port too)? */
export function isKriyaOrigin(url, ports, { canvas = false } = {}) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(u.hostname)) return false;
  const p = Number(u.port || 80);
  return p === ports.port || (canvas && p === ports.canvasPort);
}

/**
 * What to do with a URL a page opens or navigates to: 'app' (stay in Kriya's window), 'external' (the person's
 * default browser: OAuth sign-in, docs, links) or 'deny' (file:, javascript:, data:, custom schemes).
 */
export function classifyUrl(url, ports) {
  if (isKriyaOrigin(url, ports, { canvas: true })) return 'app';
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return 'deny';
  }
  if (u.protocol === 'https:' || u.protocol === 'http:') return 'external';
  if (u.protocol === 'mailto:') return 'external';
  return 'deny';
}

/** Only http(s) (and mailto) URLs ever reach shell.openExternal. */
export const isSafeExternal = (url) => {
  try {
    return ['https:', 'http:', 'mailto:'].includes(new URL(String(url)).protocol);
  } catch {
    return false;
  }
};

/** Grant a permission? Only the listed ones, and only to the Kriya panel's loopback origin (never the canvas or the web). */
export function permissionAllowed(permission, requestingUrl, ports) {
  return GRANTED_PERMISSIONS.has(permission) && isKriyaOrigin(requestingUrl, ports);
}

/** Saved window bounds, or defaults when the file is missing, malformed or absurd. */
export function loadWindowState(file) {
  const def = { width: 1280, height: 860 };
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    const num = (v) => Number.isFinite(v) && Math.abs(v) < 100_000;
    if (!num(s.width) || !num(s.height) || s.width < 480 || s.height < 360) return def;
    const out = { width: Math.round(s.width), height: Math.round(s.height), maximized: s.maximized === true };
    if (num(s.x) && num(s.y)) Object.assign(out, { x: Math.round(s.x), y: Math.round(s.y) });
    return out;
  } catch {
    return def;
  }
}

export function saveWindowState(file, state) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(state));
    fs.renameSync(`${file}.tmp`, file);
  } catch {}
}

/** GET /healthz once (2 s timeout): true on 200. */
export async function healthy(base, fetchImpl = globalThis.fetch) {
  try {
    const r = await fetchImpl(new URL('healthz', base), { signal: AbortSignal.timeout(2000) });
    return r.status === 200;
  } catch {
    return false;
  }
}

/** Poll /healthz until it answers 200 or timeoutMs passes. */
export async function waitHealthy(base, { timeoutMs = HEALTH_TIMEOUT_MS, intervalMs = 400, fetchImpl, shouldStop = () => false } = {}) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end && !shouldStop()) {
    if (await healthy(base, fetchImpl)) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}
