import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

// The kriya-one command's way in (0.4.7, U10): `kriya-one services …` and `kriya-one voice …` (deploy/one/install.sh)
// run `docker exec -u upa <container> node /opt/upa/server/onecli-run.ts …`, which talks to the running server over a
// Unix socket that only the server's uid can open: /run/kriya-one-cli.sock in the container (/run is upa's, 0700:
// docker/entrypoint), else $UPA_HOME/.one/cli.sock (the server's own 0700 folder). The Claude sessions run as `agent`
// and can't reach it, as with onereach-cli.ts. The server answers with the very calls Settings makes
// (oneservices.ts route, one.ts setVoice), so the registry, services.json, firewall.json and the restart it needs are
// the same whichever way a change comes. Only node builtins here: the command imports this file too.

export const SOCK_IN_CONTAINER = '/run/kriya-one-cli.sock';

/** Where the socket is (KRIYA_ONE_CLI_SOCK, else Windows named pipe on win32, else container/agent socket). */
export function sockPath(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.KRIYA_ONE_CLI_SOCK) return env.KRIYA_ONE_CLI_SOCK;
  if (env.KRIYA_RUNTIME !== 'native' && env.KRIYA_ONE_CONTAINER === '1') return SOCK_IN_CONTAINER;
  if (platform === 'win32') {
    const inst = (env.KRIYA_ONE_NAME || 'assistant').replace(/[^a-zA-Z0-9._-]/g, '') || 'assistant';
    return `\\\\.\\pipe\\kriya-one-${inst}-cli`;
  }
  return path.join(env.UPA_HOME || env.KRIYA_AGENT_ROOT || '/agent', '.one', 'cli.sock');
}

export type CliCtx = {
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
  readJson: (req: http.IncomingMessage, limit?: number) => Promise<any>;
};
export type CliHandler = (req: http.IncomingMessage, res: http.ServerResponse, p: string, method: string, ctx: CliCtx) => Promise<boolean>;

const json = (res: http.ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
class TooLarge extends Error {}
async function readJson(req: http.IncomingMessage, limit = 256 * 1024): Promise<any> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > limit) throw new TooLarge('request too large');
    chunks.push(c as Buffer);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const e = new Error('invalid JSON') as Error & { status: number };
    e.status = 400;
    throw e;
  }
}

let server: http.Server | null = null;

/**
 * Listen on the socket. A stale socket file from the last run is replaced; anything else in its place (a folder, a
 * link, another user's file) is left alone and the command line is off, with a line in the log. Returns the path or null.
 */
export function serve(handler: CliHandler, at = sockPath()): Promise<string | null> {
  const isNamedPipe = at.startsWith('\\\\.\\pipe\\');
  const uid = process.getuid?.() ?? 0;
  if (!isNamedPipe) {
    try {
      const s = fs.lstatSync(at);
      if (!s.isSocket() || s.uid !== uid) {
        console.error(`kriya-one: ${at} is not this server's socket: the kriya-one command can't reach this Kriya One`);
        return Promise.resolve(null);
      }
      fs.unlinkSync(at);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error(`kriya-one: ${at}: ${(e as Error).message}`);
        return Promise.resolve(null);
      }
    }
  }
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://kriya-one');
    try {
      if (!(await handler(req, res, url.pathname, req.method ?? 'GET', { json, readJson }))) json(res, 404, { error: 'not found' });
    } catch (e) {
      const status = e instanceof TooLarge ? 413 : (e as { status?: number }).status ?? 500;
      if (!res.headersSent) json(res, status, { error: (e as Error).message });
      if (status === 500) console.error(`kriya-one: the command line: ${(e as Error).stack ?? e}`);
    }
  });
  // No umask change (it is the whole process's, and other code makes folders meanwhile): the folder the socket is in
  // is the server's alone (0700), and the socket is made 0600 at once.
  return new Promise((resolve) => {
    srv.once('error', (e) => {
      console.error(`kriya-one: the kriya-one command's socket ${at}: ${e.message}`);
      resolve(null);
    });
    srv.listen(at, () => {
      if (!isNamedPipe) {
        try {
          fs.chmodSync(at, 0o600);
        } catch {}
      }
      srv.unref();
      server = srv;
      resolve(at);
    });
  });
}

export function close() {
  const at = server?.address();
  server?.close();
  server = null;
  if (typeof at === 'string' && !at.startsWith('\\\\.\\pipe\\')) fs.rmSync(at, { force: true });
}

/** The command's side: one request over the socket → {status, body}. */
export function request(method: string, p: string, body?: unknown, at = sockPath(), timeoutMs = 120_000): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const req = http.request({ socketPath: at, path: p, method, headers: { host: 'kriya-one', ...(data ? { 'content-type': 'application/json', 'content-length': String(data.length) } : {}) }, timeout: timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let j: any = null;
        try {
          j = raw ? JSON.parse(raw) : {};
        } catch {
          j = { error: raw.slice(0, 200) };
        }
        resolve({ status: res.statusCode ?? 0, body: j });
      });
    });
    req.on('timeout', () => req.destroy(new Error(`no answer within ${Math.round(timeoutMs / 1000)} s`)));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}
