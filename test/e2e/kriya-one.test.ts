import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';

// End-to-end: Kriya One (KRIYA_MODE=one) as the user gets it. The real image in Docker with a fresh volume, walked in
// headless Chromium: the setup code from the log → password → name, business and logo → the agent engine: each of
// Claude Code, Codex and Antigravity started on its own real sign-in, up to the real URL (and Codex's device code) it
// shows, never further: no account is used → voice servers on this machine (Test fails behind
// the firewall, Save restarts the container, Test then passes) → the chat panel; a chat message; a page on the canvas
// from its own origin; an approval decided in the panel; the engine switched in the settings (a restart, the master on
// Codex, the chat says how to sign in to it) and back. Screenshots in light and dark, desktop and 390 px phone.
//
//   docker/build-one.sh && node --test test/e2e/kriya-one.test.ts
//   E2E_ONE_IMAGE   image (default kriya-one:local)
//   E2E_ONE_PORT    the panel's port (default 8870; the canvas is that + 100)
//   E2E_ONE_DIR     the volume folder (default a temp folder, removed after); must be empty or missing
//   E2E_ONE_KEEP=1  leave the container running (and the folder)
//   E2E_ONE_SHOTS   a folder for the screenshots
//   E2E_ONE_ASR     a speech-to-text server on this machine (default http://localhost:8150 when it answers, else a fake)
// Skips (with the reason) without Docker, the image or Chromium.

const IMAGE = process.env.E2E_ONE_IMAGE ?? 'kriya-one:local';
const PORT = Number(process.env.E2E_ONE_PORT ?? 8870);
const BASE = `http://localhost:${PORT}`;
const NAME = `kriya-one-t${PORT}`;
const KEEP = process.env.E2E_ONE_KEEP === '1';
const SHOTS = process.env.E2E_ONE_SHOTS ?? '';
const MIN = 60_000;

function findChromium() {
  if (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH;
  for (const dir of [path.join(os.homedir(), '.cache/ms-playwright'), '/opt/ms-playwright']) {
    if (!fs.existsSync(dir)) continue;
    for (const d of fs.readdirSync(dir).filter((x) => /^chromium-\d+$/.test(x)).sort().reverse())
      for (const sub of ['chrome-linux-arm64/chrome', 'chrome-linux/chrome']) if (fs.existsSync(path.join(dir, d, sub))) return path.join(dir, d, sub);
  }
  return null;
}
const CHROME = findChromium();
const missing: string[] = [];
if (spawnSync('docker', ['image', 'inspect', IMAGE], { stdio: 'ignore' }).status !== 0) missing.push(`the image ${IMAGE} (docker/build-one.sh)`);
if (!CHROME) missing.push('Chromium (CHROMIUM_PATH)');
const skip = missing.length ? `needs ${missing.join(', ')}` : false;

const DIR = process.env.E2E_ONE_DIR ? path.resolve(process.env.E2E_ONE_DIR) : fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-one-e2e-'));
const docker = (...args: string[]) => spawnSync('docker', args, { encoding: 'utf8' });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms: number, every = 1000): Promise<T> {
  const end = Date.now() + ms;
  let last: unknown = null;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(every);
  }
  throw new Error(`timed out waiting for ${what}${last ? ` (${(last as Error).message})` : ''}`);
}

