import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
// @ts-expect-error: a plain .mjs fixture
import { start as fakeAnthropic } from './fixtures/fake-anthropic.mjs';
import { ownHome } from './ownhome.ts';

// Kriya One's Settings (web/one/shell.js, feedback.js, live.js) in a real Chromium on the real server: an action's
// result shows at the button that started it (Services → Test: on that row, and a toast); a live status update (a
// service going down, seen by the card's poll) changes the card in place while the page is scrolled and a field is
// being typed in: the same nodes, the scroll position, the focus and the typed text stay; the left nav navigates and
// marks aria-current (a strip on a phone); the search filters in the nav and on the home page; the header's save state.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-onesettings-inline-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-onesinline-${PORT}`;
const PASSWORD = 'settings inline password';

// Claude Code as the engine, signed in (so the engine card has nothing to wait for).
const FAKE = path.join(ROOT, 'fake-claude.mjs');
fs.writeFileSync(FAKE, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.302 (Claude Code)'); process.exit(0); }\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
const CLAUDE_DIR = path.join(ROOT, 'claude');
fs.mkdirSync(CLAUDE_DIR, { recursive: true });
fs.writeFileSync(path.join(CLAUDE_DIR, '.credentials.json'), '{"fake":true}');

// The cards of the settings page before the categories (97bc25f: every card at once, in this order; Kriya Desktop's
// card is "Desktop and clicker" since 0.4.4).
// (0.4.7: Engine is in Engines, the one card for the engines.)
// (0.4.12, UI1: "Other devices (HTTPS)" is "Open Kriya from other devices".)
const BEFORE = ['Name and brand', 'Voice', 'Vocabulary', 'Phone', 'Desktop and clicker', 'Machines', 'Secrets', 'Vault', 'One-time codes', 'Open Kriya from other devices', 'Automations', 'Task board', 'Password', 'Not in Kriya One yet'];
const SECTIONS = ['assistant', 'appearance', 'models', 'voice', 'devices', 'coach', 'accounts', 'security', 'work', 'code', 'system', 'later'];
// Cards added since, each in its category (the "next" batch: A Models & services, B Skills in Work, C Network in Devices, D Code & files).
const ADDED: Record<string, string> = { Services: 'models', 'Local models': 'models', Skills: 'work', Network: 'devices', 'This device': 'devices', 'Code tools': 'code', 'File search': 'code', 'Version and updates': 'system', 'Shared folders': 'system', Engines: 'assistant' };

// A text-to-speech server with voices (the Kriya speech protocol), and a local model behind Anthropic's API.
const ttsServer = () =>
  http.createServer((req, res) => {
    req.resume();
    if (req.url === '/health') return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}');
    if (req.url === '/v1/voices') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ voices: [{ id: 'Aria', gender: 'female' }, { id: 'Leo', gender: 'male' }, { id: 'Sofia', gender: 'female' }], default: 'Aria' }));
    if (req.url === '/v1/tts' && req.method === 'POST') return void req.on('end', () => res.writeHead(200, { 'content-type': 'audio/wav' }).end(Buffer.alloc(4000, 1)));
    res.writeHead(404, { 'content-type': 'application/json' }).end('{"detail":"Not Found"}');
  });
let tts = ttsServer();
let TTS_PORT = 0;
let llm: { port: number; close: () => Promise<void> };

let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let token = '';
let browser: Browser;
const contexts: BrowserContext[] = [];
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
  token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(BASE + p, { method: 'POST', headers: { ...(cookie ? { cookie } : {}), 'x-upa-panel': token, 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  assert.ok(r.status < 300, `${p}: ${r.status} ${await r.text()}`);
}

before(async () => {
  if (skip) return;
  await new Promise<void>((r) => tts.listen(0, '127.0.0.1', () => r()));
  TTS_PORT = (tts.address() as { port: number }).port;
  llm = await fakeAnthropic({ models: ['qwen3-coder:30b', 'gpt-oss:20b'] });
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_CLAUDE_BIN: FAKE, CLAUDE_CONFIG_DIR: CLAUDE_DIR, UPA_TMUX_SOCKET: SOCKET, KRIYA_ONE_HEALTH_MS: '1000' };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN']) delete env[k];
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([\w-]+)/)?.[1];
  assert.ok(code, 'the setup code in the log');
  await post('/api/one/setup/password', { code, password: PASSWORD });
  await post('/api/one/brand', { name: 'Asha', org: 'Acme Bakes' });
  await post('/api/one/setup/finish', {});
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
});

