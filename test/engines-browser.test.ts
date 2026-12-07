import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';

// Kriya One 0.4.7 (N14): Settings → Assistant → Engines, the one card that was two (Engine and Engines), in a real
// Chromium against the real server (KRIYA_MODE=one): one list of the engines with their sign-in state and usage; the
// assistant's default marked with a radio ("Default"), its change confirmed with Use this engine (or taken back with
// Keep); an engine opened inline: the assistant's model and effort for the default one (POST /api/one/engine), what
// workers get for the others (POST /api/one/engines/settings engineDefaults); a live refresh that keeps what is typed
// and the opened row (no jitter); the reduced-motion preference; the older links (#settings/assistant/engine, #engine)
// landing on the one card; the settings search finding it by the words of both; light, dark and phone width.
// KRIYA_ENGINES_SHOTS=<folder>: screenshots of the card, collapsed and with an engine opened.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-engines-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-engines-${PORT}`;
const PASSWORD = 'one engines card';
const SHOTS = process.env.KRIYA_ENGINES_SHOTS ?? '';

// Claude Code as the engine, signed in (a fake CLI and a credentials file); Codex and Antigravity are not signed in.
const FAKE = path.join(ROOT, 'fake-claude.mjs');
fs.writeFileSync(FAKE, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.302 (Claude Code)'); process.exit(0); }\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
const CLAUDE_DIR = path.join(ROOT, 'claude');
fs.mkdirSync(CLAUDE_DIR, { recursive: true });
fs.writeFileSync(path.join(CLAUDE_DIR, '.credentials.json'), '{"fake":true}');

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
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_CLAUDE_BIN: FAKE, CLAUDE_CONFIG_DIR: CLAUDE_DIR, UPA_TMUX_SOCKET: SOCKET, KRIYA_ONE_HEALTH_MS: '0', UPA_CODEX_AUTH_DIR: path.join(ROOT, 'codex-auth'), UPA_AGY_HOME: path.join(ROOT, 'agy-home'), UPA_AGY_BIN: '/nonexistent/agy' };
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
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

async function signedIn(o: { dark?: boolean; phone?: boolean; reduced?: boolean } = {}): Promise<Page> {
  const tag = o.dark ? 'dark' : o.phone ? 'phone' : 'light';
  const ctx = await browser.newContext({ viewport: o.phone ? { width: 390, height: 844 } : { width: 1280, height: 1000 }, colorScheme: o.dark ? 'dark' : 'light', reducedMotion: o.reduced ? 'reduce' : 'no-preference', ...(o.phone ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}) });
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
const row = (p: Page, id: string) => p.locator(`#engines [data-engine-row=${id}]`);
/** The registry has answered (the usage line is no longer "checking…"). */
const loaded = (p: Page) => p.waitForFunction(() => !/checking…/.test(document.querySelector('#engines [data-quota=claude]')?.textContent ?? 'checking…'), null, { timeout: 30_000 });

test('one card: Assistant has Name and brand and Engines; the older links and the search land on it', { skip, timeout: 90_000 }, async () => {
  const p = await signedIn();
  await p.goto(`${BASE}/setup#settings/assistant`);
  await p.waitForSelector('#app[data-view=assistant] [data-setting=engines] h2');
  assert.deepEqual(await p.$$eval('#app > [data-setting]', (els) => els.map((e) => (e as HTMLElement).dataset.setting)), ['brand', 'engines', 'workers', 'gortex-savings'], '0.4.14 GX: Code graph savings after Engines (0.4.15 LRN1: Workers between)');
  assert.equal(await p.locator('#app h2:text-is("Engine")').count(), 0, 'no second card');
  // #settings/assistant/engine (the top bar's link before 0.4.7, links in the chat) and #engine: the one card.
  for (const old of ['#settings/assistant/engine', '#engine']) {
    await p.goto(`${BASE}/setup#settings`);
    await p.goto(`${BASE}/setup${old}`);
    await p.waitForSelector('#app[data-view=assistant] [data-setting=engines].flash');
    assert.equal(new URL(p.url()).hash, '#settings/assistant/engines', old);
  }
  // The search finds the card by the words of both cards (the old Engine's and the old Engines').
  await p.goto(`${BASE}/setup#settings`);
  for (const q of ['effort', 'restart', 'quota', 'workers default', 'sign out']) {
    await p.fill('input[name=settings-search]', q);
    await p.waitForSelector('a[data-hit=engines]', { timeout: 5000 });
    assert.equal(await p.locator('a[data-hit=engine]').count(), 0, `${q}: no old card`);
  }
  assert.deepEqual(errors, []);
});

