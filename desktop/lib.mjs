// Kriya One desktop shell: the pure logic of main.mjs (no `electron` import), so node --test can exercise it directly.
// Paths of the Kriya app root and bundled Node, persistent shell mode/server config (~/Kriya/shell-config.json),
// remote server health/brand verification, URL and permission rules for local or remote mode, tray menus, backend
// start/restart/stop commands, and saved window bounds.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const INSTANCE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,30}$/;
export const DEFAULT_PORT = 8810;
export const HEALTH_TIMEOUT_MS = 30_000;
export const TEST_SERVER_TIMEOUT_MS = 6_000;
/** Permissions a Kriya page (active trusted panel origin only) may have: mic for voice, clipboard read, notifications. */
export const GRANTED_PERMISSIONS = new Set(['media', 'audioCapture', 'clipboard-read', 'clipboard-sanitized-write', 'notifications', 'fullscreen']);

const TLS_ERROR_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

const isFile = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

/** MACF3: mark dataDir as created by Kriya when Kriya creates it for the first time (never if it already existed). */
export function ensureKriyaDir(dataDir) {
  if (!dataDir) return;
  try {
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(path.join(dataDir, '.kriya-created'), '');
    }
  } catch {}
}

/** Instance settings: name, data folder (~/Kriya), instance folder, env file, and persistent shell-config.json path. */
export function instanceInfo(env = process.env, home = os.homedir()) {
  const name = INSTANCE_NAME_RE.test(env.KRIYA_ONE_NAME || '') ? env.KRIYA_ONE_NAME : 'assistant';
  const dataDir = env.KRIYA_DIR ? path.resolve(env.KRIYA_DIR) : path.join(env.USERPROFILE || env.HOME || home, 'Kriya');
  const instDir = path.join(dataDir, name);
  return { name, dataDir, instDir, envFile: path.join(instDir, 'kriya-one.env'), shellConfigFile: path.join(dataDir, 'shell-config.json') };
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

/**
 * 0.5.0: Kriya One 0.4 (the image-based install) owns this instance when its kriya-one.env has KRIYA_ONE_IMAGE and no
 * KRIYA_RUNTIME=native. The native app never starts, rewrites or connects to it (its port is that instance's panel):
 * the shell says so instead (kriya-native.sh / .ps1 and the installers refuse it too).
 */
export function oldInstance(saved, inst) {
  if (!saved.KRIYA_ONE_IMAGE || saved.KRIYA_RUNTIME === 'native') return null;
  const port = Number.parseInt(saved.KRIYA_ONE_PORT ?? '', 10) || DEFAULT_PORT;
  return {
    port,
    message: `Kriya One 0.4 still uses ${inst.instDir}`,
    detail: `That older Kriya One (port ${port}) is still installed there, and this version won't change or reuse it.\n\nTo move over: remove it (kriya-one uninstall; its files stay), move the folder ${inst.instDir} aside (for example to ${inst.instDir}-0.4; your memory files stay in its data/master/memory), then open Kriya One again and sign in again.\n\nOr connect to it as a server: Switch server / mode…`,
  };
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
export function backendCommand(action, { platform = process.platform, appRoot, launcher = '', inst, port, node, hasEnvFile = true, env = process.env }) {
  if (!['start', 'restart', 'stop'].includes(action)) throw new Error(`unknown backend action ${action}`);
  const first = action === 'start' && !hasEnvFile;
  if (platform === 'win32') {
    const ps1 = path.win32.join(appRoot, 'deploy', 'one', 'kriya-native.ps1');
    if (isFile(ps1) || !isFile(path.join(appRoot, 'scripts', 'native-start.mjs'))) {
      // NAT-WIN2: -NoWait: the script launches the supervisor and returns; the shell itself waits for /healthz
      // (waitForBackend, as long as the start shows signs of life), so a slow PC no longer trips the script's own
      // short health wait. The full path of Windows PowerShell, so a PATH without System32 cannot lose it.
      const cmd = first ? ['install', '-NoAutoStart', '-NoWait'] : action === 'stop' ? [action] : [action, '-NoWait'];
      const sysRoot = env.SystemRoot || env.SYSTEMROOT || env.windir || '';
      const ps = sysRoot ? path.win32.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'powershell.exe';
      return [ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', ps1, ...cmd, '-Name', inst.name, '-Data', inst.dataDir, '-AppRoot', appRoot], {}];
    }
  }
  // macOS app: the bundle's launcher (App Translocation check, LaunchAgent path sync, install or start) with KRIYA_NO_OPEN=1.
  // NAT-UPG2: a restart goes through it too (--restart: plist sync, then launchctl kickstart -k), so a backend left
  // running from a replaced bundle comes back from this one with a plist that points here.
  if (platform === 'darwin' && launcher && (action === 'start' || action === 'restart')) {
    return ['/bin/sh', action === 'restart' ? [launcher, '--restart'] : [launcher], { KRIYA_NO_OPEN: '1', KRIYA_ONE_NAME: inst.name, KRIYA_DIR: inst.dataDir }];
  }
  const sh = path.join(appRoot, 'deploy', 'one', 'kriya-native.sh');
  if (platform !== 'win32' && isFile(sh)) {
    const cmd = first ? ['install', '--no-open'] : [action];
    return ['/bin/sh', [sh, ...cmd, '--name', inst.name, ...(port ? ['--port', String(port)] : []), '--data', inst.dataDir, '--app-root', appRoot], {}];
  }
  if (action === 'stop') return null; // no manager: the server stops itself on POST /api/shutdown (not wired here)
  return [node.bin, [path.join(appRoot, 'scripts', 'native-start.mjs'), '--name', inst.name, '--port', String(port || DEFAULT_PORT), '--data', inst.dataDir], node.env];
}

// NAT-HANG1 (oldwindows RC2/RC3): every kriya-native.ps1 the shell ran (start on open, restart by the watchdog) ended
// "exit 0" in ~0.3 s with no line in kriya-native.log. detached: true is DETACHED_PROCESS on Windows: powershell.exe
// gets no console at all and quits before it reads the script (windowsHide's CREATE_NO_WINDOW is ignored with it).
// On Windows the script runs attached and hidden; the supervisor it launches (Start-Process) outlives the shell anyway.
export function backendSpawnOptions(action, platform = process.platform) {
  return { windowsHide: true, detached: platform !== 'win32' && action !== 'stop' };
}

/** NAT-HANG1: kriya-native.ps1 prints this first; a Windows "exit 0" without it is a script that never ran. */
export const RAN_MARK = /^kriya-native: ran (install|start|supervise|stop|restart|recover|uninstall)\b/m;
export const scriptDidNotRun = ({ platform = process.platform, code, out = '', file = '' }) =>
  platform === 'win32' && code === 0 && /powershell(\.exe)?$/i.test(file) && !RAN_MARK.test(String(out));

/** Listening pids on 127.0.0.1/0.0.0.0:<port> from `netstat -ano -p TCP` (Windows). */
export function netstatListeners(text, port) {
  const pids = new Set();
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.trim().match(/^TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)$/i);
    if (m && Number(m[1]) === Number(port) && Number(m[2]) > 0) pids.add(Number(m[2]));
  }
  return [...pids];
}

/**
 * NAT-HANG1: the shell's own last resort when the script did not run: kill the frozen server, the node.exe (or
 * kriya-win-guard.exe) that holds Kriya's port; its supervisor then starts a new one. Never a pid file's pid (it may
 * have been given to another program since) and never taskkill /T (it follows parent ids, which reuse makes wrong:
 * NAT-HOST2). Returns the pids it killed.
 */
export function killFrozenServer({ port, platform = process.platform, exec = defaultExec } = {}) {
  if (platform !== 'win32' || !port) return [];
  const killed = [];
  for (const p of netstatListeners(exec('netstat.exe', ['-ano', '-p', 'TCP']), port)) {
    const image = (exec('tasklist.exe', ['/FI', `PID eq ${p}`, '/FO', 'CSV', '/NH']).match(/^"([^"]+)"/m) || [])[1] || '';
    if (!/^(node|kriya-win-guard)\.exe$/i.test(image)) continue;
    exec('taskkill.exe', ['/PID', String(p), '/F']);
    killed.push(p);
  }
  return killed;
}

// ---------------------------------------------------------------- remote URLs & persistent shell-config.json (NAT-REMOTE1)

/** Strictly validate and normalize a remote Kriya server URL (http: or https:, no embedded credentials). */
export function normalizeRemoteUrl(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return { ok: false, error: 'Enter your Kriya server address (for example, https://my-server.ts.net:18814 or http://10.0.0.7:8810).' };
  let u;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, error: 'Enter a full address starting with https:// or http:// (for example, https://my-server.ts.net:18814 or http://10.0.0.7:8810).' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { ok: false, error: 'Only https:// and http:// server addresses are supported.' };
  }
  if (!u.hostname || u.username || u.password) {
    return { ok: false, error: 'Enter a valid server address without a username or password in the URL.' };
  }
  const explicitPort = u.port ? Number(u.port) : null;
  if (explicitPort !== null && (!Number.isInteger(explicitPort) || explicitPort < 1 || explicitPort > 65535)) {
    return { ok: false, error: 'The port number must be between 1 and 65535.' };
  }
  return {
    ok: true,
    url: u.origin,
    origin: u.origin,
    base: `${u.origin}/`,
    protocol: u.protocol,
    hostname: u.hostname,
    port: explicitPort ?? (u.protocol === 'https:' ? 443 : 80),
    explicitPort,
  };
}

