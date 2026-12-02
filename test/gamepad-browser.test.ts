import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// The gamepad in the real panel (headless Chromium, item 98), with a fake navigator.getGamepads: a standard-mapping pad
// whose buttons and sticks the test moves. Through it: scroll the chat (left stick) and the canvas (right stick, and the
// triggers), switch tabs (LB / RB), review mode (Y), start + cancel a dictation (A, B), start + submit one (A, X),
// approve by holding Menu (a tap only hints), the legend (Guide) and the remap screen (Settings → Gamepad); desktop and
// phone, light and dark (screenshots to $SCREENSHOT_DIR when set). Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-gamepad-browser-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'gamepad-browser-token';
const SHOTS = process.env.SCREENSHOT_DIR ?? '';
const HEARD = 'make the cards a little bigger please';
const B = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, View: 8, Start: 9, L3: 10, R3: 11, Up: 12, Down: 13, Left: 14, Right: 15, Guide: 16 };

let server: ChildProcess;
let asr: http.Server;
let browser: Browser;
let ctx: BrowserContext;
let page: Page;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 10_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v as NonNullable<T>;
    } catch (e) {
      last = e;
    }
    await sleep(80);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${(last as Error).message}` : ''}`);
}
const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return (await r.json()) as any;
};
const state = async () => (await (await fetch(`${BASE}/api/state`)).json()) as any;
const inbox = (): any[] => {
  try {
    return JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'state.json'), 'utf8')).inbox ?? [];
  } catch {
    return [];
  }
};
const shot = async (p: Page, name: string) => SHOTS && (await p.screenshot({ path: path.join(SHOTS, name) }));
const voiceState = (p: Page) => p.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state);
const reviewing = (p: Page) => p.evaluate(() => document.body.classList.contains('review'));
const chatTop = (p: Page) => p.evaluate(() => document.getElementById('messages')!.scrollTop);
const activeTab = (p: Page) => p.locator('#item-tabs > button.active .t').textContent();
const toastText = (p: Page) => p.locator('#toast').textContent();
/** The canvas page's own scroll position (it is cross-origin: Playwright reads it inside the frame). */
async function canvasY(p: Page, itemId: string) {
  const f = p.frames().find((x) => x.url().includes(`/canvas/${itemId}/`));
  return f ? f.evaluate(() => scrollY) : -1;
}

/** The fake pad, installed before the panel's scripts run. */
const FAKE_PAD = () => {
  const w = window as any;
  w.__pad = {
    id: 'Fake GP400 pad (STANDARD GAMEPAD Vendor: 045e Product: 028e)', index: 0, connected: true, mapping: 'standard', timestamp: 0,
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
  };
  w.__padOn = false;
  w.__reads = 0; // how often the page read the pad (item 99: never while Kriya isn't in use)
  Object.defineProperty(Navigator.prototype, 'getGamepads', { configurable: true, value: () => (w.__reads++, [w.__padOn ? w.__pad : null, null, null, null]) });
  w.__btn = (i: number, v: number) => Object.assign(w.__pad.buttons[i], { pressed: v > 0.5, touched: v > 0, value: v });
  w.__axis = (i: number, v: number) => (w.__pad.axes[i] = v);
  w.__connect = () => {
    w.__padOn = true;
    const e: any = new Event('gamepadconnected');
    e.gamepad = w.__pad;
    dispatchEvent(e);
  };
};

/** The pad's controls for one page. */
function padOf(p: Page) {
  const btn = (i: number, v: number) => p.evaluate(([i, v]) => (window as any).__btn(i, v), [i, v]);
  const axis = (i: number, v: number) => p.evaluate(([i, v]) => (window as any).__axis(i, v), [i, v]);
  return {
    connect: () => p.evaluate(() => (window as any).__connect()),
    btn,
    axis,
    async tap(i: number, ms = 150) {
      await btn(i, 1);
      await sleep(ms);
      await btn(i, 0);
      await sleep(120);
    },
    async hold(i: number, ms: number, during?: () => Promise<void>) {
      await btn(i, 1);
      if (during) await during();
      await sleep(ms);
      await btn(i, 0);
      await sleep(150);
    },
    async tilt(i: number, v: number, ms: number) {
      await axis(i, v);
      await sleep(ms);
      await axis(i, 0);
      await sleep(80);
    },
  };
}

