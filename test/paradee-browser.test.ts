import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { PARADEE_VOICE_FILES } from '../server/voicemodels.ts';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// NAT-TINYTTS1: Paradee (Heart v3 bundled offline + 9 optional voices downloaded from our own release via
// server/voicemodels.ts) in a real Chromium against a real Kriya One server + local release test server.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-paradee-browser-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-paradee-${PORT}`;
const PASSWORD = 'paradee browser test';
const SHOTS = process.env.KRIYA_PARADEE_SHOTS ?? '';
const ASSETS_DIR = process.env.KRIYA_TEST_PARADEE_ASSETS ?? '';

const FAKE = path.join(ROOT, 'fake-claude.mjs');
fs.writeFileSync(FAKE, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.302 (Claude Code)'); process.exit(0); }\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
const CLAUDE_DIR = path.join(ROOT, 'claude');
fs.mkdirSync(CLAUDE_DIR, { recursive: true });
fs.writeFileSync(path.join(CLAUDE_DIR, '.credentials.json'), '{"fake":true}');

let relMode: '404' | 'pause' | 'ok' = '404';
const relServer = http.createServer((req, res) => {
  const name = path.basename(decodeURIComponent(req.url ?? ''));
  if (relMode === '404') return void res.writeHead(404, { 'content-type': 'text/plain' }).end('Not Found');
  if (relMode === 'pause') {
    // A third of Wren, then nothing until the page has said so.
    const size = PARADEE_VOICE_FILES.wren!.gzBytes;
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(size) });
    return void res.write(Buffer.alloc(Math.floor(size / 3), 1));
  }
  const fp = ASSETS_DIR ? path.join(ASSETS_DIR, name) : '';
  if (!fp || !fs.existsSync(fp)) return void res.writeHead(404, { 'content-type': 'text/plain' }).end('Not Found');
  const buf = fs.readFileSync(fp);
  res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(buf.length) }).end(buf);
});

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
  await new Promise<void>((r) => relServer.listen(0, '127.0.0.1', () => r()));
  const relPort = (relServer.address() as { port: number }).port;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    KRIYA_MODE: 'one',
    UPA_HOME: HOME, ...ownHome(HOME),
    UPA_PORT: String(PORT),
    UPA_CANVAS_PORT: String(PORT + 1),
    UPA_NO_AGENTS: '1',
    UPA_TOOLS: 'none',
    UPA_CLAUDE_BIN: FAKE,
    CLAUDE_CONFIG_DIR: CLAUDE_DIR,
    UPA_TMUX_SOCKET: SOCKET,
    KRIYA_RELEASE_ASSETS_BASE: `http://127.0.0.1:${relPort}`,
  };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN']) delete env[k];
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([\w-]+)/)?.[1];
  assert.ok(code, 'setup code in server log');
  await post('/api/one/setup/password', { code, password: PASSWORD });
  await post('/api/one/brand', { name: 'Asha', org: 'Acme Bakes' });
  await post('/api/one/setup/finish', {});
  await post('/api/one/voice', { mode: 'browser' });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
});

after(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  relServer.close();
  fs.rmSync(ROOT, { recursive: true, force: true });
});

async function signedIn(o: { dark?: boolean; phone?: boolean } = {}): Promise<Page> {
  const ctx = await browser.newContext({
    viewport: o.phone ? { width: 390, height: 844 } : { width: 1280, height: 900 },
    colorScheme: o.dark ? 'dark' : 'light',
    ...(o.phone ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}),
  });
  await ctx.grantPermissions(['microphone'], { origin: BASE });
  contexts.push(ctx);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${o.dark ? 'dark' : o.phone ? 'phone' : 'light'}: ${e.message}`));
  p.on('console', (m) => /Content Security Policy/i.test(m.text()) && errors.push(`CSP: ${m.text().slice(0, 160)}`));
  await p.goto(`${BASE}/login`);
  await p.fill('input[type=password]', PASSWORD);
  await p.press('input[type=password]', 'Enter');
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  return p;
}

const speechTab = async (p: Page) => {
  await p.goto('about:blank');
  await p.goto(`${BASE}/setup#settings/voice/voice`);
  await p.waitForSelector('[data-setting=voice]');
  await p.locator('[data-setting=voice] [role="tab"]', { hasText: /^Speech$/ }).click();
};
const status = (p: Page) => p.locator('[data-model-key="browser.tts"]:visible').first();
const says = async (p: Page, re: RegExp) => {
  await p.waitForFunction((src) => [...document.querySelectorAll<HTMLElement>('[data-model-key="browser.tts"]')].some((e) => e.offsetParent && new RegExp(src, 's').test(e.innerText)), re.source, { timeout: 15_000 });
  return status(p).innerText();
};
const inUse = (p: Page) => p.evaluate(async () => (await (await fetch('/api/voice/status')).json()).browser?.ttsVoice as string);
const speak = (p: Page, voice: string) =>
  p.evaluate(async (voice) => {
    const bv = await import('/ui/browservoice.js' as string);
    bv.configure({ engine: 'browser', browser: { asr: 'moonshine-base', tts: 'paradee', ttsVoice: voice, device: 'wasm', language: 'en' }, revisions: {}, upstream: {}, mirror: true });
    const r = await bv.synth('Hello from Kriya One. Your meeting is at 10:30 AM.', { model: 'paradee', voice });
    return { len: r.audio.length as number, rate: r.rate as number, finite: (r.audio as Float32Array).every((x) => Number.isFinite(x)) };
  }, voice);