/** Friendly short name derived from a server URL (e.g. server-main.example.ts.net → server-main, 10.0.0.7 → 10.0.0.7). */
export function suggestedServerName(url) {
  try {
    const host = new URL(String(url)).hostname;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':')) return host;
    const first = host.split('.')[0];
    return first && first.length > 1 ? first : host;
  } catch {
    return 'Kriya Server';
  }
}

/** Active target descriptor for a user-configured remote Kriya server (plus +100 canvas origin when explicit port >= 1024). */
export function remoteTarget(rawUrl) {
  const n = normalizeRemoteUrl(rawUrl);
  if (!n.ok) return null;
  let canvasOrigin = null;
  if (n.explicitPort !== null && n.explicitPort >= 1024 && n.explicitPort + 100 <= 65535) {
    const cu = new URL(n.origin);
    cu.port = String(n.explicitPort + 100);
    canvasOrigin = cu.origin;
  }
  return { mode: 'remote', url: n.origin, origin: n.origin, base: n.base, canvasOrigin };
}

function sanitizeServers(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const n = normalizeRemoteUrl(item.url);
    if (!n.ok || seen.has(n.origin)) continue;
    seen.add(n.origin);
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 64) : serverIdFor(n.origin);
    const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 80) : suggestedServerName(n.origin);
    const lastUsedAt = typeof item.lastUsedAt === 'string' ? item.lastUsedAt : '';
    out.push({ id, name, url: n.origin, lastUsedAt });
  }
  return out.sort((a, b) => String(b.lastUsedAt).localeCompare(String(a.lastUsedAt)));
}

export function serverIdFor(url) {
  return `srv-${crypto.createHash('sha256').update(String(url)).digest('hex').slice(0, 10)}`;
}

/** Read and validate ~/Kriya/shell-config.json; returns null when missing, malformed, or incomplete. */
export function readShellConfig(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object') return null;
    const mode = raw.mode === 'local' || raw.mode === 'remote' ? raw.mode : null;
    if (!mode) return null;
    const servers = sanitizeServers(raw.servers);
    let activeServerId = typeof raw.activeServerId === 'string' && servers.some((s) => s.id === raw.activeServerId) ? raw.activeServerId : undefined;
    if (mode === 'remote') {
      if (!servers.length) return null;
      if (!activeServerId) activeServerId = servers[0].id;
    }
    return { mode, ...(activeServerId ? { activeServerId } : {}), servers };
  } catch {
    return null;
  }
}

