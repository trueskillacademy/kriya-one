import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// NAT-LANG1 browser test: Language picker in Settings → Models & services (Add + per-row edit)
// and in Voice (Settings → Voice / Setup → Voice), backed by fake local TTS & ASR HTTP servers.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('t2-lang1-browser-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-lang1-${PORT}`;
const PASSWORD = 'lang1 picker password';

const FAKE_CLAUDE = path.join(ROOT, 'fake-claude.mjs');
fs.writeFileSync(FAKE_CLAUDE, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.302 (Claude Code)'); process.exit(0); }\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
const CLAUDE_DIR = path.join(ROOT, 'claude');
fs.mkdirSync(CLAUDE_DIR, { recursive: true });
fs.writeFileSync(path.join(CLAUDE_DIR, '.credentials.json'), '{"fake":true}');

// Fake TTS server advertising supported languages in /v1/voices
const tts = http.createServer((req, res) => {
  req.resume();
  if (req.url === '/health') return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
  if (req.url === '/v1/voices') {
    return void res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        default: 'Ananya',
        languages: ['en', 'en-IN', 'hi', 'kn'],
        voices: [
          { id: 'Ananya', gender: 'female', language: 'hi' },
          { id: 'Rohan', gender: 'male', language: 'en-IN' },
        ],
      }),
    );
  }
  if (req.url === '/v1/tts' && req.method === 'POST') return void req.on('end', () => res.writeHead(200, { 'content-type': 'audio/wav' }).end(Buffer.alloc(4000, 1)));
  res.writeHead(404).end('{}');
});

// Fake ASR server without a language list (exercises fallback common languages)
const asr = http.createServer((req, res) => {
  req.resume();
  if (req.url === '/health') return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
  if (req.url === '/v1/models') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'granite-speech' }] }));
  if (req.url === '/v1/transcribe' && req.method === 'POST') return void req.on('end', () => res.writeHead(200, { 'content-type': 'application/json' }).end('{"text":"ok"}'));
  res.writeHead(404).end('{}');
});

let TTS_PORT = 0;
let ASR_PORT = 0;
let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let browser: Browser;
const contexts: BrowserContext[] = [];
const errors: string[] = [];

function navigate(p: string): Promise<string> {
  return new Promise((resolve, reject) =>
    http
      .get(BASE + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
        let s = '';
        r.setEncoding('utf8');
        r.on('data', (c) => (s += c));
        r.on('end', () => resolve(s));
      })
      .on('error', reject),
  );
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
  await new Promise<void>((r) => tts.listen(0, '127.0.0.1', () => r()));
  await new Promise<void>((r) => asr.listen(0, '127.0.0.1', () => r()));
  TTS_PORT = (tts.address() as { port: number }).port;
  ASR_PORT = (asr.address() as { port: number }).port;

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    KRIYA_MODE: 'one',
    UPA_HOME: HOME, ...ownHome(HOME),
    UPA_PORT: String(PORT),
    UPA_CANVAS_PORT: String(PORT + 1),
    UPA_NO_AGENTS: '1',
    UPA_TOOLS: 'none',
    UPA_CLAUDE_BIN: FAKE_CLAUDE,
    CLAUDE_CONFIG_DIR: CLAUDE_DIR,
    UPA_TMUX_SOCKET: SOCKET,
    KRIYA_ONE_HEALTH_MS: '60000',
  };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN']) delete env[k];
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });

  // Finish initial setup via API so Settings is unlocked
  const code = out.match(/setup code: ([\w-]+)/)?.[1];
  assert.ok(code, 'the setup code in the log');
  await post('/api/one/setup/password', { code, password: PASSWORD });
  await post('/api/one/brand', { name: 'Kriya Lang1 Test' });
  await post('/api/one/setup/finish', {});

  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
});

after(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  if (browser) await browser.close().catch(() => {});
  if (server && server.exitCode === null) {
    server.kill('SIGTERM');
    await new Promise<void>((r) => server!.once('exit', () => r()));
  }
  tts.close();
  asr.close();
});

async function openPage() {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 850 } });
  contexts.push(ctx);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(`${BASE}/login`);
  await p.fill('input[type=password]', PASSWORD);
  await p.press('input[type=password]', 'Enter');
  await p.waitForURL((u) => !u.pathname.endsWith('/login'));
  return p;
}

