import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { AGENT_DESKTOP_VERSION, agentDesktopAsset } from '../tools/desktop/lib/agent-desktop-bin.mjs';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// End-to-end Settings → Devices → Machines → Companion (Beta), with the set-up of working in the user's apps (NAT-DESKCTL1)
// browser + HTTP auth test. Verifies:
// - desktop.beta is OFF by default; assistant/worker sessions (Bearer token or missing panel token) get 403
// - Beta label, what it can do, what it will never do, OS setup steps (macOS/Windows/Linux)
// - Check again always shows a visible result
// - Wrong-hash download is refused, shows Download failed + Retry download, keeps switch OFF
// - Already-installed binary turns ON cleanly, runs --version & permissions, shows Ready / Needs permission
// - Captures light & dark screenshots when KRIYA_DESKTOP_BETA_SHOTS is set

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const ROOT = tmpDir('kriya-desktop-beta-');
const HOME = path.join(ROOT, 'agent');
const AD_DIR = path.join(ROOT, 'kriya-data', 'tools', 'agent-desktop', AGENT_DESKTOP_VERSION);
const PORT = await freePort(3);
const MOCK_PORT = PORT + 2;
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-desktop-beta-${PORT}`;
const PASSWORD = 'kriya desktop beta test pass';
const MASTER = 'desktop-beta-master-token';

let server: ChildProcess;
let mockServer: http.Server;
let mockMode: 'bad-hash' | 'http-500' = 'bad-hash';
let out = '';
let browser: Browser;
let page: Page;
let cookie = '';
let panelToken = '';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 15_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v as NonNullable<T>;
    } catch (e) {
      last = e;
    }
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${(last as Error).message}` : ''}\n--- server ---\n${out.slice(-2000)}`);
}

const api = async (p: string, body?: unknown, extraHeaders: Record<string, string> = {}) => {
  const headers: Record<string, string> = { cookie, 'x-upa-panel': panelToken, 'content-type': 'application/json', ...extraHeaders };
  const r = await fetch(BASE + p, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, set: r.headers.get('set-cookie'), body: (await r.json().catch(() => null)) as any };
};

function installStubBinary(a11yState: 'granted' | 'denied') {
  const asset = agentDesktopAsset(process.platform, process.arch);
  assert.ok(asset, `expected supported platform ${process.platform}/${process.arch}`);
  fs.mkdirSync(AD_DIR, { recursive: true });
  const exe = path.join(AD_DIR, asset.exe);
  const suggestion = a11yState === 'denied' ? 'Run `agent-desktop permissions --guide` and allow Terminal, iTerm, or Codex.' : '';
  const permJson = JSON.stringify({
    version: '2.7',
    ok: true,
    command: 'permissions',
    data: {
      accessibility: { state: a11yState, ...(suggestion ? { suggestion } : {}) },
      automation: { state: 'not_required' },
      screen_recording: { state: a11yState },
    },
  });
  fs.writeFileSync(
    exe,
    `#!/usr/bin/env sh\nif [ "$1" = "--version" ]; then echo "agent-desktop ${AGENT_DESKTOP_VERSION}"; exit 0; fi\nif [ "$1" = "permissions" ]; then echo '${permJson}'; exit 0; fi\necho "{}"\n`,
    { mode: 0o755 },
  );
  fs.chmodSync(exe, 0o755);
  fs.writeFileSync(
    path.join(AD_DIR, 'install.json'),
    JSON.stringify({ version: AGENT_DESKTOP_VERSION, platform: process.platform, arch: process.arch, archive: asset.name, sha256: asset.sha256, installedAt: new Date().toISOString() }, null, 2) + '\n',
  );
}

async function setTheme(mode: 'light' | 'dark') {
  await page.evaluate((m) => {
    document.documentElement.dataset.theme = m;
    const w = window as unknown as { TSKit?: { setTheme?: (t: string) => void } };
    if (w.TSKit?.setTheme) w.TSKit.setTheme(m);
  }, mode);
  await sleep(100);
}