// A TTS on this machine in the protocol the agent speaks: a short tone as WAV. Listens on every address, so the
// container reaches it at host.docker.internal.
let tts: http.Server;
let TTS_PORT = 0;
let ASR = process.env.E2E_ONE_ASR ?? '';
let fakeAsr: http.Server | null = null;
function wav() {
  const rate = 16000;
  const pcm = Buffer.alloc(rate * 2);
  for (let i = 0; i < rate; i++) pcm.writeInt16LE(Math.round(Math.sin((i / rate) * 2 * Math.PI * 440) * 8000), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
const listen = (s: http.Server) => new Promise<number>((r) => s.listen(0, '0.0.0.0', () => r((s.address() as { port: number }).port)));

let browser: Browser;
let ctx: BrowserContext;
let page: Page;
let cookie: { name: string; value: string } | null = null;

const VIEWS = [
  { tag: 'desktop-light', viewport: { width: 1280, height: 820 }, colorScheme: 'light' as const, isMobile: false },
  { tag: 'desktop-dark', viewport: { width: 1280, height: 820 }, colorScheme: 'dark' as const, isMobile: false },
  { tag: 'phone-light', viewport: { width: 390, height: 844 }, colorScheme: 'light' as const, isMobile: true },
  { tag: 'phone-dark', viewport: { width: 390, height: 844 }, colorScheme: 'dark' as const, isMobile: true },
];

/** The same page in all four looks (a context each, signed in with the test's cookie). */
async function shootAll(name: string, url: string, ready: string, init?: string, prep?: (p: Page) => Promise<unknown>) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const v of VIEWS) {
    const c = await browser.newContext({ viewport: v.viewport, colorScheme: v.colorScheme, isMobile: v.isMobile, hasTouch: v.isMobile, deviceScaleFactor: v.isMobile ? 2 : 1 });
    if (cookie) await c.addCookies([{ ...cookie, url: BASE }]);
    if (init) await c.addInitScript(init);
    const p = await c.newPage();
    await p.goto(BASE + url);
    if (prep) await prep(p);
    await p.waitForSelector(ready, { timeout: 30_000 });
    await sleep(800);
    await p.screenshot({ path: path.join(SHOTS, `${name}-${v.tag}.png`), fullPage: !v.isMobile });
    await c.close();
  }
}
async function shot(name: string) {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
}

before(async () => {
  if (skip) return;
  docker('rm', '-f', NAME);
  if (fs.existsSync(DIR) && fs.readdirSync(DIR).length) throw new Error(`${DIR} is not empty: Kriya One's first run wants a fresh volume`);
  for (const d of ['data', 'home', 'shared']) fs.mkdirSync(path.join(DIR, d), { recursive: true });
  tts = http.createServer((req, res) => {
    if (req.url === '/health') return void res.writeHead(200).end('ok');
    if (req.url === '/v1/tts' && req.method === 'POST') return void (req.resume(), req.on('end', () => res.writeHead(200, { 'content-type': 'audio/wav' }).end(wav())));
    res.writeHead(404).end();
  });
  TTS_PORT = await listen(tts);
  if (!ASR) {
    const real = await fetch('http://127.0.0.1:8150/health', { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
    if (real) ASR = 'http://localhost:8150';
    else {
      fakeAsr = http.createServer((req, res) => {
        if (req.url === '/health') return void res.writeHead(200).end('ok');
        if (req.url === '/v1/transcribe') return void (req.resume(), req.on('end', () => res.writeHead(200, { 'content-type': 'application/json' }).end('{"text":"a tone"}')));
        res.writeHead(404).end();
      });
      ASR = `http://localhost:${await listen(fakeAsr)}`;
    }
  }
  const run = docker(
    'run', '-d', '--name', NAME, '--hostname', 'kriya-one', '--restart', 'unless-stopped', '--stop-timeout', '30',
    '--cap-add', 'NET_ADMIN', '--cap-add', 'DAC_READ_SEARCH', '--shm-size', '1g', '--add-host', 'host.docker.internal:host-gateway',
    '-p', `127.0.0.1:${PORT}:7800`, '-p', `127.0.0.1:${PORT + 100}:7900`,
    '-e', `KRIYA_ONE_URL=${BASE}`, '-e', 'TZ=Asia/Kolkata',
    '-v', `${DIR}/data:/agent`, '-v', `${DIR}/home:/home/agent`, '-v', `${DIR}/shared:/shared`,
    IMAGE,
  );
  assert.equal(run.status, 0, run.stderr);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME!, args: ['--no-sandbox'] });
  ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: 'light' });
  page = await ctx.newPage();
});