const tall = (title: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<style>:root{color-scheme:light dark}body{margin:0;font:18px/1.6 system-ui,sans-serif}section{padding:32px 48px;border-bottom:1px solid #8884}</style></head>
<body><h1 style="padding:24px 48px;margin:0">${title}</h1>${Array.from({ length: 40 }, (_, i) => `<section><h2>Section ${i + 1}</h2><p>Offer details, terms and pictures for part ${i + 1}.</p></section>`).join('')}</body></html>`;

let a = '';
let b = '';

before(async () => {
  if (skip) return;
  asr = http.createServer((req, res) => {
    if (req.url === '/health') return void res.end('ok');
    if (req.url?.startsWith('/v1/transcribe')) {
      req.resume();
      req.on('end', () => (res.writeHead(200, { 'content-type': 'application/json' }), res.end(JSON.stringify({ text: HEARD }))));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => asr.listen(0, '127.0.0.1', r));
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  // A long chat, so it scrolls.
  const now = Date.now();
  const lines = Array.from({ length: 40 }, (_, i) => JSON.stringify({ id: `m-${i}`, ts: new Date(now - (40 - i) * 60_000).toISOString(), role: i % 2 ? 'assistant' : 'user', text: `${i % 2 ? 'Here is what I found for' : 'Please look at'} part ${i + 1}: the offers, the prices and the pictures, with a few lines of detail so each message takes some room.` }));
  fs.writeFileSync(path.join(HOME, 'state', 'chat.jsonl'), lines.join('\n') + '\n');
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-gptest-${PORT}`, UPA_ASR_URL: `http://127.0.0.1:${(asr.address() as any).port}`, UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
  await ctx.grantPermissions(['microphone'], { origin: BASE });
  await ctx.addInitScript(FAKE_PAD);
  page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  a = (await agent('canvas_show', { title: 'Spring offers', html: tall('Spring offers') })).item_id;
  b = (await agent('canvas_show', { title: 'Launch checklist', html: tall('Launch checklist') })).item_id;
  await page.goto(BASE);
  await page.waitForSelector('#messages .msg', { state: 'attached' });
  await page.waitForSelector('iframe.frame');
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  asr?.close();
  spawnSync('tmux', ['-L', `upa-gptest-${PORT}`, 'kill-server']);
});

