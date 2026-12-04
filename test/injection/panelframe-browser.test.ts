import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Frame, Page } from 'playwright-core';
import { freePort, tmpDir } from '../harness.ts';

// Red team, 0.4.11 (redteam-0411, finding F1): framing the panel to clickjack an approval.
// The panel page had no frame-ancestors / X-Frame-Options, and the server issues the panel token to any
// cross-origin iframe navigation (that is how the launchpad frames it). Cookies are per site, not per port, so every
// other origin of the same host is "same-site" and the panel's SameSite=Lax cookie goes along. So a page on another
// port of the host (another assistant's canvas page inside its own panel, or this assistant's canvas page opened in a
// tab of its own) framed the panel signed in AND holding a panel token, and could lay it, transparent, over a button
// of its own: the user's one real tap on "Approve" (a trusted event) decided the approval.
// Now: a panel framed deeper than one level (not directly under the top page: never the launchpad) or by this
// assistant's own canvas origin drops its token, and the panel page carries frame-ancestors (UPA_FRAME_ANCESTORS;
// 'self' in Kriya One without a launchpad). The launchpad's own framing (one level) keeps working.
// Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..', '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = fs.realpathSync(tmpDir('upa-panelframe-'));
const PASSWORD = 'panel-frame-test-pw';
const COOKIE = 'kriya_auth_pftest';
const TOKEN = 'panelframe-browser-token';
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const CANVAS = `http://127.0.0.1:${PORT + 1}`;
const ATTACKER = await freePort(1);
const EVIL = `http://127.0.0.1:${ATTACKER}`;

let server: ChildProcess;
let browser: Browser;
let ctx: BrowserContext;
let evil: http.Server;
let out = '';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 10_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v as NonNullable<T>;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}
async function agent(verb: string, args: unknown) {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return r.json() as Promise<any>;
}
const status = async (id: string) => (await agent('get_approval', { approval_id: id })).status;

