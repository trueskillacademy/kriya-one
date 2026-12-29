import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { apiUrl, config, paths } from './config.ts';
import { killTree } from './killtree.ts';
import { nativeGuardStatus, prepareNativeCommand, reapNativeScope, removeSeatbeltProfileFile, requireNativeGuard } from './nativeguard.ts';
import { isNative } from './runtime.ts';
import { scrubbedEnv } from './safeenv.ts';
import { toolEnv } from './tools.ts';

// Backends for canvas pages and tool apps: a `start.mjs` (preferred, cross-OS) or `start.sh` (POSIX fallback) that
// listens on $PORT, started on first request and proxied under a path prefix. Each one logs to state/logs/<key>.log.
// nobody has requested for UPA_APP_IDLE_MIN minutes (default 5) and has no request open is stopped; the next request
// starts it again. Tool app backends keep running (they may hold a tool's live state, e.g. a browser), unless they
// ask for the same with stopWhenIdle (VS Code: server/vscode.ts). A WebSocket proxied to an app (proxyUpgrade) counts
// as a request open until it closes.

interface App {
  key: string;
  port: number;
  proc: ChildProcess;
  ready: Promise<void>;
  exited: boolean;
  code?: number | null;
  /** Last request (ms), and requests still open through the proxy (a stream counts until it closes). */
  lastUsed: number;
  open: number;
  scopeUnit?: string;
  /** S10: what its proxied requests carry (toolAppToken). */
  token: string;
  /** LIVEREV1: a closed one is reached here, its port is one of its own network. */
  sock?: string;
}

const apps = new Map<string, App>();

/**
 * S10: a backend on loopback answers this server only. Each one is started with KRIYA_TOOL_TOKEN, a secret of its own
 * (an HMAC of its key under a random key made at boot: a canvas app the assistant wrote never learns a tool's), and
 * this server's proxy adds `X-Kriya-Tool-Token: <token>` to every request and WebSocket upgrade it forwards (one a
 * client sent is dropped first). The tools check it (tools/web-browser/lib/toolauth.mjs, android-device's server.mjs,
 * VS Code's front door in tools/vscode/start.mjs): another local program reaching the port gets 401.
 */
export const TOOL_TOKEN_HEADER = 'x-kriya-tool-token';
export const TOOL_TOKEN_ENV = 'KRIYA_TOOL_TOKEN';
const BOOT_SECRET = crypto.randomBytes(32);
/** The token of the backend `key` for this server's run (stable across its restarts until this server restarts). */
export const toolAppToken = (key: string) => crypto.createHmac('sha256', BOOT_SECRET).update(`kriya-tool-app\0${key}`).digest('hex');

/** The headers forwarded to a backend: the client's copy of the token header dropped, the backend's own added. */
export function upstreamHeaders(headers: http.IncomingHttpHeaders, token: string | null | undefined): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = {};
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() !== TOOL_TOKEN_HEADER && v !== undefined) out[k] = v;
  if (token) out[TOOL_TOKEN_HEADER] = token;
  return out;
}

/** The running backend at `port`. */
const appAt = (port: number) => [...apps.values()].find((a) => a.port === port && !a.exited);
/** Where a request to it goes: its port, or a closed one's socket. */
const dial = (port: number) => {
  const sock = appAt(port)?.sock;
  return sock ? { socketPath: sock } : { host: '127.0.0.1', port };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

/** An app that didn't start: what happened and the last lines of its log. */
export class AppError extends Error {
  readonly log: string;
  constructor(message: string, log: string) {
    super(message);
    this.log = log;
  }
}

/** How long an app gets to listen on $PORT (UPA_APP_START_S, default 20 s). */
const startMs = () => Math.max(1, Number(process.env.UPA_APP_START_S) || 20) * 1000;

export const appLogFile = (key: string) => path.join(paths.logs, `${key.replace(/[^\w.-]/g, '_')}.log`);
const START_MARK = '---- kriya: start.sh started';

/**
 * The last lines of an app's log since its latest start (SB1: shown on the canvas and to the assistant instead of a
 * blank page).
 */
export function appLogTail(key: string, lines = 40): string {
  let text = '';
  try {
    const f = appLogFile(key);
    const size = fs.statSync(f).size;
    const fd = fs.openSync(f, 'r');
    const len = Math.min(size, 64 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    fs.closeSync(fd);
    text = buf.toString('utf8');
  } catch {
    return '';
  }
  const i = text.lastIndexOf(START_MARK);
  if (i >= 0) text = text.slice(text.indexOf('\n', i) + 1);
  return text.trimEnd().split('\n').slice(-lines).join('\n');
}

async function waitForPort(port: number, app: App, timeoutMs: number) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until && !app.exited) {
    const ok = await new Promise<boolean>((r) => {
      const c = net.connect(app.sock ? { path: app.sock } : { port, host: '127.0.0.1' }, () => (c.end(), r(true)));
      c.on('error', () => r(false));
    });
    if (ok) return;
    await sleep(200);
  }
  const exited = app.exited;
  if (!exited) stopApp(app.key);
  // The log needs a moment after the exit to have the last lines.
  await sleep(100);
  throw new AppError(
    exited ? `the app's start.sh exited on start${app.code != null ? ` (exit code ${app.code})` : ''} before listening on $PORT` : `the app did not listen on $PORT within ${timeoutMs / 1000}s (start.sh stopped)`,
    appLogTail(app.key),
  );
}

