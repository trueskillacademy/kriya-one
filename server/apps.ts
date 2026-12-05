import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { apiUrl, paths } from './config.ts';
import { jailBin, jailStatus } from './jail.ts';
import { asSessionUser, scrubbedEnv } from './safeenv.ts';
import { toolEnv } from './tools.ts';

// Backends for canvas pages and tool apps: a `start.sh` that listens on $PORT, started on first request and
// proxied under a path prefix. Each one logs to state/logs/<key>.log. A canvas version's backend (canvas-*) that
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
  /** Last request (ms), and requests still open through the proxy (a stream counts until it closes). */
  lastUsed: number;
  open: number;
}

const apps = new Map<string, App>();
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

async function waitForPort(port: number, app: App, timeoutMs: number) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until && !app.exited) {
    const ok = await new Promise<boolean>((r) => {
      const c = net.connect(port, '127.0.0.1', () => (c.end(), r(true)));
      c.on('error', () => r(false));
    });
    if (ok) return;
    await sleep(200);
  }
  throw new Error(app.exited ? `${app.key} exited on start (see state/logs/${app.key}.log)` : `${app.key} did not listen on $PORT within ${timeoutMs / 1000}s`);
}

/** Start (once) the backend for `key` and return its port. */
/**
 * SEC1: an app backend the assistant wrote (a canvas item's, a user tool's) runs in the command jail: `rw` its own
 * folder, `own` its data folder under the hidden tool-data/; the env this server passes it on purpose (its secrets,
 * services) kept. Its network stays open (it serves the panel and calls the APIs its manifest names).
 */
export interface AppJail {
  rw: string[];
  own?: string[];
}

export async function ensureApp(key: string, script: string, env: Record<string, string> = {}, hidden: Record<string, string> = {}, jail?: AppJail): Promise<number> {
  const running = apps.get(key);
  if (running && !running.exited) {
    running.lastUsed = Date.now();
    await running.ready;
    return running.port;
  }
  const port = await freePort();
  fs.mkdirSync(paths.logs, { recursive: true });
  const log = fs.openSync(path.join(paths.logs, `${key.replace(/[^\w.-]/g, '_')}.log`), 'a');
  // The scrubbed environment (no platform secrets) plus UPA_TOOL_ENV; a tool's backend also gets its own secrets.
  // It runs as the session user (safeenv.asSessionUser), like the code that wrote it.
  // `hidden` (settings a caller wants kept off the command line) is kept apart from UPA_TOOL_ENV only by name: it
  // reaches the backend the same way, in its environment through sudo, never a command line.
  const base = { ...scrubbedEnv(), ...toolEnv(), ...env, PORT: String(port), UPA_API: apiUrl(), UPA_HOME: paths.home, ...hidden };
  const jailed = jail && jailStatus().on;
  for (const d of (jailed && jail.own) || []) fs.mkdirSync(d, { recursive: true });
  const c = jailed
    ? asSessionUser(jailBin(), ['run', '--', 'bash', script], {
        ...base,
        KRIYA_JAIL_RW: jail.rw.join(':'),
        KRIYA_JAIL_OWN: (jail.own ?? []).join(':'),
        KRIYA_JAIL_NET: 'full',
        KRIYA_JAIL_PASS_ENV: [...Object.keys(env), ...Object.keys(hidden)].join(','),
        KRIYA_JAIL_LOG: path.join(paths.logs, 'jail.jsonl'),
      })
    : asSessionUser('bash', [script], base);
  const proc = spawn(c.file, c.args, {
    cwd: path.dirname(script),
    env: c.env,
    stdio: ['ignore', log, log],
    // Its own process group, so stopping it also stops what start.sh started without exec.
    detached: true,
  });
  const app: App = { key, port, proc, ready: Promise.resolve(), exited: false, lastUsed: Date.now(), open: 0 };
  proc.on('exit', () => {
    app.exited = true;
    fs.closeSync(log);
  });
  app.ready = waitForPort(port, app, 20_000);
  apps.set(key, app);
  idleSweep();
  await app.ready;
  return port;
}

export function stopApp(key: string) {
  const a = apps.get(key);
  if (a && !a.exited) {
    try {
      process.kill(-a.proc.pid!, 'SIGTERM');
    } catch {
      a.proc.kill();
    }
  }
  apps.delete(key);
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
  const app = [...apps.values()].find((a) => a.port === port && !a.exited);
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
export function proxy(req: http.IncomingMessage, res: http.ServerResponse, port: number, upstreamPath: string, keepHost = false) {
  track(port, res);
  const headers = keepHost ? { ...req.headers } : { ...req.headers, host: `127.0.0.1:${port}` };
  const up = http.request({ host: '127.0.0.1', port, method: req.method, path: upstreamPath, headers }, (r) => {
    // A policy set by the route (http.ts: csp.ts) stays, whatever the app sends: both then apply.
    const ours = res.getHeader('content-security-policy');
    const theirs = r.headers['content-security-policy'];
    if (ours && theirs) r.headers['content-security-policy'] = [String(ours), ...[theirs].flat()] as unknown as string;
    res.writeHead(r.statusCode ?? 502, r.headers);
    r.pipe(res);
  });
  up.on('error', (e) => {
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
export function proxyUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer, port: number, upstreamPath: string) {
  const up = http.request({ host: '127.0.0.1', port, method: req.method, path: upstreamPath, headers: req.headers });
  const rawHead = (status: number, msg: string, raw: string[]) => {
    let s = `HTTP/1.1 ${status} ${msg}\r\n`;
    for (let i = 0; i < raw.length; i += 2) s += `${raw[i]}: ${raw[i + 1]}\r\n`;
    return `${s}\r\n`;
  };
  up.on('upgrade', (r, upSocket, upHead) => {
    track(port, socket);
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
