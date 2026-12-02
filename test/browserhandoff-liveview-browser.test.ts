import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, Frame, Page } from 'playwright-core';
import { agentPorts, freePort, killPidFile, panelLive, tmpDir, toasts, watchPanel } from './harness.ts';

// The live view after a hand-off (0.4.10 W1, W3): a real agent server with the web-browser tool, its MCP server driven
// as the master would, its own headless Chromium, and the panel in Playwright.
//   W1: hand-off on session main → the user takes control and acts → hands back → the agent moves on to ANOTHER site
//       (cross-site: a new renderer) → the live view shows the new page, control was released, and a click from the
//       live view reaches the new page (it froze on the old page, and Input.dispatchMouseEvent timed out).
//   W3: while the panel is visible, one hand-off shows ONE banner (the live view's: what to do, Take control, Dictate
//       secret, Done / hand back), ONE chat line (updated in place by reminders and the hand-back), no toast, no
//       floating card, no updates pill and no system notification. Screenshots (light, dark) to $SCREENSHOT_DIR.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-bhlv-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'bh-lv-test-token';
const SHOTS = process.env.SCREENSHOT_DIR ?? '';

// Site A (127.0.0.1): the sign-in that needs a human. Site B (localhost: another site, so another renderer): solid
// green until its button is clicked.
const siteA = http.createServer((req, res) => {
  if (req.url === '/login') return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><title>Log in · Example</title>
<style>body{margin:0;font:18px system-ui;background:#fff;color:#111;padding:40px}</style><label>Password <input id="pw" type="password"></label>`);
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><title>Sign in · Example</title>
<style>body{margin:0;font:18px system-ui;background:#fff;color:#111} #robot{position:absolute;left:40px;top:40px;width:260px;height:70px;font-size:18px}</style>
<button id="robot" onclick="this.textContent='☑ I am not a robot'">☐ I am not a robot</button>`);
});
const siteB = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><title>Shop · Other</title>
<style>html,body{margin:0;height:100%;background:#00c000;font:18px system-ui} #buy{position:absolute;left:400px;top:300px;width:300px;height:120px;font-size:22px}</style>
<button id="buy" onclick="this.textContent='Bought it';document.body.style.background='#0000c0'">Buy</button>`);
});

let server: ChildProcess;
let browser: Browser;
let mcp: any;
let urlA = '';
let urlB = '';

const tool = async (name: string, args: Record<string, unknown> = {}) => String((await mcp.callTool({ name, arguments: args })).content?.[0]?.text ?? '');
const json = async (p: string) => (await (await fetch(`${BASE}${p}`)).json()) as any;
const chat = () => fs.readFileSync(path.join(HOME, 'state', 'chat.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
async function until<T>(f: () => Promise<T> | T, what: string, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await Promise.resolve().then(f).catch(() => null as T);
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 150));
  }
}
// Every system notification the panel shows (as if the user allowed them).
const NOTES = `window.__notes = []; window.Notification = class { constructor(t, o) { window.__notes.push({ title: t, body: o && o.body }); } close() {} static permission = 'granted'; static requestPermission() { return Promise.resolve('granted'); } };`;
async function panel(dark = false) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: dark ? 'dark' : 'light' });
  await ctx.addInitScript(NOTES);
  await watchPanel(ctx);
  const page = await ctx.newPage();
  await page.goto(BASE);
  await page.waitForSelector('#composer, #input, textarea', { timeout: 15_000 });
  await panelLive(page);
  return page;
}
async function liveView(page: Page): Promise<Frame> {
  const el = await page.waitForSelector('iframe[src*="/tools/web-browser/app/"]', { timeout: 15_000 });
  const f = (await el.contentFrame())!;
  await until(() => f.evaluate(() => (document.getElementById('img') as HTMLImageElement).naturalWidth > 0), 'the live view streams');
  return f;
}
// The colour at a point of the live view's current frame (x, y in 0..1 of the page).
const pixel = (f: Frame, x: number, y: number) => f.evaluate(([x, y]) => {
  const i = document.getElementById('img') as HTMLImageElement;
  const c = document.createElement('canvas');
  c.width = i.naturalWidth;
  c.height = i.naturalHeight;
  const g = c.getContext('2d')!;
  g.drawImage(i, 0, 0);
  return [...g.getImageData(Math.round(x * c.width), Math.round(y * c.height), 1, 1).data.slice(0, 3)];
}, [x, y] as const);
const green = ([r, g, b]: number[]) => g! > 150 && r! < 80 && b! < 80;
const blue = ([r, g, b]: number[]) => b! > 150 && r! < 80 && g! < 80;
// The live view's connection to its tab stops answering (WEB_BROWSER_FAULTS=1: tests only): frames stop, input waits.
// (Retried while the view is between two connections, e.g. right after a hand-back.)
const wedge = (f: Frame) => until(() => f.evaluate(() => fetch('api/_fault?session=main', { method: 'POST', body: '{"kind":"wedge"}' }).then((r) => r.status === 200)), 'the fault hook', 5000);
const shot = async (page: Page, name: string) => SHOTS && page.screenshot({ path: path.join(SHOTS, name) });

