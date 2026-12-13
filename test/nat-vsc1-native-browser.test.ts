import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, FrameLocator, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';

// NAT-VSC1 end to end on a native install (KRIYA_RUNTIME=native, its own throwaway port): no code-server on the
// computer; Settings → VS Code says "Not installed"; the assistant's code_open fetches it (the real pinned release
// for this computer, from a local mirror of the GitHub release folder: the same SHA-256 is checked), the canvas shows
// the download, then VS Code with the folder; code_diff shows the changes in VS Code's diff view; Settings says
// "Ready". Light and dark. Screenshots to $SCREENSHOT_DIR when set.
// Needs Chromium, the network (the npm registry, for the pinned CVE fixes) and the release archive:
// KRIYA_TEST_CODE_SERVER_ARCHIVES=<a folder with code-server-4.150.0-<platform>.tar.gz>. Skips without them.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const ARCH = process.env.KRIYA_TEST_CODE_SERVER_ARCHIVES ?? '';
const inst = await import('../server/vscodeinstall.ts');
const PIN = inst.currentPin({});
const ARCHIVE = PIN ? path.join(ARCH, path.basename(new URL(PIN.url).pathname)) : '';
const skip = !CHROME ? 'needs Chromium (CHROMIUM_PATH)' : !PIN ? 'no code-server build for this computer' : !ARCH || !fs.existsSync(ARCHIVE) ? 'needs the release archive (KRIYA_TEST_CODE_SERVER_ARCHIVES)' : false;
const ROOT = tmpDir('kriya-nat-vsc1-');
const HOME = path.join(ROOT, 'agent');
const SHARED = path.join(ROOT, 'shared');
const PROJ = path.join(SHARED, 'habit-tracker');
const VSHOME = path.join(ROOT, 'vscode');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-nat-vsc1-${PORT}`;
const MASTER = 'nat-vsc1-master-token';
const SHOTS = process.env.SCREENSHOT_DIR ?? '';

let server: ChildProcess;
let mirror: http.Server;
let out = '';
let browser: Browser;
let cookie = '';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${MASTER}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return { status: r.status, body: (await r.json()) as any };
};
const g = (args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.test', '-c', 'user.name=T', '-c', 'commit.gpgsign=false', '-C', PROJ, ...args], { encoding: 'utf8' });
const shot = async (page: Page, name: string) => SHOTS && (await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }));

async function context(scheme: 'light' | 'dark'): Promise<BrowserContext> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme });
  const [name, value] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
  await ctx.addCookies([{ name, value, url: BASE }, { name, value, url: `http://127.0.0.1:${PORT + 1}` }]);
  return ctx;
}
async function openPanel(ctx: BrowserContext, at = '/') {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(BASE + at);
  if (at === '/') await page.waitForSelector('#btn-more');
  await page.evaluate(() => localStorage.setItem('upa.clicker.seen', '1'));
  return page;
}
const workbenchTheme = (f: FrameLocator) => f.locator('.monaco-workbench').evaluate((el) => (el.classList.contains('vs-dark') ? 'dark' : el.classList.contains('vs') ? 'light' : el.className));
async function settingsCard(ctx: BrowserContext, name: string, state: RegExp) {
  const page = await openPanel(ctx, '/setup#settings/code/vscode');
  const card = page.locator('#vscode-bridge');
  await page.waitForFunction((re) => new RegExp(re).test(document.querySelector('#vscode-bridge')?.getAttribute('data-vscode-install') ?? ''), state.source, { timeout: 60_000 });
  await card.scrollIntoViewIfNeeded();
  await sleep(400);
  if (SHOTS) await card.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  const st = await card.getAttribute('data-vscode-install');
  assert.doesNotMatch(await card.innerText(), /\bnull\b|\bundefined\b/, 'no stray null / undefined on the card');
  await page.close();
  return st;
}