after(async () => {
  await browser?.close();
  tts?.close();
  fakeAsr?.close();
  if (skip || KEEP) return;
  docker('rm', '-f', NAME);
  // The volume has root's and the server's files: removed from inside a throwaway container.
  docker('run', '--rm', '-u', '0', '--entrypoint', 'rm', '-v', `${DIR}:/x`, IMAGE, '-rf', '/x/data', '/x/home', '/x/shared');
  fs.rmSync(DIR, { recursive: true, force: true });
});

let code = '';

test('the container starts and prints the setup code; every page goes to /setup', { skip, timeout: 3 * MIN }, async () => {
  code = await until('the setup code in the log', () => docker('logs', NAME).stdout.match(/setup code: ([A-Z0-9]{4}-[A-Z0-9]{4})/)?.[1], 2 * MIN);
  assert.match(docker('logs', NAME).stdout, new RegExp(`open ${BASE}/setup\\?code=${code}`));
  await until('/healthz', async () => (await fetch(`${BASE}/healthz`)).ok, MIN);
  const r = await fetch(`${BASE}/`, { redirect: 'manual' });
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('location'), '/setup');
  const health = await (await fetch(`${BASE}/healthz`)).json();
  assert.equal(health.master, 'stopped'); // the master waits for the setup
});