/** Start (once) the backend for `key` and return its port. */
/**
 * SEC1: an app backend the assistant wrote (a canvas item's, a user tool's) runs under the native guard: `rw` its own
 * folder, `own` its data folder under the hidden tool-data/; the env this server passes it on purpose (its secrets,
 * services) kept. Its network stays open (it serves the panel and calls the APIs its manifest names).
 */
export interface AppJail {
  rw: string[];
  own?: string[];
  /**
   * LIVEREV1 (livereviewbox.ts): a review copy. No network, no setting, secret or address of Kriya's; `run` starts it there and
   * lets this server in through `sock`. Without a guard that keeps it so, it does not start.
   */
  closed?: { run: string; sock: string; /** Tests only (livereviewbox.ts _test). */ open?: boolean };
}

/**
 * Resolve an app backend entrypoint cross-OS (X2):
 * - Always prefers a sibling `start.mjs` (invoked with `process.execPath`, works on Windows, macOS & Linux) when present.
 * - Direct `.mjs`/`.js`/`.cjs` scripts run with `process.execPath`.
 * - Falls back to `bash` for `.sh` scripts only on POSIX (throws a clear error on Windows when only `.sh` exists).
 */
export function resolveAppEntry(
  script: string,
  platform: NodeJS.Platform = process.platform,
  exists: (p: string) => boolean = fs.existsSync,
): { script: string; runner: 'node' | 'bash' } {
  if (/\.(m?js|cjs)$/i.test(script)) {
    return { script, runner: 'node' };
  }
  if (/\.sh$/i.test(script)) {
    const mjs = script.replace(/\.sh$/i, '.mjs');
    if (exists(mjs)) return { script: mjs, runner: 'node' };
  }
  if (platform === 'win32') {
    throw new AppError(`cannot run POSIX shell script ${path.basename(script)} on Windows: provide a start.mjs entrypoint`, '');
  }
  return { script, runner: 'bash' };
}

