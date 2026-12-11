import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';

// Kriya One as an installed app, in a real Chromium with its service worker (web/sw.js) in control: a settings change
// saves (the page came through navigation preload, a real navigation, so it holds its panel token); after the server
// restarts under the open page (an upgrade: tokens live in its memory) the change is refused once, the page loads
// itself again with a note, and the same change then saves; GET /api/one/panel says whether a token is still good;
// with the server down a page load shows the offline page. The header: the engine chip and its menu, the full-screen
// button and "Open full screen" (off by default; the first click once it is on), the installed app's title bar
// (the one-time tip, the header with WCO on), the short window title.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-onepwa-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://localhost:${PORT}`; // localhost: a secure context, so the service worker registers
const SOCKET = `upa-test-onepwa-${PORT}`;
const PASSWORD = 'pwa browser password';

const FAKE = path.join(ROOT, 'fake-claude.mjs');
fs.writeFileSync(FAKE, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.302 (Claude Code)'); process.exit(0); }\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
const CLAUDE_DIR = path.join(ROOT, 'claude');
fs.mkdirSync(CLAUDE_DIR, { recursive: true });
fs.writeFileSync(path.join(CLAUDE_DIR, '.credentials.json'), '{"fake":true}');

let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let browser: Browser;
let ctx: BrowserContext;
let page: Page;
const errors: string[] = [];

async function start() {
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_CLAUDE_BIN: FAKE, CLAUDE_CONFIG_DIR: CLAUDE_DIR, UPA_TMUX_SOCKET: SOCKET };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN']) delete env[k];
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

function navigate(p: string): Promise<string> {
  return new Promise((resolve, reject) =>
    http.get(BASE + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
      let s = '';
      r.setEncoding('utf8');
      r.on('data', (c) => (s += c));
      r.on('end', () => resolve(s));
    }).on('error', reject));
}
async function post(p: string, body: unknown) {
  const token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(BASE + p, { method: 'POST', headers: { ...(cookie ? { cookie } : {}), 'x-upa-panel': token, 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  assert.ok(r.status < 300, `${p}: ${r.status} ${await r.text()}`);
}

before(async () => {
  if (skip) return;
  await start();
  await post('/api/one/setup/password', { code: out.match(/setup code: ([\w-]+)/)?.[1], password: PASSWORD });
  await post('/api/one/setup/finish', {});
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${page.url()}: ${e.message}`));
  await page.goto(`${BASE}/login`);
  await page.fill('input[type=password]', PASSWORD);
  await page.press('input[type=password]', 'Enter');
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  // The worker is installed and takes this origin (clients.claim); a new page load is then its.
  for (let i = 0; i < 40; i++) {
    await page.goto(`${BASE}/setup`);
    if (await page.evaluate(() => !!navigator.serviceWorker.controller)) break;
    await page.waitForTimeout(250);
  }
  assert.ok(await page.evaluate(() => !!navigator.serviceWorker.controller), 'the service worker controls the page');
});

after(async () => {
  await ctx?.close().catch(() => {});
  await browser?.close().catch(() => {});
  await stop();
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});

const posts: number[] = [];
async function toggleAndSave(p: Page) {
  await p.waitForSelector('[data-setting=voice] [role=tab][data-tab=listen]', { timeout: 30_000 });
  const card = p.locator('[data-setting=voice]');
  // "Stop when I stop talking" is on the Listening tab of "In this browser".
  await card.locator('[role=tab][data-tab=listen]').click();
  const box = card.locator('[data-pane=listen] input[type=checkbox]').first();
  await box.setChecked(!(await box.isChecked()));
  const res = p.waitForResponse((r) => r.url().endsWith('/api/one/voice') && r.request().method() === 'POST');
  await card.getByRole('button', { name: /^Save/ }).first().click();
  const r = await res;
  posts.push(r.status());
  return r.status();
}

test('under the service worker, a settings change saves (the page has its panel token)', { skip }, async () => {
  await page.goto(`${BASE}/setup#settings/voice/voice`);
  assert.ok(await page.evaluate(() => !!navigator.serviceWorker.controller));
  assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.ready).navigationPreload ? (await (await navigator.serviceWorker.ready).navigationPreload.getState()).enabled : null), true, 'navigation preload is on');
  assert.equal(await toggleAndSave(page), 200);
  assert.equal(await page.title(), 'Voice · Kriya One');
});

