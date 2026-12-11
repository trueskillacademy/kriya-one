import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';

// Native W2 security, the tools (S10, S11):
// - S10: a tool app backend on loopback answers the Kriya server only. server/apps.ts starts each with
//   KRIYA_TOOL_TOKEN and its proxy adds X-Kriya-Tool-Token (a client's copy dropped); the web browser's and the
//   phone's backends refuse anything else with 401 (HTTP and WebSocket); VS Code's code-server sits on a private unix
//   socket behind tools/vscode/start.mjs's token-checking front door, never `--auth none` on a loopback port.
// - S11: the logged-in browser (and the devtools test browser) keep Chromium's sandbox natively; --no-sandbox only in a
//   container, as root on Linux, where the kernel can't give it one, or when asked for (KRIYA_CHROMIUM_NO_SANDBOX=1).

const REPO = path.resolve(import.meta.dirname, '..');
const HOME = tmpDir('kriya-w2sec-');
process.env.UPA_HOME = HOME;

const toolauth = await import(path.join(REPO, 'tools', 'web-browser', 'lib', 'toolauth.mjs'));
const engine = await import(path.join(REPO, 'tools', 'web-browser', 'lib', 'engine.mjs'));
const policy = await import(path.join(REPO, 'tools', 'web-devtools', 'lib', 'policy.mjs'));
const apps = await import('../server/apps.ts');

const children: ChildProcess[] = [];
after(() => {
  apps.stopAllApps();
  for (const c of children) c.kill('SIGTERM');
});

type Res = { status: number; body: string; headers: http.IncomingHttpHeaders };
function request(port: number, p: string, headers: Record<string, string> = {}, method = 'GET'): Promise<Res> {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      let body = '';
      res.on('data', (d) => body.length < 4096 && (body += d));
      // A stream (the live view's) answers 200 and stays open: the headers are enough.
      if (res.statusCode === 200 && /event-stream/.test(String(res.headers['content-type']))) return (res.destroy(), resolve({ status: 200, body: '', headers: res.headers }));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
    });
    r.on('error', reject);
    r.end();
  });
}

/** A raw WebSocket upgrade: its status and headers (101: the socket, closed after). */
function upgrade(port: number, p: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; socket: net.Socket | null }> {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': crypto.randomBytes(16).toString('base64'), ...headers } });
    r.on('upgrade', (res, socket) => resolve({ status: res.statusCode ?? 0, headers: res.headers, socket }));
    r.on('response', (res) => (res.resume(), resolve({ status: res.statusCode ?? 0, headers: res.headers, socket: null })));
    // A backend without WebSockets closes the socket after the check: no answer at all.
    r.on('error', (e: NodeJS.ErrnoException) => (e.code === 'ECONNRESET' || /socket hang up/.test(e.message) ? resolve({ status: 0, headers: {}, socket: null }) : reject(e)));
    r.end();
  });
}

/** Start `node <file>` with env; resolves once its stdout says it listens (`ready`). */
function startNode(file: string, env: Record<string, string>, ready: RegExp): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const c = spawn(process.execPath, [file], { cwd: path.dirname(file), env: { PATH: process.env.PATH ?? '', HOME, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(c);
    let out = '';
    const t = setTimeout(() => reject(new Error(`${path.basename(file)} did not start: ${out}`)), 20_000);
    const seen = (d: Buffer) => {
      out += d;
      if (ready.test(out)) (clearTimeout(t), resolve(c));
    };
    c.stdout!.on('data', seen);
    c.stderr!.on('data', (d) => (out += d));
    c.on('exit', (code) => (clearTimeout(t), reject(new Error(`${path.basename(file)} exited ${code}: ${out}`))));
  });
}

// ---------------------------------------------------------------- S10: the verifier

