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

// Kriya One 0.4.4 (the founder's first-use notes) in a real Chromium against the real server (KRIYA_MODE=one, the
// master on Antigravity's gemini-4-hydrogen-low, no agents):
// U5  the engine chip is the engine's logo and "Hydrogen · low"; the full name slides out on hover; Restart, spoken
//     replies, beeps and the theme are in the ⋯ menu (and work from there), Help, Settings and the chips stay;
// U7  Talk is the mic in the message box, left of Send; setMicState drives its state; the chat column keeps its width;
//     while speech recognition loads (U8, web/voicestatus.js) the mic shows loading and says why, and the bar's voice
//     dot agrees (the voice weights are held at the network in this context, so the loading state stays put);
// U1  the password fields have an eye (setup, sign-in, change password).

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-topbar-browser-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://localhost:${PORT}`;
const SOCKET = `upa-test-topbar-${PORT}`;
const PASSWORD = 'top bar browser password';
const FAKE = path.join(ROOT, 'fake-agy.sh');
// `agy models` answers with 0.4.4's list; anything else (the usage, a turn) fails at once.
fs.writeFileSync(FAKE, `#!/bin/sh\nif [ "$1" = models ]; then cat ${JSON.stringify(path.join(import.meta.dirname, 'fixtures', 'agy', 'models-0.4.4.txt'))}; exit 0; fi\nexit 1\n`, { mode: 0o755 });
fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });

let server: ChildProcess | null = null;
let out = '';
let browser: Browser;
let ctx: BrowserContext;
let page: Page;
const errors: string[] = [];
let code = '';

function navigate(p: string, cookie = ''): Promise<string> {
  return new Promise((resolve, reject) =>
    http.get(BASE + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
      let s = '';
      r.setEncoding('utf8');
      r.on('data', (c) => (s += c));
      r.on('end', () => resolve(s));
    }).on('error', reject));
}

before(async () => {
  if (skip) return;
  chooseClassic(HOME);
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET, UPA_MASTER_HARNESS: 'agy', UPA_MASTER_HARNESS_MODEL: 'gemini-4-hydrogen-low', UPA_AGY_BIN: FAKE, UPA_AGY_HOME: path.join(ROOT, 'agyhome') };
  for (const k of ['UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN']) delete env[k];
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  code = out.match(/setup code: ([\w-]+)/)?.[1] ?? '';
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  // The in-browser voice's weights never arrive here: speech recognition stays "loading" (U8 → the mic, below).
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

/** The eye next to `input` shows the password, and hides it again. */
async function eye(p: Page, input: string) {
  // Settings: the field and its eye in a .pw-wrap; the sign-in page: the form's one eye (after Sign in).
  const wrapped = p.locator(`.pw-wrap:has(${input}) .pw-eye`);
  const btn = (await wrapped.count()) ? wrapped : p.locator(`form:has(${input}) .pw-eye`);
  assert.equal(await p.getAttribute(input, 'type'), 'password');
  assert.equal(await btn.getAttribute('aria-label'), 'Show password');
  await btn.click();
  assert.equal(await p.getAttribute(input, 'type'), 'text', `${input}: shown`);
  assert.equal(await btn.getAttribute('aria-pressed'), 'true');
  assert.equal(await btn.getAttribute('aria-label'), 'Hide password');
  await btn.click();
  assert.equal(await p.getAttribute(input, 'type'), 'password', `${input}: hidden again`);
}

test('U1: setup "Choose a password" has an eye on both fields', { skip }, async () => {
  await page.goto(`${BASE}/setup?code=${code}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('input[name=password2]');
  await page.fill('input[name=password]', PASSWORD);
  await page.fill('input[name=password2]', PASSWORD);
  await eye(page, 'input[name=password]');
  await eye(page, 'input[name=password2]');
  // The password, set as the form would (its own flow is test/one*.test.ts's).
  const token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(`${BASE}/api/one/setup/password`, { method: 'POST', headers: { 'x-upa-panel': token, 'content-type': 'application/json' }, body: JSON.stringify({ code, password: PASSWORD }) });
  assert.equal(r.status, 200);
});

test('U1: the sign-in page has an eye, and signs in', { skip }, async () => {
  await ctx.clearCookies();
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await page.fill('input[name=password]', PASSWORD);
  await eye(page, 'input[name=password]');
  await page.press('input[name=password]', 'Enter');
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { waitUntil: 'commit' });
  // Finish the setup (the chat needs it).
  const token = (await page.request.get(`${BASE}/setup`, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' } }).then((x) => x.text())).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const f = await page.request.post(`${BASE}/api/one/setup/finish`, { headers: { 'x-upa-panel': token, 'content-type': 'application/json' }, data: {} });
  assert.ok(f.ok(), `finish: ${f.status()}`);
});

test('U1: change password has an eye on both fields', { skip }, async () => {
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.goto(`${BASE}/setup#settings/security/password`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('input[aria-label="Current password"]', { timeout: 15_000 }).catch(async (e) => {
    throw new Error(`${e.message}\n${page.url()}: ${(await page.locator('body').innerText()).slice(0, 400)}`);
  });
  await eye(page, 'input[aria-label="Current password"]');
  await eye(page, 'input[aria-label="New password"]');
});