const spoken = (r: { len: number; rate: number; finite: boolean }, who: string) => {
  assert.equal(r.rate, 24000);
  assert.ok(r.len > 24000, `${who}: ${r.len} samples`);
  assert.equal(r.finite, true);
};
async function shots(p: Page, name: string) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const [w, width] of [['desktop', 1280], ['phone', 390]] as const)
    for (const theme of ['light', 'dark'] as const) {
      await p.setViewportSize({ width, height: 900 });
      await p.emulateMedia({ colorScheme: theme });
      await p.locator('[data-paradee-voice="wren"]').evaluate((e) => e.scrollIntoView({ block: 'center' }));
      await p.waitForTimeout(250);
      await p.screenshot({ path: path.join(SHOTS, `${name}-${w}-${theme}.png`), fullPage: true });
    }
  await p.setViewportSize({ width: 1280, height: 900 });
}

test('Settings → Voice → Speech: Heart is built in; another tiny voice downloads on Save with the same line as every model', { skip }, async () => {
  const page = await signedIn();
  await speechTab(page);
  assert.equal(await page.locator('label[data-key="tts-supertonic-3"] input[type="radio"]').isChecked(), true, 'the default stays Supertonic 3');
  const card = page.locator('label[data-key="tts-paradee"]');
  assert.match((await card.textContent()) ?? '', /Built in · works offline now/);
  await card.click();
  const radio = (id: string) => page.locator(`[data-paradee-voice="${id}"] input[type="radio"]`);
  await radio('heart').waitFor();
  assert.equal(await radio('heart').isChecked(), true);
  assert.equal(await page.locator('[data-paradee-voice][data-ready="false"] input[type="radio"]').count(), 9, 'all can be chosen');
  assert.match((await page.locator('[data-paradee-voice="wren"]').textContent()) ?? '', /4\.5 MB download/);
  const american = async (id: string) => /American pronunciation/.test((await page.locator(`[data-paradee-voice="${id}"]`).textContent()) ?? '');
  for (const id of ['bryony', 'maeve', 'edwin', 'hugh']) assert.ok(await american(id), `${id} (UK) says that it uses American pronunciation`);
  assert.equal(await american('wren'), false);
  assert.equal(await page.locator('[data-paradee-voice] button').count(), 0, 'one way to get a voice: choose it and save');

  const save = page.locator('[data-setting=voice] form button[type=submit], form:has([data-key="tts-paradee"]) button[type=submit]').first();
  await save.click();
  await page.waitForFunction(async () => (await (await fetch('/api/voice/status')).json()).browser?.tts === 'paradee');
  assert.equal(await inUse(page), 'heart');

  // Choose with the keyboard, save: downloading with its MB, the voice before stays in use; a reloaded page says the same.
  relMode = 'pause';
  await radio('heart').focus();
  await page.keyboard.press('ArrowDown');
  assert.equal(await radio('wren').isChecked(), true);
  await save.click();
  assert.match(await says(page, /Saved · downloading Paradee · Wren.*1\.\d \/ \d\.\d MB/), /Heart.*stays in use until it is ready/s);
  assert.equal(await inUse(page), 'heart');
  await shots(page, 'tiny-downloading');
  await speechTab(page);
  await says(page, /Saved · downloading Paradee · Wren/);

  // Another choice stops it; then one that fails: plain words, Heart stays, Try again.
  relMode = '404';
  await radio('everly').check();
  await save.click();
  const failed = await says(page, /Paradee · Everly.*couldn’t be downloaded/);
  assert.match(failed, /not available to download yet.*Heart.*stays in use/s);
  assert.equal(await inUse(page), 'heart');
  await shots(page, 'tiny-failed');
  spoken(await speak(page, 'heart'), 'Heart');

  // The real voice files, when their folder is given: Try again, spoken, and back to the default.
  if (ASSETS_DIR && fs.existsSync(path.join(ASSETS_DIR, PARADEE_VOICE_FILES.everly!.file))) {
    relMode = 'ok';
    await status(page).getByRole('button', { name: 'Try again' }).click();
    await says(page, /Ready: Paradee · Everly.*in use now/);
    assert.equal(await inUse(page), 'everly');
    spoken(await speak(page, 'everly'), 'Everly');
    await speechTab(page);
    assert.equal(await page.locator('[data-paradee-voice="everly"]').getAttribute('data-ready'), 'true');
    await shots(page, 'tiny-ready');
  }
  await radio('heart').check();
  await save.click();
  await page.waitForFunction(() => ![...document.querySelectorAll<HTMLElement>('[data-model-key="browser.tts"]')].some((e) => e.offsetParent && /downloading|couldn/.test(e.innerText)));
  assert.equal(await inUse(page), 'heart');
  assert.deepEqual(errors, [], `browser errors: ${errors.join('; ')}`);
});