describe('the gamepad in Chromium', { skip }, () => {
  test('connects with a toast; the sticks scroll the chat and the canvas, the triggers fast', { timeout: 60_000 }, async () => {
    const pad = padOf(page);
    await pad.connect();
    await until('the connect toast', () => toastText(page).then((t) => t?.startsWith('Gamepad connected: Fake GP400 pad')));
    // The focused item is B (shown last); scroll it from the top.
    await until('B on screen', async () => (await activeTab(page)) === 'Launch checklist');
    await until('B\'s page', async () => (await canvasY(page, b)) === 0);

    await page.evaluate(() => (document.getElementById('messages')!.scrollTop = 0));
    const chat0 = await chatTop(page);
    await pad.tilt(1, 1, 500); // left stick down
    const chat1 = await chatTop(page);
    assert.ok(chat1 - chat0 > 200, `the chat scrolled down (${chat0} → ${chat1})`);
    assert.equal(await canvasY(page, b), 0, 'the canvas did not move');
    await pad.tilt(1, -1, 250);
    assert.ok((await chatTop(page)) < chat1, 'and back up');

    // Inside the dead zone: nothing moves.
    const still = await chatTop(page);
    await pad.tilt(1, 0.12, 300);
    assert.equal(await chatTop(page), still, 'a resting stick does nothing');

    await pad.tilt(3, 1, 500); // right stick down
    const y1 = await until('the canvas scrolled', async () => ((await canvasY(page, b)) > 200 ? canvasY(page, b) : 0));
    assert.equal(await chatTop(page), still, 'the chat did not move');
    // A trigger pulled all the way scrolls faster than the stick did in the same time.
    await pad.btn(B.RT, 1);
    await sleep(500);
    await pad.btn(B.RT, 0);
    await sleep(150);
    const y2 = await canvasY(page, b);
    assert.ok(y2 - y1 > y1 * 1.3, `RT scrolls fast (${y1} → ${y2})`);
    await pad.btn(B.LT, 1);
    await sleep(400);
    await pad.btn(B.LT, 0);
    await sleep(150);
    assert.ok((await canvasY(page, b)) < y2, 'LT scrolls up');
  });

  test('LB / RB switch canvas tabs; Y enters and leaves review mode; the right stick scrolls the reviewed item', { timeout: 60_000 }, async () => {
    const pad = padOf(page);
    await pad.tap(B.LB);
    await until('LB: previous tab', async () => (await activeTab(page)) === 'Spring offers');
    await pad.tap(B.RB);
    await until('RB: next tab', async () => (await activeTab(page)) === 'Launch checklist');
    await pad.tap(B.RB);
    await until('RB wraps around', async () => (await activeTab(page)) === 'Spring offers');

    await pad.tap(B.Y);
    await until('Y: review mode', () => reviewing(page));
    assert.equal((await state()).canvas.review.on, true);
    await until('A\'s page', async () => (await canvasY(page, a)) >= 0);
    const y0 = await canvasY(page, a);
    await pad.tilt(3, 1, 400);
    await until('the reviewed item scrolled', async () => (await canvasY(page, a)) > y0 + 150);
    await pad.tilt(3, -1, 600);
    await until('and back up', async () => (await canvasY(page, a)) < y0 + 150);
  });

  test('A starts a dictation, B cancels it (nothing sent); A then X sends it', { timeout: 60_000 }, async () => {
    const pad = padOf(page);
    assert.equal(await reviewing(page), true, 'still in review mode: talking about the item');
    const before = inbox().length;
    await pad.tap(B.A);
    await until('listening', async () => (await voiceState(page)) === 'rec');
    assert.match((await page.locator('#voice-overlay').textContent()) ?? '', /Spring offers/, 'about the item under review');
    // RB mid-sentence switches nothing.
    await pad.tap(B.RB);
    assert.equal(await page.locator('.review-ctl .rc-title .t').textContent(), 'Spring offers');
    await sleep(1200);
    await pad.tap(B.B);
    await until('cancelled', async () => (await voiceState(page)) === 'idle');
    await sleep(1500);
    assert.equal(inbox().filter((i) => i.text.includes(HEARD)).length, 0, 'B sent nothing');
    assert.equal(await reviewing(page), true, 'B cancelled the take, not review mode');
    assert.equal(inbox().length, before);

    await pad.tap(B.A);
    await until('listening again', async () => (await voiceState(page)) === 'rec');
    await until('the live transcript', () => page.locator('#voice-overlay .vo-live').textContent().then((t) => t === HEARD), 15_000);
    await pad.tap(B.X);
    await until('the note in the inbox', () => inbox().find((i) => i.from.startsWith(`canvas ${a} "Spring offers"`) && i.text.startsWith(HEARD)), 15_000);
    await until('idle again', async () => (await voiceState(page)) === 'idle');
  });

  test('push to talk: A held sends on release', { timeout: 60_000 }, async () => {
    const pad = padOf(page);
    const n = inbox().filter((i) => i.text.startsWith(HEARD)).length;
    await pad.btn(B.A, 1);
    await until('listening', async () => (await voiceState(page)) === 'rec');
    await until('the live transcript', () => page.locator('#voice-overlay .vo-live').textContent().then((t) => t === HEARD), 15_000);
    await pad.btn(B.A, 0);
    await until('sent on release', () => inbox().filter((i) => i.text.startsWith(HEARD)).length > n, 15_000);
    await until('idle again', async () => (await voiceState(page)) === 'idle');
  });

  test('approve: a tap of Menu only hints; a 1 s hold fills the ring and approves', { timeout: 60_000 }, async () => {
    const pad = padOf(page);
    await agent('request_approval', { title: 'Publish the spring offers page', item_id: a });
    await page.locator('.review-approval').waitFor();
    await pad.tap(B.Start, 150);
    await until('the hint', () => toastText(page).then((t) => t === 'Hold Menu ≡ for 1 s to approve'));
    await sleep(500);
    assert.equal(inbox().filter((i) => i.text.includes('Publish the spring offers page') && i.text.includes('APPROVED')).length, 0, 'a tap approves nothing');
    // D-pad focus on the bar's Approve and A: still not one press.
    for (let i = 0; i < 8 && !(await page.evaluate(() => /^Approve$/.test(document.querySelector('.gp-focus')?.textContent?.trim() ?? ''))); i++) await pad.tap(B.Right);
    assert.equal(await page.locator('.review-approval .gp-focus').textContent(), 'Approve', 'the focus ring on Approve');
    await pad.tap(B.A);
    await until('A on Approve hints too', () => toastText(page).then((t) => t === 'Hold Menu ≡ for 1 s to approve'));
    assert.equal(inbox().filter((i) => i.text.includes('APPROVED')).length, 0);
    await pad.tap(B.B); // B drops the focus ring
    assert.equal(await page.locator('.gp-focus').count(), 0);

    await pad.hold(B.Start, 1300, async () => {
      await sleep(450);
      const p = Number(await page.locator('.gp-hold').evaluate((e) => getComputedStyle(e).getPropertyValue('--p')));
      assert.ok(p > 15 && p < 90, `the ring is filling (${p}%)`);
      assert.match((await page.locator('.gp-hold').textContent()) ?? '', /Approve · keep holding/);
      await shot(page, 'desktop-light-hold-approve.png');
    });
    await until('approved', () => inbox().find((i) => i.text.includes('Publish the spring offers page') && i.text.includes('APPROVED')));
  });

  test('the legend (Guide) and the remap screen; screenshots desktop + phone, light + dark', { timeout: 120_000 }, async () => {
    const pad = padOf(page);
    await pad.tap(B.Y);
    await until('out of review mode', async () => !(await reviewing(page)));
    await pad.tap(B.Guide);
    await page.locator('.gp-legend').waitFor();
    const legend = (await page.locator('.gp-legend').textContent()) ?? '';
    for (const s of ['Scroll the chat', 'Scroll the canvas', 'Approve (hold 1 s)', 'Previous canvas tab', 'Remap buttons']) assert.ok(legend.includes(s), s);
    await shot(page, 'desktop-light-legend.png');
    await page.emulateMedia({ colorScheme: 'dark' });
    await sleep(200);
    await shot(page, 'desktop-dark-legend.png');
    await page.emulateMedia({ colorScheme: 'light' });
    await pad.tap(B.B);
    await until('B closes the legend', async () => !(await page.locator('.gp-legend').count()));

    // Open it again and reach "Remap buttons" with the D-pad, A presses it: Settings opens at Gamepad.
    await pad.tap(B.L3);
    await page.locator('.gp-legend').waitFor();
    for (let i = 0; i < 8 && !(await page.locator('.gp-legend .gp-remap.gp-focus').count()); i++) await pad.tap(i < 2 ? B.Down : B.Left);
    assert.equal(await page.locator('.gp-legend .gp-remap.gp-focus').count(), 1, 'the focus ring on Remap buttons');
    await pad.tap(B.A);
    await page.locator('dialog.settings [data-sec="gamepad"]').waitFor();
    assert.match((await page.locator('.gp-status').textContent()) ?? '', /Connected: Fake GP400 pad/);
    // Remap "Submit" to the right stick click: Change (pressed with A on its row), then R3.
    const row = page.locator('.gp-maprow[data-action="send"]');
    await row.locator('.gp-change').click();
    await until('waiting for a button', () => row.locator('.gp-wait').count());
    await shot(page, 'desktop-light-remap.png');
    await pad.tap(B.R3);
    await until('R3 is Submit now', async () => (await row.locator('.gp-btn').textContent()) === 'R3');
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('upa.gamepad.map')!).buttons['11']), 'send', 'saved in this browser');
    assert.equal(await page.locator('.gp-maprow[data-action="send"] .gp-btn').count(), 1, 'X no longer submits');
    await page.emulateMedia({ colorScheme: 'dark' });
    await sleep(200);
    await shot(page, 'desktop-dark-remap.png');
    await page.emulateMedia({ colorScheme: 'light' });
    // The sticks scroll the dialog; B closes it.
    await pad.tap(B.B);
    await until('B closes Settings', async () => !(await page.locator('dialog.settings').count()));

    // Phone, light and dark: the legend and the remap screen.
    for (const scheme of ['light', 'dark'] as const) {
      const pc = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: scheme });
      await pc.addInitScript(FAKE_PAD);
      const ph = await pc.newPage();
      ph.on('pageerror', (e) => console.error('phone page error:', e.message));
      await ph.goto(BASE);
      await ph.waitForSelector('#messages .msg', { state: 'attached' });
      const pp = padOf(ph);
      await pp.connect();
      await sleep(200);
      await pp.tap(B.Guide);
      await ph.locator('.gp-legend').waitFor();
      const card = (await ph.locator('.gp-legend-card').boundingBox())!;
      assert.ok(card.x >= 0 && card.x + card.width <= 390, 'the legend fits the phone');
      await shot(ph, `phone-${scheme}-legend.png`);
      await ph.locator('.gp-remap').tap();
      await ph.locator('dialog.settings [data-sec="gamepad"]').waitFor();
      await sleep(300);
      for (const sel of ['.gp-change', '.gp-opts .seg button', '.gp-onoff .seg button']) {
        const bb = await ph.locator(sel).first().boundingBox();
        if (bb) assert.ok(bb.height >= 44, `${sel} is a 44 px target`);
      }
      const doc = await ph.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(doc <= 390, 'no sideways scrolling');
      await shot(ph, `phone-${scheme}-remap.png`);
      await pc.close();
    }
  });
});

