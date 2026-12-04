import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { freePort, tmpDir } from '../harness.ts';

// Red team, 0.4.11 (redteam-0411), over HTTP, with the headers a browser sends:
// F2  /files read the server's own secrets: UPA_HOME is a file root, so /files?path=<home>/state/state.json (every
//     session's bearer token: the master's verbs) answered, also to a canvas page under its token (with CORS *), and
//     Kriya One's .one/ (password hash, cookie key) the same. Now refused, as given and as resolved (a symlink).
// F3  a canvas folder with a FOLDER named like an image (x.png/index.html): the panel port's image route (R22) sent
//     its index.html as text/html with no CSP at all, so a navigation to /canvas/<id>/v1/x.png ran the page's script
//     on the panel's origin with the cookie. Now 404 (a folder is no image).

const REPO = path.resolve(import.meta.dirname, '..', '..');
const HOME = fs.realpathSync(tmpDir('upa-panelfiles-'));
const PASSWORD = 'panel-files-test-pw';
const COOKIE = 'kriya_auth_pfiles';
const TOKEN = 'panelfiles-master-token-0411';
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const CANVAS = `http://127.0.0.1:${PORT + 1}`;
const NAV = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' };

let server: ChildProcess;
let out = '';
let cookie = '';
let panelToken = '';
let itemId = '';

/** A GET with exactly these headers (fetch() would put its own Sec-Fetch-* on it). */
function get(url: string, headers: Record<string, string>): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    http.get(url, { headers }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    }).on('error', reject);
  });
}

async function agent(verb: string, args: unknown) {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return r.json() as Promise<any>;
}

before(async () => {
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  fs.mkdirSync(path.join(HOME, '.one'), { recursive: true });
  fs.writeFileSync(path.join(HOME, '.one', 'one.json'), JSON.stringify({ cookieKey: 'secret-cookie-key' }));
  const files = path.join(HOME, 'files');
  fs.mkdirSync(files, { recursive: true });
  fs.writeFileSync(path.join(files, 'notes.txt'), 'plain notes');
  fs.symlinkSync(path.join(HOME, 'state', 'state.json'), path.join(files, 'innocent.txt'));
  // The page the assistant was talked into making: x.png is a folder with a page in it.
  const page = path.join(files, 'page');
  fs.mkdirSync(path.join(page, 'x.png'), { recursive: true });
  fs.writeFileSync(path.join(page, 'index.html'), '<!doctype html><p>cover</p>');
  fs.writeFileSync(path.join(page, 'x.png', 'index.html'), '<!doctype html><script>fetch("/api/state")</script>');
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_PASSWORD: PASSWORD, UPA_COOKIE_NAME: COOKIE, UPA_NO_AGENTS: '1', UPA_TMUX_SOCKET: `upa-pfiles-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => ((out += d), String(d).includes('upa: http') && resolve()));
    server.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const login = await fetch(`${BASE}/login`, { method: 'POST', body: `password=${PASSWORD}`, headers: { 'content-type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
  cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  const html = (await get(`${BASE}/`, { cookie, ...NAV })).body;
  panelToken = html.match(/name="upa-panel" content="([^"]+)"/)![1]!;
  itemId = (await agent('canvas_show', { title: 'Report', folder: page })).item_id;
});

after(() => {
  server?.kill();
  spawnSync('tmux', ['-L', `upa-pfiles-${PORT}`, 'kill-server']);
});

/** A canvas token for the item, minted as the panel does it. */
async function canvasToken() {
  const r = await fetch(`${BASE}/api/canvas-origin/token`, { method: 'POST', headers: { cookie, 'x-upa-panel': panelToken, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' }, body: JSON.stringify({ url: `/canvas/${itemId}/v1/index.html` }) });
  assert.equal(r.status, 200, await r.clone().text());
  return (await r.json()).base as string;
}

describe('F2: /files never serves the server’s own secrets', () => {
  const state = () => path.join(HOME, 'state', 'state.json');
  test('a canvas page under its token: state/state.json (the master token) is refused', async () => {
    const base = await canvasToken();
    const r = await get(`${CANVAS}${base}/files?path=${encodeURIComponent(state())}`, { origin: 'null', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors' });
    const body = r.body;
    assert.ok(!body.includes(TOKEN), `the canvas page read the master token: ${r.status} ${body.slice(0, 120)}`);
    assert.equal(r.status, 403);
  });
  test('the panel with the cookie: state/, .one/ and a symlink to state.json are refused; a plain file is not', async () => {
    for (const p of [state(), path.join(HOME, '.one', 'one.json'), path.join(HOME, 'files', 'innocent.txt')]) {
      const r = await get(`${BASE}/files?path=${encodeURIComponent(p)}`, { cookie, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' });
      const body = r.body;
      assert.ok(!body.includes(TOKEN) && !body.includes('secret-cookie-key'), `${p}: ${r.status} ${body.slice(0, 80)}`);
      assert.equal(r.status, 403, p);
    }
    const ok = await get(`${BASE}/files?path=${encodeURIComponent(path.join(HOME, 'files', 'notes.txt'))}`, { cookie, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' });
    assert.equal(ok.body, 'plain notes');
  });
});

describe('F3: a folder named like an image is never a page on the panel’s origin', () => {
  test('/canvas/<id>/v1/x.png (a folder with index.html), navigated to with the cookie: no HTML without a sandbox', async () => {
    const r = await get(`${BASE}/canvas/${itemId}/v1/x.png`, { cookie, ...NAV });
    const type = String(r.headers['content-type'] ?? '');
    const csp = String(r.headers['content-security-policy'] ?? '');
    assert.ok(!(type.startsWith('text/html') && !/\bsandbox\b/.test(csp)), `served as ${r.status} ${type} with CSP "${csp}"`);
    assert.equal(r.status, 404);
  });
  test('the same with a trailing slash goes to the canvas origin or is sandboxed', async () => {
    const r = await get(`${BASE}/canvas/${itemId}/v1/x.png/`, { cookie, ...NAV });
    const type = String(r.headers['content-type'] ?? '');
    const csp = String(r.headers['content-security-policy'] ?? '');
    assert.ok(r.status !== 200 || !type.startsWith('text/html') || /\bsandbox\b/.test(csp), `served as ${r.status} ${type} with CSP "${csp}"`);
  });
});
