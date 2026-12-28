import { chooseClassic } from './welcome.ts';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { FARMHOUSE_SECRET, farmhouseLines } from './fixtures/farmhouse-session.ts';

// WT1 in a real Chromium against the real server (KRIYA_MODE=one): ⋯ → Workers → a finished worker → "How it was
// done": a whole canvas page with its session as a timeline (the farmhouse-shaped fixture: 43 tool calls → 18 rows in
// 4 phases), icons per kind, denied red and failed amber with the reason, pauses, expandable rows, "Show only", the
// summary, the start and the end, the screenshot's thumbnail; light, dark, high contrast, a phone. A running worker's
// page refreshes by itself. A worker's token reads none of it.
// KRIYA_WT1_SHOTS=<folder>: the screenshots.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-wt1-ui-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-wt1-${PORT}`;
const PASSWORD = 'wt one timeline';
const SHOTS = process.env.KRIYA_WT1_SHOTS ?? '';
const WID = 'w_farm0001';
const RID = 'w_live0001';
const WTOKEN = 'worker-token-farm-0123456789abcdef';
const SID = '11111111-2222-4333-8444-666666666666';
const RSID = '11111111-2222-4333-8444-777777777777';
const FOLDER = path.join(ROOT, 'ws', 'farmhouse');
const RFOLDER = path.join(ROOT, 'ws', 'farm-live');
const SHOT = 'shot-2026-12-07T10-14-02-000Z-farm.png';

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
const START = Date.now() - 30 * 60_000;
const LIVE_START = Date.now() - 8 * 60_000;
const liveLines = farmhouseLines(RFOLDER, LIVE_START).slice(0, 24); // up to the first edits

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
  // The screenshot's copy in the worker's folder: a picture of a little farmhouse page, taken here.
  fs.mkdirSync(path.join(FOLDER, '.screenshots'), { recursive: true });
  {
    const p = await browser.newPage({ viewport: { width: 800, height: 500 } });
    await p.setContent(`<body style="margin:0;background:linear-gradient(#9fd3ff,#e8f6ff 60%,#7cbf5a 60%)"><svg width="800" height="500" viewBox="0 0 800 500">
      <rect x="300" y="200" width="200" height="140" fill="#c0392b"/><polygon points="290,205 400,120 510,205" fill="#7f2a1f"/><rect x="375" y="270" width="50" height="70" fill="#5b3a1e"/>
      <rect x="540" y="230" width="120" height="110" fill="#d35400"/><polygon points="530,235 600,180 670,235" fill="#8e3b00"/>
      ${Array.from({ length: 14 }, (_, i) => `<rect x="${60 + i * 50}" y="330" width="6" height="40" fill="#f5e6c8"/>`).join('')}<rect x="60" y="340" width="656" height="5" fill="#f5e6c8"/>
      <circle cx="680" cy="80" r="40" fill="#ffd54f"/></svg></body>`);
    await p.screenshot({ path: path.join(FOLDER, '.screenshots', SHOT) });
    await p.close();
  }
  fs.mkdirSync(RFOLDER, { recursive: true });
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  const ago = (ms: number) => new Date(ms).toISOString();
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({
    sessions: {
      [`w-${WID}`]: { sessionId: SID, token: WTOKEN, configHash: null, turn: null },
      [`w-${RID}`]: { sessionId: RSID, token: 'worker-token-live-0123456789abcdef', configHash: null, turn: null },
    },
    workers: [
      { id: WID, name: 'farmhouse', task: 'Build a three.js farmhouse scene (farmhouse, barn, fence, field) in index.html, serve it, and check it in the browser.', approach: '', verification: 'Open it in the browser and take a screenshot.', folder: FOLDER, model: 'sonnet', effort: 'medium', tools: ['web-browser', 'file-search'], extraDirs: [],
        status: 'done', progress: [{ ts: ago(START + 8000), text: 'Setting up: npm and three.js' }], result: { status: 'done', summary: 'The farmhouse scene renders: farmhouse, barn, fence and field, lit, with orbit controls.', verification: 'Screenshot in the browser', outputs: [`${FOLDER}/index.html`] }, pending: [], briefSent: true, nudges: 0, costUsd: 0.37, createdAt: ago(START), finishedAt: ago(START + 620_000) },
      { id: RID, name: 'farm-live', task: 'Build the farmhouse scene again, live.', approach: '', verification: '', folder: RFOLDER, model: 'sonnet', effort: 'medium', tools: ['web-browser'], extraDirs: [],
        status: 'running', progress: [], result: null, pending: [], briefSent: true, nudges: 0, costUsd: 0.05, createdAt: ago(LIVE_START), finishedAt: null },
    ],
  }));
  for (const [f, sid, lines] of [[FOLDER, SID, farmhouseLines(FOLDER, START, SHOT)], [RFOLDER, RSID, liveLines]] as const) {
    fs.mkdirSync(path.dirname(tfile(f, sid)), { recursive: true });
    fs.writeFileSync(tfile(f, sid), lines.join('\n') + '\n');
  }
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

