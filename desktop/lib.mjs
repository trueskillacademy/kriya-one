// Kriya One desktop shell: the pure logic of main.mjs (no `electron` import), so node --test can exercise it directly.
// Paths of the Kriya app root and bundled Node, persistent shell mode/server config (~/Kriya/shell-config.json),
// remote server health/brand verification, URL and permission rules for local or remote mode, tray menus, backend
// start/restart/stop commands, and saved window bounds.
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

// ---------------------------------------------------------------- remote URLs & persistent shell-config.json (NAT-REMOTE1)

/** Strictly validate and normalize a remote Kriya server URL (http: or https:, no embedded credentials). */
export function normalizeRemoteUrl(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return { ok: false, error: 'Enter your Kriya server address (for example, https://my-server.ts.net:18814 or http://192.168.1.4:8810).' };
  let u;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, error: 'Enter a full address starting with https:// or http:// (for example, https://my-server.ts.net:18814 or http://192.168.1.4:8810).' };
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

/** Friendly short name derived from a server URL (e.g. spark-master.ts.net → spark-master, 192.168.1.4 → 192.168.1.4). */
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
export function buildTrayTemplate({ mode = 'local', serverName = '', handlers = {} } = {}) {
  if (mode === 'remote') {
    return [
      { label: `Connected: ${serverName || 'Remote server'}`, enabled: false },
      { label: 'Open Kriya', click: handlers.open },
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