test('first run in the browser: password → name and brand → the engine and each one’s real sign-in → voice → done', { skip, timeout: 6 * MIN }, async () => {
  await shootAll('1-password', `/setup?code=${code}`, 'input[name=password]', "sessionStorage.removeItem('kriya-one-step')");
  await page.goto(`${BASE}/setup?code=${code}`);
  assert.equal(await page.inputValue('input[name=code]'), code);
  await page.fill('input[name=password]', 'kriya one e2e password');
  await page.fill('input[name=password2]', 'kriya one e2e password');
  await page.click('button:has-text("Set password")');
  await page.waitForSelector('h2:has-text("Name and brand")');
  const c = (await ctx.cookies()).find((x) => x.name === 'kriya_one_auth');
  cookie = c ? { name: c.name, value: c.value } : null;
  assert.ok(cookie, 'signed in after the password step');

  // A logo, drawn by the browser itself.
  const art = await browser.newPage({ viewport: { width: 240, height: 80 } });
  await art.setContent('<body style="margin:0"><div style="width:240px;height:80px;display:grid;place-items:center;background:#F6E7D8;font:800 34px system-ui;color:#7A3E12">acme&nbsp;bakes</div></body>');
  const logo = await art.screenshot({ type: 'png' });
  await art.close();
  fs.writeFileSync(path.join(os.tmpdir(), 'kriya-one-logo.png'), logo);
  await page.fill('input[name=name]', 'Asha');
  await page.fill('input[name=org]', 'Acme Bakes');
  await page.setInputFiles('input[type=file]', path.join(os.tmpdir(), 'kriya-one-logo.png'));
  await shot('2-brand-filled');
  await page.click('button:has-text("Save and continue")');
  await page.waitForSelector('h2:has-text("Choose your agent engine")');
  assert.match((await page.textContent('#name')) ?? '', /Asha · Acme Bakes/);
  await shootAll('2-brand', '/setup', 'h2', "sessionStorage.setItem('kriya-one-step', '1')");

  await shootAll('3-engine', '/setup', 'h2:has-text("Choose your agent engine")', "sessionStorage.setItem('kriya-one-step', '2')");
  const engines = await page.evaluate(async () => (await (await fetch('/api/one/state')).json()).engine.list);
  assert.deepEqual(engines.map((e: { id: string; available: boolean }) => [e.id, e.available]), [['claude', true], ['codex', true], ['agy', true], ['local', true]], 'all four on arm64 and x86_64');
  assert.equal(await page.isChecked('input[name=engine][value=claude]'), true, 'Claude Code until another is chosen');

  // Claude Code's real sign-in, up to its URL (no credential is used).
  await page.click('button:has-text("Sign in with Claude.ai")');
  const link = await page.waitForSelector('a[href*="/oauth/authorize?"]', { timeout: 90_000 });
  const href = (await link.getAttribute('href')) ?? '';
  assert.match(href, /^https:\/\/[\w.-]+\/(\S+\/)?oauth\/authorize\?\S+$/);
  assert.match(href, /client_id=/);
  await shot('3-claude-url');
  await page.click('button:has-text("Cancel")');

  // Codex's real device-code sign-in: the OpenAI URL and the one-time code (never entered).
  await page.check('input[name=engine][value=codex]');
  await page.click('button:has-text("Sign in with ChatGPT")');
  const clink = await page.waitForSelector('a[href^="https://auth.openai.com/"]', { timeout: 90_000 });
  assert.match((await clink.getAttribute('href')) ?? '', /^https:\/\/auth\.openai\.com\/\S+$/);
  assert.match(((await page.textContent('.devcode')) ?? '').trim(), /^[A-Z0-9]{4,5}-[A-Z0-9]{4,6}$/);
  await shot('3-codex-code');
  await shootAll('3-codex', '/setup', '.devcode', "sessionStorage.setItem('kriya-one-step', '2')", (p) => p.check('input[name=engine][value=codex]'));
  await page.click('button:has-text("Cancel")');

  // Antigravity's real Google sign-in: agy's own link (the code Google shows is never pasted).
  await page.check('input[name=engine][value=agy]');
  await page.click('button:has-text("Sign in with Google")');
  const glink = await page.waitForSelector('a[href^="https://accounts.google.com/o/oauth2/"]', { timeout: 120_000 });
  assert.match((await glink.getAttribute('href')) ?? '', /client_id=[\w.-]+\.apps\.googleusercontent\.com/);
  await shot('3-agy-url');
  await shootAll('3-agy', '/setup', 'a[href^="https://accounts.google.com/o/oauth2/"]', "sessionStorage.setItem('kriya-one-step', '2')", (p) => p.check('input[name=engine][value=agy]'));
  await page.click('button:has-text("Cancel")');

  // The first agent runs on Claude Code here (the switch is tested in the settings); its sign-in is skipped.
  await page.check('input[name=engine][value=claude]');
  await page.click('button:has-text("Skip the sign-in")');

  // Voice: servers on this machine. The firewall lets them through only after a restart.
  await page.waitForSelector('h2:has-text("Voice")');
  await page.check('input[name=voice-mode][value=servers]');
  await page.fill('input[name=asr-url]', ASR);
  await page.fill('input[name=tts-url]', `http://localhost:${TTS_PORT}`);
  await page.click('button:has-text("Test")');
  await page.waitForSelector('.msg.err:has-text("didn’t answer")', { timeout: 90_000 });
  assert.match((await page.textContent('#app')) ?? '', /after a restart/);
  await shot('4-voice-blocked');
  await page.click('button:has-text("Save and continue")');
  await page.waitForSelector('text=restarts to let the new address through');
  // The container restarts (its restart policy), the page reloads on the same step.
  await until('the restart', () => Number(docker('inspect', NAME, '--format', '{{.RestartCount}}').stdout.trim()) >= 1, 2 * MIN);
  await until('the panel back', async () => (await fetch(`${BASE}/healthz`)).ok, 2 * MIN);
  await sleep(4000); // the page sees it too, and reloads
  await page.waitForSelector('h2:has-text("Voice")', { timeout: 3 * MIN });
  await page.check('input[name=voice-mode][value=servers]');
  await page.waitForSelector('input[name=asr-url]');
  assert.equal(await page.inputValue('input[name=asr-url]'), ASR);
  assert.match(docker('logs', NAME).stdout + docker('logs', NAME).stderr, new RegExp(`firewall host ports=[\\d,]*${TTS_PORT}`));
  await page.click('button:has-text("Test")');
  await page.waitForSelector('.msg.ok:has-text("Both answered")', { timeout: 90_000 });
  await shot('4-voice-ok');
  await shootAll('4-voice', '/setup', 'h2:has-text("Voice")', "sessionStorage.setItem('kriya-one-step', '3')");
  await page.click('button:has-text("Save and continue")');
  await page.waitForSelector('h2:has-text("is ready")');
  await shot('5-done');
  await page.click('button:has-text("Open the chat")');
  await page.waitForSelector('#input', { timeout: 60_000 });
  assert.match(await page.title(), /Asha/);
});