/** ⋯ → Workers → the worker → "How it was done". */
async function openHow(p: Page, id: string, phone = false) {
  await p.evaluate(([wid, mod]) => import(mod).then((m) => m.openWorker(wid)), [id, '/ui/app/workers.js']);
  if (phone) await p.evaluate((mod) => import(mod).then((m) => m.reveal('canvas')), '/ui/app/layout.js');
  await p.waitForSelector(`.wk-detail[data-id="${id}"] .wk-how-btn`);
  await p.locator(`.wk-detail[data-id="${id}"] .wk-how-btn`).click();
  await p.waitForSelector(`.tl-view[data-worker="${id}"] .tl-row`);
  await p.waitForFunction(() => document.querySelector('.tl-end')?.textContent?.length);
}

/** The page as it is (a viewport shot), and the whole timeline (the canvas made as tall as it). */
async function shots(p: Page, name: string) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await p.locator('.tl-view').evaluate((e) => (e.scrollTop = 0));
  await p.waitForTimeout(250);
  await p.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  const vp = p.viewportSize()!;
  const h = await p.locator('.tl-view').evaluate((e) => e.scrollHeight - e.clientHeight);
  await p.setViewportSize({ width: vp.width, height: Math.min(6000, vp.height + h + 40) });
  await p.waitForTimeout(300);
  await p.screenshot({ path: path.join(SHOTS, `${name}-full.png`) });
  await p.setViewportSize(vp);
}

