import { chooseClassic } from './welcome.ts';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';

// VSC3 (0.4.11): VS Code on the canvas when the panel's token went stale or the canvas origin can't be used.
// - The server restarted with the panel open (panel tokens live in its memory only): POST /api/canvas-origin/token gets
//   a 403. With text in the message box the panel keeps the page and shows a banner "Kriya restarted — reload to
//   reconnect VS Code", and VS Code's page says the panel is from before the restart (not "canvas origin unreachable").
//   With an empty box the panel reloads by itself and VS Code goes to the canvas origin.
// - The canvas origin doesn't answer: the page keeps the canvas-origin wording.
// - A plain-http address other than this computer (a LAN IP): the page says VS Code needs the HTTPS address.
// No code-server needed: the page that says what is wrong is the server's own; a stub release makes VS Code "there".
// Screenshots to $SCREENSHOT_DIR when set.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const ROOT = tmpDir('kriya-vsc3-');
const HOME = path.join(ROOT, 'agent');
const SHARED = path.join(ROOT, 'shared');
const PROJ = path.join(SHARED, 'notes-app');
const CS = path.join(ROOT, 'code-server');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
// A LAN-like name (not localhost): plain http there is no secure context, as http://192.168.20.4:8814 isn't.
const LAN = 'kriya-lan.test';
const SOCKET = `upa-vsc3-${PORT}`;
const MASTER = 'vsc3-master-token';
const SHOTS = process.env.SCREENSHOT_DIR ?? '';

let server: ChildProcess | null = null;
let out = '';
let browser: Browser;
let cookie = '';
let vscodeItem = '';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${MASTER}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return { status: r.status, body: (await r.json()) as any };
};
const shot = async (page: Page, name: string) => SHOTS && (await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }));

const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && !k.startsWith('LP_') && k !== 'KRIYA_DATA'));
Object.assign(env, {
  KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'vscode', UPA_TMUX_SOCKET: SOCKET,
  UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_SHARED_DIR: SHARED, UPA_FILE_ROOTS: SHARED, KRIYA_HOST_DIST: path.join(ROOT, 'dist'),
  KRIYA_CODE_SERVER_DIR: CS, KRIYA_VSCODE_DATA: path.join(ROOT, 'vscode-data'), HOME: path.join(ROOT, 'home'), KRIYA_ONE_HEALTH_MS: '0',
});

chooseClassic(HOME);

async function start() {
  out = '';
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
}
async function stop() {
  if (!server) return;
  const s = server;
  server = null;
  await new Promise<void>((r) => (s.once('exit', () => r()), s.kill()));
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(CS, 'out', 'node'), { recursive: true });
  fs.writeFileSync(path.join(CS, 'out', 'node', 'entry.js'), 'process.exit(1);\n');
  fs.writeFileSync(path.join(CS, 'package.json'), JSON.stringify({ version: '0.0.0-stub' }));
  fs.mkdirSync(PROJ, { recursive: true });
  fs.writeFileSync(path.join(PROJ, 'README.md'), '# Notes\n');
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.mkdirSync(env.HOME!, { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER, configHash: null, turn: null } } }));
  fs.writeFileSync(path.join(HOME, 'state', 'chat.jsonl'), JSON.stringify({ id: 'm-seed', ts: new Date().toISOString(), role: 'assistant', text: 'Ready.' }) + '\n');
  await start();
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
  const r = await api('/api/one/setup/password', { code, password: 'kriya vsc3 browser password' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  cookie = r.set!.split(';')[0]!;
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: [`--host-resolver-rules=MAP ${LAN} 127.0.0.1`] });
});

after(async () => {
  await browser?.close().catch(() => {});
  await stop();
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});

async function panel(o: { host?: string; scheme?: 'light' | 'dark'; width?: number; blockCanvas?: boolean } = {}) {
  // VS Code not on the canvas yet (code_open below puts it there, after whatever the test does first).
  if (vscodeItem) await agent('canvas_close', { item_id: vscodeItem });
  const host = o.host ?? '127.0.0.1';
  const ctx: BrowserContext = await browser.newContext({ viewport: { width: o.width ?? 1440, height: o.width && o.width < 600 ? 844 : 900 }, colorScheme: o.scheme ?? 'light' });
  const [k, v] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
  await ctx.addCookies([{ name: k, value: v, url: `http://${host}:${PORT}` }, { name: k, value: v, url: `http://${host}:${PORT + 1}` }]);
  if (o.blockCanvas) await ctx.route(`http://${host}:${PORT + 1}/**`, (r) => r.abort());
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(`http://${host}:${PORT}/`);
  await page.waitForSelector('#btn-more');
  await page.evaluate(() => localStorage.setItem('upa.clicker.seen', '1'));
  return { page, ctx };
}

