// 0.4.17 DEVTERM keys: global shortcuts (voice, canvas tab switching, review mode, single-key shortcuts incl. Tab and
// Enter) and Kriya Host clicker events must NOT fire while focus is inside the developer Terminal (xterm.js), the Agent
// console, VS Code, or any element marked data-kriya-keys="capture". Screenshots: DEVTERM_KEYS_SHOTS, else none.
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Frame, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { chooseClassic } from './welcome.ts';

const CHROME = process.env.CHROMIUM_PATH ?? '';
const XTERM = [process.env.KRIYA_XTERM_DIR, '/opt/code-server/lib/vscode/node_modules/@xterm/xterm'].find((d) => d && fs.existsSync(path.join(d, 'lib', 'xterm.mjs')));
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : !XTERM ? 'no xterm.js (KRIYA_XTERM_DIR)' : false;
const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-devterm-keys-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-devterm-keys-${PORT}`;
const PASSWORD = 'devterm keys browser password';
const TOKEN = 'devterm-keys-test-token';
const SHOTS = process.env.DEVTERM_KEYS_SHOTS || '';
const NAV = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' };

let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let browser: Browser;
const errors: string[] = [];

function get(p: string, headers: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve, reject) =>
    http.get(BASE + p, { headers }, (r) => {
      let s = '';
      r.setEncoding('utf8');
      r.on('data', (c) => (s += c));
      r.on('end', () => resolve(s));
    }).on('error', reject));
}
const tokenOf = (html: string) => html.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
const post = async (p: string, body: unknown) => {
  const token = tokenOf(await get('/', { ...NAV, cookie }));
  return fetch(BASE + p, { method: 'POST', headers: { cookie, 'x-upa-panel': token, 'content-type': 'application/json' }, body: JSON.stringify(body) });
};
const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  const j = (await r.json()) as any;
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 15_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v as NonNullable<T>;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}
const shot = async (p: Page, name: string) => {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await p.screenshot({ path: path.join(SHOTS, name) });
};

const CANVAS_PAGE = (title: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<script>window.__seen = []; addEventListener('keydown', (e) => window.__seen.push(e.key));
addEventListener('message', (e) => { if (e.data && e.data.upa === 'clicker-keys') window.__keys = e.data; });</script>
<script src="/_upa/bridge.js"></script></head>
<body style="margin:0;font:16px system-ui"><h1 id="t" style="margin:0;padding:8px">${title}</h1>
<div data-kriya-keys="capture"><div id="cap-box" tabindex="0" style="padding:8px;border:1px solid #888">capture surface</div></div>
</body></html>`;

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.mkdirSync(path.join(ROOT, 'home'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  chooseClassic(HOME);
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && !k.startsWith('LP_') && k !== 'KRIYA_DATA'));
  Object.assign(env, {
    KRIYA_MODE: 'one',
    HOME: path.join(ROOT, 'home'),
    UPA_HOME: HOME,
    UPA_PORT: String(PORT),
    UPA_CANVAS_PORT: String(PORT + 1),
    UPA_NO_AGENTS: '1',
    UPA_TOOLS: 'none',
    UPA_TMUX_SOCKET: SOCKET,
    UPA_ASR_URL: 'http://127.0.0.1:1',
    UPA_TTS_URL: 'http://127.0.0.1:1',
    UPA_SHARED_DIR: path.join(ROOT, 'shared'),
    KRIYA_XTERM_DIR: XTERM,
    KRIYA_ONE_HEALTH_MS: '0',
  });
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([A-Z0-9-]+)/)?.[1] ?? '';
  const r = await fetch(`${BASE}/api/one/setup/password`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-upa-panel': tokenOf(await get('/setup', NAV)) }, body: JSON.stringify({ code, password: PASSWORD }) });
  assert.equal(r.status, 200);
  cookie = r.headers.get('set-cookie')!.split(';')[0]!;
  const fin = await fetch(`${BASE}/api/one/setup/finish`, { method: 'POST', headers: { cookie, 'x-upa-panel': tokenOf(await get('/setup', { ...NAV, cookie })), 'content-type': 'application/json' }, body: '{}' });
  assert.equal(fin.status, 200);
  assert.equal((await post('/api/devterm', { acknowledged: true })).status, 200);
  await agent('canvas_show', { title: 'Tab One', html: CANVAS_PAGE('Tab One') });
  await agent('canvas_show', { title: 'Tab Two', html: CANVAS_PAGE('Tab Two') });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
});

