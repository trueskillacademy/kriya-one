#!/usr/bin/env node
// Cross-OS canvas app entrypoint for VS Code / code-server (X2): pure Node replacement for start.sh.
//
// S10: code-server never listens on a TCP port of its own when the Kriya server sets KRIYA_TOOL_TOKEN (always, from
// server/apps.ts): it listens on a unix socket in a fresh 0700 folder of the session user's (a named pipe with a random
// name on Windows), and this script is the front door on 127.0.0.1:$PORT: every HTTP request and WebSocket upgrade must
// carry `X-Kriya-Tool-Token: <token>` (or `Authorization: Bearer <token>`), which the server's proxy adds; the rest get
// 401. The token is taken off before code-server sees the request, and code-server's environment (so VS Code's
// terminals) never has it. code-server keeps `--auth none` on that socket: a password would show its login page inside
// the panel (the proxy can't sign in for the user), and the socket is reachable only by the session user (never from
// the command jail, which refuses unix sockets: jail/landlock_linux.go). Without KRIYA_TOOL_TOKEN (a standalone run, an
// older server) code-server listens on 127.0.0.1:$PORT itself, as before.
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const homeDir = (process.platform === 'win32' ? process.env.USERPROFILE || process.env.HOME : process.env.HOME) || os.homedir();
const root = process.env.KRIYA_CODE_SERVER_DIR || '/opt/code-server';
const data = process.env.KRIYA_VSCODE_DATA || path.join(homeDir, '.local', 'share', 'code-server');
const port = process.env.PORT || '8080';

const userDir = path.join(data, 'User');
const extDir = path.join(data, 'extensions');
fs.mkdirSync(userDir, { recursive: true });
fs.mkdirSync(extDir, { recursive: true });

const settingsPath = path.join(userDir, 'settings.json');
if (!fs.existsSync(settingsPath)) {
  fs.copyFileSync(path.join(here, 'settings.json'), settingsPath);
}

execFileSync(process.execPath, [path.join(here, 'enforce-settings.mjs'), settingsPath], {
  stdio: 'inherit',
  windowsHide: true,
});

const configYaml = path.join(data, 'config.yaml');
if (!fs.existsSync(configYaml)) {
  fs.writeFileSync(configYaml, '', 'utf8');
}

const token = String(process.env.KRIYA_TOOL_TOKEN ?? '');
const { KRIYA_TOOL_TOKEN: _token, ...inherited } = process.env;
const env = {
  ...inherited,
  EXTENSIONS_GALLERY: JSON.stringify({
    serviceUrl: 'https://open-vsx.org/vscode/gallery',
    itemUrl: 'https://open-vsx.org/vscode/item',
    resourceUrlTemplate: 'https://open-vsx.org/vscode/unpkg/{publisher}/{name}/{version}/{path}',
  }),
};

// Where code-server listens: the socket (S10, behind the front door below) or, without a token, $PORT as before.
let sockDir = null;
let sock = null;
if (token) {
  if (process.platform === 'win32') sock = `\\\\.\\pipe\\kriya-code-server-${crypto.randomBytes(16).toString('hex')}`;
  else {
    sockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-cs-')); // 0700, the session user's
    sock = path.join(sockDir, 'cs.sock');
  }
}
const cleanup = () => {
  if (sockDir) fs.rmSync(sockDir, { recursive: true, force: true });
};

const child = spawn(
  process.execPath,
  [
    root,
    ...(sock ? ['--socket', sock] : ['--bind-addr', `127.0.0.1:${port}`]),
    '--auth', 'none',
    '--config', configYaml,
    '--user-data-dir', data,
    '--extensions-dir', extDir,
    '--disable-telemetry',
    '--disable-update-check',
    '--disable-getting-started-override',
    '--disable-proxy',
  ],
  { env, stdio: 'inherit', windowsHide: true },
);

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    try {
      child.kill(sig);
    } catch {}
  });
}

child.on('exit', (code, sig) => {
  cleanup();
  process.exit(code ?? (sig ? 128 : 0));
});
child.on('error', (err) => {
  console.error(`vscode start.mjs: ${err.message}`);
  cleanup();
  process.exit(1);
});

if (sock) await frontDoor(sock, token, Number(port));

// ---------------------------------------------------------------- S10: the front door

/** Does the request carry the token (header, or a bearer)? */
function tokenOk(req, want) {
  const same = (a) => {
    const x = Buffer.from(String(a));
    const y = Buffer.from(want);
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  };
  const h = req.headers['x-kriya-tool-token'];
  if (typeof h === 'string' && same(h)) return true;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(String(req.headers.authorization ?? ''));
  return !!m && same(m[1]);
}

/** The request's raw headers for code-server: the token (header or bearer) left out. */
function forwardedRaw(req, want) {
  const out = [];
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const k = req.rawHeaders[i];
    const v = req.rawHeaders[i + 1];
    const lk = k.toLowerCase();
    if (lk === 'x-kriya-tool-token') continue;
    if (lk === 'authorization' && v.trim() === `Bearer ${want}`) continue;
    out.push(k, v);
  }
  return out;
}

/** Wait for code-server's socket to answer (it can take a while on a first start), then listen on $PORT. */
async function frontDoor(socketPath, want, listenPort) {
  for (;;) {
    const ok = await new Promise((resolve) => {
      const c = net.connect(socketPath, () => (c.end(), resolve(true)));
      c.on('error', () => resolve(false));
    });
    if (ok) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  const server = http.createServer((req, res) => {
    if (!tokenOk(req, want)) {
      res.writeHead(401, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
      return void res.end('this VS Code answers the Kriya server only');
    }
    const raw = forwardedRaw(req, want);
    const headers = {};
    for (let i = 0; i < raw.length; i += 2) {
      const k = raw[i].toLowerCase();
      headers[k] = headers[k] === undefined ? raw[i + 1] : [headers[k], raw[i + 1]].flat();
    }
    const up = http.request({ socketPath, method: req.method, path: req.url, headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.statusMessage, r.headers);
      r.pipe(res);
    });
    up.on('error', (e) => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
      res.end(`code-server unavailable: ${e.message}`);
    });
    res.once('close', () => {
      if (!res.writableFinished) up.destroy();
    });
    req.pipe(up);
  });
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    if (!tokenOk(req, want)) return void socket.end('HTTP/1.1 401 Unauthorized\r\ncontent-type: text/plain\r\ncontent-length: 0\r\nconnection: close\r\n\r\n', () => socket.destroy());
    // The upgrade as it came (minus the token) to code-server, then the two sockets piped into each other.
    const raw = forwardedRaw(req, want);
    let text = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
    for (let i = 0; i < raw.length; i += 2) text += `${raw[i]}: ${raw[i + 1]}\r\n`;
    const up = net.connect(socketPath, () => {
      up.write(`${text}\r\n`);
      if (head.length) up.write(head);
      up.pipe(socket).pipe(up);
    });
    const end = () => (up.destroy(), socket.destroy());
    up.on('error', end).on('close', end);
    socket.on('close', end);
  });
  server.listen(listenPort, '127.0.0.1');
}
