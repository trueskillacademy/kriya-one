import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { apiUrl, paths } from './config.ts';
import { asSessionUser, scrubbedEnv } from './safeenv.ts';
import { toolEnv } from './tools.ts';

// Backends for canvas pages and tool apps: a `start.sh` that listens on $PORT, started on first request and
// proxied under a path prefix. Each one logs to state/logs/<key>.log. A canvas version's backend (canvas-*) that
// nobody has requested for UPA_APP_IDLE_MIN minutes (default 5) and has no request open is stopped; the next request
// starts it again. Tool app backends keep running (they may hold a tool's live state, e.g. a browser).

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
export async function ensureApp(key: string, script: string, env: Record<string, string> = {}, hidden: Record<string, string> = {}): Promise<number> {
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
  const c = asSessionUser('bash', [script], { ...scrubbedEnv(), ...toolEnv(), ...env, PORT: String(port), UPA_API: apiUrl(), UPA_HOME: paths.home, ...hidden });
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

/** Stop the canvas version backends idle since before `now - UPA_APP_IDLE_MIN` with nothing open; returns their keys. */
export function stopIdleApps(now = Date.now()): string[] {
  const out: string[] = [];
  for (const [k, a] of apps) {
    if (!k.startsWith('canvas-') || a.open > 0 || now - a.lastUsed < idleMs()) continue;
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

/** Forward the request to the app at `port`, with `upstreamPath` as its path. */
export function proxy(req: http.IncomingMessage, res: http.ServerResponse, port: number, upstreamPath: string) {
  const app = [...apps.values()].find((a) => a.port === port && !a.exited);
  if (app) {
    app.open++;
    app.lastUsed = Date.now();
    res.once('close', () => {
      app.open--;
      app.lastUsed = Date.now();
    });
  }
  const headers = { ...req.headers, host: `127.0.0.1:${port}` };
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
