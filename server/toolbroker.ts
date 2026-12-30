import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { apiUrl, config, paths } from './config.ts';
import { scrubbedEnv } from './safeenv.ts';
import { refuseUpgrade } from './ws.ts';

// NAT-TD1 · Kriya's own tools for an engine in the native guard.
//
// A tool's MCP server is a stdio child of the engine, so it inherits the engine's sandbox. Where the engine process is
// wrapped (engineguard.ts engineWrapWanted: Antigravity and Codex on macOS, every engine on Linux and Windows), that
// sandbox hides <agent>/tool-data (nativeguard.ts alwaysBlockedPaths: the browser profile, Gmail's tokens), so the tool
// could not write its own data: browser_open under Antigravity failed with "EPERM … tool-data/web-browser/browserd.log".
// Claude Code on macOS is not wrapped, so its tools ran outside the guard, and worked.
//
// The same for every engine now: the engine is given a relay (bin/kriya-tool-relay.mjs, which runs in its sandbox and
// holds nothing but the session's token) and the Kriya server starts the tool's real MCP server outside the guard,
// exactly as its start-up check does (toolguard.ts checkMcp), and joins the two: JSON-RPC lines in, lines out. The
// engine still can't read tool-data, state/ or the vault; the tool, which is part of the app, can.
//
// Only the tools Kriya ships (under the app's tools/): one the assistant wrote (agent/tools/<slug>) keeps running
// in the engine's sandbox, so code the engine can write never gets a way out of it. The server decides what runs:
// the session's token names the session, and the session's own tool list (tools.ts mcpServersFor, the same entries
// it was configured with) gives the command and its environment; nothing in the request does.

/** The upgrade's path: /api/tool-mcp/<slug>. */
export const TOOL_MCP_PATH = '/api/tool-mcp/';
/** The upgrade's protocol name (a raw byte stream after the 101, not a WebSocket). */
export const TOOL_MCP_PROTOCOL = 'kriya-mcp-stdio';

type Entry = Record<string, unknown>;

/** Is this stdio MCP entry a tool Kriya ships (its UPA_TOOL_DIR in the app's tools/), not one the assistant wrote? */
export function isKriyaToolEntry(e: Entry, repoTools: string = paths.repoTools): boolean {
  if (e.type === 'http' || e.url || typeof e.command !== 'string') return false;
  const dir = (e.env as Record<string, unknown> | undefined)?.UPA_TOOL_DIR;
  if (typeof dir !== 'string' || !dir) return false;
  const rel = path.relative(path.resolve(repoTools), path.resolve(dir));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel) && !rel.includes(path.sep);
}

/** The relay the engine starts instead of the tool's own server: the app's node, the relay, the URL; only the token. */
export function relayEntry(slug: string, token: string): Entry {
  return { type: 'stdio', command: process.execPath, args: [paths.toolRelay, `${apiUrl()}${TOOL_MCP_PATH}${slug}`], env: { UPA_TOKEN: token } };
}

/** Every Kriya tool among `servers` behind the relay (the others as they are). */
export function relayedServers(servers: Record<string, Entry>): Record<string, Entry> {
  const out: Record<string, Entry> = {};
  for (const [slug, e] of Object.entries(servers ?? {})) {
    const token = (e.env as Record<string, unknown> | undefined)?.UPA_TOKEN;
    out[slug] = isKriyaToolEntry(e) && typeof token === 'string' && token ? relayEntry(slug, token) : e;
  }
  return out;
}

/** What the server starts for a relay: the tool's own entry for that session, or why not (an HTTP status). */
export type BrokerResolve = (token: string | undefined, slug: string) => { command: string; args: string[]; env: Record<string, string>; cwd: string } | { status: number; error: string };

const KILL_GRACE_MS = 3000;
const INIT_TIMEOUT_MS = 30_000;
const FILE_DOWNLOADER_TTL_MS = 7 * 86_400_000;
const ANDROID_LIVE_TTL_MS = 2 * 3600_000;
/** At most this many of one session's tool servers at once out here (the guard's process cap doesn't reach them). */
export const MAX_PER_SESSION = Number(process.env.KRIYA_TOOL_MCP_MAX || 32);
const live = new Map<string, number>();

/**
 * MCP's own requests that a tool may answer. Anything else before `initialize` gets "method not found" from the broker,
 * and starts no tool: `server/discover` above all, with which a client that speaks the 2026-07-28 protocol asks first.
 * The broker doesn't speak that protocol, so the answer is true, and the client goes on with `initialize`.
 */