before(async () => {
  if (skip) return;
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  await new Promise<void>((r) => siteA.listen(0, '127.0.0.1', r));
  await new Promise<void>((r) => siteB.listen(0, '127.0.0.1', r));
  urlA = `http://127.0.0.1:${(siteA.address() as AddressInfo).port}/signin`;
  urlB = `http://localhost:${(siteB.address() as AddressInfo).port}/shop`;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  const env = { ...process.env, UPA_HOME: HOME, CHROMIUM_PATH: CHROME!, UPA_NODE_MODULES: path.join(REPO, 'node_modules') };
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...env, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-bhlvtest-${PORT}`, UPA_TOOLS: 'web-browser', WEB_BROWSER_FAULTS: '1', UPA_TOOL_ENV: 'WEB_BROWSER_FAULTS' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  mcp = new Client({ name: 'bh-lv', version: '1' });
  await mcp.connect(new StdioClientTransport({ command: 'node', args: [path.join(REPO, 'tools', 'web-browser', 'mcp.mjs')], env: { ...(env as Record<string, string>), UPA_API: BASE, UPA_TOKEN: TOKEN }, stderr: 'inherit' }));
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await mcp?.close().catch(() => {});
  await browser?.close();
  server?.kill();
  siteA.close();
  siteB.close();
  const toolState = path.join(HOME, 'tool-data', 'web-browser');
  for (const f of ['engine.json', 'guard.pid']) killPidFile(path.join(toolState, f));
  spawnSync('tmux', ['-L', `upa-bhlvtest-${PORT}`, 'kill-server']);
});

test('W1: hand-off → hand back → the agent goes to another site → the live view shows it and a click works', { skip, timeout: 120_000 }, async () => {
  const desk = await panel();
  assert.match(await tool('browser_open', { url: urlA }), /Sign in · Example/);
  const said = await tool('browser_handoff', { reason: 'tick the box on the sign-in page' });
  const id = said.match(/hand-off (bh[a-z0-9]{6})/)![1]!;
  const f = await liveView(desk);

  // The user takes control in the live view and ticks the box; then a press that is released off the image (a drag
  // onto the banner), and the view's connection to the tab wedges (no frames, input never answered: what the
  // founder saw).
  await f.locator('#htake').click();
  await f.waitForSelector('#stage.ctl');
  const img = f.locator('#img');
  let box = (await img.boundingBox())!;
  await img.click({ position: { x: (170 / 1280) * box.width, y: (75 / 800) * box.height } });
  await until(async () => /☑ I am not a robot/.test(await tool('browser_read', {})), 'the tick reached site A');
  box = (await img.boundingBox())!;
  await desk.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await desk.mouse.down();
  await desk.mouse.move(box.x + box.width / 2, box.y - 30, { steps: 5 });
  await desk.mouse.up();
  await wedge(f);

  // Hand back: control is released for the session itself (the backend, and so the agent's note), not only here.
  await f.locator('#hdone').click();
  await until(async () => (await json(`/api/browser-handoffs/${id}`)).status === 'done', 'handed back');
  const status = await until(async () => { const s = await f.evaluate(() => fetch('api/status?session=main').then((r) => r.json())); return s.control === false ? s : null; }, 'control released in the backend', 5000);
  assert.equal(status.control, false);
  assert.deepEqual(status.held ?? [], [], 'no mouse button left pressed in the page');

  // The view wedges again, and the agent carries on on another site (cross-site: another renderer).
  await wedge(f);
  const opened = await tool('browser_open', { url: urlB });
  assert.match(opened, /Shop · Other/);
  assert.doesNotMatch(opened, /the user has taken control/, 'the agent is not told the user still has control');
  await until(async () => (await f.locator('#url').inputValue()).includes('localhost'), 'the live view shows the new URL', 10_000);
  await until(async () => green(await pixel(f, 0.1, 0.9)), 'the live view shows the new page (green), not the old one', 10_000);

  // Wedged once more: the user takes control and clicks the new page's button; the input recovers and the click lands.
  await wedge(f);
  await f.locator('#ctl').click();
  await f.waitForSelector('#stage.ctl');
  box = (await img.boundingBox())!;
  const t0 = Date.now();
  await img.click({ position: { x: (550 / 1280) * box.width, y: (360 / 800) * box.height } });
  await until(async () => /Bought it/.test(await tool('browser_read', {})), 'the click reached site B', 15_000);
  assert.ok(Date.now() - t0 < 10_000, `the click went through promptly (${Date.now() - t0} ms)`);
  await until(async () => blue(await pixel(f, 0.1, 0.9)), 'the live view follows the click (blue)', 10_000);
  await f.locator('#ctl').click(); // control back for the next test
  await desk.context().close();
});

for (const dark of [false, true]) {
  test(`W3: one banner in the live view + one chat line, no toasts or notifications while the panel is visible (${dark ? 'dark' : 'light'})`, { skip, timeout: 90_000 }, async () => {
    const desk = await panel(dark);
    assert.match(await tool('browser_open', { url: urlA.replace('/signin', '/login') }), /Log in · Example/);
    assert.match(await tool('browser_act', { instruction: 'click the Password box' }), /click/i);
    const before = chat().length;
    const said = await tool('browser_handoff', { reason: 'sign in, then hand back', remind_min: 0.03 }); // ~2 s
    const id = said.match(/hand-off (bh[a-z0-9]{6})/)![1]!;
    const f = await liveView(desk);

    // ONE banner: the live view's, with what to do and the three actions (each once).
    const bar = f.locator('#handoff');
    await bar.waitFor();
    assert.match(await bar.innerText(), /sign in, then hand back/);
    for (const name of ['Take control', 'Dictate secret', 'Done, hand back']) assert.equal(await f.getByRole('button', { name }).count(), 1, `one "${name}" in the live view`);
    assert.equal(await f.locator('#ctl').isVisible(), false, 'the header has no second Take control during a hand-off');
    // Nothing for it in the panel around the live view: no floating card, no updates pill, no toast.
    assert.equal(await desk.locator('#bh-banner').count(), 0, 'no floating hand-off card');
    for (const name of ['Done, hand back', 'Open live view', 'Take control', 'Dictate']) assert.equal(await desk.getByRole('button', { name }).count(), 0, `no "${name}" outside the live view`);

    // "Dictate secret" in the banner opens the panel's secure dictation for this session.
    await f.getByRole('button', { name: 'Dictate secret' }).click();
    await desk.locator('#dx-title').waitFor({ timeout: 10_000 }).catch(async (e) => { throw new Error(`no dictation dialog; toasts: ${JSON.stringify(await toasts(desk))}; frames: ${JSON.stringify(await desk.evaluate(() => [...document.querySelectorAll('iframe')].map((f) => f.getAttribute('src'))))}`, { cause: e }); });
    await desk.locator('[name=dx-cancel]').click();
    await desk.locator('#dx-title').waitFor({ state: 'detached', timeout: 5000 });

    // A reminder updates the banner (and the one chat line); it stacks nothing.
    await until(async () => /Reminder|Still waiting/i.test(await bar.innerText()), 'the reminder shows in the banner', 10_000);
    await new Promise((r) => setTimeout(r, 3500)); // the panel's dictation check runs every few seconds
    assert.equal(await desk.getByRole('button', { name: /Dictate/ }).count(), 0, 'no second Dictate button over the live view');
    await shot(desk, `handoff-${dark ? 'dark' : 'light'}.png`);
    assert.deepEqual(await toasts(desk), [], 'no toast');
    assert.deepEqual(await desk.evaluate(() => (window as any).__notes), [], 'no system notification while the panel is visible');
    assert.equal(await desk.locator('#updates-pill').isVisible(), false, 'no updates pill for it');
    const lines = () => chat().slice(before).filter((m: any) => m.meta?.kind === 'browser-handoff');
    assert.equal(new Set(lines().map((m: any) => m.id)).size, 1, 'one chat line (updated in place)');
    const shown = desk.locator(`.msg.event.browser-handoff[data-id="${lines()[0].id}"]`);
    assert.equal(await shown.count(), 1, 'one chat line in the panel');
    assert.equal(await desk.locator('.msg.event.browser-handoff.waiting').count(), 1, 'the only waiting line');
    assert.match(await shown.innerText(), /sign in, then hand back/);

    // Hand back from the banner: the same chat line says so; the banner goes.
    await f.locator('#hdone').click();
    await bar.waitFor({ state: 'hidden' });
    await until(async () => /handed back/i.test(await shown.innerText()), 'the chat line says it was handed back');
    assert.equal(await shown.count(), 1);
    assert.equal(await desk.locator('.msg.event.browser-handoff.waiting').count(), 0);
    assert.equal(new Set(lines().map((m: any) => m.id)).size, 1, 'still one chat line');
    assert.equal((await json(`/api/browser-handoffs/${id}`)).status, 'done');
    assert.deepEqual(await toasts(desk), [], 'no toast on hand-back either');
    await desk.context().close();
  });
}

test('W3: with the panel hidden, a hand-off shows one system notification (and one per reminder, replacing it)', { skip, timeout: 60_000 }, async () => {
  await tool('browser_handoff', { cancel: true }); // none left waiting from before
  const desk = await panel();
  await desk.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const said = await tool('browser_handoff', { reason: 'approve the sign-in on your phone', session: 'main' });
  await until(async () => (await desk.evaluate(() => (window as any).__notes.length)) === 1, 'a notification while hidden');
  assert.deepEqual(await desk.evaluate(() => (window as any).__notes), [{ title: 'The browser needs you', body: 'approve the sign-in on your phone (session main)' }]);
  assert.match(await tool('browser_handoff', { cancel: true }), /cancelled/);
  assert.match(said, /hand-off/);
  await desk.context().close();
});