async function snap(name: string) {
  const dir = process.env.KRIYA_DESKTOP_BETA_SHOTS;
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  // Dismiss transient floating toasts so card screenshots are unobstructed.
  await page.evaluate(() => {
    for (const b of document.querySelectorAll('.k-toast button')) (b as HTMLButtonElement).click();
  });
  const card = page.locator('[data-companion-beta]');
  await card.scrollIntoViewIfNeeded();
  await setTheme('light');
  await card.screenshot({ path: path.join(dir, `${name}-light.png`) });
  await setTheme('dark');
  await card.screenshot({ path: path.join(dir, `${name}-dark.png`) });
  await setTheme('light');
}

before(async () => {
  if (skip) return;
  mockServer = http.createServer((_req, res) => {
    if (mockMode === 'http-500') {
      res.writeHead(500);
      res.end('server error');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/gzip' });
    res.end(Buffer.from('not-the-real-archive-wrong-sha256'));
  });
  await new Promise<void>((resolve) => mockServer.listen(MOCK_PORT, '127.0.0.1', () => resolve()));

  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(
    path.join(HOME, 'state', 'state.json'),
    JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER, configHash: null, turn: null } } }),
  );
  const env: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && !k.startsWith('LP_') && k !== 'KRIYA_DATA'),
  );
  Object.assign(env, {
    KRIYA_MODE: 'one',
    KRIYA_RUNTIME: 'native',
    UPA_HOME: HOME, ...ownHome(HOME),
    UPA_PORT: String(PORT),
    UPA_CANVAS_PORT: String(PORT + 1),
    UPA_NO_AGENTS: '1',
    UPA_TOOLS: 'none',
    UPA_TMUX_SOCKET: SOCKET,
    UPA_ASR_URL: 'http://127.0.0.1:1',
    UPA_TTS_URL: 'http://127.0.0.1:1',
    UPA_SHARED_DIR: path.join(ROOT, 'shared'),
    KRIYA_HOST_DIST: path.join(ROOT, 'dist'),
    KRIYA_AGENT_DESKTOP_DIR: AD_DIR,
    KRIYA_AGENT_DESKTOP_RELEASE_URL: `http://127.0.0.1:${MOCK_PORT}`,
  });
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
    }).on('error', reject),
  );
  panelToken = html.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await api('/api/one/setup/password', { code, password: PASSWORD });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  cookie = r.set!.split(';')[0]!;
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);

  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const [name, value] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
  await ctx.addCookies([{ name, value, url: BASE }]);
  page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
});