describe('S10 the tools’ verifier (tools/web-browser/lib/toolauth.mjs)', () => {
  const TOKEN = crypto.randomBytes(32).toString('hex');
  let port = 0;
  let server: http.Server;
  before(async () => {
    server = toolauth.guardServer(
      http.createServer((req, res) => {
        if (toolauth.refuseHttp(req, res, TOKEN)) return;
        res.end('ok');
      }),
      { token: TOKEN },
    );
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    port = (server.address() as net.AddressInfo).port;
  });
  after(() => server.close());

  test('no token, a wrong one, the right one by header or bearer', async () => {
    assert.equal((await request(port, '/api/stream')).status, 401);
    assert.equal((await request(port, '/api/stream', { 'x-kriya-tool-token': 'nope' })).status, 401);
    assert.equal((await request(port, '/api/stream', { 'x-kriya-tool-token': TOKEN.slice(0, -1) })).status, 401);
    assert.equal((await request(port, '/api/stream', { authorization: 'Bearer nope' })).status, 401);
    assert.equal((await request(port, '/api/stream', { 'x-kriya-tool-token': TOKEN })).status, 200);
    assert.equal((await request(port, '/', { authorization: `Bearer ${TOKEN}` })).status, 200);
  });

  test('a WebSocket upgrade without the token: 401; with it, past the check', async () => {
    assert.equal((await upgrade(port, '/ws')).status, 401);
    assert.equal((await upgrade(port, '/ws', { 'x-kriya-tool-token': 'nope' })).status, 401);
    assert.notEqual((await upgrade(port, '/ws', { 'x-kriya-tool-token': TOKEN })).status, 401);
  });

  test('no KRIYA_TOOL_TOKEN (standalone, older server): open, as before', () => {
    assert.equal(toolauth.checkToolToken({ headers: {} }, ''), true);
    assert.equal(toolauth.checkToolToken({ headers: {} }, 'x'), false);
    assert.equal(toolauth.toolToken({}), '');
    assert.equal(toolauth.toolToken({ KRIYA_TOOL_TOKEN: 'abc' }), 'abc');
  });
});

// ---------------------------------------------------------------- S10: the real backends

describe('S10 the web browser’s backend (tools/web-browser/server.mjs)', () => {
  const TOKEN = crypto.randomBytes(32).toString('hex');
  let port = 0;
  before(async () => {
    port = await freePort();
    const state = tmpDir('kriya-w2sec-wb-');
    await startNode(path.join(REPO, 'tools', 'web-browser', 'server.mjs'), { PORT: String(port), KRIYA_TOOL_TOKEN: TOKEN, WEB_BROWSER_STATE: state }, /web-browser app on/);
  });

  test('curl http://127.0.0.1:<port>/api/stream → 401 (and input, control, the page)', async () => {
    assert.equal((await request(port, '/api/stream')).status, 401);
    assert.equal((await request(port, '/api/input', { 'content-type': 'application/json' }, 'POST')).status, 401);
    assert.equal((await request(port, '/api/control', {}, 'POST')).status, 401);
    assert.equal((await request(port, '/api/status', { 'x-kriya-tool-token': 'wrong' })).status, 401);
    assert.equal((await request(port, '/')).status, 401);
    assert.equal((await upgrade(port, '/api/stream')).status, 401);
  });

  test('with the proxy’s header (or a bearer) it answers', async () => {
    const page = await request(port, '/', { 'x-kriya-tool-token': TOKEN });
    assert.equal(page.status, 200);
    assert.match(page.body, /<html|<!doctype/i);
    assert.equal((await request(port, '/api/stream?session=main', { authorization: `Bearer ${TOKEN}` })).status, 200);
  });
});

describe('S10 the phone’s backend (tools/android-device/server.mjs)', () => {
  const TOKEN = crypto.randomBytes(32).toString('hex');
  let port = 0;
  before(async () => {
    port = await freePort();
    const state = tmpDir('kriya-w2sec-ad-');
    await startNode(path.join(REPO, 'tools', 'android-device', 'server.mjs'), { PORT: String(port), KRIYA_TOOL_TOKEN: TOKEN, ANDROID_DEVICE_STATE: state, ANDROID_ADB: '127.0.0.1:9' }, /android-device app on/);
  });

  test('without the token: 401 over HTTP and WebSocket; with it: the page', async () => {
    for (const [p, m] of [['/api/video', 'GET'], ['/api/input', 'POST'], ['/api/control', 'POST'], ['/', 'GET']] as const) assert.equal((await request(port, p, {}, m)).status, 401, p);
    assert.equal((await request(port, '/', { 'x-kriya-tool-token': 'wrong' })).status, 401);
    assert.equal((await upgrade(port, '/api/video')).status, 401);
    assert.equal((await request(port, '/', { 'x-kriya-tool-token': TOKEN })).status, 200);
    assert.equal((await request(port, '/', { authorization: `Bearer ${TOKEN}` })).status, 200);
  });
});

// ---------------------------------------------------------------- S10: server/apps.ts

