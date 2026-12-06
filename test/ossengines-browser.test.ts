import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';

// Kriya One EN1: Settings → Assistant → Engines → Open source, in a real Chromium against the real server (KRIYA_MODE
// one) and two fake model endpoints: one that answers OpenAI Chat, Responses and Anthropic Messages (like Inkling),
// one OpenAI Chat only. My models: Add model (Fetch models and test: its models, context and APIs), Test (tool
// calling). Create engine: Claude Code on the OpenAI-only model refused in the form with the hint; OpenCode, Codex and
// Claude Code engines made; the same pair with the same settings refused, with other settings a named variant. The
// Engines tab lists them under the signed-in ones with their status (the harness not installed → Download); Use for
// workers off; the defaults per kind offer them (an optgroup) and the picker preview lists them; Remove a model names
// the engines it deletes. KRIYA_ENGINES_SHOTS=<folder>: screenshots, light, dark and phone.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-oss-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-oss-${PORT}`;
const PASSWORD = 'one oss engines';
const SHOTS = process.env.KRIYA_ENGINES_SHOTS ?? '';

const FAKE = path.join(ROOT, 'fake-claude.mjs');
fs.writeFileSync(FAKE, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.302 (Claude Code)'); process.exit(0); }\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
const CLAUDE_DIR = path.join(ROOT, 'claude');
fs.mkdirSync(CLAUDE_DIR, { recursive: true });
fs.writeFileSync(path.join(CLAUDE_DIR, '.credentials.json'), '{"fake":true}');

// The model endpoints: `both` answers every API, `chat` the OpenAI Chat API only.
function fakeModel(kind: 'both' | 'chat', model: string) {
  return http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const send = (status: number, j: unknown) => (res.writeHead(status, { 'content-type': 'application/json' }), res.end(JSON.stringify(j)));
      const u = req.url ?? '';
      if (u.endsWith('/models')) return send(200, { object: 'list', data: [{ id: model, object: 'model', max_model_len: kind === 'both' ? 262144 : 131072 }] });
      if (u.endsWith('/chat/completions')) {
        const b = JSON.parse(body || '{}');
        if (b.tools?.length) return send(200, { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: b.tools[0].function.name, arguments: '{"zone":"UTC"}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 40, completion_tokens: 12 } });
        return send(200, { choices: [{ message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 1 } });
      }
      if (kind === 'both' && u.endsWith('/responses')) return send(200, { id: 'r1', object: 'response', status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'pong' }] }], usage: { input_tokens: 5, output_tokens: 1 } });
      if (kind === 'both' && u.endsWith('/messages')) return send(200, { id: 'm1', type: 'message', role: 'assistant', model, content: [{ type: 'text', text: 'pong' }], stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 1 } });
      send(404, { error: 'Not Found' });
    });
  });
}
const BOTH_PORT = await freePort();
const CHAT_PORT = await freePort();
const both = fakeModel('both', 'Inkling-2-Mini');
const chat = fakeModel('chat', 'qwen3-coder-30b');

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
  const text = await r.text();
  assert.ok(r.status < 300, `${p}: ${r.status} ${text}`);
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

before(async () => {
  if (skip) return;
  await new Promise<void>((r) => both.listen(BOTH_PORT, '127.0.0.1', r));
  await new Promise<void>((r) => chat.listen(CHAT_PORT, '127.0.0.1', r));
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_CLAUDE_BIN: FAKE, CLAUDE_CONFIG_DIR: CLAUDE_DIR, UPA_TMUX_SOCKET: SOCKET, KRIYA_ONE_HEALTH_MS: '0', UPA_CODEX_AUTH_DIR: path.join(ROOT, 'codex-auth'), UPA_AGY_HOME: path.join(ROOT, 'agy-home'), UPA_AGY_BIN: '/nonexistent/agy', UPA_CODEX_BIN: '/nonexistent/codex', UPA_OPENCODE_BIN: '/nonexistent/opencode' };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'KRIYA_ONE_MODEL_URL', 'KRIYA_ONE_MODEL', 'KRIYA_ONE_CONTAINER', 'UPA_AUTOCOMPACT_PCT', 'UPA_AUTOCOMPACT_WORKER_PCT']) delete env[k];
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
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  both.close();
  chat.close();
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

