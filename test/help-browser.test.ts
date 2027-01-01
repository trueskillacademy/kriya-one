import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { chooseClassic } from './welcome.ts';
import { ownHome } from './ownhome.ts';

// Kriya One's in-app Help (web/help/, server/help.ts) in a real Chromium against the real server (KRIYA_MODE=one, no
// agents): the Help button sits next to Settings and is highlighted on a fresh install; opening it shows the 10 steps
// with their screenshots, and from then on the highlight is gone for that user (after a reload, in another browser);
// a "Try" prompt lands in the message box; Esc closes Help (and doesn't reach the chat); the guide has its table of
// contents and its links stay inside Help; search finds a step; a help link in a reply and the agent's help_lookup
// (open: true) open Help at that section; /help is a page of its own; dark theme and a phone's width.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-help-browser-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://localhost:${PORT}`;
const SOCKET = `upa-test-help-${PORT}`;
const PASSWORD = 'help browser password';
const TOKEN = 'help-browser-master-token';

const FAKE = path.join(ROOT, 'fake-claude.mjs');
fs.writeFileSync(FAKE, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.302 (Claude Code)'); process.exit(0); }\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
const CLAUDE_DIR = path.join(ROOT, 'claude');
fs.mkdirSync(CLAUDE_DIR, { recursive: true });
fs.writeFileSync(path.join(CLAUDE_DIR, '.credentials.json'), '{"fake":true}');
// The master's token (help_lookup is a master verb), and a reply that links a help section.
fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
fs.writeFileSync(path.join(HOME, 'state', 'chat.jsonl'), JSON.stringify({ id: 'mhelp1', ts: new Date().toISOString(), role: 'assistant', text: 'Approvals are explained here: [Approvals](/help#approvals).' }) + '\n');

let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let browser: Browser;
let ctx: BrowserContext;
let page: Page;
const errors: string[] = [];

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
const highlight = async () => (await (await fetch(`${BASE}/api/help`, { headers: { cookie } })).json()).highlight;

async function signIn(c: BrowserContext) {
  const p = await c.newPage();
  p.on('pageerror', (e) => errors.push(`${p.url()}: ${e.message}`));
  await p.goto(`${BASE}/login`);
  await p.fill('input[type=password]', PASSWORD);
  await p.press('input[type=password]', 'Enter');
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  return p;
}
async function chat(p: Page) {
  await p.goto(`${BASE}/`);
  await p.waitForSelector('#btn-help', { timeout: 30_000 });
}

before(async () => {
  if (skip) return;
  chooseClassic(HOME);
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_CLAUDE_BIN: FAKE, CLAUDE_CONFIG_DIR: CLAUDE_DIR, UPA_TMUX_SOCKET: SOCKET };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN']) delete env[k];
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  await post('/api/one/setup/password', { code: out.match(/setup code: ([\w-]+)/)?.[1], password: PASSWORD });
  await post('/api/one/setup/finish', {});
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  page = await signIn(ctx);
});

after(async () => {
  await ctx?.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});

test('a fresh install: the Help button next to Settings, highlighted', { skip }, async () => {
  assert.equal(await highlight(), true);
  await chat(page);
  await page.waitForSelector('#btn-help.fresh');
  assert.equal(await page.evaluate(() => document.getElementById('btn-help')!.previousElementSibling?.id), 'btn-voice-opts', 'right after Settings');
  assert.equal(await page.getAttribute('#btn-help', 'aria-label'), 'Help (new: start here)');
  const dot = await page.evaluate(() => getComputedStyle(document.getElementById('btn-help')!, '::after').content);
  assert.notEqual(dot, 'none', 'the dot is drawn');
});