after(async () => {
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.exitCode !== null ? r() : (server!.once('exit', () => r()), server!.kill())));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

async function openPanel(scheme: 'light' | 'dark' = 'light', clickerSeen = true): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: scheme });
  await ctx.grantPermissions(['microphone'], { origin: BASE });
  await ctx.route(/huggingface\.co|\/voice-models\//, () => {});
  const [name, value] = cookie.split('=');
  await ctx.addCookies([{ name: name!, value: value!, url: BASE }]);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${scheme}: ${e.message}`));
  if (clickerSeen) await page.addInitScript(() => localStorage.setItem('upa.clicker.seen', '1'));
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.locator('#btn-more').waitFor();
  await until('two canvas tabs', () => page.evaluate(async () => (await import('/ui/app/state.js' as any)).S.canvas.items.length === 2));
  await page.evaluate(async () => {
    const w = window as any;
    w.__takes = 0;
    (await import('/ui/voice.js' as any)).onTake((what: string) => what === 'start' && w.__takes++);
  });
  return { ctx, page };
}

const voiceState = (p: Page) => p.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state as string);
const takes = (p: Page) => p.evaluate(() => (window as any).__takes as number);
const currentView = (p: Page) => p.evaluate(async () => (await import('/ui/app/state.js' as any)).S.view as string | null);
const focusItem = (p: Page) => p.evaluate(async () => (await import('/ui/app/state.js' as any)).S.canvas.focus as string);
const reviewing = (p: Page) => p.evaluate(async () => (await import('/ui/app/state.js' as any)).reviewOn() as boolean);
const settle = async (p: Page) => {
  await p.evaluate(async () => {
    const v = await import('/ui/voice.js' as any);
    if (v.voice.state !== 'idle') await v.stopListening(false);
  });
  await until('voice idle', async () => (await voiceState(p)) === 'idle');
};

describe('key-capturing surfaces protect Terminal, Agent console, VS Code and data-kriya-keys="capture"', { skip }, () => {
  for (const scheme of ['light', 'dark'] as const) {
    test(`${scheme}: developer Terminal runs echo ok + Enter and Tab completion without starting voice or firing global shortcuts (with clicker seen)`, { timeout: 90_000 }, async () => {
      const { ctx, page } = await openPanel(scheme, true);
      try {
        await page.click('#btn-more');
        await page.locator('.lp-menu [data-view="devterm"]').click();
        await page.locator('.devterm-screen .xterm').waitFor();
        await page.locator('.devterm-status', { hasText: 'Connected' }).waitFor();
        await page.locator('.devterm-screen .xterm-rows', { hasText: 'kriya-terminal' }).waitFor({ timeout: 15_000 });

        const tabBefore = await focusItem(page);
        const rowsText = () => page.locator('.devterm-screen .xterm-rows').evaluate((el) => (el as HTMLElement).innerText);

        // 1a. A command with no space (pwd) + Enter: xterm's helper textarea has .value === "", which on unpatched code
        // hit web/clicker.js's empty-textarea heuristic (upa.clicker.seen=1), blurred xterm, and started voice recording!
        await page.keyboard.type('pwd');
        await page.keyboard.press('Enter');
        await sleep(450);
        assert.equal(await voiceState(page), 'idle', 'Enter in Terminal must NOT start voice recording');
        assert.equal(await takes(page), 0, 'Enter in Terminal must trigger 0 voice takes');
        assert.equal(await page.evaluate(() => !!document.activeElement?.closest('.devterm-screen')), true, 'focus stays inside xterm after Enter');

        // 1b. echo ok + Enter
        await page.keyboard.type('echo ok');
        await page.keyboard.press('Enter');
        await sleep(450);
        assert.equal(await voiceState(page), 'idle', 'Enter after echo ok must NOT start voice recording');
        assert.equal(await takes(page), 0, 'Enter after echo ok must trigger 0 voice takes');
        await until('echo ok output in xterm', async () => /^ok$/m.test(await rowsText()), 5_000);
        assert.equal(await page.evaluate(() => !!document.activeElement?.closest('.devterm-screen')), true, 'focus stays inside xterm after echo ok + Enter');
        assert.equal(await page.locator('.devterm-screen').getAttribute('data-kriya-keys'), 'capture', 'devterm screen carries data-kriya-keys="capture"');

        // 2. Explicit Tab completion inside bash (create a unique file, type prefix, press Tab, verify bash expanded it BEFORE Enter)
        await page.keyboard.type('touch kriya_tab_complete_7319');
        await page.keyboard.press('Enter');
        await sleep(300);
        await page.keyboard.type('ls kriya_tab_comp');
        await page.keyboard.press('Tab');
        await until('bash Tab-completed filename on the command line before Enter', async () => /ls kriya_tab_complete_7319/.test(await rowsText()), 5_000);
        await sleep(300);
        assert.equal(await voiceState(page), 'idle', 'Tab in Terminal must NOT start voice recording');
        assert.equal(await takes(page), 0, 'Tab in Terminal must trigger 0 voice takes');
        await page.keyboard.press('Enter');
        await until('ls output line in xterm', async () => /^kriya_tab_complete_7319$/m.test(await rowsText()), 5_000);
        await sleep(300);
        assert.equal(await voiceState(page), 'idle', 'voice stays idle after Tab + Enter');
        assert.equal(await takes(page), 0, 'still 0 voice takes');

        // Visible escape hint shows while Terminal has focus.
        const exitBtn = page.locator('[data-kriya-keys-exit="devterm"]');
        await exitBtn.waitFor();
        assert.match((await exitBtn.innerText()).trim(), /Exit terminal keys[\s\S]*Ctrl\+Shift\+Esc/);
        assert.equal(await exitBtn.getAttribute('aria-pressed'), 'true');

        await shot(page, `devterm-keys-${scheme}.png`);

        // 3. Other global shortcuts: Esc, F8, Shift+F8, F11, PageUp, PageDown, Ctrl+ArrowLeft/Right, Alt+R, plain r
        for (const key of ['Escape', 'F8', 'Shift+F8', 'F11', 'PageUp', 'PageDown', 'Control+ArrowLeft', 'Control+ArrowRight', 'Alt+r', 'r']) {
          await page.keyboard.press(key);
        }
        await sleep(450);
        assert.equal(await voiceState(page), 'idle', 'F8 / Shift+F8 in Terminal must NOT start voice');
        assert.equal(await takes(page), 0, 'no voice takes from any shortcut in Terminal');
        assert.equal(await currentView(page), 'devterm', 'PageUp/PageDown/Ctrl+Arrows must NOT leave Terminal');
        assert.equal(await focusItem(page), tabBefore, 'canvas tab must NOT switch');
        assert.equal(await reviewing(page), false, 'Alt+R / r must NOT open review mode');

        // 4. Even if the user maps Enter as a keyboard shortcut for talk, Terminal still owns Enter.
        await page.evaluate(async () => {
          const s = await import('/ui/shortcuts.js' as any);
          s.setShortcuts({ ...s.getShortcuts(), talk: { key: 'Enter' } });
        });
        await page.keyboard.type('echo custom_enter_ok');
        await page.keyboard.press('Enter');
        await sleep(400);
        assert.equal(await voiceState(page), 'idle', 'custom Enter shortcut must NOT fire inside Terminal');
        assert.equal(await takes(page), 0);
        await page.locator('.devterm-screen .xterm-rows', { hasText: 'custom_enter_ok' }).waitFor({ timeout: 5_000 });
        await page.evaluate(async () => (await import('/ui/shortcuts.js' as any)).resetShortcuts());

        // 5. Kriya Host forwarded clicker presses must NOT steal from or leave the Terminal while focused.
        await page.evaluate(async () => {
          const c = await import('/ui/clicker.js' as any);
          c.clickerFromHost({ type: 'hello', configured: true, seize: true, enabled: true, devices: [{ name: 'Norwii N9S', vid: '3243', pid: '0122', grabbed: true }] }, { machine: 'desk', label: 'Desk' });
          c.clickerFromHost({ type: 'key', key: 'PageDown', code: 'KEY_PAGEDOWN', down: true, repeat: false, id: 'h-1' }, { machine: 'desk', label: 'Desk', mine: true });
          c.clickerFromHost({ type: 'key', key: 'PageDown', code: 'KEY_PAGEDOWN', down: false, repeat: false, id: 'h-2' }, { machine: 'desk', label: 'Desk', mine: true });
          c.clickerFromHost({ type: 'key', key: 'Enter', code: 'KEY_ENTER', down: true, repeat: false, id: 'h-3' }, { machine: 'desk', label: 'Desk', mine: true });
          c.clickerFromHost({ type: 'key', key: 'Enter', code: 'KEY_ENTER', down: false, repeat: false, id: 'h-4' }, { machine: 'desk', label: 'Desk', mine: true });
          c.clickerFromHost({ type: 'action', action: 'talk', code: 'BTN_LEFT', id: 'h-5' }, { machine: 'desk', label: 'Desk', mine: true });
          c.clickerFromHost({ type: 'action', action: 'reviewmode', code: 'KEY_PAGEDOWN', id: 'h-6' }, { machine: 'desk', label: 'Desk', mine: true });
        });
        await sleep(450);
        assert.equal(await voiceState(page), 'idle', 'Kriya Host clicker must NOT start voice while Terminal is focused');
        assert.equal(await takes(page), 0);
        assert.equal(await currentView(page), 'devterm', 'Kriya Host clicker must NOT close/leave Terminal');
        assert.equal(await reviewing(page), false, 'Kriya Host clicker must NOT enter review mode from Terminal');

        // 6. Escape hatch 1: Ctrl+Shift+Esc leaves terminal key capture and immediately restores Kriya shortcuts (Tab talks again).
        await page.keyboard.press('Control+Shift+Escape');
        await until('Ctrl+Shift+Esc moves focus to Exit button', () => page.evaluate(() => document.activeElement?.getAttribute('data-kriya-keys-exit') === 'devterm'));
        assert.equal(await exitBtn.getAttribute('aria-pressed'), 'false');
        assert.match((await exitBtn.innerText()).trim(), /Kriya shortcuts on/);
        await page.keyboard.press('F8');
        await until('F8 talks after Ctrl+Shift+Esc', async () => (await voiceState(page)) === 'rec');
        await settle(page);

        // Clicking the pill returns focus to xterm; clicking Exit terminal keys gives keys back cleanly (no bounce back).
        await exitBtn.click();
        await until('focus back inside Terminal', () => page.evaluate(() => !!document.activeElement?.closest('.devterm-screen')));
        assert.equal(await exitBtn.getAttribute('aria-pressed'), 'true');
        await exitBtn.click();
        await until('clicking Exit terminal keys leaves Terminal', () => page.evaluate(() => !document.activeElement?.closest('.devterm-screen')));
        assert.equal(await exitBtn.getAttribute('aria-pressed'), 'false');

        // 7. Escape hatch 2: clicking outside (chat pane) gives keys back to Kriya.
        await page.locator('.devterm-screen .xterm').click();
        await until('focus in xterm again', () => page.evaluate(() => !!document.activeElement?.closest('.devterm-screen')));
        await page.locator('#messages').click({ position: { x: 10, y: 10 } });
        await page.keyboard.press('F8');
        await until('F8 still starts voice after clicking outside Terminal', async () => (await voiceState(page)) === 'rec');
        await settle(page);

        await page.locator('[data-devterm="end"]').click();
        await page.locator('.devterm-status', { hasText: 'Session ended' }).waitFor();
      } finally {
        await ctx.close();
      }
    });
  }

  test('Agent console (read-only mirror): focused pre.term blocks Enter, Tab, F8, PageUp/Down, Ctrl+Arrows, Alt+R, r and host clicker', { timeout: 60_000 }, async () => {
    const { ctx, page } = await openPanel('light', true);
    try {
      await page.click('#btn-more');
      await page.locator('.lp-menu [data-view="console"]').click();
      const term = page.locator('.term-wrap pre.term');
      await term.waitFor();
      await term.focus();
      const tabBefore = await focusItem(page);

      for (const key of ['Enter', 'F8', 'Shift+F8', 'PageUp', 'PageDown', 'Control+ArrowLeft', 'Control+ArrowRight', 'Alt+r', 'r', '.', 'b']) {
        await page.keyboard.press(key);
      }
      await sleep(450);
      assert.equal(await voiceState(page), 'idle', 'no voice from Agent console');
      assert.equal(await takes(page), 0);
      assert.equal(await currentView(page), 'console', 'still on Agent console');
      assert.equal(await focusItem(page), tabBefore);
      assert.equal(await reviewing(page), false);
      assert.equal(await term.getAttribute('data-kriya-keys'), 'capture', 'Agent console pre.term carries data-kriya-keys="capture"');

      // Tab moves focus out cleanly without starting voice recording.
      await term.focus();
      await page.keyboard.press('Tab');
      await sleep(450);
      assert.equal(await voiceState(page), 'idle', 'Tab from Agent console must NOT start voice');
      assert.equal(await takes(page), 0);

      // Refocus Agent console: host clicker also does not steal the view; Ctrl+Shift+Esc exits console keys.
      await term.focus();
      const consoleExit = page.locator('[data-kriya-keys-exit="console"]');
      assert.match((await consoleExit.innerText()).trim(), /Exit console keys/);
      await page.evaluate(async () => {
        const c = await import('/ui/clicker.js' as any);
        c.clickerFromHost({ type: 'action', action: 'talk', code: 'BTN_LEFT', id: 'hc-1' }, { machine: 'desk', label: 'Desk', mine: true });
        c.clickerFromHost({ type: 'key', key: 'PageDown', code: 'KEY_PAGEDOWN', down: true, repeat: false, id: 'hc-2' }, { machine: 'desk', label: 'Desk', mine: true });
        c.clickerFromHost({ type: 'key', key: 'PageDown', code: 'KEY_PAGEDOWN', down: false, repeat: false, id: 'hc-3' }, { machine: 'desk', label: 'Desk', mine: true });
      });
      await sleep(450);
      assert.equal(await voiceState(page), 'idle');
      assert.equal(await currentView(page), 'console');
      await page.keyboard.press('Control+Shift+Escape');
      await until('Ctrl+Shift+Esc leaves Agent console', () => page.evaluate(() => document.activeElement?.getAttribute('data-kriya-keys-exit') === 'console'));
      assert.match((await consoleExit.innerText()).trim(), /Kriya shortcuts on/);
    } finally {
      await ctx.close();
    }
  });

  test('generic data-kriya-keys="capture" works in panel DOM, inside canvas pages (bridge.js), and on a marked iframe (VS Code)', { timeout: 60_000 }, async () => {
    const { ctx, page } = await openPanel('light', true);
    try {
      const tabBefore = await focusItem(page);
      // 1. Custom element in panel DOM with an empty textarea (same shape as xterm/CodeMirror/Monaco)
      await page.evaluate(() => {
        (window as any).__capKeys = [];
        const wrap = document.createElement('div');
        wrap.id = 'custom-capture';
        wrap.setAttribute('data-kriya-keys', 'capture');
        const ta = document.createElement('textarea');
        ta.id = 'custom-capture-ta';
        ta.addEventListener('keydown', (e) => {
          (window as any).__capKeys.push(e.key);
          if (e.key === 'Tab') e.preventDefault();
        });
        wrap.append(ta);
        document.body.append(wrap);
      });
      await page.focus('#custom-capture-ta');
      for (const key of ['Enter', 'Tab', 'F8', 'PageDown', 'Control+ArrowRight', 'Alt+r']) {
        await page.keyboard.press(key);
      }
      await sleep(450);
      assert.equal(await voiceState(page), 'idle');
      assert.equal(await takes(page), 0);
      assert.equal(await focusItem(page), tabBefore);
      assert.equal(await reviewing(page), false);
      const capKeys = await page.evaluate(() => (window as any).__capKeys as string[]);
      for (const k of ['Enter', 'Tab', 'F8', 'PageDown', 'ArrowRight', 'r']) assert.ok(capKeys.includes(k), `custom capture widget received ${k}: ${capKeys.join(',')}`);
      await page.evaluate(() => document.getElementById('custom-capture')?.remove());

      // 2. Canvas page containing a data-kriya-keys="capture" element: bridge.js must not forward keys from it.
      const frame: Frame = await until('canvas frame ready', async () => {
        const src = await page.locator('iframe.frame').getAttribute('src');
        if (!src || (await page.locator('iframe.frame.loading').count())) return null;
        const f = page.frames().find((x) => !x.isDetached() && x.url() === new URL(src, BASE).href);
        return f && (await f.evaluate(() => !!(window as any).__keys)) ? f : null;
      });
      await frame.locator('#cap-box').click();
      await until('focus in canvas frame', () => page.evaluate(() => document.activeElement?.tagName === 'IFRAME'));
      for (const key of ['F8', 'PageDown', 'Control+ArrowRight', 'Alt+r', 'Enter']) {
        await page.keyboard.press(key);
      }
      await sleep(450);
      assert.equal(await voiceState(page), 'idle', 'canvas capture surface must NOT trigger voice');
      assert.equal(await takes(page), 0);
      assert.equal(await focusItem(page), tabBefore, 'canvas capture surface must NOT switch tabs');
      assert.equal(await reviewing(page), false, 'canvas capture surface must NOT toggle review mode');
      const seenInPage = await frame.evaluate(() => (window as any).__seen as string[]);
      assert.ok(seenInPage.includes('F8') && seenInPage.includes('Enter'), `keys stayed in canvas capture surface: ${seenInPage.join(',')}`);

      // 3. An iframe marked data-kriya-keys="capture" (as VS Code is in canvas.js): host clicker does not steal from it.
      await page.evaluate(() => document.querySelector('iframe.frame')?.setAttribute('data-kriya-keys', 'capture'));
      await frame.locator('#t').click();
      await until('focus on marked iframe', () => page.evaluate(() => document.activeElement?.getAttribute('data-kriya-keys') === 'capture'));
      await page.evaluate(async () => {
        const c = await import('/ui/clicker.js' as any);
        c.clickerFromHost({ type: 'action', action: 'talk', code: 'BTN_LEFT', id: 'hv-1' }, { machine: 'desk', label: 'Desk', mine: true });
        c.clickerFromHost({ type: 'key', key: 'PageDown', code: 'KEY_PAGEDOWN', down: true, repeat: false, id: 'hv-2' }, { machine: 'desk', label: 'Desk', mine: true });
        c.clickerFromHost({ type: 'key', key: 'PageDown', code: 'KEY_PAGEDOWN', down: false, repeat: false, id: 'hv-3' }, { machine: 'desk', label: 'Desk', mine: true });
      });
      await sleep(450);
      assert.equal(await voiceState(page), 'idle', 'host clicker must NOT start voice while VS Code iframe is focused');
      assert.equal(await focusItem(page), tabBefore, 'host clicker must NOT switch tabs away from VS Code iframe');
    } finally {
      await ctx.close();
    }
  });

  test('no page errors', () => assert.deepEqual(errors, []));
});