test('"How it was done": the farmhouse session as a timeline, on a whole page, in every look', { skip, timeout: 180_000 }, async () => {
  // (Each look names its theme: Kriya One also keeps the last one chosen for the user on the server.)
  const looks: Look[] = [{ name: 'light', theme: 'light' }, { name: 'dark', theme: 'dark', dark: true }, { name: 'phone', theme: 'light', phone: true }, { name: 'phone-dark', theme: 'dark', phone: true, dark: true }, { name: 'hc-light', theme: 'hc-light' }, { name: 'hc-dark', theme: 'hc-dark', dark: true }];
  for (const look of looks) {
    const p = await signedIn(look);
    await openHow(p, WID, look.phone);
    // A whole canvas page, not a panel: the Workers list is gone, the timeline fills the canvas.
    assert.equal(await p.locator('.wk-view').count(), 0, 'the Workers view was replaced');
    const box = (await p.locator('.tl-view').boundingBox())!;
    const canvas = (await p.locator('#canvas-body').boundingBox())!;
    assert.ok(box.height >= canvas.height - 2 && box.width >= canvas.width - 2, `${look.name}: full canvas ${box.width}×${box.height} of ${canvas.width}×${canvas.height}`);
    const rows = p.locator('.tl-row');
    assert.equal(await rows.count(), 18);
    assert.deepEqual(await p.$$eval('.tl-phase h3', (els) => els.map((e) => e.textContent)), ['Setting up: npm and three.js', 'Writing the scene', 'Checking it in the browser', 'Wrapping up']);
    assert.equal(await p.locator('.tl-row[data-status="denied"]').count(), 2);
    assert.match(await p.locator('.tl-row[data-status="denied"]').last().innerText(), /Stopped process 4242[\s\S]*Operation not permitted/);
    assert.match(await p.locator('.tl-row[data-kind="finish"]').innerText(), /Reported: done[\s\S]*1 failed try first/i);
    assert.equal(await p.locator('.tl-gap').count(), 1);
    assert.match(await p.locator('.tl-gap').innerText(), /4 min later/);
    // The start, the summary, the end.
    assert.match(await p.locator('.tl-start').innerText(), /Worker started[\s\S]*Build a three\.js farmhouse scene[\s\S]*Claude Code · sonnet · effort medium/);
    const sum = await p.locator('.tl-sum').innerText();
    for (const s of ['4 files read', '3 written', '14 commands', '1 page', '2 screenshots', '5 denied', '1 failed', 'took 10 min 20 s']) assert.ok(sum.includes(s), `${look.name}: "${s}" in ${sum}`);
    assert.match(await p.locator('.tl-end').innerText(), /Finished: done[\s\S]*farmhouse scene renders[\s\S]*took 10 min 20 s · \$0\.37 · [\d,]+ in \/ [\d,]+ out tokens/);
    // The screenshot's thumbnail (its copy in the worker's folder).
    await p.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.tl-shot')].filter((i) => i.complete && i.naturalWidth > 0).length === 2);
    // Redacted.
    assert.ok(!(await p.locator('.tl-view').innerText()).includes(FARMHOUSE_SECRET));
    // Denied rows stand out from the others.
    const bg = (sel: string) => p.locator(sel).first().evaluate((e) => getComputedStyle(e.querySelector('.tl-main')!).backgroundColor);
    assert.notEqual(await bg('.tl-row[data-status="denied"]'), await bg('.tl-row[data-status="ok"]'));
    if (look.name === 'light') {
      // Expand a group: its items, the full command.
      await p.locator('.tl-row[data-kind="install"] summary').click();
      const inst = await p.locator('.tl-row[data-kind="install"] .tl-more').innerText();
      assert.match(inst, /Created package\.json \(npm init\)[\s\S]*npm install three/);
      await p.locator('.tl-row[data-kind="server"] summary').click();
      assert.match(await p.locator('.tl-row[data-kind="server"] .tl-more').innerText(), /python3 -m http\.server 8471/);
      await shots(p, 'timeline-light-expanded');
      await p.locator('.tl-row[data-kind="install"] summary').click();
      await p.locator('.tl-row[data-kind="server"] summary').click();
      // "Copy as text": the master's compact text, exactly as the route serves it, on the clipboard.
      await p.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
      const copy = p.locator('.tl-top button', { hasText: 'Copy as text' });
      assert.equal(await copy.isEnabled(), true, 'enabled once the timeline is there');
      await copy.click();
      await p.waitForFunction(() => [...document.querySelectorAll('.tl-top button')].some((b) => /Copied/.test(b.textContent ?? '')));
      const clip = await p.evaluate(() => navigator.clipboard.readText());
      const served = await p.evaluate((wid) => fetch(`/api/workers/${wid}/timeline`).then((r) => r.json()).then((j) => j.text), WID);
      assert.equal(clip, served, 'the clipboard holds the route’s text, as it is');
      assert.match(clip, /^How it was done: \S+ \(done\)\nTask: Build a three\.js farmhouse scene/);
      assert.match(clip, /\+\d\d:\d\d  Started a web server on port 8471\n/);
      assert.match(clip, /DENIED Stopped process 4242: bash: line 1: kill: \(4242\) - Operation not permitted/);
      assert.match(clip, /\nEnd: done · 10 min 20 s · \$0\.37 · /);
      assert.ok(!clip.includes(FARMHOUSE_SECRET), 'redacted');
    }
    await shots(p, `timeline-${look.name}`);
    if (look.name === 'light' || look.name === 'phone') {
      // Show only: problems; files; then all again.
      await p.locator('.tl-filter [data-value="problems"]').click();
      const vis = () => p.$$eval('.tl-row', (els) => els.filter((e) => !(e as HTMLElement).hidden).map((e) => (e as HTMLElement).dataset.status + ':' + e.querySelector('.tl-label')!.textContent));
      const pr = await vis();
      assert.equal(pr.length, 3, pr.join('\n'));
      assert.deepEqual(pr.map((x) => x.split(':')[0]), ['denied', 'denied', 'ok']);
      assert.equal(await p.locator('.tl-phase:not([hidden])').count(), 2, 'phases without a problem fold away');
      if (look.name === 'light') await shots(p, 'timeline-light-problems');
      await p.locator('.tl-filter [data-value="browser"]').click();
      assert.deepEqual((await vis()).map((x) => x.split(':').slice(1).join(':').split(' ')[0]), ['Opened', 'Read', 'Opened']);
      await p.locator('.tl-filter [data-value="files"]').click();
      assert.ok((await vis()).every((x) => /Read|Wrote|Edited|Listed|Looked for/.test(x)), (await vis()).join('\n'));
      await p.locator('.tl-filter [data-value="all"]').click();
      assert.equal((await vis()).length, 18);
    }
    if (look.name === 'light') {
      // Back to the worker.
      await p.locator('.tl-back').click();
      await p.waitForSelector(`.wk-detail[data-id="${WID}"] .wk-how-btn`);
      assert.match(await p.locator(`.wk-detail[data-id="${WID}"] .wk-how`).innerText(), /How it was done[\s\S]*The steps it took/);
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, 'workers-detail-button-light.png') });
    }
  }
  assert.deepEqual(errors, []);
});