describe('S10 server/apps.ts: the token in the backend’s env and on every proxied request', () => {
  const DIR = path.join(HOME, 'tools', 'echo');
  const KEY = 'tool-echo';
  let port = 0;
  let front: http.Server;
  let frontPort = 0;
  before(async () => {
    fs.mkdirSync(DIR, { recursive: true });
    // A backend that says what it got: its env's token and the request's token header (also on a WebSocket's 101).
    fs.writeFileSync(
      path.join(DIR, 'start.mjs'),
      `import http from 'node:http';
const s = http.createServer((q, r) => r.end(JSON.stringify({ env: process.env.KRIYA_TOOL_TOKEN ?? null, header: q.headers['x-kriya-tool-token'] ?? null })));
s.on('upgrade', (q, sock) => sock.end('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nX-Seen: ' + (q.headers['x-kriya-tool-token'] || '-') + '\\r\\n\\r\\n'));
s.listen(Number(process.env.PORT), '127.0.0.1');
`,
    );
    port = await apps.ensureApp(KEY, path.join(DIR, 'start.mjs'), { SOME_TOOL_SETTING: '1' });
    front = http.createServer((req, res) => apps.proxy(req, res, port, req.url ?? '/'));
    front.on('upgrade', (req, socket, head) => apps.proxyUpgrade(req, socket, head, port, req.url ?? '/'));
    await new Promise<void>((r) => front.listen(0, '127.0.0.1', () => r()));
    frontPort = (front.address() as net.AddressInfo).port;
  });
  after(() => front?.close());

  test('the token: per boot, per backend, 32 bytes of hex; not in the scrubbed env of this server', async () => {
    const t = apps.toolAppToken(KEY);
    assert.match(t, /^[0-9a-f]{64}$/);
    assert.equal(apps.toolAppToken(KEY), t);
    assert.notEqual(apps.toolAppToken('canvas-x-v1'), t, 'a canvas app never gets a tool’s token');
    const { scrubbedEnv } = await import('../server/safeenv.ts');
    assert.equal(scrubbedEnv({ KRIYA_TOOL_TOKEN: 'outer', PATH: '/bin' }).KRIYA_TOOL_TOKEN, undefined);
  });

  test('the backend is started with KRIYA_TOOL_TOKEN', async () => {
    const r = JSON.parse((await request(port, '/', { 'x-kriya-tool-token': apps.toolAppToken(KEY) })).body);
    assert.equal(r.env, apps.toolAppToken(KEY));
  });

  test('the proxy adds the header, and drops one the client sent', async () => {
    const plain = JSON.parse((await request(frontPort, '/')).body);
    assert.equal(plain.header, apps.toolAppToken(KEY));
    const forged = JSON.parse((await request(frontPort, '/', { 'X-Kriya-Tool-Token': 'forged' })).body);
    assert.equal(forged.header, apps.toolAppToken(KEY));
  });

  test('a proxied WebSocket upgrade carries it too (a client’s copy dropped)', async () => {
    const u = await upgrade(frontPort, '/ws', { 'x-kriya-tool-token': 'forged' });
    assert.equal(u.status, 101);
    assert.equal(u.headers['x-seen'], apps.toolAppToken(KEY));
    u.socket?.destroy();
  });

  test('upstreamHeaders: strips any case of the header, adds the backend’s', () => {
    const h = apps.upstreamHeaders({ host: 'x', 'x-kriya-tool-token': 'forged', accept: '*/*' }, 'real');
    assert.deepEqual(h, { host: 'x', accept: '*/*', 'x-kriya-tool-token': 'real' });
    assert.equal(apps.upstreamHeaders({ 'X-Kriya-Tool-Token': 'forged' } as http.IncomingHttpHeaders, null)['X-Kriya-Tool-Token'], undefined);
    assert.equal(apps.TOOL_TOKEN_HEADER, 'x-kriya-tool-token');
    assert.equal(apps.TOOL_TOKEN_ENV, 'KRIYA_TOOL_TOKEN');
  });
});

// ---------------------------------------------------------------- S10: VS Code