const TOOL_REQUESTS = /^(?:tools|resources|prompts|completion|logging|tasks)\//;

type CachedMcp = { fp: string; init: Record<string, unknown>; tools: Record<string, unknown>; at: number };
const cacheMem = new Map<string, Record<string, CachedMcp>>();

/**
 * LOWMEM1: Whether a built-in tool server must start eagerly on connect instead of waiting for its first tools/call.
 * Tools with active background timers for an open canvas UI stay eager:
 * - file-downloader polls db.json every 1.5s to serve zip/revoke requests for active (<7d) download links.
 * - android-device renews live-view tickets every 4 min for phones shown in the last 2 hours.
 * All other built-in tools (and these two when they have no active items) start lazily on first tools/call.
 */
export function mustStartEager(slug: string, env: Record<string, string> = {}): boolean {
  if (process.env.KRIYA_TOOL_LAZY === '0') return true;
  const home = env.UPA_HOME || paths.home;
  if (slug === 'file-downloader') {
    try {
      const db = JSON.parse(fs.readFileSync(path.join(home, 'tool-data', 'file-downloader', 'db.json'), 'utf8')) as {
        items?: Record<string, { updated?: string; created?: string }>;
      };
      const now = Date.now();
      for (const item of Object.values(db?.items ?? {})) {
        const ts = Date.parse(item?.updated || item?.created || '');
        if (!Number.isFinite(ts) || now - ts < FILE_DOWNLOADER_TTL_MS) return true;
      }
    } catch {}
    return false;
  }
  if (slug === 'android-device') {
    try {
      const dir = path.join(home, 'tool-data', 'android-device', 'phones');
      const now = Date.now();
      for (const f of fs.readdirSync(dir)) {
        if (!/^d\d+\.json$/.test(f)) continue;
        try {
          const p = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as { shownAt?: number };
          if (typeof p?.shownAt === 'number' && now - p.shownAt < ANDROID_LIVE_TTL_MS) return true;
        } catch {}
      }
    } catch {}
    return false;
  }
  return false;
}

const FP_SKIP_DIRS = new Set(['node_modules', 'state', 'test', 'tests', '.git']);
const FP_MAX_FILES = 200;
const FP_MAX_DEPTH = 4;

function toolFingerprint(r: { command: string; args: string[]; cwd: string }): string {
  const parts = [config.build || config.version || '', r.command, r.cwd, ...r.args];
  const seen = new Set<string>();
  let count = 0;
  const statFile = (p: string) => {
    const abs = path.resolve(p);
    if (seen.has(abs) || count >= FP_MAX_FILES) return;
    seen.add(abs);
    try {
      const s = fs.statSync(abs);
      if (s.isFile()) {
        count++;
        parts.push(`${abs}:${s.size}:${Math.trunc(s.mtimeMs)}`);
      }
    } catch {}
  };
  const walk = (dir: string, depth: number) => {
    if (depth > FP_MAX_DEPTH || count >= FP_MAX_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const e of entries) {
      if (count >= FP_MAX_FILES) return;
      if (e.isDirectory()) {
        if (FP_SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
        walk(path.join(dir, e.name), depth + 1);
      } else if (e.isFile() && /\.(?:mjs|cjs|js|ts|json|py|sh)$/i.test(e.name)) {
        statFile(path.join(dir, e.name));
      }
    }
  };
  walk(r.cwd, 0);
  for (const a of r.args) {
    if (!a || a.startsWith('-')) continue;
    statFile(path.isAbsolute(a) ? a : path.join(r.cwd, a));
  }
  return parts.join('|');
}

function loadCacheFile(file: string): Record<string, CachedMcp> {
  const hit = cacheMem.get(file);
  if (hit) return hit;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      cacheMem.set(file, parsed as Record<string, CachedMcp>);
      return parsed as Record<string, CachedMcp>;
    }
  } catch {}
  const empty: Record<string, CachedMcp> = {};
  cacheMem.set(file, empty);
  return empty;
}

