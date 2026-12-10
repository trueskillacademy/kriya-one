import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { agentPorts, freePort } from './harness.ts';

// The real panel in headless Chromium, driven like a presenter would: keys (and keys held while the air mouse moves),
// mouse clicks and drags, and a fake microphone. Speech recognition is a stand-in that always hears the same words.
//   - the USB clicker's talk / send / cancel / answer behaviour (the default mapping)
//   - the learn screen: capture a press and a long press, save, persists across a reload
//   - Point & say: point mode, a pin and a box, a typed and a spoken note, one review in the master's inbox with the
//     elements under the pins and a screenshot with the pins drawn; the pins shown again on the next version
//   - a cross-origin URL item: coordinates only, labelled
//   - TV layout at 1920×1080 and the panel at 390 px (screenshots to $SCREENSHOT_DIR when set)
// Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-browser-'));
const PORT = Number(process.env.UPA_TEST_PORT) || (await freePort(2));
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'browser-test-token';
const SHOTS = process.env.SCREENSHOT_DIR ?? '';
const CLICKER = '/ui/clicker.js'; // imported inside the page
const HEARD = ['swap these two cards', 'make the title shorter', 'hello assistant'];
let heard = 0;

let server: ChildProcess;
let asr: http.Server;
let ASR_PORT = 0;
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
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${(last as Error).message}` : ''}`);
}
const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return (await r.json()) as any;
};
const inbox = (): any[] => {
  try {
    return JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'state.json'), 'utf8')).inbox ?? [];
  } catch {
    return [];
  }
};
const chat = (): any[] =>
  fs.existsSync(path.join(HOME, 'state', 'chat.jsonl'))
    ? fs.readFileSync(path.join(HOME, 'state', 'chat.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : [];
const voiceState = () => page.evaluate(() => (window as any).__voice?.state ?? null);
const shot = async (p: Page, name: string, full = false) => SHOTS && (await p.screenshot({ path: path.join(SHOTS, name), fullPage: full }));

const PAGE_V1 = `<!doctype html><html><head><meta charset="utf-8"><title>Spring offers</title>
<style>
body{margin:0;font:18px/1.5 system-ui,sans-serif;background:#f6f7fb;color:#14182b}
header{padding:28px 40px;background:#1f2a5c;color:#fff}h1{margin:0;font-size:34px}
.actions{padding:24px 40px;display:flex;gap:12px}
button{font:inherit;padding:10px 22px;border-radius:8px;border:1px solid #1f2a5c;background:#fff}
#approve{background:#2c3e91;color:#fff}
.cards{display:flex;gap:20px;padding:12px 40px}
.card{flex:1;background:#fff;border-radius:12px;padding:20px;box-shadow:0 2px 8px rgba(0,0,0,.08);min-height:120px}
</style></head><body>
<header><h1 id="title">Spring offers for the whole family, every weekend in April</h1></header>
<section class="actions"><button id="approve" class="btn primary">Approve</button><button class="btn">Later</button></section>
<section class="cards" id="cards"><div class="card">Card A · Kids swim free</div><div class="card">Card B · Brunch for two</div></section>
<canvas id="chart" width="300" height="60" style="margin:20px 40px;display:block"></canvas>
<script>const c=document.getElementById('chart').getContext('2d');c.fillStyle='#3b6cff';c.fillRect(0,0,180,60);</script>
</body></html>`;

before(async () => {
  if (skip) return;
  // Speech recognition stand-in; it also serves a page on another origin (a "URL item").
  asr = http.createServer((req, res) => {
    if (req.url === '/health') return void res.end('ok');
    if (req.url?.startsWith('/v1/transcribe')) {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ text: HEARD[Math.min(heard, HEARD.length - 1)] }));
      });
      return;
    }
    if (req.url === '/external') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return void res.end('<!doctype html><body style="margin:0;font:24px system-ui;background:#fff6e0"><h1 style="padding:40px">An external site</h1><p style="padding:0 40px">Nothing to inspect from the panel.</p></body>');
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => asr.listen(0, '127.0.0.1', r));
  ASR_PORT = (asr.address() as any).port;

  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  // A reply with a SAY line, for the TV layout's one-line view.
  fs.writeFileSync(
    path.join(HOME, 'state', 'chat.jsonl'),
    JSON.stringify({ id: 'm-seed', ts: new Date().toISOString(), role: 'assistant', text: 'SAY: The spring offers page is on your canvas. Point at anything you want changed.\n\nThe **spring offers** page is ready.', meta: { say: 'The spring offers page is on your canvas. Point at anything you want changed.' } }) + '\n',
  );
  // Two background updates nobody has played yet (docs/voice-session.md), and the chat reply of the last one.
  const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const upd = (id: string, min: number, text: string, source: string) => ({ id, ts: at(min), title: 'Assistant', text, detail: text, kind: 'worker', source, approvals: [] });
  fs.writeFileSync(path.join(HOME, 'state', 'updates.json'), JSON.stringify({ updates: [upd('u-one', 9, 'The SEO report is ready', 'Worker "seo" finished: done'), upd('u-two', 4, 'The batch is published.', 'Worker "batch" finished: done')] }));
  // (before the seeded reply, which the TV test expects to be the latest)
  const chatFile = path.join(HOME, 'state', 'chat.jsonl');
  fs.writeFileSync(chatFile, JSON.stringify({ id: 'm-bg', ts: at(4), role: 'assistant', text: 'The batch is published.', meta: { background: true, update: 'u-two' } }) + '\n' + fs.readFileSync(chatFile, 'utf8'));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-btest-${PORT}`, UPA_ASR_URL: `http://127.0.0.1:${ASR_PORT}`, UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  await ctx.grantPermissions(['microphone'], { origin: BASE });
  // The seeded updates stay in the pill (auto-play in a focused panel has its own test).
  await ctx.addInitScript(() => localStorage.getItem('upa.updatesAloud') ?? localStorage.setItem('upa.updatesAloud', '0'));
  page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await openPanel(page);
});