// Item 99: the pad is read only while the panel is really in use. Kriya Desktop tells the page its window state
// ('upa-desk-window' here, as its preload dispatches it); a game in another window must never reach Kriya.
describe('the gamepad leaves games alone (item 99)', { skip }, () => {
  const reads = (p: Page) => p.evaluate(() => (window as any).__reads as number);
  const deskWindow = (p: Page, w: Record<string, boolean>) => p.evaluate((w) => dispatchEvent(new CustomEvent('upa-desk-window', { detail: w })), w);
  const UP = { focused: true, visible: true, minimized: false, dot: false, game: false, paused: false };
  const polling = (p: Page) => p.evaluate(async () => (await import('/ui/gamepad.js' as any)).padStatus().polling);

  test('game mode / the dot / minimised / not focused: the polling stops; nothing the pad does reaches Kriya', { timeout: 60_000 }, async () => {
    const pad = padOf(page);
    await until('polling while in use', () => polling(page));
    for (const w of [{ ...UP, dot: true, game: true }, { ...UP, dot: true }, { ...UP, minimized: true }, { ...UP, focused: false }]) {
      await deskWindow(page, w);
      await until(`stopped for ${JSON.stringify(w)}`, async () => !(await polling(page)), 2000);
      const n = await reads(page);
      await page.evaluate(() => (document.getElementById('messages')!.scrollTop = 0));
      // Play: the sticks, A, Y, a bumper, Menu held past the approve time.
      await pad.tilt(1, 1, 300);
      await pad.tap(B.A);
      await pad.tap(B.RB);
      await pad.hold(B.Start, 1200);
      assert.equal(await reads(page), n, `the pad was not read at all (${JSON.stringify(w)})`);
      assert.equal(await chatTop(page), 0, 'the chat did not scroll');
      assert.equal(await voiceState(page), 'idle', 'no dictation started');
      assert.equal(await page.locator('.gp-hold').count(), 0, 'no hold ring');
    }
    await deskWindow(page, UP);
    await until('polling again', () => polling(page));
    assert.ok((await reads(page)) > 0);
  });

  test('back in use: buttons still held from the game wait for their release (no stray presses); then the pad works', { timeout: 60_000 }, async () => {
    const pad = padOf(page);
    await deskWindow(page, { ...UP, game: true, dot: true });
    await until('stopped', async () => !(await polling(page)));
    // The user is holding A and Menu in the game when Kriya comes back.
    await pad.btn(B.A, 1);
    await pad.btn(B.Start, 1);
    await deskWindow(page, UP);
    await until('polling again', () => polling(page));
    await sleep(1500);
    assert.equal(await voiceState(page), 'idle', 'A held from the game started nothing');
    assert.equal(await page.locator('.gp-hold').count(), 0, 'Menu held from the game is no approve');
    await pad.btn(B.Start, 0);
    await pad.btn(B.A, 0);
    await sleep(150);
    // A fresh press works.
    await pad.tap(B.A);
    await until('listening', async () => (await voiceState(page)) === 'rec');
    await pad.tap(B.B);
    await until('cancelled', async () => (await voiceState(page)) === 'idle');
  });

  test('the window loses the focus (a game in Chrome in front): stopped, inside Kriya Desktop or not', { timeout: 30_000 }, async () => {
    await page.evaluate(() => {
      (window as any).__hasFocus = Document.prototype.hasFocus;
      Document.prototype.hasFocus = () => false;
      dispatchEvent(new Event('blur'));
    });
    try {
      await until('stopped on blur', async () => !(await polling(page)), 2000);
      const n = await reads(page);
      await padOf(page).tap(B.A);
      await sleep(300);
      assert.equal(await reads(page), n, 'not read without the focus');
      assert.equal(await voiceState(page), 'idle');
    } finally {
      await page.evaluate(() => {
        Document.prototype.hasFocus = (window as any).__hasFocus;
        dispatchEvent(new Event('focus'));
      });
    }
    await until('polling with the focus back', () => polling(page));
  });

  test('Settings → Gamepad: Gamepad control off stops it for good (saved); on again', { timeout: 30_000 }, async () => {
    // Settings → Gamepad, the way the legend's Remap buttons opens it.
    await padOf(page).tap(B.Guide);
    await page.locator('.gp-remap').click();
    await page.locator('dialog.settings [data-sec="gamepad"]').waitFor();
    await page.locator('.gp-onoff .seg button', { hasText: 'Off' }).click();
    await until('stopped', async () => !(await polling(page)), 2000);
    assert.match((await page.locator('.gp-status').textContent()) ?? '', /Gamepad control is off/);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('upa.gamepad.map')!).enabled), false, 'saved');
    await page.reload();
    await page.waitForSelector('#messages .msg', { state: 'attached' });
    await sleep(500);
    assert.equal(await polling(page), false, 'still off after a reload');
    assert.equal(await reads(page), 0, 'the pad is never read');
    await page.evaluate(async () => (await import('/ui/gamepad.js' as any)).setPadEnabled(true));
    await padOf(page).connect();
    await until('polling when on again', () => polling(page));
  });
});

