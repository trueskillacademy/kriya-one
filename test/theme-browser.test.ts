import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { ratio } from './contrast-lib.ts';
import { chooseClassic } from './welcome.ts';
import { ownHome } from './ownhome.ts';

// Kriya One 0.4.14 in a real Chromium against the real server (KRIYA_MODE=one, no agents):
// UI3  a light computer gets the light theme (sign-in, setup, the panel, Help) until the user picks one, and the pages
//      follow the computer switching light / dark at once, without a reload;
// UI2  the theme picker on the setup's first page after the password and in Settings → Appearance (Follow my system,
//      Light, Dark, High-contrast light, High-contrast dark); a pick is kept for the user (one.json) and wins on a new
//      device; the chat's small labels and the canvas toolbar's Open / Reload read at AA (AAA in high contrast);
//      the installed app opens on the light page colour;
// upgrade: a browser that picked Dark in 0.4.13 keeps Dark, and it becomes the user's choice.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-theme-browser-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://localhost:${PORT}`;
const SOCKET = `upa-test-theme-${PORT}`;
const PASSWORD = 'theme browser password';
const FAKE = path.join(ROOT, 'fake-agy.sh');
fs.writeFileSync(FAKE, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
const NAV = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' };

let server: ChildProcess | null = null;
let out = '';
let browser: Browser;
let ctx: BrowserContext;
let page: Page;
const errors: string[] = [];
let code = '';
let cookies: Awaited<ReturnType<BrowserContext['cookies']>> = [];

const LIGHT_BG = 'rgb(246, 248, 252)'; // brands/kriya/tokens.css --ts-bg, light
const DARK_BG = 'rgb(8, 9, 12)'; //                              dark
const HC_DARK_BG = 'rgb(0, 0, 0)';

before(async () => {
  if (skip) return;
  chooseClassic(HOME);
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET, UPA_MASTER_HARNESS: 'agy', UPA_AGY_BIN: FAKE, UPA_AGY_HOME: path.join(ROOT, 'agyhome') };
  for (const k of ['UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'UPA_BRAND']) delete env[k];
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  code = out.match(/setup code: ([\w-]+)/)?.[1] ?? '';
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
  await ctx.route(/huggingface\.co|\/voice-models\//, () => {});
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${page.url()}: ${e.message}`));
});

after(async () => {
  await ctx?.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});

/** What <html> says and the page's background, once the page has loaded. */
const look = (p: Page) =>
  p.evaluate(() => ({
    theme: document.documentElement.dataset.theme ?? 'system',
    contrast: document.documentElement.dataset.contrast ?? '',
    bg: getComputedStyle(document.body).backgroundColor,
    scheme: (document.querySelector('meta[name="color-scheme"]') as HTMLMetaElement | null)?.content ?? '',
    mode: (window as any).TSKit?.mode?.() ?? null,
  }));

const panelToken = async (p: Page) => (await p.request.get(`${BASE}/setup`, { headers: NAV }).then((x) => x.text())).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
const savedTheme = async (p: Page) => (await (await p.request.get(`${BASE}/api/one/appearance`)).json()) as { theme: string; chosen: boolean };

/** A new browser (no localStorage), signed in as the user, on a light or dark computer. */
async function freshContext(colorScheme: 'light' | 'dark', storage: Record<string, string> = {}) {
  const c = await browser.newContext({
    viewport: { width: 1280, height: 800 }, colorScheme,
    storageState: { cookies, origins: Object.keys(storage).length ? [{ origin: BASE, localStorage: Object.entries(storage).map(([name, value]) => ({ name, value })) }] : [] },
  });
  await c.route(/huggingface\.co|\/voice-models\//, () => {});
  const p = await c.newPage();
  p.on('pageerror', (e) => errors.push(`${p.url()}: ${e.message}`));
  return { c, p };
}

test('UI3: on a light computer the sign-in and setup pages are light (nothing picked)', { skip }, async () => {
  for (const at of ['/login', `/setup?code=${code}`]) {
    await page.goto(BASE + at, { waitUntil: 'load' });
    const l = await look(page);
    assert.equal(l.theme, 'system', at);
    assert.equal(l.bg, LIGHT_BG, at);
  }
  // The password, then signed in.
  const r = await page.request.post(`${BASE}/api/one/setup/password`, { headers: { 'x-upa-panel': await panelToken(page) }, data: { code, password: PASSWORD } });
  assert.equal(r.status(), 200);
  await page.goto(`${BASE}/login`);
  await page.fill('input[name=password]', PASSWORD);
  await page.press('input[name=password]', 'Enter');
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { waitUntil: 'commit' });
  cookies = await ctx.cookies();
});

test('UI2: the setup\'s first page after the password offers the five themes, Follow my system picked', { skip }, async () => {
  await page.goto(`${BASE}/setup`, { waitUntil: 'load' });
  await page.waitForSelector('[data-setting="theme"] input[name="ui-theme"]');
  assert.match(await page.textContent('[data-setting="theme"] h2') ?? '', /Choose your look/);
  const opts = await page.$$eval('[data-setting="theme"] input[name="ui-theme"]', (l) => l.map((i) => ({ v: (i as HTMLInputElement).value, on: (i as HTMLInputElement).checked })));
  assert.deepEqual(opts.map((o) => o.v), ['system', 'light', 'dark', 'hc-light', 'hc-dark']);
  assert.deepEqual(opts.filter((o) => o.on).map((o) => o.v), ['system']);
  assert.equal((await savedTheme(page)).chosen, false, 'nothing kept before a pick');
  // Finish the setup (the panel needs it).
  const f = await page.request.post(`${BASE}/api/one/setup/finish`, { headers: { 'x-upa-panel': await panelToken(page) }, data: {} });
  assert.ok(f.ok(), `finish: ${f.status()}`);
});

test('UI3: the panel and Help are light on a light computer, and follow it to dark and back without a reload', { skip }, async () => {
  for (const at of ['/', '/help']) {
    await page.goto(BASE + at, { waitUntil: 'load' });
    const l = await look(page);
    assert.deepEqual({ theme: l.theme, bg: l.bg, scheme: l.scheme }, { theme: 'system', bg: LIGHT_BG, scheme: 'light dark' }, at);
  }
  await page.goto(`${BASE}/`, { waitUntil: 'load' });
  const nav = await page.evaluate(() => performance.getEntriesByType('navigation').length);
  await page.evaluate(() => ((window as any).__same = 1));
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForFunction((bg) => getComputedStyle(document.body).backgroundColor === bg, DARK_BG);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForFunction((bg) => getComputedStyle(document.body).backgroundColor === bg, LIGHT_BG);
  assert.equal(await page.evaluate(() => (window as any).__same), 1, 'the same page: no reload');
  assert.equal(await page.evaluate(() => performance.getEntriesByType('navigation').length), nav);
  // A dark computer from the start: dark at first paint.
  const { c, p } = await freshContext('dark');
  await p.goto(`${BASE}/`, { waitUntil: 'load' });
  assert.equal((await look(p)).bg, DARK_BG);
  await c.close();
});

test('upgrade from 0.4.13: a browser that picked Dark keeps it, and it becomes the user\'s choice', { skip }, async () => {
  assert.equal((await savedTheme(page)).chosen, false);
  const { c, p } = await freshContext('light', { 'ts-theme': 'dark' });
  await p.goto(`${BASE}/`, { waitUntil: 'load' });
  assert.equal((await look(p)).bg, DARK_BG);
  await p.waitForFunction(async () => (await (await fetch('/api/one/appearance')).json()).theme === 'dark');
  await c.close();
  // Back to nothing picked, as the user (Follow my system), for the tests after.
  await page.goto(`${BASE}/setup#settings/appearance/theme`, { waitUntil: 'load' });
  await page.click('[data-theme-option="system"]');
  await page.waitForFunction(async () => (await (await fetch('/api/one/appearance')).json()).theme === 'system');
});

test('UI2: Settings → Appearance: High-contrast dark applies at once, is kept for the user, and wins on a new device', { skip }, async () => {
  await page.goto(`${BASE}/setup#settings/appearance/theme`, { waitUntil: 'load' });
  await page.waitForSelector('[data-setting="theme"] [data-theme-option="hc-dark"]');
  await page.click('[data-theme-option="hc-dark"]');
  const l = await look(page);
  assert.deepEqual({ theme: l.theme, contrast: l.contrast, bg: l.bg, scheme: l.scheme }, { theme: 'dark', contrast: 'more', bg: HC_DARK_BG, scheme: 'dark' });
  await page.waitForFunction(async () => (await (await fetch('/api/one/appearance')).json()).theme === 'hc-dark');
  // In one.json, so a restart or an upgrade keeps it.
  const oneJson = fs.readFileSync(findFile(HOME, 'one.json'), 'utf8');
  assert.equal(JSON.parse(oneJson).appearance?.theme, 'hc-dark');
  // Another device (a new browser, a light computer): high-contrast dark at first paint, on the panel and Help.
  const { c, p } = await freshContext('light');
  for (const at of ['/', '/help', '/setup']) {
    await p.goto(BASE + at, { waitUntil: 'domcontentloaded' });
    const m = await look(p);
    assert.deepEqual({ mode: m.mode, bg: m.bg }, { mode: 'hc-dark', bg: HC_DARK_BG }, at);
  }
  // Its sign-in page too (this browser's copy, once it has seen it).
  await c.clearCookies();
  const q = await c.newPage();
  await q.goto(`${BASE}/login`, { waitUntil: 'load' });
  assert.deepEqual(await q.evaluate(() => [document.documentElement.dataset.theme, document.documentElement.dataset.contrast, getComputedStyle(document.body).backgroundColor]), ['dark', 'more', HC_DARK_BG]);
  await c.close();
});

test('UI2: the chat\'s small labels and the canvas toolbar\'s Open / Reload are readable in every theme', { skip }, async () => {
  await page.goto(`${BASE}/`, { waitUntil: 'load' });
  // The founder's two: "background update" and the time on an assistant message; Open and Reload over a canvas item.
  // (Put in and measured in one go for each theme: the panel redraws its lists.)
  const measure = () => page.evaluate(() => {
    for (const id of ['t-msg', 't-bar']) document.getElementById(id)?.remove();
    const m = document.createElement('div');
    m.className = 'msg assistant';
    m.id = 't-msg';
    m.innerHTML = '<div class="from"><span class="who">assistant</span><span class="what" id="t-what">background update</span><time id="t-time">12:04</time></div><div class="md">Hi</div>';
    document.getElementById('messages')!.append(m);
    const bar = document.createElement('div');
    bar.className = 'item-bar';
    bar.id = 't-bar';
    bar.innerHTML = '<span class="kind">url</span><span class="t">A page</span><button class="ghost icon-btn" id="t-reload">Reload</button><a class="open small" id="t-open" href="#">Open</a>';
    document.getElementById('canvas-body')!.append(bar);
    return ['t-what', 't-time', 't-reload', 't-open'].map((id) => {
      const el = document.getElementById(id)!;
      let bg = 'rgba(0, 0, 0, 0)';
      for (let e: Element | null = el; e; e = e.parentElement) {
        const b = getComputedStyle(e).backgroundColor;
        if (!/rgba\(.*, 0\)$/.test(b)) { bg = b; break; }
      }
      let alpha = 1;
      for (let e: Element | null = el; e; e = e.parentElement) alpha *= Number(getComputedStyle(e).opacity);
      return { id, fg: getComputedStyle(el).color, bg, alpha };
    });
  });
  const fails: string[] = [];
  for (const mode of ['light', 'dark', 'hc-light', 'hc-dark']) {
    await page.evaluate((m) => (window as any).TSKit.setMode(m), mode);
    for (const c of await measure()) {
      const id = c.id;
      const fg = c.fg.replace(/^rgb\((.*)\)$/, `rgba($1, ${c.alpha})`);
      const r = ratio(fg, c.bg);
      const min = mode.startsWith('hc-') ? 7 : 4.5;
      if (!(r >= min)) fails.push(`${mode} #${id}: ${c.fg} (opacity ${c.alpha}) on ${c.bg} is ${r.toFixed(2)}:1 < ${min}`);
    }
  }
  await page.evaluate(() => (window as any).TSKit.setMode('system'));
  assert.deepEqual(fails, []);
});

test('UI3: the installed app opens on the light page colour (the dark one on a dark computer)', { skip }, async () => {
  const m = await (await page.request.get(`${BASE}/manifest.webmanifest`)).json();
  assert.equal(m.background_color.toUpperCase(), '#F6F8FC');
  assert.equal(m.user_preferences?.color_scheme_dark?.background_color?.toUpperCase(), '#08090C');
});

test('no page errors', { skip }, () => assert.deepEqual(errors, []));

function findFile(dir: string, name: string): string {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isFile() && e.name === name) return p;
    if (e.isDirectory()) {
      const f = (() => { try { return findFile(p, name); } catch { return ''; } })();
      if (f) return f;
    }
  }
  throw new Error(`${name} not under ${dir}`);
}