async function signedIn(o: { dark?: boolean; phone?: boolean } = {}): Promise<Page> {
  const tag = o.dark ? 'dark' : o.phone ? 'phone' : 'light';
  const ctx = await browser.newContext({ viewport: o.phone ? { width: 390, height: 844 } : { width: 1280, height: 1000 }, colorScheme: o.dark ? 'dark' : 'light', ...(o.phone ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}) });
  contexts.push(ctx);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${tag}: ${e.message}`));
  p.on('console', (m) => /Content Security Policy/i.test(m.text()) && errors.push(`${tag} CSP: ${m.text().slice(0, 160)}`));
  await p.goto(`${BASE}/login`);
  await p.fill('input[type=password]', PASSWORD);
  await p.press('input[type=password]', 'Enter');
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  return p;
}
const ossTab = async (p: Page) => {
  await p.goto(`${BASE}/setup#settings/assistant/engines`);
  await p.waitForSelector('#engines [data-oss=list] .eng-group-h', { state: 'attached' });
  await p.click('#engines [role=tab][data-tab=oss]');
  await p.waitForSelector('#engines [data-oss=pane] .harness-list');
};
async function addModel(p: Page, port: number, name: string) {
  await p.click('#engines [data-fk=add-model], #engines [data-fk=add-model-empty] >> nth=0');
  const d = p.locator('dialog.model-dlg');
  await d.waitFor();
  await d.locator('input[name=m-url]').fill(`http://127.0.0.1:${port}/v1`);
  await d.locator('[data-act=m-probe]').click();
  await d.locator('.result-line').waitFor({ timeout: 20_000 });
  assert.match((await d.locator('.result-line').textContent())!, /OK/);
  await d.locator('input[name=m-name]').fill(name);
  await d.locator('[data-act=m-save]').click();
  await d.waitFor({ state: 'detached', timeout: 20_000 });
  await p.waitForSelector(`#engines li.model:has-text("${name}")`);
}
async function createEngine(p: Page, harness: string, modelName: string, extra: (p: Page) => Promise<void> = async () => {}) {
  const f = p.locator('#engines form.create');
  await f.locator(`input[name=c-harness][value=${harness}]`).check();
  const value = await f.locator('select[name=c-model] option', { hasText: modelName }).getAttribute('value');
  await f.locator('select[name=c-model]').selectOption(value!);
  await extra(p);
  await f.locator('[data-fk=create-submit]').click();
  await p.waitForSelector('#engines .create-msg[data-tone]');
  return (await p.locator('#engines .create-msg').textContent())!;
}

