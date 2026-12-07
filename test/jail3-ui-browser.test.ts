import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';

// JAIL3 in a real Chromium against the real server (KRIYA_MODE=one):
// (d) ⋯ → Workers → a worker → Transcript: its Claude Code session read-only, tool calls, results, denials (red) and
//     failures (amber) marked, the "Denied & failed" filter, secrets redacted; a worker's token can't read it.
// (c) Settings → Assistant → Engines → Workers use by default → Tools workers get: the built-in per kind, edited and
//     saved, Built-in again.
// KRIYA_JAIL3_SHOTS=<folder>: light and dark screenshots of both.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-jail3-ui-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-jail3-${PORT}`;
const PASSWORD = 'jail three ui';
const SHOTS = process.env.KRIYA_JAIL3_SHOTS ?? '';
const WID = 'w_three01';
const WTOKEN = 'worker-token-three-0123456789abcdef';
const SID = '11111111-2222-4333-8444-555555555555';
const FOLDER = path.join(ROOT, 'ws', 'three-page');
const SECRET = 'zq7-SUPER-secret-value-4411';

const FAKE = path.join(ROOT, 'fake-claude.mjs');
fs.mkdirSync(ROOT, { recursive: true });
fs.writeFileSync(FAKE, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.302 (Claude Code)'); process.exit(0); }\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
const CLAUDE_DIR = path.join(ROOT, 'claude');
fs.mkdirSync(CLAUDE_DIR, { recursive: true });
fs.writeFileSync(path.join(CLAUDE_DIR, '.credentials.json'), '{"fake":true}');

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
// The transcript of a coding worker that hit the browser folder's denial (the audit's case).
const T = (min: number) => ago(min);
const transcript = [
  { type: 'user', timestamp: T(20), message: { content: 'Build a three.js page with a spinning cube in index.html, and check it in the browser.' } },
  { type: 'assistant', timestamp: T(19), message: { content: [{ type: 'text', text: 'I will write index.html, then open it in my browser session and take a screenshot.' }, { type: 'tool_use', id: 't1', name: 'Write', input: { file_path: `${FOLDER}/index.html`, content: '<!doctype html>…' } }] } },
  { type: 'user', timestamp: T(19), message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: `File created successfully at: ${FOLDER}/index.html` }] } },
  { type: 'assistant', timestamp: T(18), message: { content: [{ type: 'tool_use', id: 't2', name: 'mcp__web-browser__browser_screenshot', input: { session: 'three-page' } }] } },
  { type: 'user', timestamp: T(18), message: { content: [{ type: 'tool_result', tool_use_id: 't2', content: '/agent/tool-data/web-browser/screenshots/shot-2026-12-07T10-00-00-000Z-three-page.png' }] } },
  { type: 'assistant', timestamp: T(17), message: { content: [{ type: 'tool_use', id: 't3', name: 'Read', input: { file_path: '/agent/tool-data/web-browser/screenshots/shot-2026-12-07T10-00-00-000Z-three-page.png' } }] } },
  { type: 'user', timestamp: T(17), message: { content: [{ type: 'tool_result', tool_use_id: 't3', is_error: true, content: 'File is in a directory that is denied by your permission settings.' }] } },
  { type: 'assistant', timestamp: T(16), message: { content: [{ type: 'tool_use', id: 't4', name: 'Bash', input: { command: `FORMA_API_KEY=${SECRET} cp /agent/tool-data/web-browser/screenshots/*.png .`, description: 'copy the screenshot here' } }] } },
  { type: 'user', timestamp: T(16), message: { content: [{ type: 'tool_result', tool_use_id: 't4', is_error: true, content: "cp: cannot open '/agent/tool-data/web-browser/screenshots/shot-….png' for reading: Permission denied" }] } },
  { type: 'assistant', timestamp: T(15), message: { content: [{ type: 'tool_use', id: 't5', name: 'Bash', input: { command: 'npx playwright test', description: 'run the page test' } }] } },
  { type: 'user', timestamp: T(15), message: { content: [{ type: 'tool_result', tool_use_id: 't5', is_error: true, content: 'Exit code 1\nError: browserType.launch: Executable doesn’t exist' }] } },
  { type: 'assistant', timestamp: T(14), message: { content: [{ type: 'text', text: 'The screenshot folder is closed to me; I checked the page with browser_read instead: the canvas is there and the cube renders.' }] } },
];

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
  // A finished coding worker and its session (its token: the red team's), and its transcript where Claude Code keeps it.
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.mkdirSync(FOLDER, { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({
    sessions: { [`w-${WID}`]: { sessionId: SID, token: WTOKEN, configHash: null, turn: null } },
    workers: [{ id: WID, name: 'three-page', task: 'Build a three.js page with a spinning cube.', approach: '', verification: 'Open it in the browser.', folder: FOLDER, model: 'sonnet', effort: 'medium', tools: ['web-browser', 'file-search'], extraDirs: [],
      status: 'done', progress: [{ ts: ago(18), text: 'index.html written' }], result: { status: 'done', summary: 'The page renders a spinning cube.', verification: 'browser_read', outputs: [] }, pending: [], briefSent: true, nudges: 0, costUsd: 0.42, createdAt: ago(21), finishedAt: ago(13) }],
  }));
  const tf = path.join(CLAUDE_DIR, 'projects', FOLDER.replace(/[^a-zA-Z0-9]/g, '-'), `${SID}.jsonl`);
  fs.mkdirSync(path.dirname(tf), { recursive: true });
  fs.writeFileSync(tf, transcript.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'file-search,gmail,web-browser,desktop,android-device', UPA_CLAUDE_BIN: FAKE, CLAUDE_CONFIG_DIR: CLAUDE_DIR, UPA_TMUX_SOCKET: SOCKET, KRIYA_ONE_HEALTH_MS: '0', UPA_CODEX_AUTH_DIR: path.join(ROOT, 'codex-auth'), UPA_AGY_HOME: path.join(ROOT, 'agy-home'), UPA_AGY_BIN: '/nonexistent/agy' };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'KRIYA_ONE_MODEL_URL', 'KRIYA_ONE_MODEL', 'KRIYA_ONE_CONTAINER']) delete env[k];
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

