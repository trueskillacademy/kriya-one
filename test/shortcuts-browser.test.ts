import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Frame, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';

// Keyboard shortcuts in Kriya One's panel (0.4.11 KB1–KB4; web/shortcuts.js, web/shortcutsui.js): F8 starts and sends
// a voice message, Esc cancels it, Ctrl + ← / → switch canvas tabs (also from a canvas page), Alt + R toggles review
// mode, nothing fires while typing (but F8 and Esc); ⋯ → Keyboard shortcuts records a new key, warns on a clash,
// resets, syncs to the server and shows the clicker's buttons beside the keys; the nudge after three voice messages
// started with the mouse (a desktop only); ⋯ → Connect to Telegram. Headless Chromium with a fake mic; skips without it.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const REPO = path.resolve(import.meta.dirname, '..');
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const ROOT = tmpDir('kriya-shortcuts-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-shortcuts-${PORT}`;
const PASSWORD = 'shortcuts password';
const TOKEN = 'shortcuts-test-token';
const SHOTS = process.env.KRIYA_SHOTS ?? '';

let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let browser: Browser;
let ctx: BrowserContext;
let page: Page;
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
async function call(method: string, p: string, body?: unknown) {
  const token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(BASE + p, { method, headers: { ...(cookie ? { cookie } : {}), 'x-upa-panel': token, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
}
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

const voiceState = (p = page) => p.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state as string);
const takes = (p = page) => p.evaluate(() => (window as any).__takes as string[]);
/** Back to idle whatever the take was doing (a sent one is dropped: there is no speech-to-text here). */
const settle = async (p = page) => {
  await p.evaluate(async () => {
    const v = await import('/ui/voice.js' as any);
    if (v.voice.state !== 'idle') await v.stopListening(false);
  });
  await until('idle', async () => (await voiceState(p)) === 'idle');
};
/** A take accepted since the n-th take event: it went on to finishing (busy) or further, not cancelled. */
const sentSince = async (n: number, p = page) => (await voiceState(p)) === 'busy' || (await takes(p)).slice(n).some((w) => ['sending', 'transcribing', 'text', 'failed'].includes(w));
/** Recording for long enough to be sent (the clock starts once the mic is open: voice.js startedAt). */
const recorded = (p = page) => until('a take long enough to send', () => p.evaluate(async () => {
  const v = (await import('/ui/voice.js' as any)).voice;
  return v.state === 'rec' && performance.now() - v.startedAt > 700;
}));
const focusId = () => page.evaluate(async () => (await import('/ui/app/state.js' as any)).S.canvas.focus as string);
const reviewing = () => page.evaluate(async () => (await import('/ui/app/state.js' as any)).reviewOn() as boolean);

async function login(p: Page) {
  await p.goto(`${BASE}/login`);
  await p.fill('input[type=password]', PASSWORD);
  await p.press('input[type=password]', 'Enter');
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  await p.goto(BASE);
  await p.waitForSelector('#input', { state: 'attached' });
  await p.evaluate(async () => {
    const w = window as any;
    w.__takes = [];
    (await import('/ui/voice.js' as any)).onTake((what: string) => w.__takes.push(what));
    w.__states = [];
    const v = await import('/ui/voice.js' as any);
    v.onVoice(() => w.__states.push(`${v.voice.state}:${v.voice.status}`));
  });
}

/** A key starts a take, the same key (after a moment) sends it. */
async function keyTalks(key: string, where: string) {
  const n = (await takes()).length;
  await page.keyboard.press(key);
  await until(`a take from ${key} (${where})`, async () => (await voiceState()) === 'rec').catch(async (e) => {
    throw new Error(`${e.message}: map ${await page.evaluate(async () => JSON.stringify((await import('/ui/shortcuts.js' as any)).getShortcuts().talk))}, focus ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 80))}, dialogs ${await page.evaluate(() => document.querySelectorAll('dialog[open]').length)}`);
  });
  await recorded();
  await page.keyboard.press(key);
  await until(`${key} sends it (${where})`, async () => sentSince(n)).catch(async (e) => {
    throw new Error(`${e.message}: state ${await voiceState()}, takes ${(await takes()).slice(n).join()}, states ${await page.evaluate(() => (window as any).__states.slice(-12).join(' | '))}`);
  });
  await settle();
}

const PAGE = (t: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${t}</title>
<script>addEventListener('message', (e) => { if (e.data && e.data.upa === 'clicker-keys') window.__keys = e.data; });</script>
<script src="/_upa/bridge.js"></script></head>
<body style="margin:0;font:16px system-ui"><h1 id="t" style="margin:0;padding:8px">${t}</h1><input id="in" style="margin:8px;width:200px"></body></html>`;

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', CLAUDE_CONFIG_DIR: path.join(ROOT, 'claude-never'), UPA_TMUX_SOCKET: SOCKET, KRIYA_ONE_HEALTH_MS: '0' };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN']) delete env[k];
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([\w-]+)/)?.[1];
  assert.ok(code, 'the setup code in the log');
  for (const [p, b] of [['/api/one/setup/password', { code, password: PASSWORD }], ['/api/one/brand', { name: 'Asha', org: '' }], ['/api/one/setup/finish', {}]] as const) assert.ok((await call('POST', p, b)).status < 300, p);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await ctx.grantPermissions(['microphone'], { origin: BASE });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await login(page);
  await agent('canvas_show', { title: 'One', html: PAGE('One') });
  await agent('canvas_show', { title: 'Two', html: PAGE('Two') });
  await until('two canvas tabs', () => page.evaluate(async () => (await import('/ui/app/state.js' as any)).S.canvas.items.length === 2));
});

after(async () => {
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.exitCode !== null ? r() : (server!.once('exit', () => r()), server!.kill())));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

describe('the default shortcuts (KB1)', { skip }, () => {
  test('F8 starts a voice message and F8 sends it; Esc cancels one', { timeout: 60_000 }, async () => {
    await page.locator('#messages').click({ position: { x: 5, y: 5 } }).catch(() => {});
    await keyTalks('F8', 'the page');
    const n = (await takes()).length;
    await page.keyboard.press('F8');
    await until('recording', async () => (await voiceState()) === 'rec');
    await sleep(700);
    await page.keyboard.press('Escape');
    await until('cancelled', async () => (await voiceState()) === 'idle');
    assert.ok(!(await sentSince(n)), 'Esc sends nothing');
  });

  test('Ctrl + → / Ctrl + ← switch canvas tabs; never from a text box with text in it', { timeout: 60_000 }, async () => {
    await page.locator('#messages').click({ position: { x: 5, y: 5 } }).catch(() => {});
    const a = await focusId();
    await page.keyboard.press('Control+ArrowRight');
    await until('the next tab', async () => (await focusId()) !== a);
    const b = await focusId();
    await page.keyboard.press('Control+ArrowLeft');
    await until('back', async () => (await focusId()) === a);
    await page.fill('#input', 'move by a word');
    await page.focus('#input');
    await page.keyboard.press('Control+ArrowLeft');
    await sleep(300);
    assert.equal(await focusId(), a, 'Ctrl + ← in the composer moves the caret, not the tab');
    assert.notEqual(b, a);
    // F8 still talks from the composer (it types nothing), and the composer keeps its text.
    await keyTalks('F8', 'the composer with text');
    assert.equal(await page.inputValue('#input'), 'move by a word');
    await page.fill('#input', '');
  });

  test('Alt + R toggles review mode; not from the composer', { timeout: 60_000 }, async () => {
    await page.locator('#messages').click({ position: { x: 5, y: 5 } }).catch(() => {});
    assert.equal(await reviewing(), false);
    await page.keyboard.press('Alt+r');
    await until('review mode on', reviewing);
    await page.keyboard.press('Alt+r');
    await until('review mode off', async () => !(await reviewing()));
    await page.fill('#input', 'x');
    await page.focus('#input');
    await page.keyboard.press('Alt+r');
    await sleep(300);
    assert.equal(await reviewing(), false);
    await page.fill('#input', '');
  });

  test('from inside a canvas page: Ctrl + → switches tabs, but not from a text box in it', { timeout: 60_000 }, async () => {
    const frame: Frame = await until('the canvas page with the panel\'s keys', async () => {
      const src = await page.locator('iframe.frame').getAttribute('src');
      if (!src || (await page.locator('iframe.frame.loading').count())) return null;
      const f = page.frames().find((x) => !x.isDetached() && x.url() === new URL(src, BASE).href);
      return f && (await f.evaluate(() => Array.isArray((window as any).__keys?.combos) && (window as any).__keys.combos.length > 0)) ? f : null;
    }, 30_000);
    const a = await focusId();
    const h1 = (await (await frame.$('#t'))!.boundingBox())!;
    await page.mouse.click(h1.x + 40, h1.y + h1.height / 2);
    await until('the focus in the canvas frame', () => page.evaluate(() => document.activeElement?.tagName === 'IFRAME'));
    await page.keyboard.press('Control+ArrowRight');
    await until('the next tab from the canvas page', async () => (await focusId()) !== a);
    // The new tab's page; its text box keeps Ctrl + ←.
    const b = await focusId();
    const f2: Frame = await until('the other page', async () => {
      const src = await page.locator('iframe.frame').getAttribute('src');
      const f = src && page.frames().find((x) => !x.isDetached() && x.url() === new URL(src, BASE).href);
      return f && (await f.evaluate(() => !!(window as any).__keys?.combos)) ? f : null;
    });
    await f2.focus('#in');
    await f2.fill('#in', 'two words');
    await page.keyboard.press('Control+ArrowLeft');
    await sleep(400);
    assert.equal(await focusId(), b, 'a text box in the page keeps Ctrl + ←');
    // Esc cancels a take started from inside the page (the panel hands Esc over only while recording).
    await page.keyboard.press('F8');
    await until('recording from the page', async () => (await voiceState()) === 'rec');
    await page.keyboard.press('Escape');
    await until('Esc from the page cancels', async () => (await voiceState()) === 'idle');
    await page.locator('#messages').click({ position: { x: 5, y: 5 } }).catch(() => {});
  });
});

describe('⋯ → Keyboard shortcuts (KB1, KB2)', { skip }, () => {
  const open = async () => {
    await page.click('#btn-more');
    await page.locator('.lp-menu [data-app="shortcuts"]').click();
    await page.locator('dialog.ks-dialog').waitFor();
  };
  const close = async () => {
    await page.locator('dialog.ks-dialog .k-dialog-acts button').last().click();
    await page.locator('dialog.ks-dialog').waitFor({ state: 'detached' });
  };

  test('one table: the keyboard\'s keys and the clicker\'s buttons for each action', { timeout: 60_000 }, async () => {
    await open();
    const row = (a: string) => page.locator(`dialog.ks-dialog tr[data-action="${a}"]`);
    assert.match(await row('talk').locator('.ks-key').innerText(), /F8/);
    assert.match(await row('talk').locator('.ks-clicker').innerText(), /Tab/);
    assert.match(await row('prev').locator('.ks-key').innerText(), /Ctrl/);
    assert.match(await row('prev').locator('.ks-clicker').innerText(), /PageUp/);
    assert.match(await row('cancel').locator('.ks-clicker').innerText(), /held/i, 'hold ▼ (an implied hold) shows');
    assert.match(await row('reviewmode').locator('.ks-key').innerText(), /Alt/);
    assert.equal(await row('talk').locator('.ks-key kbd').first().getAttribute('aria-hidden'), null);
    if (SHOTS) {
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await page.evaluate((t) => (window as any).TSKit?.setMode?.(t), theme);
        await sleep(200);
        await page.locator('dialog.ks-dialog').screenshot({ path: path.join(SHOTS, `shortcuts-dialog-${theme}.png`) });
      }
      await page.emulateMedia({ colorScheme: 'light' });
      await page.evaluate(() => (window as any).TSKit?.setMode?.('system'));
    }
    await close();
  });

  test('the Norwii\'s ▼ hold (Kriya Host: review mode) shows under Review mode, not Cancel; unknown clicker: a note', { timeout: 60_000 }, async () => {
    const row = (a: string) => page.locator(`dialog.ks-dialog tr[data-action="${a}"] .ks-clicker`);
    const note = page.locator('dialog.ks-dialog .ks-holdnote');
    await open();
    assert.ok(await note.isVisible(), 'no Kriya Host clicker: the panel can\'t tell the model, so the note shows');
    assert.match(await note.innerText(), /▼ held: review mode \(Norwii\)/);
    assert.match(await row('cancel').innerText(), /▼ held/, 'other clickers keep their implied hold');
    await close();
    // A Kriya Host holding a Norwii (its hello: host/clicker.go clickerDevView).
    await page.evaluate(() => import('/ui/clicker.js' as any).then((m: any) => m.clickerFromHost({ type: 'hello', configured: true, devices: [{ path: '/dev/input/event9', name: 'BLE Presenter Dongle Keyboard', vid: '3243', pid: '03f2', kind: 'keyboard', grabbed: true }] }, { machine: 'test-norwii', label: 'desk' })));
    await open();
    assert.match(await row('reviewmode').innerText(), /▼ held \(Norwii\)/);
    assert.doesNotMatch(await row('cancel').innerText(), /held/, 'not under Cancel for that clicker');
    assert.equal(await note.isVisible(), false, 'the model is known: no note');
    await close();
    await page.evaluate(() => import('/ui/clicker.js' as any).then((m: any) => m.clickerFromHost({ type: 'hello', configured: true, online: false, devices: [] }, { machine: 'test-norwii', label: 'desk' })));
  });

  test('record a new key: it works, the old one stops; a clash is warned about; reset', { timeout: 60_000 }, async () => {
    await open();
    await page.locator('dialog.ks-dialog tr[data-action="talk"] button.ks-rec').click();
    await page.keyboard.press('F2');
    await until('saved', async () => /F2/.test(await page.locator('dialog.ks-dialog tr[data-action="talk"] .ks-key').innerText()));
    // A clash: F2 for Repeat too. The warning names Talk; Cancel keeps things as they were.
    await page.locator('dialog.ks-dialog tr[data-action="repeat"] button.ks-rec').click();
    await page.keyboard.press('F2');
    const warn = page.locator('dialog.ks-dialog .ks-note[data-kind="clash"]');
    await warn.waitFor();
    assert.match(await warn.innerText(), /Talk \/ send/);
    if (SHOTS) await page.locator('dialog.ks-dialog').screenshot({ path: path.join(SHOTS, 'shortcuts-clash-light.png') });
    await warn.locator('button', { hasText: 'Keep' }).click();
    assert.match(await page.locator('dialog.ks-dialog tr[data-action="talk"] .ks-key').innerText(), /F2/);
    await close();
    await page.locator('#messages').click({ position: { x: 5, y: 5 } }).catch(() => {});
    await keyTalks('F2', 'a recorded key');
    await page.keyboard.press('F8');
    await sleep(500);
    assert.equal(await voiceState(), 'idle', 'F8 is no talk key any more');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('upa.shortcuts.map') ?? 'null')?.overrides?.talk?.key), 'F2');
    await open();
    await page.locator('dialog.ks-dialog button', { hasText: 'Reset all' }).click();
    assert.match(await page.locator('dialog.ks-dialog tr[data-action="talk"] .ks-key').innerText(), /F8/);
    await close();
    await keyTalks('F8', 'after reset');
  });

  test('the same shortcuts in every browser: synced to the server', { timeout: 60_000 }, async () => {
    await open();
    await page.locator('dialog.ks-dialog tr[data-action="repeat"] button.ks-rec').click();
    await page.keyboard.press('F4');
    await page.locator('dialog.ks-dialog input.ks-sync').check();
    await until('on the server', async () => (await call('GET', '/api/shortcuts')).body?.overrides?.repeat?.key === 'F4');
    await close();
    const p2 = await ctx.browser()!.newContext({ viewport: { width: 1280, height: 860 } }).then((c) => c.newPage());
    await login(p2);
    await until('the other browser has it', () => p2.evaluate(async () => (await import('/ui/shortcuts.js' as any)).getShortcuts().repeat?.key === 'F4'));
    await p2.context().close();
    await open();
    await page.locator('dialog.ks-dialog input.ks-sync').uncheck();
    await until('gone from the server', async () => (await call('GET', '/api/shortcuts')).body?.overrides === null);
    await page.locator('dialog.ks-dialog button', { hasText: 'Reset all' }).click();
    await close();
  });
});

describe('the nudge (KB3)', { skip }, () => {
  async function mouseTakes(p: Page, n: number, tap = false) {
    for (let i = 0; i < n; i++) {
      await (tap ? p.tap('#btn-mic') : p.click('#btn-mic'));
      await until('recording', async () => (await voiceState(p)) === 'rec');
      await recorded(p);
      await (tap ? p.tap('#btn-mic') : p.click('#btn-mic'));
      await until('sent', async () => (await voiceState(p)) !== 'rec');
      await settle(p);
    }
  }
  test('three voice messages with the mouse on a desktop: a tip, once; "Don\'t show again"', { timeout: 90_000 }, async () => {
    await page.evaluate(() => localStorage.removeItem('upa.shortcuts.nudge'));
    await mouseTakes(page, 2);
    assert.equal(await page.locator('.ks-nudge:popover-open').count(), 0, 'not after two');
    await mouseTakes(page, 1);
    const tip = page.locator('.ks-nudge:popover-open');
    await tip.waitFor();
    assert.match(await tip.innerText(), /F8/);
    assert.notEqual(await page.evaluate(() => document.activeElement?.closest('.ks-nudge')), true, 'it takes no focus');
    if (SHOTS) {
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await page.evaluate((t) => (window as any).TSKit?.setMode?.(t), theme);
        await sleep(200);
        await page.screenshot({ path: path.join(SHOTS, `shortcuts-nudge-${theme}.png`) });
      }
      await page.evaluate(() => (window as any).TSKit?.setMode?.('system'));
      await page.emulateMedia({ colorScheme: 'light' });
    }
    await tip.locator('button', { hasText: 'Don\'t show again' }).click();
    await tip.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('upa.shortcuts.nudge') ?? '{}').never), true);
    await mouseTakes(page, 3);
    assert.equal(await page.locator('.ks-nudge:popover-open').count(), 0);
  });

  test('never on a phone (touch)', { timeout: 90_000 }, async () => {
    const c = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await c.grantPermissions(['microphone'], { origin: BASE });
    const p = await c.newPage();
    p.on('pageerror', (e) => errors.push(e.message));
    await login(p);
    await mouseTakes(p, 4, true);
    assert.equal(await p.locator('.ks-nudge:popover-open').count(), 0);
    await c.close();
  });
});

describe('⋯ → Connect to Telegram (KB4)', { skip }, () => {
  test('the item opens Settings → Devices → Telegram, the card highlighted; "connected" once paired', { timeout: 60_000 }, async () => {
    const c = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const p = await c.newPage();
    p.on('pageerror', (e) => errors.push(e.message));
    await p.route('**/api/one/telegram', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ configured: true, on: true, owner: { name: 'Asha', pairedAt: new Date().toISOString() } }) }));
    await login(p);
    await p.click('#btn-more');
    const item = p.locator('.lp-menu [data-app="telegram"]');
    await until('connected in the menu', async () => {
      if (/connected/.test(await item.innerText())) return true;
      await p.keyboard.press('Escape');
      await p.click('#btn-more');
      return false;
    });
    await c.close();
    // Not paired: "Connect to Telegram"; it leads to the card.
    await page.click('#btn-more');
    const it2 = page.locator('.lp-menu [data-app="telegram"]');
    assert.match(await it2.innerText(), /Connect to Telegram/);
    await it2.click();
    await page.waitForURL((u) => u.pathname === '/setup' && u.hash === '#settings/devices/telegram');
    await page.locator('[data-setting="telegram"].flash').waitFor();
    assert.ok(await page.locator('[data-setting="telegram"]').isVisible());
  });

  test('no page errors', () => assert.deepEqual(errors, []));
});