before(async () => {
  if (skip) return;
  // The mirror: the release folder's layout (v<version>/<file>), at about 25 MB/s so the download shows.
  mirror = http.createServer((req, res) => {
    const want = `/v${PIN!.version}/${path.basename(ARCHIVE)}`;
    if (req.url !== want) return void res.writeHead(404).end();
    const size = fs.statSync(ARCHIVE).size;
    const from = Number(/bytes=(\d+)-/.exec(String(req.headers.range ?? ''))?.[1] ?? 0);
    res.writeHead(from ? 206 : 200, { 'content-length': String(size - from), 'content-type': 'application/gzip' });
    const fd = fs.openSync(ARCHIVE, 'r');
    let at = from;
    const step = () => {
      if (res.destroyed) return fs.closeSync(fd);
      const b = Buffer.alloc(Math.min(2 * 1048576, size - at));
      fs.readSync(fd, b, 0, b.length, at);
      at += b.length;
      res.write(b);
      if (at >= size) return (fs.closeSync(fd), res.end());
      setTimeout(step, 80);
    };
    step();
  });
  await new Promise<void>((r) => mirror.listen(0, '127.0.0.1', () => r()));

  fs.mkdirSync(path.join(PROJ, 'src'), { recursive: true });
  fs.writeFileSync(path.join(PROJ, 'src', 'app.js'), "export function streak(days) {\n  let n = 0;\n  for (const d of days) n = d ? n + 1 : 0;\n  return n;\n}\n");
  fs.writeFileSync(path.join(PROJ, 'README.md'), '# Habit tracker\n\nTicks a habit a day.\n');
  g(['init', '-q', '-b', 'main']);
  g(['add', '-A']);
  g(['commit', '-qm', 'first']);
  fs.writeFileSync(path.join(PROJ, 'src', 'app.js'), "export function streak(days) {\n  let best = 0;\n  let n = 0;\n  for (const d of days) {\n    n = d ? n + 1 : 0;\n    best = Math.max(best, n);\n  }\n  return { n, best };\n}\n");
  fs.writeFileSync(path.join(PROJ, 'src', 'week.js'), 'export const DAYS = 7;\n');
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER, configHash: null, turn: null } } }), { mode: 0o600 }); // native: a file others can read gets new tokens
  fs.writeFileSync(path.join(HOME, 'state', 'chat.jsonl'), JSON.stringify({ id: 'm-seed', ts: new Date().toISOString(), role: 'assistant', text: 'Ready.' }) + '\n');
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && !k.startsWith('LP_') && !k.startsWith('KRIYA_')));
  Object.assign(env, {
    KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'vscode', UPA_TMUX_SOCKET: SOCKET,
    UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_SHARED_DIR: SHARED, UPA_FILE_ROOTS: SHARED, KRIYA_HOST_DIST: path.join(ROOT, 'dist'),
    KRIYA_DIR: path.join(ROOT, 'kriya'), KRIYA_VSCODE_HOME: VSHOME, KRIYA_VSCODE_MIRROR: `http://127.0.0.1:${(mirror.address() as { port: number }).port}`,
    HOME: path.join(ROOT, 'home'), UPA_VSCODE_WAIT_MS: '45000', UPA_VSCODE_FETCH_PEEK_MS: '1000',
  });
  fs.mkdirSync(env.HOME!, { recursive: true });
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => {
      out += d;
      if (String(d).includes('upa: http')) resolve();
    });
    server.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([A-Z0-9-]+)/)?.[1] ?? '';
  const html = await new Promise<string>((resolve, reject) =>
    http.get(`${BASE}/setup`, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' } }, (res) => {
      let t = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (t += c));
      res.on('end', () => resolve(t));
    }).on('error', reject));
  const panelToken = html.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const api = async (p: string, body: unknown) => {
    const r = await fetch(BASE + p, { method: 'POST', headers: { cookie, 'x-upa-panel': panelToken, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, set: r.headers.get('set-cookie'), body: await r.json().catch(() => null) };
  };
  const r = await api('/api/one/setup/password', { code, password: 'kriya native vscode password' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  cookie = r.set!.split(';')[0]!;
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server.once('exit', () => r()), server.kill()));
  mirror?.close();
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  if (process.env.KRIYA_TEST_KEEP !== '1') fs.rmSync(ROOT, { recursive: true, force: true });
});