/** Atomically save ~/Kriya/shell-config.json. */
export function saveShellConfig(file, cfg) {
  const mode = cfg?.mode === 'remote' ? 'remote' : 'local';
  const servers = sanitizeServers(cfg?.servers);
  const activeServerId = typeof cfg?.activeServerId === 'string' && servers.some((s) => s.id === cfg.activeServerId) ? cfg.activeServerId : mode === 'remote' ? servers[0]?.id : undefined;
  const clean = { mode, ...(activeServerId ? { activeServerId } : {}), servers };
  ensureKriyaDir(path.dirname(file));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(clean, null, 2)}\n`, 'utf8');
  fs.renameSync(`${file}.tmp`, file);
  return clean;
}

/** Add or update a remote server profile and make it active in remote mode. */
export function upsertServer(cfg, { id, name, url, now = new Date().toISOString() }) {
  const n = normalizeRemoteUrl(url);
  if (!n.ok) return { ok: false, error: n.error };
  const existing = sanitizeServers(cfg?.servers);
  const match = existing.find((s) => s.url === n.origin || (id && s.id === id));
  const entry = {
    id: match?.id || (typeof id === 'string' && id.trim() ? id.trim() : serverIdFor(n.origin)),
    name: (typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : match?.name || suggestedServerName(n.origin)),
    url: n.origin,
    lastUsedAt: now,
  };
  const servers = sanitizeServers([entry, ...existing.filter((s) => s.url !== n.origin && s.id !== entry.id)]);
  return { ok: true, server: entry, config: { mode: 'remote', activeServerId: entry.id, servers } };
}

/** Remove a saved server profile by id. */
export function removeServer(cfg, id) {
  const servers = sanitizeServers(cfg?.servers).filter((s) => s.id !== id);
  const activeServerId = cfg?.activeServerId && servers.some((s) => s.id === cfg.activeServerId) ? cfg.activeServerId : servers[0]?.id;
  const mode = cfg?.mode === 'remote' && !servers.length ? 'local' : cfg?.mode || 'local';
  return { mode, ...(activeServerId ? { activeServerId } : {}), servers };
}

/**
 * Decide what to do on startup:
 *   1. Env overrides: KRIYA_DESKTOP_MODE=local|remote|picker and KRIYA_REMOTE_URL=https://...
 *   2. Saved shell-config.json (mode: 'local' or 'remote' with active server)
 *   3. Backward compatibility: existing local install (inst.envFile exists) → auto-default 'local'
 *   4. Brand-new install (no shell-config.json, no inst.envFile) → show first-launch Mode Picker
 */
export function resolveStartupMode({ env = process.env, inst, shellConfig, hasEnvFile } = {}) {
  const saved = shellConfig !== undefined ? shellConfig : inst?.shellConfigFile ? readShellConfig(inst.shellConfigFile) : null;
  const fallbackCfg = saved || { mode: null, servers: [] };
  const envMode = String(env.KRIYA_DESKTOP_MODE || '').trim().toLowerCase();
  const envUrl = String(env.KRIYA_REMOTE_URL || '').trim();

  if (envMode === 'picker') return { action: 'picker', source: 'env', config: fallbackCfg };
  if (envMode === 'local') return { action: 'local', source: 'env', config: saved || { mode: 'local', servers: [] } };
  if (envMode === 'remote' || (!envMode && envUrl)) {
    if (envUrl) {
      const n = normalizeRemoteUrl(envUrl);
      if (n.ok) {
        return {
          action: 'remote',
          source: 'env',
          server: { id: 'env', name: suggestedServerName(n.origin), url: n.origin, lastUsedAt: '' },
          config: fallbackCfg,
        };
      }
      return { action: 'picker', source: 'env', error: n.error, config: fallbackCfg };
    }
    const active = saved?.servers?.find((s) => s.id === saved.activeServerId) || saved?.servers?.[0];
    return active ? { action: 'remote', source: 'env', server: active, config: saved } : { action: 'picker', source: 'env', config: fallbackCfg };
  }
  if (saved) {
    if (saved.mode === 'local') return { action: 'local', source: 'config', config: saved };
    const active = saved.servers.find((s) => s.id === saved.activeServerId) || saved.servers[0];
    if (active) return { action: 'remote', source: 'config', server: active, config: saved };
    return { action: 'picker', source: 'config', config: saved };
  }
  const localExists = hasEnvFile !== undefined ? !!hasEnvFile : !!inst?.envFile && isFile(inst.envFile);
  if (localExists) return { action: 'local', source: 'legacy', config: { mode: 'local', servers: [] } };
  return { action: 'picker', source: 'first-launch', config: { mode: null, servers: [] } };
}

function classifyFetchError(err, parsed) {
  const code = err?.cause?.code || err?.code || '';
  const msg = String(err?.cause?.message || err?.message || '');
  const host = parsed.explicitPort ? `${parsed.hostname}:${parsed.explicitPort}` : parsed.hostname;
  if (TLS_ERROR_CODES.has(code) || /self[- ]signed|unable to verify|certificate|tls|ssl/i.test(msg)) {
    const trustUrl = `${parsed.origin}/trust`;
    return {
      ok: false,
      code: 'tls_cert',
      url: parsed.origin,
      trustUrl,
      error: `This server uses a self-signed HTTPS certificate that this computer does not trust yet. Open ${trustUrl} in your browser to install the certificate, then test again.`,
    };
  }
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError' || code === 'UND_ERR_CONNECT_TIMEOUT') {
    return { ok: false, code: 'timeout', url: parsed.origin, error: `Timed out waiting for ${host}. Check that the server is running and reachable from this network.` };
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return { ok: false, code: 'dns', url: parsed.origin, error: `Could not find "${parsed.hostname}". Check the spelling or make sure Tailscale or your VPN is connected.` };
  }
  if (code === 'ECONNREFUSED') {
    return { ok: false, code: 'refused', url: parsed.origin, error: `Connection refused by ${host}. Check that Kriya is running and port ${parsed.port} is correct.` };
  }
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || code === 'ECONNRESET') {
    return { ok: false, code: 'unreachable', url: parsed.origin, error: `Could not reach ${host}. Check that both computers are on the same network or Tailscale.` };
  }
  return { ok: false, code: 'network', url: parsed.origin, error: `Could not connect to ${host}: ${msg || 'network error'}.` };
}

/** Verify a candidate remote Kriya server via /healthz and /api/brand (6 s timeout, plain-English errors). */
export async function testServer(rawUrl, { fetchImpl = globalThis.fetch, timeoutMs = TEST_SERVER_TIMEOUT_MS } = {}) {
  const parsed = normalizeRemoteUrl(rawUrl);
  if (!parsed.ok) return { ok: false, code: 'invalid_url', error: parsed.error };
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(500, deadline - Date.now());
  let healthRes;
  try {
    healthRes = await fetchImpl(new URL('/healthz', parsed.base), { signal: AbortSignal.timeout(remaining()), headers: { accept: 'application/json' } });
  } catch (err) {
    return classifyFetchError(err, parsed);
  }
  if (healthRes.status !== 200) {
    return { ok: false, code: 'bad_status', url: parsed.origin, status: healthRes.status, error: `The server responded with HTTP ${healthRes.status} on /healthz. Make sure this address points to a Kriya server.` };
  }
  let health;
  try {
    health = await healthRes.json();
  } catch {
    return { ok: false, code: 'not_kriya', url: parsed.origin, error: 'This address answered, but it does not look like a Kriya server (/healthz was not JSON).' };
  }
  if (!health || health.ok !== true) {
    return { ok: false, code: 'not_kriya', url: parsed.origin, error: 'This address answered, but /healthz did not report a healthy Kriya server.' };
  }
  let brandRes;
  try {
    brandRes = await fetchImpl(new URL('/api/brand', parsed.base), { signal: AbortSignal.timeout(remaining()), headers: { accept: 'application/json' } });
  } catch (err) {
    return classifyFetchError(err, parsed);
  }
  if (brandRes.status !== 200) {
    return { ok: false, code: 'not_kriya', url: parsed.origin, status: brandRes.status, error: 'This server answered /healthz, but /api/brand was not found. Make sure this is a Kriya server.' };
  }
  let brand;
  try {
    brand = await brandRes.json();
  } catch {
    return { ok: false, code: 'not_kriya', url: parsed.origin, error: 'This server returned an invalid /api/brand response.' };
  }
  if (!brand || typeof brand !== 'object' || (!brand.name && !brand.title && !brand.product)) {
    return { ok: false, code: 'not_kriya', url: parsed.origin, error: 'This server does not identify itself as a Kriya server.' };
  }
  const name = String(brand.name || brand.title || (brand.kind === 'one' ? 'Kriya One' : brand.product) || 'Kriya One');
  const version = typeof health.version === 'string' ? health.version : '';
  return { ok: true, url: parsed.origin, name, version, suggestedName: suggestedServerName(parsed.origin), kind: String(brand.kind || 'kriya') };
}

// ---------------------------------------------------------------- origin & permission rules (local or remote target)

/** Is this URL the active Kriya origin (local loopback or user-configured remote server; with canvas: true, +100 port too)? */
export function isKriyaOrigin(url, target, { canvas = false } = {}) {
  if (!target || target.mode === 'picker') return false;
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return false;
  }
  if (target.mode === 'remote') {
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const t = target.origin ? target : remoteTarget(target.url);
    if (!t) return false;
    return u.origin === t.origin || (canvas && !!t.canvasOrigin && u.origin === t.canvasOrigin);
  }
  if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(u.hostname)) return false;
  const p = Number(u.port || 80);
  return p === target.port || (canvas && p === target.canvasPort);
}

/** True only when running in local mode and the URL is the local loopback panel origin. */
export function isLocalKriyaOrigin(url, target) {
  return !!target && target.mode !== 'remote' && target.mode !== 'picker' && isKriyaOrigin(url, target);
}

/** Exact file: URL match for the bundled desktop/welcome.html (ignoring query/hash). */
export function isWelcomeUrl(url, welcomeFile, platform = process.platform) {
  try {
    const u = new URL(String(url));
    if (u.protocol !== 'file:') return false;
    const expected = pathToFileURL(path.resolve(welcomeFile));
    const a = decodeURIComponent(u.pathname);
    const b = decodeURIComponent(expected.pathname);
    return platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
}

/**
 * What to do with a URL a page opens or navigates to: 'app' (stay in Kriya's window), 'external' (the person's
 * default browser: OAuth sign-in, docs, links) or 'deny' (file:, javascript:, data:, custom schemes).
 */
export function classifyUrl(url, target) {
  if (isKriyaOrigin(url, target, { canvas: true })) return 'app';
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

/** Grant a permission? Only the listed ones, and only to the active Kriya panel origin (never canvas or the web). */
export function permissionAllowed(permission, requestingUrl, target) {
  return GRANTED_PERMISSIONS.has(permission) && isKriyaOrigin(requestingUrl, target);
}

/** Tray menu template for local, remote, and first-launch picker modes. */
export function buildTrayTemplate({ mode = 'local', serverName = '', companion = false, universe = '', handlers = {} } = {}) {
  // COMPANION1: only while "Companion (Beta)" is on.
  const small = companion ? [{ label: 'Companion', click: handlers.companion }] : [];
  // the way to the other view, "Switch to …" (desktop/universewin.mjs item), '' until the panel has said its name.
  if (universe) small.push({ label: universe, click: handlers.universe });
  if (mode === 'remote') {
    return [
      { label: `Connected: ${serverName || 'Remote server'}`, enabled: false },
      { label: 'Open Kriya', click: handlers.open },
      // NAT-MEETPACK1: the Meeting Coach ships inside Kriya (desktop/coachwin.mjs): no pairing.
      { label: 'Meeting Coach', click: handlers.coach },
      ...small,
      { label: 'Switch server / mode…', click: handlers.switchMode },
      { type: 'separator' },
      { label: 'Quit Kriya', click: handlers.quitRemote },
    ];
  }
  if (mode === 'picker') {
    return [
      { label: 'Open Kriya', click: handlers.open },
      { type: 'separator' },
      { label: 'Quit Kriya', click: handlers.quitRemote },
    ];
  }
  return [
    { label: 'Open Kriya', click: handlers.open },
    { label: 'Meeting Coach', click: handlers.coach },
    ...small,
    { label: 'Settings', click: handlers.settings },
    { label: 'Restart Kriya', click: handlers.restart },
    { label: 'Switch server / mode…', click: handlers.switchMode },
    { type: 'separator' },
    { label: 'Quit Kriya completely', click: handlers.quitLocal },
  ];
}

/** Whether quitting in this mode stops the local backend and asks confirmation first. */
export function quitPlan(mode) {
  return mode === 'local' ? { stopBackend: true, confirm: true } : { stopBackend: false, confirm: false };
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

/** Enough of a window at these bounds is on one of the screens (their work areas) to take hold of it. */
export const reachable = (b, areas) => areas.some((a) => b.x < a.x + a.width - 80 && b.x + b.width > a.x + 80 && b.y >= a.y - 20 && b.y < a.y + a.height - 80);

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

// ---------------------------------------------------------------- NAT-WIN2: starting the local backend on a slow PC

/**
 * How long the shell waits for a local start. No fixed health timeout: it waits as long as the start shows signs
 * of life (the start command, the supervisor or the server still running, the server's logs still growing), up to
 * `capMs`. It gives up early only when nothing runs any more (`deadMs`) or nothing changed for `stallMs`.
 */
export const START_LIMITS = Object.freeze({ graceMs: 3_000, slowHintMs: 12_000, deadMs: 20_000, stallMs: 180_000, capMs: 15 * 60_000, intervalMs: 1_000 });
export const SLOW_START_TEXT = 'Starting Kriya… (first start can take a minute on this PC)';

/** A line logger for ~/Kriya/<name>/logs/shell.log: timestamped, never throws, keeps one rotated copy (shell.log.1). */
export function shellLogger(file, { maxBytes = 1_000_000, now = () => new Date() } = {}) {
  return (msg) => {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try {
        if (fs.statSync(file).size > maxBytes) fs.renameSync(file, `${file}.1`);
      } catch {}
      const text = String(msg).replace(/\r/g, '').trimEnd().split('\n').map((l) => `${now().toISOString()} ${l}`).join('\n');
      fs.appendFileSync(file, `${text}\n`);
    } catch {
      // a log that cannot be written never stops the app
    }
  };
}

/** Is this process still there? (EPERM: it is, but not ours to signal.) */
export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/** Signs that a start is under way in <instDir>: live supervisor / server pids (pid files) and the logs' sizes. */
export function backendSigns(instDir, { isAlive = pidAlive, now = Date.now } = {}) {
  const pidOf = (f) => {
    try {
      const n = Number.parseInt(fs.readFileSync(path.join(instDir, f), 'utf8').trim(), 10);
      return Number.isInteger(n) && n > 0 ? n : 0;
    } catch {
      return 0;
    }
  };
  const size = (f) => {
    try {
      return fs.statSync(path.join(instDir, 'logs', f)).size;
    } catch {
      return 0;
    }
  };
  const sup = pidOf('kriya-supervisor.pid');
  const srv = pidOf('kriya-native.pid');
  // NAT-VOX1: how long the server process has been up (its pid file is written when the supervisor starts it).
  let serverAgeMs = 0;
  try {
    serverAgeMs = Math.max(0, now() - fs.statSync(path.join(instDir, 'kriya-native.pid')).mtimeMs);
  } catch {}
  const server = !!srv && isAlive(srv);
  return { supervisor: !!sup && isAlive(sup), server, serverAgeMs: server ? serverAgeMs : 0, logBytes: size('server.log') + size('server.err.log') };
}

// ---------------------------------------------------------------- NAT-VOX1: a backend that runs but does not answer
// oldwindows: the server process stayed alive for 43 minutes while the app could not use it, and closing and opening
// the app did not help (it saw a live server and waited); only Settings → Restart server did. The shell now tells "still
// starting" (a young process, or one whose logs grow) from "running but not answering" (a process up for a while, no
// /healthz for `unresponsiveMs`) and restarts the latter itself, the way Restart server does (kriya-native.ps1 restart).

/**
 * unresponsiveMs: no /healthz this long; minAgeMs: a server younger than this is still starting (oldwindows' first start
 * answered after 150 s, NAT-WIN2); checkMs: /healthz timeout.
 */
export const WATCH_LIMITS = Object.freeze({ unresponsiveMs: 90_000, minAgeMs: 5 * 60_000, intervalMs: 10_000, checkMs: 5_000, maxRestarts: 2, windowMs: 30 * 60_000 });

/** /healthz with a longer timeout for the watchdog (a slow PC's healthz can take seconds under load). */
export async function answering(base, { fetchImpl = globalThis.fetch, timeoutMs = WATCH_LIMITS.checkMs } = {}) {
  try {
    const r = await fetchImpl(new URL('healthz', base), { signal: AbortSignal.timeout(timeoutMs) });
    return r.status === 200;
  } catch {
    return false;
  }
}

/**
 * Is this a backend that runs but does not answer? `silentMs`: how long /healthz has not answered; `signs`:
 * backendSigns(). Only a server process that has run at least minAgeMs counts (a young one is still starting).
 */
export function isUnresponsive({ silentMs, signs = {} }, limits = WATCH_LIMITS) {
  return !!signs.server && (signs.serverAgeMs ?? 0) >= limits.minAgeMs && silentMs >= limits.unresponsiveMs;
}

/**
 * The watchdog while the app shows its local backend: every intervalMs, /healthz; when isUnresponsive, `restart()`
 * (at most maxRestarts in windowMs, so a backend that hangs again at once does not restart in a loop: then `onGiveUp`).
 * A backend that is down (no process) is left to the supervisor, which restarts a crash itself.
 */
export function backendWatch({ check, signs, restart, log = () => {}, onGiveUp = () => {}, now = Date.now, limits = WATCH_LIMITS }) {
  let lastOk = now();
  let busy = false;
  const restarts = [];
  return {
    /** One look; resolves to 'ok' | 'waiting' | 'restarted' | 'gave-up' | 'busy'. */
    async tick() {
      if (busy) return 'busy';
      busy = true;
      try {
        if (await check()) {
          lastOk = now();
          return 'ok';
        }
        const sg = signs() || {};
        const silentMs = now() - lastOk;
        if (!isUnresponsive({ silentMs, signs: sg }, limits)) return 'waiting';
        const t = now();
        while (restarts.length && t - restarts[0] > limits.windowMs) restarts.shift();
        if (restarts.length >= limits.maxRestarts) {
          log(`watchdog: the backend is still not answering after ${restarts.length} restarts; not restarting again`);
          onGiveUp();
          lastOk = t; // ask again only after another unresponsiveMs
          return 'gave-up';
        }
        restarts.push(t);
        log(`watchdog: the backend (up ${Math.round((sg.serverAgeMs ?? 0) / 1000)} s) has not answered /healthz for ${Math.round(silentMs / 1000)} s: restarting it`);
        await restart();
        lastOk = now();
        return 'restarted';
      } finally {
        busy = false;
      }
    },
    /** Something else just showed the backend is fine (a page load, a restart done). */
    seen() {
      lastOk = now();
    },
  };
}

/** The splash's status and detail lines `elapsedMs` into a start. */
export function startProgress(elapsedMs, { start = {}, signs = {} } = {}, limits = START_LIMITS) {
  const s = Math.max(0, Math.floor(elapsedMs / 1000));
  const clock = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  const phase = signs.server ? 'Kriya is loading' : signs.supervisor ? 'Starting Kriya’s server' : start.running ? 'Preparing Kriya' : 'Waiting for Kriya';
  if (elapsedMs < limits.slowHintMs) return { status: 'Starting Kriya…', detail: '' };
  return { status: SLOW_START_TEXT, detail: `${phase} · ${clock}` };
}

/**
 * Wait for /healthz after a start was launched. `startState()` is the start command's { running, code, out };
 * `signs()` is backendSigns(). Resolves { ok: true } or { ok: false, reason, out } with reason one of
 * 'stopped' (shouldStop), 'start-failed' (the command failed and nothing runs), 'nothing-running' (no start command,
 * supervisor or server for deadMs), 'stalled' (nothing changed for stallMs) or 'timeout' (capMs).
 */
export async function waitForBackend({
  base,
  startState = () => ({ running: false }),
  signs = () => ({}),
  healthyImpl = (b) => healthy(b),
  now = Date.now,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  onProgress = () => {},
  log = () => {},
  shouldStop = () => false,
  limits = START_LIMITS,
} = {}) {
  const t0 = now();
  let lastAlive = t0;
  let lastChange = t0;
  let lastSig = '';
  for (;;) {
    if (shouldStop()) return { ok: false, reason: 'stopped' };
    if (await healthyImpl(base)) {
      log(`healthz answered after ${Math.round((now() - t0) / 1000)} s`);
      return { ok: true, elapsedMs: now() - t0 };
    }
    if (shouldStop()) return { ok: false, reason: 'stopped' };
    const st = startState() || {};
    const sg = signs() || {};
    const t = now();
    const alive = !!(st.running || sg.supervisor || sg.server);
    const sig = JSON.stringify([!!st.running, st.code ?? null, !!sg.supervisor, !!sg.server, sg.logBytes || 0]);
    if (sig !== lastSig) {
      log(`waiting ${Math.round((t - t0) / 1000)} s: start command ${st.running ? 'running' : `ended (${st.code ?? 'no code'})`}, supervisor ${sg.supervisor ? 'up' : 'down'}, server ${sg.server ? 'up' : 'down'}, logs ${sg.logBytes || 0} B`);
      lastSig = sig;
      lastChange = t;
    }
    if (alive) lastAlive = t;
    const out = String(st.out || '');
    if (!st.running && st.code !== undefined && st.code !== null && st.code !== 0 && !sg.supervisor && !sg.server) return { ok: false, reason: 'start-failed', code: st.code, out };
    if (!alive && t - lastAlive >= limits.deadMs) return { ok: false, reason: 'nothing-running', code: st.code, out };
    // NAT-VOX1: the start found Kriya "already running" (it ended), the server has run for a while, and it does not
    // answer: no amount of waiting helps (oldwindows: reopening the app did nothing). The caller restarts it.
    const quiet = { ...WATCH_LIMITS, ...(limits.unresponsiveMs ? { unresponsiveMs: limits.unresponsiveMs } : {}) };
    if (!st.running && t - lastChange >= quiet.unresponsiveMs && isUnresponsive({ silentMs: t - t0, signs: sg }, quiet)) return { ok: false, reason: 'unresponsive', code: st.code, out };
    if (t - lastChange >= limits.stallMs) return { ok: false, reason: 'stalled', code: st.code, out };
    if (t - t0 >= limits.capMs) return { ok: false, reason: 'timeout', code: st.code, out };
    onProgress(t - t0, { start: st, signs: sg });
    await sleep(limits.intervalMs);
  }
}

/** The "Kriya did not start" dialog text for a failed waitForBackend, pointing at shell.log and server.log. */
export function startFailureDetail(res, { base, logsDir, sep = path.sep } = {}, limits = START_LIMITS) {
  const tail = String(res?.out || '').trim().split(/\r?\n/).filter(Boolean).slice(-3).join('\n');
  const why = {
    'start-failed': `The start command ended with code ${res?.code}.`,
    'nothing-running': 'The start ended, but no Kriya process is running.',
    stalled: `Kriya made no progress for ${Math.round(limits.stallMs / 60_000)} minutes.`,
    timeout: `Kriya was still not answering after ${Math.round(limits.capMs / 60_000)} minutes.`,
    unresponsive: 'Kriya is running but not answering, and restarting it did not help.',
  }[res?.reason] || '';
  const logs = `${logsDir}${sep}shell.log and ${logsDir}${sep}server.log`;
  return [why, tail, `Nothing answered on ${base}. Logs: ${logs}`].filter(Boolean).join('\n\n');
}

// ---------------------------------------------------------------- NAT-UPG2: a backend left running by an upgrade
// The founder's upgrade: /Applications/Kriya One.app replaced while the old app and backend ran, Cmd+Q, open. launchd
// kept the OLD backend running from the deleted bundle and /healthz answered, so the shell never ran the launcher: the
// new app talked to the old server (and its turns printed getcwd errors). Now the shell compares the backend's
// identity (/healthz build, app, appStale, version) and its process (program / cwd deleted or replaced) with the app
// it would start itself, and restarts it the normal way, after any turn in progress.

export const UPDATE_STATUS = 'Updating Kriya… restarting the assistant server';
export const UPDATE_TURN_STATUS = 'Updating Kriya… waiting for the assistant to finish its reply';
/** turnWaitMs: how long a turn in progress holds the restart; settleMs: how long a restarted backend may still differ. */
export const UPGRADE_LIMITS = Object.freeze({ turnWaitMs: 10 * 60_000, intervalMs: 2_000, idleReads: 2, settleMs: 60_000 });

const sha16 = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);

/** The id the server puts in /healthz `app` (server/config.ts appRootId): a short hash of the real path. */
export function appRootId(root, platform = process.platform) {
  let p = path.resolve(root);
  try {
    p = fs.realpathSync.native(root);
  } catch {}
  return sha16(platform === 'win32' ? p.toLowerCase() : p);
}

/** The app this shell would start: its folder, package.json version (what /healthz reports), BUILD_ID, folder id. */
export function appIdentity(appRoot, { platform = process.platform } = {}) {
  if (!appRoot) return null;
  let version = '';
  try {
    version = String(JSON.parse(fs.readFileSync(path.join(appRoot, 'package.json'), 'utf8')).version ?? '');
  } catch {}
  let build = '';
  try {
    const s = fs.readFileSync(path.join(appRoot, 'BUILD_ID'), 'utf8').trim();
    if (/^[0-9A-Za-z][0-9A-Za-z.+_:-]{0,119}$/.test(s)) build = s;
  } catch {}
  return { root: appRoot, version, build, appId: appRootId(appRoot, platform) };
}

/** GET /healthz (2 s): its JSON when it answers 200, else null. */
export async function fetchHealth(base, fetchImpl = globalThis.fetch) {
  try {
    const r = await fetchImpl(new URL('healthz', base), { signal: AbortSignal.timeout(2000), headers: { accept: 'application/json' } });
    if (r.status !== 200) return null;
    const j = await r.json();
    return j && typeof j === 'object' ? j : null;
  } catch {
    return null;
  }
}

/** A turn in progress (the master "working") holds a restart. */
export const masterBusy = (health) => health?.master === 'working';

/**
 * Why the running backend (its /healthz, and `proc` from inspectBackendProcess) is not the app `own`; [] when it is,
 * or when it is not the shell's to judge (no health, no app, not a native backend: Docker is restarted elsewhere).
 */
export function upgradeReasons(health, own, { proc = null } = {}) {
  if (!health || !own) return [];
  if (health.runtime && health.runtime !== 'native') return [];
  const out = [];
  if (own.version && health.version && health.version !== own.version) out.push(`version ${health.version} → ${own.version}`);
  if (own.build && health.build !== own.build) out.push(`build ${health.build || '(none: an older Kriya)'} → ${own.build}`);
  if (health.appStale === true) out.push('its app folder was replaced or removed since it started');
  if (own.appId && typeof health.app === 'string' && health.app && health.app !== own.appId) out.push('it runs from another Kriya app folder');
  if (proc?.stale) out.push(proc.reason);
  return out;
}

/** `lsof -F` output (p, f, i, n fields) → [{ pid, fd, ino, name }]. */
export function parseLsofFiles(text) {
  const out = [];
  let pid = 0;
  let cur = null;
  for (const line of String(text || '').split('\n')) {
    const k = line[0];
    const v = line.slice(1).trim();
    if (k === 'p') pid = Number(v) || 0;
    else if (k === 'f') out.push((cur = { pid, fd: v, ino: '', name: '' }));
    else if (k === 'i' && cur) cur.ino = v;
    else if (k === 'n' && cur) cur.name = v;
  }
  return out.filter((f) => f.name);
}

const defaultExec = (file, args) => {
  try {
    const r = spawnSync(file, args, { encoding: 'utf8', timeout: 4000, windowsHide: true });
    return r.status === 0 || r.stdout ? String(r.stdout || '') : '';
  } catch {
    return '';
  }
};
const defaultStatIno = (p) => {
  try {
    return String(fs.statSync(p, { bigint: true }).ino);
  } catch {
    return null;
  }
};
const firstExisting = (...files) => files.find((f) => isFile(f)) || files.at(-1);

/** The folder an upgrade replaces: the `.app` bundle around the app root on macOS, else the app root itself. */
function bundleDir(appRoot) {
  const m = String(appRoot).match(/^(.*?\.app)(?:\/|$)/);
  return m ? m[1] : appRoot;
}
const inside = (p, dir) => !!p && !!dir && (p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep));

/**
 * Is the backend process running from a deleted or replaced copy of the app? macOS: `lsof -a -p PID -d cwd,txt -Fin`
 * (a deleted file keeps its old path there, so the inode is compared with what is at that path now); Linux:
 * /proc/PID/exe and /proc/PID/cwd (" (deleted)", or another inode). Only files inside the app's bundle count.
 * Windows: null (a running program's folder cannot be replaced there; the installer stops the backend first).
 */
export function inspectBackendProcess({ pid, appRoot, platform = process.platform, exec = defaultExec, statIno = defaultStatIno, readlink = (p) => fs.readlinkSync(p) } = {}) {
  if (!pid || !appRoot || platform === 'win32') return null;
  const dir = bundleDir(appRoot);
  const label = { cwd: 'cwd', txt: 'program', exe: 'program' };
  if (platform === 'linux') {
    for (const fd of ['exe', 'cwd']) {
      let target = '';
      try {
        target = readlink(`/proc/${pid}/${fd}`);
      } catch {
        continue;
      }
      const deleted = target.endsWith(' (deleted)');
      const name = deleted ? target.slice(0, -' (deleted)'.length) : target;
      // A folder renamed before it was deleted (Kriya One.app → .old, app → app.prev) shows its last name here.
      if (!inside(name, dir) && !(deleted && name.startsWith(dir))) continue;
      if (deleted) return { pid, stale: true, reason: `its ${label[fd]} ${name} was deleted (the app was replaced while it ran)` };
      const was = statIno(`/proc/${pid}/${fd}`);
      const now = statIno(name);
      if (was && now && was !== now) return { pid, stale: true, reason: `its ${label[fd]} ${name} was replaced (inode ${was}, now ${now})` };
    }
    return { pid, stale: false, reason: '' };
  }
  const lsof = firstExisting('/usr/sbin/lsof', '/usr/bin/lsof', 'lsof');
  for (const f of parseLsofFiles(exec(lsof, ['-a', '-p', String(pid), '-d', 'cwd,txt', '-Fin']))) {
    if (!inside(f.name, dir)) continue;
    const now = statIno(f.name);
    if (!now) return { pid, stale: true, reason: `its ${label[f.fd] || f.fd} ${f.name} was deleted (the app was replaced while it ran)` };
    if (f.ino && now !== f.ino) return { pid, stale: true, reason: `its ${label[f.fd] || f.fd} ${f.name} was replaced (inode ${f.ino}, now ${now})` };
  }
  return { pid, stale: false, reason: '' };
}

/** The backend's pid: kriya-native.pid (kriya-native.sh without a service manager, the .ps1), else the port's listener. */
export function backendPid({ instDir, port, platform = process.platform, exec = defaultExec, isAlive = pidAlive } = {}) {
  try {
    const n = Number.parseInt(fs.readFileSync(path.join(instDir, 'kriya-native.pid'), 'utf8').trim(), 10);
    if (Number.isInteger(n) && n > 0 && isAlive(n)) return n;
  } catch {}
  if (!port || platform === 'win32') return 0;
  if (platform === 'linux') {
    const ss = exec(firstExisting('/usr/bin/ss', '/usr/sbin/ss', '/bin/ss', 'ss'), ['-ltnpH', `sport = :${port}`]);
    const m = ss.match(/pid=(\d+)/);
    if (m) return Number(m[1]);
  }
  const out = exec(firstExisting('/usr/sbin/lsof', '/usr/bin/lsof', 'lsof'), ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']);
  const n = Number.parseInt(out.trim().split('\n')[0] || '', 10);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

const clock = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/**
 * A turn in progress holds a restart: wait until the master is idle on `idleReads` /healthz reads in a row (or nothing
 * answers), at most `limits.turnWaitMs` (Infinity: never cut a reply short). `status` / `turnStatus` are the splash
 * lines. Resolves { stopped, turnTimedOut, waitedMs }. NAT-UPG2 and NAT-UPG3 (the app replaced under the shell) share it.
 */
export async function waitForTurn({
  health,
  getHealth = async () => null,
  onStatus = () => {},
  log = () => {},
  shouldStop = () => false,
  now = Date.now,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  limits = UPGRADE_LIMITS,
  status = UPDATE_STATUS,
  turnStatus = UPDATE_TURN_STATUS,
  tag = 'NAT-UPG2',
  what = 'restarting',
} = {}) {
  const t0 = now();
  let idle = 0;
  let h = health;
  const cap = Number.isFinite(limits.turnWaitMs) ? ` (at most ${Math.round(limits.turnWaitMs / 60_000)} min)` : '';
  for (;;) {
    if (shouldStop()) return { stopped: true, turnTimedOut: false, waitedMs: now() - t0 };
    if (!h) break; // nothing answers any more: nothing to wait for
    idle = masterBusy(h) ? 0 : idle + 1;
    if (idle >= limits.idleReads) break;
    const waited = now() - t0;
    if (masterBusy(h)) {
      if (waited >= limits.turnWaitMs) {
        log(`${tag}: turn still running after ${Math.round(waited / 1000)} s: ${what} anyway`);
        onStatus(status, `The assistant was still replying after ${Math.round(limits.turnWaitMs / 60_000)} min: ${what} now`);
        return { stopped: false, turnTimedOut: true, waitedMs: waited };
      }
      onStatus(turnStatus, `It is in the middle of a reply · ${clock(waited)}${cap}`);
    }
    await sleep(limits.intervalMs);
    h = await getHealth();
  }
  if (shouldStop()) return { stopped: true, turnTimedOut: false, waitedMs: now() - t0 };
  if (idle >= limits.idleReads && now() > t0) log(`${tag}: the master is idle (waited ${Math.round((now() - t0) / 1000)} s)`);
  return { stopped: false, turnTimedOut: false, waitedMs: now() - t0 };
}

/**
 * The backend answering /healthz is `health`; restart it when it is not the app `own` (upgradeReasons). A turn in
 * progress is waited for (the master idle on `idleReads` reads in a row) for at most `turnWaitMs`, then the restart
 * goes ahead and says so. `runRestart()` returns { state, promise } (main.mjs runTracked('restart')); the wait after it
 * is waitForBackend's (signs of life, no fixed timeout) and ends once the backend that answers is this app's, or once
 * it answered for `settleMs` and still differs (logged; never a restart loop). Resolves { ok, restarted, reasons,
 * turnTimedOut, stillDifferent } or { ok: false, reason } (reason 'stopped' when shouldStop(): Remote, a newer boot).
 */
export async function upgradeBackend({
  base = '',
  own,
  health,
  proc = null,
  getHealth = () => fetchHealth(base),
  runRestart,
  signs = () => ({}),
  onStatus = () => {},
  log = () => {},
  shouldStop = () => false,
  now = Date.now,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  limits = UPGRADE_LIMITS,
  startLimits = START_LIMITS,
} = {}) {
  const reasons = upgradeReasons(health, own, { proc });
  if (!reasons.length) return { ok: true, restarted: false, reasons };
  log(`NAT-UPG2: the running backend is not this app (${reasons.join('; ')}): restarting it`);
  onStatus(UPDATE_STATUS, '');
  const turn = await waitForTurn({ health, getHealth, onStatus, log, shouldStop, now, sleep, limits, status: UPDATE_STATUS, turnStatus: UPDATE_TURN_STATUS, tag: 'NAT-UPG2', what: 'restarting' });
  if (turn.stopped) return { ok: false, reason: 'stopped', reasons };
  const { turnTimedOut } = turn;
  onStatus(UPDATE_STATUS, '');
  const started = runRestart();
  await started.promise; // the old server may answer until its stop is done
  let differentSince = 0;
  let stillDifferent = [];
  let answers = false; // a backend that answers (even the wrong one) is alive: never "nothing running"
  const res = await waitForBackend({
    base,
    startState: () => started.state,
    signs: () => {
      const s = signs() || {};
      return { ...s, server: !!s.server || answers };
    },
    healthyImpl: async () => {
      const hz = await getHealth();
      answers = !!hz;
      if (!hz) return false;
      stillDifferent = upgradeReasons(hz, own);
      if (!stillDifferent.length) return true;
      differentSince ||= now();
      return now() - differentSince >= limits.settleMs;
    },
    shouldStop,
    now,
    sleep,
    onProgress: (ms, info) => onStatus(UPDATE_STATUS, startProgress(ms, info, startLimits).detail),
    log,
    limits: startLimits,
  });
  if (!res.ok) return { ...res, reasons, turnTimedOut };
  if (stillDifferent.length) log(`NAT-UPG2: still not this app after the restart (${stillDifferent.join('; ')}); opening it anyway`);
  else log('NAT-UPG2: the backend is this app now');
  return { ok: true, restarted: true, reasons, turnTimedOut, stillDifferent };
}

// ---------------------------------------------------------------- NAT-UPG3: the app replaced under a running shell
// A person who drags the new Kriya One.app over the old one (Finder: Replace) while the old shell still runs (window
// closed, or open, no Cmd+Q) and then clicks the Dock icon only brings back the OLD shell: macOS activates the
// running app by its bundle id, and a second launch only reaches it through the single-instance lock. So the shell
// watches what is installed where it runs: the .app bundle (its inode, Info.plist, Resources/kriya/BUILD_ID) on macOS,
// {app}\app\BUILD_ID and the version on Windows. Once a complete, settled new copy is there, it says so, waits for a
// reply in progress, and relaunches itself from it (app.relaunch + app.exit); the new shell then restarts the backend
// (NAT-UPG2), since its build differs.

export const REPLACE_LIMITS = Object.freeze({ checkMs: 60_000, settleMs: 3_000, retryMs: 2_000 });
export const updatedStatus = (version) => `Kriya One was updated${version ? ` to ${version}` : ''} · restarting…`;

/** What the shell runs from and an upgrade replaces: the .app (macOS), {app} (Windows: appRoot = {app}\app), else appRoot. */
export function installRoot({ platform = process.platform, execPath = process.execPath, appRoot = '' } = {}) {
  if (platform === 'darwin') {
    const m = String(execPath).match(/^(.*?\.app)\/Contents\/MacOS\/[^/]+$/) || String(appRoot).match(/^(.*?\.app)(?:\/|$)/);
    return m ? m[1] : appRoot;
  }
  if (platform === 'win32') return appRoot ? path.win32.dirname(appRoot) : '';
  return appRoot;
}

/** A <string> value of an XML Info.plist (the packager writes XML; Finder and ditto keep it). */
export function plistString(xml, key) {
  const m = String(xml || '').match(new RegExp(`<key>${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</key>\\s*<string>([^<]*)</string>`));
  return m ? m[1].trim() : '';
}

const readText = (f) => {
  try {
    return fs.readFileSync(f, 'utf8');
  } catch {
    return '';
  }
};
const cleanBuild = (s) => (/^[0-9A-Za-z][0-9A-Za-z.+_:-]{0,119}$/.test(String(s).trim()) ? String(s).trim() : '');

/**
 * What is installed at `root` now, or null when nothing is there (a Finder Replace has moved the old app to the Trash
 * and not copied the new one yet). `complete`: every file the shell needs is there; `busy`: Finder is still copying
 * (it stamps the copy's creation date 1984-01-24 until it is done).
 */
export function installStamp(root, { platform = process.platform } = {}) {
  if (!root) return null;
  let st;
  try {
    st = fs.statSync(root, { bigint: true });
  } catch {
    return null;
  }
  const j = path.join;
  let version = '';
  let bundleVersion = '';
  let build = '';
  let need = [];
  let exec = '';
  if (platform === 'darwin') {
    const plist = readText(j(root, 'Contents', 'Info.plist'));
    version = plistString(plist, 'CFBundleShortVersionString');
    bundleVersion = plistString(plist, 'CFBundleVersion');
    exec = plistString(plist, 'CFBundleExecutable') || 'KriyaOne';
    build = cleanBuild(readText(j(root, 'Contents', 'Resources', 'kriya', 'BUILD_ID'))) || plistString(plist, 'KriyaBuildID');
    need = [j(root, 'Contents', 'Info.plist'), j(root, 'Contents', 'MacOS', exec), j(root, 'Contents', 'Resources', 'app', 'main.mjs'), j(root, 'Contents', 'Resources', 'kriya', 'BUILD_ID'), j(root, 'Contents', 'Resources', 'kriya', 'server', 'main.ts')];
    exec = j(root, 'Contents', 'MacOS', exec);
  } else {
    const appDir = platform === 'win32' ? j(root, 'app') : root;
    try {
      version = String(JSON.parse(readText(j(appDir, 'package.json'))).version ?? '');
    } catch {}
    build = cleanBuild(readText(j(appDir, 'BUILD_ID')));
    need = [j(appDir, 'BUILD_ID'), j(appDir, 'server', 'main.ts')];
    if (platform === 'win32') need.push((exec = j(root, 'shell', 'KriyaOne.exe')));
  }
  const birth = Number(st.birthtimeMs);
  const busy = platform === 'darwin' && birth > 0 && new Date(birth).getUTCFullYear() === 1984;
  return { root, ino: String(st.ino), dev: String(st.dev), version, bundleVersion, build, exec, complete: need.every(isFile), busy };
}

const stampKey = (s) => (s ? [s.ino, s.version, s.bundleVersion, s.build, s.complete, s.busy].join('|') : 'none');

/** Is the copy at the path now another one than the one this shell started from? Why, in words ('' when it is not). */
export function replacedReason(boot, now) {
  if (!boot || !now) return '';
  const why = [];
  if (boot.build !== now.build) why.push(`build ${boot.build || '(none)'} → ${now.build || '(none)'}`);
  if (boot.version !== now.version) why.push(`version ${boot.version || '?'} → ${now.version || '?'}`);
  else if (boot.bundleVersion !== now.bundleVersion) why.push(`bundle version ${boot.bundleVersion || '?'} → ${now.bundleVersion || '?'}`);
  if (boot.ino !== now.ino) why.push(`the app at ${boot.root} is a new copy (inode ${boot.ino} → ${now.ino})`);
  return why.join('; ');
}

/**
 * Watch the install the shell started from. check() → { state, reason, stamp }:
 *   'same'      nothing changed;
 *   'missing'   nothing at the path (moved to the Trash, the new copy not there yet): keep running, look again;
 *   'settling'  another copy is there, but incomplete, still being copied, or changed since the last look (wait
 *               `settleMs` with no change before trusting it);
 *   'replaced'  a complete, settled other copy: relaunch from it.
 */
export function replaceWatcher({ root, platform = process.platform, stamp = (r) => installStamp(r, { platform }), now = Date.now, limits = REPLACE_LIMITS } = {}) {
  const boot = stamp(root);
  let last = '';
  let since = 0;
  return {
    boot,
    check() {
      if (!boot) return { state: 'same', reason: '', stamp: null };
      const s = stamp(root);
      if (!s) return ((last = 'none'), { state: 'missing', reason: `nothing at ${root} (moved away)`, stamp: null });
      const reason = replacedReason(boot, s);
      if (!reason) return ((last = ''), { state: 'same', reason: '', stamp: s });
      const key = stampKey(s);
      if (key !== last) {
        last = key;
        since = now();
      }
      if (!s.complete || s.busy || now() - since < limits.settleMs) return { state: 'settling', reason, stamp: s };
      return { state: 'replaced', reason, stamp: s };
    },
  };
}

/** The relaunch: the new copy's executable (same path on macOS / Windows), and the args with whether the window shows. */
export function relaunchPlan({ stamp, platform = process.platform, execPath = process.execPath, argv = process.argv, visible = true } = {}) {
  const exe = (platform === 'darwin' || platform === 'win32') && stamp?.exec ? stamp.exec : execPath;
  const args = argv.slice(1).filter((a) => !String(a).startsWith('--kriya-relaunch='));
  return { execPath: exe, args: [...args, `--kriya-relaunch=${visible ? 'shown' : 'hidden'}`] };
}

/** Started by a relaunch of a hidden (tray-only) shell: start hidden too. */
export const startHidden = (argv = process.argv) => argv.includes('--kriya-relaunch=hidden');

// ---------------------------------------------------------------- NAT-INST1: first launch of an unsigned download
// Opened from a place macOS still treats as untrusted (App Translocation: a random read-only copy; the disk image;
// a bundle with the quarantine flag), or on Windows a KriyaOne.exe that still has its Mark-of-the-Web: a one-time tip
// with the same steps as docs/install.md.

/** Why this copy still looks blocked or quarantined ('' when it doesn't). `hasXattr(path)`: macOS `xattr -p`. */
export function blockedReason({ platform = process.platform, execPath = process.execPath, hasXattr = () => false, exists = fs.existsSync } = {}) {
  if (platform === 'darwin') {
    const root = execPath.match(/^(.*\.app)\/Contents\/MacOS\/[^/]+$/)?.[1] ?? '';
    if (/\/AppTranslocation\//.test(execPath)) return 'translocated';
    if (/^\/Volumes\//.test(root)) return 'disk-image';
    if (root && hasXattr(root)) return 'quarantined';
    return '';
  }
  if (platform === 'win32') return exists(`${execPath}:Zone.Identifier`) ? 'mark-of-the-web' : '';
  return '';
}

export function quarantineTip(reason, platform = process.platform) {
  if (!reason) return null;
  if (platform === 'win32') {
    return {
      title: 'Kriya One is not signed yet',
      message: 'If Windows warns about Kriya One',
      detail: 'When SmartScreen says “Windows protected your PC”: click More info, then Run anyway.\n\nOr: right-click the downloaded .exe → Properties → tick Unblock → OK.\n\nNext time, install or update with one line in PowerShell, which skips this:\nirm https://getkriya.in/install-app.ps1 | iex',
    };
  }
  const where = { translocated: 'macOS is running Kriya One from a temporary, read-only copy', 'disk-image': 'Kriya One is running from the disk image', quarantined: 'macOS still marks this copy of Kriya One as downloaded' }[reason];
  return {
    title: 'Kriya One is not signed yet',
    message: 'Move Kriya One to Applications and allow it once',
    detail: `${where}, so it can't update itself.\n\n1. Drag Kriya One to the Applications folder, and open it from there.\n2. If macOS says it was blocked: open System Settings → Privacy & Security, scroll to “Kriya One was blocked…”, click Open Anyway, and confirm with your password or Touch ID.\n3. Kriya One then opens normally.\n\nOr in Terminal: xattr -dr com.apple.quarantine "/Applications/Kriya One.app"\n\nNext time, install or update with one line in Terminal, which skips this:\ncurl -fsSL https://getkriya.in/install-app.sh | bash`,
  };
}