after(async () => {
  await browser?.close().catch(() => {});
  if (server && server.exitCode === null) await new Promise<void>((r) => (server.once('exit', () => r()), server.kill()));
  if (mockServer) await new Promise<void>((r) => mockServer.close(() => r()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

describe('Settings → Devices → Machines → Companion (Beta)', { skip }, () => {
  const card = () => page.locator('[data-companion-beta]');
  const state = (want: string) => until(`the set-up is ${want}`, async () => (await card().getAttribute('data-companion-setup')) === want);
  const press = (name: string) => card().locator(`button[name=${name}]`).click();

  test('one card, on by default, nothing downloaded; set up by a click: a wrong download refused, the permission, ready, taken back', { timeout: 120_000 }, async () => {
    const st0 = (await api('/api/one/desktop-beta')).body;
    assert.deepEqual([st0.on, st0.install.state, st0.setup.state], [false, 'not_installed', 'new']);
    assert.equal((await api('/api/state')).body.config.companion, true);

    // The assistant and its helpers (Bearer token), or a page without the panel's token, are refused.
    for (const p of ['desktop-beta', 'companion']) {
      const post = (headers: Record<string, string>) => fetch(`${BASE}/api/one/${p}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ on: true }) });
      assert.equal((await post({ authorization: `Bearer ${MASTER}` })).status, 403, p);
      assert.equal((await post({ cookie })).status, 403, p);
      assert.equal((await api(`/api/one/${p}`, { on: true }, { authorization: `Bearer ${MASTER}` })).status, 403, p);
    }
    assert.equal((await api('/api/one/desktop-beta')).body.on, false);

    await page.goto(`${BASE}/setup#settings/devices/machines`);
    await card().waitFor();
    assert.equal(await card().count(), 1);
    assert.doesNotMatch(await page.locator('body').innerText(), /Desktop control/, 'no longer a thing of its own');
    const text = await card().innerText();
    assert.match(text, /sends, pays or deletes/);
    assert.match(text, /never reads or types passwords/);
    assert.match(text, /does not use your apps when you ask in the chat either/);
    assert.equal(await card().locator('input[name=companion-beta]').isChecked(), true);
    assert.equal(fs.existsSync(AD_DIR), false, 'nothing is downloaded by itself');
    await snap('01-new');

    mockMode = 'bad-hash';
    await press('companion-setup');
    await state('failed');
    assert.match(await card().innerText(), /SHA-256 checksum/);
    await snap('02-failed');

    installStubBinary('denied');
    await press('companion-setup');
    await state('permission');
    assert.doesNotMatch(await card().innerText(), /agent-desktop permissions|iTerm|Codex/, "the program's own advice is not shown");
    await snap('03-needs-permission');

    // The same on a Mac: "node" is the entry that counts, with the path of this install's own node to copy
    const node = '/Applications/Kriya One.app/Contents/Resources/node/bin/node';
    await page.route('**/api/one/**', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const r = await route.fetch();
      const j = await r.json().catch(() => null);
      if (!j?.desktopSetup) return route.fulfill({ response: r });
      const why = 'Your Mac has not allowed it yet. Turn on “node” in System Settings → Privacy & Security → Accessibility (the steps are below), then press Check again. No restart is needed.';
      await route.fulfill({ response: r, json: { ...j, desktopSetup: { ...j.desktopSetup, why, platform: 'darwin', permission: { entry: 'node', path: node } } } });
    });
    await page.reload();
    const steps = card().locator('[data-os=darwin]');
    await until('the Mac steps', async () => /Turn on “node”/.test(await steps.innerText()));
    assert.match(await steps.innerText(), /Turning on “Kriya One” is not enough[^]*Shift \+ Command \+ G[^]*No restart is needed/);
    assert.equal(await steps.locator('[data-node-path]').innerText(), node);
    assert.equal(await steps.getByRole('button', { name: 'Copy the path of node' }).isVisible(), true);
    await snap('06-mac');
    await page.setViewportSize({ width: 390, height: 844 });
    await snap('07-mac-phone');
    assert.ok(await card().evaluate((c) => c.scrollWidth <= c.clientWidth + 1), 'the path wraps on a phone');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.reload();
    await card().waitFor();

    installStubBinary('granted');
    await press('companion-check');
    await state('ready');
    assert.equal((await api('/api/one/desktop-beta')).body.on, true);
    await snap('04-ready');

    await press('companion-no-apps');
    await state('off');
    assert.equal((await api('/api/one/desktop-beta')).body.on, false);
    assert.equal(await card().getAttribute('data-companion-beta'), 'on', 'Companion stays');
    await press('companion-setup');
    await state('ready');
  });

  test('off and on: with the keyboard, told to the panel; off takes the apps along, on brings them back', { timeout: 60_000 }, async () => {
    const ctl = new AbortController();
    const events = await fetch(`${BASE}/api/events`, { headers: { cookie }, signal: ctl.signal });
    let heard = '';
    void (async () => { for await (const d of events.body as any) heard += Buffer.from(d).toString(); })().catch(() => {});
    const box = page.locator('input[name="companion-beta"]');
    await box.focus();
    await page.keyboard.press('Space');
    await page.locator('[data-companion-beta="off"]').waitFor();
    await until('the change event', () => heard.includes('{"type":"companion","on":false}'));
    assert.deepEqual((await api('/api/one/companion')).body, { on: false });
    assert.equal((await api('/api/state')).body.config.companion, false);
    assert.equal((await api('/api/companion/options')).body.code, 'off');
    assert.equal((await api('/api/one/desktop-beta')).body.on, false, 'the chat does not use the apps either');
    assert.equal((await api('/api/one/desktop-beta', { on: true })).status, 409, 'not set up while Companion is off');
    assert.equal(await card().locator('[data-companion-apps]').count(), 0);
    await snap('08-off');
    await box.focus();
    await page.keyboard.press('Space');
    await page.locator('[data-companion-beta="on"]').waitFor();
    await until('the change event', () => heard.includes('{"type":"companion","on":true}'));
    assert.equal((await api('/api/one/desktop-beta')).body.on, true);
    ctl.abort();
  });
});
