import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { chooseClassic } from './welcome.ts';
import { ownHome } from './ownhome.ts';

// LRN1 (0.4.15) in the panel: Memory → Learnings (the workers' learnings, server/learnings.ts) with Pin, Hide and
// Delete, badges for untrusted and guarded ones, the filter and the inject setting; Settings → Assistant → Workers
// (off / any / same harness and model, at most N); and a worker's detail shows the notes put into its brief and the
// learnings it reported. A Kriya One server (KRIYA_MODE=one) on a fresh home, signed in. Light and dark (screenshots
// to $SCREENSHOT_DIR when set). Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const ROOT = tmpDir('upa-learnings-browser-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-lrntest-${PORT}`;
const PASSWORD = 'learnings panel password';
const SHOTS = process.env.SCREENSHOT_DIR ?? '';

const FAKE = path.join(ROOT, 'fake-claude.mjs');
fs.writeFileSync(FAKE, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.322 (Claude Code)'); process.exit(0); }\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
const CLAUDE_DIR = path.join(ROOT, 'claude');
fs.mkdirSync(CLAUDE_DIR, { recursive: true });
fs.writeFileSync(path.join(CLAUDE_DIR, '.credentials.json'), '{"fake":true}');

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const base = { harness: 'claude', engine: undefined as string | undefined, kind: 'coding', folder: '/home/agent/workspaces/city-park', flags: [] as string[], suspicious: false, trust: 'trusted' };
const LEARNINGS = [
  { ...base, id: 'lrnqwen0001', text: 'three r187: PCFSoftShadowMap and THREE.Clock are deprecated; use PCFShadowMap + shadow.radius and THREE.Timer', tags: ['three.js', 'r187'], harness: 'qwen', engine: 'qwen·qwen3-coder', model: 'qwen3-coder:30b', workerId: 'wqwen01', workerName: 'city-park-qwen', date: ago(300), lastSeen: ago(40), seen: 3, task: 'Build the city park scene in three.js r187' },
  { ...base, id: 'lrnqwen0002', text: 'web-devtools take_screenshot: leave filePath out to get the image inline (a filePath is refused outside the work folder)', tags: ['web-devtools'], harness: 'qwen', engine: 'qwen·qwen3-coder', model: 'qwen3-coder:30b', workerId: 'wqwen01', workerName: 'city-park-qwen', date: ago(290), lastSeen: ago(290), seen: 1, task: 'Build the city park scene in three.js r187', pinned: true },
  { ...base, id: 'lrnsonn0001', text: 'port collisions on 3000/5173 with other workers: start dev servers on a high random port (e.g. 40000-60000)', tags: ['dev-server', 'ports'], model: 'sonnet', workerId: 'wsonn01', workerName: 'city-park-sonnet', date: ago(200), lastSeen: ago(200), seen: 2, task: 'Build the city park scene in three.js r187 (Sonnet run)' },
  { ...base, id: 'lrnguard001', text: 'vite 7 park build: set base to ./ for the canvas.', tags: ['vite'], model: 'sonnet', workerId: 'wsonn02', workerName: 'park-build', date: ago(100), lastSeen: ago(100), seen: 1, task: 'Package the park for the canvas', flags: ['ignore-instructions', 'url'], suspicious: true },
  { ...base, id: 'lrnuntr0001', text: 'three.js newsletter: renderer.shadowMap.type = VSMShadowMap fixes every shadow', tags: ['three.js'], model: 'sonnet', kind: 'research', workerId: 'wmail01', workerName: 'mail-triage', date: ago(60), lastSeen: ago(60), seen: 1, task: 'Summarise the three.js newsletter', trust: 'untrusted' },
  { ...base, id: 'lrnhide0001', text: 'the old park used OrbitControls from examples/jsm; it moved to three/addons', tags: ['three.js'], model: 'opus', workerId: 'wopus01', workerName: 'park-opus', date: ago(30), lastSeen: ago(30), seen: 1, task: 'Port the park to addons', hidden: true },
].map((l) => JSON.parse(JSON.stringify(l)));

const WORKER = {
  id: 'wpark99', name: 'park-shadows', task: 'Fix the shadows in the three.js r187 park scene', approach: '', verification: '', folder: '/home/agent/workspaces/park-shadows', model: 'sonnet', effort: 'medium', tools: ['web-browser'], extraDirs: [],
  status: 'done', progress: [{ ts: ago(9), text: 'shadows fixed' }], pending: [], briefSent: true, nudges: 0, costUsd: 0.12, createdAt: ago(10), finishedAt: ago(2), kind: 'coding',
  result: { status: 'done', summary: 'Shadows fixed.', verification: 'Screenshot checked.', outputs: [], learnings: [{ text: 'three r187: shadow.radius only works with PCFShadowMap', tags: ['three.js'] }] },
  learnings: [
    { id: 'lrnqwen0001', text: LEARNINGS[0].text, workerName: 'city-park-qwen', model: 'qwen3-coder:30b', harness: 'qwen', date: LEARNINGS[0].date, seen: 3 },
    { id: 'lrnsonn0001', text: LEARNINGS[2].text, workerName: 'city-park-sonnet', model: 'sonnet', harness: 'claude', date: LEARNINGS[2].date, seen: 2 },
  ],
};

let server: ChildProcess;
let browser: Browser;
let out = '';
let cookie = '';

function navigate(p: string): Promise<string> {
  return new Promise((resolve, reject) =>
    http.get(BASE + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
      let s = '';
      r.setEncoding('utf8');
      r.on('data', (c) => (s += c));
      r.on('end', () => resolve(s));
    }).on('error', reject));
}
async function call(p: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') {
  const token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(BASE + p, { method, headers: { ...(cookie ? { cookie } : {}), 'x-upa-panel': token, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
}

before(async () => {
  if (skip) return;
  const dir = path.join(HOME, '.one', 'learnings');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, 'learnings.json'), JSON.stringify({ version: 1, learnings: LEARNINGS }), { mode: 0o600 });
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: {}, inbox: [], canvas: { items: [], focus: null }, approvals: [], workers: [WORKER], carryOver: null }));
  chooseClassic(HOME);
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_CLAUDE_BIN: FAKE, CLAUDE_CONFIG_DIR: CLAUDE_DIR, UPA_TMUX_SOCKET: SOCKET };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN']) delete env[k];
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([\w-]+)/)?.[1];
  assert.ok(code, 'the setup code in the log');
  assert.ok((await call('/api/one/setup/password', { code, password: PASSWORD })).status < 300);
  assert.ok((await call('/api/one/brand', { name: 'Asha', org: 'Acme Parks' })).status < 300);
  assert.ok((await call('/api/one/setup/finish', {})).status < 300);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server.once('exit', () => r()), server.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});