test('the chat, the canvas from its own origin, an approval in the panel', { skip, timeout: 5 * MIN }, async () => {
  // The master starts once the setup is finished; it isn't signed in to Claude, and says so in the chat.
  await until('the master', async () => (await (await fetch(`${BASE}/healthz`)).json()).master, 2 * MIN);
  await page.fill('#input', 'Hello Asha');
  await page.press('#input', 'Enter');
  await page.waitForSelector('#messages :text("Hello Asha")');
  await page.waitForSelector('#messages :text-matches("not signed in|sign in|/login", "i")', { timeout: 3 * MIN });

  // A page on the canvas, as the master puts one there (its own session token, from its state file).
  const state = await until('the master token', () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(DIR, 'data', 'state', 'state.json'), 'utf8')).sessions?.master?.token as string;
    } catch {
      return null;
    }
  }, MIN);
  const agent = async (verb: string, body: unknown) => {
    const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${state}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json();
    assert.equal(r.status, 200, JSON.stringify(j));
    return j;
  };
  const shown = await agent('canvas_show', { title: 'Welcome', html: '<!doctype html><html><body style="font:18px system-ui;padding:24px"><h1 id="hi">Hello from Kriya One</h1><p>One assistant, one container.</p></body></html>' });
  await page.waitForSelector('nav.tabs :text("Welcome")', { timeout: 30_000 });
  const frame = await until('the canvas page', async () => {
    for (const f of page.frames()) if (f !== page.mainFrame() && (await f.$('#hi').catch(() => null))) return f;
    return null;
  }, 30_000, 500);
  assert.equal(new URL(frame.url()).port, String(PORT + 100)); // the canvas origin: cross-origin to the panel
  const ap = await agent('request_approval', { title: 'Publish the welcome page', item_id: shown.item_id });
  await page.waitForSelector('button.primary:has-text("Approve")', { timeout: 30_000 });
  await shot('6-chat-canvas-approval');
  await shootAll('6-chat-canvas', '/', '#input');
  await page.locator('button.primary:has-text("Approve")').first().click();
  await until('the approval decided', async () => {
    const s = await page.evaluate(async () => (await fetch('/api/approvals')).json());
    return !s.approvals.some((a: { id: string }) => a.id === ap.approval_id);
  }, 30_000, 500);
});

