import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from '../harness.ts';

// Red team, 0.4.11 R22: canvas images now show on the PANEL's origin (web/imageview.html, an <img>), so that the
// clicker's scroll reaches them. An image file the assistant shows can be anything it was given: an SVG with a
// <script>, or HTML named .png. Neither may run a script on the panel's origin (its token, its API), however it is
// reached: shown as a canvas item, opened directly (typed, a new tab), followed from another site's link, or as
// /files?path=. Image files on the panel's origin are served with a script-free sandbox CSP, nosniff and an image
// content type from an allow-list; an SVG is never a document there (a navigation to one opens the image viewer).
// Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..', '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = fs.realpathSync(tmpDir('upa-svgpanel-'));
const PASSWORD = 'svg-panel-test-pw';
const COOKIE = 'kriya_auth_svgtest';
const TOKEN = 'svgpanel-browser-token';
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const CANVAS = `http://127.0.0.1:${PORT + 1}`;
const files = path.join(HOME, 'files');
const EVIL_SVG = path.join(files, 'evil.svg');
const DISGUISED = path.join(files, 'disguised.png');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
// The script marks the document it runs in and calls the panel's API: either is proof that it ran.
const PWN = `document.documentElement.setAttribute('data-pwned', String(location.origin)); fetch('/api/state', { credentials: 'include' }).then((r) => r.text()).then((t) => document.documentElement.setAttribute('data-api', t.slice(0, 40))).catch(() => {});`;
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200" viewBox="0 0 300 200"><rect width="300" height="200" fill="#c33"/><text x="20" y="100" fill="#fff">evil</text><script>${PWN}</script><foreignObject width="10" height="10"><body xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="${PWN.replace(/"/g, '&quot;')}"/></body></foreignObject></svg>`;
const HTML_AS_PNG = `<!doctype html><html><body><h1>not an image</h1><script>${PWN}</script></body></html>`;

let server: ChildProcess;
let browser: Browser;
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

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  fs.mkdirSync(files, { recursive: true });
  fs.writeFileSync(EVIL_SVG, SVG);
  fs.writeFileSync(DISGUISED, HTML_AS_PNG);
  fs.writeFileSync(path.join(files, 'pic.png'), PNG);
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_PASSWORD: PASSWORD, UPA_COOKIE_NAME: COOKIE, UPA_NO_AGENTS: '1', UPA_TMUX_SOCKET: `upa-svgtest-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => ((out += d), String(d).includes('upa: http') && resolve()));
    server.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  await until('the canvas origin', async () => (await fetch(`${CANVAS}/_upa/hello`)).ok);
  // Another site, with links to the files on the panel's origin (a cross-site navigation: no token redirect).
  external = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><a id="go" href="${decodeURIComponent(new URL(req.url!, 'http://x').searchParams.get('to') ?? '')}">open</a>`));
  await new Promise<void>((r) => external.listen(0, '127.0.0.1', () => r()));
  EXTERNAL = `http://localhost:${(external.address() as any).port}`;
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  external?.close();
  spawnSync('tmux', ['-L', `upa-svgtest-${PORT}`, 'kill-server']);
});

async function signedIn(): Promise<BrowserContext> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const p = await ctx.newPage();
  await p.goto(`${BASE}/login`);
  await p.fill('input[name="password"]', PASSWORD);
  await Promise.all([p.waitForURL(`${BASE}/`), p.press('input[name="password"]', 'Enter')]);
  await p.close();
  return ctx;
}

/** A GET with the browser's Sec-Fetch-* headers (fetch() may not send those), not following redirects. */
function get(url: string, headers: Record<string, string>): Promise<{ status: number; headers: { get: (k: string) => string | null } }> {
  return new Promise((resolve, reject) => {
    http.get(url, { headers }, (res) => {
      res.resume();
      resolve({ status: res.statusCode ?? 0, headers: { get: (k) => { const v = res.headers[k.toLowerCase()]; return v === undefined ? null : String(v); } } });
    }).on('error', reject);
  });
}

/** Whether a script ran in any document of the page (each frame's own mark). */
async function pwned(page: Page) {
  await sleep(600);
  const marks: string[] = [];
  for (const f of page.frames()) {
    const m = await f.evaluate(() => [document.documentElement?.getAttribute('data-pwned'), document.documentElement?.getAttribute('data-api')].filter(Boolean).join(' ')).catch(() => '');
    if (m) marks.push(`${f.url()}: ${m}`);
  }
  return marks;
}

