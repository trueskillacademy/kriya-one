import { chooseClassic } from './welcome.ts';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';

// WV1 (founder, 7 Dec): ⋯ → Workers → a worker's detail showed the brief's Markdown as plain text (literal **stars**,
// bullet dashes, backticks). Task, Approach, Verify, Progress and Result are now drawn as the chat draws Markdown
// (dom.js md(): marked, raw HTML as text, remote images not loaded); links open in a new tab with rel=noopener and
// other schemes stay text; a long brief is folded with "Show the whole brief". Light and dark.
// 0.4.15-dev.3 review: a finished worker has no Stop, and its Result (summary and verification) is redacted as the
// timeline's end card is (key shapes here; the user's secret values and session tokens go the same way).
// KRIYA_WV1_SHOTS=<folder>: the screenshots.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-wv1-ui-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-wv1-${PORT}`;
const PASSWORD = 'wv one markdown';
const SHOTS = process.env.KRIYA_WV1_SHOTS ?? '';
const WID = 'w_mdbrief01';
const LID = 'w_mdlong001';
const FOLDER = path.join(ROOT, 'ws', 'park');

const TASK = `Build the **city park** page:

- paths and a pond
- benches along the \`main.js\` loop
- a night mode

See [the park notes](https://example.test/park-notes) first. Not these: [bad](javascript:alert(1)) <img src=x onerror="window.__xss=1"> ![remote](https://evil.example/p.png)`;
const KEY = 'sk-ant-api03-wv1ResultLeak0123456789';
const LONG = Array.from({ length: 40 }, (_, i) => `- step **${i + 1}**: do the thing in \`file${i}.js\``).join('\n');

const FAKE = path.join(ROOT, 'fake-claude.mjs');
fs.mkdirSync(ROOT, { recursive: true });
fs.writeFileSync(FAKE, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.302 (Claude Code)'); process.exit(0); }\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
const CLAUDE_DIR = path.join(ROOT, 'claude');
fs.mkdirSync(CLAUDE_DIR, { recursive: true });
fs.writeFileSync(path.join(CLAUDE_DIR, '.credentials.json'), '{"fake":true}');
const tfile = (folder: string, sid: string) => path.join(CLAUDE_DIR, 'projects', folder.replace(/[^a-zA-Z0-9]/g, '-'), `${sid}.jsonl`);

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
  const at = new Date(Date.now() - 20 * 60_000).toISOString();
  const w = (id: string, name: string, task: string, extra: object) => ({ id, name, task, approach: '', verification: '', folder: FOLDER, model: 'sonnet', effort: 'medium', tools: ['web-devtools'], extraDirs: [], status: 'done', progress: [], result: null, pending: [], briefSent: true, nudges: 0, costUsd: 0.12, createdAt: at, finishedAt: at, ...extra });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({
    sessions: {},
    workers: [
      w(WID, 'park', TASK, {
        approach: 'Use **three.js**; keep it in `index.html`.\n\n1. the paths\n2. the pond',
        verification: 'Take a screenshot with `take_screenshot` and check **no** console errors.',
        progress: [{ ts: at, text: 'Wrote **index.html** and `main.js`' }],
        result: { status: 'done', summary: `The park renders:\n\n- **paths**\n- a \`pond\`\n\nUsed ${KEY} for the check.`, verification: `Six screenshots, **0** console errors. Bearer ${KEY.slice(7)}`, outputs: [`${FOLDER}/index.html`] },
      }),
      w(LID, 'long-brief', `A long brief:\n\n${LONG}`, {}),
    ],
  }));
  chooseClassic(HOME);
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'file-search,web-browser', UPA_CLAUDE_BIN: FAKE, CLAUDE_CONFIG_DIR: CLAUDE_DIR, UPA_TMUX_SOCKET: SOCKET, KRIYA_ONE_HEALTH_MS: '0', UPA_CODEX_AUTH_DIR: path.join(ROOT, 'codex-auth'), UPA_AGY_HOME: path.join(ROOT, 'agy-home'), UPA_AGY_BIN: '/nonexistent/agy' };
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
});

