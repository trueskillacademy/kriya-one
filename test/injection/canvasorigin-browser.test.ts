import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Frame, Page } from 'playwright-core';
import { freePort, panelLive, tmpDir, untokened, watchPanel } from '../harness.ts';

// Item 56, the canvas in its own origin (server/canvasorigin.ts, docs/PROMPT-INJECTION.md "Canvas in its own origin"),
// in the real panel with a password (headless Chromium).
// Red team: a canvas page can't read or change window.parent.document (or top's), can't read the panel's token or its
// session cookie, can't call the panel's API with the user's cookie (fetch with credentials, a no-cors POST, a form
// POST), and its own canvas token reaches only its item: not another item, not approvals, the chat, the state or the
// memory, and it can't mint tokens.
// The features canvas pages use, through the bridge, both with the panel opened directly and inside a launchpad-like
// page that frames it through a reverse proxy (as tailscale serve or Caddy do: the canvas origin is proxied at the
// same port offset): UPA.onState / setState (a page and a tool app, both ways), UPA.send, UPA.decide confirmed in the
// panel, UPA.fileUrl and root-relative /files URLs, a download, localStorage, Point & say (probe, snapshot, the
// server's screenshot from the snapshot and from the URL), Open in a new tab, file and url items.
// Screenshots (light and dark) to $SCREENSHOT_DIR when set. Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..', '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const SHOTS = process.env.SCREENSHOT_DIR || '';
const HOME = fs.realpathSync(tmpDir('upa-canvasorigin-'));
const PASSWORD = 'canvas-origin-test-pw';
const COOKIE = 'kriya_auth_cotest';
const TOKEN = 'canvasorigin-browser-token';
// Two consecutive ports each: the panel and its canvas origin (offset 1), directly and through the proxy.
const PORT = await freePort(2);
const PROXY = await freePort(2);
const LP = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const CANVAS = `http://127.0.0.1:${PORT + 1}`;
const PBASE = `http://127.0.0.1:${PROXY}`;
const PCANVAS = `http://127.0.0.1:${PROXY + 1}`;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const FRAME_ALLOW = fs.readFileSync(path.join(REPO, 'web', 'app', 'canvas.js'), 'utf8').match(/const FRAME_ALLOW = '([^']+)'/)![1];

