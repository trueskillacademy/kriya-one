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

// Kriya One's settings page (web/one/sections.js SECTIONS, web/one/shell.js settingsHome, settingsSection) in a real Chromium, signed in to the
// real server (KRIYA_MODE=one) on a fresh home: the home page of categories with their status hints, every card in
// exactly one category (the same cards as before the categories), the search, #settings/<category> deep links with
// reload and the browser's back button, the older #<card> anchors landing in their category, light, dark and phone
// width without page errors; and Voice & speech → "Minimum mic level to start listening" (web/onevoice.js
// micLevelBox): the slider saved in this browser at once, the live meter on the (fake) mic. Models & services
// (web/one/cards/services.js): a TTS added by its address (Check, Add), a local model (Fetch models, "all workers by default"),
// the voice card's server picker with the Voice dropdown from the server, the Local model engine, and a service that
// stops shown down within a health cycle (KRIYA_ONE_HEALTH_MS) with one line in the assistant's inbox.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-onesettings-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-onesettings-${PORT}`;
const PASSWORD = 'settings nav password';
const SHOTS = process.env.KRIYA_SETTINGS_SHOTS ?? '';

// Claude Code as the engine, signed in (so the engine card has nothing to wait for).
const FAKE = path.join(ROOT, 'fake-claude.mjs');
fs.writeFileSync(FAKE, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.302 (Claude Code)'); process.exit(0); }\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
const CLAUDE_DIR = path.join(ROOT, 'claude');
fs.mkdirSync(CLAUDE_DIR, { recursive: true });
fs.writeFileSync(path.join(CLAUDE_DIR, '.credentials.json'), '{"fake":true}');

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
  // A script or style the panel's CSP refuses (an inline <script> in web/one.html once) is an error too.
  p.on('console', (m) => /Content Security Policy/i.test(m.text()) && errors.push(`${o.dark ? 'dark' : o.phone ? 'phone' : 'light'} CSP: ${m.text().slice(0, 160)}`));
  await p.goto(`${BASE}/login`);
  await p.fill('input[type=password]', PASSWORD);
  await p.press('input[type=password]', 'Enter');
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  return p;
}

// SET2: Settings in two modes and two levels (web/one/routes.js). A new install is in Express: its plain sections;
// a section opens one subsection at a time, full width (test/set2-settings-modes*.test.ts covers the modes, the 36
// older addresses in both and the jargon guard).
const EXPRESS = ['assistant', 'signins', 'look', 'voice', 'devices', 'files', 'safety', 'updates'];

test('the home page: At a glance, then a tile per section with its status hint; each section opens one subsection', { skip, timeout: 120_000 }, async () => {
  const p = await signedIn();
  await p.goto(`${BASE}/setup`);
  await p.waitForSelector('#app[data-view=home] h1:has-text("Settings")');
  assert.deepEqual(await p.$$eval('a.tile', (as) => as.map((a) => (a as HTMLElement).dataset.section)), EXPRESS);
  assert.deepEqual(await p.$$eval('#app > [data-setting]', (els) => els.map((e) => (e as HTMLElement).dataset.setting)), ['glance'], 'only At a glance on the home page');
  assert.match((await p.textContent('[data-hint=assistant]'))!, /^Asha · Claude Code/);
  assert.ok(((await p.textContent('[data-hint=voice]')) ?? '').length > 0);
  for (const id of EXPRESS) {
    await p.goto(`${BASE}/setup#settings/${id}`);
    await p.waitForSelector(`#app[data-view="${id}"] [data-setting] h2`);
    const subs = await p.$$eval('.s-pills a[data-sub]', (as) => as.length);
    const cur = await p.$$eval('.s-pills a[aria-current=page]', (as) => as.length);
    assert.ok(subs === 0 || cur === 1, `${id}: one subsection open`);
  }
  assert.deepEqual(errors, []);
});