export async function ensureApp(key: string, script: string, env: Record<string, string> = {}, hidden: Record<string, string> = {}, jail?: AppJail): Promise<number> {
  const running = apps.get(key);
  if (running && !running.exited) {
    running.lastUsed = Date.now();
    await running.ready;
    return running.port;
  }
  const entry = resolveAppEntry(script);
  const cmdBin = entry.runner === 'node' ? process.execPath : 'bash';
  const closed = jail?.closed;
  const cmdArgs = closed ? [closed.run, closed.sock, cmdBin, entry.script] : [entry.script];
  const port = await freePort();
  fs.mkdirSync(paths.logs, { recursive: true });
  const log = fs.openSync(appLogFile(key), 'a');
  fs.writeSync(log, `${START_MARK} ${new Date().toISOString()} (PORT=${port}, entry=${path.basename(entry.script)})\n`);
  // The scrubbed environment (no platform secrets) plus UPA_TOOL_ENV; a tool's backend also gets its own secrets.
  // `hidden` (settings a caller wants kept off the command line) is kept apart from UPA_TOOL_ENV only by name: it
  // reaches the backend the same way, in its environment, never a command line.
  // S10: its token last, so nothing above replaces it (scrubbedEnv passes no KRIYA_TOOL_TOKEN of this server's own).
  const token = toolAppToken(key);
  const plainEnv = () => Object.fromEntries(['PATH', 'LANG', 'LC_ALL', 'TZ', 'HOME', 'USER'].filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]!]));
  const base: Record<string, string> = closed ? { ...plainEnv(), ...env, PORT: String(port), ...hidden } : { ...scrubbedEnv(), ...toolEnv(), ...env, PORT: String(port), UPA_API: apiUrl(), UPA_HOME: paths.home, ...hidden } as Record<string, string>;
  base[TOOL_TOKEN_ENV] = token;
  // S4: fail closed natively — a guarded backend whose OS guard is unusable does not start unguarded.
  let nativeGuarded = false;
  if (jail && isNative()) {
    try {
      nativeGuarded = requireNativeGuard(process.env, nativeGuardStatus()) === 'guard';
    } catch (e) {
      throw new AppError((e as Error).message, '');
    }
  }
  if (closed && !nativeGuarded && !closed.open) throw new AppError('this computer has no guard that keeps a review copy to itself', '');
  for (const d of (nativeGuarded && jail?.own) || []) fs.mkdirSync(d, { recursive: true });
  let scopeUnit: string | undefined;
  let profilePath: string | undefined;
  let c: { file: string; args: string[]; env: Record<string, string> };
  if (nativeGuarded) {
    const ng = prepareNativeCommand(
      { id: `app-${key}`, cwd: path.dirname(entry.script), runtimeRw: jail!.own ?? [] },
      [closed ? process.execPath : cmdBin, ...cmdArgs],
      base,
      // 'app': a shell's filesystem rules, but its env (the backend's own KRIYA_TOOL_TOKEN) is kept.
      { role: 'app', rw: [...jail!.rw, ...(config.sharedDir && !closed ? [config.sharedDir] : [])], ...(closed ? { offline: { port } } : {}) },
    );
    scopeUnit = ng.scopeUnit;
    profilePath = ng.profilePath;
    c = { file: ng.file, args: ng.args, env: ng.env };
  } else {
    c = { file: cmdBin, args: cmdArgs, env: base };
  }
  const proc = spawn(c.file, c.args, {
    cwd: path.dirname(entry.script),
    env: c.env,
    stdio: ['ignore', log, log],
    // Its own process group on POSIX, so stopping it also stops child servers started without exec.
    detached: process.platform !== 'win32',
    windowsHide: true,
  });
  const app: App = { key, port, proc, ready: Promise.resolve(), exited: false, lastUsed: Date.now(), open: 0, scopeUnit, token, ...(closed ? { sock: closed.sock } : {}) };
  proc.on('exit', (code) => {
    app.exited = true;
    app.code = code;
    removeSeatbeltProfileFile(profilePath);
    fs.closeSync(log);
  });
  proc.on('error', () => {
    removeSeatbeltProfileFile(profilePath);
  });
  app.ready = waitForPort(port, app, startMs());
  app.ready.catch(() => {});
  apps.set(key, app);
  idleSweep();
  await app.ready;
  return port;
}

export interface AppCheck {
  ok: boolean;
  /** The HTTP status of the probe (0: no answer). */
  status: number;
  error?: string;
  /** The last lines of its log since this start. */
  log: string;
}

/**
 * SB1 "check before you show it": start the app (or use the running one) and ask it for `probe` (its page) as the
 * canvas will: ok when it answers below 400 with something in the body. Otherwise why, with its log.
 */