describe('S10 VS Code (tools/vscode/start.mjs): code-server behind a token-checking front door', () => {
  // A stand-in code-server: listens on --socket (or --bind-addr), says how it was started, echoes WebSockets.
  const CS = tmpDir('kriya-w2sec-cs-');
  fs.mkdirSync(path.join(CS, 'out', 'node'), { recursive: true });
  fs.writeFileSync(path.join(CS, 'package.json'), JSON.stringify({ name: 'code-server', version: '4.146.0', main: 'out/node/entry.js' }));
  fs.writeFileSync(
    path.join(CS, 'out', 'node', 'entry.js'),
    `const http = require('http'), crypto = require('crypto');
const args = process.argv.slice(2), at = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : null);
const s = http.createServer((q, r) => r.end(JSON.stringify({ args, envToken: process.env.KRIYA_TOOL_TOKEN ?? null, header: q.headers['x-kriya-tool-token'] ?? null, auth: q.headers.authorization ?? null, host: q.headers.host, path: q.url })));
s.on('upgrade', (q, sock) => {
  const accept = crypto.createHash('sha1').update(q.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\nX-Seen: ' + (q.headers['x-kriya-tool-token'] || '-') + '\\r\\n\\r\\n');
  sock.on('data', (d) => sock.write(d));
});
if (at('--socket')) s.listen(at('--socket')); else { const [h, p] = at('--bind-addr').split(':'); s.listen(Number(p), h); }
`,
  );
  const START = path.join(REPO, 'tools', 'vscode', 'start.mjs');
  const TOKEN = crypto.randomBytes(32).toString('hex');
  const portOpen = async (port: number) => {
    for (let i = 0; i < 100; i++) {
      if (await request(port, '/').then(() => true, () => false)) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`nothing on ${port}`);
  };
  const run = async (env: Record<string, string>) => {
    const port = await freePort();
    const c = spawn(process.execPath, [START], { env: { PATH: process.env.PATH ?? '', HOME, PORT: String(port), KRIYA_CODE_SERVER_DIR: CS, KRIYA_VSCODE_DATA: tmpDir('kriya-w2sec-vsd-'), ...env }, stdio: 'ignore' });
    children.push(c);
    await portOpen(port);
    return port;
  };

  test('with KRIYA_TOOL_TOKEN: no --auth none on a TCP port; the front door wants the token', async () => {
    const port = await run({ KRIYA_TOOL_TOKEN: TOKEN });
    assert.equal((await request(port, '/')).status, 401);
    assert.equal((await request(port, '/', { 'x-kriya-tool-token': 'wrong' })).status, 401);
    assert.equal((await upgrade(port, '/stable-x')).status, 401);
    const r = await request(port, '/x?y=1', { 'x-kriya-tool-token': TOKEN, host: 'canvas.example:9000' });
    assert.equal(r.status, 200);
    const seen = JSON.parse(r.body);
    assert.ok(!seen.args.includes('--bind-addr'), 'code-server listens on no TCP port');
    const sock = seen.args[seen.args.indexOf('--socket') + 1];
    assert.ok(sock, 'code-server is on a unix socket');
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.dirname(sock)).mode & 0o077, 0, 'the socket’s folder is the session user’s only');
    // `--auth none` only on that private socket (a password would show code-server’s login page in the panel).
    assert.ok(!(seen.args.includes('--bind-addr') && seen.args[seen.args.indexOf('--auth') + 1] === 'none'));
    assert.equal(seen.header, null, 'the token is taken off before code-server');
    assert.equal(seen.envToken, null, 'code-server (and its terminals) never get the token');
    assert.equal(seen.host, 'canvas.example:9000', 'the Host header kept (code-server checks a WebSocket’s Origin against it)');
    assert.equal(seen.path, '/x?y=1');
    const b = JSON.parse((await request(port, '/', { authorization: `Bearer ${TOKEN}` })).body);
    assert.equal(b.auth, null, 'a bearer token is taken off too');
    const u = await upgrade(port, '/stable-x', { 'x-kriya-tool-token': TOKEN });
    assert.equal(u.status, 101);
    assert.equal(u.headers['x-seen'], '-');
    const echoed = await new Promise<string>((resolve) => {
      u.socket!.once('data', (d) => resolve(String(d)));
      u.socket!.write('ping');
    });
    assert.equal(echoed, 'ping');
    u.socket!.destroy();
  });

  test('without KRIYA_TOOL_TOKEN (standalone): code-server on 127.0.0.1:$PORT as before', async () => {
    const port = await run({});
    const seen = JSON.parse((await request(port, '/')).body);
    assert.equal(seen.args[seen.args.indexOf('--bind-addr') + 1], `127.0.0.1:${port}`);
  });

  test('start.sh hands over to start.mjs when the server sets the token', () => {
    const sh = fs.readFileSync(path.join(REPO, 'tools', 'vscode', 'start.sh'), 'utf8');
    assert.match(sh, /KRIYA_TOOL_TOKEN[^\n]*exec node[^\n]*start\.mjs/);
  });
});

// ---------------------------------------------------------------- S11: Chromium's sandbox