test('U5: the engine chip is the logo and "Hydrogen · low"; the full name slides out on hover', { skip }, async () => {
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#one-engine:not([hidden]) .engine-logo-agy', { timeout: 30_000 });
  assert.equal((await page.textContent('#one-engine'))!.trim(), 'Hydrogen · low');
  assert.match((await page.getAttribute('#one-engine', 'aria-label'))!, /Antigravity · gemini-4-hydrogen-low, effort low/);
  assert.equal(await page.locator('#one-engine-full.show').count(), 0);
  await page.hover('#one-engine');
  await page.waitForSelector('#one-engine-full.show');
  assert.equal((await page.textContent('#one-engine-full'))!.trim(), 'Antigravity · gemini-4-hydrogen-low');
  await page.mouse.move(700, 500);
  await page.waitForSelector('#one-engine-full:not(.show)', { state: 'attached' });
});

test('U5: the short names of Antigravity\'s models, the orchestrators too (their ids as `agy models` lists them)', { skip }, async () => {
  const names = await page.evaluate(async () => {
    const { shortModel } = await import('/ui/onechrome.js' as any);
    const n = (model: string, effort = 'medium') => { const s = shortModel({ id: 'agy', model, effort }); return `${s.name}${s.effort ? ` · ${s.effort}` : ''}`; };
    return ['gemini-pro-orchestrator-neon', 'gemini-pro-orchestrator', 'gemini-pro-orchestrator-argon', 'Orchestrator (Neon)', 'gemini-4-hydrogen-low', 'gemini-3.8-flash-high', 'Gemini 4 Argon (XHigh)'].map((m) => n(m));
  });
  assert.deepEqual(names, ['Orchestrator Neon · medium', 'Orchestrator Carbon · medium', 'Orchestrator Argon · medium', 'Orchestrator Neon · medium', 'Hydrogen · low', 'Flash 3.8 · high', 'Argon · xhigh']);
});

test('U5: the bar keeps Help, Settings, the chips and the status dot; Restart, speaker, beeps and theme are in ⋯', { skip }, async () => {
  for (const id of ['btn-help', 'btn-voice-opts', 'one-engine', 'btn-interrupt']) assert.ok(await page.isVisible(`#${id}`), `${id} stays`);
  assert.ok(await page.isVisible('#master .pill'), 'the status dot');
  for (const id of ['btn-talk', 'btn-speak', 'btn-cue', 'btn-restart', 'btn-theme']) assert.equal(await page.isVisible(`#${id}`), false, `${id} left the bar`);
  await page.click('#btn-more');
  const items = await page.$$eval('.lp-menu [data-app]', (l) => l.map((b) => b.getAttribute('data-app')));
  // (0.4.7 N16: Install as app, in a browser tab; not in the installed app: test/appinstall-browser.test.ts.)
  // (T-VSC: VS Code, its folder picker: test/vscode-browser.test.ts.)
  // (0.4.11 KB1 / KB4: Keyboard shortcuts and Connect to Telegram: test/shortcuts-browser.test.ts.)
  assert.deepEqual(items, ['speak', 'beeps', 'theme', 'restart', 'vscode', 'shortcuts', 'telegram', 'install-app']);
  // Spoken replies off from the menu: the menu stays open, the switch shows it, the setting is kept.
  assert.equal(await page.getAttribute('[data-app="speak"]', 'aria-checked'), 'true');
  await page.click('[data-app="speak"]');
  assert.equal(await page.getAttribute('[data-app="speak"]', 'aria-checked'), 'false');
  assert.equal(await page.evaluate(() => localStorage.getItem('upa.speak')), '0');
  await page.click('[data-app="speak"]');
  // The theme: System → Light.
  assert.match((await page.textContent('[data-app="theme"]'))!, /Theme: System/);
  await page.click('[data-app="theme"]');
  assert.match((await page.textContent('[data-app="theme"]'))!, /Theme: Light/);
  await page.evaluate(() => (window as any).TSKit.setMode('system'));
  // Restart asks first (declined here).
  await page.click('[data-app="restart"]');
  assert.equal(await page.locator('.lp-menu').count(), 0, 'an action closes the menu');
  await page.locator('dialog.k-dialog[open] button', { hasText: 'Cancel' }).click();
});