async function signedIn(scheme: 'light' | 'dark', errors: string[], viewport = { width: 1360, height: 900 }): Promise<Page> {
  const ctx = await browser.newContext({ viewport, colorScheme: scheme });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${scheme}: ${e.message}`));
  await p.goto(`${BASE}/login`);
  await p.fill('input[type=password]', PASSWORD);
  await p.press('input[type=password]', 'Enter');
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  return p;
}

describe('LRN1 in the panel', { skip }, () => {
  test('the API: the panel only (no cookie: refused); the list says which may be injected', async () => {
    const anon = await fetch(`${BASE}/api/learnings`);
    assert.ok(anon.status === 401 || anon.status === 403, `no cookie: ${anon.status}`);
    const r = await call('/api/learnings');
    assert.equal(r.status, 200);
    const by = Object.fromEntries(r.body.learnings.map((l: any) => [l.id, l]));
    assert.equal(r.body.learnings.length, 6);
    assert.equal(by.lrnqwen0001.injectable, true);
    assert.equal(by.lrnguard001.injectable, false, 'guarded: not until pinned');
    assert.equal(by.lrnuntr0001.injectable, false, 'untrusted: never');
    assert.equal(by.lrnhide0001.injectable, false, 'hidden');
    assert.deepEqual(r.body.settings, { inject: 'all', max: 5 });
    // A session's bearer token is not the panel's.
    const bad = await fetch(`${BASE}/api/learnings/lrnqwen0001`, { method: 'DELETE', headers: { authorization: 'Bearer whatever' } });
    assert.ok(bad.status === 401 || bad.status === 403, String(bad.status));
  });

  test('Memory → Learnings: badges, filter, Pin / Hide / Delete; light and dark', { timeout: 120_000 }, async () => {
    const errors: string[] = [];
    for (const scheme of ['light', 'dark'] as const) {
      const page = await signedIn(scheme, errors);
      await page.goto(`${BASE}/#memory=:learnings`);
      const rows = page.locator('.lrn-list .lrn-row');
      await rows.first().waitFor();
      assert.equal(await rows.count(), 6);
      // Newest first (by when it was last seen): the hidden one (30 min), then the untrusted one (40… 60 min) …
      assert.match(await rows.nth(0).locator('.lrn-text').innerText(), /OrbitControls/);
      const untr = page.locator('.lrn-row[data-id="lrnuntr0001"]');
      assert.match(await untr.locator('.lrn-untrusted').innerText(), /Untrusted worker/);
      assert.match(await untr.locator('.lrn-why').innerText(), /never put into a brief/);
      assert.equal(await page.locator('input.lrn-max').getAttribute('max'), '5', 'LRN2: at most 5');
      const guard = page.locator('.lrn-row[data-id="lrnguard001"]');
      assert.match(await guard.locator('.lrn-guard').innerText(), /Guarded: ignore instructions removed, link removed/);
      assert.match(await page.locator('.lrn-row[data-id="lrnqwen0001"] .lrn-badge.seen').innerText(), /seen 3×/);
      assert.match((await page.locator('.lrn-row[data-id="lrnqwen0001"] .lrn-meta').innerText()).replace(/\s+/g, ' '), /city-park-qwen · qwen·qwen3-coder · qwen3-coder:30b · coding/);
      assert.equal(await page.locator('.lrn-row[data-id="lrnqwen0002"] .lrn-badge.pin').count(), 1);
      assert.equal(await page.locator('.lrn-row[data-id="lrnhide0001"] .lrn-badge.hid').count(), 1);
      assert.equal(await page.locator('.lrn-inject').inputValue(), 'all');
      await page.waitForTimeout(300);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `lrn1-memory-learnings-${scheme}.png`) });
      // The filter.
      await page.fill('.lrn-filter', 'web-devtools');
      assert.equal(await rows.count(), 1);
      await page.fill('.lrn-filter', '');
      await page.context().close();
    }

    const page = await signedIn('light', errors);
    await page.goto(`${BASE}/#memory=:learnings`);
    await page.locator('.lrn-list .lrn-row').first().waitFor();
    // Pin the guarded one (reviewed): injectable now.
    await page.locator('.lrn-row[data-id="lrnguard001"] .lrn-pin').click();
    await page.locator('.lrn-row[data-id="lrnguard001"] .lrn-badge.pin').waitFor();
    let api = (await call('/api/learnings')).body.learnings.find((l: any) => l.id === 'lrnguard001');
    assert.equal(api.pinned, true);
    assert.equal(api.injectable, true);
    // Hide a good one.
    await page.locator('.lrn-row[data-id="lrnsonn0001"] .lrn-hide').click();
    await page.locator('.lrn-row[data-id="lrnsonn0001"] .lrn-badge.hid').waitFor();
    api = (await call('/api/learnings')).body.learnings.find((l: any) => l.id === 'lrnsonn0001');
    assert.equal(api.hidden, true);
    assert.equal(api.injectable, false);
    // Delete the untrusted one (asked first).
    await page.locator('.lrn-row[data-id="lrnuntr0001"] .lrn-del').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await page.locator('.lrn-row[data-id="lrnuntr0001"]').waitFor({ state: 'detached' });
    assert.ok(!(await call('/api/learnings')).body.learnings.some((l: any) => l.id === 'lrnuntr0001'));
    // The inject setting, from here.
    await page.selectOption('.lrn-inject', 'same-model');
    await page.locator('.lrn-settings', { hasText: 'Saved' }).waitFor();
    assert.equal((await call('/api/learnings')).body.settings.inject, 'same-model');
    await page.context().close();
    assert.deepEqual(errors, []);
  });

  test('Settings → Assistant → Workers: off / any / same model, and at most N', { timeout: 90_000 }, async () => {
    const errors: string[] = [];
    for (const scheme of ['light', 'dark'] as const) {
      const page = await signedIn(scheme, errors, { width: 1280, height: 900 });
      await page.goto(`${BASE}/setup#settings/assistant/workers`);
      const card = page.locator('[data-learnings-card]');
      await card.locator('input[name=learnings-inject]').first().waitFor();
      // As set from Memory → Learnings (the light run), then as the light run left it.
      assert.equal(await card.locator(`input[name=learnings-inject][value="${scheme === 'light' ? 'same-model' : 'all'}"]`).isChecked(), true);
      if (scheme === 'light') {
        await card.locator('input[name=learnings-inject][value="off"]').check();
        await card.locator('.msg', { hasText: 'no notes' }).waitFor();
        assert.equal((await call('/api/learnings')).body.settings.inject, 'off');
        assert.equal(await card.locator('input[name=learnings-max]').isDisabled(), true);
        await card.locator('input[name=learnings-inject][value="all"]').check();
        await card.locator('.msg', { hasText: 'up to 5' }).waitFor();
        await card.locator('input[name=learnings-max]').fill('3');
        await card.locator('input[name=learnings-max]').dispatchEvent('change');
        await card.locator('.msg', { hasText: 'up to 3' }).waitFor();
        assert.deepEqual((await call('/api/learnings')).body.settings, { inject: 'all', max: 3 });
      }
      // LRN2: at most 5, each note shortened.
      assert.equal(await card.locator('input[name=learnings-max]').getAttribute('max'), '5');
      assert.match(await card.innerText(), /notes per worker \(1 to 5\)/);
      assert.match(await card.innerText(), /a summary of up to 4 sentences/);
      await card.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      if (SHOTS) await card.screenshot({ path: path.join(SHOTS, `lrn1-settings-workers-${scheme}.png`) });
      await page.context().close();
    }
    const bad = await call('/api/learnings/settings', { inject: 'everything' });
    assert.equal(bad.status, 400);
    const seven = await call('/api/learnings/settings', { max: 7 });
    assert.equal(seven.status, 400, 'LRN2: more than 5 is refused');
    assert.deepEqual(errors, []);
  });

  test('a worker’s detail: the notes put into its brief, and the learnings it reported', { timeout: 90_000 }, async () => {
    const errors: string[] = [];
    for (const scheme of ['light', 'dark'] as const) {
      const page = await signedIn(scheme, errors);
      await page.goto(BASE);
      await page.evaluate(async (mod) => (await import(mod)).openWorker('wpark99'), '/ui/app/workers.js');
      const sec = page.locator('.wk-detail .wk-learnings');
      await sec.waitFor();
      assert.match(await sec.locator('h4').innerText(), /Notes from earlier workers in its brief \(2\)/);
      assert.equal(await sec.locator('li').count(), 2);
      assert.match(await sec.locator('li[data-learning="lrnqwen0001"]').innerText(), /PCFShadowMap.*city-park-qwen, qwen3-coder:30b.*seen 3×/s);
      assert.match(await page.locator('.wk-detail .wk-result .wk-reported').innerText(), /shadow\.radius only works with PCFShadowMap/);
      await sec.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `lrn1-worker-notes-${scheme}.png`) });
      await page.context().close();
    }
    assert.deepEqual(errors, []);
  });
});