/** code_open; the VS Code frame's page that says what is wrong, and its reason. */
async function whyPage(page: Page) {
  const o = await agent('code_open', { folder: PROJ });
  assert.equal(o.status, 200, JSON.stringify(o.body));
  vscodeItem = o.body.item_id ?? vscodeItem;
  // A phone shows the chat or the canvas: the canvas.
  if ((page.viewportSize()?.width ?? 1440) < 800) await page.click('#mtab-canvas');
  const f = page.frameLocator('iframe.frame');
  const main = f.locator('#kriya-vscode-needs-canvas-origin');
  await main.waitFor({ timeout: 30_000 }).catch(async (e) => {
    throw new Error(`${e.message}: frames ${JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('iframe')].map((x) => [x.className, x.getAttribute('src')]))) } input=${await page.inputValue('#input')} banner=${await page.locator('#kriya-stale').count()} known=${await page.evaluate(async () => (await import('/ui/panelauth.js' as any)).tokenKnown())}`);
  });
  return { why: await main.getAttribute('data-why'), text: await main.innerText() };
}

describe('VSC3: VS Code when the panel token is stale or the canvas origin can\'t be used', { skip }, () => {
  test('the canvas origin doesn\'t answer: the page names that check', { timeout: 90_000 }, async () => {
    const { page, ctx } = await panel({ blockCanvas: true });
    const w = await whyPage(page);
    assert.equal(w.why, 'origin');
    assert.match(w.text, /couldn't reach/);
    assert.match(w.text, /this panel's port \+ 1/);
    await shot(page, 'vsc3-origin-light');
    await ctx.close();
  });

  test('a plain-http address other than this computer: the page says VS Code needs the HTTPS address', { timeout: 90_000 }, async () => {
    const { page, ctx } = await panel({ host: LAN });
    assert.equal(await page.evaluate(() => window.isSecureContext), false);
    const w = await whyPage(page);
    assert.equal(w.why, 'insecure');
    assert.match(w.text, /plain http/);
    assert.match(w.text, /HTTPS/);
    await shot(page, 'vsc3-insecure-light');
    await ctx.close();
  });

  test('Kriya restarted with text in the message box: a banner to reload, and the page says the panel is from before the restart; Reload reconnects', { timeout: 120_000 }, async () => {
    for (const [scheme, width] of [['light', 1440], ['dark', 1440], ['light', 390]] as const) {
      const { page, ctx } = await panel({ scheme, width });
      await page.fill('#input', 'a draft I don\'t want to lose');
      await stop();
      await start();
      const w = await whyPage(page);
      assert.equal(w.why, 'token', `${scheme} ${width}: ${w.text}`);
      assert.match(w.text, /before Kriya restarted/);
      const banner = page.locator('#kriya-stale');
      await banner.waitFor({ timeout: 15_000 });
      assert.match(await banner.innerText(), /Kriya restarted — reload to reconnect VS Code/);
      assert.equal(await page.inputValue('#input'), 'a draft I don\'t want to lose', 'the page was not reloaded under the draft');
      await shot(page, `vsc3-stale-banner-${scheme}-${width}`);
      if (width === 390) {
        // Reload: a new panel token; VS Code goes to the canvas origin.
        await banner.getByRole('button', { name: 'Reload' }).click();
        await page.waitForSelector(`iframe.frame[src^="http://127.0.0.1:${PORT + 1}/_c/"][src*="/tools/vscode/app/"]`, { timeout: 30_000 });
        assert.equal(await page.locator('#kriya-stale').count(), 0);
      }
      await ctx.close();
    }
  });

  test('Kriya restarted with an empty message box: the panel reloads by itself and VS Code goes to the canvas origin', { timeout: 120_000 }, async () => {
    const { page, ctx } = await panel();
    // Not within 20 s of another automatic reload in this tab.
    await page.evaluate(() => sessionStorage.removeItem('kriya-panel-renew-at'));
    await page.evaluate(() => ((window as any).__before = 1));
    await stop();
    await start();
    await agent('code_open', { folder: PROJ });
    await page.waitForFunction(() => !(window as any).__before, null, { timeout: 30_000 });
    await page.waitForSelector(`iframe.frame[src^="http://127.0.0.1:${PORT + 1}/_c/"][src*="/tools/vscode/app/"]`, { timeout: 30_000 });
    assert.equal(await page.locator('#kriya-stale').count(), 0);
    await ctx.close();
  });

  test('a tab back in view checks its token again (visibilitychange): the banner before VS Code is even opened', { timeout: 90_000 }, async () => {
    const { page, ctx } = await panel();
    await page.fill('#input', 'still typing');
    // The stream's own reconnect would find out too: keep it from reconnecting, so only the visibility check is left.
    await page.route('**/api/events**', (r) => r.abort());
    await stop();
    await start();
    await sleep(500);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.locator('#kriya-stale').waitFor({ timeout: 15_000 });
    assert.match(await page.locator('#kriya-stale').innerText(), /Kriya restarted/);
    await ctx.close();
  });
});
