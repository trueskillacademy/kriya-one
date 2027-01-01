import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { chooseClassic } from './welcome.ts';
import { ownHome } from './ownhome.ts';

// Desktop control (Beta), the whole way: a real Kriya One server (native), the assistant's token calling desktop_link,
// a stand-in for agent-desktop, and the panel: the bar "Kriya is using the computer" comes with the first action, its
// Stop (by keyboard) ends a step that is running, and the next one is refused. Light, dark and phone width pictures to
// $SCREENSHOT_DIR when set.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium', '/usr/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = !CHROME ? 'needs Chromium (CHROMIUM_PATH)' : process.platform !== 'linux' ? 'the stand-ins are for Linux' : false;
const ROOT = tmpDir('kriya-desktopstop-');
const HOME = path.join(ROOT, 'agent');
const STATE = path.join(HOME, '.one', 'desktop-control');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-desktopstop-${PORT}`;
const TOKEN = 'desktopstop-master-token';
const SHOTS = process.env.SCREENSHOT_DIR ?? '';
let server: ChildProcess;
let browser: Browser;
let cookie = '';
let panel = '';
let out = '';

const api = async (p: string, body: unknown, headers: Record<string, string> = { cookie, 'x-upa-panel': panel }) => {
  const r = await fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: r.status, set: r.headers.get('set-cookie'), body: (await r.json().catch(() => null)) as any };
};
const step = async (op: string, args = {}) => (await api('/api/agent/desktop_link', { action: 'call', machine: 'local', op, args }, { authorization: `Bearer ${TOKEN}` })).body;

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }), { mode: 0o600 }); // private: the server replaces the tokens of a file others can read
  fs.mkdirSync(path.join(HOME, '.one', 'hosts'), { recursive: true });
  fs.writeFileSync(path.join(HOME, '.one', 'hosts', 'desktop-beta.json'), JSON.stringify({ flags: { local: { 'desktop.beta': true, updatedAt: '' } } }));
  // The lock screen's answer: unlocked.
  fs.mkdirSync(path.join(ROOT, 'bin'));
  fs.writeFileSync(path.join(ROOT, 'bin', 'gdbus'), '#!/bin/sh\necho "(false,)"\n', { mode: 0o755 });
  chooseClassic(HOME);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(UPA_|LP_|XDG_SESSION_ID$|KRIYA_DATA$)/.test(k)));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...env, PATH: `${path.join(ROOT, 'bin')}:${process.env.PATH}`, KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', KRIYA_AGENT_DESKTOP_BIN: path.join(REPO, 'tools/desktop/test/fake-agent-desktop.mjs'), KRIYA_HOST_HOME: path.join(ROOT, 'host'), KRIYA_LAUNCH_AGENTS_DIR: path.join(ROOT, 'la'), KRIYA_HOST_DIST: path.join(ROOT, 'dist'), UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_SHARED_DIR: path.join(ROOT, 'shared') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => (out += d) && String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const html = await new Promise<string>((resolve, reject) => http.get(`${BASE}/setup`, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' } }, (res) => {
    let t = '';
    res.on('data', (c) => (t += c)).on('end', () => resolve(t));
  }).on('error', reject));
  panel = html.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await api('/api/one/setup/password', { code: out.match(/setup code: ([A-Z0-9-]+)/)?.[1] ?? '', password: 'desktop stop test pass' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  cookie = r.set!.split(';')[0]!;
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);
  browser = await (await import('playwright-core')).chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close().catch(() => {});
  if (server && server.exitCode === null) await new Promise<void>((r) => (server.once('exit', () => r()), server.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

async function open(o: { phone?: boolean; dark?: boolean }): Promise<Page> {
  const ctx: BrowserContext = await browser.newContext({ viewport: o.phone ? { width: 390, height: 844 } : { width: 1280, height: 800 }, colorScheme: o.dark ? 'dark' : 'light' });
  await ctx.addCookies([{ name: cookie.slice(0, cookie.indexOf('=')), value: cookie.slice(cookie.indexOf('=') + 1), url: BASE }]);
  const page = await ctx.newPage();
  await page.goto(BASE);
  await page.waitForSelector('body:not(.booting)', { timeout: 15_000 });
  await page.waitForTimeout(500);
  if (o.dark) await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'));
  return page;
}

test('the bar while Kriya uses the computer; Stop ends the running step and refuses the next', { skip, timeout: 90_000 }, async () => {
  const [desk, dark, phone] = [await open({}), await open({ dark: true }), await open({ phone: true })];
  const pages = { desktop: desk, dark, phone };
  const read = await step('read');
  assert.equal(read.ok, true, JSON.stringify(read));
  assert.equal(await desk.locator('#desktop-stop').count(), 0, 'only looking: no bar');
  const id = read.nodes.find((n: any) => n.name === 'Title').n;
  const f = path.join(STATE, 'fake.json');
  fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), hang: 'type' }));
  const typing = step('type', { id, text: 'hello' });
  for (const [name, p] of Object.entries(pages)) {
    const bar = p.locator('#desktop-stop');
    await bar.waitFor({ timeout: 10_000 });
    assert.match(await bar.innerText(), /Kriya is using the computer\s*Stop/);
    const box = (await bar.boundingBox())!;
    assert.ok(box.x >= 0 && box.x + box.width <= p.viewportSize()!.width, `${name}: inside the page`);
    assert.ok((await bar.locator('button').boundingBox())!.height >= 36);
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `desktop-stop-${name}.png`) });
  }
  const stop = desk.getByRole('button', { name: 'Stop Kriya using this computer' });
  await stop.focus();
  const t0 = Date.now();
  await desk.keyboard.press('Enter');
  const r = await typing;
  assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0} ms`);
  assert.equal(r.code, 'user_control');
  await desk.getByText('Stopped. Kriya does nothing more there until you ask.').waitFor({ timeout: 5000 });
  if (SHOTS) await desk.screenshot({ path: path.join(SHOTS, 'desktop-stop-stopped.png') });
  await phone.locator('#desktop-stop').waitFor({ state: 'hidden', timeout: 5000 });
  assert.equal((await step('key', { keys: 'a' })).code, 'user_control');
  // A page without the panel's token (a canvas page the assistant made) can't lift the Stop by writing; the user can.
  const before = panel;
  panel = '';
  assert.equal((await api('/api/chat', { text: 'go on' })).status, 200);
  assert.equal((await step('read')).code, 'user_control');
  panel = before;
  await desk.locator('textarea:visible').first().fill('Go on, please');
  await desk.keyboard.press('Enter');
  for (let i = 0; i < 40 && (await step('read')).code === 'user_control'; i++) await new Promise((ok) => setTimeout(ok, 100));
  assert.equal((await step('read')).ok, true);
  // the assistant's own token can't press Stop's opposite, nor turn the switch
  assert.ok((await api('/api/one/desktop-beta', { on: true }, { authorization: `Bearer ${TOKEN}` })).status >= 400);
});
