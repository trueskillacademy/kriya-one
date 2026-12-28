import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, FrameLocator, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { chooseClassic } from './welcome.ts';

// VS Code on the canvas, end to end (server/vscode.ts, web/vscodepicker.js, tools/vscode/kriya-control, T-VSC): a
// Kriya One panel opens ⋯ → VS Code, picks a folder in the picker and sees VS Code (a real code-server, through the
// canvas origin) with the folder's files; the assistant's code_diff shows the changes in VS Code's diff view and
// code_open a file at a line; VS Code's colours follow the panel's theme (light, dark, and a dark panel on a light
// system). Screenshots to $SCREENSHOT_DIR when set.
// Needs Chromium and a code-server release: KRIYA_TEST_CODE_SERVER=<the unpacked release> (its lib/vscode/extensions
// gets this checkout's kriya-control, as docker/one.Dockerfile does), e.g. the image's /opt/code-server prepared by
// hand. Skips without either.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const CS = process.env.KRIYA_TEST_CODE_SERVER ?? '';
const skip = !CHROME ? 'needs Chromium (CHROMIUM_PATH)' : !CS || !fs.existsSync(path.join(CS, 'out', 'node', 'entry.js')) ? 'needs a code-server release (KRIYA_TEST_CODE_SERVER)' : false;
const ROOT = tmpDir('kriya-vscode-browser-');
const HOME = path.join(ROOT, 'agent');
const SHARED = path.join(ROOT, 'shared');
const PROJ = path.join(SHARED, 'habit-tracker');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-vscode-browser-${PORT}`;
const MASTER = 'vscode-browser-master-token';
const SHOTS = process.env.SCREENSHOT_DIR ?? '';

let server: ChildProcess;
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

async function openPanel(ctx: BrowserContext) {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(BASE);
  await page.waitForSelector('#btn-more');
  await page.evaluate(() => localStorage.setItem('upa.clicker.seen', '1'));
  return page;
}

/** VS Code in the canvas frame, once its workbench is up. */
async function vscodeFrame(page: Page): Promise<FrameLocator> {
  await page.waitForSelector('iframe.frame[src*="/tools/vscode/app/"]', { timeout: 30_000 });
  const f = page.frameLocator('iframe.frame');
  await f.locator('.monaco-workbench').waitFor({ timeout: 90_000 });
  return f;
}
const workbenchTheme = (f: FrameLocator) => f.locator('.monaco-workbench').evaluate((el) => (el.classList.contains('vs-dark') ? 'dark' : el.classList.contains('vs') ? 'light' : el.className));

before(async () => {
  if (skip) return;
  // This checkout's extension in the release, as the image has it.
  const ext = path.join(CS, 'lib', 'vscode', 'extensions', 'kriya-control');
  fs.rmSync(ext, { recursive: true, force: true });
  fs.cpSync(path.join(REPO, 'tools', 'vscode', 'kriya-control'), ext, { recursive: true });
  // A micro app in /shared: committed, then changed (one file edited, one added) and not committed yet.
  fs.mkdirSync(path.join(PROJ, 'src'), { recursive: true });
  fs.writeFileSync(path.join(PROJ, 'src', 'app.js'), "export function streak(days) {\n  let n = 0;\n  for (const d of days) n = d ? n + 1 : 0;\n  return n;\n}\n");
  fs.writeFileSync(path.join(PROJ, 'README.md'), '# Habit tracker\n\nTicks a habit a day.\n');
  g(['init', '-q', '-b', 'main']);
  g(['add', '-A']);
  g(['commit', '-qm', 'first']);
  fs.writeFileSync(path.join(PROJ, 'src', 'app.js'), "export function streak(days) {\n  let best = 0;\n  let n = 0;\n  for (const d of days) {\n    n = d ? n + 1 : 0;\n    best = Math.max(best, n);\n  }\n  return { n, best };\n}\n");
  fs.writeFileSync(path.join(PROJ, 'src', 'week.js'), 'export const DAYS = 7;\n');
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER, configHash: null, turn: null } } }));
  fs.writeFileSync(path.join(HOME, 'state', 'chat.jsonl'), JSON.stringify({ id: 'm-seed', ts: new Date().toISOString(), role: 'assistant', text: 'Ready.' }) + '\n');
  chooseClassic(HOME);
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && !k.startsWith('LP_') && k !== 'KRIYA_DATA'));
  Object.assign(env, {
    KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'vscode', UPA_TMUX_SOCKET: SOCKET,
    UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_SHARED_DIR: SHARED, UPA_FILE_ROOTS: SHARED, KRIYA_HOST_DIST: path.join(ROOT, 'dist'),
    // code-server's own files (its state, ~/.vscode-oss-shared) in this test's folder.
    KRIYA_CODE_SERVER_DIR: CS, KRIYA_VSCODE_DATA: path.join(ROOT, 'vscode-data'), HOME: path.join(ROOT, 'home'), UPA_VSCODE_WAIT_MS: '45000',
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
  const r = await api('/api/one/setup/password', { code, password: 'kriya vscode browser password' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  cookie = r.set!.split(';')[0]!;
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server.once('exit', () => r()), server.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});

describe('VS Code on the canvas', { skip }, () => {
  test('light: ⋯ → VS Code, the picker, the folder open in VS Code; code_diff shows the changes, code_open a line; a dark panel turns it dark', { timeout: 300_000 }, async () => {
    const ctx = await context('light');
    const page = await openPanel(ctx);
    await page.click('#btn-more');
    const entry = page.locator('.lp-menu [data-app="vscode"]');
    await entry.waitFor();
    assert.match(await entry.innerText(), /VS Code/);
    await shot(page, 'vscode-menu-light');
    await entry.click();
    // The picker: the places, then into /shared, then the project (a git repository).
    const dlg = page.locator('dialog.k-dialog');
    await dlg.locator('.vsp-item', { hasText: 'Shared files' }).click();
    await dlg.locator('.vsp-item', { hasText: 'habit-tracker' }).waitFor();
    assert.equal(await dlg.locator('.vsp-item', { hasText: 'habit-tracker' }).locator('.vsp-git').count(), 1, 'marked as git');
    await sleep(400); // the dialog's opening animation
    await shot(page, 'vscode-picker-light');
    await dlg.locator('.vsp-item', { hasText: 'habit-tracker' }).click();
    await page.waitForFunction(() => document.querySelector('dialog.k-dialog .vsp-where')?.textContent?.endsWith('habit-tracker'));
    assert.equal(await dlg.locator('.vsp-where').getAttribute('title'), fs.realpathSync(PROJ));
    await dlg.locator('.k-dialog-acts button', { hasText: 'Open' }).click();

    const f = await vscodeFrame(page);
    // The project's files in VS Code's explorer.
    await f.locator('.explorer-folders-view .monaco-list-row', { hasText: 'README.md' }).waitFor({ timeout: 60_000 });
    await f.locator('.explorer-folders-view .monaco-list-row', { hasText: 'src' }).waitFor();
    assert.equal(await workbenchTheme(f), 'light');
    // The frame is on the canvas origin (port + 1 here), never the panel's own.
    const src = await page.locator('iframe.frame').getAttribute('src');
    assert.ok(src?.startsWith(`http://127.0.0.1:${PORT + 1}/_c/`), src ?? '');
    await sleep(1500);
    await shot(page, 'vscode-folder-light');

    // "Show me the diff of what you did in the habit tracker."
    const d = await agent('code_diff', { folder: PROJ });
    assert.equal(d.status, 200, JSON.stringify(d.body));
    assert.deepEqual(d.body.files, ['M src/app.js', 'A src/week.js']);
    assert.equal(d.body.delivery, 'done', JSON.stringify(d.body));
    assert.equal(d.body.note, 'done in VS Code');
    await f.locator('.tab', { hasText: /changes since the last commit/ }).waitFor({ timeout: 30_000 });
    await f.locator('.view-lines', { hasText: 'best = Math.max(best, n);' }).first().waitFor();
    await sleep(1500);
    await shot(page, 'vscode-diff-light');

    // "Open app.js at line 6."
    const o = await agent('code_open', { file: path.join(PROJ, 'src', 'app.js'), line: 6 });
    assert.equal(o.body.delivery, 'done', JSON.stringify(o.body));
    await f.locator('.statusbar', { hasText: 'Ln 6' }).waitFor({ timeout: 15_000 });

    // The panel set to dark (on a light system): VS Code follows.
    await page.evaluate(() => (window as any).TSKit.setMode('dark'));
    await page.waitForFunction(() => document.querySelector('iframe.frame') && true);
    for (let i = 0; i < 50 && (await workbenchTheme(f)) !== 'dark'; i++) await sleep(200);
    assert.equal(await workbenchTheme(f), 'dark', 'VS Code follows the panel’s theme');
    await page.evaluate(() => (window as any).TSKit.setMode('system'));
    for (let i = 0; i < 50 && (await workbenchTheme(f)) !== 'light'; i++) await sleep(200);
    assert.equal(await workbenchTheme(f), 'light');

    // Another canvas item in front, then code_focus brings VS Code back.
    await agent('canvas_show', { title: 'Notes', markdown: '# Notes' });
    await page.waitForSelector('iframe.frame[src*="/canvas/"]');
    const fo = await agent('code_focus', {});
    assert.equal(fo.status, 200, JSON.stringify(fo.body));
    await page.waitForSelector('iframe.frame[src*="/tools/vscode/app/"]');
    await ctx.close();
  });

  test('dark: the menu, VS Code with the folder and the diff view', { timeout: 300_000 }, async () => {
    const ctx = await context('dark');
    const page = await openPanel(ctx);
    const f = await vscodeFrame(page);
    await f.locator('.explorer-folders-view .monaco-list-row', { hasText: 'README.md' }).waitFor({ timeout: 60_000 });
    assert.equal(await workbenchTheme(f), 'dark');
    await sleep(1500);
    await shot(page, 'vscode-folder-dark');
    const d = await agent('code_diff', { folder: PROJ, base: 'HEAD' });
    assert.equal(d.body.delivery, 'done', JSON.stringify(d.body));
    await f.locator('.tab', { hasText: /changes since the last commit/ }).waitFor({ timeout: 30_000 });
    await sleep(1500);
    await shot(page, 'vscode-diff-dark');
    await page.click('#btn-more');
    await page.locator('.lp-menu [data-app="vscode"]').waitFor();
    await shot(page, 'vscode-menu-dark');
    // The picker starts where VS Code is.
    await page.locator('.lp-menu [data-app="vscode"]').click();
    await page.waitForFunction(() => document.querySelector('dialog.k-dialog .vsp-where')?.textContent?.endsWith('habit-tracker'));
    await sleep(400);
    await shot(page, 'vscode-picker-dark');
    await page.keyboard.press('Escape');
    await ctx.close();
  });
});