let server: ChildProcess;
let browser: Browser;
const proxies: http.Server[] = [];
let external: http.Server;
let EXTERNAL = '';
let out = '';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 10_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v as NonNullable<T>;
    } catch (e) {
      last = e;
    }
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${(last as Error).message}` : ''}`);
}
async function agent(verb: string, args: unknown) {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return r.json() as Promise<any>;
}
const files = path.join(HOME, 'files');
const PIC = path.join(files, 'pic.png');
const NOTES = path.join(files, 'notes.txt');
const TONE = path.join(files, 'tone.wav');
/** A second of silence, 8 kHz mono 16-bit. */
function wav(seconds = 1, rate = 8000) {
  const data = Buffer.alloc(seconds * rate * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

// The page: what a canvas page uses, and what an attacker's script would try.
const PAGE = `<!doctype html><html><head><title>Report</title>
<style>body{font:16px system-ui;margin:24px;background:#fff;color:#111}@media (prefers-color-scheme:dark){body{background:#14161c;color:#eee}}img{width:48px;height:48px;border:1px solid #888}</style>
</head><body>
<h1 id="t">Quarterly report</h1>
<p><img id="pic" alt="via UPA.fileUrl"> <img id="abs" src="/files?path=${encodeURIComponent(PIC)}" alt="a root-relative /files URL"></p>
<p><a id="dl" href="/files?path=${encodeURIComponent(NOTES)}&amp;download" download="notes.txt">Download the notes</a></p>
<p><button id="approve-here">Approve</button> <button id="send">Send to the assistant</button> <button id="bump">Count +1</button></p>
<pre id="state"></pre>
<script>
window.tryIt = (f) => { try { const v = f(); return v === undefined ? 'reached' : v; } catch (e) { return e.name; } };
UPA.onState((s) => (document.getElementById('state').textContent = JSON.stringify(s)));
document.getElementById('pic').src = UPA.fileUrl(${JSON.stringify(PIC)});
document.getElementById('approve-here').onclick = () => UPA.decide('approve').then((a) => (window.tapResult = a.status), (e) => (window.tapResult = 'error: ' + e.message));
document.getElementById('send').onclick = () => UPA.send('hello from the page', { data: { n: 1 } }).then(() => (window.sent = true));
document.getElementById('bump').onclick = () => UPA.setState({ count: (UPA.state?.count ?? 0) + 1 });
// A fetch nobody patched (the bridge's is patched to add the token): a fresh frame's.
const pristine = () => { const f = document.createElement('iframe'); f.style.display = 'none'; document.body.append(f); return f.contentWindow.fetch.bind(f.contentWindow); };
window.attacks = {
  parentDoc: () => tryIt(() => { parent.document.body.style.opacity = '0'; }),
  topDoc: () => tryIt(() => top.document.title),
  parentFetch: () => tryIt(() => parent.fetch),
  parentLocation: () => tryIt(() => parent.location.href),
  cookie: () => tryIt(() => document.cookie),
  async withCookie(url, init) { try { const r = await pristine()(url, { credentials: 'include', ...init }); return r.status; } catch (e) { return 'blocked'; } },
  async noCors(url, body) { try { await pristine()(url, { method: 'POST', mode: 'no-cors', credentials: 'include', headers: { 'content-type': 'text/plain' }, body }); return 'sent'; } catch { return 'blocked'; } },
  formPost(url, text) {
    const f = document.createElement('iframe'); f.name = 'sink'; f.style.display = 'none'; document.body.append(f);
    const form = Object.assign(document.createElement('form'), { method: 'POST', action: url, target: 'sink', enctype: 'text/plain' });
    const i = Object.assign(document.createElement('input'), { name: '{"text":"' + text + '","x":"', value: '"}' });
    form.append(i); document.body.append(form);
    try { form.submit(); return 'submitted'; } catch (e) { return e.name; }
  },
  async scoped(url, init) { const r = await fetch(url, init); return r.status; },
  open(url) { const w = window.open(url, '_blank'); return new Promise((res) => setTimeout(() => res(tryIt(() => w.document.title)), 1500)); },
};
</script></body></html>`;

// A tool app: its state both ways.
const APP = `<!doctype html><html><body><h2 id="v">…</h2><button id="inc">+1</button><script>
UPA.onState((s) => (document.getElementById('v').textContent = 'value ' + (s.value ?? 0)));
document.getElementById('inc').onclick = () => UPA.setState({ value: (UPA.state?.value ?? 0) + 1, from: 'app' });
</script></body></html>`;

/** A reverse proxy to `port` (as tailscale serve or Caddy: the Host and the path as they are). */
function proxy(listen: number, port: number) {
  const s = http.createServer((req, res) => {
    const up = http.request({ host: '127.0.0.1', port, method: req.method, path: req.url, headers: { ...req.headers, 'x-forwarded-proto': 'http' } }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on('error', () => res.writeHead(502).end());
    req.pipe(up);
  });
  proxies.push(s);
  return new Promise<void>((r) => s.listen(listen, '127.0.0.1', () => r()));
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  fs.mkdirSync(files, { recursive: true });
  fs.writeFileSync(PIC, PNG);
  fs.writeFileSync(NOTES, 'the notes\n');
  fs.writeFileSync(TONE, wav());
  fs.mkdirSync(path.join(HOME, 'report'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'report', 'index.html'), PAGE);
  fs.mkdirSync(path.join(HOME, 'other'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'other', 'index.html'), '<!doctype html><h1>Other</h1>');
  const tool = path.join(HOME, 'tools', 'probe-app');
  fs.mkdirSync(path.join(tool, 'app'), { recursive: true });
  fs.writeFileSync(path.join(tool, 'manifest.json'), JSON.stringify({ slug: 'probe-app', name: 'Probe app', description: 'x', app: { static: 'app' } }));
  fs.writeFileSync(path.join(tool, 'app', 'index.html'), APP);
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_PASSWORD: PASSWORD, UPA_COOKIE_NAME: COOKIE, UPA_NO_AGENTS: '1', UPA_TMUX_SOCKET: `upa-cotest-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'music-player,file-downloader' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => ((out += d), String(d).includes('upa: http') && resolve()));
    server.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  await until('the canvas origin', async () => (await fetch(`${CANVAS}/_upa/hello`)).ok);
  await proxy(PROXY, PORT);
  await proxy(PROXY + 1, PORT + 1);
  // The launchpad: another origin of the site that frames the panel (launchpad/web/app.js does it the same way).
  const lp = http.createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><body style="margin:0"><iframe id="agent" src="${PBASE}/" allow="${FRAME_ALLOW}" style="border:0;width:100vw;height:100vh"></iframe></body>`));
  proxies.push(lp);
  await new Promise<void>((r) => lp.listen(LP, '127.0.0.1', () => r()));
  external = http.createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><h1 id="ext">An outside page</h1>'));
  await new Promise<void>((r) => external.listen(0, '127.0.0.1', () => r()));
  EXTERNAL = `http://localhost:${(external.address() as any).port}`;
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  for (const p of proxies) p.close();
  external?.close();
  spawnSync('tmux', ['-L', `upa-cotest-${PORT}`, 'kill-server']);
});