after(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  tts.close();
  await llm?.close();
  fs.rmSync(ROOT, { recursive: true, force: true });
});

async function signedIn(o: { dark?: boolean; phone?: boolean } = {}): Promise<Page> {
  const ctx = await browser.newContext({ viewport: o.phone ? { width: 390, height: 844 } : { width: 1280, height: 900 }, colorScheme: o.dark ? 'dark' : 'light', ...(o.phone ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}) });
  await ctx.grantPermissions(['microphone'], { origin: BASE });
  contexts.push(ctx);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${o.dark ? 'dark' : o.phone ? 'phone' : 'light'}: ${e.message}`));
  await p.goto(`${BASE}/login`);
  await p.fill('input[type=password]', PASSWORD);
  await p.press('input[type=password]', 'Enter');
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  return p;
}

test('Services → Test: the result on that same row, and a toast; an error too', { skip, timeout: 90_000 }, async () => {
  await post('/api/one/services', { url: `http://127.0.0.1:${TTS_PORT}`, kind: 'tts', label: 'Magpie' });
  await post('/api/one/services', { url: `http://127.0.0.1:${llm.port}`, label: 'Spark Ollama' });
  const p = await signedIn();
  await p.goto(`${BASE}/setup#settings/models`);
  const row = p.locator('li[data-service=llm]');
  await row.waitFor();
  const btn = row.locator('button[data-act=test]');
  await btn.click();
  const inline = row.locator('.k-status[data-for-action]');
  await inline.waitFor();
  await p.waitForFunction(() => /Spark Ollama: OK \(\d+ ms\)\./.test(document.querySelector('li[data-service=llm] .k-status[data-for-action]')?.textContent ?? ''));
  // Right after the button, in the row's actions: not at the bottom of the card.
  assert.ok(await inline.evaluate((s) => s.previousElementSibling?.matches('button[data-act=test]') && s.parentElement!.classList.contains('svc-acts')), 'next to Test');
  const [b, s] = [await btn.boundingBox(), await inline.boundingBox()];
  assert.ok(b && s && Math.abs(s.y - b.y) < 80, 'on the same row');
  assert.equal(await inline.getAttribute('data-status'), 'ok');
  assert.equal(await p.locator('li[data-service=tts] .k-status[data-for-action]').count(), 0, 'not on another row');
  await p.waitForSelector('.k-toast:has-text("Spark Ollama: OK")');
  assert.equal(await p.locator('#save-state').getAttribute('data-state'), 'saved');
  // A switch: its result at the switch.
  await p.locator('li[data-service=tts] [role=switch]').click();
  await p.waitForFunction(() => /Magpie is off\./.test(document.querySelector('li[data-service=tts] .svc-acts .k-status[data-for-action]')?.textContent ?? ''));
  assert.equal(await p.locator('.k-status[data-for-action]').count(), 1, 'one inline result at a time');
  await p.locator('li[data-service=tts] [role=switch]').click();
  await p.waitForFunction(() => /Magpie is on\./.test(document.querySelector('li[data-service=tts] .svc-acts .k-status[data-for-action]')?.textContent ?? ''));
  // Check, in the folded "Add a service": what is there shows under the button, the short of it at the button.
  await p.locator('details.svc-add > summary').click();
  await p.fill('input[name=svc-url]', '127.0.0.1:9');
  assert.equal(await p.locator('#save-state').getAttribute('data-state'), 'dirty', 'typed, not saved: the header says so');
  await p.click('button[data-act=check]');
  await p.waitForSelector('button[data-act=check] + .k-status[data-for-action]:not([data-status=busy])');
  await p.waitForSelector('[data-probe=bad]');
  assert.deepEqual(errors, []);
});

