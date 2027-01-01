import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Frame, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { chooseClassic } from './welcome.ts';
import { ownHome } from './ownhome.ts';

// Keyboard shortcuts in Kriya One's panel (0.4.11 KB1–KB5; web/shortcuts.js, web/shortcutsui.js): Tab (KB5) and F8
// start and send a voice message (Tab only from the page, the panel's buttons and the composer; Shift + Tab and Tab in
// other boxes, dialogs and canvas pages move the focus; a seen presenter's Tab runs once), Esc cancels it, Ctrl + ← / → switch canvas tabs (also from a canvas page), Alt + R toggles review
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
  await reopen(p);
}
/** The panel loaded again (signed in): what this browser keeps is read afresh. */
async function reopen(p: Page) {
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
  chooseClassic(HOME);
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', CLAUDE_CONFIG_DIR: path.join(ROOT, 'claude-never'), UPA_TMUX_SOCKET: SOCKET, KRIYA_ONE_HEALTH_MS: '0' };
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

describe('Tab talks (KB5)', { skip }, () => {
  const active = () => page.evaluate(() => { const a = document.activeElement; return a ? `${a.tagName}#${a.id}` : ''; });
  test('Tab from the page and from the panel\'s buttons starts a voice message, Tab sends it; F8 still does', { timeout: 60_000 }, async () => {
    await page.locator('#messages').click({ position: { x: 5, y: 5 } }).catch(() => {});
    await keyTalks('Tab', 'the page');
    await page.focus('#btn-talk');
    await keyTalks('Tab', 'the Talk button');
    await keyTalks('F8', 'the page (second key)');
  });

  test('Tab in the composer with text: records and sends, the text stays, no tab character', { timeout: 60_000 }, async () => {
    await page.fill('#input', 'half a thought');
    await page.focus('#input');
    await keyTalks('Tab', 'the composer with text');
    assert.equal(await page.inputValue('#input'), 'half a thought');
    assert.equal(await active(), 'TEXTAREA#input', 'the focus stays in the composer');
    await page.fill('#input', '');
  });

  test('founder 11:07: Tab in the composer with text starts recording and keeps the focus there; Tab again sends', { timeout: 60_000 }, async () => {
    await page.focus('#input');
    await page.keyboard.type('typed first');
    const n = (await takes()).length;
    await page.keyboard.press('Tab');
    await until('recording from the composer', async () => (await voiceState()) === 'rec');
    assert.equal(await active(), 'TEXTAREA#input', 'the focus is still in the composer (not the mic button)');
    assert.equal(await page.inputValue('#input'), 'typed first', 'no tab character, the text kept');
    await recorded();
    await page.keyboard.press('Tab');
    await until('Tab again sends', async () => sentSince(n));
    assert.equal(await active(), 'TEXTAREA#input');
    await settle();
    // Shift + Tab from the composer still moves the focus backward, and never talks.
    await page.focus('#input');
    await page.keyboard.press('Shift+Tab');
    await sleep(400);
    assert.equal(await voiceState(), 'idle');
    assert.notEqual(await active(), 'TEXTAREA#input', 'Shift + Tab left the composer');
    await page.fill('#input', '');
  });

  test('any bound key that types nothing works from the composer (Ctrl + Space here); a bound letter would type', { timeout: 60_000 }, async () => {
    await page.evaluate(async () => {
      const s = await import('/ui/shortcuts.js' as any);
      s.setShortcuts({ ...s.getShortcuts(), talk: { key: ' ', ctrl: true } });
    });
    await page.fill('#input', 'some text');
    await page.focus('#input');
    await keyTalks('Control+Space', 'the composer, Ctrl + Space');
    assert.equal(await active(), 'TEXTAREA#input');
    assert.equal(await page.inputValue('#input'), 'some text');
    await page.evaluate(async () => {
      const s = await import('/ui/shortcuts.js' as any);
      s.setShortcuts({ ...s.getShortcuts(), talk: { key: 'Tab' } });
    });
    await page.fill('#input', '');
  });

  test('Shift + Tab moves the focus and never talks; Tab in another text box or a dialog moves the focus', { timeout: 60_000 }, async () => {
    await page.focus('#btn-talk');
    await page.keyboard.press('Shift+Tab');
    await sleep(400);
    assert.equal(await voiceState(), 'idle', 'Shift + Tab never talks');
    assert.notEqual(await active(), 'BUTTON#btn-talk', 'Shift + Tab moved the focus');
    // A text box that is not the composer (inside a modal dialog: the Keyboard shortcuts dialog's checkbox and buttons).
    await page.click('#btn-more');
    await page.locator('.lp-menu [data-app="shortcuts"]').click();
    await page.locator('dialog.ks-dialog').waitFor();
    await page.locator('dialog.ks-dialog input.ks-sync').focus();
    const before = await active();
    await page.keyboard.press('Tab');
    await sleep(400);
    assert.equal(await voiceState(), 'idle', 'Tab in a dialog never talks');
    assert.notEqual(await active(), before, 'Tab moved the focus in the dialog');
    await page.locator('dialog.ks-dialog .k-dialog-acts button').last().click();
    await page.locator('dialog.ks-dialog').waitFor({ state: 'detached' });
    // An input of the panel outside the composer.
    await page.evaluate(() => {
      const i = Object.assign(document.createElement('input'), { id: 'kb5-other', value: 'x' });
      document.body.append(i, Object.assign(document.createElement('button'), { id: 'kb5-next', textContent: 'next' }));
    });
    await page.focus('#kb5-other');
    await page.keyboard.press('Tab');
    await sleep(400);
    assert.equal(await voiceState(), 'idle', 'Tab in another text box never talks');
    assert.equal(await active(), 'BUTTON#kb5-next', 'Tab moved the focus to the next control');
    await page.evaluate(() => (document.getElementById('kb5-other')?.remove(), document.getElementById('kb5-next')?.remove()));
  });

  test('Tab inside a canvas page keeps its focus navigation there', { timeout: 60_000 }, async () => {
    const frame: Frame = await until('the canvas page', async () => {
      const src = await page.locator('iframe.frame').getAttribute('src');
      if (!src || (await page.locator('iframe.frame.loading').count())) return null;
      const f = page.frames().find((x) => !x.isDetached() && x.url() === new URL(src, BASE).href);
      return f && (await f.evaluate(() => !!(window as any).__keys)) ? f : null;
    }, 30_000);
    assert.ok(!(await frame.evaluate(() => (window as any).__keys.keys.includes('Tab'))), 'the panel does not take Tab from canvas pages');
    const h1 = (await (await frame.$('#t'))!.boundingBox())!;
    await page.mouse.click(h1.x + 40, h1.y + h1.height / 2);
    await until('the focus in the canvas frame', () => page.evaluate(() => document.activeElement?.tagName === 'IFRAME'));
    await page.keyboard.press('Tab');
    await sleep(400);
    assert.equal(await voiceState(), 'idle', 'Tab in a canvas page never talks');
    assert.equal(await frame.evaluate(() => document.activeElement?.id), 'in', 'Tab moved to the page\'s text box');
    await page.locator('#messages').click({ position: { x: 5, y: 5 } }).catch(() => {});
  });

  test('a presenter this browser gets itself (seen): its Tab runs once; Tab Tab answers (the clicker\'s double press)', { timeout: 60_000 }, async () => {
    await page.evaluate(async () => (await import('/ui/clicker.js' as any)).noteClickerSeen());
    await page.locator('#messages').click({ position: { x: 5, y: 5 } }).catch(() => {});
    const starts = () => page.evaluate(() => (window as any).__states.filter((x: string) => x.startsWith('rec:')).length);
    await page.evaluate(() => ((window as any).__states = []));
    await page.keyboard.press('Tab');
    await until('recording from one press', async () => (await voiceState()) === 'rec');
    await sleep(600);
    assert.equal(await voiceState(), 'rec', 'one press: recording, not started and sent at once');
    const label = await page.evaluate(async () => (await import('/ui/voice.js' as any)).voice.target?.kind as string);
    assert.equal(label, 'assistant');
    await recorded();
    await page.keyboard.press('Tab');
    await until('sent', async () => (await voiceState()) !== 'rec');
    await settle();
    assert.ok((await starts()) >= 1);
    // The double press: about the item on screen.
    await page.keyboard.press('Tab');
    await sleep(60);
    await page.keyboard.press('Tab');
    await until('an answer take', async () => (await voiceState()) === 'rec');
    assert.notEqual(await page.evaluate(async () => (await import('/ui/voice.js' as any)).voice.target?.kind as string), 'Assistant', 'Tab Tab is the clicker\'s answer');
    await settle();
    await page.evaluate(() => localStorage.removeItem('upa.clicker.seen'));
    await reopen(page);
    await until('two canvas tabs again', () => page.evaluate(async () => (await import('/ui/app/state.js' as any)).S.canvas.items.length === 2));
  });

  test('KB7: a Kriya Host clicker that can\'t hold its presenter on ANOTHER machine leaves this keyboard\'s Tab alone; on this machine its copy still acts', { timeout: 90_000 }, async () => {
    // The founder's Mac: Tab moved the focus instead of talking. Any online Kriya Host clicker that says seize:false
    // (Windows, or a presenter node that is pointer and keys at once) made every browser's Tab a "local duplicate"
    // (web/clicker.js localDup), though only a browser on that machine can get the presenter's key twice.
    const hello = (seize: boolean, route: unknown, machine = 'Other PC') => page.evaluate(async ([seize, route, machine]) => {
      const { ORIGIN } = await import('/ui/app/api.js' as any);
      const r = route === 'here' ? { tab: ORIGIN, why: 'machine' } : route === 'foremost-here' ? { tab: ORIGIN, why: 'foremost' } : route;
      (await import('/ui/clicker.js' as any)).clickerFromHost({ type: 'hello', source: 'host', enabled: true, configured: true, seize, pointer: 'os', devices: [{ path: 'hid:1', name: 'Norwii N9S', vid: '3243', pid: '0122', kind: 'keys', grabbed: seize }] }, { machine, label: machine, route: r });
    }, [seize, route, machine] as const);
    const takesTab = () => page.evaluate(async () => (await import('/ui/clicker.js' as any)).clickerTakesKey({ type: 'keydown', key: 'Tab', code: 'Tab' }) as boolean);
    await page.locator('#messages').click({ position: { x: 5, y: 5 } }).catch(() => {});
    // Its presses go to a panel on that machine.
    await hello(false, { tab: 'a-tab-on-that-pc', why: 'machine' });
    assert.equal(await takesTab(), false, 'another machine\'s clicker never sends this browser a key');
    await keyTalks('Tab', 'the page, a non-seizing clicker on another machine');
    // No panel open on that machine: its presses come to this tab (foremost), its keys still land on that machine.
    await hello(false, 'foremost-here');
    assert.equal(await takesTab(), false, 'foremost: still another machine');
    await keyTalks('Tab', 'the page, another machine\'s clicker routed here');
    // A presenter key event that said seize:false, then a hello that holds the device: Tab is the keyboard's again.
    await page.evaluate(async () => (await import('/ui/clicker.js' as any)).clickerFromHost({ type: 'key', key: 'PageDown', code: 'KEY_PAGEDOWN', down: false, seize: false }, { machine: 'Mac', label: 'Mac', mine: false }));
    await hello(true, 'here', 'Mac');
    assert.equal(await takesTab(), false, 'a hello that holds the presenter clears the old seize:false');
    await keyTalks('Tab', 'the page, the clicker now held');
    // This machine's own non-seizing clicker (Windows): the bridge's copy acts, the browser's Tab is skipped (as before).
    await hello(false, 'here', 'This PC');
    assert.equal(await takesTab(), true, 'this machine\'s non-seizing clicker: its copy acts');
    await reopen(page);
    await until('two canvas tabs again', () => page.evaluate(async () => (await import('/ui/app/state.js' as any)).S.canvas.items.length === 2));
  });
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
    assert.match(await row('talk').locator('.ks-key').innerText(), /Tab/);
    assert.match(await row('talk2').locator('.ks-key').innerText(), /F8/);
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

  test('0.4.12 KB2: a clicker cell opens Settings → Clicker at that action\'s buttons; one with none starts Learn with it chosen', { timeout: 60_000 }, async () => {
    await open();
    await page.locator('dialog.ks-dialog tr[data-action="prev"] button.ks-clk').click();
    const set = page.locator('dialog.settings');
    await set.waitFor();
    assert.equal(await page.locator('dialog.ks-dialog').count(), 0, 'the table closed');
    const hit = set.locator('.cl-row.cl-row--focus');
    await hit.first().waitFor();
    assert.deepEqual(await hit.evaluateAll((rows) => [...new Set(rows.map((r) => (r as HTMLElement).dataset.action))]), ['prev']);
    assert.equal(await page.evaluate(() => !!document.activeElement?.closest('.cl-row--focus')), true, 'the focus is on its row');
    if (SHOTS) {
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await page.evaluate((t) => (window as any).TSKit?.setMode?.(t), theme);
        await sleep(200);
        await set.screenshot({ path: path.join(SHOTS, `bindings-clicker-focus-${theme}.png`) });
      }
      await page.emulateMedia({ colorScheme: 'light' });
      await page.evaluate(() => (window as any).TSKit?.setMode?.('system'));
    }
    // Back to the one table from there (Settings → Clicker → Keyboard shortcuts…).
    await set.locator('.cl-kbd button').click();
    await page.locator('dialog.ks-dialog').waitFor();
    // Review mode has no clicker button by default: its cell offers to add one.
    const add = page.locator('dialog.ks-dialog tr[data-action="reviewmode"] button.ks-clk');
    assert.match(await add.innerText(), /add/i);
    await add.click();
    await set.waitFor();
    assert.match(await set.locator('.cl-focusnote').innerText(), /Review mode/);
    await set.locator('.cl-learn button', { hasText: 'Learn a button' }).click();
    await page.keyboard.press('F9');
    const what = set.locator('.cl-got select[aria-label="What it does"]');
    await what.waitFor();
    assert.equal(await what.inputValue(), 'reviewmode', 'the action is already chosen');
    await set.locator('.cl-learn button', { hasText: 'Cancel' }).click();
    await page.keyboard.press('Escape');
    await set.waitFor({ state: 'detached' });
    // A press on the learn screen is a clicker's (this browser has "seen" one): forget it for the tests after this.
    await page.evaluate(() => localStorage.removeItem('upa.clicker.seen'));
    await reopen(page);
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
    await page.keyboard.press('Tab');
    await sleep(500);
    assert.equal(await voiceState(), 'idle', 'Tab is no talk key any more');
    await keyTalks('F8', 'the second key, kept');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('upa.shortcuts.map') ?? 'null')?.overrides?.talk?.key), 'F2');
    await open();
    await page.locator('dialog.ks-dialog button', { hasText: 'Reset all' }).click();
    assert.match(await page.locator('dialog.ks-dialog tr[data-action="talk"] .ks-key').innerText(), /Tab/);
    await close();
    await page.locator('#messages').click({ position: { x: 5, y: 5 } }).catch(() => {});
    await keyTalks('Tab', 'after reset');
  });

  test('"F8 only (Tab moves the focus)": the accessibility way back; the hints follow', { timeout: 60_000 }, async () => {
    assert.match((await page.getAttribute('#btn-talk', 'title')) ?? '', /Tab or F8/);
    await open();
    await page.locator('dialog.ks-dialog button.ks-f8only').click();
    assert.match(await page.locator('dialog.ks-dialog tr[data-action="talk"] .ks-key').innerText(), /F8/);
    assert.match(await page.locator('dialog.ks-dialog tr[data-action="talk2"] .ks-key').innerText(), /Not set/);
    if (SHOTS) await page.locator('dialog.ks-dialog').screenshot({ path: path.join(SHOTS, 'shortcuts-f8only-light.png') });
    await close();
    assert.match((await page.getAttribute('#btn-talk', 'title')) ?? '', /\(F8, or press the clicker\)/);
    await page.focus('#btn-talk');
    await page.keyboard.press('Tab');
    await sleep(400);
    assert.equal(await voiceState(), 'idle', 'Tab moves the focus again');
    assert.notEqual(await page.evaluate(() => document.activeElement?.id), 'btn-talk');
    await page.locator('#messages').click({ position: { x: 5, y: 5 } }).catch(() => {});
    await keyTalks('F8', 'F8 only');
    await open();
    await page.locator('dialog.ks-dialog button', { hasText: 'Reset all' }).click();
    await close();
  });

  test('a v1 map (dev.4) with the old default: Tab added, F8 kept; a custom key stays alone', { timeout: 60_000 }, async () => {
    await page.evaluate(() => localStorage.setItem('upa.shortcuts.map', JSON.stringify({ v: 1, overrides: { repeat: { key: 'F4' } } })));
    await reopen(page);
    let m = await page.evaluate(async () => (await import('/ui/shortcuts.js' as any)).getShortcuts());
    assert.equal(m.talk.key, 'Tab');
    assert.equal(m.talk2.key, 'F8');
    await page.evaluate(() => localStorage.setItem('upa.shortcuts.map', JSON.stringify({ v: 1, overrides: { talk: { key: 'F2' } } })));
    await reopen(page);
    m = await page.evaluate(async () => (await import('/ui/shortcuts.js' as any)).getShortcuts());
    assert.equal(m.talk.key, 'F2');
    assert.equal(m.talk2, null);
    await page.evaluate(() => localStorage.removeItem('upa.shortcuts.map'));
    await reopen(page);
  });

  test('0.4.12 upgrade: a 0.4.11 browser (its shortcuts, clicker map, tip state) and a 0.4.11 synced copy load unchanged', { timeout: 60_000 }, async () => {
    // As 0.4.11 wrote them: localStorage (web/shortcuts-map.js save, web/clicker-map.js saveBindings, the nudge) and
    // $UPA_HOME/state/shortcuts.json (server/shortcuts.ts write).
    const SHORTCUTS = '{"v":2,"overrides":{"talk":{"key":"F2"},"talk2":null,"reviewmode":{"key":"m","alt":true},"repeat":{"key":"F4"}}}';
    const CLICKER = '{"v":3,"bindings":[{"input":{"type":"key","key":"PageUp"},"gesture":"press","action":"prev"},{"input":{"type":"key","key":"PageDown"},"gesture":"press","action":"next"},{"input":{"type":"key","key":"Tab"},"gesture":"press","action":"talk"},{"input":{"type":"key","key":"F8"},"gesture":"press","action":"talk","global":true}]}';
    const NUDGE = '{"day":"2026-12-04","mouse":4,"shownDay":"2026-12-04","never":true}';
    await page.evaluate(([a, b, c]) => (localStorage.setItem('upa.shortcuts.map', a), localStorage.setItem('upa.clicker.map', b), localStorage.setItem('upa.shortcuts.nudge', c)), [SHORTCUTS, CLICKER, NUDGE]);
    await reopen(page);
    const m = await page.evaluate(async () => (await import('/ui/shortcuts.js' as any)).getShortcuts());
    assert.equal(m.talk.key, 'F2');
    assert.equal(m.talk2, null);
    assert.deepEqual(m.reviewmode, { key: 'm', alt: true });
    assert.equal(m.repeat.key, 'F4');
    await open();
    const row = (a: string) => page.locator(`dialog.ks-dialog tr[data-action="${a}"]`);
    assert.match(await row('talk').locator('.ks-key').innerText(), /F2/);
    assert.match(await row('reviewmode').locator('.ks-key').innerText(), /Alt[\s\S]*M/);
    assert.match(await row('next').locator('.ks-clicker').innerText(), /PageDown/);
    await close();
    assert.deepEqual(await page.evaluate(() => ['upa.shortcuts.map', 'upa.clicker.map', 'upa.shortcuts.nudge'].map((k) => localStorage.getItem(k))), [SHORTCUTS, CLICKER, NUDGE], 'nothing rewritten');
    // A 0.4.11 synced copy on the server: every browser starts from it, as before.
    fs.writeFileSync(path.join(HOME, 'state', 'shortcuts.json'), `${JSON.stringify({ v: 2, overrides: { repeat: { key: 'F6' } }, at: '2026-12-04T10:00:00.000Z' }, null, 2)}\n`);
    await reopen(page);
    await until('the synced copy', () => page.evaluate(async () => (await import('/ui/shortcuts.js' as any)).getShortcuts().repeat?.key === 'F6'));
    assert.equal(await page.evaluate(async () => (await import('/ui/shortcuts.js' as any)).syncOn()), true);
    fs.rmSync(path.join(HOME, 'state', 'shortcuts.json'));
    await page.evaluate(() => ['upa.shortcuts.map', 'upa.clicker.map', 'upa.shortcuts.nudge'].forEach((k) => localStorage.removeItem(k)));
    await reopen(page);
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
    assert.match(await tip.innerText(), /Tab.*F8/s);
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

  test('0.4.12 KB3: the mouse on Send counts too (a take started otherwise, sent with the mouse); a take counts once', { timeout: 90_000 }, async () => {
    await page.evaluate(() => localStorage.removeItem('upa.shortcuts.nudge'));
    const sendTakes = async (n: number) => {
      for (let i = 0; i < n; i++) {
        await page.evaluate(() => (window as any).kriyaVoice.start('other'));
        await until('recording', async () => (await voiceState()) === 'rec');
        await recorded();
        await page.click('#send');
        await until('sent', async () => (await voiceState()) !== 'rec');
        await settle();
      }
    };
    await sendTakes(2);
    assert.equal(await page.locator('.ks-nudge:popover-open').count(), 0, 'not after two');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('upa.shortcuts.nudge') ?? '{}').mouse), 2, 'one per take');
    await sendTakes(1);
    const tip = page.locator('.ks-nudge:popover-open');
    await tip.waitFor();
    assert.match(await tip.innerText(), /Tab/);
    await tip.locator('.ks-nudge-x').click();
    await tip.waitFor({ state: 'hidden' });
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
