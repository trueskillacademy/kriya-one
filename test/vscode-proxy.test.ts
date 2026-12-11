import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// VS Code's way in (server/vscode.ts, T-VSC): only through this server, only for a signed-in panel. The real server
// with a stand-in code-server (a tiny HTTP + WebSocket server that, like code-server, refuses a WebSocket whose Origin
// isn't its Host, and reports what it was started with): without the panel's sign-in nothing reaches it, on neither
// port, over HTTP or WebSocket; with it, the panel mints a canvas token and the page loads and connects through the
// canvas origin, never with the sign-in cookie. The extension's channel answers this server's key only, and a code_open
// travels to the window with that folder and back.

const REPO = path.resolve(import.meta.dirname, '..');
const HOME = tmpDir('upa-vsproxy-');
const SHARED = tmpDir('upa-vsproxy-shared-');
const CS = tmpDir('upa-vsproxy-cs-');
const PORT = await freePort(2);
const ports = agentPorts(PORT);
const PANEL = `http://127.0.0.1:${PORT}`;
const CANVAS = `http://127.0.0.1:${ports.UPA_CANVAS_PORT}`;
const TOKEN = 'vsproxy-master-token';
const PASSWORD = 'correct horse';

// The stand-in code-server: `node <dir> --bind-addr 127.0.0.1:<port> …` (tools/vscode/start.sh runs it like that).
fs.mkdirSync(path.join(CS, 'out', 'node'), { recursive: true });
fs.writeFileSync(path.join(CS, 'package.json'), JSON.stringify({ name: 'code-server', version: '4.146.0', main: 'out/node/entry.js' }));
fs.writeFileSync(
  path.join(CS, 'out', 'node', 'entry.js'),
  `const http = require('http'), crypto = require('crypto');
const args = process.argv.slice(2), sockp = args.includes('--socket') ? args[args.indexOf('--socket') + 1] : null, bind = sockp ? '127.0.0.1:0' : args[args.indexOf('--bind-addr') + 1], [host, port] = bind.split(':');
const s = http.createServer((q, r) => {
  r.setHeader('content-type', 'application/json');
  if (q.url === '/__env') return r.end(JSON.stringify({ args, key: process.env.KRIYA_VSCODE_KEY || null, api: process.env.KRIYA_VSCODE_API || null, gallery: process.env.EXTENSIONS_GALLERY || null }));
  r.end(JSON.stringify({ path: q.url, host: q.headers.host, cookie: q.headers.cookie || null }));
});
s.on('upgrade', (q, sock) => {
  if (!q.headers.origin || new URL(q.headers.origin).host !== q.headers.host) return sock.end('HTTP/1.1 403 Forbidden\\r\\ncontent-length: 0\\r\\n\\r\\n');
  const accept = crypto.createHash('sha1').update(q.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\nX-Path: ' + q.url + '\\r\\nX-Cookie: ' + (q.headers.cookie || '-') + '\\r\\n\\r\\n');
  sock.on('data', (d) => sock.write(d));
});
if (sockp) s.listen(sockp); else s.listen(Number(port), host);
`,
);

let server: ChildProcess;
let cookie = '';
let panelToken = '';

const get = (url: string, headers: Record<string, string> = {}) => fetch(url, { headers, redirect: 'manual' });