async function openPanel(p: Page, q = '') {
  await p.goto(`${BASE}/${q}`);
  await p.waitForSelector('#messages .msg', { state: 'attached' });
  await p.evaluate(async (url) => {
    const v = await import(url);
    (window as any).__voice = v.voice;
  }, '/ui/voice.js');
}

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  asr?.close();
  spawnSync('tmux', ['-L', `upa-btest-${PORT}`, 'kill-server']);
  fs.rmSync(HOME, { recursive: true, force: true });
});

describe('panel in Chromium', { skip }, () => {
  let itemId = '';

  test('background updates: a pill counts them, ▶ plays them in order and clears them everywhere', { timeout: 30_000 }, async () => {
    const pill = page.locator('#updates-pill');
    await pill.waitFor();
    assert.equal((await pill.innerText()).trim(), '2 updates');
    assert.match((await pill.getAttribute('title')) ?? '', /^Worker "seo" finished: done: The SEO report is ready\nWorker "batch" finished/);
    assert.equal(await page.locator('.msg[data-id="m-bg"] .what').innerText(), 'background update');
    await shot(page, 'updates-pill.png');
    const said: string[] = [];
    await page.route('**/api/voice/tts', (r) => (said.push(JSON.parse(r.request().postData() ?? '{}').text), r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Speech server is off"}' })));
    await pill.locator('button.play').click();
    await until('the updates spoken', () => said[0]);
    assert.equal(said[0], 'The SEO report is ready. The batch is published.');
    await pill.waitFor({ state: 'hidden' });
    assert.deepEqual((await (await fetch(`${BASE}/api/voice/updates`)).json()).updates, []);
    await page.unroute('**/api/voice/tts');
  });

  test('the USB clicker (default mapping): Tab waits for a clicker, PageDown wakes it, talk / send / cancel / answer', { timeout: 60_000 }, async () => {
    itemId = (await agent('canvas_show', { title: 'Spring offers', html: PAGE_V1 })).item_id;
    assert.ok(itemId);
    await page.waitForSelector('iframe.frame');
    await page.locator('#messages').click({ position: { x: 5, y: 5 } }).catch(() => {});
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
    // Before any clicker key, Tab is the keyboard's talk key (KB5): it starts a take at once (no double-press wait).
    await page.keyboard.press('Tab');
    await until('the keyboard\'s Tab talks', async () => (await voiceState()) === 'rec');
    await page.evaluate(async () => (await import('/ui/voice.js' as any)).stopListening(false));
    await until('idle', async () => (await voiceState()) === 'idle');
    await sleep(1200);
    // A clicker-only key: from now on Tab / Enter are clicker keys too.
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
    await page.keyboard.press('PageDown');
    await until('the clicker seen', () => page.evaluate(() => localStorage.getItem('upa.clicker.seen') === '1'));
    // Tab: talk to the assistant; Tab again: send.
    await page.keyboard.press('Tab');
    await until('listening', async () => (await voiceState()) === 'rec');
    await sleep(900);
    heard = 2;
    await page.keyboard.press('Tab');
    await until('the spoken message in the chat', () => chat().find((m) => m.role === 'user' && m.meta?.voice && m.text === 'hello assistant'));
    await until('the spoken message in the inbox', () => inbox().some((i) => i.from === 'you (spoken)' && i.text === 'hello assistant'));
    await until('idle again', async () => (await voiceState()) === 'idle');
    // Tab, then PageDown while listening: cancelled, nothing sent.
    const before = inbox().length;
    await page.keyboard.press('Tab');
    await until('listening', async () => (await voiceState()) === 'rec');
    await page.keyboard.press('PageDown');
    await until('cancelled', () => page.locator('#voice-overlay').textContent().then((t) => t?.includes('Cancelled')));
    // Esc while listening cancels too.
    await sleep(1200);
    await page.keyboard.press('Tab');
    await until('listening', async () => (await voiceState()) === 'rec');
    await page.keyboard.press('Escape');
    await until('idle', async () => (await voiceState()) === 'idle');
    assert.equal(inbox().length, before, 'nothing sent');
    // Tab + Enter (the double press): a note about the item on screen.
    await sleep(1200);
    await page.keyboard.press('Tab');
    await sleep(60);
    await page.keyboard.press('Enter');
    await until('listening to the item', () => page.locator('#voice-overlay').textContent().then((t) => t?.includes('Spring offers')));
    await sleep(900);
    heard = 1;
    await page.keyboard.press('Tab');
    await until('the item note in the inbox', () => inbox().find((i) => i.from.startsWith(`canvas ${itemId} "Spring offers" v1 (spoken)`) && i.text.startsWith('make the title shorter')));
    // PageUp / PageDown switch tabs while idle (one item: stays on it, toast names it).
    await until('idle', async () => (await voiceState()) === 'idle');
    await page.keyboard.press('PageUp');
    await until('the tab toast', () => page.locator('#toast').textContent().then((t) => t === 'Spring offers'));
  });

  test('learn screen: capture a press and a long press, save, kept after a reload, rows light up when pressed', { timeout: 60_000 }, async () => {
    await page.click('#btn-voice-opts');
    await page.getByRole('menuitem', { name: /^Clicker… / }).click();
    const dlg = page.locator('dialog.settings');
    await dlg.waitFor();
    assert.match((await dlg.locator('.cl-status').first().textContent()) ?? '', /Clicker seen \d+ s ago/);
    // Defaults are listed.
    assert.ok((await dlg.locator('.cl-row').count()) >= 10);
    // Learn F9 as point mode (a press).
    await dlg.getByRole('button', { name: 'Learn a button' }).click();
    await page.keyboard.press('F9');
    await dlg.locator('.cl-got').waitFor();
    assert.match((await dlg.locator('.cl-got').textContent()) ?? '', /Got F9/);
    assert.equal(await dlg.locator('.cl-got select').first().inputValue(), 'press');
    await dlg.locator('.cl-got select').nth(1).selectOption('point');
    await dlg.getByRole('button', { name: 'Save' }).click();
    // Learn a long press of "]" as undo.
    await dlg.getByRole('button', { name: 'Learn a button' }).click();
    await page.keyboard.down(']');
    await sleep(800);
    await page.keyboard.up(']');
    await dlg.locator('.cl-got').waitFor();
    assert.equal(await dlg.locator('.cl-got select').first().inputValue(), 'long');
    await dlg.locator('.cl-got select').nth(1).selectOption('undo');
    await dlg.getByRole('button', { name: 'Save' }).click();
    // Pressing a mapped button lights up its row (and does nothing else while the dialog is open).
    await page.keyboard.press('PageDown');
    await until('the PageDown row lights up', () => dlg.locator('.cl-row.hit[data-input="k:PageDown"]').count());
    await shot(page, 'learn-screen.png');
    await page.keyboard.press('Escape');
    await until('closed', async () => !(await page.locator('dialog.settings').count()));
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('upa.clicker.map') ?? 'null'));
    assert.ok(saved.bindings.some((b: any) => b.input.key === 'F9' && b.gesture === 'press' && b.action === 'point'));
    assert.ok(saved.bindings.some((b: any) => b.input.key === ']' && b.gesture === 'long' && b.action === 'undo'));
    await openPanel(page);
    await page.waitForSelector('iframe.frame');
  });

  test('Point & say: spotlight while the point button is held, a pin and a box, a typed and a spoken note, one review with elements and a screenshot', { timeout: 90_000 }, async () => {
    const frame = page.locator('iframe.frame');
    await until('the page in the canvas', () => page.frameLocator('iframe.frame').locator('#approve').count());
    const fb = (await frame.boundingBox())!;
    // Hold F9 (point) while the air mouse moves: point mode while held, the spotlight follows.
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
    await page.mouse.move(fb.x + 200, fb.y + 200);
    await page.keyboard.down('F9');
    for (let i = 0; i < 10; i++) {
      await page.mouse.move(fb.x + 200 + i * 30, fb.y + 220 + i * 10);
      await sleep(70);
    }
    assert.equal(await page.locator('.ps-layer.on.lit').count(), 1, 'spotlight on while held');
    const spot = await page.locator('.ps-layer').evaluate((el) => getComputedStyle(el).getPropertyValue('--px'));
    assert.equal(spot.trim(), `${200 + 9 * 30}px`);
    await page.keyboard.up('F9');
    await until('point mode off on release', async () => !(await page.locator('.ps-layer.on').count()));
    // A short press: point mode stays on.
    await page.keyboard.press('F9');
    await page.locator('.ps-layer.on').waitFor();
    await page.locator('.ps-bar').waitFor();

    // Pin 1 on the Approve button, with a typed note.
    const approve = (await page.frameLocator('iframe.frame').locator('#approve').boundingBox())!;
    await page.mouse.move(approve.x + approve.width / 2, approve.y + approve.height / 2);
    await page.mouse.down();
    await page.mouse.up();
    await page.locator('.ps-pin[data-n="1"]').waitFor();
    await until('element info for pin 1', () => page.locator('.ps-bar .ps-el').textContent().then((t) => t?.includes('button#approve')));
    await page.locator('.ps-input').fill('make this green and bigger');
    await page.keyboard.press('Enter');
    // Pin 2: a box around the two cards.
    const cards = (await page.frameLocator('iframe.frame').locator('#cards').boundingBox())!;
    await page.mouse.move(cards.x + 20, cards.y + 4);
    await page.mouse.down();
    await page.mouse.move(cards.x + cards.width / 2, cards.y + cards.height / 2, { steps: 5 });
    await page.mouse.move(cards.x + cards.width - 20, cards.y + cards.height - 4, { steps: 5 });
    await page.mouse.up();
    await page.locator('.ps-pin[data-n="2"]').waitFor();
    assert.equal(await page.locator('.ps-box').count(), 1);
    // Undo with the learned long press, then draw the box again.
    await page.keyboard.down(']');
    await sleep(750);
    await page.keyboard.up(']');
    await until('pin 2 undone', async () => !(await page.locator('.ps-pin[data-n="2"]').count()));
    await page.mouse.move(cards.x + 20, cards.y + 4);
    await page.mouse.down();
    await page.mouse.move(cards.x + cards.width - 20, cards.y + cards.height - 4, { steps: 8 });
    await page.mouse.up();
    await page.locator('.ps-pin[data-n="2"]').waitFor();
    // Hold talk (Tab) and say the note for pin 2: push to talk, letting go sends it to the pin.
    heard = 0;
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
    await page.keyboard.down('Tab');
    await until('listening for pin 2', () => page.locator('#voice-overlay').textContent().then((t) => t?.includes('Pin 2')));
    await sleep(1400);
    await page.keyboard.up('Tab');
    await until('the transcript under pin 2', () => page.locator('.ps-pin[data-n="2"] .ps-note').textContent().then((t) => t === 'swap these two cards'));
    await shot(page, 'point-and-say-desktop.png');

    // Send with the clicker: a double press (Tab Tab) in point mode sends the review.
    const nInbox = inbox().length;
    await until('idle', async () => (await voiceState()) === 'idle');
    await sleep(300);
    await page.keyboard.press('Tab');
    await sleep(60);
    await page.keyboard.press('Tab');
    const item = await until('one review in the inbox', () => inbox().find((i) => i.from === `canvas ${itemId} "Spring offers" v1 review (spoken)`), 30_000);
    assert.equal(inbox().length, nInbox + 1, 'exactly one inbox item');
    const t: string = item.text;
    assert.match(t, /Point & say review of canvas item c[\w-]+ "Spring offers" v1: 2 pins/);
    assert.match(t, /1\. Point at [\d.]+%, [\d.]+% \(\d+, \d+ px\) on <button#approve\.btn\.primary> "Approve" · css: #approve/);
    assert.match(t, /Note: make this green and bigger/);
    assert.match(t, /2\. Box [\d.]+%–[\d.]+% × [\d.]+%–[\d.]+% \(.+\) around <section#cards\.cards>/);
    assert.match(t, /contains: <div\.card> "Card A · Kids swim free", <div\.card> "Card B · Brunch for two"/);
    assert.match(t, /Note \(spoken\): swap these two cards/);
    assert.match(t, /Element info and screenshot from the page itself/);
    const img = t.match(/Screenshot with the pins drawn: (\S+\.png)/)?.[1];
    assert.ok(img && fs.existsSync(img), 'the screenshot file');
    const data = JSON.parse(t.match(/Review data: (.*)$/m)![1]);
    assert.equal(data.pins.length, 2);
    assert.equal(data.pins[0].el, '#approve');
    // The screenshot: the panel's viewport size, the pins drawn where they were dropped (amber), the canvas drawing kept.
    const px = await page.evaluate(async ({ src, pins }) => {
      const bmp = await createImageBitmap(await (await fetch(`/files?path=${encodeURIComponent(src)}`)).blob());
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const g = c.getContext('2d')!;
      g.drawImage(bmp, 0, 0);
      const at = (x: number, y: number) => [...g.getImageData(Math.round(x), Math.round(y), 1, 1).data];
      const s = bmp.width / (document.querySelector('iframe.frame') as HTMLElement).offsetWidth;
      return { w: bmp.width, h: bmp.height, s, pin1: at((pins[0].x - 9) * s, pins[0].y * s), pin2: at((pins[1].box.x - 9) * s, pins[1].box.y * s) };
    }, { src: img, pins: data.pins });
    // (the frame was this size while the review bar was open)
    assert.equal(Math.round(px.w / px.s), data.viewport.w);
    assert.equal(Math.round(px.h / px.s), data.viewport.h);
    assert.equal(data.viewport.w, Math.round((await frame.boundingBox())!.width));
    const amber = (c: number[]) => c[0] > 200 && c[1] > 120 && c[1] < 200 && c[2] < 90;
    assert.ok(amber(px.pin1), `pin 1 drawn: ${px.pin1}`);
    assert.ok(amber(px.pin2), `pin 2 drawn: ${px.pin2}`);
    if (SHOTS) fs.copyFileSync(img, path.join(SHOTS, 'review-screenshot.png'));
    // The chat shows the review with the image; point mode is off and the sent pins show as the last review.
    await until('the review in the chat', () => page.locator('.msg.user.src-canvas img').count());
    await until('last review pins', async () => (await page.locator('.ps-pin.ghost').count()) === 2);
    assert.equal(await page.locator('.ps-layer.on').count(), 0);

    // A new version: the v1 review's pins are still there to compare against.
    await agent('canvas_show', { title: 'Spring offers', item_id: itemId, html: PAGE_V1.replace('Spring offers for the whole family, every weekend in April', 'Spring offers'), note: 'shorter title' });
    await until('v2 on screen', () => page.locator('.item-bar select').inputValue().then((v) => v === '2'));
    await until('v1 pins on v2', async () => (await page.locator('.ps-pin.ghost').count()) === 2);
    assert.match((await page.locator('.ps-pin.ghost').first().textContent()) ?? '', /v1/);
    // …on the same elements, though the shorter title moved them up.
    const approve2 = (await page.frameLocator('iframe.frame').locator('#approve').boundingBox())!;
    await until('the v1 pin on the moved Approve button', async () => {
      const g = (await page.locator('.ps-pin.ghost').first().boundingBox())!;
      return Math.abs(g.y + g.height / 2 - (approve2.y + approve2.height / 2)) < 12 && g.x + g.width / 2 > approve2.x && g.x + g.width / 2 < approve2.x + approve2.width;
    });
    await shot(page, 'last-review-on-v2.png');
  });

  test('a cross-origin URL item: coordinates only, clearly labelled, screenshot rendered from the URL', { timeout: 60_000 }, async () => {
    const id = (await agent('canvas_show', { title: 'External', url: `http://127.0.0.1:${ASR_PORT}/external` })).item_id;
    await until('the url item', () => page.locator('.item-bar .t').textContent().then((t) => t === 'External'));
    await page.click('.ps-toggle');
    await page.locator('.ps-layer.on').waitFor();
    const fb = (await page.locator('iframe.frame').boundingBox())!;
    await page.mouse.click(fb.x + 120, fb.y + 80);
    await until('labelled cross-origin', () => page.locator('.ps-where').textContent().then((t) => t?.includes('coordinates only')));
    await page.locator('.ps-input').fill('use our brand colours here');
    await page.getByRole('button', { name: /Send review/ }).click();
    const item = await until('the review', () => inbox().find((i) => i.from === `canvas ${id} "External" v1 review`), 30_000);
    assert.match(item.text, /Cross-origin page: coordinates only \(no element info\)/);
    assert.match(item.text, /1\. Point at [\d.]+%, [\d.]+% \(120, 80 px\)\n/);
    assert.match(item.text, /rendered on the server from the URL/);
    await page.locator('.item-tabs button', { hasText: 'Spring offers' }).click();
  });

  test('TV layout at 1920×1080: canvas first, the latest reply as one line, Point & say works', { timeout: 60_000 }, async () => {
    const tv = await ctx.newPage();
    await tv.setViewportSize({ width: 1920, height: 1080 });
    await openPanel(tv, '?tv=1');
    await tv.waitForSelector('body.tv');
    await tv.locator('.item-tabs button', { hasText: 'Spring offers' }).click();
    await tv.waitForSelector('iframe.frame');
    assert.equal(await tv.locator('#chat-pane').isVisible(), false, 'the chat is a drawer');
    const fb = (await tv.locator('iframe.frame').boundingBox())!;
    assert.ok(fb.width > 1900, `the canvas fills the width (${fb.width})`);
    assert.match((await tv.locator('#tv-line').textContent()) ?? '', /Point at anything you want changed/);
    // From #tv-line in one go: its children are replaced on every new message, so a handle to .tl-text can go stale.
    const size = await tv.locator('#tv-line').evaluate((el) => parseFloat(getComputedStyle(el.querySelector('.tl-text')!).fontSize));
    assert.ok(size >= 26, `large type (${size}px)`);
    await shot(tv, 'tv-1920x1080.png');
    // Point & say in TV mode (the clicker's F9 learned above is in this browser too).
    await tv.mouse.move(fb.x + 600, fb.y + 300);
    await tv.keyboard.press('F9');
    await tv.locator('.ps-layer.on').waitFor();
    await tv.mouse.move(fb.x + 640, fb.y + 320);
    await tv.mouse.click(fb.x + 640, fb.y + 320);
    await tv.locator('.ps-pin[data-n="1"]').waitFor();
    // (the pins are redrawn when the page reports the element under them: wait for a settled box)
    const pb = await until('pin 1 on screen', () => tv.locator('.ps-pin[data-n="1"]').boundingBox());
    assert.ok(Math.abs(pb.x + pb.width / 2 - (fb.x + 640)) < 3 && Math.abs(pb.y + pb.height / 2 - (fb.y + 320)) < 3, 'the pin is where it was dropped');
    await tv.keyboard.press('Tab');
    await until('listening for the pin in TV mode', () => tv.locator('#voice-overlay').textContent().then((t) => t?.includes('Pin 1')));
    await sleep(800);
    await shot(tv, 'tv-point-and-say.png');
    await tv.keyboard.press('PageDown'); // cancel
    // The chat drawer.
    await tv.click('#btn-tv-chat');
    assert.equal(await tv.locator('#chat-pane').isVisible(), true);
    await sleep(500); // the messages fade in
    await shot(tv, 'tv-chat-drawer.png');
    await tv.close();
  });

  test('a focused text box with text in it never swallows clicker keys; letters still type', { timeout: 60_000 }, async () => {
    await page.locator('.item-tabs button', { hasText: 'Spring offers' }).click();
    await until('idle', async () => (await voiceState()) === 'idle');
    await page.evaluate(() => ((window as any).__noReload = 1));
    const input = page.locator('#input');
    await input.fill('draft note');
    await input.focus();
    // PageDown: next tab, the box keeps its text and the focus.
    await page.keyboard.press('PageDown');
    await until('next tab', () => page.locator('.item-bar .t').textContent().then((t) => t === 'External'));
    assert.equal(await input.inputValue(), 'draft note');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'input');
    await page.keyboard.press('PageUp');
    await until('previous tab', () => page.locator('.item-bar .t').textContent().then((t) => t === 'Spring offers'));
    // F5 is the clicker's "repeat": the page is not reloaded.
    await page.keyboard.press('F5');
    await sleep(300);
    assert.equal(await page.evaluate(() => (window as any).__noReload), 1, 'F5 did not reload the page');
    // A learned non-text key (F9 = point mode) works from the box too.
    await page.keyboard.press('F9');
    await page.locator('.ps-layer.on').waitFor();
    await page.click('.ps-bar [aria-label="Leave point mode"]');
    // Printable keys ("b", "." = hold ▼ on the USB clicker) type in a focused box, as before.
    await input.focus();
    await page.keyboard.press('b');
    await page.keyboard.press('.');
    assert.equal(await input.inputValue(), 'draft noteb.');
    // Tab in a box with text keeps its meaning (moves the focus), Enter sends the message as usual.
    await input.fill('');
  });

  test('the panel at 390 px: point mode and the learn screen fit', { timeout: 60_000 }, async () => {
    const ph = await ctx.newPage();
    await ph.setViewportSize({ width: 390, height: 844 });
    await openPanel(ph);
    await ph.click('#mtab-canvas');
    await ph.locator('.item-tabs button', { hasText: 'Spring offers' }).click();
    await ph.waitForSelector('iframe.frame');
    await ph.click('.ps-toggle');
    await ph.locator('.ps-bar').waitFor();
    const fb = (await ph.locator('iframe.frame').boundingBox())!;
    await ph.mouse.click(fb.x + 100, fb.y + 120);
    await ph.locator('.ps-pin[data-n="1"]').waitFor();
    await ph.locator('.ps-input').fill('bigger on phones');
    const bar = (await ph.locator('.ps-bar').boundingBox())!;
    assert.ok(bar.width <= 390 && bar.x >= 0, 'the bar fits');
    const overflow = await ph.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    assert.equal(overflow, false, 'no sideways scroll');
    await shot(ph, 'phone-390-point.png');
    await ph.click('.ps-bar [aria-label="Leave point mode"]');
    await ph.click('#btn-voice-opts');
    await ph.getByRole('menuitem', { name: /^Clicker… / }).click();
    await ph.locator('dialog.settings').waitFor();
    const d = (await ph.locator('dialog.settings').boundingBox())!;
    assert.ok(d.width <= 390, 'the learn screen fits');
    await shot(ph, 'phone-390-learn.png');
    await ph.close();
  });

  test('canvas tab row: the views are in the ⋯ menu (keys too), a chip shows the open one, a long title keeps its ×', { timeout: 60_000 }, async () => {
    const long = 'Quarterly revenue dashboard for the whole European region including the late-arriving Nordic numbers';
    const id = (await agent('canvas_show', { title: long, html: '<h1>Long</h1>' })).item_id;
    for (const [w, hgt] of [[1440, 900], [390, 844]]) {
      const p = await ctx.newPage();
      await p.setViewportSize({ width: w, height: hgt });
      await openPanel(p);
      if (w < 800) await p.click('#mtab-chat');
      const tab = p.locator('.item-tabs button', { hasText: 'Quarterly revenue' });
      assert.equal(await tab.getAttribute('title'), `${long} (Permanent)`, 'the full title is the tooltip (with CV2 lifecycle suffix)');
      assert.equal(await p.locator('.view-tabs').count(), 0, 'no view tabs in the row');
      // Keyboard: Enter opens the menu, ↓ moves, Enter picks; on a phone that shows the canvas.
      await p.focus('#btn-more');
      await p.keyboard.press('Enter');
      assert.equal(await p.locator('.lp-menu [role=menuitemradio]').count(), 5, 'Workers, Tools, Memory, Agent console, Recently deleted (CV1)');
      // 0.4.17 DEVTERM: the read-only mirror is "Agent console"; "Terminal" (the developer terminal) is Kriya One's only.
      assert.equal((await p.locator('.lp-menu [data-view="console"]').textContent())?.trim(), 'Agent console');
      assert.equal(await p.locator('.lp-menu [role=menuitemradio]', { hasText: /^Terminal$/ }).count(), 0, 'no Terminal outside Kriya One');
      await p.keyboard.press('ArrowDown');
      await p.keyboard.press('Enter');
      await p.locator('#view-chip', { hasText: 'Tools' }).waitFor();
      assert.equal(await p.locator('.lp-menu').count(), 0, 'the menu closed');
      if (w < 800) assert.equal(await p.evaluate(() => document.body.dataset.mtab), 'canvas');
      await p.click('#btn-more');
      assert.equal(await p.locator('.lp-menu [aria-checked="true"]').textContent(), 'Tools', 'the open view is marked');
      await p.keyboard.press('Escape');
      assert.equal(await p.locator('.lp-menu').count(), 0);
      assert.equal(await p.evaluate(() => document.activeElement?.id), 'btn-more', 'Esc gives the focus back');
      await p.click('#view-chip .x');
      assert.ok(await p.locator('#view-chip').isHidden(), 'the chip goes when back on the canvas');
      // The long tab: the × is inside the tab and is what a click there hits.
      await tab.click();
      // (the row is redrawn when the focus change comes back from the server, so check until it holds)
      const hit = await p
        .waitForFunction(() => {
          const b = document.querySelector('.item-tabs button.active');
          if (!b?.querySelector('.t')?.textContent?.startsWith('Quarterly revenue')) return false;
          const x = b.querySelector('.x')!.getBoundingClientRect();
          const r = b.getBoundingClientRect();
          return x.right <= r.right + 0.5 && document.elementFromPoint(x.left + x.width / 2, x.top + x.height / 2) === b.querySelector('.x');
        }, null, { timeout: 5000 })
        .then(() => true, () => false);
      assert.ok(hit, `the × of a long tab is visible at ${w}px`);
      await shot(p, `tabbar-${w}.png`);
      await p.close();
    }
    await fetch(`${BASE}/api/canvas/${id}/close`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  });

  // KB6 (0.4.11): Keyboard shortcuts is its own item for every panel (not only Kriya One's), and in the sliders menu
  // beside Clicker…; the clicker's learn list keeps the clicker's buttons (the keyboard's F8 is the shortcuts'), with a
  // way across to the shortcuts.
  test('KB6: ⋯ → Keyboard shortcuts in every panel; the clicker list without the keyboard\'s keys, a button across', { timeout: 60_000 }, async () => {
    const p = await ctx.newPage();
    await openPanel(p);
    await p.click('#btn-more');
    const item = p.locator('.lp-menu [data-app="shortcuts"]');
    assert.equal((await item.textContent())?.trim(), 'Keyboard shortcuts');
    await item.click();
    const ks = p.locator('dialog.ks-dialog[open]');
    await ks.waitFor();
    await ks.getByRole('button', { name: 'Done' }).click();
    await until('the shortcuts dialog closed', async () => !(await ks.count()));
    // The sliders menu: Keyboard shortcuts… beside Clicker….
    await p.click('#btn-voice-opts');
    await p.getByRole('menuitem', { name: /^Keyboard shortcuts… / }).click();
    await ks.waitFor();
    await ks.getByRole('button', { name: 'Done' }).click();
    await until('closed again', async () => !(await ks.count()));
    // The clicker's learn list: no keyboard (global) rows; the button opens the shortcuts.
    await p.click('#btn-voice-opts');
    await p.getByRole('menuitem', { name: /^Clicker… / }).click();
    const dlg = p.locator('dialog.settings');
    await dlg.waitFor();
    assert.ok((await dlg.locator('.cl-row').count()) >= 8, 'the clicker rows are listed');
    assert.equal(await dlg.locator('.cl-row[data-input="k:F8"]').count(), 0, 'F8 is the keyboard\'s: not in the clicker list');
    assert.match((await dlg.locator('.cl-kbd').textContent()) ?? '', /Keyboard shortcuts/);
    await shot(p, 'kb6-clicker-list.png');
    await dlg.locator('.cl-kbd button').click();
    await ks.waitFor();
    assert.equal(await p.locator('dialog.settings[open]').count(), 0, 'the clicker settings gave way to the shortcuts');
    await p.close();
  });

  test('KB6 screenshots: the ⋯ menu and the clicker list, light, dark and phone', { skip: !SHOTS && 'set SCREENSHOT_DIR', timeout: 60_000 }, async () => {
    for (const [scheme, w, hgt] of [['light', 1440, 900], ['dark', 1440, 900], ['light', 390, 844]] as const) {
      const c = await browser.newContext({ viewport: { width: w, height: hgt }, colorScheme: scheme });
      const p = await c.newPage();
      await openPanel(p);
      await p.click('#btn-more');
      await p.locator('.lp-menu [data-app="shortcuts"]').waitFor();
      await shot(p, `kb6-menu-${scheme}-${w}.png`);
      await p.keyboard.press('Escape');
      await p.click('#btn-voice-opts');
      await shot(p, `kb6-sliders-${scheme}-${w}.png`);
      await p.getByRole('menuitem', { name: /^Clicker… / }).click();
      const kbd = p.locator('dialog.settings .cl-kbd');
      await kbd.scrollIntoViewIfNeeded();
      await shot(p, `kb6-clicker-${scheme}-${w}.png`);
      await c.close();
    }
  });
});