test('U7: the mic sits in the message box, left of Send; setMicState drives it; the chat column keeps its width', { skip }, async () => {
  const mic = page.locator('#composer .prompt #btn-mic');
  assert.equal(await mic.count(), 1);
  const [m, s] = [await mic.boundingBox(), await page.locator('#send').boundingBox()];
  assert.ok(m && s && m.x + m.width <= s.x, 'left of Send');
  assert.equal(await page.evaluate(() => Math.round(document.getElementById('chat-pane')!.getBoundingClientRect().width)), 420, 'the chat column as before');
  // U8 wired into U7: speech recognition is loading, so the mic shows loading, says why, and the dot agrees.
  const deadline = Date.now() + 30_000;
  while ((await mic.getAttribute('data-state')) !== 'loading' && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
  assert.equal(await mic.getAttribute('data-state'), 'loading', 'the mic shows the voice loading');
  assert.match((await mic.getAttribute('title')) ?? '', /^Voice is loading(: \d+%)?: Speech recognition is (still loading|setting up|still setting up)/);
  const st = await page.evaluate(async () => {
    const vs = await import('/ui/voicestatus.js' as any);
    const { voice } = await import('/ui/voice.js' as any);
    return { st: vs.voiceStatusNow(), mic: vs.micState(vs.voiceStatusNow(), voice) };
  });
  assert.equal(st.st.engine, 'browser');
  assert.equal(st.mic.state, 'loading', 'the same as voicestatus says');
  assert.equal(await page.getAttribute('#voice-status', 'data-mic'), 'loading');
  assert.notEqual(await page.evaluate(() => getComputedStyle(document.getElementById('voice-status')!).backgroundColor), 'rgb(232, 163, 61)', 'blue, not the amber of a problem');
  // The hook itself.
  await page.evaluate(() => (window as any).kriyaMic.setMicState('ready'));
  assert.equal(await mic.getAttribute('data-state'), 'ready');
  await page.evaluate(() => (window as any).kriyaMic.setMicState('loading', 0.42));
  assert.equal(await mic.getAttribute('data-state'), 'loading');
  assert.equal(await mic.getAttribute('aria-label'), 'Voice is loading: 42%');
  assert.equal(await page.getAttribute('#voice-status', 'data-mic'), 'loading');
  await page.evaluate(() => (window as any).kriyaMic.setMicState('transcribing'));
  assert.equal(await mic.getAttribute('data-state'), 'transcribing');
  await page.evaluate(() => (window as any).kriyaMic.setMicState('bogus'));
  assert.equal(await mic.getAttribute('data-state'), 'transcribing', 'an unknown state is ignored');
  await page.evaluate(() => (window as any).kriyaMic.setMicState('ready'));
  assert.equal(await mic.getAttribute('data-state'), 'ready');
  assert.deepEqual(errors, []);
});

test('U5/U7 on a phone: the chip is the logo; a tap shows the full name, a second opens the menu', { skip }, async () => {
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark', storageState: await ctx.storageState() });
  const p = await c.newPage();
  await p.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('#one-engine:not([hidden])', { timeout: 30_000 });
  assert.equal(await p.isVisible('#one-engine .eng-short'), false);
  await p.tap('#one-engine');
  await p.waitForSelector('#one-engine-full.show');
  const r = await p.locator('#one-engine-full').boundingBox();
  assert.ok(r && r.x >= 0 && r.x + r.width <= 390, 'on screen');
  assert.equal(await p.locator('.one-menu').count(), 0);
  await p.tap('#one-engine');
  await p.waitForSelector('.one-menu');
  assert.ok(await p.isVisible('#composer #btn-mic'));
  await c.close();
});

test('U12: Devices has "Desktop and clicker" (install this app, add a machine), no Kriya Desktop pairing when none is connected', { skip }, async () => {
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.goto(`${BASE}/setup#settings/devices/desktop`, { waitUntil: 'domcontentloaded' });
  // SET2: "Add Kriya to your computer" in Express, "Desktop and clicker" in Advanced.
  await page.waitForSelector('#desktop-card h2', { timeout: 15_000 });
  assert.match((await page.textContent('#desktop-card h2'))!, /Desktop and clicker|Add Kriya to your computer/);
  const text = await page.textContent('#desktop-card');
  assert.match(text!, /Install this app/);
  assert.match(text!, /Add a machine/);
  assert.match(text!, /--clicker/);
  assert.equal(await page.getAttribute('#desktop-card a[href="#settings/devices/machines"]', 'href'), '#settings/devices/machines');
  await page.waitForTimeout(500); // the desktop status answered
  assert.equal(await page.locator('#desktop-card [data-legacy="desktop"]').count(), 0);
  assert.doesNotMatch((await page.textContent('#desktop-card'))!, /Pair Kriya Desktop/);
  assert.deepEqual(errors, []);
});

test('U12 / SET2: the retired Kriya Desktop pairing is gone, even while an old Kriya Desktop is still connected', { skip }, async () => {
  await page.route('**/api/one/desktop', (r) => r.fulfill({ json: { connected: true, desktops: [{ host: 'desk-pc', version: '0.9.1', os: 'win32', up: true, at: new Date().toISOString() }], code: null } }));
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.goto(`${BASE}/setup#settings/devices/desktop`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#desktop-card h2', { timeout: 15_000 });
  await page.waitForTimeout(500);
  assert.equal(await page.locator('#desktop-card [data-legacy="desktop"]').count(), 0);
  assert.doesNotMatch((await page.textContent('#desktop-card'))!, /Pair Kriya Desktop/);
  await page.unroute('**/api/one/desktop');
});
