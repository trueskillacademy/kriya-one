import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// The Clicker playground (headless Chromium): opened from the ⚙ menu (or Settings → Clicker), it draws the clicker with
// each button's actions in two columns, Normal and Review mode, from the live map. A real press (keys, the TV's
// clicker bridge) lights its button up and shows the gesture and what it would trigger in each layer, without running
// it; a short log keeps the last presses; Try runs one action on purpose. Closing it gives the clicker back.
// Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-clickerplay-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'clicker-play-token';

let server: ChildProcess;
let browser: Browser;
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
  const j = (await r.json()) as any;
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j;
};
const volume = async (id: string) => ((await (await fetch(`${BASE}/api/canvas/${id}`)).json()) as any).state?.volume as number;
const reviewing = () => page.evaluate(() => document.body.classList.contains('review'));

const rows = Array.from({ length: 40 }, (_, i) => `<p style="height:120px;margin:0">Row ${i + 1}</p>`).join('');
const LONG = `<!doctype html><html><head><meta charset="utf-8"><title>Long</title></head><body style="margin:0"><h1 id="t">Long page</h1>${rows}</body></html>`;

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  fs.writeFileSync(path.join(HOME, 'state', 'chat.jsonl'), JSON.stringify({ id: 'm-seed', ts: new Date().toISOString(), role: 'assistant', text: 'Ready.' }) + '\n');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_')));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-cptest-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'music-player' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(BASE);
  await page.waitForSelector('#messages .msg', { state: 'attached' });
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  spawnSync('tmux', ['-L', `upa-cptest-${PORT}`, 'kill-server']);
});

const frameSrc = () => page.locator('iframe.frame').getAttribute('src');
const pg = () => page.locator('dialog.playground');
const gest = async () => (await pg().locator('.pg-now .pg-gest').textContent().catch(() => '')) ?? '';
const nowText = async () => ((await pg().locator('.pg-now').textContent()) ?? '').replace(/\s+/g, ' ');