test('the search finds settings by name and by what they are about; Enter opens the first', { skip, timeout: 60_000 }, async () => {
  const p = await signedIn();
  await p.goto(`${BASE}/setup`);
  const box = p.locator('input[name=settings-search]');
  const hits = async (q: string) => (await box.fill(q), p.$$eval('[data-hit]', (as) => as.map((a) => (a as HTMLElement).dataset.hit)));
  assert.deepEqual(await hits('vault'), ['vault']);
  assert.ok(await p.isHidden('nav.tiles'), 'the tiles give way to the results');
  assert.ok((await hits('voice')).includes('voicesimple'));
  assert.deepEqual((await hits('password')).slice(0, 2), ['password', 'vault'], 'by name first, then by what it holds');
  assert.deepEqual(await hits('tailscale'), ['https']);
  assert.deepEqual(await hits('background noise'), ['mic-level']);
  assert.deepEqual(await hits('nothing like this'), []);
  assert.match((await p.textContent('.results'))!, /No setting matches “nothing like this”/);
  await hits('');
  assert.ok(await p.isVisible('nav.tiles'));
  await box.fill('vault');
  await box.press('Enter');
  await p.waitForURL(`${BASE}/setup#settings/safety/vault`);
  await p.waitForSelector('#vault [name=new-entry]');
  // The mic level, inside the Voice card (in Advanced: Enter on "More in Advanced" switches there).
  await p.goto(`${BASE}/setup`);
  await box.fill('mic level');
  await box.press('Enter');
  await p.waitForURL(/#settings\/voice\/mic-level$/);
  await p.waitForSelector('[data-setting=mic-level] input[type=range]');
  // Back to Express for the account (the next tests start there).
  await p.evaluate(() => import('/ui/one/state.js' as string).then((m) => m.setMode('express')));
  await p.waitForFunction(async () => (await (await fetch('/api/one/prefs')).json()).prefs.settingsMode === 'express');
  assert.deepEqual(errors, []);
});

test('deep links, reload, the back button and the back control; the older #card anchors land on their card', { skip, timeout: 60_000 }, async () => {
  const p = await signedIn();
  await p.goto(`${BASE}/setup#settings/devices`);
  await p.waitForSelector('#app[data-view=devices] > [data-setting]');
  assert.match(await p.textContent('nav.crumbs') ?? '', /Settings › Phone & devices/);
  assert.match(await p.title(), /^Phone & devices · /);
  await p.reload();
  await p.waitForSelector('#app[data-view=devices] > [data-setting]');
  // From the home page: a tile, then the browser's back button.
  await p.goto(`${BASE}/setup`);
  await p.waitForSelector('#app[data-view=home]');
  await p.click('a.tile[data-section=voice]');
  await p.waitForSelector('#app[data-view=voice] [data-setting]');
  assert.equal(new URL(p.url()).hash, '#settings/voice');
  await p.goBack();
  await p.waitForSelector('#app[data-view=home]');
  await p.goForward();
  await p.waitForSelector('#app[data-view=voice]');
  // The page's own back control goes back too (no extra history entry). (Beside the left nav, "All settings" is in the nav.)
  await p.setViewportSize({ width: 820, height: 900 });
  await p.goto(`${BASE}/setup#settings`);
  await p.click('a.tile[data-section=files]');
  await p.waitForSelector('#app[data-view=files] [data-setting] h2');
  const len = await p.evaluate(() => history.length);
  await p.click('button[name=settings-back]');
  await p.waitForSelector('#app[data-view=home]');
  assert.equal(await p.evaluate(() => history.length), len);
  // Opened at a section straight away: the back control goes to the home page.
  await p.goto(`${BASE}/setup#settings/assistant/engines`);
  await p.click('button[name=settings-back]');
  await p.waitForSelector('#app[data-view=home]');
  await p.setViewportSize({ width: 1280, height: 900 });
  await p.goto(`${BASE}/setup#settings/look`);
  assert.ok(await p.isHidden('button[name=settings-back]'), 'beside the left nav there is no back control');
  await p.click('nav.crumbs a');
  await p.waitForSelector('#app[data-view=home]');
  await p.goto(`${BASE}/setup#settings/look`);
  await p.click('#s-nav a[data-nav=home]');
  await p.waitForSelector('#app[data-view=home]');
  // The older anchors (hints in the chat, Settings → Vault): the card's place, with the card in view.
  for (const [old, sec, sel] of [['vault', 'safety', '#vault'], ['codes', 'shield', '#codes'], ['phone', 'devices', '#phone'], ['machines', 'computers', '#machines'], ['vocab', 'voice', '#vocab'], ['desktop-card', 'devices', '#desktop-card']] as const) {
    await p.goto(`${BASE}/setup#${old}`);
    await p.waitForSelector(`#app[data-view=${sec}] ${sel} h2`);
    assert.match(new URL(p.url()).hash, new RegExp(`^#settings/${sec}/`));
    await p.waitForFunction((s) => { const r = document.querySelector(s)!.getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0; }, sel);
  }
  // An unknown category: the home page; the removed "Coming later": the login codes.
  await p.goto(`${BASE}/setup#settings/nope`);
  await p.waitForSelector('#app[data-view=home]');
  await p.goto(`${BASE}/setup#settings/later`);
  await p.waitForSelector('#app[data-view=shield] #codes');
  assert.deepEqual(errors, []);
});

test('a card that saves stays in its category (a secret saved in Security & logins)', { skip, timeout: 60_000 }, async () => {
  const p = await signedIn();
  await p.goto(`${BASE}/setup#settings/security/secrets`);
  await p.fill('input[aria-label="Secret name"]', 'GH_TOKEN');
  await p.fill('input[aria-label="Secret value"]', 'ghp_settings_nav_not_real');
  await p.click('button:has-text("Save secret")');
  await p.waitForSelector('[data-setting=secrets] [data-summary]:has-text("1 key")');
  assert.equal(await p.getAttribute('#app', 'data-view'), 'shield');
  assert.ok(!(await p.content()).includes('ghp_settings_nav_not_real'));
  // SEC1: "Commands may use this", off for a new secret; the user's switch, saved at once (server/secretpass.ts).
  await p.click('[data-manage=secrets]');
  const sw = p.locator('li[data-key=GH_TOKEN] input[data-act=secret-commands]');
  assert.equal(await sw.isChecked(), false);
  await sw.check();
  await p.waitForSelector('text=Commands the assistant runs can now use GH_TOKEN');
  const view = await (await p.request.get(`${BASE}/api/one`)).json().catch(() => null);
  if (view && 'secretsForCommands' in view) assert.deepEqual(view.secretsForCommands, ['GH_TOKEN']);
  await p.emulateMedia({ colorScheme: 'light' });
  await p.reload();
  await p.waitForSelector('li[data-key=GH_TOKEN]');
  assert.equal(await p.locator('li[data-key=GH_TOKEN] input[data-act=secret-commands]').isChecked(), true, 'kept after a reload');
  for (const dark of SHOTS ? [false, true] : []) {
    await p.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
    await p.waitForTimeout(300); // (after the reload: no toasts over it)
    await p.locator('[data-setting=secrets]').screenshot({ path: path.join(SHOTS, `card-secrets-commands-${dark ? 'dark' : 'light'}.png`) });
  }
  await p.emulateMedia({ colorScheme: 'light' });
  await p.goto(`${BASE}/setup`);
  await p.waitForSelector('[data-hint=safety]');
  assert.deepEqual(errors, []);
});

test('Voice & speech → the minimum mic level: off by default, saved in this browser at once, a live meter, Calibrate', { skip, timeout: 60_000 }, async () => {
  const p = await signedIn();
  await p.goto(`${BASE}/setup#settings/voice/voice`);
  // The mic level is on the Listening tab of "In this browser" (web/onevoice.js browserPanel).
  await p.click('[data-setting=voice] [role=tab][data-tab=listen]');
  const box = p.locator('[data-setting=mic-level]');
  await box.waitFor();
  assert.equal(await box.locator('[data-mic=value]').textContent(), 'Off: any level');
  assert.equal(await p.evaluate(() => localStorage.getItem('kriya-one.micMinDb')), null);
  // Another tab (the chat) hears the change at once, through the storage event.
  const other = await p.context().newPage();
  await other.goto(`${BASE}/setup#settings/voice/mic-level`);
  await other.waitForSelector('[data-setting=mic-level]');
  await other.evaluate(() => {
    (window as any).seen = [];
    addEventListener('storage', (e) => e.key === 'kriya-one.micMinDb' && (window as any).seen.push(e.newValue));
  });
  await box.locator('input[type=range]').fill('-42');
  assert.equal(await box.locator('[data-mic=value]').textContent(), '−42 dB');
  assert.equal(await p.evaluate(() => localStorage.getItem('kriya-one.micMinDb')), '-42');
  await other.waitForFunction(() => (window as any).seen?.includes('-42'));
  // The meter on the fake mic, with the threshold line.
  await box.locator('[name=mic-meter]').click();
  await p.waitForFunction(() => /^Now −\d+ dB · (above|below)/.test(document.querySelector('[data-mic=now]')?.textContent ?? ''), null, { timeout: 15_000 });
  assert.ok(await box.locator('.mlline').isVisible());
  if (SHOTS) await box.screenshot({ path: path.join(SHOTS, 'mic-level-meter.png') });
  await box.locator('[name=mic-meter]').click();
  assert.equal(await box.locator('[data-mic=now]').textContent(), 'Mic off');
  // Calibrate: 3 s of what the mic hears → a threshold within the slider.
  await box.locator('[name=mic-calibrate]').click();
  await p.waitForSelector('[data-setting=mic-level] .msg.ok', { timeout: 15_000 });
  const v = Number(await p.evaluate(() => localStorage.getItem('kriya-one.micMinDb')));
  assert.ok(v > -70 && v <= -20, `calibrated to ${v}`);
  // Back to off: the lowest stop.
  await box.locator('input[type=range]').fill('-70');
  assert.equal(await p.evaluate(() => localStorage.getItem('kriya-one.micMinDb')), null);
  assert.equal(await box.locator('[data-mic=value]').textContent(), 'Off: any level');
  await p.reload();
  await p.click('[data-setting=voice] [role=tab][data-tab=listen]');
  await p.waitForSelector('[data-setting=mic-level]');
  assert.equal(await p.locator('[data-setting=mic-level] [data-mic=value]').textContent(), 'Off: any level');
  assert.deepEqual(errors, []);
});

test('Models & services: a TTS by its address, a local model for all workers, the voice picker, the Local model engine, a service going down', { skip, timeout: 120_000 }, async () => {
  const p = await signedIn();
  await p.goto(`${BASE}/setup#settings/models/services`);
  await p.waitForSelector('#app[data-view=engines] [data-empty=services]');
  // Add: host:port, Check shows what is there, Add keeps it.
  await p.fill('input[name=svc-url]', `127.0.0.1:${TTS_PORT}`);
  await p.click('button[data-act=check]');
  await p.waitForSelector('[data-probe=ok]');
  assert.match((await p.textContent('[data-probe=ok]'))!, /OK: Text-to-speech \(detected\)[\s\S]*3 voices, default Aria/);
  assert.equal(await p.inputValue('select[name=svc-kind]'), 'tts');
  await p.fill('input[name=svc-label]', 'Magpie');
  await p.click('form[aria-label="Add a service"] button[type=submit]');
  await p.waitForSelector('li[data-service=tts]');
  // Voice is still "In this browser" (the default): the TTS isn't used, so it isn't checked and says why (0.4.5, N5).
  assert.match((await p.textContent('li[data-service=tts]'))!, /Magpie\s*Text-to-speech\s*not used\s*default/);
  assert.equal(await p.textContent('[data-unused=tts]'), 'Not used: voice is set to “In this browser”');
  assert.match((await p.textContent('[data-msg=services]'))!, /Added Magpie \(Text-to-speech\)\./);
  // A local model (as the assistant or the API adds it), then its card: the API it speaks, Fetch models, Use it for.
  await post('/api/one/services', { url: `http://127.0.0.1:${llm.port}`, label: 'Spark Ollama' });
  // SET2: Your own models is its own subsection of AI engines & models.
  await p.goto(`${BASE}/setup#settings/models/local-models`);
  await p.waitForSelector('[data-llm=llm]');
  assert.match((await p.textContent('[data-llm=llm]'))!, /Spark Ollama\s*Anthropic API/);
  await p.click('[data-llm=llm] button[data-act=fetch]');
  await p.waitForFunction(() => /2 models from Spark Ollama/.test(document.querySelector('[data-msg=models]')?.textContent ?? ''));
  assert.deepEqual(await p.$$eval('select[name=model-llm] option', (os) => os.map((o) => (o as HTMLOptionElement).value)), ['qwen3-coder:30b', 'gpt-oss:20b']);
  await p.check('input[name=local-use][value=all]');
  await p.click('button[data-act=use]');
  await p.waitForFunction(() => /workers run on the local model/.test(document.querySelector('[data-msg=models]')?.textContent ?? ''));
  const st = await (await fetch(`${BASE}/api/one/state`, { headers: { cookie } })).json() as any;
  assert.equal(st.models.workerDefault, 'local');
  assert.equal(st.models.effectiveWorker.id, 'llm');
  if (SHOTS) await p.locator('[data-setting=local-models]').screenshot({ path: path.join(SHOTS, 'card-local-models-light.png') });
  // The voice card: Use my servers → the TTS, and the Voice dropdown from its GET /v1/voices.
  await p.goto(`${BASE}/setup#settings/voice/voice`);
  await p.check('input[name=voice-mode][value=servers]');
  await p.waitForFunction(() => (document.querySelector('select[name=tts-voice-pick]') as HTMLSelectElement | null)?.options.length === 4);
  assert.deepEqual(await p.$$eval('select[name=tts-voice-pick] option', (os) => os.map((o) => (o as HTMLOptionElement).value)), ['', 'Aria', 'Leo', 'Sofia']);
  assert.match((await p.textContent('select[name=tts-voice-pick] option[value=""]'))!, /default \(Aria\)/);
  assert.equal(await p.inputValue('select[name=tts-service]'), 'tts');
  await p.selectOption('select[name=tts-voice-pick]', 'Leo');
  await p.click('form.card button[type=submit]:has-text("Save")');
  await p.waitForFunction(async () => (await (await fetch('/api/one/state')).json()).voice.tts?.voice === 'Leo');
  await p.reload();
  await p.waitForFunction(() => (document.querySelector('select[name=tts-voice-pick]') as HTMLSelectElement | null)?.value === 'Leo');
  if (SHOTS) await p.locator('[data-setting=voice]').screenshot({ path: path.join(SHOTS, 'card-voice-servers-light.png') });
  // The engine: a Local model, its service and models, no sign-in.
  await p.goto(`${BASE}/setup#settings/assistant/engines`);
  await p.check('input[name=engine][value=local]');
  await p.waitForSelector('select[name=engine-service]');
  assert.deepEqual(await p.$$eval('select[name=engine-model] option', (os) => os.map((o) => (o as HTMLOptionElement).value)), ['qwen3-coder:30b', 'gpt-oss:20b']);
  assert.match((await p.textContent('[data-setting=engines]'))!, /Local model\s*· your machines[\s\S]*no sign-in/);
  assert.equal(await p.$$eval('[data-setting=engines] h3', (hs) => hs.filter((x) => /Sign in to/.test(x.textContent!)).length), 0);
  if (SHOTS) await p.locator('[data-setting=engines]').screenshot({ path: path.join(SHOTS, 'card-engine-local-light.png') });
  // The TTS stops: within a health cycle the card shows it down, and the assistant's inbox has one line.
  await new Promise<void>((r) => (tts.closeAllConnections?.(), tts.close(() => r())));
  await p.goto(`${BASE}/setup#settings/models/services`);
  const until = Date.now() + 15_000;
  while (Date.now() < until) {
    await p.reload();
    if (await p.$('[data-down=tts]')) break;
    await p.waitForTimeout(700);
  }
  assert.ok(await p.$('li[data-service=tts] .k-chip[data-status=down]'), 'shown down');
  assert.match((await p.textContent('[data-down=tts]'))!, /nothing listens|not reachable/);
  // (SET2: the section's hint is in Advanced: AI engines & models.)
  // The assistant hears nothing of it (0.4.5, N4): the card is where it shows.
  await p.waitForTimeout(1500);
  const stateFile = path.join(HOME, 'state', 'state.json');
  const inbox = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')).inbox ?? [] : []; // no file yet: nothing in it
  assert.deepEqual(inbox.filter((x: any) => x.from === 'services'), []);
  // Back up (the same port): the screenshots below show it up.
  tts = ttsServer();
  await new Promise<void>((r) => tts.listen(TTS_PORT, '127.0.0.1', () => r()));
  await post('/api/one/services/tts/test', {});
  assert.deepEqual(errors, []);
});

test('Models & services (0.4.8): a speech-to-text that speaks OpenAI’s API: the protocol select, detected by Check, kept, switched per row', { skip, timeout: 90_000 }, async () => {
  const asr = http.createServer((req, res) => {
    const j = (b: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(b));
    req.resume();
    if (req.url === '/health') return j({ status: 'ok' });
    if (req.url === '/v1/models') return j({ data: [{ id: 'whisper-1' }] });
    if (req.url === '/v1/audio/transcriptions' && req.method === 'POST') return void req.on('end', () => j({ text: '' }));
    res.writeHead(404, { 'content-type': 'application/json' }).end('{"detail":"Not Found"}');
  });
  await new Promise<void>((r) => asr.listen(0, '127.0.0.1', () => r()));
  const port = (asr.address() as { port: number }).port;
  try {
    const p = await signedIn();
    await p.goto(`${BASE}/setup#settings/models/services`);
    await p.waitForSelector('#app[data-view=engines] [data-setting=services]');
    await p.click('[data-key=add-service] summary').catch(() => {});
    await p.waitForSelector('input[name=svc-url]', { state: 'visible' });
    // The protocol and model fields show for "Detect automatically" and Speech-to-text only.
    assert.deepEqual(await p.$$eval('select[name=svc-protocol] option', (os) => os.map((o) => (o as HTMLOptionElement).textContent)), ['Detect automatically', 'Kriya (POST /v1/transcribe)', 'OpenAI-compatible (POST /v1/audio/transcriptions)']);
    assert.equal(await p.isVisible('select[name=svc-protocol]'), true);
    await p.selectOption('select[name=svc-kind]', 'tts');
    assert.equal(await p.isVisible('select[name=svc-protocol]'), false);
    await p.selectOption('select[name=svc-kind]', '');
    // Check finds it: speech-to-text, OpenAI's protocol, its model.
    await p.fill('input[name=svc-url]', `127.0.0.1:${port}`);
    await p.click('button[data-act=check]');
    await p.waitForSelector('[data-probe]');
    assert.match((await p.textContent('[data-probe]'))!, /OK: Speech-to-text \(detected\)[\s\S]*OpenAI-compatible \(POST \/v1\/audio\/transcriptions\), model whisper-1/);
    assert.equal(await p.inputValue('select[name=svc-kind]'), 'asr');
    assert.equal(await p.inputValue('select[name=svc-protocol]'), 'openai');
    await p.fill('input[name=svc-label]', 'Whisper');
    await p.click('form[aria-label="Add a service"] button[type=submit]');
    const row = await p.waitForSelector('li[data-service]:has-text("Whisper")');
    const id = (await row.getAttribute('data-service'))!;
    assert.match((await row.textContent())!, /OpenAI-compatible API · model whisper-1/);
    assert.equal(await p.inputValue(`select[name=protocol-${id}]`), 'openai');
    if (SHOTS) await p.locator('[data-setting=services]').screenshot({ path: path.join(SHOTS, 'card-services-openai-asr-light.png') });
    // Switched to Kriya's in the row: saved; Test then says what /v1/transcribe answered. Back to OpenAI's: Test passes.
    await p.selectOption(`select[name=protocol-${id}]`, 'kriya');
    await p.waitForFunction(() => /speaks Kriya \(POST \/v1\/transcribe\) now/.test(document.querySelector('[data-msg=services]')?.textContent ?? ''));
    await p.click(`li[data-service=${id}] button[data-act=test]`);
    await p.waitForFunction(() => /Whisper: POST \/v1\/transcribe: HTTP 404/.test(document.querySelector('[data-msg=services]')?.textContent ?? ''));
    await p.selectOption(`select[name=protocol-${id}]`, 'openai');
    await p.waitForFunction(() => /speaks OpenAI-compatible/.test(document.querySelector('[data-msg=services]')?.textContent ?? ''));
    await p.click(`li[data-service=${id}] button[data-act=test]`);
    await p.waitForFunction(() => /Whisper: OK \(\d+ ms\)/.test(document.querySelector('[data-msg=services]')?.textContent ?? ''));
    const r = await fetch(`${BASE}/api/one/services/${id}`, { method: 'DELETE', headers: { cookie, 'x-upa-panel': token } });
    assert.equal(r.status, 200);
    assert.deepEqual(errors, []);
  } finally {
    asr.close();
  }
});

test('Assistant → Engines (0.4.5 integration): kit chips and buttons; the reminder switch off saves 0, on saves the number', { skip, timeout: 90_000 }, async () => {
  const p = await signedIn();
  await p.goto(`${BASE}/setup#settings/assistant/engines`);
  const card = p.locator('#engines');
  await card.locator('[data-engine-row]').first().waitFor({ timeout: 30_000 });
  assert.ok((await card.locator('[data-engine-row] .k-chip').count()) >= 4, 'a kit chip per engine');
  assert.equal(await card.locator('.pill').count(), 0, 'no old pills');
  assert.equal(await card.locator('button.k-btn[name=engines-refresh]').count(), 1, 'Check again is a kit button');
  // The workers' defaults are the card's second tab.
  await card.locator('[role=tab][data-tab=defaults]').click();
  // (0.4.7: the rows are drawn from the state at once; the form waits for the registry's answer.)
  await card.locator('select[name=default-coding-engine]').waitFor({ timeout: 30_000 });
  assert.equal(await card.locator('form button.k-btn--primary[type=submit]').count(), 1, 'Save is a kit primary button');
  const sw = card.locator('.k-switch [role=switch][name=nudge-on]');
  assert.equal(await sw.getAttribute('aria-checked'), 'true', 'the reminder is on by default');
  const n = card.locator('input[name=nudge-after]');
  assert.equal(await n.isDisabled(), false);
  await sw.click();
  assert.equal(await n.isDisabled(), true, 'off: the number is not used');
  const saved = (want: number) => p.waitForResponse((r) => r.url().endsWith('/api/one/engines/settings') && r.request().method() === 'POST').then(async (r) => assert.equal((await r.json()).settings.nudgeAfter, want));
  let w = saved(0);
  await card.locator('form button[type=submit]').click();
  await w;
  // Back on with 20 tool calls.
  await sw.click();
  await n.fill('20');
  w = saved(20);
  await card.locator('form button[type=submit]').click();
  await w;
  // Check again still works (the kit button through busy()).
  await card.locator('button[name=engines-refresh]').click();
  await p.waitForFunction(() => !(document.querySelector('#engines button[name=engines-refresh]') as HTMLButtonElement).disabled);
  if (SHOTS) await card.screenshot({ path: path.join(SHOTS, 'engines-kit-light.png') });
  assert.deepEqual(errors, []);
});

test('light, dark and phone width: the home page and two categories, no page errors, nothing wider than the screen', { skip, timeout: 120_000 }, async () => {
  for (const o of [{}, { dark: true }, { phone: true }]) {
    const p = await signedIn(o);
    const tag = 'dark' in o ? 'dark' : 'phone' in o ? 'phone' : 'light';
    for (const [view, url] of [['home', '/setup'], ['engines', '/setup#settings/models/services'], ['engines', '/setup#settings/assistant/engines'], ['voice', '/setup#settings/voice/voice'], ['shield', '/setup#settings/security/jail'], ['code', '/setup#settings/code/codetools']] as const) {
      await p.goto(BASE + url);
      await p.waitForSelector(`#app[data-view=${view}]`);
      await p.waitForTimeout(view === 'home' ? 500 : 2000); // the cards that load their own data
      const wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(wide <= 0, `${tag} ${view}: ${wide}px wider than the screen`);
      // The text colour is the brand's text token, on the brand's background.
      const [fg, tok] = await p.evaluate(() => [getComputedStyle(document.querySelector('h1')!).color, getComputedStyle(document.documentElement).getPropertyValue('--ts-text').trim()]);
      assert.ok(tok, 'the --ts-text token');
      assert.equal(fg, await p.evaluate((t) => { const d = document.createElement('i'); d.style.color = t; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; }, tok));
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `settings-${view}-${tag}.png`), fullPage: view !== 'voice' });
      // Every new card on its own (Models & services, the voice card's server picker, the Local model engine).
      if (SHOTS && view === 'engines') for (const k of ['services']) await p.locator(`[data-setting=${k}]`).screenshot({ path: path.join(SHOTS, `card-${k}-${tag}.png`) });
      if (SHOTS && view === 'voice') await p.locator('[data-setting=voice]').screenshot({ path: path.join(SHOTS, `card-voice-servers-${tag}.png`) });
      // The Protection card (the native OS guard; a source checkout run shows it as still checking).
      if (view === 'shield') assert.match(await p.locator('[data-setting=jail]').innerText(), /Protection/);
      if (SHOTS && view === 'shield') await p.locator('[data-setting=jail]').screenshot({ path: path.join(SHOTS, `card-jail-${tag}.png`) });
      if (view === 'engines' && url.includes('assistant')) {
        // The engine card with the Local model picked (not saved): its service and model, no sign-in.
        await p.check('input[name=engine][value=local]');
        await p.waitForSelector('select[name=engine-service]');
        assert.ok((await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, `${tag}: the Local model engine fits`);
        if (SHOTS) await p.locator('[data-setting=engines]').screenshot({ path: path.join(SHOTS, `card-engine-local-${tag}.png`) });
      }
    }
  }
  assert.deepEqual(errors, []);
});