function saveCacheEntry(file: string, key: string, entry: CachedMcp) {
  const all = loadCacheFile(file);
  all[key] = entry;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(all, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {}
}

function deleteCacheEntry(file: string, key: string) {
  const all = loadCacheFile(file);
  if (!(key in all)) return;
  delete all[key];
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(all, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {}
}

function killProc(c: ChildProcess | null) {
  if (!c) return;
  try {
    c.stdin?.end();
  } catch {}
  if (c.exitCode === null && c.signalCode === null) {
    try {
      c.kill('SIGTERM');
    } catch {}
    setTimeout(() => {
      if (c.exitCode === null && c.signalCode === null) {
        try {
          c.kill('SIGKILL');
        } catch {}
      }
    }, KILL_GRACE_MS).unref();
  }
}

function attachLazyProxy(
  slug: string,
  socket: Duplex,
  head: Buffer,
  r: { command: string; args: string[]; env: Record<string, string>; cwd: string },
  onClose: () => void,
) {
  const home = r.env.UPA_HOME || paths.home;
  const cacheFile = path.join(home, 'state', 'tool-mcp-cache.json');
  const cacheKey = `${slug}:${r.env.UPA_UNTRUSTED === '1' ? 'ro' : 'rw'}`;
  const fp = toolFingerprint(r);

  const getCached = (): CachedMcp | null => {
    const e = loadCacheFile(cacheFile)[cacheKey];
    return e && e.fp === fp && e.init && e.tools ? e : null;
  };

  let ended = false;
  let clientInit: Record<string, unknown> | null = null;
  let clientInitialized = false;
  let used = false;
  let discoveryMode = false;
  let discoveredInit: Record<string, unknown> | null = getCached()?.init ?? null;
  let child: ChildProcess | null = null;
  let childReady: Promise<ChildProcess> | null = null;
  let childInited = false;
  /** The running child was started before the client's `initialize`: this makes its handshake. Null: made, or no child. */
  let lateHandshake: (() => Promise<ChildProcess>) | null = null;
  let seq = 0;
  const sockDec = new StringDecoder('utf8');
  let sockBuf = '';
  const retiring = new WeakSet<ChildProcess>();
  const inFlight = new Map<string, { id: unknown; method: string; proc: ChildProcess }>();

  const sendClient = (m: unknown) => {
    if (!ended && !socket.destroyed) socket.write(JSON.stringify(m) + '\n');
  };

  const failPendingFor = (proc: ChildProcess, message: string) => {
    for (const [k, req] of inFlight) {
      if (req.proc !== proc) continue;
      inFlight.delete(k);
      sendClient({ jsonrpc: '2.0', id: req.id, error: { code: -32000, message } });
    }
  };

  const end = () => {
    if (ended) return;
    ended = true;
    const c = child;
    child = null;
    childReady = null;
    if (c) {
      retiring.add(c);
      killProc(c);
    }
    onClose();
  };

  const ensureChild = (forDiscovery: boolean): Promise<ChildProcess> => {
    if (!forDiscovery) {
      used = true;
      discoveryMode = false;
    }
    if (child && childReady) return childReady;
    const c = spawn(r.command, r.args, { cwd: r.cwd, env: { ...scrubbedEnv(), ...r.env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    child = c;
    childInited = false;
    discoveryMode = forDiscovery && !used;
    let err = '';
    let buf = '';
    let initId: string | null = null;
    let resolveInit: ((res: Record<string, unknown>) => void) | null = null;
    let rejectInit: ((e: Error) => void) | null = null;
    let initTimer: NodeJS.Timeout | null = null;

    const handshake = async (): Promise<ChildProcess> => {
      if (clientInit) {
        const id = (initId = `__kriya_init_${++seq}`);
        childInited = false;
        const initRes = await new Promise<Record<string, unknown>>((resolve, reject) => {
          resolveInit = resolve;
          rejectInit = reject;
          initTimer = setTimeout(() => reject(new Error(`tool ${slug}: initialize timed out`)), INIT_TIMEOUT_MS);
          initTimer.unref();
          c.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'initialize', params: clientInit }) + '\n');
        });
        if (initTimer) clearTimeout(initTimer);
        initTimer = null;
        discoveredInit = initRes;
        childInited = true;
        if (clientInitialized && c.exitCode === null && c.signalCode === null) {
          c.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
        }
      } else {
        childInited = true;
      }
      return c;
    };
    lateHandshake = clientInit ? null : handshake;
    const p = handshake();
    childReady = p;
    // Prevent unhandled rejections if startup fails before a waiter attaches.
    p.catch(() => {});

    c.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
    c.stdin.on('error', () => {});
    c.on('error', (e) => {
      console.error(`tool ${slug}: its MCP server did not start for the engine: ${e.message}`);
      if (initTimer) clearTimeout(initTimer);
      rejectInit?.(e);
      if (child === c) {
        child = null;
        childReady = null;
        childInited = false;
      }
      failPendingFor(c, `tool ${slug} failed to start: ${e.message}`);
    });
    c.on('exit', (code, sig) => {
      if (initTimer) clearTimeout(initTimer);
      const isRetire = retiring.has(c);
      if (child === c) {
        child = null;
        childReady = null;
        childInited = false;
      }
      if (isRetire) return;
      const why = `tool ${slug}: its MCP server exited (${sig ?? `code ${code}`})${err ? `: ${err.trim().split('\n').slice(-3).join(' | ')}` : ''}`;
      if (code && !ended) console.error(why);
      rejectInit?.(new Error(why));
      failPendingFor(c, why);
    });
    c.stdout.setEncoding('utf8');
    c.stdout.on('data', (chunk) => {
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let m: any;
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        if (initId !== null && typeof m.method !== 'string' && m.id === initId) {
          const rslv = resolveInit;
          const rjct = rejectInit;
          resolveInit = rejectInit = null;
          if (m.error) rjct?.(new Error(m.error.message || 'initialize failed'));
          else rslv?.(m.result ?? {});
          continue;
        }
        if (m.method === 'notifications/tools/list_changed') {
          deleteCacheEntry(cacheFile, cacheKey);
          sendClient(m);
          continue;
        }
        if (m.id !== undefined && m.id !== null && typeof m.method !== 'string') {
          const k = JSON.stringify(m.id);
          const req = inFlight.get(k);
          if (req && req.proc === c) {
            inFlight.delete(k);
            if (req.method === 'tools/list' && m.result && Array.isArray(m.result.tools) && discoveredInit) {
              saveCacheEntry(cacheFile, cacheKey, { fp, init: discoveredInit, tools: m.result, at: Date.now() });
              sendClient(m);
              if (discoveryMode && !used && inFlight.size === 0 && child === c) {
                retiring.add(c);
                child = null;
                childReady = null;
                childInited = false;
                killProc(c);
              }
              continue;
            }
          }
        }
        sendClient(m);
      }
    });
    return p;
  };

  const forward = async (m: any, forDiscovery: boolean) => {
    const isReq = m.id !== undefined && m.id !== null;
    try {
      const c = await ensureChild(forDiscovery);
      if (ended || c.exitCode !== null || c.signalCode !== null) {
        if (isReq) sendClient({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: `tool ${slug} is not running` } });
        return;
      }
      if (isReq) inFlight.set(JSON.stringify(m.id), { id: m.id, method: String(m.method ?? ''), proc: c });
      c.stdin?.write(JSON.stringify(m) + '\n');
    } catch (e) {
      if (isReq) sendClient({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: (e as Error).message } });
    }
  };

  const handleMessage = (m: any) => {
    if (ended || !m || typeof m !== 'object') return;
    const hasId = m.id !== undefined && m.id !== null;
    const method = typeof m.method === 'string' ? m.method : null;
    // Client answer to a tool-initiated request (id, no method): send straight to the running child, never via forward()/inFlight, never start a child.
    if (!method) {
      if (hasId && child && child.exitCode === null && child.signalCode === null) {
        child.stdin?.write(JSON.stringify(m) + '\n');
      }
      return;
    }
    if (method === 'initialize') {
      const initParams: Record<string, unknown> = m.params && typeof m.params === 'object' ? m.params : {};
      clientInit = initParams;
      // A tool that a request before this one started has had no handshake: it gets it now, in the same process.
      if (child && lateHandshake) {
        childReady = lateHandshake();
        childReady.catch(() => {});
        lateHandshake = null;
      }
      const cached = getCached();
      if (cached) {
        discoveredInit = cached.init;
        const result = { ...cached.init };
        if (typeof initParams.protocolVersion === 'string') result.protocolVersion = initParams.protocolVersion;
        sendClient({ jsonrpc: '2.0', id: m.id, result });
        return;
      }
      void ensureChild(true).then(
        () => {
          if (discoveredInit) sendClient({ jsonrpc: '2.0', id: m.id, result: discoveredInit });
          else sendClient({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: `tool ${slug}: initialize returned no result` } });
        },
        (e) => sendClient({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: (e as Error).message } }),
      );
      return;
    }
    if (method === 'notifications/initialized') {
      clientInitialized = true;
      if (child && childInited && child.exitCode === null && child.signalCode === null) {
        child.stdin?.write(JSON.stringify(m) + '\n');
      }
      return;
    }
    if (!hasId) {
      if (child && childInited && child.exitCode === null && child.signalCode === null) {
        child.stdin?.write(JSON.stringify(m) + '\n');
      }
      return;
    }
    if (method === 'ping' && !child) {
      sendClient({ jsonrpc: '2.0', id: m.id, result: {} });
      return;
    }
    if (!clientInit && method !== 'ping' && !TOOL_REQUESTS.test(method)) {
      sendClient({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `Method not found: ${method}` } });
      return;
    }
    if (method === 'tools/list') {
      const cached = getCached();
      if (cached) {
        sendClient({ jsonrpc: '2.0', id: m.id, result: cached.tools });
        return;
      }
      void forward(m, true);
      return;
    }
    const caps = (discoveredInit?.capabilities ?? {}) as Record<string, unknown>;
    if (method === 'resources/list' && !child && !caps.resources) {
      sendClient({ jsonrpc: '2.0', id: m.id, result: { resources: [] } });
      return;
    }
    if (method === 'prompts/list' && !child && !caps.prompts) {
      sendClient({ jsonrpc: '2.0', id: m.id, result: { prompts: [] } });
      return;
    }
    void forward(m, false);
  };

  const onChunk = (chunk: Buffer | string) => {
    sockBuf += typeof chunk === 'string' ? chunk : sockDec.write(chunk);
    let i: number;
    while ((i = sockBuf.indexOf('\n')) >= 0) {
      const line = sockBuf.slice(0, i).trim();
      sockBuf = sockBuf.slice(i + 1);
      if (!line) continue;
      let m: unknown;
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      handleMessage(m);
    }
  };

  socket.on('error', () => {});
  socket.on('end', () => {
    end();
    socket.end();
  });
  socket.on('close', end);
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: ${TOOL_MCP_PROTOCOL}\r\nconnection: Upgrade\r\n\r\n`);
  if (head?.length) onChunk(head);
  socket.on('data', onChunk);
}

/**
 * http.ts attachUpgrades (the panel's port): GET /api/tool-mcp/<slug> with `Upgrade: kriya-mcp-stdio` and the
 * session's bearer token. True when it was that path (answered or refused).
 */
export function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer, resolve: BrokerResolve): boolean {
  const p = new URL(req.url ?? '/', 'http://local').pathname;
  if (!p.startsWith(TOOL_MCP_PATH)) return false;
  const slug = decodeURIComponent(p.slice(TOOL_MCP_PATH.length));
  if (String(req.headers.upgrade ?? '').toLowerCase() !== TOOL_MCP_PROTOCOL) return (refuseUpgrade(socket, 400, `Upgrade: ${TOOL_MCP_PROTOCOL} expected`), true);
  if (!/^[A-Za-z0-9_-]+$/.test(slug)) return (refuseUpgrade(socket, 404, 'no such tool'), true);
  const token = req.headers.authorization?.match(/^Bearer\s+(\S+)/i)?.[1];
  const r = resolve(token, slug);
  if ('status' in r) return (refuseUpgrade(socket, r.status, r.error), true);
  const key = token!;
  if ((live.get(key) ?? 0) >= MAX_PER_SESSION) return (refuseUpgrade(socket, 429, `this session already has ${MAX_PER_SESSION} tool servers running`), true);
  live.set(key, (live.get(key) ?? 0) + 1);
  const releaseLive = () => {
    const n = (live.get(key) ?? 1) - 1;
    if (n > 0) live.set(key, n);
    else live.delete(key);
  };

  if (!mustStartEager(slug, r.env)) {
    attachLazyProxy(slug, socket, head, r, releaseLive);
    return true;
  }

  const child = spawn(r.command, r.args, { cwd: r.cwd, env: { ...scrubbedEnv(), ...r.env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let err = '';
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    releaseLive();
    killProc(child);
  };
  child.on('error', (e) => {
    console.error(`tool ${slug}: its MCP server did not start for the engine: ${e.message}`);
    socket.destroy();
  });
  child.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
  child.on('exit', (code, sig) => {
    if (code && !ended) console.error(`tool ${slug}: its MCP server exited (${sig ?? `code ${code}`})${err ? `: ${err.trim().split('\n').slice(-3).join(' | ')}` : ''}`);
    socket.end();
  });
  child.stdin.on('error', () => {});
  socket.on('error', () => {});
  socket.on('close', end);
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: ${TOOL_MCP_PROTOCOL}\r\nconnection: Upgrade\r\n\r\n`);
  if (head?.length) child.stdin.write(head);
  socket.pipe(child.stdin);
  child.stdout.pipe(socket);
  return true;
}