describe('VS Code on a native install: fetched at run time', { skip }, () => {
  test('light: not installed → code_open downloads it (the canvas shows it) → VS Code with the folder; code_diff; Settings says Ready', { timeout: 900_000 }, async () => {
    const dark = await context('dark');
    assert.equal(await settingsCard(dark, 'nat-vsc1-settings-not-installed-dark', /not-installed/), 'not-installed');
    await dark.close();
    const ctx = await context('light');
    assert.equal(await settingsCard(ctx, 'nat-vsc1-settings-not-installed-light', /not-installed/), 'not-installed');

    const page = await openPanel(ctx);
    const o = await agent('code_open', { folder: PROJ });
    assert.equal(o.status, 200, JSON.stringify(o.body));
    assert.equal(o.body.installing, 'downloading', JSON.stringify(o.body));
    assert.match(o.body.note, /being set up for the first time/);
    // The canvas item shows the download while it runs.
    await page.waitForSelector('iframe.frame[src*="/tools/vscode/app/"]', { timeout: 30_000 });
    const f = page.frameLocator('iframe.frame');
    await f.locator('#kriya-vscode-setting-up[data-state="downloading"]').waitFor({ timeout: 30_000 });
    await sleep(2500);
    await shot(page, 'nat-vsc1-canvas-downloading-light');
    assert.match(String(await settingsCard(ctx, 'nat-vsc1-settings-downloading-light', /downloading|installing/)), /downloading|installing/);

    // Then VS Code itself, with the folder (unpack, licences, CVE fixes, Kriya's extension, the --version check).
    // (A failed install shows its reason on the canvas: stop there, with it.)
    await Promise.race([
      f.locator('.monaco-workbench').waitFor({ timeout: 600_000 }),
      f.locator('#kriya-vscode-setting-up[data-state="error"]').waitFor({ timeout: 600_000 }).then(async () => assert.fail(`the install failed: ${await f.locator('#kriya-vscode-setting-up').innerText()}`)),
    ]);
    await f.locator('.explorer-folders-view .monaco-list-row', { hasText: 'README.md' }).waitFor({ timeout: 120_000 });
    assert.equal(await workbenchTheme(f), 'light');
    const src = await page.locator('iframe.frame').getAttribute('src');
    assert.ok(src?.startsWith(`http://127.0.0.1:${PORT + 1}/_c/`), src ?? '');
    await sleep(1500);
    await shot(page, 'nat-vsc1-folder-light');

    // Installed where it should be: ~/Kriya/vscode (here KRIYA_VSCODE_HOME), checked and marked; its data beside it.
    const dir = path.join(VSHOME, `code-server-${PIN!.version}-${PIN!.platform}`);
    const mark = JSON.parse(fs.readFileSync(path.join(dir, '.kriya-install.json'), 'utf8'));
    assert.equal(mark.sha256, PIN!.sha256);
    assert.equal(mark.licences.codeServer, 'MIT');
    console.log('installed:', JSON.stringify({ patched: mark.patched, packages: mark.licences.packages, extensions: mark.licences.extensions }));
    for (const gone of inst.TRIM) assert.equal(fs.existsSync(path.join(dir, gone)), false, gone);
    assert.equal(fs.readdirSync(path.join(dir, 'lib/vscode/node_modules/@microsoft')).some((e) => e.startsWith('copilot-sdk-')), false, 'no Copilot agent runtime');
    assert.ok(fs.existsSync(path.join(VSHOME, 'data', 'User', 'settings.json')), 'its data in ~/Kriya/vscode/data');
    assert.equal(fs.existsSync(path.join(HOME, 'state', 'vscode')), false);

    // "Show me the diff of what you did in the habit tracker."
    const d = await agent('code_diff', { folder: PROJ });
    assert.equal(d.status, 200, JSON.stringify(d.body));
    assert.deepEqual(d.body.files, ['M src/app.js', 'A src/week.js']);
    assert.equal(d.body.delivery, 'done', JSON.stringify(d.body));
    await f.locator('.tab', { hasText: /changes since the last commit/ }).waitFor({ timeout: 30_000 });
    await f.locator('.view-lines', { hasText: 'best = Math.max(best, n);' }).first().waitFor();
    await sleep(1500);
    await shot(page, 'nat-vsc1-diff-light');

    // code_open a file at a line, code_state, code_focus: the other verbs work against it too.
    const ol = await agent('code_open', { file: path.join(PROJ, 'src', 'app.js'), line: 6 });
    assert.equal(ol.body.delivery, 'done', JSON.stringify(ol.body));
    await f.locator('.statusbar', { hasText: 'Ln 6' }).waitFor({ timeout: 15_000 });
    const st = await agent('code_state', {});
    assert.equal(st.status, 200, JSON.stringify(st.body));
    assert.equal(st.body.running, true, JSON.stringify(st.body));
    const rn = await agent('code_run', { command: 'workbench.action.compareEditor.nextChange' });
    assert.equal(rn.status, 200, JSON.stringify(rn.body));
    assert.equal((await agent('code_focus', {})).status, 200);

    assert.equal(await settingsCard(ctx, 'nat-vsc1-settings-ready-light', /ready/), 'ready');
    await ctx.close();
  });

  test('dark: VS Code with the folder and the diff view; Settings says Ready', { timeout: 300_000 }, async () => {
    const ctx = await context('dark');
    const page = await openPanel(ctx);
    await page.waitForSelector('iframe.frame[src*="/tools/vscode/app/"]', { timeout: 30_000 });
    const f = page.frameLocator('iframe.frame');
    await f.locator('.explorer-folders-view .monaco-list-row', { hasText: 'README.md' }).waitFor({ timeout: 120_000 });
    assert.equal(await workbenchTheme(f), 'dark');
    await sleep(1500);
    await shot(page, 'nat-vsc1-folder-dark');
    const d = await agent('code_diff', { folder: PROJ, base: 'HEAD' });
    assert.equal(d.body.delivery, 'done', JSON.stringify(d.body));
    await f.locator('.tab', { hasText: /changes since the last commit/ }).waitFor({ timeout: 30_000 });
    await sleep(1500);
    await shot(page, 'nat-vsc1-diff-dark');
    assert.equal(await settingsCard(ctx, 'nat-vsc1-settings-ready-dark', /ready/), 'ready');
    await ctx.close();
  });
});