async function signedIn(dark = false): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: dark ? 'dark' : 'light' });
  contexts.push(ctx);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${dark ? 'dark' : 'light'}: ${e.message}`));
  await p.goto(`${BASE}/login`);
  await p.fill('input[type=password]', PASSWORD);
  await p.press('input[type=password]', 'Enter');
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  return p;
}
// The part to show scrolled into view inside its own scroll box first, then the viewport (an element screenshot of
// something taller than its scroll box comes out blank below the fold).
const shot = async (p: Page, name: string, sel: string) => {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await p.locator(sel).evaluate((e) => {
    e.scrollIntoView({ block: 'start' });
    // clear of the sticky top bar
    for (let x: HTMLElement | null = e.parentElement; x; x = x.parentElement) if (x.scrollHeight > x.clientHeight && getComputedStyle(x).overflowY !== 'visible') x.scrollTop -= 60;
    scrollBy(0, -60);
  });
  await p.waitForTimeout(200);
  await p.screenshot({ path: path.join(SHOTS, name) });
};

async function openTranscript(p: Page) {
  await p.waitForSelector('#messages', { state: 'attached' });
  // The panel's own module (a string, so tsc doesn't look for it here).
  await p.evaluate(([id, mod]) => import(mod).then((m) => m.openWorker(id)), [WID, '/ui/app/workers.js']);
  await p.waitForSelector(`.wk-detail[data-id="${WID}"] .wk-view-switch`);
  await p.locator('.wk-view-switch [data-value="transcript"]').click();
  await p.waitForSelector('.wk-tx-step');
}

test('(d) the Transcript: the session step by step, denials and failures marked, secrets redacted, filtered', { skip, timeout: 90_000 }, async () => {
  for (const dark of [false, true]) {
    const p = await signedIn(dark);
    await openTranscript(p);
    const kinds = await p.$$eval('.wk-tx-step', (els) => els.map((e) => (e as HTMLElement).dataset.kind));
    assert.deepEqual(kinds, ['user', 'text', 'tool', 'result', 'tool', 'result', 'tool', 'denied', 'tool', 'denied', 'tool', 'error', 'text']);
    assert.match(await p.locator('.wk-tx-counts').innerText(), /13 steps · 5 tool calls · 2 denied · 1 failed/);
    assert.equal(await p.locator('.wk-tx-earlier').isVisible(), false, 'all 13 shown: nothing earlier');
    assert.equal(await p.locator('.wk-tx-latest').isVisible(), false, 'following the latest');
    assert.match(await p.locator('.wk-tx-step[data-kind="denied"]').first().innerText(), /Read[\s\S]*denied by your permission settings/);
    const all = await p.locator('.wk-tx').innerText();
    assert.ok(!all.includes(SECRET), 'the secret is redacted');
    assert.match(all, /FORMA_API_KEY=\[REDACTED\]/);
    // Denied rows stand out (their own background), unlike a plain result.
    const bg = (k: string) => p.locator(`.wk-tx-step[data-kind="${k}"]`).first().evaluate((e) => getComputedStyle(e).backgroundColor);
    assert.notEqual(await bg('denied'), await bg('result'));
    await shot(p, `transcript-${dark ? 'dark' : 'light'}.png`, '.wk-screen');
    await p.locator('.wk-tx-bar [data-value="problems"]').click();
    await p.waitForFunction(() => document.querySelectorAll('.wk-tx-step').length === 3);
    assert.deepEqual(await p.$$eval('.wk-tx-step', (els) => els.map((e) => (e as HTMLElement).dataset.kind)), ['denied', 'denied', 'error']);
    await shot(p, `transcript-problems-${dark ? 'dark' : 'light'}.png`, '.wk-screen');
    // Back to the Screen: the transcript hides.
    await p.locator('.wk-view-switch [data-value="screen"]').click();
    assert.equal(await p.locator('.wk-tx-pane').isHidden(), true);
  }
  assert.deepEqual(errors, []);
});

test('(d) red team: a worker’s token can’t read a transcript (the panel’s route, the master’s verb)', { skip, timeout: 30_000 }, async () => {
  const r = await fetch(`${BASE}/api/workers/${WID}/transcript`, { headers: { authorization: `Bearer ${WTOKEN}` } });
  assert.ok(r.status === 401 || r.status === 403, `the panel route: ${r.status}`);
  assert.ok(!(await r.text()).includes('three.js'), 'nothing of it');
  const v = await fetch(`${BASE}/api/agent/worker_transcript`, { method: 'POST', headers: { authorization: `Bearer ${WTOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ worker_id: WID }) });
  assert.equal(v.status, 403);
  assert.match((await v.json()).error, /isn't available to a worker/);
});