describe('S11 Chromium keeps its sandbox natively', () => {
  const noFs = { exists: () => false, readText: () => null, stat: () => null };
  const restricted = { exists: () => false, readText: (f: string) => (f.endsWith('apparmor_restrict_unprivileged_userns') ? '1' : null), stat: () => null };
  const setuidHelper = { ...restricted, stat: (f: string) => (f === '/opt/chrome/chrome-sandbox' ? { uid: 0, mode: 0o104755 } : null) };

  for (const [name, decide] of [['web-browser (lib/engine.mjs)', engine.chromiumSandbox], ['web-devtools (lib/policy.mjs)', policy.chromiumSandbox]] as const) {
    test(`${name}: native → sandbox; container, root, asked for → --no-sandbox`, () => {
      const d = (o: Record<string, unknown>) => decide({ uid: 1000, probe: noFs, ...o }).noSandbox;
      for (const platform of ['darwin', 'win32', 'linux']) assert.equal(d({ env: { KRIYA_RUNTIME: 'native' }, platform }), false, platform);
      assert.equal(d({ env: { KRIYA_ONE_CONTAINER: '1' }, platform: 'linux' }), true);
      assert.equal(d({ env: { KRIYA_RUNTIME: 'native', KRIYA_ONE_CONTAINER: '1' }, platform: 'linux' }), false, 'native wins over a stray container flag');
      assert.equal(d({ env: {}, platform: 'linux', probe: { ...noFs, exists: (f: string) => f === '/.dockerenv' } }), true, '/.dockerenv');
      assert.equal(d({ env: {}, platform: 'linux', probe: { ...noFs, exists: (f: string) => f === '/run/.containerenv' } }), true, 'podman');
      assert.equal(d({ env: { KRIYA_RUNTIME: 'native' }, platform: 'linux', uid: 0 }), true, 'root on Linux');
      assert.equal(d({ env: { KRIYA_RUNTIME: 'native', KRIYA_CHROMIUM_NO_SANDBOX: '1' }, platform: 'darwin' }), true, 'asked for');
      assert.equal(d({ env: { KRIYA_ONE_CONTAINER: '1', KRIYA_CHROMIUM_NO_SANDBOX: '0' }, platform: 'linux' }), false, 'forced on');
      // A Linux kernel without unprivileged user namespaces: only with a setuid chrome-sandbox helper.
      assert.equal(d({ env: { KRIYA_RUNTIME: 'native' }, platform: 'linux', probe: restricted, exe: '/opt/chrome/chrome' }), true);
      assert.equal(d({ env: { KRIYA_RUNTIME: 'native' }, platform: 'linux', probe: setuidHelper, exe: '/opt/chrome/chrome' }), false);
      assert.equal(d({ env: { KRIYA_RUNTIME: 'native' }, platform: 'darwin', probe: restricted }), false, 'the userns check is Linux only');
    });
  }

  test('launchArgs / serverArgs: --no-sandbox only when decided', () => {
    const base = { profile: '/tmp/p', userAgent: 'UA' };
    assert.ok(!engine.launchArgs({ ...base, noSandbox: false }).includes('--no-sandbox'));
    assert.ok(engine.launchArgs({ ...base, noSandbox: true }).includes('--no-sandbox'));
    for (const a of [engine.launchArgs({ ...base, noSandbox: false }), engine.launchArgs({ ...base, noSandbox: true })]) assert.ok(a.includes('--remote-debugging-pipe'));
    const sa = { entry: '/x/cdm.js', exe: '/usr/local/bin/chromium', workspace: '/w' };
    assert.ok(!policy.serverArgs({ ...sa, noSandbox: false }).includes('--chromeArg=--no-sandbox'));
    assert.ok(policy.serverArgs({ ...sa, noSandbox: true }).includes('--chromeArg=--no-sandbox'));
    // The default follows this process's environment (the decision above).
    assert.equal(engine.launchArgs(base).includes('--no-sandbox'), engine.chromiumSandbox({}).noSandbox);
    assert.equal(policy.serverArgs(sa).includes('--chromeArg=--no-sandbox'), policy.chromiumSandbox({ exe: sa.exe }).noSandbox);
  });

  test('no --no-sandbox left hard-coded where the tools launch the live or test browser', () => {
    for (const f of ['tools/web-browser/lib/engine.mjs', 'tools/web-browser/lib/browserd.mjs', 'tools/web-devtools/lib/policy.mjs', 'tools/web-devtools/lib/devtoolsd.mjs']) {
      const src = fs.readFileSync(path.join(REPO, f), 'utf8');
      assert.ok(!/^\s*'--(chromeArg=--)?no-sandbox',/m.test(src), f);
    }
  });
});
