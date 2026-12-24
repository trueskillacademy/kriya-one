import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';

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

let relMode: '404' | 'wrong-hash' | 'ok' = '404';
const relServer = http.createServer((req, res) => {
  const name = path.basename(decodeURIComponent(req.url ?? ''));
  if (relMode === '404') return void res.writeHead(404, { 'content-type': 'text/plain' }).end('Not Found');
  if (relMode === 'wrong-hash') {
    const bad = Buffer.alloc(1024, 0xaa);
    return void res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(bad.length) }).end(bad);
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
    UPA_HOME: HOME,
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

test('Settings → Voice → Speech: Paradee Heart v3 offline, 9 optional voices gated, 404/bad-hash keep Heart, real download + synthesis', { skip }, async () => {
  const page = await signedIn();
  await page.goto(`${BASE}/setup#settings/voice/voice`);
  await page.waitForSelector('[data-setting=voice]');
  await page.locator('[data-setting=voice] [role="tab"]', { hasText: /^Speech$/ }).click();

  // Default stays Supertonic 3.
  const superChecked = await page.locator('label[data-key="tts-supertonic-3"] input[type="radio"]').isChecked();
  assert.equal(superChecked, true, 'default TTS remains Supertonic 3');

  // Paradee card is visible with offline badge.
  const paradeeCard = page.locator('label[data-key="tts-paradee"]');
  await paradeeCard.waitFor({ state: 'visible' });
  assert.match((await paradeeCard.textContent()) ?? '', /Built in · works offline now/);
  await paradeeCard.click();

  // Heart is ready & selected; all 9 optional voices are locked (no radio) and show download size.
  const heartRow = page.locator('[data-paradee-voice="heart"]');
  await heartRow.waitFor({ state: 'visible' });
  assert.equal(await heartRow.getAttribute('data-ready'), 'true');
  assert.equal(await heartRow.locator('input[type="radio"]').isChecked(), true);
  assert.equal(await page.locator('[data-paradee-voice][data-ready="false"]').count(), 9);
  assert.equal(await page.locator('[data-paradee-voice][data-ready="false"] input[type="radio"]').count(), 0);
  const wrenBtn = page.locator('button[name="paradee-dl-wren"]');
  assert.match((await wrenBtn.textContent()) ?? '', /4\.5 MB/);

  // 404 from release server: plain message, keeps Heart, Wren stays locked.
  relMode = '404';
  await wrenBtn.click();
  const msg = page.locator('[data-key="paradee-dl-msg"]');
  await msg.waitFor({ state: 'visible' });
  await page.waitForFunction(() => /Keeping Heart/.test(document.querySelector('[data-key="paradee-dl-msg"]')?.textContent ?? ''));
  assert.match((await msg.textContent()) ?? '', /not available to download yet.*Keeping Heart/i);
  assert.equal(await page.locator('[data-paradee-voice="wren"]').getAttribute('data-ready'), 'false');
  assert.equal(await heartRow.locator('input[type="radio"]').isChecked(), true);

  if (SHOTS) {
    fs.mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS, 'paradee-desktop-light.png'), fullPage: true });
  }

  // Wrong hash from release server: plain message, keeps Heart, Everly stays locked.
  relMode = 'wrong-hash';
  await page.locator('button[name="paradee-dl-everly"]').click();
  await page.waitForFunction(() => /Everly/.test(document.querySelector('[data-key="paradee-dl-msg"]')?.textContent ?? '') && /Keeping Heart/.test(document.querySelector('[data-key="paradee-dl-msg"]')?.textContent ?? ''));
  assert.equal(await page.locator('[data-paradee-voice="everly"]').getAttribute('data-ready'), 'false');
  assert.equal(await heartRow.locator('input[type="radio"]').isChecked(), true);

  // Real Heart v3 synthesis in the browser Web Worker (100% offline, zero external URLs).
  const heartSynth = await page.evaluate(async () => {
    const bv = await import('/ui/browservoice.js');
    bv.configure({ engine: 'browser', browser: { asr: 'moonshine-base', tts: 'paradee', ttsVoice: 'heart', device: 'wasm', language: 'en' }, revisions: {}, upstream: {}, mirror: true });
    const r = await bv.synth('Hello from Kriya One. Your meeting is at 10:30 AM.', { model: 'paradee', voice: 'heart' });
    let finite = true;
    for (let i = 0; i < r.audio.length; i++) if (!Number.isFinite(r.audio[i])) finite = false;
    return { len: r.audio.length, rate: r.rate, finite };
  });
  assert.equal(heartSynth.rate, 24000);
  assert.ok(heartSynth.len > 24000, `Heart synthesized ${heartSynth.len} samples`);
  assert.equal(heartSynth.finite, true);

  // If real release assets directory is provided, test real download + synthesis of Wren.
  if (ASSETS_DIR && fs.existsSync(path.join(ASSETS_DIR, 'default-9a48ecf2.pdn.gz'))) {
    relMode = 'ok';
    await page.locator('button[name="paradee-dl-wren"]').click();
    await page.waitForFunction(() => document.querySelector('[data-paradee-voice="wren"]')?.getAttribute('data-ready') === 'true');
    assert.equal(await page.locator('[data-paradee-voice="wren"] input[type="radio"]').isChecked(), true);

    const wrenSynth = await page.evaluate(async () => {
      const bv = await import('/ui/browservoice.js');
      const r = await bv.synth('Hello from Kriya One. Your meeting is at 10:30 AM.', { model: 'paradee', voice: 'wren' });
      let finite = true;
      for (let i = 0; i < r.audio.length; i++) if (!Number.isFinite(r.audio[i])) finite = false;
      return { len: r.audio.length, rate: r.rate, finite };
    });
    assert.equal(wrenSynth.rate, 24000);
    assert.ok(wrenSynth.len > 24000, `Wren synthesized ${wrenSynth.len} samples`);
    assert.equal(wrenSynth.finite, true);
  }

  // Dark desktop + phone width screenshots & smoke check.
  if (SHOTS) {
    const darkPage = await signedIn({ dark: true });
    await darkPage.goto(`${BASE}/setup#settings/voice/voice`);
    await darkPage.waitForSelector('[data-setting=voice]');
    await darkPage.locator('[data-setting=voice] [role="tab"]', { hasText: /^Speech$/ }).click();
    await darkPage.locator('label[data-key="tts-paradee"]').click();
    await darkPage.locator('[data-paradee-voice="heart"]').waitFor({ state: 'visible' });
    await darkPage.screenshot({ path: path.join(SHOTS, 'paradee-desktop-dark.png'), fullPage: true });

    const phonePage = await signedIn({ phone: true });
    await phonePage.goto(`${BASE}/setup#settings/voice/voice`);
    await phonePage.waitForSelector('[data-setting=voice]');
    await phonePage.locator('[data-setting=voice] [role="tab"]', { hasText: /^Speech$/ }).click();
    await phonePage.locator('label[data-key="tts-paradee"]').click();
    await phonePage.locator('[data-paradee-voice="heart"]').waitFor({ state: 'visible' });
    await phonePage.screenshot({ path: path.join(SHOTS, 'paradee-phone-light.png'), fullPage: true });
  }

  assert.deepEqual(errors, [], `browser errors: ${errors.join('; ')}`);
});