test('the list: every engine with its state and usage, the default marked; opened inline, the default engine sets the assistant’s model and effort', { skip, timeout: 90_000 }, async () => {
  const p = await signedIn();
  await p.goto(`${BASE}/setup#settings/assistant/engines`);
  await loaded(p);
  assert.deepEqual(await p.$$eval('#engines [data-engine-row]', (els) => els.map((e) => (e as HTMLElement).dataset.engineRow)), ['claude', 'codex', 'agy', 'local']);
  // Collapsed: nothing opened, the default marked (the radio, and the row), each row its sign-in chip and its usage.
  assert.equal(await p.locator('#engines .eng-body').count(), 0);
  assert.equal(await p.isChecked('input[name=engine][value=claude]'), true);
  assert.equal(await row(p, 'claude').getAttribute('data-default'), 'true');
  assert.match((await row(p, 'claude').textContent())!, /signed in[\s\S]*version 2\.1\.302[\s\S]*Assistant: its default model · effort medium[\s\S]*Usage:/);
  assert.match((await row(p, 'codex').locator('.k-chip').first().textContent())!, /not signed in/);
  assert.match((await row(p, 'local').textContent())!, /no local model yet[\s\S]*Usage: no quota/);
  assert.equal(await p.locator('#engines .pill').count(), 0, 'kit chips only');
  for (const id of ['claude', 'codex', 'agy', 'local']) assert.equal(await row(p, id).locator('button.eng-toggle[aria-expanded=false]').count(), 1);
  if (SHOTS) await p.locator('#engines').screenshot({ path: path.join(SHOTS, 'engines-collapsed-light.png') });

  // Claude Code opened: the assistant's model and effort, its sign-in (signed in: Sign out).
  await row(p, 'claude').locator('button.eng-toggle').click();
  await row(p, 'claude').locator('.eng-body').waitFor();
  assert.equal(await row(p, 'claude').locator('button.eng-toggle').getAttribute('aria-expanded'), 'true');
  assert.equal(await row(p, 'claude').locator('[data-mode=main]').count(), 1);
  assert.equal(await p.inputValue('select[name=engine-effort]'), 'medium');
  assert.ok((await p.$$eval('select[name=engine-model] option', (os) => os.length)) > 1, 'Claude’s models');
  assert.match((await row(p, 'claude').locator('[data-sign=claude] > summary').textContent())!, /signed in · sign out/);
  // A change: Save (no container here: the server says to restart; the card says so, and marks the running one).
  await p.selectOption('select[name=engine-effort]', 'high');
  const saved = p.waitForResponse((r) => r.url().endsWith('/api/one/engine') && r.request().method() === 'POST');
  await row(p, 'claude').locator('button[data-act=engine-use]:has-text("Save model and effort")').click();
  assert.equal((await (await saved).json()).engine.effort, 'high');
  await p.waitForSelector('#engines .msg:has-text("Restart Kriya One to run on Claude Code")', { state: 'attached' });
  await p.waitForSelector('#engines [data-key=eng-restart]');
  assert.match((await row(p, 'claude').textContent())!, /running until the restart[\s\S]*Assistant: its default model · effort high/);
  assert.equal(await row(p, 'claude').locator('button[data-act=engine-use]').textContent(), 'Restart onto it');
  // Back to medium: nothing to restart for.
  await p.selectOption('select[name=engine-effort]', 'medium');
  await row(p, 'claude').locator('button[data-act=engine-use]').click();
  await p.waitForFunction(() => !document.querySelector('#engines [data-key=eng-restart]'));
  // Closed again.
  await row(p, 'claude').locator('button.eng-toggle').click();
  await p.waitForFunction(() => !document.querySelector('#engines [data-engine-row=claude] .eng-body'));
  assert.deepEqual(errors, []);
});