describe('the Clicker playground', { skip }, () => {
  let long = '';
  let other = '';
  let player = '';

  test('opens from the ⚙ menu and draws the clicker with every button\'s actions, Normal and Review mode', { timeout: 30_000 }, async () => {
    long = (await agent('canvas_show', { title: 'Long', html: LONG })).item_id;
    other = (await agent('canvas_show', { title: 'Other', html: LONG.replace('Long page', 'Other page') })).item_id;
    player = (await agent('canvas_open_tool', { tool: 'music-player', title: 'Music', state: { tracks: [], playing: false, volume: 0.5 } })).item_id;
    await agent('canvas_show', { title: 'Other', html: LONG.replace('Long page', 'Other page'), item_id: other });
    await until('the other page on screen', async () => !(await frameSrc())?.includes(player));
    await page.evaluate(async () => {
      const w = window as any;
      w.__takes = 0;
      (await import('/ui/voice.js' as any)).onTake((what: string) => what === 'start' && w.__takes++);
    });
    await page.click('#btn-voice-opts');
    await page.getByRole('menuitem', { name: /Clicker playground/ }).click();
    await until('the playground open', () => pg().isVisible());
    // The drawing: ▲ ● ▼ and the volume buttons, labelled with what they do.
    for (const b of ['volup', 'up', 'mid', 'down', 'voldown']) assert.equal(await pg().locator(`.pg-btn[data-btn="${b}"]`).count(), 1, b);
    assert.match((await pg().locator('.pg-btn[data-btn="down"]').textContent()) ?? '', /Next canvas tab/);
    assert.match((await pg().locator('.pg-btn[data-btn="volup"]').textContent()) ?? '', /Music volume up/);
    // The map: per button and press, the Normal and the Review-mode action.
    const head = ((await pg().locator('.pg-map thead').first().textContent()) ?? '');
    assert.match(head, /Normal/);
    assert.match(head, /Review mode/);
    const row = pg().locator('.pg-map tr[data-input="k:PageDown"][data-gesture="double"]');
    assert.match((await row.locator('td.g').textContent()) ?? '', /—|nothing/);
    assert.match((await row.locator('td.r').textContent()) ?? '', /Scroll half a page down/);
    const vol = pg().locator('.pg-map tr[data-input="k:AudioVolumeDown"][data-gesture="press"]');
    assert.match((await vol.locator('td.g').textContent()) ?? '', /Music volume down/);
    assert.match((await vol.locator('td.r').textContent()) ?? '', /Scroll a page down/);
    assert.match(await nowText(), /Press any clicker button/);
  });

  test('a press, a double press and a long press are told apart and shown, and nothing runs', { timeout: 30_000 }, async () => {
    const before = await frameSrc();
    await page.keyboard.press('PageDown');
    await until('the press shown', async () => /PageDown/.test(await nowText()) && (await gest()) === 'press');
    assert.match(await nowText(), /Normal\s*→?\s*Next canvas tab/);
    assert.ok(await pg().locator('.pg-btn[data-btn="down"].hit').count(), 'the ▼ button lights up');
    assert.ok(await pg().locator('.pg-map tr[data-input="k:PageDown"][data-gesture="press"].hit').count(), 'and its row');
    await sleep(400);
    assert.equal(await frameSrc(), before, 'no tab switch');

    await page.keyboard.press('PageDown');
    await sleep(80);
    await page.keyboard.press('PageDown');
    await until('the double press shown', async () => (await gest()) === 'double press');
    assert.match(await nowText(), /Review mode\s*→?\s*Scroll half a page down/);
    assert.match(await nowText(), /Normal\s*→?\s*(—|nothing)/);

    await page.keyboard.down('PageUp');
    await sleep(750);
    await page.keyboard.up('PageUp');
    await until('the long press shown', async () => (await gest()) === 'long press' && /PageUp/.test(await nowText()));
    assert.ok(await pg().locator('.pg-btn[data-btn="up"].hit').count());

    // The presentation button: no take starts.
    await page.keyboard.press('Tab');
    await until('Tab shown', async () => /Talk \/ send/.test(await nowText()));
    // The volume buttons: shown, the player's volume untouched.
    await page.keyboard.press('AudioVolumeUp');
    await until('volume up shown', async () => /Music volume up/.test(await nowText()));
    assert.ok(await pg().locator('.pg-btn[data-btn="volup"].hit').count());
    // From the TV's clicker bridge too.
    await page.evaluate(async () => (await import('/ui/clicker.js' as any)).fromBridge({ type: 'key', key: 'AudioVolumeDown', code: 'KEY_VOLUMEDOWN', down: true, repeat: false, device: 'presenter', t: Date.now() }));
    await page.evaluate(async () => (await import('/ui/clicker.js' as any)).fromBridge({ type: 'key', key: 'AudioVolumeDown', code: 'KEY_VOLUMEDOWN', down: false, repeat: false, device: 'presenter', t: Date.now() }));
    await until('the bridge\'s volume down shown', async () => /Music volume down/.test(await nowText()));
    // A button that isn't mapped.
    await page.keyboard.press('F12');
    await until('F12 shown as not mapped', async () => /F12/.test(await nowText()) && /not mapped/i.test(await nowText()));
    // Esc is a clicker key here (hold ▲ on the USB clicker): it doesn't close the playground.
    await page.keyboard.press('Escape');
    await until('Esc shown', async () => /Esc/.test(await nowText()));
    assert.ok(await pg().isVisible(), 'still open');

    await sleep(400);
    assert.equal(await frameSrc(), before, 'still no tab switch');
    assert.equal(await volume(player), 0.5, 'the volume untouched');
    assert.equal(await page.evaluate(() => (window as any).__takes), 0, 'no take started');
    assert.equal(await reviewing(), false);
    // The log: newest first.
    const log = await pg().locator('.pg-log li').allTextContents();
    assert.ok(log.length >= 6 && log.length <= 10, `a short log (${log.length})`);
    assert.match(log[0], /Esc/);
    assert.match(log.join('\n'), /double press/);
  });

  test('in review mode the Review-mode column is the one that applies', { timeout: 30_000 }, async () => {
    await page.locator('dialog.playground .set-head button[aria-label="Close"]').click();
    await agent('review_mode', { on: true, item_id: long });
    await until('review mode', reviewing);
    await page.evaluate(async () => (await import('/ui/clickerplay.js' as any)).openPlayground({ toast: () => {} }));
    await until('the playground open', () => pg().isVisible());
    assert.match((await pg().locator('.pg-mode').textContent()) ?? '', /Review mode/);
    await page.keyboard.press('AudioVolumeDown');
    await until('shown', async () => /Scroll a page down/.test(await nowText()));
    assert.ok(await pg().locator('.pg-now .pg-l.on[data-layer="review"]').count(), 'the review line is marked as the one now');
    await page.locator('dialog.playground .set-head button[aria-label="Close"]').click();
    await agent('review_mode', { on: false });
    await until('review mode off', async () => !(await reviewing()));
  });

  test('Try runs one action on purpose; closing gives the clicker back', { timeout: 30_000 }, async () => {
    await agent('canvas_show', { title: 'Other', html: LONG.replace('Long page', 'Other page'), item_id: other });
    await until('the other page', async () => (await frameSrc()) !== null && !(await frameSrc())?.includes(player));
    const start = await frameSrc();
    // From Settings → Clicker too.
    await page.evaluate(async () => (await import('/ui/settings.js' as any)).openSettings({ tv: () => false, setTv() {}, toast() {} }));
    await page.locator('dialog.settings button', { hasText: 'Playground' }).first().click();
    await until('the playground open', () => pg().isVisible());
    await pg().locator('.pg-try button[data-action="volume-up"]').click();
    await until('the playground closed', async () => !(await pg().count()));
    await until('Try: volume up ran', async () => (await volume(player)) === 0.6);
    await page.evaluate(async () => (await import('/ui/clickerplay.js' as any)).openPlayground({ toast: () => {} }));
    await pg().locator('.pg-try button[data-action="next"]').click();
    await until('Try: next tab ran', async () => (await frameSrc()) !== start);
    // Normal clicker handling is back.
    const now = await frameSrc();
    // The page Try switched to has loaded (its key bridge is in): a key pressed into a frame still loading is lost.
    await until('the new page loaded', async () => (await page.locator('#canvas-body iframe.frame.loading').count()) === 0);
    await page.keyboard.press('PageDown');
    await until('PageDown switches tabs again', async () => (await frameSrc()) !== now);
    await page.keyboard.press('AudioVolumeDown');
    await until('the volume button works again', async () => (await volume(player)) === 0.5);
  });

  test('the toolbar has no on-screen clicker (desktop and phone); the playground is the way in', { timeout: 30_000 }, async () => {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
      const p = await (await browser.newContext({ viewport, hasTouch: viewport.width < 600 })).newPage();
      await p.goto(`${BASE}/?clicker`); // the old way to open the pad
      await p.waitForSelector('#btn-talk');
      assert.equal(await p.locator('#btn-pad').count(), 0, `no Clicker button in the toolbar at ${viewport.width}px`);
      assert.equal(await p.locator('.clicker-pad').count(), 0, 'no on-screen pad');
      await p.click('#btn-voice-opts');
      assert.equal(await p.getByRole('menuitem', { name: /Clicker playground/ }).isVisible(), true, `⚙ menu → Clicker playground at ${viewport.width}px`);
      await p.context().close();
    }
  });
});
