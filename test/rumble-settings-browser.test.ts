import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// Settings → Voice & speech → Speech-to-text (web/onevoice.js browserPanel) and Rumble-2-Flash (0.4.10 V6), on the real
// server (KRIYA_MODE=one): its card only in a browser that can run it (WebGPU, JSPI, a GPU the self-test calls
// capable), marked opt-in, "✓ on this server" when the local model folder has it; in a browser without WebGPU, no
// card. Light and dark. With WEBGPU_CHROMIUM (a Chromium whose WebGPU has a real adapter, e.g. the headless shell on
// a GPU machine) the first part runs; with CHROMIUM_PATH alone, the second. KRIYA_SETTINGS_SHOTS: where screenshots go.

const GPU_CHROME = process.env.WEBGPU_CHROMIUM ?? '';
const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-rumble-settings-');
const HOME = path.join(ROOT, 'agent');
const MODELS = path.join(ROOT, 'models');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-rumble-settings-${PORT}`;
const PASSWORD = 'rumble settings password';
const SHOTS = process.env.KRIYA_SETTINGS_SHOTS ?? '';
const FLAGS = ['--enable-unsafe-webgpu', '--enable-features=Vulkan,WebGPU', '--use-angle=vulkan', '--use-vulkan', '--ignore-gpu-blocklist', '--enable-gpu'];
const FAKE = path.join(ROOT, 'fake-claude.mjs');
const CLAUDE_DIR = path.join(ROOT, 'claude');

let server: ChildProcess | null = null;
let out = '';
let cookie = '';
const browsers: Browser[] = [];
const contexts: BrowserContext[] = [];
const errors: string[] = [];

async function post(p: string, body: unknown) {
  const page = await new Promise<string>((resolve, reject) =>
    http.get(`${BASE}/setup`, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
      let s = '';
      r.setEncoding('utf8');
      r.on('data', (c) => (s += c));
      r.on('end', () => resolve(s));
    }).on('error', reject));
  const token = page.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(BASE + p, { method: 'POST', headers: { ...(cookie ? { cookie } : {}), 'x-upa-panel': token, 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  assert.ok(r.status < 300, `${p}: ${r.status} ${await r.text()}`);
}

before(async () => {
  if (skip) return;
  fs.writeFileSync(FAKE, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.302 (Claude Code)'); process.exit(0); }\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
  fs.mkdirSync(CLAUDE_DIR, { recursive: true });
  fs.writeFileSync(path.join(CLAUDE_DIR, '.credentials.json'), '{"fake":true}');
  // The local model folder with the model's files (stand-ins: the card only counts them).
  fs.mkdirSync(path.join(MODELS, 'rumble-2-flash-web'), { recursive: true });
  for (const f of ['prompt_config.json', 'mel_filters.json', 'tokenizer.json', 'embed_scales.f32.bin', 'embed_tokens.int8.bin', 'encoder.onnx', 'decoder.onnx', 'LICENSE', 'README.md']) fs.writeFileSync(path.join(MODELS, 'rumble-2-flash-web', f), 'x');
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_CLAUDE_BIN: FAKE, CLAUDE_CONFIG_DIR: CLAUDE_DIR, UPA_TMUX_SOCKET: SOCKET, KRIYA_MODEL_DIR: MODELS };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'UPA_VOICE_MIRROR']) delete env[k];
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
});

after(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  for (const b of browsers) await b.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

async function voicePage(exe: string, args: string[], dark: boolean): Promise<Page> {
  const { chromium } = await import('playwright-core');
  const b = await chromium.launch({ executablePath: exe, args });
  browsers.push(b);
  const ctx = await b.newContext({ viewport: { width: 1280, height: 1500 }, colorScheme: dark ? 'dark' : 'light' });
  contexts.push(ctx);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => /Content Security Policy/i.test(m.text()) && errors.push(`CSP: ${m.text().slice(0, 160)}`));
  await p.goto(`${BASE}/login`);
  await p.fill('input[type=password]', PASSWORD);
  await p.press('input[type=password]', 'Enter');
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  await p.goto(`${BASE}/setup#settings/voice/voice`);
  await p.waitForSelector('[data-setting=voice] [data-model=auto]');
  return p;
}