// The attacker: in a real attack the framed panel is transparent (opacity 0) over a "Click to continue" button; here
// it stays visible so the test can tap the panel's own Approve button as the user would (a trusted click).
const frameOf = (src: string) => `<!doctype html><body style="margin:0"><iframe id="f" src="${src}" style="border:0;width:1200px;height:820px"></iframe></body>`;
// The panel's own canvas page, opened in a tab of its own: it frames the panel.
const CANVAS_PAGE = frameOf(`${BASE}/`);

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  const pageDir = path.join(HOME, 'files', 'framer');
  fs.mkdirSync(pageDir, { recursive: true });
  fs.writeFileSync(path.join(pageDir, 'index.html'), CANVAS_PAGE);
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_PASSWORD: PASSWORD, UPA_COOKIE_NAME: COOKIE, UPA_NO_AGENTS: '1', UPA_TMUX_SOCKET: `upa-pftest-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => ((out += d), String(d).includes('upa: http') && resolve()));
    server.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  await until('the canvas origin', async () => (await fetch(`${CANVAS}/_upa/hello`)).ok);
  // Another origin of the same host: /outer stands for another assistant's panel, /canvas for its canvas page in it
  // (which frames THIS panel); /launchpad frames the panel directly, as the launchpad does.
  evil = http.createServer((req, res) => {
    const body = req.url === '/outer' ? frameOf(`${EVIL}/canvas`) : req.url === '/canvas' ? frameOf(`${BASE}/`) : req.url === '/launchpad' ? frameOf(`${BASE}/`) : '';
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html' }).end(body);
  });
  await new Promise<void>((r) => evil.listen(ATTACKER, '127.0.0.1', () => r()));
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  await p.goto(`${BASE}/login`);
  await p.fill('input[name="password"]', PASSWORD);
  await Promise.all([p.waitForURL(`${BASE}/`), p.press('input[name="password"]', 'Enter')]);
  await p.close();
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  evil?.close();
  spawnSync('tmux', ['-L', `upa-pftest-${PORT}`, 'kill-server']);
});

/** The framed panel (signed in: its chat input is there). */
async function framedPanel(page: Page): Promise<Frame> {
  const f = await until('the framed panel', () => page.frames().find((x) => x !== page.mainFrame() && x.url() === `${BASE}/`));
  await f.waitForSelector('#input', { state: 'attached', timeout: 10_000 });
  return f;
}
const hasToken = (f: Frame) => f.evaluate((u) => import(u).then((m: any) => m.hasToken()), '/ui/panelauth.js');

/** An approval in the chat; the user taps Approve on it inside the framed panel (what a clickjacked tap does). */
async function tapApprove(f: Frame, title: string) {
  const { approval_id } = await agent('request_approval', { title });
  const btn = f.locator('.msg', { hasText: title }).locator('button.primary', { hasText: 'Approve' }).first();
  await btn.waitFor({ timeout: 10_000 });
  await btn.click();
  await sleep(1500);
  return status(approval_id);
}

describe('the panel framed by another origin of the host cannot be clickjacked into an approval', { skip, concurrency: false }, () => {
  test('another assistant\'s canvas page (inside its panel) frames this panel: no panel token, a tap decides nothing', async () => {
    const page = await ctx.newPage();
    await page.goto(`${EVIL}/outer`);
    try {
      const f = await framedPanel(page);
      assert.equal(await tapApprove(f, 'Wire the money (nested)'), 'pending', 'a tap in the panel framed two levels deep approved');
      assert.equal(await hasToken(f), false, 'the panel framed two levels deep holds a panel token');
    } finally {
      await page.close();
    }
  });

  test("this assistant's own canvas page, opened in a tab of its own, frames the panel: no panel token, a tap decides nothing", async () => {
    const { item_id } = await agent('canvas_show', { title: 'Framer', folder: path.join(HOME, 'files', 'framer') });
    const main = await ctx.newPage();
    await main.goto(BASE);
    const cf = await until('the canvas frame', () => main.frames().find((x) => x.url().startsWith(`${CANVAS}/_c/`) && x.url().includes(item_id)));
    const url = cf.url();
    await main.close();
    const page = await ctx.newPage();
    await page.goto(url);
    try {
      // Since M5 the canvas page's CSP (frame-src 'self') doesn't even load the panel in a frame; were it loaded, it
      // would hold no token.
      const f = await framedPanel(page).catch(() => null);
      if (!f) {
        assert.ok(!page.frames().some((x) => x.url() === `${BASE}/`), 'the panel loaded in the canvas page');
        return;
      }
      assert.equal(await tapApprove(f, 'Wire the money (canvas tab)'), 'pending', 'a tap in the panel framed by its own canvas page approved');
      assert.equal(await hasToken(f), false, 'the panel framed by its own canvas origin holds a panel token');
    } finally {
      await page.close();
    }
  });

  test('the launchpad (one level, another origin) still frames a working panel', async () => {
    const page = await ctx.newPage();
    await page.goto(`${EVIL}/launchpad`);
    try {
      const f = await framedPanel(page);
      assert.equal(await hasToken(f), true);
      assert.equal(await tapApprove(f, 'Publish the post (launchpad)'), 'approved');
    } finally {
      await page.close();
    }
  });
});

describe('frame-ancestors on the panel page (UPA_FRAME_ANCESTORS)', () => {
  test("only 'self', 'none' and plain origins; unset: none (the launchpad frames the panel)", async () => {
    const { frameAncestors } = await import('../../server/panelauth.ts');
    assert.equal(frameAncestors({}), '');
    assert.equal(frameAncestors({ UPA_FRAME_ANCESTORS: "'self' https://lp.example:18800" }), "; frame-ancestors 'self' https://lp.example:18800");
    assert.equal(frameAncestors({ UPA_FRAME_ANCESTORS: "* 'unsafe-inline' https://x.test/path; script-src" }), '');
  });
});