test('after a server restart under the open page: refused once, the page loads again and says so, then it saves', { skip }, async () => {
  await page.goto(`${BASE}/setup#settings/voice/voice`);
  await page.waitForSelector('[data-setting=voice] [role=tab][data-tab=listen]');
  assert.deepEqual(await page.evaluate(async () => (await fetch('/api/one/panel')).json()), { panel: false }, 'no token: not a panel request');
  await stop();
  await start();
  const loaded = page.waitForEvent('load');
  assert.equal(await toggleAndSave(page), 403);
  await loaded;
  await page.waitForSelector('[data-renewed]');
  assert.match((await page.textContent('[data-renewed]'))!, /restarted since this page was opened.*not saved: make it again/);
  assert.equal(await page.evaluate(() => location.hash), '#settings/voice/voice', 'the same place');
  assert.equal(await toggleAndSave(page), 200);
});

test('shown again after a restart, the page loads itself for a new token before any change', { skip }, async () => {
  await page.evaluate(() => sessionStorage.removeItem('kriya-one-renew-at'));
  await stop();
  await start();
  const loaded = page.waitForEvent('load');
  // What the window coming back to the front does (visibilitychange / focus).
  await page.evaluate(() => dispatchEvent(new Event('focus')));
  await loaded;
  await page.waitForSelector('[data-setting=voice] [role=tab][data-tab=listen]');
  assert.equal(await toggleAndSave(page), 200);
});

test('the header: the engine chip and its menu, the full-screen button; "Open full screen" is off until turned on in Settings', { skip }, async () => {
  const p = await ctx.newPage();
  await p.goto(`${BASE}/setup#settings/devices/this-device`);
  await p.waitForSelector('#one-engine:not([hidden])');
  // 0.4.4: the engine's logo and a short name; the full one is the label (and slides out on hover).
  assert.equal((await p.textContent('#one-engine'))!.trim(), 'Opus 5.5 · medium');
  assert.match((await p.getAttribute('#one-engine', 'aria-label'))!, /^Engine Claude Code · /);
  assert.equal(await p.locator('#one-engine .engine-logo-claude').count(), 1);
  assert.equal(await p.isHidden('#one-quota'), true, "the quota chip is Antigravity's");
  // Off by default: a click is only a click.
  await p.waitForSelector('[data-setting=this-device] input[name=open-fullscreen]:not(:checked)');
  await p.click('#one-engine');
  await p.waitForSelector('.one-menu [role=menuitemradio]');
  assert.ok((await p.locator('.one-menu [role=menuitemradio]').count()) > 1);
  assert.equal(await p.evaluate(() => !!document.fullscreenElement), false, 'off by default: no full screen at the first click');
  await p.keyboard.press('Escape');
  await p.waitForSelector('.one-menu', { state: 'detached' });
  // The header button: full screen now, and back; the setting stays off.
  await p.click('#btn-fullscreen');
  await p.waitForFunction(() => !!document.fullscreenElement);
  await p.click('#btn-fullscreen');
  await p.waitForFunction(() => !document.fullscreenElement);
  assert.equal(await p.evaluate(() => localStorage.getItem('kriya-one.open-fullscreen-v2')), null, 'the button leaves the setting alone');
  // An old value (0.4.0+pwafix's button saved '1') doesn't turn it on.
  await p.evaluate(() => localStorage.setItem('kriya-one.open-fullscreen', '1'));
  await p.reload();
  await p.waitForSelector('[data-setting=this-device] input[name=open-fullscreen]:not(:checked)');
  await p.mouse.click(5, 300);
  await p.waitForTimeout(300);
  assert.equal(await p.evaluate(() => !!document.fullscreenElement), false, 'off: no full screen');
  // Turned on in Settings: from the next start, the first click goes full screen (and still does its job).
  await p.check('[data-setting=this-device] input[name=open-fullscreen]');
  assert.equal(await p.evaluate(() => localStorage.getItem('kriya-one.open-fullscreen-v2')), '1');
  await p.reload();
  await p.waitForSelector('[data-setting=this-device] input[name=open-fullscreen]:checked');
  await p.click('#one-engine');
  await p.waitForSelector('.one-menu [role=menuitemradio]');
  await p.waitForFunction(() => !!document.fullscreenElement);
  await p.keyboard.press('Escape');
  await p.evaluate(() => document.exitFullscreen().catch(() => {}));
  await p.uncheck('[data-setting=this-device] input[name=open-fullscreen]');
  await p.close();
});

// The installed app's title bar (Window Controls Overlay). Headless Chromium has neither an app window nor WCO, so
// navigator.windowControlsOverlay and (display-mode: standalone) are stood in for before the page's scripts run.
async function wcoPage(o: { visible: boolean; rect?: { x: number; y: number; width: number; height: number } }) {
  const p = await ctx.newPage();
  await p.addInitScript((o) => {
    const listeners: Array<(e: Event) => void> = [];
    const w = {
      visible: o.visible,
      getTitlebarAreaRect: () => (w.visible ? o.rect : { x: 0, y: 0, width: 0, height: 0 }),
      addEventListener: (t: string, f: (e: Event) => void) => t === 'geometrychange' && listeners.push(f),
      removeEventListener() {},
    };
    Object.defineProperty(navigator, 'windowControlsOverlay', { value: w, configurable: true });
    (window as any).__wco = (visible: boolean, rect?: typeof o.rect) => {
      w.visible = visible;
      if (rect) o.rect = rect;
      for (const f of listeners) f(new Event('geometrychange'));
    };
    const mm = window.matchMedia.bind(window);
    window.matchMedia = (q: string) => (q === '(display-mode: standalone)' ? ({ matches: !w.visible, media: q, addEventListener() {}, removeEventListener() {} } as any) : mm(q));
  }, o);
  return p;
}

