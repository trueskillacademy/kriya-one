import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { agentPorts, freePort, killPidFile, tmpDir } from './harness.ts';

// The browser hand-off end to end (docs/BROWSER-HANDOFF.md): a real agent server with the web-browser tool, its MCP
// server driven as the master would, its own headless Chromium, and two devices in Playwright (a desktop panel and a
// phone). browser_handoff → the desktop panel's live view shows the one banner (no system notification while the
// panel is in view: 0.4.10 W3), the phone's update carries the link → the link on the phone opens the session's live view in take-control mode → the user ticks the check in
// the page through the live view → "Done, hand back" → "[browser handoff done · main]" in the master's inbox, the
// banner and the phone's notification gone, and the page shows what the user did. Screenshots (light, dark, phone) to
// $SCREENSHOT_DIR when set.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-bh-e2e-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'bh-e2e-test-token';
const SHOTS = process.env.SCREENSHOT_DIR ?? '';
const REASON = 'tick “I am not a robot” on the sign-in page';

// The page that needs a human: a big check box; ticking it says so.
const captcha = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><title>Sign in · Example</title>
<style>body{margin:0;font:18px system-ui;background:#fff;color:#111} #robot{position:absolute;left:40px;top:40px;width:260px;height:70px;border:2px solid #888;border-radius:8px;background:#f4f4f4;font-size:18px;cursor:pointer} #out{position:absolute;left:40px;top:140px}</style>
<button id="robot" onclick="this.textContent='☑ I am not a robot';document.getElementById('out').textContent='Verified: you are human'">☐ I am not a robot</button><p id="out">Please confirm you are human</p>`);
});

let server: ChildProcess;
let browser: Browser;
let mcp: any;
let captchaUrl = '';
const contexts: BrowserContext[] = [];

const tool = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await mcp.callTool({ name, arguments: args });
  return String(r.content?.[0]?.text ?? '');
};
const json = async (p: string) => (await (await fetch(`${BASE}${p}`)).json()) as any;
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

// Every page: a Notification that records what the panel shows (as if the user allowed notifications).
const NOTES = `window.__notes = []; window.Notification = class { constructor(t, o) { window.__notes.push({ title: t, body: o && o.body }); } close() {} static permission = 'granted'; static requestPermission() { return Promise.resolve('granted'); } };`;
async function device(opts: { phone?: boolean; dark?: boolean }) {
  const ctx = await browser.newContext(opts.phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: opts.dark ? 'dark' : 'light' } : { viewport: { width: 1280, height: 800 }, colorScheme: opts.dark ? 'dark' : 'light' });
  await ctx.addInitScript(NOTES);
  contexts.push(ctx);
  return ctx.newPage();
}
const shot = async (page: Page, name: string) => SHOTS && page.screenshot({ path: path.join(SHOTS, name) });

before(async () => {
  if (skip) return;
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  await new Promise<void>((r) => captcha.listen(0, '127.0.0.1', r));
  captchaUrl = `http://127.0.0.1:${(captcha.address() as AddressInfo).port}/signin`;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  const env = { ...process.env, UPA_HOME: HOME, CHROMIUM_PATH: CHROME!, UPA_NODE_MODULES: path.join(REPO, 'node_modules') };
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...env, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-bhtest-${PORT}`, UPA_TOOLS: 'web-browser' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  // The web-browser tool's MCP server, as Claude Code runs it for the master.
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  mcp = new Client({ name: 'bh-e2e', version: '1' });
  await mcp.connect(new StdioClientTransport({ command: 'node', args: [path.join(REPO, 'tools', 'web-browser', 'mcp.mjs')], env: { ...(env as Record<string, string>), UPA_API: BASE, UPA_TOKEN: TOKEN }, stderr: 'inherit' }));
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await mcp?.close().catch(() => {});
  for (const c of contexts) await c.close().catch(() => {});
  await browser?.close();
  server?.kill();
  captcha.close();
  // The tool's Chromium and its guard (they outlive the MCP server on purpose), and the server's tmux.
  const toolState = path.join(HOME, 'tool-data', 'web-browser');
  for (const f of ['engine.json', 'guard.pid']) killPidFile(path.join(toolState, f));
  spawnSync('tmux', ['-L', `upa-bhtest-${PORT}`, 'kill-server']);
});

test('notify → open the live view on the phone in take-control mode → the user acts → hand back → inbox item', { skip, timeout: 120_000 }, async () => {
  // The desktop panel is open (light).
  const desk = await device({});
  await desk.goto(BASE);
  await desk.waitForSelector('#composer, #input, textarea', { timeout: 15_000 });

  // The master's browser hits a CAPTCHA and hands over.
  assert.match(await tool('browser_open', { url: captchaUrl }), /opened → .*Sign in · Example/);
  const said = await tool('browser_handoff', { reason: REASON });
  assert.match(said, /^handed over to the user \(hand-off (bh[a-z0-9]{6})\)/);
  const id = said.match(/hand-off (bh[a-z0-9]{6})/)![1]!;

  // 1. Notified: the desktop panel's live view shows the banner (the panel is in view: no system notification), the
  // phone's update has the link, the chat has its line.
  const deskView = (await (await desk.waitForSelector('iframe[src*="/tools/web-browser/app/"]', { timeout: 15_000 })).contentFrame())!;
  const banner = deskView.locator('#handoff');
  await banner.waitFor({ timeout: 10_000 });
  assert.match(await banner.innerText(), /The assistant needs you/);
  assert.match(await banner.innerText(), /tick “I am not a robot” on the sign-in page/);
  assert.equal(await desk.locator('#bh-banner').count(), 0, 'no second banner in the panel');
  const notes = await desk.evaluate(() => (window as any).__notes);
  assert.deepEqual(notes, [], 'no system notification while the panel is in view');
  const upd = (await json('/api/voice/updates')).updates.find((u: any) => u.kind === 'handoff');
  assert.deepEqual(upd.handoff, { id, session: 'main', reason: REASON, link: `/?handoff=${id}`, agent: null });
  assert.equal(upd.text, `I need you in the browser: ${REASON}`);
  await shot(desk, 'handoff-banner-desktop-light.png');

  // 2. The phone opens the link: the canvas tab, the session's live view, take-control mode.
  const phone = await device({ phone: true });
  await phone.goto(`${BASE}${upd.handoff.link}`);
  await until(() => phone.evaluate(() => document.body.dataset.mtab === 'canvas'), 'the phone shows the canvas');
  const frameEl = await phone.waitForSelector('iframe[src*="/tools/web-browser/app/"]', { timeout: 15_000 });
  const frame = (await frameEl.contentFrame())!;
  await frame.waitForSelector('#stage.ctl', { timeout: 15_000 });
  assert.equal(await frame.locator('#htake').innerText(), 'Stop control', 'the bar\'s button gives control back');
  assert.equal(await frame.locator('#handoff').isVisible(), true, 'the hand-off bar in the live view');
  assert.match(await frame.locator('#hreason').innerText(), /I am not a robot/);
  assert.equal(phone.url(), `${BASE}/`, 'the link is consumed (a reload does not take control again)');
  await until(() => frame.evaluate(() => { const i = document.getElementById('img') as HTMLImageElement; return i.naturalWidth > 0; }), 'the live view streams');
  await shot(phone, 'handoff-liveview-phone-light.png');

  // 3. The user ticks the box through the live view (the click goes to the agent's Chromium).
  const img = frame.locator('#img');
  const box = (await img.boundingBox())!;
  await img.click({ position: { x: (170 / 1280) * box.width, y: (75 / 800) * box.height } });
  const read = await until(async () => { const t = await tool('browser_read', {}); return /Verified: you are human/.test(t) ? t : ''; }, 'the click reached the page');
  assert.match(read, /Verified: you are human/);

  // 4. Done, hand back.
  await frame.locator('#hdone').click();
  await frame.waitForSelector('#handoff', { state: 'hidden' });
  assert.equal(await frame.locator('#stage.ctl').count(), 0, 'control is handed back too');
  const item = await until(() => (state().inbox ?? []).find((i: any) => i.from === 'browser handoff done · main'), 'the inbox item');
  assert.match(item.text, /^The user handed the browser back after: tick “I am not a robot” on the sign-in page\. The page is now 127\.0\.0\.1\. Carry on with the task\.$/);
  assert.equal((await json(`/api/browser-handoffs/${id}`)).status, 'done');
  await banner.waitFor({ state: 'hidden', timeout: 10_000 });
  assert.equal((await json('/api/voice/updates')).updates.filter((u: any) => u.kind === 'handoff').length, 0, 'the phone notification is cleared');
  assert.ok(fs.readFileSync(path.join(HOME, 'state', 'chat.jsonl'), 'utf8').includes('Browser handed back (main)'));
});

test('dark theme, phone banner, and a reminder re-notifies; the agent can withdraw it', { skip, timeout: 60_000 }, async () => {
  const dark = await device({ dark: true });
  await dark.goto(BASE);
  const phoneDark = await device({ phone: true, dark: true });
  await phoneDark.goto(BASE);
  await dark.waitForSelector('#composer, #input, textarea', { timeout: 15_000 });
  const said = await tool('browser_handoff', { reason: 'approve the sign-in on your phone', remind_min: 0.02 }); // 1.2 s
  const id = said.match(/hand-off (bh[a-z0-9]{6})/)![1]!;
  // The live view's bar in dark; the phone (chat tab) has the one chat line, with a link to the live view.
  const frame = (await (await dark.waitForSelector('iframe[src*="/tools/web-browser/app/"]')).contentFrame())!;
  await frame.locator('#handoff').waitFor();
  await phoneDark.locator('.msg.event.browser-handoff.waiting').waitFor();
  await shot(dark, 'handoff-liveview-desktop-dark.png');
  await shot(phoneDark, 'handoff-chatline-phone-dark.png');
  // A reminder updates the bar (no notification while the panel is in view).
  await until(async () => /Reminder/.test(await frame.locator('#htitle').innerText()), 'the reminder in the bar');
  assert.deepEqual(await dark.evaluate(() => (window as any).__notes), []);
  assert.match(await tool('browser_handoff', { cancel: true }), /cancelled/);
  await frame.locator('#handoff').waitFor({ state: 'hidden' });
  await until(async () => /withdrawn/.test(await phoneDark.locator('.msg.event.browser-handoff').last().innerText()), 'the chat line says it was withdrawn');
  assert.equal((await json(`/api/browser-handoffs/${id}`)).status, 'cancelled');
  assert.equal((state().inbox ?? []).filter((i: any) => i.from.startsWith('browser handoff') && i.text.includes('approve the sign-in')).length, 0, 'no inbox item for a withdrawn one');
});