// ---------------------------------------------------------------- QA only (NAT-QA2): OS-Spy
// KRIYA_QA_OS_SPY=/abs/path.jsonl records OS-boundary calls (openExternal, pickFolder, createTray, secondInstance) as
// one JSON line each; unset, empty, relative or not .jsonl = no-op. Same contract as server/osspy.ts.

/** The spy file, or '' when the spy is off. */
export function osSpyFile(env = process.env) {
  const f = String(env.KRIYA_QA_OS_SPY || '');
  return f && path.isAbsolute(f) && f.endsWith('.jsonl') ? f : '';
}

/** URL with its query reduced to parameter names (no OAuth secrets), unless KRIYA_QA_OS_SPY_FULL_URL=1. */
export function osSpyRedact(u, env = process.env) {
  if (env.KRIYA_QA_OS_SPY_FULL_URL === '1') return String(u);
  try {
    const x = new URL(u);
    const keys = [...x.searchParams.keys()];
    return x.origin + x.pathname + (keys.length ? '?' + keys.join('&') : '');
  } catch {
    return '(unparsable)';
  }
}

export function osSpy(kind, data, env = process.env) {
  const f = osSpyFile(env);
  if (!f) return;
  try {
    fs.appendFileSync(f, JSON.stringify({ ts: new Date().toISOString(), source: 'desktop', kind, pid: process.pid, ...data }) + '\n', { mode: 0o600 });
  } catch {
    // a broken spy never breaks the app
  }
}