test('Open source: harnesses, My models (add, test), Create engine (the API rule, variants), the list, defaults, Remove a model with its engines', { skip, timeout: 180_000 }, async () => {
  const p = await signedIn();
  await p.goto(`${BASE}/setup#settings/assistant/engines`);
  // The Engines tab: the signed-in engines, then "Open-source engines", none yet.
  await p.waitForSelector('#engines [data-oss=list] .k-empty, #engines [data-oss=list] [class*=empty]');
  assert.deepEqual(await p.$$eval('#engines [role=tab]', (ts) => ts.map((t) => (t as HTMLElement).dataset.tab)), ['list', 'oss', 'defaults']);
  await ossTab(p);
  // Harnesses: Claude Code installed (the fake), Codex and OpenCode not; OpenCode is a download, with its size.
  assert.deepEqual(await p.$$eval('#engines li.harness', (ls) => ls.map((l) => `${(l as HTMLElement).dataset.harness}:${(l as HTMLElement).dataset.state}`)), ['claude:installed', 'codex:missing', 'opencode:missing', 'pi:missing', 'qwen:missing']);
  assert.match((await p.locator('#engines li.harness[data-harness=opencode]').textContent())!, /workers only[\s\S]*MIT[\s\S]*26\d MB installed/);

  // My models: Inkling (all three APIs) and Qwen (OpenAI Chat only).
  await addModel(p, BOTH_PORT, 'Inkling 2 Mini');
  await addModel(p, CHAT_PORT, 'Qwen3 Coder');
  const ink = p.locator('#engines li.model:has-text("Inkling 2 Mini")');
  assert.match((await ink.textContent())!, /OpenAI \+ Anthropic[\s\S]*Responses API[\s\S]*Inkling-2-Mini · 256k context/);
  assert.match((await p.locator('#engines li.model:has-text("Qwen3 Coder")').textContent())!, /OpenAI-compatible/);
  // Test: reachable, the APIs, tool calling.
  await ink.locator('button:has-text("Test")').click();
  await ink.locator('.result-line').waitFor({ timeout: 20_000 });
  assert.match((await ink.locator('.result-line').textContent())!, /OK[\s\S]*Inkling-2-Mini answered[\s\S]*256k context[\s\S]*tool calling works/);

  // Create engine: Claude Code on the OpenAI-only model is refused in the form, with the hint.
  const f = p.locator('#engines form.create');
  await f.locator('input[name=c-harness][value=claude]').check();
  await f.locator('select[name=c-model]').selectOption(await f.locator('select[name=c-model] option', { hasText: 'Qwen3 Coder' }).getAttribute('value') as string);
  assert.match((await f.locator('[role=alert]').textContent())!, /use Codex or OpenCode for this model/);
  assert.equal(await f.locator('[data-fk=create-submit]').isDisabled(), true);
  // OpenCode on Qwen (temperature, reasoning), OpenCode · Inkling, Codex · Inkling, Claude Code · Inkling.
  assert.match(await createEngine(p, 'opencode', 'Qwen3 Coder'), /Created OpenCode · Qwen3 Coder \(engine id opencode·qwen3-coder-30b\)[\s\S]*Download OpenCode/);
  assert.match(await createEngine(p, 'opencode', 'Inkling 2 Mini'), /engine id opencode·inkling-2-mini/);
  assert.match(await createEngine(p, 'codex', 'Inkling 2 Mini', (q) => q.locator('select[name=c-effort]').selectOption('low').then(() => {})), /engine id codex·inkling-2-mini/);
  assert.match(await createEngine(p, 'claude', 'Inkling 2 Mini'), /engine id claude-code·inkling-2-mini[\s\S]*Test it/);
  // The same pair with the same settings: refused. Other settings and a name: a variant.
  assert.match(await createEngine(p, 'opencode', 'Inkling 2 Mini'), /already/i);
  assert.equal(await p.locator('#engines .create-msg').getAttribute('data-tone'), 'err');
  const variant = await createEngine(p, 'opencode', 'Inkling 2 Mini', async (q) => {
    await q.locator('select[name=c-reason]').selectOption('high');
    await q.locator('input[name=c-name]').fill('Inkling careful');
  });
  assert.match(variant, /Created Inkling careful \(engine id opencode·inkling-2-mini·inkling-careful\)/);

  // Engines tab: the open-source engines under the signed-in ones, with their status.
  await p.click('#engines [role=tab][data-tab=list]');
  const ids = await p.$$eval('#engines [data-oss=list] [data-engine-row]', (els) => els.map((e) => (e as HTMLElement).dataset.engineRow));
  assert.deepEqual(ids, ['opencode·qwen3-coder-30b', 'opencode·inkling-2-mini', 'codex·inkling-2-mini', 'claude-code·inkling-2-mini', 'opencode·inkling-2-mini·inkling-careful']);
  const oc = p.locator('#engines [data-oss=list] [data-engine-row="opencode·inkling-2-mini"]');
  assert.match((await oc.textContent())!, /harness not installed[\s\S]*Use for workers[\s\S]*OpenCode[\s\S]*Inkling-2-Mini @ 127\.0\.0\.1/);
  assert.equal(await oc.locator('.eng-fix button:has-text("Download OpenCode")').count(), 1);
  // Only Claude Code engines may be the assistant's own: the others' Default radio is off.
  assert.equal(await p.locator('#engines [data-oss=list] input[value="opencode·inkling-2-mini"]').isDisabled(), true);
  assert.equal(await p.locator('#engines [data-oss=list] input[value="claude-code·inkling-2-mini"]').isDisabled(), false);
  // Opened: its settings, Test, Use for workers, kinds. Use for workers off.
  await oc.locator('button.eng-toggle').click();
  await oc.locator('.eng-body').waitFor();
  assert.equal(await oc.locator('select[name^=temp-]').count(), 1);
  await oc.locator('[role=switch]').click();
  await p.waitForFunction(() => document.querySelector('#engines [data-oss=list] [data-engine-row="opencode·inkling-2-mini"]')?.getAttribute('data-enabled') === 'false');
  assert.match((await oc.locator('.eng-chips').textContent())!, /not for workers/);
  if (SHOTS) await p.locator('#engines').screenshot({ path: path.join(SHOTS, 'oss-engines-list-light.png') });

  // Codex · Inkling as the coding default: the defaults tab offers the open-source engines and shows the picker.
  const cx = p.locator('#engines [data-oss=list] [data-engine-row="codex·inkling-2-mini"]');
  await cx.locator('button.eng-toggle').click();
  await cx.locator('button.kind:has-text("Coding")').click();
  await p.waitForFunction(() => document.querySelector('#engines [data-oss=list] [data-engine-row="codex·inkling-2-mini"] button.kind[aria-pressed=true]'));
  await p.click('#engines [role=tab][data-tab=defaults]');
  await p.waitForSelector('select[name=default-coding-engine] optgroup[label="Open-source engines"]', { state: 'attached' });
  assert.equal(await p.inputValue('select[name=default-coding-engine]'), 'codex·inkling-2-mini');
  assert.match((await p.locator('#engines .picker-mock').textContent())!, /opencode·inkling-2-mininot offered \(disabled\)[\s\S]*codex·inkling-2-mini[\s\S]*4 of 5 open-source engines offered/);
  if (SHOTS) await p.locator('#engines').screenshot({ path: path.join(SHOTS, 'oss-defaults-light.png') });

  // The same list in Models & services: both APIs.
  const services = await (await fetch(`${BASE}/api/one/services`, { headers: { cookie } })).json();
  assert.ok(services.services.some((s: any) => s.label === 'Inkling 2 Mini' && s.apis?.anthropic && s.apis?.openai && s.apis?.responses));

  // Remove Inkling: the confirm names its four engines; they go with it, and the coding default too.
  await ossTab(p);
  if (SHOTS) await p.locator('#engines').screenshot({ path: path.join(SHOTS, 'oss-pane-light.png') });
  await p.locator('#engines li.model:has-text("Inkling 2 Mini") button:has-text("Remove")').click();
  const dlg = p.locator('dialog.k-dialog');
  await dlg.waitFor();
  const text = (await dlg.textContent())!;
  for (const l of ['OpenCode · Inkling 2 Mini', 'Codex · Inkling 2 Mini', 'Claude Code · Inkling 2 Mini', 'Inkling careful']) assert.ok(text.includes(l), `${l} named`);
  await dlg.locator('button:has-text("Remove it and 4 engines")').click();
  await p.waitForFunction(() => !document.querySelector('#engines li.model[data-model]') || ![...document.querySelectorAll('#engines li.model')].some((l) => /Inkling/.test(l.textContent ?? '')));
  const after = await (await fetch(`${BASE}/api/one/oss`, { headers: { cookie } })).json();
  assert.deepEqual(after.engines.map((e: any) => e.id), ['opencode·qwen3-coder-30b']);
  const st = await (await fetch(`${BASE}/api/one/engines`, { headers: { cookie } })).json();
  assert.equal(st.settings?.workerDefaults?.coding ?? null, null, 'the default went with its engine');
  assert.deepEqual(errors, []);
});