test('Default marked on another engine: it opens, Use this engine or Keep; another engine opened sets what its workers get', { skip, timeout: 90_000 }, async () => {
  const p = await signedIn();
  await p.goto(`${BASE}/setup#settings/assistant/engines`);
  await loaded(p);
  // Codex marked Default: it opens with the assistant's pickers, "not saved yet", Use this engine and Keep Claude Code.
  await p.check('input[name=engine][value=codex]');
  await row(p, 'codex').locator('.eng-body [data-mode=main]').waitFor();
  assert.match((await row(p, 'codex').locator('.eng-chips').textContent())!, /not saved yet/);
  assert.equal(await row(p, 'codex').locator('input[name=engine-model-id]').count(), 1);
  assert.equal(await row(p, 'codex').locator('button[data-act=engine-use]').textContent(), 'Use this engine');
  assert.match((await row(p, 'codex').locator('[data-sign=codex] > summary').textContent())!, /not signed in/);
  // Claude Code opened meanwhile: the assistant's engine until Codex is used.
  await row(p, 'claude').locator('button.eng-toggle').click();
  await row(p, 'claude').locator('[data-mode=held]').waitFor();
  // Keep Claude Code: Codex's panel is now what its workers get.
  await row(p, 'codex').locator('button[data-act=engine-keep]').click();
  await row(p, 'codex').locator('[data-mode=worker]').waitFor();
  assert.equal(await p.isChecked('input[name=engine][value=claude]'), true);
  assert.equal(await row(p, 'claude').locator('[data-mode=main]').count(), 1);
  assert.equal(await row(p, 'codex').locator('.eng-chips').textContent().then((t) => /not saved yet/.test(t!)), false);
  // Workers on Codex: a model id and an effort, saved in the registry's settings, shown in the row.
  await p.fill('input[name=worker-codex-model-id]', 'gpt-6.1-sol');
  await p.selectOption('select[name=worker-codex-effort]', 'high');
  const saved = p.waitForResponse((r) => r.url().endsWith('/api/one/engines/settings') && r.request().method() === 'POST');
  await row(p, 'codex').locator('button[data-act=worker-save]').click();
  assert.deepEqual((await (await saved).json()).settings.engineDefaults.codex, { model: 'gpt-6.1-sol', effort: 'high' });
  await p.waitForFunction(() => /Workers: gpt-6\.1-sol · effort high/.test(document.querySelector('#engines [data-engine-row=codex]')?.textContent ?? ''));
  // A Local model's workers: effort only (the model is Models & services').
  await row(p, 'local').locator('button.eng-toggle').click();
  await row(p, 'local').locator('[data-mode=worker]').waitFor();
  assert.equal(await p.locator('select[name=worker-local-model]').count(), 0);
  assert.equal(await row(p, 'local').locator('a[href="#settings/models/local-models"]').count(), 1);

  // A live refresh (another card saved, the registry asked again): the rows and what is typed stay; nothing jumps.
  await p.fill('input[name=worker-codex-model-id]', 'gpt-typed-not-saved');
  const body = await row(p, 'codex').locator('.eng-body').elementHandle();
  const top = await row(p, 'local').evaluate((el) => el.getBoundingClientRect().top + scrollY); // (in the page: Check again scrolls)
  await p.evaluate(() => document.querySelector('#engines')!.dispatchEvent(new CustomEvent('one:refresh')));
  await p.locator('#engines button[name=engines-refresh]').click();
  await p.waitForFunction(() => !(document.querySelector('#engines button[name=engines-refresh]') as HTMLButtonElement).disabled);
  assert.equal(await body!.evaluate((el) => el.isConnected), true, 'the opened row is the node it was');
  assert.equal(await p.inputValue('input[name=worker-codex-model-id]'), 'gpt-typed-not-saved');
  assert.equal(await row(p, 'local').evaluate((el) => el.getBoundingClientRect().top + scrollY), top, 'the rows below have not moved');
  if (SHOTS) await p.locator('#engines').screenshot({ path: path.join(SHOTS, 'engines-opened-light.png') });
  // The engines stay opened when the page comes back to the card (kept while the page lives).
  await p.goto(`${BASE}/setup#settings/voice`);
  await p.goto(`${BASE}/setup#settings/assistant`);
  await row(p, 'codex').locator('.eng-body').waitFor();
  // The workers' defaults per kind are the second tab of the same card.
  await p.locator('#engines [role=tab][data-tab=defaults]').click();
  await p.waitForSelector('#engines select[name=default-coding-engine]');
  await p.locator('#engines [role=tab][data-tab=list]').click();
  assert.deepEqual(errors, []);
});

