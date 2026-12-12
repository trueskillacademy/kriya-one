import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';

// NAT-VOX2 in a real Chromium against the real server in Kriya Native mode: Settings → Voice → How voice runs here
// shows "This computer" (the probed hardware), the speed test, the models 'auto' picked with their sizes, why, every
// model's verdict, and "Re-test this computer". With the ONNX voice engine installed (KRIYA_VOICE_ENGINE_DIR, as on
// spark-master) the button runs the real test (≤ 10 s) and the choice becomes "measured"; without it, it says why it
// can't. Light and dark screenshots (NAT_VOX2_SHOTS=<dir> keeps them), no console error, page error or failed request.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-vox2-browser-');
const HOMEDIR = path.join(ROOT, 'home');
const AGENT = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-vox2b-${PORT}`;
const PASSWORD = 'vox2 browser password';
const SHOTS = process.env.NAT_VOX2_SHOTS || path.join(ROOT, 'screenshots');
const NAV = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' };
let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let browser: Browser;
const contexts: BrowserContext[] = [];

function navigate(p: string): Promise<string> {
  return new Promise((resolve, reject) =>
    http.get(BASE + p, { headers: { ...NAV, ...(cookie ? { cookie } : {}) } }, (r) => {
      let s = '';
      r.setEncoding('utf8');
      r.on('data', (c) => (s += c));
      r.on('end', () => resolve(s));
    }).on('error', reject));
}
async function call(p: string, body?: unknown) {
  const token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(BASE + p, { method: body === undefined ? 'GET' : 'POST', headers: { ...(cookie ? { cookie } : {}), 'x-upa-panel': token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  const j = await r.json().catch(() => ({}));
  assert.ok(r.status < 300, `${p}: ${r.status} ${JSON.stringify(j)}`);
  return j;
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(AGENT, { recursive: true });
  fs.mkdirSync(path.join(HOMEDIR, '.claude'), { recursive: true });
  const fakeAgy = path.join(ROOT, 'fake-agy.sh');
  fs.writeFileSync(fakeAgy, '#!/bin/sh\necho "not signed in"\nexit 1\n', { mode: 0o755 });
  const env: NodeJS.ProcessEnv = {
    ...process.env, HOME: HOMEDIR, KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', KRIYA_VOICE_AUTO_SETUP: '0', UPA_HOME: AGENT, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), KRIYA_ONE_PORT: String(PORT),
    UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET, KRIYA_ONE_HEALTH_MS: '0', KRIYA_ONE_CLI: '0', CLAUDE_CONFIG_DIR: path.join(HOMEDIR, '.claude'),
    UPA_AGY_BIN: fakeAgy, UPA_AGY_HOME: path.join(ROOT, 'agyhome'), CODEX_HOME: path.join(ROOT, 'codexhome'), PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
  };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'KRIYA_ONE_MODEL_URL', 'KRIYA_ONE_MODEL', 'KRIYA_ONE_CONTAINER', 'KRIYA_ONE_BIND', 'UPA_BRAND', 'INVOCATION_ID', 'XPC_SERVICE_NAME']) delete env[k];
  server = spawn(process.execPath, [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([\w-]+)/)?.[1];
  await call('/api/one/setup/password', { ...(code ? { code } : {}), password: PASSWORD });
  await call('/api/one/brand', { name: 'Asha', org: 'Acme Bakes' });
  await call('/api/one/setup/finish', {});
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  fs.mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

type Watch = { errors: string[]; failed: string[]; on: boolean };
/** A signed-in page; every console error, page error and failed request is kept in `watch`. */
async function signedIn(o: { dark?: boolean; width?: number; height?: number; phone?: boolean } = {}) {
  const ctx = await browser.newContext({ viewport: { width: o.width ?? 1440, height: o.height ?? 900 }, colorScheme: o.dark ? 'dark' : 'light', ...(o.phone ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}) });
  contexts.push(ctx);
  const p = await ctx.newPage();
  const watch: Watch = { errors: [], failed: [], on: true };
  p.on('pageerror', (e) => watch.on && watch.errors.push(`page error: ${e.message}`));
  p.on('console', (m) => watch.on && m.type() === 'error' && watch.errors.push(`console: ${m.text()}`));
  p.on('requestfailed', (r) => watch.on && watch.failed.push(`${r.method()} ${r.url()}: ${r.failure()?.errorText}`));
  p.on('response', (r) => watch.on && r.status() >= 400 && watch.failed.push(`${r.status()} ${r.url()}`));
  await p.goto(`${BASE}/login`);
  await p.fill('input[type=password]', PASSWORD);
  await p.press('input[type=password]', 'Enter');
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  return { p, watch, ctx };
}
/** Go to a settings address (a hash change on the settings page, or the page itself) and wait for its cards. */
async function go(p: Page, hash: string) {
  if (!p.url().includes('/setup')) await p.goto(`${BASE}/setup${hash}`);
  else await p.evaluate((h) => (location.hash = h), hash);
  await p.waitForFunction(() => document.body.classList.contains('s-on') && document.querySelector('#app > [data-setting]'));
}

const ENGINE = process.env.KRIYA_VOICE_ENGINE_DIR ?? '';
const hasEngine = !!ENGINE && fs.existsSync(path.join(ENGINE, 'voice', 'v1.31.1', 'node_modules', 'onnxruntime-node', 'package.json'));

test('How voice runs here: the hardware, the test, the automatic models and why; Re-test this computer', { skip, timeout: 120_000 }, async () => {
  await call('/api/one/prefs', { settingsMode: 'advanced' });
  await call('/api/one/voice', { mode: 'native', native: { backend: 'auto', ep: 'auto', idleExitMin: 0, language: 'en', handsFree: false } });
  const st = await call('/api/one/voice/native/status');
  assert.ok(st.hw?.hardware?.ramGb > 0, 'the status carries the probed hardware');
  assert.equal(st.profile.defaultAsr, st.hw.selection.asr, '"Automatic (…)" is the selector’s choice');
  for (const dark of [false, true]) {
    const { p, watch } = await signedIn({ dark, height: 1400 });
    await go(p, '#settings/voice/how');
    await p.waitForSelector('[data-voice-hw]');
    const facts = await p.locator('.vhw-facts dt').allInnerTexts();
    for (const k of ['Memory', 'Processor', 'Graphics', 'Voice engine can use', 'Speed test']) assert.ok(facts.includes(k), `${k} in ${facts}`);
    assert.match(await p.innerText('[data-voice-why]'), /^Why: .+ RAM, .+ → .+ \+ .+ \((measured on this computer|hardware table \(no test yet\)|low-memory rule)\)$/);
    assert.match(await p.innerText('.vhw-chosen'), /Listening: .+ — \d+ MB download, ~\d+ MB memory/);
    assert.match(await p.innerText('.vhw-chosen'), /Speaking: .+ — \d+ MB download/);
    // Every model and its verdict, folded.
    await p.click('.vhw-more > summary');
    assert.ok((await p.locator('.vhw-table tbody tr').count()) >= 9);
    assert.equal(await p.locator('.vhw-table tr.picked').count(), 2);
    // A test the server started by itself (an install never tested) shows as "Testing…" and ends by itself.
    await p.waitForSelector('button[name="voice-retest"]:not([disabled])', { timeout: 20_000 });
    await p.click('button[name="voice-retest"]');
    await p.waitForFunction(() => !document.querySelector('button[name="voice-retest"]')?.hasAttribute('disabled') && /Tested|Not tested/.test(document.querySelector('[data-voice-hw-wrap] .msg')?.textContent ?? ''), null, { timeout: 30_000 });
    const said = await p.innerText('[data-voice-hw-wrap] .msg');
    if (hasEngine) {
      assert.match(said, /^Tested\./);
      await p.waitForSelector('[data-voice-hw="measured"]');
      assert.match(await p.innerText('.vhw-facts'), /Speed test\s+.+ s per test second on one core, [\d.]+ GFLOP\/s on \d+ threads/);
      assert.match(await p.innerText('[data-voice-why]'), /CPU RTF [\d.]+ on the test → /);
    } else {
      assert.equal(said, 'Not tested: the voice engine is not installed yet.');
    }
    assert.equal(await p.locator('details.vhw-more[open]').count(), 1, 'the open list stays open across the redraw');
    await p.mouse.move(1, 1);
    await p.locator('#app > [data-setting="voicemap"]').screenshot({ path: path.join(SHOTS, `nat-vox2-voice-how-${dark ? 'dark' : 'light'}.png`) });
    assert.deepEqual(watch.errors, []);
    assert.deepEqual(watch.failed, []);
  }
});

test('How voice runs here on oldwindows (3.5 GB, Intel HD, Celeron J1900): the low-memory row, and why', { skip, timeout: 120_000 }, async () => {
  const { probeHardware } = await import('../server/voicehw.ts');
  const { selectVoiceModels } = await import('../server/voiceselect.ts');
  const probe = fs.readFileSync(path.join(REPO, 'test', 'fixtures', 'hw', 'oldwindows', 'probe.json'), 'utf8');
  const hardware = probeHardware({ platform: 'win32', arch: 'x64', io: { run: (c) => (/powershell/i.test(c) ? probe : null), read: () => null, exists: () => false }, totalMemBytes: 3670016 * 1024, freeMemBytes: 1048576 * 1024, cpuCount: 4 });
  const hw = { hardware, bench: null, selection: selectVoiceModels(hardware), running: false, skipped: null };
  await call('/api/one/prefs', { settingsMode: 'advanced' });
  await call('/api/one/voice', { mode: 'native', native: { backend: 'auto', ep: 'auto', idleExitMin: 0, language: 'en', handsFree: false } });
  for (const dark of [false, true]) {
    const { p, watch } = await signedIn({ dark, height: 1400 });
    await p.route('**/api/one/voice/native/status', async (route) => {
      const r = await route.fetch();
      const j = await r.json();
      await route.fulfill({ response: r, json: { ...j, hw, profile: { ...j.profile, id: 'low', ramGb: 3.5, defaultAsr: 'moonshine-tiny', defaultTts: 'kitten-nano' }, caps: { ...j.caps, os: 'win32', arch: 'x64', ramGb: 3.5, gpu: { available: true, kind: 'directml', name: 'Intel(R) HD Graphics' } } } });
    });
    await go(p, '#settings/voice/how');
    await p.waitForSelector('[data-voice-hw="low-ram"]');
    assert.equal(await p.innerText('[data-voice-why]'), 'Why: 3.5 GB RAM, no usable GPU (Intel(R) HD Graphics, integrated), slow CPU (4 threads, no AVX2) → Moonshine tiny + Kitten TTS nano (low-memory rule)');
    assert.match(await p.innerText('.vhw-facts'), /Processor\s+Intel\(R\) Celeron\(R\) CPU J1900 @ 1\.99GHz · 4 cores, 4 threads · no AVX/);
    await p.click('.vhw-more > summary');
    await p.mouse.move(1, 1);
    await p.locator('#app > [data-setting="voicemap"]').screenshot({ path: path.join(SHOTS, `nat-vox2-voice-how-oldwindows-${dark ? 'dark' : 'light'}.png`) });
    assert.deepEqual(watch.errors, []);
  }
});