test('a live status update changes the card in place: scroll position, focus and typed text stay', { skip, timeout: 90_000 }, async () => {
  const p = await signedIn({ phone: false });
  await p.setViewportSize({ width: 1100, height: 500 });
  await p.goto(`${BASE}/setup#settings/models`);
  const row = p.locator('li[data-service=llm]');
  await row.locator('.k-chip[data-status=ok]').waitFor({ timeout: 20_000 });
  // Typing a token in the row, the page scrolled, the "Add a service" fold open with something typed in it.
  if (!(await p.locator('details.svc-add').evaluate((d) => (d as HTMLDetailsElement).open))) await p.locator('details.svc-add > summary').click();
  await p.fill('input[name=svc-label]', 'not saved yet');
  const tok = p.locator('input[name=token-llm]');
  await tok.focus();
  await p.keyboard.type('half a tok');
  await p.evaluate(() => {
    scrollTo(0, 260);
    const w = window as any;
    w.kept = { row: document.querySelector('li[data-service=llm]'), tok: document.querySelector('input[name=token-llm]'), card: document.querySelector('[data-setting=services]'), test: document.querySelector('li[data-service=llm] button[data-act=test]') };
    w.shifts = 0;
    new PerformanceObserver((l) => { for (const e of l.getEntries() as any[]) if (!e.hadRecentInput) w.shifts += e.value; }).observe({ type: 'layout-shift', buffered: false });
  });
  const y = await p.evaluate(() => scrollY);
  assert.ok(y > 100, `scrolled (${y})`);
  // The model's server stops: the health check sees it within a second, the card's poll a few seconds later.
  await llm.close();
  await p.waitForSelector('li[data-service=llm] .k-chip[data-status=down]', { timeout: 30_000 });
  await p.waitForSelector('[data-down=llm]');
  const st = await p.evaluate(() => {
    const w = window as any;
    const t = document.querySelector('input[name=token-llm]') as HTMLInputElement;
    return {
      y: scrollY, sameRow: w.kept.row === document.querySelector('li[data-service=llm]'), sameField: w.kept.tok === t, sameCard: w.kept.card === document.querySelector('[data-setting=services]'),
      sameButton: w.kept.test === document.querySelector('li[data-service=llm] button[data-act=test]'), focused: document.activeElement === t, typed: t.value, caret: t.selectionStart,
      label: (document.querySelector('input[name=svc-label]') as HTMLInputElement).value, open: (document.querySelector('details.svc-add') as HTMLDetailsElement).open, shifts: w.shifts,
      summary: document.querySelector('[data-services=summary]')!.textContent,
    };
  });
  assert.equal(st.y, y, 'the scroll position');
  assert.ok(st.sameCard && st.sameRow && st.sameField && st.sameButton, 'the same nodes: nothing was drawn again');
  assert.ok(st.focused, 'the focus');
  assert.equal(st.typed, 'half a tok');
  assert.equal(st.caret, 10, 'the caret');
  assert.equal(st.label, 'not saved yet');
  assert.ok(st.open, 'the open fold');
  assert.match(st.summary, /1 down/);
  assert.ok(st.shifts < 0.05, `layout shift ${st.shifts}`);
  // Typing goes on in the same field.
  await p.keyboard.type('en');
  assert.equal(await tok.inputValue(), 'half a token');
  // The Local models card shows it too (SET2: its own subsection, Your own models).
  await p.goto(`${BASE}/setup#settings/models/local-models`);
  await p.waitForSelector('[data-llm=llm] .k-chip[data-status=down]');
  assert.deepEqual(errors, []);
});

