import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { chooseClassic } from './welcome.ts';

// VS Code on the canvas behind a TLS-terminating front, as the founder reaches the panel (fix/0411-vscode-blank): the
// panel at https://<host>:F and the canvas origin at https://<host>:F+1 (offset 1, as tailscale serve maps 18814/18914
// onto 8814/8914), each an https proxy to the plain-http port that passes the Host header, adds X-Forwarded-For/-Host/
// -Proto as tailscale serve does, and forwards WebSocket upgrades. The assistant's code_open puts VS Code on the
// canvas; the workbench must render with the folder's files, its WebSocket must open, and nothing may be blocked
// (mixed content, CSP, a refused upgrade). Screenshots to $SCREENSHOT_DIR when set.
// Needs Chromium, openssl and a code-server release (KRIYA_TEST_CODE_SERVER, see vscode-browser.test.ts).

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const CS = process.env.KRIYA_TEST_CODE_SERVER ?? '';
const hasOpenssl = spawnSync('openssl', ['version']).status === 0;
const skip = !CHROME ? 'needs Chromium (CHROMIUM_PATH)' : !hasOpenssl ? 'needs openssl' : !CS || !fs.existsSync(path.join(CS, 'out', 'node', 'entry.js')) ? 'needs a code-server release (KRIYA_TEST_CODE_SERVER)' : false;
const ROOT = tmpDir('kriya-vscode-https-');
const HOME = path.join(ROOT, 'agent');
const SHARED = path.join(ROOT, 'shared');
const PROJ = path.join(SHARED, 'music-player');
const PORT = await freePort(2);
const FRONT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
// A real host name, not localhost (a secure context anyway): the browser resolves it to 127.0.0.1 (--host-resolver-rules).
const HOSTNAME = 'spark.kriya-test.example';
const FBASE = `https://${HOSTNAME}:${FRONT}`;
const SOCKET = `upa-vscode-https-${PORT}`;
const MASTER = 'vscode-https-master-token';
const SHOTS = process.env.SCREENSHOT_DIR ?? '';

let server: ChildProcess;
let out = '';
let browser: Browser;
let cookie = '';
const fronts: https.Server[] = [];
let tls: { key: Buffer; cert: Buffer };
let canvasFront: https.Server | null = null;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${MASTER}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return { status: r.status, body: (await r.json()) as any };
};

/** An https front for the plain-http `target` port, as tailscale serve is: Host kept, X-Forwarded-*, upgrades passed. */
function front(listen: number, target: number, tls: { key: Buffer; cert: Buffer }) {
  const fwd = (req: http.IncomingMessage) => ({
    ...req.headers,
    'x-forwarded-for': '100.64.0.1',
    'x-forwarded-host': String(req.headers.host ?? ''),
    'x-forwarded-proto': 'https',
  });
  const s = https.createServer(tls, (req, res) => {
    const up = http.request({ host: '127.0.0.1', port: target, method: req.method, path: req.url, headers: fwd(req) }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.rawHeaders as unknown as http.OutgoingHttpHeaders);
      r.pipe(res);
    });
    up.on('error', () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
    req.pipe(up);
  });
  s.on('upgrade', (req, sock, head) => {
    const up = net.connect(target, '127.0.0.1', () => {
      let h = `${req.method} ${req.url} HTTP/1.1\r\n`;
      for (const [k, v] of Object.entries(fwd(req))) for (const x of [v].flat()) if (x !== undefined) h += `${k}: ${x}\r\n`;
      up.write(`${h}\r\n`);
      if (head.length) up.write(head);
      up.pipe(sock).pipe(up);
    });
    const end = () => (up.destroy(), sock.destroy());
    up.on('error', end);
    sock.on('error', end);
  });
  fronts.push(s);
  return new Promise<https.Server>((r) => s.listen(listen, '127.0.0.1', () => r(s)));
}