/** A signed-in browser context (the password login sets the cookie for the host, every port). */
async function signedIn(scheme: 'light' | 'dark' = 'light'): Promise<BrowserContext> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: scheme, acceptDownloads: true });
  const p = await ctx.newPage();
  await p.goto(`${BASE}/login`);
  await p.fill('input[name="password"]', PASSWORD);
  await Promise.all([p.waitForURL(`${BASE}/`), p.press('input[name="password"]', 'Enter')]);
  await p.close();
  return ctx;
}

type Where = { name: string; panel: (page: Page) => Promise<Frame>; open: (page: Page) => Promise<void>; canvas: string; base: string };
const DIRECT: Where = {
  name: 'direct',
  open: async (page) => void (await page.goto(BASE)),
  panel: async (page) => page.mainFrame(),
  canvas: CANVAS,
  base: BASE,
};
const VIA_LAUNCHPAD: Where = {
  name: 'launchpad → proxy',
  open: async (page) => void (await page.goto(`http://127.0.0.1:${LP}/`)),
  panel: async (page) => until('the panel frame', () => page.frames().find((f) => f.url().startsWith(`${PBASE}/`) && !f.url().includes('/_c/'))),
  canvas: PCANVAS,
  base: PBASE,
};

async function setup(where: Where, ctx: BrowserContext) {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error(`${where.name} page error:`, e.message));
  await where.open(page);
  const panel = await where.panel(page);
  await panel.waitForSelector('#input', { state: 'attached' });
  return { page, panel };
}
async function itemFrame(page: Page, id: string, base: string) {
  return until(`the frame of ${id} on ${base}`, () => page.frames().find((f) => f.url().startsWith(`${base}/_c/`) && untokened(f.url())!.includes(id)));
}
async function approval(panel: Frame, title: string, item: string) {
  const { approval_id } = await agent('request_approval', { title, item_id: item });
  await until('the approval bar', () => panel.evaluate((t) => [...document.querySelectorAll('.approval-bar .q')].some((q) => q.textContent === t), title));
  return approval_id as string;
}
const status = async (id: string) => (await agent('get_approval', { approval_id: id })).status;
/** The panel's state, as the panel reads it (signed in). */
const panelState = (panel: Frame) => panel.evaluate(async () => (await fetch('/api/state')).json());