test('the installed app: a one-time tip to hide the title bar; with it hidden the header keeps clear of the window buttons', { skip }, async () => {
  // A fresh browser profile for the tip's once-only memory.
  await page.evaluate(() => localStorage.removeItem('kriya-one.wco-tip'));
  // Windows / Linux: the window's buttons on the right (the title bar area ends 140 px before the edge).
  const p = await wcoPage({ visible: false, rect: { x: 0, y: 0, width: 1060, height: 33 } });
  await p.goto(`${BASE}/setup`);
  await p.waitForSelector('#one-wco-tip');
  assert.equal((await p.textContent('#one-wco-tip span'))!.trim(), 'Tip: click ⌃ in the title bar to hide it and give Kriya more room');
  assert.equal(await p.evaluate(() => document.documentElement.dataset.wco), 'off');
  // The user hides the title bar: the tip goes, the header takes the title bar's place, clear of the buttons.
  await p.evaluate(() => (window as any).__wco(true));
  await p.waitForSelector('#one-wco-tip', { state: 'detached' });
  const right = await p.evaluate(() => {
    const hd = document.querySelector('header.top')!;
    const cs = getComputedStyle(hd);
    return { wco: document.documentElement.dataset.wco, tbw: getComputedStyle(document.documentElement).getPropertyValue('--tb-w').trim(), padR: parseFloat(cs.paddingRight), padL: parseFloat(cs.paddingLeft), drag: cs.getPropertyValue('app-region') || (cs as any).webkitAppRegion, btnDrag: getComputedStyle(hd.querySelector('button')!).getPropertyValue('app-region'), lastRight: Math.max(...[...hd.querySelectorAll('button:not([hidden]), a')].map((e) => e.getBoundingClientRect().right).filter((x) => x > 0)), w: innerWidth };
  });
  assert.equal(right.wco, 'on');
  assert.equal(right.tbw, '1060px');
  assert.ok(right.padR >= right.w - 1060, `padding-right ${right.padR} clears the buttons (${right.w - 1060} px)`);
  assert.ok(right.lastRight <= 1060, `the header's last control ends at ${right.lastRight}, left of the window buttons`);
  assert.equal(right.drag, 'drag');
  assert.equal(right.btnDrag, 'no-drag');
  // macOS: the traffic lights on the left; a geometrychange moves the header's start past them.
  await p.evaluate(() => (window as any).__wco(true, { x: 78, y: 0, width: 1122, height: 28 }));
  const left = await p.evaluate(() => parseFloat(getComputedStyle(document.querySelector('header.top')!).paddingLeft));
  assert.ok(left >= 78, `padding-left ${left} clears the traffic lights`);
  await p.close();
  // Once: the next start shows no tip.
  const q = await wcoPage({ visible: false, rect: { x: 0, y: 0, width: 1060, height: 33 } });
  await q.goto(`${BASE}/setup`);
  await q.waitForSelector('#one-engine:not([hidden])');
  assert.equal(await q.locator('#one-wco-tip').count(), 0, 'shown once');
  await q.close();
  // Dismissible: × removes it.
  await page.evaluate(() => localStorage.removeItem('kriya-one.wco-tip'));
  const d = await wcoPage({ visible: false });
  await d.goto(`${BASE}/`);
  await d.waitForSelector('#one-wco-tip');
  await d.click('#one-wco-tip .one-wco-tip-x');
  await d.waitForSelector('#one-wco-tip', { state: 'detached' });
  await d.close();
  // Not an installed app (a browser tab: no WCO): never a tip.
  await page.evaluate(() => localStorage.removeItem('kriya-one.wco-tip'));
  const t = await ctx.newPage();
  await t.goto(`${BASE}/setup`);
  await t.waitForSelector('#one-engine:not([hidden])');
  assert.equal(await t.locator('#one-wco-tip').count(), 0);
  await t.close();
});

test('the server down: a page load shows the offline page', { skip }, async () => {
  await stop();
  const r = await page.goto(`${BASE}/setup`);
  assert.equal(r?.status(), 503);
  assert.match(await page.textContent('h1') ?? '', /Kriya One is not reachable/);
  await start();
  assert.deepEqual(errors, []);
});