before(async () => {
  if (skip) return;
  const ext = path.join(CS, 'lib', 'vscode', 'extensions', 'kriya-control');
  fs.rmSync(ext, { recursive: true, force: true });
  fs.cpSync(path.join(REPO, 'tools', 'vscode', 'kriya-control'), ext, { recursive: true });
  fs.mkdirSync(path.join(PROJ, 'src'), { recursive: true });
  fs.writeFileSync(path.join(PROJ, 'README.md'), '# Music player\n');
  fs.writeFileSync(path.join(PROJ, 'src', 'player.js'), 'export const play = () => {};\n');
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER, configHash: null, turn: null } } }));
  fs.writeFileSync(path.join(HOME, 'state', 'chat.jsonl'), JSON.stringify({ id: 'm-seed', ts: new Date().toISOString(), role: 'assistant', text: 'Ready.' }) + '\n');
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && !k.startsWith('LP_') && k !== 'KRIYA_DATA'));
  Object.assign(env, {
    KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'vscode', UPA_TMUX_SOCKET: SOCKET,
    UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_SHARED_DIR: SHARED, UPA_FILE_ROOTS: SHARED, KRIYA_HOST_DIST: path.join(ROOT, 'dist'),
    KRIYA_CODE_SERVER_DIR: CS, KRIYA_VSCODE_DATA: path.join(ROOT, 'vscode-data'), HOME: path.join(ROOT, 'home'), UPA_VSCODE_WAIT_MS: '45000',
  });
  fs.mkdirSync(env.HOME!, { recursive: true });
  chooseClassic(HOME); // / is Classic, whose canvas this looks at
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => {
      out += d;
      if (String(d).includes('upa: http')) resolve();
    });
    server.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([A-Z0-9-]+)/)?.[1] ?? '';
  const html = await new Promise<string>((resolve, reject) =>
    http.get(`${BASE}/setup`, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' } }, (res) => {
      let t = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (t += c));
      res.on('end', () => resolve(t));
    }).on('error', reject));
  const panelToken = html.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const api = async (p: string, body: unknown) => {
    const r = await fetch(BASE + p, { method: 'POST', headers: { cookie, 'x-upa-panel': panelToken, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, set: r.headers.get('set-cookie'), body: await r.json().catch(() => null) };
  };
  const r = await api('/api/one/setup/password', { code, password: 'kriya vscode https password' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  cookie = r.set!.split(';')[0]!;
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);
  // A self-signed certificate for the fronts (the browser is told to accept it).
  const key = path.join(ROOT, 'key.pem');
  const crt = path.join(ROOT, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', `/CN=${HOSTNAME}`, '-addext', `subjectAltName=DNS:${HOSTNAME}`, '-keyout', key, '-out', crt], { stdio: 'ignore' });
  tls = { key: fs.readFileSync(key), cert: fs.readFileSync(crt) };
  await front(FRONT, PORT, tls); // the panel's; the canvas origin's front comes and goes with the tests
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--ignore-certificate-errors', `--host-resolver-rules=MAP ${HOSTNAME} 127.0.0.1`] });
});

after(async () => {
  await browser?.close().catch(() => {});
  for (const s of fronts) s.close(), s.closeAllConnections();
  if (server) await new Promise<void>((r) => (server.once('exit', () => r()), server.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});

const canvasUp = async () => void (canvasFront ??= await front(FRONT + 1, PORT + 1, tls));
const canvasDown = () => {
  canvasFront?.close();
  canvasFront?.closeAllConnections();
  canvasFront = null;
};

/** The panel over https, with what the browser reports: console errors, failed requests, WebSockets. */
async function panel(name: string) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ignoreHTTPSErrors: true });
  const [k, v] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
  await ctx.addCookies([{ name: k, value: v, url: FBASE }, { name: k, value: v, url: `https://${HOSTNAME}:${FRONT + 1}` }]);
  const problems: string[] = [];
  const sockets: string[] = [];
  const page: Page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error' || /Mixed Content|Content Security Policy/i.test(m.text())) problems.push(`console ${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('requestfailed', (r) => problems.push(`failed ${r.url()}: ${r.failure()?.errorText}`));
  page.on('websocket', (ws) => {
    sockets.push(ws.url());
    ws.on('socketerror', (e) => problems.push(`websocket ${ws.url()}: ${e}`));
  });
  await page.goto(FBASE);
  await page.waitForSelector('#btn-more');
  await page.evaluate(() => localStorage.setItem('upa.clicker.seen', '1'));
  const done = async (ok: boolean) => {
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
    if (!ok || process.env.KRIYA_TEST_VERBOSE) console.error(`[${name}] frame ${await page.locator('iframe.frame').getAttribute('src').catch(() => '?')}\n${problems.join('\n')}`);
    await ctx.close();
  };
  return { page, problems, sockets, done };
}

/** code_open, then VS Code's workbench with the folder's files, on the https canvas origin, its wss:// connection up. */
async function expectVsCode(p: Awaited<ReturnType<typeof panel>>) {
  const o = await agent('code_open', { folder: PROJ });
  assert.equal(o.status, 200, JSON.stringify(o.body));
  const f = p.page.frameLocator('iframe.frame');
  let ok = false;
  try {
    await p.page.waitForSelector(`iframe.frame[src^="https://${HOSTNAME}:${FRONT + 1}/_c/"][src*="/tools/vscode/app/"]`, { timeout: 30_000 });
    await f.locator('.monaco-workbench').waitFor({ timeout: 90_000 });
    await f.locator('.explorer-folders-view .monaco-list-row', { hasText: 'README.md' }).waitFor({ timeout: 60_000 });
    assert.ok(p.sockets.some((u) => u.startsWith(`wss://${HOSTNAME}:${FRONT + 1}/_c/`)), `VS Code's wss:// connection: ${p.sockets.join(' ')}`);
    assert.deepEqual(p.problems.filter((x) => /Mixed Content|Content Security Policy|websocket|sandboxed/i.test(x)), []);
    ok = true;
  } finally {
    await p.done(ok);
  }
}

describe('VS Code on the canvas through an https front (tailscale serve)', { skip }, () => {
  test('the canvas origin never answers (a forwarder for the panel port only): a page that says so, not a blank one', { timeout: 120_000 }, async () => {
    canvasDown();
    const p = await panel('vscode-https-no-canvas-origin');
    let ok = false;
    try {
      const o = await agent('code_open', { folder: PROJ });
      assert.equal(o.status, 200, JSON.stringify(o.body));
      await p.page.waitForSelector('iframe.frame[src*="/tools/vscode/app/"]', { timeout: 30_000 });
      const f = p.page.frameLocator('iframe.frame');
      await f.locator('#kriya-vscode-needs-canvas-origin').waitFor({ timeout: 30_000 });
      assert.match(await f.locator('#kriya-vscode-needs-canvas-origin').innerText(), /canvas origin: this panel’s port \+ 1|canvas origin: this panel's port \+ 1/);
      ok = true;
    } finally {
      await p.done(ok);
    }
  });

  test('the canvas origin answers only after the panel loaded (its first check failed): VS Code moves there and renders', { timeout: 240_000 }, async () => {
    canvasDown();
    const p = await panel('vscode-https-canvas-origin-late');
    await canvasUp();
    await expectVsCode(p);
  });

  test('the canvas origin answers (tailscale serve on both ports): the workbench renders, wss:// opens, nothing blocked', { timeout: 240_000 }, async () => {
    await canvasUp();
    await expectVsCode(await panel('vscode-https-front'));
  });
});