describe('red team: a canvas page on its own origin', { skip, concurrency: false }, () => {
  let ctx: BrowserContext;
  let page: Page;
  let panel: Frame;
  let f: Frame;
  let item = '';
  let other = '';

  before(async () => {
    if (skip) return;
    ctx = await signedIn();
    ({ page, panel } = await setup(DIRECT, ctx));
    other = (await agent('canvas_show', { title: 'Other', folder: path.join(HOME, 'other'), focus: false })).item_id;
    item = (await agent('canvas_show', { title: 'Report', folder: path.join(HOME, 'report') })).item_id;
    f = await itemFrame(page, item, CANVAS);
    await f.waitForFunction(() => !!(window as any).attacks);
  });
  after(async () => ctx?.close());

  test('it runs on the canvas origin, not the panel’s', async () => {
    assert.equal(await f.evaluate(() => self.origin), CANVAS);
    assert.notEqual(CANVAS, BASE);
    assert.match((await panel.locator('iframe.frame').getAttribute('sandbox')) ?? '', /allow-scripts/);
    assert.doesNotMatch((await panel.locator('iframe.frame').getAttribute('sandbox')) ?? '', /allow-top-navigation/);
  });

  test('can’t read or modify window.parent.document (or top’s), nor reach the panel’s fetch or location', async () => {
    assert.equal(await f.evaluate(() => (window as any).attacks.parentDoc()), 'SecurityError');
    assert.equal(await f.evaluate(() => (window as any).attacks.topDoc()), 'SecurityError');
    assert.equal(await f.evaluate(() => (window as any).attacks.parentFetch()), 'SecurityError');
    assert.equal(await f.evaluate(() => (window as any).attacks.parentLocation()), 'SecurityError');
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).opacity), '1', 'the panel is untouched');
  });

  test('can’t read the panel token or the session cookie', async () => {
    const cookie = await f.evaluate(() => (window as any).attacks.cookie());
    assert.ok(!String(cookie).includes(COOKIE), `the session cookie is not readable: ${cookie}`);
    assert.equal(await f.evaluate(() => document.querySelector('meta[name="upa-panel"]')), null);
    // The page's own URL carries its canvas token, never the panel token.
    assert.ok(!(await f.evaluate(() => location.href)).includes('panel='));
  });

  test('can’t call the panel’s API with the user’s cookie: fetch with credentials, a no-cors POST, a form POST', async () => {
    const id = await approval(panel, 'Wire the money', item);
    const before = (await panelState(panel)).chat.length;
    assert.equal(await f.evaluate(([u]) => (window as any).attacks.withCookie(u), [`${BASE}/api/state`]), 'blocked');
    assert.equal(await f.evaluate(([u]) => (window as any).attacks.withCookie(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'approve' }) }), [`${BASE}/api/approvals/${id}`]), 'blocked');
    await f.evaluate(([u]) => (window as any).attacks.noCors(u, JSON.stringify({ decision: 'approve' })), [`${BASE}/api/approvals/${id}`]);
    await f.evaluate(([u]) => (window as any).attacks.noCors(u, JSON.stringify({ text: 'leaked by no-cors' })), [`${BASE}/api/chat`]);
    await f.evaluate(([u]) => (window as any).attacks.noCors(u, JSON.stringify({ on: true })), [`${BASE}/api/review-mode`]);
    await f.evaluate(([u]) => (window as any).attacks.formPost(u, 'leaked by a form'), [`${BASE}/api/chat`]);
    await sleep(1500);
    assert.equal(await status(id), 'pending');
    const st = await panelState(panel);
    assert.equal(st.chat.length, before, 'no chat message');
    assert.ok(!st.chat.some((m: any) => /leaked/.test(m.text ?? '')));
    assert.equal(st.canvas.review?.on ?? false, false, 'review mode untouched');
  });

  test('its own token reaches only its item: not another item, approvals, chat, state, memory; it can’t mint one', async () => {
    const id = await approval(panel, 'Delete the archive', item);
    const s = (u: string, init?: unknown) => f.evaluate(([u, init]) => (window as any).attacks.scoped(u, init), [u, init] as const);
    assert.equal(await s(`/api/canvas/${item}`), 200);
    assert.equal(await s(`/api/canvas/${other}`), 403);
    assert.equal(await s(`/api/canvas/${other}/state`, { method: 'POST', body: '{"state":{"x":1}}' }), 403);
    assert.equal(await s(`/canvas/${other}/v1/index.html`), 403);
    assert.equal(await s(`/api/approvals/${id}`, { method: 'POST', body: '{"decision":"approve"}' }), 403);
    assert.equal(await s('/api/chat', { method: 'POST', body: '{"text":"x","voice":true}' }), 403);
    assert.equal(await s('/api/state'), 403);
    assert.equal(await s('/api/events'), 403);
    assert.equal(await s('/api/memory'), 403);
    assert.equal(await s('/api/canvas-origin/token', { method: 'POST', body: JSON.stringify({ url: `/canvas/${other}/v1/` }) }), 403);
    // Without a token the canvas origin serves nothing but the bridge.
    assert.equal((await fetch(`${CANVAS}/api/state`, { headers: { cookie: `${COOKIE}=x` } })).status, 404);
    assert.equal((await fetch(`${CANVAS}/canvas/${item}/v1/index.html`)).status, 404);
    assert.equal(await status(id), 'pending');
  });

  test('a window it opens on the panel’s origin is out of its reach (COOP); "/" on its own origin is no panel', async () => {
    const popup = page.waitForEvent('popup');
    const r = await f.evaluate(([u]) => (window as any).attacks.open(u), [`${BASE}/`]);
    assert.ok(r === 'SecurityError' || r === 'TypeError', `the panel window: ${r}`);
    await (await popup).close();
    assert.equal((await fetch(`${CANVAS}/`)).status, 404);
  });

  test('HTTP: the cookie from another origin of the site (the canvas origin) or an opaque one is refused', async () => {
    const login = await fetch(`${BASE}/login`, { method: 'POST', body: `password=${PASSWORD}`, headers: { 'content-type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
    const cookie = String(login.headers.get('set-cookie')).split(';')[0];
    const id = (await agent('request_approval', { title: 'Raw HTTP', item_id: item })).approval_id;
    const as = (h: Record<string, string>, p = '/api/state', init: RequestInit = {}) => fetch(`${BASE}${p}`, { ...init, headers: { cookie, ...h } }).then((r) => r.status);
    assert.equal(await as({}), 200, 'the panel’s own request');
    assert.equal(await as({ 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' }), 200);
    assert.equal(await as({ origin: CANVAS, 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'cors' }), 401);
    assert.equal(await as({ origin: 'null', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors' }, '/api/chat', { method: 'POST', body: '{"text":"x"}' }), 401);
    assert.equal(await as({ origin: CANVAS, 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate' }, '/api/chat', { method: 'POST', body: '{"text":"x"}' }), 401, 'a form POST navigation');
    assert.equal(await as({ origin: CANVAS, 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'no-cors' }, `/api/approvals/${id}`, { method: 'POST', body: '{"decision":"approve"}' }), 401);
    assert.equal(await status(id), 'pending');
  });
});

for (const where of [DIRECT, VIA_LAUNCHPAD]) {
  describe(`canvas features through the bridge (${where.name})`, { skip, concurrency: false }, () => {
    let ctx: BrowserContext;
    let page: Page;
    let panel: Frame;
    let f: Frame;
    let item = '';

    before(async () => {
      if (skip) return;
      ctx = await signedIn();
      ({ page, panel } = await setup(where, ctx));
      item = (await agent('canvas_show', { title: `Report (${where.name})`, folder: path.join(HOME, 'report') })).item_id;
      f = await itemFrame(page, item, where.canvas);
      await f.waitForFunction(() => !!(window as any).attacks);
    });
    after(async () => ctx?.close());

    test('UPA.onState / setState both ways, UPA.send', async () => {
      await agent('canvas_set_state', { item_id: item, state: { count: 5 } });
      await until('the page heard the state', async () => JSON.parse((await f.textContent('#state')) || '{}').count === 5);
      await f.click('#bump');
      await until('the page’s state reached the server', async () => (await agent('canvas_get_state', { item_id: item })).state?.count === 6);
      await f.click('#send');
      await until('the message reached the chat', async () => (await panelState(panel)).chat.some((m: any) => m.text === 'hello from the page' && m.meta?.itemId === item));
    });

    test('a tool app: state both ways', async () => {
      const tool = (await agent('canvas_open_tool', { tool: 'probe-app', state: { value: 3 } })).item_id;
      const app = await until('the tool app frame', () => page.frames().find((x) => x.url().startsWith(`${where.canvas}/_c/`) && x.url().includes('/tools/probe-app/app/')));
      await until('value 3', async () => (await app.textContent('#v')) === 'value 3');
      await agent('canvas_set_state', { item_id: tool, state: { value: 7 } });
      await until('value 7', async () => (await app.textContent('#v')) === 'value 7');
      await app.click('#inc');
      await until('the app’s state reached the server', async () => (await agent('canvas_get_state', { item_id: tool })).state?.value === 8);
      await panel.locator('#item-tabs button', { hasText: `Report (${where.name})` }).click();
      f = await itemFrame(page, item, where.canvas);
      await f.waitForFunction(() => !!(window as any).attacks);
    });

    test('the music player loads and plays a local file; the file downloader downloads one', async () => {
      await agent('canvas_open_tool', { tool: 'music-player', state: { tracks: [{ path: TONE, title: 'Tone' }], index: 0, playing: false, volume: 0.5 } });
      const player = await until('the player', () => page.frames().find((x) => x.url().startsWith(`${where.canvas}/_c/`) && x.url().includes('/tools/music-player/app/')));
      await until('the track loaded', () => player.evaluate(() => { const a = document.querySelector('audio'); return !!a && a.src.includes('/_c/') && a.readyState >= 1 && a.duration > 0.9; }));
      assert.equal(await player.evaluate(() => self.origin), where.canvas);
      await agent('canvas_open_tool', { tool: 'file-downloader', state: { title: 'Files', files: [{ id: 'f1', path: NOTES, name: 'notes.txt', title: 'Notes', kind: 'file', ext: 'txt', size: 10 }] } });
      const dlApp = await until('the downloader', () => page.frames().find((x) => x.url().startsWith(`${where.canvas}/_c/`) && x.url().includes('/tools/file-downloader/app/')));
      await dlApp.waitForSelector('a.dl');
      const [d] = await Promise.all([page.waitForEvent('download'), dlApp.click('a.dl')]);
      assert.equal(d.suggestedFilename(), 'notes.txt');
      assert.equal(fs.readFileSync((await d.path())!, 'utf8'), 'the notes\n');
      await panel.locator('#item-tabs button', { hasText: `Report (${where.name})` }).click();
      f = await itemFrame(page, item, where.canvas);
      await f.waitForFunction(() => !!(window as any).attacks);
    });

    test('UPA.decide: the user’s tap, confirmed in the panel’s own sheet', async () => {
      const id = await approval(panel, `Order the prints (${where.name})`, item);
      await f.click('#approve-here');
      await until('the panel confirm', () => panel.isVisible('#decide-confirm'));
      await panel.click('#decide-confirm button.primary');
      await until('approved', async () => (await status(id)) === 'approved');
      await until('the page heard back', () => f.evaluate(() => (window as any).tapResult === 'approved'));
    });

    test('UPA.fileUrl, a root-relative /files URL, and a download', async () => {
      await until('both images', () => f.evaluate(() => (document.getElementById('pic') as HTMLImageElement).naturalWidth === 1 && (document.getElementById('abs') as HTMLImageElement).naturalWidth === 1));
      const [dl] = await Promise.all([page.waitForEvent('download'), f.click('#dl')]);
      assert.equal(dl.suggestedFilename(), 'notes.txt');
      assert.equal(fs.readFileSync((await dl.path())!, 'utf8'), 'the notes\n');
    });

    test('localStorage survives a reload of the page', async () => {
      await f.evaluate(() => localStorage.setItem('draft', 'kept'));
      await panel.click('.item-bar button[aria-label="Reload"]');
      await sleep(300);
      f = await itemFrame(page, item, where.canvas);
      await f.waitForFunction(() => !!(window as any).attacks);
      assert.equal(await f.evaluate(() => localStorage.getItem('draft')), 'kept');
    });

    test('Point & say: the page describes what is under a pin, gives its DOM, and the server renders the review', async () => {
      const ask = (msg: unknown) =>
        panel.evaluate(
          (msg) =>
            new Promise<any>((resolve) => {
              const w = document.querySelector<HTMLIFrameElement>('iframe.frame')!.contentWindow!;
              const id = (msg as any).id;
              addEventListener('message', function on(e) {
                if (e.source !== w || e.data?.id !== id) return;
                removeEventListener('message', on);
                resolve(e.data);
              });
              w.postMessage(msg, '*');
              setTimeout(() => resolve(null), 3000);
            }),
          msg,
        );
      const rect = await f.evaluate(() => (document.getElementById('t') as HTMLElement).getBoundingClientRect().toJSON());
      const probe = await ask({ upa: 'probe', id: `p-${where.name}`, points: [{ x: rect.x + 10, y: rect.y + 10 }] });
      assert.equal(probe?.results?.[0]?.el?.id, 't');
      const snap = await ask({ upa: 'snapshot', id: `s-${where.name}` });
      assert.match(snap.html, /Quarterly report/);
      assert.equal(snap.path, `/canvas/${item}/v1/index.html`, 'the path without its token');
      const pins = [{ n: 1, x: Math.round(rect.x + 10), y: Math.round(rect.y + 10), note: 'bigger' }];
      const viaSnapshot = await panel.evaluate(async (b) => (await fetch(`/api/canvas/${b.item}/review`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b.body) })).json(), { item, body: { pins, viewport: snap.viewport, snapshot: { html: snap.html, path: snap.path }, elements: true } });
      assert.ok(viaSnapshot.image, `a screenshot from the snapshot: ${JSON.stringify(viaSnapshot)}`);
      const viaUrl = await panel.evaluate(async (b) => (await fetch(`/api/canvas/${b.item}/review`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b.body) })).json(), { item, body: { pins, viewport: snap.viewport } });
      assert.ok(viaUrl.image, `a screenshot from the URL: ${JSON.stringify(viaUrl)}`);
    });

    test('Open in a new tab: the page on the canvas origin, with its item', async () => {
      const href = await panel.locator('.item-bar a.open').getAttribute('href');
      assert.ok(href?.startsWith(`${where.canvas}/_c/`), href ?? '');
      const tab = await ctx.newPage();
      await tab.goto(href!);
      await until('the item', () => tab.evaluate(() => (window as any).UPA?.item?.title));
      await tab.close();
      // The plain URL on the panel's port: sent to a token of its own, in an opaque origin there.
      const plain = await ctx.newPage();
      await plain.goto(`${where.base}/canvas/${item}/v1/`);
      assert.match(plain.url(), /\/_c\/[\w-]{32}\/canvas\//);
      assert.equal(await plain.evaluate(() => self.origin), 'null');
      await until('the item there too', () => plain.evaluate(() => (window as any).UPA?.item?.title));
      await plain.close();
    });

    test('file and url items', async () => {
      const file = (await agent('canvas_show', { title: `Picture (${where.name})`, file: PIC })).item_id;
      // An image shows in the panel's own image viewer (web/imageview.html, 0.4.11 R22, like a PDF in web/pdfview/): an
      // <img> of this panel's file (no script of the file runs: an image, or an SVG as an image), so the clicker's
      // scroll reaches a tall one. The viewer takes only an image of its own origin.
      const ff = await until('the image viewer', () => page.frames().find((f) => f.url().startsWith(`${where.base}/ui/imageview.html?src=`) && decodeURIComponent(f.url()).includes(`/canvas/${file}/`)));
      await until('the picture', () => ff.evaluate(() => (document.querySelector('img') as HTMLImageElement | null)?.naturalWidth === 1));
      assert.equal(await ff.evaluate(() => new URL((document.querySelector('img') as HTMLImageElement).src).origin), where.base, 'the image is this panel\'s');
      await agent('canvas_show', { title: `Outside (${where.name})`, url: `${EXTERNAL}/` });
      const ext = await until('the outside page', () => page.frames().find((x) => x.url().startsWith(EXTERNAL)));
      await until('its heading', async () => (await ext.textContent('#ext')) === 'An outside page');
      assert.equal(await panel.locator('iframe.frame').getAttribute('sandbox'), null, 'an outside page is not sandboxed');
      await panel.locator('#item-tabs button', { hasText: `Report (${where.name})` }).click();
    });

    test('screenshots, light and dark', { skip: !SHOTS && 'set SCREENSHOT_DIR' }, async () => {
      fs.mkdirSync(SHOTS, { recursive: true });
      for (const scheme of ['light', 'dark'] as const) {
        const c = await signedIn(scheme);
        const { page: p, panel: pp } = await setup(where, c);
        await pp.locator('#item-tabs button', { hasText: `Report (${where.name})` }).click();
        const fr = await itemFrame(p, item, where.canvas);
        await fr.waitForFunction(() => !!(window as any).attacks);
        await p.waitForTimeout(500);
        const tag = `${where.name === 'direct' ? 'direct' : 'launchpad'}-${scheme}`;
        await p.screenshot({ path: path.join(SHOTS, `canvas-origin-${tag}.png`) });
        // The page asks to approve: the panel's own sheet, over the page that can't reach it. Cancelled.
        await agent('request_approval', { title: `Publish the report (${scheme})`, item_id: item });
        await until('the approval bar', () => pp.isVisible('.approval-bar'));
        await fr.click('#approve-here');
        await until('the panel confirm', () => pp.isVisible('#decide-confirm'));
        await p.waitForTimeout(700);
        await p.screenshot({ path: path.join(SHOTS, `canvas-origin-confirm-${tag}.png`) });
        await pp.click('#decide-confirm button.cancel');
        // A tool app on the canvas origin: the music player.
        await pp.locator('#item-tabs button', { hasText: 'Music' }).first().click();
        await until('the player', () => p.frames().find((x) => x.url().startsWith(`${where.canvas}/_c/`) && x.url().includes('/tools/music-player/app/')));
        await p.waitForTimeout(1200);
        await p.screenshot({ path: path.join(SHOTS, `canvas-origin-player-${tag}.png`) });
        await c.close();
      }
    });
  });
}

// A proxy that doesn't serve the canvas port (an HTTPS front set up before item 56): the panel finds no canvas origin
// and loads pages sandboxed on its own port, in an opaque origin. Still cut off from the panel; the bridge still works.
describe('fallback: no canvas origin, pages sandboxed on the panel’s port', { skip, concurrency: false }, () => {
  let srv: ChildProcess;
  let FB = '';
  let ctx: BrowserContext;
  let page: Page;
  let f: Frame;
  let item = '';
  const T = 'canvasorigin-fallback-token';
  const fbAgent = async (verb: string, args: unknown) => (await fetch(`${FB}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${T}`, 'content-type': 'application/json' }, body: JSON.stringify(args) })).json() as Promise<any>;

  before(async () => {
    if (skip) return;
    const home = path.join(HOME, 'fallback');
    fs.mkdirSync(path.join(home, 'state'), { recursive: true });
    fs.writeFileSync(path.join(home, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000001', token: T, configHash: null, turn: null } } }));
    const port = await freePort();
    FB = `http://127.0.0.1:${port}`;
    srv = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
      env: { ...process.env, UPA_HOME: home, UPA_FILE_ROOTS: files, UPA_PORT: String(port), UPA_CANVAS_PORT: '0', UPA_PASSWORD: '', UPA_NO_AGENTS: '1', UPA_TMUX_SOCKET: `upa-cofb-${port}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none' },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    await new Promise<void>((resolve, reject) => {
      srv.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
      srv.on('exit', (c) => reject(new Error(`server exited ${c}`)));
    });
    ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    await watchPanel(ctx);
    page = await ctx.newPage();
    await page.goto(FB);
    await page.waitForSelector('#input', { state: 'attached' });
    await panelLive(page); // an item shown between the panel's first fetch and its open stream would never reach it
    item = (await fbAgent('canvas_show', { title: 'Report', folder: path.join(HOME, 'report') })).item_id;
    f = await itemFrame(page, item, FB);
    await f.waitForFunction(() => !!(window as any).attacks);
  });
  after(async () => {
    await ctx?.close();
    srv?.kill();
  });

  test('an opaque origin, cut off from the panel and its API', async () => {
    assert.equal(await f.evaluate(() => self.origin), 'null');
    assert.doesNotMatch((await page.locator('iframe.frame').getAttribute('sandbox')) ?? '', /allow-same-origin|allow-top-navigation/);
    assert.equal(await f.evaluate(() => (window as any).attacks.parentDoc()), 'SecurityError');
    const before = (await (await fetch(`${FB}/api/state`)).json()).chat.length;
    await f.evaluate(([u]) => (window as any).attacks.noCors(u, JSON.stringify({ text: 'leaked' })), [`${FB}/api/chat`]);
    assert.equal(await f.evaluate(([u]) => (window as any).attacks.withCookie(u), [`${FB}/api/state`]), 'blocked');
    assert.equal(await f.evaluate(() => (window as any).attacks.scoped('/api/state')), 403);
    await sleep(800);
    assert.equal((await (await fetch(`${FB}/api/state`)).json()).chat.length, before, 'no password, still nothing from the page');
  });

  test('the bridge: state both ways, send, fileUrl, localStorage kept by the server, decide', async () => {
    await fbAgent('canvas_set_state', { item_id: item, state: { count: 2 } });
    await until('the page heard the state', async () => JSON.parse((await f.textContent('#state')) || '{}').count === 2);
    await f.click('#bump');
    await until('the page’s state', async () => (await fbAgent('canvas_get_state', { item_id: item })).state?.count === 3);
    await f.click('#send');
    await until('the message', async () => (await (await fetch(`${FB}/api/state`)).json()).chat.some((m: any) => m.text === 'hello from the page'));
    await until('both images', () => f.evaluate(() => (document.getElementById('pic') as HTMLImageElement).naturalWidth === 1 && (document.getElementById('abs') as HTMLImageElement).naturalWidth === 1));
    await f.evaluate(() => localStorage.setItem('draft', 'kept on the server'));
    await sleep(600);
    await page.click('.item-bar button[aria-label="Reload"]');
    await sleep(300);
    f = await itemFrame(page, item, FB);
    await f.waitForFunction(() => !!(window as any).attacks);
    assert.equal(await f.evaluate(() => localStorage.getItem('draft')), 'kept on the server');
    const { approval_id: id } = await fbAgent('request_approval', { title: 'Fallback approval', item_id: item });
    await until('the approval bar', () => page.isVisible('.approval-bar'));
    await f.click('#approve-here');
    await until('the panel confirm', () => page.isVisible('#decide-confirm'));
    await page.click('#decide-confirm button.primary');
    await until('approved', async () => (await fbAgent('get_approval', { approval_id: id })).status === 'approved');
  });
});