test('NAT-LANG1: Language picker in Models & services (Add + Edit) and in Voice servers', { skip, timeout: 90_000 }, async () => {
  const p = await openPage();
  await p.goto(`${BASE}/setup#settings/models/services`);
  await p.waitForSelector('form[aria-label="Add a service"]');

  // 1. Check a TTS server that advertises languages → Add form's Language select populates with Auto-detect + advertised list
  await p.fill('input[name=svc-url]', `127.0.0.1:${TTS_PORT}`);
  await p.fill('input[name=svc-label]', 'Maya TTS');
  await p.click('form[aria-label="Add a service"] button[data-act=check]');
  await p.waitForSelector('[data-probe=ok]');
  const ttsLangOpts = await p.$$eval('select[name=svc-language] option', (os) => os.map((o) => (o as HTMLOptionElement).value));
  assert.deepEqual(ttsLangOpts, ['', 'en', 'en-IN', 'hi', 'kn']);
  assert.equal(await p.textContent('select[name=svc-language] option[value=""]'), 'Auto-detect');

  // Pick Hindi and Add
  await p.selectOption('select[name=svc-language]', 'hi');
  await p.click('form[aria-label="Add a service"] button[type=submit]');
  await p.waitForSelector('li[data-service=tts]');
  assert.match((await p.textContent('li[data-service=tts]'))!, /language Hindi \(hi\)/);
  assert.equal(await p.inputValue('select[name=language-tts]'), 'hi');

  // Edit language inline on the TTS service row → en-IN
  await p.selectOption('select[name=language-tts]', 'en-IN');
  await p.waitForFunction(() => /Indian English \(en-IN\)/.test(document.querySelector('[data-msg=services]')?.textContent ?? ''));
  assert.match((await p.textContent('li[data-service=tts]'))!, /language Indian English \(en-IN\)/);

  // 2. Add an ASR server without a language list → fallback common languages
  if ((await p.getAttribute('details[data-key=add-service]', 'open')) === null) await p.click('details[data-key=add-service] summary');
  await p.fill('input[name=svc-url]', `127.0.0.1:${ASR_PORT}`);
  await p.selectOption('select[name=svc-kind]', 'asr');
  await p.fill('input[name=svc-label]', 'Granite ASR');
  await p.click('form[aria-label="Add a service"] button[type=submit]');
  await p.waitForSelector('li[data-service=asr]');
  const asrLangOpts = await p.$$eval('select[name=language-asr] option', (os) => os.map((o) => (o as HTMLOptionElement).value));
  assert.equal(asrLangOpts[0], '');
  assert.ok(asrLangOpts.includes('en-IN') && asrLangOpts.includes('kn') && asrLangOpts.includes('ta'), asrLangOpts.join(','));
  await p.selectOption('select[name=language-asr]', 'kn');
  await p.waitForFunction(() => /Kannada \(kn\)/.test(document.querySelector('[data-msg=services]')?.textContent ?? ''));
  assert.match((await p.textContent('li[data-service=asr]'))!, /language Kannada \(kn\)/);

  // 3. Voice card (same component as Setup → Voice): both TTS and ASR show Language pickers with saved values
  await p.goto(`${BASE}/setup#settings/voice/voice`);
  await p.check('input[name=voice-mode][value=servers]');
  await p.waitForFunction(() => (document.querySelector('select[name=tts-language]') as HTMLSelectElement | null)?.value === 'en-IN');
  await p.waitForFunction(() => (document.querySelector('select[name=asr-language]') as HTMLSelectElement | null)?.value === 'kn');
  assert.deepEqual(
    await p.$$eval('select[name=tts-language] option', (os) => os.map((o) => (o as HTMLOptionElement).value)),
    ['', 'en', 'en-IN', 'hi', 'kn'],
  );

  // Change TTS to hi and ASR to Auto-detect (''), save, and verify persisted state
  await p.selectOption('select[name=tts-language]', 'hi');
  await p.selectOption('select[name=asr-language]', '');
  await p.click('form.card button[type=submit]:has-text("Save")');
  await p.waitForFunction(async () => {
    const st = await (await fetch('/api/one/state')).json();
    return st.voice.tts?.language === 'hi' && st.voice.asr?.language === undefined;
  });

  assert.deepEqual(errors, [], `page errors: ${errors.join('; ')}`);
});
