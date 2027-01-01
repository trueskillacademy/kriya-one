import assert from 'node:assert/strict';
import { useClassic } from './welcome.ts';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
// @ts-expect-error: a plain .mjs fixture
import { start as fakeAnthropic } from './fixtures/fake-anthropic.mjs';
import { ownHome } from './ownhome.ts';

// Kriya One's first-run setup with no cloud account, in a real Chromium (web/one/cards/engine.js engineCard → localModelBox): the
// Engine step offers Local model before any is added; its address, protocol, Fetch models, Test (a real message and
// a tool call, shown line by line), the honest notes, Test and continue; the Done card says "no sign-in needed"; and
// from the moment Local model is picked no Claude sign-in shows and the page asks nothing of the Claude sign-in API.
// Then Models & services has its entry, and Settings → Assistant → Engine has it chosen (it runs after the restart
// that Finish does in the container; here no container restarts).

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-onelocal-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-onelocal-b-${PORT}`;
const PASSWORD = 'no cloud account';
const SHOTS = process.env.KRIYA_SETTINGS_SHOTS ?? '';

let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let browser: Browser;
let llm: { port: number; close: () => Promise<void> };

function navigate(p: string): Promise<string> {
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
  llm = await fakeAnthropic({ models: ['qwen3-coder:30b', 'gpt-oss:20b'], text: 'ready' });
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', CLAUDE_CONFIG_DIR: path.join(ROOT, 'claude-never'), UPA_TMUX_SOCKET: SOCKET, KRIYA_ONE_HEALTH_MS: '0' };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'KRIYA_ONE_MODEL_URL', 'KRIYA_ONE_MODEL', 'KRIYA_ONE_CONTAINER']) delete env[k];
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  await llm?.close();
  fs.rmSync(ROOT, { recursive: true, force: true });
});

test('first run: Local model in the Engine step, Test, Test and continue, Done; no sign-in anywhere', { skip, timeout: 120_000 }, async () => {
  const code = out.match(/setup code: ([\w-]+)/)?.[1];
  assert.ok(code, 'the setup code in the log');
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 1000 } });
  const p = await ctx.newPage();
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));
  let armed = false;
  const claudeCalls: string[] = [];
  p.on('request', (r) => armed && /\/api\/one\/(claude|engine\/(claude|codex|agy))\b/.test(r.url()) && claudeCalls.push(r.url()));
  await p.goto(`${BASE}/setup?code=${code}`);
  await p.fill('input[name=password]', PASSWORD);
  await p.fill('input[name=password2]', PASSWORD);
  await p.click('button:has-text("Set password")');
  await p.waitForSelector('input[name=name]');
  await p.click('button:has-text("Save and continue")');
  await p.waitForSelector('text=Choose your agent engine');
  // Offered before any local model is added, with no sign-in.
  assert.equal(await p.isDisabled('input[name=engine][value=local]'), false);
  assert.match((await p.textContent('label.choice:has(input[value=local])'))!, /no sign-in/);
  await p.check('input[name=engine][value=local]');
  armed = true;
  await p.waitForSelector('[data-local-model]');
  assert.equal(await p.locator('text=Sign in with Claude.ai').count(), 0);
  assert.equal(await p.locator('h3:has-text("Sign in to")').count(), 0);
  assert.equal(await p.locator('text=Skip the sign-in').count(), 0);
  const notes = (await p.textContent('[data-local-notes]'))!;
  assert.match(notes, /Web search and web fetch run on Anthropic’s servers/);
  assert.match(notes, /tool calling and a context of 32k/);
  assert.match(notes, /sign in to Claude, Codex or Antigravity later/);
  // OpenAI-compatible: says what is needed (no translator in Kriya One).
  await p.selectOption('select[name=local-protocol]', 'openai');
  assert.match((await p.textContent('[data-local-model] p.bad'))!, /no built-in OpenAI translator.*LiteLLM/);
  await p.selectOption('select[name=local-protocol]', 'anthropic');
  // The address (with a /v1 the server takes off), its models, Test.
  await p.fill('input[name=local-url]', `http://127.0.0.1:${llm.port}/v1`);
  await p.click('[data-act=local-fetch]');
  await p.waitForSelector('[data-local-model] .msg.ok');
  assert.equal(await p.inputValue('input[name=local-model]'), 'qwen3-coder:30b');
  assert.deepEqual(await p.$$eval('#local-model-list option', (os) => os.map((o) => (o as HTMLOptionElement).value)), ['qwen3-coder:30b', 'gpt-oss:20b']);
  await p.fill('input[name=local-model]', 'gpt-oss:20b');
  await p.click('[data-act=local-test]');
  await p.waitForSelector('[data-local-model] .msg.ok, [data-local-model] .msg.err');
  const result = (await p.textContent('[data-local-result]'))!;
  assert.match(result, /It speaks Anthropic’s Messages API/);
  assert.match(result, /A real request answered in [\d.]+ s: “ready”/);
  assert.match(result, /without calling the tool/);
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, 'first-run-local-tested.png'), fullPage: true });
  await p.click('[data-act=local-use]');
  await p.waitForSelector('input[name=voice-mode]');
  await p.check('input[name=voice-mode][value=off]');
  await p.click('button:has-text("Save and continue")');
  await p.waitForSelector('[data-engine-done=local]');
  assert.equal((await p.textContent('[data-engine-done=local]'))!.trim(), 'Local model · gpt-oss:20b · no sign-in needed');
  await p.click('button:has-text("Open the chat")');
  await useClassic(p);
  // The registry entry Settings shows, and the engine on it.
  await p.goto(`${BASE}/setup#settings/models/local-models`);
  await p.waitForSelector('[data-llm]');
  assert.match((await p.textContent('[data-llm]'))!, /Anthropic API/);
  await p.goto(`${BASE}/setup#settings/assistant/engines`);
  await p.waitForSelector('input[name=engine][value=local]:checked');
  // (0.4.7) The one Engines card: the Local model marked Default; opened, its model.
  await p.click('[data-engine-row=local] button.eng-toggle');
  await p.waitForSelector('[data-engine-row=local] [data-mode=main]');
  assert.equal(await p.inputValue('select[name=engine-model]'), 'gpt-oss:20b');
  assert.deepEqual(claudeCalls, [], 'no Claude, Codex or Antigravity sign-in asked once Local was picked');
  assert.deepEqual(errors, []);
  await ctx.close();
});
