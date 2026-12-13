#!/usr/bin/env node
// Cross-OS canvas app entrypoint for VS Code / code-server (X2, T4): pure Node replacement for start.sh.
// Falls back cleanly to launching native desktop VS Code (`code` / Visual Studio Code.app / code.cmd) when
// `/opt/code-server` is absent.
//
//
// S10: code-server never listens on a TCP port of its own when the Kriya server sets KRIYA_TOOL_TOKEN (always, from
// server/apps.ts): it listens on a unix socket in a fresh 0700 folder of the session user's (a named pipe with a random
// name on Windows), and this script is the front door on 127.0.0.1:$PORT: every HTTP request and WebSocket upgrade must
// carry `X-Kriya-Tool-Token: <token>` (or `Authorization: Bearer <token>`), which the server's proxy adds; the rest get
// 401. The token is taken off before code-server sees the request, and code-server's environment (so VS Code's
// terminals) never has it. code-server keeps `--auth none` on that socket: a password would show its login page inside
// the panel (the proxy can't sign in for the user), and the socket is reachable only by the session user (never from
// the command sandbox, which refuses unix sockets). Without KRIYA_TOOL_TOKEN (a standalone run, an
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

/** Discover native desktop VS Code CLI binary across macOS, Windows, and Linux (T4). */
export function findDesktopVsCodeBin(env = process.env, platform = process.platform, exists = fs.existsSync) {
  const pm = platform === 'win32' ? path.win32 : path;
  const homeDir = (platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME) || os.homedir();
  const cands = [];
  if (env.KRIYA_VSCODE_BIN?.trim()) cands.push(env.KRIYA_VSCODE_BIN.trim());
  if (platform === 'darwin') {
    cands.push(
      '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
      path.posix.join(homeDir, 'Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'),
      '/usr/local/bin/code',
      '/opt/homebrew/bin/code',
    );
  } else if (platform === 'win32') {
    const local = env.LOCALAPPDATA || pm.join(homeDir, 'AppData', 'Local');
    const pf = env.ProgramFiles || 'C:\\Program Files';
    const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    cands.push(
      pm.join(local, 'Programs', 'Microsoft VS Code', 'bin', 'code.cmd'),
      pm.join(pf, 'Microsoft VS Code', 'bin', 'code.cmd'),
      pm.join(pf86, 'Microsoft VS Code', 'bin', 'code.cmd'),
    );
  } else {
    cands.push('/usr/bin/code', '/usr/local/bin/code', '/snap/bin/code');
  }
  for (const c of cands) {
    if (c && exists(c)) return c;
  }
  const delim = platform === 'win32' ? ';' : ':';
  const pathVar = platform === 'win32' ? env.PATH || env.Path || '' : env.PATH || '';
  const names = platform === 'win32' ? ['code.cmd', 'code.exe'] : ['code'];
  for (const dir of pathVar.split(delim)) {
    const clean = dir.trim().replace(/^"|"$/g, '');
    if (!clean) continue;
    for (const n of names) {
      const full = pm.join(clean, n);
      if (exists(full)) return full;
    }
  }
  return null;
}

async function main() {
  const homeDir = (process.platform === 'win32' ? process.env.USERPROFILE || process.env.HOME : process.env.HOME) || os.homedir();
  const root = process.env.KRIYA_CODE_SERVER_DIR || '/opt/code-server';
  const hasCodeServer = fs.existsSync(path.join(root, 'out', 'node', 'entry.js'));

  if (!hasCodeServer) {
    const desktopBin = findDesktopVsCodeBin();
    const targetFolder = process.env.KRIYA_VSCODE_FOLDER || process.argv[2] || '';
    if (desktopBin && targetFolder) {
      const child = spawn(desktopBin, [targetFolder], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        shell: process.platform === 'win32' && /\.cmd$/i.test(desktopBin),
      });
      child.unref();
      console.log(`vscode: opened ${targetFolder} in native desktop VS Code (${desktopBin})`);
      process.exit(0);
    }
    console.error(
      desktopBin
        ? `vscode: code-server not installed at ${root}; native desktop VS Code is available at ${desktopBin} (use code_open to open a folder directly in desktop VS Code)`
        : `vscode: code-server not installed at ${root} and no desktop VS Code binary found (install Visual Studio Code or set KRIYA_VSCODE_BIN)`,
    );
    process.exit(1);
  }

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

  // NAT-VSC1: the release's own Node when it has one (a native install keeps lib/node: code-server's native modules are
  // built for it); the Docker image left it out and ran it with its own Node 24.
  const bundled = path.join(root, 'lib', process.platform === 'win32' ? 'node.exe' : 'node');
  const child = spawn(
    fs.existsSync(bundled) ? bundled : process.execPath,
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
}

const isMain = () => {
  if (!process.argv[1]) return false;
  try {
    const a = fs.realpathSync(process.argv[1]);
    const b = fs.realpathSync(fileURLToPath(import.meta.url));
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
};

if (isMain()) await main();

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