test('light, dark and phone with Inkling and three engines: the Open source tab and the list draw without errors', { skip, timeout: 90_000 }, async () => {
  // Inkling back with three engines (the first test removed it).
  const svc = await post('/api/one/services', { kind: 'llm', url: `http://127.0.0.1:${BOTH_PORT}/v1`, label: 'Inkling 2 Mini', model: 'Inkling-2-Mini', apiStyle: 'both' });
  for (const [harness, extra] of [['opencode', { temperature: 0.2, reasoning: 'high' }], ['codex', { effort: 'medium' }], ['claude', { effort: 'medium' }]] as const) await post('/api/one/oss/engines', { harness, model: svc.service.id, workers: true, ...extra });
  for (const o of [{ light: true }, { dark: true }, { phone: true }]) {
    const p = await signedIn(o as { dark?: boolean; phone?: boolean });
    await ossTab(p);
    if (SHOTS) await p.locator('#engines').screenshot({ path: path.join(SHOTS, `oss-pane-${'dark' in o ? 'dark' : 'phone' in o ? 'phone' : 'full-light'}.png`) });
    await p.click('#engines [role=tab][data-tab=list]');
    await p.waitForSelector('#engines [data-oss=list] [data-engine-row]');
    if (SHOTS) await p.locator('#engines').screenshot({ path: path.join(SHOTS, `oss-engines-list-${'dark' in o ? 'dark' : 'phone' in o ? 'phone' : 'full-light'}.png`) });
    assert.doesNotMatch((await p.locator('#engines [data-oss=list]').textContent())!, /null|undefined/);
    // No sideways scroll on a phone.
    if ('phone' in o) assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no horizontal scroll');
  }
  assert.deepEqual(errors, []);
});