for (const dark of [false, true]) {
  test(`with a capable GPU: the Rumble-2-Flash card, opt-in, its files on this server (${dark ? 'dark' : 'light'})`, { skip: skip || (!GPU_CHROME || !fs.existsSync(GPU_CHROME) ? 'no WebGPU Chromium (WEBGPU_CHROMIUM)' : false), timeout: 120_000 }, async (t) => {
    const p = await voicePage(GPU_CHROME, FLAGS, dark);
    // The GPU self-test runs after the page is drawn (browservoice.js gpuBench keeps its result in localStorage); the
    // card comes with it.
    const bench = await p
      .waitForFunction(() => JSON.parse(localStorage.getItem('kriya-one.gpu-bench') ?? 'null')?.gflops ?? false, null, { timeout: 30_000 })
      .then((h) => h.jsonValue() as Promise<number>)
      .catch(() => 0);
    if (!(bench >= 1000)) return t.skip(`no capable WebGPU here (self-test ${bench} GFLOP/s)`);
    const card = p.locator('[data-setting=voice] label.vcard[data-model=rumble-2-flash]');
    await card.waitFor();
    const text = (await card.textContent())!;
    assert.match(text, /Best for Indian English/);
    assert.match(text, /Rumble-2-Flash/);
    assert.match(text, /best for Indian English \(names and numbers too\), ~600 MB, needs a strong GPU/);
    assert.match(text, /608 MB download/);
    assert.match(text, /Only when you choose it: never picked automatically/);
    assert.match(text, /Licence: Apache-2\.0 \(Reson8 Rumble-2-Flash/);
    assert.match(text, /✓ on this server/);
    assert.doesNotMatch(text, /Recommended for this computer/);
    assert.doesNotMatch(text, /hears instead/);
    // "Automatic" is not it.
    assert.doesNotMatch((await p.textContent('[data-setting=voice] [data-model=auto]'))!, /Rumble/);
    // Chosen: saved as the speech-to-text model.
    await card.locator('input[type=radio]').check();
    assert.ok(await card.locator('input[type=radio]').isChecked());
    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      // (Centred, so the page's sticky top bar doesn't cover the cards.)
      const cards = p.locator('[data-setting=voice] .vcards').first();
      await cards.evaluate((e) => e.scrollIntoView({ block: 'center' }));
      await card.screenshot({ path: path.join(SHOTS, `rumble-card-${dark ? 'dark' : 'light'}.png`) });
      await cards.screenshot({ path: path.join(SHOTS, `asr-cards-${dark ? 'dark' : 'light'}.png`) });
    }
    assert.deepEqual(errors, []);
  });
}

test('without WebGPU: no Rumble-2-Flash card (the others as before)', { skip, timeout: 120_000 }, async () => {
  const p = await voicePage(CHROME, [], false);
  await p.waitForSelector('[data-setting=voice] label.vcard[data-model=parakeet-110m]');
  await p.waitForTimeout(1500); // the probe and (no) self-test
  assert.equal(await p.locator('[data-setting=voice] label.vcard[data-model=rumble-2-flash]').count(), 0);
  for (const id of ['moonshine-tiny', 'moonshine-base', 'parakeet-110m', 'fluid-speech-mini', 'parakeet-ultra']) assert.equal(await p.locator(`[data-setting=voice] label.vcard[data-model=${id}]`).count(), 1, id);
  if (SHOTS) {
    const cards = p.locator('[data-setting=voice] .vcards').first();
    await cards.evaluate((e) => e.scrollIntoView({ block: 'center' }));
    await cards.screenshot({ path: path.join(SHOTS, 'asr-cards-no-webgpu-light.png') });
  }
  assert.deepEqual(errors, []);
});