test('Work → Skills: the list with source and date, on/off out of the plugin folder and CLAUDE.md, Open, Delete; light, dark, phone', { skip, timeout: 120_000 }, async () => {
  const linked = () => fs.readdirSync(path.join(HOME, 'skills-plugin', 'skills')).sort();
  const claudeMd = () => fs.readFileSync(path.join(HOME, 'master', 'CLAUDE.md'), 'utf8');
  // The server rewrites CLAUDE.md just after it answers the change: wait for it (up to 10 s) rather than race it.
  const settles = async (check: () => void) => {
    const end = Date.now() + 10_000;
    for (;;) {
      try {
        return check();
      } catch (e) {
        if (Date.now() > end) throw e;
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  };
  // A skill Kriya learned, next to the bundled ones.
  fs.mkdirSync(path.join(HOME, 'skills', 'video-maker'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'skills', 'video-maker', 'SKILL.md'), '---\nname: video-maker\ndescription: "Makes a Bright Path Academy lesson video: script, slides, voice-over, edit, publish. Use when the user asks for a lesson video."\nmetadata:\n  kriya-source: learned\n  kriya-updated: "2026-11-28T10:00:00.000Z"\n---\n# Lesson video\n');
  const p = await signedIn();
  await p.goto(`${BASE}/setup#settings/work/skills/all`);
  await p.waitForSelector('[data-list=skills] li[data-skill=video-maker]');
  assert.deepEqual(await p.$$eval('[data-list=skills] li[data-skill]', (ls) => ls.map((l) => (l as HTMLElement).dataset.skill)), ['3d-studio', 'audio-summary', 'canvas-app', 'meeting-coach-pack', 'office-files', 'put-it-online', 'video-maker', 'write-a-skill']);
  const row = '[data-list=skills] li[data-skill=video-maker]';
  assert.match((await p.textContent(row))!, /video-maker\s*learned.*Bright Path Academy.*Updated (28 Nov|Nov 28), 2026|Updated 28 Nov 2026/s);
  assert.match((await p.textContent('[data-list=skills] li[data-skill=write-a-skill]'))!, /built in/);
  if (SHOTS) for (const [o, tag] of [[{}, 'light'], [{ dark: true }, 'dark'], [{ phone: true }, 'phone']] as const) {
    const q = Object.keys(o).length ? await signedIn(o) : p;
    if (q !== p) await q.goto(`${BASE}/setup#settings/work/skills/all`);
    await q.waitForSelector(row);
    const wide = await q.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(wide <= 0, `${tag}: ${wide}px wider than the screen`);
    // At phone width the card is taller than the screen: the whole page from the card down.
    if (tag === 'phone') await q.screenshot({ path: path.join(SHOTS, `settings-skills-${tag}.png`), fullPage: true });
    else await (await q.$('[data-list=skills]'))!.screenshot({ path: path.join(SHOTS, `settings-skills-${tag}.png`) });
  }

  // Off: out of the plugin folder, which is where Claude Code lists the skills from (CLAUDE.md has no list of its own); on
  // again: back. (Written by hand like the master
  // does, it is linked at the next sync: the master's next turn, skill_check, or a change here.)
  await p.click(`${row} input[type=checkbox]`);
  await p.waitForSelector(`${row} .pill:has-text("off")`);
  await settles(() => (assert.ok(!linked().includes('video-maker')), assert.doesNotMatch(claudeMd(), /video-maker/)));
  await p.click(`${row} input[type=checkbox]`);
  await p.waitForFunction((s) => !document.querySelector(`${s} .pill:nth-of-type(2)`), row);
  await settles(() => assert.ok(linked().includes('video-maker')));

  // Learning off and on (on the card).
  await p.click('[data-list-back]');
  await p.waitForSelector('#skills [data-summary=skills]');
  assert.equal(await p.isChecked('input[name=skills-autolearn]'), true);
  await p.click('input[name=skills-autolearn]');
  await p.waitForFunction(() => !(document.querySelector('input[name=skills-autolearn]') as HTMLInputElement).checked);
  await settles(() => assert.match(claudeMd(), /don't write new ones unless the user asks/));
  await p.click('input[name=skills-autolearn]');
  await p.waitForFunction(() => (document.querySelector('input[name=skills-autolearn]') as HTMLInputElement).checked);

  // Back on the list: Delete (with the kit's confirm), then Open lands in the panel's memory browser at SKILL.md.
  await p.click('[data-manage=skills]');
  await p.click('[data-list=skills] li[data-skill=write-a-skill] button[name=skill-delete]');
  await p.locator('dialog.k-dialog[open] button', { hasText: 'Delete' }).click();
  await p.waitForFunction(() => !document.querySelector('[data-list=skills] li[data-skill=write-a-skill]'));
  assert.ok(!fs.existsSync(path.join(HOME, 'skills', 'write-a-skill')));
  await p.click(`${row} button[name=skill-open]`);
  await p.waitForURL((u) => u.pathname === '/');
  await p.waitForSelector('.mem-editor');
  await p.waitForFunction(() => /name: video-maker/.test((document.querySelector('.mem-editor') as HTMLTextAreaElement).value));
  assert.ok(await p.$('button.entry.active:has-text("video-maker")'), 'the Skills entry is the open one');
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, 'panel-memory-skills-light.png') });
  assert.deepEqual(errors, []);
});

test('Code & files: the Code tools and File search cards, Graphviz on by default and saved, no embedding service yet', { skip, timeout: 60_000 }, async () => {
  const p = await signedIn();
  await p.goto(`${BASE}/setup#settings/code/codetools`);
  const graphviz = p.locator('#codetools input[name=graphviz]');
  await graphviz.waitFor();
  assert.equal(await graphviz.isChecked(), true, 'Graphviz on by default');
  assert.equal(await p.locator('#codetools input[name=gortex]').isChecked(), false, 'gortex off by default');
  assert.match((await p.textContent('#codetools'))!, /Downloads gortex \d+\.\d+\.\d+ \(Apache-2\.0/);
  await graphviz.uncheck();
  await p.waitForSelector('#codetools .msg.ok');
  await p.reload();
  await p.locator('#codetools input[name=graphviz]').waitFor();
  assert.equal(await p.locator('#codetools input[name=graphviz]').isChecked(), false, 'saved');
  await p.locator('#codetools input[name=graphviz]').check();
  await p.waitForSelector('#codetools .msg.ok');
  // DT1: Web DevTools for workers, off by default (a 0.4.13 codetools.json has no devtools key), the user's switch.
  const dt = p.locator('#codetools input[name=devtools]');
  assert.equal(await dt.isChecked(), false, 'Web DevTools off by default');
  const ct = (await p.textContent('#codetools'))!;
  for (const re of [/chrome-devtools-mcp 1\.15\.0 \(Google, Apache-2\.0\)/, /clean test browser/, /never sees your web browser, its profile or the vault/, /never the master/]) assert.match(ct, re);
  await dt.check();
  await p.waitForSelector('#codetools .msg.ok:has-text("on for workers")');
  await p.reload();
  await p.locator('#codetools input[name=devtools]').waitFor();
  assert.equal(await p.locator('#codetools input[name=devtools]').isChecked(), true, 'saved');
  for (const dark of SHOTS ? [false, true] : []) {
    await p.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
    await p.waitForTimeout(300);
    await p.locator('#codetools').screenshot({ path: path.join(SHOTS, `card-codetools-devtools-${dark ? 'dark' : 'light'}.png`) });
  }
  await p.emulateMedia({ colorScheme: 'light' });
  await p.locator('#codetools input[name=devtools]').uncheck();
  await p.waitForSelector('#codetools .msg.ok:has-text("is off")');
  // File search: off, no service, the privacy line, Reindex disabled (SET2: in Files & publishing).
  await p.goto(`${BASE}/setup#settings/code/filesearch`);
  await p.waitForSelector('#filesearch [data-files=privacy]');
  assert.equal(await p.locator('#filesearch input[name=files-on]').isChecked(), false);
  assert.match((await p.textContent('#filesearch [data-files=service]'))!, /No embedding service yet/);
  assert.match((await p.textContent('#filesearch [data-files=privacy]'))!, /goes to the embedding service you chose .*nowhere else/);
  assert.equal(await p.locator('#filesearch button[name=reindex]').isDisabled(), true);
  assert.doesNotMatch((await p.textContent('#app'))!, /null|undefined/, 'no stray null in the cards');
  // The search finds them.
  await p.goto(`${BASE}/setup`);
  await p.locator('input[name=settings-search]').fill('gortex');
  assert.deepEqual(await p.$$eval('[data-hit]', (as) => as.map((a) => (a as HTMLElement).dataset.hit)), ['codetools', 'gortex-savings']);
  await p.locator('input[name=settings-search]').fill('lighthouse');
  assert.deepEqual(await p.$$eval('[data-hit]', (as) => as.map((a) => (a as HTMLElement).dataset.hit)), ['codetools']);
  await p.locator('input[name=settings-search]').fill('embeddinggemma');
  assert.deepEqual(await p.$$eval('[data-hit]', (as) => as.map((a) => (a as HTMLElement).dataset.hit)), ['filesearch']);
  assert.deepEqual(errors, []);
});

// 0.4.10 (G1): Settings → Voice says plainly what this computer's graphics can carry (web/onevoice.js, browservoicelib
// gpuTier). The browser's WebGPU is replaced by a recorded adapter (test/fixtures/gpu-profiles.json: the desk's Intel
// UHD, NVIDIA GB10) whose device can't be made here; the self-tests' results for it are put where a real run leaves them.
const GPU_PROFILES = JSON.parse(fs.readFileSync(path.join(REPO, 'test', 'fixtures', 'gpu-profiles.json'), 'utf8'));
async function withGpu(p: Page, name: string, seed = true) {
  const prof = GPU_PROFILES[name];
  await p.context().addInitScript(({ g, mem }) => {
    Object.defineProperty(Navigator.prototype, 'deviceMemory', { configurable: true, get: () => mem });
    const adapter = { info: { vendor: g.vendor, architecture: g.architecture, description: g.description, isFallbackAdapter: g.isFallbackAdapter }, features: new Set(g.f16 ? ['shader-f16'] : []), limits: { maxBufferSize: g.maxBufferSize, maxStorageBufferBindingSize: g.maxStorageBufferBindingSize }, requestDevice: () => Promise.reject(new Error('no GPU device in this test')) };
    Object.defineProperty(Navigator.prototype, 'gpu', { configurable: true, get: () => ({ requestAdapter: async () => adapter }) });
  }, { g: prof.gpu, mem: prof.deviceMemory });
  await p.goto(`${BASE}/setup#settings/voice/voice`);
  // "In this browser" (another test here may have saved the voice servers): picked, not saved.
  await p.check('input[name=voice-mode][value=browser]');
  await p.waitForSelector('[data-key=bv-gpu-tier][data-tier]:not([data-tier=""])');
  if (!seed) return;
  await p.evaluate(async ({ gflops, sustained }) => {
    const bv = await import('/ui/browservoice.js' as any);
    const key = bv.gpuKey(await (navigator as any).gpu.requestAdapter());
    localStorage.setItem('kriya-one.gpu-bench', JSON.stringify({ key: `${key}|1024`, gflops, at: Date.now() }));
    localStorage.setItem('kriya-one.gpu-check', JSON.stringify({ key, sustained, at: Date.now() }));
  }, { gflops: prof.gflops, sustained: prof.sustained });
  await p.reload();
  await p.check('input[name=voice-mode][value=browser]');
  await p.waitForFunction(() => document.querySelector('[data-key=bv-gpu-tier]')?.getAttribute('data-tier') && !/checking/.test(document.querySelector('[data-key=bv-gpu-tier]')!.textContent ?? ''));
}
const tierLine = (p: Page) => p.locator('[data-key=bv-gpu-tier]').textContent();

test('Settings → Voice (0.4.10): "This computer: integrated Intel graphics — light models only" on the desk, strong on a GB10; light and dark', { skip, timeout: 120_000 }, async () => {
  for (const dark of [false, true]) {
    const tag = dark ? 'dark' : 'light';
    const p = await signedIn({ dark });
    // The desk, nothing measured yet (its device can't be made here): weak already, from the kind of GPU.
    await withGpu(p, 'intel-uhd-i3-1215u', false);
    assert.equal(await tierLine(p), 'This computer: integrated Intel graphics — light models only');
    // With the self-tests' results (96 GFLOP/s quick, 98 sustained): the same, and why under Advanced.
    await withGpu(p, 'intel-uhd-i3-1215u');
    assert.equal(await tierLine(p), 'This computer: integrated Intel graphics — light models only');
    assert.equal(await p.getAttribute('[data-key=bv-gpu-tier]', 'data-tier'), 'weak');
    assert.match((await p.textContent('[data-key=asr-auto]'))!, /here Moonshine base/);
    // A heavy model says it's heavy here (still the user's choice).
    assert.match((await p.textContent('[data-key=asr-parakeet-ultra-heavy]'))!, /^Heavy for integrated Intel graphics: other pages may stutter/);
    if (SHOTS) await p.locator('[data-setting=voice]').screenshot({ path: path.join(SHOTS, `voice-gpu-tier-desk-${tag}.png`) });
    await p.click('[data-setting=voice] [role=tab][data-tab=adv]');
    assert.match((await p.textContent('[data-key=bv-gpu-why]'))!, /^Why: the GPU sustains 98 GFLOP\/s; older integrated Intel graphics/);
    // Telling Settings 16 GB doesn't lift it at 98 GFLOP/s.
    await p.selectOption('select[aria-label="This computer’s RAM"]', '16');
    assert.equal(await tierLine(p), 'This computer: integrated Intel graphics — light models only');
    if (SHOTS) await p.locator('[data-setting=voice]').screenshot({ path: path.join(SHOTS, `voice-gpu-why-desk-${tag}.png`) });
    await p.selectOption('select[aria-label="This computer’s RAM"]', '');
    await p.context().close();

    // NVIDIA GB10: strong; Parakeet 110M stays the automatic choice; no heavy warning.
    const q = await signedIn({ dark });
    await withGpu(q, 'nvidia-gb10');
    assert.equal(await tierLine(q), 'This computer: NVIDIA graphics — every model, heavy ones too (your choice)');
    assert.equal(await q.getAttribute('[data-key=bv-gpu-tier]', 'data-tier'), 'strong');
    assert.match((await q.textContent('[data-key=asr-auto]'))!, /here Parakeet 110M/);
    assert.equal(await q.locator('[data-key=asr-parakeet-ultra-heavy]').count(), 0);
    if (SHOTS) await q.locator('[data-setting=voice]').screenshot({ path: path.join(SHOTS, `voice-gpu-tier-gb10-${tag}.png`) });
    await q.context().close();
  }
  assert.deepEqual(errors, []);
});

test('Settings → Devices → Machines (0.4.14): "Most host workers at once" (0 = no limit) and the low-memory guard; light and dark', { skip, timeout: 120_000 }, async () => {
  for (const dark of [false, true]) {
    const p = await signedIn({ dark });
    await p.goto(`${BASE}/setup#settings/devices/machines`);
    await p.waitForSelector('#machines input[name=hw-max]');
    if (!dark) {
      assert.equal(await p.inputValue('#machines input[name=hw-max]'), '0', 'no limit by default');
      assert.equal(await p.isChecked('#machines input[name=hw-low-memory]'), false, 'the guard off by default');
    }
    assert.match((await p.textContent('#machines'))!, /Most host workers at once0 = no limit\. Over it, a new one waits in a queue/);
    if (!dark) {
      await p.fill('#machines input[name=hw-max]', '3');
      await p.press('#machines input[name=hw-max]', 'Enter');
      await p.waitForSelector('#machines .msg:has-text("at most 3 at once")');
      await p.check('#machines input[name=hw-low-memory]');
      await p.waitForFunction(async () => (await (await fetch('/api/one/machines', { credentials: 'same-origin' })).json()).settings?.lowMemoryGuard === true).catch(() => null);
    }
    // After the "Saved" toasts are gone.
    await p.waitForTimeout(dark ? 300 : 5000);
    if (SHOTS) await p.locator('#machines').screenshot({ path: path.join(SHOTS, `machines-host-worker-limit-${dark ? 'dark' : 'light'}.png`) });
    if (dark) {
      assert.equal(await p.inputValue('#machines input[name=hw-max]'), '3', 'saved');
      assert.equal(await p.isChecked('#machines input[name=hw-low-memory]'), true);
      await p.fill('#machines input[name=hw-max]', '0');
      await p.press('#machines input[name=hw-max]', 'Enter');
      await p.waitForSelector('#machines .msg:has-text("no limit")');
      await p.uncheck('#machines input[name=hw-low-memory]');
    }
    await p.context().close();
  }
  assert.deepEqual(errors, []);
});

test('Security & logins → Protection: the native guard card, no container jail (no allow-list, no extra hosts); light and dark', { skip, timeout: 90_000 }, async () => {
  const p = await signedIn();
  await p.goto(`${BASE}/setup#settings/security/jail`);
  const card = p.locator('[data-setting=jail]');
  await card.locator('[data-jail-badge], [data-native-guard]').first().waitFor();
  assert.match(await card.innerText(), /Protection/);
  assert.doesNotMatch(await card.innerText(), /Command jail|Extra hosts|allow-list|Allowed automatically|container|Docker/i);
  assert.equal(await card.locator('textarea[data-act=jail-hosts]').count(), 0);
  const v = await (await p.request.get(`${BASE}/api/one/state`)).json();
  assert.equal(v.jailNet, undefined, 'no container jail network in the state');
  for (const dark of SHOTS ? [false, true] : []) {
    await p.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
    await p.waitForTimeout(300);
    await p.locator('[data-setting=jail]').screenshot({ path: path.join(SHOTS, `card-protection-${dark ? 'dark' : 'light'}.png`) });
  }
  await p.emulateMedia({ colorScheme: 'light' });
  assert.deepEqual(errors, []);
});