test('0.4.14: Workers use by default has an Effort per kind: the engine\'s efforts, saved and shown again; an open-source engine\'s is its own', { skip, timeout: 90_000 }, async () => {
  const p = await signedIn();
  await p.goto(`${BASE}/setup#settings/assistant/engines`);
  await p.click('#engines [role=tab][data-tab=defaults]');
  await p.waitForSelector('select[name=default-coding-effort]', { state: 'attached' });
  // No engine for the kind: no effort to pick.
  await p.selectOption('select[name=default-coding-engine]', '');
  assert.equal(await p.locator('select[name=default-coding-effort]').isDisabled(), true);
  // Claude Code: the engine default and its efforts.
  await p.selectOption('select[name=default-coding-engine]', 'claude');
  const opts = await p.$$eval('select[name=default-coding-effort] option', (os) => os.map((o) => [(o as HTMLOptionElement).value, o.textContent]));
  assert.deepEqual(opts, [['', 'Engine default'], ['low', 'low'], ['medium', 'medium'], ['high', 'high'], ['xhigh', 'xhigh'], ['max', 'max']]);
  await p.selectOption('select[name=default-coding-effort]', 'high');
  // An open-source engine: its effort is its own.
  const ossId = await p.$eval('select[name=default-research-engine] optgroup[label="Open-source engines"] option:not([disabled])', (o) => (o as HTMLOptionElement).value);
  await p.selectOption('select[name=default-research-engine]', ossId);
  assert.equal(await p.locator('select[name=default-research-effort]').isDisabled(), true);
  assert.match((await p.locator('select[name=default-research-effort]').textContent())!, /set by the engine/);
  await p.click('#engines form:has(select[name=default-coding-effort]) button[type=submit]');
  await p.waitForFunction(() => /Saved/.test(document.querySelector('#engines')?.textContent ?? ''));
  const st = await (await fetch(`${BASE}/api/one/engines`, { headers: { cookie } })).json();
  assert.deepEqual(st.settings.workerDefaults.coding, { engine: 'claude', model: '', effort: 'high' });
  assert.deepEqual(st.settings.workerDefaults.research, { engine: ossId, model: '' });
  // Opened again: the saved effort is shown.
  const q = await signedIn();
  await q.goto(`${BASE}/setup#settings/assistant/engines`);
  await q.click('#engines [role=tab][data-tab=defaults]');
  await q.waitForSelector('select[name=default-coding-effort]:not([disabled])');
  assert.equal(await q.inputValue('select[name=default-coding-effort]'), 'high');
  // Back to "Engine default": no effort saved.
  await q.selectOption('select[name=default-coding-effort]', '');
  await q.click('#engines form:has(select[name=default-coding-effort]) button[type=submit]');
  await q.waitForFunction(() => /Saved/.test(document.querySelector('#engines')?.textContent ?? ''));
  const st2 = await (await fetch(`${BASE}/api/one/engines`, { headers: { cookie } })).json();
  assert.deepEqual(st2.settings.workerDefaults.coding, { engine: 'claude', model: '' });
  assert.deepEqual(errors, []);
});