// Item 101: Kriya Desktop reads the pad's PS / Guide button itself (it wakes and hides Kriya with no mouse); the panel
// leaves that button alone. A pad that comes back after sleeping is shown to the page only once a button is pressed in
// it: that first press counts. The Gamepad control on / off is passed to Kriya Desktop (its wake button follows it).
describe('the PS button wakes Kriya Desktop; the first press after a reconnect (item 101)', { skip }, () => {
  const deskWindow = (p: Page, w: Record<string, boolean>) => p.evaluate((w) => dispatchEvent(new CustomEvent('upa-desk-window', { detail: w })), w);
  const UP = { focused: true, visible: true, minimized: false, dot: false, game: false, paused: false };
  const polling = (p: Page) => p.evaluate(async () => (await import('/ui/gamepad.js' as any)).padStatus().polling);
  const legendOpen = (p: Page) => p.locator('.gp-legend').count();

  test('padWake: Guide does nothing in the panel (Kriya Desktop has it); without padWake it is the legend', { timeout: 30_000 }, async () => {
    const pad = padOf(page);
    await deskWindow(page, { ...UP, padWake: true });
    await until('polling', () => polling(page));
    await pad.tap(B.Guide);
    await sleep(400);
    assert.equal(await legendOpen(page), 0, 'no legend: the press woke or hid Kriya, nothing else');
    await pad.tap(B.L3);
    await page.locator('.gp-legend').waitFor();
    await pad.tap(B.B);
    await until('closed', async () => !(await legendOpen(page)));
    await deskWindow(page, UP);
    await pad.tap(B.Guide);
    await page.locator('.gp-legend').waitFor();
    await pad.tap(B.B);
    await until('closed again', async () => !(await legendOpen(page)));
  });

  test('the pad sleeps and comes back while Kriya is in front: the press that shows it counts (A starts the dictation)', { timeout: 30_000 }, async () => {
    const pad = padOf(page);
    await deskWindow(page, { ...UP, padWake: true });
    await until('polling', () => polling(page));
    await page.evaluate(() => ((window as any).__padOn = false)); // asleep
    await until('disconnected', async () => /disconnected/.test((await toastText(page)) ?? ''));
    await sleep(400);
    // The browser hands the pad over on a press of A: the first snapshot already has A down.
    await pad.btn(B.A, 1);
    await pad.connect();
    await until('A started the dictation', async () => (await voiceState(page)) === 'rec', 3000);
    await pad.btn(B.A, 0);
    await sleep(150);
    await pad.tap(B.B);
    await until('cancelled', async () => (await voiceState(page)) === 'idle');
    // The same when it just shows up in getGamepads() (no event), while the pad has been polled for a while.
    await page.evaluate(() => ((window as any).__padOn = false));
    await sleep(400);
    await pad.btn(B.A, 1);
    await page.evaluate(() => ((window as any).__padOn = true));
    await until('A started the dictation again', async () => (await voiceState(page)) === 'rec', 3000);
    await pad.btn(B.A, 0);
    await sleep(150);
    await pad.tap(B.B);
    await until('cancelled again', async () => (await voiceState(page)) === 'idle');
  });

  test('back from game mode with a button held as the pad shows up: still waits (b24 holds)', { timeout: 30_000 }, async () => {
    const pad = padOf(page);
    await deskWindow(page, { ...UP, game: true, dot: true, visible: false, padWake: true });
    await until('stopped', async () => !(await polling(page)));
    await page.evaluate(() => ((window as any).__padOn = false)); // it slept during the game
    await pad.btn(B.A, 1); // and A is held in the game as the PS press brings Kriya back
    await page.evaluate(() => ((window as any).__padOn = true));
    await deskWindow(page, { ...UP, padWake: true });
    await until('polling again', () => polling(page));
    await sleep(1200);
    assert.equal(await voiceState(page), 'idle', 'A held from the game started nothing');
    assert.doesNotMatch((await toastText(page)) ?? '', /disconnected/, 'no "disconnected" as Kriya comes back');
    await pad.btn(B.A, 0);
    await sleep(150);
    await pad.tap(B.A);
    await until('a fresh A works', async () => (await voiceState(page)) === 'rec');
    await pad.tap(B.B);
    await until('cancelled', async () => (await voiceState(page)) === 'idle');
  });

  test('Gamepad control off / on is passed to Kriya Desktop (UPADesk.gamepad): its wake button follows', { timeout: 30_000 }, async () => {
    await page.evaluate(() => {
      const w = window as any;
      w.__gp = [];
      w.UPADesk = { gamepad: (on: boolean) => (w.__gp.push(on), Promise.resolve({ padWake: on })) };
    });
    try {
      await page.evaluate(async () => {
        const g = await import('/ui/gamepad.js' as any);
        g.setPadEnabled(false);
        g.setPadEnabled(true);
      });
      assert.deepEqual(await page.evaluate(() => (window as any).__gp), [false, true]);
    } finally {
      await page.evaluate(() => delete (window as any).UPADesk);
    }
    await deskWindow(page, UP);
  });
});