/** Folder-picker dry mode: only with the spy on AND KRIYA_QA_OS_SPY_DRY=1. */
export const osSpyDry = (env = process.env) => !!osSpyFile(env) && env.KRIYA_QA_OS_SPY_DRY === '1';

// ---------------------------------------------------------------- NAT-LNX2: the Linux desktop app (AppImage, .deb)
// The .deb installs the app in /opt/kriya-one (a stable folder: its resources/kriya is the app root the systemd unit
// runs). An AppImage runs from a FUSE mount that changes on every start and goes away when the window quits, so the
// backend can't run from it: its resources/{kriya,node} are copied once per build to <data>/app/desktop-<id>/ and the
// backend runs from there (kriya-native.sh finds the AppImage again through desktop-bin, for `open`).

/** The AppImage this shell runs from, or '' (the .deb, a dev checkout, another OS). */
export function appImagePath({ env = process.env, platform = process.platform, resourcesPath = '' } = {}) {
  if (platform !== 'linux' || !resourcesPath) return '';
  const img = String(env.APPIMAGE || '');
  const mount = String(env.APPDIR || '');
  if (!img || !path.isAbsolute(img) || !isFile(img)) return '';
  // The resources must be the mounted AppImage's own (APPDIR), not a folder that merely inherited APPIMAGE.
  if (mount && !path.resolve(resourcesPath).startsWith(path.resolve(mount) + path.sep)) return '';
  return img;
}