test('0.4.9 R16: "Compact by itself" in the defaults tab: the install default shown, a change saved, a bad value refused; light and dark', { skip, timeout: 90_000 }, async () => {
  for (const dark of [false, true]) {
    const p = await signedIn({ dark });
    await p.goto(`${BASE}/setup#settings/assistant`);
    await p.locator('#engines [role=tab][data-tab=defaults]').click();
    const box = p.locator('#engines [data-autocompact]');
    await box.waitFor();
    assert.match((await box.textContent())!, /Compact by itself/);
    const master = box.locator('input[name=autocompact-master]');
    const worker = box.locator('input[name=autocompact-worker]');
    if (!dark) {
      assert.equal(await master.inputValue(), '70', 'the install-time default (no env var: 70)');
      assert.equal(await worker.inputValue(), '80');
      await master.fill('55');
      await worker.fill('0');
      await p.locator('#engines [data-autocompact]').locator('xpath=ancestor::form').getByRole('button', { name: 'Save' }).click();
      await p.getByText('Saved. The assistant uses them from its next turn.').first().waitFor();
      const r = await (await fetch(`${BASE}/api/one/engines`, { headers: { cookie } })).json();
      assert.equal(r.settings.autoCompactPct, 55);
      assert.equal(r.settings.autoCompactWorkerPct, 0);
      assert.deepEqual(r.autoCompactDefault, { master: 70, worker: 80 });
      await master.fill('20');
      await p.locator('#engines [data-autocompact]').locator('xpath=ancestor::form').getByRole('button', { name: 'Save' }).click();
      await p.getByText(/The assistant compacts at 0 \(off\) or 30 to 95/).first().waitFor();
      await master.fill('55');
    } else assert.equal(await master.inputValue(), '55', 'saved: shown again');
    if (SHOTS) await box.screenshot({ path: path.join(SHOTS, `r16-autocompact-${dark ? 'dark' : 'light'}.png`) });
  }
  assert.deepEqual(errors, []);
});

test('reduced motion: an engine opens at once; light, dark and phone: collapsed and opened, nothing wider than the screen', { skip, timeout: 120_000 }, async () => {
  const r = await signedIn({ reduced: true });
  await r.goto(`${BASE}/setup#settings/assistant/engines`);
  await loaded(r);
  // (The previous test left Claude Code and Codex opened in its page; this is a new page.)
  await row(r, 'agy').locator('button.eng-toggle').click();
  const t = await row(r, 'agy').locator('.eng-body').evaluate((el) => [getComputedStyle(el).transitionDuration, getComputedStyle(el.closest('li')!.querySelector('.eng-toggle svg')!).transitionDuration]);
  // (The tokens shorten every transition to 0.01 ms under reduced motion; this card adds none of its own.)
  assert.ok(t.every((d) => parseFloat(d) <= 0.0001), `no transition: ${t}`);
  for (const o of [{}, { dark: true }, { phone: true }]) {
    const tag = 'dark' in o ? 'dark' : 'phone' in o ? 'phone' : 'light';
    const p = await signedIn(o);
    await p.goto(`${BASE}/setup#settings/assistant/engines`);
    await loaded(p);
    await p.waitForTimeout(300);
    assert.ok((await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, `${tag}: collapsed fits`);
    if (SHOTS && tag !== 'light') await p.locator('#engines').screenshot({ path: path.join(SHOTS, `engines-collapsed-${tag}.png`) });
    await row(p, 'codex').locator('button.eng-toggle').click();
    await row(p, 'codex').locator('.eng-body').waitFor();
    await p.waitForTimeout(350); // its entry transition
    assert.ok((await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, `${tag}: opened fits`);
    if (SHOTS && tag !== 'light') await p.locator('#engines').screenshot({ path: path.join(SHOTS, `engines-opened-${tag}.png`) });
  }
  assert.deepEqual(errors, []);
});
