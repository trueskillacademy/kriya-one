import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { agentPorts, freePort, killPidFile, tmpDir } from './harness.ts';
import { connectUrl, placement } from '../tools/web-browser/lib/sockcdp.mjs';

// Secure dictation in the panel (web/dictate.js) end to end: a real agent server with the web-browser tool (its MCP
// server driven as the master would, its own headless Chromium), a fake speech-to-text service by explicit URL, and the
// panel in Playwright with Chromium's fake microphone. The master opens a login page and clicks into the password box
// → the live view gets a "Dictate password" button → the user speaks (the fake recogniser hears the script) → the
// masked preview → hold to reveal → Enter → typed into the page, the dialog gone, the master told the length only.
// The browser hand-off banner offers it too. Light and dark screenshots to $SCREENSHOT_DIR when set.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-dictate-ui-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'dictate-ui-token';
const SHOTS = process.env.SCREENSHOT_DIR ?? '';
const SECRET = 'Kr1ya_77#';
const SPOKEN = 'capital K small r digit one y a underscore double seven hash';

const asrSaid: string[] = [];
const asr = http.createServer(async (req, res) => {
  for await (const _ of req);
  // A health probe (the panel's /api/voice/status asks the server to check the voice servers) hears nothing.
  if (req.url?.startsWith('/health')) return void res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ text: asrSaid.shift() ?? '' }));
});
const site = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><title>Sign in · Example</title>
<style>body{margin:0;font:20px system-ui;background:#fff;color:#111;padding:40px} input{display:block;font-size:22px;margin:10px 0 24px;width:360px;padding:8px}</style>
<form><label>User name<input id="user" name="user"></label><label>Password<input id="pw" type="password" name="password"></label><button type="button">Sign in</button></form>`);
});

let server: ChildProcess;
let browser: Browser;
let mcp: any;
let siteUrl = '';
const contexts: BrowserContext[] = [];
const tool = async (name: string, args: Record<string, unknown> = {}) => String((await mcp.callTool({ name, arguments: args })).content?.[0]?.text ?? '');
const state = () => JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'state.json'), 'utf8'));
async function until<T>(f: () => Promise<T> | T, what: string, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 150));
  }
}
async function device(dark = false) {
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, colorScheme: dark ? 'dark' : 'light', permissions: ['microphone'] });
  contexts.push(ctx);
  return ctx.newPage();
}
const shot = async (page: Page, name: string) => SHOTS && page.screenshot({ path: path.join(SHOTS, name) });

/** The value of a field in the tool's own Chromium (through its broker's socket, SEC1, and the session's tab). */
async function fieldValue(id: string) {
  const st = path.join(HOME, 'tool-data', 'web-browser');
  const tab = JSON.parse(fs.readFileSync(path.join(st, 'sessions', 'main.json'), 'utf8')).id;
  const ws: any = connectUrl(placement(st).socket, `kriya-browser:page/${tab}`);
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
  const out = await new Promise<any>((r) => {
    ws.onmessage = (e: { data: string }) => r(JSON.parse(String(e.data)));
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: `document.getElementById(${JSON.stringify(id)}).value`, returnByValue: true } }));
  });
  ws.close();
  return out.result.result.value;
}

/** Speak once: Speak, a second of the fake microphone, Stop; the fake recogniser hears `text`. */
async function speak(page: Page, text: string) {
  asrSaid.push(text);
  await page.locator('[name=dx-speak]').click();
  await page.locator('[name=dx-speak].on').waitFor();
  await page.waitForTimeout(1200);
  await page.locator('[name=dx-speak]').click();
}

before(async () => {
  if (skip) return;
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  await new Promise<void>((r) => asr.listen(0, '127.0.0.1', r));
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
  siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}/signin`;
  const services = path.join(HOME, 'services.json');
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(services, JSON.stringify({ services: { asr: { kind: 'asr', label: 'Fake speech', url: `http://127.0.0.1:${(asr.address() as AddressInfo).port}` } } }));
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_'))), UPA_HOME: HOME, CHROMIUM_PATH: CHROME!, UPA_NODE_MODULES: path.join(REPO, 'node_modules') };
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...env, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-dxui-${PORT}`, UPA_TOOLS: 'web-browser', UPA_SERVICES_FILE: services },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  mcp = new Client({ name: 'dictate-ui', version: '1' });
  await mcp.connect(new StdioClientTransport({ command: 'node', args: [path.join(REPO, 'tools', 'web-browser', 'mcp.mjs')], env: { ...(env as Record<string, string>), UPA_API: BASE, UPA_TOKEN: TOKEN }, stderr: 'inherit' }));
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
});

after(async () => {
  await mcp?.close().catch(() => {});
  for (const c of contexts) await c.close().catch(() => {});
  await browser?.close();
  server?.kill();
  asr.close();
  site.close();
  const toolState = path.join(HOME, 'tool-data', 'web-browser');
  for (const f of ['engine.json', 'guard.pid']) killPidFile(path.join(toolState, f));
  spawnSync('tmux', ['-L', `upa-dxui-${PORT}`, 'kill-server']);
});

test('the live view\'s "Dictate password" button → speak → masked preview → hold to reveal → Enter → typed into the page', { skip, timeout: 180_000 }, async () => {
  const page = await device();
  await page.goto(BASE);
  await page.waitForSelector('#composer, #input, textarea', { timeout: 15_000 });
  assert.match(await tool('browser_open', { url: siteUrl }), /opened → .*Sign in · Example/);
  await tool('browser_show', {}).catch(() => '');
  assert.match(await tool('browser_act', { instruction: 'click the Password box' }), /click/i);

  // The button over the live view, once the panel sees the focused password field.
  const fab = page.locator('[name=dx-open]');
  await fab.waitFor({ timeout: 20_000 });
  assert.match(await fab.innerText(), /Dictate password/);
  await shot(page, 'dictate-button-light.png');
  await fab.click();
  const card = page.locator('.dx-card');
  await card.waitFor();
  assert.match(await card.innerText(), /Anyone in the room can hear what you say/);
  assert.match(await card.innerText(), /127\.0\.0\.1/);

  await speak(page, SPOKEN);
  const count = page.locator('[name=dx-count]');
  await until(async () => /^9 characters: 1 capital, 3 small letters, 3 digits, 2 symbols$/.test(await count.innerText()), 'the masked preview');
  assert.equal(await page.locator('.dx-dots').innerText(), '●'.repeat(9));
  assert.ok(!(await card.innerText()).includes(SECRET), 'never shown unasked');
  await shot(page, 'dictate-preview-light.png');

  // Hold to reveal: shown while held, gone when let go.
  const hold = page.locator('[name=dx-hold]');
  const b = (await hold.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await until(async () => (await page.locator('[name=dx-reveal]').innerText()) === SECRET, 'revealed while held');
  await shot(page, 'dictate-reveal-light.png');
  await page.mouse.up();
  await until(async () => (await page.locator('[name=dx-reveal]').isHidden()) && (await page.locator('[name=dx-reveal]').innerText()) === '', 'hidden when let go');

  // "enter" (said) types it.
  await speak(page, 'enter');
  await card.waitFor({ state: 'detached', timeout: 15_000 });
  assert.equal(await fieldValue('pw'), SECRET, 'typed into the page');
  const note = await until(() => (state().inbox ?? []).find((i: any) => i.from === 'secure dictation · main'), 'the inbox note');
  assert.match(note.text, /typed 9 characters into the focused field on 127\.0\.0\.1/);
  assert.ok(!JSON.stringify(state()).includes(SECRET));
  // The page in the panel never held it: not in the DOM, not in localStorage.
  assert.ok(!(await page.content()).includes(SECRET));
  assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage))).includes(SECRET));
});

test('dark: the hand-off banner (the live view\'s) offers it; the dialog in dark', { skip, timeout: 120_000 }, async () => {
  const page = await device(true);
  await page.goto(BASE);
  await page.waitForSelector('#composer, #input, textarea', { timeout: 15_000 });
  await tool('browser_act', { instruction: 'click the User name box' });
  await tool('browser_handoff', { reason: 'type the one-time code from your phone' });
  const view = (await (await page.waitForSelector('iframe[src*="/tools/web-browser/app/"]', { timeout: 15_000 })).contentFrame())!;
  const banner = view.locator('#handoff');
  await banner.waitFor({ timeout: 10_000 });
  await shot(page, 'dictate-handoff-banner-dark.png');
  await banner.locator('#hdict').click();
  const card = page.locator('.dx-card');
  await card.waitFor();
  await speak(page, 'alpha bravo seven');
  await until(async () => /^3 characters: 2 small letters, 1 digit$/.test(await page.locator('[name=dx-count]').innerText()), 'the preview');
  await shot(page, 'dictate-preview-dark.png');
  await page.locator('[name=dx-enter]').click();
  await card.waitFor({ state: 'detached', timeout: 15_000 });
  assert.equal(await fieldValue('user'), 'ab7');
  // With a hand-off waiting, the session that asked hears it (here the master).
  await until(() => (state().inbox ?? []).some((i: any) => i.from === 'secure dictation · main' && /typed 3 characters/.test(i.text)), 'the inbox note');
});