/** A raw WebSocket upgrade: the status, the headers and (on 101) the socket. */
function upgrade(base: string, p: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; socket: net.Socket | null }> {
  return new Promise((resolve, reject) => {
    const u = new URL(base);
    const r = http.request({ host: u.hostname, port: u.port, path: p, headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': crypto.randomBytes(16).toString('base64'), ...headers } });
    r.on('upgrade', (res, socket) => resolve({ status: res.statusCode ?? 0, headers: res.headers, socket }));
    r.on('response', (res) => (res.resume(), resolve({ status: res.statusCode ?? 0, headers: res.headers, socket: null })));
    r.on('error', reject);
    r.end();
  });
}

const echo = (s: net.Socket, text: string) =>
  new Promise<string>((resolve) => {
    s.once('data', (d) => resolve(String(d)));
    s.write(text);
  });

async function canvasToken(url: string) {
  const t = crypto.randomBytes(24).toString('base64url');
  const r = await fetch(`${PANEL}/api/canvas-origin/token`, { method: 'POST', headers: { cookie, 'x-upa-panel': panelToken, 'content-type': 'application/json' }, body: JSON.stringify({ url, token: t }) });
  assert.equal(r.status, 200, await r.clone().text());
  return t;
}

before(async () => {
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  fs.mkdirSync(path.join(SHARED, 'proj'), { recursive: true });
  fs.writeFileSync(path.join(SHARED, 'proj', 'main.js'), 'console.log(1)\n');
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...ports, UPA_NO_AGENTS: '1', UPA_PASSWORD: PASSWORD, UPA_TMUX_SOCKET: `upa-vsproxy-${PORT}`, UPA_TOOLS: 'vscode', UPA_SHARED_DIR: SHARED, UPA_FILE_ROOTS: SHARED, KRIYA_CODE_SERVER_DIR: CS, KRIYA_VSCODE_DATA: path.join(HOME, 'vscode-data'), UPA_VSCODE_WAIT_MS: '8000' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
});

after(() => {
  server?.kill();
  spawnSync('tmux', ['-L', `upa-vsproxy-${PORT}`, 'kill-server']);
});

describe('without the panel’s sign-in', () => {
  test('the panel port: VS Code’s app sends to sign in, its API answers 401', async () => {
    const r = await get(`${PANEL}/tools/vscode/app/?folder=%2Fshared`);
    assert.equal(r.status, 303);
    assert.match(r.headers.get('location') ?? '', /login/);
    for (const p of ['/api/vscode', `/api/vscode/folders?path=${encodeURIComponent(SHARED)}`]) assert.equal((await get(`${PANEL}${p}`)).status, 401, p);
    assert.equal((await fetch(`${PANEL}/api/vscode/open`, { method: 'POST', body: JSON.stringify({ folder: SHARED }) })).status, 401);
  });

  test('the canvas port: nothing without a canvas token, and a made-up token is refused, over HTTP and WebSocket', async () => {
    assert.equal((await get(`${CANVAS}/tools/vscode/app/`)).status, 404);
    const fake = crypto.randomBytes(24).toString('base64url');
    assert.equal((await get(`${CANVAS}/_c/${fake}/tools/vscode/app/`)).status, 401);
    assert.equal((await upgrade(CANVAS, `/_c/${fake}/tools/vscode/app/stable-x`)).status, 401);
    assert.equal((await upgrade(CANVAS, '/tools/vscode/app/stable-x')).status, 404);
    assert.equal((await upgrade(PANEL, '/tools/vscode/app/stable-x')).status, 404);
  });

  test('the extension’s channel answers this server’s key only', async () => {
    assert.equal((await get(`${PANEL}/api/vscode-ext/next?folder=%2F`)).status, 401);
    assert.equal((await get(`${PANEL}/api/vscode-ext/next?folder=%2F`, { 'x-kriya-vscode': 'guess' })).status, 401);
  });
});

describe('with it', () => {
  test('sign in, and the panel page’s token', async () => {
    const r = await fetch(`${PANEL}/login`, { method: 'POST', body: new URLSearchParams({ password: PASSWORD }), redirect: 'manual' });
    cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]!;
    assert.ok(cookie.includes('='));
    // (fetch drops Sec-Fetch-* headers it doesn't set itself: a plain request, as a browser's navigation sends them.)
    const page = await new Promise<string>((resolve, reject) =>
      http.get(`${PANEL}/`, { headers: { cookie, 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' } }, (res) => {
        let t = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (t += c));
        res.on('end', () => resolve(t));
      }).on('error', reject));
    panelToken = page.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
    assert.ok(panelToken);
  });

  test('the folder picker and Open (the panel only): places, sub-folders, nothing outside', async () => {
    const st = (await (await get(`${PANEL}/api/vscode`, { cookie })).json()) as any;
    assert.equal(st.available, true);
    assert.equal(st.version, '4.146.0');
    assert.ok(st.places.some((p: any) => p.path === fs.realpathSync(SHARED)));
    const l = (await (await get(`${PANEL}/api/vscode/folders?path=${encodeURIComponent(SHARED)}`, { cookie })).json()) as any;
    assert.deepEqual(l.dirs.map((d: any) => d.name), ['proj']);
    assert.equal((await get(`${PANEL}/api/vscode/folders?path=${encodeURIComponent(path.join(HOME, 'state'))}`, { cookie })).status, 403);
    assert.equal((await get(`${PANEL}/api/vscode/folders?path=%2Fetc`, { cookie })).status, 403);
    const o = await fetch(`${PANEL}/api/vscode/open`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ folder: path.join(SHARED, 'proj') }) });
    assert.equal(o.status, 200);
    const canvas = (await (await get(`${PANEL}/api/state`, { cookie })).json()) as any;
    const item = canvas.canvas.items.find((i: any) => i.tool === 'vscode');
    assert.equal(item.url, `/tools/vscode/app/?folder=${encodeURIComponent(fs.realpathSync(path.join(SHARED, 'proj')))}&item=${item.id}`);
    assert.equal(canvas.canvas.focus, item.id);
  });

  test('a canvas token for VS Code: started on demand on loopback, HTTP and WebSocket through the canvas origin, Host kept, no sign-in cookie', async () => {
    const t = await canvasToken('/tools/vscode/app/?folder=%2Fshared');
    const r = await get(`${CANVAS}/_c/${t}/tools/vscode/app/?folder=%2Fshared`, { cookie: `${cookie}; other=1` });
    assert.equal(r.status, 200);
    const j = (await r.json()) as any;
    assert.equal(j.path, '/?folder=%2Fshared', 'the prefix is the proxy’s');
    assert.equal(j.host, `127.0.0.1:${ports.UPA_CANVAS_PORT}`, 'the Host as the browser sent it');
    assert.equal(j.cookie, 'other=1', 'the sign-in cookie never reaches code-server');
    assert.match(r.headers.get('content-security-policy') ?? '', /connect-src 'self' data: blob: https:\/\/open-vsx\.org/);
    const env = (await (await get(`${CANVAS}/_c/${t}/tools/vscode/app/__env`)).json()) as any;
    // S10: code-server listens on a private unix socket behind start.mjs's token-checking proxy (no TCP --bind-addr).
    assert.ok(env.args.includes('--socket') && !env.args.includes('--bind-addr'));
    for (const f of ['--auth', '--disable-telemetry', '--disable-update-check', '--disable-proxy']) assert.ok(env.args.includes(f), f);
    assert.equal(env.args[env.args.indexOf('--auth') + 1], 'none');
    assert.match(env.gallery, /open-vsx\.org/);
    assert.doesNotMatch(env.gallery, /marketplace\.visualstudio/);
    assert.ok(env.key && !env.args.some((a: string) => a.includes(env.key)), 'the key in its environment, never on its command line');
    const ws = await upgrade(CANVAS, `/_c/${t}/tools/vscode/app/stable-abc?reconnectionToken=1&skipWebSocketFrames=false`, { origin: CANVAS, cookie });
    assert.equal(ws.status, 101);
    assert.equal(ws.headers['x-path'], '/stable-abc?reconnectionToken=1&skipWebSocketFrames=false');
    assert.equal(ws.headers['x-cookie'], '-');
    assert.equal(await echo(ws.socket!, 'ping'), 'ping');
    ws.socket!.destroy();
    // Another origin's page can't use it (code-server's own Origin check, which the kept Host makes work).
    assert.equal((await upgrade(CANVAS, `/_c/${t}/tools/vscode/app/stable-abc`, { origin: 'http://evil.example' })).status, 403);
  });

  test('a canvas token for anything else (a canvas page, another tool) can’t reach VS Code', async () => {
    const page = await (await fetch(`${PANEL}/api/agent/canvas_show`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ title: 'p', html: '<p>x</p>' }) })).json() as any;
    const t = await canvasToken(`/canvas/${page.item_id}/v1/`);
    assert.equal((await get(`${CANVAS}/_c/${t}/tools/vscode/app/`)).status, 403);
    assert.equal((await upgrade(CANVAS, `/_c/${t}/tools/vscode/app/stable-abc`, { origin: CANVAS })).status, 403);
  });

  test('code_open travels to the window with that folder and back (the extension’s protocol)', async () => {
    const t = await canvasToken('/tools/vscode/app/');
    const { key } = (await (await get(`${CANVAS}/_c/${t}/tools/vscode/app/__env`)).json()) as any;
    const folder = fs.realpathSync(path.join(SHARED, 'proj'));
    const verb = fetch(`${PANEL}/api/agent/code_open`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ file: path.join(SHARED, 'proj', 'main.js'), line: 1 }) }).then((r) => r.json());
    // A window on another folder gets nothing; the one on this folder gets it.
    const other = (await (await get(`${PANEL}/api/vscode-ext/next?folder=%2Ftmp&wait=500`, { 'x-kriya-vscode': key })).json()) as any;
    assert.deepEqual(other.commands, []);
    const mine = (await (await get(`${PANEL}/api/vscode-ext/next?folder=${encodeURIComponent(folder)}`, { 'x-kriya-vscode': key })).json()) as any;
    assert.equal(mine.commands.length, 1);
    assert.equal(mine.commands[0].type, 'open');
    assert.equal(mine.commands[0].file, path.join(folder, 'main.js'));
    const done = await fetch(`${PANEL}/api/vscode-ext/done`, { method: 'POST', headers: { 'x-kriya-vscode': key, 'content-type': 'application/json' }, body: JSON.stringify({ id: mine.commands[0].id, ok: true, opened: 'main.js', line: 1 }) });
    assert.equal(done.status, 200);
    const r = (await verb) as any;
    assert.equal(r.delivery, 'done');
    assert.equal(r.note, 'done in VS Code');
  });

  test('code_diff on a folder without git says plainly there is no diff', async () => {
    const r = await fetch(`${PANEL}/api/agent/code_diff`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ folder: path.join(SHARED, 'proj') }) });
    assert.equal(r.status, 409);
    assert.match(((await r.json()) as any).error, /not a git repository and has no earlier snapshot/);
  });
});