/** Where an AppImage's app is copied: <data>/app/desktop-<16 hex of its BUILD_ID (else version)>. */
export function appImageStageDir(dataDir, srcAppRoot) {
  const id = appIdentity(srcAppRoot);
  return path.join(dataDir, 'app', `desktop-${sha16(id?.build || id?.version || 'unknown')}`);
}

/**
 * Copy the AppImage's resources/kriya and resources/node to the stage folder (once per build; a stage whose BUILD_ID
 * matches is reused) and record the AppImage's path in <stage>/desktop-bin. Returns { appRoot, node, launcher, staged }.
 */
export async function stageAppImage({ resourcesPath, dataDir, appImage, log = () => {}, fsp = fs.promises } = {}) {
  const src = path.join(resourcesPath, 'kriya');
  const stage = appImageStageDir(dataDir, src);
  const appRoot = path.join(stage, 'kriya');
  const nodeBin = path.join(stage, 'node', 'bin', 'node');
  const want = appIdentity(src)?.build || '';
  const have = appIdentity(appRoot)?.build || '';
  let staged = false;
  if (!(want && have === want && isFile(path.join(appRoot, 'server', 'main.ts')))) {
    const tmp = `${stage}.tmp-${process.pid}`;
    log(`appimage: copying the app to ${stage}`);
    await fsp.rm(tmp, { recursive: true, force: true });
    await fsp.mkdir(tmp, { recursive: true });
    await fsp.cp(src, path.join(tmp, 'kriya'), { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
    if (isFile(path.join(resourcesPath, 'node', 'bin', 'node'))) {
      await fsp.cp(path.join(resourcesPath, 'node'), path.join(tmp, 'node'), { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
    }
    await fsp.rm(stage, { recursive: true, force: true });
    await fsp.rename(tmp, stage);
    staged = true;
  }
  await fsp.writeFile(path.join(stage, 'desktop-bin'), `${appImage}\n`);
  return { appRoot, node: isFile(nodeBin) ? { bin: nodeBin, env: {} } : null, launcher: '', staged };
}

/**
 * Old AppImage stages (<data>/app/desktop-*) other than `keep` and the one the instance's kriya-one.env still runs
 * from: removed (an AppImage update leaves its previous copy behind otherwise). Returns the folders removed.
 */
export function pruneAppImageStages({ dataDir, keep = [], rm = (p) => fs.rmSync(p, { recursive: true, force: true }) } = {}) {
  const dir = path.join(dataDir, 'app');
  const keepSet = new Set(keep.filter(Boolean).map((k) => path.resolve(k)));
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const gone = [];
  for (const n of names) {
    if (!/^desktop-[0-9a-f]{16}$/.test(n)) continue;
    const p = path.join(dir, n);
    if (keepSet.has(path.resolve(p))) continue;
    rm(p);
    gone.push(p);
  }
  return gone;
}

/** The stage folder an app root is in (<data>/app/desktop-<id>/kriya → <data>/app/desktop-<id>), or ''. */
export const stageOf = (appRoot) => (appRoot && /^desktop-[0-9a-f]{16}$/.test(path.basename(path.dirname(appRoot))) ? path.dirname(appRoot) : '');

/** The .desktop entry an AppImage puts in ~/.local/share/applications (Exec = the AppImage, wherever it was saved). */
export function appImageDesktopEntry(appImage, version = '') {
  const q = /[\s"'\\$`]/.test(appImage) ? `"${appImage.replace(/(["\\$`])/g, '\\$1')}"` : appImage;
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Kriya One',
    'GenericName=AI assistant',
    'Comment=Your local AI assistant: chat, canvas, workers and voice',
    `Exec=${q} %U`,
    'Icon=kriya-one',
    'Terminal=false',
    'Categories=Utility;',
    'Keywords=AI;assistant;chat;Kriya;',
    'StartupWMClass=kriya-one',
    'StartupNotify=true',
    ...(version ? [`X-AppImage-Version=${version}`] : []),
    'X-Kriya-AppImage=1',
    '',
  ].join('\n');
}

/**
 * The app menu entry + icon for an AppImage (the .deb has its own in /usr/share): written to the user's
 * ~/.local/share when missing or when it points at another AppImage path; left alone when a system-wide
 * kriya-one.desktop exists or the user's entry is not ours (no X-Kriya-AppImage). Returns 'written' | 'current' | 'skipped'.
 */
export function integrateAppImage({ appImage, iconSrc, version = '', env = process.env, home = os.homedir(), systemDirs = ['/usr/share/applications', '/usr/local/share/applications'] } = {}) {
  if (!appImage) return 'skipped';
  if (systemDirs.some((d) => isFile(path.join(d, 'kriya-one.desktop')))) return 'skipped';
  const dataHome = env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : path.join(home, '.local', 'share');
  const entry = path.join(dataHome, 'applications', 'kriya-one.desktop');
  const icon = path.join(dataHome, 'icons', 'hicolor', '512x512', 'apps', 'kriya-one.png');
  const text = appImageDesktopEntry(appImage, version);
  let cur = null;
  try {
    cur = fs.readFileSync(entry, 'utf8');
  } catch {}
  if (cur !== null && !cur.includes('X-Kriya-AppImage=1')) return 'skipped';
  const iconOk = isFile(icon);
  if (cur === text && iconOk) return 'current';
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, text, { mode: 0o644 });
  fs.chmodSync(entry, 0o644); // NAT-LNX3 D2: never group-writable, whatever the umask or an older copy had
  if (iconSrc && isFile(iconSrc)) {
    fs.mkdirSync(path.dirname(icon), { recursive: true });
    fs.copyFileSync(iconSrc, icon);
    fs.chmodSync(icon, 0o644);
  }
  return 'written';
}