test('opening Help: the 10 steps with screenshots, and the highlight is gone for good', { skip }, async () => {
  await page.click('#btn-help');
  await page.waitForSelector('.help-sheet .help-step');
  assert.equal(await page.locator('.help-step').count(), 10);
  assert.equal(await page.locator('.help-step .help-try').count(), 10, 'a prompt to try in every step');
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.help-step img')].slice(0, 2).every((i) => i.complete && i.naturalWidth === 1440));
  for (const src of await page.$$eval('.help-step img', (l) => l.map((i) => (i as HTMLImageElement).src))) {
    const r = await fetch(src, { headers: { cookie } });
    assert.equal(r.status, 200, src);
    assert.equal(r.headers.get('content-type'), 'image/webp', src);
  }
  assert.match((await page.textContent('#help-step-talk'))!, /F8/);
  assert.equal(await page.locator('a.help-all').textContent().then((t) => t!.includes('All features (detailed guide)')), true);
  assert.equal(await page.locator('#btn-help.fresh').count(), 0, 'no highlight once opened');
  for (let i = 0; i < 50 && (await highlight()); i++) await page.waitForTimeout(100);
  assert.equal(await highlight(), false, 'the server keeps it');
  // Esc closes Help, and only Help.
  await page.keyboard.press('Escape');
  await page.waitForSelector('.help-sheet', { state: 'detached' });
  await page.reload();
  await page.waitForSelector('#btn-help');
  await page.waitForTimeout(500);
  assert.equal(await page.locator('#btn-help.fresh').count(), 0, 'not after a reload');
  const other = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  const p2 = await signIn(other);
  await chat(p2);
  await p2.waitForTimeout(500);
  assert.equal(await p2.locator('#btn-help.fresh').count(), 0, 'nor in another browser of the same user');
  await other.close();
});

test('a "Try" prompt goes to the message box', { skip }, async () => {
  await page.click('#btn-help');
  await page.locator('#help-step-memory .help-try').click();
  await page.waitForSelector('.help-sheet', { state: 'detached' });
  assert.equal(await page.inputValue('#input'), 'Remember that I prefer short answers with bullet points.');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'input');
  await page.fill('#input', '');
});

test('the guide: a table of contents, sections, links inside Help, search', { skip }, async () => {
  await page.click('#btn-help');
  await page.click('.help-tab[data-view=guide]');
  await page.waitForSelector('.help-toc a');
  const toc = await page.$$eval('.help-toc > ol > li > a', (l) => l.map((a) => a.textContent));
  assert.ok(toc.length >= 12, `${toc.length} sections`);
  for (const t of ['The screen', 'Chat', 'Talk and voice', 'Canvas', 'Approvals', 'Memory', 'Files and Outputs', 'Skills', 'Workers', 'Settings', 'Devices', 'Keyboard shortcuts']) assert.ok(toc.includes(t), t);
  await page.click('.help-toc a[href="/help#memory"]');
  await page.waitForFunction(() => { const r = document.getElementById('help-memory')!.getBoundingClientRect(); return r.top >= 0 && r.top < 300; });
  assert.equal(new URL(page.url()).pathname, '/', 'a guide link stays in Help');
  // A link inside a section stays in Help too ("Start with Getting started").
  await page.locator('#help-intro a[href="/help"]').first().click();
  await page.waitForSelector('.help-step');
  await page.fill('.help-search-in', 'talk');
  await page.waitForSelector('.help-hits a');
  assert.ok((await page.$$eval('.help-hits a', (l) => l.map((a) => a.getAttribute('href')))).includes('/help#step-talk'));
  await page.locator('.help-hits a[href="/help#step-talk"]').click();
  await page.waitForSelector('#help-step-talk');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.help-sheet', { state: 'detached' });
});

test('a help link in a reply, and the agent\'s help_lookup, open Help at that section', { skip }, async () => {
  await page.locator('#messages a[href="/help#approvals"]').click();
  await page.waitForSelector('.help-sheet #help-approvals');
  assert.equal(new URL(page.url()).pathname, '/');
  await page.keyboard.press('Escape');
  const r = await fetch(`${BASE}/api/agent/help_lookup`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ query: 'how do I see my memory', open: true }) });
  const j = await r.json();
  assert.equal(r.status, 200, JSON.stringify(j));
  assert.ok(j.results.length >= 1 && /^\/help#/.test(j.opened), JSON.stringify(j));
  const id = j.opened.slice('/help#'.length);
  await page.waitForSelector(`.help-sheet #help-${id}`);
  await page.keyboard.press('Escape');
});

test('/help as a page: a section by its address, light and dark', { skip }, async () => {
  const p = await ctx.newPage();
  await p.goto(`${BASE}/help#keyboard-shortcuts`);
  await p.waitForSelector('#help-keyboard-shortcuts');
  assert.match(await p.title(), /^Help · /);
  assert.match((await p.textContent('#help-keyboard-shortcuts'))!, /F8/);
  const bg = () => p.evaluate(() => getComputedStyle(document.querySelector('.help-head')!).backgroundColor);
  const light = await bg();
  await p.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  const dark = await bg();
  assert.notEqual(light, dark, `the theme changes it (${light} → ${dark})`);
  const lum = (c: string) => c.match(/\d+(\.\d+)?/g)!.slice(0, 3).map(Number).reduce((a, b) => a + b, 0);
  assert.ok(lum(dark) < lum(light), 'dark is darker');
  await p.close();
});