after(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

type Look = { name: string; theme?: string; dark?: boolean; phone?: boolean };
async function signedIn(look: Look): Promise<Page> {
  const ctx = await browser.newContext(look.phone
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: look.dark ? 'dark' : 'light' }
    : { viewport: { width: 1280, height: 900 }, colorScheme: look.dark ? 'dark' : 'light' });
  contexts.push(ctx);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${look.name}: ${e.message}`));
  await p.goto(`${BASE}/login`);
  await p.fill('input[type=password]', PASSWORD);
  await p.press('input[type=password]', 'Enter');
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  await p.waitForSelector('#messages', { state: 'attached' });
  // The look's theme, as a pick in this page (the server keeps the user's last pick and puts it in every page).
  if (look.theme) await p.evaluate((t) => (window as any).TSKit.setMode(t), look.theme);
  return p;
}

async function openWorker(p: Page, id: string) {
  await p.evaluate(([wid, mod]) => import(mod).then((m) => m.openWorker(wid)), [id, '/ui/app/workers.js']);
  await p.waitForSelector(`.wk-detail[data-id="${id}"] .wk-brief .wk-md`);
}

test('a worker’s Task, Approach, Verify, Progress and Result are Markdown, sanitized', { skip, timeout: 120_000 }, async () => {
  for (const look of [{ name: 'light', theme: 'light' }, { name: 'dark', theme: 'dark', dark: true }] as Look[]) {
    const p = await signedIn(look);
    await openWorker(p, WID);
    const d = p.locator(`.wk-detail[data-id="${WID}"]`);
    const brief = d.locator('.wk-brief');
    // **bold**, the list, `code`, the link: elements, not literal marks.
    assert.equal(await brief.locator('.wk-md strong', { hasText: 'city park' }).count(), 1);
    assert.deepEqual(await brief.locator('.wk-md').first().locator('ul > li').allInnerTexts(), ['paths and a pond', 'benches along the main.js loop', 'a night mode']);
    assert.equal(await brief.locator('.wk-md code', { hasText: 'main.js' }).count(), 1);
    const link = brief.locator('a', { hasText: 'the park notes' });
    assert.equal(await link.getAttribute('href'), 'https://example.test/park-notes');
    assert.equal(await link.getAttribute('target'), '_blank');
    assert.match((await link.getAttribute('rel')) ?? '', /noopener/);
    const text = await brief.innerText();
    assert.ok(!/\*\*|`/.test(text), `no literal ** or backticks: ${text}`);
    // Approach (an ordered list) and Verify.
    assert.deepEqual(await brief.locator('ol > li').allInnerTexts(), ['the paths', 'the pond']);
    assert.equal(await brief.locator('.wk-md strong', { hasText: 'no' }).count(), 1);
    // Sanitized: raw HTML is text, a javascript: link is not a link, a remote image is not loaded.
    assert.equal(await brief.locator('img').count(), 0, 'no <img> from raw HTML or a remote image');
    assert.match(text, /<img src=x onerror=/, 'the raw HTML shown as text');
    assert.equal(await brief.locator('a[href^="javascript"]').count(), 0);
    assert.match(text, /\bbad\b/);
    assert.equal(await brief.locator('.blocked-img').count(), 1);
    assert.equal(await p.evaluate(() => (window as any).__xss), undefined);
    // Progress and Result.
    assert.equal(await d.locator('.wk-progress .what strong', { hasText: 'index.html' }).count(), 1);
    assert.equal(await d.locator('.wk-progress .what code', { hasText: 'main.js' }).count(), 1);
    assert.deepEqual(await d.locator('.wk-result .wk-md ul > li').allInnerTexts(), ['paths', 'a pond']);
    assert.equal(await d.locator('.wk-result .wk-md strong', { hasText: '0' }).count(), 1);
    // Redacted: the key in the summary and the bearer token in the verification.
    const result = await d.locator('.wk-result').innerText();
    assert.ok(!result.includes('wv1ResultLeak'), `the Result shows a key: ${result}`);
    assert.match(result, /Used .+ for the check/);
    // Finished (done): no Stop.
    assert.equal(await d.locator('.wk-head button', { hasText: 'Stop' }).count(), 0, 'a done worker has no Stop');
    // A short brief is not folded.
    assert.equal(await d.locator('.wk-brief-more').count(), 0);
    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      await p.setViewportSize({ width: 1280, height: 2200 });
      await p.waitForTimeout(200);
      await d.screenshot({ path: path.join(SHOTS, `wv1-worker-md-${look.name}.png`) });
      await p.setViewportSize({ width: 1280, height: 900 });
    }
    // A long brief: folded, then whole, then folded again.
    await openWorker(p, LID);
    const ld = p.locator(`.wk-detail[data-id="${LID}"]`);
    const body = ld.locator('.wk-brief-body');
    const more = ld.locator('.wk-brief-more');
    assert.equal(await more.innerText(), 'Show the whole brief');
    const folded = (await body.boundingBox())!.height;
    await more.click();
    assert.equal(await more.getAttribute('aria-expanded'), 'true');
    const whole = (await body.boundingBox())!.height;
    assert.ok(whole > folded * 1.5, `unfolded ${whole} vs folded ${folded}`);
    assert.equal(await ld.locator('.wk-brief li').count(), 40);
    if (SHOTS && look.name === 'light') await ld.screenshot({ path: path.join(SHOTS, 'wv1-long-brief-open-light.png') });
    await more.click();
    assert.equal(await more.innerText(), 'Show the whole brief');
  }
  assert.deepEqual(errors, []);
});