export async function checkApp(key: string, start: () => Promise<number>, probe = '/'): Promise<AppCheck> {
  let port: number;
  try {
    port = await start();
  } catch (e) {
    return { ok: false, status: 0, error: (e as Error).message, log: e instanceof AppError ? e.log : appLogTail(key) };
  }
  const r = await new Promise<{ status: number; body: string; error?: string }>((resolve) => {
    const req = http.get({ ...dial(port), path: probe, headers: upstreamHeaders({ accept: 'text/html,*/*', 'sec-fetch-dest': 'iframe' }, appAt(port)?.token ?? toolAppToken(key)), timeout: 10_000 }, (res) => {
      let body = '';
      res.on('data', (d: Buffer) => body.length < 65536 && (body += d.toString()));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('timeout', () => req.destroy(new Error('no answer within 10 s')));
    req.on('error', (e) => resolve({ status: 0, body: '', error: e.message }));
  });
  await sleep(50);
  const log = appLogTail(key);
  if (r.error) return { ok: false, status: 0, error: `the app listens on $PORT but didn't answer: ${r.error}`, log };
  if (r.status >= 400) return { ok: false, status: r.status, error: `the app answered ${r.status} for ${probe}`, log };
  if (!r.body.trim()) return { ok: false, status: r.status, error: `the app answered ${r.status} for ${probe} with an empty page`, log };
  return { ok: true, status: r.status, log };
}

export function stopApp(key: string) {
  const a = apps.get(key);
  if (a && !a.exited) {
    if (!killTree(a.proc.pid, 'SIGTERM')) {
      try {
        a.proc.kill();
      } catch {}
    }
  }
  if (a?.scopeUnit) void reapNativeScope(a.scopeUnit).catch(() => {});
  apps.delete(key);
}

/** The same, and its program is gone when this is: what it was still writing is written. */
export async function stopAppNow(key: string, ms = 5000) {
  const a = apps.get(key);
  stopApp(key);
  if (!a || a.exited || a.proc.exitCode !== null || a.proc.signalCode !== null) return;
  await new Promise<void>((ok) => {
    const t = setTimeout(() => (killTree(a.proc.pid, 'SIGKILL'), ok()), ms);
    a.proc.once('exit', () => (clearTimeout(t), ok()));
  });
}

export function stopAllApps() {
  for (const k of [...apps.keys()]) stopApp(k);
  if (sweep) clearInterval(sweep);
  sweep = null;
}

export const runningApps = () => [...apps.entries()].filter(([, a]) => !a.exited).map(([k]) => k);

const idleMs = () => Math.max(1, Number(process.env.UPA_APP_IDLE_MIN) || 5) * 60_000;
/** Other backends stopped when idle, and after how long (ms). */
const idleOptIn = new Map<string, number>();
/** Stop the backend `key` too once nothing has used it for `ms` and nothing is open (its next request starts it again). */
export const stopWhenIdle = (key: string, ms: number) => void idleOptIn.set(key, ms);

/** Stop the canvas version backends idle since before `now - UPA_APP_IDLE_MIN` with nothing open (and those that opted in, after their own time); returns their keys. */
export function stopIdleApps(now = Date.now()): string[] {
  const out: string[] = [];
  for (const [k, a] of apps) {
    const limit = k.startsWith('canvas-') ? idleMs() : idleOptIn.get(k);
    if (limit === undefined || a.open > 0 || now - a.lastUsed < limit) continue;
    stopApp(k);
    out.push(k);
  }
  return out;
}

let sweep: NodeJS.Timeout | null = null;
function idleSweep() {
  sweep ??= setInterval(() => stopIdleApps(), 60_000);
  sweep.unref();
}

/** Count a request (or a WebSocket) to the app at `port` as open until `closed` emits 'close'. */
function track(port: number, closed: { once(e: 'close', f: () => void): unknown }) {
  const app = appAt(port);
  if (!app) return;
  app.open++;
  app.lastUsed = Date.now();
  closed.once('close', () => {
    app.open--;
    app.lastUsed = Date.now();
  });
}

/**
 * Forward the request to the app at `port`, with `upstreamPath` as its path. `keepHost`: the Host header as the browser
 * sent it (an app that checks a WebSocket's Origin against it: code-server), else the app's own address.
 */
export interface ProxyOptions {
  /** SB1: the app's own HTML pages, changed on the way (the canvas bridge, so root-relative URLs stay in its scope). */
  html?: (html: string) => string;
  /** SB1: a page the user sees instead of an app's error (a navigation answered 5xx or not at all): its log. */
  errorPage?: (status: number, detail: string) => string;
}

/** A request for a page (the frame's navigation), not a fetch: the user sees what it gets. */
export const isNavigation = (req: http.IncomingMessage) => {
  const dest = String(req.headers['sec-fetch-dest'] ?? '');
  return dest === 'document' || dest === 'iframe' || (!dest && /text\/html/.test(String(req.headers.accept ?? '')));
};

export function proxy(req: http.IncomingMessage, res: http.ServerResponse, port: number, upstreamPath: string, keepHost = false, opts: ProxyOptions = {}) {
  track(port, res);
  const headers = upstreamHeaders(keepHost ? req.headers : { ...req.headers, host: `127.0.0.1:${port}` }, appAt(port)?.token);
  const nav = isNavigation(req);
  // Its HTML whole (to change it), so not compressed.
  if (opts.html) delete headers['accept-encoding'];
  const up = http.request({ ...dial(port), method: req.method, path: upstreamPath, headers }, (r) => {
    // A policy set by the route (http.ts: csp.ts) stays, whatever the app sends: both then apply.
    const ours = res.getHeader('content-security-policy');
    const theirs = r.headers['content-security-policy'];
    if (ours && theirs) r.headers['content-security-policy'] = [String(ours), ...[theirs].flat()] as unknown as string;
    const status = r.statusCode ?? 502;
    const html = /^text\/html/i.test(String(r.headers['content-type'] ?? '')) && !r.headers['content-encoding'];
    const failed = opts.errorPage && nav && status >= 500;
    if ((opts.html && html && status < 300) || failed) {
      const chunks: Buffer[] = [];
      let size = 0;
      r.on('data', (d: Buffer) => {
        size += d.length;
        if (size <= 8 * 1024 * 1024) chunks.push(d);
      });
      r.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        if (failed) {
          res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
          return void res.end(opts.errorPage!(status, body.trim() ? body.slice(0, 2000) : `the app answered ${status} with an empty page`));
        }
        const out = Buffer.from(opts.html!(body));
        const h = { ...r.headers, 'content-length': String(out.length) };
        delete h['transfer-encoding'];
        res.writeHead(status, h);
        res.end(out);
      });
      return;
    }
    res.writeHead(status, r.headers);
    r.pipe(res);
  });
  up.on('error', (e) => {
    if (opts.errorPage && nav && !res.headersSent) {
      res.writeHead(502, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return void res.end(opts.errorPage(502, `the app didn't answer: ${e.message}`));
    }
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
    res.end(`app unavailable: ${e.message}`);
  });
  // The browser went away mid-stream (a live view closed): close the app's side too, so the app sees its viewer leave.
  res.once('close', () => {
    if (!res.writableFinished) up.destroy();
  });
  req.pipe(up);
}

/**
 * Forward a WebSocket upgrade to the app at `port` (`upstreamPath` as its path; the Host header kept, see proxy): the
 * app's answer goes back as it is, and on a 101 both sockets are piped into each other until either closes.
 */
export function proxyUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer, port: number, upstreamPath: string, /** Called when the app accepted it. */ accepted?: () => void) {
  const up = http.request({ ...dial(port), method: req.method, path: upstreamPath, headers: upstreamHeaders(req.headers, appAt(port)?.token) });
  const rawHead = (status: number, msg: string, raw: string[]) => {
    let s = `HTTP/1.1 ${status} ${msg}\r\n`;
    for (let i = 0; i < raw.length; i += 2) s += `${raw[i]}: ${raw[i + 1]}\r\n`;
    return `${s}\r\n`;
  };
  up.on('upgrade', (r, upSocket, upHead) => {
    track(port, socket);
    accepted?.();
    socket.write(rawHead(101, r.statusMessage || 'Switching Protocols', r.rawHeaders));
    if (upHead.length) socket.write(upHead);
    if (head.length) upSocket.write(head);
    upSocket.pipe(socket).pipe(upSocket);
    const end = () => (upSocket.destroy(), socket.destroy());
    upSocket.on('error', end).on('close', end);
    socket.on('error', end).on('close', end);
  });
  // No upgrade (the app refused it): its status and body, then close.
  up.on('response', (r) => {
    socket.write(`HTTP/1.1 ${r.statusCode ?? 502} ${r.statusMessage ?? ''}\r\ncontent-type: ${r.headers['content-type'] ?? 'text/plain'}\r\nconnection: close\r\n\r\n`);
    r.pipe(socket);
  });
  up.on('error', (e) => {
    if (socket.writable) socket.end(`HTTP/1.1 502 Bad Gateway\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\napp unavailable: ${e.message}`);
  });
  socket.on('error', () => up.destroy());
  up.end();
}