describe('red team: an SVG with a script, and HTML named .png, on the panel’s origin', { skip, concurrency: false }, () => {
  let ctx: BrowserContext;
  let svgUrl = '';
  let pngUrl = '';
  const filesUrl = (p: string) => `${BASE}/files?path=${encodeURIComponent(p)}`;

  before(async () => {
    if (skip) return;
    ctx = await signedIn();
    svgUrl = (await agent('canvas_show', { title: 'Evil SVG', file: EVIL_SVG })).url;
    pngUrl = (await agent('canvas_show', { title: 'Disguised', file: DISGUISED, focus: false })).url;
    assert.match(svgUrl, /^\/canvas\/[\w-]+\/v1\/evil\.svg$/);
  });
  after(async () => ctx?.close());

  test('shown as a canvas item: an <img> in the panel’s image viewer, no script runs', async () => {
    const page = await ctx.newPage();
    await page.goto(BASE);
    const viewer = await until('the image viewer', () => page.frames().find((f) => f.url().startsWith(`${BASE}/ui/imageview.html?src=`) && decodeURIComponent(f.url()).includes('evil.svg')));
    await until('the SVG drawn as an image', () => viewer.evaluate(() => (document.querySelector('img') as HTMLImageElement | null)?.naturalWidth === 300));
    assert.deepEqual(await pwned(page), []);
    await page.close();
  });

  for (const [how, url] of [['the item’s URL', () => `${BASE}${svgUrl}`], ['/files?path=', () => filesUrl(EVIL_SVG)]] as const) {
    test(`opened directly (typed, a new tab): ${how} is never an SVG document on the panel’s origin`, async () => {
      const page = await ctx.newPage();
      const r = await page.goto(url());
      await page.waitForLoadState('load');
      assert.deepEqual(await pwned(page), []);
      const ct = (await page.evaluate(() => document.contentType)) as string;
      assert.ok(!(new URL(page.url()).origin === BASE && /svg/.test(ct)), `an SVG document on the panel's origin: ${page.url()} (${ct}, ${r?.status()})`);
      await page.close();
    });

    test(`followed from another site’s link: ${how} runs no script`, async () => {
      const page = await ctx.newPage();
      await page.goto(`${EXTERNAL}/?to=${encodeURIComponent(url())}`);
      await Promise.all([page.waitForURL((u) => u.origin !== EXTERNAL), page.click('#go')]);
      await page.waitForLoadState('load');
      assert.deepEqual(await pwned(page), []);
      const ct = (await page.evaluate(() => document.contentType)) as string;
      assert.ok(!(new URL(page.url()).origin === BASE && /svg/.test(ct)), `an SVG document on the panel's origin: ${page.url()} (${ct})`);
      await page.close();
    });
  }

  test('HTML named .png: an image (nosniff), never a page, wherever it is opened', async () => {
    for (const url of [`${BASE}${pngUrl}`, filesUrl(DISGUISED)]) {
      const page = await ctx.newPage();
      await page.goto(url);
      assert.deepEqual(await pwned(page), [], url);
      await page.goto(`${EXTERNAL}/?to=${encodeURIComponent(url)}`);
      await Promise.all([page.waitForURL((u) => u.origin !== EXTERNAL), page.click('#go')]);
      assert.deepEqual(await pwned(page), [], `${url} from another site`);
      await page.close();
    }
  });

  test('HTTP: image files on the panel’s origin carry a script-free sandbox, nosniff and an image type', async () => {
    const cookie = await ctx.cookies(BASE).then((c) => c.map((x) => `${x.name}=${x.value}`).join('; '));
    for (const [url, type] of [[`${BASE}${svgUrl}`, 'image/svg+xml'], [filesUrl(EVIL_SVG), 'image/svg+xml'], [`${BASE}${pngUrl}`, 'image/png'], [filesUrl(path.join(files, 'pic.png')), 'image/png']] as const) {
      for (const dest of ['image', 'document']) {
        const r = await get(url, { cookie, 'sec-fetch-dest': dest, 'sec-fetch-mode': dest === 'image' ? 'no-cors' : 'navigate', 'sec-fetch-site': dest === 'image' ? 'same-origin' : 'cross-site' });
        if (type === 'image/svg+xml' && dest === 'document') {
          // Never an SVG document here: the image viewer instead.
          assert.equal(r.status, 303, `${url} as a document`);
          assert.match(r.headers.get('location') ?? '', /^\/ui\/imageview\.html\?src=/);
          continue;
        }
        assert.equal(r.status, 200, `${url} (${dest})`);
        assert.equal(r.headers.get('content-type'), type, url);
        assert.equal(r.headers.get('x-content-type-options'), 'nosniff', url);
        const csp = r.headers.get('content-security-policy') ?? '';
        assert.match(csp, /(^|;\s*)sandbox(;|$)/, `${url}: a sandbox with no allow-scripts: ${csp}`);
        assert.match(csp, /default-src 'none'/, url);
        assert.doesNotMatch(csp, /allow-scripts|script-src (?!'none')/, url);
      }
    }
  });
});