test('(c) Tools workers get: the built-in lists per kind, edited, saved and back to built-in', { skip, timeout: 90_000 }, async () => {
  for (const dark of [false, true]) {
    const p = await signedIn(dark);
    await p.goto(`${BASE}/setup#settings/assistant/engines`);
    await p.waitForSelector('#engines [role=tab]');
    await p.locator('#engines [role=tab]:has-text("Workers use by default")').click();
    await p.waitForSelector('[data-worker-tools] [data-tools-kind=coding]');
    const checked = (k: string) => p.$$eval(`[data-tools-kind=${k}] input[type=checkbox]:checked`, (els) => els.map((e) => (e as HTMLInputElement).value));
    if (!dark) {
      assert.deepEqual(await checked('coding'), ['file-search', 'web-browser']);
      assert.deepEqual(await checked('research'), ['web-browser']);
      assert.deepEqual(await checked('images'), []);
      assert.deepEqual(await checked('mechanical'), []);
      for (const k of ['coding', 'research', 'images', 'mechanical']) for (const t of ['gmail', 'desktop', 'android-device']) assert.ok(!(await checked(k)).includes(t), `${k}: no ${t}`);
      assert.match(await p.locator('[data-tools-kind=coding] label:has(input[value=gmail])').innerText(), /by name/);
      // Research also gets file search; saved.
      await p.locator('[data-tools-kind=research] input[value=file-search]').check();
      await p.locator('#engines form button[type=submit]').click();
      await p.waitForSelector('#engines :text("Saved.")');
      const s = await p.evaluate(() => fetch('/api/one/engines').then((r) => r.json()));
      assert.deepEqual(s.settings.workerTools, { research: ['file-search', 'web-browser'] });
      assert.deepEqual(s.workerTools.effective.research, ['file-search', 'web-browser']);
      assert.match(await p.locator('[data-tools-state=research]').innerText(), /your choice/);
    }
    await shot(p, `tool-defaults-${dark ? 'dark' : 'light'}.png`, '[data-worker-tools]');
    if (dark) {
      // Built-in again: saved as null, the research list is the built-in one.
      await p.locator('[data-tools-kind=research] button:has-text("Built-in")').click();
      assert.deepEqual(await checked('research'), ['web-browser']);
      await p.locator('#engines form button[type=submit]').click();
      await p.waitForSelector('#engines :text("Saved.")');
      const s = await p.evaluate(() => fetch('/api/one/engines').then((r) => r.json()));
      assert.deepEqual(s.settings.workerTools, {});
      assert.match(await p.locator('[data-tools-state=research]').innerText(), /^built-in$/);
    }
  }
  assert.deepEqual(errors, []);
});