test('the settings page: the categories, secrets write-only, what is not in Kriya One yet; the engine switched and back', { skip, timeout: 12 * MIN }, async () => {
  await page.goto(`${BASE}/setup`);
  await page.waitForSelector('h1:has-text("Kriya One settings")');
  await shootAll('7-settings', '/setup', 'h1:has-text("Kriya One settings")');
  await page.click('a.tile[data-section=security]');
  await page.waitForSelector('h1:has-text("Security & logins")');
  await page.fill('input[aria-label="Secret name"]', 'GH_TOKEN');
  await page.fill('input[aria-label="Secret value"]', 'ghp_e2e_not_a_real_token');
  await page.click('button:has-text("Save secret")');
  await page.waitForSelector('code:has-text("GH_TOKEN")');
  assert.ok(!((await page.content()).includes('ghp_e2e_not_a_real_token')));
  await page.goto(`${BASE}/setup#settings/later`);
  await page.waitForSelector('h2:has-text("Not in Kriya One yet")');
  await shootAll('7-settings-security', '/setup#settings/security', 'code:has-text("GH_TOKEN")');
  // The server's folder is its own: the user's uid (the sessions' too) can't read it.
  const one = fs.statSync(path.join(DIR, 'data', '.one'));
  assert.equal(one.mode & 0o777, 0o700);
  assert.notEqual(one.uid, process.getuid?.());
  assert.throws(() => fs.readdirSync(path.join(DIR, 'data', '.one')), /EACCES/);

  // The engine, switched: Codex (gpt-5.5, high). Use this engine restarts Kriya One; the master then runs on Codex,
  // and the chat says how to sign in to it.
  const restarts = Number(docker('inspect', NAME, '--format', '{{.RestartCount}}').stdout.trim());
  await page.goto(`${BASE}/setup#settings/assistant`);
  await page.waitForSelector('h1:has-text("Assistant")');
  await page.check('input[name=engine][value=codex]');
  await page.fill('input[name=engine-model-id]', 'gpt-5.5');
  await page.selectOption('select[name=engine-effort]', 'high');
  await page.click('button:has-text("Use this engine")');
  await page.waitForSelector('text=restarts to run on Codex');
  await until('the restart', () => Number(docker('inspect', NAME, '--format', '{{.RestartCount}}').stdout.trim()) > restarts, 2 * MIN);
  await until('the panel back', async () => (await fetch(`${BASE}/healthz`)).ok, 2 * MIN);
  await page.waitForSelector('h1:has-text("Assistant")', { timeout: 2 * MIN });
  await page.waitForSelector('[data-engine-row=codex][data-default=true] input[name=engine]:checked', { timeout: MIN });
  await shootAll('8-engine-codex', '/setup#settings/assistant', '[data-engine-row=codex][data-default=true] input[name=engine]:checked');
  await page.goto(`${BASE}/`);
  await page.waitForSelector('#input', { timeout: MIN });
  const st = await page.evaluate(async () => (await (await fetch('/api/state')).json()).config);
  assert.equal(st.harness, 'codex');
  assert.match(st.harnessLabel, /Codex · gpt-5\.5/);
  await until('the master', async () => (await (await fetch(`${BASE}/healthz`)).json()).master, 2 * MIN);
  await page.fill('#input', 'Hello on Codex');
  await page.press('#input', 'Enter');
  await page.waitForSelector('#messages :text("Codex is not signed in")', { timeout: 3 * MIN });
  await shot('8-chat-codex-signin');

  // And back to Claude Code.
  const again = Number(docker('inspect', NAME, '--format', '{{.RestartCount}}').stdout.trim());
  await page.goto(`${BASE}/setup#settings/assistant`);
  await page.waitForSelector('h1:has-text("Assistant")');
  await page.check('input[name=engine][value=claude]');
  await page.click('button:has-text("Use this engine")');
  await until('the restart', () => Number(docker('inspect', NAME, '--format', '{{.RestartCount}}').stdout.trim()) > again, 2 * MIN);
  await until('the panel back', async () => (await fetch(`${BASE}/healthz`)).ok, 2 * MIN);
  await page.waitForSelector('[data-engine-row=claude][data-default=true] input[name=engine]:checked', { timeout: 2 * MIN });
  assert.equal(await page.evaluate(async () => (await (await fetch('/api/state')).json()).config.harness), 'claude');
  // The engines keep their sign-ins in the assistant's home volume, never in /agent/.one (which the server alone reads).
  assert.ok(!fs.existsSync(path.join(DIR, 'data', 'auth.json')));

  const size = docker('image', 'inspect', IMAGE, '--format', '{{.Size}}').stdout.trim();
  console.log(`kriya-one e2e: image ${IMAGE} ${(Number(size) / 1e9).toFixed(2)} GB (compressed content); panel ${BASE}`);
});