test('the left nav: every section, aria-current, the cards of the open section, the keyboard; a strip on a phone', { skip, timeout: 90_000 }, async () => {
  const p = await signedIn();
  await p.goto(`${BASE}/setup`);
  await p.waitForSelector('#s-nav a[data-nav=assistant]');
  assert.equal(await p.getAttribute('#s-nav', 'aria-label'), 'Settings');
  // SET2: a new install is in Express: its plain sections (Meeting Coach once a Mac is paired).
  assert.deepEqual(await p.$$eval('#s-nav a[data-nav]', (as) => as.map((a) => (a as HTMLElement).dataset.nav)), ['home', 'assistant', 'signins', 'look', 'voice', 'devices', 'files', 'safety', 'updates']);
  assert.deepEqual(await p.$$eval('#s-nav a[aria-current=page]', (as) => as.map((a) => (a as HTMLElement).dataset.nav)), ['home']);
  assert.match((await p.textContent('#s-nav [data-nav-hint=assistant]'))!, /^Asha · Claude Code/);
  await p.click('#s-nav a[data-nav=safety]');
  await p.waitForSelector('#app[data-view=safety] [data-setting=password]');
  assert.equal(new URL(p.url()).hash, '#settings/safety');
  assert.deepEqual(await p.$$eval('#s-nav a[aria-current=page]', (as) => as.map((a) => (a as HTMLElement).dataset.nav)), ['safety']);
  assert.equal(await p.evaluate(() => document.activeElement?.tagName), 'H1', 'the focus lands on the new page’s heading');
  // The open section lists its cards; one of them: the page scrolls to it, the link is the current location.
  assert.deepEqual(await p.$$eval('#s-nav .s-sub:not([hidden]) a', (as) => as.map((a) => (a as HTMLElement).dataset.navCard)), ['password', 'vault', 'shield']);
  await p.click('#s-nav a[data-nav-card=vault]');
  await p.waitForFunction(() => !!document.querySelector('#s-nav a[data-nav-card=vault]')?.getAttribute('aria-current'));
  assert.equal(new URL(p.url()).hash, '#settings/safety/vault');
  // The keyboard: Tab from the link reaches the next ones; Enter follows.
  await p.focus('#s-nav a[data-nav=files]');
  await p.keyboard.press('Enter');
  await p.waitForSelector('#app[data-view=files]');
  assert.deepEqual(await p.$$eval('#s-nav a[aria-current=page]', (as) => as.map((a) => (a as HTMLElement).dataset.nav)), ['files']);
  await p.goBack();
  await p.waitForSelector('#app[data-view=safety]');
  assert.deepEqual(await p.$$eval('#s-nav a[aria-current=page]', (as) => as.map((a) => (a as HTMLElement).dataset.nav)), ['safety']);
  // The nav stays beside the page while it scrolls.
  await p.evaluate(() => scrollTo(0, 600));
  assert.ok((await p.locator('#s-nav').boundingBox())!.y >= 0, 'sticky');
  // A phone: a strip of sections under the header, the current one in view, nothing wider than the screen.
  const ph = await signedIn({ phone: true });
  await ph.goto(`${BASE}/setup#settings/updates`);
  await ph.waitForSelector('#app[data-view=updates] [data-setting] h2');
  const strip = await ph.evaluate(() => {
    const nav = document.querySelector('#s-nav')!.getBoundingClientRect();
    const cur = document.querySelector('#s-nav a[aria-current=page]')!.getBoundingClientRect();
    return { h: nav.height, curIn: cur.left >= 0 && cur.right <= innerWidth + 1, wide: document.documentElement.scrollWidth - innerWidth, target: cur.height };
  });
  assert.ok(strip.h < 80, `a strip (${strip.h}px)`);
  assert.ok(strip.curIn, 'the current section is in view');
  assert.ok(strip.wide <= 0);
  assert.ok(strip.target >= 44, `a 44px touch target (${strip.target})`);
  // The cards that load their own data are in: still nothing wider than the screen (a long command scrolls in its box).
  await ph.waitForSelector('[data-setting=version] h2');
  await ph.waitForTimeout(500);
  assert.ok((await ph.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, 'Updates fits a phone');
  await ph.locator('#s-nav a[data-nav=look]').click();
  await ph.waitForSelector('#app[data-view=look]');
  await ph.click('button[name=settings-back]');
  await ph.waitForSelector('#app[data-view=home]');
  assert.deepEqual(errors, []);
});

test('the search filters: in the nav on a section’s page, on the home page, on a phone; "/" focuses it', { skip, timeout: 60_000 }, async () => {
  const p = await signedIn();
  await p.goto(`${BASE}/setup#settings/files`);
  await p.waitForSelector('#app[data-view=files] [data-setting] h2');
  await p.keyboard.press('/');
  assert.equal(await p.evaluate(() => (document.activeElement as HTMLInputElement)?.name), 'settings-nav-search');
  await p.keyboard.type('vault');
  assert.deepEqual(await p.$$eval('#s-nav [data-hit]', (as) => as.map((a) => (a as HTMLElement).dataset.hit)), ['vault']);
  assert.ok(await p.isHidden('#s-nav ol'), 'the sections give way to the results');
  await p.keyboard.press('Escape');
  assert.ok(await p.isVisible('#s-nav ol'));
  await p.keyboard.type('tailscale');
  await p.keyboard.press('Enter');
  await p.waitForURL(/#settings\/devices\/https$/);
  await p.waitForSelector('#app[data-view=devices] [data-setting=https]');
  // The home page: its own search (the nav's is not shown there).
  await p.goto(`${BASE}/setup#settings`);
  await p.waitForSelector('#app[data-view=home]');
  assert.ok(await p.isHidden('input[name=settings-nav-search]'));
  await p.fill('input[name=settings-search]', 'gortex');
  assert.deepEqual(await p.$$eval('[data-hit]', (as) => as.map((a) => (a as HTMLElement).dataset.hit)), ['codetools', 'gortex-savings'], 'SET2: in Express, both under More in Advanced');
  assert.ok(await p.isHidden('nav.tiles'));
  // A phone: the search is on the section's page.
  const ph = await signedIn({ phone: true });
  await ph.goto(`${BASE}/setup#settings/voice`);
  await ph.fill('input[name=settings-sec-search]', 'password');
  assert.deepEqual(await ph.$$eval('#app [data-hit]', (as) => as.map((a) => (a as HTMLElement).dataset.hit)), ['password', 'vault', 'shield']);
  await ph.locator('#app [data-hit=password]').click();
  await ph.waitForSelector('#app[data-view=safety]');
  assert.deepEqual(errors, []);
});

test('a card that saves is drawn again in its place: the other cards stay the nodes they were, with what is typed in them', { skip, timeout: 60_000 }, async () => {
  const p = await signedIn();
  // SET2: the words to get right are their own subsection; the card stays in place while it saves.
  await p.goto(`${BASE}/setup#settings/voice/vocab`);
  await p.waitForSelector('#vocab input[aria-label="Word"]');
  await p.waitForTimeout(500);
  await p.fill('#vocab input[aria-label="Word"]', 'Kriya');
  await p.fill('#vocab input[aria-label="Sounds like (comma separated)"]', 'kria');
  await p.click('#vocab button[type=submit]');
  await p.waitForSelector('#vocab [data-summary]:has-text("1 word")');
  await p.waitForSelector('#vocab .k-status[data-for-action][data-status=ok]');
  assert.equal(await p.inputValue('#vocab input[aria-label="Word"]'), '', 'the saved form is empty again');
  assert.deepEqual(errors, []);
});

test('Voice: "In this browser" in tabs, the model tiles side by side, one Save for every tab, the same payload', { skip, timeout: 60_000 }, async () => {
  const p = await signedIn();
  await p.goto(`${BASE}/setup#settings/voice/voice`);
  const card = p.locator('[data-setting=voice]');
  await card.locator('[role=tab][data-tab=asr][aria-selected=true]').waitFor();
  assert.deepEqual(await card.locator('[role=tab]').evaluateAll((ts) => ts.map((t) => (t as HTMLElement).dataset.tab)), ['asr', 'tts', 'listen', 'adv']);
  // The card takes the whole row: speech-to-text's five choices (0.4.8: lightest first; 0.4.9: Parakeet 110M) on one line.
  const asrCards = card.locator('[data-pane=asr] .vgroup > .vcards > label');
  const tops = await asrCards.evaluateAll((ls) => ls.map((l) => Math.round(l.getBoundingClientRect().top)));
  assert.deepEqual(await asrCards.evaluateAll((ls) => ls.map((l) => (l as HTMLElement).dataset.model)), ['moonshine-tiny', 'moonshine-base', 'parakeet-110m', 'fluid-speech-mini', 'parakeet-ultra']);
  assert.equal(new Set(tops).size, 1, `five across (${tops})`);
  if (process.env.VOICE_CARD_SHOT) await card.screenshot({ path: process.env.VOICE_CARD_SHOT });
  // Not a Mac, and no WebGPU here (headless Chromium: the self-test fails): Moonshine base is the one recommended.
  assert.equal(await card.locator('[data-pane=asr] [data-model=moonshine-base] .pill.rec').count(), 1);
  assert.equal(await card.locator('[data-pane=asr] .pill.rec').count(), 1);
  // 0.4.10 (G1): + the "This computer: … graphics — …" line above the choices (~30 px; 1,352 px here with it).
  // 0.5.10: + the row “Silence before sending” (1,455 px here with it).
  assert.ok((await card.boundingBox())!.height < 1490, 'not much taller than a screen and a half');
  // 0.4.8: "Automatic" (the model recommended for each browser) on its own row above them, chosen on a new install.
  assert.equal(await card.locator('[data-pane=asr] input[name=bv-asr][value=auto]').isChecked(), true);
  assert.match((await card.locator('[data-pane=asr] [data-model=auto]').textContent()) ?? '', /The best for each browser: here Moonshine base/);
  // A choice on each tab, then the one Save: everything goes in the same body as before.
  await card.locator('input[name=bv-asr][value=fluid-speech-mini]').check();
  await card.locator('[role=tab][data-tab=tts]').click();
  assert.ok(await card.locator('button[type=submit]').isVisible(), 'Save stays in sight of every tab');
  const tts = await card.locator('input[name=bv-tts]').first().getAttribute('value');
  await card.locator('input[name=bv-tts]').first().check();
  await card.locator('[role=tab][data-tab=listen]').click();
  await card.locator('[data-pane=listen] input[type=checkbox]').first().check();
  await card.locator('[role=tab][data-tab=adv]').click();
  await card.locator('select[aria-label="Where the models run"]').selectOption('wasm');
  const sent = p.waitForRequest((r) => r.url().endsWith('/api/one/voice') && r.method() === 'POST');
  await card.locator('button[type=submit]').click();
  const body = (await sent).postDataJSON();
  assert.equal(body.mode, 'browser');
  assert.equal(body.browser.asr, 'fluid-speech-mini');
  assert.equal(body.browser.tts, tts);
  assert.equal(body.browser.autoStop, true);
  assert.equal(body.browser.device, 'wasm');
  // The chosen models are not here yet: the line under Save says so ("Saved." only when nothing is to come).
  await p.waitForSelector('[data-setting=voice] [data-model-state] [data-model-key="browser.asr"]');
  assert.match(await p.locator('[data-setting=voice] [data-model-key="browser.asr"]').innerText(), /^Saved(?: ·|, but)/);
  // The tab is remembered while the page lives: another section and back.
  await p.click('#s-nav a[data-nav=updates]');
  await p.waitForSelector('#app[data-view=updates]');
  await p.evaluate(() => (location.hash = '#settings/voice/voice'));
  await p.locator('[data-setting=voice] [role=tab][data-tab=adv][aria-selected=true]').waitFor();
  // A deep link to the mic level opens its tab.
  await p.goto(`${BASE}/setup#settings/voice/mic-level`);
  await p.locator('[data-setting=mic-level] input[type=range]').waitFor();
  assert.deepEqual(errors, []);
});