test('a running worker: the timeline is live (new steps arrive by themselves)', { skip, timeout: 90_000 }, async () => {
  const p = await signedIn({ name: 'live', theme: 'light' });
  await openHow(p, RID);
  assert.match(await p.locator('.tl-live').innerText(), /Live/);
  assert.match(await p.locator('.tl-end').innerText(), /Still running/);
  const before = await p.locator('.tl-row').count();
  // The worker goes on: the rest of its session (up to the screenshot).
  fs.appendFileSync(tfile(RFOLDER, RSID), farmhouseLines(RFOLDER, LIVE_START).slice(24, 52).join('\n') + '\n');
  await p.waitForFunction((n) => document.querySelectorAll('.tl-row').length > n, before, { timeout: 15_000 });
  assert.ok(await p.locator('.tl-row:has-text("Started a web server on port 8471")').count());
  await shots(p, 'timeline-live');
  assert.deepEqual(errors, []);
});

test('red team: a worker’s token can’t read a timeline or a screenshot (the panel’s routes, the master’s verb)', { skip, timeout: 30_000 }, async () => {
  for (const u of [`/api/workers/${WID}/timeline`, `/api/workers/${WID}/shot/${SHOT}`]) {
    const r = await fetch(BASE + u, { headers: { authorization: `Bearer ${WTOKEN}` } });
    assert.ok(r.status === 401 || r.status === 403, `${u}: ${r.status}`);
    assert.ok(!(await r.text()).includes('farmhouse'));
  }
  const v = await fetch(`${BASE}/api/agent/worker_timeline`, { method: 'POST', headers: { authorization: `Bearer ${WTOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ worker_id: WID }) });
  assert.equal(v.status, 403);
  // The panel's shot route serves only the worker's own .screenshots/shot-*.png.
  const ctx = contexts[0]!;
  const bad = await ctx.request.get(`${BASE}/api/workers/${WID}/shot/..%2F..%2Fetc%2Fpasswd`);
  assert.ok(bad.status() >= 400, `traversal: ${bad.status()}`);
  const good = await ctx.request.get(`${BASE}/api/workers/${WID}/shot/${SHOT}`);
  assert.equal(good.status(), 200);
  assert.equal(good.headers()['content-type'], 'image/png');
});