test('on a phone: Help fills the screen, one column', { skip }, async () => {
  const m = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, storageState: await ctx.storageState() });
  const p = await m.newPage();
  await chat(p);
  await p.click('#btn-help');
  await p.waitForSelector('.help-step img');
  const w = await p.evaluate(() => document.querySelector('.help-sheet')!.getBoundingClientRect().width);
  assert.equal(Math.round(w), 390);
  const img = await p.evaluate(() => document.querySelector('.help-step img')!.getBoundingClientRect().width);
  assert.ok(img > 300, `the screenshot is the card's width (${img})`);
  const on = await p.evaluate(() => getComputedStyle(document.querySelector('.help-tab.on')!).backgroundColor);
  const off = await p.evaluate(() => getComputedStyle(document.querySelector('.help-tab:not(.on)')!).backgroundColor);
  assert.notEqual(on, off, 'the selected tab shows');
  await m.close();
  assert.deepEqual(errors, []);
});

test('offline: with the server down, the help still opens (the service worker kept it)', { skip }, async () => {
  const c = await browser.newContext({ viewport: { width: 1200, height: 800 }, storageState: await ctx.storageState() });
  const p = await c.newPage();
  p.on('pageerror', (e) => errors.push(`${p.url()}: ${e.message}`));
  for (let i = 0; i < 40; i++) {
    await p.goto(`${BASE}/`);
    if (await p.evaluate(() => !!navigator.serviceWorker.controller)) break;
    await p.waitForTimeout(250);
  }
  assert.ok(await p.evaluate(() => !!navigator.serviceWorker.controller), 'the service worker controls the page');
  await p.waitForSelector('#btn-help');
  await p.click('#btn-help');
  await p.waitForSelector('.help-step');
  // keepOffline loads the rest; wait until the cache has the page, the guide and every screenshot.
  // (Polled here: waitForFunction doesn't wait for an async predicate's promise.)
  const kept = () => p.evaluate(async () => (await (await caches.open('kriya-help-v1')).keys()).map((r) => new URL(r.url).pathname));
  let keys: string[] = [];
  for (let i = 0; i < 100; i++) {
    keys = await kept();
    if (keys.includes('/help') && keys.includes('/ui/help/guide.md') && new Set(keys.filter((k) => k.endsWith('.webp'))).size === 10) break;
    await p.waitForTimeout(200);
  }
  assert.equal(new Set(keys.filter((k) => k.endsWith('.webp'))).size, 10, `every screenshot is kept: ${keys.join(' ')}`);
  await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  server = null;
  const failed: string[] = [];
  p.on('requestfailed', (r) => failed.push(r.url()));
  p.on('console', (m) => m.type() === 'error' && failed.push(m.text()));
  await p.goto(`${BASE}/help#memory`);
  await p.waitForSelector('#help-memory', { timeout: 8000 }).catch(async (e) => { throw new Error(`${e.message}\n${failed.join('\n')}\n${(await p.content()).slice(0, 1500)}`); });
  await p.goto(`${BASE}/help`);
  await p.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.help-step img')].length === 10);
  await p.locator('#help-step-devices img').scrollIntoViewIfNeeded();
  await p.waitForFunction(() => (document.querySelector('#help-step-devices img') as HTMLImageElement).naturalWidth === 1440, null, { timeout: 10_000 }).catch(async (e) => {
    const info = await p.evaluate(async () => {
      const i = document.querySelector('#help-step-devices img') as HTMLImageElement;
      const keys = (await (await caches.open('kriya-help-v1')).keys()).map((r) => new URL(r.url).pathname);
      return JSON.stringify({ src: i.src, complete: i.complete, w: i.naturalWidth, keys, sw: !!navigator.serviceWorker.controller });
    });
    throw new Error(`the screenshot offline: ${e.message}\n${info}\n${failed.join('\n')}`);
  });
  // Another page: the offline page, which links the help.
  await p.goto(`${BASE}/`);
  await p.waitForSelector('text=Kriya One is not reachable');
  assert.equal(await p.locator('a[href="/help"]').count(), 1);
  await c.close();
  assert.deepEqual(errors, []);
});
