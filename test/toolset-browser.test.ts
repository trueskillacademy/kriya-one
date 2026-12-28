import { chooseClassic } from './welcome.ts';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';

// NAT-SHELL1 (0.5.4): browser verification of
// 1. Worker card displays "Tools the model got" (toolsShown) for shell and full workers.
// 2. Settings → Assistant → Engines persists per-engine toolset (Claude Code) and shows
//    "shell toolset not supported" on Codex.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-ts-ui-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-tsui-${PORT}`;
const PASSWORD = 'toolset ui test';
const WID_SHELL = 'w_tsshell01';
const WID_FULL = 'w_tsfull001';
const FOLDER = path.join(ROOT, 'ws', 'demo');

const FAKE = path.join(ROOT, 'fake-claude.mjs');
fs.mkdirSync(ROOT, { recursive: true });
fs.writeFileSync(FAKE, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.348 (Claude Code)'); process.exit(0); }\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
const FAKE_CODEX = path.join(ROOT, 'fake-codex.mjs');
fs.writeFileSync(FAKE_CODEX, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('codex-cli 0.166.0'); process.exit(0); }\nconsole.log('Logged in using ChatGPT');\n`, { mode: 0o755 });
const CLAUDE_DIR = path.join(ROOT, 'claude');
fs.mkdirSync(CLAUDE_DIR, { recursive: true });
fs.writeFileSync(path.join(CLAUDE_DIR, '.credentials.json'), '{"fake":true}');
const CODEX_DIR = path.join(ROOT, 'codex-auth');
fs.mkdirSync(CODEX_DIR, { recursive: true });
fs.writeFileSync(path.join(CODEX_DIR, 'auth.json'), '{"fake":true}');

let server: ChildProcess | null = null;
let out = '';
let cookie = '';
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
  const token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(BASE + p, { method: 'POST', headers: { ...(cookie ? { cookie } : {}), 'x-upa-panel': token, 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  assert.ok(r.status < 300, `${p}: ${r.status} ${await r.text()}`);
}

before(async () => {
  if (skip) return;
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  fs.mkdirSync(FOLDER, { recursive: true });
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.mkdirSync(path.join(HOME, '.one'), { recursive: true });
  const at = new Date(Date.now() - 10 * 60_000).toISOString();
  fs.writeFileSync(path.join(HOME, '.one', 'registry.json'), JSON.stringify({
    version: 1,
    services: [{
      id: 't2-llm', kind: 'llm', label: 'T2 Local LLM', url: 'http://192.0.2.99:8000/v1', typed: 'http://192.0.2.99:8000/v1',
      health_path: '/health', addedBy: 'user', addedAt: at, model: 't2-model', api: 'openai',
      apis: { openai: true, anthropic: false, responses: false }, context: 131_072, vision: true, enabled: true, default: true,
      lastCheck: { at, ok: true, ms: 5 },
    }],
  }));
  fs.writeFileSync(path.join(HOME, '.one', 'oss-engines.json'), JSON.stringify({
    version: 1,
    engines: [
      { id: 'pi·t2-llm', harness: 'pi', model: 't2-llm', name: '', toolset: 'shell', workers: true, createdAt: at },
      { id: 'opencode·t2-llm', harness: 'opencode', model: 't2-llm', name: '', workers: true, createdAt: at },
    ],
  }));
  const mk = (id: string, name: string, extra: object) => ({ id, name, task: 'Run checks', approach: '', verification: '', folder: FOLDER, model: 'sonnet', effort: 'medium', tools: [], extraDirs: [], status: 'done', progress: [], result: { status: 'done', summary: 'ok', verification: 'ok', outputs: [] }, pending: [], briefSent: true, nudges: 0, costUsd: 0.01, createdAt: at, finishedAt: at, ...extra });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({
    sessions: {},
    workers: [
      mk(WID_SHELL, 'shell-job', { toolset: 'shell-web', vision: true, toolsShown: 'shell + image + web: shell (Bash), image viewer (Read), web (WebSearch, WebFetch) + Kriya: progress, finish, ask_master' }),
      mk(WID_FULL, 'full-job', {}),
    ],
  }));
  chooseClassic(HOME);
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_CLAUDE_BIN: FAKE, UPA_CODEX_BIN: FAKE_CODEX, CLAUDE_CONFIG_DIR: CLAUDE_DIR, UPA_CODEX_AUTH_DIR: CODEX_DIR, UPA_TMUX_SOCKET: SOCKET, KRIYA_ONE_HEALTH_MS: '0', UPA_AGY_HOME: path.join(ROOT, 'agy-home'), UPA_AGY_BIN: '/nonexistent/agy' };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'KRIYA_ONE_MODEL_URL', 'KRIYA_ONE_MODEL', 'KRIYA_ONE_CONTAINER']) delete env[k];
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([\w-]+)/)?.[1];
  assert.ok(code, 'setup code');
  await post('/api/one/setup/password', { code, password: PASSWORD });
  await post('/api/one/brand', { name: 'Asha', org: 'Acme' });
  await post('/api/one/setup/finish', {});
});

after(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

async function signedIn(): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  contexts.push(ctx);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(`${BASE}/login`);
  await p.fill('input[type=password]', PASSWORD);
  await p.press('input[type=password]', 'Enter');
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  return p;
}

test('NAT-SHELL1 UI: worker card shows "Tools the model got"; Engines card saves toolset and flags unsupported harnesses', { skip, timeout: 120_000 }, async () => {
  const p = await signedIn();
  await p.waitForSelector('#messages', { state: 'attached' });

  // 1. Worker card: shell-web worker shows exact "Tools the model got" line.
  await p.evaluate(([wid, mod]) => import(mod).then((m) => m.openWorker(wid)), [WID_SHELL, '/ui/app/workers.js']);
  await p.waitForSelector(`.wk-detail[data-id="${WID_SHELL}"] .wk-head .kv-row`);
  const shellRow = p.locator(`.wk-detail[data-id="${WID_SHELL}"] .wk-head .kv-row`, { hasText: 'Tools the model got' });
  assert.equal(await shellRow.count(), 1, 'shell-web worker card has "Tools the model got" row');
  assert.match(await shellRow.innerText(), /shell \+ image \+ web: shell \(Bash\), image viewer \(Read\), web \(WebSearch, WebFetch\) \+ Kriya: progress, finish, ask_master/);

  // Full worker also displays "Tools the model got".
  await p.evaluate(([wid, mod]) => import(mod).then((m) => m.openWorker(wid)), [WID_FULL, '/ui/app/workers.js']);
  await p.waitForSelector(`.wk-detail[data-id="${WID_FULL}"] .wk-head .kv-row`);
  const fullRow = p.locator(`.wk-detail[data-id="${WID_FULL}"] .wk-head .kv-row`, { hasText: 'Tools the model got' });
  assert.equal(await fullRow.count(), 1, 'full worker card has "Tools the model got" row');
  assert.match(await fullRow.innerText(), /full: Claude Code's own tools/);

  // 2. Settings → Assistant → Engines (Advanced mode): verify 3 dropdown options, worker-only scope note, and persistence.
  await p.goto(`${BASE}/setup#settings/engines`);
  await p.waitForSelector('[data-engine-row="claude"]');
  await p.locator('[data-engine-row="claude"] [data-act="engine-open"]').click();
  await p.waitForSelector('select[data-toolset="claude"]');
  const opts = await p.locator('select[data-toolset="claude"] option').allInnerTexts();
  assert.deepEqual(opts, ['Full (default)', 'Shell + image + web', 'Custom…']);
  assert.equal(await p.locator('[data-toolset-scope="claude"]').innerText(), 'Applies to workers only; the assistant keeps all its tools.');
  await p.selectOption('select[data-toolset="claude"]', 'shell-web');
  await p.locator('[data-engine-row="claude"] [data-act="worker-toolset-save"]').click();
  await p.waitForFunction(() => document.querySelector('[data-engine-sum="claude"]')?.textContent?.includes('toolset shell + image + web'));

  // Reload and verify persisted.
  await p.reload();
  await p.waitForSelector('[data-engine-row="claude"]');
  assert.match(await p.locator('[data-engine-sum="claude"]').innerText(), /toolset shell \+ image \+ web/);

  // Codex: choosing "shell-web" shows "shell toolset not supported on Codex", the worker-only scope note, and soft tick-box.
  await p.locator('[data-engine-row="codex"] [data-act="engine-open"]').click();
  await p.waitForSelector('select[data-toolset="codex"]');
  assert.equal(await p.locator('[data-toolset-scope="codex"]').innerText(), 'Applies to workers only; the assistant keeps all its tools.');
  await p.selectOption('select[data-toolset="codex"]', 'shell-web');
  const note = await p.locator('[data-toolset-note="codex"]').innerText();
  assert.match(note, /shell toolset not supported on Codex/);
  const softLabel = await p.locator('[data-engine-row="codex"] label:has([data-shell-soft="codex"])').innerText();
  assert.match(softLabel, /shell \+ reading images \+ web/);

  // 3. Open-source engines card: Pi (migrated from legacy "shell") shows preset selected, worker-only scope note, and no-web-tool UI note; OpenCode shows scope note + soft tick-box.
  await p.waitForSelector('[data-engine-row="pi·t2-llm"]');
  await p.locator('[data-engine-row="pi·t2-llm"] .eng-toggle').click();
  await p.waitForSelector('select[data-toolset="pi·t2-llm"]');
  assert.equal(await p.locator('select[data-toolset="pi·t2-llm"]').inputValue(), 'shell-web', 'legacy "shell" on Pi OSS engine migrates to shell-web');
  assert.deepEqual(await p.locator('select[data-toolset="pi·t2-llm"] option').allInnerTexts(), ['Full (default)', 'Shell + image + web', 'Custom…']);
  assert.equal(await p.locator('[data-toolset-scope="pi·t2-llm"]').innerText(), 'Applies to workers only; the assistant keeps all its tools.');
  assert.match(await p.locator('[data-toolset-web-note="pi·t2-llm"]').innerText(), /Pi has no built-in web tool/);

  await p.locator('[data-engine-row="opencode·t2-llm"] .eng-toggle').click();
  await p.waitForSelector('select[data-toolset="opencode·t2-llm"]');
  assert.equal(await p.locator('[data-toolset-scope="opencode·t2-llm"]').innerText(), 'Applies to workers only; the assistant keeps all its tools.');
  assert.match(await p.locator('[data-engine-row="opencode·t2-llm"] label:has([data-shell-soft="opencode·t2-llm"])').innerText(), /shell \+ reading images \+ web/);

  assert.deepEqual(errors, []);
});
