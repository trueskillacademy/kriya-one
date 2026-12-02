import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { agentServer, launchChromium, needsChromium, openPanel, type AgentServer } from './fixtures.ts';
import { freePort, inFrame, tmpDir, untokened } from './harness.ts';

// The clicker's volume buttons (a Norwii N9S's volume up / down) outside review mode (headless Chromium): each press
// moves the open music player's volume by 10%, straight through its canvas state, with a small on-screen indicator.
// With no player open they do nothing. In review mode they scroll a page, as before. From a keyboard event and from
// the TV's clicker bridge alike. Skips when there is no Chromium.

const skip = needsChromium;
const HOME = tmpDir('upa-clickervol-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'clicker-volume-token';

let server: AgentServer;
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
const indicator = () => page.evaluate(() => {
  const el = document.querySelector<HTMLElement>('.vol-ind');
  return el && !el.hidden && getComputedStyle(el).display !== 'none' ? el.textContent ?? '' : null;
});
const scrollY = async () => (await inFrame(page)).evaluate(() => Math.round(window.scrollY));
const bridge = (d: unknown) => page.evaluate(async (d) => (await import('/ui/clicker.js' as any)).fromBridge(d), d);
const volKey = (key: string, extra = {}) => ({ type: 'key', key, code: key === 'AudioVolumeUp' ? 'KEY_VOLUMEUP' : 'KEY_VOLUMEDOWN', down: true, repeat: false, device: 'presenter', t: Date.now(), ...extra });

const rows = Array.from({ length: 40 }, (_, i) => `<p style="height:120px;margin:0">Row ${i + 1}</p>`).join('');
const LONG = `<!doctype html><html><head><meta charset="utf-8"><title>Long</title></head><body style="margin:0"><h1 id="t">Long page</h1>${rows}</body></html>`;

before(async () => {
  if (skip) return;
  server = await agentServer({ home: HOME, port: PORT, token: TOKEN, chat: [{ id: 'm-seed', ts: new Date().toISOString(), role: 'assistant', text: 'Ready.' }], env: { UPA_TOOLS: 'music-player' } });
  browser = await launchChromium();
  page = await openPanel(await browser.newContext({ viewport: { width: 1280, height: 800 } }), BASE);
});

after(async () => {
  await browser?.close().catch(() => {});
  await server?.stop();
});

describe('the clicker\'s volume buttons outside review mode', { skip }, () => {
  let long = '';
  let player = '';

  test('no player open: the volume buttons do nothing', { timeout: 30_000 }, async () => {
    long = (await agent('canvas_show', { title: 'Long', html: LONG })).item_id;
    await until('the long page', () => page.frameLocator('iframe.frame').locator('#t').count());
    await page.keyboard.press('AudioVolumeUp');
    await page.keyboard.press('AudioVolumeDown');
    await sleep(500);
    assert.equal(await indicator(), null, 'no indicator');
    assert.equal(await scrollY(), 0, 'no scroll outside review mode');
    assert.equal(await page.locator('iframe.frame').count(), 1);
  });

  test('each press moves the open player\'s volume by 10%, with an indicator; 0 and 100% are the ends', { timeout: 30_000 }, async () => {
    player = (await agent('canvas_open_tool', { tool: 'music-player', title: 'Music', state: { tracks: [], index: 0, playing: false, volume: 0.5 } })).item_id;
    await until('the player on screen', async () => untokened(await page.locator('iframe.frame').getAttribute('src'))?.includes(player));
    await page.keyboard.press('AudioVolumeUp');
    await until('volume 60%', async () => (await volume(player)) === 0.6);
    assert.match((await until('the indicator', indicator)) ?? '', /60\s*%/);
    assert.match((await indicator()) ?? '', /Music/, 'names the player');
    // The player's own slider follows (its app re-renders from the state).
    await until('the player\'s slider at 60', async () => (await page.frameLocator('iframe.frame').locator('#vol').inputValue()) === '60');
    // Quick presses each count.
    await page.keyboard.press('AudioVolumeDown');
    await page.keyboard.press('AudioVolumeDown');
    await page.keyboard.press('AudioVolumeDown');
    await until('volume 30%', async () => (await volume(player)) === 0.3);
    assert.match((await indicator()) ?? '', /30\s*%/);
    await until('the indicator hides again', async () => (await indicator()) === null, 5000);
    // The ends.
    await agent('canvas_set_state', { item_id: player, state: { volume: 0.95 } });
    await page.keyboard.press('AudioVolumeUp');
    await until('volume 100%', async () => (await volume(player)) === 1);
    await page.keyboard.press('AudioVolumeUp');
    await sleep(400);
    assert.equal(await volume(player), 1, 'not above 100%');
    await agent('canvas_set_state', { item_id: player, state: { volume: 0.04 } });
    await page.keyboard.press('AudioVolumeDown');
    await until('volume 0%', async () => (await volume(player)) === 0);
    assert.match((await indicator()) ?? '', /0\s*%/);
  });

  // The page's bridge (web/bridge.js) asks for its item when it loads and whenever the canvas changes, and the panel
  // pushes each state change to it. An answer asked for before a change used to overwrite the pushed, newer state when
  // it came in after it (a busy machine: the slider stayed at 50 with the volume at 60).
  test('a state pushed while the player waits for its item is not overwritten by that older answer', { timeout: 30_000 }, async () => {
    await agent('canvas_set_state', { item_id: player, state: { volume: 0.5 } });
    const slider = () => page.frameLocator('iframe.frame').locator('#vol').inputValue();
    await until('the slider at 50', async () => (await slider()) === '50');
    let asked!: () => void;
    let release!: () => void;
    const fetched = new Promise<void>((r) => (asked = r));
    const released = new Promise<void>((r) => (release = r));
    const isItem = (u: URL) => u.pathname.endsWith(`/api/canvas/${player}`);
    await page.route(isItem, async (r) => {
      if (r.request().method() !== 'GET' || r.request().frame() === page.mainFrame()) return r.continue(); // the player's own asks only
      const res = await r.fetch(); // the server's answer now: volume 50%
      asked();
      await released;
      await r.fulfill({ response: res });
    });
    try {
      const answered = page.waitForEvent('requestfinished', (r) => isItem(new URL(r.url())) && r.method() === 'GET' && r.frame() !== page.mainFrame());
      await page.evaluate((itemId) => document.querySelector<HTMLIFrameElement>('iframe.frame')!.contentWindow!.postMessage({ upa: 'item', itemId }, '*'), player);
      await fetched;
      await page.keyboard.press('AudioVolumeUp');
      await until('volume 60%', async () => (await volume(player)) === 0.6);
      await until('the slider at 60', async () => (await slider()) === '60');
      release();
      await answered;
      await (await inFrame(page)).evaluate(() => new Promise((r) => setTimeout(r, 200))); // the page has had the answer: nothing more to wait on
      assert.equal(await slider(), '60', 'the older answer did not take it back to 50');
    } finally {
      release();
      await page.unroute(isItem);
    }
  });

  test('the player needn\'t be on screen; the TV\'s clicker bridge does the same', { timeout: 30_000 }, async () => {
    await agent('canvas_set_state', { item_id: player, state: { volume: 0.5 } });
    await page.evaluate(() => document.querySelector<HTMLButtonElement>('#item-tabs button:not(.active)')?.click());
    await until('the long page on screen', async () => !untokened(await page.locator('iframe.frame').getAttribute('src'))?.includes(player));
    await page.keyboard.press('AudioVolumeUp');
    await until('volume 60% from another tab', async () => (await volume(player)) === 0.6);
    await bridge(volKey('AudioVolumeDown'));
    await bridge(volKey('AudioVolumeDown', { down: false }));
    await until('the bridge\'s volume down: 50%', async () => (await volume(player)) === 0.5);
  });

  test('in review mode they scroll a page, as before, and leave the volume alone', { timeout: 30_000 }, async () => {
    await agent('canvas_set_state', { item_id: player, state: { volume: 0.5 } });
    await agent('review_mode', { on: true, item_id: long });
    await until('review mode on the long page', async () => (await reviewing()) && !untokened(await page.locator('iframe.frame').getAttribute('src'))?.includes(player));
    await until('the long page', () => page.frameLocator('iframe.frame').locator('#t').count());
    await (await inFrame(page)).evaluate(() => scrollTo(0, 0));
    await page.keyboard.press('AudioVolumeDown');
    await until('scrolled down', async () => (await scrollY()) > 300);
    await bridge(volKey('AudioVolumeDown'));
    await sleep(800);
    await page.keyboard.press('AudioVolumeUp');
    await bridge(volKey('AudioVolumeUp'));
    await until('back at the top', async () => (await scrollY()) === 0);
    assert.equal(await volume(player), 0.5, 'the volume is untouched');
    assert.equal(await indicator(), null);
    await agent('review_mode', { on: false });
    await until('review mode off', async () => !(await reviewing()));
  });
});
